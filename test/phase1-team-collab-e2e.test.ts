import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { toolFiles } from "@pios/platform";
import { allowedTools } from "@pios/runtime";
import { createToolKit } from "@pios/tools";
import { createAsyncWork, readOnlyWork } from "../apps/desktop/async-work.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createCoordinationTools } from "../apps/desktop/coordination-tools.ts";
import { createGateway, type ActiveAttempt } from "../apps/desktop/gateway.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { definitions, installedTools } from "../apps/desktop/tool-definitions.ts";
import { createWorkerWorktrees } from "../apps/desktop/worker-worktree.ts";
import type { MissionId, Run, TaskId } from "@pios/contracts";
import { createPiWorkspaceConfig } from "@pios/pi-adapter";
import { chat, first, profile, start } from "./company-support.ts";
import { api, array, callTool, chatReply, configure, environment, model, obj, selection, server } from "./runtime-support.ts";
import { artifact, setup } from "./scenario.ts";

const acceptance = [{ id: "facts", requirement: "核对材料", check: "读取结果" }];
const assignment = { title: "核对", instructions: "核对并交付", criteriaIds: ["facts"] };
const plan = (title: string) => ({ title, goal: title, hardConstraints: [], acceptance });
const brain = selection({ model: "design" });

async function fixture(t: TestContext, handle: Parameters<typeof server>[1], autoSchedule = true) {
  let close = async () => {};
  t.after(() => close());
  const { store: s, writer, runtime, f } = environment(t);
  const mock = await server(t, handle);
  await configure(runtime, api(mock.url, "openai", setup.allowedModels.map(pick => model(pick.model))));
  s.initializeCompany(setup);
  s.setChatRoutes(s.chatRoutes().rev, { front: selection(), brain });
  const dir = join(realpathSync(f.testBase), "repo");
  mkdirSync(dir);
  const workspace = createPiWorkspaceConfig(writer);
  workspace.set(dir);
  const workspaces = createMissionWorkspaces(writer.root, workspace);
  const worktrees = createWorkerWorktrees(writer.root, workspace, workspaces, id => s.getRole(id).departmentId);
  const dept = s.ownerCreateDepartment("研发组", "核对本组工作区", {
    ...profile("组长", selection({ model: "lead" })), toolCaps: ["pi.read"],
  });
  const member = s.ownerHireRole(dept.id, dept.rev, {
    ...profile("开发专员", selection({ model: "write" })), toolCaps: ["pi.write"],
  });
  workspaces.bindForDepartment(dept.id, dept.name, dir, false);
  const kit = createToolKit(toolFiles(writer), s), learning = createLearning(s), approvals = createChatApprovals(s, () => {});
  const asyncWork = createAsyncWork(readOnlyWork(kit), () => {});
  const scheduled: MissionId[] = [];
  const coordination = createCoordinationTools(s, asyncWork, workspaces, {
    submitMessage: input => o.submitMessage(input), scheduleMission(id) {
      scheduled.push(id);
      if (autoSchedule) o.scheduleMission(id);
    },
  });
  const chatTools = createChatTools(writer.root, s, workspace, approvals, learning, {}, kit.imports,
    undefined, ctx => worktrees.worktreePathForRun(ctx.runId) ?? workspaces.dirForMission(ctx.missionId) ?? dir,
    undefined, undefined, undefined, workspaces, worktrees, coordination);
  const o = createCompanyOrchestrator(s, runtime, [], kit, learning, undefined, {
    workspace, missionWorkspaces: workspaces, worktrees, chatTools, approvals,
  });
  close = async () => { await o.close(); await asyncWork.close(); };
  return { s, o, kit, runtime, dept, member, dir, workspaces, worktrees, scheduled };
}

function turn(body: Parameters<Parameters<typeof server>[1]>[0]) {
  const messages = array(body.messages).map(obj);
  return {
    input: obj(JSON.parse(String(messages[1]?.content))), system: String(messages[0]?.content),
    tools: array(body.tools).map(x => obj(obj(x).function).name),
    replies: messages.filter(r => r.role === "tool").map(r => JSON.parse(String(r.content)) as unknown),
  };
}

test("前台查组与常设派单：目录非法不立项，合法重试只建一次且沿用原附件；立项工具只给大脑", async t => {
  const h = await fixture(t, (body, res) => {
    const { input, system, tools, replies } = turn(body);
    if (input.request === "脑规划") {
      assert.equal(body.model, brain.model);
      assert(tools.includes("mission__open"));
      assert.match(system, /pios-team-plan/);
      return chatReply(res, "已核对立项入口");
    }
    assert.equal(input.request, "熟活派单");
    assert.equal(body.model, "chat");
    assert(!tools.includes("mission__open"));
    assert.doesNotMatch(system, /pios-team-plan/);
    if (!replies.length) return callTool(res, "department.view", {});
    const group = obj(first(array(replies[0])));
    const { head } = h.dept;
    assert.deepEqual(group.head, { id: head.id, rev: head.rev, title: head.profile.title,
      modelRoute: head.profile.modelRoute, responsibilities: head.profile.responsibilities });
    assert.equal(group.workspaceDir, h.dir);
    const member = obj(first(array(group.employees)));
    assert.deepEqual([member.roleId, member.title, member.responsibilities, member.modelRoute, member.status],
      [h.member.id, h.member.profile.title, h.member.profile.responsibilities, h.member.profile.modelRoute, "active"]);
    const args = { ...plan("例行核对"), departmentId: h.dept.id, taskTitle: assignment.title, taskInstructions: assignment.instructions };
    if (replies.length === 1) return callTool(res, "pi.standing.route", { ...args, workspaceDir: join(h.dir, "missing") }, "bad-dir");
    assert.equal(obj(replies[1]).ok, false);
    if (replies.length === 2) {
      assert.deepEqual(h.s.getConsoleSnapshot().missions, []);
      assert.equal(h.s.getEventsAfter(0).events.filter(e => e.kind === "mission.opened").length, 1); // only the attachment fixture
      return callTool(res, "pi.standing.route", args, "route-one");
    }
    assert.equal(obj(replies[2]).ok, true);
    if (replies.length === 3) return callTool(res, "pi.standing.route", args, "route-retry");
    assert.equal(obj(replies[3]).projectId, obj(replies[2]).projectId);
    return chatReply(res, "已派给研发组");
  }, false);
  const { s, o, kit } = h;
  const seed = s.openMission(chat(s, "附件夹具").id, plan("附件夹具"));
  const seedRun = start(s, seed);
  const { id: attachment } = s.submitArtifact(seedRun.id, { ...artifact("原材料"), kind: "draft" });
  s.finishRun(seedRun.id);
  s.cancelMission(seed.id, seed.epoch);
  const { id, name, mediaType, sizeBytes, sha256 } = kit.imports.put({ name: "材料.txt", mediaType: "text/plain", encoding: "utf8", data: "导入参考" });
  const importedFiles = [{ id, name, mediaType, sizeBytes, sha256 }];
  const front = o.submitMessage({ clientId: "front-standing", chatLane: "front", content: "熟活派单", attachments: [attachment], importedFiles });
  await o.whenIdle();
  const root = first(s.getConsoleSnapshot().missions);
  assert.equal(root.sourceMessageId, front.id);
  assert.deepEqual(s.getMessage(root.sourceMessageId).attachments, [attachment]);
  assert.deepEqual(s.getMessage(root.sourceMessageId).importedFiles, importedFiles);
  assert.deepEqual([...new Set(h.scheduled)], [root.id]);
  assert.equal(s.getConsoleSnapshot().missions.length, 1);
  const routedReview = s.queueRun({ kind: "mission", missionId: root.id, expectedRev: root.rev, expectedEpoch: root.epoch });
  assert.deepEqual(routedReview.modelSnapshot, brain); // originating conversation used the fast front model
  const opened = o.submitMessage({ clientId: "brain-open", chatLane: "brain", content: "脑规划" });
  await o.whenIdle();
  assert.equal(first(s.getMessageResult(opened.id).outputs).text, "已核对立项入口");
});

test("组长直聊仅派本组，专员实际执行，项目组长读绑定目录，大脑在原直聊完成验收", async t => {
  let calls = 0;
  const h = await fixture(t, (body, res) => {
    const { input, tools, replies } = turn(body);
    if (input.request !== undefined) {
      assert(tools.includes("pi__team__dispatch") && tools.includes("pi__team__status"));
      assert.equal(obj(first(array(input.team))).workspaceDir, h.dir);
      const dispatch = (roleId: string) => ({ ...plan("组长直派"), subtasks: [{ ...assignment, roleId, key: "first", toolCaps: [] }] });
      if (!replies.length) return callTool(res, "pi.team.dispatch", dispatch(other.id), "foreign");
      assert.equal(obj(replies[0]).ok, false);
      if (replies.length === 1) {
        assert.deepEqual(h.s.getConsoleSnapshot().missions, []);
        return callTool(res, "pi.team.dispatch", dispatch(h.member.id), "own-team");
      }
      assert.equal(obj(replies[1]).created, true);
      if (replies.length === 2) return callTool(res, "pi.team.status", {}, "status");
      const status = obj(replies[2]);
      assert.equal(status.departmentId, h.dept.id);
      assert(array(status.projects).some(p => obj(p).id === obj(replies[1]).projectId));
      return chatReply(res, "已派给专员");
    }
    if (body.model === "write") {
      calls++;
      assert(!tools.includes("pi__team__dispatch") && !tools.includes("pi__write"));
      return callTool(res, "artifact.submit", { artifact: artifact("已核对") });
    }
    const child = obj(first(array(input.children)));
    const result = obj(child.result).id;
    if (body.model === "lead") {
      assert(tools.includes("pi__read"));
      if (!replies.length) return callTool(res, "pi.read", { path: "team.txt" });
      assert.match(String(obj(replies[0]).text), /本组目录证据/);
      if (replies.length === 1) return callTool(res, "artifact.review", { id: result, note: "已核对正文" }, "read-proof");
    } else assert.equal(body.model, brain.model);
    if (!replies.some(reply => obj(reply).state === "passed"))
      return callTool(res, "task.review", { taskId: child.id, expectedRev: child.rev, decision: "pass", note: "符合要求" }, "pass");
    return callTool(res, body.model === "lead" ? "task.report" : "mission.complete", { result }, "delivery");
  });
  const { s, o } = h;
  const foreign = s.ownerCreateDepartment("外组", "不属于本组", profile("外组主管", selection({ model: "lead" })));
  const other = s.ownerHireRole(foreign.id, foreign.rev, profile("外组成员", selection({ model: "write" })));
  writeFileSync(join(h.dir, "team.txt"), "本组目录证据\n");
  const msg = o.submitMessage({ clientId: "head-dispatch", targetRoleId: h.dept.head.id, content: "安排专员核对" });
  await o.whenIdle();
  assert.equal(calls, 1);
  const project = first(s.getConsoleSnapshot().completedMissions ?? []);
  assert.equal(project.sourceMessageId, msg.id);
  assert.equal(h.workspaces.dirForMission(project.id), h.dir);
  const tree = s.getMissionTree(project.id);
  assert.deepEqual(tree.tasks.map(task => [task.depth, task.ownerRoleId, task.state]), [[1, h.dept.head.id, "passed"], [2, h.member.id, "passed"]]);
  assert.deepEqual(tree.runs.find(r => r.target.kind === "mission")?.modelSnapshot, brain);
  assert.equal(s.getMessageResult(msg.id).outputs.length, 2);
});

test("真实 Git 分支未合并时拦截上报和终审，组长合并后两者放行", async t => {
  const { s, runtime, workspaces, worktrees, dir, dept, member } = await fixture(t, () => assert.fail("No HTTP expected"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" });
  git("init", "--initial-branch=main");
  git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(dir, "result.txt"), "before\n");
  git("add", "result.txt"); git("commit", "-m", "base");
  const root = s.openMission(chat(s, "git-guard").id, { ...plan("Git 交付"), assignments: [{ department: { reuse: dept.id }, task: assignment }] });
  workspaces.bindForMission(root.id, root.title, dir, false);
  const parent = first(s.getMissionTree(root.id).tasks), head = start(s, root, parent);
  const child = first(s.staffAndAssign(head.id, [{ roleId: member.id, task: assignment }]));
  const worker = start(s, root, child), version = s.getRoleVersion(worker.roleVersionId);
  const entry = worktrees.prepareForRun(worker, version);
  assert(entry);
  writeFileSync(join(entry.worktreePath, "result.txt"), "after\n");
  assert.equal(worktrees.syncTaskBranch(child.id)?.committed, true);
  const submitted = s.submitArtifact(worker.id, artifact("代码已改"));
  s.verifyArtifact(submitted.id, { level: "checked" });
  s.finishRun(worker.id, submitted.id);

  const sessions: ReturnType<typeof runtime.createRunSession>[] = [];
  function gateway(run: Run) {
    const role = { ...s.getRoleVersion(run.roleVersionId), modelRoute: run.modelSnapshot }, tools = installedTools([]);
    const names = allowedTools(role, run.target, [...tools.keys()]);
    const active: ActiveAttempt = { run, controller: new AbortController(), pending: new Set(), ended: Promise.resolve() };
    const session = runtime.createRunSession({ run, role, companyId: s.getCompany().id, tools: names,
      oneShot: false, ephemeral: false, abortSignal: active.controller.signal, assertLive() {} });
    sessions.push(session);
    const gw = createGateway(s, runtime, active, new Map(), definitions(names, tools), tools, undefined,
      undefined, undefined, undefined, worktrees, workspaces);
    return { ...gw, call: (name: string, args: Record<string, unknown>) => gw.invoke(session.context, name, args) };
  }
  try {
    const result = { result: submitted.id }, hg = gateway(head);
    await hg.call("artifact.review", { id: submitted.id, note: "已核对改动" });
    const review = (taskId: TaskId, rev: number) => ({ taskId, expectedRev: rev, decision: "pass", note: "已验收" });
    await hg.call("task.review", review(child.id, child.rev));
    const gm = start(s, root), gg = gateway(gm);
    for (const denied of [await hg.call("task.report", result), await gg.call("mission.complete", result)]) {
      assert.equal(denied.terminal, undefined);
      const reply = obj(denied.value);
      assert.equal(reply.reason, "unmerged_worktrees");
      assert.deepEqual(reply.unmerged, [{ taskId: child.id, branch: entry.branch }]);
    }
    assert.deepEqual(obj((await hg.call("task.git_diff", { taskId: child.id })).value).changedFiles, ["result.txt"]);
    assert.equal(obj((await hg.call("task.git_merge", { taskId: child.id })).value).merged, true);
    assert.equal(readFileSync(join(dir, "result.txt"), "utf8"), "after\n");
    assert.equal((await hg.call("task.report", result)).terminal, true);
    s.finishRun(head.id, submitted.id);
    await gg.call("task.review", review(parent.id, parent.rev));
    assert.equal((await gg.call("mission.complete", result)).terminal, true);
    assert.equal(s.completeMission(gm.id, submitted.id).controlState, "completed");
  } finally { for (const session of sessions) session.abort(); }
});

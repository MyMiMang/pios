import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Mission, ModelReceipt, Run, Task } from "@pios/contracts";
import { createPiWorkspaceConfig } from "@pios/pi-adapter";
import { toolFiles } from "@pios/platform";
import { allowedTools, validateArguments } from "@pios/runtime";
import { createToolKit } from "@pios/tools";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { createWorkerWorktrees } from "../apps/desktop/worker-worktree.ts";
import { brief, chat, file, first, instruction, profile, start } from "./company-support.ts";
import { api, array, callTool, chatReply, configure, environment, model, obj, selection, server, until, type Json } from "./runtime-support.ts";
import { artifact, setup } from "./scenario.ts";

const headNames = ["pi.team.inspect", "pi.team.resolve_incident", "pi.team.retry_task", "pi.team.reopen_review", "pi.team.control", "pi.team.retry_closure"];
const modelRoute = (name: string) => selection({ model: name });
type Reply = Parameters<typeof chatReply>[0];
function readTurn(body: Json) {
  const messages = array(body.messages).map(obj);
  return {
    input: obj(JSON.parse(String(first(messages.filter(m => m.role === "user")).content))),
    replies: messages.filter(m => m.role === "tool").map(m => obj(JSON.parse(String(m.content)))),
    names: array(body.tools ?? []).map(t => String(obj(obj(t).function).name).replaceAll("__", ".")),
    model: String(body.model),
  };
}
type Turn = ReturnType<typeof readTurn>;
type Script = (v: Turn, res: Reply) => void;
async function lab(t: TestContext) {
  let close = async () => {};
  t.after(() => close());
  const { store: s, writer, runtime, f } = environment(t);
  let mockError: unknown;
  let direct: Script | undefined;
  let background: Script = v => { throw new Error(`Unexpected attempt: ${JSON.stringify(v.input)}`); };
  const remote = await server(t, (body, res) => {
    try {
      const v = readTurn(body);
      if (v.model === "lead" && v.input.activeTeamProjects && direct) return direct(v, res);
      return background(v, res);
    } catch (error) { mockError = error; throw error; }
  });
  await configure(runtime, api(remote.url, "openai", setup.allowedModels.map(p => model(p.model))));
  s.initializeCompany(setup);
  const dept = s.ownerCreateDepartment("材料组", "核对材料", profile("组长", modelRoute("lead")));
  const other = s.ownerCreateDepartment("质量组", "核对质量", profile("他部门组长", modelRoute("design")));
  const employee = s.ownerHireRole(dept.id, dept.rev, { ...profile("专员", modelRoute("write")), toolCaps: ["pi.write"] });
  const peer = s.ownerHireRole(other.id, other.rev, { ...profile("他部门专员", modelRoute("design")), toolCaps: ["pi.write"] });
  const dir = join(realpathSync(f.testBase), "repo");
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-b", "main"); git("config", "user.name", "PiOS Test"); git("config", "user.email", "pios-test@example.invalid");
  writeFileSync(join(dir, "result.txt"), "before\n"); git("add", "result.txt"); git("commit", "-m", "base");
  const workspace = createPiWorkspaceConfig(writer); workspace.set(dir);
  const worktrees = createWorkerWorktrees(writer.root, workspace);
  const kit = createToolKit(toolFiles(writer), s), learning = createLearning(s), approvals = createChatApprovals(s, () => {});
  let controller: ReturnType<typeof createCompanyOrchestrator> | undefined;
  const tools = createChatTools(writer.root, s, workspace, approvals, learning, {}, kit.imports, undefined,
    ctx => worktrees.worktreePathForRun(ctx.runId) ?? dir, undefined, undefined, () => controller && ({
      pauseMission: controller.pauseMission, resumeMission: controller.resumeMission, cancelMission: controller.cancelMission,
      respondApproval: controller.respondApproval, scheduleMission: controller.scheduleMission,
      applyHeadPaused: controller.applyPaused, onHeadResumed: controller.onMissionResumed,
    }), undefined, worktrees);
  const o = controller = createCompanyOrchestrator(s, runtime, [], kit, learning, undefined, {
    workspace, chatTools: tools, approvals, worktrees, selfHeal: { backoffMs: [60_000, 60_000] },
  });
  close = o.close;
  const wait = (check: () => boolean) => until(() => { if (mockError) throw mockError; return check(); });
  const mission = (title: string, depts = [dept]) => s.openMission(chat(s, title).id, brief(title,
    depts.map(d => ({ department: { reuse: d.id }, task: instruction(d.name) }))));
  const tree = (root: Mission) => s.getMissionTree(root.id);
  const taskRuns = (root: Mission, task: Task) => tree(root).runs.filter(r => r.target.kind === "task" && r.target.taskId === task.id);
  const events = (root: Mission, kind: string) => s.getEventsAfter(0, 500).events.filter(e => e.missionId === root.id && e.kind === kind);
  const child = (root: Mission, _parent: Task, head: Run, role = employee) => {
    const [task] = s.staffAndAssign(head.id, [{ roleId: role.id, task: instruction("专员任务") }]);
    assert(task);
    return { child: task, employee: start(s, root, task) };
  };
  const head = s.getRole(dept.headRoleId);
  async function call(name: string, args: Json, inspectNames?: (names: string[]) => void, expectFailure = false) {
    let result: Json | undefined;
    direct = (v, res) => {
      if (!v.replies.length) { inspectNames?.(v.names); return callTool(res, name, args); }
      result = first(v.replies);
      chatReply(res, "已执行请求");
    };
    const message = o.submitMessage({ clientId: crypto.randomUUID(), targetRoleId: head.id, content: `组长操作：${name}` });
    let settled = false;
    let failed: string | null = null;
    const unsubscribe = o.onChatSettled(message.id, info => { settled = true; failed = info.error; });
    try { await wait(() => settled); }
    finally { unsubscribe(); direct = undefined; }
    if (expectFailure) return result ?? { ok: false, error: failed };
    assert.equal(failed, null, name);
    assert(result);
    return result;
  }
  return { s, o, tools, worktrees, dir, git, dept, other, head, employee, peer, mission, tree, taskRuns, events, child, wait, call,
    script(fn: Script) { background = fn; } };
}
type Lab = Awaited<ReturnType<typeof lab>>;
function success(reply: Json) { assert.equal(reply.ok, true, JSON.stringify(reply)); return reply; }
function denied(reply: Json) { assert.equal(reply.ok, false, JSON.stringify(reply)); assert.equal(reply.denied, true, JSON.stringify(reply)); assert.equal(reply.code, "denied"); }
function checkHeadNames(names: string[], chatLane: boolean) {
  assert.deepEqual(names.filter(n => headNames.includes(n)).sort(), [...headNames].sort());
  assert(!names.some(n => n === "mission.complete" || n === "pi.app.restart" || n.startsWith("pi.mission.") || n.startsWith("pi.runtime.")));
  if (!chatLane) assert(!names.some(n => n === "pi.team.dispatch" || n === "pi.team.status"));
}
function leave(s: Lab["s"], run: Run) {
  const pick = run.modelSnapshot, usage = { inputTokens: null, outputTokens: null };
  const fast = { requested: false, dispatched: false, observed: "standard" } as const;
  const receipt: ModelReceipt = { route: { selected: pick, sent: pick, transport: "test", providerReportedModel: pick.model, fast,
    accountScope: "test-profile" as ModelReceipt["route"]["accountScope"], accountGeneration: 0,
    endpointRef: "test-endpoint" as ModelReceipt["route"]["endpointRef"] }, usage, calls: 1,
    observations: [{ reportedModel: pick.model, fast, usage }] };
  s.settleModelRun(run.id, { text: "已派工", receipt }, { type: "yield" });
}
function reviewReady(h: Lab, root: Mission, parent: Task, run: Run) {
  const a = h.s.submitArtifact(run.id, file("离线可核对证据"));
  h.s.verifyArtifact(a.id, { level: "checked" });
  h.s.finishRun(run.id, a.id);
  assert.equal(first(h.tree(root).tasks.filter(t => t.id === parent.id)).state, "review");
  return a;
}

test("A6 双入口：组长可见，其他角色不可伪造；透视不泄露其他部门 Git 分支与工单", async t => {
  const h = await lab(t), { s, tools, worktrees } = h;
  const root = h.mission("双入口", [h.dept, h.other]);
  const [a, b] = h.tree(root).tasks;
  assert(a && b);
  const other = start(s, root, b);
  const otherChild = h.child(root, b, other, h.peer);
  const peerBranch = worktrees.prepareForRun(otherChild.employee, s.getRoleVersion(otherChild.employee.roleVersionId));
  assert(peerBranch);
  s.recordHeartbeat(otherChild.employee.id, "tool", "他部门心跳");
  s.failRun(otherChild.employee.id, "tool_spin", { kind: "run_failed", severity: "error", detail: { reason: "他部门工单" } });
  const ownRun = start(s, root, a);
  const worker = h.child(root, a, ownRun);
  const ownBranch = worktrees.prepareForRun(worker.employee, s.getRoleVersion(worker.employee.roleVersionId));
  assert(ownBranch);
  s.recordHeartbeat(worker.employee.id, "tool", "本部门心跳");
  s.failRun(worker.employee.id, "tool_spin", { kind: "run_failed", severity: "error", detail: { reason: "本部门工单" } });
  leave(s, ownRun);
  const closure = start(s, root);
  s.failRun(closure.id, "missing_delivery");
  const delegating = start(s, root, a);
  const heartbeat = h.child(root, a, delegating);
  s.recordHeartbeat(heartbeat.employee.id, "tool", "本部门心跳");
  leave(s, delegating);
  const inspect = (reply: Json) => {
    success(reply);
    assert.equal(obj(reply.headTask).id, a.id);
    const sub = first(array(reply.subtasks).map(obj));
    assert.equal(sub.id, worker.child.id);
    assert.equal(obj(sub.lastRun).failureKey, "tool_spin");
    const item = array(reply.incidents).map(obj).find(i => i.runId === worker.employee.id);
    assert(item);
    assert.equal(item.failureKey, "tool_spin");
    assert.equal(obj(item.detail).reason, "本部门工单");
    assert(array(reply.heartbeats).map(obj).some(x => x.runId === heartbeat.employee.id));
    assert.equal(obj(reply.closure).failureKey, "missing_delivery");
    assert.deepEqual(reply.gitWorktrees, [{ taskId: worker.child.id, branch: ownBranch.branch, baseCommit: ownBranch.baseCommit, merged: false, rollbackRef: null }]);
    assert(!JSON.stringify(reply).includes(peerBranch.branch));
    assert(!JSON.stringify(reply).includes(otherChild.employee.id));
  };
  inspect(await h.call("pi.team.inspect", { projectId: ` ${root.id} ` }, names => checkHeadNames(names, true)));
  const targets: Run["target"][] = [ownRun.target, chat(s, "policy").target, closure.target];
  for (const roleRun of [worker.employee, closure]) {
    const role = { ...s.getRoleVersion(roleRun.roleVersionId), toolCaps: [...headNames, "pi.team.dispatch", "pi.team.status"] };
    for (const target of targets) {
      if ((role.kind === "specialist" && target.kind === "mission") || (role.kind === "executive" && target.kind === "task")) {
        assert.throws(() => allowedTools(role, target, [...role.toolCaps]), /wrong_role/);
        continue;
      }
      const defs = tools.chatDefinitionsFor(s.toolsPolicy(), { roleKind: role.kind, targetKind: target.kind }).map(d => d.name);
      assert(!allowedTools(role, target, [...defs, ...role.toolCaps]).some(n => n.startsWith("pi.team.")));
    }
  }
  assert.throws(() => validateArguments({ missionId: root.id }, 0, true), /forged_identity/);
  const soft = first(h.tree(root).incidents.filter(i => i.runId === worker.employee.id));
  let inspected = false, resolved = false;
  h.script((v, res) => {
    assert.equal(v.model, "lead"); checkHeadNames(v.names, false);
    if (!v.replies.length) return callTool(res, "pi.team.inspect", {});
    if (v.replies.length === 1) { inspect(first(v.replies)); inspected = true; return callTool(res, "pi.team.resolve_incident", { incidentId: soft.id }, "resolve"); }
    success(v.replies[1]!); resolved = true; chatReply(res, "已实名关单，等待后续安排");
  });
  // Start only this department task: other work is held in ledger fixtures.
  h.o.scheduleMission(root.id);
  await h.wait(() => resolved && h.taskRuns(root, a).at(-1)?.state === "succeeded");
  assert(inspected);
  const event = first(h.events(root, "incident.resolved").filter(e => e.entityId === soft.id));
  assert.equal(event.payload.by, "head"); assert.equal(event.payload.actorRoleId, h.head.id);
});

for (const state of ["failed", "returned"] as const) test(`A6 组长直聊重试 ${state} 并调度专员交付`, async t => {
  const h = await lab(t), { s } = h;
  const root = h.mission(`重试 ${state}`), parent = first(h.tree(root).tasks), run = start(s, root, parent);
  const { child, employee } = h.child(root, parent, run);
  if (state === "failed") s.failRun(employee.id, "tool_spin");
  else { reviewReady(h, root, child, employee); s.reviewTask(run.id, child.id, child.rev, "return", "请补材料"); }
  leave(s, run);
  h.script((v, res) => {
    if (v.model === "lead") return chatReply(res, "等待后续部门验收");
    assert.equal(v.model, "write");
    assert(!v.names.some(n => n.startsWith("pi.team.")));
    callTool(res, "artifact.submit", { artifact: artifact("补充后的专员证据") });
  });
  const result = success(await h.call("pi.team.retry_task", { projectId: root.id, taskId: child.id }));
  assert.equal(obj(result.task).state, "queued");
  assert.equal(first(h.events(root, "task.retried")).payload.by, "head");
  await h.wait(() => h.taskRuns(root, child).length === 2 && h.taskRuns(root, child).at(-1)?.state === "succeeded");
  assert.equal(first(h.tree(root).tasks.filter(t => t.id === child.id)).state, "review");
});

test("A6 直聊撤回部门待审并重新入队，审计保留原成品", async t => {
  const h = await lab(t), root = h.mission("待审撤回");
  const parent = first(h.tree(root).tasks), old = reviewReady(h, root, parent, start(h.s, root, parent));
  h.s.failRun(start(h.s, root).id, "missing_delivery");
  h.script((v, res) => {
    assert.equal(v.model, "lead");
    if (!v.replies.length) return callTool(res, "artifact.submit", { artifact: artifact("更新的部门成品") });
    callTool(res, "task.report", { result: first(v.replies).id }, "report");
  });
  const reply = success(await h.call("pi.team.reopen_review", { projectId: root.id, reason: "补证据" }));
  assert.equal(obj(reply.task).state, "queued");
  const e = first(h.events(root, "task.reopened"));
  assert.equal(e.payload.previousArtifactId, old.id); assert.equal(e.payload.by, "head");
  await h.wait(() => h.taskRuns(root, parent).length === 2 && h.taskRuns(root, parent).at(-1)?.state === "succeeded");
  assert(h.tree(root).artifacts.some(a => a.id === old.id));
});

test("A6 单部门暂停 drain、恢复重排；多部门只能局部重排", async t => {
  const h = await lab(t), { s } = h;
  const root = h.mission("暂停恢复"), task = first(h.tree(root).tasks);
  let held = false, aborted = false;
  h.script((v, res) => {
    if (v.model === "chat") return chatReply(res, "暂不提交终审");
    assert.equal(v.model, "lead");
    if (held) return v.replies.length ? callTool(res, "task.report", { result: first(v.replies).id }, "report")
      : callTool(res, "artifact.submit", { artifact: artifact("恢复后交付") });
    held = true; res.once("close", () => { aborted = !res.writableEnded; });
  });
  h.o.scheduleMission(root.id);
  await h.wait(() => held);
  const running = first(h.taskRuns(root, task));
  const pause = success(await h.call("pi.team.control", { projectId: root.id, action: "pause" }));
  assert.equal(obj(pause.mission).controlState, "pausing");
  await h.wait(() => aborted && h.tree(root).root.controlState === "paused");
  assert.notEqual(s.getRun(running.id).state, "running");
  const resume = success(await h.call("pi.team.control", { projectId: root.id, action: "resume" }));
  assert.equal(obj(resume.mission).controlState, "active");
  await h.wait(() => h.taskRuns(root, task).at(-1)?.state === "succeeded");

  const multi = h.mission("局部重排", [h.dept, h.other]);
  const [a, b] = h.tree(multi).tasks; assert(a && b);
  const head = start(s, multi, a), other = start(s, multi, b);
  const own = h.child(multi, a, head), peer = h.child(multi, b, other, h.peer);
  s.failRun(own.employee.id, "tool_spin");
  s.failRun(peer.employee.id, "tool_spin");
  s.cancelSubtask(head.id, own.child.id, "保留测试工单");
  s.failRun(head.id, "missing_delivery");
  const peerBefore = first(h.tree(multi).tasks.filter(x => x.id === peer.child.id));
  for (const action of ["pause", "resume"]) denied(await h.call("pi.team.control", { projectId: multi.id, action }));
  h.script((v, res) => {
    if (v.model === "chat") return chatReply(res, "暂不提交终审");
    assert.equal(v.model, "lead");
    const artifactId = v.replies[0]?.id;
    if (artifactId) return callTool(res, "task.report", { result: artifactId }, "report");
    callTool(res, "artifact.submit", { artifact: artifact("本组材料") });
  });
  const reply = success(await h.call("pi.team.control", { projectId: multi.id, action: "reschedule_department" }));
  assert.deepEqual(reply.affectedTaskIds, [a.id]);
  assert.equal(first(h.events(multi, "department.rescheduled")).payload.by, "head");
  assert.deepEqual(first(h.tree(multi).tasks.filter(x => x.id === peer.child.id)), peerBefore);
});

for (const finish of [true, false]) test(`A6 缺交付终审：真实分支门禁与${finish ? "续跑结项" : "两次熔断"}`, async t => {
  const h = await lab(t), { s, worktrees } = h;
  const root = h.mission(`终审 ${finish}`), task = first(h.tree(root).tasks), run = start(s, root, task);
  // Produce a real, committed branch; passing the verdict is not equivalent to merging it.
  const own = h.child(root, task, run);
  const branch = worktrees.prepareForRun(own.employee, s.getRoleVersion(own.employee.roleVersionId)); assert(branch);
  writeFileSync(join(branch.worktreePath, "result.txt"), "ready\n");
  worktrees.releaseRun(own.employee.id, true);
  const a = reviewReady(h, root, own.child, own.employee);
  s.reviewTask(run.id, own.child.id, own.child.rev, "pass", "证据已核对");
  s.finishRun(run.id, a.id);
  const firstClosure = start(s, root);
  s.reviewTask(firstClosure.id, task.id, task.rev, "pass", "证据已核对");
  s.failRun(firstClosure.id, "missing_delivery");
  const args = { projectId: root.id, note: "续跑终审" };
  assert.equal((await h.call("pi.team.retry_closure", args)).code, "conflict");
  assert.equal(h.events(root, "mission.closure_retried").length, 0);
  assert((await worktrees.mergeTask(own.child.id)).merged);
  h.script((v, res) => {
    assert.equal(v.model, "chat");
    assert(!v.names.some(n => n.startsWith("pi.team.")));
    if (finish) return callTool(res, "mission.complete", { result: a.id });
    chatReply(res, "仍未提交终审");
  });
  const count = () => h.tree(root).runs.filter(r => r.target.kind === "mission" && r.state === "failed").length;
  assert.equal(success(await h.call("pi.team.retry_closure", args)).count, 1);
  assert.equal(first(h.events(root, "mission.closure_retried")).payload.by, "head");
  if (finish) await h.wait(() => h.tree(root).root.controlState === "completed");
  else {
    await h.wait(() => count() === 2);
    assert.equal(success(await h.call("pi.team.retry_closure", args)).count, 2);
    await h.wait(() => count() === 3);
    assert.equal((await h.call("pi.team.retry_closure", args)).code, "circuit_open");
    assert.equal(h.events(root, "mission.closure_retried").length, 2);
    assert.equal(h.tree(root).root.controlState, "active");
  }
});

test("A6 工具网关与账本硬拒侧路权限及跨项目 ID", async t => {
  const h = await lab(t), { s } = h;
  const root = h.mission("允许目标"), task = first(h.tree(root).tasks), run = start(s, root, task);
  const outside = h.mission("隔离目标", [h.other]), b = first(h.tree(outside).tasks);
  const other = h.child(outside, b, start(s, outside, b), h.peer);
  s.failRun(other.employee.id, "tool_spin");
  const foreign = first(h.tree(outside).incidents);
  const params: Json[] = [{}, { incidentId: foreign.id }, { taskId: other.child.id }, { reason: "返工" }, { action: "reschedule_department" }, {}];
  for (const [index, name] of headNames.entries()) denied(await h.call(name, { ...params[index], projectId: outside.id }));
  denied(await h.call("pi.team.resolve_incident", { projectId: root.id, incidentId: foreign.id }));
  denied(await h.call("pi.team.retry_task", { projectId: root.id, taskId: other.child.id }));
  for (const kind of ["unknown_effects", "policy_violation", "channel_quota_exhausted"] as const) {
    const own = h.child(root, task, run);
    if (kind === "channel_quota_exhausted") s.failRun(own.employee.id, kind);
    else s.failRun(own.employee.id, kind, { kind, severity: "critical", escalatedTo: "owner" });
    const incident = first(h.tree(root).incidents.filter(i => i.runId === own.employee.id));
    denied(await h.call("pi.team.resolve_incident", { projectId: root.id, incidentId: incident.id }));
  }
  for (const action of ["cancel", "confirm_effects", "respond_approval", "switch_model"]) {
    denied(await h.call("pi.team.control", { projectId: root.id, action }));
  }
  for (const args of [{}, { projectId: 123 }, { projectId: "   " }, { projectId: "x".repeat(161) }, { projectId: root.id, extra: true }]) {
    assert.equal((await h.call("pi.team.inspect", args)).code, "bad_request");
  }
  assert.match(JSON.stringify(await h.call("pi.team.inspect", { projectId: root.id, missionId: root.id }, undefined, true)), /forged_identity/);
  for (const name of ["mission.complete", "pi.mission.control", "pi.app.restart", "role.configure"]) {
    const reply = await h.call(name, name === "pi.mission.control" ? { action: "respond_approval" } : {}, undefined, true);
    assert.equal(reply.ok, false, JSON.stringify(reply));
    assert.match(JSON.stringify(reply), /denied|tool_not_allowed/);
  }
});

for (const name of ["mission.complete", "pi.mission.control", "pi.app.restart", "role.configure"]) {
  test(`A6 组长项目入口硬拒 ${name}`, async t => {
    const h = await lab(t);
    const root = h.mission(`禁止 ${name}`), task = first(h.tree(root).tasks);
    const args = name === "role.configure" ? { roleId: h.employee.id, expectedRev: h.employee.rev,
      profile: { ...h.employee.profile, modelRoute: modelRoute("design") } }
      : name === "pi.mission.control" ? { action: "respond_approval" } : {};
    let sent = false;
    h.script((v, res) => {
      assert.equal(v.model, "lead");
      assert(!sent, `Forbidden operation returned: ${name}`);
      sent = true;
      callTool(res, name, args);
    });
    h.o.scheduleMission(root.id);
    await h.wait(() => h.taskRuns(root, task).at(-1)?.state === "failed");
    assert(sent);
    assert.match(h.taskRuns(root, task).at(-1)?.failureKey ?? "", /^(?:domain\.denied|tool_denied|tool_not_allowed|forged_identity)$/);
    assert.equal(h.tree(root).root.resultArtifactId, null);
    assert.equal(h.s.getRole(h.employee.id).profile.modelRoute.model, "write");
  });
}

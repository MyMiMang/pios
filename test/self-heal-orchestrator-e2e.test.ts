import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ModelReceipt, Run, Task } from "@pios/contracts";
import { createPiWorkspaceConfig } from "@pios/pi-adapter";
import { toolFiles } from "@pios/platform";
import { createToolKit } from "@pios/tools";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { createWorkerWorktrees } from "../apps/desktop/worker-worktree.ts";
import { binding, chat, first, profile } from "./company-support.ts";
import { api, array, callTool, chatReply, configure, environment, model, obj, selection, server, until, type Json } from "./runtime-support.ts";
import { artifact, setup } from "./scenario.ts";

const spec = (title: string) => ({ title, instructions: "核对并交付", criteriaIds: ["facts"] });
const acceptance = [{ id: "facts", requirement: "核对材料", check: "读取结果" }];
const submit = (content: string) => ({ artifact: artifact(content) });
const states = (runs: Run[]) => runs.map(r => [r.state, r.failureKey]);
const okRun = [["succeeded", null]];

function turn(body: Json) {
  const messages = array(body.messages).map(obj);
  const input = obj(JSON.parse(String(messages[1]?.content)));
  return {
    input,
    children: array(input.children ?? []).map(obj),
    has: (s: string) => messages.some(m => m.role === "user" && String(m.content).includes(s)),
    replies: messages.filter(m => m.role === "tool").map(m => JSON.parse(String(m.content)) as unknown),
    sent: (name: string) => messages.flatMap(m => Array.isArray(m.tool_calls) ? m.tool_calls : [])
      .filter(c => obj(obj(c).function).name === name.replaceAll(".", "__")),
  };
}

type Turn = ReturnType<typeof turn>;
type Reply = Parameters<typeof chatReply>[0];
async function lab(t: TestContext, handler: (body: Json, res: Reply) => void | Promise<void>, withGit = false) {
  let close = async () => {};
  t.after(() => close());
  const { store: s, writer, runtime, f } = environment(t);
  let mockError: unknown;
  const mock = await server(t, async (body, res) => {
    try { await handler(body, res); }
    catch (error) { mockError = error; throw error; }
  });
  await configure(runtime, api(mock.url, "openai", setup.allowedModels.map(p => model(p.model))));
  s.initializeCompany(setup);
  const dept = s.ownerCreateDepartment("核对组", "核对离线材料", profile("组长", selection({ model: "lead" })));
  const upstream = s.ownerHireRole(dept.id, dept.rev, { ...profile("上游专员", selection({ model: "write" })),
    toolCaps: withGit ? ["pi.write", "pi.read"] : ["text.count"] });
  const downstream = s.ownerHireRole(dept.id, s.getDepartment(dept.id).rev,
    { ...profile("下游专员", selection({ model: "design" })), toolCaps: ["pi.read"] });
  const dir = join(realpathSync(f.testBase), "repo");
  mkdirSync(dir);
  const workspace = createPiWorkspaceConfig(writer);
  workspace.set(dir);
  const workspaces = createMissionWorkspaces(writer.root, workspace);
  workspaces.bindForDepartment(dept.id, dept.name, dir, false);
  const worktrees = createWorkerWorktrees(writer.root, workspace, workspaces, id => s.getRole(id).departmentId);
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  if (withGit) {
    git("init", "-b", "main");
    git("config", "user.name", "PiOS Test");
    git("config", "user.email", "pios-test@example.invalid");
    writeFileSync(join(dir, "result.txt"), "before\n");
    git("add", "result.txt");
    git("commit", "-m", "base");
  }
  const kit = createToolKit(toolFiles(writer), s), learning = createLearning(s);
  const approvals = createChatApprovals(s, () => {});
  const chatTools = withGit ? createChatTools(writer.root, s, workspace, approvals, learning, {}, kit.imports,
    undefined, ctx => worktrees.worktreePathForRun(ctx.runId) ?? workspaces.dirForMission(ctx.missionId) ?? dir,
    undefined, undefined, undefined, workspaces, worktrees) : undefined;
  const o = createCompanyOrchestrator(s, runtime, [], kit, learning, undefined, {
    ...(chatTools ? { workspace, missionWorkspaces: workspaces, worktrees, chatTools, approvals } : {}),
    selfHeal: { backoffMs: [5, 10], ghostIdleMs: 10, ghostCooldownMs: 10 },
  });
  close = o.close;
  const root = s.openMission(chat(s, "端到端自愈").id, { title: "执行自愈", goal: "核对并交付", hardConstraints: [], acceptance,
    assignments: [{ department: { reuse: dept.id }, task: spec("部门任务") }] });
  const tree = () => s.getMissionTree(root.id);
  const head = first(tree().tasks);
  const events = (kind: string) => s.getEventsAfter(0, 500).events.filter(e => e.missionId === root.id && e.kind === kind);
  const runs = (task?: Task) => tree().runs.filter(r => task ? r.target.kind === "task" && r.target.taskId === task.id : r.target.kind === "mission");
  const wait = async (check: () => boolean) => {
    try { await until(() => { if (mockError) throw mockError; return check(); }, 15000); }
    catch (error) { throw mockError ?? new Error(JSON.stringify({
      runs: tree().runs.map(r => [r.modelSnapshot.model, r.state, r.failureKey]),
      incidents: tree().incidents.map(i => [i.failureKey, i.detail]),
    }), { cause: error }); }
  };
  const completed = async () => { await wait(() => tree().root.controlState === "completed"); await o.whenIdle(); };
  return { s, o, root, tree, head, upstream, downstream, runs, events, wait, completed, dir, git, worktrees };
}

function review(res: Reply, v: Turn, child: Json, lead: boolean) {
  const result = obj(child.result);
  if (lead && !v.sent("artifact.review").length) return callTool(res, "artifact.review", { id: result.id, note: "核对证据" }, "evidence");
  return callTool(res, "task.review", { taskId: child.id, expectedRev: child.rev, decision: "pass", note: "验收通过" }, "pass");
}

function finish(res: Reply, v: Turn, lead: boolean) {
  return callTool(res, lead ? "task.report" : "mission.complete", { result: obj(first(v.children).result).id }, "finish");
}

function leadOrClose(res: Reply, v: Turn, lead: boolean, roleId: string, nudge = false) {
  if (lead && !v.children.length) {
    if (!v.replies.length) return callTool(res, "staffing.assign", { assignments: [{ roleId, task: spec("专员任务") }] });
    assert(!v.has("请调用 task.report"), "已派工的组长可合法退场");
    return chatReply(res, "已派工，等待专员");
  }
  const waiting = v.children.find(c => c.state === "review" && !v.sent("task.review").length);
  if (waiting) return review(res, v, waiting, lead);
  const tool = lead ? "task.report" : "mission.complete";
  if (nudge && !v.has(`请调用 ${tool}`)) return chatReply(res, "核对完毕（忘了收尾）");
  finish(res, v, lead);
}

test("A2 实际模型会话：专员、组长、总控同次尝试收到催办并交付", async t => {
  const nudged = new Set<string>();
  const h = await lab(t, (body, res) => {
    const v = turn(body), role = String(body.model);
    if (role === "write") {
      if (!v.has("请调用 artifact.submit")) return chatReply(res, "专员先给出总结");
      nudged.add(role);
      return callTool(res, "artifact.submit", submit("完整证据"));
    }
    if (v.has(`请调用 ${role === "lead" ? "task.report" : "mission.complete"}`)) nudged.add(role);
    leadOrClose(res, v, role === "lead", h.upstream.id, true);
  });
  h.o.scheduleMission(h.root.id);
  await h.completed();
  assert.deepEqual([...nudged], ["write", "lead", "chat"]);
  assert.equal(h.tree().runs.filter(r => r.target.kind !== "chat").length, 4); // 组长先派工 yield，再做验收
  assert(h.tree().runs.every(r => r.state === "succeeded" && r.failureKey === null));
});

for (const recover of [true, false]) test(`A2 终审 missing_delivery：${recover ? "收到续跑简报后结项" : "两次续跑用尽即熔断"}`, async t => {
  const histories: string[] = [], nudges = new Map<string, number>();
  const h = await lab(t, (body, res) => {
    const v = turn(body);
    if (body.model === "lead") return leadOrClose(res, v, true, h.upstream.id);
    if (body.model === "write") return callTool(res, "artifact.submit", submit("终审材料"));
    const run = h.runs().find(r => r.state === "running");
    assert(run);
    if (v.input.selfHealContext) {
      assert.match(String(v.input.selfHealContext), /missing_delivery/);
      if (!histories.includes(run.id)) histories.push(run.id);
      if (recover) return finish(res, v, false);
    }
    const waiting = v.children.find(c => c.state === "review" && !v.sent("task.review").length);
    if (waiting) return review(res, v, waiting, false);
    if (v.has("请调用 mission.complete")) nudges.set(run.id, (nudges.get(run.id) ?? 0) + 1);
    chatReply(res, "仍然只给结论");
  });
  h.o.scheduleMission(h.root.id);
  if (recover) await h.completed();
  else await h.wait(() => h.events("run.self_heal_exhausted").length === 1);
  h.o.sweepWatchdog(Date.now() + 60_000);
  await h.o.whenIdle();
  const run = first(h.runs());
  assert.equal(nudges.get(run.id), 2);
  assert.equal(histories.length, recover ? 1 : 2);
  assert.deepEqual(h.events("mission.closure_retried").map(e => e.payload.by), recover ? ["system"] : ["system", "system"]);
  assert.deepEqual(states(h.runs()), recover ? [["failed", "missing_delivery"], ...okRun] : Array.from({ length: 3 }, () => ["failed", "missing_delivery"]));
  assert(h.runs().every(r => r.missionEpoch === run.missionEpoch && r.targetRev === run.targetRev));
  if (!recover) assert.equal(first(h.events("run.self_heal_exhausted")).payload.escalateTo, "executive");
});

test("A2 watchdog：已交接、无运行或待批的静默项目被巡检唤醒", async t => {
  const h = await lab(t, (body, res) => {
    if (body.model === "write") return callTool(res, "artifact.submit", submit("被唤醒的材料"));
    leadOrClose(res, turn(body), body.model === "lead", h.upstream.id);
  });
  const seed = h.s.startRun({ kind: "task", taskId: h.head.id, expectedEpoch: h.root.epoch, expectedRev: h.head.rev });
  h.s.staffAndAssign(seed.id, [{ roleId: h.upstream.id, task: spec("静默待执行") }]);
  const selected = seed.modelSnapshot, usage = { inputTokens: null, outputTokens: null };
  const fast = { requested: selected.fast, dispatched: false, observed: "standard" } as const;
  const receipt: ModelReceipt = { route: { selected, sent: selected, transport: "test", providerReportedModel: selected.model, fast,
    accountScope: "test-profile" as ModelReceipt["route"]["accountScope"], accountGeneration: 0,
    endpointRef: "test-endpoint" as ModelReceipt["route"]["endpointRef"] }, usage, calls: 1,
    observations: [{ reportedModel: selected.model, fast, usage }] };
  h.s.settleModelRun(seed.id, { text: "已派工", receipt }, { type: "yield" });
  assert.equal(h.tree().root.controlState, "active");
  assert(h.tree().runs.every(r => r.state === "succeeded"));
  assert(!h.tree().approvals.some(a => a.state === "pending"));
  h.o.sweepWatchdog(Date.now() + 60_000);
  assert.equal(first(h.events("mission.ghost_wakeup")).payload.by, "system");
  await h.completed();
  assert.equal(h.events("mission.ghost_wakeup").length, 1);
});

for (const recover of [true, false]) test(`A3 黄牌与 tool_spin：${recover ? "第二次自愈接续已有草稿" : "两次自愈用尽升级组长"}`, async t => {
  const warned = new Set<string>(), contexts = new Set<string>();
  const h = await lab(t, (body, res) => {
    const v = turn(body);
    if (body.model !== "write") {
      if (body.model === "lead" && v.children.some(c => c.state === "failed")) {
        assert.equal(h.events("run.self_heal_exhausted").length, 1, "退避结束前不打扰组长");
        const incident = first(h.tree().incidents.filter(i => i.failureKey === "tool_spin" && i.state !== "resolved"));
        return v.replies.length ? chatReply(res, "已升级熔断") : callTool(res, "incident.escalate", {
          incidentId: incident.id, target: "executive", summary: "两次自动续跑仍陷入空转，交由总控查看",
        });
      }
      if (!recover && body.model === "chat") {
        const incident = first(h.tree().incidents.filter(i => i.failureKey === "tool_spin" && i.state !== "resolved"));
        return v.replies.length ? chatReply(res, "已交老板复核") : callTool(res, "incident.escalate", {
          incidentId: incident.id, target: "owner", summary: "熔断完成，交由老板复核",
        });
      }
      return leadOrClose(res, v, body.model === "lead", h.upstream.id);
    }
    const worker = first(h.tree().tasks.filter(c => c.depth === 2));
    const run = h.runs(worker).find(r => r.state === "running");
    assert(run);
    const failed = h.runs(worker).filter(r => r.state === "failed");
    if (failed.length) {
      const previous = failed.at(-1)!;
      const draft = first(h.tree().artifacts.filter(a => a.runId === previous.id && a.kind === "draft"));
      assert.match(String(v.input.selfHealContext), /tool_spin/);
      assert(String(v.input.selfHealContext).includes(draft.id));
      contexts.add(run.id);
    }
    if (recover && failed.length === 2) return callTool(res, "artifact.submit", submit("第二次自愈完成"));
    if (!v.replies.length) return callTool(res, "artifact.submit", { artifact: { ...artifact("已有进展"), kind: "draft" } }, "draft");
    if (v.replies.some(r => obj(r)._piosSpinWarning)) {
      const warning = obj(obj(first(v.replies.filter(r => obj(r)._piosSpinWarning)))._piosSpinWarning);
      assert.equal(warning.level, "yellow");
      assert(String(warning.hint).length > 0);
      warned.add(run.id);
    }
    callTool(res, "text.count", { text: "反复核对同一内容" }, `spin-${v.replies.length}`);
  });
  h.o.scheduleMission(h.root.id);
  if (recover) await h.completed();
  else {
    await h.wait(() => h.events("run.self_heal_exhausted").some(e => e.payload.failureKey === "tool_spin"));
    await h.o.whenIdle();
    h.o.sweepWatchdog(Date.now() + 60_000);
    await h.o.whenIdle();
  }
  const worker = first(h.tree().tasks.filter(c => c.depth === 2));
  assert.deepEqual(states(h.runs(worker)), [["failed", "tool_spin"], ["failed", "tool_spin"], recover ? okRun[0] : ["failed", "tool_spin"]]);
  assert.equal(warned.size, recover ? 2 : 3);
  assert.equal(contexts.size, 2);
  assert.deepEqual(h.events("run.self_heal_scheduled").map(e => e.payload.by), ["system", "system"]);
  const exhausted = h.events("run.self_heal_exhausted").filter(e => e.payload.failureKey === "tool_spin");
  assert.equal(exhausted.length, recover ? 0 : 1);
  if (!recover) {
    assert.equal(first(exhausted).payload.escalateTo, "head");
    assert.equal(h.tree().root.controlState, "active");
    assert(!h.tree().incidents.some(i => i.kind === "policy_violation"));
  }
});

test("A4 Git：上游正式交付、组长检查后快合，下游才拿到含上游改动的工作树", async t => {
  let original = "", downstreamBase = "";
  const h = await lab(t, (body, res) => {
    const v = turn(body);
    if (body.model === "write") {
      if (!v.replies.length) return callTool(res, "pi.write", { path: "result.txt", content: "after upstream\n" });
      assert.equal(readFileSync(join(h.dir, "result.txt"), "utf8"), "before\n");
      return callTool(res, "artifact.submit", submit("上游写入完成"), "upstream");
    }
    if (body.model === "design") {
      const upstream = first(h.tree().tasks.filter(c => c.spec.title === "上游"));
      assert.equal(upstream.state, "passed");
      assert(h.worktrees.forTask(upstream.id)?.merged);
      const git = obj(v.input.gitWorkspace);
      downstreamBase = String(git.baseCommit);
      assert.notEqual(downstreamBase, original);
      assert.equal(downstreamBase, h.git("rev-parse", "HEAD"));
      if (!v.replies.length) return callTool(res, "pi.read", { path: "result.txt" });
      assert.match(JSON.stringify(v.replies[0]), /after upstream/);
      return callTool(res, "artifact.submit", submit("读到了上游内容"), "downstream");
    }
    if (body.model !== "lead") return leadOrClose(res, v, false, h.upstream.id);
    if (!v.children.length) {
      if (!v.replies.length) return callTool(res, "staffing.assign", { assignments: [
        { roleId: h.upstream.id, task: spec("上游") }, { roleId: h.downstream.id, task: spec("下游") },
      ] });
      if (v.replies.length === 1) {
        const [up, down] = array(v.replies[0]).map(obj);
        return callTool(res, "task.depend", { prerequisite: up!.id, dependent: down!.id }, "dep");
      }
      return chatReply(res, "已设置依赖");
    }
    const waiting = v.children.find(c => c.state === "review" && !v.sent("task.review").length);
    if (waiting) {
      if (waiting.title === "上游") {
        const down = first(h.tree().tasks.filter(c => c.spec.title === "下游"));
        assert.deepEqual(h.runs(down), []);
        assert.equal(h.git("rev-parse", "HEAD"), original);
        if (!v.sent("task.git_diff").length) return callTool(res, "task.git_diff", { taskId: waiting.id }, "diff");
        assert.deepEqual(obj(v.replies[0]).changedFiles, ["result.txt"]);
      }
      return review(res, v, waiting, true);
    }
    if (v.children.some(c => c.state === "queued" || c.state === "running")) {
      assert(v.replies.some(r => obj(r).autoMerge && obj(obj(r).autoMerge).merged === true));
      return chatReply(res, "已快合，等待下游");
    }
    finish(res, v, true);
  }, true);
  original = h.git("rev-parse", "HEAD");
  h.o.scheduleMission(h.root.id);
  await h.wait(() => h.tree().approvals.some(a => a.state === "pending"));
  const write = first(h.tree().approvals.filter(a => a.state === "pending"));
  assert.equal(write.kind, "tool");
  assert.match(write.action, /pi\.write/);
  h.o.respondApproval({ ...binding(write), decision: "approve" });
  await h.completed();
  assert.equal(h.git("rev-parse", "HEAD"), downstreamBase);
  assert.equal(readFileSync(join(h.dir, "result.txt"), "utf8"), "after upstream\n");
  assert(h.tree().runs.every(r => r.state === "succeeded"));
});

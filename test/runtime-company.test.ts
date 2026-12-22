import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import { openCompany } from "@pios/company";
import { createPiDirectPerform } from "@pios/pi-adapter";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import type { HostTool } from "../apps/desktop/tool-definitions.ts";
import { binding, first, rejects } from "./company-support.ts";
import { array, callTool, configure, environment, obj, until, type Json } from "./runtime-support.ts";
import { artifact, scenario, setup, type Scenario } from "./scenario.ts";

async function company(t: TestContext, opts: Scenario, extra: HostTool[] = []) {
  const mock = await scenario(t, opts);
  const h = environment(t, opts.skipReview ? { runtime: { directPerform: createPiDirectPerform() } } : {});
  await configure(h.runtime, mock.definition);
  const s = h.store;
  s.initializeCompany(setup);
  const host = createCompanyOrchestrator(s, h.runtime, extra);
  const post = (content: string) => host.submitMessage({ clientId: content, content });
  const root = (title: string) => first(s.getConsoleSnapshot().missions.filter(m => m.title === title));
  return { ...h, s, mock, host, post, root };
}

test("真实三层调度：幂等收件、总经理任命、两款员工模型、受控工具、合并复核、正式交付及重开不重派", async t => {
  const { s, f, host, post, mock } = await company(t, { two: true });
  const initial = post("年度材料");
  assert.deepEqual(post("年度材料"), initial);
  assert.equal(mock.received.length, 0);
  assert.equal(s.getMessageResult(initial.id).runs[0]?.state, "queued");
  rejects("conflict", () => host.submitMessage({ clientId: "年度材料", content: "new" }));
  await host.whenIdle();
  const snap = s.getConsoleSnapshot();
  const message = s.getMessageResult(initial.id);
  assert.equal(message.outputs.length, 2, JSON.stringify(message.runs));
  const id = first(message.outputs).missionId!;
  assert.equal(message.outputs.at(-1)?.messageId, initial.id);
  assert.equal(message.outputs.at(-1)?.missionId, id);
  const tree = s.getMissionTree(id);
  assert.equal(tree.root.controlState, "completed", JSON.stringify(tree.runs.map(r => [r.target, r.state, r.failureKey])));
  assert.deepEqual(tree.tasks.map(x => x.depth), [1, 2, 2]);
  assert(tree.tasks.every(x => x.state === "passed" && x.resultArtifactId));
  assert.equal(tree.reviews.length, 3);
  assert.equal(tree.artifacts.length, 2);
  const administration = mock.received.find(req => req.model === "lead")!;
  const policy = String(obj(array(administration.messages)[0]).content);
  assert.match(policy, /exactThinkingLevels/);
  assert.match(policy, /text\.count/);
  assert(!policy.includes(mock.url) && !policy.includes("local-only"));
  const finalTurn = obj(JSON.parse(String(obj(array(mock.received.at(-1)!.messages)[1]).content)));
  assert.equal(obj(obj(first(array(finalTurn.children))).owner).id, first(s.getDepartmentViews()).headRoleId);
  assert(tree.artifacts.every(x => x.verificationLevel === "peer_reviewed"));
  assert.equal(tree.outputs.length, 6);
  assert.deepEqual([...new Set(tree.outputs.map(o => o.receipt.route.sent.model))].sort(), ["chat", "design", "lead", "write"]);
  assert.equal(new Set(tree.runs.map(r => r.execSessionId)).size, tree.runs.length);
  assert.equal(tree.runs.filter(r => r.target.kind === "mission").length, 1);
  assert.equal(snap.recent.length, 1);
  assert.equal(Buffer.from(s.exportArtifact(first(snap.recent).id)).toString(), "年度材料-design");
  const deltas = host.streamAfter(0);
  assert(deltas.frames.some(x => x.kind === "delta" && x.text === "已安排"));
  assert.equal(host.streamAfter(deltas.nextCursor).frames.length, 0);
  const before = mock.received.length;
  assert.deepEqual(post("年度材料"), initial);
  await host.whenIdle();
  assert.equal(mock.received.length, before);
  await host.close();
  s.close();
  const reopened = openCompany(f);
  try {
    assert.deepEqual(reopened.getMissionTree(id), tree);
    assert.deepEqual(reopened.getMessageResult(initial.id), message);
  } finally { reopened.close(); }
});

test("依赖有向图：先交子项并复核，再开启第二项；空等的主管不长期占用槽位", async t => {
  const { s, host, post } = await company(t, { two: true, ordered: true, worker(goal, model, _res, _out, prompt) {
    const facts = array(prompt.prerequisites);
    if (model === "design") assert.deepEqual(facts, []);
    else {
      assert.equal(facts.length, 1);
      assert.equal(obj(obj(facts[0]).result).preview, goal + "-design");
      assert(!("team" in prompt));
    }
    return false;
  } });
  const m = post("依赖项目");
  await host.whenIdle();
  const tree = s.getMissionTree(first(s.getMessageResult(m.id).outputs).missionId!);
  assert.equal(tree.root.controlState, "completed", JSON.stringify(tree.runs.map(r => r.failureKey)));
  const dep = first(tree.dependencies);
  const events = s.getEventsAfter(0).events;
  const passed = first(events.filter(e => e.kind === "task.passed" && e.entityId === dep.prerequisite));
  const next = first(events.filter(e => e.kind === "run.queued" && e.payload.targetId === dep.dependent));
  assert(passed.seq < next.seq);
  assert.equal(s.getConsoleSnapshot().running.length, 0);
  await host.close();
});

test("真实双流：同部门同员工并行，停 A 当场断开且重开不复活，B 可完成；A 忙时主台独立直答", async t => {
  const sockets = new Map<string, ServerResponse>(), lost = new Set<string>();
  const options: Scenario = { worker(goal, _name, res) {
    if (goal === "seed") return false;
    sockets.set(goal, res);
    res.on("close", () => lost.add(goal));
    return true;
  } };
  const { s, f, host, post, root } = await company(t, options);
  post("seed");
  await host.whenIdle();
  options.reuse = first(s.getDepartmentViews()).id;
  post("A"); post("B");
  await until(() => sockets.size === 2);
  const a = root("A"), b = root("B");
  const employee = (id: typeof a.id) => first(s.getMissionTree(id).runs.filter(r => r.state === "running"));
  const one = employee(a.id), two = employee(b.id);
  assert.equal(one.roleId, two.roleId);
  assert.notEqual(one.execSessionId, two.execSessionId);
  assert.notEqual(one.workspace, two.workspace);
  const question = post("问今天");
  await until(() => s.getMessageResult(question.id).outputs.length === 1);
  assert.equal(first(s.getMessageResult(question.id).outputs).text, "主台答复");
  const paused = host.pauseMission(a.id, a.epoch);
  assert.deepEqual(paused.draining.map(x => x.execSessionId), [one.execSessionId]);
  rejects("conflict", () => s.finishRun(one.id));
  await until(() => lost.has("A") && s.getMission(a.id).controlState === "paused");
  assert(!lost.has("B"));
  assert.equal(s.getRun(two.id).state, "running");
  callTool(sockets.get("B")!, "artifact.submit", { artifact: artifact("B-write") });
  await host.whenIdle();
  assert.equal(s.getMission(b.id).controlState, "completed");
  assert.equal(s.listArtifacts(a.id).length, 0);
  assert.equal(s.getRun(one.id).state, "paused");
  await host.close();
  s.close();
  const after = openCompany(f);
  try {
    assert.equal(after.getMission(a.id).controlState, "paused");
    assert.equal(after.getMission(b.id).controlState, "completed");
    assert.equal(after.getConsoleSnapshot().running.length, 0);
  } finally { after.close(); }
});

test("员工伪造管理请求：注册层不展示、真实返回被拒、没有新增员工，根事项关闭派发", async t => {
  const { s, host, post } = await company(t, { worker(_goal, _model, res) {
    callTool(res, "staffing.assign", { assignments: [] });
    return true;
  } });
  const m = post("不能越权");
  await host.whenIdle();
  const tree = s.getMissionTree(first(s.getMessageResult(m.id).outputs).missionId!);
  assert.equal(tree.root.controlState, "paused");
  assert.equal(tree.runs.at(-1)?.failureKey, "tool_denied");
  assert.equal(first(s.getDepartmentViews()).specialists.length, 1);
  assert.equal(tree.artifacts.length, 0);
  await host.close();
});

test("审批等待与已领票的动作分别暂停：未领票作废、无终态动作进入待核实、不能盲目恢复", async t => {
  let starts = 0;
  const tool: HostTool = {
    name: "example.export", description: "离线模拟导出", inputSchema: { type: "object", properties: {}, required: [] },
    authorization: () => ({ kind: "tool", action: { summary: "模拟导出材料", parameters: {} } }),
    execute(ctx) {
      starts++;
      return new Promise((_resolve, reject) => ctx.abortSignal.addEventListener("abort", () => reject(new Error("uncertain"))));
    },
  };
  const { s, host, post, root } = await company(t, { capability: tool.name, worker(_goal, _model, res) {
    callTool(res, tool.name, {});
    return true;
  } }, [tool]);
  post("授权测试");
  await until(() => !!s.getConsoleSnapshot().waiting.length);
  const a = root("授权测试");
  const old = first(s.getConsoleSnapshot().waiting);
  assert.deepEqual(old.originPath, ["授权测试", "内容部", "主管", "write", "loop / write", "模拟导出材料"]);
  host.pauseMission(a.id, a.epoch);
  await host.whenIdle();
  assert.equal(starts, 0);
  rejects("conflict", () => host.respondApproval({ ...binding(old), decision: "approve" }));
  const resumed = host.resumeMission(a.id, s.getMission(a.id).epoch);
  await until(() => !!s.getConsoleSnapshot().waiting.length);
  const current = first(s.getConsoleSnapshot().waiting);
  assert.notEqual(old.runId, current.runId);
  host.respondApproval({ ...binding(current), decision: "approve" });
  await until(() => starts === 1);
  host.pauseMission(a.id, resumed.epoch);
  await host.whenIdle();
  const tree = s.getMissionTree(a.id);
  assert.equal(first(tree.unresolvedEffects).runId, current.runId);
  assert(obj(tree.approvals.at(-1)).consumedAt);
  rejects("conflict", () => host.resumeMission(a.id, tree.root.epoch));
  s.confirmEffects(a.id, tree.root.epoch, current.runId, "另行核对，尚未导出");
  assert.equal(s.getMissionTree(a.id).unresolvedEffects.length, 0);
  await host.close();
});

test("临时问答只发本次输入与安全规则，不附带岗位人设、团队、上一条回复或工具", async t => {
  const { s, host, mock, post } = await company(t, {});
  const prior = post("问常规消息哨兵");
  await host.whenIdle();
  const temp = host.submitMessage({ clientId: "once", content: "问独立问题", ephemeral: true });
  await host.whenIdle();
  const sent = first(mock.received.slice(1));
  assert.equal(mock.received.length, 2);
  assert.equal(sent.tools, undefined);
  assert.match(JSON.stringify(sent), /问独立问题/);
  assert.doesNotMatch(JSON.stringify(sent), /哨兵|只按事实报告|核对要求|上次答复|主台答复|allowedModels|persona|responsibilities/);
  assert.equal(first(s.getMessageResult(temp.id).outputs).text, "主台答复");
  rejects("denied", () => host.submitMessage({ clientId: "mixed", content: "复用", ephemeral: true, replyToId: prior.id }));
  rejects("denied", () => host.submitMessage({ clientId: "follow", content: "复用", replyToId: temp.id }));
  assert.equal(s.getConsoleSnapshot().missions.length, 0);
  await host.close();
});

test("后台十一席均占用仍可独立问答；关停释放执行槽并保留可续跑工作", async t => {
  const held = new Map<string, ServerResponse>();
  const opts: Scenario = { worker(goal, _name, res) {
    if (goal === "seed") return false;
    held.set(goal, res);
    return true;
  } };
  const { s, f, host, post, root } = await company(t, opts);
  let pausedId: ReturnType<typeof root>["id"] | undefined;
  let oldRunIds: readonly ReturnType<typeof s.getRun>["id"][] = [];
  try {
    post("seed");
    await host.whenIdle();
    opts.reuse = first(s.getDepartmentViews()).id;
    for (let i = 1; i <= 11; i++) post("长任务" + i);
    await until(() => held.size === 11, 8500);
    const sessions = s.getConsoleSnapshot().running.filter(r => r.state === "running");
    assert.equal(new Set(sessions.map(r => r.roleId)).size, 1);
    assert.equal(new Set(sessions.map(r => r.execSessionId)).size, 11);
    oldRunIds = sessions.map(r => r.id);
    const queue = post("等空位");
    await until(() => !!s.getMessageResult(queue.id).outputs.length);
    const interactive = post("问我还在吗");
    await until(() => !!s.getMessageResult(interactive.id).outputs.length);
    assert.equal(first(s.getMessageResult(interactive.id).outputs).text, "主台答复");
    const queued = root("等空位");
    pausedId = queued.id;
    const tree = s.getMissionTree(queued.id);
    assert(tree.runs.some(r => r.state === "queued"));
    assert.equal(host.pauseMission(queued.id, queued.epoch).draining.length, 0);
    assert.equal(held.size, 11);
    assert.equal(s.getMission(queued.id).controlState, "paused");
  } finally { await host.close(); }
  await until(() => [...held.values()].every(res => res.destroyed));
  assert(oldRunIds.every(id => s.getRun(id).state === "cancelled"));
  const replacement = s.getConsoleSnapshot().running;
  assert.equal(replacement.length, 11);
  assert(replacement.every(r => r.state === "queued" && !oldRunIds.includes(r.id)));
  assert.equal(s.listActiveHeartbeats().length, 0);
  assert.equal(s.getConsoleSnapshot().missions.filter(m => m.controlState === "active").length, 11);
  assert(pausedId);
  assert.equal(s.getMission(pausedId).controlState, "paused");
  s.close();
  const reopened = openCompany(f);
  try {
    assert.deepEqual(reopened.schedulingWork().queued, replacement.map(r => r.id));
    assert.equal(reopened.getMission(pausedId).controlState, "paused");
  } finally { reopened.close(); }
});

test("半程暂停：一名员工已交待审、另一名在飞。恢复只续未交任务，新主管可复核旧成品，旧句柄不能写", async t => {
  let ready = false;
  let waiting = false;
  const { s, host, post, root } = await company(t, { two: true, worker(_goal, name) {
    if (name !== "write" || ready) return false;
    waiting = true;
    return true;
  } });
  try {
    post("半程");
    await until(() => waiting && s.getConsoleSnapshot().tasks.some(task => task.state === "review"));
    const m = root("半程");
    const before = s.getMissionTree(m.id);
    const draft = first(before.artifacts);
    const prior = first(before.runs.filter(r => r.target.kind === "task" && r.roleId === first(s.getDepartmentViews()).headRoleId));
    assert.equal(draft.verificationLevel, "checked");
    const stop = host.pauseMission(m.id, m.epoch);
    assert.equal(stop.draining.length, 1);
    await host.whenIdle();
    rejects("conflict", () => s.verifyArtifact(draft.id, { level: "owner_accepted", note: "暂停时不能改" }));
    ready = true;
    host.resumeMission(m.id, stop.mission.epoch);
    rejects("conflict", () => s.verifyArtifact(draft.id, { level: "peer_reviewed", note: "迟到", reviewerRunId: prior.id }));
    await host.whenIdle();
    const done = s.getMissionTree(m.id);
    assert.equal(done.root.controlState, "completed", JSON.stringify(done.runs.map(r => [r.state, r.failureKey])));
    assert.equal(done.artifacts.length, 2);
    assert.equal(first(done.artifacts.filter(a => a.id === draft.id)).verificationLevel, "peer_reviewed");
    assert.equal(done.runs.filter(r => r.target.kind === "task" && r.target.taskId === draft.taskId).length, 1);
  } finally { await host.close(); }
});

test("跳过内容核对的复核被拒，模型收到可纠正错误后能在原尝试内补审并交付", async t => {
  let rejected: { feedback: Json; correct: () => void } | undefined;
  const { s, host, post, root } = await company(t, { skipReview(feedback, correct) { rejected = { feedback, correct }; } });
  try {
    post("不得跳过审查");
    await until(() => rejected !== undefined);
    assert(rejected);
    assert.equal(rejected.feedback.ok, false);
    assert.equal(rejected.feedback.recoverable, true);
    assert.match(String(rejected.feedback.error), /核对.*产物/);
    const tree = s.getMissionTree(root("不得跳过审查").id);
    assert.equal(tree.root.controlState, "active");
    assert.equal(first(tree.tasks.filter(task => task.depth === 2)).state, "review");
    assert.equal(first(tree.artifacts).verificationLevel, "checked");
    assert.equal(tree.reviews.length, 0);
    assert.equal(s.getConsoleSnapshot().recent.length, 0);
    const review = first(tree.runs.filter(run => run.state === "running"));
    rejected.correct();
    await host.whenIdle();
    assert.equal(s.getRun(review.id).state, "succeeded");
    assert.equal(s.getMission(tree.root.id).controlState, "completed");
  } finally { await host.close(); }
});

test("补充指令唤醒组长、不打断执行中的员工，不生成前台模型问答", async t => {
  let worker: ServerResponse | undefined;
  const { s, host, post, root, mock } = await company(t, { worker(_goal, _model, res) { worker = res; return true; } });
  try {
    post("合流");
    await until(() => !!worker);
    const a = root("合流");
    const note = host.submitMessage({ clientId: "extra", content: "结果需要注明来源", targetMissionId: a.id, expectedEpoch: a.epoch });
    const received = s.getMessageResult(note.id);
    assert.equal(received.supplementReceipt?.missionId, a.id);
    assert.deepEqual(received.runs, []);
    assert.deepEqual(received.outputs, []);
    const tree = () => s.getMissionTree(a.id);
    await until(() => Object.values(tree().supplements?.consumedByTarget ?? {}).includes(received.supplementReceipt?.cursor ?? 0));
    assert(tree().runs.some(r => r.modelSnapshot.model === "write" && r.state === "running"));
    const head = mock.received.find(r => r.model === "lead" && JSON.stringify(r.messages).includes("结果需要注明来源"));
    assert(head);
    callTool(worker!, "artifact.submit", { artifact: artifact("合流-write") });
    await host.whenIdle();
    assert.equal(s.getMission(a.id).controlState, "completed");
    assert.equal(tree().runs.filter(r => r.target.kind === "mission").length, 1);
  } finally { await host.close(); }
});

test("终审途中收到补充时保留项目，下一轮验收读到补充，独立对话不阻塞", async t => {
  let finish: (() => void) | undefined;
  const { s, host, post, root, mock } = await company(t, { final(_goal, res, id) {
    if (finish) return false;
    finish = () => callTool(res, "mission.complete", { result: id });
    return true;
  } });
  try {
    const source = post("终审");
    await until(() => !!finish);
    const a = root("终审");
    const extra = host.submitMessage({ clientId: "in-review", content: "多核对一处来源", targetMissionId: a.id, expectedEpoch: a.epoch });
    assert.equal(s.getMessageResult(extra.id).supplementReceipt?.missionId, a.id);
    const independent = post("问另一个问题");
    await until(() => s.getMessageResult(independent.id).outputs.length === 1);
    finish!();
    await host.whenIdle();
    const tree = s.getMissionTree(a.id);
    assert.equal(tree.root.controlState, "completed");
    assert.equal(tree.runs.filter(r => r.target.kind === "mission" && r.state === "succeeded").length, 2);
    const final = s.getMessageResult(source.id).outputs;
    assert.equal(final.length, 2);
    assert(final.at(-1)?.runId !== tree.runs.find(r => r.target.kind === "mission")?.id);
    assert(mock.received.some(r => r.model === "chat" && JSON.stringify(r.messages).includes("多核对一处来源")));
  } finally { await host.close(); }
});

test("真实三层返工：主管退回、员工只见本单旧版与修改意见、原版不变、复核后只交新版", async t => {
  const { s, host, post } = await company(t, { returnFirst: true, worker(goal, _name, res, _outputs, prompt) {
    const current = obj(prompt.assignment);
    if (!current.reviewNote) return false;
    assert.equal(current.reviewNote, "增加核对依据");
    const prior = first(array(current.prior).map(obj));
    assert.equal(prior.preview, goal + "-write");
    callTool(res, "artifact.revise", { parentId: prior.id, artifact: artifact(goal + "-增加依据") }, "revise");
    return true;
  } });
  try {
    const initial = post("返工");
    await host.whenIdle();
    const id = first(s.getMessageResult(initial.id).outputs).missionId!;
    const tree = s.getMissionTree(id);
    assert.equal(tree.root.controlState, "completed", JSON.stringify(tree.runs.map(r => [r.state, r.failureKey])));
    assert.equal(tree.artifacts.length, 2);
    const [newer, older] = tree.artifacts;
    assert(newer && older);
    assert.equal(newer.parentArtifactId, older.id);
    assert.equal(newer.version, 2);
    assert.equal(newer.logicalId, older.logicalId);
    assert.equal(newer.verificationLevel, "peer_reviewed");
    assert.equal(first(s.getConsoleSnapshot().recent).id, newer.id);
    assert.equal(Buffer.from(s.exportArtifact(older.id)).toString(), "返工-write");
    assert.equal(Buffer.from(s.exportArtifact(newer.id)).toString(), "返工-增加依据");
    assert.deepEqual(tree.reviews.map(review => review.decision), ["return", "pass", "pass"]);
  } finally { await host.close(); }
});

test("总经理立项途中等待切号：旧代次完成本轮工具校验与结算，排队新消息不丢失且后继仅用新账号", async t => {
  let release: (() => void) | undefined;
  const { s, runtime, host, post, mock } = await company(t, { opening(send) { release = send; } });
  const before = await runtime.change({ kind: "account.put", expectedRevision: 2,
    account: { channel: "loop", id: "two", auth: "api_key", proxyId: null }, secret: "local-two" });
  const firstMessage = post("交接期间立项");
  await until(() => !!release);
  const switching = runtime.change({ kind: "account.select", channel: "loop", accountId: "two",
    expectedRevision: before.revision, drain: "wait" });
  const nextMessage = post("问后续");
  await new Promise<void>(resolve => setImmediate(resolve));
  const during = first(s.getMessageResult(nextMessage.id).runs).state;
  const beforeRelease = mock.received.length;
  release!();
  const after = await switching;
  await host.whenIdle();
  await host.close();
  const oldTurn = first(s.getMessageResult(firstMessage.id).outputs);
  assert.equal(during, "queued");
  assert.equal(beforeRelease, 1);
  assert.equal(oldTurn.receipt.route.accountGeneration, before.revision);
  const newTurn = first(s.getMessageResult(nextMessage.id).outputs);
  assert.equal(newTurn.text, "主台答复");
  assert.equal(newTurn.receipt.route.accountGeneration, after.revision);
  assert.notEqual(oldTurn.receipt.route.accountScope, newTurn.receipt.route.accountScope);
  const tree = s.getMissionTree(oldTurn.missionId!);
  assert.equal(tree.root.controlState, "completed");
  assert(tree.outputs.filter(o => o.runId !== oldTurn.runId).every(o =>
    o.receipt.route.accountScope === newTurn.receipt.route.accountScope &&
    o.receipt.route.accountGeneration === after.revision));
});

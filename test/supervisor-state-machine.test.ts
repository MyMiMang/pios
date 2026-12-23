import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { WATCHDOG } from "../apps/desktop/supervisor.ts";
import type { IncidentRecord, MissionTree, Run, Task } from "@pios/contracts";
import { RUN_LIMITS } from "@pios/contracts";
import { allowedTools } from "@pios/runtime";
import { action, binding, brief, chat, first, formation, harness, instruction, profile, rejects, start, taskRequest, worker } from "./company-support.ts";
import { api, array, callTool, chatReply, configure, environment, event, model, obj, selection, server, until } from "./runtime-support.ts";
import { artifact, setup } from "./scenario.ts";

const supervisory = ["task.retry", "task.reassign", "task.cancel_subtask", "incident.escalate", "incident.resolve"];
function batch(res: ServerResponse, calls: [string, Record<string, unknown>][]) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  event(res, { model: "lead", choices: [{ delta: { tool_calls: calls.map(([name, args], index) => ({
    id: `review-${index}`, index, function: { name: name.replaceAll(".", "__"), arguments: JSON.stringify(args) },
  })) }, finish_reason: "tool_calls" }] });
  res.end("data: [DONE]\n\n");
}
const child = (tree: MissionTree, title: string) => first(tree.tasks.filter(t => t.spec.title === title));
const taskRuns = (tree: MissionTree, task: Task) => tree.runs.filter(r => r.target.kind === "task" && r.target.taskId === task.id);

type Correction = "retry" | "reassign" | "cancel" | "escalate";
async function parallelProject(t: TestContext, correction: Correction, requiredBranch = false) {
  let closeOrchestrator: (() => Promise<void>) | undefined;
  t.after(() => closeOrchestrator?.());
  const h = environment(t);
  const s = h.store;
  s.initializeCompany(setup);
  let attemptsA = 0, wakes = 0, ownerReports = 0;
  let firstA: ServerResponse | undefined, healthyB: ServerResponse | undefined;
  const dependentRuns: string[] = [];
  const blockedReports: Record<string, unknown>[] = [];
  const mock = await server(t, (body, res) => {
    const rows = array(body.messages).map(obj);
    const input = obj(JSON.parse(String(rows[1]!.content)));
    const tools = array(body.tools ?? []).map(x => obj(obj(x).function).name);
    const results = rows.filter(x => x.role === "tool").map(x => JSON.parse(String(x.content)) as unknown);
    if (input.request) {
      const acceptance = [{ id: "facts", requirement: "核实事实", check: "可读" },
        ...(requiredBranch || correction === "escalate" ? [{ id: "sources", requirement: "提交来源", check: "有依据" }] : [])];
      return callTool(res, "mission.open", { mission: { title: "监管测试", goal: "交付报告", hardConstraints: [],
        acceptance, assignments: [{ department: formation().department && { name: "报告组", kind: "standing",
          charter: "报告", head: profile("主管", selection({ model: "lead" })) },
        task: instruction("统筹", acceptance.map(c => c.id)) }] } });
    }
    if (body.model === "design" || body.model === "write") {
      assert(!supervisory.some(n => tools.includes(n.replaceAll(".", "__"))));
      const assignment = obj(input.assignment);
      const title = String(assignment.title);
      if (title === "A" && ++attemptsA === 1) { firstA = res; return; }
      if (title === "B" && !healthyB) { healthyB = res; return; }
      if (title === "下游") dependentRuns.push(title);
      return callTool(res, "artifact.submit", { artifact: artifact("成品：" + title) });
    }
    const children = array(input.children).map(obj);
    const incidents = array(input.activeIncidents ?? []).map(obj);
    const lead = body.model === "lead";
    if (lead && !children.length) {
      if (!results.length) return callTool(res, "staffing.assign", { assignments: [
        { hire: profile("员工 A", selection({ model: "design" })), task: instruction("A", requiredBranch || correction === "escalate" ? ["sources"] : ["facts"]) },
        { hire: profile("员工 B", selection({ model: "write" })), task: instruction("B") },
        ...(requiredBranch ? [{ hire: profile("下游员工", selection({ model: "write" })), task: instruction("下游", ["sources"]) }] : []),
      ] });
      if (requiredBranch && results.length === 1) {
        const [a, , downstream] = array(results[0]).map(obj);
        return callTool(res, "task.depend", { prerequisite: a!.id, dependent: downstream!.id }, "dependency");
      }
      return chatReply(res, "已安排");
    }
    if (incidents.length && !results.length) {
      const i = first(incidents);
      assert.equal(i.kind, "run_failed");
      if (!lead) {
        ownerReports++;
        assert.equal(i.escalatedTo, "executive");
        return callTool(res, "incident.escalate", { incidentId: i.id, target: "owner", summary: "需老板决定" });
      }
      wakes++;
      assert.equal(i.taskId, first(children.filter(c => c.title === "A")).id);
      assert.equal(first(children.filter(c => c.title === "B")).state, "running");
      if (correction === "escalate")
        return callTool(res, "incident.escalate", { incidentId: i.id, target: "executive", summary: "请求总经理介入" });
      if (correction === "retry") return callTool(res, "task.retry", { taskId: i.taskId, note: "改用备用资料" });
      if (correction === "reassign") return callTool(res, "task.reassign", { taskId: i.taskId,
        roleId: obj(first(children.filter(c => c.title === "B")).owner).id, note: "由 B 接手" });
      return callTool(res, "task.cancel_subtask", { taskId: i.taskId, reason: "原分支无法交付" });
    }
    if (incidents.length && results.length) return chatReply(res, "已处置");
    const review = children.filter(c => c.state === "review");
    if (review.length && !results.length) return batch(res, review.flatMap(c => {
      const delivery = obj(c.result);
      const check: [string, Record<string, unknown>] = ["task.review",
        { taskId: c.id, expectedRev: c.rev, decision: "pass", note: "核对通过" }];
      return lead ? [["artifact.review", { id: delivery.id, note: "独立核对成品" }], check] : [check];
    }));
    if (lead && correction === "escalate" && children.some(c => c.state === "failed"))
      return chatReply(res, "已核对健康分支，等待上级处理失败分支");
    const last = obj(results.at(-1) ?? {});
    if (last.reason === "children_not_ready") {
      assert(requiredBranch && lead);
      blockedReports.push(last);
      return chatReply(res, "下游仍未完成，暂不能交付");
    }
    const result = obj(first(children.filter(c => c.result)).result).id;
    return callTool(res, lead ? "task.report" : "mission.complete", { result });
  });
  await configure(h.runtime, api(mock.url, "openai", setup.allowedModels.map(m => model(m.model))));
  const o = createCompanyOrchestrator(s, h.runtime);
  closeOrchestrator = o.close;
  o.submitMessage({ clientId: "supervisor-" + correction, content: "开始" });
  await until(() => !!firstA && !!healthyB);
  const missionId = first(s.getConsoleSnapshot().missions).id;
  const getTree = () => s.getMissionTree(missionId);
  const before = getTree();
  const initialA = child(before, "A");
  const initialB = child(before, "B");
  assert.equal(taskRuns(before, initialA)[0]?.state, "running");
  assert.equal(taskRuns(before, initialB)[0]?.state, "running");
  // A non-retryable provider rejection bypasses L1 so the lead must intervene.
  firstA!.writeHead(400, { "Content-Type": "application/json" });
  firstA!.end(JSON.stringify({ error: { message: "deterministic provider rejection" } }));
  await until(() => correction === "escalate"
    ? getTree().incidents.some(i => i.escalatedTo === "owner")
    : getTree().incidents.some(i => i.taskId === initialA.id && i.state === "resolved"));
  const recovered = getTree();
  assert.equal(recovered.root.controlState, "active");
  assert.equal(taskRuns(recovered, initialA)[0]?.state, "failed");
  assert.equal(taskRuns(recovered, initialB)[0]?.state, "running");
  assert.equal(wakes, 1);
  callTool(healthyB!, "artifact.submit", { artifact: artifact("成品：B") });
  await o.whenIdle();
  return { ...h, o, tree: getTree(), initialA, initialB, ownerReports, dependentRuns, attemptsA, blockedReports };
}

for (const correction of ["retry", "reassign", "cancel"] as const) {
  test(`a failed parallel worker does not stop its sibling; ${correction} permits verified completion`, async t => {
    const { tree, initialA, initialB, attemptsA } = await parallelProject(t, correction);
    const a = child(tree, "A"), b = child(tree, "B");
    assert.equal(tree.root.controlState, "completed");
    assert.equal(b.state, "passed");
    assert.equal(a.state, correction === "cancel" ? "cancelled" : "passed");
    assert.equal(a.id, initialA.id);
    assert.equal(a.ownerRoleId, initialA.ownerRoleId);
    assert.equal(a.effectiveOwnerRoleId, correction === "reassign" ? initialB.ownerRoleId : initialA.ownerRoleId);
    assert.equal(first(tree.incidents.filter(i => i.taskId === a.id)).state, "resolved");
    if (correction !== "cancel") {
      assert(a.rev > initialA.rev);
      const last = taskRuns(tree, a).at(-1);
      assert.equal(last?.roleId, a.effectiveOwnerRoleId);
      assert.equal(last?.targetRev, a.rev);
      assert.equal(attemptsA, 2);
    }
  });
}

test("cancelling required evidence blocks completion and leaves dependent work unstarted", async t => {
  const { tree, dependentRuns, blockedReports } = await parallelProject(t, "cancel", true);
  assert.equal(tree.root.controlState, "active");
  assert.equal(child(tree, "A").state, "cancelled");
  assert.equal(child(tree, "B").state, "passed");
  assert.equal(child(tree, "下游").state, "queued");
  assert.deepEqual(dependentRuns, []);
  assert.equal(taskRuns(tree, child(tree, "下游")).length, 0);
  assert.deepEqual(blockedReports, [{ ok: false, reason: "children_not_ready", error: "Children unfinished" }]);
  assert(taskRuns(tree, child(tree, "统筹")).every(r => r.state === "succeeded"));
});

test("department escalation wakes the executive, who escalates to the owner without a project pause", async t => {
  const { store, tree, ownerReports } = await parallelProject(t, "escalate");
  assert.equal(ownerReports, 1);
  assert.equal(child(tree, "B").state, "passed");
  assert.equal(tree.incidents.length, 1, "a healthy review must not generate a second escalation");
  assert.equal(tree.root.controlState, "active");
  const escalated = first(tree.incidents.filter(i => i.taskId === child(tree, "A").id));
  assert.equal(escalated.state, "escalated");
  assert.equal(escalated.escalatedTo, "owner");
  assert.equal(escalated.resolutionNote, "需老板决定");
  assert.equal(tree.runs.filter(r => r.target.kind === "mission" && r.state === "succeeded").length, 1);
  assert.equal(store.getEventsAfter(0).events.filter(e => e.entityId === escalated.id && e.kind === "incident.escalated").length, 2);
});

function domainProject(t: TestContext) {
  const h = harness(t), s = h.store;
  const root = s.openMission(chat(s, "监管领域测试").id, brief("监管领域测试", [formation("甲部"), formation("乙部")]));
  const [a, b] = s.getMissionTree(root.id).tasks;
  assert(a && b);
  const head = start(s, root, a);
  const foreign = start(s, root, b);
  const w = worker(s, { root, parent: a, head });
  return { ...h, root, head, foreign, parent: a, ...w };
}

test("the circuit breaker records exactly one terminal incident per failed attempt and routes a failed manager upwards", t => {
  const { store: s, root, child: task, parent, head, employee } = domainProject(t);
  let r = employee;
  for (let i = 1; i <= RUN_LIMITS.consecutiveFailures; i++) {
    s.failRun(r.id, "execution_failed", { kind: "run_failed", severity: "error" });
    assert.equal(s.getTargetFailureCount(r.id), i);
    assert.deepEqual(s.listIncidents({ taskId: task.id }).filter(n => n.runId === r.id).map(n => n.kind),
      [i === RUN_LIMITS.consecutiveFailures ? "circuit_open" : "run_failed"]);
    if (!s.isRunCircuitOpen(r.id)) r = start(s, root, task);
  }
  assert(s.isRunCircuitOpen(r.id));
  rejects("circuit_open", () => start(s, root, task));
  s.failRun(head.id, "execution_failed", { kind: "run_failed", severity: "error" });
  const items = s.listIncidents({ missionId: root.id });
  assert(items.some(i => i.taskId === parent.id && i.escalatedTo === "executive"));
  assert(items.some(i => i.kind === "circuit_open" && i.supervisorRoleId === root.executiveRoleId && i.escalatedTo === "executive"));
  assert.equal(s.getMission(root.id).controlState, "active");
});

test("role visibility and domain ACL reject staff and cross-department supervision", t => {
  const { store: s, root, head, foreign, employee, child: healthy } = domainProject(t);
  const failed = first(s.staffAndAssign(foreign.id, [{ hire: profile("乙部员工"), task: instruction("乙部任务") }]));
  const r = start(s, root, failed);
  s.failRun(r.id, "execution_failed", { kind: "run_failed", severity: "error" });
  const i = first(s.listIncidents({ taskId: failed.id }));
  const role = s.getRoleVersion(employee.roleVersionId);
  assert(!supervisory.some(name => allowedTools(role, employee.target, []).includes(name)));
  rejects("denied", () => s.retryTask(employee.id, failed.id));
  rejects("denied", () => s.reassignTask(head.id, failed.id, healthy.effectiveOwnerRoleId));
  rejects("denied", () => s.cancelSubtask(head.id, failed.id, "越权"));
  rejects("denied", () => s.resolveIncident(head.id, i.id));
  rejects("denied", () => s.escalateIncident(foreign.id, i.id, "owner", "越过总经理"));
  assert.equal(s.getTask(failed.id).state, "failed");
});

test("watchdog isolates a stale heartbeat, wakes the manager, and dispatches an orphaned ready run", async t => {
  const h = environment(t), s = h.store;
  s.initializeCompany(setup);
  const plan = brief("看门狗", [{
    department: { name: "看门狗组", kind: "standing", charter: "核实", head: profile("主管", selection({ model: "lead" })) },
    task: instruction("统筹", ["facts", "sources"]),
  }]);
  const root = s.openMission(chat(s, "看门狗").id, { ...plan, acceptance: [...plan.acceptance,
    { id: "sources", requirement: "提交来源", check: "有依据" }] });
  const parent = first(s.getMissionTree(root.id).tasks);
  const head = start(s, root, parent);
  const [a, b] = s.staffAndAssign(head.id, ["超时员工", "孤立员工"].map((title, i) => ({
    hire: profile(title, selection({ model: "write" })), task: instruction(title, [i === 0 ? "sources" : "facts"]),
  })));
  assert(a && b);
  const fast = { requested: head.modelSnapshot.fast, dispatched: false, observed: "standard" } as const;
  const usage = { inputTokens: null, outputTokens: null };
  s.settleModelRun(head.id, { text: "等待员工交付", receipt: {
    route: { selected: head.modelSnapshot, sent: head.modelSnapshot, transport: "test", providerReportedModel: "lead",
      fast, accountScope: "test-profile" as never, accountGeneration: 0, endpointRef: "test-endpoint" as never },
    usage, calls: 1, observations: [{ reportedModel: "lead", fast, usage }],
  } }, { type: "yield" });
  const stalled = start(s, root, a);
  const beat = s.recordHeartbeat(stalled.id, "thinking");
  assert(beat);
  const queued = s.queueRun(taskRequest(root, b));
  const seen: IncidentRecord["kind"][] = [];
  const mock = await server(t, (body, res) => {
    const rows = array(body.messages).map(obj);
    const input = obj(JSON.parse(String(rows[1]!.content)));
    if (body.model === "write") return callTool(res, "artifact.submit", { artifact: artifact("孤立任务已交付") });
    if (rows.some(row => row.role === "tool")) return chatReply(res, "本轮处置完成");
    const incidents = array(input.activeIncidents ?? []).map(obj);
    if (incidents.length) {
      const i = first(incidents);
      assert.equal(i.kind, "stalled");
      if (body.model === "lead") seen.push(i.kind);
      return callTool(res, "incident.escalate", { incidentId: i.id,
        target: body.model === "lead" ? "executive" : "owner", summary: "失联需处理" });
    }
    assert.equal(body.model, "lead");
    const review = first(array(input.children).map(obj).filter(c => c.state === "review"));
    return batch(res, [
      ["artifact.review", { id: obj(review.result).id, note: "核对孤立任务交付" }],
      ["task.review", { taskId: review.id, expectedRev: review.rev, decision: "pass", note: "独立核对通过" }],
    ]);
  });
  await configure(h.runtime, api(mock.url, "openai", setup.allowedModels.map(m => model(m.model))));
  const o = createCompanyOrchestrator(s, h.runtime);
  try {
    o.sweepWatchdog(beat.lastHeartbeatAt + WATCHDOG.stallMs);
    await until(() => seen.includes("stalled") && s.getRun(queued.id).state === "succeeded");
    await o.whenIdle();
    assert.equal(s.getRun(stalled.id).state, "failed");
    assert(!s.listActiveHeartbeats(root.id).some(x => x.runId === stalled.id));
    assert.equal(s.getMission(root.id).controlState, "active");
    assert.equal(first(s.listIncidents({ taskId: a.id })).kind, "stalled");
    assert.equal(s.listIncidents({ missionId: root.id }).length, 1, "the review must not generate another incident");
    assert.equal(s.getTask(b.id).state, "passed");
  } finally { await o.close(); }
});

test("restart pauses unknown effects without attributing side effects to a never-started sibling", t => {
  const h = domainProject(t);
  const { store: s, root, head, employee } = h;
  const queued = first(s.staffAndAssign(head.id, [{ hire: profile("待派员工"), task: instruction("待派") }]));
  const notStarted = s.queueRun(taskRequest(root, queued));
  s.recordHeartbeat(employee.id, "tool");
  const card = s.createApproval({ runId: employee.id, action, kind: "computer", expiresAt: h.clock() + 60_000 });
  s.respondApproval({ ...binding(card), decision: "approve" });
  s.consumeApproval(card.id, employee.id, card.kind, action);
  const boot = h.reopen();
  const tree = boot.getMissionTree(root.id);
  const incident = (r: Run) => first(tree.incidents.filter(i => i.runId === r.id && i.kind === "restart_interrupted"));
  assert.equal(tree.root.controlState, "paused");
  assert.deepEqual(tree.heartbeats, []);
  assert.equal(incident(employee).detail.pendingUnknownEffects, true);
  assert.equal(incident(employee).escalatedTo, "owner");
  assert.equal(boot.getRun(notStarted.id).state, "cancelled");
  assert.deepEqual(boot.getRun(notStarted.id).pendingUnknownEffects, []);
  assert.ok(!tree.incidents.some(i => i.runId === notStarted.id));
  assert.deepEqual(h.reopen().getMissionTree(root.id).incidents, tree.incidents);
});

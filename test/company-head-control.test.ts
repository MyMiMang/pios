import assert from "node:assert/strict";
import test from "node:test";
import type { Mission, RoleId, Run, Task } from "@pios/contracts";
import { action, binding, brief, chat, file, first, formation, harness, project, rejects, start, taskRequest, worker } from "./company-support.ts";

type Store = ReturnType<typeof harness>["store"];
function headChat(s: Store, role: RoleId) {
  const m = s.submitMessage({ clientId: crypto.randomUUID(), targetRoleId: role, content: "检查本部门项目进度" });
  return s.startRun({ kind: "chat", messageId: m.id });
}
function departmentWork(s: Store, root: Mission, parent: Task, head: Run) {
  return worker(s, { root, parent, head });
}
function opened(s: Store, run: Run) {
  return first(s.listIncidents({ missionId: run.missionId!, activeOnly: true }).filter(i => i.runId === run.id));
}
function audit(s: Store, kind: string, id: string, r: Run) {
  const e = s.getEventsAfter(0, 500).events.findLast(e => e.kind === kind && e.entityId === id && e.payload.by === "head");
  assert(e, `missing ${kind}`);
  assert.equal(e.payload.actorRoleId, r.roleId);
  assert.equal(e.payload.actorRunId, r.id);
  return e;
}
function task(s: Store, root: Mission, id: Task["id"]) {
  return first(s.getMissionTree(root.id).tasks.filter(t => t.id === id));
}
function finishDepartment(s: Store, p: ReturnType<typeof project>) {
  const artifact = s.submitArtifact(p.head.id, file("部门已验收交付"));
  s.verifyArtifact(artifact.id, { level: "checked" });
  s.finishRun(p.head.id, artifact.id);
  return artifact;
}
function readyClosure(s: Store, title: string) {
  const p = project(s, title);
  const result = finishDepartment(s, p);
  const executive = start(s, p.root);
  s.reviewTask(executive.id, p.parent.id, p.parent.rev, "pass", "验收通过");
  return { ...p, result, executive, direct: headChat(s, p.head.roleId) };
}

test("组长 task/chat 双入口仅透视本项目部门；工单细节、心跳及终审状态可见", t => {
  const { store: s } = harness(t);
  const root = s.openMission(chat(s, "双部门").id, brief("双部门", [formation("甲"), formation("乙")]));
  const [a, b] = s.getMissionTree(root.id).tasks;
  assert(a && b);
  const head = start(s, root, a), other = start(s, root, b);
  const wa = departmentWork(s, root, a, head), wb = departmentWork(s, root, b, other);
  s.recordHeartbeat(head.id, "tool", "核对证据");
  s.recordHeartbeat(wb.employee.id, "tool", "不应泄露");
  s.failRun(wa.employee.id, "tool_spin", { kind: "run_failed", severity: "error", detail: { reason: "重复查询" } });
  s.failRun(wb.employee.id, "tool_spin", { kind: "run_failed", severity: "error", detail: { reason: "不应泄露" } });
  const executive = start(s, root);
  s.failRun(executive.id, "missing_delivery");
  const direct = headChat(s, head.roleId);
  const view = s.getHeadMissionOverview(head.id);
  assert.deepEqual(view, s.getHeadMissionOverview(direct.id, root.id));
  assert.equal(view.mission.id, root.id);
  assert.equal(view.isSingleDepartment, false);
  assert.equal(view.headTask.id, a.id);
  const sub = first(view.subtasks);
  assert.equal(view.subtasks.length, 1);
  assert.equal(sub.id, wa.child.id);
  assert.equal(sub.lastRun?.failureKey, "tool_spin");
  assert.equal(sub.lastRun?.consecutiveFailures, 1);
  assert.equal(first(view.incidents.filter(i => i.runId === wa.employee.id)).detail.reason, "重复查询");
  assert(view.incidents.some(i => i.runId === executive.id));
  assert(!view.incidents.some(i => i.runId === wb.employee.id));
  assert(view.heartbeats.some(h => h.runId === head.id));
  assert(!view.heartbeats.some(h => h.runId === other.id || h.runId === wb.employee.id));
  assert.deepEqual(view.closure, { lastRunId: executive.id, state: "failed", failureKey: "missing_delivery", attempt: 1, retries: 0, maxRetriesPerRev: 2 });
  rejects("denied", () => s.getHeadMissionOverview(direct.id));
  const unrelated = project(s, "另一项目");
  rejects("denied", () => s.getHeadMissionOverview(head.id, unrelated.root.id));
  rejects("denied", () => s.getHeadMissionOverview(direct.id, unrelated.root.id));
  rejects("denied", () => s.headResolveIncident(head.id, opened(s, wb.employee).id));
  rejects("denied", () => s.headRetryTask(direct.id, wb.child.id, undefined, root.id));
});

test("软工单实名关单；未知副作用、政策、额度与老板标记不可关单", t => {
  const { store: s } = harness(t);
  const p = project(s, "关单"), w = worker(s, p);
  s.failRun(w.employee.id, "tool_spin");
  const item = opened(s, w.employee);
  const direct = headChat(s, p.head.roleId);
  assert.equal(s.headResolveIncident(direct.id, item.id, "已记录恢复计划", p.root.id).resolutionNote, "已记录恢复计划");
  audit(s, "incident.resolved", item.id, direct);
  const kinds = ["unknown_effects", "policy_violation"] as const;
  for (const kind of kinds) {
    const hard = s.openIncident(w.employee.id, { kind, severity: "critical" });
    rejects("denied", () => s.headResolveIncident(p.head.id, hard.id));
  }
  const quota = worker(s, p, w.child.ownerRoleId);
  s.failRun(quota.employee.id, "channel_quota_exhausted");
  rejects("denied", () => s.headResolveIncident(p.head.id, opened(s, quota.employee).id));
  rejects("denied", () => s.headRetryTask(p.head.id, quota.child.id));
  const flagged = worker(s, p, w.child.ownerRoleId);
  s.failRun(flagged.employee.id, "stalled", { kind: "stalled", severity: "error", detail: { allAccountsExhausted: true } });
  rejects("denied", () => s.headResolveIncident(p.head.id, opened(s, flagged.employee).id));

  const pending = project(s, "未知副作用");
  const wp = worker(s, pending);
  const card = s.createApproval({ runId: wp.employee.id, action, kind: "computer", expiresAt: 1_800_000_060_000 });
  s.respondApproval({ ...binding(card), decision: "approve" });
  s.consumeApproval(card.id, wp.employee.id, card.kind, action);
  const actor = headChat(s, pending.head.roleId);
  const soft = s.openIncident(wp.employee.id, { kind: "stalled", severity: "warning" });
  s.headPauseMission(actor.id, pending.root.id);
  s.markRunDrained(pending.head.id);
  s.markRunDrained(wp.employee.id);
  assert(s.getRun(wp.employee.id).pendingUnknownEffects.length);
  rejects("denied", () => s.headResolveIncident(actor.id, soft.id, undefined, pending.root.id));
  rejects("denied", () => s.headResumeMission(actor.id, pending.root.id));
  assert.equal(s.getMissionTree(pending.root.id).root.controlState, "paused");
});

for (const method of ["headRetryTask", "retryTask"] as const) {
  for (const state of ["failed", "returned"] as const) {
    test(`${method} 重试 ${state} 子任务并取消旧队列，保留原成品`, t => {
      const { store: s } = harness(t);
      const p = project(s, `${method}-${state}`), w = worker(s, p);
      let artifactId;
      if (state === "failed") s.failRun(w.employee.id, "tool_error_loop");
      else {
        const a = s.submitArtifact(w.employee.id, file("需要返工"));
        artifactId = a.id;
        s.verifyArtifact(a.id, { level: "checked" });
        s.finishRun(w.employee.id, a.id);
        s.reviewTask(p.head.id, w.child.id, w.child.rev, "return", "检查未通过");
      }
      const original = task(s, p.root, w.child.id);
      assert.equal(original.state, state);
      const queued = s.queueRun(taskRequest(p.root, original));
      const retry = s[method](p.head.id, original.id, "保留历史，重新核对");
      assert.equal(retry.rev, original.rev + 1);
      assert.equal(retry.state, "queued");
      assert.equal(retry.resultArtifactId, null);
      assert.equal(s.getRun(queued.id).state, "cancelled");
      assert(s.getEventsAfter(0, 500).events.some(e => e.kind === "run.cancelled" && e.entityId === queued.id));
      if (artifactId) assert(s.getMissionTree(p.root.id).artifacts.some(a => a.id === artifactId));
      if (method === "headRetryTask") audit(s, "task.retried", original.id, p.head);
      if (state === "failed") assert.equal(s.listIncidents({ activeOnly: true }).some(i => i.runId === w.employee.id), false);
    });
  }
}

test("review 撤回保留历史；终审排队/执行及未核实的副作用均拦截", t => {
  const { store: s } = harness(t);
  const p = project(s, "可返工");
  const a = finishDepartment(s, p);
  const direct = headChat(s, p.head.roleId);
  const close = { kind: "mission" as const, missionId: p.root.id, expectedEpoch: p.root.epoch, expectedRev: p.root.rev };
  const queued = s.queueRun(close);
  rejects("conflict", () => s.headReopenReviewTask(direct.id, "撤回", p.root.id));
  s.dispatchRun(queued.id);
  rejects("conflict", () => s.headReopenReviewTask(direct.id, "撤回", p.root.id));
  s.failRun(queued.id, "missing_delivery");
  const reopened = s.headReopenReviewTask(direct.id, "补充材料", p.root.id);
  assert.equal(reopened.state, "queued");
  assert.equal(reopened.rev, p.parent.rev + 1);
  assert.equal(reopened.resultArtifactId, null);
  assert(s.getMissionTree(p.root.id).artifacts.some(x => x.id === a.id));
  assert.equal(audit(s, "task.reopened", p.parent.id, direct).payload.previousArtifactId, a.id);

  const unsafe = project(s, "不可返工");
  finishDepartment(s, unsafe);
  const actor = headChat(s, unsafe.head.roleId), executive = start(s, unsafe.root);
  s.headPauseMission(actor.id, unsafe.root.id);
  s.markRunDrained(executive.id, ["fixture-uncertain"]);
  assert.equal(s.getRun(executive.id).pendingUnknownEffects.length, 1);
  // Inject an inconsistent active root only in the isolated fixture; this exercises the independent effect fence.
  s.db.prepare("UPDATE missions SET control_state='active' WHERE id=?").run(unsafe.root.id);
  rejects("denied", () => s.headReopenReviewTask(actor.id, "撤回", unsafe.root.id));
  // Department rescheduling does not mutate or reconcile the executive attempt.
  assert.deepEqual(s.headRescheduleDepartment(actor.id, undefined, unsafe.root.id).affectedTaskIds, []);
  assert.equal(s.getRun(executive.id).pendingUnknownEffects.length, 1);
});

test("单部门暂停排空后恢复，多部门只能局部重排", t => {
  const { store: s } = harness(t);
  const p = project(s, "单部门");
  const actor = headChat(s, p.head.roleId);
  const paused = s.headPauseMission(p.head.id);
  assert.equal(paused.mission.controlState, "pausing");
  assert.deepEqual(paused.draining.map(r => r.id), [p.head.id]);
  audit(s, "mission.pausing", p.root.id, p.head);
  rejects("conflict", () => s.headResumeMission(actor.id, p.root.id));
  s.markRunDrained(p.head.id);
  assert.equal(s.headResumeMission(actor.id, p.root.id).controlState, "active");
  audit(s, "mission.resumed", p.root.id, actor);

  const root = s.openMission(chat(s, "多部门").id, brief("多部门", [formation("研发"), formation("质量")]));
  const [a, b] = s.getMissionTree(root.id).tasks;
  assert(a && b);
  const head = start(s, root, a), other = start(s, root, b);
  const direct = headChat(s, head.roleId);
  rejects("denied", () => s.headPauseMission(head.id));
  rejects("denied", () => s.headResumeMission(direct.id, root.id));
  s.failRun(head.id, "missing_delivery");
  const another = task(s, root, b.id);
  const result = s.headRescheduleDepartment(direct.id, "重排", root.id);
  assert.deepEqual(result.affectedTaskIds, [a.id]);
  assert.equal(result.headTask.state, "queued");
  assert.equal(result.headTask.rev, a.rev + 1);
  assert.deepEqual(task(s, root, b.id), another);
  assert.equal(s.getRun(other.id).state, "running");
  audit(s, "department.rescheduled", a.departmentId, direct);
});

test("终审续跑只写授权事件，验收、合入、审批、红线、运行中与熔断均受门禁", t => {
  const { store: s } = harness(t);
  const incomplete = project(s, "没验收");
  rejects("conflict", () => s.headRequestClosureRetry(incomplete.head.id));
  const p = readyClosure(s, "可续跑");
  rejects("conflict", () => s.headRequestClosureRetry(p.direct.id, undefined, p.root.id));
  const card = s.createApproval({ runId: p.executive.id, action, kind: "computer", expiresAt: 1_800_000_060_000 });
  rejects("denied", () => s.headRequestClosureRetry(p.direct.id, undefined, p.root.id));
  s.respondApproval({ ...binding(card), decision: "reject" });
  s.failRun(p.executive.id, "missing_delivery");
  rejects("conflict", () => s.headRequestClosureRetry(p.direct.id, undefined, p.root.id, { unmergedWorktreeTaskIds: [p.parent.id] }));
  assert.equal(s.headRequestClosureRetry(p.direct.id, "允许一次续跑", p.root.id).count, 1);
  assert.equal(audit(s, "mission.closure_retried", p.root.id, p.direct).payload.reason, "允许一次续跑");
  assert.equal(s.getHeadMissionOverview(p.direct.id, p.root.id).closure.retries, 1);
  const second = start(s, p.root);
  s.failRun(second.id, "tool_spin");
  assert.equal(s.headRequestClosureRetry(p.direct.id, undefined, p.root.id).count, 2);
  rejects("circuit_open", () => s.headRequestClosureRetry(p.direct.id, undefined, p.root.id, { maxRetriesPerRev: 9 }));
  assert.equal(s.getMissionTree(p.root.id).root.controlState, "active");
  assert.equal(s.getMissionTree(p.root.id).root.resultArtifactId, null);
  rejects("denied", () => s.completeMission(p.direct.id, p.result.id));
  const hard = readyClosure(s, "不能续跑");
  s.failRun(hard.executive.id, "policy_violation", { kind: "policy_violation", severity: "critical", escalatedTo: "owner" });
  rejects("denied", () => s.headRequestClosureRetry(hard.direct.id, undefined, hard.root.id));
});

test("自动扩权账本按项目和任务记录、重复路径去重且拒绝旧会话", t => {
  const { store: s } = harness(t);
  const p = project(s, "扩大范围"), w = worker(s, p);
  const other = project(s, "其他项目");
  s.recordAutoScopeApproval(w.employee.id, "./test/probe.ts", "test/probe.ts", "补充测试");
  s.recordAutoScopeApproval(w.employee.id, "test/probe.ts", "test/probe.ts", "再次核对");
  assert.deepEqual(s.listAutoApprovedScopes(p.root.id), { [w.child.id]: ["test/probe.ts"] });
  assert.deepEqual(s.listAutoApprovedScopes(other.root.id), {});
  const audit = s.getEventsAfter(0, 500).events.find(e => e.kind === "scope.auto_approved");
  assert.equal(audit?.entityRev, w.child.rev);
  assert.equal(audit?.payload.requestedPath, "./test/probe.ts");
  assert.equal(audit?.payload.runId, w.employee.id);
  s.failRun(w.employee.id, "missing_delivery");
  rejects("conflict", () => s.recordAutoScopeApproval(w.employee.id, "repo.ts", "repo.ts", "过期运行"));
});

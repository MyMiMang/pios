import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { ApprovalCard, IncidentRecord, Mission, Task } from "@pios/contracts";
import { CompanyError } from "@pios/company";
import { commandClient } from "@pios/platform";
import { startHost } from "../apps/desktop/host.ts";
import { action, binding, engineer, file, first, harness, instruction, profile, project, start, worker, type Store } from "./company-support.ts";

function closed(s: Store, item: IncidentRecord, reasonCode: string, message: RegExp, at?: number) {
  const stored = s.db.prepare("SELECT state,resolution_note,resolved_at,updated_at,escalated_to FROM incidents WHERE id=?").get(item.id);
  assert(stored);
  assert.equal(stored.state, "resolved");
  assert.equal(stored.escalated_to, "owner");
  assert.match(String(stored.resolution_note), message);
  assert.equal(typeof stored.resolved_at, "number");
  assert.equal(stored.updated_at, stored.resolved_at);
  if (at !== undefined) assert.equal(stored.resolved_at, at);
  const audit = s.getEventsAfter(0, 200).events.filter(e => e.entityId === item.id && e.kind === "incident.resolved");
  assert.equal(audit.length, 1);
  assert.deepEqual(first(audit).payload, { by: "system", autoClosed: true, reasonCode, taskId: item.taskId, closedAt: stored.resolved_at });
  assert.equal(s.listIncidents({ missionId: item.missionId!, activeOnly: true }).some(i => i.id === item.id), false);
  assert.equal(s.getMissionTree(item.missionId!).incidents.find(i => i.id === item.id)?.resolvedAt, stored.resolved_at);
}

function ownerIncident(s: Store, id: Parameters<Store["openIncident"]>[0]) {
  const item = s.openIncident(id, { kind: "run_failed", severity: "error", escalatedTo: "owner" });
  assert.equal(item.escalatedTo, "owner");
  return item;
}
function report(s: Store, runId: Parameters<Store["finishRun"]>[0], title = "交付证据") {
  const artifact = s.submitArtifact(runId, file(title));
  s.verifyArtifact(artifact.id, { level: "checked" });
  s.finishRun(runId, artifact.id);
}
function request(s: Store, runId: ApprovalCard["runId"], clock: () => number) {
  return s.createApproval({ runId, kind: "tool", action, expiresAt: clock() + 10_000 });
}
// Deliberate fixture-only injection: an older writer left a card outstanding.
function historicalPending(s: Store, source: ApprovalCard, suffix = "old", expiresAt = source.expiresAt) {
  const id = `${source.id.slice(0, 24)}${suffix.padEnd(12, "0")}` as ApprovalCard["id"];
  s.db.prepare(`INSERT INTO approvals(id,kind,mission_id,task_id,run_id,department_id,origin_path_json,
    action,action_digest,mission_epoch,target_rev,rules_epoch,expires_at,state,created_at)
    SELECT ?,kind,mission_id,task_id,run_id,department_id,origin_path_json,action,action_digest,
      mission_epoch,target_rev,rules_epoch,?,'pending',created_at FROM approvals WHERE id=?`).run(id, expiresAt, source.id);
  return { ...source, id, expiresAt, state: "pending" as const };
}

test("验收在同一事务关闭老板工单；项目交付关闭剩余项目工单", t => {
  const { store: s, clock, tick } = harness(t);
  const p = project(s, "已交付");
  const gm = start(s, p.root);
  const projectIncident = ownerIncident(s, gm.id);
  const timeout = s.openIncident(gm.id, { kind: "approval_timeout", severity: "warning", escalatedTo: "owner" });
  const anomaly = ownerIncident(s, p.head.id);
  report(s, p.head.id);
  tick(50);
  s.reviewTask(gm.id, p.parent.id, p.parent.rev, "pass", "验证通过");
  closed(s, anomaly, "task_already_passed", /任务已通过验收.*系统自动关闭/, clock());
  assert.equal(s.getMissionTree(p.root.id).incidents.find(i => i.id === projectIncident.id)?.state, projectIncident.state);
  const result = s.submitArtifact(gm.id, file("最终交付"));
  s.verifyArtifact(result.id, { level: "checked" });
  tick(50);
  s.completeMission(gm.id, result.id);
  closed(s, projectIncident, "mission_completed", /项目已完成交付.*系统自动关闭/, clock());
  closed(s, timeout, "mission_completed", /项目已完成交付.*系统自动关闭/, clock());
});

for (const path of ["owner", "superior", "mission"] as const) {
  test(`取消路径 ${path} 关闭升级工单并保留历史`, t => {
    const { store: s, clock } = harness(t);
    const p = project(s, `取消 ${path}`);
    const w = worker(s, p);
    const anomaly = ownerIncident(s, w.employee.id);
    s.failRun(w.employee.id, "missing_delivery");
    if (path === "mission") {
      const rootAnomaly = ownerIncident(s, start(s, p.root).id);
      const paused = s.pauseMission(p.root.id, p.root.epoch);
      for (const r of paused.draining) s.markRunDrained(r.id);
      const cancelled = s.cancelMission(p.root.id, s.getMission(p.root.id).epoch);
      closed(s, anomaly, "mission_cancelled", /项目已取消/, clock());
      closed(s, rootAnomaly, "mission_cancelled", /项目已取消/, clock());
      s.restoreMission(p.root.id, cancelled.epoch);
      assert.notEqual(s.getTask(w.child.id).state, "cancelled");
      closed(s, anomaly, "mission_cancelled", /项目已取消/, clock());
    } else {
      if (path === "owner") s.ownerCancelTask(w.child.id);
      else s.cancelSubtask(p.head.id, w.child.id, "不再需要");
      closed(s, anomaly, "task_already_cancelled", /任务已取消/, clock());
    }
  });
}

function replaceFailed(s: Store) {
  const p = project(s, "替代路径");
  const old = worker(s, p);
  const item = ownerIncident(s, old.employee.id);
  s.failRun(old.employee.id, "missing_delivery");
  s.failRun(p.head.id, "missing_delivery");
  const gm = start(s, p.root);
  s.retryTask(gm.id, p.parent.id, "重新安排");
  const head = start(s, p.root, s.getTask(p.parent.id));
  const substitute = first(s.staffAndAssign(head.id, [{ hire: profile("替代员工"), task: instruction("替代交付") }]));
  report(s, start(s, p.root, substitute).id);
  s.reviewTask(head.id, substitute.id, substitute.rev, "pass", "替代产物通过");
  return { task: old.child, item };
}

test("已通过的替代路径使原失败任务及老板工单在同一事务退场", t => {
  const { store: s, clock } = harness(t);
  const { task, item } = replaceFailed(s);
  assert.equal(s.getTask(task.id).state, "cancelled");
  closed(s, item, "task_superseded", /已由其他路径交付完成并自动取消/, clock());
});

test("仍失败的老板工单、未核查外部操作均不能自愈关闭", t => {
  const { store: s } = harness(t);
  const p = project(s, "仍需干预");
  const w = worker(s, p);
  const failure = ownerIncident(s, w.employee.id);
  s.failRun(w.employee.id, "missing_delivery");
  s.getConsoleSnapshot();
  assert.equal(s.getMissionTree(p.root.id).incidents.find(i => i.id === failure.id)?.state, failure.state);
  s.pauseMission(p.root.id, p.root.epoch);
  s.markRunDrained(p.head.id, ["workspace.write"]);
  const unsafe = first(s.getMissionTree(p.root.id).incidents.filter(i => i.kind === "unknown_effects"));
  assert(s.getRun(p.head.id).pendingUnknownEffects.length > 0);
  s.db.prepare("UPDATE missions SET control_state='cancelled' WHERE id=?").run(p.root.id);
  s.db.prepare("UPDATE tasks SET state='cancelled' WHERE id=?").run(p.parent.id);
  s.getConsoleSnapshot();
  assert.notEqual(s.getMissionTree(p.root.id).incidents.find(i => i.id === unsafe.id)?.state, "resolved");
  closed(s, failure, "mission_cancelled", /项目已取消/);
});

test("第一次操作被拒后，旧工单与旧审批的自动关闭仍已提交", t => {
  const { store: s, clock } = harness(t);
  const p = project(s, "独立提交");
  const item = ownerIncident(s, p.head.id);
  const made = request(s, p.head.id, clock);
  s.respondApproval({ ...binding(made), decision: "reject" });
  const stale = historicalPending(s, made);
  s.db.prepare("UPDATE runs SET state='failed' WHERE id=?").run(p.head.id);
  s.db.prepare("UPDATE tasks SET state='cancelled' WHERE id=?").run(p.parent.id);
  assert.equal(s.db.prepare("SELECT state FROM incidents WHERE id=?").get(item.id)?.state, "escalated");
  assert.equal(s.db.prepare("SELECT state FROM approvals WHERE id=?").get(stale.id)?.state, "pending");
  assert.throws(() => s.respondApproval({ ...binding(stale), decision: "approve" }), (error: unknown) =>
    error instanceof CompanyError && error.code === "conflict" && error.presentation?.reason === "approval_task_cancelled");
  closed(s, item, "task_already_cancelled", /任务已取消/, clock());
  approvalClosed(s, stale, "cancelled", "approval_task_cancelled", /任务已取消/);
});

function approvalClosed(s: Store, a: ApprovalCard, state: "cancelled" | "expired", reasonCode: string, message: RegExp) {
  const row = s.db.prepare("SELECT state,decision_note FROM approvals WHERE id=?").get(a.id);
  assert.equal(row?.state, state);
  assert.match(String(row?.decision_note), message);
  assert.equal(s.getConsoleSnapshot().waiting.some(c => c.id === a.id), false);
  assert.equal(s.getMissionTree(a.missionId).approvals.find(c => c.id === a.id)?.state, state);
  const audit = s.getEventsAfter(0, 200).events.filter(e => e.entityId === a.id && e.kind === `approval.${state}`);
  assert.equal(audit.length, 1);
  assert.deepEqual(first(audit).payload, { by: "system", autoClosed: true, reasonCode, runId: a.runId, closedAt: first(audit).createdAt });
}

for (const scenario of ["passed", "cancelled", "succeeded", "failed", "paused", "run_cancelled", "completed", "mission_cancelled", "epoch", "rev", "rules", "expires"] as const) {
  test(`历史审批卡 ${scenario} 自动退场；有效卡仍可处理`, t => {
    const { store: s, clock, tick } = harness(t);
    const p = project(s, `过期 ${scenario}`);
    const q = project(s, `有效 ${scenario}`);
    const made = request(s, p.head.id, clock);
    s.respondApproval({ ...binding(made), decision: "reject" });
    if (scenario === "rules") s.db.exec("UPDATE company SET rules_epoch=rules_epoch+1");
    const valid = request(s, q.head.id, clock);
    const stale = historicalPending(s, made, "old", scenario === "expires" ? clock() + 1 : made.expiresAt);
    if (scenario === "passed" || scenario === "cancelled") s.db.prepare("UPDATE tasks SET state=? WHERE id=?").run(scenario, p.parent.id);
    if (scenario === "completed" || scenario === "mission_cancelled") s.db.prepare("UPDATE missions SET control_state=? WHERE id=?")
      .run(scenario === "completed" ? "completed" : "cancelled", p.root.id);
    if (scenario === "succeeded" || scenario === "failed" || scenario === "paused" || scenario === "run_cancelled")
      s.db.prepare("UPDATE runs SET state=? WHERE id=?").run(scenario === "run_cancelled" ? "cancelled" : scenario, p.head.id);
    if (scenario === "epoch") s.db.prepare("UPDATE missions SET epoch=epoch+1 WHERE id=?").run(p.root.id);
    if (scenario === "rev") s.db.prepare("UPDATE tasks SET rev=rev+1 WHERE id=?").run(p.parent.id);
    if (scenario === "expires") tick(2);
    assert(s.getConsoleSnapshot().waiting.some(c => c.id === valid.id));
    assert.equal(s.getRun(q.head.id).state, "waiting_approval");
    const [reason, message] = scenario === "passed" ? ["approval_task_passed", /任务已通过验收/]
      : scenario === "cancelled" ? ["approval_task_cancelled", /任务已取消/]
        : scenario === "completed" || scenario === "mission_cancelled" ? ["approval_mission_ended", /项目已结束/]
          : scenario === "rev" || scenario === "epoch" || scenario === "rules" ? ["approval_binding_changed", /版本已变/]
            : scenario === "expires" ? ["approval_expired", /已过期/] : ["approval_run_ended", /这次执行已结束/];
    approvalClosed(s, stale, scenario === "expires" ? "expired" : "cancelled", reason, message);
    assert.equal(s.respondApproval({ ...binding(valid), decision: "approve" }).state, "approved");
  });
}

test("未用授权失效但原备注保留；已消费授权和已回答问题不作废", t => {
  const { store: s, clock } = harness(t);
  const p = project(s, "保留决策");
  const used = request(s, p.head.id, clock);
  s.respondApproval({ ...binding(used), decision: "approve", note: "原决策一" });
  s.consumeApproval(used.id, p.head.id, "tool", action);
  const q = s.createApproval({ runId: p.head.id, kind: "question", action, expiresAt: clock() + 1000 });
  s.respondApproval({ ...binding(q), decision: "answer", answer: "原答复" });
  const unused = request(s, p.head.id, clock);
  s.respondApproval({ ...binding(unused), decision: "approve", note: "原决策二" });
  s.failRun(p.head.id, "missing_delivery");
  assert.deepEqual(s.getMissionTree(p.root.id).approvals.map(a => [a.id, a.state, a.decisionNote]), [
    [used.id, "approved", "原决策一"], [q.id, "approved", "原答复"], [unused.id, "cancelled", "原决策二"],
  ]);
  const event = s.getEventsAfter(0, 200).events.find(e => e.entityId === unused.id && e.kind === "approval.cancelled");
  assert.equal(event?.payload.reasonCode, "approval_run_ended");
});

test("真实 IPC 晚点点击读到失效原因且不改模型、不重排或新增执行", async t => {
  const { store: s, f, clock } = harness(t);
  const cases: { task: Task; root?: Mission; reason: string; detail: RegExp; item: IncidentRecord }[] = [];
  for (const variant of ["pass", "cancel", "complete", "cancel-mission"] as const) {
    const p = project(s, variant);
    const item = ownerIncident(s, p.head.id);
    s.failRun(p.head.id, "missing_delivery");
    cases.push({ task: p.parent, root: p.root, item, reason: { pass: "task_already_passed", cancel: "task_already_cancelled",
      complete: "mission_completed", "cancel-mission": "mission_cancelled" }[variant], detail: { pass: /任务已通过验收/,
      cancel: /任务已取消/, complete: /项目已完成交付/, "cancel-mission": /项目已取消/ }[variant] });
  }
  cases.push({ ...replaceFailed(s), reason: "task_superseded", detail: /已由其他路径交付完成并自动取消/ });
  const p = project(s, "历史审批晚点点击");
  const original = request(s, p.head.id, clock);
  s.respondApproval({ ...binding(original), decision: "reject" });
  const ttlProject = project(s, "过期审批晚点点击");
  const ttlSource = request(s, ttlProject.head.id, clock);
  s.respondApproval({ ...binding(ttlSource), decision: "reject" });
  const stale = historicalPending(s, original);
  const expired = historicalPending(s, ttlSource, "ttl", Date.now() - 1);
  for (const id of [p.head.id, ttlProject.head.id]) s.db.prepare("UPDATE runs SET state='failed' WHERE id=?").run(id);
  s.db.prepare("UPDATE tasks SET state='passed' WHERE id=?").run(p.parent.id);
  for (const c of cases) {
    if (c.root && c.reason.startsWith("mission_")) s.db.prepare("UPDATE missions SET control_state=? WHERE id=?")
      .run(c.reason === "mission_completed" ? "completed" : "cancelled", c.root.id);
    else if (c.root) s.db.prepare("UPDATE tasks SET state=? WHERE id=?").run(c.reason === "task_already_passed" ? "passed" : "cancelled", c.task.id);
  }
  // Avoid the real startup dispatcher producing unrelated runs while we check rejected commands.
  s.db.exec("UPDATE missions SET control_state='paused' WHERE control_state='active'");
  const snapshot = (db: DatabaseSync) => ({ roles: db.prepare("SELECT id,profile_head FROM roles ORDER BY id").all(),
    tasks: db.prepare("SELECT id,state,rev FROM tasks ORDER BY id").all(), runs: db.prepare("SELECT id,state FROM runs ORDER BY id").all() });
  const dbPath = s.db.location();
  assert(dbPath);
  s.close();
  const host = await startHost(f, {}, { recall: async () => [] });
  const read = new DatabaseSync(dbPath, { readOnly: true });
  const before = snapshot(read);
  try {
    const call = commandClient(host.bootstrap);
    for (const c of cases) {
      for (const selection of [undefined, engineer]) {
        const result = await call({ kind: "task.owner.retry", taskId: c.task.id, ...(selection ? { selection } : {}) });
        assert(!result.ok);
        assert.equal(result.code, "conflict");
        assert.equal(result.reason, c.reason);
        assert.match(result.detail ?? "", c.detail);
        assert.match(result.detail ?? "", /此卡片已自动关闭/);
        assert((result.detail ?? "").endsWith(selection ? "未切换模型、未重跑任务。" : "未重跑任务。"));
      }
      const bound = await call({ kind: "task.owner.retry", taskId: c.task.id, incidentId: c.item.id, selection: engineer });
      assert(!bound.ok);
      assert.equal(bound.reason, "incident_already_resolved");
      assert.match(bound.detail ?? "", c.detail);
      assert.match(bound.detail ?? "", /此卡片已自动关闭；未切换模型、未重跑任务/);
      const resolution = await call({ kind: "incident.owner.resolve", incidentId: c.item.id });
      assert(!resolution.ok);
      assert.equal(resolution.reason, "incident_already_resolved");
      assert.match(resolution.detail ?? "", c.detail);
      assert.equal(read.prepare("SELECT state FROM incidents WHERE id=?").get(c.item.id)?.state, "resolved");
    }
    for (const [card, reason, detail] of [[stale, "approval_task_passed", /任务已通过验收/],
      [expired, "approval_expired", /已过期/], [original, "approval_already_settled", /已处理/]] as const) {
      const result = await call({ kind: "decision.respond", response: { ...binding(card), decision: "approve" } });
      assert(!result.ok);
      assert.equal(result.code, "conflict");
      assert.equal(result.reason, reason);
      assert.match(result.detail ?? "", detail);
    }
    assert.deepEqual(snapshot(read), before);
  } finally { read.close(); await host.close(); }
});

test("旧卡在项目恢复且任务再次失败后仍拒绝重试；有效新卡不受影响", async t => {
  const { store: s, f } = harness(t);
  const p = project(s, "恢复后再次失败");
  const old = ownerIncident(s, p.head.id);
  s.failRun(p.head.id, "missing_delivery");
  s.pauseMission(p.root.id, p.root.epoch);
  const cancelled = s.cancelMission(p.root.id, s.getMission(p.root.id).epoch);
  const restored = s.restoreMission(p.root.id, cancelled.epoch);
  const retried = s.ownerRetryTask(p.parent.id);
  const attempt = start(s, restored, retried);
  const current = ownerIncident(s, attempt.id);
  s.failRun(attempt.id, "missing_delivery");
  const dbPath = s.db.location();
  assert(dbPath);
  s.close();
  const host = await startHost(f, {}, { recall: async () => [] });
  const read = new DatabaseSync(dbPath, { readOnly: true });
  const snapshot = () => ({
    roles: read.prepare("SELECT id,profile_head FROM roles ORDER BY id").all(),
    tasks: read.prepare("SELECT id,state,rev FROM tasks ORDER BY id").all(),
    runs: read.prepare("SELECT id,state FROM runs ORDER BY id").all(),
    incidents: read.prepare("SELECT id,state FROM incidents ORDER BY id").all(),
  });
  try {
    const call = commandClient(host.bootstrap);
    const before = snapshot();
    for (const selection of [undefined, engineer]) {
      const rejected = await call({ kind: "task.owner.retry", taskId: p.parent.id, incidentId: old.id, ...(selection ? { selection } : {}) });
      assert(!rejected.ok);
      assert.equal(rejected.reason, "incident_already_resolved");
      assert.match(rejected.detail ?? "", /所属项目已取消，此卡片已自动关闭.*未重跑任务/);
    }
    assert.deepEqual(snapshot(), before);
    const accepted = await call({ kind: "task.owner.retry", taskId: p.parent.id, incidentId: current.id });
    assert(accepted.ok, JSON.stringify(accepted));
  } finally { read.close(); await host.close(); }
});

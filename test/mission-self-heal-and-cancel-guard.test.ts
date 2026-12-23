import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { Mission, MissionId, ModelReceipt, Run, Task, TaskId } from "@pios/contracts";
import { ready } from "../apps/desktop/dispatch.ts";
import { invokeExecutiveTool, type ExecutiveControlCallbacks } from "../apps/desktop/executive-tools.ts";
import { createOrchestratorSelfHeal } from "../apps/desktop/self-heal.ts";
import { createSupervisor } from "../apps/desktop/supervisor.ts";
import { acquireWriter, companyFile } from "@pios/platform";
import { brief, chat, file, first, formation, harness, instruction, omitTwelfth, profile, start, type Store } from "./company-support.ts";

function setup(t: TestContext) {
  const h = harness(t);
  const s = h.store;
  const source = chat(s, "调度与取消回归");
  const plan = brief("调度与取消回归", [{ ...formation(), task: instruction("组长收尾", ["facts", "checks"]) }]);
  const root = s.openMission(source.id, { ...plan, acceptance: [...plan.acceptance,
    { id: "checks", requirement: "记录验证结果", check: "覆盖回归" }] });
  const parent = first(s.getMissionTree(root.id).tasks);
  return { ...h, s, root, parent, source };
}

function report(s: Store, root: Mission, task: Task) {
  const run = start(s, root, task);
  const artifact = s.submitArtifact(run.id, file(task.spec.title));
  s.verifyArtifact(artifact.id, { level: "checked" });
  s.finishRun(run.id, artifact.id);
  return s.getArtifact(artifact.id);
}

function yieldRun(s: Store, run: Run) {
  const selected = run.modelSnapshot;
  const fast = { requested: selected.fast, dispatched: false, observed: "standard" } as const;
  const usage = { inputTokens: null, outputTokens: null };
  const receipt: ModelReceipt = { route: { selected, sent: selected, transport: "test", providerReportedModel: selected.model,
    fast, accountScope: "test-profile" as ModelReceipt["route"]["accountScope"], accountGeneration: 0,
    endpointRef: "test-endpoint" as ModelReceipt["route"]["endpointRef"] },
  usage, calls: 1, observations: [{ reportedModel: selected.model, fast, usage }] };
  s.settleModelRun(run.id, { text: "等待下级", receipt }, { type: "yield" });
}

function control(s: Store, args: Parameters<typeof invokeExecutiveTool>[2], scheduled: MissionId[] = []) {
  const callbacks: ExecutiveControlCallbacks = {
    pauseMission: s.pauseMission, resumeMission: s.resumeMission, cancelMission: s.cancelMission,
    restoreMission: (id, epoch, note) => s.restoreMission(id, epoch, note),
    respondApproval: s.respondApproval, scheduleMission: id => { scheduled.push(id); },
  };
  const { value } = invokeExecutiveTool(s, "pi.mission.control", args, callbacks);
  assert(typeof value === "object" && value !== null && !Array.isArray(value));
  return value as Record<string, unknown>;
}

test("watchdog wakes a handed-off queued project with no durable project attempt", t => {
  const { s, parent, clock, tick } = setup(t);
  const schedule = (id: MissionId) => {
    for (const req of ready(s.getMissionTree(id), new Set())) s.queueRun(req);
  };
  const heal = createOrchestratorSelfHeal(s, schedule);
  t.after(heal.dispose);
  const supervisor = createSupervisor(s, s.pauseMission, schedule, { onSweep: heal.sweepGhostMissions });
  const sweep = () => supervisor.sweep(clock(), new Map(), () => {});
  assert.deepEqual(s.schedulingWork().queued, []);
  tick(61_000);
  sweep();
  sweep();
  const queued = s.schedulingWork().queued;
  assert.equal(queued.length, 1);
  assert.deepEqual(s.getRun(first(queued)).target, { kind: "task", taskId: parent.id });
});

test("F2a + F2b replace F2, but a fresh same-wave dependent sibling is never superseded", t => {
  const { s, root, parent } = setup(t);
  const head = start(s, root, parent);
  const assign = (run: typeof head, title: string, criteria: string[]) =>
    first(s.staffAndAssign(run.id, [{ hire: profile(title), task: instruction(title, criteria) }]));
  const old = assign(head, "F2", ["facts", "checks"]);
  yieldRun(s, head);
  const replacement = start(s, root, parent);
  const a = assign(replacement, "F2a", ["facts"]);
  const b = assign(replacement, "F2b", ["checks"]);
  const sameWave = assign(replacement, "并行验证", ["facts"]);
  s.addDependency(replacement.id, a.id, sameWave.id);
  report(s, root, a);
  s.reviewTask(replacement.id, a.id, a.rev, "pass", "核对通过");
  assert.equal(s.getTask(old.id).state, "queued");
  report(s, root, b);
  s.reviewTask(replacement.id, b.id, b.rev, "pass", "核对通过");
  assert.equal(s.getTask(old.id).state, "cancelled");
  assert.equal(s.getTask(sameWave.id).state, "queued");
  const inspect = invokeExecutiveTool(s, "pi.mission.inspect", { id: root.id }).value;
  assert.deepEqual(inspect && typeof inspect === "object" && "tasks" in inspect && Array.isArray(inspect.tasks)
    ? inspect.tasks.find(task => task.id === old.id)?.superseded : undefined, true);
  const event = s.getEventsAfter(0).events.find(e => e.kind === "task.cancelled" && e.entityId === old.id);
  assert.deepEqual(event?.payload, { reason: "superseded", previousState: "queued", by: "system", supersededBy: [a.id, b.id] });
});

for (const state of ["failed", "returned"] as const) {
  test(`a ${state} same-wave sibling is not superseded by a passed sibling with identical criteria`, t => {
    const { s, root, parent } = setup(t);
    const head = start(s, root, parent);
    const [a, b] = s.staffAndAssign(head.id, ["并行 A", "并行 B"].map(title =>
      ({ hire: profile(title), task: instruction(title) })));
    assert(a && b);
    assert.equal(a.assignedByRunId, b.assignedByRunId);
    assert.deepEqual(a.criteriaIds, b.criteriaIds);
    report(s, root, a);
    s.reviewTask(head.id, a.id, a.rev, "pass", "核对通过");
    if (state === "failed") s.failRun(start(s, root, b).id, "runtime_error");
    else {
      report(s, root, b);
      s.reviewTask(head.id, b.id, b.rev, "return", "待补证据");
    }
    assert.equal(s.getTask(b.id).state, state);
    assert.ok(!s.findSupersededTaskIds(root.id).includes(b.id));
    assert.deepEqual(s.reconcileSupersededTasks(root.id), []);
    assert.equal(s.getTask(b.id).state, state);
  });
}

test("only the fully covered branch with a cancelled prerequisite is superseded within its wave", t => {
  const { s, root, parent } = setup(t);
  const head = start(s, root, parent);
  const [prerequisite, covered, uncovered, evidence] = s.staffAndAssign(head.id, [
    { hire: profile("前置"), task: instruction("前置", ["checks"]) },
    { hire: profile("已有证据"), task: instruction("已有证据", ["facts"]) },
    { hire: profile("仍缺证据"), task: instruction("仍缺证据", ["facts", "checks"]) },
    { hire: profile("独立证据"), task: instruction("独立证据", ["facts"]) },
  ]);
  assert(prerequisite && covered && uncovered && evidence);
  s.addDependency(head.id, prerequisite.id, covered.id);
  s.addDependency(head.id, prerequisite.id, uncovered.id);
  s.cancelSubtask(head.id, prerequisite.id, "前置不可用");
  report(s, root, evidence);
  s.reviewTask(head.id, evidence.id, evidence.rev, "pass", "核对通过");
  assert.equal(s.getTask(covered.id).state, "cancelled");
  assert.equal(s.getTask(uncovered.id).state, "queued");
});

test("department active work includes submissions awaiting review, without counting them as live runs", t => {
  const { s, root, parent } = setup(t);
  const head = start(s, root, parent);
  const child = first(s.staffAndAssign(head.id, [{ hire: profile("专员"), task: instruction("核对") }]));
  report(s, root, child);
  assert.equal(s.getTask(child.id).state, "review");
  const view = () => first(s.getDepartmentViews(parent.departmentId));
  assert.equal(view().activeTasks, 2);
  assert.equal(view().liveRuns, 1);
  s.reviewTask(head.id, child.id, child.rev, "pass", "核对通过");
  assert.equal(view().activeTasks, 1);
});

test("executive task and project cancellation are disjoint; restore preserves tree and audit", t => {
  const { s, root, parent } = setup(t);
  const head = start(s, root, parent);
  const [explicit, reviewed] = s.staffAndAssign(head.id, ["明确过期", "已有成品"].map(title =>
    ({ hire: profile(title), task: instruction(title) })));
  assert(explicit && reviewed);
  const artifact = report(s, root, reviewed);
  yieldRun(s, head);
  const run = (args: Parameters<typeof control>[1]) => control(s, args, scheduled);
  const scheduled: MissionId[] = [];
  assert.equal(run({ action: "cancel", projectId: root.id, taskId: explicit.id, confirmWholeMission: true }).code, "bad_request");
  assert.equal(run({ action: "cancel", projectId: explicit.id, confirmWholeMission: true }).code, "bad_request");
  assert.equal(run({ action: "cancel", projectId: root.id }).code, "confirmation_required");
  assert.equal(s.getMission(root.id).controlState, "active");
  assert.equal(run({ action: "cancel_task", taskId: explicit.id }).ok, true);
  assert.deepEqual(scheduled, [root.id]);
  assert.equal(s.getTask(explicit.id).state, "cancelled");
  assert.equal(s.getTask(reviewed.id).state, "review");
  assert.equal(run({ action: "cancel", projectId: root.id, taskId: undefined, confirmWholeMission: true }).ok, true);
  const cancelled = s.getMission(root.id);
  assert.equal(cancelled.controlState, "cancelled");
  assert.equal(run({ action: "cancel", projectId: root.id, confirmWholeMission: true }).ok, false);
  assert.match(String(run({ action: "resume", projectId: root.id }).error), /restore/);
  assert.throws(() => s.restoreMission(root.id, root.epoch), /generation/);
  const before = s.getEventsAfter(0).events;
  assert.equal(run({ action: "restore", projectId: root.id, note: "误取消" }).ok, true);
  assert.equal(s.getMission(root.id).epoch, cancelled.epoch + 1);
  assert.equal(s.getMission(root.id).controlState, "active");
  assert.equal(s.getTask(parent.id).state, "queued");
  assert.equal(s.getTask(explicit.id).state, "cancelled");
  assert.equal(s.getTask(reviewed.id).state, "review");
  assert.deepEqual(s.getArtifact(artifact.id), artifact);
  assert.deepEqual(s.getEventsAfter(0).events.slice(0, before.length), before);
  const appended = s.getEventsAfter(first(before.slice(-1)).seq).events;
  assert.deepEqual(new Set(appended.filter(e => e.kind === "task.restored").map(e => e.entityId)), new Set<TaskId>([parent.id, reviewed.id]));
  assert.deepEqual(appended.find(e => e.kind === "mission.restored")?.payload, {
    epoch: cancelled.epoch + 1, previousControlState: "cancelled", restoredTaskIds: [parent.id, reviewed.id], note: "误取消", by: "owner",
  });
});

test("restore from v11 recognizes only the adjacent legacy cascade and preserves review artifacts", t => {
  const h = setup(t);
  const { s, f, root, parent } = h;
  const head = start(s, root, parent);
  const [explicit, reviewed] = s.staffAndAssign(head.id, ["不应复活", "待验收"].map(title =>
    ({ hire: profile(title), task: instruction(title) })));
  assert(explicit && reviewed);
  const artifact = report(s, root, reviewed);
  yieldRun(s, head);
  s.ownerCancelTask(explicit.id);
  const cancellation = s.cancelMission(root.id, root.epoch);
  s.close();
  const writer = acquireWriter(f);
  try {
    const db = new DatabaseSync(companyFile(writer));
    try {
      // Reproduce the released v11 DDL and event format without touching a live database.
      omitTwelfth(db);
      const seal = db.prepare("SELECT sql FROM sqlite_schema WHERE name='freeze_events'").get()?.sql;
      assert(typeof seal === "string");
      db.exec("DROP TRIGGER freeze_events");
      db.prepare(`UPDATE events SET payload_json='{}' WHERE mission_id=? AND kind='task.cancelled'
        AND json_extract(payload_json,'$.cascade')=1`).run(root.id);
      db.prepare(`UPDATE events SET payload_json=json_object('epoch',?) WHERE mission_id=? AND kind='mission.cancelled'`)
        .run(cancellation.epoch, root.id);
      db.exec(seal);
    } finally { db.close(); }
  } finally { writer.close(); }
  const reopened = h.reopen();
  const history = reopened.getEventsAfter(0).events;
  const restored = reopened.restoreMission(root.id, cancellation.epoch);
  assert.equal(restored.controlState, "active");
  assert.equal(reopened.getTask(parent.id).state, "queued");
  assert.equal(reopened.getTask(explicit.id).state, "cancelled");
  assert.equal(reopened.getTask(reviewed.id).state, "review");
  assert.deepEqual(reopened.getArtifact(artifact.id), artifact);
  assert.deepEqual(reopened.getEventsAfter(0).events.slice(0, history.length), history);
});

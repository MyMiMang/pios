/// <reference lib="dom" />
/// <reference path="../apps/console/src/vite-env.d.ts" />
import assert from "node:assert/strict";
import test from "node:test";
import type {
  ApprovalCard, ArtifactId, BusinessCommand, ChatApprovalCard, IncidentId, IncidentRecord, IpcErrorReason,
  MissionId, MissionTree, UtcMillis,
} from "@pios/contracts";
import { createHostTransport } from "../apps/console/src/api/client.ts";
import { createDemoTransport } from "../apps/console/src/api/demo-transport.ts";
import { buildOwnerHeadlineSummary, computeOwnerPendingBreakdown } from "../apps/console/src/api/owner-summary.ts";
import {
  classifySelfHealEvent, collectMissionSelfHealSignals, pickLatestSelfHealSignal, type SelfHealEventLike,
} from "../apps/console/src/api/self-heal-format.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";
import { projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { ConsoleApiError, mapErrorCodeToChinese, parseIpcEnvelope } from "../apps/console/src/api/ipc-errors.ts";
import {
  aggregateRoleSupervision, buildMissionSupervisionSummary, isActiveSupervisionIncident,
} from "../apps/console/src/api/supervision-format.ts";
import { collectApprovalClosureAudit, extractClosedApprovals } from "../apps/console/src/api/supervision-history.ts";

const fallback = "当前状态刚刚有新变化，已帮你同步到最新内容，请核对后再操作。";
const reasons = {
  task_already_passed: /已通过验收.*此卡片已自动关闭.*未切换模型、未重跑任务/,
  task_already_cancelled: /已取消.*此卡片已自动关闭.*未切换模型、未重跑任务/,
  task_superseded: /其他路径.*此卡片已自动关闭.*未切换模型、未重跑任务/,
  task_already_running: /在执行中.*未切换模型、未重跑任务/,
  task_already_queued: /已排队.*未切换模型、未重跑任务/,
  task_in_review: /待验收.*未切换模型、未重跑任务/,
  mission_completed: /项目已完成交付.*此卡片已自动关闭.*未切换模型、未重跑任务/,
  mission_cancelled: /项目已取消.*此卡片已自动关闭.*未切换模型、未重跑任务/,
  mission_paused: /项目.*已暂停.*未切换模型、未重跑任务/,
  incident_already_resolved: /异常工单已关闭/,
  approval_already_settled: /审批卡已处理/,
  approval_expired: /审批卡已过期/,
  approval_task_passed: /任务已通过验收.*审批卡已自动关闭/,
  approval_task_cancelled: /任务已取消.*审批卡已自动关闭/,
  approval_mission_ended: /项目已结束/,
  approval_run_ended: /执行已结束/,
  approval_action_ended: /原操作已中止/,
  approval_binding_changed: /版本已变/,
  approval_policy_changed: /权限设置已变/,
  owner_reconciliation_required: /未核查.*外部操作/,
  role_inactive: /角色已停用/,
  department_inactive: /部门已停用/,
} satisfies Record<IpcErrorReason, RegExp>;

async function seed() {
  const transport = createDemoTransport();
  const data = await transport.load();
  const tree = Object.values(data.missionTrees).find(t => t.incidents?.some(i => i.resolvedAt));
  const incident = tree?.incidents?.find(i => i.resolvedAt);
  const task = tree?.tasks.find(t => t.id === incident?.taskId);
  const approval = tree?.approvals.find(a => a.id === "cf-auto-closed-plan");
  assert.ok(tree && incident && task && approval);
  const pick = tree.runs.find(r => r.id === incident.runId)?.modelSnapshot;
  assert.ok(pick);
  return { transport, data, tree, incident, task, approval, pick };
}

function decision(card: ApprovalCard): Extract<BusinessCommand, { kind: "decision.respond" }> {
  return { kind: "decision.respond", response: {
    id: card.id, expectedEpoch: card.missionEpoch, targetRev: card.targetRev,
    actionDigest: card.actionDigest, decision: "approve",
  } };
}

test("all IPC reasons survive envelope parsing, take precedence and request a refresh", () => {
  for (const [reason, pattern] of Object.entries(reasons) as [IpcErrorReason, RegExp][]) {
    const envelope = parseIpcEnvelope({ ok: false, code: "conflict", reason });
    assert.ok(envelope && !envelope.ok);
    assert.equal(envelope.reason, reason);
    const err = new ConsoleApiError("denied", "general", envelope.reason, envelope.detail);
    assert.match(err.userMessage, pattern, reason);
    assert.equal(err.needsRefresh, true, reason);
    assert.notEqual(mapErrorCodeToChinese("conflict", "general", reason), fallback);
  }
  const detail = "该任务已通过验收，此卡片已自动关闭；未切换模型、未重跑任务。";
  assert.deepEqual(parseIpcEnvelope({ ok: false, code: "conflict", reason: "constructor", detail: ` ${detail}\n` }),
    { ok: false, code: "conflict", detail });
  assert.deepEqual(parseIpcEnvelope({ ok: false, code: "conflict", detail: "\u0000 \n" }), { ok: false, code: "conflict" });
  assert.deepEqual(parseIpcEnvelope({ ok: false, code: "conflict", detail: { raw: "private" } }), { ok: false, code: "conflict" });
  const oversized = parseIpcEnvelope({ ok: false, code: "conflict", detail: "一".repeat(8_000) });
  assert.ok(oversized && !oversized.ok && (oversized.detail?.length ?? 0) <= 240);
  assert.equal(mapErrorCodeToChinese("conflict", "owner_retry", "task_already_cancelled", detail), detail);
  assert.notEqual(mapErrorCodeToChinese("conflict", "owner_retry"), fallback);
  assert.notEqual(mapErrorCodeToChinese("conflict", "owner_resolve"), fallback);
  assert.doesNotMatch(mapErrorCodeToChinese("conflict", "owner_resolve", "task_already_passed"), /未重跑/);
});

test("host transport keeps rejection text for retry, incident close and both approval paths", async () => {
  const { task, incident, approval, pick } = await seed();
  const failures = {
    "task.owner.retry": { reason: "task_already_passed", detail: "该任务已通过验收，此卡片已自动关闭；未切换模型、未重跑任务。" },
    "incident.owner.resolve": { reason: "incident_already_resolved", detail: "对应任务已通过验收，此异常工单已自动关闭，不需要再操作。" },
    "decision.respond": { reason: "approval_task_passed", detail: "对应任务已通过验收，这张审批卡已自动关闭。" },
    "chat.approval.respond": { reason: "approval_expired", detail: "这张直聊审批卡已过期，不需要再操作。" },
  } as const;
  const transport = createHostTransport(async (method, args) => {
    assert.equal(method, "company_command");
    const { kind } = args?.command as BusinessCommand;
    assert.ok(Object.hasOwn(failures, kind), kind);
    return { ok: false, code: "conflict", ...failures[kind as keyof typeof failures] };
  });
  assert.ok(transport.coordination && transport.pi);
  for (const [kind, call] of [
    ["task.owner.retry", () => transport.coordination!.ownerRetryTask(task.id, { selection: pick })],
    ["incident.owner.resolve", () => transport.coordination!.ownerResolveIncident(incident.id)],
    ["decision.respond", () => transport.dispatch(decision(approval))],
    ["chat.approval.respond", () => transport.pi!.respondChatApproval("chat-apr-stale", "approved")],
  ] as const) {
    await assert.rejects(call, error => error instanceof ConsoleApiError && error.code === "conflict"
      && error.reason === failures[kind].reason && error.userMessage === failures[kind].detail && error.needsRefresh);
  }
});

test("closed cards leave pending views, with audit history and still-failing cards preserved", async () => {
  const { data, transport, tree, incident, task, approval } = await seed();
  const failedTask = { ...task, id: "task-still-failing" as typeof task.id, state: "failed" as const };
  const activeIncident = { ...incident, id: "still-failing" as IncidentId, taskId: failedTask.id,
    state: "escalated" as const, detail: {}, resolutionNote: null, resolvedAt: null };
  const liveTree: MissionTree = { ...tree, incidents: [incident, activeIncident], tasks: [...tree.tasks, failedTask] };
  const summary = buildMissionSupervisionSummary(liveTree, {});
  assert.deepEqual(summary.ownerEscalatedIncidents.map(i => i.id), [activeIncident.id]);
  assert.deepEqual(summary.activeIncidents, summary.ownerEscalatedIncidents);
  assert.equal(summary.resolvedIncidents[0]?.resolutionNote, incident.resolutionNote);
  assert.equal(summary.resolvedIncidents[0]?.resolvedAt, incident.resolvedAt);
  assert.equal(summary.resolvedIncidents[0]?.autoClosed, true);
  const archiveId = "archived-test" as MissionId;
  const archive: MissionTree = { ...liveTree, root: { ...tree.root, id: archiveId, controlState: "cancelled" } };
  const archivedOnly = aggregateRoleSupervision({ [archiveId]: archive }, {}, { [archiveId]: archive });
  assert.equal(archivedOnly.allActiveIncidents.length, 0);
  assert.equal(archivedOnly.ownerEscalatedIncidents.length, 0);
  assert.equal(archivedOnly.resolvedIncidents.length, 1);
  assert.equal(archivedOnly.byRole[incident.ownerRoleId]?.resolvedIncidents.length, 1);
  const combined = aggregateRoleSupervision({ [tree.root.id]: liveTree }, {}, { [archiveId]: archive });
  assert.deepEqual(combined.ownerEscalatedIncidents.map(i => i.id), [activeIncident.id]);
  assert.deepEqual(combined.resolvedIncidents.map(i => i.id), [incident.id]);

  const eligible = tree.approvals.find(a => a.state === "pending");
  assert.ok(eligible);
  const projected = projectHostSnapshot({
    initialized: true, snapshot: { ...data.snapshot, waiting: [approval, eligible, { ...approval, state: "pending" }] },
    runtimeView: null, cliStatus: null, toolPolicy: null, toolCapabilities: null, hostDriverStatus: null,
    importedFiles: [], skills: [], skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null,
    workerScenes: [], releasedSummaries: {}, artifacts: [], missionTrees: { [tree.root.id]: liveTree },
    completedTrees: { [archiveId]: archive }, messageResults: {},
  });
  assert.deepEqual(projected.approvals.map(a => a.id), [eligible.id]);
  const headline = buildOwnerHeadlineSummary({ data: projected, chatApprovals: [], ownerEscalations: [] });
  assert.equal(headline.pending.approvals, 1, "a stale raw snapshot card must not inflate the decision count");
  const closed = extractClosedApprovals(projected.missionTrees, projected.completedMissionTrees, {});
  assert.deepEqual(closed.map(a => a.id), [approval.id]);
  assert.equal(closed[0]?.reasonText, approval.decisionNote);
  assert.equal(closed[0]?.closedAt, null, "expiry or consumption is not closure time");
  const audit = new Map();
  const page = await transport.approvalAuditPage!(0);
  collectApprovalClosureAudit(page.events.map(e => ({ ...e, payload: { ...e.payload, by: "owner" } })), audit);
  assert.equal(audit.size, 0);
  collectApprovalClosureAudit(page.events, audit);
  assert.deepEqual(audit.get(approval.id), { closedAt: incident.resolvedAt, reasonText: approval.decisionNote });
});

test("demo stale actions refuse to change the model, rerun the task, or respond to a closed card", async () => {
  const { transport, data, task, incident, approval, pick } = await seed();
  assert.ok(transport.coordination);
  const selection = { ...pick, model: "demo-switch-model" };
  const before = JSON.stringify(data);
  await assert.rejects(transport.coordination.ownerRetryTask(task.id, { selection }), error =>
    error instanceof ConsoleApiError && error.reason === "task_already_passed" && error.needsRefresh
      && reasons.task_already_passed.test(error.userMessage));
  await assert.rejects(transport.coordination.ownerRetryTask(task.id, { incidentId: incident.id, selection }), error =>
    error instanceof ConsoleApiError && error.reason === "incident_already_resolved" && error.needsRefresh
      && /任务已通过验收.*自动关闭.*未切换模型、未重跑任务/.test(error.userMessage));
  await assert.rejects(transport.coordination.ownerResolveIncident(incident.id), error =>
    error instanceof ConsoleApiError && error.reason === "incident_already_resolved"
      && /已通过验收.*自动关闭/.test(error.userMessage));
  await assert.rejects(transport.dispatch(decision(approval)), error =>
    error instanceof ConsoleApiError && error.reason === "approval_task_passed" && error.needsRefresh);
  assert.equal(JSON.stringify(await transport.load()), before);
});

test("settling audit events clear old escalation and retry signals without discarding fresh head assistance", () => {
  const missionId = "mission-settled" as MissionId;
  const other = { kind: "run.self_heal_exhausted", missionId: "mission-other", payload: { escalateTo: "owner" } };
  const owner = { kind: "run.self_heal_exhausted", missionId, payload: { escalateTo: "owner" } };
  const healing = { kind: "run.self_heal_scheduled", missionId };
  for (const nonOwner of [
    { kind: "run.self_heal_exhausted", missionId },
    { kind: "run.self_heal_exhausted", missionId, payload: { escalateTo: "head" } },
  ]) {
    assert.equal(classifySelfHealEvent(nonOwner)?.kind, "head_assisted");
    assert.equal(collectMissionSelfHealSignals([nonOwner])[missionId]?.kind, "head_assisted");
    assert.equal(pickLatestSelfHealSignal([nonOwner])?.kind, "head_assisted");
  }
  const settlements = [
    ...["owner", "executive", "system"].map(by => ({ kind: "incident.resolved", missionId, payload: { by } })),
    { kind: "task.retried", missionId, payload: { by: "owner" } },
    ...["task.passed", "task.cancelled", "run.succeeded", "artifact.approved", "mission.completed", "mission.cancelled"]
      .map(kind => ({ kind, missionId })),
  ];
  for (const start of [owner, healing]) {
    const prev = collectMissionSelfHealSignals([start, other]);
    for (const settle of settlements) {
      const after = collectMissionSelfHealSignals([settle], prev);
      assert.equal(after[missionId], undefined, JSON.stringify(settle));
      assert.equal(after[other.missionId]?.kind, "owner_required");
      assert.ok(prev[missionId], "incremental collection does not mutate the previous signals");
      assert.equal(pickLatestSelfHealSignal([start, settle]), null);
      assert.equal(pickLatestSelfHealSignal([start, settle, owner])?.kind, "owner_required");
    }
    for (const kind of ["incident.resolved", "task.retried"]) {
      const head = { kind, missionId, payload: { by: "head" } };
      assert.equal(collectMissionSelfHealSignals([head], prev)[missionId]?.kind, "head_assisted");
      assert.equal(pickLatestSelfHealSignal([start, head, { kind: "run.succeeded", missionId }])?.kind, "head_assisted");
    }
  }
});

test("mission supervision and host projection suppress stale escalations but retain genuine decisions", async () => {
  const { data, tree, incident, task } = await seed();
  const missionId = tree.root.id;
  const stale: IncidentRecord = {
    ...incident, state: "escalated", escalatedTo: "owner", kind: "run_failed", resolvedAt: null,
  };
  const unknown = { ...stale, id: "still-unknown" as IncidentId, kind: "unknown_effects" as const };
  const exhausted = { kind: "run.self_heal_exhausted", missionId, payload: { escalateTo: "owner" } };
  const project = (
    current: MissionTree | null,
    recentEvents: readonly SelfHealEventLike[] = [exhausted],
    snapshotMission = current?.root ?? tree.root,
  ) => projectHostSnapshot({
    initialized: true,
    snapshot: { ...data.snapshot, missions: [snapshotMission], completedMissions: [], running: [] },
    runtimeView: null, cliStatus: null, toolPolicy: null, toolCapabilities: null, hostDriverStatus: null,
    importedFiles: [], skills: [], skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null,
    workerScenes: [], releasedSummaries: {}, artifacts: [], missionTrees: current ? { [missionId]: current } : {},
    completedTrees: {}, messageResults: {}, recentEvents,
  });
  for (const state of ["passed", "cancelled"] as const) {
    assert.equal(isActiveSupervisionIncident(stale, "active", state), false);
    assert.equal(isActiveSupervisionIncident(unknown, "active", state), true);
    const current: MissionTree = { ...tree, tasks: [{ ...task, state }], incidents: [stale, incident] };
    const summary = buildMissionSupervisionSummary(current, {});
    assert.deepEqual(summary.activeIncidents, []);
    assert.deepEqual(summary.ownerEscalatedIncidents, []);
    assert.deepEqual(summary.resolvedIncidents.map(i => i.id), [incident.id]);
    const note = project(current).missionNotes[missionId];
    assert.ok(note);
    assert.equal(note.executionHealth, undefined);
    assert.equal(note.selfHealSignal, undefined);

    const withUnknown = { ...current, incidents: [stale, unknown] };
    assert.deepEqual(buildMissionSupervisionSummary(withUnknown, {}).ownerEscalatedIncidents.map(i => i.id), [unknown.id]);
    assert.equal(project(withUnknown).missionNotes[missionId]?.executionHealth?.label, "需老板拍板");
  }
  assert.equal(project(null).missionNotes[missionId]?.executionHealth?.label, "需老板拍板", "event fallback without a task tree");
  for (const nonOwner of [
    { kind: "run.self_heal_exhausted", missionId },
    { kind: "run.self_heal_exhausted", missionId, payload: { escalateTo: "head" } },
  ]) {
    const health = project(null, [nonOwner]).missionNotes[missionId]?.executionHealth;
    assert.equal(health?.kind, "head_assisted");
    assert.notEqual(health?.label, "需老板拍板");
  }
  assert.equal(project(null, [exhausted, { kind: "task.retried", missionId, payload: { by: "owner" } }])
    .missionNotes[missionId]?.executionHealth, undefined);
  for (const taskId of [null, task.id, "not-loaded" as typeof task.id]) {
    const current: MissionTree = { ...tree, tasks: [{ ...task, state: "failed" }], incidents: [{ ...stale, taskId }] };
    assert.equal(buildMissionSupervisionSummary(current, {}).ownerEscalatedIncidents.length, 1);
    assert.equal(project(current, []).missionNotes[missionId]?.executionHealth?.label, "需老板拍板");
  }
  for (const controlState of ["completed", "cancelled"] as const) {
    const terminal = { ...tree, root: { ...tree.root, controlState }, incidents: [{ ...stale, taskId: null }] };
    const note = project(terminal, [exhausted], tree.root).missionNotes[missionId];
    assert.equal(note?.executionHealth, undefined, "the terminal tree takes precedence over an older snapshot");
    assert.equal(note?.selfHealSignal, undefined);
  }
  for (const controlState of ["paused", "completed", "cancelled"] as const) {
    const terminalOrPaused = { ...tree, root: { ...tree.root, controlState }, incidents: [] };
    const unresolved = project({ ...terminalOrPaused, unresolvedEffects: [{ runId: incident.runId, effects: ["写入待核实"] }] });
    assert.equal(unresolved.unresolvedEffects.length, 1);
    assert.equal(unresolved.missionNotes[missionId]?.executionHealth?.label, "需老板拍板");
  }
});

test("decision counts include only pending approvals and eligible takeovers, without losing unresolved effects", async () => {
  const { data, tree, incident, approval } = await seed();
  const [dept, archived] = data.snapshot.departments;
  const [human, retired, noRequest] = dept?.specialists ?? [];
  const eligible = archived?.specialists[0];
  assert.ok(dept && archived && human && retired && noRequest && eligible);
  const roleIds = [dept.head.id, human.id, retired.id, noRequest.id, eligible.id, archived.head.id, data.snapshot.executive.id];
  const scenes: ConsoleProjection["scenes"] = Object.fromEntries(roleIds.map(roleId => [roleId, {
    roleId, status: "working", statusLabel: "", task: "", hasBrowser: true, takeover: "idle", steps: [],
    awaitingTakeover: roleId !== noRequest.id,
    liveBrowser: roleId === human.id ? {
      runId: incident.runId, missionId: tree.root.id, state: "human_control", currentUrl: "", title: "",
      takeoverReason: null, updatedAt: 0 as UtcMillis,
    } : null,
  } satisfies ConsoleProjection["scenes"][string]]));
  const departments = [
    { ...dept, specialists: [human, { ...retired, status: "retired" as const }, noRequest] },
    { ...dept, lifecycle: "closing" as const, specialists: [eligible] },
    { ...archived, lifecycle: "archived" as const },
  ];
  const chat: ChatApprovalCard = { id: "chat-1", runId: incident.runId, tool: "test", summary: "", parameters: {},
    createdAt: 0, expiresAt: 1, state: "pending" };
  const ownerEscalations = buildMissionSupervisionSummary({ ...tree, incidents: [{ ...incident, taskId: null,
    state: "escalated", escalatedTo: "owner", resolvedAt: null }] }, {}).ownerEscalatedIncidents;
  const unresolvedEffects = [{ missionId: tree.root.id, missionTitle: tree.root.title, missionEpoch: tree.root.epoch,
    runId: incident.runId, effects: ["写入待核实"] }];
  const pending = computeOwnerPendingBreakdown({
    approvals: [{ ...approval, state: "pending" }, { ...approval, state: "cancelled" }],
    chatApprovals: [chat, { ...chat, state: "approved" }], ownerEscalations, unresolvedEffects, scenes, departments,
  });
  assert.deepEqual(pending, { approvals: 1, chatApprovals: 1, ownerEscalations: 1, unresolvedEffects: 1, browserTakeovers: 2, total: 6 });
});

test("owner headline is a plain-language sentence with decision, active, paused, completed and ready priorities", async () => {
  const { data, tree } = await seed();
  const completed = { ...tree.root, controlState: "completed" as const, resultArtifactId: "delivered" as ArtifactId };
  const cancelled = { ...completed, id: "cancelled" as MissionId, controlState: "cancelled" as const };
  const active = { ...tree.root, id: "active" as MissionId, controlState: "active" as const, title: "春季发布" };
  const pausing = { ...active, id: "pausing" as MissionId, controlState: "pausing" as const, title: "春".repeat(25) };
  const paused = { ...active, id: "paused" as MissionId, controlState: "paused" as const };
  const draft: ConsoleProjection = {
    ...data, approvals: [], unresolvedEffects: [], scenes: {},
    snapshot: { ...data.snapshot, completedMissions: [cancelled, completed], missions: [] },
  };
  const summarize = (data: ConsoleProjection) => buildOwnerHeadlineSummary({ data, chatApprovals: [], ownerEscalations: [] });
  const withMissions = (...missions: ConsoleProjection["snapshot"]["missions"]) => ({ ...draft, snapshot: { ...draft.snapshot, missions } });
  const current = withMissions(active, paused);
  const [approval] = data.approvals;
  const [dept] = current.snapshot.departments;
  assert.ok(approval && dept);
  const takeover: ConsoleProjection = { ...current, scenes: { [dept.head.id]: {
    roleId: dept.head.id, status: "working", statusLabel: "", task: "", hasBrowser: true,
    takeover: "idle", steps: [], awaitingTakeover: true,
  } } };
  const done = summarize(draft);
  assert.equal(done.latestCompletedMissionId, completed.id);
  assert.equal(done.latestCompletedArtifactId, completed.resultArtifactId);
  const fallback = summarize({ ...draft, snapshot: { ...draft.snapshot, completedMissions: [cancelled], missions: [completed] } });
  assert.equal(fallback.latestCompletedMissionId, completed.id);
  assert.equal(fallback.latestCompletedArtifactId, completed.resultArtifactId);
  assert.equal(summarize(current).activeMissionCount, 1);
  assert.equal(summarize(current).pausedMissionCount, 1);
  assert.equal(summarize(current).latestCompletedMissionId, null);
  const cases = [
    [summarize({ ...current, approvals: [{ ...approval, state: "pending" }] }), "attention", "有 1 件事等你确认，确认后会继续推进"],
    [summarize(takeover), "attention", "有网页登录或验证需要你接手，处理完后会继续推进"],
    [summarize({ ...takeover, approvals: [{ ...approval, state: "pending" }] }), "attention", "有 2 件事等你确认，确认后会继续推进"],
    [summarize(current), "active", "正在推进「春季发布」，目前不需要你操作"],
    [summarize(withMissions(pausing)), "active", `正在推进「${"春".repeat(23)}…」，目前不需要你操作`],
    [summarize(withMissions(pausing, active)), "active", `正在推进「${"春".repeat(19)}…」等 2 项工作，目前不需要你操作`],
    [summarize(withMissions(paused)), "idle", "「春季发布」已暂停，需要时可恢复"],
    [summarize(withMissions(paused, { ...paused, id: active.id })), "idle", "有 2 项工作已暂停，需要时可恢复"],
    [done, "done", "近期工作已完成，目前没有需要你确认的事"],
    [summarize({ ...draft, snapshot: { ...draft.snapshot, completedMissions: [cancelled] } }), "idle", "一切就绪，目前没有需要你确认的事"],
  ] as const;
  for (const [summary, tone, text] of cases) {
    assert.equal(summary.tone, tone);
    assert.equal(summary.text, text);
    assert.doesNotMatch(summary.text, /任务树|子任务|执行轮次|心跳|自愈|分支|\b[a-z]+\b|\d+\/\d+/i);
  }
});

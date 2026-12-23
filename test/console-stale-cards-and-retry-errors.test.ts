/// <reference lib="dom" />
/// <reference path="../apps/console/src/vite-env.d.ts" />
import assert from "node:assert/strict";
import test from "node:test";
import type { ApprovalCard, BusinessCommand, IncidentId, IpcErrorReason, MissionId, MissionTree } from "@pios/contracts";
import { createHostTransport } from "../apps/console/src/api/client.ts";
import { createDemoTransport } from "../apps/console/src/api/demo-transport.ts";
import { projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { ConsoleApiError, mapErrorCodeToChinese, parseIpcEnvelope } from "../apps/console/src/api/ipc-errors.ts";
import { aggregateRoleSupervision, buildMissionSupervisionSummary } from "../apps/console/src/api/supervision-format.ts";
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

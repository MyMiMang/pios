import {
  INCIDENT_KINDS, INCIDENT_SEVERITIES, RUN_PHASES, type IncidentDetail, type IncidentEscalationTarget,
  type CompanyEventEnvelope, type IncidentId, type IncidentKind, type IncidentQuery, type IncidentRecord, type IncidentSeverity,
  type MissionId, type Run, type RunHeartbeatRecord, type RunId, type RunPhase, type Task, type TaskId,
} from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { all, change, decode, denyUnless, emit, execute, find, id, input, json, now, num, one, optional, requireThat, str,
  type Ledger, type Row } from "./ledger.ts";
import { department, mission, role, run, task } from "./records.ts";
import { key, text } from "./validate.ts";

export type IncidentInput = Readonly<{
  kind: IncidentKind; severity: IncidentSeverity; failureKey?: string; detail?: IncidentDetail;
  escalatedTo?: IncidentEscalationTarget;
}>;

function incidentRow(row: Row): IncidentRecord {
  return {
    id: str(row, "id"), missionId: optional(row, "mission_id"), taskId: optional(row, "task_id"), runId: str(row, "run_id"),
    ownerRoleId: str(row, "owner_role_id"), supervisorRoleId: optional(row, "supervisor_role_id"), kind: str(row, "kind"),
    severity: str(row, "severity"), failureKey: optional(row, "failure_key"), detail: decode(row, "detail_json"),
    state: str(row, "state"), resolutionNote: optional(row, "resolution_note"), escalatedTo: optional(row, "escalated_to"),
    createdAt: num(row, "created_at"), updatedAt: num(row, "updated_at"),
    resolvedAt: row.resolved_at === null ? null : num(row, "resolved_at"),
  };
}
export function incident(l: Ledger, incidentId: IncidentId) {
  return incidentRow(one(l, "SELECT * FROM incidents WHERE id=?", incidentId));
}

export function getIncident(l: Ledger, incidentId: IncidentId) {
  const row = find(l, "SELECT * FROM incidents WHERE id=?", incidentId);
  return row ? incidentRow(row) : null;
}

const ownerFailures = new Set(["quota_exhausted", "all_accounts_exhausted", "channel_quota_exhausted", "account_ineligible", "login_required",
  "role_requires_tools", "model_not_allowed", "policy_violation", "unknown_effects", "approval_timeout", "cancelled", "blocker_ambiguous_spec"]);
const softFailures = new Set(["local_write_timeout_reconciled", "missing_delivery", "tool_spin", "tool_error_loop", "read_only_spin", "stalled", "run_failed",
  "circuit_open", "timeout", "conflict", "upstream_unavailable", "rate_limited", "transport_failed", "connection_reset",
  "request_timeout", "socket_timeout", "incomplete_stream", "cli_closed", "acp_incomplete", "empty_response",
  "acp_invalid_payload", "acp_bridge_unmounted", "acp_unknown_tool",
  "context_too_long", "context_budget_exceeded", "run_budget_exceeded", "turn_limit", "duplicate_or_excess_call", "response_too_large"]);
const technicalKinds = ["run_failed", "timeout", "stalled", "circuit_open"] as const;
const technicalKindSql = technicalKinds.map(kind => `'${kind}'`).join(",");
export const isTechnicalIncident = (kind: IncidentKind) => technicalKinds.some(value => value === kind);
const nonMergeable = new Set(["unknown_effects", "policy_violation", "approval_timeout"]);
const HEAD_RESOLVABLE_INCIDENT_KINDS = new Set<IncidentKind>(["run_failed", "stalled", "conflict", "circuit_open", "timeout"]);

export const isOwnerFailure = (key?: string | null) => key != null && ownerFailures.has(key);
export const isSoftFailure = (key?: string | null) => key != null && softFailures.has(key);

export function isOwnerBlockedIncident(l: Ledger, item: IncidentRecord) {
  const r = run(l, item.runId);
  return item.kind === "unknown_effects" || item.kind === "policy_violation" || r.pendingUnknownEffects.length > 0 ||
    isOwnerFailure(item.failureKey) || isOwnerFailure(r.failureKey) || item.detail.allAccountsExhausted === true ||
    item.detail.requiresModelSwitch === true || item.detail.requiresOwner === true ||
    (item.escalatedTo === "owner" && (!HEAD_RESOLVABLE_INCIDENT_KINDS.has(item.kind) || !isSoftFailure(item.failureKey ?? item.kind)));
}

export function isSoftIncident(l: Ledger, item: IncidentRecord) {
  return HEAD_RESOLVABLE_INCIDENT_KINDS.has(item.kind) && !isOwnerBlockedIncident(l, item);
}

export function openIncident(l: Ledger, runId: RunId, data: IncidentInput): IncidentRecord {
  input(INCIDENT_KINDS.includes(data.kind) && INCIDENT_SEVERITIES.includes(data.severity) &&
    (data.escalatedTo === undefined || data.escalatedTo === "executive" || data.escalatedTo === "owner"));
  const r = run(l, runId);
  const t = r.target.kind === "task" ? task(l, r.target.taskId) : null;
  const root = r.missionId ? mission(l, r.missionId) : null;
  const failureKey = data.failureKey === undefined ? r.failureKey : key(data.failureKey);
  const mergeable = root !== null && r.target.kind !== "chat" && failureKey !== null &&
    isTechnicalIncident(data.kind) && !nonMergeable.has(failureKey);
  const prior = find(l, "SELECT * FROM incidents WHERE run_id=? AND kind=? ORDER BY rowid DESC LIMIT 1", runId, data.kind);
  if (prior && (!mergeable || prior.state === "resolved" || prior.escalated_to === "owner" ||
      (!data.escalatedTo || prior.escalated_to === data.escalatedTo))) return incidentRow(prior);
  const match = mergeable ? find(l, `SELECT * FROM incidents WHERE mission_id=? AND task_id IS ? AND failure_key=?
    AND state!='resolved' AND kind IN (${technicalKindSql}) ORDER BY updated_at DESC, rowid DESC LIMIT 1`,
  r.missionId, t?.id ?? null, failureKey) : null;
  const existing = match ? incidentRow(match) : null;
  const target = existing?.escalatedTo === "owner" ? "owner" : data.escalatedTo ?? existing?.escalatedTo;
  const supervisor = target === "owner" ? null : target === "executive" ? root?.executiveRoleId :
    t?.depth === 2 ? department(l, t.departmentId).headRoleId : t ? root?.executiveRoleId : null;
  const at = now(l);
  if (existing) {
    const stored = existing.detail.occurrences;
    const occurrences = (typeof stored === "number" && Number.isSafeInteger(stored) && stored >= 1 ? stored : 1) +
      Number(existing.runId !== runId);
    const detail = { ...existing.detail, ...data.detail, occurrences };
    change(l, `UPDATE incidents SET run_id=?,owner_role_id=?,supervisor_role_id=?,kind=?,severity=?,detail_json=?,
      state=?,escalated_to=?,updated_at=? WHERE id=?`, runId, r.roleId, supervisor ?? null, data.kind, data.severity,
    json(detail), target ? "escalated" : "open", target ?? null, at, existing.id);
    const escalated = target != null && target !== existing.escalatedTo;
    transition(l, existing, escalated ? "incident.escalated" : "incident.updated", escalated ? "异常已升级" : "已合并同原因执行异常",
      { ...(escalated ? { target } : {}), runId, kind: data.kind, severity: data.severity, occurrences });
    return incident(l, existing.id);
  }
  const incidentId = id<"incident">();
  const detail = mergeable ? { ...data.detail, occurrences: 1 } : data.detail ?? {};
  change(l, `INSERT INTO incidents(id,mission_id,task_id,run_id,owner_role_id,supervisor_role_id,kind,severity,
    failure_key,detail_json,state,escalated_to,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  incidentId, r.missionId, t?.id ?? null, r.id, r.roleId, supervisor ?? null, data.kind, data.severity,
  failureKey, json(detail), target ? "escalated" : "open",
  target ?? null, at, at);
  emit(l, "incident", incidentId, 1, "incident.opened", "已记录执行异常", r.missionId,
    { runId, kind: data.kind, severity: data.severity });
  if (target) emit(l, "incident", incidentId, 2, "incident.escalated", "异常已升级", r.missionId, { target });
  return incident(l, incidentId);
}

export function listIncidents(l: Ledger, query: IncidentQuery = {}): IncidentRecord[] {
  return all(l, `SELECT * FROM incidents WHERE (? IS NULL OR mission_id=?) AND (? IS NULL OR task_id=?)
    AND (? IS NULL OR supervisor_role_id=?) AND (?=0 OR state!='resolved') ORDER BY rowid`,
  query.missionId ?? null, query.missionId ?? null, query.taskId ?? null, query.taskId ?? null,
  query.supervisorRoleId ?? null, query.supervisorRoleId ?? null, query.activeOnly ? 1 : 0).map(incidentRow);
}

function authorizedIncident(l: Ledger, actorId: RunId, incidentId: IncidentId) {
  const actor = currentRun(l, actorId);
  denyUnless(actor.root && ((actor.owner.kind === "head" && actor.task?.depth === 1) ||
    (actor.owner.kind === "executive" && actor.run.target.kind === "mission")), "Supervisor run required");
  const item = incident(l, incidentId);
  denyUnless(item.missionId === actor.root.id && item.supervisorRoleId === actor.owner.id && item.escalatedTo !== "owner",
    "Incident outside supervisory scope");
  if (actor.task) denyUnless(item.taskId && task(l, item.taskId).parentTaskId === actor.task.id,
    "Incident outside department task scope");
  requireThat(item.state !== "resolved", "Incident already resolved");
  return { actor, item };
}

function transition(l: Ledger, item: IncidentRecord, name: string, summary: string, payload: CompanyEventEnvelope["payload"]) {
  const row = one(l, "SELECT MAX(entity_rev) AS rev FROM events WHERE entity_type='incident' AND entity_id=?", item.id);
  emit(l, "incident", item.id, num(row, "rev") + 1, name, summary, item.missionId, payload);
}

export function closeIncident(l: Ledger, item: IncidentRecord, note: string | null, audit: CompanyEventEnvelope["payload"] = {}, at = now(l)) {
  // A system retry acknowledges the fault without declaring recovery. The same cause can then
  // update this ticket; a successful retry or normal task/mission reconciliation closes it.
  if (audit.by === "system" && audit.autoClosed !== true && item.escalatedTo !== "owner" &&
      isTechnicalIncident(item.kind) && isSoftFailure(item.failureKey)) {
    if (item.state !== "acknowledged") {
      change(l, "UPDATE incidents SET state='acknowledged',updated_at=? WHERE id=? AND state!='resolved'", at, item.id);
      transition(l, item, "incident.updated", "自动续跑中，保留待恢复工单", { ...audit, state: "acknowledged" });
    }
    return incident(l, item.id);
  }
  change(l, "UPDATE incidents SET state='resolved',resolution_note=?,updated_at=?,resolved_at=? WHERE id=? AND state!='resolved'",
    note, at, at, item.id);
  transition(l, item, "incident.resolved", "异常工单已关闭", audit);
  return incident(l, item.id);
}

const terminalReasons = {
  task_already_passed: "对应任务已通过验收",
  task_already_cancelled: "对应任务已取消",
  task_superseded: "对应任务已由其他路径交付完成并自动取消",
  mission_completed: "所属项目已完成交付",
  mission_cancelled: "所属项目已取消",
} as const;
type TerminalReason = keyof typeof terminalReasons;

export function autoIncidentClosureText(l: Ledger, item: IncidentRecord) {
  const audit = find(l, `SELECT json_extract(payload_json,'$.reasonCode') AS reason FROM events
    WHERE mission_id IS ? AND entity_type='incident' AND entity_id=? AND kind='incident.resolved'
      AND json_extract(payload_json,'$.autoClosed')=1 ORDER BY seq DESC LIMIT 1`, item.missionId, item.id);
  const reason = audit?.reason;
  return typeof reason === "string" && Object.hasOwn(terminalReasons, reason) ? terminalReasons[reason as TerminalReason] : null;
}

function autoCloseIncident(l: Ledger, item: IncidentRecord, reason: TerminalReason, at: number) {
  closeIncident(l, item, `${terminalReasons[reason]}，系统自动关闭此过期异常工单`,
    { by: "system", autoClosed: true, reasonCode: reason, taskId: item.taskId, closedAt: at }, at);
}
function autoCloseIncidents(l: Ledger, rows: Row[], reason: TerminalReason) {
  const at = now(l);
  for (const row of rows) autoCloseIncident(l, incidentRow(row), reason, at);
}

const closableIncidents = `FROM incidents i JOIN runs r ON r.id=i.run_id
  WHERE i.state!='resolved' AND NOT (i.kind='unknown_effects' AND json_array_length(r.pending_unknown_effects_json)>0)`;

export function closeStaleTaskIncidents(l: Ledger, taskId: TaskId, reason: TerminalReason) {
  autoCloseIncidents(l, all(l, `SELECT i.* ${closableIncidents} AND i.task_id=?`, taskId), reason);
}
export function closeStaleMissionIncidents(l: Ledger, missionId: MissionId, reason: TerminalReason) {
  autoCloseIncidents(l, all(l, `SELECT i.* ${closableIncidents} AND i.mission_id=?`, missionId), reason);
}

// A cancelled task is superseded only if the current revision records that exact transition.
const supersededEvidence = `SELECT 1 FROM events e WHERE e.mission_id=t.mission_id AND e.entity_type='task' AND e.entity_id=t.id
  AND e.entity_rev=t.rev AND e.kind='task.cancelled' AND json_extract(e.payload_json,'$.reason')='superseded'`;
export function wasSuperseded(l: Ledger, taskId: TaskId) {
  return !!find(l, `SELECT 1 FROM tasks t WHERE t.id=? AND t.state='cancelled' AND EXISTS (${supersededEvidence})`, taskId);
}
const staleIncidents = `${closableIncidents} AND (
  EXISTS (SELECT 1 FROM tasks t WHERE t.id=i.task_id AND t.state IN ('passed','cancelled')) OR
  EXISTS (SELECT 1 FROM missions m WHERE m.id=i.mission_id AND m.control_state IN ('completed','cancelled')))`;
export function hasStaleIncidents(l: Ledger) {
  return !!find(l, `SELECT 1 ${staleIncidents} LIMIT 1`);
}
export function reconcileStaleIncidents(l: Ledger) {
  const at = now(l);
  const rows = all(l, `SELECT i.* ${staleIncidents}`);
  for (const row of rows) {
    const item = incidentRow(row);
    const t = item.taskId ? task(l, item.taskId) : null;
    const state = item.missionId ? mission(l, item.missionId).controlState : null;
    const reason = t?.state === "passed" ? "task_already_passed" :
      t?.state === "cancelled" && wasSuperseded(l, t.id) ? "task_superseded" :
      state === "completed" ? "mission_completed" : state === "cancelled" ? "mission_cancelled" : "task_already_cancelled";
    autoCloseIncident(l, item, reason, at);
  }
}

export function resolveIncident(l: Ledger, actorId: RunId, incidentId: IncidentId, note?: string) {
  const { item } = authorizedIncident(l, actorId, incidentId);
  denyUnless(item.kind !== "unknown_effects" && item.kind !== "policy_violation" &&
    !run(l, item.runId).pendingUnknownEffects.length, "Owner reconciliation required");
  return closeIncident(l, item, note === undefined ? null : text(note));
}

export function closeTaskIncidents(l: Ledger, taskId: TaskId, note: string | null) {
  for (const item of listIncidents(l, { taskId, activeOnly: true })) {
    if (item.escalatedTo !== "owner" && item.kind !== "unknown_effects" && item.kind !== "policy_violation")
      closeIncident(l, item, note);
  }
}

export function closeOwnerTaskIncidents(l: Ledger, taskId: TaskId, note: string | null) {
  for (const item of listIncidents(l, { taskId, activeOnly: true })) {
    if (item.kind === "unknown_effects" && run(l, item.runId).pendingUnknownEffects.length > 0) continue;
    closeIncident(l, item, note);
  }
}

export function closeRunIncidents(l: Ledger, runId: RunId, kind: IncidentKind, note: string) {
  for (const row of all(l, "SELECT * FROM incidents WHERE run_id=? AND kind=? AND state!='resolved'", runId, kind))
    closeIncident(l, incidentRow(row), note);
}

export function closeRecoveredIncidents(l: Ledger, r: Run) {
  if (!r.missionId || r.target.kind === "chat") return;
  for (const row of all(l, `SELECT i.* FROM incidents i JOIN runs prev ON prev.id=i.run_id
    WHERE i.mission_id=? AND i.task_id IS ? AND i.state='acknowledged' AND i.kind IN (${technicalKindSql})
      AND prev.mission_epoch IS ? AND prev.target_rev=? AND prev.attempt<?`, r.missionId,
  r.target.kind === "task" ? r.target.taskId : null, r.missionEpoch, r.targetRev, r.attempt))
    closeIncident(l, incidentRow(row), "同一目标已成功续跑", { by: "system", autoClosed: true, runId: r.id });
}

export function escalateIncident(l: Ledger, actorId: RunId, incidentId: IncidentId,
  target: IncidentEscalationTarget, summary: string) {
  const { actor, item } = authorizedIncident(l, actorId, incidentId);
  denyUnless(target === (actor.owner.kind === "head" ? "executive" : "owner"), "Invalid escalation target for this role");
  change(l, `UPDATE incidents SET state='escalated',escalated_to=?,supervisor_role_id=?,resolution_note=?,updated_at=? WHERE id=?`,
    target, target === "executive" ? actor.root!.executiveRoleId : null, text(summary), now(l), item.id);
  transition(l, item, "incident.escalated", "异常已升级", { target, actorRunId: actorId });
  return incident(l, item.id);
}

export function escalateHeadIncidents(l: Ledger, parent: Task) {
  const root = mission(l, parent.missionId);
  for (const row of all(l, `SELECT i.* FROM incidents i JOIN tasks t ON t.id=i.task_id WHERE t.parent_task_id=?
    AND i.state IN ('open','acknowledged') AND i.supervisor_role_id=?`, parent.id, parent.effectiveOwnerRoleId)) {
    const item = incidentRow(row);
    change(l, `UPDATE incidents SET state='escalated',escalated_to='executive',supervisor_role_id=?,updated_at=? WHERE id=?`,
      root.executiveRoleId, now(l), item.id);
    transition(l, item, "incident.escalated", "部门负责人本次未能处置", { target: "executive" });
  }
}

/** Only the direct supervisor gets a new notification edge for a failed specialist. */
export function reopenTaskIncidentsForSupervisor(l: Ledger, t: Task, audit: CompanyEventEnvelope["payload"]) {
  if (t.depth !== 2) return false;
  const parent = task(l, t.parentTaskId);
  const dept = department(l, t.departmentId), head = role(l, dept.headRoleId);
  if (parent.depth !== 1 || parent.missionId !== t.missionId || parent.departmentId !== t.departmentId ||
      parent.effectiveOwnerRoleId !== head.id || dept.lifecycle !== "active" || head.kind !== "head" ||
      head.status !== "active" || head.departmentId !== dept.id) return false;
  let changed = false;
  for (const row of all(l, `SELECT * FROM incidents WHERE mission_id=? AND task_id=? AND state!='resolved'
    AND escalated_to IS NOT 'owner' AND kind IN (${technicalKindSql},'conflict') ORDER BY rowid`, t.missionId, t.id)) {
    const item = incidentRow(row);
    if (isOwnerBlockedIncident(l, item)) continue;
    change(l, `UPDATE incidents SET state='open',escalated_to=NULL,supervisor_role_id=?,updated_at=? WHERE id=?`,
      head.id, now(l), item.id);
    transition(l, item, "incident.updated", "技术工单已重新交由当前组长处理",
      { ...audit, state: "open", target: "head", taskId: t.id, runId: item.runId, supervisorRoleId: head.id });
    changed = true;
  }
  return changed;
}

export function routeIncidentToExecutive(l: Ledger, item: IncidentRecord, audit: CompanyEventEnvelope["payload"]) {
  if (!item.missionId || item.state === "resolved" || item.escalatedTo === "owner" || isOwnerBlockedIncident(l, item)) return false;
  const { executiveRoleId } = mission(l, item.missionId);
  change(l, `UPDATE incidents SET state='escalated',escalated_to='executive',supervisor_role_id=?,updated_at=? WHERE id=?`,
    executiveRoleId, now(l), item.id);
  // A deliberate re-delivery gets a new routing edge even if the destination is unchanged.
  transition(l, item, "incident.escalated", "系统已将工单交由大脑处理",
    { ...audit, target: "executive", taskId: item.taskId, runId: item.runId, supervisorRoleId: executiveRoleId });
  return true;
}

// A notification is a durable delivery edge for the current routing, not resolution of the incident.
export function pendingIncidentIds(l: Ledger, missionId: MissionId): IncidentId[] {
  return all(l, `SELECT i.id FROM incidents i WHERE i.mission_id=? AND i.state IN ('open','escalated')
    AND i.supervisor_role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM events e
      LEFT JOIN runs sr ON sr.id=json_extract(e.payload_json,'$.supervisorRunId')
      WHERE e.entity_type='incident' AND e.entity_id=i.id AND e.kind='incident.notified'
      AND (sr.id IS NULL OR sr.state NOT IN ('failed','cancelled','paused'))
      AND e.seq > (SELECT MAX(route.seq) FROM events route WHERE route.entity_type='incident' AND route.entity_id=i.id
        AND route.kind IN ('incident.opened','incident.escalated','incident.updated'))) ORDER BY i.rowid`, missionId).map(r => str(r, "id"));
}

export function notifyIncidents(l: Ledger, r: Run, ids: readonly IncidentId[]) {
  if (!ids.length) return;
  const actor = currentRun(l, r.id);
  denyUnless(actor.root && (actor.task?.depth === 1 || actor.run.target.kind === "mission"));
  const pending = new Set(pendingIncidentIds(l, actor.root.id));
  for (const incidentId of new Set(ids)) {
    requireThat(pending.has(incidentId), "Incident already routed");
    const { item } = authorizedIncident(l, r.id, incidentId);
    transition(l, item, "incident.notified", "工单已送交上级", { supervisorRunId: r.id });
  }
}

function heartbeatRow(row: Row): RunHeartbeatRecord {
  return {
    runId: str(row, "run_id"), missionId: optional(row, "mission_id"), taskId: optional(row, "task_id"),
    roleId: str(row, "role_id"), phase: str(row, "phase"), detail: optional(row, "detail"),
    lastHeartbeatAt: num(row, "last_heartbeat_at"), updatedAt: num(row, "updated_at"),
  };
}

export function recordHeartbeat(l: Ledger, runId: RunId, phase: RunPhase, detail?: string): RunHeartbeatRecord | null {
  input(RUN_PHASES.includes(phase));
  const r = run(l, runId);
  if (r.state !== "running" && r.state !== "waiting_approval" && r.state !== "draining") return null;
  const at = now(l), status = r.state === "running" ? phase : r.state;
  change(l, `INSERT INTO run_heartbeats(run_id,mission_id,task_id,role_id,phase,detail,last_heartbeat_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET phase=excluded.phase,detail=excluded.detail,
    last_heartbeat_at=excluded.last_heartbeat_at,updated_at=CASE WHEN phase!=excluded.phase OR detail IS NOT excluded.detail
      THEN excluded.updated_at ELSE updated_at END`,
  r.id, r.missionId, r.target.kind === "task" ? r.target.taskId : null, r.roleId, status,
  detail === undefined ? null : text(detail, 160), at, at);
  return heartbeatRow(one(l, "SELECT * FROM run_heartbeats WHERE run_id=?", runId));
}

export function listActiveHeartbeats(l: Ledger, missionId?: MissionId): RunHeartbeatRecord[] {
  return all(l, `SELECT h.* FROM run_heartbeats h JOIN runs r ON r.id=h.run_id
    WHERE r.state IN ('running','waiting_approval','draining') AND (? IS NULL OR h.mission_id=?)
    ORDER BY h.last_heartbeat_at,h.rowid`, missionId ?? null, missionId ?? null).map(heartbeatRow);
}

export function clearHeartbeat(l: Ledger, runId: RunId) {
  execute(l, "DELETE FROM run_heartbeats WHERE run_id=?", runId);
}

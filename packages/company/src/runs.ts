import { recordDiagnosis } from "./diagnoses.ts";
import {
  RUN_LIMITS, type ArtifactId, type Mission, type Run, type RunId, type RunInput, type SegmentId, type Task,
} from "../../contracts/src/index.ts";
import { currentRun, headTask } from "./access.ts";
import { inspectDeliveryResult, requireDeliveryResult } from "./artifacts.ts";
import { chatRoutes } from "./chat-routes.ts";
import { cancelRunCards } from "./approvals.ts";
import { clearHeartbeat, closeRecoveredIncidents, closeRunIncidents, escalateHeadIncidents, isSoftFailure, isTechnicalIncident,
  openIncident, type IncidentInput } from "./incidents.ts";
import { all, change, CompanyError, decode, emit, find, id, input, json, now, num, one, optional, requireThat, str, type Ledger } from "./ledger.ts";
import { activeMission, company, message, role, run, task, version } from "./records.ts";
import { allowed, key, record, shape } from "./validate.ts";

function dependenciesReady(l: Ledger, t: Task) {
  requireThat(!find(l, `SELECT 1 FROM task_deps d JOIN tasks p ON p.id=d.prerequisite
    WHERE d.dependent=? AND p.state!='passed'`, t.id), "Waiting for prerequisite");
}
function resolveTarget(l: Ledger, request: RunInput) {
  input(request && typeof request === "object");
  if (request.kind === "chat") {
    shape(request, ["kind", "messageId"]);
    const msg = message(l, request.messageId);
    const root = msg.targetMissionId && msg.targetEpoch !== null ? activeMission(l, msg.targetMissionId, msg.targetEpoch) : null;
    requireThat(!find(l, "SELECT 1 FROM runs WHERE message_id=? AND state='succeeded'", msg.id), "Message already handled");
    return { root, targetId: msg.id, targetRev: 1, profile: { ...version(l, msg.executiveRoleVersionId), modelRoute: msg.executiveModelSnapshot } };
  }
  input(request.kind === "mission" || request.kind === "task");
  shape(request, ["kind", request.kind === "task" ? "taskId" : "missionId", "expectedEpoch", "expectedRev"]);
  const targetRef = request.kind === "task" ? task(l, request.taskId) : request;
  const root = activeMission(l, targetRef.missionId, request.expectedEpoch);
  const t = "depth" in targetRef ? targetRef : null;
  const target = t ?? root;
  requireThat(target.rev === request.expectedRev, "Target changed");
  if (t) {
    requireThat(["queued", "failed", "returned"].includes(t.state), "Task already submitted or active");
    dependenciesReady(l, t);
  }
  const owner = role(l, t?.effectiveOwnerRoleId ?? root.executiveRoleId);
  requireThat(owner.status === "active", "Inactive assignment");
  if (t) return { root, targetId: t.id, targetRev: t.rev, profile: owner.profile };
  const pool = company(l).allowedModels;
  const valid = (pick: typeof owner.profile.modelRoute) => pool.some(m => m.provider === pick.provider && m.model === pick.model);
  const brain = chatRoutes(l).brain;
  const source = message(l, root.sourceMessageId);
  // Preserve the initiating executive's snapshot when there is no eligible brain route.
  // A project opened by a department chat must not inherit that department head's model.
  const sourceIsExecutive = version(l, source.executiveRoleVersionId).roleId === owner.id;
  const fallback = sourceIsExecutive && valid(source.executiveModelSnapshot) ? source.executiveModelSnapshot : owner.profile.modelRoute;
  const profile = { ...owner.profile, modelRoute: brain && valid(brain) ? brain : fallback };
  return { root, targetId: root.id, targetRev: root.rev, profile };
}

export function getTargetFailureCount(l: Ledger, r: Run) {
  return num(one(l, `SELECT COUNT(*) n FROM runs WHERE target_kind=? AND target_id=(SELECT target_id FROM runs WHERE id=?)
    AND state='failed' AND mission_epoch IS ? AND target_rev=?`, r.target.kind, r.id, r.missionEpoch, r.targetRev), "n");
}

export function isRunCircuitOpen(l: Ledger, runId: RunId) {
  const r = run(l, runId);
  return r.consecutiveFailures >= RUN_LIMITS.consecutiveFailures || getTargetFailureCount(l, r) >= RUN_LIMITS.failedAttemptsPerVersion;
}

export function queueRun(l: Ledger, request: RunInput) {
  const { root, targetId, targetRev, profile } = resolveTarget(l, request);
  allowed(company(l).allowedModels, profile.modelRoute);
  const last = find(l, "SELECT * FROM runs WHERE target_kind=? AND target_id=? ORDER BY attempt DESC LIMIT 1", request.kind, targetId);
  const attempt = last ? num(last, "attempt") + 1 : 1;
  const epoch = root?.epoch ?? null;
  if (last) {
    requireThat(!["queued", "running", "waiting_approval", "draining"].includes(String(last.state)), "Target occupied");
    if (last.mission_epoch === epoch && last.target_rev === targetRev && last.state === "succeeded" && request.kind === "task") {
      const cp = run(l, str(last, "id")).checkpoint;
      if (cp?.kind === "owner_decision") requireThat(cp.decisionId && find(l, `SELECT 1 FROM events WHERE kind='task.decision_resolved'
        AND entity_id=? AND json_extract(payload_json,'$.decisionId')=? AND json_extract(payload_json,'$.outcome')='proceed'`,
        targetId, cp.decisionId), "等待老板拍板");
    }
    if (last.mission_epoch === epoch && last.target_rev === targetRev)
      requireThat(!isRunCircuitOpen(l, str(last, "id")), "Retry fuse open", "circuit_open");
  }
  const runId = id<"run">();
  change(l, `INSERT INTO runs(id,target_kind,target_id,mission_id,task_id,message_id,role_id,role_version_id,attempt,
    exec_session_id,workspace_id,mission_epoch,target_rev,model_snapshot_json,state,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?)`,
  runId, request.kind, targetId, root?.id ?? null, request.kind === "task" ? targetId : null,
  request.kind === "chat" ? targetId : null, profile.roleId, profile.id, attempt,
  id<"session">(), id<"workspace">(), epoch, targetRev, json(profile.modelRoute), now(l));
  emit(l, "run", runId, attempt, "run.queued", "准备执行", root?.id ?? null, { targetId, targetRev, epoch });
  return run(l, runId);
}

export function cancelQueuedChatRun(l: Ledger, runId: RunId, summary = "未启动的回复已改向") {
  const r = run(l, runId);
  requireThat(r.state === "queued" && r.target.kind === "chat", "Chat run is no longer queued");
  change(l, "UPDATE runs SET state='cancelled' WHERE id=? AND state='queued'", r.id);
  emit(l, "run", r.id, r.attempt, "run.cancelled", summary, r.missionId);
}

export function cancelQueuedBrainRun(l: Ledger, runId: RunId, segmentId: SegmentId) {
  const r = run(l, runId);
  requireThat(r.state === "queued" && r.target.kind === "chat", "Brain run is no longer queued");
  const msg = message(l, r.target.messageId);
  requireThat(msg.segmentId === segmentId && msg.chatLane === "brain" && version(l, r.roleVersionId).kind === "executive",
    "Not a brain run in this segment");
  cancelQueuedChatRun(l, r.id, "未启动的大脑推演已改向");
}

export function dispatchRun(l: Ledger, runId: RunId) {
  const actor = currentRun(l, runId, "queued");
  const slots = one(l, "SELECT COUNT(*) n FROM runs WHERE state IN ('running','waiting_approval','draining')");
  requireThat(num(slots, "n") < RUN_LIMITS.concurrent, "Execution slots occupied", "busy");
  if (actor.task) {
    dependenciesReady(l, actor.task);
    change(l, `UPDATE tasks SET state='running' WHERE id=? AND rev=? AND state IN ('queued','failed','returned')`,
      actor.task.id, actor.task.rev);
  }
  change(l, "UPDATE runs SET state='running' WHERE id=? AND state='queued'", runId);
  emit(l, "run", runId, actor.run.attempt, "run.started", "开始执行", actor.run.missionId, { roleId: actor.run.roleId });
  return run(l, runId);
}

export function saveCheckpoint(l: Ledger, runId: RunId, checkpoint: Readonly<Record<string, string>>) {
  const actor = currentRun(l, runId);
  change(l, "UPDATE runs SET checkpoint_json=? WHERE id=? AND state='running'", json(record(checkpoint)), runId);
  emit(l, "run", runId, actor.run.attempt, "run.checkpoint", "已保存进度", actor.run.missionId);
  return run(l, runId);
}

export function failRun(l: Ledger, runId: RunId, reasonKey: string, incident?: IncidentInput) {
  const state = run(l, runId).state;
  requireThat(state === "running" || (state === "waiting_approval" && incident?.kind === "stalled"), "Attempt is not running");
  const { run: r, task: t } = currentRun(l, runId, state);
  input(typeof reasonKey === "string");
  const cause = key(reasonKey.normalize("NFKC").trim().toLowerCase());
  const prev = find(l, `SELECT failure_key,consecutive_failures FROM runs WHERE target_kind=? AND
    target_id=(SELECT target_id FROM runs WHERE id=?) AND attempt=? AND target_rev=? AND mission_epoch IS ? AND state='failed'`,
  r.target.kind, runId, r.attempt - 1, r.targetRev, r.missionEpoch);
  const streak = prev?.failure_key === cause ? num(prev, "consecutive_failures") + 1 : 1;
  cancelRunCards(l, runId, "approval_run_ended");
  change(l, "UPDATE runs SET state='failed',failure_key=?,consecutive_failures=? WHERE id=? AND state=?", cause, streak, runId, state);
  clearHeartbeat(l, runId);
  if (t) change(l, "UPDATE tasks SET state='failed' WHERE id=? AND state='running'", t.id);
  emit(l, "run", runId, r.attempt, "run.failed", "本次执行失败", r.missionId, { streak });
  const failed = run(l, runId), count = getTargetFailureCount(l, failed);
  if (cause !== "cancelled") recordDiagnosis(l, runId,
    cause.startsWith("blocker_") || ["stalled", "read_only_spin", "tool_spin", "tool_error_loop", "run_budget_exceeded"].includes(cause) ? "blocker" : "failure", cause);
  const repeated = streak >= RUN_LIMITS.consecutiveFailures;
  const needsOwner = cause === "policy_violation" || cause === "unknown_effects" || incident?.kind === "policy_violation" ||
    incident?.kind === "unknown_effects" || incident?.detail?.allAccountsExhausted === true || incident?.detail?.requiresOwner === true ||
    incident?.detail?.requiresModelSwitch === true;
  const escalatedTo = needsOwner ? "owner" : incident?.escalatedTo ??
    (r.target.kind === "mission" ? (isSoftFailure(cause) ? "executive" : "owner") : t?.depth === 1 ? "executive" : undefined);
  const route = escalatedTo ? { escalatedTo } : {};
  const circuitOpen = repeated || count >= RUN_LIMITS.failedAttemptsPerVersion;
  if (t?.depth === 1 && (circuitOpen || needsOwner || !isSoftFailure(cause))) escalateHeadIncidents(l, t);
  if (circuitOpen) {
    emit(l, "run", runId, r.attempt, "run.circuit_open", repeated ? "连续遇到相同问题，已停止重试" : "失败次数达到安全上限",
      r.missionId, { streak });
    if (r.missionId !== null) openIncident(l, runId, { kind: "circuit_open", severity: "error", detail: { ...incident?.detail, streak, count }, ...route });
  }
  if (r.missionId !== null && (incident || t || r.target.kind === "mission") &&
      (!circuitOpen || (incident && !isTechnicalIncident(incident.kind)))) {
    openIncident(l, runId, { kind: "run_failed", severity: "error", ...incident, ...route });
  }
  return failed;
}

export function succeed(l: Ledger, r: Run) {
  cancelRunCards(l, r.id, "approval_run_ended");
  clearHeartbeat(l, r.id);
  closeRunIncidents(l, r.id, "approval_timeout", "执行已结束");
  closeRecoveredIncidents(l, r);
  change(l, "UPDATE runs SET state='succeeded' WHERE id=? AND state='running'", r.id);
  emit(l, "run", r.id, r.attempt, "run.succeeded", "本次执行已结束", r.missionId);
  return run(l, r.id);
}

export function inspectPassedChildren(l: Ledger, parent: Task | Mission) {
  const scope = parent.depth === 0 ? "mission_id=? AND depth=1" : "parent_task_id=?";
  const children = all(l, "SELECT state,criteria_ids_json,result_artifact_id FROM tasks WHERE " + scope, parent.id);
  const blocked = (error: string) => ({ ok: false as const, reason: "children_not_ready" as const, error });
  if (children.some(row => row.state !== "passed" && row.state !== "cancelled")) return blocked("Children unfinished");
  const passed = children.filter(row => row.state === "passed");
  if (children.length) {
    const covered = new Set(passed.flatMap(row => decode<string[]>(row, "criteria_ids_json")));
    const criteria = parent.depth === 0 ? parent.acceptance.map(c => c.id) : parent.criteriaIds;
    const missing = criteria.filter(id => !covered.has(id));
    if (!passed.length || missing.length) return blocked(missing.length
      ? "Child acceptance incomplete: missing " + missing.join(", ") : "Child acceptance incomplete");
  }
  const passedResults = passed.flatMap(row => {
    const id = optional<ArtifactId>(row, "result_artifact_id");
    return id ? [id] : [];
  });
  return { ok: true as const, hasChildren: children.length > 0, passedResults };
}

export function requirePassedChildren(l: Ledger, parent: Task | Mission) {
  const ready = inspectPassedChildren(l, parent);
  if (!ready.ok) throw new CompanyError("conflict", ready.error);
  return ready;
}

export function preflightTaskReport(l: Ledger, runId: RunId, result: unknown) {
  const { parent } = headTask(l, runId);
  const ready = inspectPassedChildren(l, parent);
  return ready.ok ? inspectDeliveryResult(l, { missionId: parent.missionId, runId, passedResults: ready.passedResults }, result) : ready;
}

export function finishRun(l: Ledger, runId: RunId, result?: ArtifactId) {
  const { run: r, task: t } = currentRun(l, runId);
  if (t) {
    const { passedResults } = requirePassedChildren(l, t);
    if (result !== undefined && t.depth === 1) requireDeliveryResult(l, { missionId: t.missionId, runId, passedResults }, result);
    else if (result !== undefined) {
      key(result);
      const artifact = one(l, "SELECT * FROM artifacts WHERE id=?", result);
      requireThat(artifact.mission_id === t.missionId && artifact.run_id === r.id &&
        !find(l, "SELECT 1 FROM artifacts WHERE parent_artifact_id=?", result), "Result is not from this attempt");
    }
    change(l, "UPDATE tasks SET state='review',result_artifact_id=? WHERE id=? AND state='running' AND rev=?",
      result ?? null, t.id, t.rev);
    emit(l, "task", t.id, t.rev, "task.submitted", "已提交验收", t.missionId, { runId });
  } else input(result === undefined, "Only tasks submit results for review");
  return succeed(l, r);
}

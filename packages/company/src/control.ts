import { closeStaleMissionIncidents } from "./incidents.ts";
import { isParallelReadOnlyTool, type DrainHandle, type MissionId, type PauseResult, type Run, type RunId, type TaskId } from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { cancelRootCards, cancelRunCards } from "./approvals.ts";
import { clearHeartbeat, closeRunIncidents, openIncident, recordHeartbeat } from "./incidents.ts";
import {
  all, change, emit, find, json, now, num, optional, requireThat, str, write, CompanyError, type Ledger,
} from "./ledger.ts";
import { activeMission, company, mission, run, runRow, taskQuery, taskRow, version } from "./records.ts";
import { queueRun } from "./runs.ts";
import { closeBrowsers, settleInterruptedTool } from "./tools.ts";
import { cascadeEvidence, restoreBlockers } from "./schema-v12.ts";
import { strings, text } from "./validate.ts";

const inFlight = "('running','waiting_approval','draining')";
function clearQueue(l: Ledger, missionId: MissionId) {
  for (const row of all(l, "SELECT * FROM runs WHERE mission_id=? AND state='queued'", missionId)) {
    const r = runRow(row);
    change(l, "UPDATE runs SET state='cancelled' WHERE id=? AND state='queued'", r.id);
    emit(l, "run", r.id, r.attempt, "run.cancelled", "未启动的派发已撤销", missionId);
  }
}

function unresolved(l: Ledger, missionId: MissionId) {
  return find(l, "SELECT 1 FROM runs WHERE mission_id=? AND pending_unknown_effects_json!='[]'", missionId);
}

/** Close the gate in the transaction. Only after commit may the host signal these exact sessions. */
export function pauseMission(l: Ledger, missionId: MissionId, expectedEpoch: number, audit: Record<string, string> = {}): PauseResult {
  const root = activeMission(l, missionId, expectedEpoch);
  const live = all(l, "SELECT * FROM runs WHERE mission_id=? AND state IN ('running','waiting_approval') ORDER BY rowid",
    missionId).map(runRow);
  const state = live.length ? "pausing" : "paused";
  change(l, `UPDATE missions SET control_state=?,epoch=epoch+1,rev=rev+1
    WHERE id=? AND control_state='active' AND epoch=?`, state, missionId, expectedEpoch);
  closeBrowsers(l, missionId);
  cancelRootCards(l, missionId, "approval_binding_changed");
  clearQueue(l, missionId);
  const draining: DrainHandle[] = live.map(r => {
    const { id, execSessionId, workspace, targetRev, missionEpoch } = r;
    change(l, "UPDATE runs SET state='draining' WHERE id=? AND mission_epoch=? AND state=?", id, expectedEpoch, r.state);
    recordHeartbeat(l, id, "draining");
    emit(l, "run", id, r.attempt, "run.draining", "正在停止执行", missionId);
    return { id, execSessionId, workspace, targetRev, missionEpoch };
  });
  emit(l, "mission", missionId, root.rev + 1, "mission." + state, live.length ? "正在暂停" : "项目已暂停",
    missionId, { ...audit, epoch: expectedEpoch + 1, count: live.length });
  return { mission: mission(l, missionId), draining };
}

export function markRunDrained(l: Ledger, runId: RunId, unknownEffects?: readonly string[]) {
  const r = run(l, runId);
  requireThat(r.state === "draining" && r.missionId && r.missionEpoch !== null, "Not awaiting a stop acknowledgement");
  const root = mission(l, r.missionId);
  requireThat(root.controlState === "pausing" && root.epoch === r.missionEpoch + 1, "Late stop acknowledgement");
  const evidence = recoveryEvidence(l, r, unknownEffects ?? [], false);
  guardConfirmedEffects(l, r, evidence.confirmed);
  return drainRun(l, r, root, evidence.effects);
}

function drainRun(l: Ledger, r: Run, root: ReturnType<typeof mission>, effects: readonly string[]) {
  const runId = r.id;
  settleInterruptedTool(l, runId);
  change(l, "UPDATE runs SET state='paused',pending_unknown_effects_json=? WHERE id=? AND state='draining'", json(effects), runId);
  clearHeartbeat(l, runId);
  closeRunIncidents(l, runId, "approval_timeout", "执行已停止");
  if (effects.length) openIncident(l, runId, {
    kind: "unknown_effects", severity: "critical", escalatedTo: "owner", detail: { count: effects.length },
  });
  if (r.target.kind === "task") {
    change(l, "UPDATE tasks SET state='queued' WHERE id=? AND rev=? AND state='running'", r.target.taskId, r.targetRev);
  }
  emit(l, "run", r.id, r.attempt, "run.drained", effects.length ? "停止后有结果待核实" : "已停止执行",
    root.id, { unknown: effects.length });
  if (!find(l, "SELECT 1 FROM runs WHERE mission_id=? AND state IN " + inFlight, root.id)) {
    change(l, "UPDATE missions SET control_state='paused',rev=rev+1 WHERE id=? AND epoch=? AND control_state='pausing'",
      root.id, root.epoch);
    emit(l, "mission", root.id, root.rev + 1, "mission.paused", "项目已暂停", root.id, { epoch: root.epoch });
  }
  return mission(l, root.id);
}

/** Trusted owner action; a reconciliation is not permission to repeat an operation. */
export function confirmEffects(l: Ledger, missionId: MissionId, expectedEpoch: number, runId: RunId, note: string) {
  const root = mission(l, missionId);
  const r = run(l, runId);
  requireThat(root.epoch === expectedEpoch && root.controlState === "paused" && r.missionId === root.id &&
    r.state === "paused" && r.pendingUnknownEffects.length && !r.reconciliation, "No matching uncertainty");
  const evidence = { effects: r.pendingUnknownEffects, note: text(note), at: now(l), by: company(l).ownerPrincipal };
  change(l, `UPDATE runs SET pending_unknown_effects_json='[]',reconciliation_json=?
    WHERE id=? AND state='paused' AND reconciliation_json IS NULL`, json(evidence), runId);
  emit(l, "run", runId, r.attempt, "run.effects_confirmed", "已记录核实结果", missionId);
  closeRunIncidents(l, runId, "unknown_effects", evidence.note);
  closeRunIncidents(l, runId, "restart_interrupted", evidence.note);
  return run(l, runId);
}

export function resumeMission(l: Ledger, missionId: MissionId, expectedEpoch: number, audit: Record<string, string> = {}) {
  const root = mission(l, missionId);
  requireThat(root.epoch === expectedEpoch, "Stale project generation");
  requireThat(!unresolved(l, missionId) && !find(l, "SELECT 1 FROM runs WHERE mission_id=? AND state IN " + inFlight, missionId),
    "Resolve unknown results and finish stopping before resuming");
  change(l, `UPDATE missions SET control_state='active',epoch=epoch+1,rev=rev+1
    WHERE id=? AND control_state='paused' AND epoch=?`, missionId, expectedEpoch);
  emit(l, "mission", root.id, root.rev + 1, "mission.resumed", "项目已恢复", root.id, { ...audit, epoch: root.epoch + 1 });
  return mission(l, root.id);
}

export function cancelMission(l: Ledger, missionId: MissionId, expectedEpoch: number) {
  const root = mission(l, missionId);
  requireThat(root.epoch === expectedEpoch, "Stale project generation");
  requireThat(!unresolved(l, missionId) && !find(l, "SELECT 1 FROM runs WHERE mission_id=? AND state IN " + inFlight, missionId),
    "Stop and reconcile running work first");
  change(l, `UPDATE missions SET control_state='cancelled',epoch=epoch+1,rev=rev+1
    WHERE id=? AND control_state IN ('paused','active') AND epoch=?`, missionId, expectedEpoch);
  closeBrowsers(l, missionId);
  cancelRootCards(l, missionId, "approval_mission_ended");
  clearQueue(l, missionId);
  const cancelledTaskIds: TaskId[] = [];
  const epoch = root.epoch + 1;
  for (const row of all(l, taskQuery + " WHERE t.mission_id=? AND t.state NOT IN ('passed','cancelled') ORDER BY t.rowid", missionId)) {
    const t = taskRow(row);
    change(l, "UPDATE tasks SET state='cancelled',rev=rev+1 WHERE id=? AND rev=?", t.id, t.rev);
    emit(l, "task", t.id, t.rev + 1, "task.cancelled", "任务已取消", root.id,
      { cascade: true, previousState: t.state, missionEpoch: epoch });
    cancelledTaskIds.push(t.id);
  }
  closeStaleMissionIncidents(l, missionId, "mission_cancelled");
  emit(l, "mission", root.id, root.rev + 1, "mission.cancelled", "项目已取消", root.id,
    { epoch, previousControlState: root.controlState, cancelledTaskIds });
  return mission(l, root.id);
}

export function restoreMission(l: Ledger, missionId: MissionId, expectedEpoch: number, note?: string,
  audit: Readonly<{ by?: string }> = {}) {
  const root = mission(l, missionId);
  requireThat(root.epoch === expectedEpoch, "Stale project generation");
  requireThat(root.controlState === "cancelled", "Only a cancelled project can be restored");
  requireThat(!find(l, `SELECT 1 FROM missions m WHERE m.id=? AND EXISTS (${restoreBlockers})`, missionId),
    "Stop and reconcile running work first");
  const reason = note === undefined ? null : text(note);
  const by = audit.by ?? "owner";
  const cancelled = find(l, `SELECT seq FROM events WHERE mission_id=? AND entity_type='mission' AND entity_id=?
    AND kind='mission.cancelled' AND entity_rev=? AND json_extract(payload_json,'$.epoch')=?`, missionId, missionId, root.rev, root.epoch);
  requireThat(cancelled && typeof cancelled.seq === "number", "Missing project cancellation evidence");
  const candidates = all(l, `SELECT t.id,t.rev,t.result_artifact_id,json_extract(e.payload_json,'$.previousState') AS prior,
    (SELECT x.kind FROM events x WHERE x.mission_id=t.mission_id AND x.entity_type='task' AND x.entity_id=t.id
      AND x.seq<e.seq AND x.kind IN ('task.submitted','task.returned','task.retried','task.reopened','task.restored')
      ORDER BY x.seq DESC LIMIT 1) AS last_review_event
    FROM tasks t JOIN events c ON c.mission_id=t.mission_id AND c.seq=?
      JOIN events e ON e.mission_id=t.mission_id AND e.entity_id=t.id AND e.entity_rev=t.rev
    WHERE t.state='cancelled' AND (${cascadeEvidence}) ORDER BY e.seq`, cancelled.seq);
  const epoch = root.epoch + 1;
  change(l, `UPDATE missions SET control_state='active',epoch=?,rev=rev+1 WHERE id=? AND control_state='cancelled' AND epoch=?`,
    epoch, missionId, expectedEpoch);
  const restoredTaskIds: TaskId[] = [];
  for (const row of candidates) {
    const id = str<TaskId>(row, "id");
    const rev = num(row, "rev");
    const state = row.prior === "returned" || row.prior === "failed" ? row.prior :
      row.result_artifact_id && (row.prior === "review" || (row.prior == null && row.last_review_event === "task.submitted"))
        ? "review" : "queued";
    change(l, "UPDATE tasks SET state=?,rev=rev+1 WHERE id=? AND state='cancelled' AND rev=?", state, id, rev);
    emit(l, "task", id, rev + 1, "task.restored", "任务已从项目取消恢复", missionId, { state, epoch, by });
    restoredTaskIds.push(id);
  }
  emit(l, "mission", root.id, root.rev + 1, "mission.restored", "误取消项目已恢复", root.id,
    { epoch, previousControlState: "cancelled", restoredTaskIds, note: reason, by });
  return mission(l, root.id);
}

const tracked = "run.recovery_tracked", started = "run.recovery_effect_started", finished = "run.recovery_effect_finished";
const replayGuard = "run.restart_effect_guarded";
const extraEffects = new Set(["task.git_diff", "task.git_merge", "task.git_rollback"]);
const readOnly = new Set(["pi.terminal", "text.count", "workspace.list", "workspace.read", "workspace.diff", "browser.snapshot",
  "host.screen", "desktop.screen", "sandbox.exec", "pi.read", "pi.grep", "pi.find", "pi.ls", "pi.vault.list",
  "pi.mail.list", "pi.mail.read", "pi.memory_recall", "pi.memory_reflect"]);

/** Recovered attempts must not repeat a settled effect even if the adapter lost its conversation. */
export function assertRecoveryReplaySafe(l: Ledger, runId: RunId, name: string) {
  const r = run(l, runId);
  if (r.missionId && find(l, `SELECT 1 FROM events e JOIN runs prior ON prior.id=e.entity_id
      JOIN runs next ON next.id=? AND next.target_kind=prior.target_kind AND next.target_id=prior.target_id
      WHERE e.entity_type='run' AND e.mission_id=? AND e.kind=? AND json_extract(e.payload_json,'$.tool')=?`,
    runId, r.missionId, replayGuard, name))
    throw new CompanyError("denied", "该工具在上次中断前已执行；恢复后不能重放该外部动作");
}

/** Host-only: declare complete dispatch coverage before invoking the adapter. Legacy attempts have no such proof. */
export function markRecoveryTracking(l: Ledger, runId: RunId) {
  const { run: r } = currentRun(l, runId);
  requireThat(r.missionId && r.target.kind !== "chat", "Only projects opt into recovery tracking");
  if (!find(l, "SELECT 1 FROM events WHERE entity_type='run' AND entity_id=? AND kind=?", r.id, tracked))
    emit(l, "run", r.id, r.attempt, tracked, "已启用项目中断审计", r.missionId);
}

function extraEffect(l: Ledger, runId: RunId, name: string, kind: typeof started | typeof finished) {
  const { run: r } = currentRun(l, runId);
  const prior = find(l, `SELECT kind, json_extract(payload_json,'$.tool') tool FROM events
    WHERE entity_type='run' AND entity_id=? AND kind IN (?,?) ORDER BY seq DESC LIMIT 1`, runId, started, finished);
  requireThat(r.missionId && extraEffects.has(name) &&
    (kind === started ? prior?.kind !== started : prior?.kind === started && prior.tool === name), "Invalid effect audit transition");
  emit(l, "run", r.id, r.attempt, kind, kind === started ? "已记录项目操作开始" : "已记录项目操作返回", r.missionId, { tool: name });
}
export function beginRecoveryEffect(l: Ledger, runId: RunId, name: string) { extraEffect(l, runId, name, started); }
export function finishRecoveryEffect(l: Ledger, runId: RunId, name: string) { extraEffect(l, runId, name, finished); }

function hadFullAccess(l: Ledger, r: Run) {
  const start = find(l, "SELECT seq FROM events WHERE entity_type='run' AND entity_id=? AND kind='run.started'", r.id);
  if (!start || typeof start.seq !== "number") return false;
  const wasEnabled = find(l, `SELECT json_extract(payload_json,'$.enabled') enabled FROM events
    WHERE kind='permissions.full.changed' AND seq<? ORDER BY seq DESC LIMIT 1`, start.seq)?.enabled === 1;
  return wasEnabled || !!find(l, `SELECT 1 FROM events WHERE kind='permissions.full.changed' AND seq>=?
    AND json_extract(payload_json,'$.enabled')=1`, start.seq);
}

export function recoveryEvidence(l: Ledger, r: Run, reported: readonly string[], requireTracking: boolean) {
  const effects = new Set([...r.pendingUnknownEffects, ...strings(reported)]);
  const confirmed = new Set<string>(), referenced = new Set<string>();
  const full = r.target.kind === "task" && hadFullAccess(l, r);
  const audits = all(l, "SELECT tool_name,approval_id,outcome FROM tool_audit_log WHERE run_id=? ORDER BY seq", r.id);
  for (const [index, row] of audits.entries()) {
    if (row.outcome !== "started") continue;
    const tool = str(row, "tool_name"), approval = optional(row, "approval_id");
    if (approval) referenced.add(approval);
    if (!approval && (readOnly.has(tool) || isParallelReadOnlyTool(tool))) continue;
    const next = audits[index + 1];
    const outcome = next?.approval_id === approval && next?.tool_name === tool ? next.outcome : null;
    // Pi file edits under standard permissions are retained workspace progress. Shell, exports and custom
    // tools are not presumed local, and a no-ticket `failed` record is not proof no external action ran.
    const local = !full && (tool === "pi.write" || tool === "pi.edit" || tool === "pi.patch");
    if (outcome === "succeeded") { if (!local) confirmed.add(tool); }
    else if (outcome !== "failed" || !local) effects.add(approval ? tool + ":" + approval : tool);
  }
  for (const row of all(l, "SELECT id FROM approvals WHERE run_id=? AND consumed_at IS NOT NULL", r.id)) {
    const approval = str(row, "id");
    if (!referenced.has(approval)) effects.add("授权已领取但缺少结算:" + approval);
  }
  let coverage = false, inProgress: string | undefined;
  for (const row of all(l, `SELECT kind, json_extract(payload_json,'$.tool') tool FROM events
      WHERE entity_type='run' AND entity_id=? AND kind IN (?,?,?) ORDER BY seq`, r.id, tracked, started, finished)) {
    if (row.kind === tracked) coverage = true;
    if (row.kind === started) inProgress = str(row, "tool");
    if (row.kind === finished) inProgress = undefined;
  }
  if (inProgress) effects.add(inProgress);
  // The legacy gateway did not audit Git operations against child worktrees. This is a real coverage gap
  // only for a department head that had a child to target, not for any historical attempt whatsoever.
  if (requireTracking && !coverage && r.target.kind === "task" && version(l, r.roleVersionId).kind === "head" &&
      find(l, "SELECT 1 FROM events WHERE mission_id=? AND kind='mission.workspace_ready'", r.missionId) &&
      find(l, "SELECT 1 FROM tasks WHERE parent_task_id=?", r.target.taskId))
    effects.add("旧版子任务 Git 操作缺少审计，结果尚未核实");
  return { effects: [...effects], confirmed: [...confirmed] };
}

export function guardConfirmedEffects(l: Ledger, r: Run, tools: readonly string[]) {
  for (const tool of tools)
    emit(l, "run", r.id, r.attempt, replayGuard, "已确认执行的外部动作不会重放", r.missionId, { tool });
}

function restartIncident(l: Ledger, r: Run, unknown: boolean, confirmed = false) {
  openIncident(l, r.id, { kind: "restart_interrupted", severity: unknown ? "critical" : "warning",
    detail: { pendingUnknownEffects: unknown, confirmedEffects: confirmed, previousState: r.state },
    ...(unknown || confirmed ? { escalatedTo: "owner" } : {}) });
}

/** No old adapter handle can be trusted, but eligible projects retain their current generation and work. */
export function interruptForShutdown(l: Ledger, stopping: readonly { runId: RunId; pending: readonly string[] }[]) {
  // A sealed handoff owns both project attempts and inbox work accepted during draining.
  if (find(l, `SELECT 1 FROM release_attempt WHERE phase='sealed' OR
    (phase IN ('committed','restored') AND rev=2 AND json_valid(barrier_json) AND json_extract(barrier_json,'$.txId')=id)`)) return;
  closeBrowsers(l);
  const pending = new Map(stopping.map(s => [s.runId, s.pending]));
  const interrupted = all(l, `SELECT * FROM runs WHERE state IN ${inFlight} OR (state='queued' AND target_kind='chat') ORDER BY rowid`).map(runRow);
  const evidence = new Map<RunId, ReturnType<typeof recoveryEvidence>>();
  for (const r of interrupted) {
    if (!r.missionId || r.target.kind === "chat" || r.state === "draining") continue;
    const result = recoveryEvidence(l, r, pending.get(r.id) ?? [], true);
    evidence.set(r.id, result);
    const root = mission(l, r.missionId);
    if (root.controlState === "active" && result.effects.length) pauseMission(l, root.id, root.epoch);
  }
  const restart: Run[] = [];
  for (const r of interrupted) {
    const retained = evidence.get(r.id);
    const current = run(l, r.id);
    if (current.state === "draining") {
      requireThat(current.missionId, "Draining run has no project");
      const result = retained ?? recoveryEvidence(l, r, pending.get(r.id) ?? [], !pending.has(r.id));
      guardConfirmedEffects(l, r, result.confirmed);
      drainRun(l, current, mission(l, current.missionId), result.effects);
      restartIncident(l, r, result.effects.length > 0, result.confirmed.length > 0);
      continue;
    }
    if (!["queued", "running", "waiting_approval"].includes(current.state)) continue;
    cancelRunCards(l, r.id, "approval_run_ended");
    settleInterruptedTool(l, r.id);
    guardConfirmedEffects(l, r, retained?.confirmed ?? []);
    change(l, "UPDATE runs SET state='cancelled' WHERE id=? AND state=?", r.id, r.state);
    clearHeartbeat(l, r.id);
    closeRunIncidents(l, r.id, "approval_timeout", "执行已中断");
    emit(l, "run", r.id, r.attempt, "run.interrupted", "旧会话已中断", r.missionId);
    restartIncident(l, r, false, !!retained?.confirmed.length);
    if (r.target.kind === "chat" || !r.missionId) continue;
    if (r.target.kind === "task" && find(l, "SELECT 1 FROM tasks WHERE id=? AND rev=? AND state='running'", r.target.taskId, r.targetRev))
      change(l, "UPDATE tasks SET state='queued' WHERE id=? AND rev=? AND state='running'", r.target.taskId, r.targetRev);
    restart.push(r);
  }
  // Queue through normal target, role, dependency and fuse checks. Stale work is left for normal scheduling.
  const resumed = new Set<MissionId>();
  for (const r of restart) {
    if (!r.missionId || r.target.kind === "chat") continue;
    const root = mission(l, r.missionId);
    if (root.controlState !== "active" || unresolved(l, root.id)) continue;
    try {
      const replacement = r.target.kind === "mission"
        ? queueRun(l, { ...r.target, expectedEpoch: root.epoch, expectedRev: root.rev })
        : queueRun(l, { ...r.target, expectedEpoch: root.epoch, expectedRev: r.targetRev });
      if (r.checkpoint) change(l, "UPDATE runs SET checkpoint_json=? WHERE id=? AND state='queued'", json(r.checkpoint), replacement.id);
      resumed.add(root.id);
    } catch (error) {
      if (!(error instanceof CompanyError) || !["conflict", "paused", "denied", "circuit_open"].includes(error.code)) throw error;
    }
  }
  for (const id of resumed) {
    const root = mission(l, id);
    emit(l, "mission", id, root.rev, "mission.restart_auto_resumed", "已从保留的项目进展自动续跑", id, { epoch: root.epoch });
  }
}

/** Called on exclusive writer acquisition, before exposing the store or scheduling new attempts. */
export function recoverInterrupted(l: Ledger) { write(l, () => interruptForShutdown(l, [])); }

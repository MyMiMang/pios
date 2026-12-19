import type { DrainHandle, MissionId, PauseResult, RunId } from "../../contracts/src/index.ts";
import { cancelRootCards } from "./approvals.ts";
import { clearHeartbeat, closeRunIncidents, openIncident, recordHeartbeat } from "./incidents.ts";
import {
  all, change, emit, find, json, now, requireThat, str, write, type Ledger,
} from "./ledger.ts";
import { activeMission, company, mission, run, runRow, taskQuery, taskRow } from "./records.ts";
import { closeBrowsers, settleInterruptedTool } from "./tools.ts";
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
export function pauseMission(l: Ledger, missionId: MissionId, expectedEpoch: number): PauseResult {
  const root = activeMission(l, missionId, expectedEpoch);
  const live = all(l, "SELECT * FROM runs WHERE mission_id=? AND state IN ('running','waiting_approval') ORDER BY rowid",
    missionId).map(runRow);
  const state = live.length ? "pausing" : "paused";
  change(l, `UPDATE missions SET control_state=?,epoch=epoch+1,rev=rev+1
    WHERE id=? AND control_state='active' AND epoch=?`, state, missionId, expectedEpoch);
  closeBrowsers(l, missionId);
  cancelRootCards(l, missionId);
  clearQueue(l, missionId);
  const draining: DrainHandle[] = live.map(r => {
    const { id, execSessionId, workspace, targetRev, missionEpoch } = r;
    change(l, "UPDATE runs SET state='draining' WHERE id=? AND mission_epoch=? AND state=?", id, expectedEpoch, r.state);
    recordHeartbeat(l, id, "draining");
    emit(l, "run", id, r.attempt, "run.draining", "正在停止执行", missionId);
    return { id, execSessionId, workspace, targetRev, missionEpoch };
  });
  emit(l, "mission", missionId, root.rev + 1, "mission." + state, live.length ? "正在暂停" : "项目已暂停",
    missionId, { epoch: expectedEpoch + 1, count: live.length });
  return { mission: mission(l, missionId), draining };
}

export function markRunDrained(l: Ledger, runId: RunId, unknownEffects?: readonly string[]) {
  const r = run(l, runId);
  requireThat(r.state === "draining" && r.missionId && r.missionEpoch !== null, "Not awaiting a stop acknowledgement");
  const root = mission(l, r.missionId);
  requireThat(root.controlState === "pausing" && root.epoch === r.missionEpoch + 1, "Late stop acknowledgement");
  // If a single-use authorization was redeemed, absence of a report is not evidence of no effect.
  const used = find(l, "SELECT 1 FROM approvals WHERE run_id=? AND consumed_at IS NOT NULL", runId);
  const pending = settleInterruptedTool(l, runId);
  const effects = unknownEffects === undefined ? (used && !pending ? ["已使用一次授权，外部结果尚未核实"] : []) : strings(unknownEffects);
  if (pending && !effects.includes(pending)) effects.push(pending);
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

export function resumeMission(l: Ledger, missionId: MissionId, expectedEpoch: number) {
  const root = mission(l, missionId);
  requireThat(root.epoch === expectedEpoch, "Stale project generation");
  requireThat(!unresolved(l, missionId) && !find(l, "SELECT 1 FROM runs WHERE mission_id=? AND state IN " + inFlight, missionId),
    "Resolve unknown results and finish stopping before resuming");
  change(l, `UPDATE missions SET control_state='active',epoch=epoch+1,rev=rev+1
    WHERE id=? AND control_state='paused' AND epoch=?`, missionId, expectedEpoch);
  emit(l, "mission", root.id, root.rev + 1, "mission.resumed", "项目已恢复", root.id, { epoch: root.epoch + 1 });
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
  cancelRootCards(l, missionId);
  clearQueue(l, missionId);
  for (const row of all(l, taskQuery + " WHERE t.mission_id=? AND t.state NOT IN ('passed','cancelled')", missionId)) {
    const t = taskRow(row);
    change(l, "UPDATE tasks SET state='cancelled',rev=rev+1 WHERE id=? AND rev=?", t.id, t.rev);
    emit(l, "task", t.id, t.rev + 1, "task.cancelled", "任务已取消", root.id);
  }
  emit(l, "mission", root.id, root.rev + 1, "mission.cancelled", "项目已取消", root.id, { epoch: root.epoch + 1 });
  return mission(l, root.id);
}

/** On taking the exclusive writer lock, no old adapter handle can be trusted. Never submit a replacement. */
export function recoverInterrupted(l: Ledger) {
  write(l, () => {
    closeBrowsers(l);
    // After a crash between a supervising yield and the next enqueue there may be no live row.
    // A new writer has no authority to continue even a clean queue without an explicit resume.
    const roots = all(l, `SELECT m.id,m.epoch FROM missions m WHERE m.control_state='active' AND
      (EXISTS (SELECT 1 FROM runs r WHERE r.mission_id=m.id AND r.state IN ('queued','running','waiting_approval'))
      OR EXISTS (SELECT 1 FROM run_outputs o WHERE o.mission_id=m.id))`);
    const interrupted = all(l, "SELECT * FROM runs WHERE state IN ('queued','running','waiting_approval','draining')").map(runRow);
    for (const row of roots) pauseMission(l, str(row, "id"), Number(row.epoch));
    for (const prior of interrupted) {
      if (run(l, prior.id).state === "draining")
        markRunDrained(l, prior.id, ["服务中断，执行结果和外部状态尚未核实"]);
      if (!prior.missionId) {
        change(l, "UPDATE runs SET state='cancelled' WHERE id=? AND state=?", prior.id, prior.state);
        emit(l, "run", prior.id, prior.attempt, "run.interrupted", "对话执行已中断");
      }
      clearHeartbeat(l, prior.id);
      const unknown = run(l, prior.id).pendingUnknownEffects.length > 0;
      openIncident(l, prior.id, { kind: "restart_interrupted", severity: unknown ? "critical" : "warning",
        detail: { pendingUnknownEffects: unknown, previousState: prior.state },
        ...(unknown ? { escalatedTo: "owner" } : {}) });
    }
  });
}

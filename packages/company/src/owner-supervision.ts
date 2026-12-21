import type { IncidentId, MissionId, TaskId } from "../../contracts/src/index.ts";
import { closeTaskIncidents } from "./incidents.ts";
import { change, denyUnless, emit, find, now, one, requireThat, type Ledger } from "./ledger.ts";
import { run, task } from "./records.ts";
import { key, text } from "./validate.ts";

/** Trusted owner/executive task retry; still requires explicit reconciliation of unknown effects first. */
export function ownerRetryTask(l: Ledger, taskId: TaskId, note?: string) {
  key(taskId);
  const t = task(l, taskId);
  denyUnless(!find(l, "SELECT 1 FROM runs WHERE task_id=? AND pending_unknown_effects_json!='[]'", t.id),
    "Owner reconciliation required");
  requireThat(t.state === "failed" || t.state === "returned", "Only a failed or returned task can be retried");
  const reason = note === undefined ? "派司按用户授权重新派发任务" : text(note);
  change(l, "UPDATE tasks SET state='queued',rev=rev+1,review_note=?,result_artifact_id=NULL WHERE id=? AND rev=?",
    reason, t.id, t.rev);
  closeTaskIncidents(l, t.id, reason);
  emit(l, "task", t.id, t.rev + 1, "task.retried", "任务已重新派发", t.missionId, { by: "owner" });
  return task(l, t.id);
}

/** Trusted owner/executive incident resolution; unknown_effects with pending items still require confirmEffects. */
export function ownerResolveIncident(l: Ledger, incidentId: IncidentId, note?: string) {
  const row = one(l, "SELECT * FROM incidents WHERE id=?", key(incidentId));
  const state = String(row.state);
  requireThat(state !== "resolved", "Incident already resolved");
  const runId = String(row.run_id) as ReturnType<typeof run>["id"];
  const kind = String(row.kind);
  if (kind === "unknown_effects" && run(l, runId).pendingUnknownEffects.length > 0) {
    denyUnless(false, "Owner reconciliation required");
  }
  const at = now(l);
  const resolvedNote = note === undefined ? "已核查并关闭异常工单" : text(note);
  change(l, "UPDATE incidents SET state='resolved',resolution_note=?,updated_at=?,resolved_at=? WHERE id=? AND state!='resolved'",
    resolvedNote, at, at, incidentId);
  const revRow = one(l, "SELECT MAX(entity_rev) AS rev FROM events WHERE entity_type='incident' AND entity_id=?", incidentId);
  emit(l, "incident", incidentId, Number(revRow.rev ?? 0) + 1, "incident.resolved", "异常工单已关闭",
    typeof row.mission_id === "string" ? (row.mission_id as MissionId) : null, { by: "owner" });
  return { id: incidentId, state: "resolved" as const, resolutionNote: resolvedNote, resolvedAt: at };
}

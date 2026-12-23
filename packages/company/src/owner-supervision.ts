import type { IncidentId, MissionId, ModelPick, RoleView, Task, TaskId } from "../../contracts/src/index.ts";
import { closeOwnerTaskIncidents } from "./incidents.ts";
import { all, change, denyUnless, emit, find, now, one, requireThat, str, type Ledger } from "./ledger.ts";
import { publishRoleModelRoute } from "./organization.ts";
import { company, department, mission, role, run, task } from "./records.ts";
import { key, text } from "./validate.ts";

import { cancelTaskBranch } from "./supervision.ts";

export function ownerCancelTask(l: Ledger, taskId: TaskId, note?: string) {
  const t = task(l, key(taskId) as TaskId);
  const root = mission(l, t.missionId);
  requireThat(root.controlState === "active" || root.controlState === "paused", "Project is not open");
  requireThat(["queued", "returned", "failed"].includes(t.state), "Task is not cancellable");
  const reason = note === undefined ? "老板已要求取消任务" : text(note);
  cancelTaskBranch(l, t, reason, { by: "owner", reason });
  return task(l, t.id);
}

function prepareOwnerRetry(l: Ledger, taskId: TaskId) {
  key(taskId);
  const t = task(l, taskId);
  denyUnless(!find(l, "SELECT 1 FROM runs WHERE task_id=? AND pending_unknown_effects_json!='[]'", t.id),
    "Owner reconciliation required");
  const root = mission(l, t.missionId);
  if (root.controlState === "paused" || root.controlState === "pausing") requireThat(false, "Mission is paused", "paused");
  requireThat(root.controlState === "active", "Mission is not active", "conflict");
  requireThat(t.state === "failed" || t.state === "returned", "Only a failed or returned task can be retried");
  requireThat(!find(l, "SELECT 1 FROM runs WHERE task_id=? AND state IN ('running','waiting_approval','draining')", t.id),
    "Task attempt is still active");
  const ownerRole = role(l, t.effectiveOwnerRoleId);
  requireThat(ownerRole.status === "active", "Target role is not active");
  requireThat(department(l, t.departmentId).lifecycle === "active", "Inactive department");
  for (const queued of all(l, "SELECT id,attempt FROM runs WHERE task_id=? AND state='queued'", t.id)) {
    change(l, "UPDATE runs SET state='cancelled' WHERE id=? AND state='queued'", str(queued, "id"));
    emit(l, "run", str(queued, "id"), Number(queued.attempt), "run.cancelled", "未启动的派发已撤销", t.missionId);
  }
  return { task: t, ownerRole };
}

/** Trusted owner/executive task retry; still requires explicit reconciliation of unknown effects first. */
export function ownerRetryTask(l: Ledger, taskId: TaskId, note?: string) {
  const { task: t } = prepareOwnerRetry(l, taskId);
  const reason = note === undefined ? "派司按用户授权重新派发任务" : text(note);
  change(l, "UPDATE tasks SET state='queued',rev=rev+1,review_note=?,result_artifact_id=NULL WHERE id=? AND rev=?",
    reason, t.id, t.rev);
  closeOwnerTaskIncidents(l, t.id, reason);
  emit(l, "task", t.id, t.rev + 1, "task.retried", "任务已重新派发", t.missionId, { by: "owner" });
  return task(l, t.id);
}

/** Direct owner retry with optional model switch; clears owner-escalated incidents except pending unknown_effects. */
export function ownerSwitchModelAndRetry(
  l: Ledger, taskId: TaskId, selection?: ModelPick, note?: string,
): Readonly<{ task: Task; role: RoleView | null }> {
  const { task: t, ownerRole } = prepareOwnerRetry(l, taskId);
  const org = company(l);
  const updatedRole = selection
    ? publishRoleModelRoute(l, ownerRole, selection, org.ownerPrincipal, t.missionId)
    : null;
  const nextModel = updatedRole?.profile.modelRoute;
  const reason = note === undefined
    ? (nextModel ? `老板已切换模型为 ${nextModel.provider}/${nextModel.model} 并重试` : "老板已要求重新派发任务")
    : text(note);
  change(l, "UPDATE tasks SET state='queued',rev=rev+1,review_note=?,result_artifact_id=NULL WHERE id=? AND rev=?",
    reason, t.id, t.rev);
  closeOwnerTaskIncidents(l, t.id, reason);
  emit(l, "task", t.id, t.rev + 1, "task.retried",
    nextModel ? "老板已切换模型并重新派发任务" : "老板已重新派发任务", t.missionId,
    nextModel
      ? { by: "owner", switchedModel: `${nextModel.provider}/${nextModel.model}`, provider: nextModel.provider, model: nextModel.model }
      : { by: "owner" });
  return { task: task(l, t.id), role: updatedRole };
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
  const missionId = typeof row.mission_id === "string" ? (row.mission_id as MissionId) : null;
  emit(l, "incident", incidentId, Number(revRow.rev ?? 0) + 1, "incident.resolved", "异常工单已关闭",
    missionId, { by: "owner" });
  return { id: incidentId, state: "resolved" as const, resolutionNote: resolvedNote, resolvedAt: at, missionId };
}

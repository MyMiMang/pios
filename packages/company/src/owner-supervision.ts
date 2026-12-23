import type { IncidentId, IpcErrorReason, ModelPick, RoleView, Task, TaskId } from "../../contracts/src/index.ts";
import { autoIncidentClosureText, closeIncident, closeOwnerTaskIncidents, incident, wasSuperseded } from "./incidents.ts";
import { all, change, CompanyError, emit, find, now, requireThat, str, type Ledger } from "./ledger.ts";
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

function prepareOwnerRetry(l: Ledger, taskId: TaskId, switching: boolean, incidentId?: IncidentId) {
  key(taskId);
  const t = task(l, taskId);
  const notRetried = switching ? "未切换模型、未重跑任务。" : "未重跑任务。";
  const reject = (reason: IpcErrorReason, detail: string, code: "conflict" | "paused" | "denied" = "conflict"): never => {
    throw new CompanyError(code, "Owner retry rejected", { reason, userDetail: `${detail}；${notRetried}` });
  };
  const closed = "，此卡片已自动关闭";
  if (incidentId !== undefined) {
    key(incidentId);
    const item = incident(l, incidentId);
    requireThat(item.taskId === taskId && item.escalatedTo === "owner", "Incident is not an owner card for this task", "bad_request");
    if (item.state === "resolved") {
      const reason = autoIncidentClosureText(l, item);
      reject("incident_already_resolved", reason ? reason + closed : "这张异常工单已关闭");
    }
  }
  if (find(l, "SELECT 1 FROM runs WHERE task_id=? AND pending_unknown_effects_json!='[]'", t.id))
    reject("owner_reconciliation_required", "该任务还有未核查结果的外部操作，请先完成核查后再重试", "denied");
  const root = mission(l, t.missionId);
  if (t.state === "passed") reject("task_already_passed", "该任务已通过验收" + closed);
  if (t.state === "cancelled" && wasSuperseded(l, t.id))
    reject("task_superseded", "该任务已由其他路径交付完成并自动取消" + closed);
  if (root.controlState === "completed") reject("mission_completed", "所属项目已完成交付" + closed);
  if (root.controlState === "cancelled") reject("mission_cancelled", "所属项目已取消" + closed);
  if (t.state === "cancelled") reject("task_already_cancelled", "该任务已取消" + closed);
  if (root.controlState === "paused" || root.controlState === "pausing")
    reject("mission_paused", "所属项目当前已暂停，请先恢复项目后再决定是否重试", "paused");
  if (t.state === "review") reject("task_in_review", "该任务已提交待验收，无需重试");
  if (t.state === "running" || find(l, "SELECT 1 FROM runs WHERE task_id=? AND state IN ('running','waiting_approval','draining')", t.id))
    reject("task_already_running", "该任务当前已在执行中，无需重复启动");
  if (t.state === "queued") reject("task_already_queued", "该任务已排队等待执行，无需重复操作");
  const ownerRole = role(l, t.effectiveOwnerRoleId);
  if (ownerRole.status !== "active") reject("role_inactive", "负责此任务的角色已停用，请先安排新的负责人");
  if (department(l, t.departmentId).lifecycle !== "active")
    reject("department_inactive", "此任务所属的部门已停用，请先调整任务归属");
  return { task: t, ownerRole };
}

function clearOwnerRetryQueue(l: Ledger, t: Task) {
  for (const queued of all(l, "SELECT id,attempt FROM runs WHERE task_id=? AND state='queued'", t.id)) {
    change(l, "UPDATE runs SET state='cancelled' WHERE id=? AND state='queued'", str(queued, "id"));
    emit(l, "run", str(queued, "id"), Number(queued.attempt), "run.cancelled", "未启动的派发已撤销", t.missionId);
  }
}

/** Trusted owner/executive task retry; still requires explicit reconciliation of unknown effects first. */
export function ownerRetryTask(l: Ledger, taskId: TaskId, note?: string) {
  const { task: t } = prepareOwnerRetry(l, taskId, false);
  const reason = note === undefined ? "派司按用户授权重新派发任务" : text(note);
  clearOwnerRetryQueue(l, t);
  change(l, "UPDATE tasks SET state='queued',rev=rev+1,review_note=?,result_artifact_id=NULL WHERE id=? AND rev=?",
    reason, t.id, t.rev);
  closeOwnerTaskIncidents(l, t.id, reason);
  emit(l, "task", t.id, t.rev + 1, "task.retried", "任务已重新派发", t.missionId, { by: "owner" });
  return task(l, t.id);
}

/** Direct owner retry with optional model switch; clears owner-escalated incidents except pending unknown_effects. */
export function ownerSwitchModelAndRetry(
  l: Ledger, taskId: TaskId, selection?: ModelPick, note?: string, validateSelection?: (pick: ModelPick) => void,
  incidentId?: IncidentId,
): Readonly<{ task: Task; role: RoleView | null }> {
  const { task: t, ownerRole } = prepareOwnerRetry(l, taskId, selection !== undefined, incidentId);
  if (selection) validateSelection?.(selection);
  clearOwnerRetryQueue(l, t);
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
  key(incidentId);
  const item = incident(l, incidentId);
  if (item.state === "resolved") {
    const reason = autoIncidentClosureText(l, item);
    throw new CompanyError("conflict", "Incident already resolved", { reason: "incident_already_resolved",
      userDetail: reason ? `${reason}，此异常工单已自动关闭，不需要再操作。` : "这张异常工单已关闭，不需要再操作。" });
  }
  if (item.kind === "unknown_effects" && run(l, item.runId).pendingUnknownEffects.length > 0)
    throw new CompanyError("denied", "Owner reconciliation required", { reason: "owner_reconciliation_required",
      userDetail: "这次执行还有未核查结果的外部操作，请先完成核查再关闭工单。" });
  const resolutionNote = note === undefined ? "已核查并关闭异常工单" : text(note);
  const resolvedAt = now(l);
  closeIncident(l, item, resolutionNote, { by: "owner" }, resolvedAt);
  return { id: incidentId, state: "resolved" as const, resolutionNote, resolvedAt, missionId: item.missionId };
}

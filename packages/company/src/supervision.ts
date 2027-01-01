import { cancelTaskCards } from "./approvals.ts";
import type { ModelPick, RoleId, RunId, Task, TaskId } from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { closeIncident, closeStaleTaskIncidents, closeTaskIncidents, isOwnerBlockedIncident, isOwnerFailure, isSoftIncident, listIncidents } from "./incidents.ts";
import { all, change, denyUnless, emit, find, now, num, optional, requireThat, str, type Ledger } from "./ledger.ts";
import { publishRoleModelRoute } from "./organization.ts";
import { department, role, task } from "./records.ts";
import { text } from "./validate.ts";

function superviseContext(l: Ledger, actorRunId: RunId, taskId: TaskId, eligible: readonly Task["state"][] = ["failed"]) {
  const actor = currentRun(l, actorRunId);
  const executive = actor.owner.kind === "executive" && actor.run.target.kind === "mission";
  const head = actor.owner.kind === "head" && actor.task?.depth === 1;
  denyUnless(actor.root && (executive || head), "Supervisor run required");
  const t = task(l, taskId);
  denyUnless(t.missionId === actor.root.id && (executive ? t.depth === 1 :
    t.depth === 2 && t.parentTaskId === actor.task?.id && t.departmentId === actor.owner.departmentId),
  "Task outside supervisory scope");
  denyUnless(!find(l, "SELECT 1 FROM runs WHERE task_id=? AND pending_unknown_effects_json!='[]'", t.id),
    "Owner reconciliation required");
  requireThat(eligible.includes(t.state), "Only a failed task can be corrected");
  return { actor, task: t };
}

function supervise(l: Ledger, actorRunId: RunId, taskId: TaskId) {
  return superviseContext(l, actorRunId, taskId).task;
}

const noteOr = (note: string | undefined, fallback: string) => note === undefined ? fallback : text(note);

export function cancelTaskQueue(l: Ledger, taskId: TaskId, onlyRunIds?: ReadonlySet<RunId>) {
  const t = task(l, taskId);
  for (const row of all(l, "SELECT id,attempt FROM runs WHERE task_id=? AND state='queued'", taskId)) {
    const runId = str<RunId>(row, "id");
    if (onlyRunIds && !onlyRunIds.has(runId)) continue;
    change(l, "UPDATE runs SET state='cancelled' WHERE id=? AND state='queued'", runId);
    emit(l, "run", runId, num(row, "attempt"), "run.cancelled", "已清理旧排队尝试", t.missionId);
  }
}

export function retryTask(l: Ledger, actorRunId: RunId, taskId: TaskId, note?: string) {
  const { actor, task: t } = superviseContext(l, actorRunId, taskId, ["failed", "returned"]);
  const reason = noteOr(note, "上级要求重试");
  requireThat(!find(l, "SELECT 1 FROM runs WHERE task_id=? AND state IN ('running','waiting_approval','draining')", t.id), "Task has a live attempt");
  const incidents = listIncidents(l, { taskId, activeOnly: true });
  const latest = find(l, "SELECT failure_key FROM runs WHERE task_id=? AND state='failed' AND target_rev=? ORDER BY rowid DESC LIMIT 1", t.id, t.rev);
  denyUnless(!isOwnerFailure(latest && optional(latest, "failure_key")) && !incidents.some(i => isOwnerBlockedIncident(l, i)) &&
    role(l, t.effectiveOwnerRoleId).status === "active" && department(l, t.departmentId).lifecycle === "active", "Owner intervention required");
  cancelTaskQueue(l, t.id);
  change(l, "UPDATE tasks SET state='queued',rev=rev+1,review_note=?,result_artifact_id=NULL WHERE id=? AND rev=?", reason, t.id, t.rev);
  const audit = { actorRunId, actorRoleId: actor.owner.id, by: actor.owner.kind };
  for (const item of incidents) if (isSoftIncident(l, item)) closeIncident(l, item, reason, audit);
  emit(l, "task", t.id, t.rev + 1, "task.retried", "上级已重新派发任务", t.missionId, audit);
  return task(l, t.id);
}

export function switchRoleModelAndRetry(
  l: Ledger, actorRunId: RunId, taskId: TaskId, selection: ModelPick, note?: string,
) {
  const { actor, task: t } = superviseContext(l, actorRunId, taskId);
  const target = role(l, t.effectiveOwnerRoleId);
  requireThat(target.status === "active", "Target role is not active");
  const updatedRole = publishRoleModelRoute(l, target, selection, actor.owner.id, t.missionId);
  const nextModel = updatedRole.profile.modelRoute;
  const reason = noteOr(note, `上级已切换模型为 ${nextModel.provider}/${nextModel.model} 并重试`);
  change(l, "UPDATE tasks SET state='queued',rev=rev+1,review_note=?,result_artifact_id=NULL WHERE id=? AND rev=?",
    reason, t.id, t.rev);
  closeTaskIncidents(l, t.id, reason);
  emit(l, "task", t.id, t.rev + 1, "task.retried", "上级已切换模型并重新派发任务", t.missionId, {
    actorRunId, switchedModel: `${nextModel.provider}/${nextModel.model}`,
    provider: nextModel.provider, model: nextModel.model, thinking: nextModel.thinking, fast: nextModel.fast,
  });
  return { task: task(l, t.id), role: updatedRole };
}

export function reassignTask(l: Ledger, actorRunId: RunId, taskId: TaskId, roleId: RoleId, note?: string) {
  const t = supervise(l, actorRunId, taskId);
  denyUnless(t.depth === 2, "Only a staff assignment can be reassigned");
  const next = role(l, roleId), reason = noteOr(note, "上级要求改派");
  if (t.spec.qaVerification) denyUnless(!next.profile.toolCaps.some(n => ["pi.write", "pi.edit", "pi.patch", "workspace.write"].includes(n)), "Read-only QA specialist required");
  denyUnless(next.id !== t.effectiveOwnerRoleId && next.kind === "specialist" && next.status === "active" &&
    next.departmentId === t.departmentId && department(l, t.departmentId).lifecycle === "active", "Invalid reassignment role");
  change(l, `INSERT INTO task_reassignments(task_id,department_id,role_id,assigned_by_run_id,note,updated_at)
    VALUES(?,?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET role_id=excluded.role_id,
    assigned_by_run_id=excluded.assigned_by_run_id,note=excluded.note,updated_at=excluded.updated_at`,
  t.id, t.departmentId, next.id, actorRunId, reason, now(l));
  change(l, "UPDATE tasks SET state='queued',rev=rev+1,review_note=?,result_artifact_id=NULL WHERE id=? AND rev=?", reason, t.id, t.rev);
  closeTaskIncidents(l, t.id, reason);
  emit(l, "task", t.id, t.rev + 1, "task.reassigned", "任务已改派", t.missionId, { actorRunId, roleId: next.id, rev: t.rev + 1 });
  return task(l, t.id);
}

export function cancelSubtask(l: Ledger, actorRunId: RunId, taskId: TaskId, reason: string) {
  const { task: t } = superviseContext(l, actorRunId, taskId, ["queued", "returned", "failed"]);
  const note = text(reason);
  cancelTaskBranch(l, t, note, { actorRunId });
  return task(l, t.id);
}

/** Check the entire branch before changing any record; queued attempts can be withdrawn. */
export function cancelTaskBranch(l: Ledger, t: Task, note: string, audit: Record<string, string>) {
  const children = all(l, "SELECT id FROM tasks WHERE parent_task_id=? AND state NOT IN ('passed','cancelled') ORDER BY rowid", t.id)
    .map(row => task(l, str<TaskId>(row, "id")));
  requireThat(!find(l, `SELECT 1 FROM tasks c JOIN runs r ON r.task_id=c.id WHERE (c.id=? OR c.parent_task_id=?)
    AND r.pending_unknown_effects_json!='[]'`, t.id, t.id), "Owner reconciliation required");
  requireThat(!find(l, `SELECT 1 FROM tasks c JOIN runs r ON r.task_id=c.id WHERE (c.id=? OR c.parent_task_id=?)
    AND r.state IN ('running','waiting_approval','draining')`, t.id, t.id), "Task branch still has running work", "busy");
  for (const child of [...children, t]) {
    cancelTaskQueue(l, child.id);
    change(l, "UPDATE tasks SET state='cancelled',rev=rev+1,review_note=? WHERE id=? AND rev=?", note, child.id, child.rev);
    closeStaleTaskIncidents(l, child.id, "task_already_cancelled");
    cancelTaskCards(l, child.id, "approval_task_cancelled");
    emit(l, "task", child.id, child.rev + 1, "task.cancelled", audit.by === "owner" ? "老板已取消任务" : "上级已取消任务",
      t.missionId, { ...audit, previousState: child.state });
  }
}

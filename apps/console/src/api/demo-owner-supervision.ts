import type {
  IncidentId, IncidentRecord, IpcErrorReason, Mission, MissionTree, ModelPick, RoleView,
  Task, TaskId, UtcMillis,
} from "@pios/contracts";
import { ConsoleApiError } from "./ipc-errors.ts";
import type { ConsoleProjection } from "./types.ts";

function clonePick(pick: ModelPick): ModelPick {
  return {
    provider: pick.provider,
    model: pick.model,
    thinking: pick.thinking,
    fast: Boolean(pick.fast),
  };
}

function allDemoTrees(proj: ConsoleProjection): readonly MissionTree[] {
  const list: MissionTree[] = [];
  const seen = new Set<string>();
  for (const tree of Object.values(proj.missionTrees)) {
    if (!seen.has(tree.root.id)) {
      seen.add(tree.root.id);
      list.push(tree);
    }
  }
  for (const tree of Object.values(proj.completedMissionTrees ?? {})) {
    if (!seen.has(tree.root.id)) {
      seen.add(tree.root.id);
      list.push(tree);
    }
  }
  return list;
}

function findDemoTask(proj: ConsoleProjection, taskId: TaskId): {
  readonly task: Task;
  readonly tree: MissionTree | null;
} | null {
  for (const tree of allDemoTrees(proj)) {
    const found = tree.tasks.find(t => t.id === taskId);
    if (found) return { task: found, tree };
  }
  const snapTask = proj.snapshot.tasks.find(t => t.id === taskId);
  if (snapTask) return { task: snapTask, tree: null };
  return null;
}

function findDemoMission(proj: ConsoleProjection, task: Task, tree: MissionTree | null): Mission | null {
  return tree?.root
    ?? proj.snapshot.missions.find(m => m.id === task.missionId)
    ?? proj.snapshot.completedMissions?.find(m => m.id === task.missionId)
    ?? proj.completedMissionTrees?.[task.missionId]?.root
    ?? null;
}

function findDemoIncident(proj: ConsoleProjection, incidentId: IncidentId): {
  readonly incident: IncidentRecord;
  readonly tree: MissionTree;
} | null {
  for (const tree of allDemoTrees(proj)) {
    const found = (tree.incidents ?? []).find(inc => inc.id === incidentId);
    if (found) return { incident: found, tree };
  }
  return null;
}

function isSupersededDemoTask(task: Task): boolean {
  const note = task.reviewNote ?? "";
  return /其他路径|取代|superseded/i.test(note);
}

function rejectRetry(
  reason: IpcErrorReason,
  base: string,
  switching: boolean,
  code: "conflict" | "paused" | "denied" = "conflict",
): never {
  const suffix = switching ? "未切换模型、未重跑任务。" : "未重跑任务。";
  throw new ConsoleApiError(code, "owner_retry", reason, `${base}；${suffix}`);
}

export function demoOwnerRetryTask(
  proj: ConsoleProjection,
  taskId: TaskId,
  opts?: { readonly incidentId?: IncidentId; readonly selection?: ModelPick; readonly note?: string },
): Readonly<{ task: Task; role: RoleView | null }> {
  const found = findDemoTask(proj, taskId);
  if (!found) {
    throw new ConsoleApiError("not_found", "owner_retry");
  }
  const { task: existing, tree } = found;
  const switching = opts?.selection !== undefined;
  const closed = "，此卡片已自动关闭";
  if (opts?.incidentId !== undefined) {
    const item = findDemoIncident(proj, opts.incidentId)?.incident;
    if (!item || item.taskId !== taskId || item.escalatedTo !== "owner") throw new ConsoleApiError("bad_request", "owner_retry");
    if (item.state === "resolved") rejectRetry("incident_already_resolved",
      item.resolutionNote?.trim().replace(/[。！!]+$/, "") || "这张异常工单已关闭", switching);
  }

  const hasUnresolved = proj.unresolvedEffects.some(u =>
    u.missionId === existing.missionId
    && (tree?.runs.some(r => r.id === u.runId && r.target.kind === "task" && r.target.taskId === existing.id) ?? true),
  );
  if (hasUnresolved) {
    rejectRetry("owner_reconciliation_required", "该任务还有未核查结果的外部操作，请先完成核查后再重试", switching, "denied");
  }

  const root = findDemoMission(proj, existing, tree);
  if (existing.state === "passed") {
    rejectRetry("task_already_passed", `该任务已通过验收${closed}`, switching);
  }
  if (existing.state === "cancelled" && isSupersededDemoTask(existing)) {
    rejectRetry("task_superseded", `该任务已由其他路径交付完成并自动取消${closed}`, switching);
  }
  if (root?.controlState === "completed") {
    rejectRetry("mission_completed", `所属项目已完成交付${closed}`, switching);
  }
  if (root?.controlState === "cancelled") {
    rejectRetry("mission_cancelled", `所属项目已取消${closed}`, switching);
  }
  if (existing.state === "cancelled") {
    rejectRetry("task_already_cancelled", `该任务已取消${closed}`, switching);
  }
  if (root?.controlState === "paused" || root?.controlState === "pausing") {
    rejectRetry("mission_paused", "所属项目当前已暂停，请先恢复项目后再决定是否重试", switching, "paused");
  }
  if (existing.state === "review") {
    rejectRetry("task_in_review", "该任务已提交待验收，无需重试", switching);
  }
  const hasActiveRun = (tree?.runs ?? proj.snapshot.running).some(
    r => r.target.kind === "task"
      && r.target.taskId === existing.id
      && (r.state === "running" || r.state === "waiting_approval" || r.state === "draining"),
  );
  if (existing.state === "running" || hasActiveRun) {
    rejectRetry("task_already_running", "该任务当前已在执行中，无需重复启动", switching);
  }
  if (existing.state === "queued") {
    rejectRetry("task_already_queued", "该任务已排队等待执行，无需重复操作", switching);
  }

  const targetRoleId = existing.effectiveOwnerRoleId ?? existing.ownerRoleId;
  const dept = proj.snapshot.departments.find(d => d.id === existing.departmentId) ?? null;
  if (dept && dept.lifecycle !== "active") {
    rejectRetry("department_inactive", "此任务所属的部门已停用，请先调整任务归属", switching);
  }
  let targetRole: RoleView | null = null;
  for (const d of proj.snapshot.departments) {
    const r = d.head.id === targetRoleId
      ? d.head
      : d.specialists.find(s => s.id === targetRoleId);
    if (r) {
      targetRole = r;
      break;
    }
  }
  if (targetRole && targetRole.status !== "active") {
    rejectRetry("role_inactive", "负责此任务的角色已停用，请先安排新的负责人", switching);
  }

  const task: Task = { ...existing, state: "queued" };
  const updatedRole: RoleView | null = opts?.selection && targetRole
    ? { ...targetRole, profile: { ...targetRole.profile, modelRoute: clonePick(opts.selection) } }
    : null;
  return { task, role: updatedRole };
}

export function demoOwnerResolveIncident(
  proj: ConsoleProjection,
  incidentId: IncidentId,
  note?: string,
): Readonly<{ id: IncidentId; state: "resolved"; resolutionNote: string; resolvedAt: UtcMillis }> {
  const found = findDemoIncident(proj, incidentId);
  if (found) {
    const { incident, tree } = found;
    if (incident.state === "resolved") {
      const reasonPrefix = incident.resolutionNote?.trim();
      const detail = reasonPrefix
        ? `${reasonPrefix.replace(/[。！!]+$/, "")}，不需要再操作。`
        : "这张异常工单已关闭，不需要再操作。";
      throw new ConsoleApiError("conflict", "owner_resolve", "incident_already_resolved", detail);
    }
    if (incident.kind === "unknown_effects") {
      const hasPending = proj.unresolvedEffects.some(u => u.runId === incident.runId)
        || tree.unresolvedEffects.some(u => u.runId === incident.runId && u.effects.length > 0);
      if (hasPending) {
        throw new ConsoleApiError(
          "denied",
          "owner_resolve",
          "owner_reconciliation_required",
          "这次执行还有未核查结果的外部操作，请先完成核查再关闭工单。",
        );
      }
    }
  }
  return {
    id: incidentId,
    state: "resolved",
    resolutionNote: note?.trim() || "已由老板确认并关闭",
    resolvedAt: Date.now() as UtcMillis,
  };
}

import type { IncidentId, IncidentRecord, MissionTree, RoleId, TaskId } from "@pios/contracts";
import type { FormattedIncident, RoleNameLookup } from "./supervision-types.ts";

const AUTO_CLOSED_NOTE_RE = /系统自动关闭|自动关闭/;

export function isAutoClosedIncident(incident: Pick<IncidentRecord, "state" | "resolutionNote" | "detail">): boolean {
  if (incident.state !== "resolved") return false;
  if (incident.detail && typeof incident.detail === "object" && incident.detail.autoClosed === true) {
    return true;
  }
  const note = incident.resolutionNote?.trim() ?? "";
  return note.length > 0 && AUTO_CLOSED_NOTE_RE.test(note);
}

export function compareResolvedIncidents(a: FormattedIncident, b: FormattedIncident): number {
  const timeA = a.resolvedAt ?? a.updatedAt;
  const timeB = b.resolvedAt ?? b.updatedAt;
  if (timeA !== timeB) return timeB - timeA;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return b.createdAt - a.createdAt;
}

export function extractCompletedTreeResolvedIncidents(
  completedMissionTrees: Readonly<Record<string, MissionTree>> | undefined,
  roleNames: RoleNameLookup,
  formatIncidentFn: (
    incident: IncidentRecord,
    roleNames: RoleNameLookup,
    taskTitles?: ReadonlyMap<TaskId, string>,
  ) => FormattedIncident,
): {
  readonly incidents: readonly FormattedIncident[];
  readonly taskEffectiveOwners: ReadonlyMap<IncidentId, RoleId>;
} {
  if (!completedMissionTrees) {
    return { incidents: [], taskEffectiveOwners: new Map() };
  }
  const byId = new Map<IncidentId, FormattedIncident>();
  const taskEffectiveOwners = new Map<IncidentId, RoleId>();

  for (const tree of Object.values(completedMissionTrees)) {
    const rawIncidents = tree.incidents ?? [];
    if (rawIncidents.length === 0) continue;
    const taskTitles = new Map<TaskId, string>();
    const effectiveOwnerByTask = new Map<TaskId, RoleId>();
    for (const task of tree.tasks ?? []) {
      taskTitles.set(task.id, task.spec.title);
      const eff = (typeof task.effectiveOwnerRoleId === "string" && task.effectiveOwnerRoleId.trim())
        ? task.effectiveOwnerRoleId
        : (task.reassignment?.roleId ?? task.ownerRoleId);
      effectiveOwnerByTask.set(task.id, eff);
    }
    for (const raw of rawIncidents) {
      if (raw.state !== "resolved" || byId.has(raw.id)) continue;
      const formatted = formatIncidentFn(raw, roleNames, taskTitles);
      byId.set(formatted.id, formatted);
      if (raw.taskId) {
        const effOwner = effectiveOwnerByTask.get(raw.taskId);
        if (effOwner) taskEffectiveOwners.set(raw.id, effOwner);
      }
    }
  }

  return {
    incidents: [...byId.values()].sort(compareResolvedIncidents),
    taskEffectiveOwners,
  };
}

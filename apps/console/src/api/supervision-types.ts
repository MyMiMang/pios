import type {
  ApprovalCard, ApprovalId, ApprovalKind, IncidentEscalationTarget, IncidentId, IncidentKind,
  IncidentRecord, IncidentSeverity, IncidentState, MissionId, MissionTree, RoleId, RunId, RunPhase,
  Task, TaskId,
} from "@pios/contracts";

export type RoleNameLookup = Readonly<Record<string, string>> | ReadonlyMap<string, string>;
export type IncidentLevel = "normal" | "escalated" | "owner";
export type HeartbeatTone = "accent" | "warn" | "muted";

export type TaskOwnerLike = {
  readonly ownerRoleId: RoleId;
  readonly effectiveOwnerRoleId?: RoleId | null | undefined;
  readonly reassignment?: Task["reassignment"] | undefined;
};

export interface EffectiveTaskOwner {
  readonly roleId: RoleId;
  readonly roleName: string;
  readonly originalRoleId: RoleId;
  readonly originalRoleName: string;
  readonly reassigned: boolean;
  readonly reassignmentNote: string | null;
  readonly reassignedAt: number | null;
}

export interface FormattedHeartbeat {
  readonly runId: RunId;
  readonly missionId: MissionId | null;
  readonly taskId: TaskId | null;
  readonly roleId: RoleId;
  readonly roleName: string;
  readonly phase: RunPhase;
  readonly phaseLabel: string;
  readonly detail: string | null;
  readonly lastHeartbeatAt: number;
  readonly updatedAt: number;
  readonly tone: HeartbeatTone;
}

export interface FormattedIncident {
  readonly id: IncidentId;
  readonly missionId: MissionId | null;
  readonly taskId: TaskId | null;
  readonly taskTitle: string | null;
  readonly runId: RunId;
  readonly ownerRoleId: RoleId;
  readonly ownerRoleName: string;
  readonly supervisorRoleId: RoleId | null;
  readonly handlerLabel: string;
  readonly kind: IncidentKind;
  readonly kindLabel: string;
  readonly severity: IncidentSeverity;
  readonly state: IncidentState;
  readonly stateLabel: string;
  readonly escalatedTo: IncidentEscalationTarget | null;
  readonly escalationLabel: string | null;
  readonly level: IncidentLevel;
  readonly isActive: boolean;
  readonly autoClosed: boolean;
  readonly summaryText: string;
  readonly resolutionNote: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly resolvedAt: number | null;
}

export interface ClosedApprovalRecord {
  readonly id: ApprovalId;
  readonly missionId: MissionId;
  readonly missionTitle: string | null;
  readonly taskId: TaskId | null;
  readonly taskTitle: string | null;
  readonly kind: ApprovalKind;
  readonly kindLabel: string;
  readonly requesterLabel: string;
  readonly action: string;
  readonly state: Exclude<ApprovalCard["state"], "pending">;
  readonly stateLabel: string;
  readonly autoClosed: boolean;
  readonly reasonText: string;
  readonly closedAt: number | null;
  readonly expiresAt: number;
}

export interface TaskSupervisionItem {
  readonly taskId: TaskId;
  readonly missionId: MissionId;
  readonly title: string;
  readonly depth: 1 | 2;
  readonly state: Task["state"];
  readonly stateLabel: string;
  readonly owner: EffectiveTaskOwner;
  readonly latestHeartbeat: FormattedHeartbeat | null;
  readonly latestIncident: FormattedIncident | null;
  readonly latestActiveIncident: FormattedIncident | null;
  readonly activeIncidentCount: number;
  readonly isRunning: boolean;
}

export interface RoleSupervisionItem {
  readonly roleId: RoleId;
  readonly roleName: string;
  readonly tasks: readonly TaskSupervisionItem[];
  readonly activeTask: TaskSupervisionItem | null;
  readonly reassignedInCount: number;
  readonly latestHeartbeat: FormattedHeartbeat | null;
  readonly activeIncidents: readonly FormattedIncident[];
  readonly resolvedIncidents: readonly FormattedIncident[];
  readonly latestIncident: FormattedIncident | null;
}

export interface MissionSupervisionSummary {
  readonly missionId: MissionId;
  readonly activeIncidentCount: number;
  readonly totalIncidentCount: number;
  readonly activeIncidents: readonly FormattedIncident[];
  readonly resolvedIncidents: readonly FormattedIncident[];
  readonly ownerEscalatedIncidents: readonly FormattedIncident[];
  readonly executiveEscalatedIncidents: readonly FormattedIncident[];
  readonly tasks: readonly TaskSupervisionItem[];
  readonly tasksById: Readonly<Record<string, TaskSupervisionItem>>;
  readonly roles: Readonly<Record<string, RoleSupervisionItem>>;
  readonly reassignedTaskCount: number;
}

export interface AggregatedSupervision {
  readonly byMission: Readonly<Record<string, MissionSupervisionSummary>>;
  readonly byRole: Readonly<Record<string, RoleSupervisionItem>>;
  readonly allActiveIncidents: readonly FormattedIncident[];
  readonly ownerEscalatedIncidents: readonly FormattedIncident[];
  readonly resolvedIncidents: readonly FormattedIncident[];
}

const TASK_STATE_PRIORITY: Readonly<Record<Task["state"], number>> = {
  running: 0,
  review: 1,
  returned: 2,
  queued: 3,
  failed: 4,
  passed: 5,
  cancelled: 6,
};

export function getEffectiveTaskOwnerRoleId(task: TaskOwnerLike): RoleId {
  if (typeof task.effectiveOwnerRoleId === "string" && task.effectiveOwnerRoleId.trim()) {
    return task.effectiveOwnerRoleId;
  }
  if (task.reassignment?.roleId) {
    return task.reassignment.roleId;
  }
  return task.ownerRoleId;
}

export function isTaskReassigned(task: TaskOwnerLike): boolean {
  return Boolean(task.reassignment) || getEffectiveTaskOwnerRoleId(task) !== task.ownerRoleId;
}

export function pickEffectiveTaskForRole(
  tasks: readonly Task[],
  roleId: RoleId,
): Task | undefined {
  let best: Task | undefined;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const task of tasks) {
    if (getEffectiveTaskOwnerRoleId(task) !== roleId) continue;
    const rank = TASK_STATE_PRIORITY[task.state];
    if (rank < bestRank) {
      best = task;
      bestRank = rank;
    }
  }
  return best;
}

export function isActiveSupervisionIncident(
  inc: IncidentRecord,
  state: MissionTree["root"]["controlState"],
  taskState?: Task["state"],
): boolean {
  return inc.state !== "resolved" && state !== "completed" && state !== "cancelled"
    && (inc.kind === "unknown_effects" || (taskState !== "passed" && taskState !== "cancelled"));
}

export function countOwnerEscalatedIncidents(
  missionTrees: Readonly<Record<string, MissionTree>>,
): number {
  let count = 0;
  for (const tree of Object.values(missionTrees)) {
    const taskStateById = new Map<TaskId, Task["state"]>();
    for (const t of tree.tasks) taskStateById.set(t.id, t.state);
    for (const inc of tree.incidents ?? []) {
      if (inc.escalatedTo !== "owner") continue;
      const taskState = inc.taskId ? taskStateById.get(inc.taskId) : undefined;
      if (isActiveSupervisionIncident(inc, tree.root.controlState, taskState)) count += 1;
    }
  }
  return count;
}

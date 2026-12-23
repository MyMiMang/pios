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

export function isActiveSupervisionIncident(
  inc: IncidentRecord,
  state: MissionTree["root"]["controlState"],
  taskState?: Task["state"],
): boolean {
  return inc.state !== "resolved" && state !== "completed" && state !== "cancelled"
    && (inc.kind === "unknown_effects" || (taskState !== "passed" && taskState !== "cancelled"));
}

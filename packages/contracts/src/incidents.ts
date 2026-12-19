import type { Id, MissionId, RoleId, RunId, TaskId, UtcMillis } from "./organization.ts";

export type IncidentId = Id<"incident">;
export const INCIDENT_KINDS = [
  "run_failed", "circuit_open", "timeout", "stalled", "approval_timeout", "unknown_effects",
  "policy_violation", "restart_interrupted", "escalated", "conflict",
] as const;
export type IncidentKind = typeof INCIDENT_KINDS[number];
export const INCIDENT_SEVERITIES = ["info", "warning", "error", "critical"] as const;
export type IncidentSeverity = typeof INCIDENT_SEVERITIES[number];
export type IncidentState = "open" | "acknowledged" | "resolved" | "escalated";
export type IncidentEscalationTarget = "executive" | "owner";
export const RUN_PHASES = ["booting", "thinking", "tool", "streaming", "waiting_approval", "draining"] as const;
export type RunPhase = typeof RUN_PHASES[number];
export type IncidentDetail = Readonly<Record<string, string | number | boolean | null>>;

export type IncidentRecord = Readonly<{
  id: IncidentId; missionId: MissionId | null; taskId: TaskId | null; runId: RunId;
  ownerRoleId: RoleId; supervisorRoleId: RoleId | null;
  kind: IncidentKind; severity: IncidentSeverity; failureKey: string | null; detail: IncidentDetail;
  state: IncidentState; resolutionNote: string | null; escalatedTo: IncidentEscalationTarget | null;
  createdAt: UtcMillis; updatedAt: UtcMillis; resolvedAt: UtcMillis | null;
}>;
export type IncidentQuery = Readonly<{
  missionId?: MissionId; taskId?: TaskId; supervisorRoleId?: RoleId; activeOnly?: boolean;
}>;
export type RunHeartbeatRecord = Readonly<{
  runId: RunId; missionId: MissionId | null; taskId: TaskId | null; roleId: RoleId;
  phase: RunPhase; detail: string | null; lastHeartbeatAt: UtcMillis; updatedAt: UtcMillis;
}>;

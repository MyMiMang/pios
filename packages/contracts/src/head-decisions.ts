import type { ArtifactId, DepartmentId, MissionId, RoleId, RunId, TaskId, UtcMillis } from "./organization.ts";

export type HeadDecisionKind = "plan_challenge" | "direction_choice" | "clarification";
export type HeadDecisionOption = Readonly<{ id: string; label: string; description?: string; recommended?: boolean }>;
export type HeadDecisionOutcome = "proceed" | "cancel_mission";
export type HeadDecisionRecord = Readonly<{
  id: string; missionId: MissionId; missionTitle: string; missionEpoch: number; taskId: TaskId; targetRev: number;
  departmentId: DepartmentId; departmentName: string; headRoleId: RoleId; headTitle: string; runId: RunId;
  artifactId: ArtifactId; kind: HeadDecisionKind; summary: string; question: string; options: readonly HeadDecisionOption[];
  proposedPlan: string | null; nextStep: string; state: "pending" | "answered" | "cancelled";
  outcome: HeadDecisionOutcome | null; selectedOptionId: string | null; ownerAnswer: string | null;
  createdAt: UtcMillis; resolvedAt: UtcMillis | null;
}>;
export type HeadDecisionCommand = Readonly<{ kind: "head.decision.list" } | {
  kind: "head.decision.respond"; id: string; expectedEpoch: number; targetRev: number;
  action: HeadDecisionOutcome | "defer"; optionId?: string; answer?: string;
}>;
export type HeadDecisionReplies = {
  "head.decision.list": Readonly<{ decisions: readonly HeadDecisionRecord[] }>;
  "head.decision.respond": Readonly<{ decision: HeadDecisionRecord; missionCancelled?: boolean }>;
};

import type { ChatLane } from "./coordination.ts";
import type {
  ApprovalId, ArtifactId, CompanyId, DepartmentId, Id, MessageId, MissionId, ModelPick, RoleId, RunId,
  SegmentId, TaskId, UtcMillis, VersionId,
} from "./organization.ts";

export type InboxMessage = Readonly<{
  id: MessageId; clientId: string; requestHash: string; segmentId: SegmentId; ephemeral: boolean;
  replyToId: MessageId | null; targetMissionId: MissionId | null; targetEpoch: number | null;
  executiveRoleVersionId: VersionId; executiveModelSnapshot: ModelPick;
  content: string; attachments: readonly ArtifactId[]; createdAt: UtcMillis;
  chatLane?: ChatLane;
  importedFiles?: readonly import("./tools-admin.ts").ImportedFileRef[];
}>;
export type Criterion = Readonly<{ id: string; requirement: string; check: string }>;
export type Mission = Readonly<{
  id: MissionId; depth: 0; companyId: CompanyId; executiveRoleId: RoleId; sourceMessageId: MessageId;
  title: string; goal: string; acceptance: readonly Criterion[]; hardConstraints: readonly string[];
  rev: number; epoch: number; controlState: "active" | "pausing" | "paused" | "completed" | "cancelled";
  resultArtifactId: ArtifactId | null;
}>;
export type Task = Readonly<{
  id: TaskId; missionId: MissionId; departmentId: DepartmentId;
  ownerRoleId: RoleId; effectiveOwnerRoleId: RoleId; assignedByRunId: RunId;
  reassignment?: Readonly<{ roleId: RoleId; assignedByRunId: RunId; note: string | null; updatedAt: UtcMillis }>;
  spec: Readonly<{ title: string; instructions: string; hardConstraints: readonly string[]; qaVerification?: true; toolCaps?: readonly string[] }>;
  criteriaIds: readonly string[]; rev: number; resultArtifactId: ArtifactId | null; reviewNote: string | null;
  state: "queued" | "running" | "review" | "returned" | "passed" | "failed" | "cancelled";
} & ({ depth: 1; parentTaskId: null } | { depth: 2; parentTaskId: TaskId })>;
export type Dependency = Readonly<{ missionId: MissionId; prerequisite: TaskId; dependent: TaskId }>;
export type RunTarget =
  | Readonly<{ kind: "chat"; messageId: MessageId }>
  | Readonly<{ kind: "mission"; missionId: MissionId }>
  | Readonly<{ kind: "task"; taskId: TaskId }>;

/** Provider feedback is produced by an adapter, not inferred from the ledger's frozen choice. */
export type ModelRouteSnapshot = Readonly<{
  selected: ModelPick; sent: ModelPick; transport: string; providerReportedModel: string | null;
  fast: import("./runtime.ts").FastState;
  accountId?: string; failoverFrom?: readonly string[];
  accountScope: Id<"profile">; accountGeneration: number; endpointRef: Id<"endpoint">;
}>;
/** A retry keeps its ledger identity, but must never reopen a previous process's workspace. */
export function workspaceSession(session: string, retries = 0) {
  if (!Number.isInteger(retries) || retries < 0 || retries >= 16) throw Error("Invalid retry index");
  return retries ? JSON.stringify([session, "failover", retries]) : session;
}

export type Run = Readonly<{
  id: RunId; target: RunTarget; targetRev: number; missionId: MissionId | null; missionEpoch: number | null;
  roleId: RoleId; roleVersionId: VersionId; attempt: number; execSessionId: Id<"session">;
  workspace: Id<"workspace">; modelSnapshot: ModelPick;
  state: "queued" | "running" | "waiting_approval" | "draining" | "succeeded" | "failed" | "paused" | "cancelled";
  checkpoint: Readonly<Record<string, string>> | null; pendingUnknownEffects: readonly string[];
  reconciliation: Readonly<{ effects: readonly string[]; note: string; at: UtcMillis; by: Id<"owner"> }> | null;
  failureKey: string | null; consecutiveFailures: number; createdAt: UtcMillis;
}>;
export type DrainHandle = Pick<Run, "id" | "execSessionId" | "workspace" | "targetRev" | "missionEpoch">;
export type PauseResult = Readonly<{ mission: Mission; draining: readonly DrainHandle[] }>;

export type ApprovalKind = "tool" | "computer" | "outbound" | "question" | "org";
export type ApprovalCard = Readonly<{
  id: ApprovalId; kind: ApprovalKind; missionId: MissionId; taskId: TaskId | null; runId: RunId;
  requester: RoleId; roleVersionId: VersionId; departmentId: DepartmentId | null;
  originPath: readonly string[]; model: ModelPick; action: string; actionDigest: string;
  missionEpoch: number; targetRev: number; rulesEpoch: number; expiresAt: UtcMillis;
  state: "pending" | "approved" | "rejected" | "expired" | "cancelled";
  decisionNote: string | null; consumedAt: UtcMillis | null;
}>;
export type Approval = ApprovalCard;
export type ArtifactCheck = Readonly<{
  level: "checked" | "peer_reviewed" | "owner_accepted"; actor: Id<"owner"> | RoleId | "system";
  reviewerRunId: RunId | null; note: string; at: UtcMillis;
}>;
/** Storage addresses stay behind the trusted export boundary. */
export type ArtifactSummary = Readonly<{
  id: ArtifactId; missionId: MissionId; taskId: TaskId | null; runId: RunId;
  logicalId: Id<"asset">; version: number; parentArtifactId: ArtifactId | null;
  title: string; kind: "deliverable" | "draft"; mediaType: string; contentHash: string;
  sizeBytes: number; checks: readonly ArtifactCheck[];
  verificationLevel: "unverified" | ArtifactCheck["level"]; createdAt: UtcMillis;
}>;
export type Artifact = ArtifactSummary;

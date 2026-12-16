import type {
  ApprovalId, ArtifactId, Capability, CompanyId, DepartmentId, EvidenceId, Id,
  MissionId, ModelPick, Money, RoleId, RunId, TaskId, UtcMillis, VersionId,
} from "./organization.ts";

export type Criterion = Readonly<{ id: Id<"criterion">; requirement: string; check: string }>;
export type Mission = Readonly<{
  id: MissionId; depth: 0; companyId: CompanyId; executive: RoleId; brief: VersionId;
  goal: string; acceptance: readonly Criterion[]; hardConstraints: readonly string[];
  inputRefs: readonly ArtifactId[]; autonomy: VersionId; rev: number; epoch: number;
  control: "open" | "pausing" | "paused" | "reconciling" | "cancelled" | "closed";
  closureRef: ArtifactId | null;
}>;
export type Task = Readonly<{
  id: TaskId; missionId: MissionId; departmentId: DepartmentId; owner: RoleId;
  specRef: VersionId; brief: VersionId; criteriaIds: readonly Criterion["id"][];
  rev: number; resultRef: ArtifactId | null;
  state: "queued" | "running" | "blocked" | "review" | "returned" | "passed" | "failed" | "cancelled";
} & ({ depth: 1; parentTaskId: null } | { depth: 2; parentTaskId: TaskId })>;
/** Unrelated to parentage: M2 validates acyclicity within a mission transaction. */
export type Dependency = Readonly<{ missionId: MissionId; prerequisite: TaskId; dependent: TaskId }>;
export type RunTarget =
  | Readonly<{ kind: "turn"; messageId: Id<"message">; segment: Id<"segment"> }>
  | Readonly<{ kind: "mission"; missionId: MissionId; epoch: number }>
  | Readonly<{ kind: "task"; missionId: MissionId; epoch: number; taskId: TaskId }>
  | Readonly<{ kind: "reflection"; evidence: readonly EvidenceId[]; scope: CompanyId | DepartmentId }>;
export type ModelRouteSnapshot = Readonly<{
  selected: ModelPick; sent: ModelPick; transport: string; providerReportedModel: string | null;
  fastObserved: "accelerated" | "standard" | "unknown";
  accountScope: Id<"profile">; accountGeneration: number; endpointRef: Id<"endpoint">;
}>;
export type Run = Readonly<{
  id: RunId; companyId: CompanyId; target: RunTarget; targetRev: number;
  attempt: number; roleVersion: VersionId; execSessionId: Id<"session">; route: ModelRouteSnapshot;
  capabilities: readonly Capability[]; inputManifest: VersionId; workspace: Id<"workspace">;
  state: "reserved" | "running" | "waiting" | "draining" | "unknown" | "succeeded" | "failed" | "cancelled";
  leaseUntil: UtcMillis | null; checkpoint: Id<"checkpoint"> | null; usageRef: Id<"usage"> | null;
}>;
export type Reservation = Readonly<{
  id: Id<"reservation">; runId: RunId; callId: Id<"call">; reserved: Money | null;
  actual: Money | null; state: "held" | "settled" | "unknown" | "released";
}>;
export type Approval = Readonly<{
  id: ApprovalId; companyId: CompanyId; policyRev: number; targetRev: number; expiresAt: UtcMillis;
  requester: RoleId; roleVersion: VersionId; respondent: Id<"owner"> | null; actionDigest: string;
  binding: Readonly<{ type: "mission"; missionId: MissionId; epoch: number; taskId: TaskId | null; runId: RunId }>
    | Readonly<{ type: "organization"; orgRev: number }>;
} & (
  | { kind: "question"; state: "pending" | "answered" | "expired" | "revoked"; answer: string | null }
  | { kind: "tool" | "staffing" | "budget" | "adoption" | "acceptance"; effectId: Id<"effect">;
      state: "pending" | "approved" | "rejected" | "expired" | "revoked" | "consumed" }
)>;
export type Artifact = Readonly<{
  id: ArtifactId; missionId: MissionId; producerRun: RunId; logicalId: Id<"asset">;
  version: number; parentId: ArtifactId | null; sha256: string; bytes: number; mediaType: string;
  blobRef: Id<"blob">; checks: readonly EvidenceId[]; approvals: readonly ApprovalId[]; createdAt: UtcMillis;
}>;

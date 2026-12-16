/** References are opaque IDs, never filesystem paths or mutable chat names. */
export type Id<Kind extends string> = string & { readonly __id: Kind };
export type UtcMillis = number;
export type CompanyId = Id<"company">;
export type DepartmentId = Id<"department">;
export type RoleId = Id<"role">;
export type VersionId = Id<"version">;
export type MissionId = Id<"mission">;
export type TaskId = Id<"task">;
export type RunId = Id<"run">;
export type ArtifactId = Id<"artifact">;
export type ApprovalId = Id<"approval">;
export type EvidenceId = Id<"evidence">;
export type Money = Readonly<{ currency: string; minorUnits: number }>;
export type Capability = Id<"capability">;
export type ModelPick = Readonly<{
  provider: string; model: string; thinking: string | null; fast: boolean;
}>;
export type AutonomyEnvelope = Readonly<{
  version: VersionId; modelPool: readonly ModelPick[]; permitted: readonly Capability[];
  requireOwner: readonly Capability[]; denied: readonly Capability[];
  spendLimit: Money; period: "mission" | "day"; concurrentRuns: number;
  departmentLimit: number; activeRoleLimit: number; cumulativeHireLimit: number;
  calls: number; maxDurationMs: number; allowedDataDestinations: readonly string[];
}>;
export type Company = Readonly<{
  id: CompanyId; ownerPrincipal: Id<"owner">; executiveRoleId: RoleId;
  policyHead: VersionId; orgRev: number; rulesEpoch: number;
}>;
export type Department = Readonly<{
  companyId: CompanyId; id: DepartmentId; charter: string; headRoleId: RoleId;
  envelopeRef: VersionId; lifecycle: "forming" | "active" | "closing" | "archived";
  term: "standing" | "mission"; rev: number;
}>;
export type Role = Readonly<{
  companyId: CompanyId; id: RoleId; profileHead: VersionId; rev: number;
  status: "appointed" | "active" | "draining" | "retired";
  sponsorRoot: MissionId | null; termEndsAt: UtcMillis | null;
} & (
  | { kind: "executive"; departmentId: null }
  | { kind: "head" | "specialist"; departmentId: DepartmentId }
)>;
export type RoleVersion = Readonly<{
  id: VersionId; roleId: RoleId; parentId: VersionId | null;
  title: string; duties: readonly string[]; persona: string; selection: ModelPick;
  skills: readonly VersionId[]; tools: readonly Capability[]; workspaceTemplate: VersionId;
  envelope: VersionId; reason: string; authoredBy: RoleId | Id<"owner">; createdAt: UtcMillis;
}>;

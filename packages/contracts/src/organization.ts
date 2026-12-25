/** Identifiers are not user-facing names, credentials or filesystem paths. */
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
export type MessageId = Id<"message">;
export type SegmentId = Id<"segment">;
export type Capability = Id<"capability">;
export type ModelRef = Readonly<{ provider: string; model: string }>;
export type ModelPick = ModelRef & Readonly<{ thinking: string | null; fast: boolean }>;

export const RUN_LIMITS = Object.freeze({ depth: 2, consecutiveFailures: 3, failedAttemptsPerVersion: 8, concurrent: 12 });
export type Company = Readonly<{
  id: CompanyId; ownerPrincipal: Id<"owner">; executiveRoleId: RoleId; segmentId: SegmentId;
  allowedModels: readonly ModelRef[]; orgRev: number; rulesEpoch: number;
}>;
export type Department = Readonly<{
  companyId: CompanyId; id: DepartmentId; name: string; charter: string; headRoleId: RoleId;
  kind: "project" | "standing"; missionId: MissionId | null;
  lifecycle: "active" | "closing" | "archived"; rev: number;
}>;
export type Role = Readonly<{
  companyId: CompanyId; id: RoleId; profileHead: VersionId; rev: number; status: "active" | "retired";
} & (
  | { kind: "executive"; departmentId: null }
  | { kind: "head" | "specialist"; departmentId: DepartmentId }
)>;
export type RoleProfile = Readonly<{
  title: string; responsibilities: readonly string[]; persona: string; modelRoute: ModelPick;
  skillRefs: readonly string[]; toolCaps: readonly string[]; workspaceTemplate: string; hireReason: string;
}>;
export type RoleVersion = RoleProfile & Readonly<{
  id: VersionId; roleId: RoleId; kind: Role["kind"]; parentId: VersionId | null;
  version: number; authoredBy: RoleId | Id<"owner">; createdAt: UtcMillis;
}>;
export type RoleView = Role & Readonly<{ profile: RoleVersion }>;
export const ARCHIVED_DEPARTMENT_RETENTION_DAYS = 60;
export const ARCHIVED_DEPARTMENT_RETENTION_MS = ARCHIVED_DEPARTMENT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export type ArchivedDepartmentPurgeResult = Readonly<{
  purgedDepartmentIds: readonly DepartmentId[];
  nextDueInMs: number | null;
}>;
export type DepartmentView = Department & Readonly<{
  readonly archivedAt?: UtcMillis | null;
  head: RoleView; specialists: readonly RoleView[]; activeTasks: number; liveRuns: number; waiting: number;
}>;

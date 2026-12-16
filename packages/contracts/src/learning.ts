import type { CompanyId, DepartmentId, EvidenceId, Id, MissionId, RoleId, UtcMillis, VersionId } from "./organization.ts";

export type MemoryPartition = Readonly<{ companyId: CompanyId } & (
  | { layer: "company"; kind: "rule" | "preference" | "verified" }
  | { layer: "private"; departmentId: DepartmentId; missionId: MissionId | null }
  | { layer: "published"; promotion: VersionId }
)>;
export type MemoryEntry = Readonly<{
  id: Id<"memory">; scope: MemoryPartition; version: VersionId; provenance: readonly EvidenceId[];
  contentRef: Id<"content">; status: "draft" | "verified" | "revoked"; createdAt: UtcMillis;
}>;
export type Tombstone = Readonly<{
  scope: MemoryPartition; source: MemoryEntry["id"]; revokedVersion: VersionId; normalizedDigest: string;
  epoch: number; revokedAt: UtcMillis;
}>;
export type VersionHead = Readonly<{
  subject: Id<"subject">; version: VersionId; previous: VersionId | null; rev: number;
}>;
export type EvolutionProposal = Readonly<{
  id: Id<"proposal">; proposer: RoleId; scope: MemoryPartition;
  kind: "rule" | "skill" | "sop" | "role" | "model" | "organization" | "software_proposal";
  target: VersionHead; patch: VersionId; evidence: readonly [EvidenceId, ...EvidenceId[]];
  evaluation: Readonly<{ metric: string; baseline: number | null; counterexamples: readonly EvidenceId[] }>;
  trial: Readonly<{ expiresAt: UtcMillis; limit: number }> | null;
  status: "proposed" | "verified" | "trial" | "adopted" | "dismissed" | "reverted";
  applied: VersionId | null; rollbackRef: VersionId | null;
}>;

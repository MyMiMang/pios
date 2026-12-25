import type { ErrorCode } from "./ipc.ts";
import type { InstallProgress } from "./runtime.ts";
import type {
  ModelRef, CompanyId, DepartmentId, EvidenceId, Id, MissionId, RoleId, RunId, UtcMillis, VersionId,
} from "./organization.ts";

export type HindsightMode = "local" | "remote";
export type HindsightMirror = "auto" | "official" | "china";
export type HindsightEmbeddingModel = "intfloat/multilingual-e5-small" | "BAAI/bge-m3";
export type HindsightReranker = "ms-marco-MultiBERT-L-12" | "ms-marco-MiniLM-L-12-v2" | "off";
export type HindsightConfig = Readonly<{
  enabled: boolean; mode: HindsightMode; mirror: HindsightMirror; proxyId: string | null;
  embeddingModel: HindsightEmbeddingModel; reranker: HindsightReranker; llmModel: ModelRef | null;
  remoteUrl: string | null; hasRemoteKey: boolean;
}>;
export type HindsightState = "off" | "not_installed" | "installing" | "starting" | "ready" | "down" | "error";
export type HindsightStatus = Readonly<{
  version: "1.3.0"; state: HindsightState; installed: boolean; uvInstalled: boolean; envInstalled: boolean;
  embeddingReady: boolean; rerankerReady: boolean; operation: "install" | "start" | "stop" | "rebuild" | null;
  detail: string; progress: InstallProgress | null; pendingSync: number; syncedCount: number;
  lastError: ErrorCode | null; lastErrorDetail: string | null; config: HindsightConfig;
}>;
export type HindsightPatch = Partial<Omit<HindsightConfig, "hasRemoteKey"> & { readonly remoteKey: string }>;
export type HindsightCommand = Readonly<
  | { kind: "memory.hindsight.configure"; patch: HindsightPatch }
  | { kind: "memory.hindsight.consolidate" }
  | { kind: "memory.hindsight.status" | "memory.hindsight.install" | "memory.hindsight.cancel"
      | "memory.hindsight.start" | "memory.hindsight.stop" | "memory.hindsight.rebuild" }
>;
export type HindsightReplies = Record<HindsightCommand["kind"], HindsightStatus>;

export type MemorySafetyTier = "standard" | "strict";
export type CompanyKind = "rule" | "preference" | "verified";
export type PrivateScope = Readonly<{ departmentId: DepartmentId; missionId: MissionId }>;
export type MemoryPartition = Readonly<{ companyId: CompanyId } & (
  | { layer: "company"; kind: CompanyKind }
  | ({ layer: "private" } & PrivateScope)
  | { layer: "published"; promotion: VersionId }
)>;
export type MemoryId = Id<"memory">;
export type MemoryEntry = Readonly<{
  id: MemoryId; scope: MemoryPartition; version: VersionId; provenance: readonly EvidenceId[];
  contentRef: Id<"content">; status: "draft" | "verified" | "revoked"; createdAt: UtcMillis;
}>;
export type Tombstone = Readonly<{
  scope: MemoryPartition; source: MemoryId; revokedVersion: VersionId; normalizedDigest: string;
  epoch: number; revokedAt: UtcMillis;
}>;
export type VersionHead = Readonly<{
  subject: Id<"subject">; version: VersionId; previous: VersionId | null; rev: number;
}>;
/** No private lineage, source excerpts, semantic text, or storage addresses in public views. */
export type MemoryView = Readonly<{
  id: MemoryId; scope: MemoryPartition; version: VersionId; rev: number; title: string; content: string;
  enabled: boolean; createdAt: UtcMillis; updatedAt: UtcMillis;
}>;
export type DepartmentMemorySource = "agent" | "auto_chat" | "auto_mission";
/** Owner management and scoped recall; not a branch of MemoryPartition. */
export type DepartmentMemoryView = Readonly<{
  id: MemoryId; scope: Readonly<{ layer: "department"; companyId: CompanyId; departmentId: DepartmentId }>;
  title: string; content: string; sourceKind: DepartmentMemorySource; sourceId: string | null;
  enabled: boolean; createdAt: UtcMillis; updatedAt: UtcMillis;
}>;
export type RuleView = MemoryView & Readonly<{ scope: Extract<MemoryPartition, { layer: "company" }> }>;
export type RuleBook = Readonly<{ rulesEpoch: number; rules: readonly RuleView[] }>;
export type RuleChange = Readonly<{ expectedRulesEpoch: number } & (
  | ({ kind: "rule.put"; companyKind: CompanyKind; title: string; content: string } &
      ({ id?: never; expectedRev?: never } | { id: MemoryId; expectedRev: number }))
  | { kind: "rule.toggle"; id: MemoryId; expectedRev: number; enabled: boolean }
  | { kind: "rule.revoke"; id: MemoryId; expectedRev: number }
)>;
export type MemorySearch = Readonly<{
  kind: "memory.search"; query: string; limit?: number; layer?: MemoryPartition["layer"];
} & (
  | { runId: RunId; scope?: never }
  | { scope?: PrivateScope; runId?: never }
)>;
export type PromotionInput = Readonly<{
  kind: "memory.promote"; id: MemoryId; expectedRev: number; title: string; content: string;
}>;
export type PromotionView = Readonly<{ entry: MemoryView; head: VersionHead }>;
export type RecallPlan = Readonly<{
  companyId: CompanyId; scope: PrivateScope | null; layers: readonly MemoryPartition["layer"][];
  query: string; limit: number;
}>;
/** Optional external ranking is a hint, not a new source of truth. */
export type RecallHit = Readonly<{
  layer: MemoryPartition["layer"]; sourceMemoryId: MemoryId; version: VersionId; normalizedDigest: string;
}>;

export type LearningCheck = "sources" | "format" | "criteria" | "numbers" | "review" | "execution" | "reconcile" | "revision";
export type EvidenceSummary = Readonly<{
  id: EvidenceId; kind: "task_return" | "run_failure" | "confirmed_effect" | "artifact_revision";
  departmentId: DepartmentId | null; missionId: MissionId | null;
  checks: readonly LearningCheck[]; createdAt: UtcMillis;
}>;
export type ReplayResult = Readonly<{
  metric: "case_check_coverage"; baseline: number; total: number; passed: number; passRate: number;
  counterexamples: readonly EvidenceId[]; cases: readonly Readonly<{
    id: EvidenceId; missing: readonly LearningCheck[];
  }>[];
}>;
export type TrialView = Readonly<{
  expiresAt: UtcMillis; limit: number; used: number; closed: "expired" | "exhausted" | "reverted" | "adopted" | null;
}>;
export type ProposalId = Id<"proposal">;
export type EvolutionProposal = Readonly<{
  id: ProposalId; proposer: RoleId; scope: MemoryPartition;
  kind: "rule" | "skill" | "sop" | "role" | "model" | "organization" | "software_proposal";
  target: VersionHead; patch: VersionId; evidence: readonly [EvidenceId, ...EvidenceId[]];
  evaluation: ReplayResult | null; trial: TrialView | null;
  status: "proposed" | "verified" | "trial" | "adopted" | "dismissed" | "reverted";
  applied: VersionId | null; rollbackRef: VersionId | null;
}>;
/** Declarative review steps only; never a patch to source, tool authority, or the configured model. */
export type LearningPatch = Readonly<{ checks: readonly LearningCheck[] }>;
export type ProposalInput = Readonly<{
  kind: EvolutionProposal["kind"]; subject: string; scope?: PrivateScope;
  title: string; problemSummary: string; proposedChange: string;
  patch: LearningPatch; evidence: readonly EvidenceId[];
}>;
export type ProposalView = EvolutionProposal & Readonly<{
  title: string; problemSummary: string; proposedChange: string; subject: string; checks: readonly LearningCheck[];
  active: boolean; rev: number; createdAt: UtcMillis; updatedAt: UtcMillis;
}>;
export type EvolutionView = Readonly<{ proposals: readonly ProposalView[]; evidence: readonly EvidenceSummary[] }>;
export type ProposalStep = Readonly<{ id: ProposalId; expectedRev: number } & (
  | { kind: "evolution.verify" | "evolution.adopt" | "evolution.revert" | "evolution.dismiss" }
  | { kind: "evolution.trial"; limit: number; expiresAt: UtcMillis }
)>;
/** These IPC namespaces are never model tools, including the double-underscore wire spelling. */
export function isLearningCommandName(name: string): boolean {
  return /^(?:memory|rule|evolution)(?:\.|__)/i.test(name.normalize("NFKC"));
}
export type LearningCommand = RuleChange | MemorySearch | PromotionInput | ProposalStep | Readonly<
  | { kind: "rule.list" }
  | { kind: "memory.department.list"; departmentId?: DepartmentId; query?: string; limit?: number; includeDisabled?: boolean }
  | { kind: "memory.department.toggle"; id: MemoryId; departmentId: DepartmentId; enabled: boolean }
  | { kind: "memory.department.revoke"; id: MemoryId; departmentId: DepartmentId }
  | { kind: "evolution.list" }
  | { kind: "evolution.propose"; clientId: string; proposal: ProposalInput }
>;
export type LearningReplies = {
  "rule.list": RuleBook;
  "memory.search": readonly MemoryView[];
  "memory.promote": PromotionView;
  "memory.department.list": readonly DepartmentMemoryView[];
  "memory.department.toggle": DepartmentMemoryView;
  "memory.department.revoke": Readonly<{ id: MemoryId; departmentId: DepartmentId; revoked: true }>;
  "evolution.list": EvolutionView;
} & Record<RuleChange["kind"], RuleBook> & Record<ProposalStep["kind"] | "evolution.propose", ProposalView>;

export type LearningBrief = Readonly<{
  company: readonly Readonly<{ kind: CompanyKind; title: string; content: string }>[];
  private: readonly string[]; published: readonly string[];
  improvements: readonly Readonly<{ kind: EvolutionProposal["kind"]; action: string; checks: readonly string[] }>[];
}>;
/** Synchronous, stateless policy port. The desktop host supplies the implementation, not an IPC caller. */
export type LearningPolicy = Readonly<{
  safeText(value: string): boolean;
  /** Standard safety for ordinary company and department memory. */
  safeMemory(title: string, content: string): boolean;
  /** Strict disclosure checks for private promotion, evolution and data leaving the host. */
  publishable(title: string, content: string, originals: readonly string[]): boolean;
  permits(input: ProposalInput): boolean;
  replay(checks: readonly LearningCheck[], baseline: readonly LearningCheck[], cases: readonly EvidenceSummary[]): ReplayResult;
  describe(check: LearningCheck): string;
}>;

/** Stable on both sides of an optional semantic index. Never use the raw query as an identity. */
export function normalizeMemoryText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{Cf}\p{Cc}\p{Z}\p{P}\uFE00-\uFE0F]/gu, "");
}

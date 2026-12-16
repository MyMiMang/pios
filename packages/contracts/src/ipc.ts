import { PRODUCT_MANIFEST as manifest } from "./product.ts";
import type { ApprovalId, Company, CompanyId, Department, Id, MissionId, Role, RunId, TaskId, UtcMillis } from "./organization.ts";
import type { ArtifactId, DepartmentId, ModelPick, Money, RoleId, RoleVersion, VersionId } from "./organization.ts";
import type { Approval, Artifact, Dependency, Mission, Reservation, Run, Task } from "./work.ts";
import type { EvolutionProposal, VersionHead } from "./learning.ts";

export type Identity = Readonly<{
  productId: string; instanceId: string; bootId: string; buildId: string; protocolVersion: number;
}>;
export type Challenge = Readonly<{ challenge: string }>;
export type HandshakeReply = Identity & Challenge & Readonly<{ proof: string }>;
export type PrivateBootstrap = Readonly<{
  identity: Identity; port: number; sessionToken: string; challengeSecret: string;
}>;
export type ParentFrame = Readonly<{ bootstrap: PrivateBootstrap; parentProof: string }>;
export const isHex32 = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export function isIdentity(value: unknown): value is Identity {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return row.productId === manifest.productId && row.buildId === manifest.buildId &&
    row.protocolVersion === manifest.protocolVersion && isHex32(row.instanceId) && isHex32(row.bootId);
}

export type EventEnvelope = Readonly<{
  seq: number; eventId: Id<"event">; schema: number; occurredAt: UtcMillis; kind: string;
  companyId: CompanyId; scope: CompanyId | Department["id"] | MissionId;
  missionId?: MissionId; taskId?: TaskId; runId?: RunId; epoch?: number;
  entityType: string; entityId: string; entityRev: number; causationId: Id<"command">;
  safeSummary: string; refs: readonly string[]; redaction: "none" | "filtered" | "restricted";
}>;
export type Cursor = Id<"cursor">;
export type EventPage = Readonly<{ events: readonly EventEnvelope[]; nextCursor: Cursor; hasMore: boolean }>;
export type ConsoleSnapshot = Readonly<{
  snapshotSeq: number; cursor: Cursor; company: Company; roles: readonly Role[];
  departments: readonly Department[]; missions: readonly Mission[]; tasks: readonly Task[];
  executive: RoleVersion; running: readonly Run[]; dependencies: readonly Dependency[];
  waiting: readonly Approval[]; recent: readonly Artifact[]; proposals: readonly EvolutionProposal[];
  spend: readonly Money[]; holds: readonly Reservation[];
}>;
export type MessageReceipt = Readonly<{
  clientId: Id<"client-message">; messageId: Id<"message">; commandId: Id<"command">;
  digest: string; seq: number; segmentId: Id<"segment">; roleVersion: VersionId; receivedAt: UtcMillis;
}>;
export type MissionTree = Readonly<{
  root: Mission; tasks: readonly Task[]; edges: readonly Dependency[]; attempts: readonly Run[];
  unresolvedEffects: readonly Id<"effect">[]; criteriaPassed: readonly Id<"criterion">[];
}>;
export type RunScene = Readonly<{
  run: Run; owner: RoleVersion; frameSeq: number; allowedActions: readonly string[];
  blocking: readonly ApprovalId[]; previewTicket: Id<"preview-ticket"> | null; safeSummary: string;
}>;
export type StaffingPlan = Readonly<{
  planId: Id<"plan">; orgRev: number; sponsor: MissionId; policyRev: number;
  changes: readonly Readonly<{
    op: "hire" | "replace" | "retire"; role: RoleId; expectedRev: number; proposedProfile: VersionId | null;
  }>[];
}>;

/** Contract only. M1 does not register business commands. */
export type CompanyCommand = Readonly<{ commandId: Id<"command"> } & (
  | { kind: "console.snapshot" }
  | { kind: "events.after"; cursor: Cursor }
  | { kind: "message.submit"; clientId: MessageReceipt["clientId"]; segmentId: Id<"segment">; text: string;
      target?: MissionId; expectedProfileRev: number; replyTo?: Id<"message">; attachments: readonly ArtifactId[];
      override?: ModelPick; ephemeral: boolean }
  | { kind: "executive.configure"; expectedProfileRev: number; selection: ModelPick }
  | { kind: "mission.open"; receipt: MessageReceipt["messageId"]; brief: VersionId; policyRev: number }
  | { kind: "department.form"; charter: VersionId; head: VersionId; plan: StaffingPlan }
  | { kind: "staffing.commit"; departmentId: DepartmentId; plan: StaffingPlan }
  | { kind: "mission.tree"; missionId: MissionId }
  | { kind: "department.view"; departmentId: DepartmentId }
  | { kind: "run.scene"; runId: RunId; afterFrame?: number }
  | { kind: "task.reassign"; taskId: TaskId; targetRev: number; expectedEpoch: number; next: RoleId }
  | { kind: "control.take" | "control.release"; runId: RunId; expectedEpoch: number; pageGeneration: number }
  | { kind: "artifact.inspect" | "artifact.export" | "artifact.revise"; id: ArtifactId; version: number }
  | { kind: "learning.review"; scope: CompanyId | DepartmentId; budget: Money }
  | { kind: "learning.trial" | "learning.adopt" | "learning.revert"; proposal: EvolutionProposal["id"]; expected: VersionHead }
  | { kind: "mission.pause" | "mission.resume"; missionId: MissionId; expectedEpoch: number }
  | { kind: "decision.respond"; id: ApprovalId; targetRev: number; actionDigest: string;
      response: Readonly<{ answer: string; approveOnce?: never } | { approveOnce: boolean; answer?: never }> }
)>;
export type ErrorCode = "unauthorized" | "origin_denied" | "bad_request" | "not_found" | "replay"
  | "denied" | "cursor_expired" | "stale_version" | "unavailable" | "identity_mismatch" | "forbidden_port"
  | "conflict" | "paused" | "budget_exceeded";
export type IpcResult<T> = Readonly<{ ok: true; value: T } | { ok: false; code: ErrorCode }>;

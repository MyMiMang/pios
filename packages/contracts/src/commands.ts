export type * from "./remote.ts";
export type * from "./head-decisions.ts";
import type { ChatLane } from "./coordination.ts";
import type {
  ApprovalId, ArtifactId, Department, DepartmentId, MessageId, MissionId, ModelPick, ModelRef,
  RoleId, RoleProfile, RunId, SegmentId, TaskId, UtcMillis,
} from "./organization.ts";
import type { ApprovalKind, ArtifactSummary, Criterion, RunTarget } from "./work.ts";
import type { Cursor } from "./views.ts";
import type { ImportedFileRef } from "./tools-admin.ts";

export type CompanySetup = Readonly<{ executive: RoleProfile; allowedModels: readonly ModelRef[] }>;
export type MessageInput = Readonly<{
  clientId: string; content: string; segmentId?: SegmentId; ephemeral?: boolean; replyToId?: MessageId;
  targetMissionId?: MissionId; targetRoleId?: RoleId; chatLane?: ChatLane; expectedEpoch?: number; expectedProfileRev?: number;
  attachments?: readonly ArtifactId[]; importedFiles?: readonly ImportedFileRef[];
}>;
export type TaskInput = Readonly<{
  title: string; qaVerification?: true; instructions: string; criteriaIds: readonly string[];
  /** If supplied this must be the exact inherited list; omitting it always inherits the full list. */
  hardConstraints?: readonly string[];
}>;
export type DepartmentAssignment = Readonly<{
  department: Readonly<{ reuse: DepartmentId }> |
    Readonly<{ name: string; charter: string; kind: Department["kind"]; head: RoleProfile }>;
  task: TaskInput;
}>;
export type MissionInput = Readonly<{
  title: string; goal: string; hardConstraints: readonly string[]; acceptance: readonly Criterion[];
  assignments?: readonly DepartmentAssignment[];
}>;
export type StaffingAssignment = Readonly<{ task: TaskInput } & (
  | { hire: RoleProfile; roleId?: never }
  | { roleId: RoleId; hire?: never }
)>;
export type RunInput = Readonly<
  | Extract<RunTarget, { kind: "chat" }>
  | (Exclude<RunTarget, { kind: "chat" }> & { expectedEpoch: number; expectedRev: number })
>;
export type ApprovalAction = Readonly<{ summary: string; parameters: Readonly<Record<string, string>> }>;
export type ApprovalRequest = Readonly<{
  runId: RunId; kind: ApprovalKind; action: ApprovalAction; expiresAt: UtcMillis;
}>;
export type ApprovalResponse = Readonly<{
  id: ApprovalId; expectedEpoch: number; targetRev: number; actionDigest: string;
} & (
  | { decision: "approve" | "reject"; note?: string }
  | { decision: "answer"; answer: string }
)>;
export type ArtifactInput = Readonly<{
  title: string; kind: ArtifactSummary["kind"]; mediaType: string; content: string | Uint8Array;
}>;
export type VerifyInput = Readonly<
  | { level: "checked" }
  | { level: "peer_reviewed"; reviewerRunId: RunId; note: string }
  | { level: "owner_accepted"; note: string }
>;

/** Host commands. Never accept a caller-supplied authority or filesystem path from the console. */
export type CompanyCommand = Readonly<
  | { kind: "console.snapshot" }
  | { kind: "events.after"; cursor: Cursor; limit?: number; waitMs?: number }
  | { kind: "company.initialize"; setup: CompanySetup }
  | { kind: "message.submit"; message: MessageInput }
  | { kind: "executive.configure"; expectedRev: number; selection: ModelPick }
  | { kind: "company.models"; models: readonly ModelRef[]; expectedRulesEpoch: number }
  | { kind: "segment.turn" }
  | { kind: "department.view" }
  | { kind: "mission.tree"; missionId: MissionId }
  | { kind: "mission.restore"; missionId: MissionId; expectedEpoch: number; note?: string }
  | { kind: "mission.pause" | "mission.resume" | "mission.cancel"; missionId: MissionId; expectedEpoch: number }
  | { kind: "decision.respond"; response: ApprovalResponse; trustScope?: "once" | "mission" }
  | { kind: "effects.confirm"; missionId: MissionId; runId: RunId; expectedEpoch: number; note: string }
  | { kind: "artifact.accept"; id: ArtifactId; note: string }
  | { kind: "artifact.export"; id: ArtifactId }
  | { kind: "artifact.list"; missionId?: MissionId }
>;

/** Inject the actual run id from the trusted execution session, never from a model argument. */
export type RoleCommand = Readonly<
  | { kind: "qa.record"; state: import("./continuity.ts").QaReceiptState; buildHash?: string; supersedeStale?: boolean;
      failureCauseKey?: string; evidence?: Readonly<Record<string, unknown>> }
  | { kind: "mission.open"; mission: MissionInput }
  | { kind: "department.assign"; assignment: DepartmentAssignment }
  | { kind: "staffing.assign"; assignments: readonly StaffingAssignment[] }
  | { kind: "role.configure"; roleId: RoleId; expectedRev: number; profile: RoleProfile }
  | { kind: "role.retire"; roleId: RoleId; expectedRev: number }
  | { kind: "department.archive"; departmentId: DepartmentId; expectedRev: number }
  | { kind: "task.depend"; prerequisite: TaskId; dependent: TaskId }
  | { kind: "task.review"; taskId: TaskId; expectedRev: number; decision: "pass" | "return"; note: string }
  | { kind: "approval.request"; approval: Readonly<{ kind: "question"; action: ApprovalAction }> }
  | { kind: "task.handoff"; summary: string; done: readonly string[]; tested: readonly string[]; remaining: readonly string[]; nextStep: string }
  | { kind: "task.report"; result: ArtifactId }
  | { kind: "department.view" | "mission.view" | "task.view" }
  | { kind: "mission.origin_read"; target?: "source" | "supplement"; supplementCursor?: number; offsetChars?: number; maxChars?: number }
  | { kind: "skill.read"; name: string; path?: string }
  | { kind: "artifact.submit"; artifact: ArtifactInput }
  | { kind: "artifact.revise"; parentId: ArtifactId; artifact: ArtifactInput }
  | { kind: "artifact.review"; id: ArtifactId; note: string }
  | { kind: "mission.complete"; result: ArtifactId }
>;

/** Local scheduler / gateway only. This union is not part of the console or model tool surface. */
export type ExecutionCommand = Readonly<
  | { kind: "run.queue" | "run.start"; target: RunInput }
  | { kind: "run.dispatch"; runId: RunId }
  | { kind: "run.checkpoint"; runId: RunId; values: Readonly<Record<string, string>> }
  | { kind: "run.fail"; runId: RunId; cause: string }
  | { kind: "run.finish"; runId: RunId; result?: ArtifactId }
  | { kind: "run.drained"; runId: RunId; unknownEffects: readonly string[] }
  | { kind: "approval.consume"; runId: RunId; id: ApprovalId; purpose: Exclude<ApprovalKind, "question">; action: ApprovalAction }
  | { kind: "artifact.check"; id: ArtifactId }
>;

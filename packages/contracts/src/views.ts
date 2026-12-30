import type { ArtifactId, Company, CompanyId, DepartmentView, Id, MissionId, RoleId, RoleView, RunId, TaskId, UtcMillis } from "./organization.ts";
import type { ApprovalCard, ArtifactSummary, Dependency, InboxMessage, Mission, Run, Task } from "./work.ts";
import type { IncidentRecord, RunHeartbeatRecord } from "./incidents.ts";

export type Cursor = number;
export type CompanyEventEnvelope = Readonly<{
  seq: Cursor; eventId: Id<"event">; companyId: CompanyId; missionId: MissionId | null;
  entityType: "company" | "role" | "department" | "message" | "mission" | "task" | "run" | "approval" | "artifact" | "memory" | "proposal" | "incident";
  entityId: string; entityRev: number; kind: string; safeSummary: string;
  payload: Readonly<Record<string, string | number | boolean | null | readonly TaskId[]>>; createdAt: UtcMillis;
}>;
export type EventEnvelope = CompanyEventEnvelope;
export type EventPage = Readonly<{
  events: readonly CompanyEventEnvelope[]; nextCursor: Cursor; hasMore: boolean; watermark: Cursor;
}>;
export type MissionQueueEntry = Readonly<{
  position: number;
  waitingOnMissionId: MissionId;
  waitingOnTitle: string;
  repoRoot: string;
  queuedAt: UtcMillis;
}>;
export type ConsoleSnapshot = Readonly<{
  pendingHeadDecisions?: readonly import("./head-decisions.ts").HeadDecisionRecord[];
  snapshotSeq: Cursor; cursor: Cursor; company: Company; executive: RoleView;
  departments: readonly DepartmentView[]; missions: readonly Mission[]; tasks: readonly Task[];
  completedMissions?: readonly Mission[];
  replies: readonly import("./runtime.ts").RunOutput[];
  readonly inTurnReceipts?: readonly import("./runtime.ts").InTurnMessageReceipt[];
  supplementReceipts?: readonly import("./runtime.ts").MissionSupplementReceipt[];
  messages: readonly InboxMessage[]; running: readonly Run[]; waiting: readonly ApprovalCard[];
  recent: readonly ArtifactSummary[];
  readonly roleVersionOwners?: Readonly<Record<string, RoleId>>;
  readonly missionQueue?: Readonly<Record<string, MissionQueueEntry>>;
}>;
export type MissionTree = Readonly<{
  ownerDecisions?: readonly import("./head-decisions.ts").HeadDecisionRecord[];
  pendingHeadDecisions?: readonly import("./head-decisions.ts").HeadDecisionRecord[];
  outputs: readonly import("./runtime.ts").RunOutput[];
  supplements?: Readonly<{
    latestCursor: Cursor;
    consumedByTarget: Readonly<Record<string, Cursor>>;
  }>;
  root: Mission; tasks: readonly Task[]; dependencies: readonly Dependency[]; runs: readonly Run[];
  approvals: readonly ApprovalCard[]; artifacts: readonly ArtifactSummary[]; cursor: Cursor;
  incidents: readonly IncidentRecord[]; heartbeats: readonly RunHeartbeatRecord[];
  unresolvedEffects: readonly Readonly<{ runId: RunId; effects: readonly string[] }>[];
  reviews: readonly Readonly<{
    taskId: TaskId; targetRev: number; reviewer: RunId; decision: "pass" | "return";
    note: string; artifactId: ArtifactId | null; createdAt: UtcMillis;
  }>[];
}>;

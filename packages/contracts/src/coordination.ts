import type { MessageInput, MissionInput } from "./commands.ts";
import type { IncidentId } from "./incidents.ts";
import type { DepartmentId, MessageId, MissionId, ModelPick, RoleId, RoleView, SegmentId, TaskId, UtcMillis } from "./organization.ts";
import type { ImportedFileRef } from "./tools-admin.ts";
import type { InboxMessage, Mission, Run, Task } from "./work.ts";
import type { MessageResult, ToolTraceFrame } from "./runtime.ts";

export type ChatLane = "front" | "brain";
export type ChatRouteSlot = ChatLane | "voiceFast" | "voiceSlow";
export type ChatTarget = Readonly<{ kind: ChatLane } | { kind: "role"; roleId: RoleId }>;
export type ChatTargetView = ChatTarget & Readonly<{
  title: string; departmentId: DepartmentId | null; profileRev: number;
}>;
export type ChatRouteSettings = Readonly<{ rev: number; front: ModelPick | null; brain: ModelPick | null;
  voiceFast?: ModelPick | null; voiceSlow?: ModelPick | null;
}>;
export type ChatRoutesView = ChatRouteSettings & Readonly<{ effective: Record<ChatLane, ModelPick> &
  Readonly<{ voiceFast?: ModelPick | null; voiceSlow?: ModelPick | null }>; }>;
export type WorkRoute = Readonly<{ kind: "standing"; departmentId: DepartmentId; mission: MissionInput } |
  { kind: "new_domain" | "cross_department" | "staffing" }>;
export type WorkRouted = Readonly<{ route: "standing" | "brain"; message: InboxMessage; mission: Mission | null }>;
export type StandingMessage = Pick<MessageInput, "clientId" | "content" | "segmentId" | "attachments" | "importedFiles">;
export type TeamDispatchInput = Pick<MissionInput, "title" | "goal" | "hardConstraints" | "acceptance"> & Readonly<{
  subtasks: readonly Readonly<{
    key: string; roleId: RoleId; title: string; instructions: string; criteriaIds: readonly string[];
    dependsOn?: readonly string[]; toolCaps?: readonly string[];
  }>[];
}>;

export type AsyncTaskInput = Readonly<{ kind: "file"; file: ImportedFileRef; query?: string; title?: string } |
  { kind: "web"; url: string; title?: string } |
  { kind: "workspace_search"; query: string; path?: string; title?: string }>;
export type WorkSummary = Readonly<{ title: string; preview: string; status: "completed" | "failed" | "cancelled";
  checks?: readonly Readonly<{ id: string; requirement: string; passed: boolean }>[] }>;
export type AsyncTaskView = Readonly<{
  id: string; segmentId: SegmentId; messageId: MessageId | null; kind: AsyncTaskInput["kind"];
  phase: "queued" | "reading" | "summarizing" | "cancelling" | "completed" | "failed" | "cancelled";
  createdAt: number; elapsedMs: number; summary: WorkSummary | null; title?: string;
}>;
export type DepartmentProgress = Readonly<{
  runId: Run["id"]; missionId: NonNullable<Run["missionId"]>; taskId: TaskId;
  segmentId: SegmentId; messageId: MessageId; title: string; phase: string;
  startedAt: number; elapsedMs: number; summary: WorkSummary | null;
  missionState?: Mission["controlState"]; active?: boolean;
}>;
export type WorkProgress = Readonly<{ kind: "async"; task: AsyncTaskView } |
  { kind: "department"; task: DepartmentProgress }>;
export type WorkFrame = Readonly<{ seq: number; kind: "work.progress"; work: WorkProgress;
  runId: Run["id"] | null; missionId: Run["missionId"]; messageId: MessageId | null;
  segmentId: SegmentId; attempt: number; text: "" }>;

export type Diagnosis = Readonly<{
  id: string; createdAt: number; runId: Run["id"]; roleId: RoleId; category: "operation" | "experience" | "design";
  signal: "failure" | "blocker" | "friction"; summary: string;
  proposal: Readonly<{ title: string; suggestion: string; status: "pending" | "reviewed" | "dismissed" }> | null;
}>;
export type WorktreeSummary = Readonly<{
  taskId: TaskId; missionId: MissionId; missionTitle: string; taskTitle: string; departmentName: string | null;
  branch: string; baseCommit: string; repoRoot: string; merged: boolean; mergeCommit: string | null;
  rollbackRef: string | null; hasWorktree: boolean;
}>;
export type WorktreeDiffView = Readonly<{
  taskId: TaskId; missionId: MissionId; branch: string; baseCommit: string; branchHead: string;
  changedFiles: readonly string[]; diffStat: string; diff: string; truncated: boolean;
  merged: boolean; mergeCommit: string | null; rollbackRef: string | null;
}>;
export type WorktreeMergeView = Readonly<{
  taskId: TaskId; merged: boolean; alreadyMerged?: boolean; noChanges?: boolean; mergeCommit?: string;
  rollbackRef: string | null; changedFiles?: readonly string[]; conflicts: readonly string[];
  reason?: string; recoveryRef?: string;
}>;
export type WorktreeRollbackView = Readonly<{ taskId: TaskId; rolledBackTo: string; rollbackRef: string }>;

export type CoordinationCommand =
  | { kind: "chat.routes.get" }
  | { kind: "chat.routes.set"; expectedRev: number; routes: Pick<ChatRouteSettings, "front" | "brain" | "voiceFast" | "voiceSlow"> }
  | { kind: "chat.targets" }
  | { kind: "chat.send"; target: ChatTarget; message: Omit<MessageInput, "targetRoleId" | "chatLane"> }
  | { kind: "chat.history"; target: { kind: "front" } | { kind: "brain" }; segmentId: SegmentId; limit?: number; before?: MessageId }
  | { kind: "chat.history"; target: { kind: "role"; roleId: RoleId }; segmentId?: SegmentId; limit?: number; before?: MessageId }
  | ({ kind: "tool.traces" } & ToolTraceQuery)
  | { kind: "work.route"; route: WorkRoute; message: StandingMessage }
  | { kind: "work.progress"; segmentId: SegmentId }
  | { kind: "async_task.create"; segmentId: SegmentId; input: AsyncTaskInput }
  | { kind: "async_task.list"; segmentId: SegmentId }
  | { kind: "async_task.cancel"; id: string }
  | { kind: "diagnosis.list"; limit?: number }
  | { kind: "diagnosis.review"; id: string; status: "reviewed" | "dismissed" }
  | { kind: "task.owner.retry"; taskId: TaskId; incidentId?: IncidentId; selection?: ModelPick; note?: string }
  | { kind: "incident.owner.resolve"; incidentId: IncidentId; note?: string }
  | Readonly<{ kind: "worktree.list"; missionId?: MissionId }>
  | Readonly<{ kind: "worktree.diff"; taskId: TaskId; maxDiffBytes?: number }>
  | Readonly<{ kind: "worktree.merge"; taskId: TaskId }>
  | Readonly<{ kind: "worktree.rollback"; taskId: TaskId }>;
export type ToolTraceQuery = Readonly<{ roleId?: RoleId; messageId?: MessageId; missionId?: Mission["id"]; limit?: number }>;
export type ToolTraceRecord = ToolTraceFrame & Readonly<{ startedAt: number }>;
export type CoordinationReplies = {
  "tool.traces": readonly ToolTraceRecord[];
  "chat.routes.get": ChatRoutesView; "chat.routes.set": ChatRoutesView; "chat.targets": readonly ChatTargetView[];
  "chat.send": InboxMessage; "chat.history": readonly Readonly<{ message: InboxMessage; result: MessageResult }>[];
  "work.route": WorkRouted; "work.progress": readonly WorkProgress[];
  "async_task.create": AsyncTaskView; "async_task.list": readonly AsyncTaskView[]; "async_task.cancel": AsyncTaskView;
  "diagnosis.list": readonly Diagnosis[]; "diagnosis.review": Diagnosis;
  "task.owner.retry": Readonly<{ task: Task; role: RoleView | null }>;
  "incident.owner.resolve": Readonly<{ id: IncidentId; state: "resolved"; resolutionNote: string; resolvedAt: UtcMillis }>;
  "worktree.list": readonly WorktreeSummary[]; "worktree.diff": WorktreeDiffView;
  "worktree.merge": WorktreeMergeView; "worktree.rollback": WorktreeRollbackView;
};

import type {
  AsyncTaskView, BusinessCommand, BusinessReply, ChatLane, ChatRouteSettings, ChatRouteSlot, ChatRoutesView,
  ChatTarget, Diagnosis, InboxMessage, IncidentId, MessageId, MessageResult, MissionId, ModelPick,
  RoleId, RoleView, SegmentId, Task, TaskId, ToolTraceQuery, ToolTraceRecord, UtcMillis,
  WorkProgress, WorktreeDiffView, WorktreeMergeView, WorktreeRollbackView, WorktreeSummary,
} from "@pios/contracts";
import type { CommandErrorContext } from "./ipc-errors.ts";

export { createDemoCoordination } from "./coordination-demo.ts";

export interface ChatHistoryEntry {
  readonly message: InboxMessage;
  readonly result: MessageResult;
}

export interface CoordinationTransport {
  getChatRoutes(): Promise<ChatRoutesView>;
  setChatRoutes(
    expectedRev: number,
    routes: Pick<ChatRouteSettings, ChatRouteSlot>,
  ): Promise<ChatRoutesView>;
  getChatHistory(
    target: Readonly<{ readonly kind: ChatLane }>,
    opts: { readonly segmentId: SegmentId; readonly limit?: number; readonly before?: MessageId },
  ): Promise<readonly ChatHistoryEntry[]>;
  getChatHistory(
    target: Readonly<{ readonly kind: "role"; readonly roleId: RoleId }>,
    opts?: { readonly segmentId?: SegmentId; readonly limit?: number; readonly before?: MessageId },
  ): Promise<readonly ChatHistoryEntry[]>;
  listToolTraces(query?: ToolTraceQuery): Promise<readonly ToolTraceRecord[]>;
  listWorkProgress(segmentId: SegmentId): Promise<readonly WorkProgress[]>;
  cancelAsyncTask(id: string): Promise<AsyncTaskView>;
  listDiagnoses(limit?: number): Promise<readonly Diagnosis[]>;
  reviewDiagnosis(id: string, status: "reviewed" | "dismissed"): Promise<Diagnosis>;
  ownerRetryTask(
    taskId: TaskId,
    opts?: { readonly incidentId?: IncidentId; readonly selection?: ModelPick; readonly note?: string },
  ): Promise<Readonly<{ task: Task; role: RoleView | null }>>;
  ownerResolveIncident(
    incidentId: IncidentId,
    note?: string,
  ): Promise<Readonly<{ id: IncidentId; state: "resolved"; resolutionNote: string; resolvedAt: UtcMillis }>>;
  listWorktrees(missionId?: MissionId): Promise<readonly WorktreeSummary[]>;
  diffWorktree(taskId: TaskId, maxDiffBytes?: number): Promise<WorktreeDiffView>;
  mergeWorktree(taskId: TaskId): Promise<WorktreeMergeView>;
  rollbackWorktree(taskId: TaskId): Promise<WorktreeRollbackView>;
}

type CallBusinessFn = <C extends BusinessCommand>(
  command: C,
  context?: CommandErrorContext,
) => Promise<BusinessReply<C>>;

export function createHostCoordination(callBusiness: CallBusinessFn): CoordinationTransport {
  return {
    getChatRoutes: () => callBusiness({ kind: "chat.routes.get" }),
    setChatRoutes: (expectedRev, routes) =>
      callBusiness({ kind: "chat.routes.set", expectedRev, routes }),
    getChatHistory(
      target: ChatTarget,
      opts?: { readonly segmentId?: SegmentId; readonly limit?: number; readonly before?: MessageId },
    ) {
      if (target.kind === "role") {
        return callBusiness({
          kind: "chat.history",
          target,
          ...(opts?.segmentId ? { segmentId: opts.segmentId } : {}),
          ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
          ...(opts?.before ? { before: opts.before } : {}),
        });
      }
      if (!opts?.segmentId) return Promise.resolve([]);
      return callBusiness({
        kind: "chat.history",
        target,
        segmentId: opts.segmentId,
        ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
        ...(opts.before ? { before: opts.before } : {}),
      });
    },
    listToolTraces: query =>
      callBusiness({
        kind: "tool.traces",
        ...(query?.roleId ? { roleId: query.roleId } : {}),
        ...(query?.messageId ? { messageId: query.messageId } : {}),
        ...(query?.missionId ? { missionId: query.missionId } : {}),
        ...(query?.limit !== undefined ? { limit: query.limit } : {}),
      }),
    listWorkProgress: segmentId => callBusiness({ kind: "work.progress", segmentId }),
    cancelAsyncTask: id => callBusiness({ kind: "async_task.cancel", id }),
    listDiagnoses: limit =>
      callBusiness({
        kind: "diagnosis.list",
        ...(limit !== undefined ? { limit } : {}),
      }),
    reviewDiagnosis: (id, status) => callBusiness({ kind: "diagnosis.review", id, status }),
    ownerRetryTask: (taskId, opts) =>
      callBusiness({
        kind: "task.owner.retry",
        taskId,
        ...(opts?.incidentId !== undefined ? { incidentId: opts.incidentId } : {}),
        ...(opts?.selection ? { selection: opts.selection } : {}),
        ...(opts?.note?.trim() ? { note: opts.note.trim() } : {}),
      }, "owner_retry"),
    ownerResolveIncident: (incidentId, note) =>
      callBusiness({
        kind: "incident.owner.resolve",
        incidentId,
        ...(note?.trim() ? { note: note.trim() } : {}),
      }, "owner_resolve"),
    listWorktrees: missionId =>
      callBusiness({
        kind: "worktree.list",
        ...(missionId ? { missionId } : {}),
      }),
    diffWorktree: (taskId, maxDiffBytes) =>
      callBusiness({
        kind: "worktree.diff",
        taskId,
        ...(maxDiffBytes !== undefined ? { maxDiffBytes } : {}),
      }),
    mergeWorktree: taskId => callBusiness({ kind: "worktree.merge", taskId }),
    rollbackWorktree: taskId => callBusiness({ kind: "worktree.rollback", taskId }),
  };
}

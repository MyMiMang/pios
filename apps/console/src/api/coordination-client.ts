import type {
  AsyncTaskInput, AsyncTaskView, BusinessCommand, BusinessReply, ChatRouteSettings, ChatRoutesView,
  ChatTarget, ChatTargetView, Diagnosis, InboxMessage, MessageId, MessageInput, MessageResult,
  SegmentId, WorkProgress, WorkRoute, WorkRouted,
} from "@pios/contracts";
import type { ConsoleProjection } from "./types.ts";

export interface CoordinationTransport {
  getChatRoutes(): Promise<ChatRoutesView>;
  setChatRoutes(expectedRev: number, routes: Pick<ChatRouteSettings, "front" | "brain">): Promise<ChatRoutesView>;
  listChatTargets(): Promise<readonly ChatTargetView[]>;
  sendChat(
    target: ChatTarget,
    message: Omit<MessageInput, "targetRoleId" | "chatLane">,
  ): Promise<{ readonly receipt: InboxMessage; readonly projection: ConsoleProjection }>;
  getChatHistory(
    target: ChatTarget,
    segmentId: SegmentId,
    limit?: number,
    before?: MessageId,
  ): Promise<readonly Readonly<{ message: InboxMessage; result: MessageResult }>[]>;
  routeWork(
    route: WorkRoute,
    message: Pick<MessageInput, "clientId" | "content" | "segmentId">,
  ): Promise<{ readonly routed: WorkRouted; readonly projection: ConsoleProjection }>;
  getWorkProgress(segmentId: SegmentId): Promise<readonly WorkProgress[]>;
  createAsyncTask(segmentId: SegmentId, input: AsyncTaskInput): Promise<AsyncTaskView>;
  listAsyncTasks(segmentId: SegmentId): Promise<readonly AsyncTaskView[]>;
  cancelAsyncTask(id: string): Promise<AsyncTaskView>;
  listDiagnoses(limit?: number): Promise<readonly Diagnosis[]>;
  reviewDiagnosis(id: string, status: "reviewed" | "dismissed"): Promise<Diagnosis>;
}

type CallBusiness = <C extends BusinessCommand>(command: C) => Promise<BusinessReply<C>>;

export function createHostCoordination(deps: {
  readonly callBusiness: CallBusiness;
  readonly syncAll: () => Promise<ConsoleProjection>;
}): CoordinationTransport {
  const { callBusiness, syncAll } = deps;
  return {
    getChatRoutes: () => callBusiness({ kind: "chat.routes.get" }),
    setChatRoutes: (expectedRev, routes) => callBusiness({ kind: "chat.routes.set", expectedRev, routes }),
    listChatTargets: () => callBusiness({ kind: "chat.targets" }),
    async sendChat(target, message) {
      const receipt = await callBusiness({ kind: "chat.send", target, message });
      return { receipt, projection: await syncAll() };
    },
    getChatHistory: (target, segmentId, limit, before) => callBusiness({
      kind: "chat.history",
      target,
      segmentId,
      ...(limit !== undefined ? { limit } : {}),
      ...(before !== undefined ? { before } : {}),
    }),
    async routeWork(route, message) {
      const routed = await callBusiness({ kind: "work.route", route, message });
      return { routed, projection: await syncAll() };
    },
    getWorkProgress: segmentId => callBusiness({ kind: "work.progress", segmentId }),
    createAsyncTask: (segmentId, input) => callBusiness({ kind: "async_task.create", segmentId, input }),
    listAsyncTasks: segmentId => callBusiness({ kind: "async_task.list", segmentId }),
    cancelAsyncTask: id => callBusiness({ kind: "async_task.cancel", id }),
    listDiagnoses: limit => callBusiness({ kind: "diagnosis.list", ...(limit !== undefined ? { limit } : {}) }),
    reviewDiagnosis: (id, status) => callBusiness({ kind: "diagnosis.review", id, status }),
  };
}

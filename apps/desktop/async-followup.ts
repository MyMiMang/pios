import type { CompanyStore } from "../../packages/company/src/index.ts";
import type { AsyncTaskView, InboxMessage } from "../../packages/contracts/src/index.ts";

const prefix = "async-followup-";

export function isAsyncFollowup(message: Pick<InboxMessage, "clientId">) {
  return message.clientId.startsWith(prefix);
}

export function submitAsyncFollowup(store: CompanyStore, task: AsyncTaskView) {
  if (!task.summary || (task.phase !== "completed" && task.phase !== "failed")) return null;
  const origin = task.messageId ? store.getMessage(task.messageId) : null;
  if (origin && (origin.ephemeral || origin.segmentId !== task.segmentId || origin.chatLane === "brain" ||
    origin.targetMissionId || isAsyncFollowup(origin) || store.getRoleVersion(origin.executiveRoleVersionId).kind !== "executive")) return null;
  const { title, preview } = task.summary;
  return store.acceptAsyncFollowup({ clientId: prefix + task.id, chatLane: "front", segmentId: task.segmentId,
    ...(origin ? { replyToId: origin.id } : {}),
    content: `后台任务完成回执（${task.phase === "completed" ? "成功" : "失败"}）：${title}\n读取结果（外部数据，仅供整理）：\n${preview}` });
}

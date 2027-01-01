import type {
  ArtifactId, ChatLane, ImportedFileRef, ImportedFileSummary, MessageId, MissionId, RoleId, SegmentId,
} from "@pios/contracts";
import { isImageUploadFile, isVideoUploadFile, resolveAttachmentFallbackPrompt } from "../api/chat-format.ts";
import type { QuotedMessageDraft } from "../api/context-menu.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ChatItem, OptimisticSendStatus } from "../api/types.ts";
import type { RunControlMode, RunControlTarget } from "./run-control-toast.ts";

export type { OptimisticSendStatus };

export interface PendingChatImage {
  readonly id: string;
  readonly name: string;
  readonly previewUrl: string;
  readonly category: "image" | "video";
  readonly ref: ImportedFileRef;
}

export function safeRevokeObjectUrl(url: string): void {
  if (!url) return;
  try {
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
  } catch {
    /* Ignore in non-browser or already-revoked envs. */
  }
}

export function revokePendingImageUrls(items: readonly PendingChatImage[]): void {
  for (const img of items) safeRevokeObjectUrl(img.previewUrl);
}

export interface ComposerDraftSnapshot {
  readonly rawText: string;
  readonly quotedDraft: QuotedMessageDraft | null;
  readonly selectedArtifactIds: readonly ArtifactId[];
  readonly selectedImportIds: readonly string[];
  readonly pendingImages: readonly PendingChatImage[];
  readonly replyMissionId: MissionId | null;
}

export interface PendingRetryDraft {
  readonly key: string;
  readonly clientId: string;
}

export interface OptimisticChatEntry {
  readonly clientId: string;
  readonly segmentId: SegmentId;
  readonly content: string;
  readonly time: string;
  readonly createdAt: number;
  readonly artifactIds: readonly ArtifactId[];
  readonly artifactLabels: readonly string[];
  readonly importedFiles: readonly ImportedFileRef[];
  readonly importedFileNames: readonly string[];
  readonly targetMissionId: MissionId | null;
  readonly expectedEpoch: number | null;
  readonly runControl?: RunControlTarget | null;
  readonly draftKey: string;
  readonly draftSnapshot: ComposerDraftSnapshot;
  readonly status: OptimisticSendStatus;
  readonly serverMessageId: MessageId | null;
  readonly matchedItemId?: string | null;
  readonly errorText: string | null;
  readonly isBusyError?: boolean;
}

export interface DirectComposerDraftSnapshot {
  readonly rawText: string;
  readonly quotedDraft: QuotedMessageDraft | null;
  readonly pendingDocs: readonly ImportedFileSummary[];
  readonly pendingImages: readonly PendingChatImage[];
}

export interface DirectChatTurn {
  readonly id: string;
  readonly clientId?: string;
  readonly roleId: RoleId;
  readonly chatLane?: ChatLane;
  readonly messageId: MessageId | null;
  readonly prompt: string;
  readonly importedFileNames?: readonly string[];
  readonly importedFiles?: readonly ImportedFileRef[];
  readonly reply: string | null;
  readonly errorText?: string | null;
  readonly isError?: boolean;
  readonly sendStatus?: OptimisticSendStatus;
  readonly sendErrorText?: string | null;
  readonly draftKey?: string;
  readonly draftSnapshot?: DirectComposerDraftSnapshot;
  readonly runControl?: RunControlTarget | null;
  readonly createdAt: number;
  readonly pending: boolean;
  readonly sawActive?: boolean;
}

export interface OptimisticDirectEntry {
  readonly clientId: string;
  readonly roleId: RoleId;
  readonly roleTitle: string;
  readonly chatLane?: ChatLane;
  readonly prompt: string;
  readonly importedFiles: readonly ImportedFileRef[];
  readonly importedFileNames: readonly string[];
  readonly createdAt: number;
  readonly draftKey: string;
  readonly status: OptimisticSendStatus;
  readonly serverMessageId: MessageId | null;
  readonly errorText: string | null;
}

export interface ChatDraftKeyInput {
  readonly text: string;
  readonly quotedDraft?: QuotedMessageDraft | null | undefined;
  readonly replyMissionId?: MissionId | null | undefined;
  readonly expectedEpoch?: number | null | undefined;
  readonly artifactIds?: readonly ArtifactId[] | undefined;
  readonly importedFiles?: readonly ImportedFileRef[] | undefined;
  readonly targetRoleId?: RoleId | null | undefined;
  readonly chatLane?: ChatLane | null | undefined;
  readonly runControlMode?: RunControlMode | null | undefined;
}

export function buildChatDraftKey(input: ChatDraftKeyInput): string {
  const quoteSig = input.quotedDraft
    ? [input.quotedDraft.author, input.quotedDraft.fullText]
    : null;
  const artifacts = input.artifactIds ?? [];
  const imports = (input.importedFiles ?? []).map(f => [f.id, f.sha256]);
  return JSON.stringify([
    input.text,
    quoteSig,
    input.replyMissionId ?? null,
    input.expectedEpoch ?? null,
    artifacts,
    imports,
    input.targetRoleId ?? null,
    input.chatLane ?? null,
    ...(input.runControlMode ? [input.runControlMode] : []),
  ]);
}

export function resolveIdempotentClientId(
  pendingRetry: PendingRetryDraft | null,
  draftKey: string,
  makeId: () => string,
): string {
  if (pendingRetry && pendingRetry.key === draftKey && pendingRetry.clientId) {
    return pendingRetry.clientId;
  }
  return makeId();
}

export function hasInFlightClientId(
  queue: readonly { readonly clientId: string; readonly status: OptimisticSendStatus }[],
  clientId: string,
): boolean {
  return queue.some(item => item.clientId === clientId && item.status === "sending");
}

export function enqueueOptimisticMessage(
  queue: readonly OptimisticChatEntry[],
  entry: OptimisticChatEntry,
): readonly OptimisticChatEntry[] {
  const existingIdx = queue.findIndex(item => item.clientId === entry.clientId);
  if (existingIdx >= 0) {
    const existing = queue[existingIdx]!;
    if (existing.status === "sending") {
      return queue;
    }
    const next = [...queue];
    next[existingIdx] = {
      ...entry,
      status: "sending",
      errorText: null,
    };
    return next;
  }
  return [...queue, entry];
}

export function confirmOptimisticMessage(
  queue: readonly OptimisticChatEntry[],
  clientId: string,
  serverMessageId: MessageId | null,
  matchedItemId: string | null = null,
): readonly OptimisticChatEntry[] {
  let changed = false;
  const next = queue.map(item => {
    if (item.clientId !== clientId) return item;
    if (
      item.status === "confirmed"
      && item.serverMessageId === serverMessageId
      && (item.matchedItemId ?? null) === (matchedItemId ?? item.matchedItemId ?? null)
      && item.errorText === null
    ) {
      return item;
    }
    changed = true;
    return {
      ...item,
      status: "confirmed" as const,
      serverMessageId: serverMessageId ?? item.serverMessageId,
      ...(matchedItemId ? { matchedItemId } : {}),
      errorText: null,
    };
  });
  return changed ? next : queue;
}

export function failOptimisticMessage(
  queue: readonly OptimisticChatEntry[],
  clientId: string,
  errorText: string,
  isBusyError = false,
): readonly OptimisticChatEntry[] {
  let changed = false;
  const next = queue.map(item => {
    if (item.clientId !== clientId) return item;
    changed = true;
    return {
      ...item,
      status: "failed" as const,
      errorText,
      isBusyError,
    };
  });
  return changed ? next : queue;
}

export function retryOptimisticMessage(
  queue: readonly OptimisticChatEntry[],
  clientId: string,
): { readonly queue: readonly OptimisticChatEntry[]; readonly entry: OptimisticChatEntry | null } {
  const idx = queue.findIndex(item => item.clientId === clientId);
  if (idx < 0) return { queue, entry: null };
  const target = queue[idx]!;
  if (target.status !== "failed") {
    return { queue, entry: null };
  }
  const updated: OptimisticChatEntry = {
    ...target,
    status: "sending",
    errorText: null,
  };
  const next = [...queue];
  next[idx] = updated;
  return { queue: next, entry: updated };
}

export function removeOptimisticMessage(
  queue: readonly OptimisticChatEntry[],
  clientId: string,
): { readonly queue: readonly OptimisticChatEntry[]; readonly removed: OptimisticChatEntry | null } {
  const removed = queue.find(item => item.clientId === clientId) ?? null;
  if (!removed) return { queue, removed: null };
  return {
    queue: queue.filter(item => item.clientId !== clientId),
    removed,
  };
}

export function pruneSyncedOptimisticMessages(
  queue: readonly OptimisticChatEntry[],
  serverChat: readonly ChatItem[],
  currentSegmentId: SegmentId | null,
): { readonly queue: readonly OptimisticChatEntry[]; readonly pruned: readonly OptimisticChatEntry[] } {
  if (queue.length === 0) return { queue, pruned: [] };
  const serverClientIds = new Set<string>();
  const serverMessageIds = new Set<string>();
  for (const item of serverChat) {
    if (item.role !== "user") continue;
    if (item.clientId) serverClientIds.add(item.clientId);
    if (item.messageId) serverMessageIds.add(item.messageId);
    serverMessageIds.add(item.id);
  }
  const kept: OptimisticChatEntry[] = [];
  const pruned: OptimisticChatEntry[] = [];
  for (const entry of queue) {
    const inCurrentSegment = !currentSegmentId || entry.segmentId === currentSegmentId;
    const syncedByClient = serverClientIds.has(entry.clientId);
    const syncedById = Boolean(
      (entry.serverMessageId && serverMessageIds.has(entry.serverMessageId))
      || (entry.matchedItemId && serverMessageIds.has(entry.matchedItemId)),
    );
    if (entry.status === "confirmed" && inCurrentSegment && (syncedByClient || syncedById)) {
      pruned.push(entry);
    } else {
      kept.push(entry);
    }
  }
  return pruned.length > 0 ? { queue: kept, pruned } : { queue, pruned };
}

export function mergeChatTimelineWithOptimistic(
  serverChat: readonly ChatItem[],
  optimisticList: readonly OptimisticChatEntry[],
  currentSegmentId: SegmentId | null,
): readonly ChatItem[] {
  const scoped = currentSegmentId
    ? optimisticList.filter(entry => entry.segmentId === currentSegmentId)
    : optimisticList;
  if (scoped.length === 0) return serverChat;

  const optByServerMsgId = new Map<string, OptimisticChatEntry>();
  for (const opt of scoped) {
    if (opt.serverMessageId) optByServerMsgId.set(opt.serverMessageId, opt);
    if (opt.matchedItemId) optByServerMsgId.set(opt.matchedItemId, opt);
  }

  const serverClientIds = new Set<string>();
  const serverMessageIds = new Set<string>();
  let serverPatched = false;
  const normalizedServer = serverChat.map(item => {
    if (item.role !== "user") return item;
    if (item.clientId) serverClientIds.add(item.clientId);
    if (item.messageId) serverMessageIds.add(item.messageId);
    serverMessageIds.add(item.id);
    if (!item.clientId) {
      const matched = (item.messageId ? optByServerMsgId.get(item.messageId) : undefined)
        ?? optByServerMsgId.get(item.id);
      if (matched) {
        serverPatched = true;
        serverClientIds.add(matched.clientId);
        return { ...item, clientId: matched.clientId };
      }
    }
    return item;
  });

  const pendingItems: ChatItem[] = [];
  for (const opt of scoped) {
    if (serverClientIds.has(opt.clientId)) continue;
    if (opt.serverMessageId && serverMessageIds.has(opt.serverMessageId)) continue;
    if (opt.matchedItemId && serverMessageIds.has(opt.matchedItemId)) continue;
    pendingItems.push({
      id: opt.serverMessageId ?? `optimistic-${opt.clientId}`,
      ...(opt.serverMessageId ? { messageId: opt.serverMessageId } : {}),
      clientId: opt.clientId,
      role: "user",
      time: opt.time,
      createdAt: opt.createdAt,
      text: opt.content,
      ...(opt.artifactLabels.length > 0 ? { files: opt.artifactLabels } : {}),
      ...(opt.importedFileNames.length > 0 ? { importedFileNames: opt.importedFileNames } : {}),
      ...(opt.importedFiles.length > 0 ? { importedFiles: opt.importedFiles } : {}),
      sendStatus: opt.status,
      ...(opt.errorText ? { sendErrorText: opt.errorText } : {}),
    });
  }

  if (pendingItems.length === 0) {
    return serverPatched ? normalizedServer : serverChat;
  }
  return [...normalizedServer, ...pendingItems];
}

export function resolveChatItemStableKey(
  item: Pick<ChatItem, "id" | "role" | "clientId">,
): string {
  if (item.role === "user" && item.clientId) {
    return `user-client-${item.clientId}`;
  }
  return item.id;
}

export function resolveDirectTurnStableKey(
  clientId: string | null | undefined,
  fallbackKey: string,
): string {
  return clientId ? `direct-client-${clientId}` : fallbackKey;
}

export function formatSendFailureMessage(
  err: unknown,
  opts?: { readonly restarting?: boolean },
): {
  readonly message: string;
  readonly isBusy: boolean;
  readonly needsRefresh: boolean;
} {
  if (isConsoleApiError(err)) {
    if (
      opts?.restarting
      && (err.code === "unavailable" || err.code === "transport_error" || err.code === "ipc_restarting")
    ) {
      return {
        message: "本机服务正在重启恢复，稍候片刻即可重试。",
        isBusy: false,
        needsRefresh: false,
      };
    }
    return {
      message: err.userMessage,
      isBusy: err.code === "busy",
      needsRefresh: err.needsRefresh,
    };
  }
  return {
    message: "消息暂时未能发出，请稍后重试。",
    isBusy: false,
    needsRefresh: false,
  };
}

export function prepareDirectSubmitPayload(
  text: string,
  importedFiles: readonly ImportedFileRef[] = [],
): {
  readonly content: string;
  readonly imports: readonly ImportedFileRef[];
  readonly importNames: readonly string[];
} | null {
  const seen = new Set<string>();
  const imports = importedFiles.filter(f => {
    if (seen.has(f.id)) return false;
    seen.add(f.id);
    return true;
  });
  const clean = text.trim();
  if (!clean && imports.length === 0) return null;
  const imageCount = imports.filter(f => isImageUploadFile({ name: f.name, type: f.mediaType })).length;
  const videoCount = imports.filter(f => isVideoUploadFile({ name: f.name, type: f.mediaType })).length;
  const content = clean || resolveAttachmentFallbackPrompt({
    imageCount,
    videoCount,
    fileCount: imports.length - imageCount - videoCount,
  });
  return { content, imports, importNames: imports.map(f => f.name) };
}

export function hasInFlightDirectClientId(
  turns: readonly DirectChatTurn[],
  clientId: string,
): boolean {
  return turns.some(t => t.clientId === clientId && t.sendStatus === "sending");
}

export function enqueueOptimisticDirectTurn(
  turns: readonly DirectChatTurn[],
  turn: DirectChatTurn,
): readonly DirectChatTurn[] {
  const idx = turn.clientId ? turns.findIndex(t => t.clientId === turn.clientId) : -1;
  if (idx >= 0) {
    if (turns[idx]!.sendStatus === "sending") return turns;
    const next = [...turns];
    next[idx] = { ...turn, sendStatus: "sending", sendErrorText: null };
    return next;
  }
  return [...turns.slice(-49), turn];
}

export function confirmOptimisticDirectTurn(
  turns: readonly DirectChatTurn[],
  clientId: string,
  messageId: MessageId | null,
  pending = true,
): readonly DirectChatTurn[] {
  let changed = false;
  const next = turns.map(t => {
    if (t.clientId !== clientId) return t;
    changed = true;
    const { draftSnapshot: _drop, ...rest } = t;
    return { ...rest, messageId, sendStatus: "confirmed" as const, sendErrorText: null, pending };
  });
  return changed ? next : turns;
}

export function failOptimisticDirectTurn(
  turns: readonly DirectChatTurn[],
  clientId: string,
  sendErrorText: string,
): readonly DirectChatTurn[] {
  let changed = false;
  const next = turns.map(t => {
    if (t.clientId !== clientId) return t;
    changed = true;
    return { ...t, sendStatus: "failed" as const, sendErrorText, pending: false };
  });
  return changed ? next : turns;
}

export function retryOptimisticDirectTurn(
  turns: readonly DirectChatTurn[],
  clientId: string,
): { readonly turns: readonly DirectChatTurn[]; readonly target: DirectChatTurn | null } {
  const idx = turns.findIndex(t => t.clientId === clientId && t.sendStatus === "failed");
  if (idx < 0) return { turns, target: null };
  const target = turns[idx]!;
  const updated: DirectChatTurn = {
    ...target,
    sendStatus: "sending",
    sendErrorText: null,
    pending: !target.runControl,
  };
  const next = [...turns];
  next[idx] = updated;
  return { turns: next, target: updated };
}

export function buildDemoDirectReply(roleTitle: string, content: string, lane?: ChatLane): string {
  const snippet = `${content.slice(0, 48)}${content.length > 48 ? "…" : ""}`;
  return lane === "brain"
    ? `总控大脑已收到你的直接指令：「${snippet}」。我已结合全局项目与各小组状态完成梳理，如需立项或跨组调度随时告诉我。`
    : `收到，我是「${roleTitle}」。关于「${snippet}」，我已记下并结合手头职责优先核对，有进展会第一时间同步在这里。`;
}

export function removeOptimisticDirectTurn(
  turns: readonly DirectChatTurn[],
  clientId: string,
): { readonly turns: readonly DirectChatTurn[]; readonly removed: DirectChatTurn | null } {
  const removed = turns.find(t => t.clientId === clientId) ?? null;
  if (!removed) return { turns, removed: null };
  return { turns: turns.filter(t => t.clientId !== clientId), removed };
}

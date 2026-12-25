import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { ArtifactId, ImportedFileRef, MessageId, MessageInput, MissionId } from "@pios/contracts";
import { resolveAttachmentFallbackPrompt } from "../api/chat-format.ts";
import { formatMessageClock } from "../api/context-menu.ts";
import { ConsoleApiError, isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";
import { makeClientId } from "./console-helpers.ts";
import {
  formatRunControlActionToast, type RunControlTarget, type RunTextControlExtra,
} from "./run-control-feedback.ts";
import {
  buildChatDraftKey, confirmOptimisticMessage, enqueueOptimisticMessage, failOptimisticMessage,
  formatSendFailureMessage, hasInFlightClientId, pruneSyncedOptimisticMessages, removeOptimisticMessage,
  resolveIdempotentClientId, retryOptimisticMessage, revokePendingImageUrls,
  type ComposerDraftSnapshot, type OptimisticChatEntry, type PendingRetryDraft,
} from "./optimistic-chat.ts";

export interface SubmitChatOptions {
  readonly draftSnapshot?: ComposerDraftSnapshot;
  readonly runControl?: RunControlTarget | null;
  readonly onAutoRestoreDraft?: (draft: ComposerDraftSnapshot) => boolean;
}

interface UseOptimisticChatParams {
  readonly transport: ConsoleTransport | null;
  readonly data: ConsoleProjection | null;
  readonly replyMissionId: MissionId | null;
  readonly setReplyMissionId: Dispatch<SetStateAction<MissionId | null>>;
  readonly setData: Dispatch<SetStateAction<ConsoleProjection | null>>;
  readonly syncSelectionDefaults: (proj: ConsoleProjection) => void;
  readonly showToast: (msg: string) => void;
  readonly onRefreshSegments?: () => Promise<unknown>;
}

function buildFallbackSnapshot(
  rawText: string,
  artifactIds: readonly ArtifactId[],
  importedFiles: readonly ImportedFileRef[],
  replyMissionId: MissionId | null,
): ComposerDraftSnapshot {
  return {
    rawText,
    quotedDraft: null,
    selectedArtifactIds: artifactIds,
    selectedImportIds: importedFiles.map(f => f.id),
    pendingImages: [],
    replyMissionId,
  };
}

export function useOptimisticChat({
  transport,
  data,
  replyMissionId,
  setReplyMissionId,
  setData,
  syncSelectionDefaults,
  showToast,
  onRefreshSegments,
}: UseOptimisticChatParams) {
  const [entries, setEntries] = useState<readonly OptimisticChatEntry[]>([]);
  const entriesRef = useRef<readonly OptimisticChatEntry[]>(entries);
  entriesRef.current = entries;

  const pendingRetryRef = useRef<PendingRetryDraft | null>(null);
  const dataRef = useRef<ConsoleProjection | null>(data);
  dataRef.current = data;
  const transportRef = useRef<ConsoleTransport | null>(transport);
  transportRef.current = transport;
  const replyMissionIdRef = useRef<MissionId | null>(replyMissionId);
  replyMissionIdRef.current = replyMissionId;

  useEffect(() => {
    if (!data || entriesRef.current.length === 0) return;
    const res = pruneSyncedOptimisticMessages(entriesRef.current, data.chat, data.snapshot.company.segmentId);
    if (res.pruned.length > 0) {
      entriesRef.current = res.queue;
      setEntries(res.queue);
      for (const done of res.pruned) revokePendingImageUrls(done.draftSnapshot.pendingImages);
    }
  }, [data]);

  useEffect(() => () => {
    for (const entry of entriesRef.current) {
      revokePendingImageUrls(entry.draftSnapshot.pendingImages);
    }
  }, []);

  const clearPendingRetry = useCallback(() => {
    pendingRetryRef.current = null;
  }, []);

  const dispatchEntry = useCallback(async (
    entry: OptimisticChatEntry,
    onAutoRestoreDraft?: (draft: ComposerDraftSnapshot) => boolean,
  ): Promise<boolean> => {
    const activeTransport = transportRef.current;
    if (!activeTransport) return false;

    const msgInput: MessageInput = {
      clientId: entry.clientId,
      content: entry.content,
      ...(entry.targetMissionId
        ? {
            targetMissionId: entry.targetMissionId,
            ...(entry.expectedEpoch !== null ? { expectedEpoch: entry.expectedEpoch } : {}),
          }
        : {}),
      ...(entry.artifactIds.length > 0 ? { attachments: entry.artifactIds } : {}),
      ...(entry.importedFiles.length > 0 ? { importedFiles: entry.importedFiles } : {}),
    };

    try {
      if (entry.runControl) {
        if (!activeTransport.pi) throw new ConsoleApiError("unavailable", "run_control");
        const extra: RunTextControlExtra = {
          clientId: entry.clientId,
          ...(entry.artifactIds.length > 0 ? { attachments: entry.artifactIds } : {}),
          ...(entry.importedFiles.length > 0 ? { importedFiles: entry.importedFiles } : {}),
        };
        const res = entry.runControl.mode === "steer"
          ? await activeTransport.pi.steerRun(entry.runControl.runId, entry.content, extra)
          : await activeTransport.pi.followUpRun(entry.runControl.runId, entry.content, extra);
        entriesRef.current = confirmOptimisticMessage(entriesRef.current, entry.clientId, res.messageId ?? null);
        setEntries(entriesRef.current);
        showToast(formatRunControlActionToast(res.action, entry.runControl.mode));
        try {
          const fresh = await activeTransport.load();
          const pruned = pruneSyncedOptimisticMessages(entriesRef.current, fresh.chat, fresh.snapshot.company.segmentId);
          entriesRef.current = pruned.queue;
          setEntries(pruned.queue);
          for (const done of pruned.pruned) revokePendingImageUrls(done.draftSnapshot.pendingImages);
          setData(fresh);
          syncSelectionDefaults(fresh);
          void onRefreshSegments?.();
        } catch {
          /* Live sync will reconcile once connection settles; keep confirmed bubble visible. */
        }
        return true;
      }

      let nextProj: ConsoleProjection;
      let serverMessageId: MessageId | null = null;
      let matchedItemId: string | null = null;
      if (activeTransport.submitMessageFast) {
        const res = await activeTransport.submitMessageFast(msgInput);
        nextProj = res.projection;
        serverMessageId = res.receipt.id;
      } else if (activeTransport.submitMessage) {
        const res = await activeTransport.submitMessage(msgInput);
        nextProj = res.projection;
        serverMessageId = res.receipt.id;
      } else {
        nextProj = await activeTransport.dispatch({ kind: "message.submit", message: msgInput });
        const matched = [...nextProj.chat].reverse().find(
          item => item.role === "user" && (item.clientId === entry.clientId || item.text === entry.content),
        );
        serverMessageId = matched?.messageId ?? null;
        matchedItemId = matched?.id ?? null;
      }

      const confirmedQueue = confirmOptimisticMessage(entriesRef.current, entry.clientId, serverMessageId, matchedItemId);
      const pruned = pruneSyncedOptimisticMessages(
        confirmedQueue,
        nextProj.chat,
        nextProj.snapshot.company.segmentId,
      );
      entriesRef.current = pruned.queue;
      setEntries(pruned.queue);
      for (const done of pruned.pruned) revokePendingImageUrls(done.draftSnapshot.pendingImages);

      setData(nextProj);
      syncSelectionDefaults(nextProj);
      void onRefreshSegments?.();

      if (entry.targetMissionId) {
        showToast("已把补充要求转给对应组长");
      } else if (activeTransport.mode === "demo" && /^(以后|从现在起|定条规矩|记住)/.test(entry.content)) {
        showToast("新规矩已马上生效");
      }
      return true;
    } catch (err) {
      const { message: errMsg, isBusy, needsRefresh } = formatSendFailureMessage(err);
      const dropMissionRetry = isBusy && entry.targetMissionId !== null;
      const restoredDraft: ComposerDraftSnapshot = dropMissionRetry
        ? { ...entry.draftSnapshot, replyMissionId: null }
        : entry.draftSnapshot;
      if (dropMissionRetry) setReplyMissionId(null);

      const sameSegment = dataRef.current?.snapshot.company.segmentId === entry.segmentId;
      const autoRestored = Boolean(sameSegment && onAutoRestoreDraft?.(restoredDraft));

      if (autoRestored) {
        const removed = removeOptimisticMessage(entriesRef.current, entry.clientId);
        entriesRef.current = removed.queue;
        setEntries(removed.queue);
        if (dropMissionRetry) {
          pendingRetryRef.current = null;
          showToast(`${errMsg} 已为你保留原话和附件，可直接重试`);
        } else {
          if (restoredDraft.replyMissionId) setReplyMissionId(restoredDraft.replyMissionId);
          pendingRetryRef.current = { key: entry.draftKey, clientId: entry.clientId };
          showToast(
            isConsoleApiError(err)
              ? `${errMsg} 已为你保留原话和附件，可直接重试`
              : "发送失败，已为你保留原话和附件，可直接重试",
          );
        }
      } else {
        entriesRef.current = failOptimisticMessage(entriesRef.current, entry.clientId, errMsg, dropMissionRetry);
        setEntries(entriesRef.current);
        showToast(
          dropMissionRetry
            ? `${errMsg} 可在失败消息处点「放回输入框」修改后重发`
            : isConsoleApiError(err)
              ? `${errMsg} 可在失败消息处点「重试」或「放回输入框」`
              : "发送失败，可在对话气泡中点「重试」或「放回输入框」",
        );
      }

      if (needsRefresh && transportRef.current) {
        void transportRef.current.load()
          .then(fresh => { setData(fresh); syncSelectionDefaults(fresh); })
          .catch(() => {});
      }
      return false;
    }
  }, [setData, setReplyMissionId, syncSelectionDefaults, showToast, onRefreshSegments]);

  const submitChat = useCallback((
    content: string,
    artifactIds: readonly ArtifactId[],
    importedFiles: readonly ImportedFileRef[] = [],
    options?: SubmitChatOptions,
  ): Promise<boolean> => {
    const activeTransport = transportRef.current;
    const activeData = dataRef.current;
    if (!activeTransport || !activeData) return Promise.resolve(false);

    const seenImports = new Set<string>();
    const dedupImports = importedFiles.filter(f => {
      if (seenImports.has(f.id)) return false;
      seenImports.add(f.id);
      return true;
    });
    const rawTrimmed = content.trim();
    const hasAttachments = artifactIds.length > 0 || dedupImports.length > 0;
    if (!rawTrimmed && !hasAttachments) return Promise.resolve(false);

    const imgCount = dedupImports.filter(f => f.mediaType.toLowerCase().startsWith("image/")).length;
    const trimmed = rawTrimmed || resolveAttachmentFallbackPrompt({
      imageCount: imgCount,
      fileCount: artifactIds.length + (dedupImports.length - imgCount),
    });

    const runControl = options?.runControl ?? null;
    const effectiveReplyMissionId = options?.draftSnapshot
      ? options.draftSnapshot.replyMissionId
      : replyMissionIdRef.current;
    const targetMission = !runControl && effectiveReplyMissionId
      ? activeData.snapshot.missions.find(m => m.id === effectiveReplyMissionId) ?? null
      : null;

    const draftKey = buildChatDraftKey({
      text: trimmed,
      quotedDraft: options?.draftSnapshot?.quotedDraft ?? null,
      replyMissionId: targetMission?.id ?? null,
      expectedEpoch: targetMission?.epoch ?? null,
      artifactIds,
      importedFiles: dedupImports,
      runControlMode: runControl?.mode ?? null,
    });
    const clientId = resolveIdempotentClientId(pendingRetryRef.current, draftKey, makeClientId);
    if (hasInFlightClientId(entriesRef.current, clientId)) {
      return Promise.resolve(false);
    }
    pendingRetryRef.current = null;

    const now = Date.now();
    const artifactById = new Map(activeData.artifacts.map(a => [a.id, a]));
    const artifactLabels = artifactIds.map(attId => {
      const art = artifactById.get(attId);
      return art ? `${art.title}（第 ${art.version} 版）` : `附件 ${attId.slice(0, 8)}`;
    });

    const draftSnapshot = options?.draftSnapshot
      ?? buildFallbackSnapshot(trimmed, artifactIds, dedupImports, targetMission?.id ?? null);

    const entry: OptimisticChatEntry = {
      clientId,
      segmentId: activeData.snapshot.company.segmentId,
      content: trimmed,
      time: formatMessageClock(now),
      createdAt: now,
      artifactIds,
      artifactLabels,
      importedFiles: dedupImports,
      importedFileNames: dedupImports.map(f => f.name),
      targetMissionId: targetMission?.id ?? null,
      expectedEpoch: targetMission?.epoch ?? null,
      ...(runControl ? { runControl } : {}),
      draftKey,
      draftSnapshot,
      status: "sending",
      serverMessageId: null,
      errorText: null,
    };

    entriesRef.current = enqueueOptimisticMessage(entriesRef.current, entry);
    setEntries(entriesRef.current);
    if (targetMission) setReplyMissionId(null);

    return dispatchEntry(entry, options?.onAutoRestoreDraft);
  }, [dispatchEntry, setReplyMissionId]);

  const retryMessage = useCallback(async (clientId: string): Promise<boolean> => {
    const res = retryOptimisticMessage(entriesRef.current, clientId);
    if (!res.entry) return false;
    let nextEntry = res.entry;
    let nextQueue = res.queue;
    if (nextEntry.isBusyError && nextEntry.targetMissionId !== null) {
      const freshClientId = makeClientId();
      const freshKey = buildChatDraftKey({
        text: nextEntry.content,
        quotedDraft: nextEntry.draftSnapshot.quotedDraft,
        replyMissionId: null,
        expectedEpoch: null,
        artifactIds: nextEntry.artifactIds,
        importedFiles: nextEntry.importedFiles,
      });
      nextEntry = {
        ...nextEntry,
        clientId: freshClientId,
        targetMissionId: null,
        expectedEpoch: null,
        draftKey: freshKey,
        draftSnapshot: { ...nextEntry.draftSnapshot, replyMissionId: null },
        isBusyError: false,
      };
      nextQueue = nextQueue.map(item => (item.clientId === clientId ? nextEntry : item));
    }
    entriesRef.current = nextQueue;
    setEntries(nextQueue);
    return dispatchEntry(nextEntry);
  }, [dispatchEntry]);

  const restoreMessage = useCallback((
    clientId: string,
    onRestoreToComposer: (draft: ComposerDraftSnapshot) => void,
  ) => {
    const res = removeOptimisticMessage(entriesRef.current, clientId);
    if (!res.removed) return;
    entriesRef.current = res.queue;
    setEntries(res.queue);
    const isBusy = Boolean(res.removed.isBusyError);
    const restoredDraft: ComposerDraftSnapshot = isBusy
      ? { ...res.removed.draftSnapshot, replyMissionId: null }
      : res.removed.draftSnapshot;
    pendingRetryRef.current = isBusy ? null : { key: res.removed.draftKey, clientId: res.removed.clientId };
    setReplyMissionId(restoredDraft.replyMissionId);
    onRestoreToComposer(restoredDraft);
  }, [setReplyMissionId]);

  const dismissMessage = useCallback((clientId: string) => {
    const res = removeOptimisticMessage(entriesRef.current, clientId);
    if (!res.removed) return;
    entriesRef.current = res.queue;
    setEntries(res.queue);
    revokePendingImageUrls(res.removed.draftSnapshot.pendingImages);
    if (pendingRetryRef.current?.clientId === clientId) {
      pendingRetryRef.current = null;
    }
  }, []);

  return {
    entries,
    submitChat,
    retryMessage,
    restoreMessage,
    dismissMessage,
    clearPendingRetry,
  };
}

export type OptimisticChatActions = ReturnType<typeof useOptimisticChat>;

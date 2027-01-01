import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { ArtifactId, ImportedFileRef, MessageId, MessageInput, MissionId } from "@pios/contracts";
import { resolveAttachmentFallbackPrompt } from "../api/chat-format.ts";
import { runResilientSend } from "../api/client-optimistic.ts";
import { formatMessageClock } from "../api/context-menu.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";
import { makeClientId } from "./console-helpers.ts";
import type { LiveSyncMachine } from "./live-sync-machine.ts";
import {
  dispatchRunTextControl, formatRunControlActionToast, formatSendErrorToast, type RunControlTarget,
} from "./run-control-toast.ts";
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
  readonly liveSyncMachine?: LiveSyncMachine | null;
  readonly isRestarting?: boolean;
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
  liveSyncMachine = null,
  isRestarting = false,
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
  const liveSyncMachineRef = useRef<LiveSyncMachine | null>(liveSyncMachine);
  liveSyncMachineRef.current = liveSyncMachine;
  const isRestartingRef = useRef<boolean>(isRestarting);
  isRestartingRef.current = isRestarting;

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

    const findLocalMsgId = (): MessageId | null => {
      const cur = dataRef.current;
      if (!cur || cur.snapshot.company.segmentId !== entry.segmentId) return null;
      const found = cur.snapshot.messages.find(m => m.clientId === entry.clientId);
      return found?.id ?? null;
    };
    const reconcileFromServer = async (): Promise<{ readonly projection: ConsoleProjection; readonly messageId: MessageId } | null> => {
      const fresh = await activeTransport.load();
      const found = fresh.snapshot.company.segmentId === entry.segmentId
        ? fresh.snapshot.messages.find(m => m.clientId === entry.clientId)
        : undefined;
      return found ? { projection: fresh, messageId: found.id } : null;
    };
    const waitUntilConnected = liveSyncMachineRef.current
      ? () => liveSyncMachineRef.current!.waitUntilConnected()
      : undefined;

    try {
      if (entry.runControl) {
        const outcome = await runResilientSend({
          send: () => dispatchRunTextControl(
            activeTransport.pi,
            entry.runControl!,
            entry.content,
            entry.clientId,
            entry.artifactIds,
            entry.importedFiles,
          ),
          findLocallyDelivered: findLocalMsgId,
          reconcileFromServer,
          ...(waitUntilConnected ? { waitUntilConnected } : {}),
        });
        if (outcome.kind === "recovered_remote") {
          const confirmed = confirmOptimisticMessage(entriesRef.current, entry.clientId, outcome.messageId);
          const pruned = pruneSyncedOptimisticMessages(confirmed, outcome.projection.chat, outcome.projection.snapshot.company.segmentId);
          entriesRef.current = pruned.queue;
          setEntries(pruned.queue);
          for (const done of pruned.pruned) revokePendingImageUrls(done.draftSnapshot.pendingImages);
          setData(outcome.projection);
          syncSelectionDefaults(outcome.projection);
          void onRefreshSegments?.();
          return true;
        }
        if (outcome.kind === "recovered_local") {
          const cur = dataRef.current;
          const confirmed = confirmOptimisticMessage(entriesRef.current, entry.clientId, outcome.messageId);
          const pruned = cur
            ? pruneSyncedOptimisticMessages(confirmed, cur.chat, cur.snapshot.company.segmentId)
            : { queue: confirmed, pruned: [] };
          entriesRef.current = pruned.queue;
          setEntries(pruned.queue);
          for (const done of pruned.pruned) revokePendingImageUrls(done.draftSnapshot.pendingImages);
          return true;
        }
        const res = outcome.value;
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

      const outcome = await runResilientSend({
        send: async () => {
          if (activeTransport.submitMessageFast) {
            const res = await activeTransport.submitMessageFast(msgInput);
            return { nextProj: res.projection, serverMessageId: res.receipt.id, matchedItemId: null as string | null };
          }
          if (activeTransport.submitMessage) {
            const res = await activeTransport.submitMessage(msgInput);
            return { nextProj: res.projection, serverMessageId: res.receipt.id, matchedItemId: null as string | null };
          }
          const nextProj = await activeTransport.dispatch({ kind: "message.submit", message: msgInput });
          const matched = [...nextProj.chat].reverse().find(
            item => item.role === "user" && (item.clientId === entry.clientId || item.text === entry.content),
          );
          return { nextProj, serverMessageId: matched?.messageId ?? null, matchedItemId: matched?.id ?? null };
        },
        findLocallyDelivered: findLocalMsgId,
        reconcileFromServer,
        ...(waitUntilConnected ? { waitUntilConnected } : {}),
      });

      if (outcome.kind === "recovered_local") {
        const cur = dataRef.current;
        const confirmed = confirmOptimisticMessage(entriesRef.current, entry.clientId, outcome.messageId);
        const pruned = cur
          ? pruneSyncedOptimisticMessages(confirmed, cur.chat, cur.snapshot.company.segmentId)
          : { queue: confirmed, pruned: [] };
        entriesRef.current = pruned.queue;
        setEntries(pruned.queue);
        for (const done of pruned.pruned) revokePendingImageUrls(done.draftSnapshot.pendingImages);
        return true;
      }

      const nextProj = outcome.kind === "recovered_remote" ? outcome.projection : outcome.value.nextProj;
      const serverMessageId = outcome.kind === "recovered_remote" ? outcome.messageId : outcome.value.serverMessageId;
      const matchedItemId = outcome.kind === "recovered_remote" ? null : outcome.value.matchedItemId;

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
      const restarting = Boolean(
        isRestartingRef.current || liveSyncMachineRef.current?.getSnapshot().phase === "restarting",
      );
      const { message: errMsg, isBusy, needsRefresh } = formatSendFailureMessage(err, { restarting });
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
        } else {
          if (restoredDraft.replyMissionId) setReplyMissionId(restoredDraft.replyMissionId);
          pendingRetryRef.current = { key: entry.draftKey, clientId: entry.clientId };
        }
        showToast(formatSendErrorToast(errMsg, true, isConsoleApiError(err), dropMissionRetry));
      } else {
        entriesRef.current = failOptimisticMessage(entriesRef.current, entry.clientId, errMsg, dropMissionRetry);
        setEntries(entriesRef.current);
        showToast(formatSendErrorToast(errMsg, false, isConsoleApiError(err), dropMissionRetry));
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

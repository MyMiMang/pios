import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { ChatLane, ImportedFileRef, MessageId, RoleId } from "@pios/contracts";
import { makeDirectSendKey } from "../api/chat-approvals-filter.ts";
import { formatRunFailureText, isCancelledRun } from "../api/chat-format.ts";
import { runResilientSend } from "../api/client-optimistic.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleProjection, ConsoleTransport, StreamDraft } from "../api/types.ts";
import { makeClientId } from "./console-helpers.ts";
import type { LiveSyncMachine } from "./live-sync-machine.ts";
import {
  dispatchRunTextControl, formatRunControlActionToast, formatSendErrorToast, type RunControlTarget,
} from "./run-control-toast.ts";
import {
  buildChatDraftKey, buildDemoDirectReply, confirmOptimisticDirectTurn, enqueueOptimisticDirectTurn,
  failOptimisticDirectTurn, formatSendFailureMessage, hasInFlightDirectClientId, prepareDirectSubmitPayload,
  removeOptimisticDirectTurn, resolveIdempotentClientId, retryOptimisticDirectTurn, revokePendingImageUrls,
  type DirectChatTurn, type DirectComposerDraftSnapshot, type PendingRetryDraft,
} from "./optimistic-chat.ts";

interface UseDirectChatOptimisticParams {
  readonly transport: ConsoleTransport | null;
  readonly data: ConsoleProjection | null;
  readonly activeStreams: readonly StreamDraft[];
  readonly setData: Dispatch<SetStateAction<ConsoleProjection | null>>;
  readonly syncSelectionDefaults: (proj: ConsoleProjection) => void;
  readonly showToast: (msg: string) => void;
  readonly liveSyncMachine?: LiveSyncMachine | null;
  readonly isRestarting?: boolean;
}

export interface SendDirectRoleMessageOptions {
  readonly importedFiles?: readonly ImportedFileRef[];
  readonly chatLane?: ChatLane;
  readonly runControl?: RunControlTarget | null;
  readonly draftSnapshot?: DirectComposerDraftSnapshot;
  readonly onAutoRestoreDraft?: (draft: DirectComposerDraftSnapshot) => boolean;
}

export function useDirectChatOptimistic({
  transport,
  data,
  activeStreams,
  setData,
  syncSelectionDefaults,
  showToast,
  liveSyncMachine = null,
  isRestarting = false,
}: UseDirectChatOptimisticParams) {
  const [directTurns, setDirectTurns] = useState<readonly DirectChatTurn[]>([]);
  const directTurnsRef = useRef<readonly DirectChatTurn[]>(directTurns);
  directTurnsRef.current = directTurns;
  const directPendingRetryRef = useRef<Record<string, PendingRetryDraft>>({});
  const [directSendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const transportRef = useRef<ConsoleTransport | null>(transport);
  transportRef.current = transport;
  const dataRef = useRef<ConsoleProjection | null>(data);
  dataRef.current = data;
  const liveSyncMachineRef = useRef<LiveSyncMachine | null>(liveSyncMachine);
  liveSyncMachineRef.current = liveSyncMachine;
  const isRestartingRef = useRef<boolean>(isRestarting);
  isRestartingRef.current = isRestarting;

  useEffect(() => () => {
    for (const t of directTurnsRef.current) {
      if (t.draftSnapshot?.pendingImages.length) revokePendingImageUrls(t.draftSnapshot.pendingImages);
    }
  }, []);

  // Converge pending directTurns once snapshot/replies/results/streams settle.
  useEffect(() => {
    if (!data) return;
    const { snapshot, messageResults } = data;
    setDirectTurns(prev => {
      if (!prev.some(t => t.pending && t.messageId)) return prev;
      let changed = false;
      const next = prev.map(turn => {
        if (!turn.pending || !turn.messageId) return turn;
        const msgId = turn.messageId;
        const reps = snapshot.replies.filter(r => r.messageId === msgId);
        if (reps.length > 0) {
          changed = true;
          return {
            ...turn,
            reply: reps.map(r => r.text).filter(Boolean).join("\n\n") || "已处理完成。",
            errorText: null,
            isError: false,
            pending: false,
          };
        }
        if (snapshot.inTurnReceipts?.some(r => r.messageId === msgId)) {
          changed = true;
          return { ...turn, pending: false };
        }
        const liveRun = snapshot.running.find(r => r.target.kind === "chat" && r.target.messageId === msgId);
        const liveStream = activeStreams.some(s => s.messageId === msgId);
        const resInfo = messageResults?.[msgId];
        const latestRun = liveRun ?? resInfo?.runs.at(-1);
        if (latestRun && (latestRun.state === "failed" || latestRun.state === "cancelled")) {
          changed = true;
          const cancelled = isCancelledRun(latestRun);
          return {
            ...turn,
            pending: false,
            errorText: cancelled ? "这条回复已中途停下。" : formatRunFailureText(latestRun.failureKey, "chat"),
            isError: !cancelled,
          };
        }
        const isActive = Boolean(liveStream || (liveRun && (liveRun.state === "running" || liveRun.state === "queued")));
        if (isActive && !turn.sawActive) {
          changed = true;
          return { ...turn, sawActive: true };
        }
        if (!isActive && (turn.sawActive || latestRun?.state === "succeeded")) {
          changed = true;
          const outText = resInfo?.outputs.map(o => o.text).filter(Boolean).join("\n\n") || null;
          return {
            ...turn,
            ...(outText ? { reply: outText } : {}),
            pending: false,
          };
        }
        return turn;
      });
      return changed ? next : prev;
    });
  }, [data, activeStreams]);

  const dispatchDirectTurn = useCallback(async (
    turn: DirectChatTurn,
    onAutoRestoreDraft?: (draft: DirectComposerDraftSnapshot) => boolean,
  ): Promise<boolean> => {
    const activeTransport = transportRef.current;
    if (!activeTransport || !turn.clientId) return false;
    const clientId = turn.clientId;
    const sendKey = makeDirectSendKey(turn.roleId, turn.chatLane);
    const findLocalMsgId = (): MessageId | null =>
      dataRef.current?.snapshot.messages.find(m => m.clientId === clientId)?.id ?? null;
    const reconcileFromServer = async (): Promise<{ readonly projection: ConsoleProjection; readonly messageId: MessageId } | null> => {
      const fresh = await activeTransport.load();
      const hit = fresh.snapshot.messages.find(m => m.clientId === clientId);
      return hit ? { projection: fresh, messageId: hit.id } : null;
    };
    const waitUntilConnected = liveSyncMachineRef.current
      ? () => liveSyncMachineRef.current!.waitUntilConnected()
      : undefined;

    try {
      if (turn.runControl) {
        const outcome = await runResilientSend({
          send: () => dispatchRunTextControl(
            activeTransport.pi,
            turn.runControl!,
            turn.prompt,
            clientId,
            undefined,
            turn.importedFiles,
          ),
          findLocallyDelivered: findLocalMsgId,
          reconcileFromServer,
          ...(waitUntilConnected ? { waitUntilConnected } : {}),
        });
        if (turn.draftSnapshot?.pendingImages.length) {
          revokePendingImageUrls(turn.draftSnapshot.pendingImages);
        }
        if (outcome.kind === "recovered_remote") {
          directTurnsRef.current = confirmOptimisticDirectTurn(directTurnsRef.current, clientId, outcome.messageId, false);
          setDirectTurns(directTurnsRef.current);
          setData(outcome.projection);
          syncSelectionDefaults(outcome.projection);
          return true;
        }
        if (outcome.kind === "recovered_local") {
          directTurnsRef.current = confirmOptimisticDirectTurn(directTurnsRef.current, clientId, outcome.messageId, false);
          setDirectTurns(directTurnsRef.current);
          return true;
        }
        const res = outcome.value;
        const expectsOwnRun = res.action !== "steered" && res.action !== "followed_up";
        directTurnsRef.current = confirmOptimisticDirectTurn(
          directTurnsRef.current,
          clientId,
          res.messageId ?? null,
          expectsOwnRun,
        );
        setDirectTurns(directTurnsRef.current);
        showToast(formatRunControlActionToast(res.action, turn.runControl.mode));
        try {
          const fresh = await activeTransport.load();
          setData(fresh);
          syncSelectionDefaults(fresh);
        } catch {
          /* Live sync will reconcile once connection settles; keep confirmed turn visible. */
        }
        return true;
      }

      const submitFn = activeTransport.submitMessageFast ?? activeTransport.submitMessage;
      if (!submitFn) return false;
      const outcome = await runResilientSend({
        send: () => submitFn({
          clientId,
          content: turn.prompt,
          ...(turn.chatLane ? { chatLane: turn.chatLane } : { targetRoleId: turn.roleId }),
          ...(turn.importedFiles && turn.importedFiles.length > 0 ? { importedFiles: turn.importedFiles } : {}),
        }),
        findLocallyDelivered: findLocalMsgId,
        reconcileFromServer,
        ...(waitUntilConnected ? { waitUntilConnected } : {}),
      });
      if (turn.draftSnapshot?.pendingImages.length) {
        revokePendingImageUrls(turn.draftSnapshot.pendingImages);
      }
      if (outcome.kind === "recovered_local") {
        directTurnsRef.current = confirmOptimisticDirectTurn(directTurnsRef.current, clientId, outcome.messageId);
        setDirectTurns(directTurnsRef.current);
        return true;
      }
      const nextProj = outcome.kind === "recovered_remote" ? outcome.projection : outcome.value.projection;
      const msgId = outcome.kind === "recovered_remote" ? outcome.messageId : outcome.value.receipt.id;
      directTurnsRef.current = confirmOptimisticDirectTurn(directTurnsRef.current, clientId, msgId);
      setDirectTurns(directTurnsRef.current);
      setData(nextProj);
      syncSelectionDefaults(nextProj);
      return true;
    } catch (err) {
      const restarting = Boolean(
        isRestartingRef.current || liveSyncMachineRef.current?.getSnapshot().phase === "restarting",
      );
      const { message: errMsg, needsRefresh } = formatSendFailureMessage(err, { restarting });
      const restored = Boolean(turn.draftSnapshot && onAutoRestoreDraft?.(turn.draftSnapshot));
      if (restored) {
        const res = removeOptimisticDirectTurn(directTurnsRef.current, clientId);
        directTurnsRef.current = res.turns;
        setDirectTurns(res.turns);
        if (turn.draftKey) directPendingRetryRef.current[sendKey] = { key: turn.draftKey, clientId };
        showToast(formatSendErrorToast(errMsg, true, isConsoleApiError(err)));
      } else {
        directTurnsRef.current = failOptimisticDirectTurn(directTurnsRef.current, clientId, errMsg);
        setDirectTurns(directTurnsRef.current);
        showToast(formatSendErrorToast(errMsg, false, isConsoleApiError(err)));
      }
      if (needsRefresh && transportRef.current) {
        void transportRef.current.load()
          .then(fresh => { setData(fresh); syncSelectionDefaults(fresh); })
          .catch(() => {});
      }
      return false;
    }
  }, [setData, syncSelectionDefaults, showToast]);

  const sendDirectRoleMessage = useCallback((
    roleId: RoleId,
    roleTitle: string,
    text: string,
    options?: SendDirectRoleMessageOptions,
  ): Promise<boolean> => {
    const activeTransport = transportRef.current;
    const prepared = prepareDirectSubmitPayload(text, options?.importedFiles);
    if (!activeTransport || !prepared) return Promise.resolve(false);
    const { content, imports, importNames } = prepared;
    const lane = options?.chatLane;
    const runControl = options?.runControl ?? null;
    const sendKey = makeDirectSendKey(roleId, lane);
    const draftKey = buildChatDraftKey({
      text: content,
      quotedDraft: options?.draftSnapshot?.quotedDraft ?? null,
      importedFiles: imports,
      targetRoleId: lane ? null : roleId,
      chatLane: lane ?? null,
      runControlMode: runControl?.mode ?? null,
    });
    const clientId = resolveIdempotentClientId(directPendingRetryRef.current[sendKey] ?? null, draftKey, makeClientId);
    if (hasInFlightDirectClientId(directTurnsRef.current, clientId)) return Promise.resolve(false);
    delete directPendingRetryRef.current[sendKey];

    if (!runControl && (activeTransport.mode === "demo" || (!activeTransport.submitMessageFast && !activeTransport.submitMessage))) {
      const reply = buildDemoDirectReply(roleTitle, content, lane);
      if (options?.draftSnapshot?.pendingImages.length) revokePendingImageUrls(options.draftSnapshot.pendingImages);
      directTurnsRef.current = enqueueOptimisticDirectTurn(directTurnsRef.current, {
        id: `direct-client-${clientId}`, clientId, roleId, ...(lane ? { chatLane: lane } : {}),
        messageId: null, prompt: content,
        ...(importNames.length > 0 ? { importedFileNames: importNames, importedFiles: imports } : {}),
        reply, sendStatus: "confirmed", createdAt: Date.now(), pending: false,
      });
      setDirectTurns(directTurnsRef.current);
      showToast(lane === "brain" ? "已发送给总控大脑" : `已向「${roleTitle}」发送直聊消息`);
      return Promise.resolve(true);
    }

    const turn: DirectChatTurn = {
      id: `direct-client-${clientId}`, clientId, roleId, ...(lane ? { chatLane: lane } : {}),
      messageId: null, prompt: content,
      ...(importNames.length > 0 ? { importedFileNames: importNames, importedFiles: imports } : {}),
      reply: null, sendStatus: "sending", sendErrorText: null, draftKey,
      ...(runControl ? { runControl } : {}),
      ...(options?.draftSnapshot ? { draftSnapshot: options.draftSnapshot } : {}),
      createdAt: Date.now(), pending: !runControl,
    };
    directTurnsRef.current = enqueueOptimisticDirectTurn(directTurnsRef.current, turn);
    setDirectTurns(directTurnsRef.current);
    return dispatchDirectTurn(turn, options?.onAutoRestoreDraft);
  }, [dispatchDirectTurn, showToast]);

  const retryDirectMessage = useCallback(async (clientId: string): Promise<boolean> => {
    const res = retryOptimisticDirectTurn(directTurnsRef.current, clientId);
    if (!res.target) return false;
    directTurnsRef.current = res.turns;
    setDirectTurns(res.turns);
    return dispatchDirectTurn(res.target);
  }, [dispatchDirectTurn]);

  const restoreDirectMessage = useCallback((
    clientId: string,
    onRestore: (draft: DirectComposerDraftSnapshot) => void,
  ) => {
    const res = removeOptimisticDirectTurn(directTurnsRef.current, clientId);
    if (!res.removed) return;
    directTurnsRef.current = res.turns;
    setDirectTurns(res.turns);
    const sendKey = makeDirectSendKey(res.removed.roleId, res.removed.chatLane);
    if (res.removed.draftKey && res.removed.clientId) {
      directPendingRetryRef.current[sendKey] = { key: res.removed.draftKey, clientId: res.removed.clientId };
    }
    onRestore(res.removed.draftSnapshot ?? {
      rawText: res.removed.prompt, quotedDraft: null, pendingDocs: [], pendingImages: [],
    });
  }, []);

  const dismissDirectMessage = useCallback((clientId: string) => {
    const res = removeOptimisticDirectTurn(directTurnsRef.current, clientId);
    if (!res.removed) return;
    directTurnsRef.current = res.turns;
    setDirectTurns(res.turns);
    if (res.removed.draftSnapshot?.pendingImages.length) {
      revokePendingImageUrls(res.removed.draftSnapshot.pendingImages);
    }
    const sendKey = makeDirectSendKey(res.removed.roleId, res.removed.chatLane);
    if (directPendingRetryRef.current[sendKey]?.clientId === clientId) {
      delete directPendingRetryRef.current[sendKey];
    }
  }, []);

  return {
    directTurns,
    directSendingKeys,
    sendDirectRoleMessage,
    retryDirectMessage,
    restoreDirectMessage,
    dismissDirectMessage,
  };
}

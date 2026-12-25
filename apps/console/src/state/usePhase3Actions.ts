import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type {
  AssistantVaultEntryInput, AssistantVaultEntryView, ChatLane, EvolutionEffectView, ExtChannelInput, ExtChannelView,
  ImportedFileRef, RoleId, RoutineInput, RoutineView, VoiceConfigPatch, VoiceConfigView,
} from "@pios/contracts";
import { makeDirectSendKey } from "../api/chat-approvals-filter.ts";
import { formatRunFailureText, isCancelledRun } from "../api/chat-format.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleProjection, ConsoleTransport, StreamDraft } from "../api/types.ts";
import { revokePendingImageUrls } from "../components/ChatImageBar.tsx";
import { makeClientId } from "./console-helpers.ts";
import {
  buildChatDraftKey, confirmOptimisticDirectTurn, enqueueOptimisticDirectTurn, failOptimisticDirectTurn,
  formatSendFailureMessage, hasInFlightDirectClientId, prepareDirectSubmitPayload, removeOptimisticDirectTurn,
  resolveIdempotentClientId, retryOptimisticDirectTurn,
  type DirectChatTurn, type DirectComposerDraftSnapshot, type PendingRetryDraft,
} from "./optimistic-chat.ts";
import type { ActionResult } from "./usePiSettingsActions.ts";

export { makeDirectSendKey };
export type { DirectChatTurn, DirectComposerDraftSnapshot };

interface UsePhase3ActionsParams {
  readonly transport: ConsoleTransport | null;
  readonly initialized: boolean;
  readonly data?: ConsoleProjection | null;
  readonly activeStreams?: readonly StreamDraft[];
  readonly setData: Dispatch<SetStateAction<ConsoleProjection | null>>;
  readonly syncSelectionDefaults: (proj: ConsoleProjection) => void;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
}

const SAFE_AUDIO_MIME_RE = /^audio\/(?:mpeg|mp3|wav|x-wav|webm|ogg|mp4|m4a|aac|flac)$/i;
const VALID_BASE64_RE = /^[A-Za-z0-9+/=\s]+$/;

export function usePhase3Actions({
  transport,
  initialized,
  data = null,
  activeStreams = [],
  setData,
  syncSelectionDefaults,
  showToast,
  handleApiError,
}: UsePhase3ActionsParams) {
  const [routines, setRoutines] = useState<readonly RoutineView[]>([]);
  const [routineBusyKey, setRoutineBusyKey] = useState<string | null>(null);

  const [voiceConfig, setVoiceConfig] = useState<VoiceConfigView | null>(null);
  const [voiceBusyKey, setVoiceBusyKey] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  const [extChannels, setExtChannels] = useState<readonly ExtChannelView[]>([]);
  const [channelBusyKey, setChannelBusyKey] = useState<string | null>(null);
  const [vaultEntries, setVaultEntries] = useState<readonly AssistantVaultEntryView[]>([]);
  const [vaultBusyKey, setVaultBusyKey] = useState<string | null>(null);

  const [evolutionEffects, setEvolutionEffects] = useState<readonly EvolutionEffectView[]>([]);
  const [reflectBusy, setReflectBusy] = useState(false);

  const [directTurns, setDirectTurns] = useState<readonly DirectChatTurn[]>([]);
  const directTurnsRef = useRef<readonly DirectChatTurn[]>(directTurns);
  directTurnsRef.current = directTurns;
  const directPendingRetryRef = useRef<Record<string, PendingRetryDraft>>({});
  const [directSendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const transportRef = useRef<ConsoleTransport | null>(transport);
  transportRef.current = transport;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const speakTokenRef = useRef(0);
  const p3 = transport?.phase3 ?? null;

  const stopAudio = useCallback((notifyHost = true) => {
    speakTokenRef.current += 1;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setSpeakingId(null);
    setVoiceBusyKey(prev => (prev?.startsWith("speak:") ? null : prev));
    if (notifyHost && p3) {
      void p3.stopVoice().catch(() => {});
    }
  }, [p3]);

  const refreshVoiceConfig = useCallback(async (): Promise<VoiceConfigView | null> => {
    if (!p3) return null;
    try {
      const cfg = await p3.getVoiceConfig();
      setVoiceConfig(cfg);
      return cfg;
    } catch {
      return null;
    }
  }, [p3]);

  const refreshRoutines = useCallback(async (): Promise<readonly RoutineView[]> => {
    if (!p3) return [];
    setRoutineBusyKey("list");
    try {
      const list = await p3.listRoutines();
      setRoutines(list);
      return list;
    } catch {
      return [];
    } finally {
      setRoutineBusyKey(null);
    }
  }, [p3]);

  const refreshExtChannels = useCallback(async (): Promise<readonly ExtChannelView[]> => {
    if (!p3) return [];
    setChannelBusyKey("list");
    try {
      const list = await p3.listExtChannels();
      setExtChannels(list);
      return list;
    } catch {
      return [];
    } finally {
      setChannelBusyKey(null);
    }
  }, [p3]);

  const refreshVaultEntries = useCallback(async (): Promise<readonly AssistantVaultEntryView[]> => {
    if (!p3) return [];
    setVaultBusyKey("list");
    try {
      const list = await p3.listVault();
      setVaultEntries(list);
      return list;
    } catch { return []; }
    finally { setVaultBusyKey(null); }
  }, [p3]);

  const saveVaultEntry = useCallback(async (input: AssistantVaultEntryInput): Promise<ActionResult<AssistantVaultEntryView>> => {
    if (!p3) return { ok: false, message: "当前环境暂不支持专属密码箱。" };
    setVaultBusyKey(input.id ? `save:${input.id}` : "save:new");
    try {
      const saved = await p3.putVaultEntry(input);
      setVaultEntries(await p3.listVault());
      showToast(`已加密保存「${saved.label}」`);
      return { ok: true, value: saved };
    } catch (err) {
      await handleApiError(err);
      return { ok: false, message: isConsoleApiError(err) ? err.userMessage : "保存密码箱条目失败，请检查配置后重试。" };
    } finally { setVaultBusyKey(null); }
  }, [p3, showToast, handleApiError]);

  const removeVaultEntry = useCallback(async (id: string): Promise<boolean> => {
    if (!p3) return false;
    setVaultBusyKey(`rm:${id}`);
    try {
      await p3.removeVaultEntry(id);
      setVaultEntries(prev => prev.filter(item => item.id !== id));
      showToast("已删除该密码箱条目并清除密文");
      return true;
    } catch (err) { await handleApiError(err); return false; }
    finally { setVaultBusyKey(null); }
  }, [p3, showToast, handleApiError]);

  const testVaultEntry = useCallback(async (id: string): Promise<ActionResult<AssistantVaultEntryView>> => {
    if (!p3) return { ok: false, message: "当前环境暂不支持连接测试。" };
    setVaultBusyKey(`test:${id}`);
    try {
      const tested = await p3.testVaultEntry(id);
      setVaultEntries(prev => prev.map(item => (item.id === id ? tested : item)));
      showToast(tested.lastTestOk ? `「${tested.label}」连接验证通过` : `「${tested.label}」连接未通过，请检查服务器或授权码`);
      return { ok: true, value: tested };
    } catch (err) {
      await handleApiError(err);
      return { ok: false, message: isConsoleApiError(err) ? err.userMessage : "连接测试失败，请稍后重试。" };
    } finally { setVaultBusyKey(null); }
  }, [p3, showToast, handleApiError]);

  const refreshEvolutionEffects = useCallback(async (): Promise<readonly EvolutionEffectView[]> => {
    if (!p3 || !initialized) return [];
    try {
      const list = await p3.listEvolutionEffects();
      setEvolutionEffects(list);
      return list;
    } catch {
      return [];
    }
  }, [p3, initialized]);

  // Hydrate voice config, effects, routines & external channels once transport is ready.
  useEffect(() => {
    if (!p3) return;
    void refreshVoiceConfig();
    if (initialized) {
      void Promise.allSettled([
        refreshEvolutionEffects(),
        refreshRoutines(),
        refreshExtChannels(),
      ]);
    }
  }, [p3, initialized, refreshVoiceConfig, refreshEvolutionEffects, refreshRoutines, refreshExtChannels]);

  useEffect(() => () => {
    stopAudio(false);
    for (const t of directTurnsRef.current) {
      if (t.draftSnapshot?.pendingImages.length) revokePendingImageUrls(t.draftSnapshot.pendingImages);
    }
  }, [stopAudio]);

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

  const saveRoutine = useCallback(async (input: RoutineInput): Promise<ActionResult<RoutineView>> => {
    if (!p3) return { ok: false, message: "当前环境暂不支持定时任务。" };
    setRoutineBusyKey(input.id ? `save:${input.id}` : "save:new");
    try {
      const saved = await p3.putRoutine(input);
      const list = await p3.listRoutines();
      setRoutines(list);
      showToast(input.id ? `已更新定时任务「${saved.name}」` : `已新建定时任务「${saved.name}」`);
      return { ok: true, value: saved };
    } catch (err) {
      await handleApiError(err);
      return { ok: false, message: isConsoleApiError(err) ? err.userMessage : "保存定时任务失败，请检查周期和指令。" };
    } finally {
      setRoutineBusyKey(null);
    }
  }, [p3, showToast, handleApiError]);

  const toggleRoutine = useCallback(async (id: string, enabled: boolean): Promise<boolean> => {
    if (!p3) return false;
    setRoutineBusyKey(`toggle:${id}`);
    try {
      const next = await p3.toggleRoutine(id, enabled);
      setRoutines(prev => prev.map(r => (r.id === id ? next : r)));
      showToast(enabled ? `已启用定时任务「${next.name}」` : `已暂停定时任务「${next.name}」`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setRoutineBusyKey(null);
    }
  }, [p3, showToast, handleApiError]);

  const removeRoutine = useCallback(async (id: string, name?: string): Promise<boolean> => {
    if (!p3) return false;
    setRoutineBusyKey(`rm:${id}`);
    try {
      await p3.removeRoutine(id);
      setRoutines(prev => prev.filter(r => r.id !== id));
      showToast(name ? `已删除定时任务「${name}」` : "已删除该定时任务");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setRoutineBusyKey(null);
    }
  }, [p3, showToast, handleApiError]);

  const runRoutineNow = useCallback(async (id: string): Promise<boolean> => {
    if (!p3) return false;
    setRoutineBusyKey(`run:${id}`);
    try {
      const res = await p3.runRoutineNow(id);
      setRoutines(prev => prev.map(r => (r.id === id ? res.routine : r)));
      showToast(`已立即触发「${res.routine.name}」`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setRoutineBusyKey(null);
    }
  }, [p3, showToast, handleApiError]);

  const saveVoiceConfig = useCallback(async (patch: VoiceConfigPatch, toastText?: string): Promise<ActionResult<VoiceConfigView>> => {
    if (!p3) return { ok: false, message: "当前环境暂不支持语音设置。" };
    setVoiceBusyKey("save");
    try {
      const next = await p3.setVoiceConfig(patch);
      setVoiceConfig(next);
      if (toastText) showToast(toastText);
      return { ok: true, value: next };
    } catch (err) {
      await handleApiError(err);
      return { ok: false, message: isConsoleApiError(err) ? err.userMessage : "保存语音设置失败，请检查接口地址与参数。" };
    } finally {
      setVoiceBusyKey(null);
    }
  }, [p3, showToast, handleApiError]);

  const speakText = useCallback(async (text: string, itemId = "preview"): Promise<boolean> => {
    if (!p3) return false;
    const clean = text.trim().slice(0, 1900);
    if (!clean) return false;
    if (speakingId === itemId) {
      stopAudio(true);
      return true;
    }
    stopAudio(true);
    const token = speakTokenRef.current;
    setSpeakingId(itemId);
    setVoiceBusyKey(`speak:${itemId}`);
    try {
      const res = await p3.speakVoice(clean);
      if (speakTokenRef.current !== token) return true;
      if (res.audioBase64 && res.mediaType && SAFE_AUDIO_MIME_RE.test(res.mediaType) && VALID_BASE64_RE.test(res.audioBase64)) {
        const audio = new Audio(`data:${res.mediaType};base64,${res.audioBase64.replace(/\s+/g, "")}`);
        audioRef.current = audio;
        audio.onended = () => { if (audioRef.current === audio) stopAudio(false); };
        audio.onerror = () => { if (audioRef.current === audio) stopAudio(false); };
        await audio.play();
      } else {
        setSpeakingId(null);
        if (transport?.mode === "demo") {
          showToast("演示模式已模拟语音朗读；桌面端将使用系统语音或你配置的语音接口朗读");
        }
      }
      return true;
    } catch (err) {
      if (speakTokenRef.current !== token) return true;
      stopAudio(false);
      await handleApiError(err);
      return false;
    } finally {
      if (speakTokenRef.current === token) {
        setVoiceBusyKey(prev => (prev === `speak:${itemId}` ? null : prev));
      }
    }
  }, [p3, speakingId, stopAudio, transport?.mode, showToast, handleApiError]);

  const transcribeAudio = useCallback(async (audioBase64: string, mediaType: string): Promise<string | null> => {
    if (!p3) return null;
    setVoiceBusyKey("transcribe");
    try {
      const res = await p3.transcribeVoice(audioBase64, mediaType);
      const out = res.text.trim();
      if (!out) showToast("没有识别到清晰语音，请再试一次");
      return out || null;
    } catch (err) {
      await handleApiError(err);
      return null;
    } finally {
      setVoiceBusyKey(null);
    }
  }, [p3, showToast, handleApiError]);

  const saveExtChannel = useCallback(async (channel: ExtChannelInput): Promise<ActionResult<ExtChannelView>> => {
    if (!p3) return { ok: false, message: "当前环境暂不支持外部渠道。" };
    setChannelBusyKey(channel.id ? `save:${channel.id}` : "save:new");
    try {
      const saved = await p3.putExtChannel(channel);
      const list = await p3.listExtChannels();
      setExtChannels(list);
      showToast(channel.id ? `已更新外部渠道「${saved.name}」` : `已添加外部渠道「${saved.name}」`);
      return { ok: true, value: saved };
    } catch (err) {
      await handleApiError(err);
      return { ok: false, message: isConsoleApiError(err) ? err.userMessage : "保存外部渠道失败，请核对地址或凭据。" };
    } finally {
      setChannelBusyKey(null);
    }
  }, [p3, showToast, handleApiError]);

  const removeExtChannel = useCallback(async (id: string, name?: string): Promise<boolean> => {
    if (!p3) return false;
    setChannelBusyKey(`rm:${id}`);
    try {
      await p3.removeExtChannel(id);
      setExtChannels(prev => prev.filter(c => c.id !== id));
      showToast(name ? `已删除外部渠道「${name}」` : "已删除该外部渠道");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setChannelBusyKey(null);
    }
  }, [p3, showToast, handleApiError]);

  const testExtChannel = useCallback(async (id: string): Promise<ExtChannelView | null> => {
    if (!p3) return null;
    setChannelBusyKey(`test:${id}`);
    try {
      const updated = await p3.testExtChannel(id);
      setExtChannels(prev => prev.map(c => (c.id === id ? updated : c)));
      showToast(updated.lastTestOk ? `渠道「${updated.name}」连通测试成功` : `渠道「${updated.name}」未连通，请检查地址与网络`);
      return updated;
    } catch (err) {
      await handleApiError(err);
      return null;
    } finally {
      setChannelBusyKey(null);
    }
  }, [p3, showToast, handleApiError]);

  const sendExtChannelMessage = useCallback(async (id: string, text: string): Promise<boolean> => {
    if (!p3) return false;
    setChannelBusyKey(`send:${id}`);
    try {
      await p3.sendExtChannel(id, text);
      showToast("测试消息已发送成功");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setChannelBusyKey(null);
    }
  }, [p3, showToast, handleApiError]);

  const runEvolutionReflect = useCallback(async (): Promise<void> => {
    if (!p3 || reflectBusy) return;
    setReflectBusy(true);
    try {
      const { result, projection } = await p3.reflectEvolution();
      if (projection) {
        setData(projection);
        syncSelectionDefaults(projection);
      }
      if (result.created.length > 0) {
        showToast(`已根据真实退回/异常记录起草 ${result.created.length} 条改进建议，请先验证再决定是否生效`);
      } else if (result.skippedReason === "no_new_evidence") {
        showToast("最近没有新增返工或失败记录，暂不需要生成改进建议");
      } else {
        showToast("本次复盘未产生新的改进建议");
      }
      void refreshEvolutionEffects();
    } catch (err) {
      await handleApiError(err);
    } finally {
      setReflectBusy(false);
    }
  }, [p3, reflectBusy, setData, syncSelectionDefaults, showToast, handleApiError, refreshEvolutionEffects]);

  const dispatchDirectTurn = useCallback(async (
    turn: DirectChatTurn,
    onAutoRestoreDraft?: (draft: DirectComposerDraftSnapshot) => boolean,
  ): Promise<boolean> => {
    const activeTransport = transportRef.current;
    const submitFn = activeTransport?.submitMessageFast ?? activeTransport?.submitMessage;
    if (!activeTransport || !submitFn || !turn.clientId) return false;
    const clientId = turn.clientId;
    const sendKey = makeDirectSendKey(turn.roleId, turn.chatLane);
    try {
      const res = await submitFn({
        clientId,
        content: turn.prompt,
        ...(turn.chatLane ? { chatLane: turn.chatLane } : { targetRoleId: turn.roleId }),
        ...(turn.importedFiles && turn.importedFiles.length > 0 ? { importedFiles: turn.importedFiles } : {}),
      });
      if (turn.draftSnapshot?.pendingImages.length) {
        revokePendingImageUrls(turn.draftSnapshot.pendingImages);
      }
      directTurnsRef.current = confirmOptimisticDirectTurn(directTurnsRef.current, clientId, res.receipt.id);
      setDirectTurns(directTurnsRef.current);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      return true;
    } catch (err) {
      const { message: errMsg, needsRefresh } = formatSendFailureMessage(err);
      const restored = Boolean(turn.draftSnapshot && onAutoRestoreDraft?.(turn.draftSnapshot));
      if (restored) {
        const res = removeOptimisticDirectTurn(directTurnsRef.current, clientId);
        directTurnsRef.current = res.turns;
        setDirectTurns(res.turns);
        if (turn.draftKey) directPendingRetryRef.current[sendKey] = { key: turn.draftKey, clientId };
        showToast(
          isConsoleApiError(err)
            ? `${errMsg} 已为你保留原话和附件，可直接重试`
            : "发送失败，已为你保留原话和附件，可直接重试",
        );
      } else {
        directTurnsRef.current = failOptimisticDirectTurn(directTurnsRef.current, clientId, errMsg);
        setDirectTurns(directTurnsRef.current);
        showToast("发送失败，可在消息处点「重试」或「放回输入框」");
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
    options?: {
      readonly importedFiles?: readonly ImportedFileRef[];
      readonly chatLane?: ChatLane;
      readonly draftSnapshot?: DirectComposerDraftSnapshot;
      readonly onAutoRestoreDraft?: (draft: DirectComposerDraftSnapshot) => boolean;
    },
  ): Promise<boolean> => {
    const activeTransport = transportRef.current;
    const prepared = prepareDirectSubmitPayload(text, options?.importedFiles);
    if (!activeTransport || !prepared) return Promise.resolve(false);
    const { content, imports, importNames } = prepared;
    const lane = options?.chatLane;
    const sendKey = makeDirectSendKey(roleId, lane);
    const draftKey = buildChatDraftKey({
      text: content,
      quotedDraft: options?.draftSnapshot?.quotedDraft ?? null,
      importedFiles: imports,
      targetRoleId: lane ? null : roleId,
      chatLane: lane ?? null,
    });
    const clientId = resolveIdempotentClientId(directPendingRetryRef.current[sendKey] ?? null, draftKey, makeClientId);
    if (hasInFlightDirectClientId(directTurnsRef.current, clientId)) return Promise.resolve(false);
    delete directPendingRetryRef.current[sendKey];

    if (activeTransport.mode === "demo" || (!activeTransport.submitMessageFast && !activeTransport.submitMessage)) {
      const reply = lane === "brain"
        ? `总控大脑已收到你的直接指令：「${content.slice(0, 48)}${content.length > 48 ? "…" : ""}」。我已结合全局项目与各小组状态完成梳理，如需立项或跨组调度随时告诉我。`
        : `收到，我是「${roleTitle}」。关于「${content.slice(0, 48)}${content.length > 48 ? "…" : ""}」，我已记下并结合手头职责优先核对，有进展会第一时间同步在这里。`;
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
      ...(options?.draftSnapshot ? { draftSnapshot: options.draftSnapshot } : {}),
      createdAt: Date.now(), pending: true,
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
    routines, routineBusyKey, refreshRoutines, saveRoutine, toggleRoutine, removeRoutine, runRoutineNow,
    voiceConfig, voiceBusyKey, speakingId, refreshVoiceConfig, saveVoiceConfig, speakText, stopAudio, transcribeAudio,
    extChannels, channelBusyKey, refreshExtChannels, saveExtChannel, removeExtChannel, testExtChannel, sendExtChannelMessage,
    vaultEntries, vaultBusyKey, refreshVaultEntries, saveVaultEntry, removeVaultEntry, testVaultEntry,
    evolutionEffects, reflectBusy, refreshEvolutionEffects, runEvolutionReflect,
    directTurns, directSendingKeys, sendDirectRoleMessage,
    retryDirectMessage, restoreDirectMessage, dismissDirectMessage,
  };
}

export type Phase3Actions = ReturnType<typeof usePhase3Actions>;

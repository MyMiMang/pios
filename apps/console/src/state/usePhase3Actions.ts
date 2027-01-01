import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type {
  AssistantVaultEntryInput, AssistantVaultEntryView, EvolutionEffectView, ExtChannelInput, ExtChannelView,
  ExtVoiceReplyMode, ExtWeixinQrPollResult, ExtWeixinQrStartResult,
  RoutineInput, RoutineView, VoiceConfigPatch, VoiceConfigView,
} from "@pios/contracts";
import { makeDirectSendKey } from "../api/chat-approvals-filter.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleProjection, ConsoleTransport, StreamDraft } from "../api/types.ts";
import {
  createAudioPlaybackSrc, playAudioElementUntilDone, runSpeakVoiceRequest,
  type PlayableAudioLike,
} from "../api/voice-tts-queue.ts";
import type { DirectChatTurn, DirectComposerDraftSnapshot } from "./optimistic-chat.ts";
import type { LiveSyncMachine } from "./live-sync-machine.ts";
import { useDirectChatOptimistic } from "./useDirectChatOptimistic.ts";
import { useLocalAsrActions } from "./useLocalAsrActions.ts";
import { useProactiveActions } from "./useProactiveActions.ts";
import type { ActionResult } from "./usePiSettingsActions.ts";

export { makeDirectSendKey, playAudioElementUntilDone, runSpeakVoiceRequest };
export type { DirectChatTurn, DirectComposerDraftSnapshot, PlayableAudioLike };

interface UsePhase3ActionsParams {
  readonly transport: ConsoleTransport | null;
  readonly initialized: boolean;
  readonly data?: ConsoleProjection | null;
  readonly activeStreams?: readonly StreamDraft[];
  readonly setData: Dispatch<SetStateAction<ConsoleProjection | null>>;
  readonly syncSelectionDefaults: (proj: ConsoleProjection) => void;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
  readonly liveSyncMachine?: LiveSyncMachine | null;
  readonly isRestarting?: boolean;
}

export function usePhase3Actions({
  transport,
  initialized,
  data = null,
  activeStreams = [],
  setData,
  syncSelectionDefaults,
  showToast,
  handleApiError,
  liveSyncMachine = null,
  isRestarting = false,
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

  const directChat = useDirectChatOptimistic({
    transport,
    data,
    activeStreams,
    setData,
    syncSelectionDefaults,
    showToast,
    liveSyncMachine,
    isRestarting,
  });

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioDoneRef = useRef<(() => void) | null>(null);
  const activeBlobReleasesRef = useRef<Map<string, () => void>>(new Map());
  const speakTokenRef = useRef(0);
  const p3 = transport?.phase3 ?? null;
  const proactive = useProactiveActions({ p3, showToast, handleApiError });

  const revokeAllBlobUrls = useCallback(() => {
    if (activeBlobReleasesRef.current.size === 0) return;
    for (const release of activeBlobReleasesRef.current.values()) release();
    activeBlobReleasesRef.current.clear();
  }, []);

  const stopAudio = useCallback((notifyHost = true) => {
    speakTokenRef.current += 1;
    if (audioRef.current) {
      const cur = audioRef.current;
      audioRef.current = null;
      cur.onended = null;
      cur.onerror = null;
      cur.pause();
    }
    const finish = audioDoneRef.current;
    audioDoneRef.current = null;
    finish?.();
    revokeAllBlobUrls();
    setSpeakingId(null);
    setVoiceBusyKey(prev => (prev?.startsWith("speak:") ? null : prev));
    if (notifyHost && p3) {
      void p3.stopVoice().catch(() => {});
    }
  }, [p3, revokeAllBlobUrls]);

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

  const localAsr = useLocalAsrActions({ p3, voiceConfig, saveVoiceConfig, refreshVoiceConfig, showToast, handleApiError });

  // Hydrate voice config, local ASR, effects, routines & external channels once transport is ready.
  useEffect(() => {
    if (!p3) return;
    void refreshVoiceConfig();
    void localAsr.refreshLocalAsrStatus();
    void localAsr.refreshLocalTtsStatus();
    void localAsr.refreshLocalKwsStatus();
    if (initialized) {
      void Promise.allSettled([
        refreshEvolutionEffects(),
        refreshRoutines(),
        refreshExtChannels(),
      ]);
    }
  }, [
    p3, initialized, refreshVoiceConfig, localAsr.refreshLocalAsrStatus,
    localAsr.refreshLocalTtsStatus, localAsr.refreshLocalKwsStatus,
    refreshEvolutionEffects, refreshRoutines, refreshExtChannels,
  ]);

  useEffect(() => () => {
    stopAudio(false);
  }, [stopAudio]);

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

  const speakText = useCallback(async (text: string, itemId = "preview"): Promise<boolean> => {
    if (!p3) return false;
    const clean = text.trim().slice(0, 1900);
    if (!clean) return false;
    const streamClauses = voiceConfig?.ttsMode === "local_onnx" || voiceConfig?.ttsMode === "openai_compat";
    return runSpeakVoiceRequest({
      cleanText: clean,
      isSameItemSpeaking: speakingId === itemId,
      stopAudio,
      getToken: () => speakTokenRef.current,
      speakVoice: input => p3.speakVoice(input),
      streamClauses,
      onStartSpeaking: () => {
        setSpeakingId(itemId);
        setVoiceBusyKey(`speak:${itemId}`);
      },
      onClearSpeaking: () => setSpeakingId(null),
      onPlayAudio: async (audioBase64, mediaType) => {
        const handle = createAudioPlaybackSrc(audioBase64, mediaType);
        activeBlobReleasesRef.current.set(handle.src, handle.release);
        const audio = new Audio(handle.src);
        audioRef.current = audio;
        try {
          await playAudioElementUntilDone(
            audio,
            cancel => { audioDoneRef.current = cancel; },
            () => {
              if (audioRef.current === audio) audioRef.current = null;
              activeBlobReleasesRef.current.delete(handle.src);
              handle.release();
            },
          );
        } catch (err) {
          activeBlobReleasesRef.current.delete(handle.src);
          handle.release();
          throw err;
        }
      },
      onDemoFallback: transport?.mode === "demo"
        ? () => showToast("演示模式已模拟语音朗读；桌面端将使用系统语音、本地离线神经语音或你配置的接口朗读")
        : undefined,
      onError: handleApiError,
      onFinally: () => setVoiceBusyKey(prev => (prev === `speak:${itemId}` ? null : prev)),
    });
  }, [p3, voiceConfig?.ttsMode, speakingId, stopAudio, transport?.mode, showToast, handleApiError]);

  const transcribeAudio = useCallback(async (audioBase64: string, mediaType: string): Promise<string | null> => {
    if (!p3) {
      showToast("当前环境暂不支持语音转写。");
      return null;
    }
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

  const startWeixinQr = useCallback(async (opts?: {
    readonly endpoint?: string | null;
    readonly proxyId?: string | null;
  }): Promise<ActionResult<ExtWeixinQrStartResult>> => {
    if (!p3?.startWeixinQr) return { ok: false, message: "当前环境暂不支持微信扫码绑定。" };
    try {
      const value = await p3.startWeixinQr(opts);
      return { ok: true, value };
    } catch (err) {
      await handleApiError(err);
      return { ok: false, message: isConsoleApiError(err) ? err.userMessage : "获取微信登录二维码失败，请检查网络或代理。" };
    }
  }, [p3, handleApiError]);

  const pollWeixinQr = useCallback(async (opts: {
    readonly qrcode: string;
    readonly channelId?: string | null;
    readonly name?: string | null;
    readonly endpoint?: string | null;
    readonly proxyId?: string | null;
    readonly voiceReplyMode?: ExtVoiceReplyMode | null;
  }): Promise<ActionResult<ExtWeixinQrPollResult>> => {
    if (!p3?.pollWeixinQr) return { ok: false, message: "当前环境暂不支持微信扫码轮询。" };
    try {
      const value = await p3.pollWeixinQr(opts);
      if (value.status === "confirmed") {
        const list = await p3.listExtChannels();
        setExtChannels(list);
        showToast(`已绑定微信 ClawBot「${value.channel?.name ?? "微信"}」`);
      }
      return { ok: true, value };
    } catch (err) {
      await handleApiError(err);
      return { ok: false, message: isConsoleApiError(err) ? err.userMessage : "轮询微信扫码状态失败。" };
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

  return {
    routines, routineBusyKey, refreshRoutines, saveRoutine, toggleRoutine, removeRoutine, runRoutineNow,
    voiceConfig, voiceBusyKey, speakingId, refreshVoiceConfig, saveVoiceConfig, speakText, stopAudio, transcribeAudio,
    extChannels, channelBusyKey, refreshExtChannels, saveExtChannel, removeExtChannel, testExtChannel, sendExtChannelMessage,
    startWeixinQr, pollWeixinQr,
    vaultEntries, vaultBusyKey, refreshVaultEntries, saveVaultEntry, removeVaultEntry, testVaultEntry,
    evolutionEffects, reflectBusy, refreshEvolutionEffects, runEvolutionReflect,
    ...localAsr,
    ...proactive,
    ...directChat,
  };
}

export type Phase3Actions = ReturnType<typeof usePhase3Actions>;

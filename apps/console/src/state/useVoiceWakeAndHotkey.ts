import { useEffect, useRef, useState } from "react";
import {
  defaultVoiceHotkeyShortcut, normalizeVoiceHotkeyShortcut,
  type LocalKwsStatusView, type VoiceConfigPatch, type VoiceConfigView, type WakeWordPhrase,
} from "@pios/contracts";
import {
  hasNativeShell, listenVoiceHotkey, voiceHotkeySet, voiceWakeProbe, voiceWakePush, voiceWakeStart, voiceWakeStop,
  type VoiceHotkeyReply, type VoiceWakeProbeReply, type VoiceWakePushReply,
} from "../api/native-bridge.ts";
import type { ConsolePlatform } from "../api/platform.ts";
import {
  bytesToBase64, downsampleTo16kPcm16Le, int16ToPcmLeBytes, stopStreamTracks,
} from "../api/voice-mode-audio.ts";
import {
  isVoiceModeCurrentlyActive, requestVoiceModeTrigger, subscribeVoiceModeActive,
  type VoiceModeTriggerAction,
} from "./useVoiceModeFrames.ts";
import type { ActionResult } from "./usePiSettingsActions.ts";

export interface WakeStandbyDeps {
  readonly wakeProbe?: () => Promise<VoiceWakeProbeReply>;
  readonly wakeStart?: (phrase: WakeWordPhrase) => Promise<{ readonly ok: boolean }>;
  readonly wakePush?: (pcmBase64: string) => Promise<VoiceWakePushReply>;
  readonly wakeStop?: () => Promise<{ readonly ok: boolean }>;
  readonly getUserMedia?: () => Promise<MediaStream>;
  readonly createAudioContext?: () => AudioContext;
}

export interface WakeStandbyController {
  start(phrase: WakeWordPhrase): Promise<boolean>;
  stop(): void;
  isRunning(): boolean;
}

export function shouldRunWakeWordStandby(opts: {
  readonly voiceConfig: VoiceConfigView | null;
  readonly localKwsStatus?: LocalKwsStatusView | null | undefined;
  readonly voiceModeActive: boolean;
  readonly isSpeaking: boolean;
}): boolean {
  const cfg = opts.voiceConfig;
  if (!cfg || !cfg.enabled || cfg.wakeWordEnabled !== true) return false;
  if (opts.voiceModeActive || opts.isSpeaking) return false;
  const kws = opts.localKwsStatus ?? cfg.localKwsStatus ?? null;
  return kws?.state === "ready";
}

export function handleVoiceHotkeyTrigger(opts: {
  readonly voiceConfig: VoiceConfigView | null;
  readonly onOpenVoiceSettings: () => void;
  readonly onShowToast: (msg: string) => void;
  readonly onTriggerVoice: (action: VoiceModeTriggerAction) => void;
}): void {
  if (!opts.voiceConfig || !opts.voiceConfig.enabled) {
    opts.onShowToast("请先在「设置 › 常规 › 语音」开启语音功能，再使用快捷键一键唤麦");
    opts.onOpenVoiceSettings();
    return;
  }
  opts.onTriggerVoice("toggle");
}

export function createWakeWordStandbyController(opts: {
  readonly onDetected: (phrase: string | null) => void;
  readonly deps?: WakeStandbyDeps | undefined;
}): WakeStandbyController {
  const wakeProbeFn = opts.deps?.wakeProbe ?? voiceWakeProbe;
  const wakeStartFn = opts.deps?.wakeStart ?? voiceWakeStart;
  const wakePushFn = opts.deps?.wakePush ?? voiceWakePush;
  const wakeStopFn = opts.deps?.wakeStop ?? voiceWakeStop;

  let running = false;
  let gen = 0;
  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let processorNode: ScriptProcessorNode | null = null;
  let silentGain: GainNode | null = null;
  let pushInFlight = false;
  let startedNative = false;

  const releaseResources = (notifyNative: boolean) => {
    running = false;
    pushInFlight = false;
    if (processorNode) {
      processorNode.onaudioprocess = null;
      try { processorNode.disconnect(); } catch { /* ignore */ }
      processorNode = null;
    }
    if (silentGain) { try { silentGain.disconnect(); } catch { /* ignore */ } silentGain = null; }
    if (sourceNode) { try { sourceNode.disconnect(); } catch { /* ignore */ } sourceNode = null; }
    if (audioCtx) {
      const ctx = audioCtx;
      audioCtx = null;
      void ctx.close().catch(() => {});
    }
    stopStreamTracks(stream);
    stream = null;
    if (notifyNative && startedNative) {
      startedNative = false;
      void wakeStopFn().catch(() => {});
    }
  };

  return {
    isRunning: () => running,

    async start(phrase: WakeWordPhrase): Promise<boolean> {
      const myGen = (gen += 1);
      releaseResources(true);

      const probe = await wakeProbeFn().catch(() => ({ available: false, reason: "unavailable" }));
      if (myGen !== gen || !probe.available) return false;

      const started = await wakeStartFn(phrase).catch(() => ({ ok: false }));
      if (myGen !== gen || !started.ok) {
        if (started.ok) void wakeStopFn().catch(() => {});
        return false;
      }
      startedNative = true;

      let acquired: MediaStream;
      try {
        if (opts.deps?.getUserMedia) {
          acquired = await opts.deps.getUserMedia();
        } else {
          if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
            releaseResources(true);
            return false;
          }
          acquired = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          });
        }
      } catch {
        releaseResources(true);
        return false;
      }

      if (myGen !== gen) {
        stopStreamTracks(acquired);
        releaseResources(true);
        return false;
      }
      stream = acquired;

      let ctx: AudioContext;
      try {
        if (opts.deps?.createAudioContext) {
          ctx = opts.deps.createAudioContext();
        } else {
          const win = typeof window !== "undefined" ? window : undefined;
          const Ctor = win
            ? (win.AudioContext ?? (win as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
            : undefined;
          if (typeof Ctor !== "function") {
            releaseResources(true);
            return false;
          }
          ctx = new Ctor();
        }
        if (typeof ctx.createScriptProcessor !== "function") {
          void ctx.close().catch(() => {});
          releaseResources(true);
          return false;
        }
        audioCtx = ctx;
        const src = ctx.createMediaStreamSource(acquired);
        const proc = ctx.createScriptProcessor(2048, 1, 1);
        const gain = ctx.createGain();
        gain.gain.value = 0;
        sourceNode = src;
        processorNode = proc;
        silentGain = gain;
        running = true;

        proc.onaudioprocess = ev => {
          if (!running || myGen !== gen || pushInFlight) return;
          const input = ev.inputBuffer.getChannelData(0);
          const pcmBytes = int16ToPcmLeBytes(downsampleTo16kPcm16Le(input, ctx.sampleRate));
          if (pcmBytes.byteLength === 0) return;
          pushInFlight = true;
          void wakePushFn(bytesToBase64(pcmBytes))
            .then(reply => {
              if (!running || myGen !== gen) return;
              if (reply.detected) {
                gen += 1;
                releaseResources(true);
                opts.onDetected(reply.phrase);
              }
            })
            .catch(() => {})
            .finally(() => {
              if (myGen === gen) pushInFlight = false;
            });
        };

        src.connect(proc);
        proc.connect(gain);
        gain.connect(ctx.destination);
        return true;
      } catch {
        releaseResources(true);
        return false;
      }
    },

    stop() {
      gen += 1;
      releaseResources(true);
    },
  };
}

export function formatVoiceHotkeySyncWarning(error: string | null | undefined): string | null {
  const clean = error?.trim() ?? "";
  if (!clean || clean.toLowerCase() === "unsupported") return null;
  return "当前全局快捷键注册失败，可能与其他应用冲突，可在语音设置中更换";
}

export function formatVoiceHotkeyBridgeError(error: string | null | undefined): string {
  const code = error?.trim().toLowerCase() ?? "";
  if (code === "hotkey-unavailable") return "该快捷键已被系统或其他应用占用，已保留原快捷键";
  if (code === "invalid-hotkey") return "该快捷键不可用或与系统常用键冲突，请换一个组合键";
  return "全局快捷键更新失败，已保留原快捷键";
}

export interface ApplyVoiceHotkeyChangeParams {
  readonly nextShortcut: string | null;
  readonly prevShortcut: string | null;
  readonly hotkeyEnabled: boolean;
  readonly platform: ConsolePlatform;
  readonly nativeShell: boolean;
  readonly setNativeHotkey: (enabled: boolean, shortcut?: string | null) => Promise<VoiceHotkeyReply>;
  readonly saveConfig: (patch: VoiceConfigPatch, toastText?: string) => Promise<ActionResult<VoiceConfigView>>;
}

export async function applyVoiceHotkeyChange(
  opts: ApplyVoiceHotkeyChangeParams,
): Promise<{ readonly ok: boolean; readonly error: string | null }> {
  const shouldSyncNative = opts.nativeShell && opts.hotkeyEnabled;
  if (shouldSyncNative) {
    const reply = await opts.setNativeHotkey(true, opts.nextShortcut);
    if (reply.error) return { ok: false, error: formatVoiceHotkeyBridgeError(reply.error) };
  }
  const target = opts.platform === "windows" ? "windows" : "darwin";
  const display = (
    (opts.nextShortcut ? normalizeVoiceHotkeyShortcut(opts.nextShortcut, target) : null)
    ?? defaultVoiceHotkeyShortcut(target)
  ).replace(/\+/g, " + ");
  const toast = opts.nextShortcut ? `全局快捷键已更新为 ${display}` : "已恢复默认全局快捷键";
  try {
    const res = await opts.saveConfig({ hotkeyShortcut: opts.nextShortcut }, toast);
    if (!res.ok) {
      if (shouldSyncNative) await opts.setNativeHotkey(true, opts.prevShortcut);
      return { ok: false, error: res.message || "全局快捷键保存失败，已保留原快捷键" };
    }
    return { ok: true, error: null };
  } catch {
    if (shouldSyncNative) await opts.setNativeHotkey(true, opts.prevShortcut);
    return { ok: false, error: "全局快捷键保存失败，已保留原快捷键" };
  }
}

export interface UseVoiceWakeAndHotkeyParams {
  readonly voiceConfig: VoiceConfigView | null;
  readonly localKwsStatus: LocalKwsStatusView | null;
  readonly isSpeaking: boolean;
  readonly onPrepareChatView: () => void;
  readonly onOpenVoiceSettings: () => void;
  readonly onShowToast: (msg: string) => void;
}

export function useVoiceWakeAndHotkey({
  voiceConfig,
  localKwsStatus,
  isSpeaking,
  onPrepareChatView,
  onOpenVoiceSettings,
  onShowToast,
}: UseVoiceWakeAndHotkeyParams): void {
  const [voiceModeActive, setVoiceModeActive] = useState<boolean>(() => isVoiceModeCurrentlyActive());
  const latestRef = useRef({ voiceConfig, onPrepareChatView, onOpenVoiceSettings, onShowToast });
  latestRef.current = { voiceConfig, onPrepareChatView, onOpenVoiceSettings, onShowToast };
  const lastHotkeyErrRef = useRef<string | null>(null);

  useEffect(() => subscribeVoiceModeActive(setVoiceModeActive), []);

  const hasVoiceConfig = voiceConfig !== null;
  const hotkeyEnabled = voiceConfig?.hotkeyEnabled ?? true;
  const hotkeyShortcut = voiceConfig?.hotkeyShortcut ?? null;
  useEffect(() => {
    if (!hasVoiceConfig) return;
    let cancelled = false;
    void voiceHotkeySet(hotkeyEnabled, hotkeyShortcut).then(reply => {
      if (cancelled) return;
      if (!hotkeyEnabled || !hasNativeShell()) {
        lastHotkeyErrRef.current = null;
        return;
      }
      const warning = formatVoiceHotkeySyncWarning(reply.error);
      if (!warning) {
        if (!reply.error) lastHotkeyErrRef.current = null;
        return;
      }
      const dedupeKey = `${hotkeyShortcut ?? "__default__"}:${reply.error ?? ""}`;
      if (lastHotkeyErrRef.current === dedupeKey) return;
      lastHotkeyErrRef.current = dedupeKey;
      latestRef.current.onShowToast(warning);
    });
    return () => { cancelled = true; };
  }, [hasVoiceConfig, hotkeyEnabled, hotkeyShortcut]);

  useEffect(() => {
    if (!hasVoiceConfig || !hotkeyEnabled) return;
    return listenVoiceHotkey(() => {
      const cur = latestRef.current;
      handleVoiceHotkeyTrigger({
        voiceConfig: cur.voiceConfig,
        onOpenVoiceSettings: cur.onOpenVoiceSettings,
        onShowToast: cur.onShowToast,
        onTriggerVoice: action => {
          cur.onPrepareChatView();
          requestVoiceModeTrigger(action);
        },
      });
    });
  }, [hasVoiceConfig, hotkeyEnabled]);

  const wakeActive = shouldRunWakeWordStandby({
    voiceConfig,
    localKwsStatus,
    voiceModeActive,
    isSpeaking,
  });
  const wakePhrase: WakeWordPhrase = voiceConfig?.wakeWordPhrase ?? "nihao_paisi";

  useEffect(() => {
    if (!wakeActive) return;
    const ctrl = createWakeWordStandbyController({
      onDetected: () => {
        const cur = latestRef.current;
        cur.onPrepareChatView();
        requestVoiceModeTrigger("start");
      },
    });
    void ctrl.start(wakePhrase);
    return () => { ctrl.stop(); };
  }, [wakeActive, wakePhrase]);
}

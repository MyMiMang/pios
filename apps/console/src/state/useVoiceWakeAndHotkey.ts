import { useEffect, useRef, useState } from "react";
import type { LocalKwsStatusView, VoiceConfigView, WakeWordPhrase } from "@pios/contracts";
import {
  listenVoiceHotkey, voiceHotkeySet, voiceWakeProbe, voiceWakePush, voiceWakeStart, voiceWakeStop,
  type VoiceWakeProbeReply, type VoiceWakePushReply,
} from "../api/native-bridge.ts";
import {
  bytesToBase64, downsampleTo16kPcm16Le, int16ToPcmLeBytes, stopStreamTracks,
} from "../api/voice-mode-audio.ts";
import {
  isVoiceModeCurrentlyActive, requestVoiceModeTrigger, subscribeVoiceModeActive,
  type VoiceModeTriggerAction,
} from "./useVoiceModeFrames.ts";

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

  useEffect(() => subscribeVoiceModeActive(setVoiceModeActive), []);

  const hasVoiceConfig = voiceConfig !== null;
  const hotkeyEnabled = voiceConfig?.hotkeyEnabled ?? true;
  useEffect(() => {
    if (!hasVoiceConfig) return;
    void voiceHotkeySet(hotkeyEnabled);
  }, [hasVoiceConfig, hotkeyEnabled]);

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

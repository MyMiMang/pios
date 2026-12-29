import type { SegmentId, VoiceLocalLocale, VoiceModeScope, VoiceModeStopWhy } from "@pios/contracts";
import {
  computePcmRms, createVoicePauseDetectorState, formatMicError, formatVoiceTranscribeError,
  stepVoicePauseDetector, VOICE_VAD_CONFIG, type VoiceMicErrorInfo,
} from "./voice-control.ts";
import {
  downsampleTo16kPcm16Le, int16ToPcmLeBytes, stopStreamTracks, VOICE_MODE_TIMING,
} from "./voice-mode-audio.ts";
import { createLocalStreamingSession, type LocalStreamingSession } from "./voice-mode-capture.ts";
import { extractVoiceLocalErrorReason, type VoiceModeClient } from "./voice-mode-client.ts";

export interface SingleLocalAudioPipeline {
  readonly sampleRate: number;
  readonly analyserFftSize: number;
  getTimeDomainSamples(target: Float32Array<ArrayBuffer>): void;
  onAudioFrame(handler: (samples: Float32Array) => void): void;
  disconnect(): void;
  close(): Promise<void>;
}

export interface SingleLocalVoiceCaptureDeps {
  readonly getUserMedia?: (() => Promise<MediaStream>) | undefined;
  readonly createAudioPipeline?: ((stream: MediaStream) => SingleLocalAudioPipeline) | undefined;
  readonly createSession?: typeof createLocalStreamingSession | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly setIntervalFn?: ((fn: () => void, ms: number) => ReturnType<typeof setInterval>) | undefined;
  readonly clearIntervalFn?: ((id: ReturnType<typeof setInterval>) => void) | undefined;
  readonly setTimeoutFn?: ((fn: () => void, ms: number) => ReturnType<typeof setTimeout>) | undefined;
  readonly clearTimeoutFn?: ((id: ReturnType<typeof setTimeout>) => void) | undefined;
}

export interface SingleLocalVoiceCaptureOptions {
  readonly client: VoiceModeClient;
  readonly segmentId: SegmentId | null;
  readonly locale: VoiceLocalLocale;
  readonly isCurrent?: (() => boolean) | undefined;
  readonly onListening: () => void;
  readonly onPartial: (text: string) => void;
  readonly onTranscribing: () => void;
  readonly onResult: (text: string) => void;
  readonly onEmpty: () => void;
  readonly onSilentTimeout: () => void;
  readonly onMicError: (err: VoiceMicErrorInfo) => void;
  readonly onToast: (msg: string) => void;
  readonly onCleanup?: (() => void) | undefined;
  readonly deps?: SingleLocalVoiceCaptureDeps | undefined;
}

export interface SingleLocalVoiceCaptureHandle {
  readonly ready: Promise<boolean>;
  readonly done: Promise<void>;
  finish(): void;
  abort(why?: VoiceModeStopWhy): Promise<void>;
}

const MAX_PREBUFFER_FRAMES = 4;
const HAS_CJK_RE = /[\u4e00-\u9fff]/;

const defaultNowMs = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();

export function resolveAudioContextCtor(): (typeof AudioContext) | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return typeof Ctor === "function" ? Ctor : null;
}

export function startLocalVad(
  stream: MediaStream,
  isCurrent: () => boolean,
  onDecision: (decision: "finish" | "discard_silent") => void,
): { readonly ctx: AudioContext; readonly source: MediaStreamAudioSourceNode; readonly timer: number } | null {
  const Ctor = resolveAudioContextCtor();
  if (!Ctor || typeof window === "undefined") return null;
  try {
    const ctx = new Ctor();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let vadState = createVoicePauseDetectorState();
    let lastTick = defaultNowMs();
    const timer = window.setInterval(() => {
      if (!isCurrent()) return;
      const now = defaultNowMs();
      const dt = Math.max(1, now - lastTick);
      lastTick = now;
      analyser.getFloatTimeDomainData(samples);
      const step = stepVoicePauseDetector(vadState, computePcmRms(samples), dt);
      vadState = step.state;
      if (step.decision !== "continue") onDecision(step.decision);
    }, VOICE_VAD_CONFIG.sampleIntervalMs);
    return { ctx, source, timer };
  } catch {
    return null;
  }
}

export function createBrowserAudioPipeline(stream: MediaStream): SingleLocalAudioPipeline {
  const Ctor = resolveAudioContextCtor();
  if (!Ctor) throw { name: "NotSupportedError", message: "AudioContext unavailable" };
  const ctx = new Ctor();
  if (typeof ctx.createScriptProcessor !== "function") {
    void ctx.close().catch(() => {});
    throw { name: "NotSupportedError", message: "ScriptProcessorNode unavailable" };
  }
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  const processor = ctx.createScriptProcessor(2048, 1, 1);
  const silentGain = ctx.createGain();
  silentGain.gain.value = 0;

  source.connect(analyser);
  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(ctx.destination);

  let frameHandler: ((samples: Float32Array) => void) | null = null;
  processor.onaudioprocess = ev => {
    if (!frameHandler) return;
    frameHandler(ev.inputBuffer.getChannelData(0));
  };

  let disconnected = false;
  let closed = false;
  return {
    sampleRate: ctx.sampleRate,
    analyserFftSize: analyser.fftSize,
    getTimeDomainSamples(target: Float32Array<ArrayBuffer>): void {
      analyser.getFloatTimeDomainData(target);
    },
    onAudioFrame(handler: (samples: Float32Array) => void): void {
      frameHandler = handler;
    },
    disconnect(): void {
      if (disconnected) return;
      disconnected = true;
      frameHandler = null;
      processor.onaudioprocess = null;
      try { processor.disconnect(); } catch { /* ignore */ }
      try { silentGain.disconnect(); } catch { /* ignore */ }
      try { source.disconnect(); } catch { /* ignore */ }
    },
    close(): Promise<void> {
      if (closed) return Promise.resolve();
      closed = true;
      return ctx.close().catch(() => {});
    },
  };
}

function isBusyVoiceError(err: unknown): boolean {
  if (typeof err === "string") return err.trim().toLowerCase() === "busy";
  if (typeof err === "object" && err !== null) {
    if ("code" in err && typeof err.code === "string" && err.code.trim().toLowerCase() === "busy") return true;
    if ("message" in err && typeof err.message === "string" && err.message.trim().toLowerCase() === "busy") return true;
  }
  return false;
}

function formatLocalUnavailableInfo(reason: string): VoiceMicErrorInfo {
  const clean = reason.trim();
  const lower = clean.toLowerCase();
  if (HAS_CJK_RE.test(clean)) {
    return {
      kind: "local_unavailable",
      title: "本地流式识别暂不可用",
      detail: `${clean}（音频未上传云端，可前往语音设置调整）`,
    };
  }
  if (lower.includes("permission") || lower.includes("denied") || lower.includes("auth")) {
    return {
      kind: "local_unavailable",
      title: "缺少本机语音识别权限",
      detail: "请在「系统设置 › 隐私与安全性 › 语音识别」允许 PiOS，音频未上传云端；也可到语音设置改用云端识别。",
    };
  }
  return {
    kind: "local_unavailable",
    title: "本地流式识别暂不可用",
    detail: "当前设备未就绪或不支持本机离线识别，音频未上传云端；请到「设置 › 通用 › 语音」检查或改用云端识别。",
  };
}

export function startSingleLocalVoiceCapture(opts: SingleLocalVoiceCaptureOptions): SingleLocalVoiceCaptureHandle {
  const deps = opts.deps;
  const nowMs = deps?.nowMs ?? defaultNowMs;
  const setIntervalFn = deps?.setIntervalFn ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearIntervalFn = deps?.clearIntervalFn ?? (id => globalThis.clearInterval(id));
  const setTimeoutFn = deps?.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimeoutFn = deps?.clearTimeoutFn ?? (id => globalThis.clearTimeout(id));
  const createSessionFn = deps?.createSession ?? createLocalStreamingSession;
  const isCurrent = opts.isCurrent ?? (() => true);

  let aborted = false;
  let finishing = false;
  let startedListening = false;
  let cleanupCalled = false;
  let abortWhy: VoiceModeStopWhy = "button";

  let scope: VoiceModeScope | null = null;
  let scopeStopPromise: Promise<void> | null = null;
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  let vadTimer: ReturnType<typeof setInterval> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;
  let mediaStream: MediaStream | null = null;
  let pipeline: SingleLocalAudioPipeline | null = null;
  let localSession: LocalStreamingSession | null = null;
  const backlog: Uint8Array[] = [];

  let resolveReady!: (ok: boolean) => void;
  let readySettled = false;
  const ready = new Promise<boolean>(resolve => {
    resolveReady = ok => {
      if (readySettled) return;
      readySettled = true;
      resolve(ok);
    };
  });

  let resolveDone!: () => void;
  let doneSettled = false;
  const done = new Promise<void>(resolve => {
    resolveDone = () => {
      if (doneSettled) return;
      doneSettled = true;
      resolve();
    };
  });

  const notifyCleanupOnce = () => {
    if (cleanupCalled) return;
    cleanupCalled = true;
    opts.onCleanup?.();
  };

  const clearKeepalive = () => {
    if (keepaliveTimer !== null) { clearIntervalFn(keepaliveTimer); keepaliveTimer = null; }
  };

  const clearAudioAndTimers = () => {
    if (vadTimer !== null) { clearIntervalFn(vadTimer); vadTimer = null; }
    if (maxTimer !== null) { clearTimeoutFn(maxTimer); maxTimer = null; }
    if (pipeline) {
      const p = pipeline;
      pipeline = null;
      p.disconnect();
      void p.close().catch(() => {});
    }
    if (mediaStream) {
      const s = mediaStream;
      mediaStream = null;
      stopStreamTracks(s);
    }
  };

  const stopScopeOnce = (why: VoiceModeStopWhy): Promise<void> => {
    if (!scope) return Promise.resolve();
    if (scopeStopPromise) return scopeStopPromise;
    const activeScope = scope;
    scope = null;
    scopeStopPromise = opts.client.stop({ ...activeScope, why }).then(() => undefined, () => undefined);
    return scopeStopPromise;
  };

  const ensureLocalSession = (): LocalStreamingSession | null => {
    if (aborted || !scope) return null;
    if (!localSession) {
      localSession = createSessionFn({
        bridge: opts.client.local,
        scope,
        locale: opts.locale,
        onPartial: text => {
          if (!aborted && isCurrent()) opts.onPartial(text);
        },
      });
    }
    return localSession;
  };

  let abortPromise: Promise<void> | null = null;
  const abort = (why: VoiceModeStopWhy = "button"): Promise<void> => {
    if (abortPromise) return abortPromise;
    aborted = true;
    abortWhy = why;
    abortPromise = (async () => {
      clearAudioAndTimers();
      clearKeepalive();
      const sess = localSession;
      localSession = null;
      backlog.length = 0;
      if (sess) await sess.abort().catch(() => {});
      await stopScopeOnce(why);
      notifyCleanupOnce();
      resolveReady(false);
      resolveDone();
    })();
    return abortPromise;
  };

  const discardSilent = async (): Promise<void> => {
    if (aborted || finishing) return;
    finishing = true;
    clearAudioAndTimers();
    const sess = localSession;
    localSession = null;
    backlog.length = 0;
    try {
      if (sess) await sess.abort().catch(() => {});
    } finally {
      clearKeepalive();
      await stopScopeOnce("button");
      notifyCleanupOnce();
    }
    if (!aborted && isCurrent()) {
      opts.onSilentTimeout();
    }
    resolveDone();
  };

  const finishInternal = async (): Promise<void> => {
    if (aborted || finishing || !startedListening) return;
    finishing = true;
    clearAudioAndTimers();

    if (!localSession && backlog.length === 0) {
      clearKeepalive();
      await stopScopeOnce("button");
      notifyCleanupOnce();
      if (!aborted && isCurrent()) opts.onEmpty();
      resolveDone();
      return;
    }

    if (!localSession && backlog.length > 0) {
      const sess = ensureLocalSession();
      if (sess) {
        for (const frame of backlog.splice(0)) void sess.pushPcm(frame);
      }
    }

    if (!aborted && isCurrent()) opts.onTranscribing();

    const sess = localSession;
    localSession = null;
    let finalText = "";
    let finalizeErr: unknown = null;
    try {
      if (sess) finalText = (await sess.finalize()).trim();
    } catch (err) {
      finalizeErr = err;
    } finally {
      clearKeepalive();
      await stopScopeOnce("button");
      notifyCleanupOnce();
    }

    if (!aborted && isCurrent()) {
      if (finalizeErr !== null) {
        opts.onToast(formatVoiceTranscribeError(finalizeErr));
      } else if (!finalText) {
        opts.onEmpty();
      } else {
        opts.onResult(finalText);
      }
    }
    resolveDone();
  };

  const runStartup = async (): Promise<void> => {
    if (aborted) { notifyCleanupOnce(); resolveReady(false); resolveDone(); return; }
    if (!opts.segmentId) {
      notifyCleanupOnce();
      if (!aborted && isCurrent()) opts.onToast("请先进入一个对话话题后再使用本地流式语音");
      resolveReady(false); resolveDone(); return;
    }
    if (!opts.client.hasBackend) {
      notifyCleanupOnce();
      if (!aborted && isCurrent()) {
        opts.onMicError({
          kind: "local_unavailable",
          title: "本地流式识别仅支持桌面端",
          detail: "本地流式识别仅支持 PiOS 桌面端，音频未上传云端；可在语音设置中改用云端识别。",
        });
      }
      resolveReady(false); resolveDone(); return;
    }
    if (!deps?.getUserMedia && (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia)) {
      notifyCleanupOnce();
      if (!aborted && isCurrent()) opts.onMicError(formatMicError({ name: "NotSupportedError" }));
      resolveReady(false); resolveDone(); return;
    }
    if (!deps?.createAudioPipeline && !resolveAudioContextCtor()) {
      notifyCleanupOnce();
      if (!aborted && isCurrent()) opts.onMicError(formatMicError({ name: "NotSupportedError" }));
      resolveReady(false); resolveDone(); return;
    }

    let activeScope: VoiceModeScope;
    try {
      const started = await opts.client.start({
        segmentId: opts.segmentId,
        stt: "local_streaming",
        send: "manual",
      });
      activeScope = { modeId: started.modeId, generation: started.generation };
      scope = activeScope;
    } catch (err) {
      notifyCleanupOnce();
      if (!aborted && isCurrent()) {
        opts.onToast(
          isBusyVoiceError(err)
            ? "当前有其他对话或待确认事项正在处理，请先停止当前操作或处理审批后再试"
            : formatVoiceTranscribeError(err),
        );
      }
      resolveReady(false);
      resolveDone();
      return;
    }

    if (aborted || !isCurrent()) {
      await stopScopeOnce(abortWhy);
      notifyCleanupOnce();
      resolveReady(false);
      resolveDone();
      return;
    }

    let keepaliveFailed = false;
    keepaliveTimer = setIntervalFn(() => {
      if (aborted || finishing || !scope) return;
      void opts.client.keepalive(activeScope).catch(err => {
        if (aborted || finishing || keepaliveFailed) return;
        keepaliveFailed = true;
        void abort("stream_lost").then(() => {
          if (isCurrent()) opts.onToast(formatVoiceTranscribeError(err));
        });
      });
    }, VOICE_MODE_TIMING.keepaliveIntervalMs);

    let probeAvailable = false;
    let probeReason = "";
    try {
      const probe = await opts.client.local.probe(activeScope, opts.locale);
      probeAvailable = probe.available === true;
      probeReason = probe.reason ?? "";
    } catch (err) {
      probeAvailable = false;
      probeReason = extractVoiceLocalErrorReason(err);
    }

    if (aborted || !isCurrent()) {
      clearKeepalive();
      await stopScopeOnce(abortWhy);
      notifyCleanupOnce();
      resolveReady(false);
      resolveDone();
      return;
    }

    if (!probeAvailable) {
      clearKeepalive();
      await stopScopeOnce("capture_error");
      notifyCleanupOnce();
      opts.onMicError(formatLocalUnavailableInfo(probeReason));
      resolveReady(false);
      resolveDone();
      return;
    }

    let acquired: MediaStream;
    try {
      acquired = deps?.getUserMedia
        ? await deps.getUserMedia()
        : await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      clearKeepalive();
      await stopScopeOnce("capture_error");
      notifyCleanupOnce();
      if (!aborted && isCurrent()) opts.onMicError(formatMicError(err));
      resolveReady(false);
      resolveDone();
      return;
    }

    if (aborted || !isCurrent()) {
      stopStreamTracks(acquired);
      clearKeepalive();
      await stopScopeOnce(abortWhy);
      notifyCleanupOnce();
      resolveReady(false);
      resolveDone();
      return;
    }
    mediaStream = acquired;

    let audioPipe: SingleLocalAudioPipeline;
    try {
      audioPipe = deps?.createAudioPipeline
        ? deps.createAudioPipeline(acquired)
        : createBrowserAudioPipeline(acquired);
    } catch (err) {
      clearAudioAndTimers();
      clearKeepalive();
      await stopScopeOnce("capture_error");
      notifyCleanupOnce();
      if (!aborted && isCurrent()) opts.onMicError(formatMicError(err));
      resolveReady(false);
      resolveDone();
      return;
    }
    pipeline = audioPipe;

    audioPipe.onAudioFrame(samples => {
      if (aborted || finishing) return;
      const pcm = int16ToPcmLeBytes(downsampleTo16kPcm16Le(samples, audioPipe.sampleRate));
      if (pcm.byteLength === 0) return;
      if (localSession) {
        void localSession.pushPcm(pcm);
      } else {
        backlog.push(pcm);
        if (backlog.length > MAX_PREBUFFER_FRAMES) backlog.shift();
      }
    });

    const vadSamples = new Float32Array(audioPipe.analyserFftSize);
    let vadState = createVoicePauseDetectorState();
    let lastTick = nowMs();

    vadTimer = setIntervalFn(() => {
      if (aborted || finishing) return;
      if (!isCurrent()) {
        void abort("blur");
        return;
      }
      const now = nowMs();
      const dt = Math.max(1, now - lastTick);
      lastTick = now;
      audioPipe.getTimeDomainSamples(vadSamples);
      const prevHeard = vadState.heardSpeech;
      const step = stepVoicePauseDetector(vadState, computePcmRms(vadSamples), dt, {
        silenceFinishMs: VOICE_MODE_TIMING.localSilenceFinishMs,
      });
      vadState = step.state;
      if (!prevHeard && vadState.heardSpeech) {
        const sess = ensureLocalSession();
        if (sess) {
          for (const frame of backlog.splice(0)) void sess.pushPcm(frame);
        }
      }
      if (step.decision === "finish") {
        void finishInternal();
      } else if (step.decision === "discard_silent") {
        void discardSilent();
      }
    }, VOICE_VAD_CONFIG.sampleIntervalMs);

    maxTimer = setTimeoutFn(() => {
      void finishInternal();
    }, VOICE_VAD_CONFIG.maxRecordMs);

    startedListening = true;
    if (!aborted && isCurrent()) opts.onListening();
    resolveReady(true);
  };

  void Promise.resolve().then(runStartup);

  return { ready, done, finish() { void finishInternal(); }, abort };
}

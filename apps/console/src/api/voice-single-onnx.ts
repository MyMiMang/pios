import type { VoiceModeStopWhy } from "@pios/contracts";
import {
  computePcmRms, createVoicePauseDetectorState, formatMicError, formatVoiceTranscribeError,
  stepVoicePauseDetector, VOICE_VAD_CONFIG, type VoiceMicErrorInfo,
} from "./voice-control.ts";
import {
  downsampleTo16kPcm16Le, encodePcm16WavBase64, int16ToPcmLeBytes, stopStreamTracks, VOICE_MODE_TIMING,
} from "./voice-mode-audio.ts";
import {
  createBrowserAudioPipeline, resolveAudioContextCtor,
  type SingleLocalAudioPipeline, type SingleLocalVoiceCaptureHandle,
} from "./voice-single-local.ts";

export interface SingleOnnxVoiceCaptureDeps {
  readonly getUserMedia?: (() => Promise<MediaStream>) | undefined;
  readonly createAudioPipeline?: ((stream: MediaStream) => SingleLocalAudioPipeline) | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly setIntervalFn?: ((fn: () => void, ms: number) => ReturnType<typeof setInterval>) | undefined;
  readonly clearIntervalFn?: ((id: ReturnType<typeof setInterval>) => void) | undefined;
  readonly setTimeoutFn?: ((fn: () => void, ms: number) => ReturnType<typeof setTimeout>) | undefined;
  readonly clearTimeoutFn?: ((id: ReturnType<typeof setTimeout>) => void) | undefined;
}

export interface SingleOnnxVoiceCaptureOptions {
  readonly transcribeAudio: (audioBase64: string, mediaType: string) => Promise<string | null>;
  readonly isCurrent?: (() => boolean) | undefined;
  readonly onListening: () => void;
  readonly onTranscribing: () => void;
  readonly onResult: (text: string) => void;
  readonly onEmpty: () => void;
  readonly onSilentTimeout: () => void;
  readonly onMicError: (err: VoiceMicErrorInfo) => void;
  readonly onToast: (msg: string) => void;
  readonly onCleanup?: (() => void) | undefined;
  readonly deps?: SingleOnnxVoiceCaptureDeps | undefined;
}

const MAX_PREBUFFER_FRAMES = 6;
const MAX_SINGLE_WAV_BYTES = 12 * 1024 * 1024;

const defaultNowMs = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();

export function startSingleOnnxVoiceCapture(opts: SingleOnnxVoiceCaptureOptions): SingleLocalVoiceCaptureHandle {
  const deps = opts.deps;
  const nowMs = deps?.nowMs ?? defaultNowMs;
  const setIntervalFn = deps?.setIntervalFn ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearIntervalFn = deps?.clearIntervalFn ?? (id => globalThis.clearInterval(id));
  const setTimeoutFn = deps?.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimeoutFn = deps?.clearTimeoutFn ?? (id => globalThis.clearTimeout(id));
  const isCurrent = opts.isCurrent ?? (() => true);

  let aborted = false;
  let finishing = false;
  let startedListening = false;
  let cleanupCalled = false;
  let collectingSpeech = false;

  let vadTimer: ReturnType<typeof setInterval> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;
  let mediaStream: MediaStream | null = null;
  let pipeline: SingleLocalAudioPipeline | null = null;
  const prebuffer: Uint8Array[] = [];
  const speechChunks: Uint8Array[] = [];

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

  const clearBuffers = () => {
    collectingSpeech = false;
    prebuffer.length = 0;
    speechChunks.length = 0;
  };

  let abortPromise: Promise<void> | null = null;
  const abort = (_why: VoiceModeStopWhy = "button"): Promise<void> => {
    if (abortPromise) return abortPromise;
    aborted = true;
    abortPromise = Promise.resolve().then(() => {
      clearAudioAndTimers();
      clearBuffers();
      notifyCleanupOnce();
      resolveReady(false);
      resolveDone();
    });
    return abortPromise;
  };

  const discardSilent = () => {
    if (aborted || finishing) return;
    finishing = true;
    clearAudioAndTimers();
    clearBuffers();
    notifyCleanupOnce();
    if (!aborted && isCurrent()) opts.onSilentTimeout();
    resolveDone();
  };

  const finishInternal = async (): Promise<void> => {
    if (aborted || finishing || !startedListening) return;
    finishing = true;
    clearAudioAndTimers();

    const chunks = speechChunks.length > 0 ? speechChunks.splice(0) : prebuffer.splice(0);
    clearBuffers();

    let totalPcmBytes = 0;
    for (const c of chunks) totalPcmBytes += c.byteLength;
    if (totalPcmBytes <= 0) {
      notifyCleanupOnce();
      if (!aborted && isCurrent()) opts.onEmpty();
      resolveDone();
      return;
    }
    if (44 + totalPcmBytes > MAX_SINGLE_WAV_BYTES) {
      notifyCleanupOnce();
      if (!aborted && isCurrent()) opts.onToast("单次录音超过 12 MB 上限，请缩短后再说。");
      resolveDone();
      return;
    }

    if (!aborted && isCurrent()) opts.onTranscribing();

    const wavBase64 = encodePcm16WavBase64(chunks, 16_000);
    let spoken: string | null = null;
    let transcribeErr: unknown = null;
    try {
      spoken = await opts.transcribeAudio(wavBase64, "audio/wav");
    } catch (err) {
      transcribeErr = err;
    } finally {
      notifyCleanupOnce();
    }

    if (!aborted && isCurrent()) {
      if (transcribeErr !== null) {
        opts.onToast(formatVoiceTranscribeError(transcribeErr));
      } else if (spoken !== null) {
        const clean = spoken.trim();
        if (!clean) opts.onEmpty();
        else opts.onResult(clean);
      }
    }
    resolveDone();
  };

  const runStartup = async (): Promise<void> => {
    if (aborted) { notifyCleanupOnce(); resolveReady(false); resolveDone(); return; }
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

    let acquired: MediaStream;
    try {
      acquired = deps?.getUserMedia
        ? await deps.getUserMedia()
        : await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
    } catch (err) {
      notifyCleanupOnce();
      if (!aborted && isCurrent()) opts.onMicError(formatMicError(err));
      resolveReady(false); resolveDone(); return;
    }

    if (aborted || !isCurrent()) {
      stopStreamTracks(acquired);
      notifyCleanupOnce();
      resolveReady(false); resolveDone(); return;
    }
    mediaStream = acquired;

    let audioPipe: SingleLocalAudioPipeline;
    try {
      audioPipe = deps?.createAudioPipeline
        ? deps.createAudioPipeline(acquired)
        : createBrowserAudioPipeline(acquired);
    } catch (err) {
      clearAudioAndTimers();
      notifyCleanupOnce();
      if (!aborted && isCurrent()) opts.onMicError(formatMicError(err));
      resolveReady(false); resolveDone(); return;
    }
    pipeline = audioPipe;

    audioPipe.onAudioFrame(samples => {
      if (aborted || finishing) return;
      const pcm = int16ToPcmLeBytes(downsampleTo16kPcm16Le(samples, audioPipe.sampleRate));
      if (pcm.byteLength === 0) return;
      if (collectingSpeech) {
        speechChunks.push(pcm);
      } else {
        prebuffer.push(pcm);
        if (prebuffer.length > MAX_PREBUFFER_FRAMES) prebuffer.shift();
      }
    });

    const vadSamples = new Float32Array(audioPipe.analyserFftSize);
    let vadState = createVoicePauseDetectorState();
    let lastTick = nowMs();

    vadTimer = setIntervalFn(() => {
      if (aborted || finishing) return;
      if (!isCurrent()) { void abort("blur"); return; }
      const now = nowMs();
      const dt = Math.max(1, now - lastTick);
      lastTick = now;
      audioPipe.getTimeDomainSamples(vadSamples);
      const prevHeard = vadState.heardSpeech;
      const step = stepVoicePauseDetector(vadState, computePcmRms(vadSamples), dt, {
        silenceFinishMs: VOICE_MODE_TIMING.onnxSilenceFinishMs,
      });
      vadState = step.state;
      if (!prevHeard && vadState.heardSpeech) {
        collectingSpeech = true;
        for (const frame of prebuffer.splice(0)) speechChunks.push(frame);
      }
      if (step.decision === "finish") void finishInternal();
      else if (step.decision === "discard_silent") discardSilent();
    }, VOICE_VAD_CONFIG.sampleIntervalMs);

    maxTimer = setTimeoutFn(() => { void finishInternal(); }, VOICE_VAD_CONFIG.maxRecordMs);

    startedListening = true;
    if (!aborted && isCurrent()) opts.onListening();
    resolveReady(true);
  };

  void Promise.resolve().then(runStartup);

  return { ready, done, finish() { void finishInternal(); }, abort };
}

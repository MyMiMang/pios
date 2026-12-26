import type { VoiceLocalLocale, VoiceModeScope, VoiceModeStt } from "@pios/contracts";
import { normalizeAudioMime } from "./chat-format.ts";
import {
  VOICE_MODE_COMMAND_MAX_AUDIO_BYTES, VOICE_MODE_LOCAL_PCM_MAX_BYTES,
  VOICE_MODE_STOP_ONLY_MAX_AUDIO_BYTES, type VoiceLocalBridge,
} from "./voice-mode-client.ts";

export const VOICE_MODE_TIMING = {
  sampleIntervalMs: 20,
  rmsThreshold: 0.02,
  speechConfirmMs: 120,
  cloudSilenceFinishMs: 900,
  localSilenceFinishMs: 380,
  localFinalTimeoutMs: 800,
  localFinalPollMs: 40,
  maxUtteranceMs: 15_000,
  stopOnlyMaxUtteranceMs: 3_000,
  stopOnlyMinIntervalMs: 400,
  silentRollMs: 2_500,
  idleNoSpeechTimeoutMs: 60_000,
  sessionMaxMs: 600_000,
  keepaliveIntervalMs: 1_000,
  leaseTimeoutMs: 3_000,
  countdownMs: 2_000,
} as const;

export const VOICE_MODE_STOP_WORDS: ReadonlySet<string> = new Set([
  "停", "停止", "停下", "停一下", "取消", "别动", "住手", "取消操作",
  "算了", "别做了", "不要做了", "终止", "stop", "cancel",
]);

export function normalizeVoiceModeStopPhrase(text: string): string {
  const nfkc = text.normalize("NFKC").trim();
  const asciiLower = nfkc.replace(/[A-Z]/g, ch => ch.toLowerCase());
  return asciiLower.replace(/[。.!！?？,，、;；\s]+$/g, "");
}

export function isVoiceModeStopCommand(text: string, isFinal = true): boolean {
  if (!isFinal) return false;
  const normalized = normalizeVoiceModeStopPhrase(text);
  return normalized.length > 0 && VOICE_MODE_STOP_WORDS.has(normalized);
}

export function computeFloatPcmRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i] ?? 0;
    sum += s * s;
  }
  return Math.sqrt(sum / samples.length);
}

export function downsampleTo16kPcm16Le(samples: Float32Array, inputSampleRate: number): Int16Array {
  const targetRate = 16_000;
  if (samples.length === 0 || !Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    return new Int16Array(0);
  }
  if (Math.abs(inputSampleRate - targetRate) < 1) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
      out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    }
    return out;
  }
  const ratio = inputSampleRate / targetRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let acc = 0;
    for (let j = start; j < end; j += 1) acc += samples[j] ?? 0;
    const avg = acc / (end - start);
    const clamped = Math.max(-1, Math.min(1, avg));
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return out;
}

export function int16ToPcmLeBytes(pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(pcm.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < pcm.length; i += 1) {
    view.setInt16(i * 2, pcm[i] ?? 0, true);
  }
  return out;
}

export function splitPcmChunks(
  bytes: Uint8Array,
  maxBytes: number = VOICE_MODE_LOCAL_PCM_MAX_BYTES,
): readonly Uint8Array[] {
  const evenMax = Math.max(2, maxBytes - (maxBytes % 2));
  const usableLen = bytes.byteLength - (bytes.byteLength % 2);
  if (usableLen <= 0) return [];
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < usableLen; offset += evenMax) {
    const end = Math.min(usableLen, offset + evenMax);
    chunks.push(bytes.subarray(offset, end));
  }
  return chunks;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "";
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += 0x8000) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return btoa(parts.join(""));
}

export function arrayBufferToBase64(buf: ArrayBuffer): string {
  return bytesToBase64(new Uint8Array(buf));
}

export function stopStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try { track.stop(); } catch { /* ignore */ }
  }
}

export interface ContinuousVadState {
  readonly sessionElapsedMs: number;
  readonly idleMs: number;
  readonly utteranceMs: number;
  readonly speechRunMs: number;
  readonly silenceRunMs: number;
  readonly heardSpeech: boolean;
}

export type ContinuousVadDecision =
  | "continue"
  | "speech_started"
  | "utterance_end"
  | "utterance_too_long"
  | "idle_timeout"
  | "session_timeout";

export function createContinuousVadState(sessionElapsedMs = 0): ContinuousVadState {
  return {
    sessionElapsedMs,
    idleMs: 0,
    utteranceMs: 0,
    speechRunMs: 0,
    silenceRunMs: 0,
    heardSpeech: false,
  };
}

export function resetUtteranceVadState(state: ContinuousVadState): ContinuousVadState {
  return {
    sessionElapsedMs: state.sessionElapsedMs,
    idleMs: 0,
    utteranceMs: 0,
    speechRunMs: 0,
    silenceRunMs: 0,
    heardSpeech: false,
  };
}

export function stepContinuousVad(
  prev: ContinuousVadState,
  rms: number,
  dtMs: number,
  opts: {
    readonly silenceFinishMs: number;
    readonly maxUtteranceMs: number;
    readonly checkIdleTimeout: boolean;
  },
): { readonly state: ContinuousVadState; readonly decision: ContinuousVadDecision } {
  const dt = Math.max(0, dtMs);
  const sessionElapsedMs = prev.sessionElapsedMs + dt;
  const voiced = rms >= VOICE_MODE_TIMING.rmsThreshold;
  const speechRunMs = voiced ? prev.speechRunMs + dt : 0;
  const newlyHeard = !prev.heardSpeech && speechRunMs >= VOICE_MODE_TIMING.speechConfirmMs;
  const heardSpeech = prev.heardSpeech || newlyHeard;
  const utteranceMs = heardSpeech ? prev.utteranceMs + dt : 0;
  const silenceRunMs = heardSpeech ? (voiced ? 0 : prev.silenceRunMs + dt) : 0;
  const idleMs = heardSpeech || voiced ? 0 : prev.idleMs + dt;

  const next: ContinuousVadState = {
    sessionElapsedMs,
    idleMs,
    utteranceMs,
    speechRunMs,
    silenceRunMs,
    heardSpeech,
  };

  if (sessionElapsedMs >= VOICE_MODE_TIMING.sessionMaxMs) {
    return { state: next, decision: "session_timeout" };
  }
  if (heardSpeech && utteranceMs > opts.maxUtteranceMs) {
    return { state: resetUtteranceVadState(next), decision: "utterance_too_long" };
  }
  if (heardSpeech && silenceRunMs >= opts.silenceFinishMs) {
    return { state: resetUtteranceVadState(next), decision: "utterance_end" };
  }
  if (!heardSpeech && opts.checkIdleTimeout && idleMs >= VOICE_MODE_TIMING.idleNoSpeechTimeoutMs) {
    return { state: next, decision: "idle_timeout" };
  }
  if (newlyHeard) return { state: next, decision: "speech_started" };
  return { state: next, decision: "continue" };
}

export interface LocalStreamingSession {
  pushPcm(bytes: Uint8Array): Promise<void>;
  finalize(): Promise<string>;
  abort(): Promise<void>;
}

export function createLocalStreamingSession(opts: {
  readonly bridge: VoiceLocalBridge;
  readonly scope: VoiceModeScope;
  readonly locale: VoiceLocalLocale;
  readonly onPartial?: ((text: string) => void) | undefined;
  readonly finalTimeoutMs?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly sleepMs?: ((ms: number) => Promise<void>) | undefined;
}): LocalStreamingSession {
  let captureId: string | null = null;
  let seq = 0;
  let aborted = false;
  let closed = false;
  let queue: Promise<void> = Promise.resolve();
  let lastFinal: string | null = null;
  let failedErr: unknown = null;

  const finalTimeoutMs = opts.finalTimeoutMs ?? VOICE_MODE_TIMING.localFinalTimeoutMs;
  const pollIntervalMs = opts.pollIntervalMs ?? VOICE_MODE_TIMING.localFinalPollMs;
  const nowMs = opts.nowMs ?? (() => Date.now());
  const sleepMs = opts.sleepMs ?? (ms => new Promise(resolve => { setTimeout(resolve, ms); }));

  const ensureBegin = async (): Promise<string | null> => {
    if (aborted || closed) return null;
    if (captureId) return captureId;
    const res = await opts.bridge.begin(opts.scope, opts.locale);
    if (aborted || closed) {
      void opts.bridge.end(opts.scope, res.captureId).catch(() => {});
      return null;
    }
    captureId = res.captureId;
    return captureId;
  };

  const endSafely = async (): Promise<void> => {
    const id = captureId;
    captureId = null;
    closed = true;
    if (id) {
      await opts.bridge.end(opts.scope, id).catch(() => {});
    }
  };

  return {
    pushPcm(bytes: Uint8Array): Promise<void> {
      const chunks = splitPcmChunks(bytes, VOICE_MODE_LOCAL_PCM_MAX_BYTES).map(c => new Uint8Array(c));
      if (chunks.length === 0 || aborted || closed) return Promise.resolve();
      queue = queue.then(async () => {
        if (aborted || closed || failedErr) return;
        try {
          const id = await ensureBegin();
          if (!id) return;
          for (const chunk of chunks) {
            if (aborted || closed) return;
            seq += 1;
            const reply = await opts.bridge.push({
              scope: opts.scope,
              captureId: id,
              seq,
              pcmBase64: bytesToBase64(chunk),
              finalize: false,
            });
            if (reply.partial && !aborted) opts.onPartial?.(reply.partial);
            if (reply.final !== null) lastFinal = reply.final;
            if (reply.done) {
              closed = true;
              return;
            }
          }
        } catch (err) {
          failedErr = err;
          await endSafely();
        }
      });
      return queue;
    },

    async finalize(): Promise<string> {
      await queue;
      if (failedErr) {
        const err = failedErr;
        await endSafely();
        throw err;
      }
      if (aborted) {
        await endSafely();
        return "";
      }
      const id = captureId;
      if (!id) {
        closed = true;
        return lastFinal ?? "";
      }
      try {
        seq += 1;
        let reply = await opts.bridge.push({
          scope: opts.scope,
          captureId: id,
          seq,
          pcmBase64: "",
          finalize: true,
        });
        if (reply.partial && !aborted) opts.onPartial?.(reply.partial);
        if (reply.final !== null) lastFinal = reply.final;
        const deadline = nowMs() + finalTimeoutMs;
        while (!aborted && !reply.done && nowMs() < deadline) {
          await sleepMs(pollIntervalMs);
          if (aborted) break;
          seq += 1;
          reply = await opts.bridge.push({
            scope: opts.scope,
            captureId: id,
            seq,
            pcmBase64: "",
            finalize: false,
          });
          if (reply.partial && !aborted) opts.onPartial?.(reply.partial);
          if (reply.final !== null) lastFinal = reply.final;
        }
        return aborted ? "" : (lastFinal ?? "");
      } finally {
        await endSafely();
      }
    },

    async abort(): Promise<void> {
      aborted = true;
      await queue.catch(() => {});
      await endSafely();
    },
  };
}

export type ContinuousListenMode = "command" | "stop_only" | "paused";

export interface ContinuousMicCallbacks {
  readonly onReady: () => void;
  readonly onSpeechStart: (mode: "command" | "stop_only") => void;
  readonly onCloudUtterance: (payload: {
    readonly purpose: "command" | "stop_only";
    readonly audioBase64: string;
    readonly mediaType: string;
  }) => void;
  readonly onLocalPartial?: ((text: string) => void) | undefined;
  readonly onLocalFinal: (payload: {
    readonly purpose: "command" | "stop_only";
    readonly text: string;
  }) => void;
  readonly onUtteranceTooLong: () => void;
  readonly onIdleTimeout: () => void;
  readonly onSessionTimeout: () => void;
  readonly onError: (err: unknown) => void;
}

export interface ContinuousMicController {
  start(): Promise<boolean>;
  setListenMode(mode: ContinuousListenMode): void;
  finishCurrentUtterance(): void;
  stop(): void;
}

const PREFERRED_CLOUD_MIMES = ["audio/webm", "audio/mp4", "audio/ogg"] as const;

export function createContinuousMicController(opts: {
  readonly stt: VoiceModeStt;
  readonly scope: VoiceModeScope;
  readonly locale: VoiceLocalLocale;
  readonly localBridge: VoiceLocalBridge;
  readonly callbacks: ContinuousMicCallbacks;
}): ContinuousMicController {
  let disposed = false;
  let listenMode: ContinuousListenMode = "command";
  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let processorNode: ScriptProcessorNode | null = null;
  let silentGain: GainNode | null = null;
  let vadTimer: number | null = null;
  let recorder: MediaRecorder | null = null;
  let recorderStartedAt = 0;
  let discardRecorder = false;
  let localSession: LocalStreamingSession | null = null;
  let localPcmBacklog: Uint8Array[] = [];
  let activePurpose: "command" | "stop_only" = "command";
  let lastStopOnlyAt = 0;
  let vadState = createContinuousVadState(0);

  const nowMono = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

  const abortLocalSession = () => {
    const cur = localSession;
    localSession = null;
    localPcmBacklog = [];
    if (cur) void cur.abort().catch(() => {});
  };

  const stopRecorder = (discard: boolean) => {
    discardRecorder = discard;
    const rec = recorder;
    recorder = null;
    if (rec && rec.state !== "inactive") {
      try { rec.stop(); } catch { /* ignore */ }
    }
  };

  const startFreshCloudRecorder = () => {
    if (disposed || !stream || opts.stt !== "openai_compat" || listenMode === "paused") return;
    if (typeof MediaRecorder === "undefined") return;
    stopRecorder(true);
    try {
      const mime = PREFERRED_CLOUD_MIMES.find(m => MediaRecorder.isTypeSupported(m));
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      const localChunks: Blob[] = [];
      recorder = rec;
      recorderStartedAt = nowMono();
      discardRecorder = false;
      const purposeAtStart: "command" | "stop_only" = listenMode === "stop_only" ? "stop_only" : "command";
      rec.ondataavailable = ev => { if (ev.data.size > 0) localChunks.push(ev.data); };
      rec.onerror = () => { if (!disposed) opts.callbacks.onError(new Error("capture_error")); };
      rec.onstop = () => {
        const shouldDiscard = discardRecorder;
        const resolvedMime = normalizeAudioMime(rec.mimeType || mime || "audio/webm");
        if (disposed || shouldDiscard || localChunks.length === 0) return;
        const maxBytes = purposeAtStart === "stop_only"
          ? VOICE_MODE_STOP_ONLY_MAX_AUDIO_BYTES
          : VOICE_MODE_COMMAND_MAX_AUDIO_BYTES;
        void new Blob(localChunks, { type: resolvedMime }).arrayBuffer().then(buf => {
          if (disposed || buf.byteLength === 0 || buf.byteLength > maxBytes) return;
          opts.callbacks.onCloudUtterance({
            purpose: purposeAtStart,
            audioBase64: arrayBufferToBase64(buf),
            mediaType: resolvedMime,
          });
        }).catch(() => {});
      };
      rec.start();
    } catch (err) {
      opts.callbacks.onError(err);
    }
  };

  const finalizeUtterance = () => {
    if (disposed || listenMode === "paused") return;
    if (listenMode === "stop_only") {
      const now = nowMono();
      if (now - lastStopOnlyAt < VOICE_MODE_TIMING.stopOnlyMinIntervalMs) {
        if (opts.stt === "openai_compat") startFreshCloudRecorder();
        else abortLocalSession();
        return;
      }
      lastStopOnlyAt = now;
    }
    if (opts.stt === "openai_compat") {
      stopRecorder(false);
      startFreshCloudRecorder();
      return;
    }
    const cur = localSession;
    const purpose = activePurpose;
    localSession = null;
    localPcmBacklog = [];
    if (!cur) return;
    void cur.finalize()
      .then(text => { if (!disposed) opts.callbacks.onLocalFinal({ purpose, text }); })
      .catch(err => { if (!disposed) opts.callbacks.onError(err); });
  };

  const cleanup = () => {
    disposed = true;
    if (vadTimer !== null && typeof window !== "undefined") {
      window.clearInterval(vadTimer);
      vadTimer = null;
    }
    stopRecorder(true);
    abortLocalSession();
    if (processorNode) {
      processorNode.onaudioprocess = null;
      try { processorNode.disconnect(); } catch { /* ignore */ }
      processorNode = null;
    }
    if (silentGain) { try { silentGain.disconnect(); } catch { /* ignore */ } silentGain = null; }
    if (sourceNode) { try { sourceNode.disconnect(); } catch { /* ignore */ } sourceNode = null; }
    if (audioCtx) { const ctx = audioCtx; audioCtx = null; void ctx.close().catch(() => {}); }
    stopStreamTracks(stream);
    stream = null;
  };

  return {
    async start(): Promise<boolean> {
      if (disposed) return false;
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        opts.callbacks.onError({ name: "NotSupportedError" });
        return false;
      }
      if (opts.stt === "openai_compat" && typeof MediaRecorder === "undefined") {
        opts.callbacks.onError({ name: "NotSupportedError" });
        return false;
      }
      let acquired: MediaStream;
      try {
        acquired = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch (err) {
        if (!disposed) opts.callbacks.onError(err);
        return false;
      }
      if (disposed) {
        stopStreamTracks(acquired);
        return false;
      }
      stream = acquired;
      for (const track of acquired.getTracks()) {
        track.addEventListener("ended", () => {
          if (!disposed) opts.callbacks.onError(new Error("mic_unavailable"));
        }, { once: true });
      }
      const win = typeof window !== "undefined" ? window : undefined;
      const Ctor = win
        ? (win.AudioContext ?? (win as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;
      if (typeof Ctor !== "function") {
        cleanup();
        opts.callbacks.onError({ name: "NotSupportedError" });
        return false;
      }
      try {
        const ctx = new Ctor();
        audioCtx = ctx;
        const src = ctx.createMediaStreamSource(acquired);
        sourceNode = src;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        src.connect(analyser);

        if (opts.stt === "local_streaming" && typeof ctx.createScriptProcessor === "function") {
          const proc = ctx.createScriptProcessor(2048, 1, 1);
          const gain = ctx.createGain();
          gain.gain.value = 0;
          processorNode = proc;
          silentGain = gain;
          proc.onaudioprocess = ev => {
            if (disposed || listenMode === "paused") return;
            const input = ev.inputBuffer.getChannelData(0);
            const pcmBytes = int16ToPcmLeBytes(downsampleTo16kPcm16Le(input, ctx.sampleRate));
            if (localSession) {
              void localSession.pushPcm(pcmBytes);
            } else {
              localPcmBacklog.push(pcmBytes);
              if (localPcmBacklog.length > 4) localPcmBacklog.shift();
            }
          };
          src.connect(proc);
          proc.connect(gain);
          gain.connect(ctx.destination);
        }

        if (opts.stt === "openai_compat") startFreshCloudRecorder();

        const samples = new Float32Array(analyser.fftSize);
        let lastTick = nowMono();
        vadTimer = win!.setInterval(() => {
          if (disposed) return;
          const now = nowMono();
          const dt = Math.max(1, now - lastTick);
          lastTick = now;
          if (listenMode === "paused") {
            vadState = { ...vadState, sessionElapsedMs: vadState.sessionElapsedMs + dt };
            if (vadState.sessionElapsedMs >= VOICE_MODE_TIMING.sessionMaxMs) {
              opts.callbacks.onSessionTimeout();
            }
            return;
          }
          analyser.getFloatTimeDomainData(samples);
          const rms = computeFloatPcmRms(samples);
          const isStop = listenMode === "stop_only";
          const step = stepContinuousVad(vadState, rms, dt, {
            silenceFinishMs: opts.stt === "local_streaming"
              ? VOICE_MODE_TIMING.localSilenceFinishMs
              : VOICE_MODE_TIMING.cloudSilenceFinishMs,
            maxUtteranceMs: isStop ? VOICE_MODE_TIMING.stopOnlyMaxUtteranceMs : VOICE_MODE_TIMING.maxUtteranceMs,
            checkIdleTimeout: !isStop,
          });
          vadState = step.state;
          if (step.decision === "session_timeout") { opts.callbacks.onSessionTimeout(); return; }
          if (step.decision === "idle_timeout") { opts.callbacks.onIdleTimeout(); return; }
          if (step.decision === "utterance_too_long") {
            if (opts.stt === "openai_compat") startFreshCloudRecorder();
            else abortLocalSession();
            opts.callbacks.onUtteranceTooLong();
            return;
          }
          if (step.decision === "speech_started") {
            activePurpose = isStop ? "stop_only" : "command";
            if (opts.stt === "local_streaming" && !localSession) {
              const sess = createLocalStreamingSession({
                bridge: opts.localBridge,
                scope: opts.scope,
                locale: opts.locale,
                onPartial: text => opts.callbacks.onLocalPartial?.(text),
              });
              localSession = sess;
              const buffered = localPcmBacklog.splice(0);
              for (const b of buffered) void sess.pushPcm(b);
            }
            opts.callbacks.onSpeechStart(activePurpose);
            return;
          }
          if (step.decision === "utterance_end") {
            finalizeUtterance();
            return;
          }
          if (
            opts.stt === "openai_compat"
            && !vadState.heardSpeech
            && recorder
            && now - recorderStartedAt >= VOICE_MODE_TIMING.silentRollMs
          ) {
            startFreshCloudRecorder();
          }
        }, VOICE_MODE_TIMING.sampleIntervalMs);

        opts.callbacks.onReady();
        return true;
      } catch (err) {
        cleanup();
        opts.callbacks.onError(err);
        return false;
      }
    },

    setListenMode(mode: ContinuousListenMode) {
      if (disposed || listenMode === mode) return;
      listenMode = mode;
      vadState = resetUtteranceVadState(vadState);
      if (mode === "paused") {
        stopRecorder(true);
        abortLocalSession();
      } else if (opts.stt === "openai_compat") {
        startFreshCloudRecorder();
      } else {
        abortLocalSession();
      }
    },

    finishCurrentUtterance() {
      if (disposed || !vadState.heardSpeech) return;
      vadState = resetUtteranceVadState(vadState);
      finalizeUtterance();
    },

    stop() {
      cleanup();
    },
  };
}

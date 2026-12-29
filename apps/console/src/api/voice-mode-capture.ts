import type { LocalAsrModelId, VoiceLocalLocale, VoiceModeScope, VoiceModeStt } from "@pios/contracts";
import { normalizeAudioMime } from "./chat-format.ts";
import type { VoiceLocalEngine } from "./native-bridge.ts";
import {
  arrayBufferToBase64, bytesToBase64, computeFloatPcmRms, createContinuousVadState,
  downsampleTo16kPcm16Le, encodePcm16WavBase64, int16ToPcmLeBytes, resetUtteranceVadState, splitPcmChunks,
  stepContinuousVad, stopStreamTracks, VOICE_MODE_TIMING,
} from "./voice-mode-audio.ts";
import {
  VOICE_MODE_COMMAND_MAX_AUDIO_BYTES, VOICE_MODE_LOCAL_PCM_MAX_BYTES,
  VOICE_MODE_STOP_ONLY_MAX_AUDIO_BYTES, type VoiceLocalBridge,
} from "./voice-mode-client.ts";

export {
  arrayBufferToBase64, bytesToBase64, computeFloatPcmRms, createContinuousVadState,
  downsampleTo16kPcm16Le, encodePcm16WavBase64, int16ToPcmLeBytes, isVoiceModeStopCommand,
  normalizeVoiceModeStopPhrase, resetUtteranceVadState, splitPcmChunks, stepContinuousVad,
  stopStreamTracks, VOICE_MODE_STOP_WORDS, VOICE_MODE_TIMING,
  type ContinuousVadDecision, type ContinuousVadState,
} from "./voice-mode-audio.ts";

export interface LocalStreamingSession {
  pushPcm(bytes: Uint8Array): Promise<void>;
  finalize(): Promise<string>;
  abort(): Promise<void>;
}

export function createLocalStreamingSession(opts: {
  readonly bridge: VoiceLocalBridge;
  readonly scope: VoiceModeScope;
  readonly locale: VoiceLocalLocale;
  readonly engine?: VoiceLocalEngine | undefined;
  readonly model?: LocalAsrModelId | undefined;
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
    const res = opts.engine !== undefined || opts.model !== undefined
      ? await opts.bridge.begin(opts.scope, opts.locale, opts.engine, opts.model)
      : await opts.bridge.begin(opts.scope, opts.locale);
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
    if (id) await opts.bridge.end(opts.scope, id).catch(() => {});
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
              scope: opts.scope, captureId: id, seq, pcmBase64: bytesToBase64(chunk), finalize: false,
            });
            if (reply.partial && !aborted) opts.onPartial?.(reply.partial);
            if (reply.final !== null) lastFinal = reply.final;
            if (reply.done) { closed = true; return; }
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
      if (aborted) { await endSafely(); return ""; }
      const id = captureId;
      if (!id) { closed = true; return lastFinal ?? ""; }
      try {
        seq += 1;
        let reply = await opts.bridge.push({
          scope: opts.scope, captureId: id, seq, pcmBase64: "", finalize: true,
        });
        if (reply.partial && !aborted) opts.onPartial?.(reply.partial);
        if (reply.final !== null) lastFinal = reply.final;
        const deadline = nowMs() + finalTimeoutMs;
        while (!aborted && !reply.done && nowMs() < deadline) {
          await sleepMs(pollIntervalMs);
          if (aborted) break;
          seq += 1;
          reply = await opts.bridge.push({
            scope: opts.scope, captureId: id, seq, pcmBase64: "", finalize: false,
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

interface ActiveRecorderHandle {
  readonly rec: MediaRecorder;
  readonly markDiscard: (value: boolean) => void;
}

const PREFERRED_CLOUD_MIMES = ["audio/webm", "audio/mp4", "audio/ogg"] as const;

export function createContinuousMicController(opts: {
  readonly stt: VoiceModeStt;
  readonly scope: VoiceModeScope;
  readonly locale: VoiceLocalLocale;
  readonly localAsrModel?: LocalAsrModelId | undefined;
  readonly useOnnxStreaming?: boolean | undefined;
  readonly preferWavCapture?: boolean | undefined;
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
  let activeRecorder: ActiveRecorderHandle | null = null;
  let recorderStartedAt = 0;
  let localSession: LocalStreamingSession | null = null;
  let localPcmBacklog: Uint8Array[] = [];
  let onnxChunks: Uint8Array[] = [];
  let onnxCollecting = false;
  const usePcmWavCloud = opts.stt === "openai_compat" && opts.preferWavCapture === true;
  const usesMediaRecorder = opts.stt === "openai_compat" && !usePcmWavCloud;
  const usesPcmWavUtterance = opts.stt === "local_onnx" || usePcmWavCloud;
  let onnxStreamingActive = opts.stt === "local_onnx" && opts.useOnnxStreaming === true;
  let activePurpose: "command" | "stop_only" = "command";
  let lastStopOnlyAt = 0;
  let vadState = createContinuousVadState(0);

  const nowMono = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const prebufferMaxFrames = usesPcmWavUtterance ? 6 : 4;
  const emitOnnxWav = (chunks: Uint8Array[], purpose: "command" | "stop_only") => {
    let pcmBytesLen = 0;
    for (const c of chunks) pcmBytesLen += c.byteLength;
    if (pcmBytesLen <= 0) return;
    const maxBytes = purpose === "stop_only"
      ? VOICE_MODE_STOP_ONLY_MAX_AUDIO_BYTES
      : VOICE_MODE_COMMAND_MAX_AUDIO_BYTES;
    if (44 + pcmBytesLen > maxBytes) return;
    opts.callbacks.onCloudUtterance({
      purpose,
      audioBase64: encodePcm16WavBase64(chunks, 16_000),
      mediaType: "audio/wav",
    });
  };

  const clearOnnxBuffers = () => {
    onnxCollecting = false;
    onnxChunks = [];
    localPcmBacklog = [];
  };

  const abortLocalSession = () => {
    const cur = localSession;
    localSession = null;
    localPcmBacklog = [];
    if (cur) void cur.abort().catch(() => {});
  };

  const stopRecorder = (discard: boolean) => {
    const handle = activeRecorder;
    activeRecorder = null;
    if (!handle) return;
    handle.markDiscard(discard);
    if (handle.rec.state !== "inactive") {
      try { handle.rec.stop(); } catch { /* ignore */ }
    }
  };

  const startFreshCloudRecorder = () => {
    if (disposed || !stream || !usesMediaRecorder || listenMode === "paused") return;
    if (typeof MediaRecorder === "undefined") return;
    stopRecorder(true);
    try {
      const mime = PREFERRED_CLOUD_MIMES.find(m => MediaRecorder.isTypeSupported(m));
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      const localChunks: Blob[] = [];
      let discardThis = false;
      const handle: ActiveRecorderHandle = { rec, markDiscard: value => { discardThis = value; } };
      activeRecorder = handle;
      recorderStartedAt = nowMono();
      const purposeAtStart: "command" | "stop_only" = listenMode === "stop_only" ? "stop_only" : "command";
      rec.ondataavailable = ev => { if (ev.data.size > 0) localChunks.push(ev.data); };
      rec.onerror = () => { if (!disposed) opts.callbacks.onError(new Error("capture_error")); };
      rec.onstop = () => {
        const resolvedMime = normalizeAudioMime(rec.mimeType || mime || "audio/webm");
        if (disposed || discardThis || localChunks.length === 0) return;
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
        if (usesMediaRecorder) startFreshCloudRecorder();
        else if (usesPcmWavUtterance) clearOnnxBuffers();
        else abortLocalSession();
        return;
      }
      lastStopOnlyAt = now;
    }
    if (usesMediaRecorder) {
      stopRecorder(false);
      startFreshCloudRecorder();
      return;
    }
    if (usesPcmWavUtterance) {
      const chunks = onnxChunks.splice(0);
      const purpose = activePurpose;
      onnxCollecting = false;
      localPcmBacklog = [];
      if (onnxStreamingActive && localSession) {
        const cur = localSession;
        localSession = null;
        void cur.finalize()
          .then(text => { if (!disposed) opts.callbacks.onLocalFinal({ purpose, text }); })
          .catch(() => { if (!disposed) { onnxStreamingActive = false; emitOnnxWav(chunks, purpose); } });
        return;
      }
      emitOnnxWav(chunks, purpose);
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
    clearOnnxBuffers();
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
      if (usesMediaRecorder && typeof MediaRecorder === "undefined") {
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

        const needsPcmCapture = opts.stt === "local_streaming" || opts.stt === "local_onnx" || usePcmWavCloud;
        if (needsPcmCapture && typeof ctx.createScriptProcessor !== "function") {
          cleanup();
          opts.callbacks.onError({ name: "NotSupportedError" });
          return false;
        }
        if (needsPcmCapture && typeof ctx.createScriptProcessor === "function") {
          const proc = ctx.createScriptProcessor(2048, 1, 1);
          const gain = ctx.createGain();
          gain.gain.value = 0;
          processorNode = proc;
          silentGain = gain;
          proc.onaudioprocess = ev => {
            if (disposed || listenMode === "paused") return;
            const input = ev.inputBuffer.getChannelData(0);
            const pcmBytes = int16ToPcmLeBytes(downsampleTo16kPcm16Le(input, ctx.sampleRate));
            if (pcmBytes.byteLength === 0) return;
            if (usesPcmWavUtterance) {
              if (onnxCollecting) {
                onnxChunks.push(pcmBytes);
                if (onnxStreamingActive && localSession) void localSession.pushPcm(pcmBytes);
              } else {
                localPcmBacklog.push(pcmBytes);
                if (localPcmBacklog.length > prebufferMaxFrames) localPcmBacklog.shift();
              }
              return;
            }
            if (localSession) {
              void localSession.pushPcm(pcmBytes);
            } else {
              localPcmBacklog.push(pcmBytes);
              if (localPcmBacklog.length > prebufferMaxFrames) localPcmBacklog.shift();
            }
          };
          src.connect(proc);
          proc.connect(gain);
          gain.connect(ctx.destination);
        }

        if (usesMediaRecorder) startFreshCloudRecorder();

        const samples = new Float32Array(analyser.fftSize);
        let lastTick = nowMono();
        vadTimer = win!.setInterval(() => {
          if (disposed) return;
          const now = nowMono();
          const dt = Math.max(1, now - lastTick);
          lastTick = now;
          if (listenMode === "paused") {
            vadState = { ...vadState, sessionElapsedMs: vadState.sessionElapsedMs + dt };
            if (vadState.sessionElapsedMs >= VOICE_MODE_TIMING.sessionMaxMs) opts.callbacks.onSessionTimeout();
            return;
          }
          analyser.getFloatTimeDomainData(samples);
          const isStop = listenMode === "stop_only";
          const step = stepContinuousVad(vadState, computeFloatPcmRms(samples), dt, {
            silenceFinishMs: opts.stt === "local_streaming"
              ? VOICE_MODE_TIMING.localSilenceFinishMs
              : opts.stt === "local_onnx"
                ? VOICE_MODE_TIMING.onnxSilenceFinishMs
                : VOICE_MODE_TIMING.cloudSilenceFinishMs,
            maxUtteranceMs: isStop ? VOICE_MODE_TIMING.stopOnlyMaxUtteranceMs : VOICE_MODE_TIMING.maxUtteranceMs,
            checkIdleTimeout: !isStop,
          });
          vadState = step.state;
          if (step.decision === "session_timeout") { opts.callbacks.onSessionTimeout(); return; }
          if (step.decision === "idle_timeout") { opts.callbacks.onIdleTimeout(); return; }
          if (step.decision === "utterance_too_long") {
            if (usesMediaRecorder) startFreshCloudRecorder();
            else if (usesPcmWavUtterance) { clearOnnxBuffers(); abortLocalSession(); }
            else abortLocalSession();
            opts.callbacks.onUtteranceTooLong();
            return;
          }
          if (step.decision === "speech_started") {
            activePurpose = isStop ? "stop_only" : "command";
            if (usesPcmWavUtterance) {
              onnxCollecting = true;
              const backlog = localPcmBacklog.splice(0);
              onnxChunks = [...backlog];
              if (onnxStreamingActive && !localSession) {
                const sess = createLocalStreamingSession({
                  bridge: opts.localBridge,
                  scope: opts.scope,
                  locale: opts.locale,
                  engine: "local_onnx",
                  model: opts.localAsrModel,
                  onPartial: text => opts.callbacks.onLocalPartial?.(text),
                });
                localSession = sess;
                for (const b of backlog) void sess.pushPcm(b);
              }
            } else if (opts.stt === "local_streaming" && !localSession) {
              const sess = createLocalStreamingSession({
                bridge: opts.localBridge,
                scope: opts.scope,
                locale: opts.locale,
                onPartial: text => opts.callbacks.onLocalPartial?.(text),
              });
              localSession = sess;
              for (const b of localPcmBacklog.splice(0)) void sess.pushPcm(b);
            }
            opts.callbacks.onSpeechStart(activePurpose);
            return;
          }
          if (step.decision === "utterance_end") { finalizeUtterance(); return; }
          if (
            usesMediaRecorder && !vadState.heardSpeech && activeRecorder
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
        clearOnnxBuffers();
        abortLocalSession();
      } else if (usesMediaRecorder) {
        startFreshCloudRecorder();
      } else if (usesPcmWavUtterance) {
        clearOnnxBuffers();
        abortLocalSession();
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

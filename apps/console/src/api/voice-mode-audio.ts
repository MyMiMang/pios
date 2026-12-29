import { VOICE_MODE_LOCAL_PCM_MAX_BYTES } from "./voice-mode-client.ts";

export const VOICE_MODE_TIMING = {
  sampleIntervalMs: 20,
  rmsThreshold: 0.02,
  speechConfirmMs: 120,
  cloudSilenceFinishMs: 1150,
  onnxSilenceFinishMs: 1050,
  localSilenceFinishMs: 650,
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
  "停", "停止", "停下", "取消", "别动", "住手", "取消操作", "stop", "cancel",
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

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) target[offset + i] = text.charCodeAt(i);
}

/** Pack 16-bit signed little-endian mono PCM chunks into a standard 44-byte RIFF/WAVE base64 payload. */
export function encodePcm16WavBase64(chunks: readonly Uint8Array[], sampleRate = 16_000): string {
  let rawBytes = 0;
  for (const chunk of chunks) rawBytes += chunk.byteLength;
  const dataSize = rawBytes - (rawBytes % 2);
  const out = new Uint8Array(44 + dataSize);
  const view = new DataView(out.buffer);
  const rate = Math.max(8_000, Math.round(Number.isFinite(sampleRate) ? sampleRate : 16_000));
  writeAscii(out, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(out, 8, "WAVE");
  writeAscii(out, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(out, 36, "data");
  view.setUint32(40, dataSize, true);
  let pos = 44;
  let remaining = dataSize;
  for (const chunk of chunks) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, chunk.byteLength);
    out.set(chunk.subarray(0, take), pos);
    pos += take;
    remaining -= take;
  }
  return bytesToBase64(out);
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

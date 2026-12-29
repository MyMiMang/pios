import type {
  LocalAsrModelId, SegmentId, VoiceLocalLocale, VoiceModeCapturePhase, VoiceModeReplies, VoiceModeScope,
  VoiceModeSend, VoiceModeStopWhy, VoiceModeStt,
} from "@pios/contracts";
import { ConsoleApiError } from "./ipc-errors.ts";
import {
  voiceLocalBegin, voiceLocalEnd, voiceLocalProbe, voiceLocalPush,
  type VoiceLocalAck, type VoiceLocalCaptureReply, type VoiceLocalEngine,
  type VoiceLocalProbeReply, type VoiceLocalPushReply,
} from "./native-bridge.ts";
import type { Phase3Transport } from "./phase3-types.ts";

export const VOICE_MODE_LOCAL_PCM_MAX_BYTES = 2560;
export const VOICE_MODE_SUBMIT_MAX_CHARS = 2000;
export const VOICE_MODE_SUBMIT_MAX_UTF8_BYTES = 8192;
export const VOICE_MODE_COMMAND_MAX_AUDIO_BYTES = 4 * 1024 * 1024;
export const VOICE_MODE_STOP_ONLY_MAX_AUDIO_BYTES = 1024 * 1024;

export interface VoiceLocalBridge {
  probe(
    scope: VoiceModeScope,
    locale: VoiceLocalLocale,
    engine?: VoiceLocalEngine,
    model?: LocalAsrModelId,
  ): Promise<VoiceLocalProbeReply>;
  begin(
    scope: VoiceModeScope,
    locale: VoiceLocalLocale,
    engine?: VoiceLocalEngine,
    model?: LocalAsrModelId,
  ): Promise<VoiceLocalCaptureReply>;
  push(input: {
    readonly scope: VoiceModeScope;
    readonly captureId: string;
    readonly seq: number;
    readonly pcmBase64: string;
    readonly finalize: boolean;
  }): Promise<VoiceLocalPushReply>;
  end(scope: VoiceModeScope, captureId: string): Promise<VoiceLocalAck>;
}

export interface VoiceModeClient {
  readonly hasBackend: boolean;
  start(input: {
    readonly segmentId: SegmentId;
    readonly stt: VoiceModeStt;
    readonly send: VoiceModeSend;
  }): Promise<VoiceModeReplies["voice.mode.start"]>;
  keepalive(scope: VoiceModeScope): Promise<VoiceModeReplies["voice.mode.keepalive"]>;
  capture(
    input: VoiceModeScope & { readonly phase: VoiceModeCapturePhase; readonly utteranceId: string | null },
  ): Promise<VoiceModeReplies["voice.mode.capture"]>;
  transcribe(
    input: VoiceModeScope & {
      readonly utteranceId: string;
      readonly purpose: "command" | "stop_only";
      readonly audioBase64: string;
      readonly mediaType: string;
    },
  ): Promise<VoiceModeReplies["voice.mode.transcribe"]>;
  submit(
    input: VoiceModeScope & { readonly utteranceId: string; readonly text: string },
  ): Promise<VoiceModeReplies["voice.mode.submit"]>;
  stop(
    input: VoiceModeScope & { readonly why: VoiceModeStopWhy },
  ): Promise<VoiceModeReplies["voice.mode.stop"]>;
  status(scope: VoiceModeScope): Promise<VoiceModeReplies["voice.mode.status"]>;
  readonly local: VoiceLocalBridge;
}

const DEFAULT_LOCAL_BRIDGE: VoiceLocalBridge = {
  probe: voiceLocalProbe,
  begin: voiceLocalBegin,
  push: voiceLocalPush,
  end: voiceLocalEnd,
};

export function generateVoiceUuid(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") {
    return c.randomUUID().toLowerCase();
  }
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = (Date.now() + i * 31) & 0xff;
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).byteLength;
  return unescape(encodeURIComponent(text)).length;
}

export function isValidVoiceSubmitText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > VOICE_MODE_SUBMIT_MAX_CHARS) return false;
  if (/[\uD800-\uDFFF]/u.test(trimmed)) return false;
  return utf8ByteLength(trimmed) <= VOICE_MODE_SUBMIT_MAX_UTF8_BYTES;
}

export function extractVoiceLocalErrorReason(err: unknown): string {
  if (typeof err === "string" && err.trim()) return err.trim();
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === "object" && err !== null && "message" in err && typeof err.message === "string" && err.message.trim()) {
    return err.message.trim();
  }
  return "local_unavailable";
}

function readVoiceErrorField(err: object, key: "code" | "reason"): string | null {
  if (key === "code" && "code" in err && typeof err.code === "string") {
    const trimmed = err.code.trim();
    return trimmed ? trimmed.toLowerCase() : null;
  }
  if (key === "reason" && "reason" in err && typeof err.reason === "string") {
    const trimmed = err.reason.trim();
    return trimmed ? trimmed.toLowerCase() : null;
  }
  return null;
}

export function extractVoiceErrorCode(err: unknown): string | null {
  if (err instanceof ConsoleApiError) {
    const code = err.code.trim().toLowerCase();
    return code || (err.reason?.trim().toLowerCase() ?? null);
  }
  if (typeof err === "object" && err !== null) {
    return readVoiceErrorField(err, "code") ?? readVoiceErrorField(err, "reason");
  }
  return null;
}

export function hasVoiceErrorCode(err: unknown, expected: string): boolean {
  const target = expected.trim().toLowerCase();
  if (!target) return false;
  if (err instanceof ConsoleApiError) {
    return err.code.trim().toLowerCase() === target
      || err.reason?.trim().toLowerCase() === target;
  }
  if (typeof err === "object" && err !== null) {
    return readVoiceErrorField(err, "code") === target
      || readVoiceErrorField(err, "reason") === target;
  }
  return false;
}

export function isVoiceModeBusyError(err: unknown): boolean {
  return hasVoiceErrorCode(err, "busy");
}

function requireFn<T>(fn: T | undefined, name: string): T {
  if (typeof fn !== "function") throw new Error(`voice_mode_transport_missing:${name}`);
  return fn;
}

export function createVoiceModeClient(
  transport: Phase3Transport | null,
  localBridge: VoiceLocalBridge = DEFAULT_LOCAL_BRIDGE,
): VoiceModeClient {
  const hasBackend = Boolean(
    transport
    && typeof transport.voiceModeStart === "function"
    && typeof transport.voiceModeKeepalive === "function"
    && typeof transport.voiceModeCapture === "function"
    && typeof transport.voiceModeTranscribe === "function"
    && typeof transport.voiceModeSubmit === "function"
    && typeof transport.voiceModeStop === "function"
    && typeof transport.voiceModeStatus === "function",
  );

  return {
    hasBackend,
    start: input => requireFn(transport?.voiceModeStart, "start")(input),
    keepalive: scope => requireFn(transport?.voiceModeKeepalive, "keepalive")(scope),
    capture: input => requireFn(transport?.voiceModeCapture, "capture")(input),
    transcribe: input => requireFn(transport?.voiceModeTranscribe, "transcribe")(input),
    submit: input => requireFn(transport?.voiceModeSubmit, "submit")(input),
    stop: input => requireFn(transport?.voiceModeStop, "stop")(input),
    status: scope => requireFn(transport?.voiceModeStatus, "status")(scope),
    local: localBridge,
  };
}

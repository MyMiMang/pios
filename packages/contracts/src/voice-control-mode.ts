import type { HostGuardrailReason } from "./host-execution.ts";
import type { MessageId, RunId, SegmentId } from "./organization.ts";

export type VoiceModeScope = Readonly<{ modeId: string; generation: number }>;
export type VoiceModeStt = "local_onnx" | "openai_compat" | "local_streaming";
export type VoiceModeSend = "preview_2s" | "manual" | "direct";
export type VoiceModeCapturePhase = "listening" | "recognizing" | "preview" | "speaking";
export type VoiceModeStopWhy = "button" | "escape" | "spoken" | "blur" | "unmount" | "stream_lost" | "capture_error";
export type VoiceModeCommand = Readonly<
  | { kind: "voice.mode.start"; segmentId: SegmentId; stt: VoiceModeStt; send: VoiceModeSend }
  | ({ kind: "voice.mode.keepalive" | "voice.mode.status" } & VoiceModeScope)
  | ({ kind: "voice.mode.capture"; phase: VoiceModeCapturePhase; utteranceId: string | null } & VoiceModeScope)
  | ({ kind: "voice.mode.transcribe"; utteranceId: string; purpose: "command" | "stop_only";
      audioBase64: string; mediaType: string } & VoiceModeScope)
  | ({ kind: "voice.mode.submit"; utteranceId: string; text: string } & VoiceModeScope)
  | ({ kind: "voice.mode.stop"; why: VoiceModeStopWhy } & VoiceModeScope)
>;
export type VoiceModeBinding = Readonly<{ messageId: MessageId; runId: RunId; attempt: number }>;
export type VoiceModeAck = Readonly<{ ok: true }>;
export type VoiceModeReplies = {
  "voice.mode.start": VoiceModeScope & Readonly<{ bootId: string; leaseMs: 3000 }>;
  "voice.mode.keepalive": VoiceModeAck;
  "voice.mode.capture": VoiceModeAck;
  "voice.mode.transcribe": Readonly<{ text: string }>;
  "voice.mode.submit": VoiceModeBinding;
  "voice.mode.stop": VoiceModeAck & Readonly<{ state: "stopping" | "ended" }>;
  "voice.mode.status": VoiceModeFrame | null;
};
export type VoiceModePhase = VoiceModeCapturePhase | "arming" | "thinking" | "awaiting_approval" | "acting" | "stopping" | "ended" | "error";
export type VoiceModeReason = HostGuardrailReason | "owner_denied" | "approval_expired" | "mic_unavailable" |
  "local_unavailable" | "stt_failed" | "route_unavailable" | "need_user" | "focus_lost" | "user_stopped" |
  "stream_lost" | "busy" | "malformed_action" | "deadline" | "budget" | "unknown_effect" | "completed";
export type VoiceModeFrame = Readonly<{
  kind: "voice.mode"; seq: number; text: ""; missionId: null;
  modeId: string; generation: number; segmentId: SegmentId; utteranceId: string | null;
  runId: RunId | null; messageId: MessageId | null; attempt: number;
  phase: VoiceModePhase; step: "capture" | "route" | "fast" | "verify" | "pios" | "cleanup";
  round: number; action: number; callId: string | null; approvalId: string | null;
  reason: VoiceModeReason | null; effect: "none" | "confirmed" | "unknown";
}>;

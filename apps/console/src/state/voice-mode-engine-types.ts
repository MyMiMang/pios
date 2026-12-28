import type {
  RunId, SegmentId, VoiceConfigView, VoiceLocalLocale, VoiceModePhase,
  VoiceModeReason, VoiceModeScope, VoiceModeSend, VoiceModeStopWhy, VoiceModeStt,
} from "@pios/contracts";
import {
  formatMicError, formatVoiceModeReason, hasConfiguredCloudStt, type VoiceMicErrorInfo,
} from "../api/voice-control.ts";
import { VOICE_MODE_TIMING, type ContinuousMicCallbacks, type ContinuousMicController } from "../api/voice-mode-capture.ts";
import {
  extractVoiceLocalErrorReason, hasVoiceErrorCode, type VoiceLocalBridge, type VoiceModeClient,
} from "../api/voice-mode-client.ts";
import type { VoiceModeStreamSubscriber } from "./useVoiceModeFrames.ts";

export interface ContinuousReplySnapshot {
  readonly id: string;
  readonly text: string;
}

export interface ContinuousEnvSnapshot {
  readonly voiceConfig: VoiceConfigView | null;
  readonly currentSegmentId: SegmentId | null;
  readonly activeChatRunId: RunId | null;
  readonly hasUnsentDraft: boolean;
  readonly hasAttachments: boolean;
  readonly hasPendingApproval: boolean;
  readonly pageInactive: boolean;
  readonly sendPolicy: VoiceModeSend;
  readonly autoSpeak: boolean;
  readonly ttsAvailable: boolean;
  readonly latestAssistantReply: ContinuousReplySnapshot | null;
}

export interface ContinuousVoicePreview {
  readonly utteranceId: string;
  readonly text: string;
  readonly autoDisarmed: boolean;
  readonly pauseReason: string | null;
}

export interface ContinuousVoiceState {
  readonly phase: VoiceModePhase;
  readonly active: boolean;
  readonly stt: VoiceModeStt | null;
  readonly scope: VoiceModeScope | null;
  readonly bootId: string | null;
  readonly segmentId: SegmentId | null;
  readonly utteranceId: string | null;
  readonly boundRun: Readonly<{ runId: RunId; attempt: number }> | null;
  readonly round: number;
  readonly action: number;
  readonly approvalId: string | null;
  readonly partialText: string;
  readonly preview: ContinuousVoicePreview | null;
  readonly countdownRemainingMs: number;
  readonly canSayStop: boolean;
  readonly reason: VoiceModeReason | null;
  readonly reasonSummary: string;
  readonly technicalReason: string | null;
  readonly micError: VoiceMicErrorInfo | null;
  readonly canSwitchToCloud: boolean;
  readonly notice: string | null;
  readonly backgrounded?: boolean;
}

export type ContinuousMicFactory = (opts: {
  readonly stt: VoiceModeStt;
  readonly scope: VoiceModeScope;
  readonly locale: VoiceLocalLocale;
  readonly localBridge: VoiceLocalBridge;
  readonly callbacks: ContinuousMicCallbacks;
}) => ContinuousMicController;

export interface ContinuousVoiceEngineDeps {
  readonly getClient: () => VoiceModeClient;
  readonly getEnv: () => ContinuousEnvSnapshot;
  readonly subscribeStream: VoiceModeStreamSubscriber;
  readonly speakText: (text: string, id: string) => Promise<unknown>;
  readonly stopAudio: () => void;
  readonly onAppendDraft: (text: string) => void;
  readonly onShowToast: (msg: string) => void;
  readonly onSwitchToCloudStt: () => Promise<boolean>;
  readonly onStateChange: (state: ContinuousVoiceState) => void;
  readonly micFactory?: ContinuousMicFactory | undefined;
  readonly nowMono?: (() => number) | undefined;
  readonly setIntervalFn?: ((cb: () => void, ms: number) => ReturnType<typeof setInterval>) | undefined;
  readonly clearIntervalFn?: ((id: ReturnType<typeof setInterval>) => void) | undefined;
}

export interface ContinuousVoiceEngine {
  readonly getState: () => ContinuousVoiceState;
  readonly start: () => Promise<boolean>;
  readonly stop: (why: VoiceModeStopWhy) => void;
  readonly interruptSpeaking: () => void;
  readonly finishCurrentUtterance: () => void;
  readonly sendPreviewNow: () => void;
  readonly cancelPreviewToListening: () => void;
  readonly editPreviewDraft: () => void;
  readonly switchToCloudStt: () => Promise<void>;
  readonly dismissError: () => void;
  readonly syncEnv: () => void;
  readonly dispose: () => void;
}

export interface VoiceEngineStopOpts {
  readonly targetPhase?: "ended" | "error";
  readonly reasonOverride?: VoiceModeReason | null;
  readonly extraDetail?: string | null;
  readonly micError?: VoiceMicErrorInfo | null;
  readonly canSwitchToCloud?: boolean;
}

export const VOICE_MODE_PENDING_SPEAK_TIMEOUT_MS = 1500;
export const VOICE_MODE_KEEPALIVE_MAX_TRANSIENT_FAILURES = 2;

export function isTerminalKeepaliveError(err: unknown): boolean {
  return (
    hasVoiceErrorCode(err, "conflict")
    || hasVoiceErrorCode(err, "invalid_scope")
    || hasVoiceErrorCode(err, "identity_mismatch")
    || hasVoiceErrorCode(err, "origin_denied")
    || hasVoiceErrorCode(err, "bad_request")
  );
}

export function extractVoiceRouteDetail(err: unknown): string {
  if (typeof err === "object" && err !== null) {
    const rec = err as { readonly userDetail?: unknown; readonly detail?: unknown };
    if (typeof rec.userDetail === "string" && rec.userDetail.trim()) return rec.userDetail.trim();
    if (typeof rec.detail === "string" && rec.detail.trim()) return rec.detail.trim();
  }
  return extractVoiceLocalErrorReason(err);
}

export function mapVoiceStopReason(why: VoiceModeStopWhy, override?: VoiceModeReason | null): VoiceModeReason | null {
  if (override !== undefined) return override;
  if (why === "blur" || why === "unmount") return "focus_lost";
  if (why === "stream_lost") return "stream_lost";
  if (why === "capture_error") return "stt_failed";
  return "user_stopped";
}

export function buildTerminalVoiceState(opts: {
  readonly phase: "ended" | "error";
  readonly reason: VoiceModeReason | null;
  readonly extraDetail?: string | null;
  readonly micError?: VoiceMicErrorInfo | null;
  readonly canSwitchToCloud?: boolean;
}): ContinuousVoiceState {
  const info = opts.reason ? formatVoiceModeReason(opts.reason, opts.extraDetail) : null;
  return {
    ...INITIAL_CONTINUOUS_VOICE_STATE,
    phase: opts.phase,
    reason: opts.reason,
    reasonSummary: opts.micError ? opts.micError.title : (info?.summary ?? ""),
    technicalReason: opts.micError ? opts.micError.detail : (info?.technical ?? null),
    micError: opts.micError ?? null,
    canSwitchToCloud: Boolean(opts.canSwitchToCloud),
  };
}

export function classifyCaptureStopOpts(
  stt: VoiceModeStt,
  err: unknown,
  voiceConfig: VoiceConfigView | null,
): VoiceEngineStopOpts {
  const raw = extractVoiceLocalErrorReason(err);
  const low = raw.toLowerCase();
  const isMicPerm = low.includes("notallowed") || low.includes("denied") || low.includes("mic_unavailable");
  if (stt === "local_streaming" && !isMicPerm) {
    return {
      targetPhase: "error",
      reasonOverride: "local_unavailable",
      extraDetail: raw,
      canSwitchToCloud: hasConfiguredCloudStt(voiceConfig),
    };
  }
  return {
    targetPhase: "error",
    reasonOverride: "mic_unavailable",
    micError: formatMicError(err),
  };
}

export const INITIAL_CONTINUOUS_VOICE_STATE: ContinuousVoiceState = {
  phase: "ended",
  active: false,
  stt: null,
  scope: null,
  bootId: null,
  segmentId: null,
  utteranceId: null,
  boundRun: null,
  round: 0,
  action: 0,
  approvalId: null,
  partialText: "",
  preview: null,
  countdownRemainingMs: VOICE_MODE_TIMING.countdownMs,
  canSayStop: false,
  reason: null,
  reasonSummary: "",
  technicalReason: null,
  micError: null,
  canSwitchToCloud: false,
  notice: null,
  backgrounded: false,
};

export function isActiveVoiceModePhase(phase: VoiceModePhase): boolean {
  return phase !== "ended" && phase !== "error";
}

export function isVoiceModeStoppablePhase(phase: VoiceModePhase): boolean {
  return phase === "thinking" || phase === "awaiting_approval" || phase === "acting" || phase === "speaking";
}

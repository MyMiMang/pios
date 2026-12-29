import type {
  LocalAsrModelId, RunId, SegmentId, VoiceConfigView, VoiceLocalLocale, VoiceModePhase,
  VoiceModeReason, VoiceModeScope, VoiceModeSend, VoiceModeStopWhy, VoiceModeStt,
} from "@pios/contracts";
import {
  formatMicError, formatVoiceModeReason, hasConfiguredCloudStt, type VoiceMicErrorInfo,
} from "../api/voice-control.ts";
import { VOICE_MODE_TIMING, type ContinuousMicCallbacks, type ContinuousMicController } from "../api/voice-mode-capture.ts";
import {
  extractVoiceErrorCode, extractVoiceLocalErrorReason, hasVoiceErrorCode, isVoiceModeBusyError,
  type VoiceLocalBridge, type VoiceModeClient,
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
  readonly localAsrModel?: LocalAsrModelId | undefined;
  readonly useOnnxStreaming?: boolean | undefined;
  readonly preferWavCapture?: boolean | undefined;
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

export function resolveVoiceModeStt(sttMode: VoiceConfigView["sttMode"]): VoiceModeStt {
  if (sttMode === "local_onnx") return "local_onnx";
  if (sttMode === "local_streaming") return "local_streaming";
  return "openai_compat";
}

const HAS_CJK_RE = /[\u4e00-\u9fff]/;

function hasChineseStartDetail(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const rec = err as { readonly userDetail?: unknown; readonly detail?: unknown };
  return (typeof rec.userDetail === "string" && HAS_CJK_RE.test(rec.userDetail))
    || (typeof rec.detail === "string" && HAS_CJK_RE.test(rec.detail));
}

function extractVoiceSttDetail(err: unknown): string {
  if (typeof err === "object" && err !== null) {
    const rec = err as { readonly userDetail?: unknown; readonly detail?: unknown };
    if (typeof rec.userDetail === "string" && rec.userDetail.trim()) return rec.userDetail.trim();
    if (typeof rec.detail === "string" && rec.detail.trim()) return rec.detail.trim();
  }
  const code = extractVoiceErrorCode(err);
  if (code) return code;
  return extractVoiceLocalErrorReason(err);
}

export function classifyVoiceStartError(
  stt: VoiceModeStt,
  err: unknown,
  voiceConfig: VoiceConfigView | null,
): { readonly reason: VoiceModeReason; readonly extraDetail: string; readonly canSwitchToCloud: boolean } {
  if (isVoiceModeBusyError(err)) {
    return { reason: "busy", extraDetail: extractVoiceLocalErrorReason(err), canSwitchToCloud: false };
  }
  if (hasVoiceErrorCode(err, "route_unavailable")) {
    return { reason: "route_unavailable", extraDetail: extractVoiceRouteDetail(err), canSwitchToCloud: false };
  }
  if (hasVoiceErrorCode(err, "not_installed") || (stt === "local_onnx" && hasVoiceErrorCode(err, "local_unavailable"))) {
    return {
      reason: "local_unavailable",
      extraDetail: "本地高精度语音模型尚未下载或未就绪，请点「去设置语音」一键下载并启用。",
      canSwitchToCloud: hasConfiguredCloudStt(voiceConfig),
    };
  }
  if (stt === "openai_compat" && (hasVoiceErrorCode(err, "conflict") || hasChineseStartDetail(err))) {
    return { reason: "stt_failed", extraDetail: extractVoiceSttDetail(err), canSwitchToCloud: false };
  }
  return { reason: "stream_lost", extraDetail: extractVoiceLocalErrorReason(err), canSwitchToCloud: false };
}

export function classifyTranscribeStopOpts(
  stt: VoiceModeStt,
  err: unknown,
  voiceConfig: VoiceConfigView | null,
): VoiceEngineStopOpts {
  if (stt === "local_onnx" && hasVoiceErrorCode(err, "not_installed")) {
    return {
      targetPhase: "error",
      reasonOverride: "local_unavailable",
      extraDetail: "本地高精度语音模型未就绪或文件缺失，请点「去设置语音」重新下载。",
      canSwitchToCloud: hasConfiguredCloudStt(voiceConfig),
    };
  }
  return { targetPhase: "error", reasonOverride: "stt_failed", extraDetail: extractVoiceSttDetail(err) };
}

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

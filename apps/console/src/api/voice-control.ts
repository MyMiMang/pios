import type { RunId, SegmentId, VoiceConfigView } from "@pios/contracts";

export type VoiceControlPhase =
  | "idle"
  | "setup_needed"
  | "mic_error"
  | "listening"
  | "transcribing"
  | "countdown"
  | "thinking"
  | "acting"
  | "speaking";

export type VoiceSendMode = "auto" | "confirm";
export type VoiceReadinessState = "loading" | "voice_disabled" | "stt_off" | "ready";
export type VoiceMicErrorKind = "denied" | "unsupported" | "no_device" | "unknown";

export interface VoiceReadinessInfo {
  readonly state: VoiceReadinessState;
  readonly title: string;
  readonly detail: string;
  readonly actionLabel: string | null;
}

export interface VoiceMicErrorInfo {
  readonly kind: VoiceMicErrorKind;
  readonly title: string;
  readonly detail: string;
}

export const VOICE_VAD_CONFIG = {
  sampleIntervalMs: 20,
  rmsThreshold: 0.02,
  speechConfirmMs: 120,
  silenceFinishMs: 900,
  noSpeechTimeoutMs: 8_000,
  maxRecordMs: 60_000,
  countdownMs: 2_000,
} as const;

export const VOICE_CANCEL_COMMANDS: ReadonlySet<string> = new Set([
  "停止", "停下", "停一下", "取消", "算了", "别做了", "不要做了", "终止", "stop", "cancel",
]);

export function resolveVoiceReadiness(
  voiceConfig: VoiceConfigView | null | undefined,
  loading = false,
): VoiceReadinessInfo {
  if (loading || !voiceConfig) {
    return { state: "loading", title: "正在读取语音设置", detail: "请稍等片刻再开始语音操控。", actionLabel: null };
  }
  if (!voiceConfig.enabled) {
    return {
      state: "voice_disabled",
      title: "还没有开启语音功能",
      detail: "请先到「设置 › 通用 › 语音」开启语音功能，并填写语音识别接口。",
      actionLabel: "去设置语音",
    };
  }
  if (voiceConfig.sttMode !== "openai_compat" || !/^https?:\/\//i.test(voiceConfig.endpoint.trim())) {
    return {
      state: "stt_off",
      title: "还没有配置语音识别",
      detail: "请到「设置 › 通用 › 语音」开启自定义语音识别接口并填写可用地址。",
      actionLabel: "去设置语音",
    };
  }
  return {
    state: "ready",
    title: "语音操控已就绪",
    detail: "点击后开始收音，音频只发往你在「设置 › 通用 › 语音」中开启的语音接口转写。",
    actionLabel: null,
  };
}

export function normalizeVoiceCancelPhrase(text: string): string {
  const nfkc = text.normalize("NFKC").trim();
  const asciiLower = nfkc.replace(/[A-Z]/g, ch => ch.toLowerCase());
  return asciiLower.replace(/[。！？.!?\s]+$/g, "");
}

export function isVoiceCancelCommand(text: string): boolean {
  const normalized = normalizeVoiceCancelPhrase(text);
  return normalized.length > 0 && VOICE_CANCEL_COMMANDS.has(normalized);
}

export function formatMicError(err: unknown): VoiceMicErrorInfo {
  const name = typeof err === "object" && err !== null && "name" in err && typeof err.name === "string" ? err.name : "";
  const message = typeof err === "string"
    ? err
    : (typeof err === "object" && err !== null && "message" in err && typeof err.message === "string" ? err.message : "");
  const combined = `${name} ${message}`.toLowerCase();

  if (
    name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError"
    || combined.includes("permission") || combined.includes("denied") || combined.includes("notallowed")
  ) {
    return { kind: "denied", title: "没有麦克风权限", detail: "请在系统设置 › 隐私与安全性 › 麦克风允许 PiOS" };
  }
  if (
    name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError"
    || combined.includes("no_device") || combined.includes("not found") || combined.includes("requested device not found")
  ) {
    return { kind: "no_device", title: "未检测到可用麦克风", detail: "请连接可用的麦克风设备后再点击重试。" };
  }
  if (
    name === "NotSupportedError" || combined.includes("unsupported")
    || combined.includes("mediadevices") || combined.includes("mediarecorder")
  ) {
    return { kind: "unsupported", title: "当前窗口不支持录音", detail: "这个窗口不能录音，请使用 PiOS 桌面版" };
  }
  return { kind: "unknown", title: "暂时无法打开麦克风", detail: "请检查麦克风设备与系统权限后再试。" };
}

export interface VoicePauseDetectorState {
  readonly elapsedMs: number;
  readonly speechRunMs: number;
  readonly silenceRunMs: number;
  readonly heardSpeech: boolean;
}

export type VoicePauseDecision = "continue" | "finish" | "discard_silent";

export function createVoicePauseDetectorState(): VoicePauseDetectorState {
  return { elapsedMs: 0, speechRunMs: 0, silenceRunMs: 0, heardSpeech: false };
}

export function computePcmRms(samples: Float32Array | readonly number[]): number {
  const len = samples.length;
  if (len === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < len; i += 1) {
    const v = samples[i] ?? 0;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / len);
}

export function stepVoicePauseDetector(
  prev: VoicePauseDetectorState,
  rms: number,
  deltaMs: number = VOICE_VAD_CONFIG.sampleIntervalMs,
): { readonly state: VoicePauseDetectorState; readonly decision: VoicePauseDecision } {
  const dt = Math.max(0, Number.isFinite(deltaMs) ? deltaMs : VOICE_VAD_CONFIG.sampleIntervalMs);
  const elapsedMs = prev.elapsedMs + dt;
  const voiced = Number.isFinite(rms) && rms >= VOICE_VAD_CONFIG.rmsThreshold;
  if (!prev.heardSpeech) {
    const speechRunMs = voiced ? prev.speechRunMs + dt : 0;
    const heardSpeech = speechRunMs >= VOICE_VAD_CONFIG.speechConfirmMs;
    const next: VoicePauseDetectorState = { elapsedMs, speechRunMs, silenceRunMs: 0, heardSpeech };
    return !heardSpeech && elapsedMs >= VOICE_VAD_CONFIG.noSpeechTimeoutMs
      ? { state: next, decision: "discard_silent" }
      : { state: next, decision: "continue" };
  }
  const silenceRunMs = voiced ? 0 : prev.silenceRunMs + dt;
  const next: VoicePauseDetectorState = { elapsedMs, speechRunMs: prev.speechRunMs, silenceRunMs, heardSpeech: true };
  return silenceRunMs >= VOICE_VAD_CONFIG.silenceFinishMs
    ? { state: next, decision: "finish" }
    : { state: next, decision: "continue" };
}

export type ActiveHostActionsByRun = Readonly<Record<string, readonly string[]>>;

export function hasActiveHostActionForRun(
  activeHostActions: ActiveHostActionsByRun | null | undefined,
  runId: RunId | null | undefined,
): boolean {
  if (!activeHostActions || !runId) return false;
  const calls = activeHostActions[runId];
  return Array.isArray(calls) && calls.length > 0;
}

export interface VoiceControlPhaseInput {
  readonly setupNeeded: boolean;
  readonly micError: boolean;
  readonly capturePhase: "idle" | "listening" | "transcribing";
  readonly hasCountdownPreview: boolean;
  readonly submitting: boolean;
  readonly boundRunId: RunId | null;
  readonly hasPendingApproval?: boolean | undefined;
  readonly activeHostActions?: ActiveHostActionsByRun | null | undefined;
  readonly speaking: boolean;
}

export function deriveVoiceControlPhase(input: VoiceControlPhaseInput): VoiceControlPhase {
  if (input.capturePhase === "listening") return "listening";
  if (input.capturePhase === "transcribing") return "transcribing";
  if (input.hasCountdownPreview) return "countdown";
  if (input.setupNeeded) return "setup_needed";
  if (input.micError) return "mic_error";
  if (input.boundRunId) {
    if (input.hasPendingApproval) return "thinking";
    return hasActiveHostActionForRun(input.activeHostActions, input.boundRunId) ? "acting" : "thinking";
  }
  if (input.submitting) return "thinking";
  if (input.speaking) return "speaking";
  return "idle";
}

export interface VoiceAutoSendGateInput {
  readonly sendMode: VoiceSendMode;
  readonly hasUnsentDraft: boolean;
  readonly hasOtherActiveRun: boolean;
  readonly hasPendingApproval: boolean;
  readonly routeChanged: boolean;
  readonly pageInactive: boolean;
}

export function evaluateVoiceAutoSendGate(input: VoiceAutoSendGateInput): {
  readonly allowAutoSend: boolean;
  readonly reason: string | null;
} {
  if (input.sendMode === "confirm") {
    return { allowAutoSend: false, reason: "已设为先确认再发，确认无误后点击「立即发送」" };
  }
  if (input.pageInactive) return { allowAutoSend: false, reason: "窗口已切走，已暂停自动发送" };
  if (input.routeChanged) return { allowAutoSend: false, reason: "对话目标已变化，已暂停自动发送" };
  if (input.hasPendingApproval) return { allowAutoSend: false, reason: "当前有待你确认的事项，暂不自动发送" };
  if (input.hasOtherActiveRun) return { allowAutoSend: false, reason: "当前对话还在处理中，暂不自动发送" };
  if (input.hasUnsentDraft) {
    return {
      allowAutoSend: false,
      reason: "输入框有未发送内容，已暂停自动发送；可点「改成编辑」合并或点「立即发送」只发这句",
    };
  }
  return { allowAutoSend: true, reason: null };
}

export function shouldAcceptVoiceTransaction(opts: {
  readonly expectedGeneration: number;
  readonly currentGeneration: number;
  readonly expectedSegmentId: SegmentId | null;
  readonly currentSegmentId: SegmentId | null;
  readonly cancelled: boolean;
  readonly pageInactive: boolean;
}): boolean {
  if (opts.cancelled || opts.pageInactive) return false;
  return opts.expectedGeneration === opts.currentGeneration && opts.expectedSegmentId === opts.currentSegmentId;
}

export function formatVoiceCountdownLabel(remainingMs: number): string {
  return `${Math.max(1, Math.ceil(Math.max(0, remainingMs) / 1000))} 秒后发送`;
}

export function describeVoicePhaseHeading(
  phase: VoiceControlPhase,
  opts: {
    readonly stopSubRound?: boolean;
    readonly stopping?: boolean;
    readonly submitting?: boolean;
    readonly hasPendingApproval?: boolean;
    readonly sendMode?: VoiceSendMode;
    readonly countdownRemainingMs?: number;
    readonly autoSendPaused?: boolean;
    readonly readinessTitle?: string;
    readonly micErrorTitle?: string;
  } = {},
): string {
  switch (phase) {
    case "listening": return opts.stopSubRound ? "请说「停止」或「取消」…" : "正在听…";
    case "transcribing": return opts.stopSubRound ? "正在识别停止口令…" : "正在识别…";
    case "countdown":
      return opts.sendMode === "confirm" || opts.autoSendPaused
        ? "确认后发送"
        : formatVoiceCountdownLabel(opts.countdownRemainingMs ?? VOICE_VAD_CONFIG.countdownMs);
    case "thinking":
      if (opts.stopping) return "正在停止…";
      if (opts.submitting) return "正在发送…";
      return opts.hasPendingApproval ? "等你确认" : "派司正在想…";
    case "acting": return opts.stopping ? "正在停止…" : "正在操作电脑…";
    case "speaking": return opts.stopping ? "正在停止…" : "正在朗读…";
    case "setup_needed": return opts.readinessTitle || "还没有配置语音识别";
    case "mic_error": return opts.micErrorTitle || "无法使用麦克风";
    case "idle": return "";
  }
}

export function scrollToSettingsAnchor(selector: string): void {
  let tries = 0;
  const locate = () => {
    const el = document.querySelector(selector);
    if (el) {
      const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" });
    } else if (tries < 6) { tries += 1; window.setTimeout(locate, 80); }
  };
  window.setTimeout(locate, 60);
}

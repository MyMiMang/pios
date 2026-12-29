import type {
  RunId, SegmentId, VoiceConfigView, VoiceModePhase, VoiceModeReason, VoiceModeSend,
} from "@pios/contracts";
import { detectConsolePlatform, type ConsolePlatform } from "./platform.ts";
export { isLocalTtsModelReady, isTtsAvailable, resolveTtsReadiness } from "./voice-tts-presets.ts";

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
export type VoiceMicErrorKind = "denied" | "unsupported" | "no_device" | "local_unavailable" | "unknown";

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
  platform?: ConsolePlatform,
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
  if (voiceConfig.sttMode === "local_onnx") {
    const st = voiceConfig.localAsrStatus;
    const target = voiceConfig.localAsrModel ?? st?.activeModel ?? "sensevoice-small";
    if (st?.state === "installing") {
      return { state: "stt_off", title: "本地高精度语音模型正在下载", detail: "请稍等下载并校验完成后再开始语音操控，可在「设置 › 常规 › 语音」查看进度。", actionLabel: "去设置语音" };
    }
    const installed = Boolean(st?.runtimeInstalled && st.models.some(m => m.id === target && m.installed));
    if (!installed) {
      return { state: "stt_off", title: "本地高精度语音模型尚未下载", detail: "请先到「设置 › 常规 › 语音」下载并启用离线模型（识别全程在本机运行，不上传云端）。", actionLabel: "去设置语音" };
    }
    return { state: "ready", title: "本地高精度语音已就绪", detail: "单句发送与连续操控均可使用，全程在本机离线识别，录音绝不上传云端。", actionLabel: null };
  }
  if (voiceConfig.sttMode === "local_streaming") {
    const effectivePlatform = platform ?? (typeof window !== "undefined" ? detectConsolePlatform() : "macos");
    if (effectivePlatform === "windows") {
      return { state: "stt_off", title: "当前系统不支持 macOS 系统离线识别", detail: "Windows 请改用「本地高精度（推荐）」离线模型或自定义语音接口。", actionLabel: "去设置语音" };
    }
    return { state: "ready", title: "本地流式语音已就绪", detail: "单句发送与连续操控均可使用，仅使用 macOS 本机离线识别，音频不上传云端。", actionLabel: null };
  }
  const cloudSttUrl = voiceConfig.sttEndpoint?.trim() || voiceConfig.endpoint.trim();
  if (voiceConfig.sttMode !== "openai_compat" || !/^https?:\/\//i.test(cloudSttUrl)) {
    return { state: "stt_off", title: "还没有配置语音识别", detail: "请到「设置 › 常规 › 语音」开启本地高精度、系统离线或自定义语音接口。", actionLabel: "去设置语音" };
  }
  return { state: "ready", title: "语音操控已就绪", detail: "点击后开始收音，音频只发往你在「设置 › 常规 › 语音」中开启的语音接口转写。", actionLabel: null };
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

export function formatMicError(err: unknown, platform?: ConsolePlatform): VoiceMicErrorInfo {
  const name = typeof err === "object" && err !== null && "name" in err && typeof err.name === "string" ? err.name : "";
  const message = typeof err === "string"
    ? err
    : (typeof err === "object" && err !== null && "message" in err && typeof err.message === "string" ? err.message : "");
  const combined = `${name} ${message}`.toLowerCase();

  if (
    name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError"
    || combined.includes("permission") || combined.includes("denied") || combined.includes("notallowed")
  ) {
    const effectivePlatform = platform ?? (typeof window !== "undefined" ? detectConsolePlatform() : "macos");
    const detail = effectivePlatform === "windows"
      ? "请在 Windows「设置 › 隐私和安全性 › 麦克风」允许桌面应用与 PiOS 使用麦克风"
      : "请在系统设置 › 隐私与安全性 › 麦克风允许 PiOS";
    return { kind: "denied", title: "没有麦克风权限", detail };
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

const HAS_CJK_RE = /[\u4e00-\u9fff]/;

function readTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function mapVoiceTranscribeErrorCode(raw: string): string | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  if (lower === "conflict" || lower.includes("conflict")) {
    return "语音识别未开启或接口配置已变化，请到「设置 › 通用 › 语音」检查后再试。";
  }
  if (lower === "busy" || lower.includes("busy")) {
    return "当前有其他对话或待确认事项正在处理，请先停止当前操作或处理审批后再试。";
  }
  if (lower === "unauthorized" || lower.includes("unauthorized")) {
    return "语音识别服务认证未通过，请到「设置 › 通用 › 语音」检查 API 密钥。";
  }
  if (lower === "proxy_unavailable" || lower.includes("proxy_unavailable")) {
    return "指定的固定代理暂时连不上，请检查代理服务或在语音设置中改选不设代理。";
  }
  if (lower === "provider_rejected" || lower.includes("provider_rejected")) {
    return "语音识别服务拒绝了本次请求，请检查语音接口地址、模型名与密钥设置。";
  }
  if (lower === "not_installed" || lower.includes("not_installed")) {
    return "本地高精度语音模型尚未下载或文件不完整，请到「设置 › 常规 › 语音」下载并启用。";
  }
  if (lower === "local_unavailable" || lower.includes("local_unavailable") || lower.includes("unsupported")) {
    return "本机离线语音识别当前不可用，音频未上传云端；请在「设置 › 通用 › 语音」检查或改用云端识别。";
  }
  if (lower === "stt_failed" || lower.includes("stt_failed")) {
    return "语音识别暂时失败，请稍后重试。";
  }
  if (lower === "request_timeout" || lower.includes("timeout")) {
    return "语音识别请求超时，请检查网络或代理设置后重试。";
  }
  if (lower === "transport_failed" || lower === "transport_error" || lower === "unavailable") {
    return "暂时连不上语音识别服务，请检查网络、代理或桌面服务状态后再试。";
  }
  if (lower === "bad_request" || lower.includes("bad_request")) {
    return "这段录音格式或长度不符合识别要求，请重试。";
  }
  if (lower === "denied" || lower.includes("denied") || lower.includes("permission")) {
    return "系统权限或安全保护拦截了本次语音识别，请检查麦克风与语音识别权限设置。";
  }
  if (lower === "rate_limited" || lower === "quota_exhausted") {
    return "当前语音识别服务请求受限或额度不足，请稍后再试或更换语音接口。";
  }
  return null;
}

export function formatVoiceTranscribeError(err: unknown): string {
  if (typeof err === "string") {
    const clean = err.trim();
    if (HAS_CJK_RE.test(clean)) return clean;
    return mapVoiceTranscribeErrorCode(clean) ?? "语音识别暂时失败，请稍后重试。";
  }
  if (typeof err === "object" && err !== null) {
    const obj = err as {
      readonly userDetail?: unknown;
      readonly detail?: unknown;
      readonly userMessage?: unknown;
      readonly message?: unknown;
      readonly code?: unknown;
      readonly reason?: unknown;
    };
    for (const candidate of [
      readTrimmedString(obj.userDetail),
      readTrimmedString(obj.detail),
      readTrimmedString(obj.userMessage),
      readTrimmedString(obj.message),
    ]) {
      if (HAS_CJK_RE.test(candidate)) return candidate;
    }
    for (const candidate of [
      readTrimmedString(obj.code),
      readTrimmedString(obj.reason),
      readTrimmedString(obj.detail),
      readTrimmedString(obj.userDetail),
      readTrimmedString(obj.userMessage),
      readTrimmedString(obj.message),
    ]) {
      const mapped = mapVoiceTranscribeErrorCode(candidate);
      if (mapped) return mapped;
    }
  }
  return "语音识别暂时失败，请稍后重试。";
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
  opts?: { readonly silenceFinishMs?: number | undefined },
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
  const silenceFinishMs = opts?.silenceFinishMs ?? VOICE_VAD_CONFIG.silenceFinishMs;
  const next: VoicePauseDetectorState = { elapsedMs, speechRunMs: prev.speechRunMs, silenceRunMs, heardSpeech: true };
  return silenceRunMs >= silenceFinishMs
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
  if (typeof window !== "undefined" && typeof CustomEvent === "function") {
    window.dispatchEvent(new CustomEvent("pios-settings-anchor", { detail: selector }));
  }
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

export interface ContinuousSendGateInput {
  readonly sendPolicy: VoiceModeSend;
  readonly hasUnsentDraft: boolean;
  readonly hasAttachments: boolean;
  readonly hasOtherActiveRun: boolean;
  readonly hasPendingApproval: boolean;
  readonly routeChanged: boolean;
  readonly pageInactive?: boolean;
}

export interface ContinuousSendGateResult {
  readonly allowAutoSend: boolean;
  readonly allowDirect: boolean;
  readonly reason: string | null;
}

export function evaluateContinuousSendGate(input: ContinuousSendGateInput): ContinuousSendGateResult {
  if (input.routeChanged) return { allowAutoSend: false, allowDirect: false, reason: "对话目标已变化，已暂停自动发送" };
  if (input.hasPendingApproval) return { allowAutoSend: false, allowDirect: false, reason: "当前有待你确认的事项，暂不自动发送" };
  if (input.hasOtherActiveRun) return { allowAutoSend: false, allowDirect: false, reason: "当前对话还在处理中，暂不自动发送" };
  if (input.hasAttachments) return { allowAutoSend: false, allowDirect: false, reason: "当前有未发送附件，已暂停自动发送；不会覆盖或附带草稿" };
  if (input.hasUnsentDraft) return { allowAutoSend: false, allowDirect: false, reason: "输入框有未发送内容，已暂停自动发送；可点「改成编辑」合并或点「立即发送」只发这句" };
  if (input.sendPolicy === "manual") return { allowAutoSend: false, allowDirect: false, reason: "已设为先确认再发，确认无误后点击「立即发送」" };
  if (input.sendPolicy === "direct") return { allowAutoSend: true, allowDirect: true, reason: null };
  return { allowAutoSend: true, allowDirect: false, reason: null };
}

export function hasConfiguredCloudStt(voiceConfig: VoiceConfigView | null | undefined): boolean {
  if (!voiceConfig || !voiceConfig.enabled) return false;
  return /^https?:\/\//i.test(voiceConfig.sttEndpoint?.trim() || voiceConfig.endpoint.trim());
}

export function describeVoiceModeSendPolicy(policy: VoiceModeSend): string {
  switch (policy) {
    case "preview_2s": return "2 秒可撤回";
    case "manual": return "先确认再发";
    case "direct": return "连续直达";
  }
}

export interface VoiceModeReasonInfo {
  readonly summary: string;
  readonly technical: string | null;
  readonly isLocalFallbackCandidate: boolean;
}

export function formatVoiceModeReason(
  reason: VoiceModeReason | string | null | undefined,
  extraDetail?: string | null,
): VoiceModeReasonInfo {
  const tech = extraDetail?.trim() ? `${reason ?? "error"}: ${extraDetail.trim()}` : (reason ? String(reason) : null);
  switch (reason) {
    case "completed":
      return { summary: "本句已处理完成", technical: null, isLocalFallbackCandidate: false };
    case "user_stopped":
      return { summary: "已停止连续语音操控", technical: null, isLocalFallbackCandidate: false };
    case "emergency_stop":
      return { summary: "已通过全局紧急停止中止电脑操作并释放麦克风", technical: tech, isLocalFallbackCandidate: false };
    case "focus_lost":
      return { summary: "话题已切换，已自动停止收音", technical: tech, isLocalFallbackCandidate: false };
    case "stream_lost":
      return { summary: "与本地主台连接中断，已停止收音", technical: tech, isLocalFallbackCandidate: false };
    case "mic_unavailable":
      return { summary: "麦克风已断开或不可用，已停止收音", technical: tech, isLocalFallbackCandidate: false };
    case "local_unavailable": {
      const clean = extraDetail?.trim() ?? "";
      const summary = clean && HAS_CJK_RE.test(clean)
        ? clean
        : "本地流式识别当前不可用，音频未上传云端；可改用已配置云端后下次再开启";
      return {
        summary,
        technical: tech,
        isLocalFallbackCandidate: true,
      };
    }
    case "stt_failed": {
      const detail = extraDetail?.trim() ?? "";
      return {
        summary: detail ? formatVoiceTranscribeError(detail) : "语音识别暂时失败，请稍后重试",
        technical: tech,
        isLocalFallbackCandidate: false,
      };
    }
    case "route_unavailable": {
      const clean = extraDetail?.trim() ?? "";
      const summary = clean && /[\u4e00-\u9fff]/.test(clean)
        ? clean
        : "当前电脑操控模型暂不可用，请前往「设置 → 模型与连接」选择已就绪且支持看图的模型";
      return { summary, technical: tech, isLocalFallbackCandidate: false };
    }
    case "busy":
      return { summary: "当前有其他对话或本机操作正在进行，请稍后再试", technical: tech, isLocalFallbackCandidate: false };
    case "owner_denied":
      return { summary: "你已拒绝本次操作，本句已结束", technical: tech, isLocalFallbackCandidate: false };
    case "approval_expired":
      return { summary: "操作确认已超时，本句已结束", technical: tech, isLocalFallbackCandidate: false };
    case "need_user":
      return { summary: "需要你补充信息或亲自处理", technical: tech, isLocalFallbackCandidate: false };
    case "screen_locked":
      return { summary: "屏幕已锁定，已安全中止电脑操作", technical: tech, isLocalFallbackCandidate: false };
    case "secure_input":
      return { summary: "检测到密码框或安全输入，已安全中止电脑操作", technical: tech, isLocalFallbackCandidate: false };
    case "sensitive_window":
      return { summary: "当前窗口受安全保护，已安全中止电脑操作", technical: tech, isLocalFallbackCandidate: false };
    case "focus_changed":
      return { summary: "目标窗口焦点已变化，已中止电脑操作", technical: tech, isLocalFallbackCandidate: false };
    case "human_takeover":
      return { summary: "检测到你正在使用键鼠，已立即让权并停下", technical: tech, isLocalFallbackCandidate: false };
    case "unknown_effect":
      return { summary: "上一动作已发出但结果不明，已停下待你核实", technical: tech, isLocalFallbackCandidate: false };
    case "deadline":
      return { summary: "本轮连续操控已达到时限，已自动停止", technical: tech, isLocalFallbackCandidate: false };
    case "budget":
      return { summary: "本句已达到执行轮次上限，已停下", technical: tech, isLocalFallbackCandidate: false };
    case "malformed_action":
      return { summary: "模型返回的动作格式无效，已安全停下", technical: tech, isLocalFallbackCandidate: false };
    default:
      return {
        summary: reason ? "连续语音操控已安全停止" : "",
        technical: tech,
        isLocalFallbackCandidate: false,
      };
  }
}

export function describeContinuousPhaseHeading(
  phase: VoiceModePhase,
  opts: {
    readonly round?: number;
    readonly action?: number;
    readonly sendPolicy?: VoiceModeSend;
    readonly countdownRemainingMs?: number;
    readonly autoSendPaused?: boolean;
    readonly hasPendingApproval?: boolean;
    readonly hasSpeech?: boolean;
  } = {},
): string {
  switch (phase) {
    case "arming": return "正在接通麦克风…";
    case "listening": return opts.hasSpeech ? "正在听…" : "通话中 · 请说话";
    case "recognizing": return "正在识别…";
    case "preview":
      return opts.sendPolicy === "manual" || opts.autoSendPaused
        ? "确认后发送"
        : `即将发送（${formatVoiceCountdownLabel(opts.countdownRemainingMs ?? VOICE_VAD_CONFIG.countdownMs)}）`;
    case "thinking":
      return opts.hasPendingApproval ? "等你确认" : "思考中…";
    case "awaiting_approval":
      return "等你确认";
    case "acting":
      return opts.round && opts.round > 0 && opts.action && opts.action > 0
        ? `正在操作电脑 · 第 ${opts.round} 轮第 ${opts.action} 步`
        : "正在操作电脑…";
    case "speaking":
      return "正在说话…";
    case "stopping":
      return "正在挂断…";
    case "error":
      return "语音通话已暂停";
    case "ended":
      return "";
  }
}

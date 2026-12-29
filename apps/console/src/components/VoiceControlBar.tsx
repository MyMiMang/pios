import { useState } from "react";
import type { VoiceConfigView, VoiceModeSend } from "@pios/contracts";
import {
  describeVoicePhaseHeading,
  VOICE_VAD_CONFIG,
  type VoiceControlPhase,
  type VoiceMicErrorInfo,
  type VoiceReadinessInfo,
  type VoiceSendMode,
} from "../api/voice-control.ts";
import type { ContinuousVoiceState } from "../state/voice-mode-engine-types.ts";
import { CloseIcon, HelpCircleIcon, MicIcon, StopIcon } from "./Icons.tsx";
import { ContinuousVoiceControlBar } from "./voice-mode-bar.tsx";

export interface VoiceControlBarProps {
  readonly phase: VoiceControlPhase;
  readonly readiness: VoiceReadinessInfo;
  readonly continuousState?: ContinuousVoiceState | null | undefined;
  readonly continuousSendPolicy?: VoiceModeSend | undefined;
  readonly micError?: VoiceMicErrorInfo | null | undefined;
  readonly sttMode?: VoiceConfigView["sttMode"] | undefined;
  readonly partialText?: string | undefined;
  readonly previewText?: string | undefined;
  readonly sendMode: VoiceSendMode;
  readonly countdownRemainingMs: number;
  readonly autoSendPaused?: boolean | undefined;
  readonly autoSendPauseReason?: string | null | undefined;
  readonly stopSubRound?: boolean | undefined;
  readonly stopping?: boolean | undefined;
  readonly submitting?: boolean | undefined;
  readonly hasPendingApproval?: boolean | undefined;
  readonly hostControlDisabled?: boolean | undefined;
  readonly ttsAvailable?: boolean | undefined;
  readonly autoSpeak?: boolean | undefined;
  readonly firstUseNotice?: boolean | undefined;
  readonly canSayStop?: boolean | undefined;
  readonly onFinishRecording: () => void;
  readonly onStop: () => void;
  readonly onSendNow: () => void;
  readonly onEditDraft: () => void;
  readonly onToggleSendMode: () => void;
  readonly onToggleAutoSpeak: () => void;
  readonly onStartStopVoice: () => void;
  readonly onRetryMic: () => void;
  readonly onDismiss: () => void;
  readonly onContinuousFinish?: (() => void) | undefined;
  readonly onContinuousStop?: (() => void) | undefined;
  readonly onContinuousInterruptSpeaking?: (() => void) | undefined;
  readonly onContinuousSendNow?: (() => void) | undefined;
  readonly onContinuousCancelPreview?: (() => void) | undefined;
  readonly onContinuousEditDraft?: (() => void) | undefined;
  readonly onContinuousSelectSendPolicy?: ((policy: VoiceModeSend) => void) | undefined;
  readonly onContinuousSwitchToCloud?: (() => void) | undefined;
  readonly onContinuousRetry?: (() => void) | undefined;
  readonly onContinuousDismiss?: (() => void) | undefined;
  readonly onOpenVoiceSettings?: (() => void) | undefined;
  readonly onOpenPermissionsSettings?: (() => void) | undefined;
}

type ActiveVoicePhase = Exclude<VoiceControlPhase, "idle">;

function resolveDotClass(phase: ActiveVoicePhase, hasPendingApproval: boolean): string {
  if (phase === "thinking") return hasPendingApproval ? "vc-dot is-warn" : "vc-dot is-thinking";
  if (phase === "setup_needed" || phase === "mic_error" || phase === "countdown") return "vc-dot is-warn";
  return `vc-dot is-${phase}`;
}

function resolveBarToneClass(phase: ActiveVoicePhase, hasPendingApproval: boolean): string {
  if (phase === "listening") return " is-listening";
  if (phase === "acting") return " is-acting";
  if (phase === "setup_needed" || phase === "mic_error" || (phase === "thinking" && hasPendingApproval)) return " is-warn";
  return "";
}

function resolveDetailText(
  phase: ActiveVoicePhase,
  opts: {
    readonly readinessDetail: string;
    readonly micErrorDetail?: string | undefined;
    readonly isLocalOnnx: boolean;
    readonly isLocalStt: boolean;
    readonly stopSubRound: boolean;
    readonly firstUseNotice: boolean;
    readonly stopping: boolean;
    readonly hasPendingApproval: boolean;
  },
): string | null {
  switch (phase) {
    case "setup_needed":
      return `${opts.readinessDetail} 音频仅内存转写，不会落盘留存。`;
    case "mic_error":
      return opts.micErrorDetail ?? "请检查麦克风权限后重试。";
    case "listening":
      if (opts.stopSubRound) return "说「停止」或「取消」可终止";
      if (opts.isLocalOnnx) {
        return opts.firstUseNotice ? "本地高精度离线识别，录音不上传云端" : "本地高精度离线";
      }
      if (opts.isLocalStt) {
        return opts.firstUseNotice ? "本机离线识别，不上传云端" : "本机离线";
      }
      return opts.firstUseNotice ? "音频将发往已配置的语音接口转写" : null;
    case "transcribing":
      return opts.isLocalOnnx ? "本地高精度离线" : (opts.isLocalStt ? "本机离线" : null);
    case "thinking":
      return opts.hasPendingApproval ? "请在上方亲自确认，语音不会代为批准" : null;
    default:
      return null;
  }
}

export function VoiceControlBar({
  phase,
  readiness,
  continuousState = null,
  continuousSendPolicy = "direct",
  micError = null,
  sttMode = "off",
  partialText = "",
  previewText = "",
  sendMode,
  countdownRemainingMs,
  autoSendPaused = false,
  autoSendPauseReason = null,
  stopSubRound = false,
  stopping = false,
  submitting = false,
  hasPendingApproval = false,
  hostControlDisabled = false,
  ttsAvailable = false,
  autoSpeak = false,
  firstUseNotice = false,
  canSayStop = false,
  onFinishRecording,
  onStop,
  onSendNow,
  onEditDraft,
  onToggleSendMode,
  onToggleAutoSpeak,
  onStartStopVoice,
  onRetryMic,
  onDismiss,
  onContinuousFinish,
  onContinuousStop,
  onContinuousInterruptSpeaking,
  onContinuousSendNow,
  onContinuousCancelPreview,
  onContinuousEditDraft,
  onContinuousSelectSendPolicy,
  onContinuousSwitchToCloud,
  onContinuousRetry,
  onContinuousDismiss,
  onOpenVoiceSettings,
  onOpenPermissionsSettings,
}: VoiceControlBarProps) {
  const [helpOpen, setHelpOpen] = useState(false);
  if (continuousState && continuousState.phase !== "ended") {
    return (
      <ContinuousVoiceControlBar
        state={continuousState}
        sendPolicy={continuousSendPolicy}
        hostControlDisabled={hostControlDisabled}
        ttsAvailable={ttsAvailable}
        autoSpeak={autoSpeak}
        onFinishUtterance={onContinuousFinish ?? onFinishRecording}
        onStop={onContinuousStop ?? onStop}
        onInterruptSpeaking={onContinuousInterruptSpeaking}
        onSendNow={onContinuousSendNow ?? onSendNow}
        onCancelPreview={onContinuousCancelPreview ?? onStop}
        onEditDraft={onContinuousEditDraft ?? onEditDraft}
        onSelectSendPolicy={onContinuousSelectSendPolicy ?? (() => {})}
        onToggleAutoSpeak={onToggleAutoSpeak}
        onSwitchToCloud={onContinuousSwitchToCloud ?? (() => {})}
        onRetry={onContinuousRetry ?? onRetryMic}
        onDismiss={onContinuousDismiss ?? onDismiss}
        onOpenVoiceSettings={onOpenVoiceSettings}
        onOpenPermissionsSettings={onOpenPermissionsSettings}
      />
    );
  }
  if (phase === "idle") return null;

  const headingOpts = {
    stopSubRound,
    stopping,
    submitting,
    hasPendingApproval,
    sendMode,
    autoSendPaused,
    readinessTitle: readiness.title,
    ...(micError?.title ? { micErrorTitle: micError.title } : {}),
  };
  const heading = describeVoicePhaseHeading(phase, { ...headingOpts, countdownRemainingMs });
  const liveText = phase === "countdown"
    ? (sendMode === "confirm" || autoSendPaused
      ? "语音已识别，请确认后发送"
      : "语音已识别，两秒后自动发送，可立即发送、改成编辑或取消")
    : describeVoicePhaseHeading(phase, headingOpts);

  const showCountdownProgress = phase === "countdown" && sendMode === "auto" && !autoSendPaused;
  const progressRatio = showCountdownProgress
    ? Math.max(0, Math.min(1, countdownRemainingMs / VOICE_VAD_CONFIG.countdownMs))
    : 0;
  const isRunningPhase = phase === "thinking" || phase === "acting" || phase === "speaking";
  const showHostNotice = hostControlDisabled && !stopSubRound
    && (phase === "listening" || phase === "countdown" || isRunningPhase);
  const showMetaRow = phase === "countdown" || showHostNotice || (isRunningPhase && ttsAvailable);
  const isLocalOnnx = sttMode === "local_onnx";
  const isLocalStt = sttMode === "local_streaming";
  const showPartial = Boolean(partialText.trim() && (phase === "listening" || phase === "transcribing"));
  const detailText = resolveDetailText(phase, {
    readinessDetail: readiness.detail,
    micErrorDetail: micError?.detail,
    isLocalOnnx,
    isLocalStt,
    stopSubRound,
    firstUseNotice,
    stopping,
    hasPendingApproval,
  });

  return (
    <div
      className={`vc-bar${resolveBarToneClass(phase, hasPendingApproval)}`}
      data-voice-control-bar="true"
      data-voice-phase={phase}
      role="region"
      aria-label="语音操控状态"
    >
      <span className="vc-sr-only" aria-live="polite" aria-atomic="true">{liveText}</span>

      <div className="vc-head">
        <div className="vc-status-group">
          <span className={resolveDotClass(phase, hasPendingApproval)} aria-hidden="true" />
          <span className="vc-heading tabular" data-voice-heading="true">{heading}</span>
          {detailText && <span className="vc-detail">{detailText}</span>}
        </div>

        <div className="vc-actions">
          {phase === "setup_needed" && (
            <>
              {readiness.actionLabel && onOpenVoiceSettings && (
                <button type="button" id="btn-voice-open-settings" className="btn btn-sm btn-primary" onClick={onOpenVoiceSettings}>
                  {readiness.actionLabel}
                </button>
              )}
              <button type="button" className="pios-icon-close" aria-label="关闭" title="关闭" onClick={onDismiss}>
                <CloseIcon />
              </button>
            </>
          )}

          {phase === "mic_error" && (
            <>
              {micError?.kind === "local_unavailable" && onOpenVoiceSettings && (
                <button type="button" id="btn-voice-open-settings" className="btn btn-sm btn-primary" onClick={onOpenVoiceSettings}>
                  去设置语音
                </button>
              )}
              {micError?.kind !== "unsupported" && (
                <button
                  type="button"
                  id="btn-voice-retry-mic"
                  className={micError?.kind === "local_unavailable" ? "btn btn-sm btn-soft" : "btn btn-sm btn-primary"}
                  onClick={onRetryMic}
                >
                  重试
                </button>
              )}
              <button type="button" className="pios-icon-close" aria-label="关闭" title="关闭" onClick={onDismiss}>
                <CloseIcon />
              </button>
            </>
          )}

          {phase === "listening" && (
            <>
              <button type="button" id="btn-voice-finish-recording" className="btn btn-sm btn-primary" onClick={onFinishRecording}>
                说完了
              </button>
              <button type="button" id="btn-voice-control-stop" className="vc-stop-btn" onClick={onStop}>
                <StopIcon /> 停止
              </button>
            </>
          )}

          {phase === "transcribing" && (
            <button type="button" id="btn-voice-control-stop" className="vc-stop-btn" onClick={onStop}>
              <StopIcon /> 停止
            </button>
          )}

          {phase === "countdown" && (
            <>
              <button
                type="button" id="btn-voice-send-now" className="btn btn-sm btn-primary"
                disabled={submitting || !previewText.trim()} onClick={onSendNow}
              >
                立即发送
              </button>
              <button type="button" id="btn-voice-edit-draft" className="btn btn-sm btn-soft" disabled={submitting} onClick={onEditDraft}>
                改成编辑
              </button>
              <button type="button" id="btn-voice-control-stop" className="vc-stop-btn" onClick={onStop}>取消</button>
            </>
          )}

          {isRunningPhase && (
            <>
              {canSayStop && !stopping && (
                <button type="button" id="btn-voice-say-stop" className="btn btn-sm btn-soft" onClick={onStartStopVoice}>
                  <MicIcon /> 说停止
                </button>
              )}
              <button type="button" id="btn-voice-control-stop" className="vc-stop-btn" disabled={stopping} onClick={onStop}>
                <StopIcon /> {stopping ? "正在停止…" : "停止"}
              </button>
            </>
          )}
          {(phase === "listening" || phase === "transcribing" || isRunningPhase) && (
            <button
              type="button"
              className="vc-icon-btn"
              aria-label="语音操控说明"
              aria-expanded={helpOpen}
              title="查看说明"
              onClick={() => setHelpOpen(v => !v)}
            >
              <HelpCircleIcon />
            </button>
          )}
        </div>
      </div>

      {helpOpen && (
        <div className="vc-help-tip" role="note">
          {isLocalOnnx
            ? "全程在本机离线高精度识别，录音绝不上传云端；说完稍停自动结束，高危本机操作仍强制手动确认。"
            : isLocalStt
              ? "仅使用 macOS 本机离线识别，音频不上传云端；说完稍停自动结束，高危本机操作仍强制手动确认。"
              : "音频仅在内存转写，不会落盘留存；说完稍停自动结束，高危本机操作仍强制手动确认。"}
        </div>
      )}

      {showPartial && (
        <div className="vc-partial-text" data-voice-partial-text="true">{partialText}</div>
      )}

      {phase === "countdown" && (
        <>
          <div className="vc-preview-text" data-voice-preview-text="true">{previewText}</div>
          {showCountdownProgress && (
            <div className="vc-progress-track" aria-hidden="true">
              <div className="vc-progress-fill" style={{ transform: `scaleX(${progressRatio})` }} />
            </div>
          )}
          {autoSendPauseReason && (
            <div className="vc-notice is-warn" data-voice-gate-reason="true">{autoSendPauseReason}</div>
          )}
        </>
      )}

      {showMetaRow && (
        <div className="vc-meta-row">
          <div className="vc-actions">
            {phase === "countdown" && (
              <button
                type="button" id="btn-voice-send-mode" className="vc-chip-toggle"
                aria-pressed={sendMode === "confirm"} onClick={onToggleSendMode}
              >
                {sendMode === "confirm" ? "先确认再发" : "自动发送（2秒）"}
              </button>
            )}
            {ttsAvailable && (phase === "countdown" || isRunningPhase) && (
              <button
                type="button" id="btn-voice-auto-speak" className="vc-chip-toggle"
                aria-pressed={autoSpeak} onClick={onToggleAutoSpeak}
              >
                {autoSpeak ? "朗读回复：开" : "朗读回复：关"}
              </button>
            )}
          </div>

          {showHostNotice && (
            <span className="vc-notice" data-voice-host-disabled="true">
              本机操控未开启，仍可对派司说话
              {onOpenPermissionsSettings && (
                <button type="button" id="btn-voice-open-permissions" className="vc-link-btn" onClick={onOpenPermissionsSettings}>
                  去权限设置
                </button>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

import {
  describeVoicePhaseHeading,
  VOICE_VAD_CONFIG,
  type VoiceControlPhase,
  type VoiceMicErrorInfo,
  type VoiceReadinessInfo,
  type VoiceSendMode,
} from "../api/voice-control.ts";
import { MicIcon, StopIcon } from "./Icons.tsx";

export interface VoiceControlBarProps {
  readonly phase: VoiceControlPhase;
  readonly readiness: VoiceReadinessInfo;
  readonly micError?: VoiceMicErrorInfo | null | undefined;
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
  readonly onOpenVoiceSettings?: (() => void) | undefined;
  readonly onOpenPermissionsSettings?: (() => void) | undefined;
}

function resolveDotClass(phase: VoiceControlPhase, hasPendingApproval: boolean): string {
  switch (phase) {
    case "listening":
      return "vc-dot is-listening";
    case "transcribing":
      return "vc-dot is-transcribing";
    case "thinking":
      return hasPendingApproval ? "vc-dot is-warn" : "vc-dot is-thinking";
    case "acting":
      return "vc-dot is-acting";
    case "speaking":
      return "vc-dot is-speaking";
    case "setup_needed":
    case "mic_error":
    case "countdown":
      return "vc-dot is-warn";
    case "idle":
      return "vc-dot";
  }
}

function resolveBarToneClass(phase: VoiceControlPhase, hasPendingApproval: boolean): string {
  if (phase === "listening") return " is-listening";
  if (phase === "acting") return " is-acting";
  if (phase === "setup_needed" || phase === "mic_error" || (phase === "thinking" && hasPendingApproval)) {
    return " is-warn";
  }
  return "";
}

function buildLiveAnnouncement(
  phase: VoiceControlPhase,
  opts: {
    readonly stopSubRound: boolean;
    readonly stopping: boolean;
    readonly submitting: boolean;
    readonly hasPendingApproval: boolean;
    readonly sendMode: VoiceSendMode;
    readonly autoSendPaused: boolean;
    readonly readinessTitle: string;
    readonly micErrorTitle?: string | undefined;
  },
): string {
  if (phase === "countdown") {
    return opts.sendMode === "confirm" || opts.autoSendPaused
      ? "语音已识别，请确认后发送"
      : "语音已识别，两秒后自动发送，可立即发送、改成编辑或取消";
  }
  return describeVoicePhaseHeading(phase, {
    stopSubRound: opts.stopSubRound,
    stopping: opts.stopping,
    submitting: opts.submitting,
    hasPendingApproval: opts.hasPendingApproval,
    sendMode: opts.sendMode,
    autoSendPaused: opts.autoSendPaused,
    readinessTitle: opts.readinessTitle,
    ...(opts.micErrorTitle ? { micErrorTitle: opts.micErrorTitle } : {}),
  });
}

export function VoiceControlBar({
  phase,
  readiness,
  micError = null,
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
  onOpenVoiceSettings,
  onOpenPermissionsSettings,
}: VoiceControlBarProps) {
  if (phase === "idle") return null;

  const heading = describeVoicePhaseHeading(phase, {
    stopSubRound,
    stopping,
    submitting,
    hasPendingApproval,
    sendMode,
    countdownRemainingMs,
    autoSendPaused,
    readinessTitle: readiness.title,
    ...(micError?.title ? { micErrorTitle: micError.title } : {}),
  });

  const liveText = buildLiveAnnouncement(phase, {
    stopSubRound,
    stopping,
    submitting,
    hasPendingApproval,
    sendMode,
    autoSendPaused,
    readinessTitle: readiness.title,
    micErrorTitle: micError?.title,
  });

  const showCountdownProgress = phase === "countdown" && sendMode === "auto" && !autoSendPaused;
  const progressRatio = showCountdownProgress
    ? Math.max(0, Math.min(1, countdownRemainingMs / VOICE_VAD_CONFIG.countdownMs))
    : 0;

  const isRunningPhase = phase === "thinking" || phase === "acting" || phase === "speaking";
  const showHostNotice = hostControlDisabled && !stopSubRound
    && (phase === "listening" || phase === "countdown" || isRunningPhase);
  const showMetaRow = phase === "countdown" || showHostNotice || (isRunningPhase && ttsAvailable);

  const detailText = (() => {
    switch (phase) {
      case "setup_needed":
        return `${readiness.detail} 音频仅在内存转写并发送至你开启的语音接口，不会落盘留存。`;
      case "mic_error":
        return micError?.detail ?? "请检查麦克风设备与系统权限后再试。";
      case "listening":
        if (stopSubRound) return "说出「停止」或「取消」即可终止当前执行，其他语句不会发送。";
        if (firstUseNotice) return "音频将发往你在「设置 › 通用 › 语音」中配置的接口转写；说完稍停会自动结束。";
        return "说完稍作停顿会自动识别，也可点击「说完了」立即结束。";
      case "transcribing":
        return stopSubRound
          ? "识别到停止口令后将立即中止当前任务。"
          : "正在把刚才说的话转成文字，仅用于本轮指令。";
      case "countdown":
        return null;
      case "thinking":
        if (stopping) return "正在通知派司安全停下，已发出的外部操作结果待核实。";
        if (hasPendingApproval) return "请在上方审批卡片中亲自确认或拒绝，语音不会代为批准。";
        return "已发给派司处理，可随时点击停止。";
      case "acting":
        return stopping
          ? "正在停止本机操作，已发出的动作不会自动重放。"
          : "受外置安全护栏实时保护，遇锁屏、密码框或你动键鼠会立即让权。";
      case "speaking":
        return stopping ? "正在停止朗读…" : "正在朗读本轮回复，点停止可立即静音。";
      case "idle":
        return null;
    }
  })();

  return (
    <div
      className={`vc-bar${resolveBarToneClass(phase, hasPendingApproval)}`}
      data-voice-control-bar="true"
      data-voice-phase={phase}
      role="region"
      aria-label="语音操控状态"
    >
      <span className="vc-sr-only" aria-live="polite" aria-atomic="true">
        {liveText}
      </span>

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
                <button
                  type="button"
                  id="btn-voice-open-settings"
                  className="btn btn-sm btn-primary"
                  onClick={onOpenVoiceSettings}
                >
                  {readiness.actionLabel}
                </button>
              )}
              <button type="button" className="btn btn-sm btn-soft" onClick={onDismiss}>
                关闭
              </button>
            </>
          )}

          {phase === "mic_error" && (
            <>
              {micError?.kind !== "unsupported" && (
                <button type="button" id="btn-voice-retry-mic" className="btn btn-sm btn-primary" onClick={onRetryMic}>
                  重试
                </button>
              )}
              <button type="button" className="btn btn-sm btn-soft" onClick={onDismiss}>
                关闭
              </button>
            </>
          )}

          {phase === "listening" && (
            <>
              <button
                type="button"
                id="btn-voice-finish-recording"
                className="btn btn-sm btn-primary"
                onClick={onFinishRecording}
              >
                说完了
              </button>
              <button
                type="button"
                id="btn-voice-control-stop"
                className="vc-stop-btn"
                onClick={onStop}
              >
                <StopIcon /> 停止
              </button>
            </>
          )}

          {phase === "transcribing" && (
            <button
              type="button"
              id="btn-voice-control-stop"
              className="vc-stop-btn"
              onClick={onStop}
            >
              <StopIcon /> 停止
            </button>
          )}

          {phase === "countdown" && (
            <>
              <button
                type="button"
                id="btn-voice-send-now"
                className="btn btn-sm btn-primary"
                disabled={submitting || !previewText.trim()}
                onClick={onSendNow}
              >
                立即发送
              </button>
              <button
                type="button"
                id="btn-voice-edit-draft"
                className="btn btn-sm btn-soft"
                disabled={submitting}
                onClick={onEditDraft}
              >
                改成编辑
              </button>
              <button
                type="button"
                id="btn-voice-control-stop"
                className="vc-stop-btn"
                onClick={onStop}
              >
                取消
              </button>
            </>
          )}

          {isRunningPhase && (
            <>
              {canSayStop && !stopping && (
                <button
                  type="button"
                  id="btn-voice-say-stop"
                  className="btn btn-sm btn-soft"
                  onClick={onStartStopVoice}
                >
                  <MicIcon /> 说停止
                </button>
              )}
              <button
                type="button"
                id="btn-voice-control-stop"
                className="vc-stop-btn"
                disabled={stopping}
                onClick={onStop}
              >
                <StopIcon /> {stopping ? "正在停止…" : "停止"}
              </button>
            </>
          )}
        </div>
      </div>

      {phase === "countdown" && (
        <>
          <div className="vc-preview-text" data-voice-preview-text="true">
            {previewText}
          </div>
          {showCountdownProgress && (
            <div className="vc-progress-track" aria-hidden="true">
              <div
                className="vc-progress-fill"
                style={{ transform: `scaleX(${progressRatio})` }}
              />
            </div>
          )}
          {autoSendPauseReason && (
            <div className="vc-notice is-warn" data-voice-gate-reason="true">
              {autoSendPauseReason}
            </div>
          )}
        </>
      )}

      {showMetaRow && (
        <div className="vc-meta-row">
          <div className="vc-actions">
            {phase === "countdown" && (
              <button
                type="button"
                id="btn-voice-send-mode"
                className="vc-chip-toggle"
                aria-pressed={sendMode === "confirm"}
                onClick={onToggleSendMode}
              >
                {sendMode === "confirm" ? "先确认再发" : "自动发送（2秒）"}
              </button>
            )}
            {ttsAvailable && (phase === "countdown" || isRunningPhase) && (
              <button
                type="button"
                id="btn-voice-auto-speak"
                className="vc-chip-toggle"
                aria-pressed={autoSpeak}
                onClick={onToggleAutoSpeak}
              >
                {autoSpeak ? "朗读回复：开" : "朗读回复：关"}
              </button>
            )}
          </div>

          {showHostNotice && (
            <span className="vc-notice" data-voice-host-disabled="true">
              本机操控未开启，仍可对派司说话
              {onOpenPermissionsSettings && (
                <button
                  type="button"
                  id="btn-voice-open-permissions"
                  className="vc-link-btn"
                  onClick={onOpenPermissionsSettings}
                >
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

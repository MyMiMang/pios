import { useState } from "react";
import type { VoiceModePhase, VoiceModeSend } from "@pios/contracts";
import {
  describeContinuousPhaseHeading, describeVoiceModeSendPolicy, VOICE_VAD_CONFIG,
} from "../api/voice-control.ts";
import type { ContinuousVoiceState } from "../state/voice-mode-engine-types.ts";
import { CloseIcon, HelpCircleIcon, StopIcon, VolumeIcon, VolumeMuteIcon } from "./Icons.tsx";

export interface ContinuousVoiceBarProps {
  readonly state: ContinuousVoiceState;
  readonly sendPolicy: VoiceModeSend;
  readonly hostControlDisabled?: boolean | undefined;
  readonly ttsAvailable?: boolean | undefined;
  readonly autoSpeak?: boolean | undefined;
  readonly onFinishUtterance: () => void;
  readonly onStop: () => void;
  readonly onInterruptSpeaking?: (() => void) | undefined;
  readonly onSendNow: () => void;
  readonly onCancelPreview: () => void;
  readonly onEditDraft: () => void;
  readonly onSelectSendPolicy: (policy: VoiceModeSend) => void;
  readonly onToggleAutoSpeak: () => void;
  readonly onSwitchToCloud: () => void;
  readonly onRetry: () => void;
  readonly onDismiss: () => void;
  readonly onOpenVoiceSettings?: (() => void) | undefined;
  readonly onOpenPermissionsSettings?: (() => void) | undefined;
}

const SEND_POLICY_CYCLE: readonly VoiceModeSend[] = ["direct", "preview_2s", "manual"];

function nextSendPolicy(cur: VoiceModeSend): VoiceModeSend {
  const idx = SEND_POLICY_CYCLE.indexOf(cur);
  return SEND_POLICY_CYCLE[(idx + 1) % SEND_POLICY_CYCLE.length] ?? "direct";
}

function resolveDotClass(phase: VoiceModePhase): string {
  switch (phase) {
    case "listening": return "vc-dot is-listening";
    case "arming":
    case "recognizing":
    case "thinking": return "vc-dot is-thinking";
    case "acting": return "vc-dot is-acting";
    case "speaking": return "vc-dot is-speaking";
    case "preview":
    case "awaiting_approval":
    case "stopping":
    case "error": return "vc-dot is-warn";
    case "ended": return "vc-dot";
  }
}

function resolveToneClass(phase: VoiceModePhase): string {
  if (phase === "listening") return " is-listening";
  if (phase === "speaking") return " is-speaking";
  if (phase === "acting") return " is-acting";
  if (phase === "awaiting_approval" || phase === "error" || phase === "stopping") return " is-warn";
  return "";
}

function resolveDetailText(state: ContinuousVoiceState): string | null {
  switch (state.phase) {
    case "listening":
      if (state.notice) return state.notice;
      if (state.backgrounded) return "已切到后台持续收音，按 Esc 或点悬浮条可秒停。";
      if (state.stt === "local_onnx") return "本地高精度离线";
      return state.stt === "local_streaming" ? "本机离线" : null;
    case "awaiting_approval":
      return "请在上方确认，或点顶部悬浮条「去确认」；口头「确认」不会代为批准。";
    case "error":
      return state.micError?.detail || state.reasonSummary || "已安全停止。";
    default:
      return null;
  }
}

function resolveHelpText(state: ContinuousVoiceState): string {
  if (state.stt === "local_onnx") {
    return "本地高精度离线语音通话（全程本机识别，录音不上传云端），说完稍停自动发送并播报回复；派司说话时可点「打断」接着说，随时说「停」或按 Esc 挂断。高危操作仍强制人工确认。";
  }
  if (state.stt === "local_streaming") {
    return "本机离线语音通话（不上传云端），说完稍停自动发送并播报回复；派司说话时可点「打断」接着说，随时说「停」或按 Esc 挂断。高危操作仍强制人工确认。";
  }
  return "连续语音通话中，说完稍停自动发送并播报回复；派司说话时可点「打断」接着说，随时说「停」或按 Esc 挂断。高危操作仍强制人工确认。";
}

function resolveLiveText(state: ContinuousVoiceState, sendPolicy: VoiceModeSend): string {
  if (state.phase === "preview") {
    return sendPolicy === "manual" || state.preview?.autoDisarmed
      ? "语音已识别，请确认后发送"
      : "语音已识别，两秒后自动发送，可撤回继续听或改成编辑";
  }
  if (state.phase === "error") return state.reasonSummary || "语音通话已暂停";
  return describeContinuousPhaseHeading(state.phase, {
    round: state.round,
    action: state.action,
    sendPolicy,
    autoSendPaused: state.preview?.autoDisarmed ?? false,
    hasSpeech: Boolean(state.utteranceId || state.partialText.trim()),
  });
}

export function ContinuousVoiceControlBar({
  state,
  sendPolicy,
  hostControlDisabled = false,
  ttsAvailable = false,
  autoSpeak = true,
  onFinishUtterance,
  onStop,
  onInterruptSpeaking,
  onSendNow,
  onCancelPreview,
  onEditDraft,
  onSelectSendPolicy,
  onToggleAutoSpeak,
  onSwitchToCloud,
  onRetry,
  onDismiss,
  onOpenVoiceSettings,
  onOpenPermissionsSettings,
}: ContinuousVoiceBarProps) {
  const [helpOpen, setHelpOpen] = useState(false);
  if (state.phase === "ended") return null;

  const hasSpeech = Boolean(state.utteranceId || state.partialText.trim());
  const heading = state.phase === "error" && state.micError?.title
    ? state.micError.title
    : describeContinuousPhaseHeading(state.phase, {
      round: state.round,
      action: state.action,
      sendPolicy,
      countdownRemainingMs: state.countdownRemainingMs,
      autoSendPaused: state.preview?.autoDisarmed ?? false,
      hasSpeech,
    });
  const detailText = resolveDetailText(state);
  const liveText = resolveLiveText(state, sendPolicy);
  const showProgress = state.phase === "preview" && sendPolicy === "preview_2s" && !state.preview?.autoDisarmed;
  const progressRatio = showProgress
    ? Math.max(0, Math.min(1, state.countdownRemainingMs / VOICE_VAD_CONFIG.countdownMs))
    : 0;
  const showDirectNotice = sendPolicy === "direct" && state.active && state.phase !== "stopping";
  const showPartial = Boolean(state.partialText && (state.phase === "listening" || state.phase === "recognizing"));
  const showHostNotice = hostControlDisabled && state.active && state.phase !== "stopping";
  const showMetaRow = state.active && state.phase !== "stopping";

  return (
    <div
      className={`vc-bar${resolveToneClass(state.phase)}`}
      data-voice-control-bar="true"
      data-voice-mode="continuous"
      data-voice-phase={state.phase}
      role="region"
      aria-label="语音通话状态"
    >
      <span className="vc-sr-only" aria-live="polite" aria-atomic="true">{liveText}</span>

      <div className="vc-head">
        <div className="vc-status-group">
          <span className={resolveDotClass(state.phase)} aria-hidden="true" />
          <span className="vc-heading tabular" data-voice-heading="true">{heading}</span>
          {state.canSayStop && state.phase !== "speaking" && (
            <span className="vc-say-stop-tag" data-voice-can-say-stop="true">可说停</span>
          )}
          {state.backgrounded && state.active && state.phase !== "stopping" && (
            <span className="vc-say-stop-tag" data-voice-background-listening="true">后台收音中</span>
          )}
          {detailText && <span className="vc-detail">{detailText}</span>}
        </div>

        <div className="vc-actions">
          {state.phase === "listening" && (
            <button
              type="button"
              id="btn-voice-finish-recording"
              className="btn btn-sm btn-soft"
              onClick={onFinishUtterance}
            >
              说完了
            </button>
          )}

          {state.phase === "speaking" && onInterruptSpeaking && (
            <button
              type="button"
              id="btn-voice-interrupt"
              data-voice-interrupt="true"
              className="btn btn-sm btn-primary"
              title="打断播报并直接继续说话"
              onClick={onInterruptSpeaking}
            >
              打断
            </button>
          )}

          {state.phase === "preview" && (
            <>
              <button
                type="button"
                id="btn-voice-send-now"
                className="btn btn-sm btn-primary"
                disabled={!state.preview?.text.trim()}
                onClick={onSendNow}
              >
                立即发送
              </button>
              <button type="button" id="btn-voice-edit-draft" className="btn btn-sm btn-soft" onClick={onEditDraft}>
                改成编辑
              </button>
              <button type="button" id="btn-voice-cancel-preview" className="btn btn-sm btn-soft" onClick={onCancelPreview}>
                撤回继续听
              </button>
            </>
          )}

          {state.active && state.phase !== "stopping" && ttsAvailable && (
            <button
              type="button"
              id="btn-voice-auto-speak"
              className={`vc-mute-btn${autoSpeak ? "" : " is-muted"}`}
              aria-pressed={!autoSpeak}
              aria-label={autoSpeak ? "静音播报" : "开启播报"}
              title={autoSpeak ? "点击静音回复播报" : "已静音，点击开启回复播报"}
              onClick={onToggleAutoSpeak}
            >
              {autoSpeak ? <VolumeIcon /> : <VolumeMuteIcon />}
              <span>{autoSpeak ? "开声" : "静音"}</span>
            </button>
          )}

          {state.active && (
            <button
              type="button"
              id="btn-voice-control-stop"
              className="vc-stop-btn"
              disabled={state.phase === "stopping"}
              onClick={onStop}
            >
              <StopIcon /> {state.phase === "stopping" ? "正在挂断…" : "挂断"}
            </button>
          )}

          {state.phase === "error" && (
            <>
              {state.canSwitchToCloud && (
                <button
                  type="button"
                  id="btn-voice-switch-cloud"
                  className="btn btn-sm btn-primary"
                  onClick={onSwitchToCloud}
                >
                  改用已配置云端
                </button>
              )}
              {state.micError?.kind !== "unsupported" && (
                <button type="button" id="btn-voice-retry-mic" className="btn btn-sm btn-soft" onClick={onRetry}>
                  重试
                </button>
              )}
              {(state.reason === "local_unavailable" || state.reason === "route_unavailable") && onOpenVoiceSettings && (
                <button type="button" id="btn-voice-open-settings" className="btn btn-sm btn-soft" onClick={onOpenVoiceSettings}>
                  {state.reason === "route_unavailable" ? "去配置操控模型" : "去设置语音"}
                </button>
              )}
              <button
                type="button"
                className="pios-icon-close"
                aria-label="关闭"
                title="关闭"
                onClick={onDismiss}
              >
                <CloseIcon />
              </button>
            </>
          )}
          {state.active && state.phase !== "stopping" && (
            <button
              type="button"
              className="vc-icon-btn"
              aria-label="语音操控安全说明"
              aria-expanded={helpOpen}
              title="查看说明"
              onClick={() => setHelpOpen(v => !v)}
            >
              <HelpCircleIcon />
            </button>
          )}
        </div>
      </div>

      {helpOpen && state.active && (
        <div className="vc-help-tip" role="note">{resolveHelpText(state)}</div>
      )}

      {showPartial && (
        <div className="vc-partial-text" data-voice-partial-text="true">{state.partialText}</div>
      )}

      {state.phase === "preview" && state.preview && (
        <>
          <div className="vc-preview-text" data-voice-preview-text="true">{state.preview.text}</div>
          {showProgress && (
            <div className="vc-progress-track" aria-hidden="true">
              <div className="vc-progress-fill" style={{ transform: `scaleX(${progressRatio})` }} />
            </div>
          )}
          {state.preview.pauseReason && (
            <div className="vc-notice is-warn" data-voice-gate-reason="true">{state.preview.pauseReason}</div>
          )}
        </>
      )}

      {state.phase === "error" && state.technicalReason && (
        <details className="vc-tech-fold" data-voice-technical-reason="true">
          <summary>查看技术原因</summary>
          <code className="mono">{state.technicalReason}</code>
        </details>
      )}

      {showMetaRow && (
        <div className="vc-meta-row">
          <div className="vc-actions">
            <button
              type="button"
              id="btn-voice-send-mode"
              className="vc-chip-toggle"
              aria-pressed={sendPolicy !== "direct"}
              onClick={() => onSelectSendPolicy(nextSendPolicy(sendPolicy))}
            >
              发句：{describeVoiceModeSendPolicy(sendPolicy)}
            </button>
          </div>

          <div className="vc-actions">
            {showDirectNotice && (
              <span className="vc-notice" data-voice-direct-notice="true">
                识别后直接发送；支付、发信、删除、终端等高危操作仍需你手动确认
              </span>
            )}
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
        </div>
      )}
    </div>
  );
}

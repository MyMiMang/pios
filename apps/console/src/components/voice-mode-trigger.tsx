import { useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import type { VoiceModePhase, VoiceModeSend } from "@pios/contracts";
import type { VoiceControlPhase } from "../api/voice-control.ts";
import type { VoiceEntryMode } from "../state/voice-mode-prefs.ts";
import { IconSwapSlot } from "./ActionIconButton.tsx";
import { ChevronDownIcon, MicIcon, StopIcon } from "./Icons.tsx";

export interface ChatVoiceInputBtnProps {
  readonly phase: VoiceControlPhase;
  readonly continuousPhase?: VoiceModePhase | undefined;
  readonly entryMode?: VoiceEntryMode | undefined;
  readonly sendPolicy?: VoiceModeSend | undefined;
  readonly disabled?: boolean | undefined;
  readonly menuOpen?: boolean | undefined;
  readonly onClick: () => void;
  readonly onToggleMenu?: (() => void) | undefined;
  readonly onCloseMenu?: (() => void) | undefined;
  readonly onSelectEntryMode?: ((mode: VoiceEntryMode) => void) | undefined;
  readonly onSelectSendPolicy?: ((policy: VoiceModeSend) => void) | undefined;
  readonly onOpenVoiceSettings?: (() => void) | undefined;
}

function resolveSingleButtonLabel(phase: VoiceControlPhase, entryMode: VoiceEntryMode): string {
  switch (phase) {
    case "listening":
    case "transcribing":
    case "thinking":
    case "acting":
    case "speaking":
      return "停止语音操控";
    case "countdown":
      return "取消语音发送";
    case "setup_needed":
    case "mic_error":
      return "关闭语音提示";
    case "idle":
      return entryMode === "continuous" ? "开始语音通话（连续操控）" : "单句语音输入";
  }
}

function resolveContinuousButtonLabel(phase: VoiceModePhase): string {
  if (phase === "stopping") return "正在挂断语音通话";
  if (phase === "error") return "关闭语音提示";
  return "挂断语音通话";
}

export function ChatVoiceInputBtn({
  phase,
  continuousPhase,
  entryMode = "continuous",
  sendPolicy = "direct",
  disabled = false,
  menuOpen = false,
  onClick,
  onToggleMenu,
  onCloseMenu,
  onSelectEntryMode,
  onSelectSendPolicy,
  onOpenVoiceSettings,
}: ChatVoiceInputBtnProps) {
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen || !onCloseMenu || typeof document === "undefined") return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) {
        onCloseMenu();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) onCloseMenu();
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen, onCloseMenu]);

  const hasContinuous = Boolean(continuousPhase && continuousPhase !== "ended");
  const isContinuousActive = Boolean(hasContinuous && continuousPhase !== "error");
  const isSingleActive = phase !== "idle" && phase !== "setup_needed" && phase !== "mic_error";
  const isActiveStop = isContinuousActive || isSingleActive;
  const isListening = continuousPhase === "listening" || (!hasContinuous && phase === "listening");
  const effectivePhase = hasContinuous && continuousPhase ? continuousPhase : phase;
  const canOpenMenu = Boolean(onToggleMenu && onSelectEntryMode && !isActiveStop);
  const cls = [
    "composer-icon-btn vc-icon-trigger",
    !canOpenMenu ? "is-solo" : "",
    isListening ? "is-recording is-voice-active" : isActiveStop || phase !== "idle" || hasContinuous ? "is-voice-active" : "",
  ].filter(Boolean).join(" ");
  const ariaLabel = hasContinuous && continuousPhase
    ? resolveContinuousButtonLabel(continuousPhase)
    : resolveSingleButtonLabel(phase, entryMode);

  const handleContextMenu = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (!canOpenMenu || !onToggleMenu) return;
    e.preventDefault();
    onToggleMenu();
  };

  const buttonNode = (
    <button
      type="button"
      id="btn-chat-voice-input"
      className={cls}
      data-voice-control-trigger="true"
      data-voice-phase={effectivePhase}
      data-voice-entry-mode={entryMode}
      disabled={disabled || continuousPhase === "stopping"}
      aria-pressed={isActiveStop}
      aria-label={ariaLabel}
      title={ariaLabel}
      onClick={onClick}
      onContextMenu={handleContextMenu}
    >
      <IconSwapSlot icon={<MicIcon />} activeIcon={<StopIcon />} active={isActiveStop} />
      {!isActiveStop && entryMode === "continuous" && (
        <span className="vc-cont-dot" aria-hidden="true" />
      )}
    </button>
  );

  if (!onSelectEntryMode) return buttonNode;

  return (
    <div ref={wrapRef} className="vc-trigger-wrap is-compact">
      {buttonNode}
      {canOpenMenu && (
        <button
          type="button"
          id="btn-voice-mode-menu"
          className="vc-trigger-caret"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label="切换语音操控模式"
          title="切换单句发送或连续操控"
          onClick={onToggleMenu}
        >
          <span className="pios-chevron is-caret" aria-hidden="true"><ChevronDownIcon /></span>
        </button>
      )}
      {menuOpen && canOpenMenu && (
        <div className="orca-menu-pop is-above vc-mode-pop" role="menu" aria-label="语音通话模式">
          <div className="orca-menu-title">语音通话入口</div>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={entryMode === "continuous"}
            className={`orca-menu-item${entryMode === "continuous" ? " is-selected" : ""}`}
            onClick={() => { onSelectEntryMode("continuous"); onCloseMenu?.(); }}
          >
            <span>
              语音通话（连续操控）
              <span className="orca-menu-sub">点一次像打电话一样持续聊，随时可打断、说「停」或挂断</span>
            </span>
            <span>{entryMode === "continuous" ? "✓" : ""}</span>
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={entryMode === "single"}
            className={`orca-menu-item${entryMode === "single" ? " is-selected" : ""}`}
            onClick={() => { onSelectEntryMode("single"); onCloseMenu?.(); }}
          >
            <span>
              单句发送
              <span className="orca-menu-sub">按一次说一句，说完自动释放麦克风</span>
            </span>
            <span>{entryMode === "single" ? "✓" : ""}</span>
          </button>

          {onSelectSendPolicy && (
            <>
              <div className="orca-menu-title vc-menu-sep">连续发句方式</div>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={sendPolicy === "direct"}
                className={`orca-menu-item${sendPolicy === "direct" ? " is-selected" : ""}`}
                onClick={() => { onSelectSendPolicy("direct"); onCloseMenu?.(); }}
              >
                <span>
                  连续直达（默认）
                  <span className="orca-menu-sub">识别后直接发送；支付、发信、删除、回车等高危操作仍需你手动确认</span>
                </span>
                <span>{sendPolicy === "direct" ? "✓" : ""}</span>
              </button>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={sendPolicy === "preview_2s"}
                className={`orca-menu-item${sendPolicy === "preview_2s" ? " is-selected" : ""}`}
                onClick={() => { onSelectSendPolicy("preview_2s"); onCloseMenu?.(); }}
              >
                <span>
                  2 秒可撤回
                  <span className="orca-menu-sub">识别后留 2 秒可撤回或改成编辑</span>
                </span>
                <span>{sendPolicy === "preview_2s" ? "✓" : ""}</span>
              </button>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={sendPolicy === "manual"}
                className={`orca-menu-item${sendPolicy === "manual" ? " is-selected" : ""}`}
                onClick={() => { onSelectSendPolicy("manual"); onCloseMenu?.(); }}
              >
                <span>
                  先确认再发
                  <span className="orca-menu-sub">每句识别后由你点击「立即发送」</span>
                </span>
                <span>{sendPolicy === "manual" ? "✓" : ""}</span>
              </button>
            </>
          )}

          {onOpenVoiceSettings && (
            <button
              type="button"
              role="menuitem"
              className="orca-menu-item vc-menu-sep"
              onClick={() => { onCloseMenu?.(); onOpenVoiceSettings(); }}
            >
              <span>打开语音设置…</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

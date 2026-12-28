import { lazy, Suspense } from "react";
import type { ModelPick, RunId } from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import { ChatPermissionToggle } from "./ChatPermissionToggle.tsx";
import { ChatVoiceInputBtn, type ChatVoiceInputBtnProps } from "./voice-mode-trigger.tsx";
import { ChevronDownIcon, ClipIcon, SplitIcon, StopIcon } from "./Icons.tsx";

const ModelPickerPopover = lazy(() => import("./ModelPickerPopover.tsx").then(m => ({ default: m.ModelPickerPopover })));

export interface ComposerToolbarProps {
  readonly attachmentCount: number;
  readonly uploading: boolean;
  readonly fileMenuOpen: boolean;
  readonly permMenuOpen: boolean;
  readonly modelPopOpen: boolean;
  readonly permissions?: PermissionsActions | undefined;
  readonly voiceButtonProps: ChatVoiceInputBtnProps;
  readonly channels: readonly ChannelOption[];
  readonly gmRoute: ModelPick;
  readonly modelShortName: string;
  readonly thinkLabel: string | null;
  readonly supportsFast: boolean;
  readonly activeChatRunId: RunId | null;
  readonly canSend: boolean;
  readonly controlBusy: boolean;
  readonly runControlBusy: boolean;
  readonly followUpTitle: string;
  readonly steerTitle: string;
  readonly onToggleFileMenu: () => void;
  readonly onTogglePermMenu: () => void;
  readonly onClosePermMenu: () => void;
  readonly onToggleModelPop: () => void;
  readonly onCloseModelPop: () => void;
  readonly onTurnTopic: () => void;
  readonly onSelectExecutiveModel: (next: ModelPick) => void;
  readonly onOpenModelSettings: () => void;
  readonly onSubmit: (target?: { readonly runId: RunId; readonly mode: "steer" | "followUp" }) => void;
  readonly onAbortRun: (runId: RunId) => void;
}

export function ComposerToolbar({
  attachmentCount,
  uploading,
  fileMenuOpen,
  permMenuOpen,
  modelPopOpen,
  permissions,
  voiceButtonProps,
  channels,
  gmRoute,
  modelShortName,
  thinkLabel,
  supportsFast,
  activeChatRunId,
  canSend,
  controlBusy,
  runControlBusy,
  followUpTitle,
  steerTitle,
  onToggleFileMenu,
  onTogglePermMenu,
  onClosePermMenu,
  onToggleModelPop,
  onCloseModelPop,
  onTurnTopic,
  onSelectExecutiveModel,
  onOpenModelSettings,
  onSubmit,
  onAbortRun,
}: ComposerToolbarProps) {
  const attachLabel = attachmentCount > 0 ? `添加附件（已选 ${attachmentCount} 项）` : "添加附件";

  return (
    <div className="composer-foot">
      <div className="composer-left">
        <button
          type="button"
          id="btn-chat-attach"
          className={`composer-icon-btn${attachmentCount > 0 ? " is-active" : ""}`}
          aria-label={attachLabel}
          title="添加图片、视频或文件"
          aria-expanded={fileMenuOpen}
          disabled={uploading}
          onClick={onToggleFileMenu}
        >
          <ClipIcon />
          {attachmentCount > 0 && (
            <span className="composer-icon-badge tabular pios-num-pop" key={attachmentCount} aria-hidden="true">
              {attachmentCount}
            </span>
          )}
        </button>

        {permissions && (
          <ChatPermissionToggle
            permissions={permissions}
            open={permMenuOpen}
            onToggleOpen={onTogglePermMenu}
            onClose={onClosePermMenu}
          />
        )}

        <button
          type="button"
          id="btn-chat-turn-topic"
          className="composer-icon-btn"
          aria-label="翻篇（开启新话题）"
          title="翻篇（开启新话题）"
          onClick={onTurnTopic}
        >
          <SplitIcon />
        </button>
      </div>

      <div className="composer-right-actions">
        <ChatVoiceInputBtn {...voiceButtonProps} />

        <div className="mp-trigger-wrap">
          <button
            type="button"
            id="btn-composer-model"
            className="mp-trigger is-subtle"
            aria-expanded={modelPopOpen}
            aria-haspopup="dialog"
            title={thinkLabel ? `${modelShortName} · ${thinkLabel}` : modelShortName}
            onClick={onToggleModelPop}
          >
            <span className="mp-trigger-label">{modelShortName}</span>
            {thinkLabel && <span className="mp-trigger-effort">· {thinkLabel}</span>}
            {gmRoute.fast && supportsFast && <span className="mp-fast-bolt" title="响应加速已开">⚡</span>}
            <span className="pios-chevron is-caret" aria-hidden="true"><ChevronDownIcon /></span>
          </button>

          {modelPopOpen && (
            <Suspense fallback={null}>
              <ModelPickerPopover
                channels={channels}
                current={gmRoute}
                placement="above-right"
                onSelect={onSelectExecutiveModel}
                onClose={onCloseModelPop}
                onOpenSettings={() => { onCloseModelPop(); onOpenModelSettings(); }}
              />
            </Suspense>
          )}
        </div>

        {activeChatRunId ? (
          <>
            {canSend && (
              <>
                <button
                  type="button"
                  id="btn-run-follow-up"
                  className="btn btn-sm btn-soft"
                  title={followUpTitle}
                  disabled={controlBusy}
                  onClick={() => onSubmit({ runId: activeChatRunId, mode: "followUp" })}
                >
                  排队
                </button>
                <button
                  type="button"
                  id="btn-run-steer"
                  className="btn btn-sm btn-primary"
                  title={steerTitle}
                  disabled={controlBusy}
                  onClick={() => onSubmit({ runId: activeChatRunId, mode: "steer" })}
                >
                  插话
                </button>
              </>
            )}
            <button
              type="button"
              id="btn-run-abort"
              className="send-circle is-stop"
              aria-label="停止生成"
              title="停止生成"
              disabled={runControlBusy}
              onClick={() => onAbortRun(activeChatRunId)}
            >
              <StopIcon />
            </button>
          </>
        ) : (
          <button
            type="button"
            id="btn-send"
            className="send-circle"
            aria-label="发送"
            title="发送"
            disabled={!canSend}
            onClick={() => onSubmit()}
          >
            ↑
          </button>
        )}
      </div>
    </div>
  );
}

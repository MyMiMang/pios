import { useEffect, useRef, useState } from "react";
import type { ImportedFileRef, ImportedFileSummary, RunId } from "@pios/contracts";
import { formatWorkspaceDirLabel } from "../api/chat-approvals-filter.ts";
import { resolveAttachmentFallbackPrompt } from "../api/chat-format.ts";
import { composeQuotedPrompt, type QuotedMessageDraft } from "../api/context-menu.ts";
import { toImportedFileRef } from "../api/tools-admin-format.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { isImeEvent, useImeGuard } from "../utils/ime.ts";
import { ChatImageBar, countAttachmentsByCategory, type useChatImageUpload } from "./ChatImageBar.tsx";
import { ChatQuoteBanner } from "./ChatMessageQuote.tsx";
import { ChatPermissionToggle } from "./ChatPermissionToggle.tsx";
import { ClipIcon, StopIcon } from "./Icons.tsx";

interface DepartmentAgentComposerProps {
  readonly canChat: boolean;
  readonly displayName: string;
  readonly modelLabel: string;
  readonly sending: boolean;
  readonly activeRunId: RunId | null;
  readonly quotedDraft: QuotedMessageDraft | null;
  readonly pendingDocs: readonly ImportedFileSummary[];
  readonly imgUpload: ReturnType<typeof useChatImageUpload>;
  readonly inputRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly piSession?: PiSessionActions | undefined;
  readonly permissions?: PermissionsActions | undefined;
  readonly workspaceDir?: string | null | undefined;
  readonly isDepartmentWorkspace?: boolean | undefined;
  readonly hasFileImport: boolean;
  readonly onClearQuote: () => void;
  readonly onRemoveDoc: (id: string) => void;
  readonly onSubmitMessage: (payload: string, refs: readonly ImportedFileRef[]) => Promise<boolean>;
  readonly onRunControl: (action: "steer" | "followUp", text: string) => Promise<boolean>;
}

export function DepartmentAgentComposer({
  canChat,
  displayName,
  modelLabel,
  sending,
  activeRunId,
  quotedDraft,
  pendingDocs,
  imgUpload,
  inputRef,
  piSession,
  permissions,
  workspaceDir,
  isDepartmentWorkspace = false,
  hasFileImport,
  onClearQuote,
  onRemoveDoc,
  onSubmitMessage,
  onRunControl,
}: DepartmentAgentComposerProps) {
  const [text, setText] = useState("");
  const [permMenuOpen, setPermMenuOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const ime = useImeGuard();

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const h = Math.max(40, Math.min(150, el.scrollHeight));
    el.style.height = `${h}px`;
    el.style.overflowY = el.scrollHeight > 150 ? "auto" : "hidden";
  }, [text, inputRef]);

  useEffect(() => {
    if (!permMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) {
        setPermMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPermMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [permMenuOpen]);

  const attachCount = imgUpload.images.length + pendingDocs.length;
  const canSend = canChat && !sending && !submitting && !imgUpload.uploading && (text.trim().length > 0 || attachCount > 0);

  const handleSubmit = async () => {
    if (!canSend) return;
    const refs: readonly ImportedFileRef[] = [
      ...imgUpload.images.map(i => i.ref),
      ...pendingDocs.map(toImportedFileRef),
    ];
    const raw = text.trim();
    const payload = composeQuotedPrompt(
      quotedDraft,
      raw || resolveAttachmentFallbackPrompt(countAttachmentsByCategory(refs)),
    );
    setSubmitting(true);
    try {
      const ok = await onSubmitMessage(payload, refs);
      if (ok) {
        setText("");
        onClearQuote();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleControl = async (action: "steer" | "followUp") => {
    if (!text.trim()) return;
    const ok = await onRunControl(action, composeQuotedPrompt(quotedDraft, text));
    if (ok) {
      setText("");
      onClearQuote();
    }
  };

  const workspaceLabel = formatWorkspaceDirLabel(workspaceDir, isDepartmentWorkspace);

  return (
    <div className="agent-chat-composer-wrap" ref={wrapRef}>
      {canChat ? (
        <>
          <div className={`composer-box${imgUpload.dragOver ? " is-drag-over" : ""}`} style={{ maxWidth: "none" }}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: "none" }}
              onChange={e => {
                const list = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = "";
                if (list.length > 0) void imgUpload.ingestMixedFiles(list);
              }}
            />

            {pendingDocs.length > 0 && (
              <div className="composer-chips">
                {pendingDocs.map(doc => (
                  <span key={doc.id} className="c-chip import">
                    附件：{doc.name}
                    <button type="button" aria-label={`移除附件 ${doc.name}`} onClick={() => onRemoveDoc(doc.id)}>×</button>
                  </span>
                ))}
              </div>
            )}

            <ChatQuoteBanner quote={quotedDraft} onClear={onClearQuote} />

            <ChatImageBar
              images={imgUpload.images}
              extraCount={pendingDocs.length}
              uploading={imgUpload.uploading}
              uploadProgress={imgUpload.uploadProgress}
              modelSupportsImage
              onRemove={imgUpload.removeImage}
              onClearAll={imgUpload.clearImages}
            />

            <textarea
              ref={inputRef}
              className="composer-input"
              rows={1}
              value={text}
              onChange={e => setText(e.target.value)}
              onPaste={imgUpload.handlePaste}
              onCompositionStart={ime.onCompositionStart}
              onCompositionEnd={ime.onCompositionEnd}
              onKeyDown={e => {
                if (e.key === "Escape" && !isImeEvent(e, ime) && quotedDraft) {
                  e.preventDefault();
                  onClearQuote();
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey && !isImeEvent(e, ime)) {
                  e.preventDefault();
                  if (activeRunId) {
                    if (piSession && text.trim()) void handleControl("steer");
                  } else {
                    void handleSubmit();
                  }
                }
              }}
              placeholder={
                activeRunId
                  ? `${displayName} 正在回复：输入可「插话」调整或「排队接着做」…`
                  : `直接给 ${displayName} 发消息，支持拖入视频、图片或文件、粘贴截图…`
              }
              aria-label={`给 ${displayName} 发消息`}
            />

            <div className="composer-foot">
              <div className="composer-left">
                {hasFileImport && (
                  <button
                    type="button"
                    className="icon-action"
                    disabled={imgUpload.uploading}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <ClipIcon /> 附件{attachCount > 0 ? ` (${attachCount})` : ""}
                  </button>
                )}
                {permissions && (
                  <ChatPermissionToggle
                    permissions={permissions}
                    open={permMenuOpen}
                    onToggleOpen={() => setPermMenuOpen(v => !v)}
                    onClose={() => setPermMenuOpen(false)}
                  />
                )}
                <span className="field-help">{modelLabel}</span>
              </div>
              <div className="composer-right-actions">
                {activeRunId && piSession ? (
                  <>
                    {text.trim() && (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-soft"
                          disabled={piSession.runControlBusy}
                          onClick={() => void handleControl("followUp")}
                        >
                          排队接着做
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={piSession.runControlBusy}
                          onClick={() => void handleControl("steer")}
                        >
                          插话
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-ghost"
                      disabled={piSession.runControlBusy}
                      onClick={() => void piSession.abortActiveRun(activeRunId)}
                    >
                      <StopIcon /> 停止
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="send-circle"
                    aria-label={sending ? "发送中" : "发送"}
                    title="发送"
                    disabled={!canSend}
                    onClick={() => void handleSubmit()}
                  >
                    ↑
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="composer-footline tabular" style={{ maxWidth: "none" }}>
            <span
              className="composer-footline-dir"
              data-agent-workspace-dir="true"
              title={workspaceDir?.trim() || "派司独立目录"}
            >
              {workspaceLabel}
            </span>
            <span>Enter 发送 · Shift+Enter 换行</span>
          </div>
        </>
      ) : (
        <div className="notice-box" style={{ textAlign: "center" }}>
          该成员已停用或所属小组已归档，当前仅保留历史记录查看。
        </div>
      )}
    </div>
  );
}

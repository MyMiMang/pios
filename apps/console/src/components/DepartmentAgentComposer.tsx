import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { ATTACHMENT_MAX_COUNT, type ImportedFileRef, type ImportedFileSummary, type RunId } from "@pios/contracts";
import { formatWorkspaceDirLabel } from "../api/chat-approvals-filter.ts";
import { resolveAttachmentFallbackPrompt } from "../api/chat-format.ts";
import { composeQuotedPrompt, type QuotedMessageDraft } from "../api/context-menu.ts";
import { toImportedFileRef } from "../api/tools-admin-format.ts";
import type { DirectComposerDraftSnapshot } from "../state/optimistic-chat.ts";
import { resolveRunControlHint, type RunControlTarget } from "../state/run-control-feedback.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { isImeEvent, useImeGuard } from "../utils/ime.ts";
import {
  ChatImageBar, countAttachmentsByCategory, prepareOutgoingAttachments, type useChatImageUpload,
} from "./ChatImageBar.tsx";
import { useChatMedia } from "./ChatMediaContext.tsx";
import { ChatQuoteBanner } from "./ChatMessageQuote.tsx";
import { ChatPermissionToggle } from "./ChatPermissionToggle.tsx";
import { ClipIcon, StopIcon } from "./Icons.tsx";

export interface DepartmentAgentDraftBridge {
  readonly isEmpty: () => boolean;
  readonly restore: (draft: DirectComposerDraftSnapshot) => void;
}

interface DepartmentAgentComposerProps {
  readonly canChat: boolean;
  readonly displayName: string;
  readonly modelLabel: string;
  readonly sending?: boolean | undefined;
  readonly activeRunId: RunId | null;
  readonly activeRunIsCli?: boolean | undefined;
  readonly runControlSending?: boolean | undefined;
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
  readonly onRestoreQuote?: ((draft: QuotedMessageDraft | null) => void) | undefined;
  readonly onClearDocs?: (() => void) | undefined;
  readonly onRestoreDocs?: ((docs: readonly ImportedFileSummary[]) => void) | undefined;
  readonly onRemoveDoc: (id: string) => void;
  readonly onShowToast?: ((msg: string) => void) | undefined;
  readonly draftBridgeRef?: MutableRefObject<DepartmentAgentDraftBridge | null> | undefined;
  readonly onSubmitMessage: (
    payload: string,
    refs: readonly ImportedFileRef[],
    draftSnapshot?: DirectComposerDraftSnapshot,
    runControl?: RunControlTarget,
  ) => Promise<boolean>;
}

export function DepartmentAgentComposer({
  canChat, displayName, modelLabel, sending = false, activeRunId,
  activeRunIsCli = false, runControlSending = false, quotedDraft, pendingDocs,
  imgUpload, inputRef, piSession, permissions, workspaceDir, isDepartmentWorkspace = false,
  hasFileImport, onClearQuote, onRestoreQuote, onClearDocs, onRestoreDocs, onRemoveDoc,
  onShowToast, draftBridgeRef, onSubmitMessage,
}: DepartmentAgentComposerProps) {
  void sending;
  const [text, setText] = useState("");
  const [permMenuOpen, setPermMenuOpen] = useState(false);
  const [normalizing, setNormalizing] = useState(false);
  const { normalizeImportBatch } = useChatMedia();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const ime = useImeGuard();
  const draftStateRef = useRef({ text, quotedDraft, pendingDocs, images: imgUpload.images });
  draftStateRef.current = { text, quotedDraft, pendingDocs, images: imgUpload.images };

  useEffect(() => {
    if (!draftBridgeRef) return;
    const bridge: DepartmentAgentDraftBridge = {
      isEmpty: () => {
        const cur = draftStateRef.current;
        return cur.text.trim().length === 0 && cur.quotedDraft === null
          && cur.pendingDocs.length === 0 && cur.images.length === 0;
      },
      restore: (draft: DirectComposerDraftSnapshot) => {
        draftStateRef.current = {
          text: draft.rawText, quotedDraft: draft.quotedDraft,
          pendingDocs: draft.pendingDocs, images: draft.pendingImages,
        };
        setText(draft.rawText);
        if (onRestoreQuote) onRestoreQuote(draft.quotedDraft);
        else if (!draft.quotedDraft) onClearQuote();
        if (draft.pendingDocs.length > 0) onRestoreDocs?.(draft.pendingDocs);
        imgUpload.restoreImages(draft.pendingImages);
        requestAnimationFrame(() => inputRef.current?.focus());
      },
    };
    draftBridgeRef.current = bridge;
    return () => { if (draftBridgeRef.current === bridge) draftBridgeRef.current = null; };
  }, [draftBridgeRef, imgUpload.restoreImages, onRestoreQuote, onClearQuote, onRestoreDocs, inputRef]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    if (!text) {
      el.style.height = "40px";
      el.style.overflowY = "hidden";
      return;
    }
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
  const canSend = canChat && !normalizing && !imgUpload.uploading && (text.trim().length > 0 || attachCount > 0);
  const controlBusy = Boolean(piSession?.runControlBusy) || runControlSending;
  const runHint = resolveRunControlHint(activeRunIsCli);

  const commitOptimisticClearAndSend = (
    rawText: string,
    docs: readonly ImportedFileSummary[],
    refs: readonly ImportedFileRef[],
    runControl?: RunControlTarget,
  ) => {
    const detachedImages = imgUpload.detachImagesForSend();
    const draftSnapshot: DirectComposerDraftSnapshot = {
      rawText,
      quotedDraft,
      pendingDocs: docs,
      pendingImages: detachedImages,
    };
    const payload = composeQuotedPrompt(
      quotedDraft,
      rawText.trim() || resolveAttachmentFallbackPrompt(countAttachmentsByCategory(refs)),
    );
    draftStateRef.current = { text: "", quotedDraft: null, pendingDocs: [], images: [] };
    setText("");
    onClearQuote();
    onClearDocs?.();
    if (inputRef.current) {
      inputRef.current.style.height = "40px";
      inputRef.current.style.overflowY = "hidden";
    }
    void onSubmitMessage(payload, refs, draftSnapshot, runControl);
  };

  const handleSubmit = (runControl?: RunControlTarget) => {
    if (!canSend || (runControl && controlBusy)) return;
    const rawText = text;
    const docs = pendingDocs;
    const rawRefs: readonly ImportedFileRef[] = [
      ...imgUpload.images.map(i => i.ref),
      ...docs.map(toImportedFileRef),
    ];
    if (rawRefs.length <= ATTACHMENT_MAX_COUNT) {
      commitOptimisticClearAndSend(rawText, docs, rawRefs, runControl);
      return;
    }
    setNormalizing(true);
    void prepareOutgoingAttachments(rawRefs, normalizeImportBatch, onShowToast)
      .then(res => {
        if (!res.ok) return;
        commitOptimisticClearAndSend(rawText, docs, res.items, runControl);
      })
      .finally(() => { setNormalizing(false); });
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

            {activeRunId && piSession && (
              <div className="composer-run-hint" data-run-control-channel={activeRunIsCli ? "cli" : "direct"} role="status">
                {runHint.hint}
              </div>
            )}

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
                  if (activeRunId && piSession) {
                    if (canSend && !controlBusy) handleSubmit({ runId: activeRunId, mode: "steer" });
                  } else {
                    handleSubmit();
                  }
                }
              }}
              placeholder={
                activeRunId
                  ? `${displayName} 正在回复：输入可「插话」调整或「排队」等本轮完成…`
                  : `直接给 ${displayName} 发消息，支持拖入视频、图片或文件、粘贴截图…`
              }
              aria-label={`给 ${displayName} 发消息`}
            />

            <div className="composer-foot">
              <div className="composer-left">
                {hasFileImport && (
                  <button
                    type="button"
                    className={`composer-icon-btn${attachCount > 0 ? " is-active" : ""}`}
                    aria-label={attachCount > 0 ? `添加附件（已选 ${attachCount} 项）` : "添加附件"}
                    title="添加图片、视频或文件"
                    disabled={imgUpload.uploading}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <ClipIcon />
                    {attachCount > 0 && (
                      <span className="composer-icon-badge tabular pios-num-pop" key={attachCount} aria-hidden="true">
                        {attachCount}
                      </span>
                    )}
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
                    {canSend && (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-soft"
                          title={runHint.followUpTitle}
                          disabled={controlBusy}
                          onClick={() => handleSubmit({ runId: activeRunId, mode: "followUp" })}
                        >
                          排队
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          title={runHint.steerTitle}
                          disabled={controlBusy}
                          onClick={() => handleSubmit({ runId: activeRunId, mode: "steer" })}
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
                    aria-label="发送"
                    title="发送"
                    disabled={!canSend}
                    onClick={() => handleSubmit()}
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

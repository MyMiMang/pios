import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import {
  ATTACHMENT_MAX_COUNT,
  type ArtifactId, type ArtifactSummary, type ImportedFileRef, type ImportedFileSummary, type Mission,
  type ModelPick, type PiSkillView, type PromptTemplateView, type RunId, type SegmentId,
} from "@pios/contracts";
import {
  findCatalogModel, formatChannelShortBadge, formatThinkingLabel, type ChannelOption,
} from "../api/catalog.ts";
import {
  applySlashSelection, buildSlashCandidates, detectSlashQuery, filterSlashCandidates,
  resolveAttachmentFallbackPrompt, type SlashCommandItem,
} from "../api/chat-format.ts";
import type { QuotedMessageDraft } from "../api/context-menu.ts";
import { toImportedFileRef } from "../api/tools-admin-format.ts";
import type { ActiveHostActionsByRun } from "../api/voice-control.ts";
import type { ComposerDraftSnapshot } from "../state/optimistic-chat.ts";
import { resolveRunControlHint, type RunControlTarget } from "../state/run-control-feedback.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { isImeEvent, useImeGuard } from "../utils/ime.ts";
import {
  ChatImageBar, countAttachmentsByCategory, prepareOutgoingAttachments, useChatImageUpload,
} from "./ChatImageBar.tsx";
import { useChatMedia } from "./ChatMediaContext.tsx";
import { ChatQuoteBanner } from "./ChatMessageQuote.tsx";
import { ChatPermissionToggle } from "./ChatPermissionToggle.tsx";
import { ChatVoiceInputBtn, useVoiceControlController, type LatestAssistantReply } from "./ChatVoiceInputBtn.tsx";
import { ChevronDownIcon, ClipIcon, SplitIcon, StopIcon } from "./Icons.tsx";
import { VoiceControlBar } from "./VoiceControlBar.tsx";

const ChatImportPicker = lazy(() => import("./ChatImportPicker.tsx").then(m => ({ default: m.ChatImportPicker })));
const ChatSlashMenu = lazy(() => import("./ChatSlashMenu.tsx").then(m => ({ default: m.ChatSlashMenu })));
const ModelPickerPopover = lazy(() => import("./ModelPickerPopover.tsx").then(m => ({ default: m.ModelPickerPopover })));

export interface ChatComposerDraftBridge {
  readonly isEmpty: () => boolean;
  readonly restore: (draft: ComposerDraftSnapshot) => void;
}

interface ChatComposerProps {
  readonly channels: readonly ChannelOption[];
  readonly gmRoute: ModelPick;
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly artifacts: readonly ArtifactSummary[];
  readonly skills: readonly PiSkillView[];
  readonly prompts: readonly PromptTemplateView[];
  readonly replyMission: Mission | null;
  readonly activeChatRunId: RunId | null;
  readonly activeHostActions?: ActiveHostActionsByRun | null | undefined;
  readonly currentSegmentId?: SegmentId | null | undefined;
  readonly hasPendingApproval?: boolean | undefined;
  readonly hostControlDisabled?: boolean | undefined;
  readonly latestAssistantReply?: LatestAssistantReply | null | undefined;
  readonly activeRunIsCli?: boolean | undefined;
  readonly runControlSending?: boolean | undefined;
  readonly importBusyKey: string | null;
  readonly sending?: boolean | undefined;
  readonly piSession: PiSessionActions;
  readonly phase3: Phase3Actions;
  readonly permissions?: PermissionsActions | undefined;
  readonly workspaceDir?: string | null | undefined;
  readonly latestCacheHitLabel?: string | null | undefined;
  readonly onSelectExecutiveModel: (next: ModelPick) => void;
  readonly onSend: (
    text: string,
    artifactIds: readonly ArtifactId[],
    importedFiles: readonly ImportedFileRef[],
    draftSnapshot?: ComposerDraftSnapshot,
    runControl?: RunControlTarget,
  ) => Promise<boolean>;
  readonly onDirectVoiceSend?: ((text: string) => Promise<boolean>) | undefined;
  readonly onImportLocalFile: (file: File) => Promise<ImportedFileSummary | null>;
  readonly onRemoveImport: (id: string, name?: string) => Promise<boolean>;
  readonly onPreviewImport: (id: string) => void;
  readonly onTurnTopic: () => void;
  readonly onSetReplyMission: (id: Mission["id"] | null) => void;
  readonly onOpenModelSettings: () => void;
  readonly onOpenVoiceSettings?: (() => void) | undefined;
  readonly onOpenPermissionsSettings?: (() => void) | undefined;
  readonly onShowToast: (msg: string) => void;
  readonly externalDragOver?: boolean;
  readonly onClearExternalDrag?: () => void;
  readonly dropIngestRef?: MutableRefObject<((files: readonly File[]) => Promise<void>) | null>;
  readonly quotedDraft?: QuotedMessageDraft | null | undefined;
  readonly onClearQuote?: (() => void) | undefined;
  readonly onRestoreQuote?: ((draft: QuotedMessageDraft | null) => void) | undefined;
  readonly focusInputRef?: MutableRefObject<(() => void) | null> | undefined;
  readonly draftBridgeRef?: MutableRefObject<ChatComposerDraftBridge | null> | undefined;
}

function formatWorkspaceShort(dir: string | null | undefined): string {
  const clean = dir?.trim() ?? "";
  if (!clean) return "工作区：派司独立目录";
  return `目录：${clean.replace(/^\/Users\/[^/]+/, "~")}`;
}

export function ChatComposer({
  channels, gmRoute, importedFiles, artifacts, skills, prompts, replyMission, activeChatRunId,
  activeHostActions = null, currentSegmentId = null, hasPendingApproval = false,
  hostControlDisabled = false, latestAssistantReply = null,
  activeRunIsCli = false, runControlSending = false,
  importBusyKey, sending = false, piSession, phase3, permissions, workspaceDir, latestCacheHitLabel,
  onSelectExecutiveModel, onSend, onDirectVoiceSend, onImportLocalFile, onRemoveImport, onPreviewImport,
  onTurnTopic, onSetReplyMission, onOpenModelSettings, onOpenVoiceSettings, onOpenPermissionsSettings,
  onShowToast, externalDragOver = false, onClearExternalDrag,
  dropIngestRef, quotedDraft = null, onClearQuote, onRestoreQuote, focusInputRef, draftBridgeRef,
}: ChatComposerProps) {
  void sending;
  const [text, setText] = useState("");
  const [caretPos, setCaretPos] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIdx, setSlashIdx] = useState(0);
  const [selectedArtifactIds, setSelectedArtifactIds] = useState<readonly ArtifactId[]>([]);
  const [selectedImportIds, setSelectedImportIds] = useState<readonly string[]>([]);
  const [modelPopOpen, setModelPopOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [permMenuOpen, setPermMenuOpen] = useState(false);
  const [normalizing, setNormalizing] = useState(false);
  const { normalizeImportBatch } = useChatMedia();
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const ime = useImeGuard();
  const composerRef = useRef<HTMLDivElement | null>(null);

  const gmModelInfo = findCatalogModel(channels, gmRoute.provider, gmRoute.model);
  const modelSupportsImage = gmModelInfo.model.supportsImageInput !== false;

  const attachDocuments = useCallback((savedDocs: readonly ImportedFileSummary[]) => {
    setSelectedImportIds(prev => {
      const next = [...prev];
      for (const doc of savedDocs) {
        if (!next.includes(doc.id)) next.push(doc.id);
      }
      return next;
    });
  }, []);
  const imgUpload = useChatImageUpload({
    onImportLocalFile, onRemoveImport, onAttachDocuments: attachDocuments, onNotify: onShowToast,
  });

  useEffect(() => {
    if (!dropIngestRef) return;
    dropIngestRef.current = imgUpload.ingestMixedFiles;
    return () => { if (dropIngestRef.current === imgUpload.ingestMixedFiles) dropIngestRef.current = null; };
  }, [dropIngestRef, imgUpload.ingestMixedFiles]);

  useEffect(() => {
    if (!focusInputRef) return;
    const focusFn = () => { requestAnimationFrame(() => inputRef.current?.focus()); };
    focusInputRef.current = focusFn;
    return () => { if (focusInputRef.current === focusFn) focusInputRef.current = null; };
  }, [focusInputRef]);

  const allSlashItems = useMemo(() => buildSlashCandidates(skills, prompts), [skills, prompts]);
  const slashRange = useMemo(() => (slashDismissed ? null : detectSlashQuery(text, caretPos)), [text, caretPos, slashDismissed]);
  const slashItems = useMemo(
    () => (slashRange ? filterSlashCandidates(allSlashItems, slashRange.query) : []),
    [allSlashItems, slashRange],
  );
  const safeSlashIdx = slashItems.length > 0 ? Math.min(slashIdx, slashItems.length - 1) : 0;
  useEffect(() => { setSlashIdx(0); }, [slashRange?.query]);

  const draftStateRef = useRef({
    text, selectedArtifactIds, selectedImportIds, quotedDraft, images: imgUpload.images,
  });
  draftStateRef.current = {
    text, selectedArtifactIds, selectedImportIds, quotedDraft, images: imgUpload.images,
  };

  useEffect(() => {
    if (!draftBridgeRef) return;
    const bridge: ChatComposerDraftBridge = {
      isEmpty: () => {
        const cur = draftStateRef.current;
        return cur.text.trim().length === 0 && cur.selectedArtifactIds.length === 0
          && cur.selectedImportIds.length === 0 && cur.images.length === 0 && cur.quotedDraft === null;
      },
      restore: (draft: ComposerDraftSnapshot) => {
        draftStateRef.current = {
          text: draft.rawText, selectedArtifactIds: draft.selectedArtifactIds,
          selectedImportIds: draft.selectedImportIds, quotedDraft: draft.quotedDraft, images: draft.pendingImages,
        };
        setText(draft.rawText);
        setCaretPos(draft.rawText.length);
        setSlashDismissed(true);
        setSelectedArtifactIds(draft.selectedArtifactIds);
        setSelectedImportIds(draft.selectedImportIds);
        imgUpload.restoreImages(draft.pendingImages);
        if (onRestoreQuote) onRestoreQuote(draft.quotedDraft);
        else if (!draft.quotedDraft) onClearQuote?.();
        if (draft.replyMissionId) onSetReplyMission(draft.replyMissionId);
        requestAnimationFrame(() => inputRef.current?.focus());
      },
    };
    draftBridgeRef.current = bridge;
    return () => { if (draftBridgeRef.current === bridge) draftBridgeRef.current = null; };
  }, [draftBridgeRef, imgUpload.restoreImages, onRestoreQuote, onClearQuote, onSetReplyMission]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    if (!text) {
      el.style.height = "36px";
      el.style.overflowY = "hidden";
      return;
    }
    el.style.height = "auto";
    const nextH = Math.max(36, Math.min(150, el.scrollHeight));
    el.style.height = `${nextH}px`;
    el.style.overflowY = el.scrollHeight > 150 ? "auto" : "hidden";
  }, [text]);

  useEffect(() => {
    const closeAll = () => {
      setModelPopOpen(false);
      setFileMenuOpen(false);
      setPermMenuOpen(false);
      setSlashDismissed(true);
    };
    const onDocClick = (e: MouseEvent) => {
      if (composerRef.current && e.target instanceof Node && !composerRef.current.contains(e.target)) closeAll();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeAll(); };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (replyMission && inputRef.current) inputRef.current.focus();
  }, [replyMission]);

  const pendingImageIds = useMemo(() => imgUpload.images.map(i => i.id), [imgUpload.images]);
  const pendingImageIdSet = useMemo(() => new Set(pendingImageIds), [pendingImageIds]);
  const validSelectedImports = selectedImportIds
    .filter(id => !pendingImageIdSet.has(id))
    .map(id => importedFiles.find(f => f.id === id))
    .filter((f): f is ImportedFileSummary => Boolean(f));
  const validSelectedArtifacts = selectedArtifactIds.filter(id => artifacts.some(a => a.id === id));
  const attachmentCount = imgUpload.images.length + validSelectedImports.length + validSelectedArtifacts.length;
  const hasAttachments = attachmentCount > 0;
  const hasUnsentDraft = text.trim().length > 0 || hasAttachments || quotedDraft !== null || replyMission !== null;
  const canSend = !normalizing && !imgUpload.uploading && (text.trim().length > 0 || hasAttachments);

  const handleVoiceAppendDraft = useCallback((spoken: string) => {
    setText(prev => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken));
    setSlashDismissed(true);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);
  const handleVoiceSend = useCallback((spoken: string): Promise<boolean> => {
    if (onDirectVoiceSend) return onDirectVoiceSend(spoken);
    return onSend(spoken, [], []);
  }, [onDirectVoiceSend, onSend]);
  const voice = useVoiceControlController({
    phase3, piSession, currentSegmentId, activeChatRunId, activeHostActions,
    hasUnsentDraft, hasAttachments, hasPendingApproval, hostControlDisabled, latestAssistantReply,
    onDirectSend: handleVoiceSend, onAppendDraft: handleVoiceAppendDraft, onShowToast,
    onOpenVoiceSettings, onOpenPermissionsSettings,
  });

  const handleToggleImport = (id: string) => {
    setSelectedImportIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };
  const handleToggleArtifact = (id: ArtifactId) => {
    setSelectedArtifactIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };
  const handleRemoveImport = async (id: string, name: string): Promise<boolean> => {
    const ok = await onRemoveImport(id, name);
    if (ok) {
      setSelectedImportIds(prev => prev.filter(x => x !== id));
      imgUpload.detachImage(id);
    }
    return ok;
  };

  const handleSelectSlash = (item: SlashCommandItem) => {
    if (!slashRange) return;
    const { nextText, nextCaret } = applySlashSelection(text, slashRange, item);
    setText(nextText);
    setCaretPos(nextCaret);
    setSlashDismissed(true);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) { el.focus(); el.setSelectionRange(nextCaret, nextCaret); }
    });
  };

  const controlBusy = piSession.runControlBusy || runControlSending;
  const runHint = useMemo(() => resolveRunControlHint(activeRunIsCli), [activeRunIsCli]);

  const commitOptimisticClearAndSend = (
    rawText: string,
    artIds: readonly ArtifactId[],
    impIds: readonly string[],
    importRefs: readonly ImportedFileRef[],
    runControl?: RunControlTarget,
  ) => {
    const detachedImages = imgUpload.detachImagesForSend();
    const draftSnapshot: ComposerDraftSnapshot = {
      rawText,
      quotedDraft,
      selectedArtifactIds: artIds,
      selectedImportIds: impIds,
      pendingImages: detachedImages,
      replyMissionId: replyMission?.id ?? null,
    };
    const payload = rawText.trim()
      || resolveAttachmentFallbackPrompt(countAttachmentsByCategory(importRefs, artIds.length));
    draftStateRef.current = {
      text: "", selectedArtifactIds: [], selectedImportIds: [], quotedDraft: null, images: [],
    };
    setText("");
    setCaretPos(0);
    setSlashDismissed(false);
    setSelectedArtifactIds([]);
    setSelectedImportIds([]);
    setFileMenuOpen(false);
    onClearQuote?.();
    if (inputRef.current) {
      inputRef.current.style.height = "36px";
      inputRef.current.style.overflowY = "hidden";
    }
    void onSend(payload, artIds, importRefs, draftSnapshot, runControl);
  };

  const handleSubmit = (runControl?: RunControlTarget) => {
    if (!canSend || (runControl && controlBusy)) return;
    const rawText = text;
    const artIds = validSelectedArtifacts;
    const impIds = selectedImportIds;
    const rawRefs = [...imgUpload.images.map(i => i.ref), ...validSelectedImports.map(toImportedFileRef)];
    if (rawRefs.length <= ATTACHMENT_MAX_COUNT) {
      commitOptimisticClearAndSend(rawText, artIds, impIds, rawRefs, runControl);
      return;
    }
    setNormalizing(true);
    void prepareOutgoingAttachments(rawRefs, normalizeImportBatch, onShowToast)
      .then(res => { if (res.ok) commitOptimisticClearAndSend(rawText, artIds, impIds, res.items, runControl); })
      .finally(() => { setNormalizing(false); });
  };

  const handleTurnTopic = () => {
    setSelectedArtifactIds([]);
    setSelectedImportIds([]);
    imgUpload.clearImages();
    setFileMenuOpen(false);
    setSlashDismissed(true);
    onClearQuote?.();
    onTurnTopic();
  };

  const channelBadge = formatChannelShortBadge(gmModelInfo.channel);
  const thinkLabel = gmRoute.thinking ? `${formatThinkingLabel(gmRoute.thinking)}思考` : null;

  return (
    <div className="composer-shell">
      <div
        className={`composer-box${imgUpload.dragOver || externalDragOver ? " is-drag-over" : ""}`}
        ref={composerRef}
        onDragOver={imgUpload.handleDragOver}
        onDragLeave={imgUpload.handleDragLeave}
        onDrop={e => { onClearExternalDrag?.(); imgUpload.handleDrop(e); }}
      >
        <VoiceControlBar {...voice.barProps} />

        {fileMenuOpen && (
          <Suspense fallback={null}>
            <ChatImportPicker
              importedFiles={importedFiles} artifacts={artifacts} pendingImageIds={pendingImageIds}
              selectedImportIds={selectedImportIds} selectedArtifactIds={selectedArtifactIds}
              busyKey={importBusyKey} uploading={imgUpload.uploading}
              onPickLocalFiles={imgUpload.ingestMixedFiles} onToggleImport={handleToggleImport}
              onRemovePendingImage={imgUpload.removeImage} onPreviewImport={onPreviewImport}
              onRemoveImport={handleRemoveImport} onToggleArtifact={handleToggleArtifact}
              onClose={() => setFileMenuOpen(false)}
            />
          </Suspense>
        )}

        {slashRange && slashItems.length > 0 && !modelPopOpen && !fileMenuOpen && !permMenuOpen && (
          <Suspense fallback={null}>
            <ChatSlashMenu
              items={slashItems} activeIndex={safeSlashIdx}
              onHoverIndex={setSlashIdx} onSelect={handleSelectSlash}
            />
          </Suspense>
        )}

        {activeChatRunId && (
          <div className="composer-run-hint" data-run-control-channel={activeRunIsCli ? "cli" : "direct"} role="status">
            {runHint.hint}
          </div>
        )}

        {(replyMission || validSelectedImports.length > 0 || validSelectedArtifacts.length > 0) && (
          <div className="composer-chips">
            {replyMission && (
              <span className="c-chip">
                补充到：{replyMission.title}
                <button type="button" aria-label="取消补充" onClick={() => onSetReplyMission(null)}>×</button>
              </span>
            )}
            {validSelectedImports.map(imp => (
              <span key={imp.id} className="c-chip import" data-attached-import={imp.id}>
                参考资料：{imp.name}
                <button type="button" aria-label={`移除参考资料 ${imp.name}`} onClick={() => handleToggleImport(imp.id)}>×</button>
              </span>
            ))}
            {validSelectedArtifacts.map(artId => {
              const title = artifacts.find(a => a.id === artId)?.title ?? artId;
              return (
                <span key={artId} className="c-chip file" data-attached-artifact={artId}>
                  已有成品：{title}
                  <button type="button" aria-label={`移除成品 ${title}`} onClick={() => handleToggleArtifact(artId)}>×</button>
                </span>
              );
            })}
          </div>
        )}

        <ChatQuoteBanner quote={quotedDraft} onClear={() => onClearQuote?.()} />

        <ChatImageBar
          images={imgUpload.images} extraCount={validSelectedImports.length}
          uploading={imgUpload.uploading} uploadProgress={imgUpload.uploadProgress}
          modelSupportsImage={modelSupportsImage}
          onRemove={imgUpload.removeImage} onClearAll={imgUpload.clearImages}
        />

        <textarea
          ref={inputRef}
          id="chat-input"
          className="composer-input"
          rows={1}
          value={text}
          onChange={e => {
            setText(e.target.value);
            setCaretPos(e.target.selectionStart ?? e.target.value.length);
            setSlashDismissed(false);
          }}
          onClick={e => setCaretPos(e.currentTarget.selectionStart ?? text.length)}
          onKeyUp={e => setCaretPos(e.currentTarget.selectionStart ?? text.length)}
          onPaste={imgUpload.handlePaste}
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onKeyDown={e => {
            if (!isImeEvent(e, ime) && slashRange && slashItems.length > 0) {
              if (e.key === "ArrowDown") { e.preventDefault(); setSlashIdx(i => (i + 1) % slashItems.length); return; }
              if (e.key === "ArrowUp") { e.preventDefault(); setSlashIdx(i => (i - 1 + slashItems.length) % slashItems.length); return; }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                const picked = slashItems[safeSlashIdx];
                if (picked) handleSelectSlash(picked);
                return;
              }
              if (e.key === "Escape") { e.preventDefault(); setSlashDismissed(true); return; }
            }
            if (e.key === "Escape" && !isImeEvent(e, ime) && quotedDraft && !modelPopOpen && !fileMenuOpen && !permMenuOpen) {
              e.preventDefault();
              onClearQuote?.();
              return;
            }
            if (e.key === "Enter" && !e.shiftKey && !isImeEvent(e, ime)) {
              e.preventDefault();
              if (activeChatRunId) {
                if (canSend && !controlBusy) handleSubmit({ runId: activeChatRunId, mode: "steer" });
              } else {
                handleSubmit();
              }
            }
          }}
          placeholder={
            activeChatRunId
              ? "输入插话内容，或排队接着做…"
              : replyMission
                ? "补充给这个项目的要求…"
                : "输入消息、/ 指令，或拖入文件与截图…"
          }
        />

        <div className="composer-foot">
          <div className="composer-left">
            <button
              type="button" id="btn-chat-attach" className="icon-action"
              aria-expanded={fileMenuOpen} disabled={imgUpload.uploading}
              onClick={() => { setFileMenuOpen(prev => !prev); setModelPopOpen(false); setPermMenuOpen(false); }}
            >
              <ClipIcon /> 附件{attachmentCount > 0 ? ` (${attachmentCount})` : ""}
            </button>

            {permissions && (
              <ChatPermissionToggle
                permissions={permissions} open={permMenuOpen}
                onToggleOpen={() => { setPermMenuOpen(v => !v); setModelPopOpen(false); setFileMenuOpen(false); }}
                onClose={() => setPermMenuOpen(false)}
              />
            )}

            <button type="button" className="icon-action" onClick={handleTurnTopic}>
              <SplitIcon /> 翻篇
            </button>
          </div>

          <div className="composer-right-actions">
            <ChatVoiceInputBtn {...voice.buttonProps} />

            <div className="mp-trigger-wrap">
              <button
                type="button" id="btn-composer-model" className="mp-trigger is-subtle"
                aria-expanded={modelPopOpen} aria-haspopup="dialog"
                onClick={() => { setModelPopOpen(prev => !prev); setFileMenuOpen(false); setPermMenuOpen(false); }}
              >
                <span className="mp-ch-badge">{channelBadge}</span>
                <span className="mp-trigger-label">{gmModelInfo.model.shortName}</span>
                {thinkLabel && <span className="mp-trigger-effort">· {thinkLabel}</span>}
                {gmRoute.fast && gmModelInfo.model.supportsFast && <span className="mp-fast-bolt" title="响应加速已开">⚡</span>}
                <ChevronDownIcon />
              </button>

              {modelPopOpen && (
                <Suspense fallback={null}>
                  <ModelPickerPopover
                    channels={channels} current={gmRoute} placement="above-right"
                    onSelect={onSelectExecutiveModel} onClose={() => setModelPopOpen(false)}
                    onOpenSettings={() => { setModelPopOpen(false); onOpenModelSettings(); }}
                  />
                </Suspense>
              )}
            </div>

            {activeChatRunId ? (
              <>
                {canSend && (
                  <>
                    <button
                      type="button" id="btn-run-follow-up" className="btn btn-sm btn-soft"
                      title={runHint.followUpTitle} disabled={controlBusy}
                      onClick={() => handleSubmit({ runId: activeChatRunId, mode: "followUp" })}
                    >
                      排队
                    </button>
                    <button
                      type="button" id="btn-run-steer" className="btn btn-sm btn-primary"
                      title={runHint.steerTitle} disabled={controlBusy}
                      onClick={() => handleSubmit({ runId: activeChatRunId, mode: "steer" })}
                    >
                      插话
                    </button>
                  </>
                )}
                <button
                  type="button" id="btn-run-abort" className="send-circle is-stop"
                  aria-label="停止生成" title="停止生成" disabled={piSession.runControlBusy}
                  onClick={() => void piSession.abortActiveRun(activeChatRunId)}
                >
                  <StopIcon />
                </button>
              </>
            ) : (
              <button
                type="button" id="btn-send" className="send-circle"
                aria-label="发送" title="发送" disabled={!canSend}
                onClick={() => handleSubmit()}
              >
                ↑
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="composer-footline tabular">
        <span className="composer-footline-dir">{formatWorkspaceShort(workspaceDir)}</span>
        <span>{latestCacheHitLabel ? `${latestCacheHitLabel} · Enter 发送` : "Enter 发送 · Shift+Enter 换行"}</span>
      </div>
    </div>
  );
}

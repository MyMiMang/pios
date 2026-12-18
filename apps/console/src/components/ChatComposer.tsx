import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type {
  ArtifactId, ArtifactSummary, ImportedFileRef, ImportedFileSummary, Mission, ModelPick,
  PiSkillView, PromptTemplateView, RunId,
} from "@pios/contracts";
import { findCatalogModel, formatThinkingLabel, type ChannelOption } from "../api/catalog.ts";
import {
  applySlashSelection, buildSlashCandidates, detectSlashQuery, filterSlashCandidates,
  resolveAttachmentFallbackPrompt, type SlashCommandItem,
} from "../api/chat-format.ts";
import { toImportedFileRef } from "../api/tools-admin-format.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { ChatImageBar, MAX_CHAT_IMAGES, useChatImageUpload } from "./ChatImageBar.tsx";
import { ChatImportPicker } from "./ChatImportPicker.tsx";
import { ChatSlashMenu } from "./ChatSlashMenu.tsx";
import { ChatVoiceInputBtn } from "./ChatVoiceInputBtn.tsx";
import { ChevronDownIcon, ClipIcon, ImageIcon, SplitIcon, StopIcon } from "./Icons.tsx";
import { ModelPickerPopover } from "./ModelPickerPopover.tsx";

interface ChatComposerProps {
  readonly channels: readonly ChannelOption[];
  readonly gmRoute: ModelPick;
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly artifacts: readonly ArtifactSummary[];
  readonly skills: readonly PiSkillView[];
  readonly prompts: readonly PromptTemplateView[];
  readonly replyMission: Mission | null;
  readonly activeChatRunId: RunId | null;
  readonly importBusyKey: string | null;
  readonly sending: boolean;
  readonly piSession: PiSessionActions;
  readonly phase3: Phase3Actions;
  readonly onSelectExecutiveModel: (next: ModelPick) => void;
  readonly onSend: (
    text: string,
    artifactIds: readonly ArtifactId[],
    importedFiles: readonly ImportedFileRef[],
  ) => Promise<boolean>;
  readonly onImportLocalFile: (file: File) => Promise<ImportedFileSummary | null>;
  readonly onRemoveImport: (id: string, name?: string) => Promise<boolean>;
  readonly onPreviewImport: (id: string) => void;
  readonly onTurnTopic: () => void;
  readonly onSetReplyMission: (id: null) => void;
  readonly onOpenModelSettings: () => void;
  readonly onShowToast: (msg: string) => void;
  readonly externalDragOver?: boolean;
  readonly onClearExternalDrag?: () => void;
  readonly dropIngestRef?: MutableRefObject<((files: readonly File[]) => Promise<void>) | null>;
}

export function ChatComposer({
  channels,
  gmRoute,
  importedFiles,
  artifacts,
  skills,
  prompts,
  replyMission,
  activeChatRunId,
  importBusyKey,
  sending,
  piSession,
  phase3,
  onSelectExecutiveModel,
  onSend,
  onImportLocalFile,
  onRemoveImport,
  onPreviewImport,
  onTurnTopic,
  onSetReplyMission,
  onOpenModelSettings,
  onShowToast,
  externalDragOver = false,
  onClearExternalDrag,
  dropIngestRef,
}: ChatComposerProps) {
  const [text, setText] = useState("");
  const [caretPos, setCaretPos] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIdx, setSlashIdx] = useState(0);
  const [selectedArtifactIds, setSelectedArtifactIds] = useState<readonly ArtifactId[]>([]);
  const [selectedImportIds, setSelectedImportIds] = useState<readonly string[]>([]);
  const [modelPopOpen, setModelPopOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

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
    onImportLocalFile,
    onRemoveImport,
    onAttachDocuments: attachDocuments,
    onNotify: onShowToast,
  });

  useEffect(() => {
    if (!dropIngestRef) return;
    dropIngestRef.current = imgUpload.ingestMixedFiles;
    return () => {
      if (dropIngestRef.current === imgUpload.ingestMixedFiles) {
        dropIngestRef.current = null;
      }
    };
  }, [dropIngestRef, imgUpload.ingestMixedFiles]);
  const voiceSttEnabled = Boolean(phase3.voiceConfig?.enabled && phase3.voiceConfig.sttMode === "openai_compat");

  const allSlashItems = useMemo(() => buildSlashCandidates(skills, prompts), [skills, prompts]);
  const slashRange = useMemo(() => (slashDismissed ? null : detectSlashQuery(text, caretPos)), [text, caretPos, slashDismissed]);
  const slashItems = useMemo(
    () => (slashRange ? filterSlashCandidates(allSlashItems, slashRange.query) : []),
    [allSlashItems, slashRange],
  );
  const safeSlashIdx = slashItems.length > 0 ? Math.min(slashIdx, slashItems.length - 1) : 0;

  useEffect(() => {
    setSlashIdx(0);
  }, [slashRange?.query]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextH = Math.max(40, Math.min(160, el.scrollHeight));
    el.style.height = `${nextH}px`;
    el.style.overflowY = el.scrollHeight > 160 ? "auto" : "hidden";
  }, [text]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (!composerRef.current) return;
      if (e.target instanceof Node && !composerRef.current.contains(e.target)) {
        setModelPopOpen(false);
        setFileMenuOpen(false);
        setSlashDismissed(true);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModelPopOpen(false);
        setFileMenuOpen(false);
        setSlashDismissed(true);
      }
    };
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

  const validSelectedImports = selectedImportIds
    .map(id => importedFiles.find(f => f.id === id))
    .filter((f): f is ImportedFileSummary => Boolean(f));
  const validSelectedArtifacts = selectedArtifactIds.filter(id => artifacts.some(a => a.id === id));
  const hasAttachments = imgUpload.images.length > 0 || validSelectedImports.length > 0 || validSelectedArtifacts.length > 0;
  const canSend = !sending && !imgUpload.uploading && (text.trim().length > 0 || hasAttachments);

  const handleToggleImport = (id: string) => {
    setSelectedImportIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };
  const handleToggleArtifact = (id: ArtifactId) => {
    setSelectedArtifactIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };
  const handleRemoveImport = async (id: string, name: string): Promise<boolean> => {
    const ok = await onRemoveImport(id, name);
    if (ok) setSelectedImportIds(prev => prev.filter(x => x !== id));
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
      if (el) {
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const handleSubmit = async () => {
    if (!canSend) return;
    const raw = text.trim();
    const payload = raw || resolveAttachmentFallbackPrompt({
      imageCount: imgUpload.images.length,
      fileCount: validSelectedImports.length + validSelectedArtifacts.length,
    });
    const importRefs = [...imgUpload.images.map(i => i.ref), ...validSelectedImports.map(toImportedFileRef)];
    const ok = await onSend(payload, validSelectedArtifacts, importRefs);
    if (ok) {
      setText("");
      setCaretPos(0);
      setSlashDismissed(false);
      setSelectedArtifactIds([]);
      setSelectedImportIds([]);
      imgUpload.clearImages();
      setFileMenuOpen(false);
      void piSession.refreshSegments();
    }
  };

  const handleTurnTopic = () => {
    setSelectedArtifactIds([]);
    setSelectedImportIds([]);
    imgUpload.clearImages();
    setFileMenuOpen(false);
    setSlashDismissed(true);
    onTurnTopic();
  };

  const handleRunControl = async (action: "steer" | "followUp") => {
    if (!activeChatRunId || !text.trim() || piSession.runControlBusy) return;
    if (hasAttachments) {
      onShowToast("已发送文字指令；下方待发图片与文件仍保留，等本轮结束后可单独发送。");
    }
    const ok = action === "steer"
      ? await piSession.steerActiveRun(activeChatRunId, text)
      : await piSession.followUpActiveRun(activeChatRunId, text);
    if (ok) {
      setText("");
      setCaretPos(0);
    }
  };

  return (
    <div className="composer-shell">
      <div
        className={`composer-box${imgUpload.dragOver || externalDragOver ? " is-drag-over" : ""}`}
        ref={composerRef}
        onDragOver={imgUpload.handleDragOver}
        onDragLeave={imgUpload.handleDragLeave}
        onDrop={e => {
          onClearExternalDrag?.();
          imgUpload.handleDrop(e);
        }}
      >
        {modelPopOpen && (
          <ModelPickerPopover
            channels={channels}
            current={gmRoute}
            onSelect={onSelectExecutiveModel}
            onClose={() => setModelPopOpen(false)}
            onOpenSettings={() => {
              setModelPopOpen(false);
              onOpenModelSettings();
            }}
          />
        )}

        {fileMenuOpen && (
          <ChatImportPicker
            importedFiles={importedFiles}
            artifacts={artifacts}
            selectedImportIds={selectedImportIds}
            selectedArtifactIds={selectedArtifactIds}
            busyKey={importBusyKey}
            onImportLocalFile={onImportLocalFile}
            onToggleImport={handleToggleImport}
            onPreviewImport={onPreviewImport}
            onRemoveImport={handleRemoveImport}
            onToggleArtifact={handleToggleArtifact}
            onClose={() => setFileMenuOpen(false)}
          />
        )}

        {slashRange && slashItems.length > 0 && !modelPopOpen && !fileMenuOpen && (
          <ChatSlashMenu
            items={slashItems}
            activeIndex={safeSlashIdx}
            onHoverIndex={setSlashIdx}
            onSelect={handleSelectSlash}
          />
        )}

        {activeChatRunId && (
          <div className={`composer-run-hint${hasAttachments ? " is-warn" : ""}`} role="status">
            {hasAttachments
              ? "派司正在生成回复：「插话 / 排队」仅发送文字，下方待发图片和文件会保留供下轮发送。"
              : "派司正在回复中：回车或点「插话」会立即按新要求调整，点「排队接着做」会在本轮完成后继续处理。"}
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
                <button
                  type="button"
                  aria-label={`移除参考资料 ${imp.name}`}
                  onClick={() => handleToggleImport(imp.id)}
                >
                  ×
                </button>
              </span>
            ))}
            {validSelectedArtifacts.map(artId => {
              const title = artifacts.find(a => a.id === artId)?.title ?? artId;
              return (
                <span key={artId} className="c-chip file" data-attached-artifact={artId}>
                  已有成品：{title}
                  <button
                    type="button"
                    aria-label={`移除成品 ${title}`}
                    onClick={() => handleToggleArtifact(artId)}
                  >
                    ×
                  </button>
                </span>
              );
            })}
          </div>
        )}

        <ChatImageBar
          images={imgUpload.images}
          uploading={imgUpload.uploading}
          modelSupportsImage={modelSupportsImage}
          onRemove={imgUpload.removeImage}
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
          onKeyDown={e => {
            if (!e.nativeEvent.isComposing && slashRange && slashItems.length > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSlashIdx(i => (i + 1) % slashItems.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setSlashIdx(i => (i - 1 + slashItems.length) % slashItems.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                const picked = slashItems[safeSlashIdx];
                if (picked) handleSelectSlash(picked);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setSlashDismissed(true);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (activeChatRunId && text.trim()) void handleRunControl("steer");
              else void handleSubmit();
            }
          }}
          placeholder={
            activeChatRunId
              ? "派司正在处理中：输入内容可「插话」调整，或「排队接着做」…"
              : replyMission
                ? "输入想补充给这个项目的要求…"
                : "直接跟派司说，拖入任意文件或粘贴截图，输入 / 调用技能与模板…"
          }
        />

        <div className="composer-foot">
          <div className="composer-left">
            <button
              type="button"
              id="btn-composer-model"
              className="composer-model-btn"
              aria-expanded={modelPopOpen}
              aria-haspopup="dialog"
              onClick={() => {
                setModelPopOpen(prev => !prev);
                setFileMenuOpen(false);
              }}
            >
              <span className="composer-model-label">{gmModelInfo.model.shortName}</span>
              {gmRoute.thinking && (
                <span className="composer-model-think">· {formatThinkingLabel(gmRoute.thinking)}思考</span>
              )}
              <ChevronDownIcon />
            </button>
            <input
              ref={imageInputRef}
              id="input-chat-images"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              style={{ display: "none" }}
              onChange={e => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = "";
                void imgUpload.addFiles(files);
              }}
            />
            <button
              type="button"
              id="btn-chat-image"
              className="icon-action"
              disabled={imgUpload.uploading || imgUpload.images.length >= MAX_CHAT_IMAGES}
              onClick={() => imageInputRef.current?.click()}
            >
              <ImageIcon /> 图片{imgUpload.images.length > 0 ? ` (${imgUpload.images.length})` : ""}
            </button>
            {voiceSttEnabled && (
              <ChatVoiceInputBtn
                busy={phase3.voiceBusyKey === "transcribe"}
                onTranscribe={phase3.transcribeAudio}
                onResult={spoken => {
                  setText(prev => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken));
                  inputRef.current?.focus();
                }}
                onNotify={onShowToast}
              />
            )}
            <button
              type="button"
              id="btn-chat-attach"
              className="icon-action"
              aria-expanded={fileMenuOpen}
              onClick={() => {
                setFileMenuOpen(prev => !prev);
                setModelPopOpen(false);
              }}
            >
              <ClipIcon /> 传文件
            </button>
            <button type="button" className="icon-action" onClick={handleTurnTopic}>
              <SplitIcon /> 翻篇
            </button>
          </div>
          <div className="composer-right-actions">
            {activeChatRunId ? (
              <>
                {text.trim() && (
                  <>
                    <button
                      type="button"
                      id="btn-run-follow-up"
                      className="btn btn-sm btn-soft"
                      disabled={piSession.runControlBusy}
                      onClick={() => void handleRunControl("followUp")}
                    >
                      排队接着做
                    </button>
                    <button
                      type="button"
                      id="btn-run-steer"
                      className="btn btn-sm btn-primary"
                      disabled={piSession.runControlBusy}
                      onClick={() => void handleRunControl("steer")}
                    >
                      插话
                    </button>
                  </>
                )}
                <button
                  type="button"
                  id="btn-run-abort"
                  className="btn btn-sm btn-danger-ghost"
                  disabled={piSession.runControlBusy}
                  onClick={() => void piSession.abortActiveRun(activeChatRunId)}
                >
                  <StopIcon /> 停止
                </button>
              </>
            ) : (
              <button
                type="button"
                id="btn-send"
                className="btn btn-primary btn-sm"
                disabled={!canSend}
                onClick={() => void handleSubmit()}
              >
                {sending ? "发送中…" : "发送"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

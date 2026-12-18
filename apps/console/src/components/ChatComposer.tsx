import { useEffect, useRef, useState } from "react";
import type {
  ArtifactId, ArtifactSummary, ImportedFileRef, ImportedFileSummary, Mission, ModelPick, RunId,
} from "@pios/contracts";
import { findCatalogModel, formatThinkingLabel, type ChannelOption } from "../api/catalog.ts";
import { toImportedFileRef } from "../api/tools-admin-format.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { ChatImageBar, MAX_CHAT_IMAGES, useChatImageUpload } from "./ChatImageBar.tsx";
import { ChatImportPicker } from "./ChatImportPicker.tsx";
import { ChatVoiceInputBtn } from "./ChatVoiceInputBtn.tsx";
import { ChevronDownIcon, ClipIcon, ImageIcon, SplitIcon, StopIcon } from "./Icons.tsx";
import { ModelPickerPopover } from "./ModelPickerPopover.tsx";

interface ChatComposerProps {
  readonly channels: readonly ChannelOption[];
  readonly gmRoute: ModelPick;
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly artifacts: readonly ArtifactSummary[];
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
}

export function ChatComposer({
  channels,
  gmRoute,
  importedFiles,
  artifacts,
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
}: ChatComposerProps) {
  const [text, setText] = useState("");
  const [selectedArtifactIds, setSelectedArtifactIds] = useState<readonly ArtifactId[]>([]);
  const [selectedImportIds, setSelectedImportIds] = useState<readonly string[]>([]);
  const [modelPopOpen, setModelPopOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const gmModelInfo = findCatalogModel(channels, gmRoute.provider, gmRoute.model);
  const modelSupportsImage = gmModelInfo.model.supportsImageInput !== false;
  const imgUpload = useChatImageUpload({ onImportLocalFile, onNotify: onShowToast });
  const voiceSttEnabled = Boolean(phase3.voiceConfig?.enabled && phase3.voiceConfig.sttMode === "openai_compat");

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (!composerRef.current) return;
      if (e.target instanceof Node && !composerRef.current.contains(e.target)) {
        setModelPopOpen(false);
        setFileMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModelPopOpen(false);
        setFileMenuOpen(false);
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

  const handleSubmit = async () => {
    const payload = text.trim();
    if (!payload || sending) return;
    const importRefs = [...imgUpload.images.map(i => i.ref), ...validSelectedImports.map(toImportedFileRef)];
    const ok = await onSend(payload, validSelectedArtifacts, importRefs);
    if (ok) {
      setText("");
      setSelectedArtifactIds([]);
      setSelectedImportIds([]);
      imgUpload.clearImages();
      setFileMenuOpen(false);
      void piSession.refreshSegments();
    }
  };

  const handleRunControl = async (action: "steer" | "followUp") => {
    if (!activeChatRunId || !text.trim() || piSession.runControlBusy) return;
    const ok = action === "steer"
      ? await piSession.steerActiveRun(activeChatRunId, text)
      : await piSession.followUpActiveRun(activeChatRunId, text);
    if (ok) setText("");
  };

  return (
    <div className="composer-shell">
      <div
        className={`composer-box${imgUpload.dragOver ? " is-drag-over" : ""}`}
        ref={composerRef}
        onDragOver={imgUpload.handleDragOver}
        onDragLeave={imgUpload.handleDragLeave}
        onDrop={imgUpload.handleDrop}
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
          onChange={e => setText(e.target.value)}
          onPaste={imgUpload.handlePaste}
          onKeyDown={e => {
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
                : "直接跟派司说，聊想法、安排做事，粘贴截图，或输入 /skill:技能名 调用技能…"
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
            <button type="button" className="icon-action" onClick={onTurnTopic}>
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
                disabled={sending || imgUpload.uploading || !text.trim()}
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

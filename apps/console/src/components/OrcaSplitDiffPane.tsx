import { useState } from "react";
import type {
  ArtifactDiff, ArtifactId, ArtifactPreview, ImportedFileSummary, TextPreview,
} from "@pios/contracts";
import { buildArtifactShowcase } from "../api/artifact-showcase-format.ts";
import type { ConsoleProjection } from "../api/types.ts";
import { isImeEvent, useImeGuard } from "../utils/ime.ts";
import { ArtifactPreviewPane, ImportPreviewPane } from "./FilePreviewPane.tsx";

interface OrcaSplitDiffPaneProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly mode: "artifact" | "import";
  readonly selectedArtifactId: ArtifactId | null;
  readonly selectedImportId: string | null;
  readonly showDiff: boolean;
  readonly busyKey: string | null;
  readonly onSelectArtifact: (id: ArtifactId) => void;
  readonly onSelectImport: (id: string) => void;
  readonly onToggleDiff: () => void;
  readonly onClose: () => void;
  readonly onOpenRevise: (id: ArtifactId) => void;
  readonly onExport: (id: ArtifactId, title: string, mediaType: string) => void;
  readonly onReadArtifact: (id: ArtifactId) => Promise<ArtifactPreview | null>;
  readonly onDiffArtifact: (id: ArtifactId) => Promise<ArtifactDiff | null>;
  readonly onReadImport: (id: string) => Promise<(ImportedFileSummary & TextPreview) | null>;
  readonly onRemoveImport: (id: string, name?: string) => Promise<boolean>;
  readonly onSendFeedback: (message: string) => Promise<boolean>;
  readonly feedbackDisabled?: boolean | undefined;
  readonly feedbackDisabledReason?: string | undefined;
}

export function OrcaSplitDiffPane({
  isDemo,
  data,
  mode,
  selectedArtifactId,
  selectedImportId,
  showDiff,
  busyKey,
  onSelectArtifact,
  onSelectImport,
  onToggleDiff,
  onClose,
  onOpenRevise,
  onExport,
  onReadArtifact,
  onDiffArtifact,
  onReadImport,
  onRemoveImport,
  onSendFeedback,
  feedbackDisabled = false,
  feedbackDisabledReason,
}: OrcaSplitDiffPaneProps) {
  const [feedback, setFeedback] = useState("");
  const [sending, setSending] = useState(false);
  const ime = useImeGuard();

  const selectedArtifact = data.artifacts.find(a => a.id === selectedArtifactId) ?? data.artifacts[0] ?? null;
  const selectedImport = data.importedFiles.find(f => f.id === selectedImportId) ?? data.importedFiles[0] ?? null;
  const showingImport = Boolean(selectedImport) && (mode === "import" || !selectedArtifact);
  const hasPreview = Boolean((showingImport && selectedImport) || selectedArtifact);
  const feedbackLocked = Boolean(sending || !hasPreview || feedbackDisabled);
  const detail = selectedArtifact ? data.fileDetails[selectedArtifact.id] ?? null : null;
  const showcase = selectedArtifact ? buildArtifactShowcase(selectedArtifact, data) : null;
  const canRevise = Boolean(
    selectedArtifact && (isDemo || data.completedFinalArtifactIds.includes(selectedArtifact.id)),
  );

  const activeTitle = showingImport
    ? (selectedImport?.name ?? "参考文件")
    : (selectedArtifact?.title ?? "工作区成品");

  const handleSendNote = async () => {
    const clean = feedback.trim();
    if (!clean || feedbackLocked) return;
    setSending(true);
    try {
      const ok = await onSendFeedback(`关于「${activeTitle}」的修改建议：${clean}`);
      if (ok) setFeedback("");
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="orca-split-pane" aria-label="并排对照与成果预览" data-orca-split-pane="true">
      <div className="orca-split-head">
        <div className="orca-split-tabs" role="tablist" aria-label="快速切换成品或参考文件">
          {data.artifacts.slice(0, 6).map(art => (
            <button
              key={art.id}
              type="button"
              role="tab"
              aria-selected={!showingImport && selectedArtifact?.id === art.id}
              className={`orca-split-ftab${!showingImport && selectedArtifact?.id === art.id ? " is-active" : ""}`}
              onClick={() => onSelectArtifact(art.id)}
            >
              <span>{art.title}</span>
              <span className="tabular" style={{ fontSize: 10.5, color: "var(--text-tertiary)" }}>v{art.version}</span>
            </button>
          ))}
          {data.importedFiles.slice(0, 4).map(imp => (
            <button
              key={imp.id}
              type="button"
              role="tab"
              aria-selected={showingImport && selectedImport?.id === imp.id}
              className={`orca-split-ftab${showingImport && selectedImport?.id === imp.id ? " is-active" : ""}`}
              onClick={() => onSelectImport(imp.id)}
            >
              <span>{imp.name}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="orca-icon-btn"
          aria-label="关闭并排对照"
          title="关闭并排对照"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <div className="orca-split-body scroller">
        {showingImport && selectedImport ? (
          <ImportPreviewPane
            item={selectedImport}
            busyKey={busyKey}
            onMobileBack={onClose}
            onReadImport={onReadImport}
            onRemoveImport={onRemoveImport}
          />
        ) : selectedArtifact ? (
          <ArtifactPreviewPane
            isDemo={isDemo}
            selected={selectedArtifact}
            detail={detail}
            showcase={showcase}
            showDiff={showDiff}
            canRevise={canRevise}
            onSelectArtifact={onSelectArtifact}
            onToggleDiff={onToggleDiff}
            onMobileBack={onClose}
            onOpenRevise={onOpenRevise}
            onExport={onExport}
            onReadArtifact={onReadArtifact}
            onDiffArtifact={onDiffArtifact}
          />
        ) : (
          <div className="notice-box" style={{ textAlign: "center", marginTop: 32 }}>
            目前还没有交付成品或导入文件。小组完成输出后会自动出现在这里，方便你和对话并排查看。
          </div>
        )}
      </div>

      <div className="orca-split-feedback">
        <input
          type="text"
          value={feedback}
          disabled={feedbackLocked}
          placeholder={
            !hasPreview
              ? "暂无可评论的文件，输出成品或导入文件后即可直接提意见…"
              : feedbackDisabled
                ? (feedbackDisabledReason ?? "该成员已停用或所属小组已归档，无法发送修改意见")
                : `针对「${activeTitle}」写一句修改意见，直接发给当前对话…`
          }
          aria-label="针对当前文件发送修改意见"
          onChange={e => setFeedback(e.target.value)}
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onKeyDown={e => {
            if (e.key === "Enter" && !isImeEvent(e, ime)) {
              e.preventDefault();
              void handleSendNote();
            }
          }}
        />
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={feedbackLocked || !feedback.trim()}
          onClick={() => void handleSendNote()}
        >
          {sending ? "发送中…" : "发给对话"}
        </button>
      </div>
    </section>
  );
}

import { useState } from "react";
import type {
  ArtifactDiff, ArtifactId, ArtifactPreview, ImportedFileSummary, TextPreview,
} from "@pios/contracts";
import { buildArtifactShowcase } from "../api/artifact-showcase-format.ts";
import { formatFileSize } from "../api/tools-admin-format.ts";
import type { ConsoleProjection } from "../api/types.ts";
import { isImeEvent, useImeGuard } from "../utils/ime.ts";
import { ArtifactPreviewPane, ImportPreviewPane } from "./FilePreviewPane.tsx";
import { FilesIcon } from "./Icons.tsx";
import { StageEmptyState, StagePanel } from "./StagePanel.tsx";

export interface StageDocumentActions {
  readonly showDiff: boolean;
  readonly busyKey: string | null;
  readonly onSelectArtifact: (id: ArtifactId) => void;
  readonly onToggleDiff: () => void;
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

export interface StageDocumentTabProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly mode: "artifact" | "import";
  readonly artifactId?: ArtifactId | null | undefined;
  readonly importId?: string | null | undefined;
  readonly actions: StageDocumentActions;
  readonly onClose: () => void;
}

export function StageDocumentTab({
  isDemo,
  data,
  mode,
  artifactId = null,
  importId = null,
  actions,
  onClose,
}: StageDocumentTabProps) {
  const [feedback, setFeedback] = useState("");
  const [sending, setSending] = useState(false);
  const ime = useImeGuard();

  const selectedArtifact = artifactId
    ? (data.artifacts.find(a => a.id === artifactId) ?? null)
    : (data.artifacts[0] ?? null);
  const selectedImport = importId
    ? (data.importedFiles.find(f => f.id === importId) ?? null)
    : (data.importedFiles[0] ?? null);
  const showingImport = Boolean(selectedImport) && (mode === "import" || !selectedArtifact);
  const hasPreview = Boolean((showingImport && selectedImport) || selectedArtifact);
  const feedbackDisabled = Boolean(actions.feedbackDisabled);
  const feedbackLocked = Boolean(sending || !hasPreview || feedbackDisabled);
  const detail = selectedArtifact ? data.fileDetails[selectedArtifact.id] ?? null : null;
  const showcase = selectedArtifact ? buildArtifactShowcase(selectedArtifact, data) : null;
  const canRevise = Boolean(
    selectedArtifact && (isDemo || data.completedFinalArtifactIds.includes(selectedArtifact.id)),
  );

  const activeTitle = showingImport
    ? (selectedImport?.name ?? "参考文件")
    : (selectedArtifact?.title ?? "工作区成品");

  const docMeta = showingImport && selectedImport
    ? `参考资料 · ${formatFileSize(selectedImport.sizeBytes)}`
    : selectedArtifact
      ? `交付成品 · 第 ${selectedArtifact.version} 版 · ${formatFileSize(selectedArtifact.sizeBytes)}`
      : undefined;

  const handleSendNote = async () => {
    const clean = feedback.trim();
    if (!clean || feedbackLocked) return;
    setSending(true);
    try {
      const ok = await actions.onSendFeedback(`关于「${activeTitle}」的修改建议：${clean}`);
      if (ok) setFeedback("");
    } finally {
      setSending(false);
    }
  };

  const footer = (
    <div className="orca-stage-feedback" data-stage-feedback-bar="true">
      <input
        type="text"
        value={feedback}
        disabled={feedbackLocked}
        placeholder={
          !hasPreview
            ? "暂无可评论的文件，输出成品或导入文件后即可直接提意见…"
            : feedbackDisabled
              ? (actions.feedbackDisabledReason ?? "该成员已停用或所属小组已归档，无法发送修改意见")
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
  );

  return (
    <StagePanel
      panelId={showingImport ? "import" : "artifact"}
      title={activeTitle}
      meta={docMeta}
      ariaLabel="文档预览与修改对照"
      className="orca-stage-doc"
      footer={footer}
      dataAttrs={{
        "data-stage-document-tab": "true",
        "data-stage-doc-mode": showingImport ? "import" : "artifact",
      }}
    >
      {showingImport && selectedImport ? (
        <ImportPreviewPane
          item={selectedImport}
          busyKey={actions.busyKey}
          onMobileBack={onClose}
          onReadImport={actions.onReadImport}
          onRemoveImport={async (id, name) => {
            const ok = await actions.onRemoveImport(id, name);
            if (ok) onClose();
            return ok;
          }}
        />
      ) : selectedArtifact ? (
        <ArtifactPreviewPane
          isDemo={isDemo}
          selected={selectedArtifact}
          detail={detail}
          showcase={showcase}
          showDiff={actions.showDiff}
          canRevise={canRevise}
          onSelectArtifact={actions.onSelectArtifact}
          onToggleDiff={actions.onToggleDiff}
          onMobileBack={onClose}
          onOpenRevise={actions.onOpenRevise}
          onExport={actions.onExport}
          onReadArtifact={actions.onReadArtifact}
          onDiffArtifact={actions.onDiffArtifact}
        />
      ) : (
        <StageEmptyState
          icon={<FilesIcon />}
          title="暂无可预览的文件"
          description="小组输出成品或导入参考资料后，点击文件即可在这里与对话并排阅读与对比。"
          dataAttr="data-stage-doc-empty"
        />
      )}
    </StagePanel>
  );
}

import {
  classifyAttachmentMediaType,
  type ArtifactId,
  type ArtifactSummary,
  type ImportedFileSummary,
  type StageCard,
  type StageCardKind,
  type TaskId,
  type WorktreeDiffView,
  type WorktreeMergeView,
  type WorktreeRollbackView,
  type WorktreeSummary,
} from "@pios/contracts";
import type { ContextMenuPoint } from "../api/context-menu.ts";
import { formatFileSize, formatShortDateTime } from "../api/tools-admin-format.ts";
import { BookIcon, FilesIcon, ImageIcon, InspectorPanelIcon } from "./Icons.tsx";

export interface StageWorktreeActions {
  readonly worktrees: readonly WorktreeSummary[];
  readonly worktreeBusyId: TaskId | null;
  readonly refreshWorktrees: () => Promise<readonly WorktreeSummary[]>;
  readonly loadWorktreeDiff: (taskId: TaskId, maxDiffBytes?: number) => Promise<WorktreeDiffView | null>;
  readonly mergeWorktree: (taskId: TaskId) => Promise<WorktreeMergeView | null>;
  readonly rollbackWorktree: (taskId: TaskId) => Promise<WorktreeRollbackView | null>;
}

export const STAGE_CARD_KIND_LABEL: Readonly<Record<StageCardKind, string>> = {
  comparison: "对比表",
  chart: "数据图表",
  interactive: "交互推演",
  prototype: "界面原型",
};

export function StageCardsSection({
  cards,
  totalCount,
  onOpenCustomCard,
  onRemoveStageCard,
}: {
  readonly cards: readonly StageCard[];
  readonly totalCount: number;
  readonly onOpenCustomCard?: ((cardId: string) => void) | undefined;
  readonly onRemoveStageCard?: ((cardId: string) => Promise<boolean>) | undefined;
}) {
  if (cards.length === 0) return null;
  return (
    <div className="stage-files-group" data-stage-cards-list="true">
      <div className="stage-files-group-head">
        <span className="stage-files-group-title">工作台视图（{totalCount}）</span>
      </div>
      <div className="stage-files-list">
        {cards.map(card => (
          <div key={card.id} className="stage-file-row stg-list-row" data-stage-card-item={card.id}>
            <button
              type="button"
              className="stage-file-btn"
              onClick={() => onOpenCustomCard?.(card.id)}
            >
              <span className="stage-file-icon" aria-hidden="true">
                <InspectorPanelIcon />
              </span>
              <span className="stage-file-body">
                <span className="stage-file-name">{card.title}</span>
                <span className="stage-file-meta tabular">
                  {STAGE_CARD_KIND_LABEL[card.kind]} · {card.roleTitle} · 第 {card.revision} 版
                </span>
              </span>
            </button>
            {onRemoveStageCard && (
              <button
                type="button"
                className="stg-list-del"
                aria-label={`移除工作台视图 ${card.title}`}
                title="移除视图"
                onClick={() => void onRemoveStageCard(card.id)}
              >
                ×
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function StageArtifactsSection({
  artifacts,
  showEmpty,
  onOpenArtifactSplit,
  onArtifactContextMenu,
}: {
  readonly artifacts: readonly ArtifactSummary[];
  readonly showEmpty: boolean;
  readonly onOpenArtifactSplit: (id: ArtifactId) => void;
  readonly onArtifactContextMenu?: ((pos: ContextMenuPoint, artifact: ArtifactSummary) => void) | undefined;
}) {
  return (
    <div className="stage-files-group" data-stage-artifacts-list="true">
      <div className="stage-files-group-head">
        <span className="stage-files-group-title">交付成品（{artifacts.length}）</span>
      </div>
      {artifacts.length === 0 ? (
        showEmpty ? <div className="stage-files-muted">还没有交付成品。</div> : null
      ) : (
        <div className="stage-files-list">
          {artifacts.map(art => {
            const meta = [
              `第 ${art.version} 版`,
              formatFileSize(art.sizeBytes),
              formatShortDateTime(art.createdAt),
            ].filter(Boolean).join(" · ");
            return (
              <div key={art.id} className="stage-file-row" data-stage-artifact-item={art.id}>
                <button
                  type="button"
                  className="stage-file-btn"
                  onClick={() => onOpenArtifactSplit(art.id)}
                  onContextMenu={e => {
                    if (!onArtifactContextMenu) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onArtifactContextMenu({ x: e.clientX, y: e.clientY }, art);
                  }}
                >
                  <span className="stage-file-icon" aria-hidden="true">
                    <BookIcon />
                  </span>
                  <span className="stage-file-body">
                    <span className="stage-file-name">{art.title}</span>
                    <span className="stage-file-meta tabular">{meta}</span>
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function StageImportsSection({
  importedFiles,
  showEmpty,
  onOpenImportSplit,
  onImportContextMenu,
}: {
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly showEmpty: boolean;
  readonly onOpenImportSplit: (id: string) => void;
  readonly onImportContextMenu?: ((pos: ContextMenuPoint, imp: ImportedFileSummary) => void) | undefined;
}) {
  return (
    <div className="stage-files-group" data-stage-imports-list="true">
      <div className="stage-files-group-head">
        <span className="stage-files-group-title">参考资料（{importedFiles.length}）</span>
      </div>
      {importedFiles.length === 0 ? (
        showEmpty ? <div className="stage-files-muted">暂无导入的参考资料，可直接拖入文件到本面板。</div> : null
      ) : (
        <div className="stage-files-list">
          {importedFiles.map(imp => {
            const mediaKind = classifyAttachmentMediaType(imp.mediaType, imp.name);
            const kindLabel = mediaKind === "video"
              ? "视频"
              : mediaKind === "image"
                ? "图片"
                : (imp.isText ? "文本" : "文件");
            const meta = [
              kindLabel,
              formatFileSize(imp.sizeBytes),
              formatShortDateTime(imp.createdAt),
            ].filter(Boolean).join(" · ");
            return (
              <div key={imp.id} className="stage-file-row" data-stage-import-item={imp.id}>
                <button
                  type="button"
                  className="stage-file-btn"
                  onClick={() => onOpenImportSplit(imp.id)}
                  onContextMenu={e => {
                    if (!onImportContextMenu) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onImportContextMenu({ x: e.clientX, y: e.clientY }, imp);
                  }}
                >
                  <span className="stage-file-icon" aria-hidden="true">
                    {mediaKind === "image" ? <ImageIcon /> : <FilesIcon />}
                  </span>
                  <span className="stage-file-body">
                    <span className="stage-file-name">{imp.name}</span>
                    <span className="stage-file-meta tabular">{meta}</span>
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

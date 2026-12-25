import type { ArtifactId, ArtifactSummary, ImportedFileSummary, StageCard, StageCardKind } from "@pios/contracts";
import type { ContextMenuPoint } from "../api/context-menu.ts";
import { formatFileSize } from "../api/tools-admin-format.ts";

const CARD_KIND_LABEL: Readonly<Record<StageCardKind, string>> = {
  comparison: "对比表",
  chart: "数据图表",
  interactive: "交互推演",
  prototype: "界面原型",
};

interface StageFilesListProps {
  readonly stageCards?: readonly StageCard[] | undefined;
  readonly artifacts: readonly ArtifactSummary[];
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly onOpenCustomCard?: ((cardId: string) => void) | undefined;
  readonly onRemoveStageCard?: ((cardId: string) => Promise<boolean>) | undefined;
  readonly onOpenArtifactSplit: (id: ArtifactId) => void;
  readonly onOpenImportSplit: (id: string) => void;
  readonly onOpenAllFiles: () => void;
  readonly onArtifactContextMenu?: ((pos: ContextMenuPoint, artifact: ArtifactSummary) => void) | undefined;
  readonly onImportContextMenu?: ((pos: ContextMenuPoint, imp: ImportedFileSummary) => void) | undefined;
}

export function StageFilesList({
  stageCards = [], artifacts, importedFiles, onOpenCustomCard, onRemoveStageCard,
  onOpenArtifactSplit, onOpenImportSplit, onOpenAllFiles, onArtifactContextMenu, onImportContextMenu,
}: StageFilesListProps) {
  return (
    <>
      {stageCards.length > 0 && (
        <div className="orca-insp-card" data-stage-cards-list="true">
          <div className="orca-stage-card-head">
            <span className="orca-insp-label">工作台视图（{stageCards.length}）</span>
          </div>
          {stageCards.map(card => (
            <div key={card.id} className="stg-list-row" data-stage-card-item={card.id}>
              <button
                type="button"
                className="orca-insp-file"
                onClick={() => onOpenCustomCard?.(card.id)}
              >
                <div className="orca-stage-file-meta">
                  <div className="orca-insp-file-name">{card.title}</div>
                  <div className="orca-insp-file-sub">{card.roleTitle} · 第 {card.revision} 版</div>
                </div>
                <span className="tag">{CARD_KIND_LABEL[card.kind]}</span>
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
      )}

      <div className="orca-insp-card">
        <div className="orca-stage-card-head">
          <span className="orca-insp-label">交付成品（{artifacts.length}）</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenAllFiles}>全部文件 →</button>
        </div>
        {artifacts.length === 0 ? (
          <div className="orca-stage-card-desc">还没有交付成品。</div>
        ) : (
          artifacts.map(art => (
            <button
              key={art.id} type="button" className="orca-insp-file"
              onClick={() => onOpenArtifactSplit(art.id)}
              onContextMenu={e => {
                if (!onArtifactContextMenu) return;
                e.preventDefault(); e.stopPropagation();
                onArtifactContextMenu({ x: e.clientX, y: e.clientY }, art);
              }}
            >
              <div className="orca-stage-file-meta">
                <div className="orca-insp-file-name">{art.title}</div>
                <div className="orca-insp-file-sub">第 {art.version} 版 · {formatFileSize(art.sizeBytes)}</div>
              </div>
              <span className="tag">打开</span>
            </button>
          ))
        )}
      </div>

      <div className="orca-insp-card">
        <span className="orca-insp-label">参考资料（{importedFiles.length}）</span>
        {importedFiles.length === 0 ? (
          <div className="orca-stage-card-desc">暂无导入的参考文件。</div>
        ) : (
          importedFiles.map(imp => (
            <button
              key={imp.id} type="button" className="orca-insp-file"
              onClick={() => onOpenImportSplit(imp.id)}
              onContextMenu={e => {
                if (!onImportContextMenu) return;
                e.preventDefault(); e.stopPropagation();
                onImportContextMenu({ x: e.clientX, y: e.clientY }, imp);
              }}
            >
              <div className="orca-stage-file-meta">
                <div className="orca-insp-file-name">{imp.name}</div>
                <div className="orca-insp-file-sub">{formatFileSize(imp.sizeBytes)}</div>
              </div>
              <span className="tag">预览</span>
            </button>
          ))
        )}
      </div>
    </>
  );
}

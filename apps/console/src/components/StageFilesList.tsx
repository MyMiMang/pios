import { lazy, Suspense, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import {
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_FILE_BYTES,
  formatAttachmentBytes,
  type ArtifactId,
  type ArtifactSummary,
  type ImportedFileSummary,
  type StageCard,
} from "@pios/contracts";
import type { ContextMenuPoint } from "../api/context-menu.ts";
import { useSlidingIndicator } from "../hooks/useSlidingIndicator.ts";
import { FilesIcon, SearchIcon } from "./Icons.tsx";
import {
  STAGE_CARD_KIND_LABEL,
  StageArtifactsSection,
  StageCardsSection,
  StageImportsSection,
  type StageWorktreeActions,
} from "./StageFilesRows.tsx";
import { StageEmptyState, StagePanel } from "./StagePanel.tsx";

const WorktreeGitPanel = lazy(() =>
  import("./WorktreeGitPanel.tsx").then(m => ({ default: m.WorktreeGitPanel })),
);

type FilesFilterKey = "all" | "artifacts" | "imports" | "views" | "worktrees";

export interface StageFilesListProps {
  readonly stageCards?: readonly StageCard[] | undefined;
  readonly artifacts: readonly ArtifactSummary[];
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly onOpenCustomCard?: ((cardId: string) => void) | undefined;
  readonly onRemoveStageCard?: ((cardId: string) => Promise<boolean>) | undefined;
  readonly onOpenArtifactSplit: (id: ArtifactId) => void;
  readonly onOpenImportSplit: (id: string) => void;
  readonly onOpenAllFiles?: (() => void) | undefined;
  readonly onArtifactContextMenu?: ((pos: ContextMenuPoint, artifact: ArtifactSummary) => void) | undefined;
  readonly onImportContextMenu?: ((pos: ContextMenuPoint, imp: ImportedFileSummary) => void) | undefined;
  readonly onImportLocalFile?: ((file: File) => Promise<ImportedFileSummary | null>) | undefined;
  readonly importBusyKey?: string | null | undefined;
  readonly worktrees?: StageWorktreeActions | undefined;
}

export function StageFilesList({
  stageCards = [],
  artifacts,
  importedFiles,
  onOpenCustomCard,
  onRemoveStageCard,
  onOpenArtifactSplit,
  onOpenImportSplit,
  onArtifactContextMenu,
  onImportContextMenu,
  onImportLocalFile,
  importBusyKey = null,
  worktrees,
}: StageFilesListProps) {
  const [filter, setFilter] = useState<FilesFilterKey>("all");
  const [query, setQuery] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const segHostRef = useRef<HTMLDivElement | null>(null);

  const worktreeCount = worktrees?.worktrees.length ?? 0;
  const hasViews = stageCards.length > 0;
  const hasWorktrees = worktreeCount > 0;
  const effectiveFilter: FilesFilterKey = (filter === "views" && !hasViews)
    || (filter === "worktrees" && !hasWorktrees)
    ? "all"
    : filter;
  const segInd = useSlidingIndicator(segHostRef, {
    activeSelector: '.stage-files-seg-btn[aria-selected="true"]',
    activeKey: `${effectiveFilter}:${hasViews ? 1 : 0}:${hasWorktrees ? 1 : 0}`,
    radius: "var(--r-xs)",
  });

  const q = query.trim().toLowerCase();
  const filteredCards = q
    ? stageCards.filter(c =>
      c.title.toLowerCase().includes(q)
      || c.roleTitle.toLowerCase().includes(q)
      || STAGE_CARD_KIND_LABEL[c.kind].toLowerCase().includes(q))
    : stageCards;
  const filteredArtifacts = q
    ? artifacts.filter(a => a.title.toLowerCase().includes(q) || a.mediaType.toLowerCase().includes(q))
    : artifacts;
  const filteredImports = q
    ? importedFiles.filter(f => f.name.toLowerCase().includes(q) || f.mediaType.toLowerCase().includes(q))
    : importedFiles;

  const totalCount = artifacts.length + importedFiles.length + stageCards.length + worktreeCount;
  const importing = importBusyKey === "import-put";
  const maxBytesText = formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES);

  const importFilesBatch = async (rawFiles: readonly File[]) => {
    if (!onImportLocalFile || rawFiles.length === 0) return;
    const limited = rawFiles.slice(0, ATTACHMENT_MAX_COUNT);
    let lastSaved: ImportedFileSummary | null = null;
    for (const file of limited) {
      const saved = await onImportLocalFile(file);
      if (saved) lastSaved = saved;
    }
    if (lastSaved) onOpenImportSplit(lastSaved.id);
  };

  const handleUploadChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    void importFilesBatch(files);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    if (!dragOver) setDragOver(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const dropped = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    void importFilesBatch(dropped);
  };

  const segments: readonly { readonly id: FilesFilterKey; readonly label: string }[] = [
    { id: "all", label: "全部" },
    { id: "artifacts", label: "交付成品" },
    { id: "imports", label: "参考资料" },
    ...(hasViews ? [{ id: "views" as const, label: "视图" }] : []),
    ...(hasWorktrees ? [{ id: "worktrees" as const, label: "分支" }] : []),
  ];

  const showViews = hasViews && (effectiveFilter === "all" || effectiveFilter === "views");
  const showArtifacts = effectiveFilter === "all" || effectiveFilter === "artifacts";
  const showImports = effectiveFilter === "all" || effectiveFilter === "imports";
  const showWorktrees = Boolean(
    worktrees && hasWorktrees && (effectiveFilter === "all" || effectiveFilter === "worktrees") && !q,
  );

  const hasVisibleMatch = (showViews && filteredCards.length > 0)
    || (showArtifacts && filteredArtifacts.length > 0)
    || (showImports && filteredImports.length > 0)
    || showWorktrees;

  const toolbar = (
    <>
      <div
        ref={segHostRef}
        className="stage-files-seg pios-slide-host"
        role="tablist"
        aria-label="文件分类筛选"
        data-stage-files-filter="true"
        data-sliding-ready={segInd.ready ? "true" : undefined}
      >
        <span
          ref={segInd.indicatorRef}
          className="pios-seg-indicator"
          data-ready={segInd.ready ? "true" : "false"}
          aria-hidden="true"
        />
        {segments.map(seg => (
          <button
            key={seg.id}
            type="button"
            role="tab"
            className="stage-files-seg-btn"
            aria-selected={effectiveFilter === seg.id}
            data-stage-files-seg={seg.id}
            onClick={() => setFilter(seg.id)}
          >
            {seg.label}
          </button>
        ))}
      </div>

      <div className="stage-files-search">
        <SearchIcon />
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="搜索文件名、交付成品或视图…"
          aria-label="搜索文件、交付成品或视图"
          data-stage-files-search="true"
        />
        {query && (
          <button
            type="button"
            className="stage-files-search-clear"
            aria-label="清空搜索"
            onClick={() => setQuery("")}
          >
            ×
          </button>
        )}
      </div>
    </>
  );

  const actions = (
    <>
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        data-stage-files-input="true"
        onChange={handleUploadChange}
      />
      <button
        type="button"
        className="btn btn-sm btn-soft"
        data-stage-files-import="true"
        disabled={!onImportLocalFile || importing}
        title={`导入本机只读副本（单文件最大 ${maxBytesText}，单次最多 ${ATTACHMENT_MAX_COUNT} 个）`}
        onClick={() => uploadInputRef.current?.click()}
      >
        {importing ? "导入中…" : "+ 导入文件"}
      </button>
    </>
  );

  return (
    <StagePanel
      panelId="files"
      title="文件"
      titleInTab
      badge={totalCount > 0 ? <span className="orca-side-badge is-muted tabular">{totalCount}</span> : undefined}
      actions={actions}
      toolbar={toolbar}
      dataAttrs={{ "data-stage-files-tab": "true" }}
    >
      <div
        className={`stage-files-drop${dragOver ? " is-drag-over" : ""}`}
        data-stage-files-drop="true"
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {(dragOver || importing) && (
          <div className="stage-files-drop-banner" role="status">
            {importing
              ? "正在保存只读副本…"
              : `松开即可导入只读副本（单文件最大 ${maxBytesText}，最多 ${ATTACHMENT_MAX_COUNT} 个）`}
          </div>
        )}

        {q && !hasVisibleMatch ? (
          <StageEmptyState
            icon={<SearchIcon />}
            title="没有匹配的文件"
            description={`未找到包含「${query.trim()}」的成品、资料或视图。`}
            action={
              <button type="button" className="btn btn-sm btn-soft" onClick={() => setQuery("")}>
                清空搜索
              </button>
            }
            dataAttr="data-stage-files-empty"
          />
        ) : totalCount === 0 && !q ? (
          <StageEmptyState
            icon={<FilesIcon />}
            title="还没有文件"
            description={`拖入本机文件导入只读副本（最大 ${maxBytesText}），或等待小组交付成品。`}
            action={
              onImportLocalFile ? (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={importing}
                  onClick={() => uploadInputRef.current?.click()}
                >
                  {importing ? "导入中…" : "+ 导入本机文件"}
                </button>
              ) : undefined
            }
            dataAttr="data-stage-files-empty"
          />
        ) : (
          <>
            {showViews && (
              <StageCardsSection
                cards={filteredCards}
                totalCount={q ? filteredCards.length : stageCards.length}
                onOpenCustomCard={onOpenCustomCard}
                onRemoveStageCard={onRemoveStageCard}
              />
            )}

            {showArtifacts && (
              <StageArtifactsSection
                artifacts={filteredArtifacts}
                showEmpty={effectiveFilter === "artifacts" || !q}
                onOpenArtifactSplit={onOpenArtifactSplit}
                onArtifactContextMenu={onArtifactContextMenu}
              />
            )}

            {showImports && (
              <StageImportsSection
                importedFiles={filteredImports}
                showEmpty={effectiveFilter === "imports" || !q}
                onOpenImportSplit={onOpenImportSplit}
                onImportContextMenu={onImportContextMenu}
              />
            )}

            {showWorktrees && worktrees && (
              <div className="stage-files-group" data-stage-worktrees-list="true">
                <div className="stage-files-group-head">
                  <span className="stage-files-group-title">代码分支（{worktrees.worktrees.length}）</span>
                </div>
                <Suspense fallback={<div className="stage-files-muted">正在加载代码分支…</div>}>
                  <WorktreeGitPanel
                    worktrees={worktrees.worktrees}
                    busyTaskId={worktrees.worktreeBusyId}
                    onRefresh={worktrees.refreshWorktrees}
                    onLoadDiff={worktrees.loadWorktreeDiff}
                    onMerge={worktrees.mergeWorktree}
                    onRollback={worktrees.rollbackWorktree}
                  />
                </Suspense>
              </div>
            )}
          </>
        )}
      </div>
    </StagePanel>
  );
}

import { useRef, useState } from "react";
import {
  ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_FILE_BYTES, classifyAttachmentMediaType, formatAttachmentBytes,
  type ArtifactDiff, type ArtifactId, type ArtifactPreview, type ArtifactSummary, type ImportedFileSummary, type TextPreview,
} from "@pios/contracts";
import { buildArtifactShowcase } from "../api/artifact-showcase-format.ts";
import type { ContextMenuPoint } from "../api/context-menu.ts";
import { formatFileSize, formatShortDateTime } from "../api/tools-admin-format.ts";
import type { ConsoleProjection } from "../api/types.ts";
import { ArtifactPreviewPane, ImportPreviewPane } from "./FilePreviewPane.tsx";

interface FilesViewProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly filesTab: "artifacts" | "imports";
  readonly selectedArtifactId: ArtifactId | null;
  readonly selectedImportId: string | null;
  readonly showDiff: boolean;
  readonly mobileDetailOpen: boolean;
  readonly busyKey: string | null;
  readonly onChangeTab: (tab: "artifacts" | "imports") => void;
  readonly onSelectArtifact: (id: ArtifactId) => void;
  readonly onSelectImport: (id: string) => void;
  readonly onToggleDiff: () => void;
  readonly onMobileBack: () => void;
  readonly onOpenRevise: (id: ArtifactId) => void;
  readonly onAcceptArtifact?: (id: ArtifactId, note: string) => void;
  readonly onExport: (id: ArtifactId, title: string, mediaType: string) => void;
  readonly onReadArtifact: (id: ArtifactId) => Promise<ArtifactPreview | null>;
  readonly onDiffArtifact: (id: ArtifactId) => Promise<ArtifactDiff | null>;
  readonly onReadImport: (id: string) => Promise<(ImportedFileSummary & TextPreview) | null>;
  readonly onImportLocalFile: (file: File) => Promise<ImportedFileSummary | null>;
  readonly onRemoveImport: (id: string, name?: string) => Promise<boolean>;
  readonly onArtifactContextMenu?: ((pos: ContextMenuPoint, artifact: ArtifactSummary) => void) | undefined;
  readonly onImportContextMenu?: ((pos: ContextMenuPoint, imp: ImportedFileSummary) => void) | undefined;
}

export function FilesView({
  isDemo,
  data,
  filesTab,
  selectedArtifactId,
  selectedImportId,
  showDiff,
  mobileDetailOpen,
  busyKey,
  onChangeTab,
  onSelectArtifact,
  onSelectImport,
  onToggleDiff,
  onMobileBack,
  onOpenRevise,
  onExport,
  onReadArtifact,
  onDiffArtifact,
  onReadImport,
  onImportLocalFile,
  onRemoveImport,
  onArtifactContextMenu,
  onImportContextMenu,
}: FilesViewProps) {
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const list = data.artifacts;
  const selected = list.find(a => a.id === selectedArtifactId) ?? list[0] ?? null;
  const detail = selected ? data.fileDetails[selected.id] ?? null : null;

  const imports = data.importedFiles;
  const selectedImport = imports.find(f => f.id === selectedImportId) ?? imports[0] ?? null;

  const groups: { title: string; items: typeof list[number][] }[] = [];
  for (const item of list) {
    const projectTitle = data.fileDetails[item.id]?.projectTitle ?? "已完成文件";
    const existing = groups.find(g => g.title === projectTitle);
    if (existing) existing.items.push(item);
    else groups.push({ title: projectTitle, items: [item] });
  }

  const showcase = selected ? buildArtifactShowcase(selected, data) : null;
  const canRevise = Boolean(
    selected && (isDemo || data.completedFinalArtifactIds.includes(selected.id)),
  );

  const importFilesBatch = async (rawFiles: readonly File[]) => {
    if (rawFiles.length === 0) return;
    let lastSaved: ImportedFileSummary | null = null;
    for (const file of rawFiles) {
      const saved = await onImportLocalFile(file);
      if (saved) lastSaved = saved;
    }
    if (lastSaved) {
      onChangeTab("imports");
      onSelectImport(lastSaved.id);
    }
  };

  const handleUploadImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    await importFilesBatch(files);
  };

  return (
    <div className={`split-view${mobileDetailOpen ? " mobile-detail" : ""}`}>
      <div className="split-left scroller">
        <div className="files-seg-bar" role="tablist" aria-label="文件分类">
          <button
            type="button"
            role="tab"
            id="tab-files-artifacts"
            className="files-seg-btn"
            aria-selected={filesTab === "artifacts"}
            onClick={() => onChangeTab("artifacts")}
          >
            小组交付文件（{list.length}）
          </button>
          <button
            type="button"
            role="tab"
            id="tab-files-imports"
            className="files-seg-btn"
            aria-selected={filesTab === "imports"}
            onClick={() => onChangeTab("imports")}
          >
            我导入的参考资料（{imports.length}）
          </button>
        </div>

        {filesTab === "artifacts" ? (
          groups.length === 0 ? (
            <div className="files-empty-hint">暂无交付文件</div>
          ) : (
            groups.map((group, groupIdx) => (
              <div key={group.title} className={`file-group${groupIdx > 0 ? " has-divider" : ""}`}>
                <div className="file-group-label">{group.title}</div>
                <div className="file-list">
                  {group.items.map(item => {
                    const meta = data.fileDetails[item.id];
                    const active = selected?.id === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`file-item${active ? " is-selected" : ""}`}
                        onClick={() => onSelectArtifact(item.id)}
                        onContextMenu={e => {
                          if (!onArtifactContextMenu) return;
                          e.preventDefault();
                          e.stopPropagation();
                          onArtifactContextMenu({ x: e.clientX, y: e.clientY }, item);
                        }}
                      >
                        <div className="file-item-top">
                          <strong className="file-item-title">{item.title}</strong>
                          <span className="file-item-ver tabular">v{item.version}</span>
                        </div>
                        <div className="file-item-meta tabular">
                          {meta ? `${meta.author} · ${meta.updatedAt}` : "已完成"}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )
        ) : (
          <>
            <input
              ref={uploadInputRef}
              id="input-files-local-upload"
              type="file"
              multiple
              style={{ display: "none" }}
              onChange={e => void handleUploadImport(e)}
            />
            <div
              className={`files-drop-zone${dragOver ? " is-drag-over" : ""}`}
              data-files-drop-zone="true"
              onDragOver={e => {
                e.preventDefault();
                if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
                setDragOver(true);
              }}
              onDragLeave={e => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
              }}
              onDrop={e => {
                e.preventDefault();
                setDragOver(false);
                const dropped = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
                void importFilesBatch(dropped);
              }}
            >
              <div className="files-drop-text">
                {busyKey === "import-put"
                  ? "正在保存只读副本…"
                  : `拖入视频、图片或各类文件导入（单文件最大 ${formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES)}，超限自动压缩整理，单条聊天最多 ${ATTACHMENT_MAX_COUNT} 个）`}
              </div>
              <button
                type="button"
                id="btn-files-upload-import"
                className="btn btn-sm btn-soft"
                disabled={busyKey === "import-put"}
                onClick={() => uploadInputRef.current?.click()}
              >
                {busyKey === "import-put" ? "正在保存只读副本…" : "+ 选择本机文件导入"}
              </button>
            </div>
            {imports.length === 0 ? (
              <div className="files-empty-hint">暂无参考资料</div>
            ) : (
              <div className="file-list">
                {imports.map(item => {
                  const active = selectedImport?.id === item.id;
                  const kind = classifyAttachmentMediaType(item.mediaType, item.name);
                  const kindBadge = kind === "video" ? "视频" : kind === "image" ? "图片" : (item.isText ? "文本" : "文件");
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`file-item${active ? " is-selected" : ""}`}
                      data-import-item={item.id}
                      onClick={() => onSelectImport(item.id)}
                      onContextMenu={e => {
                        if (!onImportContextMenu) return;
                        e.preventDefault();
                        e.stopPropagation();
                        onImportContextMenu({ x: e.clientX, y: e.clientY }, item);
                      }}
                    >
                      <div className="file-item-top">
                        <strong className="file-item-title">{item.name}</strong>
                        <span className="file-item-ver">{kindBadge}</span>
                      </div>
                      <div className="file-item-meta tabular">
                        {formatFileSize(item.sizeBytes)} · {formatShortDateTime(item.createdAt)}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      <section className="split-right scroller" aria-label="文件预览">
        {filesTab === "artifacts" ? (
          !selected ? (
            <div className="files-empty-hint" style={{ marginTop: 48 }}>选择左侧文件查看正文</div>
          ) : (
            <ArtifactPreviewPane
              isDemo={isDemo}
              selected={selected}
              detail={detail}
              showcase={showcase}
              showDiff={showDiff}
              canRevise={canRevise}
              onSelectArtifact={onSelectArtifact}
              onToggleDiff={onToggleDiff}
              onMobileBack={onMobileBack}
              onOpenRevise={onOpenRevise}
              onExport={onExport}
              onReadArtifact={onReadArtifact}
              onDiffArtifact={onDiffArtifact}
            />
          )
        ) : !selectedImport ? (
          <div className="files-empty-hint" style={{ marginTop: 48 }}>选择左侧资料查看内容</div>
        ) : (
          <ImportPreviewPane
            item={selectedImport}
            busyKey={busyKey}
            onMobileBack={onMobileBack}
            onReadImport={onReadImport}
            onRemoveImport={onRemoveImport}
          />
        )}
      </section>
    </div>
  );
}

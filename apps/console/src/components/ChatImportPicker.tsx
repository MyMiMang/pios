import { useRef } from "react";
import type { ArtifactId, ArtifactSummary, ImportedFileSummary } from "@pios/contracts";
import { formatFileSize } from "../api/tools-admin-format.ts";

interface ChatImportPickerProps {
  readonly importedFiles: readonly ImportedFileSummary[];
  readonly artifacts: readonly ArtifactSummary[];
  readonly pendingImageIds: readonly string[];
  readonly selectedImportIds: readonly string[];
  readonly selectedArtifactIds: readonly ArtifactId[];
  readonly busyKey: string | null;
  readonly uploading?: boolean;
  readonly onPickLocalFiles: (files: readonly File[]) => Promise<void>;
  readonly onToggleImport: (id: string) => void;
  readonly onRemovePendingImage: (id: string) => void;
  readonly onPreviewImport: (id: string) => void;
  readonly onRemoveImport: (id: string, name: string) => Promise<boolean>;
  readonly onToggleArtifact: (id: ArtifactId) => void;
  readonly onClose: () => void;
}

export function ChatImportPicker({
  importedFiles,
  artifacts,
  pendingImageIds,
  selectedImportIds,
  selectedArtifactIds,
  busyKey,
  uploading = false,
  onPickLocalFiles,
  onToggleImport,
  onRemovePendingImage,
  onPreviewImport,
  onRemoveImport,
  onToggleArtifact,
  onClose,
}: ChatImportPickerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importing = uploading || busyKey === "import-put";

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (files.length === 0) return;
    await onPickLocalFiles(files);
    onClose();
  };

  return (
    <div className="import-picker-pop scroller" id="chat-import-picker" role="dialog" aria-label="添加图片、文件或成品附件">
      <div className="import-picker-section">
        <div className="import-picker-title">
          <span>添加本机图片或文件</span>
          <button type="button" className="btn btn-sm btn-ghost" style={{ height: 24, padding: "0 6px" }} onClick={onClose}>
            收起
          </button>
        </div>
        <input
          ref={fileInputRef}
          id="input-chat-local-file"
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={e => void handleFileChange(e)}
        />
        <button
          type="button"
          id="btn-pick-local-file"
          className="btn btn-sm btn-soft"
          disabled={importing}
          onClick={() => fileInputRef.current?.click()}
        >
          {importing ? "正在处理附件…" : "+ 选择图片或文件（单文件 ≤ 4 MB）"}
        </button>
        <div className="set-row-desc">
          自动区分图片与文档：PNG/JPG/WebP/GIF（单轮最多 4 张）直接供看图识别；文档、代码与表格存为独立只读副本，绝不修改原件。
        </div>
      </div>

      <div className="import-picker-section">
        <div className="import-picker-title">
          <span>我已导入的资料库（{importedFiles.length}）</span>
          <span>点选即可附带到本条消息</span>
        </div>
        {importedFiles.length === 0 ? (
          <div className="notice-box" style={{ padding: "9px 11px" }}>
            还没有导入过资料，点上方按钮或直接把图片/文件拖进输入框即可。
          </div>
        ) : (
          importedFiles.map(item => {
            const isPendingImage = pendingImageIds.includes(item.id);
            const picked = isPendingImage || selectedImportIds.includes(item.id);
            const removing = busyKey === `import-rm-${item.id}`;
            return (
              <div
                key={item.id}
                className={`import-picker-row${picked ? " is-picked" : ""}`}
                data-import-row={item.id}
              >
                <button
                  type="button"
                  className="import-picker-main"
                  onClick={() => {
                    if (isPendingImage) onRemovePendingImage(item.id);
                    else onToggleImport(item.id);
                  }}
                >
                  <input
                    type="checkbox"
                    checked={picked}
                    readOnly
                    tabIndex={-1}
                    aria-hidden="true"
                  />
                  <div className="import-picker-meta">
                    <strong>{item.name}</strong>
                    <span>
                      {formatFileSize(item.sizeBytes)} · {isPendingImage ? "已附待发图片" : item.isText ? "可读文本" : "附件副本"}
                    </span>
                  </div>
                </button>
                <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ height: 26, padding: "0 7px", fontSize: 12 }}
                    onClick={() => {
                      onClose();
                      onPreviewImport(item.id);
                    }}
                  >
                    预览
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger-ghost"
                    style={{ height: 26, padding: "0 7px", fontSize: 12 }}
                    disabled={removing}
                    onClick={() => void onRemoveImport(item.id, item.name)}
                  >
                    {removing ? "移除中" : "移除"}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {artifacts.length > 0 && (
        <div className="import-picker-section">
          <div className="import-picker-title">
            <span>引用已做好的成品（{artifacts.length}）</span>
          </div>
          {artifacts.slice(0, 8).map(art => {
            const picked = selectedArtifactIds.includes(art.id);
            return (
              <div
                key={art.id}
                className={`import-picker-row${picked ? " is-picked" : ""}`}
                data-artifact-pick-row={art.id}
              >
                <button
                  type="button"
                  className="import-picker-main"
                  onClick={() => onToggleArtifact(art.id)}
                >
                  <input type="checkbox" checked={picked} readOnly tabIndex={-1} aria-hidden="true" />
                  <div className="import-picker-meta">
                    <strong>{art.title}</strong>
                    <span>已完成成品 · 第 {art.version} 版</span>
                  </div>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

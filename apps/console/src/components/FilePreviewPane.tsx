import { useEffect, useState } from "react";
import type {
  ArtifactDiff, ArtifactId, ArtifactPreview, ArtifactSummary, ImportedFileSummary, TextPreview,
} from "@pios/contracts";
import type { ArtifactShowcaseModel } from "../api/artifact-showcase-format.ts";
import { formatFileSize, formatShortDateTime } from "../api/tools-admin-format.ts";
import type { FileDetail } from "../api/types.ts";
import { ArtifactDiffView } from "./ArtifactDiffView.tsx";
import { ArtifactShowcaseBanner } from "./ArtifactShowcaseBanner.tsx";
import { MarkdownText } from "./MarkdownText.tsx";

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

function isMarkdownFile(mediaType: string, name: string): boolean {
  return mediaType.toLowerCase() === "text/markdown" || /\.(?:md|markdown)$/i.test(name.trim());
}

function safeImagePreviewUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  return SAFE_IMAGE_DATA_URL_RE.test(raw) ? raw : null;
}

interface ArtifactPreviewPaneProps {
  readonly isDemo: boolean;
  readonly selected: ArtifactSummary;
  readonly detail: FileDetail | null;
  readonly showcase?: ArtifactShowcaseModel | null;
  readonly showDiff: boolean;
  readonly canRevise: boolean;
  readonly onSelectArtifact?: (id: ArtifactId) => void;
  readonly onToggleDiff: () => void;
  readonly onMobileBack: () => void;
  readonly onOpenRevise: (id: ArtifactId) => void;
  readonly onExport: (id: ArtifactId, title: string, mediaType: string) => void;
  readonly onReadArtifact: (id: ArtifactId) => Promise<ArtifactPreview | null>;
  readonly onDiffArtifact: (id: ArtifactId) => Promise<ArtifactDiff | null>;
}

export function ArtifactPreviewPane({
  isDemo,
  selected,
  detail,
  showcase = null,
  showDiff,
  canRevise,
  onSelectArtifact,
  onToggleDiff,
  onMobileBack,
  onOpenRevise,
  onExport,
  onReadArtifact,
  onDiffArtifact,
}: ArtifactPreviewPaneProps) {
  const [preview, setPreview] = useState<ArtifactPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [mdMode, setMdMode] = useState<"rendered" | "source">("rendered");
  const [diffData, setDiffData] = useState<ArtifactDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadFailed(false);
    setPreview(null);
    setMdMode("rendered");
    setDiffData(null);
    void onReadArtifact(selected.id)
      .then(res => {
        if (!active) return;
        setPreview(res);
        setLoadFailed(res === null);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setPreview(null);
        setLoadFailed(true);
        setLoading(false);
      });
    return () => { active = false; };
  }, [selected.id, selected.contentHash, reloadTick, onReadArtifact]);

  const canDiff = Boolean(
    selected.version > 1
    || selected.parentArtifactId
    || (detail?.diffV1 && detail?.diffV2),
  );
  const showingDiff = canDiff && showDiff;

  useEffect(() => {
    if (!showingDiff) return;
    let active = true;
    setDiffLoading(true);
    void onDiffArtifact(selected.id).then(res => {
      if (!active) return;
      setDiffData(res);
      setDiffLoading(false);
    });
    return () => { active = false; };
  }, [showingDiff, selected.id, onDiffArtifact]);

  const imageUrl = safeImagePreviewUrl(preview?.imageDataUrl);
  const isMd = Boolean(preview?.isText && isMarkdownFile(preview.mediaType || selected.mediaType, selected.title));

  return (
    <>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-sm btn-ghost mobile-back-btn" onClick={onMobileBack}>
              ← 返回
            </button>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{selected.title}</h2>
            <span className={`tag ${selected.kind === "deliverable" ? "tag-ok" : "tag-warn"}`}>
              第 {selected.version} 版 · {selected.kind === "deliverable" ? "正式交付" : "过程草稿"}
            </span>
          </div>
          <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 4 }}>
            {detail
              ? (isDemo
                ? `由 ${detail.author} 使用 ${detail.modelUsed} 完成`
                : `${detail.author} · ${detail.modelUsed} · ${detail.updatedAt}`)
              : `${selected.mediaType} · ${formatFileSize(selected.sizeBytes)}`}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {canDiff && (
            <button
              type="button"
              id="btn-toggle-diff"
              className={`btn btn-sm${showingDiff ? " btn-soft" : ""}`}
              onClick={onToggleDiff}
            >
              {showingDiff ? "回到正文预览" : `查看前后版本对比（第 ${selected.version} 版）`}
            </button>
          )}
          {canRevise && (
            <button
              type="button"
              id="btn-file-revise"
              className="btn btn-sm btn-soft"
              onClick={() => onOpenRevise(selected.id)}
            >
              基于此版发起续改
            </button>
          )}
          <button
            type="button"
            id="btn-file-export"
            className="btn btn-sm btn-primary"
            onClick={() => onExport(selected.id, selected.title, selected.mediaType)}
          >
            导出保存到本地
          </button>
        </div>
      </div>

      {showcase && (
        <ArtifactShowcaseBanner model={showcase} onSelectArtifact={onSelectArtifact} />
      )}

      {showingDiff ? (
        <ArtifactDiffView loading={diffLoading} diff={diffData} />
      ) : (
        <>
          {loading ? (
            <div className="notice-box" data-preview-loading="true">
              正在安全核验并读取文件正文…
            </div>
          ) : imageUrl ? (
            <div className="doc-preview-card" data-artifact-image-preview="true">
              <div className="doc-preview-bar">
                <span>图片预览</span>
                <span>{preview?.mediaType ?? selected.mediaType} · {formatFileSize(preview?.sizeBytes ?? selected.sizeBytes)}</span>
              </div>
              <div className="file-image-stage">
                <img className="file-image-preview" src={imageUrl} alt={selected.title} />
              </div>
            </div>
          ) : preview && preview.isText ? (
            <div className="doc-preview-card" data-artifact-text-preview="true">
              <div className="doc-preview-bar">
                <span>{isMd && mdMode === "rendered" ? "Markdown 排版预览" : "正文预览（纯文本安全阅读）"}</span>
                <div className="doc-preview-bar-right">
                  {isMd && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      data-md-mode-toggle="true"
                      onClick={() => setMdMode(prev => (prev === "rendered" ? "source" : "rendered"))}
                    >
                      {mdMode === "rendered" ? "查看源码" : "排版预览"}
                    </button>
                  )}
                  <span>{preview.mediaType} · {formatFileSize(preview.sizeBytes)}</span>
                </div>
              </div>
              {isMd && mdMode === "rendered" ? (
                <div className="doc-preview-md scroller" data-artifact-md-preview="true">
                  <MarkdownText text={preview.content ?? ""} />
                </div>
              ) : (
                <pre className="doc-preview-pre">{preview.content ?? ""}</pre>
              )}
              {preview.truncated && (
                <div className="notice-box" style={{ margin: 10 }}>
                  文件较长，当前已安全展示前 256 KB 正文，如需查看全部内容请点右上角「导出」保存。
                </div>
              )}
            </div>
          ) : preview && !preview.isText ? (
            <div className="set-card" data-artifact-binary-preview="true">
              <div className="set-card-title">
                <span>二进制附件（不支持网页直接阅读）</span>
                <span className="tag">{preview.mediaType}</span>
              </div>
              <div className="set-row-desc">
                体积：{formatFileSize(preview.sizeBytes)} · 完整性校验已通过（特征码前 10 位：{preview.contentHash.slice(0, 10)}）。请导出到本地使用专业软件查看。
              </div>
              <div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onExport(selected.id, selected.title, selected.mediaType)}
                >
                  导出保存原文件
                </button>
              </div>
            </div>
          ) : loadFailed || !preview ? (
            <div className="set-card" data-artifact-load-error="true">
              <div className="set-card-title">
                <span>暂时读取不到这份文件内容</span>
                <span className="tag tag-danger">读取失败</span>
              </div>
              <div className="set-row-desc">
                可能正在同步或完整性校验未通过；你可以点击重试，或尝试右上角「导出」检查。
              </div>
              <div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => setReloadTick(n => n + 1)}
                >
                  重新读取
                </button>
              </div>
            </div>
          ) : null}

          {detail && detail.rows.length > 0 && (
            <details className="fold-steps">
              <summary>核验与交付摘要（{detail.rows.length} 项）</summary>
              <div style={{ marginTop: 10, border: "1px solid var(--border-hairline)", borderRadius: "var(--r-md)", overflow: "hidden" }}>
                <table className="clean-table">
                  <thead>
                    <tr><th>条目</th><th>内容</th><th>备注</th></tr>
                  </thead>
                  <tbody>
                    {detail.rows.map((row, idx) => (
                      <tr key={`${row[0]}-${idx}`}>
                        <td style={{ fontWeight: 550 }}>{row[0]}</td>
                        <td>{row[1]}</td>
                        <td style={{ color: "var(--text-secondary)" }}>{row[2]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}
    </>
  );
}

interface ImportPreviewPaneProps {
  readonly item: ImportedFileSummary;
  readonly busyKey: string | null;
  readonly onMobileBack: () => void;
  readonly onReadImport: (id: string) => Promise<(ImportedFileSummary & TextPreview) | null>;
  readonly onRemoveImport: (id: string, name: string) => Promise<boolean>;
}

export function ImportPreviewPane({
  item,
  busyKey,
  onMobileBack,
  onReadImport,
  onRemoveImport,
}: ImportPreviewPaneProps) {
  const [preview, setPreview] = useState<(ImportedFileSummary & TextPreview) | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [mdMode, setMdMode] = useState<"rendered" | "source">("rendered");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadFailed(false);
    setPreview(null);
    setConfirmRemove(false);
    setMdMode("rendered");
    void onReadImport(item.id)
      .then(res => {
        if (!active) return;
        setPreview(res);
        setLoadFailed(res === null);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setPreview(null);
        setLoadFailed(true);
        setLoading(false);
      });
    return () => { active = false; };
  }, [item.id, reloadTick, onReadImport]);

  const imageUrl = safeImagePreviewUrl(preview?.imageDataUrl);
  const isMd = Boolean(preview?.isText && isMarkdownFile(item.mediaType, item.name));

  return (
    <>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-sm btn-ghost mobile-back-btn" onClick={onMobileBack}>
              ← 返回
            </button>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{item.name}</h2>
            <span className="tag tag-ok">只读参考副本</span>
            <span className="tag">{imageUrl ? "图片" : (item.isText ? "可读文本" : "附件")}</span>
          </div>
          <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 4 }}>
            大小：{formatFileSize(item.sizeBytes)} · 导入于 {formatShortDateTime(item.createdAt)} · 类型：{item.mediaType}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {confirmRemove ? (
            <>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={busyKey === `import-rm-${item.id}`}
                onClick={() => void onRemoveImport(item.id, item.name)}
              >
                确认删除副本
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setConfirmRemove(false)}>
                取消
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-sm btn-danger-ghost"
              onClick={() => setConfirmRemove(true)}
            >
              删除副本
            </button>
          )}
        </div>
      </div>

      <div className="notice-box">
        这份资料以独立只读副本存放在 PiOS 内部，你可以随时在「聊天 › 传文件」里附带给派司或小组参考；删除副本不会影响你电脑里的原文件。
      </div>

      {loading ? (
        <div className="notice-box">正在安全读取参考资料内容…</div>
      ) : imageUrl ? (
        <div className="doc-preview-card" data-import-image-preview="true">
          <div className="doc-preview-bar">
            <span>图片预览</span>
            <span>{item.mediaType} · {formatFileSize(item.sizeBytes)}</span>
          </div>
          <div className="file-image-stage">
            <img className="file-image-preview" src={imageUrl} alt={item.name} />
          </div>
        </div>
      ) : preview && preview.isText ? (
        <div className="doc-preview-card" data-import-text-preview="true">
          <div className="doc-preview-bar">
            <span>{isMd && mdMode === "rendered" ? "Markdown 排版预览" : "参考资料正文（纯文本安全阅读）"}</span>
            <div className="doc-preview-bar-right">
              {isMd && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setMdMode(prev => (prev === "rendered" ? "source" : "rendered"))}
                >
                  {mdMode === "rendered" ? "查看源码" : "排版预览"}
                </button>
              )}
              <span>{formatFileSize(preview.sizeBytes)}</span>
            </div>
          </div>
          {isMd && mdMode === "rendered" ? (
            <div className="doc-preview-md scroller">
              <MarkdownText text={preview.content ?? ""} />
            </div>
          ) : (
            <pre className="doc-preview-pre">{preview.content ?? ""}</pre>
          )}
          {preview.truncated && (
            <div className="notice-box" style={{ margin: 10 }}>
              文件较长，当前已安全展示前 256 KB 正文。
            </div>
          )}
        </div>
      ) : loadFailed || !preview ? (
        <div className="set-card" data-import-load-error="true">
          <div className="set-card-title">
            <span>暂时读取不到参考资料内容</span>
            <span className="tag tag-danger">读取失败</span>
          </div>
          <div className="set-row-desc">
            读取这份只读副本时出了问题（并非文件格式问题）。请点击下方重试；若副本已损坏，可删除后重新导入。
          </div>
          <div>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => setReloadTick(n => n + 1)}
            >
              重新读取
            </button>
          </div>
        </div>
      ) : (
        <div className="set-card" data-import-binary-preview="true">
          <div className="set-card-title">
            <span>非纯文本附件副本</span>
            <span className="tag">{item.mediaType}</span>
          </div>
          <div className="set-row-desc">
            已核验完整性并安全存档（{formatFileSize(item.sizeBytes)}）。当前文件不是纯文本或图片格式，无法直接展示正文，可在聊天里作为参考附件引用。
          </div>
        </div>
      )}
    </>
  );
}

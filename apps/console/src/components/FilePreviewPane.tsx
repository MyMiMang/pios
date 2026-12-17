import { useEffect, useState } from "react";
import type {
  ArtifactId, ArtifactPreview, ArtifactSummary, ImportedFileSummary, TextPreview,
} from "@pios/contracts";
import { formatFileSize, formatShortDateTime } from "../api/tools-admin-format.ts";
import type { FileDetail } from "../api/types.ts";

interface ArtifactPreviewPaneProps {
  readonly isDemo: boolean;
  readonly selected: ArtifactSummary;
  readonly detail: FileDetail | null;
  readonly showDiff: boolean;
  readonly canRevise: boolean;
  readonly canOwnerAccept: boolean;
  readonly onToggleDiff: () => void;
  readonly onMobileBack: () => void;
  readonly onOpenRevise: (id: ArtifactId) => void;
  readonly onAcceptArtifact: (id: ArtifactId, note: string) => void;
  readonly onExport: (id: ArtifactId, title: string, mediaType: string) => void;
  readonly onReadArtifact: (id: ArtifactId) => Promise<ArtifactPreview | null>;
}

export function ArtifactPreviewPane({
  isDemo,
  selected,
  detail,
  showDiff,
  canRevise,
  canOwnerAccept,
  onToggleDiff,
  onMobileBack,
  onOpenRevise,
  onAcceptArtifact,
  onExport,
  onReadArtifact,
}: ArtifactPreviewPaneProps) {
  const [preview, setPreview] = useState<ArtifactPreview | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setPreview(null);
    void onReadArtifact(selected.id).then(res => {
      if (!active) return;
      setPreview(res);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [selected.id, selected.contentHash, onReadArtifact]);

  const hasDiff = Boolean(detail?.diffV1 && detail?.diffV2);
  const showingDiff = hasDiff && showDiff;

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
          {hasDiff && (
            <button
              type="button"
              id="btn-toggle-diff"
              className={`btn btn-sm${showingDiff ? " btn-soft" : ""}`}
              onClick={onToggleDiff}
            >
              {showingDiff ? "回到正文预览" : `看改了哪里（第 1 版 → 第 ${selected.version} 版）`}
            </button>
          )}
          {canRevise && (
            <button
              type="button"
              id="btn-file-revise"
              className="btn btn-sm btn-primary"
              onClick={() => onOpenRevise(selected.id)}
            >
              让部门接着改
            </button>
          )}
          {canOwnerAccept && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => onAcceptArtifact(selected.id, "老板已确认验收")}
            >
              确认验收
            </button>
          )}
          <button
            type="button"
            id="btn-file-export"
            className="btn btn-sm"
            onClick={() => onExport(selected.id, selected.title, selected.mediaType)}
          >
            导出
          </button>
        </div>
      </div>

      {showingDiff && detail?.diffV1 && detail?.diffV2 ? (
        <div className="diff-columns">
          <div className="diff-card">
            <div className="diff-card-head" style={{ color: "var(--danger)" }}>改之前（第 1 版）</div>
            <div className="diff-card-body">
              {detail.diffV1.map(ln => (
                <div key={ln.label} className={`diff-row ${ln.changed ? "del" : "same"}`}>
                  <div style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginBottom: 2 }}>{ln.label}</div>
                  <div>{ln.text}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="diff-card">
            <div className="diff-card-head" style={{ color: "var(--ok)" }}>改之后（第 {selected.version} 版）</div>
            <div className="diff-card-body">
              {detail.diffV2.map(ln => (
                <div key={ln.label} className={`diff-row ${ln.changed ? "add" : "same"}`}>
                  <div style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginBottom: 2 }}>{ln.label}</div>
                  <div>{ln.text}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <>
          {loading ? (
            <div className="notice-box" data-preview-loading="true">
              正在安全核验并读取文件正文…
            </div>
          ) : preview && preview.isText ? (
            <div className="doc-preview-card" data-artifact-text-preview="true">
              <div className="doc-preview-bar">
                <span>正文预览（纯文本安全阅读）</span>
                <span>{preview.mediaType} · {formatFileSize(preview.sizeBytes)}</span>
              </div>
              <pre className="doc-preview-pre">{preview.content ?? ""}</pre>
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
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setPreview(null);
    setConfirmRemove(false);
    void onReadImport(item.id).then(res => {
      if (!active) return;
      setPreview(res);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [item.id, onReadImport]);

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
            <span className="tag">{item.isText ? "可读文本" : "附件"}</span>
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
        这份资料以独立只读副本存放在 PiOS 内部，你可以随时在「聊天 › 传文件」里附带给总经理或部门参考；删除副本不会影响你电脑里的原文件。
      </div>

      {loading ? (
        <div className="notice-box">正在安全读取参考资料内容…</div>
      ) : preview && preview.isText ? (
        <div className="doc-preview-card" data-import-text-preview="true">
          <div className="doc-preview-bar">
            <span>参考资料正文（纯文本安全阅读）</span>
            <span>{formatFileSize(preview.sizeBytes)}</span>
          </div>
          <pre className="doc-preview-pre">{preview.content ?? ""}</pre>
          {preview.truncated && (
            <div className="notice-box" style={{ margin: 10 }}>
              文件较长，当前已安全展示前 256 KB 正文。
            </div>
          )}
        </div>
      ) : (
        <div className="set-card">
          <div className="set-card-title">
            <span>非纯文本附件副本</span>
            <span className="tag">{item.mediaType}</span>
          </div>
          <div className="set-row-desc">
            已核验完整性并安全存档（{formatFileSize(item.sizeBytes)}）。当前文件不是纯文本格式，无法直接展示正文，可在聊天里作为参考附件引用。
          </div>
        </div>
      )}
    </>
  );
}

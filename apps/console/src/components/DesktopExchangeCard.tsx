import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopExchangeFile, DesktopFileList, DesktopFilePull } from "@pios/contracts";
import { desktopError } from "../api/desktop-format.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import { saveBase64File } from "../api/native-bridge.ts";
import type { DesktopActions } from "../state/useDesktopActions.ts";

const MAX_EXCHANGE_BYTES = 12 * 1024 * 1024;
const SAFE_IMG_DATA_URL_RE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${mo}/${day} ${hh}:${mm}`;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

function describeExchangeError(err: unknown, fallback: string): string {
  if (isConsoleApiError(err)) {
    if (err.code === "bad_request") return "文件名不合法或体积超出 12 MB 上限，请换一个文件。";
    if (err.code === "not_found") return "文件已不存在，请刷新列表。";
    return desktopError(err.code);
  }
  return fallback;
}

interface DesktopExchangeCardProps {
  readonly actions: DesktopActions;
}

export function DesktopExchangeCard({ actions }: DesktopExchangeCardProps) {
  const { listFiles, pushFile, pullFile, removeFile } = actions;
  const desktopState = actions.status?.state ?? "unchecked";
  const isRunning = desktopState === "running";

  const [listing, setListing] = useState<DesktopFileList | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pullingName, setPullingName] = useState<string | null>(null);
  const [removingName, setRemovingName] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [preview, setPreview] = useState<DesktopFilePull | null>(null);
  const [dragging, setDragging] = useState(false);
  const [feedback, setFeedback] = useState<{ readonly tone: "ok" | "warn"; readonly text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    if (!listFiles) return;
    setLoading(true);
    try {
      const next = await listFiles();
      setListing(next);
    } catch (err) {
      setFeedback({ tone: "warn", text: describeExchangeError(err, "暂时读取不到互传区文件列表。") });
    } finally {
      setLoading(false);
    }
  }, [listFiles]);

  useEffect(() => {
    void refresh();
  }, [refresh, desktopState]);

  const handleUploadFiles = async (selected: FileList | null) => {
    if (!selected || selected.length === 0 || !pushFile) return;
    const files = Array.from(selected);
    setUploading(true);
    setFeedback(null);
    let okCount = 0;
    let lastErr: string | null = null;
    try {
      for (const file of files) {
        if (file.size > MAX_EXCHANGE_BYTES) {
          lastErr = `「${file.name}」超过 12 MB 上限，已跳过。`;
          continue;
        }
        try {
          const buf = await file.arrayBuffer();
          const b64 = arrayBufferToBase64(buf);
          await pushFile(file.name, b64);
          okCount += 1;
        } catch (err) {
          lastErr = describeExchangeError(err, `上传「${file.name}」失败。`);
        }
      }
      await refresh();
      if (okCount > 0 && !lastErr) {
        setFeedback({
          tone: "ok",
          text: isRunning
            ? `已传进助理电脑（${okCount} 个文件），可在桌面 PiOS-Exchange 查看。`
            : `已暂存 ${okCount} 个文件，助理电脑下次开机后会自动同步到桌面 PiOS-Exchange。`,
        });
      } else if (lastErr) {
        setFeedback({ tone: "warn", text: okCount > 0 ? `已上传 ${okCount} 个，但有部分失败：${lastErr}` : lastErr });
      }
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handlePull = async (file: DesktopExchangeFile) => {
    if (!pullFile) return;
    setPullingName(file.name);
    setFeedback(null);
    try {
      const res = await pullFile(file.name);
      setPreview(res);
    } catch (err) {
      setFeedback({ tone: "warn", text: describeExchangeError(err, `读取「${file.name}」失败。`) });
    } finally {
      setPullingName(null);
    }
  };

  const handleRemove = async (name: string) => {
    if (!removeFile) return;
    setRemovingName(name);
    setFeedback(null);
    try {
      await removeFile(name);
      setConfirmRemove(null);
      if (preview?.name === name) setPreview(null);
      await refresh();
      setFeedback({ tone: "ok", text: `已从互传区移除「${name}」。` });
    } catch (err) {
      setFeedback({ tone: "warn", text: describeExchangeError(err, `删除「${name}」失败。`) });
    } finally {
      setRemovingName(null);
    }
  };

  const handleSavePreview = async () => {
    if (!preview) return;
    const res = await saveBase64File(preview.name, preview.mediaType, preview.dataBase64);
    if (res.saved) {
      setFeedback({
        tone: "ok",
        text: res.path ? `已保存到本地：${res.path}` : `已保存「${preview.name}」到本地。`,
      });
    } else if (!res.cancelled) {
      setFeedback({ tone: "warn", text: `保存「${preview.name}」失败，请稍后重试。` });
    }
  };

  const safePreviewImg = preview?.imageDataUrl && SAFE_IMG_DATA_URL_RE.test(preview.imageDataUrl)
    ? preview.imageDataUrl
    : null;

  return (
    <section className="set-card" id="desktop-exchange-card" data-desktop-exchange="true">
      <div className="set-card-title">
        <span>安全文件互传</span>
        <div className="skill-toolbar-actions">
          <span className="tag tabular">{listing ? `${listing.files.length} 个文件` : "读取中…"}</span>
          <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void refresh()}>
            {loading ? "刷新中…" : "刷新"}
          </button>
        </div>
      </div>

      <div className="set-row-desc">
        {isRunning
          ? "只同步单层互传目录，不挂载你的本机硬盘。上传后直接出现在助理电脑桌面「PiOS-Exchange」文件夹中（单文件 ≤ 12 MB）。"
          : "助理电脑当前未开机：现在上传的文件会安全暂存在中转区，下次开机后自动同步到桌面「PiOS-Exchange」（单文件 ≤ 12 MB）。"}
      </div>

      <div
        className={`ds-exchange-drop${dragging ? " is-dragging" : ""}`}
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={e => {
          e.preventDefault();
          setDragging(false);
          void handleUploadFiles(e.dataTransfer.files);
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          aria-label="选择要上传到助理电脑的文件"
          onChange={e => void handleUploadFiles(e.target.files)}
        />
        <span className="ds-exchange-drop-text">
          {uploading ? "正在上传文件…" : "把文件拖到这里，或点击按钮上传到助理电脑"}
        </span>
        <button
          type="button"
          className="btn btn-sm btn-soft"
          disabled={uploading || !pushFile}
          onClick={() => fileInputRef.current?.click()}
        >
          {uploading ? "上传中…" : "选择文件上传"}
        </button>
      </div>

      {feedback && (
        <div className={`notice-box${feedback.tone === "warn" ? " warn" : " ok"}`} role="status">
          {feedback.text}
        </div>
      )}

      {listing && listing.files.length === 0 ? (
        <div className="notice-box" style={{ textAlign: "center" }}>
          互传区目前是空的。需要给助理电脑传资料，或从里面取回做好的文件，都会显示在这里。
        </div>
      ) : listing ? (
        <div className="ds-exchange-list" data-desktop-exchange-list="true">
          {listing.files.map(file => {
            const isConfirming = confirmRemove === file.name;
            const isBusy = pullingName === file.name || removingName === file.name;
            return (
              <div key={file.name} className="ds-exchange-item" data-exchange-file={file.name}>
                <div className="ds-exchange-meta">
                  <div className="ds-exchange-name-row">
                    <strong className="ds-exchange-name" title={file.name}>{file.name}</strong>
                    <span className={`tag ${file.location === "desktop" ? "tag-ok" : "tag-accent"}`}>
                      {file.location === "desktop" ? "电脑内" : "待同步"}
                    </span>
                  </div>
                  <span className="field-help tabular">
                    {formatFileSize(file.sizeBytes)}
                    {file.updatedAt ? ` · ${formatTimeShort(file.updatedAt)}` : ""}
                  </span>
                </div>
                <div className="admin-item-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-soft"
                    disabled={isBusy}
                    onClick={() => void handlePull(file)}
                  >
                    {pullingName === file.name ? "读取中…" : "查看 / 下载"}
                  </button>
                  {isConfirming ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={removingName === file.name}
                        onClick={() => void handleRemove(file.name)}
                      >
                        {removingName === file.name ? "删除中…" : "确认删除"}
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => setConfirmRemove(null)}>
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-ghost"
                      disabled={isBusy}
                      onClick={() => setConfirmRemove(file.name)}
                    >
                      删除
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {preview && (
        <div className="ds-exchange-preview" data-exchange-preview={preview.name}>
          <div className="ds-exchange-preview-head">
            <div>
              <strong>{preview.name}</strong>
              <span className="field-help" style={{ marginLeft: 8 }}>
                {formatFileSize(preview.sizeBytes)} · {preview.mediaType}
              </span>
            </div>
            <div className="admin-item-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void handleSavePreview()}
              >
                保存到本地
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPreview(null)}>
                收起
              </button>
            </div>
          </div>

          {safePreviewImg ? (
            <div className="ds-exchange-img-wrap">
              <img src={safePreviewImg} alt={preview.name} className="ds-exchange-img" />
            </div>
          ) : preview.isText && preview.content !== null ? (
            <>
              <pre className="ds-exchange-pre scroller">{preview.content}</pre>
              {preview.truncated && (
                <div className="field-help">文件内容较长，预览已截断；点「保存到本地」可获取完整文件。</div>
              )}
            </>
          ) : (
            <div className="notice-box">
              该文件为非文本格式，暂不直接预览正文；点上方「保存到本地」即可下载查看。
            </div>
          )}
        </div>
      )}
    </section>
  );
}

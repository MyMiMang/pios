import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import {
  ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_FILE_BYTES, classifyAttachmentMediaType, formatAttachmentBytes,
  type ImportBatchNormalizeReply, type ImportedFileRef, type ImportedFileSummary,
} from "@pios/contracts";
import { normalizeClipboardFile } from "../api/chat-format.ts";
import { formatFileSize, toImportedFileRef } from "../api/tools-admin-format.ts";
import {
  revokePendingImageUrls, safeRevokeObjectUrl, type PendingChatImage,
} from "../state/optimistic-chat.ts";

export const COMPOSER_PREVIEW_LIMIT = 8;
export { revokePendingImageUrls, type PendingChatImage };

function safeCreateObjectUrl(file: File): string {
  try {
    return typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
      ? URL.createObjectURL(file)
      : "";
  } catch {
    return "";
  }
}

export function validateChatAttachmentFile(file: File): string | null {
  if (file.size === 0) {
    const label = file.name?.trim() || "未命名文件";
    return `文件「${label}」是空的，请换一个再试。`;
  }
  return null;
}

export function countAttachmentsByCategory(
  importRefs: readonly ImportedFileRef[],
  extraFileCount = 0,
): { readonly imageCount: number; readonly videoCount: number; readonly fileCount: number } {
  let imageCount = 0;
  let videoCount = 0;
  let fileCount = extraFileCount;
  for (const ref of importRefs) {
    const kind = classifyAttachmentMediaType(ref.mediaType, ref.name);
    if (kind === "image") imageCount += 1;
    else if (kind === "video") videoCount += 1;
    else fileCount += 1;
  }
  return { imageCount, videoCount, fileCount };
}

export async function prepareOutgoingAttachments(
  importRefs: readonly ImportedFileRef[],
  normalizeImportBatch?: (items: readonly ImportedFileRef[]) => Promise<ImportBatchNormalizeReply | null>,
  onNotify?: (msg: string) => void,
): Promise<
  | { readonly ok: true; readonly items: readonly ImportedFileRef[] }
  | { readonly ok: false; readonly message: string }
> {
  if (importRefs.length <= ATTACHMENT_MAX_COUNT) {
    return { ok: true, items: importRefs };
  }
  const totalBytes = importRefs.reduce((sum, item) => sum + item.sizeBytes, 0);
  const fallbackMsg = `当前待发 ${importRefs.length} 个附件（共 ${formatAttachmentBytes(totalBytes)}），超过每条 ${ATTACHMENT_MAX_COUNT} 个上限，且暂时未能自动打包整理。已为您保留全部附件和文字，请先移除部分或分几条发送。`;
  if (!normalizeImportBatch) {
    onNotify?.(fallbackMsg);
    return { ok: false, message: fallbackMsg };
  }
  try {
    const res = await normalizeImportBatch(importRefs);
    if (
      res?.ok
      && res.items.length > 0
      && res.items.length <= ATTACHMENT_MAX_COUNT
      && res.items.every(item => item.sizeBytes <= ATTACHMENT_MAX_FILE_BYTES)
    ) {
      return { ok: true, items: res.items };
    }
    const message = res && !res.ok && res.message ? res.message : fallbackMsg;
    onNotify?.(message);
    return { ok: false, message };
  } catch {
    onNotify?.(fallbackMsg);
    return { ok: false, message: fallbackMsg };
  }
}

export function useChatImageUpload(deps: {
  readonly onImportLocalFile: (file: File) => Promise<ImportedFileSummary | null>;
  readonly onRemoveImport?: (id: string, name?: string) => Promise<boolean>;
  readonly onAttachDocuments?: (items: readonly ImportedFileSummary[]) => void;
  readonly onNotify: (msg: string) => void;
}) {
  const [images, setImages] = useState<readonly PendingChatImage[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ readonly done: number; readonly total: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const imagesRef = useRef<readonly PendingChatImage[]>(images);
  imagesRef.current = images;
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const mountedRef = useRef(true);
  const uploadQueueRef = useRef<Promise<void>>(Promise.resolve());
  const activeBatchesRef = useRef(0);
  const batchTotalRef = useRef(0);
  const batchDoneRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const img of imagesRef.current) safeRevokeObjectUrl(img.previewUrl);
    };
  }, []);

  const appendVisualItems = useCallback((added: readonly PendingChatImage[]) => {
    if (added.length === 0) return;
    if (!mountedRef.current) {
      for (const next of added) safeRevokeObjectUrl(next.previewUrl);
      return;
    }
    setImages(prev => {
      const byId = new Map(prev.map(item => [item.id, item]));
      for (const next of added) {
        const existing = byId.get(next.id);
        if (existing && existing.previewUrl !== next.previewUrl) {
          safeRevokeObjectUrl(existing.previewUrl);
        }
        byId.set(next.id, next);
      }
      return Array.from(byId.values());
    });
  }, []);

  const enqueueUploadBatch = useCallback(<T,>(fileCount: number, run: (advance: () => void) => Promise<T>): Promise<T> => {
    activeBatchesRef.current += 1;
    batchTotalRef.current += fileCount;
    if (mountedRef.current) {
      setUploading(true);
      setUploadProgress({ done: batchDoneRef.current, total: batchTotalRef.current });
    }
    const advance = () => {
      batchDoneRef.current += 1;
      if (mountedRef.current) {
        setUploadProgress({ done: batchDoneRef.current, total: batchTotalRef.current });
      }
    };
    const job = uploadQueueRef.current.catch(() => {}).then(async () => {
      try {
        return await run(advance);
      } finally {
        activeBatchesRef.current = Math.max(0, activeBatchesRef.current - 1);
        if (activeBatchesRef.current === 0) {
          batchTotalRef.current = 0;
          batchDoneRef.current = 0;
          if (mountedRef.current) {
            setUploading(false);
            setUploadProgress(null);
          }
        }
      }
    });
    uploadQueueRef.current = job.then(() => undefined, () => undefined);
    return job;
  }, []);

  const addFiles = useCallback(async (rawFiles: readonly File[]): Promise<number> => {
    if (rawFiles.length === 0) return 0;
    return enqueueUploadBatch(rawFiles.length, async advance => {
      const added: PendingChatImage[] = [];
      for (const file of rawFiles) {
        advance();
        const err = validateChatAttachmentFile(file);
        if (err) {
          depsRef.current.onNotify(err);
          continue;
        }
        const saved = await depsRef.current.onImportLocalFile(file);
        if (!saved) continue;
        const kind = classifyAttachmentMediaType(saved.mediaType, saved.name);
        const category: "image" | "video" = kind === "video" ? "video" : "image";
        const previewUrl = category === "image" && mountedRef.current ? safeCreateObjectUrl(file) : "";
        added.push({ id: saved.id, name: saved.name, previewUrl, category, ref: toImportedFileRef(saved) });
      }
      appendVisualItems(added);
      return added.length;
    });
  }, [appendVisualItems, enqueueUploadBatch]);

  const ingestMixedFiles = useCallback(async (rawFiles: readonly File[]) => {
    if (rawFiles.length === 0) return;
    await enqueueUploadBatch(rawFiles.length, async advance => {
      const addedVisual: PendingChatImage[] = [];
      const savedDocs: ImportedFileSummary[] = [];
      let imgAdded = 0;
      let vidAdded = 0;
      for (const file of rawFiles) {
        advance();
        const err = validateChatAttachmentFile(file);
        if (err) {
          depsRef.current.onNotify(err);
          continue;
        }
        const saved = await depsRef.current.onImportLocalFile(file);
        if (!saved) continue;
        const kind = classifyAttachmentMediaType(saved.mediaType, saved.name);
        if (kind === "image" || kind === "video") {
          const previewUrl = kind === "image" && mountedRef.current ? safeCreateObjectUrl(file) : "";
          addedVisual.push({ id: saved.id, name: saved.name, previewUrl, category: kind, ref: toImportedFileRef(saved) });
          if (kind === "image") imgAdded += 1;
          else vidAdded += 1;
        } else {
          savedDocs.push(saved);
        }
      }
      appendVisualItems(addedVisual);
      if (mountedRef.current && savedDocs.length > 0) {
        depsRef.current.onAttachDocuments?.(savedDocs);
      }
      const totalAdded = imgAdded + vidAdded + savedDocs.length;
      if (mountedRef.current && totalAdded > 1) {
        const parts: string[] = [];
        if (imgAdded > 0) parts.push(`${imgAdded} 张图片`);
        if (vidAdded > 0) parts.push(`${vidAdded} 个视频`);
        if (savedDocs.length > 0) parts.push(`${savedDocs.length} 份文件`);
        depsRef.current.onNotify(`已加入待发：${parts.join("、")}`);
      }
    });
  }, [appendVisualItems, enqueueUploadBatch]);

  const detachImage = useCallback((id: string) => {
    const target = imagesRef.current.find(i => i.id === id);
    if (target) safeRevokeObjectUrl(target.previewUrl);
    setImages(prev => prev.filter(i => i.id !== id));
  }, []);

  const removeImage = useCallback((id: string) => {
    const target = imagesRef.current.find(i => i.id === id);
    if (target) {
      safeRevokeObjectUrl(target.previewUrl);
      void depsRef.current.onRemoveImport?.(target.id, target.name);
    }
    setImages(prev => prev.filter(i => i.id !== id));
  }, []);

  const clearImages = useCallback(() => {
    setImages(prev => {
      for (const img of prev) safeRevokeObjectUrl(img.previewUrl);
      return [];
    });
  }, []);

  const detachImagesForSend = useCallback((): readonly PendingChatImage[] => {
    const current = imagesRef.current;
    imagesRef.current = [];
    setImages([]);
    return current;
  }, []);

  const restoreImages = useCallback((items: readonly PendingChatImage[]) => {
    if (items.length === 0) return;
    appendVisualItems(items);
  }, [appendVisualItems]);

  const handlePaste = useCallback((e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files: File[] = [];
    const items = e.clipboardData?.items;
    if (items && items.length > 0) {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    }
    if (files.length === 0 && e.clipboardData?.files && e.clipboardData.files.length > 0) {
      files.push(...Array.from(e.clipboardData.files));
    }
    if (files.length > 0) {
      e.preventDefault();
      const now = Date.now();
      const normalized = files.map((f, idx) => normalizeClipboardFile(f, now, files.length > 1 ? idx + 1 : undefined));
      void ingestMixedFiles(normalized);
    }
  }, [ingestMixedFiles]);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    setDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
  }, []);

  const handleDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const list = e.dataTransfer?.files;
    if (!list || list.length === 0) return;
    void ingestMixedFiles(Array.from(list));
  }, [ingestMixedFiles]);

  return {
    images,
    uploading,
    uploadProgress,
    dragOver,
    addFiles,
    ingestMixedFiles,
    detachImage,
    removeImage,
    clearImages,
    detachImagesForSend,
    restoreImages,
    handlePaste,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  };
}

interface ChatImageBarProps {
  readonly images: readonly PendingChatImage[];
  readonly extraCount?: number | undefined;
  readonly uploading: boolean;
  readonly uploadProgress?: { readonly done: number; readonly total: number } | null | undefined;
  readonly modelSupportsImage: boolean;
  readonly defaultExpanded?: boolean | undefined;
  readonly onRemove: (id: string) => void;
  readonly onClearAll?: (() => void) | undefined;
}

export function ChatImageBar({
  images,
  extraCount = 0,
  uploading,
  uploadProgress = null,
  modelSupportsImage,
  defaultExpanded = false,
  onRemove,
  onClearAll,
}: ChatImageBarProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [brokenIds, setBrokenIds] = useState<ReadonlySet<string>>(() => new Set());

  const totalCount = images.length + extraCount;
  const isOverflow = totalCount > ATTACHMENT_MAX_COUNT;
  if (images.length === 0 && !uploading && !isOverflow) return null;

  const imageCount = images.filter(item => item.category === "image").length;
  const videoCount = images.length - imageCount;
  const canCollapse = images.length > COMPOSER_PREVIEW_LIMIT;
  const visibleItems = expanded || !canCollapse ? images : images.slice(0, COMPOSER_PREVIEW_LIMIT);
  const summaryParts: string[] = [];
  if (imageCount > 0) summaryParts.push(`${imageCount} 张图片`);
  if (videoCount > 0) summaryParts.push(`${videoCount} 个视频`);

  return (
    <div className="chat-image-bar" data-chat-image-bar="true">
      {images.length > 0 && (canCollapse || onClearAll) && (
        <div className="chat-image-bar-head">
          <span>待发媒体：{summaryParts.join("、")}</span>
          <div className="chat-image-bar-actions">
            {canCollapse && (
              <button
                type="button"
                className="att-inline-action"
                data-chat-pending-toggle="true"
                onClick={() => setExpanded(prev => !prev)}
              >
                {expanded ? "收起预览" : `展开全部 ${images.length} 个`}
              </button>
            )}
            {onClearAll && images.length > 1 && (
              <button
                type="button"
                className="att-inline-action"
                data-chat-pending-clear="true"
                onClick={onClearAll}
              >
                一键清空
              </button>
            )}
          </div>
        </div>
      )}

      {(visibleItems.length > 0 || uploading) && (
        <div className={`chat-image-chips${expanded ? " is-expanded" : ""}`}>
          {visibleItems.map(item => (
            <div
              key={item.id}
              className="chat-img-chip"
              data-chat-img-id={item.id}
              data-chat-media-kind={item.category}
            >
              {item.category === "video" ? (
                <span className="chat-video-badge" aria-hidden="true">视频</span>
              ) : item.previewUrl && !brokenIds.has(item.id) ? (
                <img
                  className="chat-img-thumb"
                  src={item.previewUrl}
                  alt={item.name}
                  loading="lazy"
                  decoding="async"
                  onError={() => {
                    setBrokenIds(prev => {
                      const next = new Set(prev);
                      next.add(item.id);
                      return next;
                    });
                  }}
                />
              ) : (
                <span className="chat-video-badge" aria-hidden="true">图片</span>
              )}
              <span className="chat-img-name" title={`${item.name} (${formatFileSize(item.ref.sizeBytes)})`}>
                {item.name}
              </span>
              <button
                type="button"
                className="chat-img-rm"
                aria-label={`移除附件 ${item.name}`}
                onClick={() => onRemove(item.id)}
              >
                ×
              </button>
            </div>
          ))}
          {uploading && (
            <span className="tag">
              {uploadProgress && uploadProgress.total > 1
                ? `正在处理附件（${uploadProgress.done}/${uploadProgress.total}）…`
                : "正在处理附件…"}
            </span>
          )}
        </div>
      )}

      {isOverflow && (
        <div className="chat-image-overflow-hint" data-chat-overflow-hint="true" role="status">
          当前已选 {totalCount} 个附件，超出每条 {ATTACHMENT_MAX_COUNT} 个上限，发送时会自动帮您打包整理。
        </div>
      )}

      {!modelSupportsImage && imageCount > 0 && (
        <div className="chat-image-hint" role="note">
          当前所选模型暂未标注支持看图；若回复看不到图片内容，可点左下角换一个支持图片的模型。
        </div>
      )}
    </div>
  );
}

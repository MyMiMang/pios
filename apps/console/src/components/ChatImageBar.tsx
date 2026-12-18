import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import type { ImportedFileRef, ImportedFileSummary } from "@pios/contracts";
import { toImportedFileRef } from "../api/tools-admin-format.ts";

export const MAX_CHAT_IMAGES = 4;
export const MAX_CHAT_IMAGE_BYTES = 4 * 1024 * 1024;
export const CHAT_IMAGE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export interface PendingChatImage {
  readonly id: string;
  readonly name: string;
  readonly previewUrl: string;
  readonly ref: ImportedFileRef;
}

export function validateChatImageFile(file: File): string | null {
  const mime = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  const lowerName = file.name.toLowerCase();
  const hasImgExt = /\.(?:png|jpe?g|webp|gif)$/.test(lowerName);
  if (!CHAT_IMAGE_MIMES.has(mime) && !hasImgExt) {
    return "仅支持 PNG、JPG、WebP 或 GIF 格式的图片。";
  }
  if (file.size === 0) return "这张图片为空，请换一张再试。";
  if (file.size > MAX_CHAT_IMAGE_BYTES) {
    return "单张图片不能超过 4 MB，请压缩后再发送。";
  }
  return null;
}

export function useChatImageUpload(deps: {
  readonly onImportLocalFile: (file: File) => Promise<ImportedFileSummary | null>;
  readonly onNotify: (msg: string) => void;
}) {
  const [images, setImages] = useState<readonly PendingChatImage[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const imagesRef = useRef<readonly PendingChatImage[]>(images);
  imagesRef.current = images;

  useEffect(() => () => {
    for (const img of imagesRef.current) URL.revokeObjectURL(img.previewUrl);
  }, []);

  const addFiles = useCallback(async (rawFiles: readonly File[]) => {
    if (rawFiles.length === 0) return;
    const slots = MAX_CHAT_IMAGES - imagesRef.current.length;
    if (slots <= 0) {
      deps.onNotify(`单轮对话最多附带 ${MAX_CHAT_IMAGES} 张图片。`);
      return;
    }
    const queue = rawFiles.slice(0, slots);
    if (rawFiles.length > slots) {
      deps.onNotify(`单轮最多 ${MAX_CHAT_IMAGES} 张图片，已先选取前 ${slots} 张。`);
    }
    setUploading(true);
    try {
      const added: PendingChatImage[] = [];
      for (const file of queue) {
        const err = validateChatImageFile(file);
        if (err) {
          deps.onNotify(err);
          continue;
        }
        const saved = await deps.onImportLocalFile(file);
        if (!saved) continue;
        const previewUrl = URL.createObjectURL(file);
        added.push({ id: saved.id, name: saved.name, previewUrl, ref: toImportedFileRef(saved) });
      }
      if (added.length > 0) {
        setImages(prev => [...prev, ...added].slice(0, MAX_CHAT_IMAGES));
      }
    } finally {
      setUploading(false);
    }
  }, [deps]);

  const removeImage = useCallback((id: string) => {
    setImages(prev => {
      const target = prev.find(i => i.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter(i => i.id !== id);
    });
  }, []);

  const clearImages = useCallback(() => {
    setImages(prev => {
      for (const img of prev) URL.revokeObjectURL(img.previewUrl);
      return [];
    });
  }, []);

  const handlePaste = useCallback((e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void addFiles(files);
    }
  }, [addFiles]);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer?.types.includes("Files")) {
      e.preventDefault();
      setDragOver(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
  }, []);

  const handleDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    setDragOver(false);
    const list = e.dataTransfer?.files;
    if (!list || list.length === 0) return;
    const imageFiles = Array.from(list).filter(
      f => f.type.startsWith("image/") || /\.(?:png|jpe?g|webp|gif)$/i.test(f.name),
    );
    if (imageFiles.length > 0) {
      e.preventDefault();
      void addFiles(imageFiles);
    }
  }, [addFiles]);

  return {
    images,
    uploading,
    dragOver,
    addFiles,
    removeImage,
    clearImages,
    handlePaste,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  };
}

interface ChatImageBarProps {
  readonly images: readonly PendingChatImage[];
  readonly uploading: boolean;
  readonly modelSupportsImage: boolean;
  readonly onRemove: (id: string) => void;
}

export function ChatImageBar({
  images,
  uploading,
  modelSupportsImage,
  onRemove,
}: ChatImageBarProps) {
  if (images.length === 0 && !uploading) return null;

  return (
    <div className="chat-image-bar" data-chat-image-bar="true">
      <div className="chat-image-chips">
        {images.map(img => (
          <div key={img.id} className="chat-img-chip" data-chat-img-id={img.id}>
            <img className="chat-img-thumb" src={img.previewUrl} alt={img.name} />
            <span className="chat-img-name">{img.name}</span>
            <button
              type="button"
              className="chat-img-rm"
              aria-label={`移除图片 ${img.name}`}
              onClick={() => onRemove(img.id)}
            >
              ×
            </button>
          </div>
        ))}
        {uploading && <span className="tag">正在上传图片…</span>}
      </div>
      {!modelSupportsImage && images.length > 0 && (
        <div className="chat-image-hint" role="note">
          当前所选模型暂未标注支持看图；若回复看不到图片内容，可点左下角换一个支持图片的模型。
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { ImportedFileRef } from "@pios/contracts";
import { loadImportedMediaObjectUrl } from "../api/attachment-media.ts";
import { formatFileSize } from "../api/tools-admin-format.ts";
import { useChatMedia } from "./ChatMediaContext.tsx";

export interface LightboxMediaItem {
  readonly ref: ImportedFileRef;
  readonly category: "image" | "video";
  readonly url?: string | null | undefined;
}

export interface ChatMediaLightboxProps {
  readonly items: readonly LightboxMediaItem[];
  readonly activeIndex: number;
  readonly onChangeIndex: (nextIndex: number) => void;
  readonly onClose: () => void;
}

export function stepLightboxIndex(current: number, delta: number, total: number): number {
  if (total <= 0) return 0;
  const safeCurrent = ((current % total) + total) % total;
  return (safeCurrent + delta + total) % total;
}

export function ChatMediaLightbox({
  items,
  activeIndex,
  onChangeIndex,
  onClose,
}: ChatMediaLightboxProps) {
  const { mediaTransport } = useChatMedia();
  const total = items.length;
  const safeIndex = total > 0 ? stepLightboxIndex(activeIndex, 0, total) : 0;
  const current = items[safeIndex] ?? null;

  const [loadedUrl, setLoadedUrl] = useState<string | null>(current?.url ?? null);
  const [loading, setLoading] = useState<boolean>(Boolean(current && !current.url && mediaTransport));
  const [failed, setFailed] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!current) return;
    if (current.url) {
      setLoadedUrl(current.url);
      setLoading(false);
      setFailed(false);
      return;
    }
    if (!mediaTransport) {
      setLoadedUrl(null);
      setLoading(false);
      setFailed(false);
      return;
    }
    let active = true;
    setLoadedUrl(null);
    setLoading(true);
    setFailed(false);
    void loadImportedMediaObjectUrl(current.ref, mediaTransport)
      .then(url => {
        if (!active) return;
        setLoadedUrl(url);
        setFailed(!url);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setLoadedUrl(null);
        setFailed(true);
        setLoading(false);
      });
    return () => { active = false; };
  }, [current?.ref.id, current?.ref.sha256, current?.url, mediaTransport, reloadTick]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft" && total > 1) {
        e.preventDefault();
        onChangeIndex(stepLightboxIndex(safeIndex, -1, total));
      } else if (e.key === "ArrowRight" && total > 1) {
        e.preventDefault();
        onChangeIndex(stepLightboxIndex(safeIndex, 1, total));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, onChangeIndex, safeIndex, total]);

  if (!current) return null;

  const allImages = items.every(item => item.category === "image");
  const counterLabel = `第 ${safeIndex + 1} / ${total} ${allImages ? "张" : "项"}`;
  const mediaUrl = current.url || loadedUrl;

  const dialog = (
    <div
      className="att-lightbox-backdrop"
      data-media-lightbox="true"
      data-lightbox-index={safeIndex}
      role="dialog"
      aria-modal="true"
      aria-label={`预览 ${current.ref.name}`}
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="att-lightbox-panel">
        <div className="att-lightbox-head">
          <div className="att-lightbox-meta">
            <strong className="att-lightbox-name" title={current.ref.name}>{current.ref.name}</strong>
            <span className="att-lightbox-sub tabular">
              {formatFileSize(current.ref.sizeBytes)} · {counterLabel}
            </span>
          </div>
          <button
            type="button"
            className="att-lightbox-close"
            data-lightbox-close="true"
            aria-label="关闭预览"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="att-lightbox-stage">
          {total > 1 && (
            <button
              type="button"
              className="att-lightbox-nav is-prev"
              data-lightbox-prev="true"
              aria-label="上一张"
              onClick={() => onChangeIndex(stepLightboxIndex(safeIndex, -1, total))}
            >
              ‹
            </button>
          )}

          {failed ? (
            <div className="att-lightbox-empty" data-lightbox-error="true">
              <p>「{current.ref.name}」暂时打不开，可以点击下方重试。</p>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setReloadTick(n => n + 1)}
              >
                重新加载
              </button>
            </div>
          ) : loading ? (
            <div className="att-lightbox-empty">正在读取清晰原图…</div>
          ) : current.category === "video" ? (
            <video
              key={current.ref.id}
              className="att-lightbox-video"
              src={mediaUrl ?? undefined}
              controls
              autoPlay
              playsInline
              onError={() => setFailed(true)}
            />
          ) : mediaUrl ? (
            <img
              key={current.ref.id}
              className="att-lightbox-img"
              src={mediaUrl}
              alt={current.ref.name}
              onError={() => setFailed(true)}
            />
          ) : (
            <div className="att-lightbox-empty">暂未加载到预览内容</div>
          )}

          {total > 1 && (
            <button
              type="button"
              className="att-lightbox-nav is-next"
              data-lightbox-next="true"
              aria-label="下一张"
              onClick={() => onChangeIndex(stepLightboxIndex(safeIndex, 1, total))}
            >
              ›
            </button>
          )}
        </div>
      </div>
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(dialog, document.body);
  }
  return dialog;
}

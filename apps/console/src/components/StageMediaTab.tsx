import { lazy, Suspense, useEffect, useState } from "react";
import type { ImportedFileRef } from "@pios/contracts";
import { loadImportedMediaObjectUrl } from "../api/attachment-media.ts";
import type { DynamicStageTab, StageMediaItem } from "../api/stage-tabs.ts";
import { formatFileSize } from "../api/tools-admin-format.ts";
import { useChatMedia, type ChatMediaTransport } from "./ChatMediaContext.tsx";
import type { LightboxMediaItem } from "./ChatMediaLightbox.tsx";
import { ImageIcon } from "./Icons.tsx";
import { StageEmptyState, StagePanel } from "./StagePanel.tsx";

const ChatMediaLightbox = lazy(() =>
  import("./ChatMediaLightbox.tsx").then(m => ({ default: m.ChatMediaLightbox })),
);

function useResolvedStageMediaUrl(
  refItem: ImportedFileRef | null,
  initialUrl: string | null | undefined,
  transport: ChatMediaTransport | null,
  reloadTick: number,
) {
  const [url, setUrl] = useState<string | null>(initialUrl ?? null);
  const [loading, setLoading] = useState<boolean>(Boolean(refItem && !initialUrl && transport));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!refItem) { setUrl(null); setLoading(false); setFailed(false); return; }
    if (initialUrl && reloadTick === 0) { setUrl(initialUrl); setLoading(false); setFailed(false); return; }
    if (!transport) { setUrl(initialUrl ?? null); setLoading(false); setFailed(false); return; }
    let active = true;
    setLoading(true);
    setFailed(false);
    void loadImportedMediaObjectUrl(refItem, transport)
      .then(next => { if (active) { setUrl(next); setFailed(!next); setLoading(false); } })
      .catch(() => { if (active) { setUrl(null); setFailed(true); setLoading(false); } });
    return () => { active = false; };
  }, [refItem?.id, refItem?.sha256, initialUrl, transport, reloadTick]);

  return { url: url ?? initialUrl ?? null, loading, failed, markFailed: () => setFailed(true) };
}

function StageGalleryThumb({
  item, active, transport, onSelect,
}: {
  readonly item: StageMediaItem;
  readonly active: boolean;
  readonly transport: ChatMediaTransport | null;
  readonly onSelect: () => void;
}) {
  const { url } = useResolvedStageMediaUrl(item.ref, item.url, transport, 0);
  return (
    <button
      type="button"
      className={`orca-stage-thumb${active ? " is-active" : ""}`}
      data-stage-gallery-thumb={item.ref.id}
      aria-label={`切换到图片 ${item.ref.name}`}
      aria-current={active ? "true" : undefined}
      title={item.ref.name}
      onClick={onSelect}
    >
      {url
        ? <img src={url} alt={item.ref.name} loading="lazy" decoding="async" />
        : <span className="orca-stage-thumb-fallback">{item.ref.name}</span>}
    </button>
  );
}

export interface StageMediaTabProps {
  readonly tab: Extract<DynamicStageTab, { readonly kind: "video" | "gallery" }>;
  readonly onSelectGalleryIndex?: ((nextIndex: number) => void) | undefined;
}

export function StageMediaTab({ tab, onSelectGalleryIndex }: StageMediaTabProps) {
  const { mediaTransport } = useChatMedia();
  const [reloadTick, setReloadTick] = useState(0);
  const [actualSize, setActualSize] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);

  const isGallery = tab.kind === "gallery";
  const total = isGallery ? tab.items.length : 1;
  const safeIndex = isGallery && total > 0 ? ((tab.activeIndex % total) + total) % total : 0;
  const activeGalleryItem = isGallery ? (tab.items[safeIndex] ?? null) : null;
  const activeRef = isGallery ? (activeGalleryItem?.ref ?? null) : tab.ref;
  const activeInitialUrl = isGallery ? activeGalleryItem?.url : tab.url;
  const { url, loading, failed, markFailed } = useResolvedStageMediaUrl(
    activeRef, activeInitialUrl, mediaTransport, reloadTick,
  );

  useEffect(() => { setReloadTick(0); setActualSize(false); }, [tab.id, activeRef?.id]);

  if (tab.kind === "video") {
    const videoMeta = `视频 · ${formatFileSize(tab.ref.sizeBytes)}${loading && !url && !failed ? " · 读取中…" : ""}`;
    return (
      <StagePanel
        panelId="video"
        padding="flush"
        title={tab.ref.name}
        meta={videoMeta}
        ariaLabel={`视频播放 ${tab.ref.name}`}
        className="orca-stage-media"
        dataAttrs={{
          "data-stage-media-tab": "video",
          "data-stage-video-id": tab.ref.id,
        }}
        actions={(
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setReloadTick(n => n + 1)}>
            重新加载
          </button>
        )}
      >
        <div className="orca-stage-video-wrap">
          {failed ? (
            <StageEmptyState
              title="视频暂时无法播放"
              description="可以点击重新加载再试一次。"
              dataAttr="data-stage-video-error"
              role="status"
              action={(
                <button type="button" className="btn btn-sm btn-primary" onClick={() => setReloadTick(n => n + 1)}>
                  重新加载
                </button>
              )}
            />
          ) : (
            <video
              key={`${tab.ref.id}-${reloadTick}`}
              className="orca-stage-video"
              controls
              playsInline
              preload="metadata"
              src={url ?? undefined}
              aria-label={`右侧视频播放器 ${tab.ref.name}`}
              onError={markFailed}
            />
          )}
        </div>
      </StagePanel>
    );
  }

  const lightboxItems: readonly LightboxMediaItem[] = tab.items.map(item => ({
    ref: item.ref,
    category: "image",
    url: item.ref.id === activeRef?.id ? (url ?? item.url) : item.url,
  }));
  const stepImage = (delta: number) => {
    if (total > 1 && onSelectGalleryIndex) onSelectGalleryIndex((safeIndex + delta + total) % total);
  };
  const galleryMeta = [
    activeRef ? formatFileSize(activeRef.sizeBytes) : "",
    total > 1 ? `第 ${safeIndex + 1} / ${total} 张` : "",
  ].filter(Boolean).join(" · ") || undefined;

  return (
    <>
      <StagePanel
        panelId="gallery"
        padding="flush"
        title={activeRef?.name ?? "图片画板"}
        meta={galleryMeta}
        ariaLabel="图片画板"
        className="orca-stage-media"
        tabIndex={-1}
        onKeyDown={e => {
          if (total <= 1) return;
          if (e.key === "ArrowLeft") { e.preventDefault(); stepImage(-1); }
          else if (e.key === "ArrowRight") { e.preventDefault(); stepImage(1); }
        }}
        dataAttrs={{
          "data-stage-media-tab": "gallery",
          "data-stage-gallery-count": total,
          "data-stage-gallery-index": safeIndex,
        }}
        actions={(
          <div className="orca-stage-media-actions">
            {total > 1 && (
              <>
                <button type="button" className="btn btn-sm btn-ghost" data-stage-gallery-prev="true" aria-label="上一张图片" onClick={() => stepImage(-1)}>‹</button>
                <button type="button" className="btn btn-sm btn-ghost" data-stage-gallery-next="true" aria-label="下一张图片" onClick={() => stepImage(1)}>›</button>
              </>
            )}
            <button type="button" className="btn btn-sm btn-ghost" data-stage-gallery-zoom="true" aria-pressed={actualSize} onClick={() => setActualSize(v => !v)}>
              {actualSize ? "适应窗口" : "原始尺寸"}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" data-stage-gallery-fullscreen="true" onClick={() => setFullscreenOpen(true)}>
              全屏
            </button>
          </div>
        )}
        footer={total > 1 ? (
          <div className="orca-stage-thumbs" data-stage-gallery-thumbs="true" aria-label="图片切换缩略图">
            {tab.items.map((item, idx) => (
              <StageGalleryThumb
                key={`${item.ref.id}-${idx}`}
                item={item}
                active={idx === safeIndex}
                transport={mediaTransport}
                onSelect={() => onSelectGalleryIndex?.(idx)}
              />
            ))}
          </div>
        ) : undefined}
      >
        <div className={`orca-stage-canvas scroller${actualSize ? " is-actual" : ""}`}>
          {failed ? (
            <StageEmptyState
              icon={<ImageIcon />}
              title="图片暂时打不开"
              dataAttr="data-stage-gallery-error"
              action={(
                <button type="button" className="btn btn-sm btn-primary" onClick={() => setReloadTick(n => n + 1)}>
                  重新加载
                </button>
              )}
            />
          ) : loading && !url ? (
            <StageEmptyState icon={<ImageIcon />} title="正在读取清晰图片…" />
          ) : url ? (
            <img
              key={`${activeRef?.id ?? "img"}-${reloadTick}`}
              className={`orca-stage-img${actualSize ? " is-actual" : ""}`}
              src={url}
              alt={activeRef?.name ?? "预览图片"}
              onError={markFailed}
            />
          ) : (
            <StageEmptyState icon={<ImageIcon />} title="暂未加载到预览图片" />
          )}
        </div>
      </StagePanel>

      {fullscreenOpen && lightboxItems.length > 0 && (
        <Suspense fallback={null}>
          <ChatMediaLightbox
            items={lightboxItems}
            activeIndex={safeIndex}
            onChangeIndex={idx => onSelectGalleryIndex?.(idx)}
            onClose={() => setFullscreenOpen(false)}
          />
        </Suspense>
      )}
    </>
  );
}

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { classifyAttachmentMediaType, type ImportedFileRef } from "@pios/contracts";
import { loadImportedMediaObjectUrl } from "../api/attachment-media.ts";
import { formatFileSize } from "../api/tools-admin-format.ts";
import { useChatMedia, type ChatMediaTransport } from "./ChatMediaContext.tsx";
import type { LightboxMediaItem } from "./ChatMediaLightbox.tsx";

const ChatMediaLightbox = lazy(() =>
  import("./ChatMediaLightbox.tsx").then(m => ({ default: m.ChatMediaLightbox })),
);

export const INITIAL_VISIBLE_IMAGES = 9;

export interface PartitionedAttachments {
  readonly images: readonly ImportedFileRef[];
  readonly videos: readonly ImportedFileRef[];
  readonly files: readonly ImportedFileRef[];
}

export function partitionAttachments(items: readonly ImportedFileRef[]): PartitionedAttachments {
  const images: ImportedFileRef[] = [];
  const videos: ImportedFileRef[] = [];
  const files: ImportedFileRef[] = [];
  for (const item of items) {
    const kind = classifyAttachmentMediaType(item.mediaType, item.name);
    if (kind === "image") images.push(item);
    else if (kind === "video") videos.push(item);
    else files.push(item);
  }
  return { images, videos, files };
}

export function resolveVisibleImages(
  images: readonly ImportedFileRef[],
  expanded: boolean,
): { readonly visible: readonly ImportedFileRef[]; readonly hiddenCount: number } {
  if (expanded || images.length <= INITIAL_VISIBLE_IMAGES) {
    return { visible: images, hiddenCount: 0 };
  }
  return {
    visible: images.slice(0, INITIAL_VISIBLE_IMAGES),
    hiddenCount: images.length - INITIAL_VISIBLE_IMAGES,
  };
}

function useLazyMediaObjectUrl(
  refItem: ImportedFileRef,
  transport: ChatMediaTransport | null,
  containerRef: React.RefObject<HTMLElement | null>,
  reloadTick: number,
  initialFailed = false,
) {
  const [inView, setInView] = useState<boolean>(() => typeof IntersectionObserver === "undefined");
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(initialFailed);

  useEffect(() => {
    if (inView) return;
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "160px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [inView, containerRef]);

  useEffect(() => {
    if (!inView || !transport || initialFailed) return;
    let active = true;
    setLoading(true);
    setFailed(false);
    void loadImportedMediaObjectUrl(refItem, transport)
      .then(nextUrl => {
        if (!active) return;
        setUrl(nextUrl);
        setFailed(!nextUrl);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setUrl(null);
        setFailed(true);
        setLoading(false);
      });
    return () => { active = false; };
  }, [inView, transport, refItem.id, refItem.sha256, refItem.mediaType, refItem.sizeBytes, reloadTick, initialFailed]);

  return { url, loading, failed, markFailed: () => setFailed(true) };
}

interface AttachmentImageTileProps {
  readonly item: ImportedFileRef;
  readonly transport: ChatMediaTransport | null;
  readonly overflowBadge?: number | undefined;
  readonly onOpen: (loadedUrl: string | null) => void;
}

export function AttachmentImageTile({
  item,
  transport,
  overflowBadge,
  onOpen,
}: AttachmentImageTileProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const { url, loading, failed, markFailed } = useLazyMediaObjectUrl(item, transport, btnRef, reloadTick);

  return (
    <button
      ref={btnRef}
      type="button"
      className="att-img-tile"
      data-att-image={item.id}
      aria-label={`查看大图 ${item.name}`}
      title={item.name}
      onClick={() => {
        if (failed) setReloadTick(n => n + 1);
        else onOpen(url);
      }}
    >
      {url && !failed ? (
        <img
          className="att-img-thumb"
          src={url}
          alt={item.name}
          loading="lazy"
          decoding="async"
          onError={markFailed}
        />
      ) : (
        <span className="att-img-placeholder">
          {failed ? "点击重试" : loading ? "加载中…" : item.name}
        </span>
      )}
      {overflowBadge && overflowBadge > 0 ? (
        <span className="att-img-more-badge" aria-hidden="true">{`+${overflowBadge}`}</span>
      ) : null}
    </button>
  );
}

interface AttachmentVideoCardProps {
  readonly item: ImportedFileRef;
  readonly transport: ChatMediaTransport | null;
  readonly initialFailed?: boolean | undefined;
  readonly expandLabel?: string | undefined;
  readonly onExpand: (loadedUrl: string | null) => void;
}

export function AttachmentVideoCard({
  item,
  transport,
  initialFailed = false,
  expandLabel = "放大播放",
  onExpand,
}: AttachmentVideoCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const { url, loading, failed, markFailed } = useLazyMediaObjectUrl(
    item,
    transport,
    cardRef,
    reloadTick,
    initialFailed && !retrying,
  );
  const isFailed = (initialFailed && !retrying) || failed;

  return (
    <div ref={cardRef} className="att-video-card" data-att-video={item.id}>
      {isFailed ? (
        <div className="att-video-error" data-att-video-error="true" role="status">
          <div className="att-video-error-text">
            视频「{item.name}」暂时无法播放，请重试加载，或在右侧文件栏查看。
          </div>
          <button
            type="button"
            className="btn btn-sm btn-soft"
            data-att-video-retry="true"
            onClick={() => {
              setRetrying(true);
              setReloadTick(n => n + 1);
            }}
          >
            重新加载
          </button>
        </div>
      ) : (
        <video
          className="att-video-el"
          controls
          playsInline
          preload="metadata"
          src={url ?? undefined}
          aria-label={`视频预览 ${item.name}`}
          onError={markFailed}
        />
      )}
      <div className="att-video-bar">
        <span className="att-video-meta" title={item.name}>
          视频 · {item.name} · {formatFileSize(item.sizeBytes)}
          {loading && !url && !isFailed ? " · 读取中…" : ""}
        </span>
        {!isFailed && (
          <button
            type="button"
            className="att-inline-action"
            data-att-video-expand={item.id}
            onClick={() => onExpand(url)}
          >
            {expandLabel}
          </button>
        )}
      </div>
    </div>
  );
}

export interface ChatAttachmentGalleryProps {
  readonly importedFiles?: readonly ImportedFileRef[] | undefined;
  readonly importedFileNames?: readonly string[] | undefined;
  readonly defaultExpanded?: boolean | undefined;
  readonly onPreviewImport?: ((id: string) => void) | undefined;
}

export function ChatAttachmentGallery({
  importedFiles,
  importedFileNames,
  defaultExpanded = false,
  onPreviewImport,
}: ChatAttachmentGalleryProps) {
  const { mediaTransport, onPreviewImport: ctxPreviewImport, onOpenMediaInStage } = useChatMedia();
  const handlePreview = onPreviewImport ?? ctxPreviewImport;
  const [expandedImages, setExpandedImages] = useState(defaultExpanded);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [knownUrls, setKnownUrls] = useState<Readonly<Record<string, string>>>({});

  const partitioned = useMemo(
    () => partitionAttachments(importedFiles ?? []),
    [importedFiles],
  );

  const lightboxItems = useMemo<readonly LightboxMediaItem[]>(
    () => [
      ...partitioned.images.map(ref => ({ ref, category: "image" as const, url: knownUrls[ref.id] })),
      ...partitioned.videos.map(ref => ({ ref, category: "video" as const, url: knownUrls[ref.id] })),
    ],
    [partitioned.images, partitioned.videos, knownUrls],
  );

  const rememberUrl = useCallback((refId: string, loadedUrl: string | null) => {
    if (!loadedUrl) return;
    setKnownUrls(prev => (prev[refId] === loadedUrl ? prev : { ...prev, [refId]: loadedUrl }));
  }, []);

  const openImagePreview = useCallback((idx: number, img: ImportedFileRef, loadedUrl: string | null) => {
    rememberUrl(img.id, loadedUrl);
    if (onOpenMediaInStage) {
      const items = partitioned.images.map(ref => ({
        ref,
        url: ref.id === img.id ? (loadedUrl ?? knownUrls[ref.id]) : knownUrls[ref.id],
      }));
      onOpenMediaInStage({
        kind: "image",
        activeRef: img,
        items,
        groupKey: partitioned.images.map(item => item.id).slice(0, 6).join(","),
      });
      return;
    }
    setLightboxIndex(idx);
  }, [rememberUrl, onOpenMediaInStage, partitioned.images, knownUrls]);

  const openVideoPreview = useCallback((idx: number, vid: ImportedFileRef, loadedUrl: string | null) => {
    rememberUrl(vid.id, loadedUrl);
    if (onOpenMediaInStage) {
      onOpenMediaInStage({ kind: "video", ref: vid, url: loadedUrl ?? knownUrls[vid.id] });
      return;
    }
    setLightboxIndex(partitioned.images.length + idx);
  }, [rememberUrl, onOpenMediaInStage, knownUrls, partitioned.images.length]);

  if (!importedFiles || importedFiles.length === 0) {
    if (!importedFileNames || importedFileNames.length === 0) return null;
    return (
      <div className="msg-user-files" data-att-legacy-files="true">
        {importedFileNames.map((name, idx) => (
          <span key={`imp-${idx}-${name}`} className="tag tag-ok">附件：{name}</span>
        ))}
      </div>
    );
  }

  const { visible: visibleImages, hiddenCount } = resolveVisibleImages(partitioned.images, expandedImages);
  const gridVariant = visibleImages.length === 1
    ? "is-single"
    : (visibleImages.length === 2 || visibleImages.length === 4 ? "is-two" : "is-multi");

  return (
    <div className="att-gallery" data-att-gallery="true">
      {partitioned.images.length > 0 && (
        <div className="att-img-section">
          <div
            className={`att-img-grid ${gridVariant}`}
            data-att-img-grid="true"
            data-total-images={partitioned.images.length}
            data-visible-images={visibleImages.length}
          >
            {visibleImages.map((img, idx) => (
              <AttachmentImageTile
                key={`${img.id}-${idx}`}
                item={img}
                transport={mediaTransport}
                overflowBadge={hiddenCount > 0 && idx === visibleImages.length - 1 ? hiddenCount : undefined}
                onOpen={loadedUrl => openImagePreview(idx, img, loadedUrl)}
              />
            ))}
          </div>
          {partitioned.images.length > INITIAL_VISIBLE_IMAGES && (
            <button
              type="button"
              className="att-expand-btn"
              data-att-expand-images="true"
              onClick={() => setExpandedImages(prev => !prev)}
            >
              {expandedImages
                ? `收起图片（共 ${partitioned.images.length} 张）`
                : `展开全部 ${partitioned.images.length} 张图片`}
            </button>
          )}
        </div>
      )}

      {partitioned.videos.length > 0 && (
        <div className="att-video-list" data-att-video-list="true">
          {partitioned.videos.map((vid, idx) => (
            <AttachmentVideoCard
              key={`${vid.id}-${idx}`}
              item={vid}
              transport={mediaTransport}
              expandLabel={onOpenMediaInStage ? "右侧播放" : "放大播放"}
              onExpand={loadedUrl => openVideoPreview(idx, vid, loadedUrl)}
            />
          ))}
        </div>
      )}

      {partitioned.files.length > 0 && (
        <div className="att-file-list" data-att-file-list="true">
          {partitioned.files.map((file, idx) => (
            <button
              key={`${file.id}-${idx}`}
              type="button"
              className="att-file-chip"
              data-att-file={file.id}
              title={`查看文件 ${file.name}`}
              disabled={!handlePreview}
              onClick={() => handlePreview?.(file.id)}
            >
              <span className="att-file-chip-name">{file.name}</span>
              <span className="att-file-chip-size tabular">{formatFileSize(file.sizeBytes)}</span>
            </button>
          ))}
        </div>
      )}

      {lightboxIndex !== null && lightboxItems.length > 0 && (
        <Suspense fallback={null}>
          <ChatMediaLightbox
            items={lightboxItems}
            activeIndex={lightboxIndex}
            onChangeIndex={setLightboxIndex}
            onClose={() => setLightboxIndex(null)}
          />
        </Suspense>
      )}
    </div>
  );
}

import {
  ATTACHMENT_CHUNK_BYTES, ATTACHMENT_MAX_FILE_BYTES, ATTACHMENT_MAX_RAW_UPLOAD_BYTES,
  classifyAttachmentMediaType, formatAttachmentBytes,
} from "@pios/contracts";
import type { ImportedFileChunk, ImportedFileRef, ImportedFileSummary, TextPreview } from "@pios/contracts";
import { isConsoleApiError } from "./ipc-errors.ts";
import {
  base64ToBytes, bytesToBase64, formatOversizedAttachmentMessage, inferSafeMimeType, readLocalFileForImport, sanitizeImportFileName,
} from "./tools-admin-format.ts";
import type { ConsoleProjection, ConsoleTransport } from "./types.ts";

/** Transport streaming threshold (not a file size limit). */
const DIRECT_PUT_THRESHOLD_BYTES = 2 * 1024 * 1024;
const MAX_MEDIA_CACHE_ENTRIES = 64;
const MAX_MEDIA_LOAD_CONCURRENCY = 4;
const MAX_UPLOAD_TRANSIENT_RETRIES = 3;
type UploadTransport = Pick<ConsoleTransport, "putImport" | "beginImportUpload" | "pushImportUploadChunk" | "commitImportUpload">;
type MediaTransport = {
  readImportChunk?(id: string, offsetBytes?: number, maxBytes?: number): Promise<ImportedFileChunk | null>;
  readImport?(id: string): Promise<(ImportedFileSummary & TextPreview) | null>;
};

export interface UploadLocalFileOptions {
  readonly delayMs?: (ms: number) => Promise<void>;
}

const defaultUploadDelay = (ms: number): Promise<void> =>
  new Promise(resolve => { globalThis.setTimeout(resolve, ms); });

async function retryTransientUploadStep<T>(
  step: () => Promise<T>,
  delayMs: (ms: number) => Promise<void>,
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await step();
    } catch (err) {
      if (
        isConsoleApiError(err)
        && (err.code === "ipc_busy" || err.code === "ipc_restarting")
        && attempt < MAX_UPLOAD_TRANSIENT_RETRIES
      ) {
        attempt += 1;
        const wait = Math.min(Math.max(err.retryAfterMs ?? 300 * attempt, 150), 2500);
        await delayMs(wait);
        continue;
      }
      throw err;
    }
  }
}

export type LocalFileUploadResult =
  | { readonly ok: true; readonly item: ImportedFileSummary; readonly projection?: ConsoleProjection; readonly notice?: string }
  | { readonly ok: false; readonly message: string };

function replaceFileExt(name: string, ext: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)}.${ext}` : `${name}.${ext}`;
}

async function renderScaledCanvasBlob(
  bitmap: ImageBitmap, width: number, height: number, mime: string, quality: number,
): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    return canvas.convertToBlob({ type: mime, quality });
  }
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  return new Promise<Blob | null>(resolve => { canvas.toBlob(blob => resolve(blob), mime, quality); });
}

async function tryDownscaleOversizedImage(
  file: File, name: string, mediaType: string,
): Promise<{ readonly file: File; readonly name: string; readonly mediaType: string; readonly notice: string } | null> {
  if (classifyAttachmentMediaType(mediaType, name) !== "image" || file.size <= ATTACHMENT_MAX_FILE_BYTES) return null;
  if (typeof createImageBitmap !== "function" || (typeof OffscreenCanvas === "undefined" && typeof document === "undefined")) {
    return null;
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    for (const preset of [{ maxSide: 2560, quality: 0.84 }, { maxSide: 1920, quality: 0.72 }, { maxSide: 1440, quality: 0.58 }]) {
      const longest = Math.max(bitmap.width, bitmap.height, 1);
      const scale = longest > preset.maxSide ? preset.maxSide / longest : 1;
      const blob = await renderScaledCanvasBlob(
        bitmap, Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)), "image/jpeg", preset.quality,
      );
      if (blob?.type === "image/jpeg" && blob.size > 0 && blob.size <= ATTACHMENT_MAX_FILE_BYTES) {
        const nextName = replaceFileExt(name, "jpg");
        const nextFile = new File([blob], nextName, { type: "image/jpeg", lastModified: file.lastModified });
        const notice = `已自动将图片「${name}」从 ${formatAttachmentBytes(file.size)} 压缩至 ${formatAttachmentBytes(blob.size)}，现在可以正常发送和查看。`;
        return { file: nextFile, name: nextName, mediaType: "image/jpeg", notice };
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    bitmap?.close?.();
  }
}

export async function uploadLocalFile(
  file: File,
  transport: UploadTransport,
  opts?: UploadLocalFileOptions,
): Promise<LocalFileUploadResult> {
  const delayMs = opts?.delayMs ?? defaultUploadDelay;
  const name = sanitizeImportFileName(file.name);
  if (!name || name !== file.name.trim()) return { ok: false, message: "请给文件换个名字，不要以点开头或带路径符号。" };
  const tooLarge = (): LocalFileUploadResult => ({ ok: false, message: formatOversizedAttachmentMessage(name, file.size) });
  if (file.size > ATTACHMENT_MAX_RAW_UPLOAD_BYTES) return tooLarge();
  const oversized = file.size > ATTACHMENT_MAX_FILE_BYTES;
  const incomplete = oversized ? tooLarge() : { ok: false, message: "文件没能完整传过来，请重新选择文件再试。" } as const;
  try {
    const mime = inferSafeMimeType(name, file.type);
    const converted = oversized ? await tryDownscaleOversizedImage(file, name, mime) : null;
    const source = converted?.file ?? file;
    let item: ImportedFileSummary;
    let projection: ConsoleProjection | undefined;
    if (file.size <= DIRECT_PUT_THRESHOLD_BYTES && transport.putImport) {
      const prepared = await readLocalFileForImport(source);
      if (!prepared.ok) return { ok: false, message: prepared.error };
      const putImport = transport.putImport;
      ({ item, projection } = await retryTransientUploadStep(
        () => putImport({ ...prepared.input, autoTransform: true }),
        delayMs,
      ));
    } else if (transport.beginImportUpload && transport.pushImportUploadChunk && transport.commitImportUpload) {
      const beginImportUpload = transport.beginImportUpload;
      const pushImportUploadChunk = transport.pushImportUploadChunk;
      const commitImportUpload = transport.commitImportUpload;
      const begin = await retryTransientUploadStep(
        () => beginImportUpload({
          name: converted?.name ?? name, mediaType: converted?.mediaType ?? mime, totalBytes: source.size,
        }),
        delayMs,
      );
      if (!begin.ok) return incomplete;
      const step = Math.min(begin.chunkBytes, ATTACHMENT_CHUNK_BYTES);
      if (!Number.isSafeInteger(step) || step < 1) return incomplete;
      for (let offset = 0; offset < source.size; offset += step) {
        const end = Math.min(offset + step, source.size);
        const bytes = new Uint8Array(await source.slice(offset, end).arrayBuffer());
        if (bytes.length !== end - offset) return incomplete;
        const dataBase64 = bytesToBase64(bytes);
        const ack = await retryTransientUploadStep(
          () => pushImportUploadChunk({ uploadId: begin.uploadId, offsetBytes: offset, dataBase64 }),
          delayMs,
        );
        if (ack.uploadId !== begin.uploadId || ack.receivedBytes !== end) return incomplete;
      }
      const committed = await retryTransientUploadStep(
        () => commitImportUpload({ uploadId: begin.uploadId, autoTransform: true }),
        delayMs,
      );
      if (!committed.reply.ok) return incomplete;
      item = committed.reply.file;
      projection = committed.projection;
    } else {
      return oversized ? tooLarge() : { ok: false, message: "当前版本暂时传不了这个文件，请更新应用后重试。" };
    }
    if (item.sizeBytes > ATTACHMENT_MAX_FILE_BYTES) return tooLarge();
    const from = formatAttachmentBytes(file.size);
    const to = formatAttachmentBytes(item.sizeBytes);
    let notice: string | undefined;
    if (oversized || item.transform?.transformed) {
      notice = converted?.notice ?? item.transform?.notice;
      if (!notice?.includes(from) || !notice.includes(to) || /[a-z]{2}/i.test(notice.replaceAll(item.name, "").replaceAll(name, ""))) {
        notice = `已把「${name}」从 ${from} 压缩到 ${to}，可以发送了。`;
      }
    }
    return { ok: true, item, ...(projection ? { projection } : {}), ...(notice ? { notice } : {}) };
  } catch (err) {
    if (
      isConsoleApiError(err)
      && (!oversized || err.code === "conflict" || err.code === "ipc_busy" || err.code === "ipc_restarting" || err.code === "ipc_timeout")
    ) {
      return { ok: false, message: err.userMessage };
    }
    if (oversized) return {
      ok: false, message: `「${name}」有 ${formatAttachmentBytes(file.size)}，单个文件上限是 ${formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES)}。` +
        "传送时出了问题，没能完成转换。请稍后重新选择，或先在本机压缩后再发送。",
    };
    return incomplete;
  }
}

interface CachedMediaEntry { readonly url: string; readonly revokeOnEvict: boolean }

const mediaCache = new Map<string, CachedMediaEntry>();
const mediaInflight = new Map<string, Promise<string | null>>();
const transportIds = new WeakMap<MediaTransport, number>();
let nextTransportId = 0;
let cacheGeneration = 0;
let activeMediaLoads = 0;
const mediaWaitQueue: (() => void)[] = [];

function safeRevokeObjectUrl(url: string): void {
  try { URL.revokeObjectURL(url); } catch { /* Ignore in non-browser or already-revoked envs. */ }
}

function putMediaCache(key: string, entry: CachedMediaEntry): void {
  const existing = mediaCache.get(key);
  if (existing) {
    mediaCache.delete(key);
    if (existing.revokeOnEvict && existing.url !== entry.url) safeRevokeObjectUrl(existing.url);
  }
  mediaCache.set(key, entry);
  while (mediaCache.size > MAX_MEDIA_CACHE_ENTRIES) {
    const oldest = mediaCache.entries().next().value;
    if (!oldest) break;
    mediaCache.delete(oldest[0]);
    if (oldest[1].revokeOnEvict) safeRevokeObjectUrl(oldest[1].url);
  }
}

async function withMediaLoadSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeMediaLoads >= MAX_MEDIA_LOAD_CONCURRENCY) {
    await new Promise<void>(resolve => { mediaWaitQueue.push(resolve); });
  } else activeMediaLoads += 1;
  try { return await task(); }
  finally {
    const next = mediaWaitQueue.shift();
    if (next) next();
    else activeMediaLoads -= 1;
  }
}

export function clearImportedMediaCache(): void {
  cacheGeneration += 1;
  for (const entry of mediaCache.values()) {
    if (entry.revokeOnEvict) safeRevokeObjectUrl(entry.url);
  }
  mediaCache.clear();
  mediaInflight.clear();
}

export function getImportedMediaCacheSize(): number {
  return mediaCache.size;
}

export async function loadImportedMediaObjectUrl(
  ref: ImportedFileRef,
  transport: MediaTransport | null | undefined,
): Promise<string | null> {
  if (!transport || ref.sizeBytes <= 0 || ref.sizeBytes > ATTACHMENT_MAX_FILE_BYTES) return null;
  if (classifyAttachmentMediaType(ref.mediaType, ref.name) === "file") return null;
  if (!transportIds.has(transport)) transportIds.set(transport, ++nextTransportId);
  const key = `${transportIds.get(transport)}:${ref.id}:${ref.sha256}:${ref.mediaType}`;
  const cached = mediaCache.get(key);
  if (cached) {
    mediaCache.delete(key);
    mediaCache.set(key, cached);
    return cached.url;
  }
  const pending = mediaInflight.get(key);
  if (pending) return pending;

  const gen = cacheGeneration;
  const job = withMediaLoadSlot(async (): Promise<string | null> => {
    try {
      if (gen !== cacheGeneration) return null;
      const previewImage = async (): Promise<string | null> => {
        const preview = await transport.readImport?.(ref.id);
        if (gen !== cacheGeneration || preview?.id !== ref.id || !preview.imageDataUrl?.startsWith("data:image/")) return null;
        putMediaCache(key, { url: preview.imageDataUrl, revokeOnEvict: false });
        return preview.imageDataUrl;
      };
      if (!transport.readImportChunk) return await previewImage();
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let offset = 0;
      while (offset < ref.sizeBytes) {
        const chunk = await transport.readImportChunk(ref.id, offset, ATTACHMENT_CHUNK_BYTES);
        if (!chunk && offset === 0 && gen === cacheGeneration) return await previewImage();
        if (!chunk || gen !== cacheGeneration || chunk.id !== ref.id || chunk.offsetBytes !== offset || chunk.sizeBytes !== ref.sizeBytes ||
            chunk.nextOffsetBytes > ref.sizeBytes || chunk.done !== (chunk.nextOffsetBytes === ref.sizeBytes)) return null;
        const bytes = base64ToBytes(chunk.dataBase64);
        if (!bytes.length || bytes.length > ATTACHMENT_CHUNK_BYTES || offset + bytes.length !== chunk.nextOffsetBytes) return null;
        parts.push(bytes);
        offset = chunk.nextOffsetBytes;
      }
      const url = URL.createObjectURL(new Blob(parts, { type: inferSafeMimeType(ref.name, ref.mediaType) }));
      putMediaCache(key, { url, revokeOnEvict: true });
      return url;
    } catch { return null; }
  }).finally(() => {
    if (mediaInflight.get(key) === job) mediaInflight.delete(key);
  });

  mediaInflight.set(key, job);
  return job;
}

import {
  ATTACHMENT_CHUNK_BYTES, ATTACHMENT_MAX_FILE_BYTES, ATTACHMENT_MAX_RAW_UPLOAD_BYTES,
  classifyAttachmentMediaType, formatAttachmentBytes,
} from "@pios/contracts";
import type { ImportedFileRef, ImportedFileSummary } from "@pios/contracts";
import { isConsoleApiError } from "./ipc-errors.ts";
import {
  base64ToBytes, bytesToBase64, inferSafeMimeType, readLocalFileForImport, sanitizeImportFileName,
} from "./tools-admin-format.ts";
import type { ConsoleProjection, ConsoleTransport } from "./types.ts";

/** Transport streaming threshold (not a file size limit). */
const DIRECT_PUT_THRESHOLD_BYTES = 2 * 1024 * 1024;
const MAX_MEDIA_CACHE_ENTRIES = 64;
const MAX_MEDIA_LOAD_CONCURRENCY = 4;
const INTERNAL_CODE_RE = /\b(?:file_too_large|batch_too_large|bad_request|transport_error|ERR_[A-Z0-9_]+)\b/;

export type LocalFileUploadResult =
  | { readonly ok: true; readonly item: ImportedFileSummary; readonly projection?: ConsoleProjection; readonly notice?: string }
  | { readonly ok: false; readonly message: string };

export function formatOversizedAttachmentMessage(name: string, sizeBytes: number): string {
  const current = formatAttachmentBytes(sizeBytes);
  const limit = formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES);
  if (sizeBytes > ATTACHMENT_MAX_RAW_UPLOAD_BYTES) {
    const maxRaw = formatAttachmentBytes(ATTACHMENT_MAX_RAW_UPLOAD_BYTES);
    return `文件「${name}」当前为 ${current}，超过单个文件上限（${limit}）及系统自动压缩可受理上限（${maxRaw}），无法自动处理。请先在本机压缩、裁剪或拆分成多个不超过 ${limit} 的文件后再发送。`;
  }
  return `文件「${name}」当前为 ${current}，超过单个文件上限（${limit}），系统无法自动压缩到上限以内。请先在本机压缩、裁剪或拆分后再发送。`;
}

function resolvePlainFailureMessage(rawMessage: string | undefined, name: string, originalBytes: number): string {
  const clean = rawMessage?.trim() ?? "";
  if (clean && /[\u4e00-\u9fff]/.test(clean) && !INTERNAL_CODE_RE.test(clean)) return clean;
  return formatOversizedAttachmentMessage(name, originalBytes);
}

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
    ctx.drawImage(bitmap, 0, 0, width, height);
    return canvas.convertToBlob({ type: mime, quality });
  }
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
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
      if (blob && blob.size > 0 && blob.size <= ATTACHMENT_MAX_FILE_BYTES) {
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
    bitmap?.close();
  }
}

async function uploadViaDirectPut(
  file: File, name: string, mediaType: string, transport: ConsoleTransport, clientNotice?: string,
): Promise<LocalFileUploadResult> {
  if (!transport.putImport) return { ok: false, message: "当前环境暂不支持上传文件，请刷新或回到桌面应用重试。" };
  const prepared = await readLocalFileForImport(file);
  if (!prepared.ok) return { ok: false, message: prepared.error };
  const res = await transport.putImport({ ...prepared.input, name, mediaType, autoTransform: true });
  const notice = res.item.transform?.notice ?? clientNotice;
  return { ok: true, item: res.item, projection: res.projection, ...(notice ? { notice } : {}) };
}

export async function uploadLocalFile(file: File, transport: ConsoleTransport): Promise<LocalFileUploadResult> {
  const safeName = sanitizeImportFileName(file.name);
  if (!safeName) return { ok: false, message: "文件名不合规（不能以点开头或含特殊路径符号），请重命名后再发送。" };
  if (file.size > ATTACHMENT_MAX_RAW_UPLOAD_BYTES) {
    return { ok: false, message: formatOversizedAttachmentMessage(safeName, file.size) };
  }

  let workingFile = file;
  let workingName = safeName;
  let workingMediaType = inferSafeMimeType(safeName, file.type);
  let clientNotice: string | undefined;

  if (file.size > ATTACHMENT_MAX_FILE_BYTES) {
    const downscaled = await tryDownscaleOversizedImage(file, safeName, workingMediaType);
    if (downscaled) {
      workingFile = downscaled.file;
      workingName = downscaled.name;
      workingMediaType = downscaled.mediaType;
      clientNotice = downscaled.notice;
    }
  }

  try {
    if (workingFile.size <= DIRECT_PUT_THRESHOLD_BYTES && transport.putImport) {
      return await uploadViaDirectPut(workingFile, workingName, workingMediaType, transport, clientNotice);
    }
    if (transport.beginImportUpload && transport.pushImportUploadChunk && transport.commitImportUpload) {
      const begin = await transport.beginImportUpload({ name: workingName, mediaType: workingMediaType, totalBytes: workingFile.size });
      if (!begin.ok) return { ok: false, message: resolvePlainFailureMessage(begin.message, workingName, begin.originalBytes) };
      const step = Math.max(1, Math.min(begin.chunkBytes || ATTACHMENT_CHUNK_BYTES, ATTACHMENT_CHUNK_BYTES));
      for (let offset = 0; offset < workingFile.size; offset += step) {
        const chunkBytes = new Uint8Array(await workingFile.slice(offset, Math.min(offset + step, workingFile.size)).arrayBuffer());
        await transport.pushImportUploadChunk({ uploadId: begin.uploadId, offsetBytes: offset, dataBase64: bytesToBase64(chunkBytes) });
      }
      const committed = await transport.commitImportUpload({ uploadId: begin.uploadId, autoTransform: true });
      if (!committed.reply.ok) {
        return { ok: false, message: resolvePlainFailureMessage(committed.reply.message, workingName, committed.reply.originalBytes) };
      }
      const notice = committed.reply.file.transform?.notice ?? clientNotice;
      return {
        ok: true,
        item: committed.reply.file,
        ...(committed.projection ? { projection: committed.projection } : {}),
        ...(notice ? { notice } : {}),
      };
    }
    if (workingFile.size <= ATTACHMENT_MAX_FILE_BYTES && transport.putImport) {
      return await uploadViaDirectPut(workingFile, workingName, workingMediaType, transport, clientNotice);
    }
    if (workingFile.size > ATTACHMENT_MAX_FILE_BYTES) {
      return { ok: false, message: formatOversizedAttachmentMessage(workingName, workingFile.size) };
    }
    return { ok: false, message: "当前环境暂不支持上传文件，请刷新或回到桌面应用重试。" };
  } catch (err) {
    if (isConsoleApiError(err)) return { ok: false, message: err.userMessage };
    return { ok: false, message: "文件上传未能完成，请检查文件状态或稍后重试。" };
  }
}

interface CachedMediaEntry { readonly url: string; readonly revokeOnEvict: boolean }

const mediaCache = new Map<string, CachedMediaEntry>();
const mediaInflight = new Map<string, Promise<string | null>>();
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
  }
  activeMediaLoads += 1;
  try { return await task(); }
  finally {
    activeMediaLoads -= 1;
    mediaWaitQueue.shift()?.();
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
  ref: Pick<ImportedFileRef, "id" | "mediaType" | "sha256">,
  transport: ConsoleTransport | null | undefined,
): Promise<string | null> {
  if (!transport) return null;
  const key = `${ref.id}:${ref.sha256}`;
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
      if (transport.readImportChunk) {
        const parts: Uint8Array<ArrayBuffer>[] = [];
        let offset = 0;
        for (;;) {
          const chunk = await transport.readImportChunk(ref.id, offset, ATTACHMENT_CHUNK_BYTES);
          if (chunk.dataBase64) parts.push(base64ToBytes(chunk.dataBase64));
          if (chunk.done || chunk.nextOffsetBytes >= chunk.sizeBytes || chunk.nextOffsetBytes <= offset) break;
          offset = chunk.nextOffsetBytes;
        }
        const url = URL.createObjectURL(new Blob(parts, { type: ref.mediaType || "application/octet-stream" }));
        if (gen !== cacheGeneration) { safeRevokeObjectUrl(url); return null; }
        putMediaCache(key, { url, revokeOnEvict: true });
        return url;
      }
      if (transport.readImport) {
        const preview = await transport.readImport(ref.id);
        if (preview.imageDataUrl) {
          if (gen !== cacheGeneration) return null;
          putMediaCache(key, { url: preview.imageDataUrl, revokeOnEvict: false });
          return preview.imageDataUrl;
        }
      }
      return null;
    } catch { return null; }
  }).finally(() => {
    if (mediaInflight.get(key) === job) mediaInflight.delete(key);
  });

  mediaInflight.set(key, job);
  return job;
}

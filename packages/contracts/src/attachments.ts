import type { ImportedFileRef, ImportedFileSummary } from "./tools-admin.ts";

/** Shared chat limits; transport and staging limits are not per-message limits. */
export const ATTACHMENT_MAX_COUNT = 50;
export const ATTACHMENT_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const ATTACHMENT_CHUNK_BYTES = 4 * 1024 * 1024;
export const ATTACHMENT_LIBRARY_MAX_ITEMS = 2000;
export const ATTACHMENT_IMPORT_RPC_MAX_BYTES = Math.ceil(ATTACHMENT_MAX_FILE_BYTES / 3) * 4 + 65_536;
export const ATTACHMENT_UPLOAD_CHUNK_RPC_MAX_BYTES = Math.ceil(ATTACHMENT_CHUNK_BYTES / 3) * 4 + 65_536;
export const ATTACHMENT_MAX_RAW_UPLOAD_BYTES = 256 * 1024 * 1024;

export type AttachmentCategory = "image" | "video" | "file";
export function classifyAttachmentMediaType(mediaType: string, name = ""): AttachmentCategory {
  const type = mediaType.split(";", 1)[0]!.trim().toLowerCase();
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (!type || type === "application/octet-stream") {
    if (/\.(?:png|jpe?g|gif|webp|avif|heic|heif|bmp|tiff?|ico|svg)$/i.test(name)) return "image";
    if (/\.(?:mp4|m4v|mov|webm|mkv|avi|mpeg|mpg|wmv|flv|3gp|ogv)$/i.test(name)) return "video";
  }
  return "file";
}

export function formatAttachmentBytes(bytes: number): string {
  const mega = 1024 * 1024;
  if (bytes < 1024) return `${bytes} 字节`;
  const [value, unit] = bytes < mega ? [bytes / 1024, "千字节"] : [bytes / mega, "兆字节"];
  if (Number.isInteger(value)) return `${value} ${unit}`;
  return `约 ${Number(value.toFixed(2))} ${unit}（${bytes.toLocaleString("zh-CN")} 字节）`;
}

export type AttachmentTransformStrategy = "none" | "image_reencode" | "video_transcode" | "archive_compress" | "batch_bundle";
export type AttachmentTransformInfo = Readonly<{
  transformed: boolean; strategy: AttachmentTransformStrategy; originalName: string; originalBytes: number; finalBytes: number;
  originalCount?: number; finalCount?: number; notice: string;
}>;
export type AttachmentTransformFailure = Readonly<{
  ok: false; reason: "file_too_large" | "batch_too_large"; originalBytes: number; limitBytes: number;
  originalCount?: number; limitCount?: number; message: string;
}>;
export type ImportedFileChunk = Readonly<{
  id: string; offsetBytes: number; nextOffsetBytes: number; sizeBytes: number; dataBase64: string; done: boolean;
}>;
export type ImportUploadBeginReply = Readonly<{ ok: true; uploadId: string; chunkBytes: number }> | AttachmentTransformFailure;
export type ImportUploadChunkReply = Readonly<{ uploadId: string; receivedBytes: number }>;
export type ImportUploadCommitReply = Readonly<{ ok: true; file: ImportedFileSummary }> | AttachmentTransformFailure;
export type ImportBatchNormalizeReply = Readonly<{
  ok: true; items: readonly ImportedFileRef[]; transform?: AttachmentTransformInfo;
}> | AttachmentTransformFailure;
export type VideoFrameSample = Readonly<{ timestampMs: number; imageDataUrl: string }>;
export type VideoFramesResult = Readonly<{
  id: string; status: "ok" | "unsupported" | "failed"; frames: readonly VideoFrameSample[]; notice: string | null;
}>;

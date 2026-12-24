import { spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import {
  ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_FILE_BYTES, ATTACHMENT_MAX_RAW_UPLOAD_BYTES,
  classifyAttachmentMediaType, formatAttachmentBytes as size, type AttachmentTransformFailure,
  type AttachmentTransformInfo, type ImportBatchNormalizeReply, type ImportedFileRef,
} from "../../contracts/src/index.ts";

export type AttachmentBytes = Readonly<{ name: string; mediaType: string; bytes: Uint8Array }>;
type MediaAdapter = (input: AttachmentBytes, limitBytes: number) => AttachmentBytes | undefined;
export type AttachmentTransformAdapters = Readonly<{ image?: MediaAdapter; video?: MediaAdapter }>;
type Transformed = Readonly<{ ok: true; file: AttachmentBytes; transform: AttachmentTransformInfo }> | AttachmentTransformFailure;
const zipMime = "application/zip";
const zipEndBytes = 22;
const limit = ATTACHMENT_MAX_FILE_BYTES;

export function oversizedAttachment(name: string, originalBytes: number, limitBytes = limit): AttachmentTransformFailure {
  const staging = limitBytes === limit ? "" : `单个附件最终仍要压到 ${size(limit)} 以内。`;
  return { ok: false, reason: "file_too_large", originalBytes, limitBytes,
    message: `“${name}”有 ${size(originalBytes)}，${limitBytes === limit ? "单个附件上限是" : "这一步最多能处理"} ${size(limitBytes)}。${staging}请先在本机压缩，或拆成小文件分批发送。` };
}

/** Preserve entry names (including Unicode), never accept paths or reserved device names. */
function zipEntryName(name: string) {
  const normalized = name.normalize("NFKC");
  if (!name || name !== name.trim() || normalized.endsWith(".") || /[<>"|?*\\/:\p{Cc}\p{Cf}]/u.test(normalized) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(normalized) || Buffer.byteLength(name) > 255)
    throw new TypeError("Unsafe archive name");
  return Buffer.from(name);
}
function shortName(name: string, suffix: string) {
  const chars = Array.from(name);
  while (Buffer.byteLength(chars.join("") + suffix) > 255) chars.pop();
  return chars.join("") + suffix;
}

type ZipEntry = Readonly<{ name: Buffer; rawBytes: number; data: Uint8Array; method: number; checksum: number; length: number }>;
function zipEntry(input: AttachmentBytes): ZipEntry {
  const name = zipEntryName(input.name);
  const compressed = deflateRawSync(input.bytes);
  const stored = compressed.length >= input.bytes.length;
  const data = stored ? input.bytes : compressed;
  return { name, rawBytes: input.bytes.length, data, method: stored ? 0 : 8, checksum: crc32(input.bytes),
    length: 30 + 46 + 2 * name.length + data.length };
}
function archive(entries: readonly ZipEntry[]) {
  const result = Buffer.alloc(entries.reduce((n, item) => n + item.length, zipEndBytes));
  let local = 0, central = result.length - zipEndBytes - entries.reduce((n, item) => n + 46 + item.name.length, 0);
  const centralStart = central;
  for (const row of entries) {
    const header = (offset: number) => {
      result.writeUInt16LE(20, offset); // ZIP 2.0
      result.writeUInt16LE(0x800, offset + 2); // UTF-8 names
      result.writeUInt16LE(row.method, offset + 4);
      result.writeUInt16LE(0x21, offset + 8); // 1980-01-01
      result.writeUInt32LE(row.checksum, offset + 10);
      result.writeUInt32LE(row.data.length, offset + 14);
      result.writeUInt32LE(row.rawBytes, offset + 18);
      result.writeUInt16LE(row.name.length, offset + 22);
    };
    result.writeUInt32LE(0x04034b50, local);
    header(local + 4);
    row.name.copy(result, local + 30);
    result.set(row.data, local + 30 + row.name.length);
    result.writeUInt32LE(0x02014b50, central);
    result.writeUInt16LE(20, central + 4);
    header(central + 6);
    result.writeUInt32LE(local, central + 42);
    row.name.copy(result, central + 46);
    local += 30 + row.name.length + row.data.length;
    central += 46 + row.name.length;
  }
  result.writeUInt32LE(0x06054b50, central);
  result.writeUInt16LE(entries.length, central + 8);
  result.writeUInt16LE(entries.length, central + 10);
  result.writeUInt32LE(central - centralStart, central + 12);
  result.writeUInt32LE(centralStart, central + 16);
  return result;
}

export function transformOversizedAttachment(input: AttachmentBytes, adapters: AttachmentTransformAdapters = {}): Transformed {
  const originalBytes = input.bytes.length;
  const success = (file: AttachmentBytes, strategy: AttachmentTransformInfo["strategy"], verb: string): Transformed => ({
    ok: true, file, transform: { transformed: strategy !== "none", strategy, originalName: input.name, originalBytes,
      finalBytes: file.bytes.length, notice: verb ? `已${verb}“${input.name}”：从 ${size(originalBytes)} 变成 ${size(file.bytes.length)}。` : "" },
  });
  if (originalBytes <= limit) return success(input, "none", "");
  if (originalBytes > ATTACHMENT_MAX_RAW_UPLOAD_BYTES) return oversizedAttachment(input.name, originalBytes, ATTACHMENT_MAX_RAW_UPLOAD_BYTES);
  const category = classifyAttachmentMediaType(input.mediaType, input.name);
  if (category !== "file") {
    try {
      const file = adapters[category]?.(input, limit);
      if (file && file.bytes.length > 0 && file.bytes.length <= limit && classifyAttachmentMediaType(file.mediaType) === category)
        return success(file, category === "image" ? "image_reencode" : "video_transcode", category === "image" ? "缩小图片" : "压缩视频");
    } catch { /* A decoder or encoder failure never prevents lossless fallback. */ }
  }
  try {
    const item = zipEntry(input);
    if (item.length + zipEndBytes <= limit)
      return success({ name: shortName(input.name, ".zip"), mediaType: zipMime, bytes: archive([item]) }, "archive_compress", "打包压缩");
  } catch { /* Invalid entry names or uncompressible data must not escape as system errors. */ }
  return oversizedAttachment(input.name, originalBytes);
}

/** Use optional, fixed host binaries only where a network-denied sandbox is available. */
export function localAttachmentAdapters(privateRoot: () => string): AttachmentTransformAdapters {
  const ffmpegPaths = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/opt/local/bin/ffmpeg"];
  function regular(path: string) {
    try { const entry = lstatSync(path); return entry.isFile() || entry.isSymbolicLink(); } catch { return false; }
  }
  function convert(input: AttachmentBytes, video: boolean) {
    if (process.platform !== "darwin" || process.env.PIOS_OFFLINE === "1" || !regular("/usr/bin/sandbox-exec")) return;
    const ffmpeg = ffmpegPaths.find(regular);
    if (video && !ffmpeg) return;
    // Do not ask sips/FFmpeg to decode SVG, playlists, URLs or filenames supplied by callers.
    const bytes = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength);
    if (!video && !["89504e470d0a1a0a", "ffd8ff", "47494638", "49492a00", "4d4d002a", "424d"].some(m => bytes.subarray(0, m.length / 2).toString("hex") === m) &&
        bytes.toString("ascii", 8, 12) !== "WEBP" && !/^(?:heic|heix|mif1|avif)$/.test(bytes.toString("ascii", 8, 12))) return;
    const dir = mkdtempSync(join(privateRoot(), "convert-"));
    try {
      const source = join(dir, "source.bin"), out = join(dir, video ? "result.mp4" : "result.jpg");
      writeFileSync(source, bytes, { flag: "wx", mode: 0o600 });
      const privatePath = JSON.stringify(dir);
      const profile = `(version 1) (allow default) (deny network*) (deny file-write*)
        (deny file-read-data (subpath "/Users") (subpath "/Volumes") (subpath "/private/var/folders"))
        (allow file-read-data (subpath ${privatePath})) (allow file-write* (subpath ${privatePath}))`;
      function run(program: string, args: string[], timeout: number) {
        return spawnSync("/usr/bin/sandbox-exec", ["-p", profile, program, ...args], {
          cwd: dir, env: { PATH: "/usr/bin:/bin", HOME: dir, TMPDIR: dir, LC_ALL: "C", AV_LOG_FORCE_NOCOLOR: "1" },
          shell: false, stdio: "ignore", timeout, killSignal: "SIGKILL",
        }).status === 0;
      }
      const sips = !video && run("/usr/bin/sips", ["-Z", "2048", "-s", "format", "jpeg", "-s", "formatOptions", "80", source, "--out", out], 12_000);
      const encoded = sips || (ffmpeg && run(ffmpeg, ["-nostdin", "-loglevel", "error", "-y", "-max_alloc", "134217728",
        "-threads", "2", "-protocol_whitelist", "file", "-format_whitelist",
        video ? "mov,matroska,webm,avi,mpeg,mpegts,flv,asf,ogg" : "image2,png_pipe,jpeg_pipe,webp_pipe,tiff_pipe,gif,bmp_pipe,mov",
        "-i", source, "-map", "0:v:0", "-map_metadata", "-1", "-filter_threads", "2",
        ...(video ? ["-map", "0:a:0?", "-vf", "scale=w='min(854,iw)':h=-2", "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p",
          "-preset", "veryfast", "-crf", "34", "-maxrate", "700k", "-bufsize", "1400k", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart"]
          : ["-vf", "scale=w='min(2048,iw)':h='min(2048,ih)':force_original_aspect_ratio=decrease", "-frames:v", "1", "-q:v", "4"]), out], 90_000));
      if (!encoded) return;
      const stat = lstatSync(out);
      if (!stat.isFile() || stat.size < 1 || stat.size > limit) return;
      return { name: shortName(input.name.replace(/\.[^.]+$/, "") || input.name, video ? ".mp4" : ".jpg"),
        mediaType: video ? "video/mp4" : "image/jpeg", bytes: readFileSync(out) };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return { image: input => convert(input, false), video: input => convert(input, true) };
}

/** Reserve zip space from the back, retaining early media whenever possible. Plan before publishing. */
export function normalizeAttachmentBatch(items: readonly ImportedFileRef[], readBytes: (ref: ImportedFileRef) => Uint8Array,
  storeFile: (file: AttachmentBytes) => ImportedFileRef): ImportBatchNormalizeReply {
  if (items.length <= ATTACHMENT_MAX_COUNT) return { ok: true, items };
  const originalBytes = items.reduce((n, item) => n + item.sizeBytes, 0);
  const fail = (): AttachmentTransformFailure => ({ ok: false, reason: "batch_too_large", originalBytes, limitBytes: limit,
    originalCount: items.length, limitCount: ATTACHMENT_MAX_COUNT,
    message: `这次选了 ${items.length} 个附件（共 ${size(originalBytes)}），没能合并到一条消息里。每条最多 ${ATTACHMENT_MAX_COUNT} 个、每个最多 ${size(limit)}，请分几条消息发送。` });
  const positions = items.map((ref, index) => ({ ref, index, isFile: classifyAttachmentMediaType(ref.mediaType, ref.name) === "file" }));
  const priority = positions.filter(f => !f.isFile).concat(positions.filter(f => f.isFile));
  const bundles: { entries: ZipEntry[]; indices: number[]; length: number; rawBytes: number }[] = [];
  let savings = 0;
  const names = new Set<string>();
  let processedBytes = 0;
  for (const { ref, index } of priority.reverse()) {
    // Bound both the work done by one command and the expanded contents of each zip.
    processedBytes += ref.sizeBytes;
    if (processedBytes > ATTACHMENT_MAX_RAW_UPLOAD_BYTES) return fail();
    let name = ref.name;
    if (names.has(name.normalize("NFKC").toLowerCase())) {
      let seq = index + 1;
      const extension = /\.[a-z0-9]{1,16}$/i.exec(ref.name)?.[0] ?? "";
      const stem = extension ? ref.name.slice(0, -extension.length) : ref.name;
      do { name = shortName(stem, `-copy-${seq++}${extension}`); } while (names.has(name.normalize("NFKC").toLowerCase()));
    }
    let row: ZipEntry;
    const bytes = readBytes(ref);
    try { row = zipEntry({ name, mediaType: ref.mediaType, bytes }); } catch { continue; }
    if (row.length + zipEndBytes > limit) continue;
    names.add(name.normalize("NFKC").toLowerCase());
    const target = bundles.find(b => b.length + row.length <= limit && b.rawBytes + row.rawBytes <= ATTACHMENT_MAX_RAW_UPLOAD_BYTES);
    if (target) {
      target.entries.push(row);
      target.indices.push(index);
      target.length += row.length;
      target.rawBytes += row.rawBytes;
      savings++;
    } else bundles.push({ entries: [row], indices: [index], length: zipEndBytes + row.length, rawBytes: row.rawBytes });
    if (items.length - savings <= ATTACHMENT_MAX_COUNT) {
      const groups = bundles.filter(bundle => bundle.entries.length > 1);
      const packedIndices = new Set(groups.flatMap(group => group.indices));
      const packed = groups.map((bundle, i) => storeFile({ name: `合并附件-${i + 1}.zip`, mediaType: zipMime,
        bytes: archive(bundle.entries.reverse()) }));
      const result = [...items.filter((_, i) => !packedIndices.has(i)), ...packed];
      const finalBytes = result.reduce((n, item) => n + item.sizeBytes, 0);
      return { ok: true, items: result, transform: { transformed: true, strategy: "batch_bundle", originalName: "本次附件",
        originalCount: items.length, finalCount: result.length, originalBytes, finalBytes,
        notice: `已将 ${items.length} 个附件合并为 ${result.length} 个：总大小从 ${size(originalBytes)} 变为 ${size(finalBytes)}。` } };
    }
  }
  return fail();
}

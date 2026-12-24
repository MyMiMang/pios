import { spawnSync } from "node:child_process";
import { closeSync, lstatSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  ATTACHMENT_MAX_FILE_BYTES, classifyAttachmentMediaType, type ImportedFileRef, type VideoFrameSample, type VideoFramesResult,
} from "../../contracts/src/index.ts";
import { privateDirectory } from "./root.ts";
import { ImportError, type toolFiles } from "./tool-files.ts";

type VideoInput = Readonly<{ id: string; name: string; mediaType: string; bytes: Uint8Array; sha256?: string }>;
export type VideoFrameExtractor = (input: VideoInput, options: Readonly<{ maxFrames: number; timeoutMs: number; cacheDir?: string }>) =>
  readonly Readonly<{ timestampMs: number; jpeg: Uint8Array }>[];
// cacheDir optionally supplies a private staging parent; no derived files are persisted.
type Options = Readonly<{ maxFrames?: number; cacheDir?: string; extractor?: VideoFrameExtractor; timeoutMs?: number }>;

const jpegPrefix = "data:image/jpeg;base64,";
const maxJpegBytes = 512 * 1024;
export const VIDEO_FRAME_TIMEOUT_MS = 15_000;
const failed = (id: string): VideoFramesResult => ({
  id, status: "failed", frames: [], notice: "视频已附带，暂未能自动提取画面帧，不影响正常发送和查看。",
});
const unsupported = (id: string): VideoFramesResult => ({ id, status: "unsupported", frames: [], notice: null });
const ffmpegDirs = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin"];
function isProgram(path: string) {
  try { const st = lstatSync(path); return st.isFile() || st.isSymbolicLink(); }
  catch { return false; }
}

const localExtractor: VideoFrameExtractor = (input, { maxFrames, cacheDir, timeoutMs }) => {
  // Never launch a caller-provided program, resolve against PATH, or pass an attachment name to a decoder.
  if (process.platform !== "darwin" && process.platform !== "linux") return [];
  const bin = ffmpegDirs.find(dir => isProgram(join(dir, "ffmpeg")));
  if (!bin) return [];
  const mac = process.platform === "darwin", sandbox = "/usr/bin/sandbox-exec";
  if (mac && !isProgram(sandbox)) return [];
  if (cacheDir !== undefined) {
    if (!isAbsolute(cacheDir)) return [];
    privateDirectory(cacheDir);
  }
  const deadline = performance.now() + timeoutMs;
  const dir = mkdtempSync(join(cacheDir ?? tmpdir(), "pios-video-"));
  try {
    const source = join(dir, "source.bin");
    writeFileSync(source, input.bytes, { flag: "wx", mode: 0o400 });
    const profile = `(version 1) (allow default) (deny network*) (deny file-write*)
      (deny file-read-data (subpath "/Users") (subpath "/Volumes") (subpath "/private/var/folders"))`;
    // Only the staged, seekable read-only fd is exposed to allowlisted container demuxers.
    // No file, pipe, playlist or network protocol is permitted for input or nested references.
    const inputArgs = ["-protocol_whitelist", "fd", "-format_whitelist", "mov,matroska,webm,avi,mpeg,mpegts,asf,flv,ogg",
      "-probesize", "2097152", "-analyzeduration", "2000000", "-fd", "0", "-i", "fd:"];
    function run(program: string, args: string[], maxBuffer: number) {
      const remaining = Math.floor(deadline - performance.now());
      if (remaining < 1) throw new Error("Video sampling deadline");
      const fd = openSync(source, "r");
      try {
        const result = spawnSync(mac ? sandbox : program, mac ? ["-p", profile, program, ...args] : args, {
          cwd: dir, env: { PATH: "/usr/bin:/bin", HOME: dir, TMPDIR: dir, LC_ALL: "C" },
          stdio: [fd, "pipe", "ignore"], shell: false, timeout: remaining, killSignal: "SIGKILL", maxBuffer,
        });
        if (result.error) throw result.error;
        return result.status === 0 ? result.stdout : null;
      } finally { closeSync(fd); }
    }
    const probe = join(bin, "ffprobe");
    const length = isProgram(probe) ? run(probe, ["-v", "error", "-max_alloc", "134217728", ...inputArgs,
      "-select_streams", "V:0", "-show_entries", "stream=duration:format=duration", "-of", "default=noprint_wrappers=1:nokey=1"], 4096) : null;
    const durationMs = length?.toString().split(/\s+/).map(x => Math.floor(Number(x) * 1000))
      .find(ms => Number.isSafeInteger(ms) && ms > 0);
    const stamps = Array.from({ length: maxFrames }, (_, i) => durationMs ? Math.floor(durationMs * (i / maxFrames)) : i * 1000);
    return [...new Set(stamps)].flatMap(timestampMs => {
      const jpeg = run(join(bin, "ffmpeg"), ["-nostdin", "-v", "error", "-max_alloc", "134217728", "-threads", "1",
        "-ss", String(timestampMs / 1000), ...inputArgs, "-map", "0:V:0", "-an", "-sn", "-dn", "-frames:v", "1",
        "-filter_threads", "1", "-vf", "scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2",
        "-c:v", "mjpeg", "-threads", "1", "-q:v", "5", "-f", "image2pipe", "pipe:1"], maxJpegBytes);
      return jpeg?.length ? [{ timestampMs, jpeg }] : [];
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
};

export function extractVideoFrames(input: VideoInput, options: Options = {}): VideoFramesResult {
  try {
    if (classifyAttachmentMediaType(input.mediaType, input.name) !== "video") return unsupported(input.id);
    if (!input.bytes.byteLength || input.bytes.byteLength > ATTACHMENT_MAX_FILE_BYTES) return failed(input.id);
    const maxFrames = Math.max(1, Math.min(6, Math.trunc(options.maxFrames ?? 4) || 1));
    const timeoutMs = Math.max(1, Math.min(VIDEO_FRAME_TIMEOUT_MS, Math.trunc(options.timeoutMs ?? VIDEO_FRAME_TIMEOUT_MS) || 1));
    const result = (options.extractor ?? localExtractor)(input, {
      maxFrames, timeoutMs, ...(options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir }),
    });
    const frames: VideoFrameSample[] = [];
    for (const { jpeg, timestampMs } of result.slice(0, maxFrames)) {
      if (!Number.isSafeInteger(timestampMs) || timestampMs < 0 || jpeg.length < 5 || jpeg.length > maxJpegBytes ||
        jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[2] !== 0xff || jpeg.at(-2) !== 0xff || jpeg.at(-1) !== 0xd9) continue;
      frames.push({ timestampMs, imageDataUrl: jpegPrefix + Buffer.from(jpeg).toString("base64") });
    }
    return frames.length ? { id: input.id, status: "ok", frames, notice: null } : failed(input.id);
  } catch { return failed(input.id); }
}

/** Accept the already-resolved message reference in briefings to avoid reading the whole video twice. */
export function extractImportVideoFrames(imports: ReturnType<typeof toolFiles>["imports"], source: string | ImportedFileRef,
  options?: Options): VideoFramesResult {
  const id = typeof source === "string" ? source : source.id;
  try {
    const ref = typeof source === "string" ? imports.read(id) : source;
    if (classifyAttachmentMediaType(ref.mediaType, ref.name) !== "video") return unsupported(id);
    const { bytes } = imports.readRaw(ref);
    return extractVideoFrames({ id, name: ref.name, mediaType: ref.mediaType, bytes, sha256: ref.sha256 }, options);
  } catch (error) {
    if (error instanceof ImportError && (error.code === "bad_request" || error.code === "not_found")) throw error;
    return failed(id);
  }
}

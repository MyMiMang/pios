import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants as fs, fstatSync, openSync, readSync, readdirSync, renameSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { join } from "node:path";
import { entry, verifyChain } from "../../packages/platform/src/hard-guard/index.ts";
import { checkOwner } from "../../packages/platform/src/ownership.ts";
import { privateDirectory } from "../../packages/platform/src/root.ts";
import { isObj } from "../../packages/runtime/src/guard.ts";
import type { ModelImage, ToolDefinition, ToolReply } from "../../packages/runtime/src/protocol.ts";
import { schema } from "./chat-tools-format.ts";
import { isHardBlockedSensitiveText } from "./host-risk-policy.ts";

const MINUTE = 60_000, DAY = 1440 * MINUTE;
const IMAGE_BYTES = 4 * 1024 * 1024, EVENT_LIMIT = 4096, JOURNAL_BYTES = 8 * 1024 * 1024;
const defaults = { maxBytes: 300 * 1024 * 1024, maxFiles: 1200, maxAgeMs: DAY, minKeep: 16 };
type Policy = Partial<Readonly<typeof defaults>>;
type Context = Readonly<{ app?: string | undefined; title?: string | undefined; timestampMs?: number }>;
type ScreenRecord = Context & Readonly<{ display: string; image: ModelImage; captureGeneration?: string | undefined }>;
type ActionRecord = Context & Readonly<{ op: string; summary: string }>;
type Recall = Readonly<{ lastMinutes?: number; limit?: number; app?: string; includeImages?: boolean; maxImages?: number }>;
type ScreenEvent = { kind: "screen"; display: string; frameSeq: number; sha256: string };
type ActionEvent = { kind: "action"; op: string; summary: string };
type Event = { app: string; timestampMs: number } & (ScreenEvent | ActionEvent);
type Frame = { bytes: number; timestampMs: number };
const frameName = /^seq_([1-9]\d*)\.jpg$/u;
const operations = /^(?:click|double_click|right_click|drag|scroll|hotkey|type|clipboard|open_app|activate_app|open_url)$/u;
const folded = (text: string) => text.normalize("NFKC").toLowerCase();
const clean = (text: string, size: number) => Array.from(text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim()).slice(0, size).join("");
const sensitive = (app?: string, title?: string) => isHardBlockedSensitiveText(app, title) ||
  /^(?:com\.apple\.)?(?:usernotificationcenter|coreservicesuiagent)$/iu.test(app?.trim() ?? "");
const integer = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);
const clamp = (value: number | undefined, fallback: number, max: number) => integer(value) ? Math.max(1, Math.min(value, max)) : fallback;
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const jpeg = (data: Buffer) => data.length >= 5 && data.length <= IMAGE_BYTES && data[0] === 0xff &&
  data[1] === 0xd8 && data[2] === 0xff && data.at(-2) === 0xff && data.at(-1) === 0xd9;
function imageBytes(image: ModelImage) {
  if (image.mediaType !== "image/jpeg" || image.base64.length > Math.ceil(IMAGE_BYTES / 3) * 4) return;
  const data = Buffer.from(image.base64, "base64");
  if (jpeg(data) && data.toString("base64") === image.base64) return data;
}

function mode(path: string, stat: Stats, expected: number) {
  checkOwner(path, stat, true);
  if (process.platform !== "win32" && (stat.mode & 0o7777) !== expected) throw new Error("Unsafe screen history mode");
}
function file(path: string) {
  const st = entry(path);
  if (st) {
    if (!st.isFile()) throw new Error("Unsafe screen history file");
    mode(path, st, 0o600);
  }
  return st;
}
/** Check inode before using opened files; never follow links or block opening a swapped FIFO. */
function withFile<T>(path: string, flags: number, create: boolean, use: (fd: number, st: Stats) => T): T | undefined {
  const previous = file(path);
  if (!previous && !create) return;
  const fd = openSync(path, flags | (fs.O_NOFOLLOW ?? 0) | (fs.O_NONBLOCK ?? 0) |
    (previous ? 0 : fs.O_CREAT | fs.O_EXCL), 0o600);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || (previous && !same(st, previous))) throw new Error("Screen history file changed");
    mode(path, st, 0o600);
    return use(fd, st);
  } finally { closeSync(fd); }
}
function remove(path: string) { if (file(path)) unlinkSync(path); }
function actionSummary(op: string, summary: string) {
  if (op === "type" || op === "clipboard") {
    const chars = /^(?:type|clipboard)\(([0-9]{1,8})chars\)$/u.exec(summary)?.[1];
    return `${op}(${chars ?? Array.from(summary).length}chars)`;
  }
  return isHardBlockedSensitiveText(summary) ? op : clean(summary, 160);
}
function parseEvent(line: string): Event | undefined {
  try {
    if (line.length > 1100) return;
    const v: unknown = JSON.parse(line);
    if (!isObj(v) || typeof v.app !== "string" || sensitive(v.app) || !integer(v.timestampMs) || v.timestampMs < 0) return;
    const context = { app: clean(v.app, 80), timestampMs: v.timestampMs };
    if (v.kind === "screen" && typeof v.display === "string" && integer(v.frameSeq) && v.frameSeq > 0 &&
        typeof v.sha256 === "string" && /^[a-f0-9]{64}$/u.test(v.sha256))
      return { ...context, kind: "screen", display: clean(v.display, 80), frameSeq: v.frameSeq, sha256: v.sha256 };
    if (v.kind === "action" && typeof v.op === "string" && operations.test(v.op) && typeof v.summary === "string")
      return { ...context, kind: "action", op: v.op, summary: actionSummary(v.op, v.summary) };
  } catch { /* ignore a damaged journal line */ }
}
function readJournal(path: string) {
  return withFile(path, fs.O_RDONLY, false, (fd, st) => {
    const from = Math.max(0, st.size - JOURNAL_BYTES), buffer = Buffer.alloc(st.size - from);
    const text = buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, from));
    const lines = text.split("\n").slice(from ? 1 : 0);
    return { events: lines.flatMap(line => parseEvent(line) ?? []).slice(-EVENT_LIMIT),
      cleanEnd: !text || text.endsWith("\n") };
  });
}

/** Single writer-owned cache. Importing this module and opening an empty cache are both inert. */
export function createHostScreenHistory(rootDir: string, policy: Policy = {}) {
  const settings = { ...defaults, ...policy };
  if (Object.values(settings).some(v => !integer(v) || v < 0)) throw new Error("Invalid screen history retention policy");
  const dir = join(rootDir, "screen-history"), framesDir = join(dir, "frames"), journal = join(dir, "events.jsonl");
  const framePath = (seq: number) => join(framesDir, `seq_${seq}.jpg`);
  let dirs: readonly [Stats, Stats] | undefined, events: Event[] = [], completeLine = true;
  let lastFrame: ScreenEvent | undefined, frameBytes = 0, seq = 0, oldestFrame = Infinity, oldestEvent = Infinity;
  const frames = new Map<number, Frame>();
  function load(create: boolean): boolean {
    verifyChain(framesDir);
    const root = entry(dir);
    if (!root && dirs) throw new Error("Screen history directory changed");
    const current = root ?? (create ? privateDirectory(dir) : undefined);
    if (!current) return false;
    if (!current.isDirectory() || (dirs && !same(current, dirs[0]))) throw new Error("Screen history directory changed");
    mode(dir, current, 0o700);
    const child = entry(framesDir) ?? (!dirs && create ? privateDirectory(framesDir) : undefined);
    if (dirs && (!child || !same(child, dirs[1]))) throw new Error("Screen history directory changed");
    if (!child) return false;
    if (!child.isDirectory()) throw new Error("Invalid screen history frames directory");
    mode(framesDir, child, 0o700);
    if (dirs) return true;
    const saved = readJournal(journal), captured = new Map<number, number>();
    events = saved?.events ?? [];
    completeLine = saved?.cleanEnd ?? true;
    for (const e of events) {
      oldestEvent = Math.min(oldestEvent, e.timestampMs);
      if (e.kind !== "screen") continue;
      captured.set(e.frameSeq, Math.min(captured.get(e.frameSeq) ?? Infinity, e.timestampMs));
      lastFrame = e; seq = Math.max(seq, e.frameSeq);
    }
    for (const item of readdirSync(framesDir, { withFileTypes: true })) {
      const n = Number(frameName.exec(item.name)?.[1]);
      if (!item.isFile() || !integer(n)) continue;
      try {
        const st = file(framePath(n));
        if (st) addFrame(n, st.size, Math.min(st.mtimeMs, captured.get(n) ?? Infinity));
      } catch { /* do not adopt or remove unsafe files */ }
    }
    dirs = [current, child];
    return true;
  }
  function addFrame(id: number, bytes: number, timestampMs: number) {
    frames.set(id, { bytes, timestampMs });
    seq = Math.max(seq, id); frameBytes += bytes; oldestFrame = Math.min(oldestFrame, timestampMs);
  }
  const tooOld = (timestampMs: number, now: number) => settings.maxAgeMs > 0 && timestampMs < now - settings.maxAgeMs;
  function pruneFrames(now: number) {
    const { maxBytes, maxFiles, minKeep } = settings;
    const byteTarget = maxBytes && frameBytes > maxBytes ? Math.floor(maxBytes * 0.85) : Infinity;
    const fileTarget = maxFiles && frames.size > maxFiles ? Math.floor(maxFiles * 0.85) : Infinity;
    if (frames.size <= minKeep || (byteTarget === Infinity && fileTarget === Infinity && !tooOld(oldestFrame, now))) return;
    for (const [id, frame] of [...frames].sort(([a, x], [b, y]) => x.timestampMs - y.timestampMs || a - b)) {
      if (frames.size <= minKeep || (frames.size <= fileTarget && frameBytes <= byteTarget && !tooOld(frame.timestampMs, now))) break;
      remove(framePath(id)); frames.delete(id); frameBytes -= frame.bytes;
    }
    oldestFrame = [...frames.values()].reduce((oldest, frame) => Math.min(oldest, frame.timestampMs), Infinity);
  }
  function append(item: Event, now: number) {
    const compact = !completeLine || events.length >= EVENT_LIMIT || tooOld(Math.min(oldestEvent, item.timestampMs), now);
    if (compact) {
      const retained = [...events, item].filter(e => !tooOld(e.timestampMs, now)).slice(-Math.floor(EVENT_LIMIT * 0.85));
      const temp = join(dir, `.events_${randomUUID()}.tmp`);
      try {
        withFile(temp, fs.O_WRONLY, true, fd => writeFileSync(fd, retained.map(e => JSON.stringify(e) + "\n").join("")));
        file(journal); renameSync(temp, journal);
      } finally { remove(temp); }
      events = retained; completeLine = true;
      oldestEvent = retained.reduce((oldest, e) => Math.min(oldest, e.timestampMs), Infinity);
    } else {
      withFile(journal, fs.O_WRONLY | fs.O_APPEND, true, fd => writeFileSync(fd, JSON.stringify(item) + "\n"));
      events.push(item); oldestEvent = Math.min(oldestEvent, item.timestampMs);
    }
    pruneFrames(now);
  }
  function readFrame(event: ScreenEvent): Buffer | undefined {
    if (!frames.has(event.frameSeq)) return;
    try {
      return withFile(framePath(event.frameSeq), fs.O_RDONLY, false, (fd, st) => {
        if (st.size > IMAGE_BYTES) return;
        const data = Buffer.alloc(st.size);
        if (readSync(fd, data) === data.length && jpeg(data) && hash(data) === event.sha256) return data;
      });
    } catch { /* missing, replaced or damaged frame */ }
  }
  const at = (value: number | undefined, now: number) => integer(value) && value >= 0 ? Math.min(value, now) : now;
  function recordScreen(input: ScreenRecord) {
    if (sensitive(input.app, input.title)) return;
    const data = imageBytes(input.image);
    if (!data || !load(true)) return;
    const now = Date.now(), timestampMs = at(input.timestampMs, now), sha256 = hash(data);
    // Window titles and live generation/authority references are never journaled.
    const previous = lastFrame?.sha256 === sha256 && !tooOld(frames.get(lastFrame.frameSeq)?.timestampMs ?? 0, now) &&
      readFrame(lastFrame) ? lastFrame.frameSeq : undefined;
    const frameSeq = previous ?? seq + 1;
    if (previous === undefined) {
      withFile(framePath(frameSeq), fs.O_WRONLY, true, fd => writeFileSync(fd, data));
      addFrame(frameSeq, data.length, timestampMs);
    }
    const item: Event & ScreenEvent = { kind: "screen", app: clean(input.app ?? "", 80), display: clean(input.display, 80), timestampMs, frameSeq, sha256 };
    append(item, now); lastFrame = item;
  }
  function recordAction(input: ActionRecord) {
    if (sensitive(input.app, input.title) || !operations.test(input.op) || !load(true)) return;
    const now = Date.now();
    append({ kind: "action", app: clean(input.app ?? "", 80), timestampMs: at(input.timestampMs, now), op: input.op,
      summary: actionSummary(input.op, input.summary) }, now);
  }
  function matching(now: number, lastMinutes = 1440, app = "") {
    if (!load(false)) return [];
    const cutoff = now - Math.min(lastMinutes * MINUTE, settings.maxAgeMs || DAY), query = folded(app.trim());
    return events.filter(e => e.timestampMs >= cutoff && e.timestampMs <= now && (!query || folded(e.app).includes(query)))
      .sort((a, b) => a.timestampMs - b.timestampMs);
  }
  function recall(options: Recall = {}) {
    const matched = matching(Date.now(), clamp(options.lastMinutes, 1440, 1440), options.app);
    const entries = matched.slice(-clamp(options.limit, 12, 20)).map(e => {
      if (e.kind === "action") return { ...e };
      const { sha256: _sha256, ...metadata } = e;
      return metadata;
    });
    const images: ModelImage[] = [];
    if (options.includeImages !== false) {
      const candidates = [...new Map(matched.flatMap(e => e.kind === "screen" && frames.has(e.frameSeq) ? [[e.frameSeq, e] as const] : [])).values()]
        .sort((a, b) => a.timestampMs - b.timestampMs);
      const count = Math.min(clamp(options.maxImages, 3, 4), candidates.length), used = new Set<number>();
      const selected: { index: number; image: ModelImage }[] = [];
      for (let i = 0; i < count; i++) {
        const center = count === 1 ? candidates.length - 1 : Math.round(i * (candidates.length - 1) / (count - 1));
        for (let distance = 0; distance < candidates.length; distance++) {
          const index = [center + distance, center - distance].find(n => n >= 0 && n < candidates.length && !used.has(n));
          if (index === undefined) continue;
          used.add(index);
          const data = readFrame(candidates[index]!);
          if (!data) { distance--; continue; }
          selected.push({ index, image: { mediaType: "image/jpeg", base64: data.toString("base64") } }); break;
        }
      }
      images.push(...selected.sort((a, b) => a.index - b.index).map(result => result.image));
    }
    return { entries, images };
  }
  function recentSummary(limit = 5): readonly string[] {
    try {
      let remaining = 400;
      return matching(Date.now()).slice(-clamp(limit, 5, 20)).reverse().flatMap(e => {
        if (!remaining) return [];
        const line = clean(`${e.app || "本机"}：${e.kind === "screen" ? "查看画面" : e.summary}`, remaining);
        remaining -= Array.from(line).length;
        return [line];
      }).reverse();
    } catch { return []; }
  }
  function stats() { load(false); return { files: frames.size, bytes: frameBytes, events: matching(Date.now()).length }; }
  function clear() {
    if (!load(false)) return;
    remove(journal);
    for (const id of frames.keys()) remove(framePath(id));
    events = []; frames.clear(); lastFrame = undefined; seq = frameBytes = 0;
    oldestFrame = oldestEvent = Infinity; completeLine = true;
  }
  return Object.freeze({ recordScreen, recordAction, recall, recentSummary, stats, clear });
}

export type HostScreenHistory = ReturnType<typeof createHostScreenHistory>;
export const HOST_HISTORY_TOOL_DEFINITION: ToolDefinition = {
  name: "pi.host.history",
  description: "只读回看本机操控期间已确认的动作和历史画面，仅在用户要求回看时使用。历史图片按时间排列，不可用于当前动作的坐标或授权。",
  inputSchema: schema({ lastMinutes: { type: "integer", minimum: 1, maximum: 1440 }, limit: { type: "integer", minimum: 1, maximum: 20 },
    app: { type: "string", maxLength: 80 }, includeImages: { type: "boolean" } }, []),
};
export function invokeHostHistoryTool(history: HostScreenHistory, args: Readonly<Record<string, unknown>>, enabled = true): ToolReply {
  if (!enabled) return { value: { ok: false, denied: true, reason: "host_disabled" } };
  const { lastMinutes, limit, app, includeImages } = args;
  const inRange = (v: unknown, max: number) => v === undefined || (integer(v) && v >= 1 && v <= max);
  if (Object.keys(args).some(key => !["lastMinutes", "limit", "app", "includeImages"].includes(key)) ||
      !inRange(lastMinutes, 1440) || !inRange(limit, 20) || (app !== undefined && (typeof app !== "string" || app.length > 80)) ||
      (includeImages !== undefined && typeof includeImages !== "boolean")) return { value: { ok: false, reason: "invalid_arguments" } };
  try {
    const { entries, images } = history.recall({ ...(integer(lastMinutes) ? { lastMinutes } : {}), ...(integer(limit) ? { limit } : {}),
      ...(typeof app === "string" ? { app } : {}), ...(typeof includeImages === "boolean" ? { includeImages } : {}) });
    return { value: { ok: true, count: entries.length, entries, stats: history.stats() }, images };
  } catch { return { value: { ok: false, reason: "history_unavailable" } }; }
}

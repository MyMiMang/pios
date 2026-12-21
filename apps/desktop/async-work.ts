import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdtemp, open, opendir, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { AsyncTaskInput, AsyncTaskView, MessageId, SegmentId } from "../../packages/contracts/src/index.ts";
import { assertCleanSyntax, assertNamesAllowed, textPreview, verifyChain } from "../../packages/platform/src/index.ts";
import { challenge, type BrowserEngine, type ToolKit } from "../../packages/tools/src/index.ts";
import { pageUrl } from "../../packages/tools/src/cdp-client.ts";

type ReadStep = (phase: "reading" | "summarizing") => void;
type Reader = (input: AsyncTaskInput, signal: AbortSignal, step: ReadStep, workspaceRoot?: string) => Promise<string>;
const titles = { file: "读取导入文件", web: "查看网页", workspace_search: "搜索工作区" };
type Job = { view: AsyncTaskView; input: AsyncTaskInput; controller: AbortController; started: number; done?: Promise<void> };
const live = new Set<AsyncTaskView["phase"]>(["queued", "reading", "summarizing", "cancelling"]);
const invalid = () => new CompanyError("bad_request", "Invalid read-only task");
const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, 480);

export function createAsyncWork(read: Reader, emit: (task: AsyncTaskView) => void) {
  const jobs = new Map<string, Job>();
  let closing = false;
  const snapshot = (job: Job): AsyncTaskView => ({ ...job.view,
    elapsedMs: live.has(job.view.phase) ? Math.floor(performance.now() - job.started) : job.view.elapsedMs });
  function update(job: Job, phase: AsyncTaskView["phase"], preview = "") {
    const elapsedMs = Math.floor(performance.now() - job.started);
    job.view = { ...job.view, phase, elapsedMs, summary: phase === "completed" || phase === "failed" || phase === "cancelled"
      ? { status: phase, title: job.input.title ?? titles[job.input.kind], preview } : null };
    emit(snapshot(job));
  }
  function create(segmentId: SegmentId, input: AsyncTaskInput, messageId: MessageId | null = null, workspaceRoot?: string) {
    if (closing) throw new CompanyError("unavailable", "Worker closing");
    if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid();
    const keys = Object.keys(input).filter(k => k !== "title");
    if (input.title !== undefined && !bounded(input.title, 80)) throw invalid();
    if (input.kind === "workspace_search") {
      if (!workspaceRoot || keys.some(k => !["kind", "query", "path"].includes(k)) || !bounded(input.query, 160) ||
        (input.path !== undefined && !bounded(input.path, 512))) throw invalid();
    } else if (input.kind === "file") {
      if (keys.some(k => !["kind", "file", "query"].includes(k)) || !input.file ||
        typeof input.file !== "object" || !/^[a-f0-9]{32}$/.test(input.file.id) ||
        (input.query !== undefined && (typeof input.query !== "string" || input.query.length > 160))) throw invalid();
    } else if (input.kind !== "web" || keys.some(k => !["kind", "url"].includes(k)) || typeof input.url !== "string") throw invalid();
    if (jobs.size >= 100) for (const [id, job] of jobs) {
      if (!live.has(job.view.phase)) jobs.delete(id);
      if (jobs.size < 100) break;
    }
    if ([...jobs.values()].filter(job => live.has(job.view.phase)).length >= 4) throw new CompanyError("busy", "Read workers busy");
    const view: AsyncTaskView = { id: randomUUID(), segmentId, messageId, kind: input.kind, phase: "queued", createdAt: Date.now(), elapsedMs: 0, summary: null, title: input.title ?? titles[input.kind] };
    const job: Job = { view, input: structuredClone(input), controller: new AbortController(), started: performance.now() };
    jobs.set(view.id, job);
    job.done = (async () => {
      const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(45_000)]);
      try {
        await nextTurn(undefined, { signal });
        update(job, "reading");
        const text = await read(job.input, signal, phase => { if (!signal.aborted) update(job, phase); }, workspaceRoot);
        signal.throwIfAborted();
        update(job, "completed", job.input.kind === "workspace_search" ? text : clean(text));
      } catch {
        if (job.controller.signal.aborted) update(job, "cancelled", "已停止读取并释放资源。");
        else update(job, "failed", signal.aborted ? "读取超时。" : "无法读取此来源；请检查权限、文件类型或网页状态。");
      }
    })();
    emit({ ...view });
    return view;
  }
  function cancel(id: string, segmentId?: SegmentId) {
    const job = jobs.get(id);
    if (!job || (segmentId !== undefined && job.view.segmentId !== segmentId)) throw new CompanyError("not_found", "Unknown task");
    if (live.has(job.view.phase) && !job.controller.signal.aborted) {
      job.controller.abort();
      update(job, "cancelling");
    }
    return snapshot(job);
  }
  return { create, cancel, list: (segment: SegmentId) => [...jobs.values()].filter(j => j.view.segmentId === segment).map(snapshot).reverse(),
    async close() { closing = true; for (const j of jobs.values()) cancel(j.view.id); await Promise.allSettled([...jobs.values()].map(j => j.done)); } };
}

function bounded(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max && !!value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value);
}

const excluded = /^(?:\..*|node_modules|vendor|dist|build|coverage|target|runtime|writer\.lock|.*\.(?:sqlite|sqlite3)(?:-(?:wal|shm|journal))?|keychains|secrets?|credentials?|id_(?:rsa|ed25519|ecdsa)|authorized_keys|known_hosts|.*\.(?:pem|pfx|p12|key|jks|keystore)|(?:application_default_credentials|credentials|auth|tokens)\..*)$/i;
function safePart(part: string): boolean {
  if (/[\\:\p{Cc}\p{Cf}]/u.test(part) || excluded.test(part.normalize("NFKC"))) return false;
  try { assertCleanSyntax(part); assertNamesAllowed(part); return true; } catch { return false; }
}

export async function searchWorkspace(root: string, query: string, path: string | undefined, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!bounded(query, 160) || (path !== undefined && !bounded(path, 512))) throw invalid();
  const base = resolve(root);
  const parts = path && path !== "." ? path.split(sep) : [];
  if (parts.length > 12 || (path && isAbsolute(path)) || parts.some(part => !part || !safePart(part))) throw invalid();
  assertCleanSyntax(base);
  assertNamesAllowed(base, true);
  verifyChain(base);
  if ((await realpath(base)) !== base || !(await lstat(base)).isDirectory()) throw invalid();
  let start = base;
  for (const part of parts) {
    start = join(start, part);
    verifyChain(start);
    if (!(await lstat(start)).isDirectory() || (await realpath(start)) !== start) throw invalid();
  }
  const matches: string[] = [];
  const maxFile = 128 * 1024, maxBytes = 8 * 1024 * 1024;
  let bytes = 0, entries = 0, dirs = 0, clipped = false;
  const stop = () => entries >= 2048 || dirs >= 128 || bytes >= maxBytes || matches.length >= 12;
  async function scan(dir: string, depth: number): Promise<void> {
    signal.throwIfAborted();
    if (depth > 8) { clipped = true; return; }
    verifyChain(dir);
    if ((await realpath(dir)) !== dir) return;
    dirs++;
    for await (const entry of await opendir(dir)) {
      signal.throwIfAborted();
      if (stop()) { clipped = true; break; }
      entries++;
      if (!safePart(entry.name) || entry.isSymbolicLink()) continue;
      const file = join(dir, entry.name);
      try {
        if (entry.isDirectory()) { await scan(file, depth + 1); continue; }
        if (!entry.isFile()) continue;
        verifyChain(file);
        if ((await realpath(file)) !== file) continue;
        const fileStat = await lstat(file);
        if (!fileStat.isFile() || fileStat.size > maxFile || fileStat.nlink !== 1) continue;
        const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const st = await handle.stat();
          if (!st.isFile() || st.ino !== fileStat.ino || st.dev !== fileStat.dev || st.nlink !== 1 ||
            st.size > maxFile || (await realpath(file)) !== file) continue;
          const capacity = Math.min(st.size, maxBytes - bytes);
          if (capacity < st.size) { clipped = true; continue; }
          const buffer = Buffer.alloc(capacity);
          const { bytesRead } = await handle.read(buffer, 0, capacity, 0);
          bytes += bytesRead;
          const data = buffer.subarray(0, bytesRead);
          if (data.includes(0)) continue;
          const lines = new TextDecoder("utf-8", { fatal: true }).decode(data).split("\n");
          for (const [i, line] of lines.entries()) {
            const index = line.indexOf(query);
            if (index < 0) continue;
            matches.push(`${relative(base, file)}:${i + 1}: ${clean(line.slice(Math.max(0, index - 30), index + 130))}`);
            if (matches.length >= 12) { clipped = true; break; }
          }
        } finally { await handle.close(); }
      } catch { signal.throwIfAborted(); /* Missing, unreadable, or non-text entry. */ }
    }
  }
  await scan(start, 0);
  signal.throwIfAborted();
  return [...(matches.length ? matches : ["未找到匹配。"]), ...(clipped ? ["已达到搜索上限。"] : [])].join("\n");
}

export function readOnlyWork(kit?: ToolKit, browser?: BrowserEngine, browserRoot?: string, browserEnabled?: () => boolean): Reader {
  return async (input, signal, step, workspaceRoot) => {
    signal.throwIfAborted();
    if (input.kind === "workspace_search") {
      if (!workspaceRoot) throw invalid();
      const result = await searchWorkspace(workspaceRoot, input.query, input.path, signal);
      step("summarizing");
      return result;
    }
    if (input.kind === "file") {
      if (!kit) throw invalid();
      const { bytes, mediaType } = kit.imports.readRaw(input.file);
      const { content } = textPreview(mediaType, bytes, 262_144, input.file.name);
      if (content === null) throw invalid();
      step("summarizing");
      const index = input.query ? content.toLowerCase().indexOf(input.query.toLowerCase()) : 0;
      return index < 0 ? "扫描前 256 KiB，未匹配关键词。" : content.slice(Math.max(0, index - 80), Math.max(0, index - 80) + 480);
    }
    if (!browser || !browserRoot || !kit?.capabilities().builtinBrowser.available || (browserEnabled && !browserEnabled())) throw invalid();
    const offline = process.env.PIOS_OFFLINE === "1";
    const url = pageUrl(input.url, offline);
    const dir = await mkdtemp(join(browserRoot, "async-browser-"));
    try {
      signal.throwIfAborted();
      const port = browser.launch({ dataDir: dir, signal, fixedProxy: null, offline });
      try {
        const page = await port.perform({ kind: "open", url }, null, signal);
        if (challenge(page)) throw invalid();
        step("summarizing");
        return [page.title, ...page.elements.filter(e => !e.sensitive && ["heading", "paragraph"].includes(e.role))
          .slice(0, 16).map(e => e.label)].join(" · ");
      } finally { await port.close(); }
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
}

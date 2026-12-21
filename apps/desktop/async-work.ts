import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { AsyncTaskInput, AsyncTaskView, MessageId, SegmentId } from "../../packages/contracts/src/index.ts";
import { textPreview } from "../../packages/platform/src/index.ts";
import { challenge, type BrowserEngine, type ToolKit } from "../../packages/tools/src/index.ts";
import { pageUrl } from "../../packages/tools/src/cdp-client.ts";

type ReadStep = (phase: "reading" | "summarizing") => void;
type Reader = (input: AsyncTaskInput, signal: AbortSignal, step: ReadStep) => Promise<string>;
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
      ? { status: phase, title: job.input.kind === "file" ? "读取导入文件" : "查看网页", preview } : null };
    emit(snapshot(job));
  }
  function create(segmentId: SegmentId, input: AsyncTaskInput, messageId: MessageId | null = null) {
    if (closing) throw new CompanyError("unavailable", "Worker closing");
    if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid();
    const keys = Object.keys(input);
    if (input.kind === "file") {
      if (keys.some(k => !["kind", "file", "query"].includes(k)) || !input.file ||
        typeof input.file !== "object" || !/^[a-f0-9]{32}$/.test(input.file.id) ||
        (input.query !== undefined && (typeof input.query !== "string" || input.query.length > 160))) throw invalid();
    } else if (input.kind !== "web" || keys.some(k => !["kind", "url"].includes(k)) || typeof input.url !== "string") throw invalid();
    if (jobs.size >= 100) for (const [id, job] of jobs) {
      if (!live.has(job.view.phase)) jobs.delete(id);
      if (jobs.size < 100) break;
    }
    if ([...jobs.values()].filter(job => live.has(job.view.phase)).length >= 4) throw new CompanyError("busy", "Read workers busy");
    const view: AsyncTaskView = { id: randomUUID(), segmentId, messageId, kind: input.kind, phase: "queued", createdAt: Date.now(), elapsedMs: 0, summary: null };
    const job: Job = { view, input: structuredClone(input), controller: new AbortController(), started: performance.now() };
    jobs.set(view.id, job);
    job.done = (async () => {
      const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(45_000)]);
      try {
        await nextTurn(undefined, { signal });
        update(job, "reading");
        const text = await read(job.input, signal, phase => { if (!signal.aborted) update(job, phase); });
        signal.throwIfAborted();
        update(job, "completed", clean(text));
      } catch {
        if (job.controller.signal.aborted) update(job, "cancelled", "已停止读取并释放资源。");
        else update(job, "failed", signal.aborted ? "读取超时。" : "无法读取此来源；请检查权限、文件类型或网页状态。");
      }
    })();
    emit({ ...view });
    return view;
  }
  function cancel(id: string) {
    const job = jobs.get(id);
    if (!job) throw new CompanyError("not_found", "Unknown task");
    if (live.has(job.view.phase) && !job.controller.signal.aborted) {
      job.controller.abort();
      update(job, "cancelling");
    }
    return snapshot(job);
  }
  return { create, cancel, list: (segment: SegmentId) => [...jobs.values()].filter(j => j.view.segmentId === segment).map(snapshot).reverse(),
    async close() { closing = true; for (const j of jobs.values()) cancel(j.view.id); await Promise.allSettled([...jobs.values()].map(j => j.done)); } };
}

export function readOnlyWork(kit?: ToolKit, browser?: BrowserEngine, browserRoot?: string, browserEnabled?: () => boolean): Reader {
  return async (input, signal, step) => {
    signal.throwIfAborted();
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

import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { MessageId, MessageInput, RoleId } from "../../packages/contracts/src/index.ts";
import type {
  RoutineHistoryEntry, RoutineInput, RoutineRunResult, RoutineSchedule, RoutineView,
} from "../../packages/contracts/src/phase3.ts";
import { assertWriter, verifyChain, type Writer } from "../../packages/platform/src/index.ts";
import { RuntimeError } from "../../packages/runtime/src/index.ts";
import type { ChatSettledEvent } from "./orchestrator.ts";

const MAX_ROUTINES = 32;
const MAX_HISTORY = 30;
const TICK_INTERVAL_MS = 30_000;
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;

type StoredRoutine = {
  id: string;
  name: string;
  prompt: string;
  enabled: boolean;
  schedule: RoutineSchedule;
  targetRoleId: RoleId | null;
  notifyChannelId: string | null;
  createdAt: number;
  updatedAt: number;
  lastRunAt: number | null;
  nextRunAt: number | null;
  lastStatus: "idle" | "ok" | "error";
  history: RoutineHistoryEntry[];
};

function validateSchedule(raw: unknown): RoutineSchedule {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !("kind" in raw)) {
    throw new CompanyError("bad_request", "Invalid routine schedule");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.kind === "interval") {
    const mins = obj.everyMinutes;
    if (typeof mins !== "number" || !Number.isSafeInteger(mins) || mins < 5 || mins > 10_080) {
      throw new CompanyError("bad_request", "Invalid interval minutes");
    }
    return Object.freeze({ kind: "interval", everyMinutes: mins });
  }
  if (obj.kind === "daily") {
    const hour = obj.hour, minute = obj.minute;
    if (typeof hour !== "number" || !Number.isSafeInteger(hour) || hour < 0 || hour > 23 ||
      typeof minute !== "number" || !Number.isSafeInteger(minute) || minute < 0 || minute > 59) {
      throw new CompanyError("bad_request", "Invalid daily schedule");
    }
    return Object.freeze({ kind: "daily", hour, minute });
  }
  if (obj.kind === "weekly") {
    const weekday = obj.weekday, hour = obj.hour, minute = obj.minute;
    if (typeof weekday !== "number" || !Number.isSafeInteger(weekday) || weekday < 0 || weekday > 6 ||
      typeof hour !== "number" || !Number.isSafeInteger(hour) || hour < 0 || hour > 23 ||
      typeof minute !== "number" || !Number.isSafeInteger(minute) || minute < 0 || minute > 59) {
      throw new CompanyError("bad_request", "Invalid weekly schedule");
    }
    return Object.freeze({ kind: "weekly", weekday, hour, minute });
  }
  throw new CompanyError("bad_request", "Unknown routine schedule kind");
}

export function computeNextRunAt(schedule: RoutineSchedule, fromMs: number): number {
  if (schedule.kind === "interval") {
    return fromMs + schedule.everyMinutes * 60_000;
  }
  const base = new Date(fromMs);
  if (schedule.kind === "daily") {
    const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate(), schedule.hour, schedule.minute, 0, 0);
    if (candidate.getTime() <= fromMs) candidate.setDate(candidate.getDate() + 1);
    return candidate.getTime();
  }
  const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate(), schedule.hour, schedule.minute, 0, 0);
  const deltaDays = (schedule.weekday - candidate.getDay() + 7) % 7;
  candidate.setDate(candidate.getDate() + deltaDays);
  if (candidate.getTime() <= fromMs) candidate.setDate(candidate.getDate() + 7);
  return candidate.getTime();
}

function cleanOptionalId(value: unknown, max = 128): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new CompanyError("bad_request", "Invalid identifier");
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new CompanyError("bad_request", "Invalid identifier");
  }
  return trimmed;
}

export type RoutineSubmitter = (input: MessageInput) => Readonly<{ id: MessageId }>;
export type RoutineNotifier = (channelId: string, text: string, signal?: AbortSignal) => Promise<unknown>;
export type RoutineDeps = Readonly<{
  notifyChannel?: RoutineNotifier;
  onChatSettled?: (messageId: MessageId, listener: (event: ChatSettledEvent) => void) => () => void;
}>;

function cleanDetail(raw: string, max = 220): string {
  return raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function createRoutines(writer: Writer, store: CompanyStore, submitMessage: RoutineSubmitter, deps: RoutineDeps = {}) {
  let closed = false;
  const running = new Set<string>();
  const pendingUnsub = new Map<MessageId, () => void>();
  const notifyAbort = new AbortController();

  function filePath(): string {
    assertWriter(writer);
    return join(writer.root, "routines.json");
  }

  function loadAll(): StoredRoutine[] {
    const path = filePath();
    if (!existsSync(path)) return [];
    verifyChain(path);
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 2_097_152) {
      throw new CompanyError("integrity_error", "Invalid routines store");
    }
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed as StoredRoutine[];
  }

  function saveAll(items: readonly StoredRoutine[]): void {
    const path = filePath();
    verifyChain(path);
    if (existsSync(path)) {
      const st = lstatSync(path);
      if (st.isSymbolicLink() || !st.isFile()) throw new CompanyError("integrity_error", "Invalid routines file");
    }
    const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    verifyChain(tmp);
    writeFileSync(tmp, JSON.stringify(items, null, 2), { mode: 0o600 });
    try { renameSync(tmp, path); }
    catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  function toView(r: StoredRoutine): RoutineView {
    return Object.freeze({
      id: r.id,
      name: r.name,
      prompt: r.prompt,
      enabled: r.enabled,
      schedule: Object.freeze({ ...r.schedule }),
      targetRoleId: r.targetRoleId,
      notifyChannelId: r.notifyChannelId,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      lastRunAt: r.lastRunAt,
      nextRunAt: r.nextRunAt,
      lastStatus: r.lastStatus,
      history: Object.freeze(r.history.map(h => Object.freeze({ ...h }))),
    });
  }

  function isCompanyReady(): boolean {
    try { store.getCompany(); return true; }
    catch { return false; }
  }

  function list(): readonly RoutineView[] {
    return Object.freeze(loadAll().map(toView).sort((a, b) => b.updatedAt - a.updatedAt));
  }

  function put(input: RoutineInput): RoutineView {
    if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 120) {
      throw new CompanyError("bad_request", "Invalid routine name");
    }
    if (typeof input.prompt !== "string" || !input.prompt.trim() || input.prompt.trim().length > 8000) {
      throw new CompanyError("bad_request", "Invalid routine prompt");
    }
    if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
      throw new CompanyError("bad_request", "Invalid routine enabled flag");
    }
    const schedule = validateSchedule(input.schedule);
    const targetRoleId = cleanOptionalId(input.targetRoleId, 128) as RoleId | null;
    const notifyChannelId = cleanOptionalId(input.notifyChannelId, 64);
    if (targetRoleId && isCompanyReady()) {
      const targetRole = store.getRole(targetRoleId);
      if (targetRole.status !== "active") throw new CompanyError("conflict", "Target role is not active");
    }
    const items = loadAll();
    const now = Date.now();
    let id = input.id !== undefined ? input.id.trim() : "";
    if (id) {
      if (!ID_RE.test(id)) throw new CompanyError("bad_request", "Invalid routine id");
    } else {
      id = "rtn_" + randomBytes(8).toString("hex");
    }
    const idx = items.findIndex(r => r.id === id);
    if (idx < 0 && items.length >= MAX_ROUTINES) {
      throw new CompanyError("conflict", "Routine limit reached");
    }
    const existing = idx >= 0 ? items[idx]! : null;
    const enabled = input.enabled ?? existing?.enabled ?? true;
    const next: StoredRoutine = {
      id,
      name: input.name.trim(),
      prompt: input.prompt.trim(),
      enabled,
      schedule,
      targetRoleId,
      notifyChannelId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastRunAt: existing?.lastRunAt ?? null,
      nextRunAt: enabled ? computeNextRunAt(schedule, now) : null,
      lastStatus: existing?.lastStatus ?? "idle",
      history: existing ? existing.history.slice(0, MAX_HISTORY) : [],
    };
    if (idx >= 0) items[idx] = next;
    else items.unshift(next);
    saveAll(items);
    return toView(next);
  }

  function toggle(id: string, enabled: boolean): RoutineView {
    if (typeof id !== "string" || !ID_RE.test(id) || typeof enabled !== "boolean") {
      throw new CompanyError("bad_request", "Invalid routine toggle");
    }
    const items = loadAll();
    const item = items.find(r => r.id === id);
    if (!item) throw new CompanyError("not_found", "Unknown routine");
    const now = Date.now();
    item.enabled = enabled;
    item.updatedAt = now;
    item.nextRunAt = enabled ? computeNextRunAt(item.schedule, now) : null;
    saveAll(items);
    return toView(item);
  }

  function remove(id: string): Readonly<{ id: string; removed: true }> {
    if (typeof id !== "string" || !ID_RE.test(id)) throw new CompanyError("bad_request", "Invalid routine id");
    const items = loadAll();
    const next = items.filter(r => r.id !== id);
    if (next.length === items.length) throw new CompanyError("not_found", "Unknown routine");
    saveAll(next);
    return Object.freeze({ id, removed: true });
  }

  async function handleSettled(routineId: string, runAt: number, event: ChatSettledEvent): Promise<void> {
    pendingUnsub.delete(event.messageId);
    if (closed) return;
    let notifyTarget: { channelId: string; name: string } | null = null;
    try {
      const items = loadAll();
      const item = items.find(r => r.id === routineId);
      if (!item) return;
      const preview = event.status === "ok"
        ? cleanDetail(event.text ?? "", 120)
        : cleanDetail(event.error ?? "execution_failed", 120);
      const baseDetail = event.status === "ok"
        ? (preview ? `执行成功：${preview}` : "执行成功")
        : `执行失败：${preview || "execution_failed"}`;
      const idx = item.history.findIndex(h => h.messageId === event.messageId || h.runAt === runAt);
      if (idx >= 0) {
        const cur = item.history[idx]!;
        item.history[idx] = { ...cur, status: event.status, detail: baseDetail };
      } else {
        item.history = [{ runAt, status: event.status, messageId: event.messageId, detail: baseDetail }, ...item.history]
          .slice(0, MAX_HISTORY);
      }
      item.lastStatus = event.status;
      item.updatedAt = Date.now();
      saveAll(items);
      if (item.notifyChannelId && deps.notifyChannel) {
        notifyTarget = { channelId: item.notifyChannelId, name: item.name };
      }
    } catch {
      return;
    }
    if (!notifyTarget || !deps.notifyChannel || closed) return;
    const body = event.status === "ok"
      ? (event.text?.trim() || "（无文本回复）")
      : `执行失败（${event.error ?? "execution_failed"}）`;
    const payload = `【定时任务：${notifyTarget.name}】\n${body}`.slice(0, 3800);
    let suffix = "；已推送通知渠道";
    try {
      await deps.notifyChannel(notifyTarget.channelId, payload, notifyAbort.signal);
    } catch (error) {
      const code = error instanceof RuntimeError || error instanceof CompanyError ? error.code : "unavailable";
      suffix = `；渠道推送失败：${code}`;
    }
    if (closed) return;
    try {
      const items = loadAll();
      const item = items.find(r => r.id === routineId);
      if (!item) return;
      const idx = item.history.findIndex(h => h.messageId === event.messageId || h.runAt === runAt);
      if (idx >= 0) {
        const cur = item.history[idx]!;
        item.history[idx] = { ...cur, detail: cleanDetail(`${cur.detail}${suffix}`, 240) };
        item.updatedAt = Date.now();
        saveAll(items);
      }
    } catch { /* ignore late shutdown store failure */ }
  }

  function trigger(id: string, manual: boolean): RoutineRunResult {
    if (closed) throw new CompanyError("unavailable", "Host closing");
    if (typeof id !== "string" || !ID_RE.test(id)) throw new CompanyError("bad_request", "Invalid routine id");
    const items = loadAll();
    const item = items.find(r => r.id === id);
    if (!item) throw new CompanyError("not_found", "Unknown routine");
    if (running.has(id)) throw new CompanyError("busy", "Routine already triggering");
    running.add(id);
    const runAt = Date.now();
    let messageId: MessageId | null = null;
    let status: "ok" | "error" = "ok";
    let detail = manual ? "已手动触发执行" : "已按计划自动触发执行";
    try {
      if (!isCompanyReady()) throw new CompanyError("conflict", "Company not initialized");
      const msg = submitMessage({
        clientId: `routine-${item.id}-${runAt}-${randomBytes(4).toString("hex")}`,
        content: item.prompt,
        ...(item.targetRoleId ? { targetRoleId: item.targetRoleId } : {}),
      });
      messageId = msg.id;
    } catch (error) {
      status = "error";
      detail = error instanceof CompanyError ? error.message.slice(0, 160) : "触发失败";
      if (manual) {
        item.lastRunAt = runAt;
        item.lastStatus = "error";
        item.updatedAt = runAt;
        item.history = [{ runAt, status: "error" as const, messageId: null, detail }, ...item.history].slice(0, MAX_HISTORY);
        saveAll(items);
        throw error;
      }
    } finally {
      running.delete(id);
    }
    item.lastRunAt = runAt;
    item.lastStatus = status;
    item.updatedAt = runAt;
    if (item.enabled) item.nextRunAt = computeNextRunAt(item.schedule, runAt);
    item.history = [{ runAt, status, messageId, detail }, ...item.history].slice(0, MAX_HISTORY);
    saveAll(items);
    if (messageId && deps.onChatSettled) {
      const unsub = deps.onChatSettled(messageId, event => { void handleSettled(item.id, runAt, event); });
      pendingUnsub.set(messageId, unsub);
    }
    return Object.freeze({ routine: toView(item), messageId });
  }

  function tick() {
    if (closed || !isCompanyReady()) return;
    let items: StoredRoutine[];
    try { items = loadAll(); } catch { return; }
    const now = Date.now();
    for (const item of items) {
      if (closed) break;
      if (!item.enabled || item.nextRunAt === null || item.nextRunAt > now || running.has(item.id)) continue;
      try { trigger(item.id, false); } catch { /* recorded inside trigger */ }
    }
  }

  const timer = setInterval(tick, TICK_INTERVAL_MS);
  timer.unref();

  function close() {
    closed = true;
    clearInterval(timer);
    notifyAbort.abort();
    for (const unsub of pendingUnsub.values()) unsub();
    pendingUnsub.clear();
  }

  return Object.freeze({ list, put, toggle, remove, runNow: (id: string) => trigger(id, true), close });
}
export type RoutinesService = ReturnType<typeof createRoutines>;

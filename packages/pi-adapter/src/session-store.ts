import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildSessionContext, parseSessionEntries, SessionManager } from "@earendil-works/pi-coding-agent";
import type { SegmentId, SegmentSummary } from "../../contracts/src/index.ts";
import { below, verifyChain, type Writer } from "../../platform/src/index.ts";
import { RuntimeError, type PriorDialogTurn } from "../../runtime/src/index.ts";

const MAX_TITLE_LEN = 80;
const MAX_PREVIEW_LEN = 160;
const MAX_SUMMARY_BYTES = 24_576;
const SEGMENT_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const DEFAULT_TITLE = "新话题";
const PSEUDO_TOOL_LINE_RE = /\[Archived tool records|调用参数原文[:：]|等待你的回复[，,]\s*你可以考虑是否需要继续调用工具/i;

function sanitizeHistoryText(raw: string): string {
  return raw.split(/\r?\n/).filter(line => !PSEUDO_TOOL_LINE_RE.test(line)).join("\n").trim();
}

type SegmentRecord = {
  id: SegmentId;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  lastPreview: string;
};

type SessionIndex = {
  activeId: SegmentId | null;
  segments: SegmentRecord[];
};

export type SessionFileTarget = Readonly<{ filePath: string; sessionsDir: string }>;

type RecordTurnOptions = {
  appendJsonl?: boolean; cwd?: string; assistantLabel?: string; indexEntry?: boolean;
  toolConclusions?: readonly string[];
};

export interface PiSessionStore {
  readonly sessionsDir: string;
  list(activeId?: SegmentId | null): readonly SegmentSummary[];
  ensure(segmentId: SegmentId, title?: string): SegmentSummary;
  create(segmentId: SegmentId, title?: string): SegmentSummary;
  select(segmentId: SegmentId, allowImplicit?: boolean): SegmentSummary;
  rename(segmentId: SegmentId, title: string): SegmentSummary;
  remove(segmentId: SegmentId): Readonly<{ id: SegmentId; removed: true }>;
  activeId(fallback?: SegmentId | null): SegmentId | null;
  sessionTarget(segmentId: SegmentId): SessionFileTarget;
  recordTurn(segmentId: SegmentId, userText: string, assistantText: string,
    options?: RecordTurnOptions): void;
  historyTurns(segmentId: SegmentId, maxBytes?: number): readonly PriorDialogTurn[];
  historySummary(segmentId: SegmentId, maxBytes?: number): string;
}

function validSegmentId(id: unknown): id is SegmentId {
  return typeof id === "string" && SEGMENT_ID_RE.test(id);
}

function cleanText(raw: string, maxLen: number): string {
  return raw.replace(/[\p{Cc}\p{Cf}\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function conclusionSuffix(conclusions: readonly string[] = []): string {
  const lines = ["[本轮关键结论]"];
  for (const conclusion of conclusions) {
    const line = cleanText(conclusion, 900);
    if (line) lines.push(line);
    if (lines.length === 8) break;
  }
  if (lines.length === 1) return "";
  return `\n\n${lines.join("\n").slice(0, 900).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}`;
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && "type" in block && block.type === "text" && "text" in block && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n");
}

function extractUserDisplay(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "request" in parsed && typeof parsed.request === "string") {
      return parsed.request;
    }
  } catch { /* raw plain text */ }
  return raw;
}

export function createPiSessionStore(writer: Pick<Writer, "root">): PiSessionStore {
  const sessionsDir = join(writer.root, "pi-sessions");
  const indexPath = join(sessionsDir, "index.json");

  function ensureDir() {
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    verifyChain(sessionsDir);
    const st = lstatSync(sessionsDir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new RuntimeError("invalid_sessions_dir", "integrity_error");
  }

  function loadIndex(): SessionIndex {
    if (!existsSync(indexPath)) return { activeId: null, segments: [] };
    verifyChain(indexPath);
    const st = lstatSync(indexPath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 2_097_152) {
      throw new RuntimeError("invalid_sessions_index", "integrity_error");
    }
    const raw: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
    if (!raw || typeof raw !== "object" || !Array.isArray((raw as SessionIndex).segments)) {
      return { activeId: null, segments: [] };
    }
    const parsed = raw as SessionIndex;
    const segments: SegmentRecord[] = [];
    for (const row of parsed.segments) {
      if (!row || typeof row !== "object" || !validSegmentId(row.id)) continue;
      segments.push({
        id: row.id,
        title: typeof row.title === "string" && row.title.trim() ? row.title.trim().slice(0, MAX_TITLE_LEN) : DEFAULT_TITLE,
        createdAt: typeof row.createdAt === "number" && Number.isFinite(row.createdAt) ? row.createdAt : Date.now(),
        updatedAt: typeof row.updatedAt === "number" && Number.isFinite(row.updatedAt) ? row.updatedAt : Date.now(),
        messageCount: typeof row.messageCount === "number" && Number.isSafeInteger(row.messageCount) && row.messageCount >= 0 ? row.messageCount : 0,
        lastPreview: typeof row.lastPreview === "string" ? row.lastPreview.slice(0, MAX_PREVIEW_LEN) : "",
      });
    }
    const activeId = validSegmentId(parsed.activeId) ? parsed.activeId : (segments[0]?.id ?? null);
    return { activeId, segments };
  }

  function saveIndex(index: SessionIndex) {
    ensureDir();
    const tmp = join(sessionsDir, `.index-${randomBytes(6).toString("hex")}.tmp`);
    verifyChain(tmp);
    writeFileSync(tmp, JSON.stringify(index, null, 2), { mode: 0o600 });
    try {
      renameSync(tmp, indexPath);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  function toSummary(rec: SegmentRecord, currentActive: SegmentId | null): SegmentSummary {
    return Object.freeze({
      id: rec.id,
      title: rec.title,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      messageCount: rec.messageCount,
      lastPreview: rec.lastPreview,
      active: rec.id === currentActive,
    });
  }

  function list(activeOverride?: SegmentId | null): readonly SegmentSummary[] {
    const index = loadIndex();
    const currentActive = (activeOverride && validSegmentId(activeOverride)) ? activeOverride : index.activeId;
    const rows = [...index.segments];
    if (currentActive && !rows.some(r => r.id === currentActive)) {
      const now = Date.now();
      rows.unshift({
        id: currentActive,
        title: "当前对话",
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
        lastPreview: "",
      });
    }
    rows.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
    return Object.freeze(rows.map(r => toSummary(r, currentActive)));
  }

  function ensure(segmentId: SegmentId, title?: string): SegmentSummary {
    if (!validSegmentId(segmentId)) throw new RuntimeError("invalid_segment", "bad_request");
    const index = loadIndex();
    let rec = index.segments.find(s => s.id === segmentId);
    if (!rec) {
      const now = Date.now();
      rec = {
        id: segmentId,
        title: title ? (cleanText(title, MAX_TITLE_LEN) || DEFAULT_TITLE) : DEFAULT_TITLE,
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
        lastPreview: "",
      };
      index.segments.push(rec);
      if (!index.activeId) index.activeId = segmentId;
      saveIndex(index);
    }
    return toSummary(rec, index.activeId);
  }

  function create(segmentId: SegmentId, title?: string): SegmentSummary {
    if (!validSegmentId(segmentId)) throw new RuntimeError("invalid_segment", "bad_request");
    const index = loadIndex();
    const now = Date.now();
    const clean = title !== undefined ? cleanText(title, MAX_TITLE_LEN) : "";
    let rec = index.segments.find(s => s.id === segmentId);
    if (!rec) {
      rec = {
        id: segmentId,
        title: clean || DEFAULT_TITLE,
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
        lastPreview: "",
      };
      index.segments.push(rec);
    } else if (clean) {
      rec.title = clean;
      rec.updatedAt = now;
    }
    index.activeId = segmentId;
    saveIndex(index);
    return toSummary(rec, index.activeId);
  }

  function select(segmentId: SegmentId, allowImplicit = false): SegmentSummary {
    if (!validSegmentId(segmentId)) throw new RuntimeError("invalid_segment", "bad_request");
    const index = loadIndex();
    let rec = index.segments.find(s => s.id === segmentId);
    if (!rec) {
      if (!allowImplicit) throw new RuntimeError("segment_not_found", "not_found");
      const now = Date.now();
      rec = { id: segmentId, title: "当前对话", createdAt: now, updatedAt: now, messageCount: 0, lastPreview: "" };
      index.segments.push(rec);
    }
    index.activeId = segmentId;
    saveIndex(index);
    return toSummary(rec, index.activeId);
  }

  function rename(segmentId: SegmentId, title: string): SegmentSummary {
    if (!validSegmentId(segmentId)) throw new RuntimeError("invalid_segment", "bad_request");
    if (typeof title !== "string") throw new RuntimeError("invalid_title", "bad_request");
    const clean = cleanText(title, MAX_TITLE_LEN);
    if (!clean) throw new RuntimeError("invalid_title", "bad_request");
    const index = loadIndex();
    const rec = index.segments.find(s => s.id === segmentId);
    if (!rec) throw new RuntimeError("segment_not_found", "not_found");
    rec.title = clean;
    rec.updatedAt = Date.now();
    saveIndex(index);
    return toSummary(rec, index.activeId);
  }

  function remove(segmentId: SegmentId): Readonly<{ id: SegmentId; removed: true }> {
    if (!validSegmentId(segmentId)) throw new RuntimeError("invalid_segment", "bad_request");
    const index = loadIndex();
    const next = index.segments.filter(s => s.id !== segmentId);
    if (next.length === index.segments.length) throw new RuntimeError("segment_not_found", "not_found");
    index.segments = next;
    if (index.activeId === segmentId) {
      const sorted = [...next].sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
      index.activeId = sorted[0]?.id ?? null;
    }
    saveIndex(index);
    const filePath = join(sessionsDir, `${segmentId}.jsonl`);
    if (existsSync(filePath) && below(sessionsDir, filePath)) {
      try {
        verifyChain(filePath);
        const st = lstatSync(filePath);
        if (!st.isSymbolicLink() && st.isFile()) unlinkSync(filePath);
      } catch { /* ignore unremovable orphan file */ }
    }
    return Object.freeze({ id: segmentId, removed: true });
  }

  function activeId(fallback?: SegmentId | null): SegmentId | null {
    const index = loadIndex();
    return index.activeId ?? fallback ?? null;
  }

  function sessionTarget(segmentId: SegmentId): SessionFileTarget {
    if (!validSegmentId(segmentId)) throw new RuntimeError("invalid_segment", "bad_request");
    ensureDir();
    const filePath = join(sessionsDir, `${segmentId}.jsonl`);
    if (!below(sessionsDir, filePath)) throw new RuntimeError("invalid_segment", "denied");
    verifyChain(filePath);
    return Object.freeze({ filePath, sessionsDir });
  }

  function recordTurn(segmentId: SegmentId, userText: string, assistantText: string,
    options?: RecordTurnOptions): void {
    if (!validSegmentId(segmentId)) return;
    const now = Date.now();
    const cleanUser = cleanText(userText, MAX_PREVIEW_LEN);
    const cleanAssistant = cleanText(assistantText, MAX_PREVIEW_LEN);
    const shouldIndex = options?.indexEntry !== false && !segmentId.startsWith("direct-");
    if (shouldIndex) {
      const index = loadIndex();
      let rec = index.segments.find(s => s.id === segmentId);
      if (!rec) {
        rec = { id: segmentId, title: DEFAULT_TITLE, createdAt: now, updatedAt: now, messageCount: 0, lastPreview: "" };
        index.segments.push(rec);
      }
      if ((rec.title === DEFAULT_TITLE || rec.title === "当前对话") && cleanUser) {
        rec.title = cleanUser.slice(0, 36);
      }
      rec.updatedAt = now;
      rec.messageCount += 2;
      rec.lastPreview = cleanAssistant || cleanUser || rec.lastPreview;
      index.activeId = segmentId;
      saveIndex(index);
    }

    // Compact turn text is always persisted here so Pi SDK stays inMemory without bloating JSONL.
    if (cleanUser || cleanAssistant) {
      const target = sessionTarget(segmentId);
      const sm = SessionManager.open(target.filePath, target.sessionsDir, options?.cwd ?? writer.root);
      const speaker = options?.assistantLabel ? (cleanText(options.assistantLabel, 40) || "派司") : "派司";
      if (userText.trim()) {
        const clippedUser = Buffer.byteLength(userText, "utf8") <= MAX_SUMMARY_BYTES
          ? userText : Buffer.from(userText, "utf8").subarray(0, MAX_SUMMARY_BYTES).toString("utf8");
        sm.appendMessage({ role: "user", content: clippedUser, timestamp: now });
      }
      if (assistantText.trim()) {
        const suffix = conclusionSuffix(options?.toolConclusions);
        const budget = MAX_SUMMARY_BYTES - Buffer.byteLength(suffix, "utf8");
        const clippedAssistant = Buffer.byteLength(assistantText, "utf8") <= budget
          ? assistantText : Buffer.from(assistantText, "utf8").subarray(0, budget).toString("utf8");
        sm.appendMessage({
          role: "assistant",
          content: [{ type: "text", text: suffix ? clippedAssistant.trimEnd() + suffix : clippedAssistant }],
          api: "openai-completions",
          provider: "pios-turn",
          model: speaker,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop",
          timestamp: now + 1,
        });
      }
    }
  }

  function historySummary(segmentId: SegmentId, maxBytes = MAX_SUMMARY_BYTES): string {
    if (!validSegmentId(segmentId)) return "";
    const filePath = join(sessionsDir, `${segmentId}.jsonl`);
    if (!existsSync(filePath)) return "";
    try {
      verifyChain(filePath);
      const st = lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > 8 * 1024 * 1024) return "";
      const entries = parseSessionEntries(readFileSync(filePath, "utf8"));
      const sessionEntries = entries.filter((e): e is Exclude<typeof e, { type: "session" }> => e.type !== "session");
      if (!sessionEntries.length) return "";
      const ctx = buildSessionContext(sessionEntries);
      const lines: string[] = [];
      for (const msg of ctx.messages) {
        if (msg.role === "compactionSummary" && "summary" in msg && typeof msg.summary === "string") {
          const cleaned = sanitizeHistoryText(msg.summary);
          if (cleaned) lines.push(`[先前对话摘要] ${cleaned}`);
        } else if (msg.role === "user") {
          const text = sanitizeHistoryText(extractUserDisplay(extractMessageText(msg.content)));
          if (text) lines.push(`用户: ${text}`);
        } else if (msg.role === "assistant") {
          const text = sanitizeHistoryText(extractMessageText(msg.content));
          const speaker = ("provider" in msg && msg.provider === "pios-turn" && "model" in msg &&
            typeof msg.model === "string" && msg.model.trim()) ? (cleanText(msg.model, 40) || "派司") : "派司";
          if (text) lines.push(`${speaker}: ${text}`);
        }
      }
      if (!lines.length) return "";
      const kept: string[] = [];
      let bytes = 0;
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]!;
        const size = Buffer.byteLength(line, "utf8") + 1;
        if (bytes + size > maxBytes) {
          if (!kept.length && maxBytes > 64) {
            kept.push(Buffer.from(line, "utf8").subarray(0, maxBytes - 16).toString("utf8"));
          }
          break;
        }
        kept.unshift(line);
        bytes += size;
      }
      return kept.join("\n");
    } catch {
      return "";
    }
  }

  function historyTurns(segmentId: SegmentId, maxBytes = MAX_SUMMARY_BYTES): readonly PriorDialogTurn[] {
    if (!validSegmentId(segmentId) || !Number.isFinite(maxBytes) || maxBytes < 1) return [];
    const filePath = join(sessionsDir, `${segmentId}.jsonl`);
    try {
      verifyChain(filePath);
      const st = lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > 8 * 1024 * 1024) return [];
      const entries = parseSessionEntries(readFileSync(filePath, "utf8"));
      const sessionEntries = entries.filter((e): e is Exclude<typeof e, { type: "session" }> => e.type !== "session");
      const pairs: [PriorDialogTurn, PriorDialogTurn][] = [];
      let pending = "";
      for (const msg of buildSessionContext(sessionEntries).messages) {
        if (msg.role === "user") {
          pending = sanitizeHistoryText(extractUserDisplay(extractMessageText(msg.content)));
        } else if (msg.role === "assistant" && msg.stopReason !== "toolUse") {
          const answer = sanitizeHistoryText(extractMessageText(msg.content));
          if (pending && answer && (msg.stopReason === "stop" || msg.stopReason === "length"))
            pairs.push([{ role: "user", text: pending }, { role: "assistant", text: answer }]);
          pending = "";
        }
      }
      const limit = Math.min(MAX_SUMMARY_BYTES, Math.floor(maxBytes));
      let bytes = 2, start = pairs.length; // JSON array framing; count escaped text and roles too.
      while (start > 0) {
        const pair = pairs[start - 1]!;
        const size = Buffer.byteLength(JSON.stringify(pair), "utf8") - (start === pairs.length ? 2 : 1);
        if (bytes + size > limit) break;
        bytes += size;
        start--;
      }
      return pairs.slice(start).flat();
    } catch {
      return [];
    }
  }

  return Object.freeze({
    sessionsDir, list, ensure, create, select, rename, remove, activeId, sessionTarget, recordTurn, historyTurns, historySummary,
  });
}

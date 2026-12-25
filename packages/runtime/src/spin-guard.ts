import { createHash } from "node:crypto";
import { RuntimeError, type Obj } from "./guard.ts";
import type { ToolReply } from "./protocol.ts";
import { isReadOnlyBashCommand } from "./read-only-bash.ts";

export const SPIN_LIMITS = Object.freeze({
  identicalCalls: 5,
  identicalFailures: 3,
  consecutiveFailures: 6,
  failureWindow: 12,
  oscillationCycles: 3,
  maxSignatureChars: 2048,
  pollWindow: 40,
  pollRepeats: 5,
  redundantReadStreak: 18,
  noveltyWindow: 8,
  noveltyMinLines: 20,
  redundantLineRatio: 0.8,
  minLineChars: 24,
  maxSeenLines: 10_000,
});

export const SPIN_WARN_LIMITS = Object.freeze({
  identicalCalls: 3, identicalFailures: 2, consecutiveFailures: 4, pollRepeats: 3, redundantReadStreak: 12,
});
export type SpinWarningKind = keyof typeof SPIN_WARN_LIMITS;
export type SpinWarning = Readonly<{ level: "yellow"; kind: SpinWarningKind; message: string; hint: string; current: number; limit: number }>;
const warningMessages: Record<SpinWarningKind, string> = {
  identicalCalls: "连续重复调用且结果未变", identicalFailures: "同一工具调用反复失败", consecutiveFailures: "工具调用连续失败",
  pollRepeats: "反复轮询但结果没有变化", redundantReadStreak: "连续只读且没有获得足够新信息",
};

const IDENTICAL_REPEAT_MSG =
  "连续 5 次重复调用完全相同的工具与参数且结果无任何变化，疑似原地打转，已自动停止并通知上级核查";
const IDENTICAL_FAILURE_MSG =
  "同一工具调用连续 3 次失败仍重复尝试，已自动停止并交由上级处理";
const WINDOW_FAILURE_MSG =
  "近期 12 次工具调用内同一调用已失败 3 次，疑似反复碰壁无进展，已自动停止并交由上级处理";
const OSCILLATION_MSG =
  "连续 3 轮在两个相同工具调用间来回反复且结果无变化，疑似原地打转，已自动停止并通知上级核查";
const ERROR_LOOP_MSG =
  "连续 6 次工具调用均失败，疑似陷入死循环，已自动暂停并通知上级核查";
const WINDOW_POLL_MSG =
  "近 40 次工具调用内反复 5 次执行完全相同的查询且结果毫无变化，疑似原地打转，已自动停止并通知上级核查";
const REDUNDANT_READ_MSG =
  "连续多次只读操作反复翻看已读过的重复内容且无新进展，疑似陷入空转，已自动停止并通知上级核查";

const STATIC_READ_ONLY_TOOLS = new Set([
  "read", "grep", "find", "ls", "pi.read", "pi.grep", "pi.find", "pi.ls", "pi.attachment.read",
  "artifact.read", "workspace.list", "workspace.read", "department.view", "mission.view", "task.view",
  "pi.missions.list", "pi.mission.inspect", "pi.chat.history", "pi.memory.recall", "subagent_list", "history_read",
]);

const MAX_SIG_TRACKING = 512;
const MAX_TRAVERSE_DEPTH = 12;
const MAX_TRAVERSE_NODES = 1024;
const MAX_TRAVERSE_CHARS = 131_072;
const MIN_NOVELTY_SAMPLES = 6;

function spinError(reason: "tool_spin" | "tool_error_loop", detail: string): RuntimeError {
  const err = new RuntimeError(reason, "conflict");
  err.message = detail;
  return err;
}

function isPlainObject(value: unknown): value is Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function normalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (!isPlainObject(value)) return value;
  const sorted: Obj = {};
  for (const key of Object.keys(value).sort()) sorted[key] = normalizeValue(value[key]);
  return sorted;
}

export function stableJson(value: unknown, maxChars = SPIN_LIMITS.maxSignatureChars): string {
  const raw = JSON.stringify(normalizeValue(value)) ?? "null";
  if (raw.length <= maxChars) return raw;
  const digest = createHash("sha256").update(raw).digest("hex");
  const prefixLen = Math.max(0, maxChars - digest.length - 1);
  return `${raw.slice(0, prefixLen)}#${digest}`;
}

export function toolSignature(tool: string, args: unknown): string {
  return `${tool}:${stableJson(args)}`;
}

export function isToolFailureResult(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  if (value.ok === true) return false;
  if (value.denied === true || value.ok === false) return true;
  if (typeof value.exitCode === "number" && value.exitCode !== 0) return true;
  if (typeof value.code === "string" && typeof value.error === "string" && value.error.length > 0) return true;
  if (typeof value.error === "string" && value.error.trim().length > 0) return true;
  return false;
}

function resultDigest(value: unknown): string {
  const raw = JSON.stringify(normalizeValue(value)) ?? "null";
  return createHash("sha256").update(raw).digest("hex");
}

function lineDigest(line: string): string {
  return createHash("sha256").update(line).digest("hex").slice(0, 16);
}

export function isReadOnlyToolCall(tool: string, args: unknown): boolean {
  const name = tool.replaceAll("__", ".");
  if (STATIC_READ_ONLY_TOOLS.has(name)) return true;
  if (name === "bash" || name === "pi.bash") {
    if (!isPlainObject(args)) return false;
    const cmd = typeof args.command === "string" ? args.command
      : typeof args.cmd === "string" ? args.cmd : "";
    return isReadOnlyBashCommand(cmd);
  }
  return false;
}

function collectStringLeaves(value: unknown, out: string[], budget: { nodes: number; chars: number }, depth = 0): void {
  if (depth > MAX_TRAVERSE_DEPTH || budget.nodes >= MAX_TRAVERSE_NODES || budget.chars >= MAX_TRAVERSE_CHARS || value == null) {
    return;
  }
  budget.nodes++;
  if (typeof value === "string") {
    const remain = MAX_TRAVERSE_CHARS - budget.chars;
    const slice = value.length <= remain ? value : value.slice(0, remain);
    budget.chars += slice.length;
    if (slice) out.push(slice);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (budget.nodes >= MAX_TRAVERSE_NODES || budget.chars >= MAX_TRAVERSE_CHARS) break;
      collectStringLeaves(item, out, budget, depth + 1);
    }
    return;
  }
  if (typeof value === "object") {
    for (const item of Object.values(value as Obj)) {
      if (budget.nodes >= MAX_TRAVERSE_NODES || budget.chars >= MAX_TRAVERSE_CHARS) break;
      collectStringLeaves(item, out, budget, depth + 1);
    }
  }
}

export function createSpinGuard() {
  let lastSig: string | null = null;
  let lastResultDigest: string | null = null;
  let identicalNoProgressStreak = 0;
  let identicalFailureStreak = 0;
  let consecutiveFailures = 0;
  let noProgressReadStreak = 0;
  const recentWindow: { sig: string; failed: boolean }[] = [];
  const recentProgress: string[] = [];
  const recentNoProgress: string[] = [];
  const sigReadOnly = new Map<string, boolean>();
  const seenLines = new Set<string>();
  const recentReadStats: { total: number; dup: number }[] = [];

  const warned = new Set<SpinWarningKind>();
  function warn(kind: SpinWarningKind, current: number): SpinWarning | null {
    if (current < SPIN_WARN_LIMITS[kind] || warned.has(kind)) return null;
    warned.add(kind);
    return { level: "yellow", kind, current, limit: SPIN_LIMITS[kind], message: warningMessages[kind],
      hint: "停止重复查询；现在实施已确定的修改、提交成果，或报告具体阻塞。" };
  }

  function pushWindow(sig: string, failed: boolean): number {
    if (!failed) {
      for (const entry of recentWindow) {
        if (entry.sig === sig && entry.failed) entry.failed = false;
      }
    }
    if (recentWindow.length >= SPIN_LIMITS.failureWindow) recentWindow.shift();
    recentWindow.push({ sig, failed });
    if (!failed) return 0;
    let count = 0;
    for (const entry of recentWindow) if (entry.failed && entry.sig === sig) count++;
    return count;
  }

  function before(tool: string, args: unknown): string {
    const sig = toolSignature(tool, args);
    sigReadOnly.delete(sig);
    if (sigReadOnly.size >= MAX_SIG_TRACKING) {
      const oldest = sigReadOnly.keys().next().value;
      if (oldest !== undefined) sigReadOnly.delete(oldest);
    }
    sigReadOnly.set(sig, isReadOnlyToolCall(tool, args));
    return sig;
  }

  function recordFailure(sig: string): SpinWarning | null {
    consecutiveFailures++;
    if (sig === lastSig) {
      identicalFailureStreak++;
    } else {
      lastSig = sig;
      identicalFailureStreak = 1;
    }
    lastResultDigest = null;
    identicalNoProgressStreak = 0;
    warned.delete("identicalCalls");
    recentProgress.length = 0;
    const windowFailures = pushWindow(sig, true);
    if (identicalFailureStreak >= SPIN_LIMITS.identicalFailures) {
      throw spinError("tool_spin", IDENTICAL_FAILURE_MSG);
    }
    if (windowFailures >= SPIN_LIMITS.identicalFailures) {
      throw spinError("tool_spin", WINDOW_FAILURE_MSG);
    }
    if (consecutiveFailures >= SPIN_LIMITS.consecutiveFailures) {
      throw spinError("tool_error_loop", ERROR_LOOP_MSG);
    }
    return warn("identicalFailures", Math.max(identicalFailureStreak, windowFailures)) ?? warn("consecutiveFailures", consecutiveFailures);
  }

  function recordReadNovelty(value: unknown): number {
    const chunks: string[] = [];
    collectStringLeaves(value, chunks, { nodes: 0, chars: 0 });
    let total = 0;
    let dup = 0;
    const fresh = new Set<string>();
    for (const chunk of chunks) {
      for (const rawLine of chunk.split(/\r?\n/)) {
        const line = rawLine.trim().replace(/\s+/g, " ");
        if (line.length < SPIN_LIMITS.minLineChars) continue;
        total++;
        const hash = lineDigest(line);
        if (seenLines.has(hash)) dup++;
        else fresh.add(hash);
      }
    }
    for (const hash of fresh) {
      if (seenLines.size >= SPIN_LIMITS.maxSeenLines) break;
      seenLines.add(hash);
    }
    if (total >= 4 && dup / total < 0.5) {
      noProgressReadStreak = 0;
      recentReadStats.length = 0;
    } else if (total === 0 || dup / total >= 0.5) {
      noProgressReadStreak++;
    }
    if (total > 0) {
      if (recentReadStats.length >= SPIN_LIMITS.noveltyWindow) recentReadStats.shift();
      recentReadStats.push({ total, dup });
    }
    if (noProgressReadStreak >= SPIN_WARN_LIMITS.redundantReadStreak && recentReadStats.length >= MIN_NOVELTY_SAMPLES) {
      let sumTotal = 0;
      let sumDup = 0;
      for (const stat of recentReadStats) {
        sumTotal += stat.total;
        sumDup += stat.dup;
      }
      if (sumTotal >= SPIN_LIMITS.noveltyMinLines && sumDup / sumTotal >= SPIN_LIMITS.redundantLineRatio) {
        if (noProgressReadStreak >= SPIN_LIMITS.redundantReadStreak) throw spinError("tool_spin", REDUNDANT_READ_MSG);
        return noProgressReadStreak;
      }
    }
    return 0;
  }

  function after(sig: string, reply: Pick<ToolReply, "terminal" | "value">): SpinWarning | null {
    if (reply.terminal) return null;
    if (isToolFailureResult(reply.value)) {
      return recordFailure(sig);
    }
    consecutiveFailures = 0;
    identicalFailureStreak = 0;
    pushWindow(sig, false);
    warned.delete("identicalFailures");
    warned.delete("consecutiveFailures");
    const digest = resultDigest(reply.value);
    const key = `${sig}\0${digest}`;
    if (sig === lastSig && digest === lastResultDigest) {
      identicalNoProgressStreak++;
    } else {
      warned.delete("identicalCalls");
      lastSig = sig;
      lastResultDigest = digest;
      identicalNoProgressStreak = 1;
    }
    if (identicalNoProgressStreak >= SPIN_LIMITS.identicalCalls) {
      throw spinError("tool_spin", IDENTICAL_REPEAT_MSG);
    }
    const pairLen = SPIN_LIMITS.oscillationCycles * 2;
    if (recentProgress.length >= pairLen) recentProgress.shift();
    recentProgress.push(key);
    if (recentProgress.length === pairLen) {
      const a = recentProgress[0], b = recentProgress[1];
      if (a !== b && recentProgress.every((v, idx) => v === (idx % 2 === 0 ? a : b))) {
        throw spinError("tool_spin", OSCILLATION_MSG);
      }
    }
    if (recentNoProgress.length >= SPIN_LIMITS.pollWindow) recentNoProgress.shift();
    recentNoProgress.push(key);
    let pollCount = 0;
    for (const entry of recentNoProgress) if (entry === key) pollCount++;
    if (pollCount >= SPIN_LIMITS.pollRepeats) {
      throw spinError("tool_spin", WINDOW_POLL_MSG);
    }
    let redundant = 0;
    if (sigReadOnly.get(sig)) {
      redundant = recordReadNovelty(reply.value);
    } else {
      noProgressReadStreak = 0;
      recentReadStats.length = 0;
      warned.delete("pollRepeats");
    }
    if (!redundant) warned.delete("redundantReadStreak");
    if (new Set(recentNoProgress).size === recentNoProgress.length) warned.delete("pollRepeats");
    return warn("identicalCalls", identicalNoProgressStreak) ?? warn("pollRepeats", pollCount) ?? warn("redundantReadStreak", redundant);
  }

  return Object.freeze({ before, after, recordFailure });
}

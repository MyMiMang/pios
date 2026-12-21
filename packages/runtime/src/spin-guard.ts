import { createHash } from "node:crypto";
import { RuntimeError, type Obj } from "./guard.ts";
import type { ToolReply } from "./protocol.ts";

export const SPIN_LIMITS = Object.freeze({
  identicalCalls: 5,
  identicalFailures: 3,
  consecutiveFailures: 6,
  failureWindow: 12,
  oscillationCycles: 3,
  maxSignatureChars: 2048,
});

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

export function createSpinGuard() {
  let lastSig: string | null = null;
  let lastResultDigest: string | null = null;
  let identicalNoProgressStreak = 0;
  let identicalFailureStreak = 0;
  let consecutiveFailures = 0;
  const recentWindow: { sig: string; failed: boolean }[] = [];
  const recentProgress: string[] = [];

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
    return toolSignature(tool, args);
  }

  function recordFailure(sig: string): void {
    consecutiveFailures++;
    if (sig === lastSig) {
      identicalFailureStreak++;
    } else {
      lastSig = sig;
      identicalFailureStreak = 1;
    }
    lastResultDigest = null;
    identicalNoProgressStreak = 0;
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
  }

  function after(sig: string, reply: Pick<ToolReply, "terminal" | "value">): void {
    if (reply.terminal) return;
    if (isToolFailureResult(reply.value)) {
      recordFailure(sig);
      return;
    }
    consecutiveFailures = 0;
    identicalFailureStreak = 0;
    pushWindow(sig, false);
    const digest = resultDigest(reply.value);
    if (sig === lastSig && digest === lastResultDigest) {
      identicalNoProgressStreak++;
    } else {
      lastSig = sig;
      lastResultDigest = digest;
      identicalNoProgressStreak = 1;
    }
    if (identicalNoProgressStreak >= SPIN_LIMITS.identicalCalls) {
      throw spinError("tool_spin", IDENTICAL_REPEAT_MSG);
    }
    const pairLen = SPIN_LIMITS.oscillationCycles * 2;
    if (recentProgress.length >= pairLen) recentProgress.shift();
    recentProgress.push(`${sig}\0${digest}`);
    if (recentProgress.length === pairLen) {
      const a = recentProgress[0], b = recentProgress[1];
      if (a !== b && recentProgress.every((v, idx) => v === (idx % 2 === 0 ? a : b))) {
        throw spinError("tool_spin", OSCILLATION_MSG);
      }
    }
  }

  return Object.freeze({ before, after, recordFailure });
}

import { readApiQuota } from "./api-quota.ts";
import type { IncomingHttpHeaders } from "node:http";
import timers from "node:timers/promises";
import { isParallelReadOnlyCall } from "../../contracts/src/index.ts";
import { ensure, RuntimeError, type Obj } from "./guard.ts";
import { continueDialog, projectToolImages, requestBody, startDialog, textMessage, type ToolImageHistory } from "./api-request.ts";
import { readTurn, type ApiTurn } from "./api-response.ts";
import { MAX_MODEL_CALLS, type AdapterIO, type ModelContext, type Perform, type ToolDialogResult, type ToolReply } from "./protocol.ts";
import { receive } from "./transport.ts";
import { validateArguments } from "./policy.ts";

export { continueDialog, startDialog, textMessage } from "./api-request.ts";
export type { ApiTurn } from "./api-response.ts";

const MAX_RETRIES = 4;
const RETRY_BASE_MS = [500, 1200, 2500, 4000] as const;
const MAX_CONTINUATIONS = 2;
const CONTINUATION_PROMPT = "请紧接刚才未写完的位置继续输出，不要重复前文。";
const RETRYABLE_REASONS = new Set([
  "upstream_unavailable", "transport_failed", "request_timeout", "incomplete_stream",
  "connection_reset", "socket_timeout",
]);

function backoffMs(attempt: number, retryAfterMs?: number | null) {
  if (typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.max(100, Math.min(retryAfterMs, 5_000));
  }
  const base = RETRY_BASE_MS[attempt] ?? RETRY_BASE_MS[RETRY_BASE_MS.length - 1]!;
  return base + Math.floor(Math.random() * 150);
}

type TurnRetryPolicy = Readonly<{ rateLimit?: boolean; markBoundary?: boolean }>;

/** Execute one bounded HTTP/SSE turn with proxy pinning and current-request output accounting. */
export async function executeDirectTurn(ctx: ModelContext, signal: AbortSignal, io: AdapterIO, dialog: Obj[], turn: number,
  retryPolicy: TurnRetryPolicy = {}): Promise<ApiTurn> {
  io.assertLive();
  const { url, headers, body } = requestBody(ctx, io, dialog);
  // Count each logical turn once outside transient retries so session.observed() stays aligned.
  io.dispatched(body.service_tier === "priority");
  const thinking = ctx.modelRoute.sent.thinking;
  const firstByteMs = io.timeoutMs >= 60_000
    ? thinking === "high" ? 240_000 : thinking === "xhigh" || thinking === "max" ? 420_000 : io.timeoutMs
    : io.timeoutMs;
  const timeout = { firstByteMs, idleMs: io.timeoutMs };
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    io.assertLive();
    const reader = readTurn(io, turn);
    let result: ApiTurn;
    const response: { headers?: IncomingHttpHeaders; status: number; at: number } = { status: 0, at: 0 };
    try {
      // Always pass the bound io.account.proxy unmodified; never bypass a fixed proxy.
      for await (const frame of receive(url, io.account.proxy, headers, body, signal, timeout, (status, headers) => {
        response.headers = headers; response.status = status; response.at = Date.now();
        if (status < 400) {
          const q = readApiQuota(headers, status, response.at);
          if (q.observation) io.account.observeQuota?.(q.observation, q.retryAfterMs, "rate_limited");
        }
      })) {
        reader.push(frame.event, frame.data);
        if (frame.event === "done") break;
      }
      result = reader.finish();
    } catch (error) {
      if (response.headers && error instanceof RuntimeError) {
        const exhausted = error.code === "quota_exhausted";
        const q = readApiQuota(response.headers, error.code === "rate_limited" ? 429 : response.status, response.at, exhausted);
        if (q.observation) io.account.observeQuota?.(q.observation, q.retryAfterMs === null ? error.retryAfterMs :
          Math.max(0, response.at + q.retryAfterMs - Date.now()), exhausted ? "quota_exhausted" : "rate_limited");
      }
      const beforeOutput = !signal.aborted && !io.terminal() && !reader.emitted();
      const retryable = beforeOutput && attempt < MAX_RETRIES && error instanceof RuntimeError &&
        (RETRYABLE_REASONS.has(error.reason) || (error.reason === "rate_limited" && retryPolicy.rateLimit !== false &&
          !io.hasBackupAccount?.()));
      if (!retryable) {
        if (beforeOutput && error instanceof RuntimeError && retryPolicy.markBoundary !== false) {
          io.assertLive();
          io.markRetryBoundary?.();
        }
        throw error;
      }
      io.activity?.();
      await timers.setTimeout(backoffMs(attempt, error.retryAfterMs), undefined, { signal });
      signal.throwIfAborted();
      io.assertLive();
      io.onTransportRetry?.(error.reason);
      continue;
    }
    io.observed(result.model, result.tier, result.usage);
    return result;
  }
}

function addUsage(previous: ApiTurn["usage"], next: ApiTurn["usage"]): ApiTurn["usage"] {
  const sum = (a: number | null, b: number | null) => a !== null && b !== null && Number.isSafeInteger(a + b) ? a + b : null;
  const cached = next.cachedInputTokens ?? previous.cachedInputTokens;
  const written = next.cacheWriteTokens ?? previous.cacheWriteTokens;
  return {
    inputTokens: sum(previous.inputTokens, next.inputTokens), outputTokens: sum(previous.outputTokens, next.outputTokens),
    ...(cached !== undefined ? { cachedInputTokens: sum(previous.cachedInputTokens ?? 0, next.cachedInputTokens ?? 0) } : {}),
    ...(written !== undefined ? { cacheWriteTokens: sum(previous.cacheWriteTokens ?? 0, next.cacheWriteTokens ?? 0) } : {}),
  };
}

/** Continue only proven text truncation. Tail requests cannot run tools or switch accounts. */
export async function continueTruncatedText(ctx: ModelContext, signal: AbortSignal, io: AdapterIO,
  dialog: readonly Obj[], first: ApiTurn, turn: number) {
  let result = first, tail = first.text, extraCalls = 0;
  if (!first.truncated || turn + 1 >= MAX_MODEL_CALLS) return { result, extraCalls };
  const kind = io.account.channel.kind;
  const history = [...dialog];
  while (result.truncated && result.text.length < 262_144 && extraCalls < MAX_CONTINUATIONS && turn + extraCalls + 1 < MAX_MODEL_CALLS) {
    history.push(textMessage(kind, "assistant", tail), textMessage(kind, "user", CONTINUATION_PROMPT));
    let dispatched = false;
    let next: ApiTurn;
    try {
      next = await executeDirectTurn(ctx, signal, {
        ...io, tools: [], delta() { io.activity?.(); },
        dispatched(priority) { io.dispatched(priority); dispatched = true; },
      }, history, turn + extraCalls + 1, { rateLimit: false, markBoundary: false });
    } catch (error) {
      signal.throwIfAborted();
      io.assertLive();
      if (!dispatched || !(error instanceof RuntimeError) || !(RETRYABLE_REASONS.has(error.reason) ||
        ["rate_limited", "quota_exhausted", "provider_rejected", "incomplete_response", "empty_response"].includes(error.reason))) throw error;
      // The optional tail failed: account for its request, but keep only text with a valid terminal frame.
      io.observed(null, null);
      extraCalls++;
      break;
    }
    extraCalls++;
    if (next.calls.length || result.text.length + next.text.length > 262_144) break;
    tail = next.text;
    io.delta(tail);
    result = { ...next, text: result.text + tail, usage: addUsage(result.usage, next.usage) };
  }
  return { result, extraCalls };
}

function dialogResult(reply: ToolReply): ToolDialogResult {
  return { text: JSON.stringify(reply.value) ?? "null", ...(reply.images?.length ? { images: reply.images } : {}) };
}

export const directApi: Perform = async (ctx, signal, io) => {
  const dialog = startDialog(io);
  const toolImages: ToolImageHistory = new Map();
  for (let turn = 0; turn < MAX_MODEL_CALLS; turn++) {
    // Bare Direct has no transferable checkpoint after dispatching any tool. It may reconnect
    // the same dialog on transient transport errors, but never resubmit a rate-limited tool follow-up.
    const wireDialog = projectToolImages(io.account.channel.kind, dialog, toolImages);
    const result = await executeDirectTurn(ctx, signal, io, wireDialog, turn, { rateLimit: turn === 0, markBoundary: turn === 0 });
    if (!result.calls.length) {
      const continued = await continueTruncatedText(ctx, signal, io, wireDialog, result, turn);
      turn += continued.extraCalls;
      if (turn + 1 >= MAX_MODEL_CALLS) return;
      const nudge = await io.beforeFinish?.();
      if (!nudge) return;
      const kind = io.account.channel.kind;
      dialog.push(textMessage(kind, "assistant", continued.result.text), textMessage(kind, "user", nudge));
      continue;
    }
    ensure(!ctx.oneShot && result.calls.every(c => io.tools.some(t => t.name === c.name)), "tool_denied", "denied");
    for (const call of result.calls) validateArguments(call.args);
    const results: ToolDialogResult[] = [];
    if (result.calls.length > 1 && result.calls.every(c => isParallelReadOnlyCall(c.name, c.args))) {
      // Drain sibling reads before releasing the attempt, including when one read fails.
      const outcomes = await Promise.all(result.calls.map(async call => {
        try { return { ok: true as const, reply: await io.tool(call.id, call.name, call.args) }; }
        catch (error) { return { ok: false as const, error }; }
      }));
      if (outcomes.some(outcome => outcome.ok && outcome.reply.terminal)) return;
      for (const outcome of outcomes) {
        if (!outcome.ok) throw outcome.error;
        results.push(dialogResult(outcome.reply));
      }
    } else for (const call of result.calls) {
      const reply = await io.tool(call.id, call.name, call.args);
      if (reply.terminal) return;
      results.push(dialogResult(reply));
    }
    continueDialog(io, dialog, result, results, toolImages);
  }
  throw new RuntimeError("turn_limit", "circuit_open");
};

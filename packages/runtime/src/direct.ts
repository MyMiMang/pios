import { setTimeout as sleep } from "node:timers/promises";
import { ensure, RuntimeError, type Obj } from "./guard.ts";
import { continueDialog, requestBody, startDialog } from "./api-request.ts";
import { readTurn, type ApiTurn } from "./api-response.ts";
import type { AdapterIO, ModelContext, Perform } from "./protocol.ts";
import { receive } from "./transport.ts";
import { validateArguments } from "./policy.ts";

export { continueDialog, startDialog } from "./api-request.ts";
export type { ApiTurn } from "./api-response.ts";

const MAX_RETRIES = 2;
const RETRY_BASE_MS = [400, 1200] as const;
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

/** Execute one bounded HTTP/SSE turn with proxy pinning, 5xx/disconnect reconnect, and observation accounting. */
export async function executeDirectTurn(ctx: ModelContext, signal: AbortSignal, io: AdapterIO, dialog: Obj[], turn: number): Promise<ApiTurn> {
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
    io.assertLive();
    const reader = readTurn(io, turn);
    try {
      // Always pass the bound io.account.proxy unmodified; never bypass a fixed proxy.
      for await (const frame of receive(url, io.account.proxy, headers, body, signal, timeout)) {
        reader.push(frame.event, frame.data);
        if (frame.event === "done") break;
      }
      const result = reader.finish();
      io.observed(result.model, result.tier, result.usage);
      return result;
    } catch (error) {
      const retryable = attempt < MAX_RETRIES && !signal.aborted && !io.terminal() && !reader.emitted() &&
        error instanceof RuntimeError && RETRYABLE_REASONS.has(error.reason);
      if (!retryable) throw error;
      io.activity?.();
      await sleep(backoffMs(attempt, error.retryAfterMs), undefined, { signal });
    }
  }
}

export const directApi: Perform = async (ctx, signal, io) => {
  const dialog = startDialog(io);
  for (let turn = 0; turn < 128; turn++) {
    const result = await executeDirectTurn(ctx, signal, io, dialog, turn);
    if (!result.calls.length) return;
    ensure(!ctx.oneShot && result.calls.every(c => io.tools.some(t => t.name === c.name)), "tool_denied", "denied");
    for (const call of result.calls) validateArguments(call.args);
    const results: string[] = [];
    for (const call of result.calls) {
      const reply = await io.tool(call.id, call.name, call.args);
      if (reply.terminal) return;
      results.push(JSON.stringify(reply.value));
    }
    continueDialog(io, dialog, result, results);
  }
  throw new RuntimeError("turn_limit", "circuit_open");
};

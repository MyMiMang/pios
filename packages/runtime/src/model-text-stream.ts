import { requestBody, startDialog } from "./api-request.ts";
import { readTurn } from "./api-response.ts";
import { receive } from "./transport.ts";
import { randomUUID } from "node:crypto";
import type { ModelPick } from "../../contracts/src/index.ts";
import { offOnWire } from "./catalog.ts";
import { ensure, RuntimeError, text } from "./guard.ts";
import type { AdapterIO, Perform } from "./protocol.ts";
import { hash, type createAccounts, type RuntimeFiles } from "./settings.ts";

export type ModelTextBudget = Readonly<{ firstMs: number; idleMs: number; totalMs: number; maxBytes: number }>;
const unavailable = () => new RuntimeError("route_unavailable", "unavailable");

export { offOnWire };

export function streamModelText(accounts: ReturnType<typeof createAccounts>, files: RuntimeFiles, instanceId: string,
  fixturePerform?: Perform) {
  type Account = ReturnType<typeof accounts.acquire>;
  function acquire(selection: ModelPick, kind: "fast" | "slow"): Account {
    if ((kind === "fast" && selection.thinking !== "off") || (kind === "slow" && (!selection.thinking || selection.thinking === "off" || selection.fast))) throw unavailable();
    try {
      const capability = accounts.inspectRole({ ...selection, fast: false }).capabilities;
      const account = accounts.acquire({ ...selection, fast: selection.fast && capability.supportsFast });
      try {
        const { channel, sent, capabilities } = account;
        if (!["openai", "openai-responses", "openai-compatible", "anthropic", "gemini"].includes(channel.kind) ||
          !capabilities.supportsAbort || !capabilities.supportsStreaming || sent.thinking !== selection.thinking ||
          (kind === "fast" && !offOnWire(channel.kind, channel.endpoint, sent.model))) throw unavailable();
        return account;
      } catch (error) { account.release(); throw error; }
    } catch { throw unavailable(); }
  }
  const run = async (pick: ModelPick, kind: "fast" | "slow", system: string, prompt: string, parent: AbortSignal,
    budget: ModelTextBudget, onDelta: (chunk: string) => void) => {
    parent.throwIfAborted();
    const account = acquire(pick, kind);
    try {
      const attempt = files.attempt(hash([instanceId, "model-text-stream", randomUUID()]));
      const stop = new AbortController(), timeout = () => stop.abort(new RuntimeError("model_text_deadline", "unavailable"));
      const signal = AbortSignal.any([parent, account.signal, stop.signal]);
      let output = "", bytes = 0, idle = setTimeout(timeout, budget.firstMs);
      const total = setTimeout(timeout, budget.totalMs);
      const check = () => { signal.throwIfAborted(); account.assertCurrent(); };
      try {
        const io: AdapterIO = {
          account, files, attempt, tools: [], images: [], timeoutMs: budget.totalMs,
          system: text(system), prompt: text(prompt), assertLive: check, terminal: () => false, toolWaitMs: () => 0,
          disconnect() {}, dispatched: check, observed: check,
          async tool() { throw new RuntimeError("tool_denied", "denied"); },
          delta(chunk) {
            check();
            if (!chunk) return;
            ensure((bytes += Buffer.byteLength(chunk)) <= budget.maxBytes, "response_too_large");
            output += chunk;
            clearTimeout(idle); idle = setTimeout(timeout, budget.idleMs);
            onDelta(chunk);
          },
        };
        const transport = account.channel.kind;
        const ctx = { modelRoute: { sent: account.sent, transport }, oneShot: true, workspaceRoot: attempt.cwd, abortSignal: signal };
        if (fixturePerform) await fixturePerform(ctx, signal, io);
        else {
          const { url, headers, body } = requestBody(ctx, io, startDialog(io));
          const reader = readTurn(io, 0);
          for await (const frame of receive(url, account.proxy, headers, body, signal, budget.totalMs)) {
            check(); reader.push(frame.event, frame.data);
            if (frame.event === "done") break;
          }
          const result = reader.finish();
          ensure(!result.calls.length && !result.truncated, "incomplete_model_text", "unavailable");
        }
        check();
        return text(output);
      } finally { clearTimeout(idle); clearTimeout(total); stop.abort(); attempt.dispose(); }
    } finally { account.release(); }
  };
  return Object.assign(run, { available(selection: ModelPick, kind: "fast" | "slow") { acquire(selection, kind).release(); } });
}

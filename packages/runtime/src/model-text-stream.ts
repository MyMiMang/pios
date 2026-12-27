import { requestBody, startDialog } from "./api-request.ts";
import { readTurn } from "./api-response.ts";
import { receive } from "./transport.ts";
import { randomUUID } from "node:crypto";
import type { ModelPick, VoiceControlModelIssue } from "../../contracts/src/index.ts";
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
  type Kind = "fast" | "slow";
  type Issue = Exclude<VoiceControlModelIssue, "not_in_allowed_models">;
  const direct = ["openai", "openai-responses", "openai-compatible", "anthropic", "gemini"];
  const thinkingIssue = (kind: Kind) => kind === "fast" ? "no_thinking_off" : "no_slow_thinking";
  function admit(selection: ModelPick, kind: Kind): { account: Account } | { issue: Issue } {
    if ((kind === "fast" && selection.thinking !== "off") || (kind === "slow" && (!selection.thinking || selection.thinking === "off" || selection.fast)))
      return { issue: thinkingIssue(kind) };
    try {
      const capability = accounts.inspectRole({ ...selection, fast: false }).capabilities;
      const account = accounts.acquire({ ...selection, fast: selection.fast && capability.supportsFast });
      let accepted = false;
      try {
        const { channel, sent, capabilities } = account;
        if (!direct.includes(channel.kind)) return { issue: "unsupported_transport" };
        if (!capabilities.supportsAbort) return { issue: "no_abort" };
        if (!capabilities.supportsStreaming) return { issue: "no_streaming" };
        if (sent.thinking !== selection.thinking || (kind === "fast" && !offOnWire(channel.kind, channel.endpoint, sent.model)))
          return { issue: thinkingIssue(kind) };
        accepted = true;
        return { account };
      } finally { if (!accepted) account.release(); }
    } catch (error) {
      const reason = error instanceof RuntimeError ? error.reason : "";
      if (reason === "cancellation_unavailable") return { issue: "no_abort" };
      if (["stale_thinking", "missing_variant", "variant_conflict"].includes(reason)) return { issue: thinkingIssue(kind) };
      return { issue: "channel_unavailable" };
    }
  }
  function acquire(selection: ModelPick, kind: Kind): Account {
    const result = admit(selection, kind);
    if ("issue" in result) throw unavailable();
    return result.account;
  }
  function diagnose(selection: ModelPick, kind: Kind): Readonly<{ ok: true } | { ok: false; issue: Issue }> {
    if (!(kind === "fast" && selection.thinking !== "off")) {
      const channel = accounts.view().channels.find(c => c.id === selection.provider);
      // Exact-level solving on a CLI can reject "off" before its unsupported transport is seen.
      if (channel && !direct.includes(channel.kind)) return { ok: false, issue: "unsupported_transport" };
    }
    const result = admit(selection, kind);
    if ("issue" in result) return { ok: false, issue: result.issue };
    try { return { ok: true }; }
    finally { result.account.release(); }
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
  return Object.assign(run, { diagnose, available(selection: ModelPick, kind: Kind) { acquire(selection, kind).release(); } });
}

import { randomUUID } from "node:crypto";
import type { ChannelKind, ModelPick } from "../../contracts/src/index.ts";
import { ensure, RuntimeError, text } from "./guard.ts";
import type { AdapterIO, Perform } from "./protocol.ts";
import { hash, type createAccounts, type RuntimeFiles } from "./settings.ts";

/** One isolated, non-interactive call. No role, tools, receipt, conversation or automatic replay. */
export function memoryModel(accounts: ReturnType<typeof createAccounts>, files: RuntimeFiles, instanceId: string,
  implementations: Readonly<Record<ChannelKind, Perform>>) {
  return async (pick: ModelPick, system: string, prompt: string, parent: AbortSignal) => {
    parent.throwIfAborted();
    const account = accounts.acquire(pick);
    try {
      const signal = AbortSignal.any([parent, account.signal, AbortSignal.timeout(120_000)]);
      const attempt = files.attempt(hash([instanceId, "memory", randomUUID()]));
      try {
        let output = "";
        const check = () => { signal.throwIfAborted(); account.assertCurrent(); };
        const io: AdapterIO = {
          account, files, attempt, tools: [], images: [], timeoutMs: 120_000,
          system: text(system), prompt: text(prompt), assertLive: check, terminal: () => false,
          toolWaitMs: () => 0, disconnect() {}, dispatched: check, observed: check,
          async tool() { throw new RuntimeError("tool_denied", "denied"); },
          delta(chunk) {
            check();
            ensure(typeof chunk === "string" && output.length + chunk.length <= 262144, "response_too_large");
            output += chunk;
          },
        };
        const kind = account.channel.kind;
        await implementations[kind]({ modelRoute: { sent: account.sent, transport: kind }, oneShot: true,
          workspaceRoot: attempt.cwd, abortSignal: signal }, signal, io);
        check();
        return text(output);
      } finally { attempt.dispose(); }
    } catch (error) {
      if (error instanceof RuntimeError && (error.code === "quota_exhausted" || error.code === "rate_limited"))
        accounts.markCooldown(pick.provider, account.entry.scope, error.code, error.retryAfterMs);
      throw error;
    } finally { account.release(); }
  };
}

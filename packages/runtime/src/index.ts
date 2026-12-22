import { workspaceSession, type ChannelKind, type ModelPick, type ModelRef } from "../../contracts/src/index.ts";
import { createCliLifecycle } from "./cli-lifecycle.ts";
import { createCliSessionPool } from "./cli-session-pool.ts";
import { driverDownloader } from "./transport.ts";
import { memoryModel } from "./memory-model.ts";
export { resourceRequest } from "./transport.ts";
import type { TerminalAuth } from "./terminal-auth.ts";
import { antigravity } from "./antigravity.ts";
import { effectiveThinkingLevels } from "./catalog.ts";
import { claudeCode } from "./claude-code.ts";
import { codex } from "./codex.ts";
import { directApi } from "./direct.ts";
import { ensure, RuntimeError } from "./guard.ts";
import { opencode } from "./opencode.ts";
import { createAdapterRegistry, type Perform, type RunBinding } from "./protocol.ts";
import { createRunSession, issue } from "./session.ts";
import { createAccounts, hash, type RuntimeFiles } from "./settings.ts";

export type { TerminalAuth } from "./terminal-auth.ts";
export type { ModelRouteSnapshot, ChannelCapabilities } from "../../contracts/src/index.ts";
export * from "./protocol.ts";
export { endpoint, channelDefinition, createCatalog, effectiveThinkingLevels, lookup, solve } from "./catalog.ts";
export { createAccounts, fixedEgress, type RuntimeFiles } from "./settings.ts";
export { accountIdentity, RuntimeError, type Obj } from "./guard.ts";
export { continueDialog, continueTruncatedText, executeDirectTurn, startDialog, textMessage, type ApiTurn } from "./direct.ts";
export { parseAntigravityQuota, parseClaudeQuota, parseCodexQuota } from "./cli-quota.ts";
export { parseOpenCodeAuthOutput } from "./cli-process.ts";
export { normalizeApiEndpoint, modelsListUrl } from "./discovery.ts";
export { allowedTools, assertTool, isRoleChatTool, validateArguments } from "./policy.ts";
export { isReadOnlyBashCommand } from "./read-only-bash.ts";
export { createRunSession } from "./session.ts";

export type RuntimeOptions = Readonly<{ directPerform?: Perform }>;

/** Only the composition root supplies the writer-bound storage and managed program factories. */
export function createRuntime(instanceId: string, files: RuntimeFiles, timeoutMs = 120_000, terminal?: TerminalAuth,
  options?: RuntimeOptions) {
  ensure(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 600_000, "invalid_timeout");
  const direct = options?.directPerform ?? directApi;
  const implementations: Readonly<Record<ChannelKind, Perform>> = {
    openai: direct, "openai-compatible": direct, "openai-responses": direct, anthropic: direct,
    gemini: direct, antigravity, codex, "claude-code": claudeCode, opencode,
  };
  const accounts = createAccounts(instanceId, files);
  const cliSessions = createCliSessionPool();
  const unsubscribe = accounts.onSessionChange(cliSessions.clearChannel);
  const cli = createCliLifecycle(accounts, files, terminal);
  const adapters = createAdapterRegistry();
  for (const [id, perform] of Object.entries(implementations)) {
    adapters.register({
      id,
      capabilities: route => accounts.inspect(route.selected).capabilities,
      async *execute(ctx, signal, io) {
        await perform(ctx, signal, io);
        yield { kind: "finished", outcome: "success" };
      },
    });
  }
  /** Advertise usable catalog choices, never login material, endpoint details or ungranted models. */
  function staffingOptions(refs: readonly ModelRef[]) {
    const channelKinds = new Map(accounts.view().channels.map(channel => [channel.id, channel.kind]));
    return refs.flatMap(ref => {
      try {
        const { sent, capabilities: c } = accounts.inspectRole({ ...ref, fast: false, thinking: null });
        if (!c.supportsTools || !c.supportsAbort) return [];
        const channelKind = channelKinds.get(ref.provider);
        const exactThinkingLevels = sent.model === ref.model && sent.thinking
          ? [sent.thinking]
          : (channelKind ? effectiveThinkingLevels(channelKind, c.exactThinkingLevels) : c.exactThinkingLevels);
        return [{ provider: ref.provider, model: ref.model, exactThinkingLevels, supportsFast: c.supportsFast,
          supportsImageInput: c.supportsImageInput }];
      } catch (error) {
        if (error instanceof RuntimeError) return [];
        throw error;
      }
    });
  }
  function start(binding: RunBinding, excludeScopes?: ReadonlySet<string>, failoverFrom?: readonly string[], sameAccountRetry = 0) {
    binding.assertLive();
    binding.abortSignal.throwIfAborted();
    const account = accounts.acquire(binding.run.modelSnapshot, excludeScopes, binding.tools.length > 0);
    try {
      const adapter = adapters.require(account.channel.kind);
      const key = workspaceSession(binding.run.execSessionId, failoverFrom?.length);
      const attempt = files.attempt(hash(sameAccountRetry ? [instanceId, key, String(sameAccountRetry)] : [instanceId, key]));
      try {
        const ctx = issue(instanceId, binding, {
          adapter, account, attempt, files, timeoutMs, assertLive: binding.assertLive, stop: new AbortController(), cliSessions,
        }, failoverFrom);
        return createRunSession(ctx);
      } catch (err) { attempt.dispose(); throw err; }
    } catch (err) { account.release(); throw err; }
  }
  return Object.freeze({
    cli, discovery: accounts.discovery, onChange: accounts.onChange,
    async close() {
      unsubscribe();
      try { cliSessions.close(); } finally { await cli.close(); }
    },
    markCooldown: accounts.markCooldown, clearCooldown: accounts.clearCooldown, promoteAccount: accounts.promoteAccount,
    hasCandidate: accounts.hasCandidate, autoFailover: accounts.autoFailover, accountCount: accounts.accountCount,
    driverDownload: (proxyId?: string | null, mirror?: string | null) => driverDownloader(accounts.proxyUrl(proxyId), mirror),
    proxyUrl: accounts.proxyUrl, memoryModel: memoryModel(accounts, files, instanceId, implementations),
    createRunSession: start, view: accounts.view, change: accounts.change, staffingOptions,
    roleCapabilities: accounts.roleCapabilities, switchBarrier: accounts.barrier,
    capabilities: (pick: ModelPick) => accounts.inspect(pick).capabilities,
    checkModel: (ref: ModelRef) => accounts.lookup(ref).capabilities,
  });
}
export type Runtime = ReturnType<typeof createRuntime>;

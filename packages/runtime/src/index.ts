import { streamModelText } from "./model-text-stream.ts";
export { resolveVoiceThinkingLevel, streamModelText, type ModelTextBudget, type ModelTextImage } from "./model-text-stream.ts";
import { workspaceSession, type ChannelKind, type ModelPick, type ModelRef } from "../../contracts/src/index.ts";
import { probeApiQuota } from "./api-quota.ts";
import { quota } from "./quota-cache.ts";
import { createCliLifecycle } from "./cli-lifecycle.ts";
import { resolveProbeTimeouts, type ProbeTimeouts } from "./cli-probe.ts";
import { createCliSessionPool } from "./cli-session-pool.ts";
import { dockerDownloader, driverDownloader, localAsrDownloader, tailscaleDownloader } from "./transport.ts";
import { memoryModel } from "./memory-model.ts";
export { checkOffline, resourceRequest, tunnel, isApiContextOverflowText } from "./transport.ts";
export * from "./context-budget.ts";
export { createToolConclusionLedger, redactToolText, type ToolConclusionLedger } from "./tool-conclusions.ts";
import type { TerminalAuth } from "./terminal-auth.ts";
import { antigravity } from "./antigravity.ts";
import { effectiveThinkingLevels } from "./catalog.ts";
import { claudeCode } from "./claude-code.ts";
import { codex } from "./codex.ts";
import { directApi } from "./direct.ts";
import { ensure, RuntimeError } from "./guard.ts";
import { muse } from "./muse.ts";
import { opencode } from "./opencode.ts";
import { createAdapterRegistry, type Perform, type RunBinding } from "./protocol.ts";
import { createRunSession, issue } from "./session.ts";
import { createAccounts, hash, type RuntimeFiles } from "./settings.ts";

export type { TerminalAuth } from "./terminal-auth.ts";
export type { ModelRouteSnapshot, ChannelCapabilities } from "../../contracts/src/index.ts";
export * from "./protocol.ts";
export { endpoint, channelDefinition, createCatalog, effectiveThinkingLevels, lookup, solve } from "./catalog.ts";
export { applyFastOverrides, FAST_CAPABLE_KINDS, isFastCapableKind, isUnsupportedFastError, validateFastOverrides } from "./fast-overrides.ts";
export { createAccounts, fixedEgress, type RuntimeFiles } from "./settings.ts";
export { accountIdentity, RuntimeError, runtimeToolFeedback, type Obj } from "./guard.ts";
export { continueDialog, continueTruncatedText, executeDirectTurn, startDialog, textMessage, type ApiTurn } from "./direct.ts";
export { appendAssistantTurn, canonicalToolParameters, projectToolImages, userDialogMessage, type ToolImageHistory } from "./api-request.ts";
export * from "./dialog-cache.ts";
export { parseAntigravityQuota, parseClaudeQuota, parseCodexQuota } from "./cli-quota.ts";
export { parseOpenCodeAuthOutput } from "./cli-process.ts";
export { normalizeApiEndpoint, modelsListUrl } from "./discovery.ts";
export { allowedTools, assertTool, isExecutiveManagementTool, isRoleChatTool, validateArguments } from "./policy.ts";
export { isReadOnlyBashCommand } from "./read-only-bash.ts";
export { createRunSession } from "./session.ts";

export type RuntimeOptions = Readonly<{ directPerform?: Perform; probeTimeouts?: ProbeTimeouts }>;

/** Only the composition root supplies the writer-bound storage and managed program factories. */
export function createRuntime(instanceId: string, files: RuntimeFiles, timeoutMs = 120_000, terminal?: TerminalAuth,
  options?: RuntimeOptions) {
  ensure(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 600_000, "invalid_timeout");
  const probeTimeouts = resolveProbeTimeouts(options?.probeTimeouts);
  const direct = options?.directPerform ?? directApi;
  const implementations: Readonly<Record<ChannelKind, Perform>> = {
    openai: direct, "openai-compatible": direct, "openai-responses": direct, anthropic: direct,
    gemini: direct, antigravity, codex, "claude-code": claudeCode, opencode, muse,
  };
  const accounts = createAccounts(instanceId, files);
  const cliSessions = createCliSessionPool();
  const unsubscribe = accounts.onSessionChange(cliSessions.clearChannel);
  const cli = createCliLifecycle(accounts, files, terminal, probeTimeouts);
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
  async function refreshQuota(channel?: string, accountId?: string, parent = quotaStop.signal) {
    const before = accounts.view();
    ensure(channel === undefined || before.channels.some(c => c.id === channel), "unknown_channel", "not_found");
    const matches = (a: (typeof before.accounts)[number]) => (channel === undefined || a.channel === channel) && (accountId === undefined || a.id === accountId);
    ensure(accountId === undefined || before.accounts.some(matches), "unknown_account", "not_found");
    const started = Date.now(), targets = accounts.apiQuotaTargets(channel, accountId);
    const deadline = AbortSignal.timeout(90_000), signal = AbortSignal.any([quotaStop.signal, parent, deadline]);
    let cursor = 0;
    const pending = await Promise.allSettled([cli.refreshQuotas(channel, accountId, signal), ...Array.from({ length: Math.min(4, targets.length) }, async () => {
      while (cursor < targets.length && !signal.aborted) {
        const target = targets[cursor++]!;
        if (!target.stillCurrent()) continue;
        if (!target.configured) { accounts.observeQuota(target.scope, quota("logged_out", "账号尚未配置")); continue; }
        const result = await probeApiQuota(target.kind, target.endpoint, target.secret, target.proxy, signal, target.previous);
        signal.throwIfAborted();
        if (!target.stillCurrent()) continue;
        accounts.observeQuota(target.scope, result.observation, result.retryAfterMs,
          result.observation.source === "response_header" ? "rate_limited" : "quota_exhausted");
      }
    })]);
    parent.throwIfAborted();
    if (deadline.aborted) {
      for (const a of accounts.view().accounts.filter(matches)) if ((a.quota.fetchedAt ?? 0) < started)
        accounts.observeQuota(a.profileRef, quota("probe_failed", "批量额度刷新达到时间上限"));
    } else {
      const error = pending.find(item => item.status === "rejected");
      if (error) throw error.reason;
    }
    const runtimeView = accounts.view(), checked = runtimeView.accounts.filter(a => matches(a) && (a.quota.fetchedAt ?? 0) >= started);
    return { runtimeView, cliStatus: cli.status(), refreshedCount: checked.length, failedCount: checked.filter(a => a.quota.state === "probe_failed").length };
  }
  const quotaStop = new AbortController();
  const recovering = new Set<string>();
  const quotaTimers = new Map<string, { until: number; timer: ReturnType<typeof setTimeout> }>();
  function scheduleQuotaRecovery() {
    if (quotaStop.signal.aborted) return;
    const eligible = new Set<string>();
    for (const a of accounts.view().accounts) {
      if (a.quota.state !== "exhausted") continue;
      if (!a.cooldownUntil || recovering.has(a.profileRef)) continue;
      const until = a.cooldownUntil, prior = quotaTimers.get(a.profileRef);
      eligible.add(a.profileRef);
      if (prior?.until === until) continue;
      clearTimeout(prior?.timer);
      const tick = () => {
        quotaTimers.delete(a.profileRef);
        const current = accounts.view().accounts.find(p => p.profileRef === a.profileRef);
        if (current?.cooldownUntil) { scheduleQuotaRecovery(); return; }
        if (current?.quota.state !== "exhausted" || quotaStop.signal.aborted) return;
        if (accounts.channelBusy(a.channel)) {
          const timer = setTimeout(tick, 500).unref();
          quotaTimers.set(a.profileRef, { until, timer });
          return;
        }
        recovering.add(a.profileRef);
        const work = refreshQuota(a.channel, a.id, quotaStop.signal).catch(() => { /* A later manual refresh or turn can retry. */ });
        recovery.add(work);
        void work.then(() => {
          recovery.delete(work);
          recovering.delete(a.profileRef);
          scheduleQuotaRecovery();
        });
      };
      const timer = setTimeout(tick, Math.max(1, Math.min(2_147_483_647, until - Date.now() + 1))).unref();
      quotaTimers.set(a.profileRef, { until, timer });
    }
    for (const [scope, p] of quotaTimers) if (!eligible.has(scope) && p.until > Date.now()) { clearTimeout(p.timer); quotaTimers.delete(scope); }
  }
  const recovery = new Set<Promise<unknown>>();
  const unsubscribeQuota = accounts.onChange(scheduleQuotaRecovery);
  scheduleQuotaRecovery();
  return Object.freeze({
    cli, refreshQuota, discovery: accounts.discovery, onChange: accounts.onChange,
    async close() {
      unsubscribe(); unsubscribeQuota(); quotaStop.abort();
      for (const p of quotaTimers.values()) clearTimeout(p.timer);
      quotaTimers.clear();
      try { cliSessions.close(); } finally { await cli.close(); await Promise.allSettled(recovery); }
    },
    markCooldown: accounts.markCooldown, markAccountFailure: accounts.markAccountFailure, clearCooldown: accounts.clearCooldown, promoteAccount: accounts.promoteAccount,
    hasCandidate: accounts.hasCandidate, autoFailover: accounts.autoFailover, accountCount: accounts.accountCount,
    dockerDownload: (proxyId?: string | null) => dockerDownloader(accounts.proxyUrl(proxyId)),
    tailscaleDownload: (proxyId?: string | null) => tailscaleDownloader(accounts.proxyUrl(proxyId)),
    localAsrDownload: (proxyId?: string | null, mirror?: string | null) => localAsrDownloader(accounts.proxyUrl(proxyId), mirror),
    driverDownload: (proxyId?: string | null, mirror?: string | null) => driverDownloader(accounts.proxyUrl(proxyId), mirror),
    proxyUrl: accounts.proxyUrl, memoryModel: memoryModel(accounts, files, instanceId, implementations),
    streamModelText: streamModelText(accounts, files, instanceId, options?.directPerform, implementations),
    createRunSession: start, view: accounts.view, change: accounts.change, staffingOptions,
    roleCapabilities: accounts.roleCapabilities, switchBarrier: accounts.barrier,
    capabilities: (pick: ModelPick) => accounts.inspect(pick).capabilities,
    checkModel: (ref: ModelRef) => accounts.lookup(ref).capabilities,
  });
}
export type Runtime = ReturnType<typeof createRuntime>;

export { SPIN_WARN_LIMITS, type SpinWarning, type SpinWarningKind } from "./spin-guard.ts";

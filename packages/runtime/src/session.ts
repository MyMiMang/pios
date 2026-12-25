import type { CallObservation, FastState, Id, ModelPick, ModelRouteSnapshot, Usage } from "../../contracts/src/index.ts";
import { ensure, frozen, object, RuntimeError, runtimeToolFeedback, text } from "./guard.ts";
import { allowedTools, assertTool, depthOf, validateArguments } from "./policy.ts";
import { AGY_MAX_CHARS, AGY_TOOL_RESULT_MAX_BYTES, AGY_TURN_TOTAL_CHARS, MAX_MODEL_CALLS, toolSchemaChars, wireName,
  type AdapterIO, type ExecutionAdapter, type RunBinding, type RunContext,
  type RunInput, type SessionResult, type ToolReply } from "./protocol.ts";
import { hash, type AccountLease, type AttemptFiles, type RuntimeFiles } from "./settings.ts";
import { createSpinGuard, type SpinWarning } from "./spin-guard.ts";
import { isCli } from "./catalog.ts";
import type { createCliSessionPool } from "./cli-session-pool.ts";

type Resources = Readonly<{
  account: AccountLease; files: RuntimeFiles; attempt: AttemptFiles; adapter: ExecutionAdapter; timeoutMs: number;
  assertLive(): void; stop: AbortController; cliSessions?: ReturnType<typeof createCliSessionPool>;
}>;
const issued = new WeakMap<RunContext, Resources>();
const samePick = (a: ModelPick, b: ModelPick) =>
  a.provider === b.provider && a.model === b.model && a.thinking === b.thinking && a.fast === b.fast;

/** Not exported at the package boundary. Only the holder of a live lease may mint a context. */
export function issue(instanceId: string, binding: RunBinding, resources: Resources, failoverFrom?: readonly string[]) {
  const { run, role } = binding, { account, attempt, stop } = resources;
  ensure(run.state === "running" && role.id === run.roleVersionId && role.roleId === run.roleId &&
    samePick(run.modelSnapshot, role.modelRoute), "wrong_attempt", "conflict");
  const channel = account.channel;
  const caps = account.capabilities;
  ensure(caps.supportsAbort, "cancellation_unavailable", "denied");
  ensure(!binding.ephemeral || (binding.oneShot && !isCli(channel.kind) && caps.history === "ephemeral"),
    "ephemeral_unsupported", "denied");
  const tools = [...new Set(binding.tools)];
  ensure(!tools.length || (!binding.oneShot && caps.supportsTools), "tools_unavailable", "denied");
  ensure(tools.every(n => /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/.test(n) && !n.includes("__") &&
    wireName(n).length <= 64 && allowedTools(role, run.target, tools).includes(n)), "tool_denied", "denied");
  const snapshot: ModelRouteSnapshot = {
    selected: run.modelSnapshot, sent: account.sent, transport: channel.kind, providerReportedModel: null,
    fast: { requested: run.modelSnapshot.fast, dispatched: false, observed: "unconfirmed" },
    accountId: account.entry.profile.id, ...(failoverFrom?.length ? { failoverFrom: [...failoverFrom] } : {}),
    accountScope: account.entry.scope as Id<"profile">, accountGeneration: account.generation,
    endpointRef: hash([channel.id, channel.kind, channel.endpoint ?? "", account.proxy ?? ""]) as Id<"endpoint">,
  };
  // Signals are live OS handles, deliberately excluded from deep-freezing and serialization.
  const immutable = frozen(structuredClone<Omit<RunContext, 'abortSignal'>>({
    instanceId, companyId: binding.companyId, missionId: run.missionId, missionEpoch: run.missionEpoch,
    runId: run.id, attempt: run.attempt, target: run.target, targetRev: run.targetRev, execSessionId: run.execSessionId,
    roleId: run.roleId, roleVersionId: run.roleVersionId, role, depth: depthOf(role), modelRoute: snapshot,
    accountGeneration: account.generation, workspaceRoot: attempt.cwd, toolWhitelist: tools,
    oneShot: binding.oneShot, ephemeral: binding.ephemeral,
    threadKey: binding.oneShot || binding.ephemeral ? null : binding.threadKey ?? null,
  }));
  const abortSignal = AbortSignal.any([binding.abortSignal, account.signal, stop.signal]);
  const ctx: RunContext = Object.freeze({ ...immutable, abortSignal });
  issued.set(ctx, resources);
  return ctx;
}

function observedTier(tier: unknown): FastState["observed"] {
  if (tier === "priority" || tier === "fast") return "fast";
  return tier === "default" || tier === "standard" ? "standard" : "unconfirmed";
}

const maxImageBase64Chars = Math.ceil(4_194_304 / 3) * 4;
const MAX_SESSION_TOOL_CALLS = 256;

const utf8Bytes = (value: string) => Buffer.byteLength(value, "utf8");
function safeSlice(value: string, end: number): string {
  if (end <= 0) return "";
  if (end >= value.length) return value;
  const code = value.charCodeAt(end - 1);
  return value.slice(0, code >= 0xd800 && code <= 0xdbff ? end - 1 : end);
}

function fitJsonString(textValue: string, maxJsonBytes: number, suffix: string) {
  if (maxJsonBytes <= 2) return "";
  if (utf8Bytes(JSON.stringify(suffix)) > maxJsonBytes) {
    let lo = 0, hi = suffix.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (utf8Bytes(JSON.stringify(safeSlice(suffix, mid))) <= maxJsonBytes) lo = mid;
      else hi = mid - 1;
    }
    return safeSlice(suffix, lo);
  }
  let lo = 0, hi = Math.min(textValue.length, maxJsonBytes);
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (utf8Bytes(JSON.stringify(safeSlice(textValue, mid) + suffix)) <= maxJsonBytes) lo = mid;
    else hi = mid - 1;
  }
  return safeSlice(textValue, lo) + suffix;
}

function truncateAgyValue(value: unknown, maxBytes: number): unknown {
  const serialized = JSON.stringify(value) ?? "null";
  if (utf8Bytes(serialized) <= maxBytes) return value;
  if (maxBytes < 48) return maxBytes >= 14 ? "[truncated]" : "";
  const notice = "...[输出过长已截断，请缩小范围或分段查看]";
  if (typeof value === "string") return fitJsonString(value, maxBytes, notice);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const clone: Record<string, unknown> = { ...(value as Record<string, unknown>), truncated: true };
    const stringKeys = Object.keys(clone)
      .filter(k => typeof clone[k] === "string")
      .sort((a, b) => utf8Bytes(clone[b] as string) - utf8Bytes(clone[a] as string));
    if (stringKeys.length) {
      const key = stringKeys[0]!;
      const orig = clone[key] as string;
      clone[key] = "";
      const overhead = utf8Bytes(JSON.stringify(clone)) - 2;
      const fieldBudget = maxBytes - overhead;
      if (fieldBudget >= 32) {
        clone[key] = fitJsonString(orig, fieldBudget, notice);
        if (utf8Bytes(JSON.stringify(clone)) <= maxBytes) return clone;
      }
    }
  }
  const shell = utf8Bytes(JSON.stringify({ truncated: true, preview: "" })) - 2;
  const previewBudget = maxBytes - shell;
  if (previewBudget >= 20) {
    const fallback = { truncated: true, preview: fitJsonString(serialized, previewBudget, notice) };
    if (utf8Bytes(JSON.stringify(fallback)) <= maxBytes) return fallback;
  }
  return { truncated: true };
}

function sessionIO(ctx: RunContext, r: Resources, input: RunInput) {
  const tools = new Map<string, string>(), seen = new Set<string>();
  const schemas = input.tools.map(t => {
    assertTool(ctx, t.name);
    const wire = wireName(t.name);
    ensure(!tools.has(wire), "duplicate_tool");
    tools.set(wire, t.name);
    return { name: wire, description: text(t.description, 2048), inputSchema: structuredClone(object(t.inputSchema)) };
  });
  ensure(tools.size === ctx.toolWhitelist.length, "mismatched_whitelist");
  const images = input.images ?? [];
  ensure(!images.length || r.account.capabilities.supportsImageInput, "images_unavailable");
  ensure(images.length <= 4 && images.every(image => /^image\/(png|jpeg|webp|gif)$/.test(image.mediaType) &&
    image.base64.length <= maxImageBase64Chars && /^[A-Za-z0-9+/]+=*$/.test(image.base64)));
  const initialChars = input.system.length + 1 + input.prompt.length + toolSchemaChars(schemas);
  if (r.account.channel.kind === "antigravity") ensure(initialChars <= AGY_MAX_CHARS, "context_too_long");
  let framedChars = initialChars;
  const contextWarnings = new Set<number>();
  function accountPrompt(length: number) {
    if (r.account.channel.kind !== "antigravity") return;
    framedChars += length;
    ensure(framedChars <= AGY_TURN_TOTAL_CHARS, "context_too_long");
  }
  const observations: CallObservation[] = [];
  const spinGuard = createSpinGuard();
  let spinFatal: RuntimeError | null = null;
  function tripSpin(error: unknown): never {
    if (error instanceof RuntimeError && (error.reason === "tool_spin" || error.reason === "tool_error_loop")) {
      spinFatal ??= error;
      r.stop.abort(error);
    }
    throw error;
  }
  let output = "", calls = 0, terminal = false, busy = false;
  let hostMs = 0, entered = 0;
  let fast: FastState = ctx.modelRoute.fast, reported: string | null = null;
  let usage: Usage = { inputTokens: null, outputTokens: null };
  const checkLease = () => {
    ctx.abortSignal.throwIfAborted();
    r.account.assertCurrent();
    r.assertLive();
  };
  const assertLive = () => {
    checkLease();
    ensure(!terminal, "already_settled", "conflict");
  };
  let nudgeCount = 0, finishChecks = 0;
  const requested = input.maxClosureNudges ?? 2;
  const maxNudges = Number.isFinite(requested) ? Math.max(0, Math.min(2, Math.trunc(requested))) : 2;
  async function beforeFinish() {
    finishChecks++;
    if (terminal || ctx.oneShot || ctx.target.kind === "chat" || !input.beforeAccept || nudgeCount >= maxNudges || calls >= MAX_MODEL_CALLS) return null;
    assertLive();
    const next = await input.beforeAccept({ text: output, nudgeCount, terminal });
    if (terminal) return null;
    assertLive();
    if (!next?.nudge.trim()) return null;
    const nudge = text(next.nudge, 32_768);
    accountPrompt(nudge.length);
    nudgeCount += 1;
    input.onClosureNudge?.({ count: nudgeCount, nudge });
    return nudge;
  }
  const { priorTurns, contextBaseline, contextFingerprint, turnPrompt } = input;
  const direct = !ctx.oneShot && !ctx.ephemeral && !isCli(r.account.channel.kind);
  let dialogCommit: (() => void) | undefined;
  const io: AdapterIO = {
    account: r.account, files: r.files, attempt: r.attempt, tools: frozen(schemas), timeoutMs: r.timeoutMs,
    images: frozen(structuredClone(images)), system: text(input.system), prompt: text(input.prompt),
    ...(direct && priorTurns !== undefined ? { priorTurns: frozen(structuredClone(priorTurns)) } : {}),
    ...(direct && contextBaseline !== undefined ? { contextBaseline } : {}),
    ...(direct && contextFingerprint !== undefined ? { contextFingerprint } : {}),
    ...(direct && turnPrompt !== undefined ? { turnPrompt } : {}),
    ...(direct ? { deferDialogCommit(commit: () => void) { if (!terminal) dialogCommit = commit; } } : {}),
    ...(isCli(r.account.channel.kind) && input.resumePrompt !== undefined ? { resumePrompt: text(input.resumePrompt) } : {}),
    assertLive, terminal: () => terminal, beforeFinish,
    toolWaitMs: () => hostMs + (busy ? performance.now() - entered : 0),
    disconnect() { if (busy) r.stop.abort(); },
    activity() { if (!ctx.abortSignal.aborted && !terminal) input.onActivity?.(); },
    hasBackupAccount() { assertLive(); return input.hasBackupAccount?.() ?? false; },
    markRetryBoundary() { assertLive(); if (!busy) input.onRetryBoundary?.(); },
    onTransportRetry(reason) { assertLive(); input.onTransportRetry?.(reason); },
    delta(chunk) {
      assertLive();
      ensure(typeof chunk === "string" && output.length + chunk.length <= 262_144, "response_too_large");
      output += chunk;
      if (chunk) input.onDelta(chunk);
    },
    dispatched(priority) {
      assertLive();
      ensure(++calls <= MAX_MODEL_CALLS && (!priority || fast.requested), "turn_limit");
      fast = { ...fast, dispatched: priority, observed: "unconfirmed" };
      reported = null;
    },
    observed(model, tier, counts) {
      checkLease();
      ensure(calls === observations.length + 1, "duplicate_usage");
      reported = typeof model === "string" && model.length <= 240 ? model : null;
      fast = { ...fast, observed: observedTier(tier) };
      const add = (k: "inputTokens" | "outputTokens") => {
        const n = counts?.[k];
        if (n == null || (observations.length && usage[k] === null)) return null;
        const sum = (usage[k] ?? 0) + n;
        return Number.isSafeInteger(sum) && sum >= 0 ? sum : null;
      };
      const addOptional = (k: "cachedInputTokens" | "cacheWriteTokens") => {
        const n = counts?.[k];
        if (n == null || usage[k] === null) return usage[k];
        const sum = (usage[k] ?? 0) + n;
        return Number.isSafeInteger(sum) && sum >= 0 ? sum : null;
      };
      const cachedInputTokens = addOptional("cachedInputTokens");
      const cacheWriteTokens = addOptional("cacheWriteTokens");
      usage = {
        inputTokens: add("inputTokens"), outputTokens: add("outputTokens"),
        ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
        ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
      };
      observations.push({ reportedModel: reported, fast, usage: counts ?? { inputTokens: null, outputTokens: null } });
    },
    async tool(id, wire, args) {
      assertLive();
      const tool = tools.get(wire);
      ensure(tool && !busy, "tool_denied", "denied");
      assertTool(ctx, tool);
      ensure(!seen.has(text(id, 512)) && seen.size < MAX_SESSION_TOOL_CALLS, "duplicate_or_excess_call", "conflict");
      seen.add(id);
      const values = object(args);
      validateArguments(values);
      const length = JSON.stringify(values).length;
      ensure(length <= 1_048_576, "tool_input_too_large");
      let signature = "";
      try { signature = spinGuard.before(tool, values); } catch (error) { throw tripSpin(error); }
      accountPrompt(length + wire.length);
      if (r.account.channel.kind === "antigravity") ensure(AGY_TURN_TOTAL_CHARS - framedChars >= 2, "context_too_long");
      entered = performance.now();
      busy = true;
      try {
        let reply: ToolReply;
        try {
          reply = await input.invoke(ctx, tool, values);
        } catch (error) {
          assertLive();
          const feedback = ctx.target.kind === "chat" ? runtimeToolFeedback(error) : undefined;
          if (!feedback) {
            if (!(error instanceof RuntimeError && (error.reason === "tool_spin" || error.reason === "tool_error_loop"))) {
              let warning: SpinWarning | null = null;
              try { warning = spinGuard.recordFailure(signature); } catch (spinErr) { tripSpin(spinErr); }
              if (warning) input.onSpinWarning?.(warning);
            }
            throw error;
          }
          // Count the structured failure in spinGuard.after, just like a failure returned by the host.
          reply = { value: feedback };
        }
        checkLease();
        if (reply.terminal) { terminal = true; return reply; }
        assertLive();
        let warning: SpinWarning | null = null;
        try { warning = spinGuard.after(signature, reply); } catch (error) { tripSpin(error); }
        if (warning) input.onSpinWarning?.(warning);
        const value = reply.value;
        const plain = value !== null && typeof value === "object" &&
          (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
        const withWarning = (result: unknown) => ({ result, _piosSpinWarning: warning });
        let fitted = warning ? plain ? { ...value, _piosSpinWarning: warning } : withWarning(value) : value;
        if (r.account.channel.kind === "antigravity") {
          const remaining = Math.min(AGY_TOOL_RESULT_MAX_BYTES, AGY_TURN_TOTAL_CHARS - framedChars);
          if (warning && utf8Bytes(JSON.stringify(fitted)) > remaining) {
            const overhead = utf8Bytes(JSON.stringify(withWarning(null))) - 4;
            fitted = withWarning(truncateAgyValue(value, Math.max(0, remaining - overhead)));
          }
          if (utf8Bytes(JSON.stringify(fitted) ?? "null") > remaining) fitted = truncateAgyValue(value, remaining);
          const used = framedChars + utf8Bytes(JSON.stringify(fitted) ?? "null");
          const level = ([90, 75] as const).find(level => used * 100 >= AGY_TURN_TOTAL_CHARS * level && !contextWarnings.has(level));
          if (remaining >= 256 && level !== undefined) {
            const _piosContextWarning = level === 90
              ? "本轮上下文即将耗尽（约 90%）。请立即整理已完成的改动并交稿，系统将自动用干净会话无缝续接。"
              : "本轮上下文已用约 75%。请收拢探索，尽快完成当前子步并提交阶段成果或保存进度。";
            const wrapped = (result: unknown) => ({ result, _piosContextWarning, ...(warning ? { _piosSpinWarning: warning } : {}) });
            const overhead = utf8Bytes(JSON.stringify(wrapped(null))) - 4;
            const base = wrapped(value);
            const candidate = utf8Bytes(JSON.stringify(base)) <= remaining ? base
              : wrapped(truncateAgyValue(value, remaining - overhead));
            if (utf8Bytes(JSON.stringify(candidate)) <= remaining) {
              fitted = candidate;
              contextWarnings.add(level);
              if (level === 90) contextWarnings.add(75);
            }
          }
          const fittedBytes = utf8Bytes(JSON.stringify(fitted) ?? "null");
          ensure(fittedBytes <= remaining, "context_too_long");
          framedChars += fittedBytes;
        }
        return fitted === value ? reply : { ...reply, value: fitted };
      } finally {
        hostMs += performance.now() - entered;
        busy = false;
      }
    },
  };
  const result = (): SessionResult => {
    checkLease();
    ensure(!busy && calls && observations.length === calls, "missing_completion");
    if (observations.some(o => o.fast.observed !== fast.observed)) fast = { ...fast, observed: "unconfirmed" };
    if (observations.some(o => o.reportedModel !== reported)) reported = null;
    return frozen({ text: output, receipt: {
      calls, observations, route: { ...ctx.modelRoute, providerReportedModel: reported, fast }, usage,
    } });
  };
  return { io, result, fatal: () => spinFatal, finishChecks: () => finishChecks, beforeFinish,
    commitDialog() { if (!terminal && !ctx.abortSignal.aborted) dialogCommit?.(); } };
}

/** The one-shot mint is bound by object identity. A spread clone, stale context or repeated start is invalid. */
export function createRunSession(ctx: RunContext) {
  const minted = issued.get(ctx);
  ensure(minted, "unissued_context", "denied");
  issued.delete(ctx);
  const resources = minted;
  let started = false, disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    ctx.abortSignal.removeEventListener("abort", releaseIdle);
    try { resources.attempt.dispose(); } finally { resources.account.release(); }
  };
  function releaseIdle() {
    if (!started) dispose();
  }
  // A cancelled admission must not keep account.select(drain=cancel) waiting for an execute that never starts.
  ctx.abortSignal.addEventListener("abort", releaseIdle, { once: true });
  if (ctx.abortSignal.aborted) releaseIdle();
  function abort() { resources.stop.abort(); }
  async function execute(input: RunInput) {
    ensure(!started && !disposed, "session_already_used", "conflict");
    started = true;
    let drained = false, accepted = false;
    let native: ReturnType<ReturnType<typeof createCliSessionPool>["lease"]>;
    let fatalError: (() => RuntimeError | null) | undefined;
    try {
      const { io, result, fatal, finishChecks, beforeFinish, commitDialog } = sessionIO(ctx, resources, input);
      fatalError = fatal;
      io.assertLive();
      native = resources.cliSessions?.lease(ctx, io);
      if (!native && !isCli(resources.account.channel.kind)) {
        resources.cliSessions?.invalidateThread(ctx.companyId, ctx.roleId, ctx.threadKey);
      }
      const adapterContext = native ? Object.freeze({ ...ctx, workspaceRoot: native.cwd }) : ctx;
      const adapterIO = native ? { ...io, cliSession: native.store } : io;
      let nextIO = adapterIO;
      for (;;) {
        let complete = false;
        const checks = finishChecks();
        for await (const event of resources.adapter.execute(adapterContext, ctx.abortSignal, nextIO)) {
          if (event.kind === "delta") io.delta(event.text);
          else if (event.kind === "finished" && event.outcome === "success") { complete = true; break; }
          else throw new RuntimeError("adapter_failed", "unavailable");
        }
        ensure(complete, "incomplete_stream", "unavailable");
        const nudge = checks === finishChecks() ? await beforeFinish() : null;
        if (!nudge) break;
        // Compatibility for custom adapters: same context, resources, lease and accounting.
        nextIO = { ...adapterIO, prompt: nudge, resumePrompt: nudge, images: [] };
      }
      // A browser/desktop may still own live resources after the terminal tool frame.
      // Closing it must succeed before publication, while the account lease is still held.
      if (input.drain) {
        drained = true;
        await input.drain();
      }
      const receipt = result();
      input.accept?.(receipt);
      accepted = true;
      if (!native) resources.cliSessions?.invalidateThread(ctx.companyId, ctx.roleId, ctx.threadKey);
      if (!fatal()) commitDialog();
      return receipt;
    } catch (error) {
      if (!native && error instanceof RuntimeError && error.reason === "context_too_long" &&
        resources.account.channel.kind === "antigravity") {
        resources.cliSessions?.invalidateThread(ctx.companyId, ctx.roleId, ctx.threadKey);
      }
      if (input.drain) resources.stop.abort();
      throw fatalError?.() ?? error;
    } finally {
      try { if (!drained && input.drain) await input.drain(); } finally {
        try { native?.release(accepted); } finally { dispose(); }
      }
    }
  }
  // Only the host receives the bound exit. Credentials and process details stay out of the model context.
  function fixedEgress() {
    ensure(!disposed && !ctx.abortSignal.aborted, "inactive_session", "conflict");
    resources.account.assertCurrent();
    return resources.account.proxy;
  }
  return Object.freeze({ context: ctx, execute, abort, fixedEgress });
}

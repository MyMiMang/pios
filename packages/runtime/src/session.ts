import { HOST_HANDOFF_RATIO, isParallelReadOnlyCall, resolveContextBudget, type CallObservation, type FastState, type Id, type ModelPick, type ModelRouteSnapshot, type Usage } from "../../contracts/src/index.ts";
import { CONTEXT_HANDOFF_NUDGE, createContextBudgetTracker } from "./context-budget.ts";
import { ensure, frozen, object, RuntimeError, runtimeToolFeedback, text } from "./guard.ts";
import { allowedTools, assertTool, depthOf, validateArguments } from "./policy.ts";
import { AGY_MAX_CHARS, AGY_TOOL_RESULT_MAX_BYTES, AGY_TURN_TOTAL_CHARS, MAX_MODEL_CALLS, toolSchemaChars, wireName,
  type AdapterIO, type ContextBudgetOptions, type ExecutionAdapter, type RunBinding, type RunContext,
  type RunInput, type SessionResult, type ToolReply } from "./protocol.ts";
import { hash, type AccountLease, type AttemptFiles, type RuntimeFiles } from "./settings.ts";
import { createSpinGuard, isToolFailureResult, type SpinWarning } from "./spin-guard.ts";
import { isCli } from "./catalog.ts";
import type { createCliSessionPool } from "./cli-session-pool.ts";
import { modelToolReply } from "./tool-images.ts";
import { createToolConclusionLedger, type ToolConclusionLedger } from "./tool-conclusions.ts";

type Resources = Readonly<{
  account: AccountLease; files: RuntimeFiles; attempt: AttemptFiles; adapter: ExecutionAdapter; timeoutMs: number;
  assertLive(): void; stop: AbortController; cliSessions?: ReturnType<typeof createCliSessionPool>;
}>;
const issued = new WeakMap<RunContext, { resources: Resources; budgetOptions: ContextBudgetOptions }>();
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
    wireName(n).length <= 64 && allowedTools(role, run.target, tools, binding).includes(n)), "tool_denied", "denied");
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
    qaVerification: !!binding.qaVerification, qaShellSandboxAvailable: !!binding.qaShellSandboxAvailable, readOnlyRoots: binding.readOnlyRoots ?? [],
    oneShot: binding.oneShot, ephemeral: binding.ephemeral,
    threadKey: binding.oneShot || binding.ephemeral ? null : binding.threadKey ?? null,
  }));
  const abortSignal = AbortSignal.any([binding.abortSignal, account.signal, stop.signal]);
  const ctx: RunContext = Object.freeze({ ...immutable, abortSignal });
  const { freshSession, contextWindowTokens, handoffSupported, onContextBudget, shouldInvalidateCliSession } = binding;
  issued.set(ctx, { resources, budgetOptions: {
    ...(freshSession === undefined ? {} : { freshSession }),
    ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
    ...(handoffSupported === undefined ? {} : { handoffSupported }),
    ...(onContextBudget ? { onContextBudget } : {}),
    ...(shouldInvalidateCliSession ? { shouldInvalidateCliSession } : {}),
  } });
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

function isFailedBusinessToolValue(value: unknown): boolean {
  if (isToolFailureResult(value)) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.ok === false || record.denied === true || record.success === false || record.isError === true;
}

function sessionIO(ctx: RunContext, r: Resources, input: RunInput, options: ContextBudgetOptions,
  tracker: ReturnType<typeof createContextBudgetTracker>, ledger: ToolConclusionLedger) {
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
  const agy = r.account.channel.kind === "antigravity";
  const agyTurnLimit = agy ? Math.max(AGY_TURN_TOTAL_CHARS, Math.min(3_000_000, tracker.snapshot().budgetTokens * 3)) : AGY_TURN_TOTAL_CHARS;
  const canHandoff = options.handoffSupported === true && !ctx.oneShot && ctx.target.kind === "task" && tools.has(wireName("task.handoff"));
  let compactionExhausted = false, handoffAdvised = false;
  let liveContextUsage: Usage | undefined;
  const initialChars = input.system.length + 1 + input.prompt.length + toolSchemaChars(schemas);
  let framedChars = agy ? initialChars : 0;
  const legacyAgy = agy && !canHandoff && options.contextWindowTokens === undefined;
  const notify = () => {
    const snapshot = tracker.snapshot();
    if (canHandoff && snapshot.watermark === "critical" && (!snapshot.spec.supportsInPlaceCompaction || compactionExhausted)) {
      tracker.requireHandoff();
    }
    options.onContextBudget?.(snapshot);
  };
  tracker.track(input.system + "\n" + input.prompt);
  if (schemas.length) tracker.track(JSON.stringify(schemas));
  if (!options.freshSession) for (const turn of input.priorTurns ?? []) tracker.track(turn.text);
  notify();
  if (agy) ensure(initialChars <= AGY_MAX_CHARS, "context_too_long");
  // Keep the ordinary framing limits intact; only bounded closeout frames can use the extra allowance.
  const closeoutAllowance = Math.min(12_288, tracker.snapshot().spec.reserveTokens * 3);
  function accountPrompt(content: string, closeout = false) {
    tracker.track(content);
    notify();
    if (!agy) return;
    framedChars += content.length;
    ensure(framedChars <= agyTurnLimit + (closeout && tracker.handoffRequired() ? closeoutAllowance : 0), "context_too_long");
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
  let output = "", calls = 0, terminal = false, hostHandedOff = false, successfulBusinessToolCount = 0;
  let hostMs = 0, busySince = 0, inFlightReads = 0, inFlightWrite = false;
  const isBusy = () => inFlightWrite || inFlightReads > 0;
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
  let nudgeCount = 0, finishChecks = 0, handoffNudged = false;
  const requested = input.maxClosureNudges ?? 2;
  const maxNudges = Number.isFinite(requested) ? Math.max(0, Math.min(2, Math.trunc(requested))) : 2;
  async function beforeFinish() {
    finishChecks++;
    if (terminal || hostHandedOff || ctx.oneShot || ctx.target.kind === "chat") return null;
    if (calls >= MAX_MODEL_CALLS && !tracker.handoffRequired()) return null;
    assertLive();
    const handoffRequired = tracker.handoffRequired();
    const next = ((!handoffRequired && nudgeCount < maxNudges) || (handoffRequired && !handoffNudged)) && calls < MAX_MODEL_CALLS
      ? await input.beforeAccept?.({ text: output, nudgeCount, terminal, budget: tracker.snapshot(), handoffRequired }) : null;
    if (terminal) return null;
    assertLive();
    let nudge: string;
    if (handoffRequired && !handoffNudged && calls < MAX_MODEL_CALLS) {
      handoffNudged = true;
      nudge = next?.nudge.trim() ? text(next.nudge, 32_768) : CONTEXT_HANDOFF_NUDGE;
    } else {
      if (handoffRequired) {
        const snapshot = tracker.snapshot();
        const safePoint = canHandoff &&
          (snapshot.ratio ?? 0) >= HOST_HANDOFF_RATIO &&
          (!snapshot.spec.supportsInPlaceCompaction || compactionExhausted) &&
          calls >= 1 && observations.length === calls &&
          !terminal && !isBusy() &&
          successfulBusinessToolCount >= 1;
        if (safePoint && input.onHostHandoff) {
          const adopted = await input.onHostHandoff({
            text: output,
            budget: snapshot,
            toolConclusions: ledger.settledLines(),
            successfulBusinessToolCount,
          });
          if (adopted) {
            hostHandedOff = true;
            return null;
          }
        }
        ensure(false, "context_too_long");
      }
      if (!next?.nudge.trim() || calls >= MAX_MODEL_CALLS) return null;
      nudge = text(next.nudge, 32_768);
    }
    accountPrompt(nudge, handoffRequired);
    nudgeCount += 1;
    input.onClosureNudge?.({ count: nudgeCount, nudge });
    return nudge;
  }
  const { priorTurns, contextBaseline, contextFingerprint, turnPrompt } = input;
  const direct = !options.freshSession && !ctx.oneShot && !ctx.ephemeral && !isCli(r.account.channel.kind);
  let dialogCommit: (() => void) | undefined;
  const io: AdapterIO & { readonly parallelReadCalls: true } = {
    account: r.account, files: r.files, attempt: r.attempt, tools: frozen(schemas), timeoutMs: r.timeoutMs, parallelReadCalls: true,
    images: frozen(structuredClone(images)), system: text(input.system), prompt: text(input.prompt),
    ...(direct && priorTurns !== undefined ? { priorTurns: frozen(structuredClone(priorTurns)) } : {}),
    ...(direct && contextBaseline !== undefined ? { contextBaseline } : {}),
    ...(direct && contextFingerprint !== undefined ? { contextFingerprint } : {}),
    ...(direct && turnPrompt !== undefined ? { turnPrompt } : {}),
    ...(direct ? { deferDialogCommit(commit: () => void) { if (!terminal) dialogCommit = commit; } } : {}),
    ...(!options.freshSession && isCli(r.account.channel.kind) && input.resumePrompt !== undefined ? { resumePrompt: text(input.resumePrompt) } : {}),
    assertLive, terminal: () => terminal, beforeFinish,
    toolWaitMs: () => hostMs + (isBusy() ? performance.now() - busySince : 0),
    disconnect() { if (isBusy()) r.stop.abort(); },
    activity() { if (!ctx.abortSignal.aborted && !terminal) input.onActivity?.(); },
    hasBackupAccount() { assertLive(); return input.hasBackupAccount?.() ?? false; },
    markRetryBoundary() { assertLive(); if (!isBusy()) input.onRetryBoundary?.(); },
    onTransportRetry(reason) { assertLive(); input.onTransportRetry?.(reason); },
    delta(chunk) {
      assertLive();
      ensure(typeof chunk === "string" && output.length + chunk.length <= 262_144, "response_too_large");
      output += chunk;
      if (chunk) { tracker.track(chunk); notify(); input.onDelta(chunk); }
    },
    dispatched(priority) {
      assertLive();
      ensure(++calls <= MAX_MODEL_CALLS && (!priority || fast.requested), "turn_limit");
      tracker.dispatched();
      liveContextUsage = undefined;
      fast = { ...fast, dispatched: priority, observed: "unconfirmed" };
      reported = null;
    },
    contextBudget: tracker.snapshot,
    toolConclusions: () => ledger.formatForCompaction() || null,
    liveUsage(counts) { checkLease(); liveContextUsage = counts; tracker.observe(counts); notify(); },
    markCompactionExhausted() { checkLease(); compactionExhausted = true; notify(); },
    observed(model, tier, counts, contextUsage = counts) {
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
      // Some providers echo the last live counters in the terminal receipt. Keep the growth after that live frame.
      const duplicate = liveContextUsage && contextUsage &&
        liveContextUsage.inputTokens === contextUsage.inputTokens && liveContextUsage.outputTokens === contextUsage.outputTokens &&
        liveContextUsage.cachedInputTokens === contextUsage.cachedInputTokens && liveContextUsage.cacheWriteTokens === contextUsage.cacheWriteTokens;
      tracker.observe(duplicate ? undefined : contextUsage, true);
      notify();
    },
    async tool(id, wire, args) {
      assertLive();
      const tool = tools.get(wire);
      const parallelRead = tool !== undefined && isParallelReadOnlyCall(tool, args);
      ensure(tool && !inFlightWrite && (parallelRead || inFlightReads === 0), "tool_denied", "denied");
      assertTool(ctx, tool);
      ensure(!seen.has(text(id, 512)) && seen.size < MAX_SESSION_TOOL_CALLS, "duplicate_or_excess_call", "conflict");
      seen.add(id);
      const values = object(args);
      validateArguments(values);
      const serialized = JSON.stringify(values);
      ensure(serialized.length <= 1_048_576, "tool_input_too_large");
      let signature = "";
      try { signature = spinGuard.before(tool, values); } catch (error) { throw tripSpin(error); }
      tracker.tool(tool);
      const closeout = tool === "task.handoff" && tracker.handoffRequired();
      accountPrompt(wire + serialized, closeout);
      const frameLimit = agyTurnLimit + (closeout ? closeoutAllowance : 0);
      if (agy) ensure(frameLimit - framedChars >= 2, "context_too_long");
      if (!isBusy()) busySince = performance.now();
      if (parallelRead) inFlightReads++;
      else inFlightWrite = true;
      try {
        let reply: ToolReply;
        let toolThrew = false;
        try {
          ledger.startInFlight(id, tool, values);
          reply = await input.invoke(ctx, tool, values);
        } catch (error) {
          toolThrew = true;
          assertLive();
          const feedback = ctx.target.kind === "chat" ? runtimeToolFeedback(error) : undefined;
          if (!feedback) {
            ledger.record(tool, values, { value: { ok: false, reason: error instanceof RuntimeError ? error.reason : "工具调用未完成" } });
            ledger.finishInFlight(id);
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
        ledger.finishInFlight(id);
        checkLease();
        ledger.record(tool, values, reply);
        if (!reply.terminal && !toolThrew && tool !== "task.handoff" && !isFailedBusinessToolValue(reply.value)) {
          successfulBusinessToolCount += 1;
        }
        if (reply.terminal) {
          terminal = true;
          const modelReply = modelToolReply(reply, r.account.capabilities.supportsImageInput);
          tracker.track(JSON.stringify(modelReply.value) ?? "null");
          notify();
          return modelReply;
        }
        assertLive();
        let warning: SpinWarning | null = null;
        try { warning = spinGuard.after(signature, reply); } catch (error) { tripSpin(error); }
        if (warning) input.onSpinWarning?.(warning);
        reply = modelToolReply(reply, r.account.capabilities.supportsImageInput);
        const value = reply.value;
        const plain = value !== null && typeof value === "object" &&
          (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
        const withWarning = (result: unknown) => ({ result, _piosSpinWarning: warning });
        let fitted = warning ? plain ? { ...value, _piosSpinWarning: warning } : withWarning(value) : value;
        const remaining = agy ? Math.min(AGY_TOOL_RESULT_MAX_BYTES, frameLimit - framedChars) : Infinity;
        const size = (result: unknown) => utf8Bytes(JSON.stringify(result) ?? "null");
        if (warning && size(fitted) > remaining) {
          fitted = withWarning(truncateAgyValue(value, Math.max(0, remaining - size(withWarning(null)) + 4)));
        }
        if (size(fitted) > remaining) fitted = truncateAgyValue(value, remaining);
        const projected = tracker.snapshot(size(fitted));
        const handoff = canHandoff && (tracker.handoffRequired() || (projected.watermark === "critical" &&
          (!projected.spec.supportsInPlaceCompaction || compactionExhausted))) && tool !== "task.handoff";
        // Old unnegotiated Antigravity clients keep the framing advisories when no real usage is available.
        // Framing percentages are not used to decide handoff or reported as token watermarks.
        const legacy = legacyAgy && projected.source !== "usage";
        const ratio = (framedChars + size(fitted)) / agyTurnLimit;
        const level = legacy ? ratio >= .9 ? "critical" : ratio >= .75 ? "warning" : "safe" : projected.watermark;
        if (remaining >= (handoff ? 1024 : 256)) {
          const advisory = tracker.advisory(level);
          if (advisory || (handoff && !handoffAdvised)) {
            const percent = legacy ? advisory === "critical" ? 90 : 75 : Math.round((projected.ratio ?? 0) * 100);
            const _piosContextWarning = handoff ? `本轮工作内存估算约 ${percent}%。请立即收尾交棒。`
              : advisory === "critical" ? `本轮上下文已到临界水位（约 ${percent}%）。请立即收拢并保存进度。`
              : `本轮上下文已用约 ${percent}%。请收拢探索，尽快完成当前子步并保存进度。`;
            const wrapped = (result: unknown) => ({ ...(!agy && plain ? result as Record<string, unknown> : { result }),
              _piosContextWarning, ...(warning ? { _piosSpinWarning: warning } : {}),
              ...(handoff ? { _piosContextHandoff: CONTEXT_HANDOFF_NUDGE } : {}) });
            const base = wrapped(value);
            const candidate = size(base) <= remaining ? base : wrapped(truncateAgyValue(value, remaining - size(wrapped(null)) + 4));
            if (size(candidate) <= remaining) {
              fitted = candidate;
              if (handoff) { tracker.requireHandoff(); handoffAdvised = true; }
            }
          }
        }
        const frame = JSON.stringify(fitted) ?? "null";
        const bytes = utf8Bytes(frame);
        ensure(bytes <= remaining, "context_too_long");
        if (agy) framedChars += bytes;
        tracker.track(frame);
        notify();
        return fitted === value ? reply : { ...reply, value: fitted };
      } finally {
        if (parallelRead) inFlightReads--;
        else inFlightWrite = false;
        if (!isBusy()) hostMs += performance.now() - busySince;
      }
    },
  };
  const result = (): SessionResult => {
    checkLease();
    ensure(!tracker.handoffRequired() || terminal || hostHandedOff, "context_too_long");
    ensure(!isBusy() && calls && observations.length === calls, "missing_completion");
    if (observations.some(o => o.fast.observed !== fast.observed)) fast = { ...fast, observed: "unconfirmed" };
    if (observations.some(o => o.reportedModel !== reported)) reported = null;
    return frozen({ text: output, contextBudget: tracker.snapshot(), toolConclusions: ledger.lines(),
      ...(hostHandedOff ? { hostHandedOff: true } : {}), receipt: {
      calls, observations, route: { ...ctx.modelRoute, providerReportedModel: reported, fast }, usage,
    } });
  };
  return { io, result, fatal: () => spinFatal, finishChecks: () => finishChecks, beforeFinish,
    commitDialog() { if (!terminal && !hostHandedOff && !ctx.abortSignal.aborted) dialogCommit?.(); } };
}

/** The one-shot mint is bound by object identity. A spread clone, stale context or repeated start is invalid. */
export function createRunSession(ctx: RunContext) {
  const minted = issued.get(ctx);
  ensure(minted, "unissued_context", "denied");
  issued.delete(ctx);
  const { resources, budgetOptions } = minted;
  const museLimit = resources.account.channel.kind === "muse" ? resources.account.channel.models.find(m =>
    m.platform === process.platform && m.id === ctx.modelRoute.sent.model)?.contextLimit : undefined;
  const makeTracker = (windowTokens = museLimit) => createContextBudgetTracker(resolveContextBudget(
    resources.account.channel.kind, ctx.modelRoute.sent.model, windowTokens));
  const ledger = createToolConclusionLedger();
  let tracker = makeTracker(budgetOptions.contextWindowTokens);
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
    // A handoff must start from the redacted cold brief, not resume an earlier native thread on the backup.
    const options = { ...budgetOptions, ...input, ...(ctx.modelRoute.failoverFrom?.length ? { freshSession: true } : {}) };
    const invalidate = () => resources.cliSessions?.invalidateThread(ctx);
    const cli = isCli(resources.account.channel.kind);
    try {
      tracker = makeTracker(options.contextWindowTokens);
      const { io, result, fatal, finishChecks, beforeFinish, commitDialog } = sessionIO(ctx, resources, input, options, tracker, ledger);
      fatalError = fatal;
      io.assertLive();
      if (options.freshSession || !cli) invalidate();
      else native = resources.cliSessions?.lease(ctx, io);
      // Project direct runs are cold even with a provider routing key. Keep it on handoff/failover too.
      const adapterContext = options.freshSession && (cli || ctx.target.kind === "chat") ? Object.freeze({ ...ctx, threadKey: null })
        : native ? Object.freeze({ ...ctx, workspaceRoot: native.cwd }) : ctx;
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
      const dropNative = !native || tracker.handoffRequired() || receipt.hostHandedOff === true || (cli && options.shouldInvalidateCliSession?.());
      input.accept?.(receipt);
      accepted = true;
      if (dropNative) invalidate();
      if (!fatal()) commitDialog();
      return receipt;
    } catch (error) {
      if (cli && error instanceof RuntimeError && error.reason === "context_too_long") invalidate();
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
  // Handoff is itself a live tool call; its draft must contain only prior settled operations.
  return Object.freeze({ context: ctx, execute, abort, fixedEgress, settledToolConclusions: ledger.settledLines,
    budget: () => tracker.snapshot(), diagnostics: () => Object.freeze({ ...tracker.diagnostics(), toolConclusions: ledger.lines() }) });
}

import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { MAX_HANDOFFS_PER_REV } from "@pios/company";
import { evaluateContextBudget, resolveContextBudget, type ChannelKind, type ContextBudgetSnapshot,
  type Cursor, type ModelReceipt, type Run } from "@pios/contracts";
import { AGY_TURN_TOTAL_CHARS, allowedTools, createContextBudgetTracker, RuntimeError, wireName,
  type AdapterIO, type ExecutionAdapter, type RunBinding, type RunInput, type ToolDefinition } from "@pios/runtime";
import { cliSessionKey, createCliSessionPool } from "../packages/runtime/src/cli-session-pool.ts";
import { isCliContextTooLong } from "../packages/runtime/src/cli-child.ts";
import { createRunSession, issue } from "../packages/runtime/src/session.ts";
import { isApiContextOverflowText, receive } from "../packages/runtime/src/transport.ts";
import { chat, file, first, harness, project, rejects, start, worker } from "./company-support.ts";

test("ctx-1: channel budgets, model families, and validated window override", () => {
  const cases: readonly [ChannelKind, string, number, boolean][] = [
    ["gemini", "google/gemini-3-pro", 1_000_000, true], ["anthropic", "claude-sonnet-4.6", 200_000, true],
    ["openai", "gpt-5.4", 200_000, true], ["openai-responses", "o4-mini", 200_000, true],
    ["openai-compatible", "vendor/gpt-6", 200_000, true], ["openai-compatible", "qwen3", 128_000, true],
    ["openai", "gpt-4o", 128_000, true], ["openai-compatible", "unknown", 128_000, true],
    ["antigravity", "gemini-3-pro", 1_000_000, false], ["antigravity", "claude-sonnet-4.6", 200_000, false],
    ["antigravity", "unknown", 160_000, false], ["codex", "unknown", 200_000, false],
    ["muse", "meta/muse-spark", 1_000_000, false], ["muse", "muse-wonder-2", 1_000_000, false],
    ["muse", "muse-sparkling", 200_000, false], ["muse", "unknown", 200_000, false],
    ["claude-code", "unknown", 200_000, false], ["opencode", "claude-test", 128_000, false],
  ];
  for (const [channel, model, window, compacts] of cases) {
    const spec = resolveContextBudget(channel, model);
    assert.equal(spec.contextWindowTokens, window);
    assert.equal(spec.supportsInPlaceCompaction, compacts);
    assert.equal(evaluateContextBudget(spec, {}).budgetTokens, window - spec.maxOutputTokens - spec.reserveTokens);
    assert.equal(resolveContextBudget(channel, model, 16_001).contextWindowTokens, 16_001);
    for (const bad of [0, -10, 2.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      assert.deepEqual(resolveContextBudget(channel, model, bad), spec);
    }
  }
  assert.equal(evaluateContextBudget(resolveContextBudget("codex", "m", 1), {}).budgetTokens, 1);
});

test("ctx-1: exact watermark boundaries; unknown, estimated, and provider cache semantics", () => {
  const spec = { ...resolveContextBudget("openai", "gpt-5"), contextWindowTokens: 120,
    maxOutputTokens: 15, reserveTokens: 5 };
  const empty = evaluateContextBudget(spec, { usage: { inputTokens: null, outputTokens: 12 }, totalTrackedBytes: 0 });
  assert.deepEqual([empty.usedTokens, empty.ratio, empty.watermark, empty.source], [null, null, "safe", "unknown"]);
  const estimated = evaluateContextBudget(spec, { usage: { inputTokens: -1, outputTokens: NaN }, totalTrackedBytes: 208 });
  assert.deepEqual([estimated.usedTokens, estimated.ratio, estimated.watermark, estimated.source], [70, .7, "warning", "estimated"]);
  for (const [tokens, level] of [[0, "safe"], [69, "safe"], [70, "warning"], [84, "warning"], [85, "critical"], [120, "critical"]] as const) {
    const snapshot = evaluateContextBudget(spec, { usage: { inputTokens: tokens, outputTokens: 0 }, totalTrackedBytes: 900 });
    assert.deepEqual([snapshot.usedTokens, snapshot.ratio, snapshot.watermark, snapshot.source], [tokens, tokens / 100, level, "usage"]);
  }
  const input = { usage: { inputTokens: 60, cachedInputTokens: 70, cacheWriteTokens: 5, outputTokens: 5 }, postObservationBytes: 4 };
  assert.equal(evaluateContextBudget(spec, input).usedTokens, 77);
  for (const channelKind of ["anthropic", "claude-code"] as const) {
    assert.equal(evaluateContextBudget({ ...spec, channelKind }, input).usedTokens, 142);
  }
});

test("ctx-1: latest live usage replaces history, UTF-8 growth and diagnostics retain no tool payload", () => {
  const tracker = createContextBudgetTracker(resolveContextBudget("codex", "m", 120));
  tracker.track("中😀");
  assert.equal(tracker.snapshot().usedTokens, 3);
  assert.equal(tracker.snapshot().framedChars, 3);
  tracker.dispatched();
  tracker.observe({ inputTokens: 80, outputTokens: null });
  tracker.track("文件");
  tracker.observe({ inputTokens: null, outputTokens: null }, true);
  assert.equal(tracker.snapshot().usedTokens, 82);
  assert.equal(tracker.snapshot().estimatedDeltaTokens, 2);
  assert.equal(tracker.advisory(), "warning");
  assert.equal(tracker.advisory(), null);
  tracker.observe({ inputTokens: 95, outputTokens: 2 });
  assert.equal(tracker.advisory(), "critical");
  tracker.requireHandoff();
  tracker.tool("task.view");
  tracker.tool("/private/path/with-token");
  const diagnostic = tracker.diagnostics();
  assert.equal(diagnostic.lastToolName, "task.view");
  assert.equal(diagnostic.handoffTriggered, true);
  assert.equal(diagnostic.calls, 1);
  tracker.observe({ inputTokens: 12, outputTokens: 2 }, true);
  assert.deepEqual([tracker.snapshot().usedTokens, tracker.snapshot().watermark, tracker.snapshot().observedCalls], [14, "safe", 2]);
  assert.equal(tracker.handoffRequired(), true);
  assert.equal(tracker.advisory("critical"), null);
});

const tools = ["task.view", "task.handoff"].map(name => ({ name, description: "Fixture", inputSchema: { type: "object" } })) satisfies ToolDefinition[];
function setup(kind: ChannelKind, perform: (io: AdapterIO, ctx: Parameters<ExecutionAdapter["execute"]>[0]) => Promise<void>,
  { modelId = "fixture", ...options }: Pick<RunInput, "freshSession" | "contextWindowTokens" | "handoffSupported"> & { modelId?: string } = {}) {
  const model = { provider: "fixture", model: modelId, thinking: null, fast: false } as const;
  const abortSignal = new AbortController().signal;
  const role = { id: "version", roleId: "role", kind: "head", modelRoute: model, toolCaps: [] };
  const run = { id: "run", roleId: role.roleId, roleVersionId: role.id, target: { kind: "task", taskId: "task" },
    targetRev: 1, execSessionId: "session", attempt: 1, missionId: "mission", missionEpoch: 1, modelSnapshot: model, state: "running" };
  const account = { channel: { kind, id: "fixture", models: [] }, capabilities: { supportsAbort: true, supportsTools: true },
    sent: model, entry: { scope: "test", profile: { id: "test" } }, generation: 1, signal: abortSignal,
    assertCurrent() {}, release() {} } as unknown as AdapterIO["account"];
  const binding = { ...options, run, role, companyId: "company", tools: tools.map(x => x.name), threadKey: "thread",
    oneShot: false, ephemeral: false, abortSignal } as unknown as RunBinding;
  const adapter: ExecutionAdapter = { id: "fixture", capabilities: () => account.capabilities,
    async *execute(ctx, _signal, io) { await perform(io, ctx); yield { kind: "finished", outcome: "success" }; } };
  let disposals = 0;
  const files = { managed: { area: () => ({ cwd: "native", dispose() { disposals++; } }) } } as unknown as AdapterIO["files"];
  const attempt = { cwd: "attempt", dispose() {} } as AdapterIO["attempt"];
  const cliSessions = createCliSessionPool();
  return { open: () => createRunSession(issue("fixture", binding, { account, files, attempt, timeoutMs: 1000,
    adapter, stop: new AbortController(), assertLive() {}, cliSessions })), binding, cliSessions,
    disposals: () => disposals };
}
const input: RunInput = { system: "rules", prompt: "task", tools, onDelta() {},
  async invoke(_ctx, tool) { return { value: { ok: true }, terminal: tool === "task.handoff" }; } };

for (const kind of ["antigravity", "codex", "claude-code", "opencode", "muse", "openai"] as const) {
  test(`ctx-1: ${kind} live critical watermarks negotiate a bounded handoff`, async () => {
    const seen: ContextBudgetSnapshot[] = [];
    const budgetNudge = "当前上下文水位 92%，请立即调用 task.handoff 保存进度。";
    const fixture = setup(kind, async (io, ctx) => {
      // Fresh project runs discard local history, but retain the direct provider's prefix routing hint.
      assert.equal(ctx.threadKey, kind === "openai" ? "thread" : null);
      assert.equal(io.cliSession, undefined);
      assert.equal(io.priorTurns, undefined);
      assert.equal(io.resumePrompt, undefined);
      io.dispatched(false);
      const budget = io.contextBudget!().budgetTokens;
      io.liveUsage?.({ inputTokens: Math.floor(budget * .72), outputTokens: 0 });
      const warning = await io.tool("view0", wireName("task.view"), {});
      assert.match(JSON.stringify(warning.value), /_piosContextWarning/);
      assert.doesNotMatch(JSON.stringify(warning.value), /_piosContextHandoff/);
      io.liveUsage?.({ inputTokens: Math.floor(budget * .92), outputTokens: 0 });
      const critical = await io.tool("view1", wireName("task.view"), {});
      assert.equal(JSON.stringify(critical.value).includes("_piosContextHandoff"), kind !== "openai");
      if (kind === "openai") {
        io.markCompactionExhausted?.();
        const exhausted = await io.tool("view2", wireName("task.view"), {});
        assert.match(JSON.stringify(exhausted.value), /_piosContextHandoff/);
      }
      io.observed(null, null);
      const nudge = await io.beforeFinish?.();
      assert.match(nudge ?? "", /task\.handoff/);
      if (kind === "codex") assert.equal(nudge, budgetNudge);
      io.dispatched(false);
      assert.equal((await io.tool("handoff", wireName("task.handoff"), {})).terminal, true);
      io.observed(null, null, { inputTokens: 12, outputTokens: 4 });
    }, { handoffSupported: true, freshSession: true, contextWindowTokens: 1000 });
    const session = fixture.open();
    let closeouts = 0;
    const result = await session.execute({ ...input, priorTurns: [{ role: "user", text: "old" }], resumePrompt: "old",
      onContextBudget: snapshot => seen.push(snapshot),
      async beforeAccept({ budget, handoffRequired }) {
        assert.equal(handoffRequired, true);
        assert.equal(budget.watermark, "critical");
        closeouts++;
        return kind === "codex" ? { nudge: budgetNudge } : null;
      } });
    assert(seen.some(x => x.watermark === "warning" && x.source === "usage"));
    assert.equal(closeouts, 1);
    assert.deepEqual(result.contextBudget, session.budget());
    assert.equal(session.budget().usedTokens, 16);
    assert.equal(session.diagnostics().handoffTriggered, true);
    assert(!allowedTools(fixture.binding.role, { kind: "chat", messageId: "chat" } as Run["target"], ["task.handoff"]).includes("task.handoff"));
  });
}

test("ctx-1: a missed handoff is not accepted as success and retains diagnostics", async () => {
  let attempts = 0;
  const fixture = setup("codex", async io => {
    attempts++;
    if (attempts === 2) assert.match(io.prompt, /task\.handoff/);
    io.dispatched(false);
    const latest = { inputTokens: 800, outputTokens: 0 };
    io.liveUsage?.(latest);
    io.delta("后续");
    io.observed(null, null, { inputTokens: 20_000, outputTokens: 40 }, latest);
  }, { handoffSupported: true, freshSession: true, contextWindowTokens: 1000 });
  const session = fixture.open();
  await assert.rejects(session.execute({ ...input, maxClosureNudges: 0, accept() { assert.fail("missing handoff"); } }), /context_too_long/);
  assert.equal(attempts, 2);
  assert.equal(session.budget().usedTokens, 802);
  assert.equal(session.diagnostics().handoffTriggered, true);
});

test("CLI native reuse is dropped on overflow, deliberate handoff invalidation, or a fresh attempt", async () => {
  for (const kind of ["antigravity", "codex", "claude-code", "opencode", "muse"] as const) {
    let mode: "seed" | "overflow" | "invalidate" | "fresh" = "seed";
    const fixture = setup(kind, async (io, ctx) => {
      const key = cliSessionKey(ctx, io);
      if (mode === "fresh") assert.equal(key, undefined);
      else {
        assert(key);
        assert.equal(io.cliSession?.get(key), mode === "seed" ? undefined : "remembered");
        if (mode === "overflow") throw new RuntimeError("context_too_long");
        io.cliSession?.set(key, "remembered");
      }
      io.dispatched(false);
      io.observed(null, null);
    });
    try {
      await fixture.open().execute(input);
      mode = "overflow";
      await assert.rejects(fixture.open().execute(input), /context_too_long/);
      assert.equal(fixture.disposals(), 1);
      mode = "seed";
      await fixture.open().execute(input);
      mode = "invalidate";
      await fixture.open().execute({ ...input, shouldInvalidateCliSession: () => true });
      assert.equal(fixture.disposals(), 2);
      mode = "seed";
      await fixture.open().execute(input);
      mode = "fresh";
      await fixture.open().execute({ ...input, freshSession: true });
      assert.equal(fixture.disposals(), 3);
    } finally { fixture.cliSessions.close(); }
  }
});

test("Antigravity: only handoff closeout can use the bounded framing allowance", async () => {
  const fixture = setup("antigravity", async io => {
    io.dispatched(false);
    io.liveUsage?.({ inputTokens: 150_000, outputTokens: 0 });
    const initial = io.contextBudget!().framedChars;
    const prefix = wireName("task.view").length + JSON.stringify({ padding: "" }).length;
    await io.tool("view", wireName("task.view"), { padding: "x".repeat(AGY_TURN_TOTAL_CHARS - initial - prefix - 16) });
    assert.equal((await io.tool("finish", wireName("task.handoff"), { summary: "verified" })).terminal, true);
    io.observed(null, null);
  }, { handoffSupported: true });
  await fixture.open().execute(input);
});

test("Antigravity Gemini passes the legacy framing limit and hands off at the actual token watermark", async () => {
  const fixture = setup("antigravity", async io => {
    io.dispatched(false);
    const { budgetTokens, spec } = io.contextBudget!();
    assert.equal(spec.contextWindowTokens, 1_000_000);
    assert.equal(budgetTokens, 979_520);
    const wire = wireName("task.view");
    for (let page = 0; page < 2; page++) {
      const reply = await io.tool(`page-${page}`, wire, { page, padding: "x".repeat(350_000) });
      assert.doesNotMatch(JSON.stringify(reply.value), /_piosContextHandoff/);
    }
    assert(io.contextBudget!().framedChars > AGY_TURN_TOTAL_CHARS);
    assert.equal(io.contextBudget!().watermark, "safe");
    const critical = Math.ceil(budgetTokens * .85);
    io.liveUsage?.({ inputTokens: critical - 1, outputTokens: 0 });
    assert.equal(io.contextBudget!().watermark, "warning");
    io.liveUsage?.({ inputTokens: critical, outputTokens: 0 });
    assert.equal(io.contextBudget!().watermark, "critical");
    const reply = await io.tool("at-critical", wire, { page: 2 });
    assert.match(JSON.stringify(reply.value), /_piosContextHandoff/);
    assert.match(await io.beforeFinish?.() ?? "", /task\.handoff/);
    assert.equal((await io.tool("done", wireName("task.handoff"), { summary: "已保存进度" })).terminal, true);
    io.observed(null, null);
  }, { modelId: "gemini-3-pro", handoffSupported: true });
  const session = fixture.open();
  await session.execute(input);
  assert.equal(session.diagnostics().handoffTriggered, true);
});

test("overflow classification is bounded, status-specific, and never publishes upstream body", async t => {
  for (const text of ["context_length_exceeded", "maximum context length", "prompt is too long", "input exceeds limit",
    "exceeds the maximum number of tokens", "context window exceeded"]) assert.equal(isApiContextOverflowText(text), true);
  assert.equal(isApiContextOverflowText("x".repeat(8192) + "context_length_exceeded"), false);
  assert.equal(isCliContextTooLong({ error: { codexErrorInfo: "contextWindowExceeded" } }), true);
  assert.equal(isCliContextTooLong({ error: "provider unavailable" }), false);
  const server = createServer((req, res) => {
    const mode = req.url?.slice(1);
    res.writeHead(mode === "large" ? 413 : mode === "quota" ? 429 : 400);
    res.end(mode === "other" ? "Request schema invalid" : "context_length_exceeded; secret fixture-token");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert(address && typeof address === "object");
  for (const mode of ["large", "context", "other", "quota"]) {
    await assert.rejects(async () => {
      for await (const ignored of receive(`http://127.0.0.1:${address.port}/${mode}`, null, {}, {}, new AbortController().signal, 1000)) void ignored;
    }, err => err instanceof RuntimeError && !String(err).includes("fixture-token") &&
      (mode === "large" || mode === "context" ? err.reason === "context_too_long" && err.code === "bad_request" : err.reason !== "context_too_long"));
  }
});

function output(run: Run) {
  const fast = { requested: run.modelSnapshot.fast, dispatched: false, observed: "standard" } as const;
  const usage = { inputTokens: 123, outputTokens: 20 };
  return { text: "交接记录", receipt: { route: { selected: run.modelSnapshot, sent: run.modelSnapshot, transport: "openai",
    providerReportedModel: null, fast, accountGeneration: 1, accountScope: "fixture" as ModelReceipt["route"]["accountScope"],
    endpointRef: "fixture" as ModelReceipt["route"]["endpointRef"] }, usage, calls: 1,
    observations: [{ reportedModel: null, fast, usage }] } satisfies ModelReceipt };
}

test("ledger handoff atomically requeues the same revision and binds the draft and circuit", t => {
  const { store } = harness(t);
  const p = project(store, "交棒");
  const { child, employee } = worker(store, p);
  const draft = store.submitArtifact(employee.id, { ...file("阶段记录"), kind: "draft" });
  const final = store.submitArtifact(employee.id, file("不是交接草稿"));
  const checkpoint = { version: "1", nextStep: "只运行资格校验" };
  rejects("conflict", () => store.settleModelRun(employee.id, output(employee), { type: "handoff", artifactId: final.id, checkpoint }));
  rejects("bad_request", () => store.settleModelRun(employee.id, output(employee), { type: "handoff", checkpoint: { invalid: 12 } as unknown as Record<string, string> }));
  assert.equal(store.getRun(employee.id).state, "running");
  store.settleModelRun(employee.id, output(employee), { type: "handoff", artifactId: draft.id, checkpoint });
  const settled = store.getRun(employee.id);
  assert.equal(settled.state, "succeeded");
  assert.deepEqual(settled.checkpoint, checkpoint);
  assert.equal(settled.pendingUnknownEffects.length, 0);
  assert.equal(store.getTargetFailureCount(settled.id), 0);
  assert.equal(store.listIncidents({ missionId: p.root.id }).length, 0);
  const task = store.getMissionTree(p.root.id).tasks.find(x => x.id === child.id);
  assert.deepEqual([task?.state, task?.rev], ["queued", child.rev]);
  for (let i = 1; i <= MAX_HANDOFFS_PER_REV; i++) {
    const next = start(store, p.root, child);
    if (i === 1) {
      assert.notEqual(next.execSessionId, employee.execSessionId);
      rejects("conflict", () => store.settleModelRun(next.id, output(next), { type: "handoff", artifactId: draft.id, checkpoint }));
    }
    const settle = () => store.settleModelRun(next.id, output(next), { type: "handoff", checkpoint });
    if (i === MAX_HANDOFFS_PER_REV) {
      rejects("circuit_open", settle);
      assert.equal(store.getRun(next.id).state, "running");
      assert.deepEqual(store.getRun(next.id).checkpoint, null);
    } else settle();
  }
  const events = store.getEventsAfter(0 as Cursor, 500).events.filter(x => x.kind === "task.handoff");
  assert.equal(events.length, MAX_HANDOFFS_PER_REV);
  assert.equal(first(events).entityId, child.id);
  assert.deepEqual(first(events).payload, { epoch: p.root.epoch, runId: employee.id, artifactId: draft.id });
  const chatRun = chat(store, "不是任务目标");
  rejects("conflict", () => store.settleModelRun(chatRun.id, output(chatRun), { type: "handoff", checkpoint }));
});

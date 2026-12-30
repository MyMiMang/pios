import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import { AgentSession, type AgentSessionEventListener } from "@earendil-works/pi-coding-agent";
import { evaluateContextBudget, resolveContextBudget } from "@pios/contracts";
import { createDirectDialogCache, RuntimeError, type AdapterIO } from "@pios/runtime";
import { createPiDirectPerform } from "@pios/pi-adapter";
import { toPiUsage } from "../packages/pi-adapter/src/stream-bridge.ts";
import { api, array, callTool, chatReply, configure, environment, event, obj, server, turn, type Json } from "./runtime-support.ts";

const WINDOW = 8_192;
const summary = "previous-work-checkpoint";
const old = "historical-entry:" + "x".repeat(10_000);
// The SDK's 2,048-token tail includes system/tool definitions, not only the current user message.
const prompt = "current-task:" + "p".repeat(3_000);
const largePrompt = prompt + "p".repeat(5_400);
const history = [{ role: "user", text: old }, { role: "assistant", text: "earlier answer".repeat(420) }] as const;

function overflow(res: ServerResponse, status = 400) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { code: "context_length_exceeded" } }));
}

// Instrument the public subscription only. All decisions, summaries, projections and retries run in the real SDK.
async function setup(t: TestContext, handle: (body: Json, res: ServerResponse, n: number) => void, oneShot = false) {
  const events: string[] = [], requests: Json[] = [], deltas: string[] = [];
  const observations: Parameters<AdapterIO["observed"]>[] = [];
  const states = { exhausted: 0, deferred: 0, toolCalls: 0, window: 0, maxTokens: 0, enabled: false };
  const subscribe = AgentSession.prototype.subscribe;
  t.mock.method(AgentSession.prototype, "subscribe", function(this: AgentSession, listener: AgentSessionEventListener) {
    states.window = this.model?.contextWindow ?? 0;
    states.maxTokens = this.model?.maxTokens ?? 0;
    states.enabled = this.autoCompactionEnabled;
    return subscribe.call(this, e => {
      if (e.type === "compaction_start") events.push(`start:${e.reason}`);
      if (e.type === "compaction_end") events.push(`end:${e.reason}:${e.result ? "ok" : "failed"}:${e.willRetry}`);
      listener(e);
    });
  });
  const mock = await server(t, (body, res) => handle(body, res, requests.push(body)));
  const perform = createPiDirectPerform({ dialogCache: createDirectDialogCache() });
  const h = environment(t, { runtime: {
    directPerform(ctx, signal, io) {
      return perform({ ...ctx, threadKey: "compaction" }, signal, {
        ...io,
        observed(...args) { observations.push(args); io.observed(...args); },
        markCompactionExhausted() { states.exhausted++; io.markCompactionExhausted?.(); },
        deferDialogCommit(commit) { states.deferred++; io.deferDialogCommit?.(commit); },
      });
    },
  } });
  await configure(h.runtime, api(mock.url));
  const { session, input, controller } = turn(h, undefined, oneShot ? [] : ["department.view"]);
  const execute = (withHistory = true, request = prompt) => session.execute({
    ...input, system: "main-system", prompt: request, contextWindowTokens: WINDOW,
    ...(withHistory ? { priorTurns: history } : {}), contextFingerprint: "fixture",
    async invoke() { states.toolCalls++; return { value: { result: "recent-tool-result:" + "z".repeat(8_500) } }; },
    onDelta(text) { deltas.push(text); },
  });
  return { execute, events, states, requests, deltas, observations, controller };
}

function threshold(res: ServerResponse) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  event(res, { usage: { prompt_tokens: 7_780, completion_tokens: 20 }, choices: [{ delta: { tool_calls: [
    { index: 0, id: "first", function: { name: "department__view", arguments: "{}" } },
  ] }, finish_reason: "tool_calls" }] });
  res.end("data: [DONE]\n\n");
}

function assertSummaryRequest(body: Json, expected: string) {
  assert.equal(body.tools, undefined);
  assert.equal(body.model, "chat");
  const messages = array(body.messages).map(obj);
  assert.equal(messages.length, 2);
  assert.equal(messages[0]?.role, "system");
  assert.notEqual(messages[0]?.content, "main-system");
  assert.equal(messages[1]?.role, "user");
  assert.ok(String(messages[1]?.content).includes(expected));
}

const tooLong = (error: unknown) => error instanceof RuntimeError && error.reason === "context_too_long";

test("ctx-4: session model and compaction settings are resolved from the attempt budget; CLI is excluded", () => {
  const runner = readFileSync(new URL("../packages/pi-adapter/src/session-runner.ts", import.meta.url), "utf8");
  assert.doesNotMatch(runner, /compaction:\s*\{\s*enabled:\s*false|contextWindow:\s*[\d_]+/);
  assert.match(runner, /resolveContextBudget\(io.account.channel.kind, modelId,/);
  assert.match(runner, /contextWindow:\s*budget.contextWindowTokens/);
  assert.match(runner, /retry:\s*\{\s*enabled:\s*false/);
  for (const channel of ["antigravity", "claude-code", "codex", "opencode", "muse"] as const)
    assert.equal(resolveContextBudget(channel, "fixture", WINDOW).supportsInPlaceCompaction, false);
  const usage = { inputTokens: 700, outputTokens: 3, cachedInputTokens: 400, cacheWriteTokens: 100 };
  assert.equal(toPiUsage(usage, "anthropic").totalTokens, 1_203);
  for (const channel of ["openai", "openai-compatible", "openai-responses", "gemini"] as const) {
    const pi = toPiUsage(usage, channel);
    assert.equal(pi.input + pi.cacheRead, 700);
    assert.equal(pi.totalTokens, 703);
  }
});

test("ctx-4: SDK threshold silently summarizes before the next tool turn, shrinks history and fences cache", { timeout: 8_000 }, async t => {
  const r = await setup(t, (_body, res, n) => {
    if (n === 1) threshold(res);
    else if (n === 2) chatReply(res, summary, { usage: { prompt_tokens: 2_900, completion_tokens: 20 } });
    else chatReply(res, "finished", { usage: { prompt_tokens: 2_400, completion_tokens: 1 } });
  });
  const result = await r.execute(false, largePrompt);
  assert.deepEqual(r.events, ["start:threshold", "end:threshold:ok:false"]);
  const budget = resolveContextBudget("openai", "chat", WINDOW);
  assert.deepEqual(r.states, { exhausted: 0, deferred: 0, toolCalls: 1, enabled: true,
    window: budget.contextWindowTokens, maxTokens: budget.maxOutputTokens });
  assert.equal(r.requests.length, 3);
  assertSummaryRequest(r.requests[1]!, "current-task:");
  const after = array(r.requests[2]?.messages).map(obj);
  assert.ok(after.some(m => m.role === "user" && String(m.content).includes(summary)));
  assert.ok(!JSON.stringify(after).includes("current-task:"));
  assert.ok(JSON.stringify(after).length < (JSON.stringify(r.requests[0]?.messages).length + 8_500) * 0.65);
  assert.equal(after.filter(m => m.role === "tool" && m.tool_call_id === "first").length, 1);
  assert.equal(after[0]?.content, "main-system");
  assert.equal(result.receipt.calls, 3);
  assert.equal(result.receipt.usage.inputTokens, 13_080);
  // Buffered text is delivered after the final usage frame, so it counts as post-observation growth.
  const expected = evaluateContextBudget(budget, { usage: { inputTokens: 2_400, outputTokens: 1 },
    postObservationBytes: Buffer.byteLength("finished") });
  assert.equal(result.contextBudget?.usedTokens, expected.usedTokens);
  assert.equal(result.text, "finished");
  assert.equal(r.deltas.join(""), "finished");
});

for (const status of [400, 413]) {
  test(`ctx-4: HTTP ${status} overflow compacts and retries exactly once through the SDK`, { timeout: 8_000 }, async t => {
    const r = await setup(t, (_body, res, n) => {
      if (n === 1) overflow(res, status);
      else if (n === 2) chatReply(res, summary);
      else chatReply(res, "recovered");
    });
    const result = await r.execute();
    assert.deepEqual(r.events, ["start:overflow", "end:overflow:ok:true"]);
    assert.equal(r.requests.length, 3);
    assert.equal(r.states.exhausted, 0);
    assert.equal(r.states.deferred, 0);
    assertSummaryRequest(r.requests[1]!, "historical-entry:");
    const after = JSON.stringify(r.requests[2]?.messages);
    assert.ok(after.includes(summary) && after.includes(prompt) && !after.includes(old));
    assert.ok(after.length < JSON.stringify(r.requests[0]?.messages).length * 0.6);
    assert.equal(result.text, "recovered");
    assert.deepEqual(r.deltas, ["recovered"]);
    assert.equal(result.receipt.calls, 3);
    assert.equal(result.receipt.observations.length, 3);
    assert.equal(result.receipt.observations[0]?.usage.inputTokens, null);
  });
}

test("ctx-4: a split history and oversized user turn require two private summaries but only one retry", { timeout: 8_000 }, async t => {
  const r = await setup(t, (_body, res, n) => {
    if (n === 1) overflow(res);
    else if (n === 2) chatReply(res, summary);
    else if (n === 3) chatReply(res, "turn-checkpoint");
    else chatReply(res, "recovered");
  });
  const result = await r.execute(true, largePrompt);
  assert.deepEqual(r.events, ["start:overflow", "end:overflow:ok:true"]);
  assert.equal(r.requests.length, 4);
  assertSummaryRequest(r.requests[1]!, "historical-entry:");
  assertSummaryRequest(r.requests[2]!, "current-task:");
  const after = JSON.stringify(r.requests[3]?.messages);
  assert.ok(after.includes(summary) && after.includes("turn-checkpoint") && !after.includes(old));
  assert.equal(result.receipt.calls, 4);
  assert.equal(result.receipt.observations.length, 4);
  assert.deepEqual(r.deltas, ["recovered"]);
});

for (const failure of ["summary overflow", "summary tool", "retry overflow", "threshold summary"] as const) {
  test(`ctx-4: ${failure} fails closed once, never loops or leaks summary output`, { timeout: 8_000 }, async t => {
    const r = await setup(t, (_body, res, n) => {
      if (n === 1 && failure === "threshold summary") threshold(res);
      else if (n === 2 && failure === "retry overflow") chatReply(res, summary);
      else if (n === 2 && failure === "summary tool") callTool(res, "department.view", {});
      else overflow(res);
    });
    await assert.rejects(r.execute(failure !== "threshold summary"), tooLong);
    assert.equal(r.states.exhausted, 1);
    assert.equal(r.states.toolCalls, failure === "threshold summary" ? 1 : 0);
    assert.equal(r.requests.length, failure === "retry overflow" ? 3 : 2);
    if (failure !== "retry overflow") {
      assert.equal(r.observations.length, 2, "exactly one receipt for the main turn and one for the summary");
      if (failure !== "summary tool") {
        const unknown = { inputTokens: null, outputTokens: null };
        assert.deepEqual(r.observations[1], [null, null, unknown, unknown]);
      }
    }
    assert.equal(r.events.length, 2);
    assert.equal(r.states.deferred, 0);
    assert.deepEqual(r.deltas, []);
  });
}

for (const oneShot of [true, false]) {
  test(`ctx-4: ${oneShot ? "oneShot disabled" : "no viable SDK cut point"} falls back without an extra call`, async t => {
    const r = await setup(t, (_body, res) => overflow(res), oneShot);
    await assert.rejects(r.execute(oneShot), tooLong);
    assert.equal(r.states.enabled, !oneShot);
    assert.equal(r.states.exhausted, 1);
    assert.equal(r.requests.length, 1);
    assert.deepEqual(r.events, []);
  });
}

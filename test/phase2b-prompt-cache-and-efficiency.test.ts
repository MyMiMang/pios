import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelKind, CompanyId, Id, MissionId, RoleId } from "@pios/contracts";
import { createPiDirectPerform } from "@pios/pi-adapter";
import { createRuntime, type ModelContext, type Obj } from "@pios/runtime";
import { createBridgeState, enforceReadOnlySpin, foldToolHistory, recordReadOnlyTools, toPiUsage } from "../packages/pi-adapter/src/stream-bridge.ts";
import { requestBody, startDialog } from "../packages/runtime/src/api-request.ts";
import { readTurn } from "../packages/runtime/src/api-response.ts";
import { api, array, configure, environment, event, model, obj, selection, server, turn } from "./runtime-support.ts";

const system = "冻结的岗位职责\n不得改变安全边界";
const tools = ["pi.read", "pi.grep"].map(name => ({ name, description: name, inputSchema: { type: "object" } }));
const modelContext: ModelContext = {
  abortSignal: new AbortController().signal, workspaceRoot: "", oneShot: false,
  modelRoute: { sent: selection(), transport: "test" },
  companyId: "company-1" as CompanyId, roleId: "role-1" as RoleId,
  execSessionId: "session-1" as Id<"session">, missionId: null,
};

// Request construction and parsing use only these fields of the adapter I/O.
function protocolFixture(kind: ChannelKind, endpoint = "https://api.openai.com/v1/chat/completions") {
  return {
    account: { channel: api(endpoint, kind), capabilities: model().capabilities, entry: { secret: "fixture" } },
    system, prompt: "用户输入", images: [], tools, delta() {}, assertLive() {},
  } satisfies Parameters<typeof requestBody>[1] & Parameters<typeof readTurn>[0];
}

test("OpenAI cache keys remain stable across tool rounds and are scoped to company, role, session/mission and model", () => {
  for (const kind of ["openai-responses", "openai", "openai-compatible"] as const) {
    const io = protocolFixture(kind);
    const dialog = startDialog(io);
    const key = (ctx: ModelContext = modelContext) => requestBody(ctx, io, dialog).body.prompt_cache_key;
    const initial = key();
    assert.equal(typeof initial, "string");
    assert.match(String(initial), /^pios-[\da-f]{48}$/);
    dialog.push({ role: "assistant", content: "另一轮工具调用" });
    assert.equal(key(), initial);
    const second = { ...modelContext, execSessionId: "session-2" as Id<"session"> };
    assert.notEqual(key(second), initial);
    const missionId = "mission-1" as MissionId;
    const mission = { ...modelContext, missionId };
    assert.notEqual(key(mission), initial);
    assert.equal(key({ ...second, missionId }), key(mission));
    assert.notEqual(key({ ...modelContext, roleId: "role-2" as RoleId }), initial);
    assert.notEqual(key({ ...modelContext, companyId: "company-2" as CompanyId }), initial);
    assert.notEqual(key({ ...modelContext, modelRoute: { ...modelContext.modelRoute, sent: selection({ model: "chat-2" }) } }), initial);
  }
  const thirdParty = protocolFixture("openai-compatible", "https://gateway.example.test/v1/chat/completions");
  const body = requestBody(modelContext, thirdParty, startDialog(thirdParty)).body;
  assert(!Object.hasOwn(body, "prompt_cache_key"));
  assert(!Object.hasOwn(body, "stream_options"));
});

test("Anthropic marks only the system, final tool and final user block, without modifying the dialog", () => {
  const io = protocolFixture("anthropic");
  const dialog = startDialog(io);
  let body = requestBody(modelContext, io, dialog).body;
  assert.deepEqual(body.system, [{ type: "text", text: system, cache_control: { type: "ephemeral" } }]);
  const originalUser = array(obj(array(body.messages)[0]).content);
  assert.deepEqual(obj(originalUser[0]).cache_control, { type: "ephemeral" });
  const lastTool = array(body.tools).map(obj);
  assert.equal(lastTool.length, 2);
  assert(!Object.hasOwn(lastTool[0]!, "cache_control"));
  assert.deepEqual(lastTool[1]!.cache_control, { type: "ephemeral" });
  assert(!JSON.stringify(dialog).includes("cache_control"));

  // Even a replayed wire message with an old marker cannot accumulate breakpoints.
  dialog[0] = obj(array(body.messages)[0]);
  for (let n = 0; n < 3; n++) {
    dialog.push({ role: "assistant", content: [{ type: "tool_use", id: `call-${n}` }] }, {
      role: "user", content: [{ type: "tool_result", tool_use_id: `call-${n}`, content: "原文" },
        { type: "text", text: `补充 ${n}` }],
    });
    const before = structuredClone(dialog);
    body = requestBody(modelContext, io, dialog).body;
    assert.deepEqual(dialog, before);
    const messages = array(body.messages).map(obj);
    const marked = messages.flatMap(message => array(message.content).map(obj)).filter(block => Object.hasOwn(block, "cache_control"));
    assert.deepEqual(marked, [{ type: "text", text: `补充 ${n}`, cache_control: { type: "ephemeral" } }]);
    assert.equal(JSON.stringify(body).match(/"cache_control":/g)?.length, 3);
    assert.equal(obj(array(body.system)[0]).text, system);
  }
  const finalResults = { role: "user", content: [{ type: "tool_result", tool_use_id: "last", content: "最后一次读取" }] };
  body = requestBody(modelContext, { ...io, tools: [] }, [...dialog, finalResults]).body;
  assert.deepEqual(array(obj(array(body.messages).at(-1)).content), [
    { type: "tool_result", tool_use_id: "last", content: "最后一次读取", cache_control: { type: "ephemeral" } },
  ]);
  assert.equal(body.tools, undefined);
});

function chatJson(usage: Obj): Obj {
  return { choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage };
}
function anthropicJson(usage: Obj): Obj {
  return { content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage };
}

test("all four protocols parse real cache counts, preserve token semantics and keep absent/invalid fields optional", () => {
  const fixtures = [
    ["openai-responses", { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
      usage: { input_tokens: 100, output_tokens: 5, input_tokens_details: { cached_tokens: 21 } } }, 21],
    ["openai", chatJson({ prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 22 } }), 22],
    ["openai-compatible", chatJson({ prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } }), 0],
    ["anthropic", anthropicJson({ input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 23,
      cache_creation_input_tokens: 7 }), 23],
    ["gemini", { candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 5, cachedContentTokenCount: 24 } }, 24],
  ] as const;
  for (const [kind, response, cachedInputTokens] of fixtures) {
    const reader = readTurn(protocolFixture(kind), 0);
    reader.push("json", response);
    const usage = reader.finish().usage;
    const write = kind === "anthropic" ? 7 : undefined;
    assert.deepEqual(usage, { inputTokens: 100, outputTokens: 5, cachedInputTokens,
      ...(write === undefined ? {} : { cacheWriteTokens: write }) }, kind);
    assert.deepEqual(toPiUsage(usage), {
      input: 100, output: 5, cacheRead: cachedInputTokens, cacheWrite: write ?? 0, totalTokens: 105,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    });
  }
  for (const value of [null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "7"]) {
    const reader = readTurn(protocolFixture("anthropic"), 0);
    reader.push("json", anthropicJson({ input_tokens: 9, output_tokens: 2, cache_read_input_tokens: value,
      cache_creation_input_tokens: value }));
    const usage = reader.finish().usage;
    assert.deepEqual(usage, { inputTokens: 9, outputTokens: 2 });
    assert.equal(toPiUsage(usage).cacheRead, 0);
    assert.equal(toPiUsage(usage).cacheWrite, 0);
  }
});

test("streaming Anthropic observations retain start-cache counters, sum across rounds and keep one system prefix", async t => {
  const requests: Obj[] = [];
  const mock = await server(t, (body, res) => {
    requests.push(body);
    const index = requests.length;
    const tool = index < 3;
    assert(index <= 3);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const usage = index === 1 ? { cache_read_input_tokens: 5, cache_creation_input_tokens: 2 }
      : index === 3 ? { cache_read_input_tokens: 11, cache_creation_input_tokens: 0 } : {};
    event(res, { type: "message_start", message: { model: "echo", usage: { input_tokens: 10, ...usage } } });
    event(res, { type: "content_block_start", index: 0, content_block: tool
      ? { type: "tool_use", id: `tool-${index}`, name: "pi__read", input: {} } : { type: "text", text: "完成" } });
    event(res, { type: "content_block_stop", index: 0 });
    event(res, { type: "message_delta", delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 3 } });
    event(res, { type: "message_stop" });
    res.end();
  });
  const h = environment(t);
  await configure(h.runtime, api(mock.url, "anthropic"));
  const { session, input } = turn(h, selection(), ["pi.read"]);
  let invoked = 0;
  const result = await session.execute({ ...input, system, async invoke() { invoked++; return { value: "已读" }; } });
  assert.equal(invoked, 2);
  assert.equal(result.text, "完成");
  assert.equal(requests.length, 3);
  for (const body of requests) assert.deepEqual(body.system, requests[0]!.system);
  assert.deepEqual(result.receipt.usage, { inputTokens: 30, outputTokens: 9, cachedInputTokens: 16, cacheWriteTokens: 2 });
  assert.deepEqual(result.receipt.observations.map(observation => observation.usage), [
    { inputTokens: 10, outputTokens: 3, cachedInputTokens: 5, cacheWriteTokens: 2 },
    { inputTokens: 10, outputTokens: 3 },
    { inputTokens: 10, outputTokens: 3, cachedInputTokens: 11, cacheWriteTokens: 0 },
  ]);
});

const oldContent = "首|" + "甲😀".repeat(740) + "|尾";
function takePrefix(text: string, limit: number) {
  let output = "", bytes = 0;
  for (const char of text) {
    bytes += Buffer.byteLength(char);
    if (bytes > limit) break;
    output += char;
  }
  return output;
}

function vendorResults(kind: ChannelKind, texts: string[]): Obj[] {
  if (kind === "anthropic") return [{ role: "user", content: texts.map((content, i) =>
    ({ type: "tool_result", tool_use_id: `call-${i}`, content })) }];
  if (kind === "gemini") return [{ role: "user", parts: texts.map(result => ({ functionResponse: { response: { result } } })) }];
  if (kind === "openai-responses") return texts.map((output, i) => ({ type: "function_call_output", call_id: `call-${i}`, output }));
  return texts.map((content, i) => ({ role: "tool", tool_call_id: `call-${i}`, content }));
}
function firstResult(kind: ChannelKind, message: Obj): string {
  const first = (value: unknown) => obj(array(value)[0]);
  const value = kind === "anthropic" ? first(message.content).content
    : kind === "gemini" ? obj(obj(first(message.parts).functionResponse).response).result
    : kind === "openai-responses" ? message.output : message.content;
  assert.equal(typeof value, "string");
  return String(value);
}

test("UTF-8 projection folds only old results larger than 4 KiB, counting tool rounds not tool calls", () => {
  const bytes = Buffer.byteLength(oldContent);
  const head = takePrefix(oldContent, 1536);
  const tail = [...takePrefix([...oldContent].reverse().join(""), 1024)].reverse().join("");
  const exact = "a".repeat(4096);
  for (const kind of ["openai-compatible", "openai-responses", "anthropic", "gemini"] as const) {
    const original: Obj[] = [{ role: "user", content: oldContent }];
    const groups: number[] = [];
    for (const batch of [[oldContent, oldContent], [exact], [oldContent, oldContent, oldContent], [oldContent]]) {
      original.push({ role: "assistant", content: "工具轮" });
      groups.push(original.length);
      original.push(...vendorResults(kind, batch));
    }
    const saved = structuredClone(original);
    const sent = foldToolHistory(original, kind);
    assert.deepEqual(original, saved);
    assert.notEqual(sent, original);
    assert.deepEqual(sent[0], original[0]);
    const folded = firstResult(kind, sent[groups[0]!]!);
    assert(folded.startsWith(head + "\n"));
    assert(folded.endsWith("\n" + tail));
    assert(folded.includes(`原始 ${bytes} 字节`));
    assert(folded.includes("重新定向读取"));
    assert(!folded.includes("\uFFFD"));
    assert.equal(firstResult(kind, sent[groups[1]!]!), exact);
    assert.deepEqual(sent.slice(groups[2]), original.slice(groups[2]));
  }
});

test("read-only tracking recognizes aliases and same parameters; an intervening write clears both counters", () => {
  const bridge = createBridgeState();
  const read = (args: Obj, name = "artifact__read") => {
    recordReadOnlyTools(bridge, [{ id: "call", name, args }]);
    enforceReadOnlySpin(bridge);
  };
  for (let i = 0; i < 31; i++) read({ id: `item-${i}` });
  assert.equal(bridge.reminderPending, false);
  read({ id: "item-31" }, "workspace.read");
  assert.equal(bridge.readOnlySteps, 32);
  assert.equal(bridge.reminderPending, true);
  bridge.reminderCount++;
  for (let i = 32; i < 63; i++) read({ id: `item-${i}` });
  assert.throws(() => read({ id: "item-63" }), /read_only_spin/);
  assert.equal(bridge.readOnlySteps, 64);
  recordReadOnlyTools(bridge, [{ id: "write", name: "edit", args: {} }]);
  assert.equal(bridge.readOnlySteps, 0);
  assert.equal(bridge.repeatedReadOnly, 0);
  assert.equal(bridge.reminderPending, false);
  read({ id: "item", offsetBytes: 1 });
  read({ offsetBytes: 1, id: "item" }, "artifact.read");
  assert.equal(bridge.reminderPending, false);
  read({ id: "item", offsetBytes: 1 });
  assert.equal(bridge.reminderPending, true);
  assert.equal(bridge.repeatedReadOnly, 3);
  bridge.reminderCount++;
  read({ id: "item", offsetBytes: 1 });
  assert.throws(() => read({ id: "item", offsetBytes: 1 }), /read_only_spin/);
  assert.equal(bridge.repeatedReadOnly, 5);
});

test("Pi preserves request prefixes between folding checkpoints and reminds without blocking tools", async t => {
  const toolResult = { content: oldContent, nextOffsetBytes: 8192, hasMore: true };
  const checkpoint = 2 + Math.floor(32_768 / Buffer.byteLength(JSON.stringify(toolResult))) + 1;
  const paths = [...Array.from({ length: 8 }, (_, i) => `item-${i}`), "retry", "retry", "retry"];
  const requests: Obj[] = [];
  const mock = await server(t, (body, res) => {
    const i = requests.length;
    requests.push(body);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (i < paths.length) {
      event(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: `call-${i}`,
        function: { name: "pi__read", arguments: JSON.stringify({ path: paths[i] }) } }] }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 10, completion_tokens: 1, prompt_tokens_details: { cached_tokens: i } } });
    } else {
      assert.equal(i, paths.length);
      event(res, { choices: [{ delta: { content: "完成" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 1 } });
    }
    res.end("data: [DONE]\n\n");
  });
  const base = environment(t);
  const runtime = createRuntime(base.store.instanceId, base.files, undefined, undefined, { directPerform: createPiDirectPerform({ foldCheckpointBytes: 32_768 }) });
  await configure(runtime, api(mock.url, "openai"));
  const { session, input } = turn({ ...base, runtime }, selection(), ["pi.read"]);
  const invoked: unknown[] = [];
  const result = await session.execute({ ...input, system, async invoke(_ctx, name, args) {
    assert.equal(name, "pi.read");
    invoked.push(args.path);
    return { value: toolResult };
  } });
  assert.deepEqual(invoked, paths);
  assert.equal(result.text, "完成");
  assert.equal(result.receipt.usage.cachedInputTokens, 55);
  assert.equal(requests.length, paths.length + 1);
  assert(checkpoint > 5 && checkpoint < paths.length);
  const cacheKey = requests[0]!.prompt_cache_key;
  assert.match(String(cacheKey), /^pios-[\da-f]{48}$/);
  for (const [round, body] of requests.entries()) {
    assert.equal(body.prompt_cache_key, cacheKey);
    const messages = array(body.messages).map(obj);
    assert.deepEqual(messages[0], { role: "system", content: system });
    const toolMessages = messages.filter(message => message.role === "tool");
    assert.equal(toolMessages.length, round);
    if (round === 0) continue;
    const last = obj(JSON.parse(String(toolMessages.at(-1)?.content)));
    assert.equal(last.content, oldContent);
    assert.equal(last.nextOffsetBytes, 8192);
    assert.equal(last.hasMore, true);
    assert.equal(String(last.efficiencyReminder).includes("[效率提醒]"), round === paths.length);
    const previous = array(requests[round - 1]!.messages);
    const prefix = JSON.stringify(messages.slice(0, previous.length));
    if (round === checkpoint) assert.notEqual(prefix, JSON.stringify(previous));
    else assert.equal(prefix, JSON.stringify(previous), `unchanged prefix at round ${round}`);
    for (const [i, message] of toolMessages.entries()) {
      const value = obj(JSON.parse(String(message.content)));
      if (round >= checkpoint && i < checkpoint - 2) {
        assert.equal(value.folded, true);
        assert.match(String(value.content), /旧工具输出已折叠/);
      } else assert.equal(value.content, oldContent);
    }
  }
});

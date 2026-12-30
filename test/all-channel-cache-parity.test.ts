import assert from "node:assert/strict";
import { test } from "node:test";
import { observedContextTokens } from "@pios/contracts";
import type { ModelContext } from "@pios/runtime";
import { runVoiceMode } from "../apps/desktop/voice-mode-runner.ts";
import { requestBody, userDialogMessage } from "../packages/runtime/src/api-request.ts";
import { createDirectDialogCache, dialogBytes } from "../packages/runtime/src/dialog-cache.ts";
import { api, array, chatReply, configure, environment, model, obj, selection, server, turn } from "./runtime-support.ts";

// Replace only the vendor process. Usage updates still pass through the actual ACP transport and receipt.
const acpPeer = String.raw`
const { createInterface } = require('node:readline');
const { updates, final } = JSON.parse(process.argv[1]);
const send = frame => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
const sessionId = 'cache-usage';
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line);
  const result = value => send({ id, result: value });
  const update = value => send({ method: 'session/update', params: { sessionId, update: value } });
  if (method === 'initialize') return result({ protocolVersion: 1 });
  if (method === 'session/new') return result({ sessionId, models: {
    currentModelId: 'chat', availableModels: [{ modelId: 'chat' }],
  } });
  if (method !== 'session/prompt') throw new Error('unexpected method: ' + method);
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '完成' } });
  for (const usage of updates) update({ sessionUpdate: 'usage_update', ...usage });
  return result({ stopReason: 'end_turn', modelId: 'chat', usage: final });
});
`;

for (const kind of ["antigravity", "opencode", "muse"] as const) {
  test(`${kind} records ACP read/write/thought tokens and computes the occupied context`, async t => {
    const updates = [
      { inputTokens: 31, outputTokens: 7, thoughtTokens: 5, cachedReadTokens: 80, cachedWriteTokens: 3 },
      { thoughtTokens: 13 },
      { cachedReadTokens: 82 },
    ];
    const max = Number.MAX_SAFE_INTEGER;
    let final: { thoughtTokens: number; outputTokens?: number };
    const h = environment(t, { signedInCli: true, program: () => ({ file: process.execPath,
      args: ["-e", acpPeer, JSON.stringify({ updates, final })] }) });
    try {
      await configure(h.runtime, { kind, id: "loop", models: [model("chat", { requiresIsolatedHome: true })] });
      for (const [usage, outputTokens, contextTokens] of [
        [{ thoughtTokens: 17 }, 12, 128],
        [{ outputTokens: 8, thoughtTokens: 6 }, 14, 130],
        [{ outputTokens: max, thoughtTokens: 2 }, max, max],
      ] as const) {
        final = usage;
        const { session, input, run } = turn(h);
        const result = await session.execute(input);
        const expected = { inputTokens: 31, outputTokens, cachedInputTokens: 82, cacheWriteTokens: 3 };
        assert.equal(result.text, "完成");
        assert.deepEqual(result.receipt.usage, expected);
        assert.deepEqual(result.receipt.observations.map(observation => observation.usage), [expected]);
        assert.equal(observedContextTokens(kind, expected), contextTokens);
        assert.equal(result.contextBudget?.usedTokens, contextTokens);
        h.store.finishRun(run.id);
      }
    } finally { await h.runtime.close(); }
  });
}

const image = { mediaType: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/axoAAAAASUVORK5CYII=" };
const ephemeral = { type: "ephemeral" };

test("Anthropic marks the last eligible image block without modifying or accumulating markers in the dialog", () => {
  const account = { channel: api("https://anthropic.example.test/v1/messages", "anthropic"),
    capabilities: model().capabilities, entry: { secret: "fixture" } };
  const io = { account, system: "rules", prompt: "看图", images: [image],
    tools: ["pi.read", "pi.grep"].map(name => ({ name, description: "read-only", inputSchema: { type: "object" } })) };
  const ctx: ModelContext = { oneShot: true, workspaceRoot: "", abortSignal: new AbortController().signal,
    modelRoute: { sent: selection(), transport: "anthropic" } };
  const prior = [
    { role: "user", content: [{ type: "text", text: "历史请求", cache_control: ephemeral }] },
    { role: "assistant", content: [{ type: "text", text: "历史答案", cache_control: ephemeral }] },
  ];
  const message = userDialogMessage("anthropic", io.prompt, io.images);
  const [textBlock, imageBlock] = array(message.content).map(obj);
  for (const trailer of [[], [{ type: "unrecognized", cache_control: ephemeral }]]) {
    const dialog = [...prior, { ...message, content: [textBlock, imageBlock, ...trailer] }];
    const before = structuredClone(dialog);
    const { body } = requestBody(ctx, io, dialog);
    const messages = array(body.messages).map(obj);
    assert.deepEqual(dialog, before);
    assert.ok(!JSON.stringify(messages.slice(0, -1)).includes("cache_control"));
    assert.deepEqual(messages.at(-1)?.content, [textBlock, { ...imageBlock, cache_control: ephemeral },
      ...trailer.map(({ type }) => ({ type }))]);
    const markers = JSON.stringify(body).match(/"cache_control":/g)?.length;
    assert.equal(markers, 3); // Final tool, system, and precisely one user block.
  }
});

test("the default dialog cache accepts up to 512000 UTF-8 bytes but refuses inline images", () => {
  const cache = createDirectDialogCache();
  const key = "thread:model";
  const snapshot = (size: number) => {
    const length = size - dialogBytes([{ role: "user", content: "" }]);
    return { contextFingerprint: "context", dialog: [{ role: "user",
      content: "界".repeat(Math.floor(length / 3)) + "a".repeat(length % 3) }] };
  };
  assert.equal(cache.maxDialogBytes, 512_000);
  for (const size of [160_001, 512_000, 512_001]) {
    const entry = snapshot(size);
    assert.equal(dialogBytes(entry.dialog), size);
    assert.equal(cache.set(key, entry), size <= 512_000);
    assert.equal(cache.get(key)?.approxBytes, size <= 512_000 ? size : undefined);
  }
  assert.equal(cache.set(key, { contextFingerprint: "vision", dialog: [userDialogMessage("anthropic", "看图", [image])] }), false);
  const bounded = createDirectDialogCache({ maxDialogBytes: 160_000 });
  assert.ok(bounded.set(key, snapshot(160_000)));
  assert.equal(bounded.set(key, snapshot(160_001)), false);
});

test("voice vision keeps the first five and six frames, then drops only the oldest beyond six", async t => {
  const requestImages: string[][] = [];
  const rounds = 7;
  const frame = (index: number) => Buffer.from(`vision-frame-${index}`).toString("base64");
  const action = (x: number) => JSON.stringify({ status: "act", actions: [{ op: "input",
    args: { kind: "scroll", display: "primary", x, y: 4, direction: "down", amount: 1 } }] });
  let verified = 0, captures = 0, acted = 0;
  const relay = await server(t, (body, res) => {
    const users = array(body.messages).map(obj).filter(message => message.role === "user");
    const blocks = users.flatMap(user => Array.isArray(user.content) ? user.content.map(obj) : []);
    const images = blocks.filter(block => block.type === "image_url").map(block => String(obj(block.image_url).url));
    const content = users.at(-1)?.content;
    const prompt = typeof content === "string" ? content : String(obj(array(content)[0]).text);
    const mode = obj(JSON.parse(prompt)).mode;
    if (mode === "fast") {
      requestImages.push(images);
      return chatReply(res, acted < rounds ? action(acted + 1) : '{"status":"done","reply":"滚好了。"}');
    }
    assert.equal(acted, 6);
    assert.equal(++verified, 1);
    assert.ok(images.length <= 6);
    assert.equal(images.at(-1), `data:${image.mediaType};base64,${frame(acted)}`);
    return chatReply(res, '{"kind":"continue","correction":"再滚一屏"}');
  });
  const { runtime } = environment(t);
  try {
    await configure(runtime, api(relay.url, "openai", [model("chat", { supportsImageInput: true, exactThinkingLevels: ["low"] })]));
    const result = await runVoiceMode("当前页往下滚一屏", runtime, selection(), new AbortController().signal, {
      report() {},
      async pios() { return assert.fail("expected the voice vision path"); },
      async host(name, _args, _signal, generation) {
        if (name === "pi.host.input") {
          assert.equal(generation, `focus-${acted++}`);
          return { value: { confirmed: true } };
        }
        assert.equal(name, "pi.host.screen");
        return { value: { application: "Notes", title: "文档", display: "primary", elements: [], generation: `focus-${acted}`,
          captureGeneration: `frame-${captures}`, image: { mediaType: image.mediaType, base64: frame(captures++) } } };
      },
    });
    assert.equal(result.effect, "confirmed");
    assert.deepEqual([acted, verified, captures], [rounds, 1, rounds + 1]);
    const lastFrames = (count: number) => Array.from({ length: count }, (_, i) => `data:${image.mediaType};base64,${frame(i)}`).slice(-6);
    assert.deepEqual(requestImages, Array.from({ length: rounds + 1 }, (_, i) => lastFrames(i + 1)));
  } finally { await runtime.close(); }
});

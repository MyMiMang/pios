import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveVoiceControlCandidate } from "../apps/desktop/voice-mode-runner.ts";
import type { ChannelKind } from "../packages/contracts/src/index.ts";
import { requestBody, startDialog, userDialogMessage } from "../packages/runtime/src/api-request.ts";
import { sha256Hex } from "../packages/runtime/src/dialog-cache.ts";
import type { ModelContext, PriorDialogTurn } from "../packages/runtime/src/protocol.ts";
import { api, array, chatReply, configure, environment, model, obj, selection, server, type Json } from "./runtime-support.ts";

const offValues = ["off", "none"] as const;
const thinkingKeys = new Set(["max_tokens", "thinking", "output_config", "generationConfig", "reasoning", "include",
  "reasoning_effort", "enable_thinking"]);
const fields = (body: Json) => Object.fromEntries(Object.entries(body).filter(([name]) => thinkingKeys.has(name)));
const disabled = { thinking: { type: "disabled" } };
const effort = { reasoning_effort: "none" };
const signal = () => new AbortController().signal;
const budget = { firstMs: 4000, idleMs: 3000, totalMs: 7000, maxBytes: 4096 };
const frame = (id: number) => ({ mediaType: "image/png", base64: Buffer.from([id]).toString("base64") });

function wire(kind: ChannelKind, endpoint: string, id: string, thinking: string | null) {
  const spec = model(id);
  return fields(requestBody({
    modelRoute: { transport: kind, sent: selection({ model: id, thinking }) }, workspaceRoot: ".", abortSignal: signal(), oneShot: true,
  }, { account: { channel: api(endpoint, kind, [spec]), capabilities: spec.capabilities, entry: { secret: "local-only" } },
    tools: [], images: [], prompt: "fixture", system: "fixture" }, []).body);
}

const anthropic = "https://api.anthropic.com/v1/messages";
const gemini = "https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent";
const responses = "https://api.openai.com/v1/responses";
const openai = "https://api.openai.com/v1/chat/completions";

test("Anthropic、Gemini 和 OpenAI Responses 的关闭档与默认、有效思考档在请求正文中分开", () => {
  for (const off of offValues) {
    assert.deepEqual(wire("anthropic", anthropic, "claude-fixture", off), { max_tokens: 16_384, ...disabled });
    assert.deepEqual(wire("gemini", gemini, "gemini-fixture", off), { generationConfig: { thinkingConfig: { thinkingBudget: 0 } } });
    assert.deepEqual(wire("openai-responses", responses, "gpt-fixture", off), { reasoning: { effort: "none" } });
  }
  assert.deepEqual(wire("anthropic", anthropic, "claude-fixture", null), { max_tokens: 16_384 });
  assert.deepEqual(wire("gemini", gemini, "gemini-fixture", null), {});
  assert.deepEqual(wire("openai-responses", responses, "gpt-fixture", null), {});
  assert.deepEqual(wire("anthropic", anthropic, "claude-fixture", "max"),
    { max_tokens: 32_768, thinking: { type: "adaptive" }, output_config: { effort: "max" } });
  assert.deepEqual(wire("gemini", gemini, "gemini-fixture", "minimal"),
    { generationConfig: { thinkingConfig: { thinkingLevel: "MINIMAL" } } });
  assert.deepEqual(wire("openai-responses", responses, "gpt-fixture", "high"),
    { reasoning: { effort: "high" }, include: ["reasoning.encrypted_content"] });
});

test("官方 OpenAI Chat 不发厂商方言；兼容端按主机或模型名关闭思考，保留非关闭档", () => {
  const relay = "https://relay.example.test/v1/chat/completions";
  const cases = [
    ["openai", openai, "gpt-5.2", effort],
    ["openai", relay, "deepseek-flash", effort],
    ["openai-compatible", openai, "deepseek-flash", effort],
    ["openai-compatible", "https://API.DeepSeek.com/v1", "flash", disabled],
    ["openai-compatible", "https://open.bigmodel.cn/api/paas/v4", "chat", disabled],
    ["openai-compatible", "https://api.z.ai/api/paas/v4", "chat", disabled],
    ["openai-compatible", "https://ark.cn-beijing.volces.com/api/v3", "chat", disabled],
    ["openai-compatible", "https://api.moonshot.cn/v1", "chat", disabled],
    ["openai-compatible", "https://api.moonshot.ai/v1", "chat", disabled],
    ["openai-compatible", relay, "vendor/deepseek/DeepSeek-Flash", disabled],
    ["openai-compatible", relay, "alias/GLM_5", disabled],
    ["openai-compatible", relay, "alias/doubao.pro", disabled],
    ["openai-compatible", relay, "alias/kimi", disabled],
    ["openai-compatible", "https://dashscope.aliyuncs.com/compatible-mode/v1", "chat", { enable_thinking: false }],
    ["openai-compatible", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "chat", { enable_thinking: false }],
    ["openai-compatible", relay, "vendor/qwen-plus", { enable_thinking: false }],
    ["openai-compatible", relay, "vendor/qwq-32b", { enable_thinking: false }],
    ["openai-compatible", "https://dengdengyun.example.test/v1", "gpt-6.2-sol", effort],
    ["openai-compatible", relay, "claude-fixture", effort],
    ["openai-compatible", relay, "gemini-fixture", effort],
    ["openai-compatible", "https://notdeepseek.com/v1", "deepseekish", effort],
    ["openai-compatible", "https://api.deepseek.com.example.test/v1", "chat", effort],
  ] as const;
  for (const [kind, endpoint, id, expected] of cases) {
    for (const off of offValues) assert.deepEqual(wire(kind, endpoint, id, off), expected, `${endpoint} ${id} ${off}`);
    assert.deepEqual(wire(kind, endpoint, id, null), {});
    for (const thinking of ["low", "high"]) assert.deepEqual(wire(kind, endpoint, id, thinking), {
      reasoning_effort: thinking, ...(new URL(endpoint).hostname === "api.deepseek.com" ? { thinking: { type: "enabled" } } : {}),
    });
  }
});

test("默认 API 快慢档和显式语音选档经真实流式运行链发出正确请求正文", async t => {
  assert.equal(process.env.PIOS_OFFLINE, "1");
  const bodies: Json[] = [];
  const mock = await server(t, (body, res) => { bodies.push(body); chatReply(res, "回执"); });
  const { runtime } = environment(t);
  for (const [provider, id, expectedOff] of [["deepseek", "deepseek-flash", disabled], ["dengdengyun", "gpt-6.2-sol", effort]] as const) {
    await configure(runtime, { ...api(mock.url, "openai-compatible", [model(id, { supportsImageInput: true })]), id: provider });
    const pick = selection({ provider, model: id });
    assert.deepEqual(runtime.checkModel(pick).exactThinkingLevels, []);
    for (const [kind, preferred, thinking, expected] of [
      ["fast", null, "off", expectedOff], ["slow", null, "low", { reasoning_effort: "low" }],
      ["fast", "low", "low", { reasoning_effort: "low" }], ["slow", "off", "off", expectedOff],
      ["fast", "high", "high", { reasoning_effort: "high" }], ["slow", "low", "low", { reasoning_effort: "low" }],
      ["slow", "medium", "medium", { reasoning_effort: "medium" }], ["slow", "high", "high", { reasoning_effort: "high" }],
    ] as const) {
      const routes = { [kind === "fast" ? "voiceFast" : "voiceSlow"]: { ...pick, thinking: preferred } };
      const chosen = resolveVoiceControlCandidate(runtime, pick, null, [pick], routes).models?.[kind];
      assert.deepEqual(chosen, { ...pick, thinking });
      const deltas: string[] = [];
      const before = bodies.length;
      assert.equal(await runtime.streamModelText({ ...pick, thinking: preferred }, kind, "fixture", "请看这里", signal(), budget,
        chunk => deltas.push(chunk)), "回执");
      assert.equal(deltas.join(""), "回执");
      assert.equal(bodies.length, before + 1);
      const last = bodies.at(-1)!;
      assert.equal(last.model, id);
      assert.equal(last.stream, true);
      assert.deepEqual(fields(last), expected);
    }
  }
});

test("五种 API 重放历史图片；支持缓存键的 OpenAI 协议按话题、渠道和模型隔离", () => {
  const prior = { role: "user", text: "前一帧", images: [frame(1)] } as const;
  for (const [kind, endpoint] of [["openai", openai], ["openai-compatible", openai], ["openai-responses", responses],
    ["anthropic", anthropic], ["gemini", gemini]] as const) {
    const channel = api(endpoint, kind);
    const ctx: ModelContext = { modelRoute: { transport: kind, sent: selection() }, workspaceRoot: ".",
      abortSignal: signal(), oneShot: true, threadKey: "voice-fixture", ephemeral: false };
    const io = { account: { channel, capabilities: model().capabilities, entry: { secret: "local-only" } },
      tools: [], images: [], prompt: "继续", system: "固定提示", priorTurns: [prior] };
    const dialog = startDialog(io), body = requestBody(ctx, io, dialog).body;
    const rows = array(body.messages ?? body.input ?? body.contents).map(obj);
    assert.deepEqual(rows.find(row => row.role === "user"), userDialogMessage(kind, prior.text, prior.images));
    assert.equal(rows.at(-1)?.role, "user");
    if (kind === "anthropic" || kind === "gemini") { assert.equal(body.prompt_cache_key, undefined); continue; }
    const key = sha256Hex(JSON.stringify(["voice", ctx.threadKey, channel.id, ctx.modelRoute.sent.model]));
    assert.equal(body.prompt_cache_key, key);
    const later = { ...io, prompt: "再继续", images: [frame(2)] };
    assert.equal(requestBody(ctx, later, startDialog(later)).body.prompt_cache_key, key);
    assert.notEqual(requestBody({ ...ctx, threadKey: "other" }, io, dialog).body.prompt_cache_key, key);
    assert.notEqual(requestBody({ ...ctx, modelRoute: { ...ctx.modelRoute, sent: selection({ model: "other" }) } },
      io, dialog).body.prompt_cache_key, key);
    assert.notEqual(requestBody(ctx, { ...io, account: { ...io.account, channel: { ...channel, id: "other" } } },
      dialog).body.prompt_cache_key, key);
    assert.equal(requestBody({ ...ctx, ephemeral: true }, io, dialog).body.prompt_cache_key, undefined);
  }
});

test("语音请求校验历史与新图合计，重放图片仍须具备视觉能力", async t => {
  const requests: Json[] = [];
  const mock = await server(t, (body, res) => { requests.push(body); chatReply(res, "回执"); });
  const { runtime } = environment(t);
  await configure(runtime, api(mock.url, "openai-compatible", [model("chat", { supportsImageInput: true }), model("text-only")]));
  const priorTurns: PriorDialogTurn[] = [{ role: "user", text: "历史", images: [frame(0), frame(1), frame(2), frame(3)] }];
  const run = (turns: readonly PriorDialogTurn[], images = [frame(4), frame(5)], pick = selection()) =>
    runtime.streamModelText(pick, "fast", "fixture", "继续", signal(), budget, () => {}, images, { priorTurns: turns, cacheKey: "fixture-thread" });
  assert.equal(await run(priorTurns), "回执");
  const urls = array(requests[0]?.messages).map(obj).filter(row => row.role === "user").flatMap(row => array(row.content)
    .map(obj).filter(part => part.type === "image_url").map(part => obj(part.image_url).url));
  assert.deepEqual(urls, Array.from({ length: 6 }, (_, i) => `data:image/png;base64,${frame(i).base64}`));
  assert.equal(requests[0]?.prompt_cache_key, undefined, "third-party gateways must not get an unsupported field");
  await assert.rejects(run(priorTurns, [frame(4), frame(5), frame(6)]), { reason: "invalid_images" });
  await assert.rejects(run([{ role: "user", text: "坏图", images: [{ ...frame(0), base64: "a" }] }]), { reason: "invalid_images" });
  await assert.rejects(run(priorTurns, [], selection({ model: "text-only" })), { reason: "route_unavailable" });
  assert.equal(requests.length, 1);
});

test("空声明的 CLI 不补出 off；显式 API 列表也不会被默认档位覆盖", async t => {
  const { runtime } = environment(t, { signedInCli: true });
  const cli = selection({ provider: "antigravity", model: "fixture-cli" });
  const explicit = selection({ provider: "explicit", model: "fixture-api" });
  await configure(runtime, { id: cli.provider, kind: "antigravity", models: [model(cli.model,
    { requiresIsolatedHome: true, nativeExecution: true, supportsImageInput: true })] });
  await configure(runtime, { ...api("http://127.0.0.1:3000/v1", "openai-compatible", [model(explicit.model,
    { exactThinkingLevels: ["high"], supportsImageInput: true })]), id: explicit.provider });
  for (const kind of ["fast", "slow"] as const) {
    for (const thinking of [null, "off"]) {
      assert.deepEqual(runtime.streamModelText.diagnose({ ...cli, thinking }, kind, true), { ok: true, thinking: null, fast: false });
      assert.deepEqual(runtime.streamModelText.diagnose({ ...explicit, thinking }, kind, true), { ok: true, thinking: "high", fast: false });
    }
  }
});

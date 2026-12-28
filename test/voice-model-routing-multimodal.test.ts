import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { resolveVoiceControlCandidate, runVoiceMode } from "../apps/desktop/voice-mode-runner.ts";
import type { ModelRef } from "../packages/contracts/src/index.ts";
import { resolveVoiceThinkingLevel } from "../packages/runtime/src/index.ts";
import { api, array, chatReply, configure, environment, model, obj, selection, server } from "./runtime-support.ts";

const levels = ["low", "medium", "high", "xhigh"];
const relayModels = ["deepseek-v4.1-flash-1017", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.3-astra"];
const agyModels = ["gemini-4-hydrogen", "gemini-4-neon", "gemini-helium"];
const deepseek = { provider: "deepseek", model: "deepseek-flash" };
const refs: readonly ModelRef[] = [
  ...relayModels.map(id => ({ provider: "dengdengyun", model: id })),
  ...agyModels.map(id => ({ provider: "antigravity", model: id })), deepseek,
];
const image = { mediaType: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/axoAAAAASUVORK5CYII=" };
const budget = { firstMs: 4000, idleMs: 3000, totalMs: 7000, maxBytes: 4096 };
const signal = () => new AbortController().signal;

const agyChannel = {
  id: "antigravity", kind: "antigravity" as const,
  models: agyModels.map(id => ({ ...model(id, { exactThinkingLevels: levels, supportsImageInput: true, supportsTools: false,
    nativeExecution: true, requiresIsolatedHome: true }),
  family: { base: id, variants: Object.fromEntries(levels.map(level => [level, `${id}-${level}`])) } })),
};

// Simulates only the vendor endpoint. The production adapter still spawns and talks to this child over ACP.
const acpProgram = String.raw`
  const assert = require('node:assert/strict');
  const readline = require('node:readline');
  const { readdirSync } = require('node:fs');
  const { isAbsolute } = require('node:path');
  const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
  const ids = ${JSON.stringify(agyModels.flatMap(id => levels.map(level => `${id}-${level}`)))};
  let model = null;
  let prompts = 0;
  assert.equal(process.argv[1], 'acp');
  assert(isAbsolute(process.env.HOME));
  assert.notEqual(process.env.HOME, process.cwd());
  assert.deepEqual(readdirSync(process.cwd()), []);
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const row = JSON.parse(line);
    if (row.method === 'initialize') {
      assert.equal(row.params.protocolVersion, 1);
      assert.deepEqual(row.params.clientCapabilities, {});
      send({id: row.id, result: {protocolVersion: 1, agentCapabilities: {promptCapabilities: {image: true}}}});
    } else if (row.method === 'session/new') {
      assert.equal(row.params.cwd, process.cwd());
      assert.deepEqual(row.params.mcpServers, []);
      send({id: row.id, result: {sessionId: 'vision', models: {availableModels: ids.map(modelId => ({modelId}))}}});
    } else if (row.method === 'session/set_model') {
      model = row.params.modelId;
      send({id: row.id, result: {sessionId: 'vision', modelId: model}});
    } else if (row.method === 'session/prompt') {
      assert.equal(++prompts, 1);
      assert.equal(row.params.sessionId, 'vision');
      const [instruction, image] = row.params.prompt;
      assert.match(instruction.text, /没有可用工具/u);
      assert.deepEqual(image, {type: 'image', mimeType: ${JSON.stringify(image.mediaType)}, data: ${JSON.stringify(image.base64)}});
      if (instruction.text.includes('fixture-permission')) {
        send({id: 900, method: 'session/request_permission', params: {sessionId: 'vision',
          toolCall: {toolCallId: 'x', kind: 'read', title: 'Read file'}, options: [{optionId: 'yes', kind: 'allow_once'}]}});
      } else if (instruction.text.includes('fixture-notification')) {
        send({method: 'session/update', params: {sessionId: 'vision', update: {sessionUpdate: 'tool_call', toolCallId: 'x', kind: 'read'}}});
      } else if (instruction.text.includes('fixture-callback')) {
        send({id: 900, method: 'fs/read_text_file', params: {sessionId: 'vision', path: 'never-read'}});
      }
      send({method: 'session/update', params: {sessionId: 'vision', update: {
        sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: model}}}});
      send({id: row.id, result: {stopReason: 'end_turn', modelId: model}});
    }
  }
`;

test("8 款原始元数据：7 款可用视觉，无 off 降级 low；仅指定中转站模型不可看图", async t => {
  assert.equal(process.env.PIOS_OFFLINE, "1");
  const seen: Record<string, unknown>[] = [];
  const loop = await server(t, async (body, res) => {
    seen.push(body);
    if (seen.length === 1) await delay(1300); // A real SSE request outlasting the old 1.2 s limit.
    chatReply(res, "看图回执");
  });
  const { runtime } = environment(t, { signedInCli: true, program: () => ({ file: process.execPath,
    args: ["--input-type=commonjs", "-e", `(async () => {${acpProgram}})().catch(err => { console.error(err); process.exitCode = 1; })`] }) });
  await configure(runtime, agyChannel);
  await configure(runtime, { ...api(loop.url, "openai-compatible", relayModels.map((id, i) => model(id,
    { supportsImageInput: i !== 0, exactThinkingLevels: levels }))), id: "dengdengyun" });
  await configure(runtime, { ...api(loop.url, "openai-compatible", [model(deepseek.model,
    { supportsImageInput: true, exactThinkingLevels: levels }), model("omit-effort", { supportsImageInput: true })]), id: deepseek.provider });
  const front = selection(refs[0]);
  const auto = resolveVoiceControlCandidate(runtime, front, null, refs, {});
  assert.equal(auto.status.source, "auto");
  assert.equal(auto.models?.fast.model, relayModels[1]);
  assert.deepEqual(auto.status.candidates?.map(({ provider, model, supportsImageInput, ready, canUseAsVoiceFast, canUseAsVoiceSlow,
    effectiveFastThinking, effectiveSlowThinking, issue }) => [provider, model, supportsImageInput, ready, canUseAsVoiceFast,
    canUseAsVoiceSlow, effectiveFastThinking, effectiveSlowThinking, issue]), refs.map((ref, i) => i === 0
    ? [ref.provider, ref.model, false, false, false, false, null, null, "no_image_input"]
    : [ref.provider, ref.model, true, true, true, true, "low", "low", null]));
  const legacy = resolveVoiceControlCandidate(runtime, front, deepseek, refs, {});
  assert.equal(legacy.status.source, "override");
  assert.deepEqual(legacy.models, { fast: selection({ ...deepseek, thinking: "low" }), slow: selection({ ...deepseek, thinking: "low" }) });
  const configured = resolveVoiceControlCandidate(runtime, front, deepseek, refs, {
    voiceFast: selection({ ...refs[4], thinking: "high", fast: true }), voiceSlow: selection({ ...refs[1], thinking: "off" }),
  });
  assert.equal(configured.status.source, "chat_routes");
  assert.deepEqual(configured.models, { fast: selection({ ...refs[4], thinking: "high" }), slow: selection({ ...refs[1], thinking: "low" }) });
  for (const [i, ref] of refs.entries()) {
    if (i === 0) {
      await assert.rejects(runtime.streamModelText(selection(ref), "fast", "vision", "看图", signal(), budget, () => {}, [image]),
        { reason: "route_unavailable" });
      continue;
    }
    for (const kind of ["fast", "slow"] as const) {
      const deltas: string[] = [];
      const effort = "low";
      const text = await runtime.streamModelText(selection(ref), kind, "vision", "看图", signal(), budget, c => deltas.push(c), [image]);
      assert.equal(deltas.join(""), text);
      if (ref.provider === "antigravity") assert.equal(text, `${ref.model}-${effort}`);
      else {
        assert.equal(text, "看图回执");
        const body = seen.at(-1)!;
        assert.equal(body.model, ref.model);
        assert.equal(body.reasoning_effort, effort);
        assert.equal(body.stream, true);
        assert.equal(body.tools, undefined);
        const user = array(body.messages).map(obj).find(row => row.role === "user");
        assert.deepEqual(user?.content, [{ type: "text", text: "看图" },
          { type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } }]);
      }
    }
  }
  assert.equal(seen.length, 8);
  const defaultPick = selection({ provider: deepseek.provider, model: "omit-effort" });
  assert.equal(await runtime.streamModelText(defaultPick, "fast", "vision", "看图", signal(), budget, () => {}, [image]), "看图回执");
  assert.equal(seen.at(-1)?.reasoning_effort, "none");
  for (const instruction of ["fixture-permission", "fixture-notification", "fixture-callback"]) {
    await assert.rejects(runtime.streamModelText(selection(refs[4]), "fast", instruction, "看图", signal(), budget,
      () => assert.fail("tool attempt must abort before delta"), [image]), { reason: "tool_denied", code: "denied" });
  }
});

test("语音只转发已见证的图片，快模型看当前图，慢模型复核前后图", async t => {
  const seen: { model: string; images: readonly typeof image[]; prior: number; key?: string | null | undefined }[] = [];
  const systems = new Set<string>();
  const { runtime } = environment(t, { runtime: { async directPerform(ctx, _signal, io) {
    assert.deepEqual(io.tools, []);
    assert.doesNotMatch(io.prompt, /native-view|data:image|iVBORw/);
    systems.add(io.system);
    seen.push({ model: ctx.modelRoute.sent.model, images: io.images, prior: io.priorTurns?.length ?? 0, key: ctx.threadKey });
    if (obj(JSON.parse(io.prompt)).mode === "fast") {
      io.delta('{"n":1,"op":"input","args":{"kind":"scroll","display":"primary","x":2,"y":4,"direction":"down","amount":1}}\n{"n":2,"op":"end"}\n');
    } else io.delta(seen.length === 2 ? '{"kind":"continue","correction":"再滚一屏"}' : '{"kind":"done"}');
  } } });
  const vision = { supportsImageInput: true, exactThinkingLevels: levels };
  const loop = await server(t, () => assert.fail("unexpected transport"));
  await configure(runtime, api(loop.url, "openai-compatible", [model("actor", vision), model("verifier", vision)]));
  const fast = selection({ model: "actor" }), slow = selection({ model: "verifier" });
  let actions = 0, application = "Notes";
  const deps = {
    report() {},
    async host(name: string, _args: unknown, _signal: AbortSignal, generation?: string) {
      if (name === "pi.host.input") {
        assert.equal(generation, `native-view-${actions}`); actions++;
        return { value: { confirmed: true } };
      }
      assert.equal(name, "pi.host.screen");
      return { value: { application, title: "Desk", generation: `native-view-${actions}`, display: "primary", image,
        elements: [{ role: "AXScrollArea", label: `Document ${actions}`, enabled: true, frame: { x: 0, y: 0, width: 10, height: 10 } }] } };
    },
    async pios() { return assert.fail("unexpected PiOS step"); },
  };
  const options = { controlModel: null, chatRoutes: { voiceFast: fast, voiceSlow: slow }, allowedModels: [fast, slow] };
  assert.deepEqual(await runVoiceMode("当前页往下滚一屏", runtime, fast, signal(), deps, undefined, options),
    { completed: 1, effect: "confirmed" });
  assert.equal(systems.size, 1);
  assert.deepEqual(seen.map(({ model, images, prior }) => [model, images.length, prior]),
    [["actor", 1, 0], ["verifier", 2, 0], ["actor", 1, 2], ["verifier", 2, 2]]);
  assert.ok(seen[0]?.key && seen[1]?.key);
  assert.notEqual(seen[0]?.key, seen[1]?.key);
  assert.equal(seen[0]?.key, seen[2]?.key);
  assert.equal(seen[1]?.key, seen[3]?.key);
  application = "Keychain"; seen.length = 0;
  await assert.rejects(runVoiceMode("当前页往下滚一屏", runtime, fast, signal(), deps, undefined, options), { reason: "sensitive_window" });
  assert.deepEqual(seen, []);
  assert.equal(actions, 2);
});

test("快慢思考档允许偏好、off / minimal / none / low 降级和不传参数", () => {
  assert.equal(resolveVoiceThinkingLevel({ exactThinkingLevels: ["high", "none", "minimal", "off"] }, "fast"), "off");
  assert.equal(resolveVoiceThinkingLevel({ exactThinkingLevels: ["low", "none", "minimal"] }, "fast"), "minimal");
  assert.equal(resolveVoiceThinkingLevel({ exactThinkingLevels: ["low", "none"] }, "fast"), "none");
  assert.equal(resolveVoiceThinkingLevel({ exactThinkingLevels: ["high", "low"] }, "slow"), "low");
  assert.equal(resolveVoiceThinkingLevel({ exactThinkingLevels: ["max"] }, "slow"), "max");
  assert.equal(resolveVoiceThinkingLevel({ exactThinkingLevels: levels }, "fast", "xhigh"), "xhigh");
  assert.equal(resolveVoiceThinkingLevel({ exactThinkingLevels: [] }, "slow"), null);
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startHost } from "../apps/desktop/host.ts";
import { checkVoiceRoute } from "../apps/desktop/voice-mode-orchestrator.ts";
import { runVoiceMode } from "../apps/desktop/voice-mode-runner.ts";
import { createVoiceService } from "../apps/desktop/voice.ts";
import type { MessageId, ModelPick, ModelRef, VoiceControlModelIssue } from "../packages/contracts/src/index.ts";
import { commandClient } from "../packages/platform/src/index.ts";
import { RuntimeError } from "../packages/runtime/src/index.ts";
import { profile } from "./company-support.ts";
import { api, callTool, chatReply, configure, environment, model, ok, selection, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

const signal = () => new AbortController().signal;
const ref = ({ provider, model }: ModelRef): ModelRef => ({ provider, model });
const instruction = "当前页往下滚一屏";
const action = '{"n":1,"op":"input","args":{"kind":"scroll","display":"primary","x":2,"y":4,"direction":"down","amount":1}}\n{"n":2,"op":"end"}\n';
// The direct perform fixtures intercept requests; no external I/O.
const openAI = "https://api.openai.com/v1";
const front = selection({ model: "gpt-5.1", thinking: "medium" });
const chosen = selection({ model: "gpt-5.2", thinking: "medium" });
const brain = selection({ model: "brain-fixture", thinking: "high" });
const other = selection({ model: "gpt-5.5", thinking: "high" });

function fakeHost() {
  let clicks = 0;
  return {
    clicks: () => clicks,
    report() {},
    async host(name: string) {
      if (name === "pi.host.input") { clicks++; return { value: { confirmed: true } }; }
      assert.equal(name, "pi.host.screen");
      return { value: { application: "Notes", title: "Work", generation: `view-${clicks}`, display: "primary",
        elements: [{ role: "AXScrollArea", label: "Document", enabled: true, frame: { x: 0, y: 0, width: 10, height: 10 } }] } };
    },
    async pios() { return assert.fail("No 派司 step in this instruction"); },
  };
}

test("voice configuration persists independently; default and override stream the exact selected fast/slow picks", async t => {
  const calls: ModelPick[] = [];
  const { runtime, store, writer } = environment(t, { runtime: { async directPerform(ctx, active, io) {
    active.throwIfAborted();
    assert.equal(io.tools.length, 0);
    const pick = ctx.modelRoute.sent;
    calls.push(pick);
    io.delta(io.system.includes("NDJSON") ? action : '{"kind":"done"}');
  } } });
  await configure(runtime, api(openAI, "openai", [model(front.model), model(chosen.model), model(brain.model),
    model(other.model, { exactThinkingLevels: ["off", "high"] })]));
  const allowed = [front, chosen, brain, other].map(ref);
  const svc = () => createVoiceService(writer, runtime, {
    frontPick: () => store.chatRoutes().effective.front, allowedModels: () => store.getCompany().allowedModels,
  });
  const path = join(writer.root, "voice-config.json");
  writeFileSync(path, JSON.stringify({ enabled: true, sttMode: "local_streaming" }), { mode: 0o600 });
  const initial = await svc().getConfig();
  assert.equal(initial.enabled, true);
  assert.equal(initial.controlModel, null);
  assert.equal(initial.controlModelStatus?.source, "front");
  assert.equal(initial.controlModelStatus?.issue, "channel_unavailable");
  store.initializeCompany({ executive: profile("总经理", front), allowedModels: allowed });
  const routes = store.setChatRoutes(store.chatRoutes().rev, { front, brain });
  assert.deepEqual((await svc().getConfig()).controlModelStatus, {
    usable: true, source: "front", effective: ref(front), issue: null, message: null, candidates: [],
    effectiveFast: { ...front, thinking: null }, effectiveSlow: { ...front, thinking: null },
  });

  for (const modelRef of [null, ref(chosen), ref(other), null]) {
    const voice = svc();
    assert.equal(voice.getControlModel() !== null, (await voice.getConfig()).controlModelStatus?.source === "override");
    const pick = modelRef?.model === chosen.model ? chosen : modelRef?.model === other.model ? other : front;
    if (modelRef || voice.getControlModel()) {
      const saved = await voice.setConfig({ controlModel: modelRef });
      assert.deepEqual(saved.controlModel, modelRef);
      assert.deepEqual(saved.controlModelStatus, {
        usable: true, source: modelRef ? "override" : "front", effective: ref(pick), issue: null, message: null, candidates: [],
        effectiveFast: { ...pick, thinking: pick === other ? "off" : null }, effectiveSlow: { ...pick, thinking: pick === other ? "high" : null },
      });
      assert(!readdirSync(writer.root).some(name => /^voice-config\..*\.tmp$/.test(name)));
      assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).controlModel, modelRef);
    }
    const restarted = svc();
    assert.deepEqual(restarted.getControlModel(), modelRef);
    assert.deepEqual((await restarted.getConfig()).controlModel, modelRef);
    const currentFront = store.chatRoutes().effective.front;
    assert.equal(checkVoiceRoute(instruction, runtime, () => currentFront, restarted.getControlModel(), allowed), null);
    assert.deepEqual(calls, [], "preflight must not run a model");
    const host = fakeHost();
    assert.deepEqual(await runVoiceMode(instruction, runtime, currentFront, signal(), host, undefined,
      { controlModel: restarted.getControlModel(), allowedModels: allowed }), { completed: 1, effect: "confirmed" });
    assert.equal(host.clicks(), 1);
    assert.deepEqual(calls.splice(0), [{ ...pick, thinking: pick === other ? "off" : null }, { ...pick, thinking: pick === other ? "high" : null }]);
    assert.deepEqual(store.chatRoutes(), routes);
    for (const chatLane of ["front", "brain"] as const) {
      const message = store.submitMessage({ clientId: randomUUID(), content: "普通对话", chatLane });
      const run = store.startRun({ kind: "chat", messageId: message.id });
      assert.deepEqual(run.modelSnapshot, routes.effective[chatLane]);
      store.failRun(run.id, "fixture-done");
    }
  }
  writeFileSync(path, JSON.stringify({ enabled: true, controlModel: { ...ref(chosen), unexpected: true } }));
  assert.equal(svc().getControlModel(), null);
});

const issueText = {
  not_in_allowed_models: /可用模型列表/u,
  channel_unavailable: /渠道.*(未就绪|暂不可用)/u,
  unsupported_transport: /不支持.*直连流式/u,
  no_streaming: /不支持边生成边输出/u,
  no_abort: /不支持.*中途打断/u,
  no_thinking_off: /不能显式关闭思考/u,
  no_slow_thinking: /没有.*思考档位/u,
  no_image_input: /不支持视觉输入/u,
} satisfies Record<VoiceControlModelIssue, RegExp>;

function explained(issue: VoiceControlModelIssue, value: string | null | undefined) {
  assert.ok(value, `missing user-facing detail for ${issue}`);
  assert.match(value, issueText[issue]);
  assert.match(value, /设置 → 模型与连接/u);
  return value;
}

test("runtime capability failures remain strict and produce the same readable explanation in settings, preflight and execution", async t => {
  let calls = 0;
  const { runtime, writer } = environment(t, { runtime: { async directPerform() { calls++; } } });
  const noStream = ref(selection({ provider: "no-stream", model: front.model }));
  const noAbort = ref(selection({ provider: "no-abort", model: front.model }));
  const noAccount = ref(selection({ provider: "no-account", model: front.model }));
  const native = ref(selection({ provider: "native", model: "fixture-cli" }));
  await configure(runtime, api(openAI, "openai", [model(front.model)]));
  for (const [target, flags] of [[noStream, { supportsStreaming: false }], [noAbort, { supportsAbort: false }]] as const) {
    await configure(runtime, { ...api(openAI, "openai", [model(target.model, flags)]), id: target.provider });
  }
  const put = async (channel: Parameters<typeof configure>[1]) => runtime.change({ kind: "channel.put", channel,
    expectedRevision: runtime.view().revision });
  await put({ ...api(openAI, "openai", [model(noAccount.model)]), id: noAccount.provider });
  await put({ id: native.provider, kind: "codex", models: [model(native.model, { nativeExecution: true, requiresIsolatedHome: true })] });
  let allowed = [ref(front), noStream, noAbort, noAccount, native];
  const voice = createVoiceService(writer, runtime, { allowedModels: () => allowed, frontPick: () => front });
  for (const [target, issue] of [[noStream, "no_streaming"], [noAbort, "no_abort"],
    [native, "channel_unavailable"], [noAccount, "channel_unavailable"],
    [ref(front), "not_in_allowed_models"]] as const) {
    await voice.setConfig({ controlModel: target });
    if (issue === "not_in_allowed_models") allowed = allowed.filter(item => item.model !== front.model);
    const status = (await voice.getConfig()).controlModelStatus;
    assert.ok(status);
    assert.equal(status.usable, false);
    assert.equal(status.source, "override");
    assert.equal(status.effective, null);
    assert.equal(status.issue, issue);
    const message = explained(issue, status.message);
    assert.throws(() => checkVoiceRoute(instruction, runtime, () => front, voice.getControlModel(), allowed), {
      code: "route_unavailable", presentation: { userDetail: message },
    });
    const host = fakeHost();
    await assert.rejects(runVoiceMode(instruction, runtime, front, signal(), host, undefined,
      { controlModel: voice.getControlModel(), allowedModels: allowed }), { reason: "route_unavailable", detail: message });
    assert.equal(host.clicks(), 0);
    assert.equal(calls, 0);
    if (issue !== "not_in_allowed_models") {
      const kind = "fast";
      const pick = { ...target, fast: false, thinking: null };
      assert.deepEqual(runtime.streamModelText.diagnose(pick, kind), { ok: false, issue });
      assert.throws(() => runtime.streamModelText.available(pick, kind), { reason: "route_unavailable", code: "unavailable" });
    }
  }
  for (const value of ["bad", {}, { provider: "", model: "valid" }, { provider: "loop", model: " " },
    { ...ref(front), fast: false }, ref(chosen)]) {
    await assert.rejects(voice.setConfig({ controlModel: value as ModelRef }), {
      code: "bad_request", message: /[\p{Script=Han}]/u,
    });
    assert.deepEqual(voice.getControlModel(), ref(front), "rejected patch must not change the saved selection");
  }
});

test("voice execution reports a route lost after preflight; stopping remains distinguishable", async t => {
  let stop = false;
  const parent = new AbortController();
  const { runtime } = environment(t, { runtime: { async directPerform(_ctx, active, io) {
    if (stop) { parent.abort(); active.throwIfAborted(); }
    if (io.system.includes("NDJSON")) io.delta(action);
    else throw new RuntimeError("stale_account", "conflict");
  } } });
  await configure(runtime, api(openAI, "openai", [model(front.model)]));
  assert.equal(checkVoiceRoute(instruction, runtime, () => front), null);
  const host = fakeHost();
  await assert.rejects(runVoiceMode(instruction, runtime, front, signal(), host), {
    reason: "route_unavailable", effect: "confirmed", detail: issueText.channel_unavailable,
  });
  assert.equal(host.clicks(), 1);
  stop = true;
  await assert.rejects(runVoiceMode(instruction, runtime, front, parent.signal, host), { reason: "user_stopped" });
  assert.equal(host.clicks(), 1);
});

test("signed commands reject unsafe routes with Chinese detail while ordinary front, brain and 派司 keep their pinned models", async t => {
  assert.equal(process.env.PIOS_OFFLINE, "1", "the transport fixture must be offline");
  const observed: unknown[] = [];
  const relay = await server(t, (body, res) => {
    observed.push(body.model);
    const names = JSON.stringify(body.tools ?? []);
    if (names.includes("pi__mission__status") && !JSON.stringify(body.messages).includes('"role":"tool"')) {
      return callTool(res, "pi.mission.status", {});
    }
    return chatReply(res, "测试回执");
  });
  const f = fixture(t);
  const host = await startHost(f); t.after(host.close);
  const call = commandClient(host.bootstrap);
  const fresh = ok(await call({ kind: "voice.config.get" }));
  assert.equal(fresh.controlModel, null);
  assert.equal(fresh.controlModelStatus?.source, "auto");
  const channel = ok(await call({ kind: "channel.put", channel: api(relay.url, "openai-compatible", [model(front.model, { supportsImageInput: true, exactThinkingLevels: ["medium"] }),
    model(brain.model, { supportsImageInput: true, exactThinkingLevels: ["high"] }), model(chosen.model)]), expectedRevision: 0 }));
  let revision = ok(await call({ kind: "account.put", expectedRevision: channel.revision,
    account: { channel: "loop", id: "one", proxyId: null, auth: "api_key" }, secret: "local-only" })).revision;
  const negative = [
    { issue: "no_streaming", channel: { ...api(openAI, "openai", [model(front.model, { supportsStreaming: false, supportsImageInput: true })]), id: "voice-no-stream" }, account: true },
    { issue: "no_abort", channel: { ...api(openAI, "openai", [model(front.model, { supportsAbort: false, supportsImageInput: true })]), id: "voice-no-abort" }, account: true },
    { issue: "channel_unavailable", channel: { ...api(openAI, "openai", [model(front.model, { supportsImageInput: true })]), id: "voice-no-account" }, account: false },
    { issue: "channel_unavailable", channel: { id: "voice-cli", kind: "codex",
      models: [model(front.model, { nativeExecution: true, requiresIsolatedHome: true, supportsImageInput: true })] }, account: false },
  ] as const;
  for (const sample of negative) {
    const added = ok(await call({ kind: "channel.put", channel: sample.channel, expectedRevision: revision }));
    revision = added.revision;
    if (sample.account) revision = ok(await call({ kind: "account.put", expectedRevision: revision,
      account: { channel: sample.channel.id, id: "one", proxyId: null, auth: "api_key" }, secret: "local-only" })).revision;
  }
  const org = ok(await call({ kind: "company.initialize", setup: { executive: profile("总经理", front),
    allowedModels: [...[front, brain, chosen].map(ref), ...negative.map(({ channel }) => ({ provider: channel.id, model: front.model }))] } }));
  const settings = ok(await call({ kind: "chat.routes.get" }));
  let routes = ok(await call({ kind: "chat.routes.set", expectedRev: settings.rev, routes: { front, brain } }));
  const configured = ok(await call({ kind: "voice.config.set", patch: { enabled: true, sttMode: "local_streaming", controlModel: ref(chosen) } }));
  const first = explained("no_image_input", configured.controlModelStatus?.message);
  const scope = ok(await call({ kind: "voice.mode.start", segmentId: org.segmentId, stt: "local_streaming", send: "direct" }));
  const { modeId, generation } = scope;
  async function submit(text: string) {
    const utteranceId = randomUUID();
    ok(await call({ kind: "voice.mode.capture", modeId, generation, phase: "recognizing", utteranceId }));
    return call({ kind: "voice.mode.submit", modeId, generation, utteranceId, text });
  }
  assert.deepEqual(await submit(instruction), { ok: false, code: "route_unavailable", detail: first });
  const outsidePool = await call({ kind: "chat.routes.set", expectedRev: routes.rev, routes: {
    front, brain, voiceFast: selection({ model: "not-allowed" }),
  } });
  assert.equal(outsidePool.ok, false);
  const voiceRoutes = ok(await call({ kind: "chat.routes.set", expectedRev: routes.rev, routes: {
    front, brain, voiceFast: front, voiceSlow: brain,
  } }));
  assert.deepEqual(voiceRoutes.effective, { front, brain, voiceFast: front, voiceSlow: brain });
  const voiceStatus = ok(await call({ kind: "voice.config.get" })).controlModelStatus;
  assert.deepEqual({ source: voiceStatus?.source, fast: voiceStatus?.effectiveFast, slow: voiceStatus?.effectiveSlow },
    { source: "chat_routes", fast: front, slow: brain });
  const partialClear = ok(await call({ kind: "chat.routes.set", expectedRev: voiceRoutes.rev, routes: { front, brain, voiceFast: null } }));
  assert.deepEqual(partialClear.effective, { front, brain, voiceFast: null, voiceSlow: brain });
  routes = ok(await call({ kind: "chat.routes.set", expectedRev: partialClear.rev, routes: { front, brain, voiceSlow: null } }));
  // Changing settings does not revoke or relax the utterance protocol; each failed submit is new.
  for (const { issue, channel: { id } } of negative) {
    const view = ok(await call({ kind: "voice.config.set", patch: { controlModel: { provider: id, model: front.model } } }));
    assert.equal(view.controlModelStatus?.issue, issue);
    assert.deepEqual(await submit(instruction), { ok: false, code: "route_unavailable",
      detail: explained(issue, view.controlModelStatus?.message) });
  }
  assert.deepEqual(observed, []);
  ok(await call({ kind: "company.models", models: [front, brain].map(ref), expectedRulesEpoch: org.rulesEpoch }));
  const unavailable = ok(await call({ kind: "voice.config.get" }));
  assert.equal(unavailable.controlModelStatus?.issue, "not_in_allowed_models");
  assert.deepEqual(await submit(instruction), { ok: false, code: "route_unavailable",
    detail: explained("not_in_allowed_models", unavailable.controlModelStatus?.message) });
  async function pinned(messageId: MessageId, expected: ModelPick) {
    await poll(async () => {
      const result = ok(await call({ kind: "message.result", messageId }));
      if (!result.runs.some(run => run.state === "succeeded")) return;
      assert.deepEqual(result.runs.map(run => run.modelSnapshot), [expected]);
      return true;
    }, 2500);
    assert.ok(observed.length > 0);
    assert.ok(observed.splice(0).every(item => item === expected.model));
  }
  const delegated = ok(await submit("查项目"));
  await pinned(delegated.messageId, front);
  ok(await call({ kind: "voice.mode.stop", modeId, generation, why: "escape" }));
  for (const chatLane of ["front", "brain"] as const) {
    const msg = ok(await call({ kind: "message.submit", message: { clientId: randomUUID(), content: "你好", chatLane } }));
    await pinned(msg.id, routes.effective[chatLane]);
  }
  assert.deepEqual(ok(await call({ kind: "chat.routes.get" })), routes);
});

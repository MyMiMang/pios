import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { CompanyStore } from "../packages/company/src/index.ts";
import type { ModelContext, Runtime } from "../packages/runtime/src/index.ts";
import type { ModelPick, SegmentId } from "../packages/contracts/src/index.ts";
import { requestBody } from "../packages/runtime/src/api-request.ts";
import { offOnWire } from "../packages/runtime/src/model-text-stream.ts";
import { createFastDecoder } from "../apps/desktop/voice-mode-ndjson.ts";
import { parseVoicePlan, parseVerify, runFastRound, runVoiceMode } from "../apps/desktop/voice-mode-runner.ts";
import { createVoiceMode } from "../apps/desktop/voice-mode.ts";
import { createStream } from "../apps/desktop/stream.ts";
import type { VoiceService } from "../apps/desktop/voice.ts";

const sig = () => new AbortController().signal;
const line = (n: number, display = "primary", x = n) => JSON.stringify({ n, op: "input", args: { kind: "click", display, x, y: 1 } }) + "\n";
const end = (n: number) => JSON.stringify({ n, op: "end" }) + "\n";

test("Fast NDJSON handles split UTF-8 and rejects missing/extra framing and duplicate members", () => {
  const accepted: string[] = [];
  const decoder = createFastDecoder(item => accepted.push(item.op));
  for (const byte of Buffer.from(line(1, "主屏") + end(2))) decoder.push(Uint8Array.of(byte));
  decoder.finish();
  assert.deepEqual(accepted, ["input", "end"]);
  for (const bad of [line(2), end(1).trim(), line(1), end(1) + "\n", "```json\n", '{"n":1,"\\u006e":1,"op":"end"}\n',
    '{"n":1,"op":"input","args":{"kind":"type","text":"x","text":"y"}}\n',
    '{"n":1,"op":"unsafe","value":1e999}\n', '{"n":1,"op":"end","new":true}\n', ' '.repeat(4097)]) {
    const malformed = createFastDecoder(() => {});
    assert.throws(() => { malformed.push(Buffer.from(bad)); malformed.finish(); }, /malformed_action/);
  }
  assert.throws(() => createFastDecoder(() => {}).push(Uint8Array.of(0xff)));
});

test("Fast proposes before EOF; only one line may queue during an action, and stop aborts it", async () => {
  const next = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), dispatched = Promise.withResolvers<void>();
  const approved = Promise.withResolvers<void>();
  let eof = false;
  const running = runFastRound(async (_signal, feed) => {
    feed(Buffer.from(line(1))); await next.promise; eof = true; feed(Buffer.from(end(2)));
  }, async () => { entered.resolve(); await approved.promise; dispatched.resolve(); }, sig());
  await entered.promise; assert.equal(eof, false);
  approved.resolve(); await dispatched.promise; assert.equal(eof, false);
  next.resolve(); assert.equal(await running, 1);
  await assert.rejects(runFastRound(async (_signal, feed) => {
    feed(Buffer.from(line(1) + end(2))); await new Promise(() => {});
  }, async () => {}, sig()), /deadline/);
  const abort = new AbortController();
  await assert.rejects(runFastRound(async (_signal, feed) => feed(Buffer.from(line(1) + line(2) + line(3) + end(4))),
    (_line, signal) => delay(1000, undefined, { signal }), sig()), /budget/);
  await assert.rejects(runFastRound(async (_signal, feed) => feed(Buffer.from(line(1) + end(2))),
    async () => abort.abort(new Error("person stopped")), abort.signal), /person stopped/);
  await assert.rejects(runFastRound(() => new Promise(() => {}), async () => assert.fail("unexpected action"), sig()), /deadline/);
});

test("wire maps documented off to none, not minimal; priority is explicit", () => {
  type IO = Parameters<typeof requestBody>[1];
  const wire = (transport: ModelContext["modelRoute"]["transport"], thinking: string, fast: boolean) => requestBody({
    modelRoute: { transport, sent: { provider: "fixture", model: "gpt-5.2", thinking, fast } }, workspaceRoot: ".", abortSignal: sig(), oneShot: true,
  }, { account: { channel: { kind: transport, endpoint: "https://api.openai.com/v1" }, entry: { secret: "fixture" },
    capabilities: { supportsStreaming: true } }, tools: [], images: [], prompt: "test", system: "test" } as unknown as IO, []).body;
  assert.equal(wire("openai", "off", true).reasoning_effort, "none");
  assert.equal(wire("openai", "off", true).service_tier, "priority");
  assert.deepEqual(wire("openai-responses", "off", false).reasoning, { effort: "none" });
  assert.equal(wire("openai-responses", "medium", false).service_tier, undefined);
  assert.equal(offOnWire("openai-compatible", "https://example.invalid/v1", "gpt-5.2"), false);
  assert.equal(offOnWire("openai-responses", "https://api.openai.com/v1", "gpt-5.2"), true);
});

const pick: ModelPick = { provider: "fixture", model: "fixture", fast: false, thinking: "medium" };
function runtime(replies: string[]) {
  const perform: Runtime["streamModelText"] = Object.assign(async (...args: Parameters<Runtime["streamModelText"]>) => {
    const reply = replies.shift(); assert.notEqual(reply, undefined);
    args[6](reply!); return reply!;
  }, { available() {} });
  return { streamModelText: perform } as Runtime;
}
function observations(events: string[], unchanged = false) {
  let seen = 0;
  const host: Parameters<typeof runVoiceMode>[4]["host"] = async (name) => {
    if (name === "pi.host.screen") return { value: { application: "Notes", title: "Work", display: "primary", generation: "test",
      elements: [{ label: String(unchanged ? 1 : ++seen), role: "AXButton", enabled: true, frame: { x: 0, y: 0, width: 20, height: 20 } }] } };
    events.push("host"); return { value: { confirmed: true } };
  };
  return host;
}

test("mixed routes run in original order, never repeat a rejected earlier step, and report a partial result", async () => {
  for (const first of ["host", "pios"] as const) {
    const events: string[] = [];
    const second = first === "host" ? "pios" : "host";
    const text = "第一个，然后第二个";
    const route = JSON.stringify({ kind: "mixed", steps: [{ kind: first, span: [0, 3] }, { kind: second, span: [6, 9] }] });
    await runVoiceMode(text, runtime([route, line(1) + end(2), first === "host" ? '{"kind":"delegate_pios","step":2}' : '{"kind":"done"}']), pick, sig(), {
      report() {}, host: observations(events), async pios() { events.push("pios"); return true; },
    });
    assert.deepEqual(events, [first, second]);
  }
  const events: string[] = [];
  const route = '{"kind":"mixed","steps":[{"kind":"host","span":[0,3]},{"kind":"pios","span":[6,9]}]}';
  await assert.rejects(runVoiceMode("第一个，然后第二个", runtime([route, line(1) + end(2), '{"kind":"done"}']), pick, sig(), {
    report() {}, host: observations(events), async pios() { events.push("denied"); return false; },
  }), { completed: 1, effect: "confirmed" });
  assert.deepEqual(events, ["host", "denied"]);
  assert.deepEqual(parseVoicePlan(route, "第一个，额外第二个"), { kind: "need_user" });
  assert.deepEqual(parseVerify('{"kind":"need_user","reason":"unclear"}'), { kind: "need_user", reason: "unclear" });
});

test("unchanged evidence and max rounds prevent an endless fast/slow loop", async () => {
  const go = '{"kind":"continue","correction":"more"}';
  for (const unchanged of [true, false]) {
    const events: string[] = [];
    await assert.rejects(runVoiceMode("当前页往下滚一屏", runtime([line(1) + end(2), go, line(1, "primary", 2) + end(2), go,
      line(1, "primary", 3) + end(2), go]), pick, sig(), { report() {}, host: observations(events, unchanged), async pios() { return false; } }),
    { reason: unchanged ? "need_user" : "budget" });
    assert.equal(events.length, unchanged ? 1 : 3);
  }
});

test("continuous mode lease ends on missed keepalive; stopping an old scope cannot stop the next mode", async () => {
  const segmentId = randomUUID() as SegmentId;
  const store = { bootId: "fixture", getCompany: () => ({ segmentId }) } as CompanyStore;
  const voice = { async getConfig() { return { enabled: true, sttMode: "local_streaming" }; } } as VoiceService;
  const mode = createVoiceMode(store, voice, { emit: createStream(store.bootId).voiceMode, busy: () => false,
    enqueue() {}, cancel: () => false, abort() {}, checkRoute() {} });
  const start = { kind: "voice.mode.start", segmentId, stt: "local_streaming", send: "preview_2s" } as const;
  const first = await mode.command(start, sig()); assert.ok(first && "modeId" in first);
  const scope = { modeId: first.modeId, generation: first.generation };
  await assert.rejects(mode.command({ ...scope, generation: 0, kind: "voice.mode.keepalive" }, sig()), /无效/);
  await delay(3100);
  const snapshot = await mode.command({ ...scope, kind: "voice.mode.status" }, sig());
  assert.ok(snapshot && "phase" in snapshot); assert.equal(snapshot.phase, "ended");
  const second = await mode.command(start, sig()); assert.ok(second && "modeId" in second);
  await mode.command({ ...scope, kind: "voice.mode.stop", why: "escape" }, sig());
  const active = await mode.command({ modeId: second.modeId, generation: second.generation, kind: "voice.mode.status" }, sig());
  assert.ok(active && "phase" in active); assert.equal(active.phase, "arming");
  mode.close();
});

test("reserved voice IDs cannot be forged, stop cancels the exact queued run, and restart drops orphan entries", async t => {
  const { fixture } = await import("./support.ts"), { setup } = await import("./scenario.ts");
  const { openCompany } = await import("../packages/company/src/index.ts");
  const { createCompanyOrchestrator } = await import("../apps/desktop/orchestrator.ts");
  const store = openCompany(fixture(t)); t.after(store.close);
  store.initializeCompany(setup);
  const { segmentId } = store.getCompany(), utteranceId = randomUUID();
  assert.throws(() => store.submitMessage({ content: "不应被接收", clientId: "voice-mode:" + utteranceId }));
  const voice = { async getConfig() { return { enabled: true, sttMode: "local_streaming" }; } } as VoiceService;
  const controller = createVoiceMode(store, voice, { emit: createStream(store.bootId).voiceMode, busy: () => false, enqueue() {},
    cancel: binding => store.cancelQueuedVoice(binding.runId, binding.attempt, binding.messageId), abort() {}, checkRoute() {} });
  const started = await controller.command({ kind: "voice.mode.start", segmentId, stt: "local_streaming", send: "direct" }, sig());
  assert.ok(started && "modeId" in started);
  const scope = { modeId: started.modeId, generation: started.generation };
  await controller.command({ kind: "voice.mode.capture", ...scope, phase: "recognizing", utteranceId }, sig());
  const command = { kind: "voice.mode.submit", ...scope, utteranceId, text: "帮我取消明天提醒" } as const;
  for (const w of ["停", "取消", "取消，", "ＳＴＯＰ！", "Ｃａｎｃｅｌ；", "停下、"]) {
    await assert.rejects(controller.command({ ...command, text: w }, sig()), /无效/);
  }
  const accepted = await controller.command(command, sig()); assert.ok(accepted && "runId" in accepted && accepted.runId);
  assert.deepEqual(await controller.command(command, sig()), accepted);
  await assert.rejects(controller.command({ ...command, text: "改成别的任务" }, sig()), /结束/);
  await controller.command({ kind: "voice.mode.stop", ...scope, why: "escape" }, sig());
  assert.equal(store.getRun(accepted.runId).state, "cancelled");
  await assert.rejects(controller.command(command, sig()), /结束/);
  controller.close();
  const orphan = store.acceptVoiceMessage(segmentId, randomUUID(), "无需重跑");
  const stubRuntime = { onChange: () => () => {}, cli: { onChange: () => () => {} }, async close() {} } as unknown as Runtime;
  const host = createCompanyOrchestrator(store, stubRuntime);
  await host.whenIdle();
  assert.equal(store.getRun(orphan.id).state, "cancelled");
  await host.close();
});


test("a bound voice reminder commits once while the final mixed result remains visible", async t => {
  const { fixture } = await import("./support.ts"), { setup } = await import("./scenario.ts");
  const { openCompany } = await import("../packages/company/src/index.ts");
  const store = openCompany(fixture(t)); t.after(store.close); store.initializeCompany(setup);
  const { segmentId } = store.getCompany();
  const queued = store.acceptVoiceMessage(segmentId, randomUUID(), "十分钟后提醒我，然后向下滚动");
  assert.equal(queued.target.kind, "chat");
  const id = queued.target.messageId, run = store.dispatchRun(queued.id);
  const reminder = { title: "交付", body: "交付", fireAt: Date.now() + 600_000 };
  const ack = store.acceptVoiceReminder(run.id, run.attempt, id, reminder, "已设提醒");
  assert.equal(store.acceptVoiceReminder(run.id, run.attempt, id, reminder, "已设提醒").id, ack.id);
  assert.equal(store.listProactiveItems().length, 1);
  store.finishVoiceRun(run.id, run.attempt, id, "已设提醒；本机动作未执行。");
  assert.equal(store.getRun(run.id).state, "succeeded");
  assert.ok(store.getConsoleSnapshot().messages.some(msg => msg.replyToId === id && msg.content.includes("本机动作未执行")));
});

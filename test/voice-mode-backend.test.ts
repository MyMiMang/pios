import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { CompanyStore } from "../packages/company/src/index.ts";
import type { ModelContext, Runtime } from "../packages/runtime/src/index.ts";
import type { ModelPick, SegmentId } from "../packages/contracts/src/index.ts";
import { requestBody } from "../packages/runtime/src/api-request.ts";
import { parseInput } from "../packages/tools/src/host-cua.ts";
import { createFastDecoder } from "../apps/desktop/voice-mode-ndjson.ts";
import { classifyDeterministicVoiceIntent, isPureHostVoiceIntent, parseVoicePlan, parseVerify, runFastRound, runVoiceMode } from "../apps/desktop/voice-mode-runner.ts";
import { createVoiceMode } from "../apps/desktop/voice-mode.ts";
import { createStream } from "../apps/desktop/stream.ts";
import type { VoiceService } from "../apps/desktop/voice.ts";
import { startHost } from "../apps/desktop/host.ts";
import { openCompany } from "../packages/company/src/index.ts";
import { commandClient } from "../packages/platform/src/index.ts";
import { brief, chat, first, formation } from "./company-support.ts";
import { api, array, callTool, chatReply, model, obj, ok, selection, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { setup } from "./scenario.ts";
import { poll } from "./tools-support.ts";

const sig = () => new AbortController().signal;
const line = (n: number, display = "primary", x = n) => JSON.stringify({ n, op: "input", args: { kind: "click", display, x, y: 1 } }) + "\n";
const end = (n: number) => JSON.stringify({ n, op: "end" }) + "\n";

test("Fast NDJSON accepts split UTF-8, blank lines, symmetric fences and end without newline", () => {
  for (const output of [line(1, "主屏") + end(2), line(1) + end(2).trimEnd(),
    "\n```ndjson\n\n" + line(1) + " \n" + end(2) + "```" ]) {
    const accepted: string[] = [];
    const decoder = createFastDecoder(item => accepted.push(item.op));
    for (const byte of Buffer.from(output)) decoder.push(Uint8Array.of(byte));
    decoder.finish();
    assert.deepEqual(accepted, ["input", "end"]);
  }
});

test("Fast NDJSON still rejects invalid framing, invalid UTF-8 and duplicate members", () => {
  for (const bad of [line(2), line(1), end(1) + end(2), "```json\n", "```json\n" + end(1),
    '{"n":1,"\\u006e":1,"op":"end"}\n',
    '{"n":1,"op":"input","args":{"kind":"type","text":"x","text":"y"}}\n',
    '{"n":1,"op":"unsafe","value":1e999}\n', '{"n":1,"op":"end","new":true}\n', ' '.repeat(4097)]) {
    const malformed = createFastDecoder(() => {});
    assert.throws(() => { malformed.push(Buffer.from(bad)); malformed.finish(); }, /malformed_action/);
  }
  assert.throws(() => createFastDecoder(() => {}).push(Uint8Array.of(0xff)));
});

test("Fast proposes before EOF; three actions drain FIFO without overlap, and stop aborts it", async () => {
  const next = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), dispatched = Promise.withResolvers<void>();
  const approved = Promise.withResolvers<void>();
  const shortBudget = { firstMs: 75, idleMs: 75, totalMs: 150, maxBytes: 16_384 };
  let eof = false;
  const running = runFastRound(async (_signal, feed) => {
    feed(Buffer.from(line(1))); await next.promise; eof = true; feed(Buffer.from(end(2)));
  }, async () => { entered.resolve(); await approved.promise; dispatched.resolve(); }, sig());
  await entered.promise; assert.equal(eof, false);
  approved.resolve(); await dispatched.promise; assert.equal(eof, false);
  next.resolve(); assert.equal(await running, 1);
  await assert.rejects(runFastRound(async (_signal, feed) => {
    feed(Buffer.from(line(1) + end(2))); await new Promise(() => {});
  }, async () => {}, sig(), shortBudget), /deadline/);
  const abort = new AbortController();
  const order: number[] = [];
  assert.equal(await runFastRound(async (_signal, feed) => feed(Buffer.from(line(1) + line(2) + line(3) + end(4))),
    async action => { order.push(action.n); await delay(5); order.push(-action.n); }, sig()), 3);
  assert.deepEqual(order, [1, -1, 2, -2, 3, -3]);
  await assert.rejects(runFastRound(async (_signal, feed) => feed(Buffer.from(line(1) + end(2))),
    async () => abort.abort(new Error("person stopped")), abort.signal), /person stopped/);
  await assert.rejects(runFastRound(() => new Promise(() => {}), async () => assert.fail("unexpected action"), sig(), shortBudget), /deadline/);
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
});

const done = '{"status":"done","reply":"已经完成了。"}';
const pick: ModelPick = { provider: "fixture", model: "fixture", fast: false, thinking: "medium" };
type TextCall = Parameters<Runtime["streamModelText"]>;
function runtime(replies: string[], onRequest?: (kind: TextCall[1], system: string, prompt: string, images: TextCall[7], options: TextCall[8]) => void) {
  const perform: Runtime["streamModelText"] = Object.assign(async (...args: TextCall) => {
    onRequest?.(args[1], args[2], args[3], args[7], args[8]);
    const reply = replies.shift(); assert.notEqual(reply, undefined);
    args[6](reply!); return reply!;
  }, { available() {}, diagnose: () => ({ ok: true } as const) });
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
    await runVoiceMode(text, runtime([route, line(1) + end(2), done]), pick, sig(), {
      report() {}, host: observations(events), async pios() { events.push("pios"); return true; },
    });
    assert.deepEqual(events, [first, second]);
  }
  const events: string[] = [];
  const route = '{"kind":"mixed","steps":[{"kind":"host","span":[0,3]},{"kind":"pios","span":[6,9]}]}';
  await assert.rejects(runVoiceMode("第一个，然后第二个", runtime([route, line(1) + end(2), done]), pick, sig(), {
    report() {}, host: observations(events), async pios() { events.push("denied"); return false; },
  }), { completed: 1, effect: "confirmed" });
  assert.deepEqual(events, ["host", "denied"]);
  assert.deepEqual(parseVoicePlan(route, "第一个，额外第二个"), { kind: "need_user" });
  assert.deepEqual(parseVerify('{"kind":"need_user","reason":"unclear"}'), { kind: "need_user", reason: "unclear" });
});

test("vision binds omitted display to the captured secondary screen without rewriting explicit display", async () => {
  for (const explicit of [false, true]) for (const coordSpace of ["image", "logical", undefined]) {
    const replies = [JSON.stringify({ status: "act", actions: [{ kind: "click", x: 10, y: 20, coordSpace,
      ...(explicit ? { display: "primary" } : {}) }] }), done];
    let seen = 0, dispatches = 0;
    const result = runVoiceMode("点击搜索框", runtime(replies), pick, sig(), {
      report() {}, async pios() { return assert.fail("unexpected PiOS step"); },
      async host(name, args, _signal, generation) {
        if (name === "pi.host.screen") return { value: { application: "Notes", title: "Work", display: "7", isPrimary: false,
          generation: `focus-${++seen}`, captureGeneration: `capture-${seen}`, elements: [],
          image: { mediaType: "image/png", base64: "dGVzdA==" },
          ...(coordSpace === "logical" ? { logicalBounds: { x: 0, y: 0, width: 200, height: 100 } } : {}) } };
        assert.equal(name, "pi.host.input");
        assert.equal(generation, "focus-1");
        assert.deepEqual(args, { kind: "click", x: 10, y: 20, ...(coordSpace ? { coordSpace } : {}), display: "7" });
        dispatches++;
        return { value: { confirmed: true } };
      },
    });
    if (explicit) await assert.rejects(result, { reason: "need_user", effect: "none" });
    else assert.equal((await result).effect, "confirmed");
    assert.equal(dispatches, explicit ? 0 : 1);
  }
});

test("voice routes use the full original single step and reject rewritten or ambiguous mixed text", () => {
  const host = "打开计算器并点按钮算出 6 加 9 等于多少，不要按回车。";
  const pios = "十分钟后提醒我整理笔记";
  assert.deepEqual(parseVoicePlan('```json\n{"kind":"host"}\n```', host), { kind: "host", span: [0, host.length] });
  assert.deepEqual(parseVoicePlan('{"kind":"pios"}', pios), { kind: "pios", span: [0, pios.length] });
  assert.deepEqual(parseVoicePlan(JSON.stringify({ kind: "host", span: [0, host.length - 2] }), host),
    { kind: "host", span: [0, host.length] });
  assert.deepEqual(parseVerify('```json\n{"kind":"done"}\n```'), { kind: "done" });
  const source = `打开备忘录，然后再${pios}。`;
  const mixed = (first: string, second = pios) => JSON.stringify({ kind: "mixed", steps: [
    { kind: "host", text: first }, { kind: "pios", text: second },
  ] });
  assert.deepEqual(parseVoicePlan(mixed("打开备忘录"), source), { kind: "mixed", steps: [
    { kind: "host", span: [0, "打开备忘录".length] }, { kind: "pios", span: [source.indexOf(pios), source.length - 1] },
  ] });
  for (const [plan, text] of [[mixed("打开计算器"), source], [mixed("打开备忘录"), "打开备忘录并关闭，" + pios],
    [mixed("打开备忘录"), "打开备忘录，然后再打开备忘录，然后再" + pios], [mixed(pios, "打开备忘录"), source],
    ['```json\n{"kind":"host","kind":"pios"}\n```', host], ['```json\n{"kind":"host"}', host]]) {
    assert.deepEqual(parseVoicePlan(plan!, text!), { kind: "need_user" });
  }
  assert.equal(isPureHostVoiceIntent(host), true);
  assert.equal(isPureHostVoiceIntent("把当前网页向下滚一屏"), true);
  for (const text of [source, "查一下项目进度再打开文件", "为什么打开计算器会卡住？", "告诉我如何截屏", pios]) {
    assert.equal(isPureHostVoiceIntent(text), false, text);
  }
});

test("pointer actions default to primary without loosening explicit display or keyboard arguments", () => {
  for (const action of [{ kind: "click", x: 1, y: 2 }, { kind: "double_click", x: 1, y: 2 },
    { kind: "right_click", x: 1, y: 2 }, { kind: "drag", x: 1, y: 2, toX: 3, toY: 4 },
    { kind: "scroll", x: 1, y: 2, direction: "down" }]) {
    assert.match(JSON.stringify(parseInput(action)), /"display":"primary"/u);
    for (const display of [null, 1, "x".repeat(81)]) assert.throws(() => parseInput({ ...action, display }));
  }
  assert.throws(() => parseInput({ kind: "type", text: "你好", display: "primary" }));
  assert.throws(() => parseInput({ kind: "hotkey", keys: ["a"], display: "primary" }));
});

test("repetition on an unchanged screen consults Slow once and stops on need_user", async () => {
  for (const pattern of [[1, 1], [1, 2, 1, 2]]) {
    const events: string[] = [], calls: string[] = [];
    const replies = pattern.map(x => line(1, "primary", x) + end(2));
    replies.push('{"kind":"continue","correction":"请用户澄清"}', '{"status":"need_user","reply":"请问是哪一项？"}');
    await assert.rejects(runVoiceMode("当前页往下滚一屏", runtime(replies, kind => calls.push(kind)), pick, sig(), {
      report() {}, host: observations(events, true), async pios() { return false; },
    }), { reason: "need_user" });
    assert.deepEqual(calls, [...pattern.map(() => "fast"), "slow", "fast"]);
    assert.ok(events.length > 0 && events.length <= pattern.length);
  }
});

test("one slow correction after six unfinished rounds cannot extend the twelve-round budget", async () => {
  const events: string[] = [], calls: string[] = [];
  const rounds = Array.from({ length: 12 }, (_, idx) => line(1, "primary", idx + 1) + end(2));
  rounds.splice(6, 0, '{"kind":"continue","correction":"more"}');
  await assert.rejects(runVoiceMode("当前页往下滚一屏", runtime(rounds, kind => calls.push(kind)), pick, sig(), {
    report() {}, host: observations(events), async pios() { return false; },
  }), { reason: "budget" });
  assert.deepEqual(calls, [...Array(6).fill("fast"), "slow", ...Array(6).fill("fast")]);
  assert.equal(events.length, 12);
});

test("Fast remembers only the last eight confirmed actions without leaking typed text or invoking Slow", async () => {
  const typed = "虹🪶稿";
  const propose = (op: "app" | "input", args: Record<string, unknown>, detail: string) => ({ op, args, detail });
  const input = (args: Record<string, unknown>, detail: string) => propose("input", args, detail);
  const batches = [
    [input({ kind: "type", text: typed }, "type(3chars)"), input({ kind: "hotkey", keys: ["cmd", "a"] }, "hotkey(cmd+a)")],
    [propose("app", { action: "activate", appName: "Notes" }, "activate:Notes")],
    [input({ kind: "click", x: 2, y: 3, coordSpace: "image" }, "click(2,3,image)"),
      input({ kind: "double_click", x: 3, y: 4 }, "double_click(3,4)")],
    [input({ kind: "right_click", x: 4, y: 5 }, "right_click(4,5)"),
      input({ kind: "drag", x: 5, y: 6, toX: 7, toY: 8 }, "drag(5,6->7,8)")],
    [input({ kind: "scroll", x: 7, y: 8, direction: "down", amount: 2 }, "scroll(down,2)"),
      input({ kind: "hotkey", keys: ["tab"] }, "hotkey(tab)"),
      input({ kind: "click", x: 9, y: 10 }, "click(9,10)")],
  ];
  const replies = batches.map(batch => JSON.stringify({ status: "act", actions: batch.map(({ op, args }) => ({ op, args })) }));
  replies.push(done);
  const summaries = batches.map(batch => batch.map(({ op, detail }) => ({ op, detail })));
  const events: string[] = [];
  let round = 0, firstPrompt = "", cacheKey: string | undefined;
  const sentFrames: string[] = [];
  const runner = runtime(replies, (kind, system, prompt, images, options) => {
    assert(!prompt.includes(typed));
    const prior = options?.priorTurns ?? [];
    assert.equal(kind, "fast");
    assert.equal(prior.length, round * 2);
    assert(!JSON.stringify(prior).includes(typed));
    if (prior.length) assert.equal(prior[0]?.text, firstPrompt);
    else { firstPrompt = prompt; cacheKey = options?.cacheKey; assert(cacheKey); }
    assert.equal(options?.cacheKey, cacheKey);
    sentFrames.push(...(images ?? []).map(image => image.base64));
    assert.deepEqual([...prior.flatMap(turn => turn.images ?? []), ...images ?? []].map(image => image.base64), sentFrames.slice(-6));
    const payload = obj(JSON.parse(prompt));
    assert.match(system, /status/u);
    const previous = summaries.slice(0, round++).flatMap((batch, i) => batch.map(summary => ({ round: i + 1, ...summary })));
    if (previous.length) assert.deepEqual(payload.history, previous.slice(-8));
    else assert.equal(Object.hasOwn(payload, "history"), false);
  });
  let capture = 0;
  const host: Parameters<typeof runVoiceMode>[4]["host"] = async name => {
    if (name !== "pi.host.screen") { events.push("host"); return { value: { confirmed: true } }; }
    return { value: { application: "Notes", title: "Work", display: "primary", generation: "test", elements: [],
      captureGeneration: `capture-${capture}`, image: { mediaType: "image/png", base64: Buffer.from([capture++]).toString("base64") } } };
  };
  assert.deepEqual(await runVoiceMode("在备忘录输入文字并滚动", runner, pick, sig(), {
    report() {}, host, async pios() { return assert.fail("unexpected PiOS step"); },
  }), { completed: 1, effect: "confirmed" });
  assert.equal(round, batches.length + 1);
  assert.equal(new Set(sentFrames).size, batches.length + 1);
  assert.equal(replies.length, 0);
  assert.equal(events.length, summaries.flat().length);
});

test("continuous mode lease ends on missed keepalive; stopping an old scope cannot stop the next mode", async () => {
  const segmentId = randomUUID() as SegmentId;
  const store = { bootId: "fixture", getCompany: () => ({ segmentId }) } as CompanyStore;
  const voice = { async getConfig() { return { enabled: true, sttMode: "local_streaming" }; } } as VoiceService;
  const mode = createVoiceMode(store, voice, { emit: createStream(store.bootId).voiceMode, busy: () => false,
    enqueue() {}, cancel: () => false, abort() {}, checkRoute: () => null });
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

test("only a bound button stop or an explicit stop triggers the hardware latch", async t => {
  const store = openCompany(fixture(t));
  store.initializeCompany(setup);
  const { segmentId } = store.getCompany();
  const voice = { async getConfig() { return { enabled: true, sttMode: "local_streaming" }; } } as VoiceService;
  let triggers = 0;
  const mode = createVoiceMode(store, voice, { emit: createStream(store.bootId).voiceMode, busy: () => false,
    enqueue() {}, cancel: b => store.cancelQueuedVoice(b.runId, b.attempt, b.messageId), abort() {}, checkRoute: () => null,
    triggerEmergencyStop() { triggers += 1; } });
  t.after(() => { mode.close(); store.close(); });
  for (const [why, bound, delta] of [["button", false, 0], ["button", true, 1], ["escape", false, 1], ["spoken", false, 1]] as const) {
    const started = await mode.command({ kind: "voice.mode.start", segmentId, stt: "local_streaming", send: "direct" }, sig());
    assert.ok(started && "modeId" in started);
    const scope = { modeId: started.modeId, generation: started.generation };
    const utteranceId = randomUUID();
    if (bound) {
      await mode.command({ ...scope, kind: "voice.mode.capture", phase: "recognizing", utteranceId }, sig());
      const accepted = await mode.command({ ...scope, kind: "voice.mode.submit", utteranceId, text: "打开计算器" }, sig());
      assert.ok(accepted && "runId" in accepted && accepted.runId);
    }
    const before = triggers;
    await mode.command({ ...scope, kind: "voice.mode.stop", why }, sig());
    assert.equal(triggers - before, delta, `${why}, bound=${bound}`);
  }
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
    cancel: binding => store.cancelQueuedVoice(binding.runId, binding.attempt, binding.messageId), abort() {}, checkRoute: () => null });
  const started = await controller.command({ kind: "voice.mode.start", segmentId, stt: "local_streaming", send: "direct" }, sig());
  assert.ok(started && "modeId" in started);
  const scope = { modeId: started.modeId, generation: started.generation };
  await controller.command({ kind: "voice.mode.capture", ...scope, phase: "recognizing", utteranceId }, sig());
  const command = { kind: "voice.mode.submit", ...scope, utteranceId, text: "<|zh|>[掌声] 帮我取消明天提醒【音乐】" } as const;
  for (const w of ["停", "取消", "取消，", "ＳＴＯＰ！", "Ｃａｎｃｅｌ；", "停下、", "[噪音]  停止", "【音乐】感谢收看！"]) {
    await assert.rejects(controller.command({ ...command, text: w }, sig()), /无效/);
  }
  const accepted = await controller.command(command, sig()); assert.ok(accepted && "runId" in accepted && accepted.runId);
  assert.deepEqual(await controller.command({ ...command, text: "帮我取消明天提醒" }, sig()), accepted);
  assert.equal(store.getConsoleSnapshot().messages.find(m => m.id === accepted.messageId)?.content, "帮我取消明天提醒");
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

const hostOnly = ["打开备忘录", "当前页往下滚一屏"];
const mixed = ["十分钟后提醒我交稿，然后向下滚动", "查项目;再打开备忘录", "建任务：整理材料，点击确定", "创建滚动网页任务",
  "建任务：输入资料", "查公司状态\n查任务", "查任务，再查项目", "十分钟后提醒我点击按钮", "打开任务列表",
  "建任务：整理材料以及退出备忘录", "建任务：整理材料 / 锁屏", "十分钟后提醒我交稿｜锁屏", "十分钟后提醒我交稿也要打字"];

test("pure voice classification refuses compound clauses, host actions, and vague requests", () => {
  for (const [text, kind] of [["十分钟后提醒我交稿", "reminder"], ["设提醒：明天上午9:00提醒我交稿", "reminder"],
    ["请帮我新建一个测试任务。", "create_task"],
    ["请帮我建任务：整理材料", "create_task"], ["查一下当前项目", "query"], ["查任务", "query"], ["查提醒", "query"],
    ["查公司状态", "query"], ["查团队状态", "query"]] as const) {
    assert.equal(classifyDeterministicVoiceIntent(text)?.kind, kind, text);
  }
  for (const text of [...hostOnly, ...mixed, "帮我看看怎么处理"]) assert.equal(classifyDeterministicVoiceIntent(text), null, text);
});

test("runner never probes either model for pure intents; host and ambiguous routes fail before any action when either model is unavailable", async () => {
  let probes = 0;
  for (const missing of ["fast", "slow"] as const) {
    const fake = runtime([]);
    fake.streamModelText.diagnose = (_pick, kind) => {
      probes++;
      return kind === missing ? { ok: false, issue: "channel_unavailable" } : { ok: true };
    };
    const seen: string[] = [];
    const deps = { report() {}, host: observations(seen), async pios(text: string) { seen.push(text); return true; } };
    const before = probes;
    await runVoiceMode("查项目", fake, pick, sig(), deps);
    assert.equal(probes, before); assert.deepEqual(seen, ["查项目"]);
    seen.length = 0;
    for (const text of [...hostOnly, ...mixed]) await assert.rejects(runVoiceMode(text, fake, pick, sig(), deps), { reason: "route_unavailable" });
    assert.deepEqual(seen, []);
  }
});

async function voiceHost(t: TestContext) {
  const f = fixture(t);
  const store = openCompany(f);
  let projectId, departmentId;
  try {
    store.initializeCompany(setup);
    const group = formation("交付组");
    assert.ok("head" in group.department);
    const seeded = store.openMission(chat(store, "演示项目").id, brief("演示项目", [{
      department: { ...group.department, head: { ...group.department.head, modelRoute: selection({ model: "lead" }) } },
      task: { ...group.task, title: "核对演示材料" },
    }]));
    projectId = seeded.id;
    departmentId = first(store.getDepartmentViews()).id;
  } finally { store.close(); }
  const h = await startHost(f); t.after(h.close);
  const call = commandClient(h.bootstrap);
  const snapshot = async () => ok(await call({ kind: "console.snapshot" }));
  const { segmentId } = (await snapshot()).company;
  ok(await call({ kind: "voice.config.set", patch: { enabled: true, sttMode: "local_streaming" } }));
  const scope = ok(await call({ kind: "voice.mode.start", segmentId, stt: "local_streaming", send: "direct" }));
  const { modeId, generation } = scope;
  const submit = async (text: string) => {
    const utteranceId = randomUUID();
    ok(await call({ kind: "voice.mode.capture", modeId, generation, phase: "recognizing", utteranceId }));
    return call({ kind: "voice.mode.submit", modeId, generation, utteranceId, text });
  };
  async function answer(text: string) {
    const accepted = ok(await submit(text));
    assert.ok(accepted.runId && accepted.messageId);
    const reply = await poll(async () => {
      const result = ok(await call({ kind: "message.result", messageId: accepted.messageId }));
      if (!result.runs.some(run => run.id === accepted.runId && run.state === "succeeded")) return;
      return (await snapshot()).messages.findLast(msg => msg.replyToId === accepted.messageId);
    }, 2300);
    return reply.content;
  }
  async function refusesHost() {
    const before = await snapshot();
    for (const text of [...hostOnly, ...mixed]) {
      const result = await submit(text);
      assert.equal(result.ok, false, text);
      if (!result.ok) {
        assert.equal(result.code, "route_unavailable", text);
        assert.match(result.detail ?? "", /设置 → 模型与连接/u, text);
      }
    }
    const after = await snapshot();
    assert.deepEqual(after.running, before.running);
    assert.deepEqual(after.messages, before.messages);
    assert.deepEqual(after.waiting, before.waiting);
  }
  return { call, answer, refusesHost, snapshot, projectId, departmentId };
}

test("voice.mode.submit without any model writes one reminder, reads four real ledger views, and honestly declines to create a task", async t => {
  const h = await voiceHost(t);
  await h.refusesHost();
  assert.match(await h.answer("十分钟后提醒我交稿"), /交稿/u);
  const reminders = ok(await h.call({ kind: "proactive.list" }));
  assert.equal(reminders.length, 1);
  assert.equal(first(reminders).title, "交稿");
  assert.match(await h.answer("查项目"), /演示项目（在办）/u);
  assert.match(await h.answer("查任务"), /核对演示材料/u);
  assert.match(await h.answer("查提醒"), /交稿/u);
  assert.match(await h.answer("查公司状态"), /交付组/u);
  assert.match(await h.answer("帮我建一个测试任务"), /未创建任务/u);
  const snap = await h.snapshot();
  assert.deepEqual(snap.missions.map(m => m.id), [h.projectId]);
  assert.deepEqual(snap.tasks.map(task => task.spec.title), ["核对演示材料"]);
  assert.deepEqual(ok(await h.call({ kind: "proactive.list" })), reminders);
  assert.deepEqual(snap.waiting, []);
});

test("a configured front model blocked by the offline transport still allows ledger queries and declines task creation", async t => {
  assert.equal(process.env.PIOS_OFFLINE, "1", "This fixture requires the offline transport guard");
  const h = await voiceHost(t);
  const channel = ok(await h.call({ kind: "channel.put", channel: api("https://voice-fixture.example.invalid/v1", "openai-compatible"), expectedRevision: 0 }));
  ok(await h.call({ kind: "account.put", expectedRevision: channel.revision, account: { channel: "loop", id: "one", proxyId: null, auth: "api_key" }, secret: "local-only" }));
  assert.match(await h.answer("查项目"), /演示项目（在办）/u);
  assert.match(await h.answer("帮我建一个测试任务"), /未创建任务/u);
  const snapshot = await h.snapshot();
  assert.deepEqual(snapshot.missions.map(m => m.id), [h.projectId]);
  assert.deepEqual(snapshot.waiting, []);
});

test("voice.mode.submit uses ordinary front tools without Fast, keeps project queries read-only, and records a real task", async t => {
  let departmentId: string;
  let frontCalls = 0;
  const relay = await server(t, (body, res) => {
    const messages = array(body.messages).map(obj);
    const tools = array(body.tools).map(tool => obj(obj(tool).function).name);
    const text = String(messages.findLast(message => message.role === "user")?.content);
    if (!messages.some(message => message.role === "system" && String(message.content).includes("只处理本阶段给你的原话")))
      return chatReply(res, "测试夹具只处理前台语音。");
    if (text.includes("测试任务")) return chatReply(res, "测试任务已创建。");
    assert.ok(text.includes("查项目") || text.includes("整理材料"));
    frontCalls++;
    assert.equal(body.reasoning_effort, undefined);
    assert.equal(body.service_tier, undefined);
    assert.ok(tools.includes("pi__missions__list"));
    assert.ok(tools.every(name => !/host|computer_delegate/u.test(String(name))));
    const outputs = messages.filter(message => message.role === "tool");
    if (text.includes("查项目")) {
      assert.ok(!tools.includes("pi__standing__route"));
      if (!outputs.length) return callTool(res, "pi.reminder.manage", { action: "create", title: "禁止写入", body: "禁止写入", whenText: "十分钟后" });
      if (outputs.length === 1) return callTool(res, "pi.missions.list", {}, "list-projects");
      assert.match(String(outputs.at(-1)?.content), /演示项目/u);
      return chatReply(res, "当前有演示项目。");
    }
    assert.ok(tools.includes("pi__standing__route"));
    if (!outputs.length) return callTool(res, "pi.standing.route", { departmentId, title: "整理材料",
      goal: "整理本轮材料", hardConstraints: ["不要外发"], acceptance: [{ id: "facts", requirement: "材料齐全", check: "逐项核对" }],
      taskTitle: "整理材料任务", taskInstructions: "按清单整理已有材料" });
    assert.equal(obj(JSON.parse(String(outputs.at(-1)?.content))).ok, true);
    chatReply(res, "整理材料任务已创建。");
  });
  const h = await voiceHost(t); departmentId = h.departmentId;
  const channel = ok(await h.call({ kind: "channel.put", channel: api(relay.url, "openai-compatible", [model()]), expectedRevision: 0 }));
  ok(await h.call({ kind: "account.put", expectedRevision: channel.revision, account: { channel: "loop", id: "one", proxyId: null, auth: "api_key" }, secret: "local-only" }));
  await h.refusesHost();
  assert.match(await h.answer("设提醒：十分钟后提醒我交稿"), /交稿/u);
  const reminders = ok(await h.call({ kind: "proactive.list" }));
  assert.deepEqual(reminders.map(item => item.title), ["交稿"]);
  assert.equal(frontCalls, 0);
  assert.equal(await h.answer("查项目"), "当前有演示项目。");
  assert.deepEqual(ok(await h.call({ kind: "proactive.list" })), reminders);
  assert.match(await h.answer("帮我建一个测试任务"), /未取得创建任务的成功回执/u);
  assert.deepEqual((await h.snapshot()).missions.map(m => m.id), [h.projectId]);
  assert.equal(await h.answer("帮我建任务：整理材料"), "整理材料任务已创建。");
  assert.equal(frontCalls, 5);
  const snap = await h.snapshot();
  const created = snap.missions.find(m => m.title === "整理材料");
  assert.ok(created);
  assert.ok(snap.tasks.some(task => task.missionId === created.id && task.spec.title === "整理材料任务"));
});

test("cloud voice mode accepts independent STT credentials, never assumes a cross-origin TTS key", async () => {
  const segmentId = randomUUID() as SegmentId;
  const store = { bootId: "fixture", getCompany: () => ({ segmentId }) } as CompanyStore;
  const endpoint = "https://speech.example.org/v1", remote = "https://recognition.example.org";
  const detail = "云端语音识别尚未填写 API 密钥，请先在「设置 › 常规 › 语音」保存识别密钥。";
  for (const [sttProvider, sttEndpoint, hasSttApiKey, hasApiKey, allowed] of [
    ["volcengine", remote, true, false, true], ["dashscope", remote, true, false, true],
    ["volcengine", remote, false, true, false], ["dashscope", remote, false, false, false],
    ["dashscope", endpoint + "/recognition", false, true, true], ["volcengine", null, false, true, true],
    ["openai_compat", remote, false, true, true], ["volcengine", "http://127.0.0.1:8811", false, false, true],
    ["dashscope", "https://localhost", false, false, true], ["dashscope", "https://[::1]", false, false, true],
  ] as const) {
    const voice = { async getConfig() { return { enabled: true, sttMode: "openai_compat", ttsMode: "macos_say",
      endpoint, sttEndpoint, sttProvider, hasSttApiKey, hasApiKey }; } } as VoiceService;
    const mode = createVoiceMode(store, voice, { emit: createStream(store.bootId).voiceMode, busy: () => false,
      enqueue() {}, cancel: () => false, abort() {}, checkRoute: () => null });
    try {
      const start = mode.command({ kind: "voice.mode.start", segmentId, stt: "openai_compat", send: "direct" }, sig());
      if (allowed) { const result = await start; assert.ok(result && "modeId" in result); }
      else await assert.rejects(start, { code: "conflict", message: detail, presentation: { userDetail: detail } });
    } finally { mode.close(); }
  }
});

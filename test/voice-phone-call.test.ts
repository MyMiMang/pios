import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startHost } from "../apps/desktop/host.ts";
import { commandClient } from "../packages/platform/src/index.ts";
import { voiceDescendantTool } from "../apps/desktop/voice-mode-orchestrator.ts";
import { runVoiceMode } from "../apps/desktop/voice-mode-runner.ts";
import { api, array, callTool, chatReply, model, obj, ok, selection, server } from "./runtime-support.ts";
import { setup } from "./scenario.ts";
import { fixture } from "./support.ts";

async function phone(t: TestContext, endpoint: string) {
  const host = await startHost(fixture(t));
  t.after(host.close);
  const call = commandClient(host.bootstrap);
  const ref = selection();
  const chat = model("chat", { supportsImageInput: true, exactThinkingLevels: ["low", "medium"] });
  const channel = ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(endpoint, "openai-compatible", [chat]) }));
  ok(await call({ kind: "account.put", expectedRevision: channel.revision,
    account: { channel: "loop", id: "one", proxyId: null, auth: "api_key" }, secret: "offline-only" }));
  ok(await call({ kind: "company.initialize", setup: { ...setup, allowedModels: [{ provider: ref.provider, model: ref.model }] } }));
  ok(await call({ kind: "voice.config.set", patch: { enabled: true, sttMode: "local_streaming" } }));
  const snapshot = async () => ok(await call({ kind: "console.snapshot" }));
  const { segmentId } = (await snapshot()).company;
  const { modeId, generation } = ok(await call({ kind: "voice.mode.start", segmentId, stt: "local_streaming", send: "direct" }));
  async function say(text: string) {
    const utteranceId = randomUUID();
    ok(await call({ kind: "voice.mode.capture", modeId, generation, phase: "recognizing", utteranceId }));
    const { runId, messageId } = ok(await call({ kind: "voice.mode.submit", modeId, generation, utteranceId, text }));
    const deadline = Date.now() + 4_000;
    do {
      const result = ok(await call({ kind: "message.result", messageId }));
      if (result.runs.some(run => run.id === runId && run.state === "succeeded")) {
        const reply = (await snapshot()).messages.findLast(row => row.replyToId === messageId);
        if (reply) return reply.content;
      }
      await delay(10);
    } while (Date.now() < deadline);
    return assert.fail(`No voice reply for ${text}`);
  }
  return { say, snapshot };
}

function providerTurn(body: Record<string, unknown>) {
  const messages = array(body.messages).map(obj);
  const sys = String(messages.find(row => row.role === "system")?.content ?? "");
  const utterance = String(messages.findLast(row => row.role === "user")?.content ?? "");
  return { messages, sys, utterance };
}

test("phone call accepts a polite question as completion and carries colloquial corrections into the same conversation", async t => {
  const greeting = "听得到，我在。有什么可以帮您的？";
  const first = "听得到吗", colloquial = "桥控电脑现在是怎么弄", correction = "操控电脑不是调控电脑";
  const routed: string[] = [];
  const relay = await server(t, (body, res) => {
    const { sys, utterance, messages } = providerTurn(body);
    if (sys.includes("只输出一个 JSON 对象")) {
      const payload: unknown = JSON.parse(utterance);
      const text = typeof payload === "string" ? payload : obj(payload).text;
      assert.ok(typeof text === "string");
      routed.push(text);
      return chatReply(res, text === correction
        ? '{"kind":"need_user","reason":"unclear"}' : '{"kind":"need_user"}');
    }
    assert.match(sys, /你是派司前台/u);
    if (utterance.endsWith(correction) || utterance.endsWith(colloquial)) {
      const prompt = messages.map(row => String(row.content)).join("\n");
      assert.ok(prompt.includes(`老板：${first}`));
      assert.ok(prompt.includes(`派司：${greeting}`));
      if (utterance.endsWith(correction)) assert.ok(prompt.includes(`老板：${colloquial}`));
      return chatReply(res, utterance.endsWith(correction) ? "明白，你说的是操控电脑。" : "你说的是操控电脑，对吗？");
    }
    assert.ok(utterance.endsWith(first));
    chatReply(res, greeting);
  });
  const { say } = await phone(t, relay.url);
  assert.equal(await say(first), greeting);
  assert.equal(await say(colloquial), "你说的是操控电脑，对吗？");
  assert.equal(await say(correction), "明白，你说的是操控电脑。");
  assert.deepEqual(routed, [first, colloquial, correction]);
});

test("voice front delegates complex analysis to the brain without advertising local or outbound tools", async t => {
  const request = "请让大脑核实新功能的可行性，再定方案";
  const denied = ["pi.host.input", "pi.bash", "pi.desktop.screen", "pi.browser.open", "pi.mail.send", "pi.vault.read", "pi.mcp.call"];
  let escalated = false;
  const relay = await server(t, (body, res) => {
    const { sys, utterance, messages } = providerTurn(body);
    if (sys.includes("只输出一个 JSON 对象")) return chatReply(res, '{"kind":"pios"}');
    if (!sys.includes("你是派司前台")) return chatReply(res, "我先核实前提，再给出方案。");
    assert.ok(utterance.endsWith(request));
    assert.match(sys, /complex_analysis/u);
    assert.match(sys, /task\.report_blocker/u);
    const specs = array(body.tools).map(row => obj(obj(row).function));
    for (const name of denied) {
      assert.ok(!specs.some(spec => spec.name === name.replaceAll(".", "__")), name);
      assert.equal(voiceDescendantTool(name), false, name);
    }
    const tool = specs.find(spec => spec.name === "pi__brain__escalate");
    assert.ok(tool);
    const receipt = messages.findLast(row => row.role === "tool");
    if (receipt) {
      assert.equal(obj(JSON.parse(String(receipt.content))).ok, true, String(receipt.content));
      escalated = true;
      return chatReply(res, "已经交给总控大脑核实了，有结果再告诉你。");
    }
    const schema = obj(tool.parameters), properties = obj(schema.properties);
    const classification = Object.entries(properties).find(([, value]) => (obj(value).enum as unknown[] | undefined)?.includes("complex_analysis"))?.[0];
    assert.ok(classification, JSON.stringify(schema));
    const fields = Array.isArray(schema.required) ? schema.required.map(String) : [];
    const args = Object.fromEntries(fields.map(key => [key, request]));
    return callTool(res, "pi.brain.escalate", { ...args, [classification]: "complex_analysis" });
  });
  const { say } = await phone(t, relay.url);
  assert.equal(await say(request), "已经交给总控大脑核实了，有结果再告诉你。");
  assert.equal(escalated, true);
});

const chromeDone = '{"status":"done","reply":"已经打开 Google Chrome 了。"}';
const chromeAction = { action: "open", appName: "Google Chrome" };
const chromeFrames = `${JSON.stringify({ n: 1, op: "app", args: chromeAction }, null, 2)}\n{\n  "n": 2,\n  "op": "end"\n}\n`;

test("a malformed first frame can be retried once on the same capture and a multiline action yields spoken feedback", async () => {
  for (const retryWorks of [true, false]) {
    const fast: Record<string, unknown>[] = [];
    let captures = 0, actions = 0, verifies = 0;
    type ModelStream = Parameters<typeof runVoiceMode>[1]["streamModelText"];
    const stream: (...args: Parameters<ModelStream>) => Promise<string> =
      async (_pick, _kind, system, prompt, _signal, _budget, feed) => {
        const payload = obj(JSON.parse(prompt));
        assert.equal(_kind, "fast");
        assert.equal(payload.mode, "fast");
        if (actions) { verifies++; feed(chromeDone); return chromeDone; }
        for (const token of ["status", "act", "actions", "app", "input", "done", "reply"]) assert.ok(system.includes(token), token);
        fast.push(payload);
        const output = fast.length === 2 && retryWorks ? chromeFrames : '{"n":1,"n":1,"op":"end"}\n';
        for (let i = 0; i < output.length; i += 7) feed(output.slice(i, i + 7));
        return output;
      };
    const runtime = {
      streamModelText: Object.assign(stream, { available() {}, diagnose: () => ({ ok: true as const }) }),
    } as unknown as Parameters<typeof runVoiceMode>[1];
    const run = runVoiceMode("打开谷歌浏览器", runtime, selection(), new AbortController().signal, {
      report() {},
      async pios() { return assert.fail("an app open should not delegate to the front"); },
      async host(name, args, _signal, generation) {
        if (name === "pi.host.screen") {
          captures++;
          return { value: { application: actions ? "Google Chrome" : "Finder", title: "", display: "1", elements: [],
            generation: `focus-${captures}`, captureGeneration: `capture-${captures}`,
            image: { mediaType: "image/png", base64: "dGVzdA==" } } };
        }
        assert.equal(name, "pi.host.app");
        assert.equal(generation, "focus-1");
        assert.deepEqual(args, { action: "open", appName: "Google Chrome" });
        actions++;
        return { value: { confirmed: true } };
      },
    });
    if (retryWorks) {
      const result = await run;
      assert.equal(result.effect, "confirmed");
      assert.equal(result.spokenSummary, "已经打开 Google Chrome 了。");
      assert.deepEqual([captures, actions, verifies], [2, 1, 1]);
    } else {
      await assert.rejects(run, { reason: "malformed_action", effect: "none" });
      assert.deepEqual([captures, actions, verifies], [1, 0, 0]);
    }
    assert.equal(fast.length, retryWorks ? 2 : 3);
    if (!retryWorks) assert.equal(typeof fast[2]?.formatCorrection, "string");
    assert.equal(fast[0]?.formatCorrection, undefined);
    assert.equal(typeof fast[1]?.formatCorrection, "string");
    assert.deepEqual(fast[0]?.observation, fast[1]?.observation);
  }
});

test("after an app switch, verification retries only transient captures and never replays the action", async () => {
  for (const [reason, failures, app, expected] of [
    ["witness_unavailable", 1, true, null], ["focus_changed", 3, true, null],
    ["witness_unavailable", 6, true, "witness_unavailable"], ["focus_changed", 1, false, "focus_changed"],
    ["human_takeover", 1, true, "human_takeover"], ["screen_locked", 1, true, "screen_locked"],
    ["secure_input", 1, true, "secure_input"], ["sensitive_window", 1, true, "sensitive_window"],
    ["system_dialog_active", 1, true, "system_dialog_active"], ["stop", 1, true, "user_stopped"],
  ] as const) {
    const stop = new AbortController();
    let captures = 0, actions = 0, verifies = 0;
    const stream: (...args: Parameters<Parameters<typeof runVoiceMode>[1]["streamModelText"]>) => Promise<string> =
      async (_pick, _kind, _system, prompt, _signal, _budget, feed) => {
        assert.equal(_kind, "fast");
        assert.equal(obj(JSON.parse(prompt)).mode, "fast");
        if (actions) { verifies++; feed(chromeDone); return chromeDone; }
        const frames = app ? JSON.stringify({ status: "act", actions: [
          { op: "app", args: chromeAction }, { op: "input", args: { kind: "click", x: 25, y: 25 } },
        ] }) : '{"n":1,"op":"input","args":{"kind":"click","x":25,"y":25}}\n{"n":2,"op":"end"}\n';
        feed(frames);
        return frames;
      };
    const runtime = {
      streamModelText: Object.assign(stream, { available() {}, diagnose: () => ({ ok: true as const }) }),
    } as unknown as Parameters<typeof runVoiceMode>[1];
    const run = runVoiceMode(app ? "打开谷歌浏览器" : "点击按钮", runtime, selection(), stop.signal, {
      report() {}, async pios() { return assert.fail("computer actions should not delegate to the front"); },
      async host(name) {
        if (name !== "pi.host.screen") {
          assert.equal(name, app ? "pi.host.app" : "pi.host.input");
          actions++;
          return { value: { confirmed: true } };
        }
        captures++;
        if (captures > 1 && captures <= failures + 1) {
          if (reason === "stop") { void delay(10).then(() => stop.abort()); return { value: { ok: false, reason: "witness_unavailable" } }; }
          return { value: { ok: false, reason } };
        }
        return { value: { application: actions ? "Google Chrome" : "Finder", title: "", display: "primary", elements: [], generation: `focus-${captures}` } };
      },
    });
    if (expected) await assert.rejects(run, { reason: expected, effect: "confirmed" }, reason);
    else assert.equal((await run).spokenSummary, "已经打开 Google Chrome 了。");
    assert.equal(actions, 1, reason);
    assert.equal(verifies, expected ? 0 : 1, reason);
    assert.equal(captures, expected === "witness_unavailable" ? 7 : expected ? 2 : failures + 2, reason);
  }
});

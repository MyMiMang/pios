import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { resultText } from "../apps/desktop/local-asr.ts";
import { createStream } from "../apps/desktop/stream.ts";
import { cleanAsrText, isAsrHallucination } from "../apps/desktop/voice-asr-clean.ts";
import { parseVisionTurn, recoverStructuredObject } from "../apps/desktop/voice-mode-ndjson.ts";
import { parseVerify, parseVoicePlan } from "../apps/desktop/voice-mode-routing.ts";
import { runFastRound } from "../apps/desktop/voice-mode-runner.ts";
import { createVoiceMode } from "../apps/desktop/voice-mode.ts";
import { createVoiceService } from "../apps/desktop/voice.ts";
import { environment } from "./runtime-support.ts";
import { setup } from "./scenario.ts";

function dsml(bar: "|" | "｜", ...calls: { name: string; args?: Record<string, string | number> }[]) {
  const mark = `${bar}DSML${bar}`;
  return `<${mark}function_calls>` + calls.map(({ name, args = {} }) =>
    `<${mark}invoke name="${name}">` + Object.entries(args).map(([key, value]) =>
      `<${mark}parameter name="${key}" string="${typeof value === "string"}">${value}</${mark}parameter>`).join("") +
    `</${mark}invoke>`).join("") + `</${mark}function_calls>`;
}

test("vision recovery prefers the final JSON object and does not rewrite strings or unwrap arrays", () => {
  const text = '文字 "引用"，{,]} <think>原样保留</think> <|DSML|invoke> “原始引号”\u200b';
  const raw = `\uFEFF\u200b<ThInK>{"status":"done","reply":"非结论"}</tHiNk>以下是结果：\n` +
    '```json\n{"status":"done","reply":"草稿"}\n```\n最终：\n```json\n' +
    `{“status”:“act”,“actions”:[{"kind":"type","text":${JSON.stringify(text)},},],}\n\x60\x60\x60\n以上。`;
  assert.deepEqual(parseVisionTurn(raw), { status: "act", actions: [{ n: 1, op: "input", args: { kind: "type", text } }] });
  assert.equal(recoverStructuredObject('{“reply”:“含 "英文引号" 及 ,}”}').reply, '含 "英文引号" 及 ,}');
  for (const bad of ['<think>{"status":"done","reply":"尚在思考"}', '前缀 [{"status":"done","reply":"数组"}]',
    '结论 {"status":"done","\\u0073tatus":"act","reply":"重复键",}', '{"status":"done","reply":"\\ud800"}',
    '前缀 {"status":"done","reply":"缺闭合"', '```json\n{"status":"done","reply":"缺围栏"}',
    '{"status":"done","reply":"上限"}' + ' '.repeat(16_384),
    '{"x":'.repeat(25) + 'null' + '}'.repeat(25)]) {
    assert.throws(() => parseVisionTurn(bad), /malformed_action/);
  }
  assert.throws(() => recoverStructuredObject('{"x":[,]}'), /malformed_action/);
});

test("DSML-only recovery uses validated actions; a JSON verdict wins over known DSML noise", () => {
  const click = { name: "click", args: { x: 10, y: 20, coordSpace: "image" } };
  assert.deepEqual(parseVisionTurn("<think>忽略这段</think>" + dsml("｜", click,
    { name: "type", args: { text: "007" } }, { name: "open_app", args: { appName: "Notes" } }), { display: "7" }),
  { status: "act", actions: [
    { n: 1, op: "input", args: { kind: "click", x: 10, y: 20, display: "7", coordSpace: "image" } },
    { n: 2, op: "input", args: { kind: "type", text: "007" } },
    { n: 3, op: "app", args: { action: "open", appName: "Notes" } },
  ] });
  const done = '{"status":"done","reply":"结束"}';
  assert.deepEqual(parseVisionTurn(done + dsml("|", { name: "click" })), { status: "done", reply: "结束" });
  for (const name of ["computer_delegate", "bash", "clipboard", "shell", "unknown"]) {
    assert.throws(() => parseVisionTurn(dsml("|", { name })), /malformed_action/);
    assert.throws(() => parseVisionTurn(done + dsml("｜", { name })), /malformed_action/);
  }
  for (const bad of [dsml("｜", click, click, click, click), dsml("|", click, click) + dsml("|", click, click),
    dsml("|", { name: "click", args: { x: "not a number", y: 20 } }), dsml("|", { name: "wait", args: { ms: 9999 } }),
    dsml("|", { name: "open_url", args: { url: "file:///tmp/example" } }),
    dsml("|", { name: "type", args: { text: "hello" } }).replace('hello</|DSML|parameter>',
      'hello</|DSML|parameter><|DSML|parameter name="text">again</|DSML|parameter>')]) {
    assert.throws(() => parseVisionTurn(bad), /malformed_action/);
  }
  const scroll = '{"kind":"scroll","direction":"down"}';
  assert.throws(() => parseVisionTurn(scroll, { display: "7" }), /malformed_action/);
  assert.match(JSON.stringify(parseVisionTurn(scroll, { display: "7", x: 0, y: 0, coordSpace: "logical" })), /"display":"7"/u);
});

test("a DSML batch is wholly validated before the fast round dispatches anything", async () => {
  const click = { name: "click", args: { x: 1, y: 2, coordSpace: "image" } };
  for (const next of [{ name: "wait", args: { ms: 10 } }, { name: "computer_delegate" }]) {
    const actions: unknown[] = [];
    const signal = new AbortController().signal;
    await assert.rejects(runFastRound(async (_signal, feed) => {
      const raw = dsml("｜", click, next);
      for (let i = 0; i < raw.length; i += 11) feed(Buffer.from(raw.slice(i, i + 11)));
    }, async action => { actions.push(action); }, signal, undefined, () => {}, { display: "7" }),
    { reason: "malformed_action", effect: "none" });
    assert.deepEqual(actions, []);
  }
});

test("verdict and mixed route recovery leave the original authority and span checks intact", () => {
  const correction = "🧭".repeat(251);
  assert.deepEqual(parseVerify(`<think>分析</think> ${dsml("|", { name: "click" })}\n结论：“请读”` +
    `{“kind”:“continue”,“correction”:“  ${correction}  ”,“thought”:“证据”,“reason”:“校正”,}。`),
  { kind: "continue", correction: "🧭".repeat(240) });
  assert.deepEqual(parseVerify('```json\n{"kind":"need_user","reason":"unclear","thought":"看不清"}\n```'),
    { kind: "need_user", reason: "unclear" });
  for (const bad of ['{"kind":"continue","correction":"   "}', '{"kind":"need_user","reason":"任意理由"}',
    '{"kind":"done","reason":{}}', '{"kind":"done","approve":true}', '{"kind":"done","thought":" "}',
    JSON.stringify({ kind: "done", thought: "字".repeat(501) }), '{"kind":"delegate_pios","step":3}',
    dsml("|", { name: "click", args: { x: 1, y: 2 } })]) {
    assert.throws(() => parseVerify(bad), /need_user/);
  }
  const text = "打开备忘录，然后查项目";
  const plan = (second: string, span = "[0,5]") => `<Think>分析</THINK>计划：\n\x60\x60\x60json\n` +
    `{"kind":"mixed","reason":"来自原句","steps":[{"kind":"host","span":${span}},{"kind":"pios","text":"${second}"},],}\n\x60\x60\x60`;
  assert.deepEqual(parseVoicePlan(plan("查项目"), text), { kind: "mixed", steps: [
    { kind: "host", span: [0, 5] }, { kind: "pios", span: [8, 11] },
  ] });
  for (const bad of [plan("删除项目"), plan("查项目", "[0,9]"), plan("查项目", "[1,5]"),
    '{"kind":"host","\\u006bind":"pios"}', '{"kind":"host","thought":["noise"]}']) {
    assert.deepEqual(parseVoicePlan(bad, text), { kind: "need_user" });
  }
});

test("ASR removes recognizer metadata and exact boilerplate while preserving commands and brackets", () => {
  assert.equal(cleanAsrText('\uFEFF<|zh|><｜NEUTRAL｜>[音乐] 打开\u200b微信\t(旧版) [1]【掌声】 (applause) ♪旋律♪'), "打开微信 (旧版) [1]");
  for (const raw of ["[blank_audio] (笑声) [silence] [inaudible]", " …！？ ♪ ", "谢谢观看！", "  ‘THANKS for  listening!’ ",
    "字幕由开源字幕组提供。", "请不吝点赞、订阅、转发。", "ご視聴ありがとうございました", "MBC 뉴스 이덕영입니다。"])
    assert.equal(cleanAsrText(raw), "", raw);
  for (const speech of ["停", "停止", "取消", "stop", "好", "打开微信", "搜一下谢谢观看的视频", "拿 (旧版) [1] 对比"])
    assert.equal(cleanAsrText(`[noise]${speech} <|endoftext|>`), speech);
  assert.equal(isAsrHallucination("  Thanks for watching! "), true);
  assert.equal(isAsrHallucination("搜索 Thanks for watching"), false);
  assert.equal(resultText('/tmp/sample.wav {"text":"<｜zh｜>[掌声] 听写结果 (旧版)"}', "/tmp/sample.wav"), "听写结果 (旧版)");
  assert.equal(resultText('/tmp/sample.wav\n<|zh|>【音乐】感谢观看。', "/tmp/sample.wav"), "");
  assert.equal(resultText('/tmp/sample.wav\n[音乐] 打开微信 [1]', "/tmp/sample.wav"), "打开微信 [1]");
  assert.equal(resultText('/tmp/sample.wav\n[blank_audio]', "/tmp/sample.wav"), "");
  assert.throws(() => resultText('/tmp/sample.wav\n[debug] loading', "/tmp/sample.wav"), { code: "unavailable" });
});

test("voice service cleans cloud-provider transcripts over an offline loopback STT request", async t => {
  const results = ["<|zh|>打开微信【音乐】 (旧版)", "Thank you for watching!", "<|speech|>[噪音] 停止！", "[music]打开微信"];
  const h = createServer((req, res) => {
    assert.equal(req.url, "/v1/audio/transcriptions");
    req.resume();
    req.on("end", () => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ text: results.shift() })));
  });
  h.listen(0, "127.0.0.1");
  t.after(() => { h.closeAllConnections(); h.close(); });
  await once(h, "listening");
  const addr = h.address(); assert.ok(addr && typeof addr !== "string");
  const { writer, runtime, store } = environment(t);
  store.initializeCompany(setup);
  const voice = createVoiceService(writer, runtime);
  await voice.setConfig({ enabled: true, sttMode: "openai_compat", sttProvider: "openai_compat",
    sttEndpoint: `http://127.0.0.1:${addr.port}/v1`, sttModel: "offline-fixture" });
  const audio = Buffer.from("RIFFtestWAVE").toString("base64");
  for (const text of ["打开微信 (旧版)", ""]) {
    assert.deepEqual(await voice.transcribe(audio, "audio/wav"), { text, model: "offline-fixture" });
  }
  const mode = createVoiceMode(store, voice, { emit: createStream(store.bootId).voiceMode, busy: () => false,
    enqueue() {}, cancel: () => false, abort() {}, checkRoute: () => null });
  try {
    const signal = new AbortController().signal;
    const started = await mode.command({ kind: "voice.mode.start", segmentId: store.getCompany().segmentId,
      stt: "openai_compat", send: "direct" }, signal);
    assert.ok(started && "modeId" in started);
    const base = { kind: "voice.mode.transcribe", purpose: "stop_only", modeId: started.modeId, generation: started.generation,
      utteranceId: randomUUID(), audioBase64: audio, mediaType: "audio/wav" } as const;
    assert.deepEqual(await mode.command(base, signal), { text: "停止！" });
    assert.deepEqual(await mode.command(base, signal), { text: "" });
    assert.equal(results.length, 0);
  } finally { mode.close(); }
});

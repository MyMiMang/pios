import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CompanyError } from "../packages/company/src/index.ts";
import { createVoiceService } from "../apps/desktop/voice.ts";
import { validPort, type VoiceConfigPatch } from "@pios/contracts";
import { environment } from "./runtime-support.ts";

type Call = { headers: IncomingHttpHeaders; path: string; body: Buffer; method: string };
const input = Buffer.from([0, 252, 23, 10]);
const b64 = input.toString("base64");
const key = "test-synthesis-secret";
const separate = "test-recognition-secret";
async function mock(t: TestContext) {
  const requests: Call[] = [];
  const replies: ((res: ServerResponse) => void)[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push({ headers: req.headers, path: req.url!, body: Buffer.concat(chunks), method: req.method! });
    const reply = replies.shift();
    if (reply) reply(res);
    else res.writeHead(500).end();
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string" && validPort(addr.port));
  return { base: `http://127.0.0.1:${addr.port}`, requests, replies,
    last: () => requests.at(-1)!, json(value: unknown) { replies.push(r => r.end(JSON.stringify(value))); },
    audio() { replies.push(r => r.writeHead(200, { "Content-Type": "audio/mpeg; charset=binary" }).end(input)); } };
}
async function setup(t: TestContext, config: VoiceConfigPatch = {}) {
  const { writer, runtime } = environment(t);
  const host = await mock(t);
  const open = () => createVoiceService(writer, runtime);
  const voice = open();
  await voice.setConfig({ enabled: true, ttsMode: "openai_compat", sttMode: "openai_compat", apiKey: key,
    endpoint: host.base, ttsModel: "synthesis", sttModel: "transcription", ttsVoice: "Cherry", ...config });
  return { ...host, voice, open, writer, transcribe: (mime = "audio/wav") => voice.transcribe(b64, mime) };
}
const spoken = { mode: "openai_compat", ok: true, mediaType: "audio/mpeg", audioBase64: b64 };

test("cloud config validates before writing either secret and never returns plaintext", async t => {
  const { voice, open, writer, base } = await setup(t);
  assert.partialDeepStrictEqual(await voice.getConfig(), { ttsProvider: "openai_compat", sttProvider: "openai_compat",
    ttsRegion: null, sttRegion: null, sttEndpoint: null, sttAppId: null, ttsAppId: null, sttPresetId: null, hasSttApiKey: false });
  await voice.setConfig({ ttsProvider: "volcengine", sttProvider: "azure", ttsRegion: " East-US ", sttRegion: "WEST-2",
    sttEndpoint: ` ${base}/speech/// `, sttPresetId: "azure_zh-1", ttsAppId: "A.b_1", sttAppId: "2", sttApiKey: separate });
  const view = await open().getConfig();
  assert.partialDeepStrictEqual(view, { ttsProvider: "volcengine", sttProvider: "azure", ttsRegion: "east-us", sttRegion: "west-2",
    sttEndpoint: `${base}/speech`, sttPresetId: "azure_zh-1", ttsAppId: "A.b_1", sttAppId: "2", hasSttApiKey: true, hasApiKey: true });
  for (const data of [JSON.stringify(view), ...["voice-config.json", "voice-secrets.enc"].map(f => readFileSync(join(writer.root, f), "utf8"))]) {
    assert(!data.includes(key) && !data.includes(separate));
  }
  for (const [name, value] of Object.entries({ sttProvider: "fish_audio", ttsProvider: "deepgram", sttEndpoint: "https://a@host/",
    ttsAppId: "x y", sttAppId: "a".repeat(129), sttRegion: "a", ttsRegion: "a_b", sttPresetId: "Bad", sttApiKey: "x\ny" })) {
    await assert.rejects(voice.setConfig({ [name]: value }));
  }
  for (const sttApiKey of ["", " ", "a".repeat(4097), "密钥", " token"]) await assert.rejects(voice.setConfig({ sttApiKey }));
  assert.partialDeepStrictEqual(await voice.setConfig({ clearSttApiKey: true, sttEndpoint: "", sttAppId: "", sttRegion: "", sttPresetId: "" }),
    { hasSttApiKey: false, hasApiKey: true, sttEndpoint: null, sttAppId: null, sttRegion: null, sttPresetId: null });
});

test("OpenAI-compatible speech and multipart preserve complete endpoint paths", async t => {
  const a = await setup(t);
  await a.voice.setConfig({ endpoint: a.base + "/v1/audio/speech", sttEndpoint: a.base + "/v1/audio/transcriptions" });
  a.audio(); assert.deepEqual(await a.voice.speak("声音"), spoken);
  assert.equal(a.last().path, "/v1/audio/speech");
  assert.deepEqual(JSON.parse(a.last().body.toString()), { model: "synthesis", input: "声音", voice: "Cherry" });
  a.json({ text: " 识别 " }); assert.deepEqual(await a.transcribe(), { text: "识别", model: "transcription" });
  assert.equal(a.last().path, "/v1/audio/transcriptions");
  assert.equal(a.last().headers.authorization, `Bearer ${key}`);
  assert.match(a.last().body.toString(), /name="model"\r\n\r\ntranscription/);
  assert(a.last().body.includes(input));
});

test("Volcengine v3 split SSE/NDJSON, terminal code, independent authentication and flash utterances", async t => {
  const a = await setup(t, { ttsProvider: "volcengine", sttProvider: "volcengine", ttsAppId: "appid", sttApiKey: separate });
  a.replies.push(res => {
    res.write('data: {"code":0,"data":"AP');
    setImmediate(() => res.write('w="}\r\n\n[DONE]\n{"data":"Fwo="}\n{"code":20000000}\n{"code":401}\n'));
  });
  assert.deepEqual(await a.voice.speak("测试"), spoken);
  const r = a.last();
  assert.equal(r.path, "/api/v3/tts/unidirectional");
  assert.equal(r.headers["x-api-app-id"], "appid"); assert.equal(r.headers["x-api-access-key"], key);
  assert.equal(r.headers["x-api-resource-id"], "synthesis"); assert.match(String(r.headers["x-api-request-id"]), /^[a-f0-9-]{36}$/);
  assert.deepEqual(JSON.parse(r.body.toString()), { user: { uid: "pios" }, req_params: { text: "测试", speaker: "Cherry",
    audio_params: { format: "mp3", sample_rate: 24000 } } });
  a.replies.push(res => res.writeHead(200, { "x-api-status-code": "20000000" }).end('{"result":{"utterances":[{"text":"你"},{"text":"好"}]}}'));
  assert.equal((await a.transcribe()).text, "你好");
  const s = a.last();
  assert.equal(s.path, "/api/v3/auc/bigmodel/recognize/flash"); assert.equal(s.headers["x-api-sequence"], "-1");
  assert.equal(s.headers["x-api-app-key"], "appid"); assert.equal(s.headers["x-api-access-key"], separate);
  assert.deepEqual(JSON.parse(s.body.toString()).audio, { format: "wav", data: b64, rate: 16000, bits: 16, channel: 1 });
  await a.voice.setConfig({ ttsAppId: null, clearSttApiKey: true });
  a.json({ data: b64 }); await a.voice.speak("测试"); assert.equal(a.last().headers["x-api-key"], key);
  a.json({ result: { text: "ok" } }); await a.transcribe(); assert.equal(a.last().headers["x-api-key"], key);
  a.replies.push(res => res.writeHead(200, { "x-api-status-code": "20000003" }).end(""));
  assert.deepEqual(await a.transcribe(), { text: "", model: "transcription" });
  for (const code of [401, 403, 45000000, 123]) {
    const expected = { code: code === 123 ? "provider_rejected" : "unauthorized" };
    a.json({ code }); await assert.rejects(a.voice.speak("测试"), expected);
    a.replies.push(res => res.writeHead(200, { "x-api-status-code": String(code) }).end("invalid"));
    await assert.rejects(a.transcribe(), expected);
  }
  for (const data of ["", "invalid!"]) { a.json({ data }); await assert.rejects(a.voice.speak("测试")); }
});

test("separate origins never receive shared TTS credentials except legacy STT-only OpenAI", async t => {
  const a = await setup(t, { ttsAppId: "tts-only" }), b = await mock(t);
  await a.voice.setConfig({ sttEndpoint: b.base, sttProvider: "deepgram" });
  const response = { results: { channels: [{ alternatives: [{ transcript: "云端" }] }] } };
  b.json(response); assert.equal((await a.transcribe("audio/webm;codecs=opus")).text, "云端");
  assert.equal(b.last().headers.authorization, undefined); assert.deepEqual(b.last().body, input);
  assert.equal(b.last().path, "/v1/listen?model=transcription&language=zh-CN&smart_format=true");
  assert.equal(b.last().headers["content-type"], "audio/webm");
  await a.voice.setConfig({ sttApiKey: separate }); b.json(response); await a.transcribe();
  assert.equal(b.last().headers.authorization, `Token ${separate}`);
  await a.voice.setConfig({ sttProvider: "volcengine" }); b.json({ result: { text: "hello" } }); await a.transcribe();
  assert.equal(b.last().headers["x-api-app-key"], undefined); assert.equal(b.last().headers["x-api-key"], separate);
  await a.voice.setConfig({ sttProvider: "openai_compat", clearSttApiKey: true });
  b.json({ text: "result" }); await a.transcribe(); assert.equal(b.last().headers.authorization, undefined);
  await a.voice.setConfig({ ttsMode: "off" }); b.json({ text: "result" }); await a.transcribe();
  assert.equal(b.last().headers.authorization, `Bearer ${key}`);
});

test("MiniMax validates status and even-length hex, Fish sends voice reference only when set", async t => {
  const a = await setup(t, { ttsProvider: "minimax", ttsAppId: "team-1" });
  a.json({ base_resp: { status_code: 0 }, data: { audio: input.toString("hex") } });
  assert.deepEqual(await a.voice.speak("test"), spoken);
  assert.equal(a.last().path, "/v1/t2a_v2?GroupId=team-1");
  assert.deepEqual(JSON.parse(a.last().body.toString()).voice_setting, { voice_id: "Cherry", speed: 1, vol: 1, pitch: 0 });
  for (const audio of ["abc", "a?", ""]) { a.json({ data: { audio } }); await assert.rejects(a.voice.speak("test")); }
  a.json({ base_resp: { status_code: 1004 } }); await assert.rejects(a.voice.speak("test"), { code: "unauthorized" });
  await a.voice.setConfig({ ttsProvider: "fish_audio" }); a.audio(); await a.voice.speak("test");
  assert.equal(a.last().path, "/v1/tts"); assert.equal(a.last().headers.model, "synthesis");
  assert.deepEqual(JSON.parse(a.last().body.toString()), { text: "test", format: "mp3", reference_id: "Cherry" });
  await a.voice.setConfig({ ttsVoice: "default" }); a.audio(); await a.voice.speak("test");
  assert.equal(JSON.parse(a.last().body.toString()).reference_id, undefined);
});

test("DashScope PCM wrapping, compressed audio, signed GET without authorization and URL rejection", async t => {
  const a = await setup(t, { ttsProvider: "dashscope", sttProvider: "dashscope" });
  a.json({ output: { audio: { data: b64 } } });
  const reply = await a.voice.speak("你好");
  assert.equal(a.last().path, "/api/v1/services/aigc/multimodal-generation/generation");
  assert.equal(reply.mediaType, "audio/wav");
  const wav = Buffer.from(reply.audioBase64!, "base64");
  assert.equal(wav.readUInt32LE(24), 24000); assert.equal(wav.readUInt16LE(34), 16); assert.deepEqual(wav.subarray(44), input);
  for (const tag of ["RIFF", "ID3", "OggS", "fLaC"]) {
    const data = Buffer.from(tag).toString("base64"); a.json({ output: { audio: { data } } });
    assert.equal((await a.voice.speak("test")).audioBase64, data);
  }
  a.json({ output: { audio: { url: a.base + "/clip?signature=ok" } } }); a.audio();
  assert.deepEqual(await a.voice.speak("test"), spoken); assert.equal(a.last().method, "GET");
  assert.equal(a.last().path, "/clip?signature=ok"); assert.equal(a.last().headers.authorization, undefined);
  const other = await mock(t);
  for (const url of [other.base + "/secret", "https://dashscope.aliyuncs.com:8443/clip",
    "http://dashscope.aliyuncs.com:443/clip", "http://localhost/audio", "file:///tmp/audio", "https://aliyuncs.com.invalid/a", "https://127.0.0.1:0/",
    a.base + "/clip#x", a.base.replace("://", "://user@"), "https://other.example.org/"]) {
    a.json({ output: { audio: { url } } }); await assert.rejects(a.voice.speak("test"), { code: "provider_rejected" });
  }
  assert.equal(other.requests.length, 0);
  a.json({ code: "InvalidApiKey" }); await assert.rejects(a.voice.speak("test"), { code: "unauthorized" });
  for (const content of ["你好", [{ type: "text", text: "你" }, { type: "text", text: "好" }]]) {
    a.json({ choices: [{ message: { content } }] }); assert.equal((await a.transcribe()).text, "你好");
    assert.equal(a.last().path, "/compatible-mode/v1/chat/completions");
    assert.equal(JSON.parse(a.last().body.toString()).stream, false);
    assert.equal(JSON.parse(a.last().body.toString()).messages[0].content[0].input_audio.data, `data:audio/wav;base64,${b64}`);
  }
});

test("Azure escapes SSML and handles WAV/OGG and silence; ElevenLabs uses model_id and xi-api-key", async t => {
  const a = await setup(t, { ttsProvider: "azure", ttsVoice: "en-US-JennyNeural", sttProvider: "azure" });
  a.audio(); await a.voice.speak(`&<>"'`);
  assert.equal(a.last().body.toString(), "<speak version='1.0' xml:lang='en-US'><voice name='en-US-JennyNeural'>&amp;&lt;&gt;&quot;&apos;</voice></speak>");
  assert.equal(a.last().headers["ocp-apim-subscription-key"], key);
  a.json({ RecognitionStatus: "Success", DisplayText: "Azure" }); assert.equal((await a.transcribe()).text, "Azure");
  assert.equal(a.last().path, "/speech/recognition/conversation/cognitiveservices/v1?language=zh-CN");
  assert.equal(a.last().headers["content-type"], "audio/wav; codecs=audio/pcm; samplerate=16000");
  for (const status of ["NoMatch", "InitialSilenceTimeout"]) {
    a.json({ RecognitionStatus: status }); assert.equal((await a.transcribe("audio/ogg")).text, "");
    assert.equal(a.last().headers["content-type"], "audio/ogg; codecs=opus");
  }
  await assert.rejects(a.transcribe("audio/webm"), { code: "bad_request" });
  a.json({ RecognitionStatus: "Error" }); await assert.rejects(a.transcribe(), { reason: "invalid_transcription" });
  await a.voice.setConfig({ ttsProvider: "elevenlabs", ttsVoice: "alice", sttProvider: "elevenlabs" });
  a.audio(); await a.voice.speak("test"); assert.equal(a.last().path, "/v1/text-to-speech/alice?output_format=mp3_44100_128");
  assert.equal(a.last().headers["xi-api-key"], key); assert.equal(a.last().headers.authorization, undefined);
  a.json({ text: "ok" }); await a.transcribe(); assert.equal(a.last().path, "/v1/speech-to-text");
  assert.match(a.last().body.toString(), /name="model_id"\r\n\r\ntranscription/);
  assert.equal(a.last().headers["xi-api-key"], key);
});

test("bounded responses, status mapping, abort and no redirect following", async t => {
  const a = await setup(t);
  for (const [status, code] of [[401, "unauthorized"], [403, "unauthorized"], [407, "proxy_unavailable"], [302, "provider_rejected"], [503, "provider_rejected"]] as const) {
    a.replies.push(res => res.writeHead(status, { Location: a.base + "/other" }).end());
    await assert.rejects(a.voice.speak("test"), { code });
  }
  a.replies.push(res => res.end(Buffer.alloc(1_048_577)));
  await assert.rejects(a.transcribe(), { reason: "response_too_large" });
  a.replies.push(res => res.end(Buffer.alloc(12 * 1024 * 1024 + 1)));
  await assert.rejects(a.voice.speak("test"), { reason: "response_too_large" });
  const controller = new AbortController();
  a.replies.push(res => { res.write("partial"); setImmediate(() => controller.abort()); });
  await assert.rejects(a.voice.speak("test", controller.signal));
});

test("switching away from inherited OpenAI defaults selects the provider model, explicit fields take priority", async t => {
  const { writer, runtime } = environment(t), h = await mock(t);
  const voice = createVoiceService(writer, runtime);
  await voice.setConfig({ enabled: true, endpoint: h.base, ttsMode: "openai_compat", sttMode: "openai_compat",
    ttsProvider: "volcengine", sttProvider: "volcengine" });
  h.json({ data: b64 }); await voice.speak("你好");
  assert.equal(h.last().headers["x-api-resource-id"], "seed-tts-2.0");
  assert.equal(JSON.parse(h.last().body.toString()).req_params.speaker, "zh_female_vv_uranus_bigtts");
  h.json({ result: { text: "你好" } }); await voice.transcribe(b64, "audio/wav");
  assert.equal(h.last().headers["x-api-resource-id"], "volc.bigasr.auc_turbo");
  assert.partialDeepStrictEqual(await voice.setConfig({ ttsProvider: "minimax", ttsModel: "custom", ttsVoice: "custom" }),
    { ttsModel: "custom", ttsVoice: "custom" });
});

test("invalid persisted cloud fields fall back independently without blocking repairs", async t => {
  const a = await setup(t);
  const file = join(a.writer.root, "voice-config.json");
  writeFileSync(file, JSON.stringify({ ttsProvider: "future_vendor", sttProvider: 12, sttEndpoint: "ftp://bad",
    ttsRegion: "bad_region", sttRegion: " East-US ", ttsAppId: "valid-id", sttAppId: {}, sttPresetId: "!" }));
  const voice = a.open();
  assert.partialDeepStrictEqual(await voice.getConfig(), { ttsProvider: "openai_compat", sttProvider: "openai_compat",
    sttEndpoint: null, ttsRegion: null, sttRegion: "east-us", ttsAppId: "valid-id", sttAppId: null, sttPresetId: null });
  await assert.rejects(voice.setConfig({ ttsRegion: "bad_region" }), { code: "bad_request" });
  await voice.setConfig({ ttsRegion: "west-us", sttEndpoint: a.base });
  assert.partialDeepStrictEqual(await a.open().getConfig(), { ttsRegion: "west-us", sttEndpoint: a.base });
});

test("OpenAI defaults switch to Azure Neural and ElevenLabs Scribe on the wire", async t => {
  const a = await setup(t, { ttsVoice: "alloy", ttsModel: "tts-1", sttModel: "whisper-1" });
  const cfg = await a.voice.setConfig({ ttsProvider: "azure", sttProvider: "elevenlabs" });
  assert.equal(cfg.ttsModel, "azure-neural");
  a.audio(); await a.voice.speak("你好");
  assert.match(a.last().body.toString(), /<voice name='zh-CN-XiaoxiaoNeural'>/);
  a.json({ text: "你好" }); await a.transcribe();
  assert.match(a.last().body.toString(), /name="model_id"\r\n\r\nscribe_v1/);
});

test("DashScope shared root, versioned and complete recognition endpoints avoid duplicate segments", async t => {
  const a = await setup(t, { ttsProvider: "dashscope", sttProvider: "dashscope" });
  const full = "/compatible-mode/v1/chat/completions";
  for (const path of ["", "/compatible-mode/v1", full, "/v1"]) {
    await a.voice.setConfig({ endpoint: a.base + path });
    a.json({ choices: [{ message: { content: "你好" } }] }); await a.transcribe();
    assert.equal(a.last().path, path === "/v1" ? "/v1/chat/completions" : full);
  }
});

test("voice errors expose actionable Chinese details without echoing credentials or upstream bodies", async t => {
  const a = await setup(t, { ttsProvider: "volcengine", sttProvider: "volcengine", sttApiKey: separate });
  const sensitive = `https://example.invalid/?token=${key}&secret=${separate}`;
  function expected(code: string, pattern: RegExp) {
    return (error: unknown) => {
      assert.ok(error instanceof CompanyError);
      assert.equal(error.code, code);
      const detail = error.presentation?.userDetail;
      assert.ok(detail && detail === error.message);
      assert.match(detail, pattern);
      for (const value of [key, separate, "example.invalid", "token="]) assert.ok(!detail.includes(value));
      return true;
    };
  }
  for (const [code, check] of [
    [45000000, expected("unauthorized", /火山语音鉴权或资源权限.*45000000.*豆包语音控制台.*同项目.*APP ID 须留空/)],
    [403, expected("unauthorized", /火山语音认证未通过.*403.*纯数字 APP ID/)],
    [123, expected("provider_rejected", /火山语音服务拒绝.*123.*音色 ID、Resource ID/)],
  ] as const) {
    a.json({ code, message: sensitive });
    await assert.rejects(a.voice.speak("试听一句"), check);
    a.replies.push(r => r.writeHead(200, { "x-api-status-code": String(code) }).end(sensitive));
    await assert.rejects(a.transcribe(), check);
  }
  for (const [status, check] of [
    [401, expected("unauthorized", /火山语音认证未通过.*401.*豆包语音控制台.*非火山方舟.*新版单密钥请留空 APP ID/)],
    [429, expected("rate_limited", /云端语音请求受限或额度不足.*HTTP 429.*余额/)],
    [503, expected("provider_rejected", /云端语音服务拒绝.*HTTP 503.*接口地址/)],
  ] as const) {
    a.replies.push(r => r.writeHead(status).end(sensitive));
    await assert.rejects(a.voice.speak("试听一句"), check);
  }
  const generic = expected("unauthorized", /^云端语音认证未通过.*API 密钥、APP ID 及服务开通状态。$/);
  await a.voice.setConfig({ ttsProvider: "minimax", sttProvider: "dashscope" });
  a.json({ base_resp: { status_code: 1004, status_msg: sensitive } });
  await assert.rejects(a.voice.speak("试听一句"), generic);
  for (const code of ["InvalidApiKey", "Unauthorized"]) {
    a.json({ code, message: sensitive });
    await assert.rejects(a.transcribe(), generic);
  }
  a.replies.push(r => r.writeHead(403).end(sensitive));
  await assert.rejects(a.transcribe(), generic);
});

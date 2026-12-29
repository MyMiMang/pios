import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createLocalAsrService } from "../apps/desktop/local-asr.ts";
import { createStream } from "../apps/desktop/stream.ts";
import { createVoiceService } from "../apps/desktop/voice.ts";
import { createVoiceMode } from "../apps/desktop/voice-mode.ts";
import { createLocalAsrInstaller } from "../packages/platform/src/index.ts";
import releases from "../packages/platform/src/local-asr-releases.json" with { type: "json" };
import { environment, until } from "./runtime-support.ts";
import { setup } from "./scenario.ts";

const sense = "sensevoice-small", para = "paraformer-zh";
const wav = Buffer.alloc(64); wav.write("RIFF"); wav.write("WAVE", 8);
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
async function fixture(t: TestContext, variant = "ok") {
  const env = environment(t), dir = env.f.testBase;
  const lib = join(dir, "rt/lib");
  for (const name of ["rt/bin", "rt/lib", "model"]) mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, "rt/bin/sherpa-onnx-offline"), `#!/bin/sh
set -eu
[ -f "$(dirname "$0")/../lib/libonnxruntime.dylib" ]
for last do :; done
[ -f "$last" ] && [ "$(stat -f %Lp "$last")" = 600 ] || exit 2
case "$1" in
--sense-voice-model=*) [ "$5" = --num-threads=4 ] || exit 3; echo '{"text":"<|zh|><|NEUTRAL|><|Speech|><|withitn|> 刘青云 "}' >&2;;
--paraformer=*) [ "$3" = --model-type=paraformer ] || exit 4; echo "$last"; echo 中文结果;;
*) exit 5;;
esac
`);
  writeFileSync(join(lib, "libonnxruntime.1.dylib"), "lib");
  symlinkSync(variant === "link" ? "../../bad" : "libonnxruntime.1.dylib", join(lib, "libonnxruntime.dylib"));
  for (const file of ["tokens.txt", "model.int8.onnx"]) writeFileSync(join(dir, "model", file), file);
  const pack = (name: string) => execFileSync("/usr/bin/tar", ["-cjf", "-", "-C", dir,
    ...(variant === "escape" ? ["-s", ",^rt/bin/,../,"] : []), name], { env: { COPYFILE_DISABLE: "1", PATH: "/usr/bin:/bin" } });
  const rt = pack("rt"), model = pack("model"), requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url!);
    if (variant !== "stall") res.end(req.url === "/rt" ? rt : model);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address(); assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`, asset = { url: `${base}/model`, sha256: digest(model) };
  const fixture = { runtime: { url: `${base}/rt`, sha256: variant === "bad" ? "0".repeat(64) : digest(rt) }, models: { [sense]: asset, [para]: asset } };
  const localAsr = createLocalAsrService(env.writer, env.runtime, { fixture });
  t.after(() => localAsr.close());
  return { ...env, localAsr, requests, installer: createLocalAsrInstaller(env.writer, fixture),
    idle: () => until(() => localAsr.status().state !== "installing"), root: join(env.writer.root, "managed/local-asr") };
}

test("only official pinned sherpa releases and offline loopback fixtures", async t => {
  assert.equal(releases.version, "2.0.4");
  for (const pin of [...Object.values(releases.runtimes), ...Object.values(releases.models)]) {
    assert.match(pin.url, /^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\/(v2\.0\.4|asr-models)\/sherpa-onnx-[\w.-]+\.tar\.bz2$/);
    assert.match(pin.sha256, /^[a-f0-9]{64}$/);
  }
  const { runtime } = environment(t), download = runtime.localAsrDownload()(new AbortController().signal);
  for (const url of ["https://github.com/other/project", "https://example.com/", "http://localhost:80/"])
    await assert.rejects(download(url, async () => assert.fail()), /invalid_release/);
});

test("real CLI, materialized aliases, persisted voice config, local mode and cleanup", async t => {
  const { store, writer, runtime, localAsr, requests, installer, idle, root } = await fixture(t);
  store.initializeCompany(setup);
  const voice = createVoiceService(writer, runtime, { localAsr });
  const initial = await voice.getConfig(), changes: string[] = [];
  localAsr.onChange(() => changes.push(localAsr.status().state));
  assert.equal(localAsr.install(sense).state, "installing");
  assert.throws(() => localAsr.install(para), { code: "busy" });
  await idle(); assert.equal(localAsr.status().error, null);
  assert.equal(changes[0], "installing"); assert.equal(changes.at(-1), "ready");
  assert.equal((await voice.getConfig()).sttMode, initial.sttMode);
  const rt = installer.locateRuntime(true); assert.ok(rt);
  assert.equal(readFileSync(join(rt.libDir, "libonnxruntime.dylib"), "utf8"), "lib");
  assert.ok(readdirSync(root, { recursive: true, withFileTypes: true }).every(f => !f.isSymbolicLink()));
  await voice.setConfig({ enabled: true, sttMode: "local_onnx", localAsrModel: sense });
  const fresh = createVoiceService(writer, runtime, { localAsr });
  const audioBase64 = wav.toString("base64"), mediaType = "audio/wav";
  assert.deepEqual(await fresh.transcribe(audioBase64, mediaType), { text: "刘青云", model: sense });
  const mode = createVoiceMode(store, fresh, { emit: createStream(store.bootId).voiceMode, busy: () => false,
    enqueue() {}, cancel: () => false, abort() {}, checkRoute: () => null });
  t.after(() => mode.close());
  const signal = new AbortController().signal, utteranceId = randomUUID();
  const start = { kind: "voice.mode.start", stt: "local_onnx", send: "direct", segmentId: store.getCompany().segmentId } as const;
  const scope = await mode.command(start, signal); assert.ok(scope && "modeId" in scope);
  const base = { modeId: scope.modeId, generation: scope.generation, utteranceId };
  await mode.command({ ...base, kind: "voice.mode.capture", phase: "recognizing" }, signal);
  for (const purpose of ["command", "stop_only"] as const)
    assert.deepEqual(await mode.command({ ...base, kind: "voice.mode.transcribe", purpose, audioBase64, mediaType }, signal),
      { text: purpose === "command" ? "刘青云" : "" });
  await fresh.setConfig({ sttMode: "openai_compat" });
  await assert.rejects(mode.command({ ...base, kind: "voice.mode.transcribe", purpose: "command", audioBase64, mediaType }, signal), { code: "conflict" });
  await fresh.setConfig({ sttMode: "local_onnx" });
  await mode.command({ ...base, kind: "voice.mode.stop", why: "escape" }, signal);
  localAsr.install(para); await idle();
  assert.equal((await localAsr.transcribeWav(wav, "audio/x-wav", para)).text, "中文结果");
  assert.deepEqual(requests, ["/rt", "/model", "/model"]);
  await assert.rejects(localAsr.transcribeWav(Buffer.alloc(44), mediaType, para), { code: "bad_request" });
  writeFileSync(installer.locateModel(para)!.tokensPath, "tampered");
  await assert.rejects(localAsr.transcribeWav(wav, mediaType, para), { code: "not_installed" });
  assert.ok(!readdirSync(join(writer.root, "tmp")).some(f => f.startsWith("asr-")));
  localAsr.uninstall(sense);
  await assert.rejects(mode.command(start, signal), { code: "not_installed" });
  assert.equal(localAsr.uninstall().state, "not_installed");
});
for (const variant of ["bad", "link", "escape", "stall"]) test(`reject or cancel ${variant} and clean staging`, async t => {
  const { localAsr, idle, root, requests } = await fixture(t, variant);
  localAsr.install(sense);
  if (variant === "stall") { await until(() => requests.length > 0); localAsr.cancel(); }
  await idle();
  assert.equal(localAsr.status().error, variant === "bad" ? "integrity_mismatch" : variant === "stall" ? "cancelled" : "unsafe_archive");
  assert.deepEqual(readdirSync(root), []);
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join, sep, win32 } from "node:path";
import { test, type TestContext } from "node:test";
import { createLocalKwsService } from "../apps/desktop/local-kws.ts";
import { createLocalTtsService } from "../apps/desktop/local-tts.ts";
import { createVoiceService, type SayProcess } from "../apps/desktop/voice.ts";
import { createLocalAsrInstaller } from "../packages/platform/src/index.ts";
import { voiceFingerprint } from "../packages/platform/src/local-asr-install.ts";
import { environment, until } from "./runtime-support.ts";
import { setup } from "./scenario.ts";

const melo = "melo-zh-en", kokoro = "kokoro-zh-v1_1", kws = "kws-zh-en-3m";
const windows = process.platform === "win32";
const files = {
  rt: windows ? ["bin/sherpa-onnx-offline.exe", "bin/sherpa-onnx-offline-tts.exe", "bin/onnxruntime.dll", "lib/sherpa-onnx-c-api.dll"] : ["bin/sherpa-onnx-offline", "bin/sherpa-onnx-offline-tts", "lib/libonnxruntime.dylib", "lib/libsherpa-onnx-c-api.dylib"],
  [melo]: ["model.onnx", "lexicon.txt", "tokens.txt", "number.fst", "phone.fst", "date.fst", "new_heteronym.fst"],
  [kokoro]: ["model.int8.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt", "lexicon-zh.txt", "number-zh.fst", "phone-zh.fst", "date-zh.fst"],
  [kws]: ["encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx", "decoder-epoch-13-avg-2-chunk-16-left-64.onnx",
    "joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx", "tokens.txt"],
};
const wav = Buffer.alloc(364);
wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);

type Variant = "ok" | "sha256" | "escape" | "link" | "stall";
async function fixture(t: TestContext, variant: Variant = "ok") {
  const env = environment(t), { writer, runtime } = env;
  const dir = env.f.testBase, archives = new Map<string, Buffer>();
  for (const [id, names] of Object.entries(files)) {
    const entries = id === "rt" ? names : [...names, "espeak-ng-data/phontab", "espeak-ng-data/voices/!v/Mr serious", "dict/lexicon.txt", "test_wavs/1.wav"];
    for (const name of entries) {
      const path = join(dir, id, name);
      mkdirSync(dirname(path), { recursive: true });
      if (variant === "link" && name === "tokens.txt") symlinkSync("../../outside", path);
      else if (name === "bin/sherpa-onnx-offline-tts") writeFileSync(path, `#!/bin/sh
set -eu
for arg do case "$arg" in --output-filename=*) out=\${arg#*=};; esac; done
[ "$arg" = ' --测试' ] || exit 1
printf '%s' '${wav.toString("base64")}' | /usr/bin/base64 -D > "$out"
`);
      else writeFileSync(path, name);
    }
    const rename = variant === "escape" && id !== "rt" ? ["-s", `,^${id}/tokens.txt$,../tokens.txt,`] : [];
    const binary = windows ? win32.join(process.env.SystemRoot!, "System32", "tar.exe") : "/usr/bin/tar";
    const tar = execFileSync(binary, ["-cjf", "-", "-C", dir, ...rename, id],
      { windowsHide: true, env: { ...process.env, COPYFILE_DISABLE: "1" } });
    archives.set(`/${id}`, tar);
  }
  const requests: string[] = [], speeches: string[] = [];
  const server = createServer((req, res) => {
    const path = req.url ?? "";
    requests.push(path);
    if (path === "/v1/audio/speech" && req.method === "POST") {
      let body = "";
      req.setEncoding("utf8").on("data", (part: string) => { body += part; });
      req.on("end", () => {
        speeches.push(body);
        res.writeHead(200, { "Content-Type": "audio/wav" }); res.end(wav);
      });
      return;
    }
    const tar = archives.get(path);
    if (!tar) { res.writeHead(404); res.end(); return; }
    if (variant === "stall" && path !== "/rt") return;
    res.end(variant === "sha256" && path !== "/rt" ? Buffer.concat([tar, Buffer.from("tampered")]) : tar);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject); server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address(); assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;
  function asset(id: keyof typeof files) {
    const path = `/${id}`;
    return { url: base + path, sha256: createHash("sha256").update(archives.get(path)!).digest("hex") };
  }
  const asrInstaller = createLocalAsrInstaller(writer, { runtime: asset("rt"), models: {} });
  const executions: string[][] = [], outputs: string[] = [];
  const ttsFixture = { models: { [melo]: asset(melo), [kokoro]: asset(kokoro) } };
  const localTts = createLocalTtsService(writer, runtime, asrInstaller, {
    fixture: ttsFixture,
    async execBinary(path, args, options) {
      assert.equal(options.shell, false); assert.equal(options.timeout, 25_000);
      assert.equal(basename(path), windows ? "sherpa-onnx-offline-tts.exe" : "sherpa-onnx-offline-tts");
      assert.ok(existsSync(path));
      const flag = "--output-filename=";
      const out = args.find(arg => arg.startsWith(flag))?.slice(flag.length);
      assert.ok(out && out.startsWith(writer.root + sep));
      executions.push([...args]); outputs.push(out);
      if (args.at(-1) === "等待取消") return new Promise<never>((_, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      });
      writeFileSync(out, wav);
    },
  });
  t.after(() => localTts.close());
  const localKws = createLocalKwsService(writer, runtime, asrInstaller, { fixture: { models: { [kws]: asset(kws) } } });
  t.after(() => localKws.close());
  const managed = () => readdirSync(join(writer.root, "managed"), { recursive: true, withFileTypes: true });
  return { ...env, asrInstaller, ttsFixture, localTts, localKws, executions, outputs, requests, speeches, managed, endpoint: `${base}/v1` };
}

type Service = { status(): { state: string; error: string | null } };
async function idle(service: Service) {
  await until(() => service.status().state !== "installing", windows ? 300_000 : 10_000);
  return service.status();
}
async function ready(service: Service) {
  const status = await idle(service);
  assert.equal(status.error, null); assert.equal(status.state, "ready");
}

test("Melo, Kokoro and KWS share the runtime, install only top-level model assets and uninstall independently", async t => {
  const { localTts, localKws, asrInstaller, managed, requests } = await fixture(t);
  const changes: string[] = [];
  localTts.onChange(() => changes.push(localTts.status().state));
  assert.equal(asrInstaller.locateRuntime(true), null);
  assert.equal(localTts.install(melo).state, "installing");
  assert.throws(() => localTts.install(kokoro), { code: "busy" });
  await ready(localTts);
  assert.equal(changes[0], "installing"); assert.equal(changes.at(-1), "ready");
  const rt = asrInstaller.locateRuntime(true); assert.ok(rt);
  assert.ok(existsSync(rt.cApiLibPath!));
  assert.ok(existsSync(rt.ttsBinPath!));
  localTts.install(kokoro); await ready(localTts);
  localKws.install(); await ready(localKws);
  assert.deepEqual(requests, ["/rt", `/${melo}`, `/${kokoro}`, `/${kws}`]);
  const tree = managed();
  assert.ok(!tree.some(f => f.isSymbolicLink() || f.name === "espeak-ng-data" || f.name === "dict" || f.name === "phontab"));
  for (const id of [melo, kokoro, kws] as const) {
    const first = tree.find(f => f.name === files[id][0]); assert.ok(first);
    for (const name of files[id]) assert.ok(existsSync(join(first.parentPath, name)), `${id}: ${name}`);
  }
  assert.equal(localTts.uninstall(melo).state, "ready");
  assert.equal(localTts.uninstall().state, "not_installed");
  assert.equal(localKws.status().state, "ready");
  assert.equal(localKws.uninstall().state, "not_installed");
});

test("KWS bootstraps a missing runtime; TTS restores it after ASR removal", async t => {
  const { asrInstaller, localTts, localKws, requests } = await fixture(t);
  localKws.install(); await ready(localKws);
  assert.ok(asrInstaller.locateRuntime(true));
  asrInstaller.uninstall(); assert.equal(asrInstaller.locateRuntime(true), null);
  localTts.install(melo); await ready(localTts);
  assert.ok(asrInstaller.locateRuntime(true));
  assert.deepEqual(requests, ["/rt", `/${kws}`, "/rt", `/${melo}`]);
});

for (const variant of ["sha256", "escape", "link", "stall"] as const) {
  test(`TTS and KWS reject ${variant} without leaving models or staging directories`, async t => {
    const { localTts, localKws, managed, requests } = await fixture(t, variant);
    const expected = variant === "sha256" ? "integrity_mismatch" : variant === "stall" ? "cancelled" : "unsafe_archive";
    for (const id of [melo, kokoro, kws] as const) {
      const service = id === kws ? localKws : localTts;
      if (id === kws) localKws.install(); else localTts.install(id);
      if (variant === "stall") { await until(() => requests.includes(`/${id}`), windows ? 300_000 : 4500); service.cancel(); }
      const status = await idle(service);
      assert.ok(requests.includes(`/${id}`));
      assert.equal(status.error, expected);
      assert.notEqual(status.state, "ready");
      assert.ok(!managed().some(f => f.isSymbolicLink() || f.name.startsWith(".staging-") || f.name === "tokens.txt"));
    }
  });
}

test("Kokoro maps zf_078 to sid 45, inverts speed and keeps flag-like text positional", async t => {
  const { localTts, executions, outputs } = await fixture(t);
  localTts.install(kokoro); await ready(localTts);
  const speed = 1.2, text = "--sid=1 你好";
  const result = await localTts.synthesizeWav(text, { model: kokoro, speaker: "zf_078", speed });
  assert.deepEqual(result, wav);
  assert.equal(executions.length, 1);
  const args = executions[0]!;
  assert.ok(args.includes("--sid=45"));
  assert.ok(args.includes(`--kokoro-length-scale=${(1 / speed).toFixed(3)}`));
  assert.equal(args.at(-1), ` ${text}`);
  assert.ok(outputs.every(path => !existsSync(path)));
});

const defaults = {
  localTtsModel: melo, localTtsSpeaker: "zf_078", localTtsSpeed: 1, ttsPresetId: null,
  wakeWordEnabled: false, wakeWordPhrase: "nihao_paisi", hotkeyEnabled: true,
} as const;

test("voice.config.set persists voice V3 settings across service instances", async t => {
  const { writer, runtime, store, localTts, localKws } = await fixture(t);
  store.initializeCompany(setup);
  const open = () => createVoiceService(writer, runtime, { localTts, localKws });
  const voice = open();
  assert.partialDeepStrictEqual(await voice.getConfig(), defaults);
  for (const ttsPresetId of ["a".repeat(65), "bad/id", ""])
    await assert.rejects(voice.setConfig({ ttsPresetId }), { code: "bad_request" });
  const patch = {
    localTtsModel: kokoro, localTtsSpeaker: "zm_009", localTtsSpeed: 1.2, ttsPresetId: "local-kokoro",
    wakeWordEnabled: true, wakeWordPhrase: "hai_paisi", hotkeyEnabled: false,
  } as const;
  assert.partialDeepStrictEqual(await voice.setConfig(patch), patch);
  assert.partialDeepStrictEqual(await open().getConfig(), patch);
  await voice.setConfig(defaults);
  assert.partialDeepStrictEqual(await open().getConfig(), defaults);
});

test("voice.speak routes system and cloud speech separately and restricts provider voice IDs to the cloud", async t => {
  const { writer, runtime, store, localTts, localKws, endpoint, speeches, executions } = await fixture(t);
  store.initializeCompany(setup);
  const calls: string[][] = [];
  const voice = createVoiceService(writer, runtime, {
    localTts, localKws, platform: "darwin",
    loadVoices: async () => [{ name: "Tingting", locale: "zh_CN" }],
    spawnSay(args): SayProcess {
      calls.push([...args]);
      return { exitCode: null, signalCode: null, kill: () => true, onError() {},
        onClose(fn) { queueMicrotask(() => fn(0, null)); } };
    },
  });
  const ttsModel = "FunAudioLLM/CosyVoice2-0.5B", ttsVoice = "FunAudioLLM/CosyVoice2-0.5B:alex";
  await voice.setConfig({ enabled: true, ttsMode: "macos_say", ttsVoice: "Tingting" });
  await assert.rejects(voice.setConfig({ ttsVoice }), { code: "bad_request" });
  assert.deepEqual(await voice.speak("系统播报"), { mode: "macos_say", ok: true });
  assert.deepEqual(calls, [["-v", "Tingting", "--", "系统播报"]]);
  await voice.setConfig({ ttsMode: "openai_compat", endpoint, ttsModel, ttsVoice });
  assert.equal((await voice.getConfig()).ttsVoice, ttsVoice);
  assert.deepEqual(await voice.speak("云端播报"), {
    mode: "openai_compat", ok: true, mediaType: "audio/wav", audioBase64: wav.toString("base64"),
  });
  assert.equal(speeches.length, 1);
  assert.partialDeepStrictEqual(JSON.parse(speeches[0]!), { model: ttsModel, voice: ttsVoice, input: "云端播报" });
  await assert.rejects(voice.setConfig({ ttsMode: "macos_say", ttsVoice }), { code: "bad_request" });
  await voice.setConfig({ ttsMode: "local_onnx", localTtsSpeed: 0.8 });
  await assert.rejects(voice.speak("本地播报"), { code: "not_installed" });
  localTts.install(melo); await ready(localTts);
  assert.deepEqual(await voice.speak("本地播报"), {
    mode: "local_onnx", ok: true, mediaType: "audio/wav", audioBase64: wav.toString("base64"),
  });
  assert.ok(executions[0]?.includes("--vits-length-scale=1.250"));
  assert.equal(speeches.length, 1); assert.equal(calls.length, 1); assert.equal(executions.length, 1);
});

test("parallel TTS/KWS installs share one upgrade and voice.stop cancels synthesis without leaving WAVs", async t => {
  const { localTts, localKws, requests, writer, runtime, outputs, store } = await fixture(t);
  store.initializeCompany(setup);
  localTts.install(melo); localKws.install();
  await Promise.all([ready(localTts), ready(localKws)]);
  assert.equal(requests.filter(path => path === "/rt").length, 1);
  const voice = createVoiceService(writer, runtime, { localTts, localKws });
  await voice.setConfig({ enabled: true, ttsMode: "local_onnx" });
  const cancelled = assert.rejects(voice.speak("等待取消"), { code: "cancelled" });
  await until(() => outputs.length > 0);
  assert.equal(voice.stop().stopped, true);
  await cancelled;
  await until(() => outputs.every(path => !existsSync(path)));
  writeFileSync(join(writer.root, "managed/local-tts/models", melo, "model.onnx"), "corrupt");
  await assert.rejects(voice.speak("拒绝篡改的模型"), { code: "not_installed" });
  assert.equal(outputs.length, 1);
});

test("real execFile invocation uses the staged executable and cleans the WAV", { skip: process.platform !== "darwin" }, async t => {
  const { writer, runtime, localTts, asrInstaller, ttsFixture } = await fixture(t);
  localTts.install(melo); await ready(localTts);
  const cli = createLocalTtsService(writer, runtime, asrInstaller, { fixture: ttsFixture });
  t.after(() => cli.close());
  assert.deepEqual(await cli.synthesizeWav("--测试", { model: melo, speaker: "zf_001", speed: 1 }), wav);
  assert.ok(!readdirSync(join(writer.root, "tmp")).some(name => name.startsWith("tts-")));
});

test("ASR repair upgrades a verified CLI-only runtime once for the native C API", async t => {
  const { writer, runtime, asrInstaller, requests } = await fixture(t);
  const signal = new AbortController().signal, download = runtime.localAsrDownload()(signal);
  await asrInstaller.ensureRuntime("binPath", download, signal, () => {});
  const rt = asrInstaller.locateRuntime(true)!;
  const root = dirname(rt.libDir), pointer = join(dirname(root), "current.json");
  unlinkSync(rt.cApiLibPath!);
  unlinkSync(rt.ttsBinPath!);
  const tree = voiceFingerprint(writer, root, true, process.platform);
  writeFileSync(pointer, JSON.stringify({ ...JSON.parse(readFileSync(pointer, "utf8")), tree }));
  const old = asrInstaller.locateRuntime(true);
  assert.ok(old?.binPath && old.cApiLibPath === null);
  await asrInstaller.ensureRuntime("cApiLibPath", download, signal, () => {});
  assert.ok(asrInstaller.locateRuntime(true)?.cApiLibPath);
  await asrInstaller.ensureRuntime("cApiLibPath", download, signal, () => {});
  assert.deepEqual(requests, ["/rt", "/rt"]);
});

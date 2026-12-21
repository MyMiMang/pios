import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { HindsightConfig, InstallProgress } from "@pios/contracts";
import { resourceRequest } from "@pios/runtime";
import { daemon, reapStaleDaemons } from "../packages/platform/src/hindsight-daemon.ts";
import { hindsightHttp } from "../packages/platform/src/hindsight-http.ts";
import { hindsightInstaller, type HindsightFixture } from "../packages/platform/src/hindsight-install.ts";
import { hindsightStore } from "../packages/platform/src/hindsight-store.ts";
import { acquireWriter } from "../packages/platform/src/writer.ts";
import { archive, quote } from "./runtime-cli-fixtures.ts";
import { obj, server, until } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { hash, zip } from "./tools-driver-support.ts";

const rank = "ms-marco-MultiBERT-L-12";
const baseConfig: HindsightConfig = {
  enabled: true, mode: "local", mirror: "official", proxyId: null,
  embeddingModel: "intfloat/multilingual-e5-small", reranker: rank,
  llmModel: null, remoteUrl: null, hasRemoteKey: false,
};

const gone = (pid: number) => {
  try { process.kill(pid, 0); return false; }
  catch (err) { return (err as NodeJS.ErrnoException).code === "ESRCH"; }
};

const trace = (root: string) => existsSync(join(root, "trace"))
  ? readFileSync(join(root, "trace"), "utf8").trim().split("\n").filter(Boolean).map(line => obj(JSON.parse(line)))
  : [];

const mockUvScript = `import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [file, ...args] = process.argv.slice(2);
const e = process.env, project = process.cwd(), root = dirname(project);
const disk = name => join(root, name);
const log = row => appendFileSync(disk("trace"), JSON.stringify(row) + "\\n", { mode: 0o600 });
const flag = name => existsSync(disk(name));
const write = (p, v) => writeFileSync(p, v, { mode: 0o700 });

if (args[0] === "sync") {
  if (flag("slow-progress")) {
    const ext = readFileSync(disk("external-big"), "utf8").trim();
    mkdirSync(join(root, "python"), { recursive: true, mode: 0o700 });
    mkdirSync(join(project, ".venv", "bin"), { recursive: true, mode: 0o700 });
    symlinkSync(ext, join(project, ".venv", "external-link"));
    writeFileSync(join(root, "python", "py.bin"), Buffer.alloc(24 * 1024, 1), { mode: 0o600 });
    await delay(750);
    writeFileSync(join(project, ".venv", "pkg.bin"), Buffer.alloc(36 * 1024, 2), { mode: 0o600 });
    write(join(project, ".venv", "bin", "hindsight-embed"), "fixture");
    await delay(100);
  } else {
    mkdirSync(join(project, ".venv", "bin"), { recursive: true, mode: 0o700 });
    write(join(project, ".venv", "bin", "hindsight-embed"), "fixture");
  }
} else if (args.includes("python")) {
  const dest = join(e.PIOS_ONNX, "onnx");
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  if (flag("slow-progress")) {
    const ext = readFileSync(disk("external-big"), "utf8").trim();
    mkdirSync(join(root, "models", "hf"), { recursive: true, mode: 0o700 });
    symlinkSync(ext, join(root, "models", "hf", "external-link"));
    symlinkSync(ext, join(e.PIOS_ARCHIVE, "linked.zip"));
    const partial = join(e.PIOS_ARCHIVE, e.PIOS_RERANKER + ".zip.incomplete");
    writeFileSync(partial, Buffer.alloc(40 * 1024, 3), { mode: 0o600 });
    await delay(750);
    rmSync(partial, { force: true });
    writeFileSync(join(dest, "model.onnx"), Buffer.alloc(80 * 1024, 4), { mode: 0o600 });
    writeFileSync(join(e.PIOS_ARCHIVE, e.PIOS_RERANKER + ".zip"), readFileSync(disk("rank.zip")), { mode: 0o600 });
    writeFileSync(join(root, "models", "hf", "blob.bin"), Buffer.alloc(20 * 1024, 5), { mode: 0o600 });
    await delay(100);
  } else {
    write(join(dest, "model.onnx"), "model");
    if (e.PIOS_RERANKER !== "off") write(join(e.PIOS_ARCHIVE, e.PIOS_RERANKER + ".zip"), readFileSync(disk("rank.zip")));
  }
} else if (args.includes("create")) {
  assert.equal(e.HINDSIGHT_API_WORKER_SHUTDOWN_DRAIN_SECONDS, "2");
  assert(args.includes("HINDSIGHT_API_WORKER_SHUTDOWN_DRAIN_SECONDS=2"));
  assert.equal(e.HINDSIGHT_API_LLM_TRACE_ENABLED, "false");
  assert.equal(e.HINDSIGHT_API_LLM_TRACE_DELETE_WITH_DOCUMENT, "true");
  const port = Number(args[args.indexOf("--port") + 1]);
  write(disk("port"), String(port));
  write(disk("bridge"), e.HINDSIGHT_API_LLM_BASE_URL);
  log({ created: true, port, drain: e.HINDSIGHT_API_WORKER_SHUTDOWN_DRAIN_SECONDS });
} else if (args.at(-1) === "start") {
  const child = spawn(process.execPath, [process.argv[1], file, "serve"], { stdio: "ignore" });
  child.unref();
} else if (args.at(-1) === "stop") {
  const port = Number(readFileSync(disk("port"), "utf8"));
  const bridge = readFileSync(disk("bridge"), "utf8");
  const key = e.HINDSIGHT_API_TENANT_API_KEY;
  const countFile = disk("stop-count");
  const attempt = existsSync(countFile) ? Number(readFileSync(countFile, "utf8")) + 1 : 1;
  write(countFile, String(attempt));
  let bridgeDown = false;
  try {
    await fetch(bridge + "/chat/completions", { method: "POST", signal: AbortSignal.timeout(400) });
  } catch {
    bridgeDown = true;
  }
  log({ stopAttempt: attempt, bridgeDown, at: Date.now() });
  const failCount = flag("stop-fail-count") ? Number(readFileSync(disk("stop-fail-count"), "utf8")) : 0;
  if (attempt <= failCount) process.exit(1);
  try {
    await fetch("http://127.0.0.1:" + port + "/shutdown", {
      headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(1000),
    });
  } catch { /* Already stopped. */ }
  log({ stopped: port, onAttempt: attempt });
} else if (args[0] === "serve") {
  const port = Number(readFileSync(disk("port"), "utf8"));
  const bridge = e.HINDSIGHT_API_LLM_BASE_URL;
  const key = e.HINDSIGHT_API_TENANT_API_KEY;
  const token = e.HINDSIGHT_API_LLM_API_KEY;
  log({ serving: process.pid });
  const service = createServer((req, res) => {
    if (req.headers.authorization !== "Bearer " + key) { res.writeHead(401).end(); return; }
    if (req.url === "/shutdown") { res.end("ok"); service.close(() => process.exit(0)); return; }
    if (req.url === "/health") { res.end('{"status":"healthy"}'); return; }
    if (req.url === "/v1/version") {
      res.end(JSON.stringify({ api_version: "1.3.0", features: { llm_trace: false } })); return;
    }
    if (req.url === "/v1/default/banks") { res.end('{"banks":[]}'); return; }
    if (req.url === "/hold-bridge") {
      void fetch(bridge + "/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "memory", messages: [{ role: "user", content: "sync item" }] }),
      }).then(r => log({ bridgeStatus: r.status })).catch(() => log({ bridgeCut: true }));
      res.end('{"started":true}'); return;
    }
    res.end("{}");
  });
  service.listen(port, "127.0.0.1");
  setTimeout(() => process.exit(4), 15000).unref();
}
`;

async function setup(t: TestContext) {
  const prevOffline = process.env.PIOS_OFFLINE;
  process.env.PIOS_OFFLINE = "1";
  t.after(() => {
    if (prevOffline === undefined) delete process.env.PIOS_OFFLINE;
    else process.env.PIOS_OFFLINE = prevOffline;
  });
  const f = fixture(t);
  const writer = acquireWriter(f);
  t.after(() => writer.close());
  const store = hindsightStore(writer);
  mkdirSync(store.root, { recursive: true, mode: 0o700 });
  const scriptFile = join(f.testBase, "mock-uv.mjs");
  writeFileSync(scriptFile, mockUvScript, { mode: 0o600 });
  const wrapper = "#!/bin/sh\nexec " + [process.execPath, scriptFile].map(quote).join(" ") + ' "$0" "$@"\n';
  const entry = "uv-test/uv";
  const tar = archive({ name: entry, content: wrapper });
  const whl = zip({ name: "uv-0.13.7.data/scripts/uv", contents: wrapper });
  const { url } = await server(t, (_body, res) => { res.end(tar); });
  const injected: HindsightFixture = {
    origin: url,
    release: { url: url + "/git", sha256: hash(tar), entry, wheel: "uv-0.13.7.whl", wheelSha256: hash(whl) },
  };
  const rankZip = zip({ name: rank + "/model.onnx", contents: "onnx-reranker-bytes" });
  writeFileSync(join(store.root, "rank.zip"), rankZip, { mode: 0o600 });
  const http = hindsightHttp(resourceRequest, null, injected.origin);
  const installer = hindsightInstaller(store, injected);
  return { f, store, http, installer, rankZip };
}

test("安装进度按目录真实增量单调上报、忽略符号链接，并在解压前上报 extracting", async t => {
  const { f, store, http, installer, rankZip } = await setup(t);
  const externalBig = join(f.testBase, "outside-big.bin");
  writeFileSync(externalBig, Buffer.alloc(2 * 1024 * 1024, 9), { mode: 0o600 });
  writeFileSync(join(store.root, "external-big"), externalBig, { mode: 0o600 });
  writeFileSync(join(store.root, "slow-progress"), "1", { mode: 0o600 });

  const events: { detail: string; progress: InstallProgress }[] = [];
  await installer.install(baseConfig, http, null, new AbortController().signal, (detail, progress) => {
    events.push({ detail, progress });
  });

  assert.equal(installer.ready(baseConfig).installed, true);
  assert(!readdirSync(store.root).some(name => name.startsWith(".install-")));

  const envEvents = events.filter(e => e.detail === "正在安装隔离 Python 环境");
  const envBytes = envEvents.map(e => e.progress.downloadedBytes);
  assert(envBytes.length >= 3, "expected polled uv sync progress, got " + JSON.stringify(envBytes));
  for (let i = 1; i < envBytes.length; i++) assert(envBytes[i]! >= envBytes[i - 1]!);
  assert(envBytes.some(b => b === 24 * 1024), "expected intermediate python bytes: " + JSON.stringify(envBytes));
  const envFinal = envBytes.at(-1)!;
  assert.equal(envFinal, 24 * 1024 + 36 * 1024 + 7);
  assert(envFinal < 512 * 1024, "symlinked 2MB file must be ignored");

  const modelEvents = events.filter(e => e.detail === "正在下载本地向量模型和重排器");
  const modelBytes = modelEvents.map(e => e.progress.downloadedBytes);
  assert(modelBytes.length >= 3, "expected polled model progress, got " + JSON.stringify(modelBytes));
  for (let i = 1; i < modelBytes.length; i++) assert(modelBytes[i]! >= modelBytes[i - 1]!);
  assert(modelBytes.some(b => b === 40 * 1024), "expected intermediate .incomplete bytes: " + JSON.stringify(modelBytes));
  const modelFinal = modelBytes.at(-1)!;
  assert.equal(modelFinal, 80 * 1024 + 20 * 1024 + rankZip.length);
  assert(modelFinal < 512 * 1024, "symlinked 2MB file must be ignored");

  const extractIdx = events.findIndex(e => e.detail === "正在解压本地重排器");
  const lastModelIdx = events.findLastIndex(e => e.detail === "正在下载本地向量模型和重排器");
  const readyIdx = events.findIndex(e => e.progress.phase === "ready");
  assert(extractIdx > lastModelIdx && extractIdx < readyIdx, "extracting must appear between download and ready");
  assert.deepEqual(events[extractIdx]!.progress, { phase: "extracting", downloadedBytes: modelFinal, totalBytes: null });
});

test("停机先中断记忆模型桥接再调 daemon stop，配置 drain=2 并在前两次 unavailable 后重试成功", async t => {
  const { store, http, installer } = await setup(t);
  await installer.install(baseConfig, http, null, new AbortController().signal, () => {});
  writeFileSync(join(store.root, "stop-fail-count"), "2", { mode: 0o600 });

  const order: string[] = [];
  let markStarted!: () => void;
  const completeStarted = new Promise<void>(resolve => { markStarted = resolve; });
  const complete = (_system: string, _prompt: string, signal: AbortSignal) => new Promise<string>((_resolve, reject) => {
    order.push("complete_started");
    markStarted();
    signal.addEventListener("abort", () => {
      order.push("bridge_aborted");
      reject(Error("aborted"));
    }, { once: true });
  });

  const d = daemon(store, installer, baseConfig, http, null, complete);
  const api = await d.start(new AbortController().signal);
  const serverPid = Number(trace(store.root).find(row => row.serving)?.serving);
  assert(serverPid > 0 && !gone(serverPid));
  t.after(() => { try { process.kill(serverPid, "SIGKILL"); } catch { /* Already exited. */ } });

  const port = Number(readFileSync(join(store.root, "port"), "utf8"));
  const { tenantKey } = await store.credentials(null);
  const trigger = await fetch("http://127.0.0.1:" + port + "/hold-bridge", {
    headers: { Authorization: "Bearer " + tenantKey },
  });
  assert.equal(trigger.status, 200);
  await completeStarted;

  const t0 = performance.now();
  await d.close();
  const elapsed = performance.now() - t0;
  assert(elapsed >= 1800, "expected 2 retry delays (~2s), got " + elapsed + "ms");

  const rows = trace(store.root);
  assert(rows.some(r => r.created === true && r.drain === "2"));
  const stops = rows.filter(r => typeof r.stopAttempt === "number");
  assert.deepEqual(stops.map(r => r.stopAttempt), [1, 2, 3]);
  assert(stops.every(r => r.bridgeDown === true), "bridge must be closed before first daemon stop");
  assert.deepEqual(order, ["complete_started", "bridge_aborted"]);
  assert(rows.some(r => r.stopped === port && r.onAttempt === 3));
  await until(() => gone(serverPid));
  assert(api);
});

test("daemon stop 连续三次 unavailable 仍向上抛错，且先关桥接并由 stopGroup 清理残留进程", async t => {
  const { store, http, installer } = await setup(t);
  await installer.install(baseConfig, http, null, new AbortController().signal, () => {});
  writeFileSync(join(store.root, "stop-fail-count"), "5", { mode: 0o600 });

  const d = daemon(store, installer, baseConfig, http, null, async () => "ok");
  await d.start(new AbortController().signal);
  const serverPid = Number(trace(store.root).find(row => row.serving)?.serving);
  assert(serverPid > 0 && !gone(serverPid));
  t.after(() => { try { process.kill(serverPid, "SIGKILL"); } catch { /* Already exited. */ } });

  await assert.rejects(() => d.close(), { message: "unavailable" });
  const rows = trace(store.root);
  const stops = rows.filter(r => typeof r.stopAttempt === "number");
  assert.deepEqual(stops.map(r => r.stopAttempt), [1, 2, 3]);
  assert(stops.every(r => r.bridgeDown === true));
  assert(gone(serverPid), "stopGroup in finally must clean up residual child process");
});

test("reapStaleDaemons 精准清理本实例脱离进程组的 hindsight-api 孤儿且绝不误伤其他隔离目录", async t => {
  if (process.platform === "win32") return;
  const fA = fixture(t), fB = fixture(t);
  const wA = acquireWriter(fA), wB = acquireWriter(fB);
  t.after(() => { wA.close(); wB.close(); });
  const storeA = hindsightStore(wA), storeB = hindsightStore(wB);

  const makeBin = (root: string) => {
    const dir = join(root, "project", ".venv", "bin");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const bin = join(dir, "hindsight-api");
    writeFileSync(bin, "setInterval(() => {}, 1000);\n", { mode: 0o700 });
    chmodSync(bin, 0o700);
    return bin;
  };
  const binA = makeBin(storeA.root);
  const binB = makeBin(storeB.root);

  const procA = spawn(process.execPath, [binA, "--idle-timeout", "0", "--port", "59911"], {
    detached: true, stdio: "ignore",
  });
  const procB = spawn(process.execPath, [binB, "--idle-timeout", "0", "--port", "59912"], {
    detached: true, stdio: "ignore",
  });
  let exitedA = false;
  procA.once("exit", () => { exitedA = true; });
  t.after(() => {
    for (const p of [procA, procB]) {
      try { if (p.pid) process.kill(p.pid, "SIGKILL"); } catch { /* already exited */ }
    }
  });
  assert(procA.pid && procB.pid);
  await until(() => !gone(procA.pid!) && !gone(procB.pid!));

  const reaped = await reapStaleDaemons(storeA);
  assert(reaped.includes(procA.pid), "expected storeA detached orphan to be reaped");
  assert(!reaped.includes(procB.pid), "must never match or touch another instance's hindsight-api");
  await until(() => exitedA && gone(procA.pid!));
  assert.equal(gone(procB.pid), false, "storeB process must stay untouched");
});

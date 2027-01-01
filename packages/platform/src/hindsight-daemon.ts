import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { execFile, spawnSync, type ChildProcess } from "node:child_process";
import { join, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PRODUCT_MANIFEST as product, validPort, type HindsightConfig } from "../../contracts/src/index.ts";
import { stopGroup } from "./process-group.ts";
import { valid, windowsSystemRoot, type HindsightStore } from "./hindsight-store.ts";
import { windowsSystemEnv } from "./ownership.ts";
import { modelPath, privateEnv, runArgs, runUv } from "./hindsight-process.ts";
import type { Installer } from "./hindsight-install.ts";
import type { HindsightHttp } from "./hindsight-http.ts";
import { assertWriter } from "./writer.ts";

function matchesExactBinary(commandLine: string, binPath: string): boolean {
  let from = 0;
  while (from <= commandLine.length - binPath.length) {
    const idx = commandLine.indexOf(binPath, from);
    if (idx < 0) return false;
    const before = idx === 0 ? " " : commandLine[idx - 1]!;
    const afterIdx = idx + binPath.length;
    const after = afterIdx === commandLine.length ? " " : commandLine[afterIdx]!;
    if (/\s/.test(before) && /\s/.test(after)) return true;
    from = idx + 1;
  }
  return false;
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException).code !== "ESRCH"; }
}

// Pure .NET BCL enumeration without WMI or PowerShell module discovery.
export const WINDOWS_PROCESS_LIST_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
foreach ($p in [Diagnostics.Process]::GetProcesses()) {
  try {
    $f = $p.MainModule.FileName
    if ($f) { [Console]::Out.WriteLine([string]$p.Id + [char]9 + $f) }
  } catch {} finally { $p.Dispose() }
}`;

export function matchesWindowsDaemonPath(exePath: string, roots: readonly string[]): boolean {
  if (!exePath || !/^[a-z]:\\/i.test(exePath)) return false;
  const exe = win32.normalize(exePath).toLowerCase();
  for (const raw of roots) {
    if (!raw || !/^[a-z]:\\/i.test(raw)) continue;
    const base = win32.normalize(raw).replace(/\\+$/, "").toLowerCase();
    if (exe === base + "\\project\\.venv\\scripts\\hindsight-api.exe") return true;
    if (exe.startsWith(base + "\\home\\.pg0\\") && exe.endsWith(".exe")) return true;
    if (exe.startsWith(base + "\\python\\") && (exe.endsWith("\\python.exe") || exe.endsWith("\\pythonw.exe"))) return true;
  }
  return false;
}

export function parseWindowsDaemonPids(stdout: string, roots: readonly string[], selfPid: number = process.pid): number[] {
  const pids: number[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const tab = raw.indexOf("\t");
    if (tab <= 0) continue;
    const pid = Number(raw.slice(0, tab).trim());
    const exe = raw.slice(tab + 1).trim();
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === selfPid) continue;
    if (matchesWindowsDaemonPath(exe, roots) && !pids.includes(pid)) pids.push(pid);
  }
  return pids;
}

/** Reap detached hindsight-api orphans belonging strictly to this exclusive writer's venv path. */
export async function reapStaleDaemons(store: HindsightStore): Promise<number[]> {
  assertWriter(store.writer);
  if (process.platform === "win32") {
    const roots = new Set<string>([store.root]);
    try { roots.add(realpathSync.native(store.root)); } catch { /* root may not exist yet */ }
    const sysRoot = windowsSystemRoot();
    const ps = win32.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const out = await new Promise<string>((resolve) => {
      execFile(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None", "-EncodedCommand",
        Buffer.from(WINDOWS_PROCESS_LIST_SCRIPT, "utf16le").toString("base64")], {
        encoding: "utf8", timeout: 8000, maxBuffer: 4 * 1024 * 1024, shell: false, windowsHide: true,
        env: windowsSystemEnv(sysRoot),
      }, (err, stdout) => resolve(err ? "" : stdout));
    });
    const pids = parseWindowsDaemonPids(out, [...roots]);
    const taskkill = win32.join(sysRoot, "System32", "taskkill.exe");
    for (const pid of pids) {
      spawnSync(taskkill, ["/pid", String(pid), "/T", "/F"], {
        shell: false, stdio: "ignore", windowsHide: true, env: { SystemRoot: sysRoot, WINDIR: sysRoot }, timeout: 5000,
      });
    }
    return pids;
  }
  const candidates = new Set<string>([join(store.root, "project", ".venv", "bin", "hindsight-api")]);
  try {
    candidates.add(join(realpathSync.native(store.root), "project", ".venv", "bin", "hindsight-api"));
  } catch { /* root may not exist yet */ }
  const psBin = existsSync("/bin/ps") ? "/bin/ps" : "/usr/bin/ps";
  const out = await new Promise<string>((resolve) => {
    execFile(psBin, ["-ax", "-o", "pid=,stat=,command="], {
      encoding: "utf8", timeout: 5000, maxBuffer: 4 * 1024 * 1024, shell: false,
    }, (err, stdout) => resolve(err ? "" : stdout));
  });
  if (!out) return [];
  const pids: number[] = [];
  for (const raw of out.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]), stat = m[2]!, cmd = m[3]!;
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || stat.startsWith("Z")) continue;
    for (const bin of candidates) {
      if (matchesExactBinary(cmd, bin)) { pids.push(pid); break; }
    }
  }
  if (!pids.length) return [];
  for (const pid of pids) {
    try { process.kill(pid, "SIGTERM"); } catch { /* already exited */ }
  }
  const deadline = performance.now() + 1500;
  while (performance.now() < deadline && pids.some(pidAlive)) await delay(40);
  const stubborn = pids.filter(pidAlive);
  for (const pid of stubborn) {
    try { process.kill(pid, "SIGKILL"); } catch { /* already exited */ }
  }
  if (stubborn.length) {
    const killDeadline = performance.now() + 500;
    while (performance.now() < killDeadline && stubborn.some(pidAlive)) await delay(25);
  }
  return pids;
}

type Complete = (system: string, prompt: string, signal: AbortSignal) => Promise<string>;
async function listen(server: ReturnType<typeof createServer>) {
  for (let n = 0; n < 16; n++) {
    server.listen({ host: product.host, port: 0, exclusive: true });
    await once(server, "listening");
    const addr = server.address();
    if (addr && typeof addr === "object" && validPort(addr.port)) return addr.port;
    await new Promise<void>(done => server.close(() => done()));
  }
  throw Error("forbidden_port");
}
async function freePort() {
  const socket = createServer();
  const port = await listen(socket);
  await new Promise<void>(done => socket.close(() => done()));
  return port;
}
function reply(res: ServerResponse, status: number, body: object) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", Connection: "close" });
  res.end(JSON.stringify(body));
}
export async function memoryBridge(complete: Complete) {
  const token = randomBytes(32).toString("hex"), expected = Buffer.from("Bearer " + token);
  const stop = new AbortController(), pending = new Set<Promise<void>>();
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const auth = Buffer.from(req.headers.authorization ?? "");
    if (req.method !== "POST" || req.url !== "/v1/chat/completions" || req.headers.host !== product.host + ":" + port ||
        req.socket.remoteAddress !== product.host || req.headers.origin || req.headersDistinct.authorization?.length !== 1 ||
        auth.length !== expected.length || !timingSafeEqual(auth, expected)) return reply(res, 401, { error: "unauthorized" });
    if (pending.size >= 4) return reply(res, 429, { error: "busy" });
    const disconnect = new AbortController();
    res.once("close", () => disconnect.abort());
    const signal = AbortSignal.any([stop.signal, disconnect.signal, AbortSignal.timeout(120000)]);
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of req) {
      if (!Buffer.isBuffer(part) || (size += part.length) > 524288) return reply(res, 413, { error: "too_large" });
      parts.push(part);
    }
    const input: unknown = JSON.parse(Buffer.concat(parts).toString());
    valid(input && typeof input === "object" && "messages" in input && Array.isArray(input.messages) &&
      input.messages.length > 0 && input.messages.length <= 64 && !("tools" in input) &&
      (!("stream" in input) || input.stream === false) && (!("model" in input) || input.model === "memory"));
    const system: string[] = [], messages: string[] = [];
    for (const msg of input.messages as unknown[]) {
      valid(msg && typeof msg === "object" && "role" in msg && "content" in msg && typeof msg.content === "string" &&
        ["system","developer","user","assistant"].includes(String(msg.role)));
      if (msg.role === "system" || msg.role === "developer") system.push(msg.content);
      else messages.push(msg.role === "user" ? msg.content : "assistant: " + msg.content);
    }
    if ("response_format" in input && input.response_format) system.push("只返回合法 JSON，遵循以下格式：" +
      JSON.stringify(input.response_format));
    try {
      const content = await complete(system.join("\n") || "提取记忆，只返回请求的结果。", messages.join("\n"), signal);
      reply(res, 200, { id: "chatcmpl-" + randomBytes(12).toString("hex"), created: Math.floor(Date.now()/1000),
        object: "chat.completion", model: "memory", choices: [{ index: 0, message: { role: "assistant", content },
          finish_reason: "stop" }] });
    } catch { reply(res, 503, { error: { message: "记忆模型未配置或暂不可用", type: "model_unavailable" } }); }
  }
  const server = createServer({ requestTimeout: 15000, headersTimeout: 5000, maxHeaderSize: 8192 }, (req,res) => {
    const job = handle(req,res).catch(() => reply(res, 400, { error: "invalid_request" }));
    pending.add(job);
    void job.finally(() => pending.delete(job));
  });
  server.maxConnections = 12;
  const port = await listen(server);
  return { token, base: "http://" + product.host + ":" + port + "/v1", async close() {
    stop.abort();
    const closed = new Promise<void>(done => server.close(() => done()));
    server.closeAllConnections();
    await Promise.allSettled([closed, ...pending]);
  } };
}

export function startupPolicy(platform = process.platform) {
  return platform === "win32" ? { totalMs: 210_000, controlMs: 180_000, env: { HINDSIGHT_EMBED_DAEMON_STARTUP_TIMEOUT: "180" } }
    : { totalMs: 120_000, controlMs: 90_000, env: {} };
}

export function daemon(store: HindsightStore, installer: Installer, config: HindsightConfig, http: HindsightHttp,
  proxy: string | null, complete: Complete) {
  let bridge: Awaited<ReturnType<typeof memoryBridge>> | undefined;
  let leader: ChildProcess | undefined;
  let terminate: (() => Promise<void>) | undefined;
  const life = new AbortController();
  async function start(parent: AbortSignal, automatic = false) {
    const policy = startupPolicy();
    const signal = AbortSignal.any([life.signal, parent, AbortSignal.timeout(policy.totalMs)]);
    if (config.mode === "remote") {
      valid(config.remoteUrl, "bad_request");
      const key = config.hasRemoteKey ? (await store.credentials(config.remoteUrl, undefined, signal)).remoteKey : "";
      valid(!config.hasRemoteKey || key, "unauthorized");
      const api = http.service(config.remoteUrl, key, false, life.signal);
      await api.handshake(signal);
      return api;
    }
    const runner = installer.binary();
    valid(runner && installer.ready(config).installed, "not_installed");
    const { tenantKey } = await store.credentials(null, undefined, signal);
    bridge = await memoryBridge(complete);
    signal.throwIfAborted();
    const port = await freePort();
    const api = http.service("http://" + product.host + ":" + port, tenantKey, true, life.signal);
    const env = privateEnv(store, config, proxy);
    const onnxDir = modelPath(store, config);
    const bgeM3 = config.embeddingModel === "BAAI/bge-m3";
    const settings = {
      HINDSIGHT_API_HOST: product.host, HINDSIGHT_EMBED_DAEMON_IDLE_TIMEOUT: "0",
      HINDSIGHT_API_WORKER_SHUTDOWN_DRAIN_SECONDS: "2",
      HINDSIGHT_API_TENANT_EXTENSION: "hindsight_api.extensions.builtin.tenant:ApiKeyTenantExtension",
      HINDSIGHT_API_MCP_ENABLED: "false", HINDSIGHT_API_LLM_PROVIDER: "openai",
      HINDSIGHT_API_ENABLE_OBSERVATIONS: "true", HINDSIGHT_API_ENABLE_AUTO_CONSOLIDATION: "true",
      // 1.3.0 otherwise persists prompts and responses, even after a document is revoked.
      HINDSIGHT_API_LLM_TRACE_ENABLED: "false", HINDSIGHT_API_LLM_TRACE_DELETE_WITH_DOCUMENT: "true",
      HINDSIGHT_API_LLM_BASE_URL: bridge.base, HINDSIGHT_API_LLM_MODEL: "memory",
      HINDSIGHT_API_LLM_OPENAI_COMPATIBLE_JSON_MODE: "true", HINDSIGHT_API_LLM_STRICT_SCHEMA: "false",
      HINDSIGHT_API_SKIP_LLM_VERIFICATION: "true",
      HINDSIGHT_API_EMBEDDINGS_PROVIDER: "onnx",
      HINDSIGHT_API_EMBEDDINGS_ONNX_MODEL_ID: config.embeddingModel,
      HINDSIGHT_API_EMBEDDINGS_ONNX_MODEL_PATH: join(onnxDir, "onnx", "model.onnx"),
      HINDSIGHT_API_EMBEDDINGS_ONNX_TOKENIZER_NAME_OR_PATH: onnxDir,
      ...(bgeM3 ? {
        HINDSIGHT_API_EMBEDDINGS_ONNX_POOLING: "cls",
        HINDSIGHT_API_EMBEDDINGS_ONNX_QUERY_PREFIX: "",
        HINDSIGHT_API_EMBEDDINGS_ONNX_PASSAGE_PREFIX: "",
      } : {}),
      HINDSIGHT_API_RERANKER_PROVIDER: config.reranker === "off" ? "rrf" : "flashrank",
      HINDSIGHT_API_RERANKER_FLASHRANK_MODEL: config.reranker,
      HINDSIGHT_API_RERANKER_FLASHRANK_CACHE_DIR: env.PIOS_RANK!, FLASHRANK_CACHE_DIR: env.PIOS_RANK!,
    };
    // Persist only non-secret profile settings. Both capabilities are inherited through the isolated environment.
    Object.assign(env, settings, policy.env, { HINDSIGHT_API_TENANT_API_KEY: tenantKey, HINDSIGHT_API_LLM_API_KEY: bridge.token,
      HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", UV_OFFLINE: "1" });
    if (!automatic) try { await reapStaleDaemons(store); } catch { /* best effort orphan cleanup */ }
    signal.throwIfAborted();
    const args = (...args: string[]) => runArgs(installer.project, "hindsight-embed", ...args);
    await runUv(store, runner, env, args("profile","create","pios","--merge","--port",String(port),
      ...Object.entries(settings).flatMap(([k,v]) => ["--env", k + "=" + v])), signal, 30000);
    signal.throwIfAborted();
    const control = (action: string) => args("daemon","--profile","pios",action);
    terminate = async () => {
      for (let attempt = 0;; attempt++) {
        valid(installer.binary() === runner);
        try {
          await runUv(store, runner, env, control("stop"), AbortSignal.timeout(15000), 15000);
          return;
        } catch (error) {
          if (attempt >= 2 || !(error instanceof Error) || error.message !== "unavailable") throw error;
          await delay(1000);
        }
      }
    };
    await runUv(store, runner, env, control("start"), signal, policy.controlMs, child => { leader = child; });
    for (;;) {
      signal.throwIfAborted();
      try { await api.handshake(signal); return api; }
      catch (error) {
        if (error instanceof Error && ["identity_mismatch", "unauthorized", "hindsight_privacy_unverified"].includes(error.message)) throw error;
        await delay(250, undefined, { signal });
      }
    }
  }
  async function close(automatic = false) {
    life.abort();
    try {
      try { await bridge?.close(); }
      finally { await terminate?.(); }
    } finally {
      try { if (leader) await stopGroup(leader, false); }
      finally {
        if (!automatic && config.mode === "local") {
          try { await reapStaleDaemons(store); } catch { /* best effort orphan cleanup */ }
        }
      }
    }
  }
  return { start, close };
}

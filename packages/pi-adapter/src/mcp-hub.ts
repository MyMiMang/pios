import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import type { LoadedMcpConfig, McpServerConfig, McpServerEntry } from "@earendil-works/pi-coding-agent";
import {
  PRODUCT_MANIFEST as product, type PiMcpExposure, type PiMcpServerInput, type PiMcpServerView,
  type PiMcpTestInput, type PiMcpTestResult,
} from "../../contracts/src/index.ts";
import { verifyChain, type Writer } from "../../platform/src/index.ts";
import { RuntimeError } from "../../runtime/src/index.ts";

const ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_SERVERS = 32;
const TEST_TIMEOUT_MS = 15_000;

type StoredServer = {
  id: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  exposure: PiMcpExposure;
  enabled: boolean;
  description?: string;
};

export interface PiMcpHub {
  readonly configPath: string;
  readonly logPath: string;
  list(): readonly PiMcpServerView[];
  put(input: PiMcpServerInput): PiMcpServerView;
  remove(id: string): Readonly<{ id: string; removed: true }>;
  test(input: PiMcpTestInput, signal?: AbortSignal): Promise<PiMcpTestResult>;
  loadPiMcpConfig(): LoadedMcpConfig;
}

function validateId(id: unknown): string {
  if (typeof id !== "string" || !ID_RE.test(id)) throw new RuntimeError("invalid_mcp_id", "bad_request");
  return id;
}

function validateRecord(raw: unknown, allowEmpty = true): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RuntimeError("invalid_mcp_config", "bad_request");
  const out: Record<string, string> = {};
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 32) throw new RuntimeError("invalid_mcp_config", "bad_request");
  for (const [k, v] of entries) {
    if (!ENV_KEY_RE.test(k) || typeof v !== "string" || v.length > 4096 || v.includes("\0")) {
      throw new RuntimeError("invalid_mcp_config", "bad_request");
    }
    out[k] = v;
  }
  return allowEmpty || Object.keys(out).length ? out : undefined;
}

function validateHeaders(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RuntimeError("invalid_mcp_config", "bad_request");
  const out: Record<string, string> = {};
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 16) throw new RuntimeError("invalid_mcp_config", "bad_request");
  for (const [k, v] of entries) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(k) || typeof v !== "string" || v.length > 4096 || /[\r\n\0]/.test(v)) {
      throw new RuntimeError("invalid_mcp_config", "bad_request");
    }
    out[k] = v;
  }
  return out;
}

function normalizeServer(input: PiMcpServerInput): StoredServer {
  if (!input || typeof input !== "object") throw new RuntimeError("invalid_mcp_config", "bad_request");
  const id = validateId(input.id);
  const transport = input.transport;
  if (transport !== "stdio" && transport !== "http") throw new RuntimeError("invalid_mcp_config", "bad_request");
  const exposure: PiMcpExposure = input.exposure === "deferred" ? "deferred" : "direct";
  if (input.exposure !== undefined && input.exposure !== "direct" && input.exposure !== "deferred") {
    throw new RuntimeError("invalid_mcp_config", "bad_request");
  }
  const enabled = input.enabled !== false;
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 240) : undefined;

  if (transport === "stdio") {
    if (typeof input.command !== "string" || !input.command.trim() || input.command.length > 512 || /[\r\n\0]/.test(input.command)) {
      throw new RuntimeError("invalid_mcp_command", "bad_request");
    }
    const args: string[] = [];
    if (input.args !== undefined) {
      if (!Array.isArray(input.args) || input.args.length > 64) throw new RuntimeError("invalid_mcp_args", "bad_request");
      for (const a of input.args) {
        if (typeof a !== "string" || a.length > 2048 || a.includes("\0")) throw new RuntimeError("invalid_mcp_args", "bad_request");
        args.push(a);
      }
    }
    const env = validateRecord(input.env);
    return {
      id, transport: "stdio", command: input.command.trim(), args,
      ...(env ? { env } : {}), exposure, enabled, ...(description ? { description } : {}),
    };
  }

  if (typeof input.url !== "string" || !input.url.trim() || input.url.length > 2048) {
    throw new RuntimeError("invalid_mcp_url", "bad_request");
  }
  let parsed: URL;
  try { parsed = new URL(input.url.trim()); } catch { throw new RuntimeError("invalid_mcp_url", "bad_request"); }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password) {
    throw new RuntimeError("invalid_mcp_url", "bad_request");
  }
  if (process.env[product.envPrefix + "OFFLINE"] === "1" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new RuntimeError("offline_only", "denied");
  }
  const headers = validateHeaders(input.headers);
  return {
    id, transport: "http", url: parsed.toString(),
    ...(headers ? { headers } : {}), exposure, enabled, ...(description ? { description } : {}),
  };
}

function toView(s: StoredServer): PiMcpServerView {
  return Object.freeze({
    id: s.id,
    transport: s.transport,
    ...(s.command !== undefined ? { command: s.command } : {}),
    ...(s.args !== undefined ? { args: Object.freeze([...s.args]) } : {}),
    ...(s.env ? { envKeys: Object.freeze(Object.keys(s.env).sort()) } : {}),
    ...(s.url !== undefined ? { url: s.url } : {}),
    ...(s.headers ? { headerKeys: Object.freeze(Object.keys(s.headers).sort()) } : {}),
    exposure: s.exposure,
    enabled: s.enabled,
    ...(s.description ? { description: s.description } : {}),
  });
}

function mcpStdioEnv(writerRoot: string, extra?: Record<string, string>): Record<string, string> {
  const mcpTmp = join(writerRoot, "pi-tmp");
  const mcpHome = join(mcpTmp, "mcp-home");
  mkdirSync(mcpHome, { recursive: true, mode: 0o700 });
  const sep = process.platform === "win32" ? ";" : ":";
  const defaults = process.platform === "win32"
    ? [dirname(process.execPath)]
    : [
      dirname(process.execPath),
      "/opt/homebrew/opt/node@24/bin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ];
  const path = [...new Set([...defaults, ...(process.env.PATH ?? "").split(sep)].filter(Boolean))].join(sep);
  return {
    PATH: path,
    HOME: mcpHome,
    USERPROFILE: mcpHome,
    TMPDIR: mcpTmp,
    TMP: mcpTmp,
    TEMP: mcpTmp,
    LANG: process.env.LANG ?? "en_US.UTF-8",
    ...(extra ?? {}),
  };
}

function toPiConfig(s: StoredServer, writerRoot: string): McpServerConfig {
  if (s.transport === "stdio") {
    return {
      command: s.command!,
      ...(s.args?.length ? { args: [...s.args] } : {}),
      env: s.enabled ? mcpStdioEnv(writerRoot, s.env) : { ...(s.env ?? {}) },
      enabled: s.enabled,
      exposure: s.exposure,
      ...(s.description ? { description: s.description } : {}),
    };
  }
  return {
    url: s.url!,
    ...(s.headers ? { headers: { ...s.headers } } : {}),
    enabled: s.enabled,
    exposure: s.exposure,
    ...(s.description ? { description: s.description } : {}),
  };
}

async function probeStdioServer(server: StoredServer, writerRoot: string, signal?: AbortSignal): Promise<PiMcpTestResult> {
  const started = performance.now();
  const child = spawn(server.command!, server.args ?? [], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: mcpStdioEnv(writerRoot, server.env),
  });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let nextId = 1;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    rl.close();
    for (const entry of pending.values()) entry.reject(new RuntimeError("mcp_probe_closed", "unavailable"));
    pending.clear();
    try { child.kill("SIGTERM"); } catch { /* ignore */ }
    setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } }, 300).unref();
  };

  rl.on("line", line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed) as { id?: number; result?: unknown; error?: { message?: string } };
      if (typeof msg.id === "number" && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) entry.reject(new RuntimeError("mcp_probe_failed", "unavailable"));
        else entry.resolve(msg.result);
      }
    } catch { /* ignore non-JSON log lines */ }
  });
  child.once("error", () => cleanup());
  child.once("exit", () => cleanup());

  const timeoutSignal = AbortSignal.timeout(TEST_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const onAbort = () => cleanup();
  combined.addEventListener("abort", onAbort, { once: true });

  const rpc = (method: string, params?: unknown) => new Promise<unknown>((resolve, reject) => {
    if (closed || combined.aborted) { reject(new RuntimeError("mcp_probe_aborted", "unavailable")); return; }
    const id = nextId++;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }) + "\n");
  });

  try {
    await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "pios", version: product.buildId },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const listRes = await rpc("tools/list", {}) as { tools?: Array<{ name?: unknown; description?: unknown }> } | undefined;
    const rawTools = Array.isArray(listRes?.tools) ? listRes.tools : [];
    const tools = rawTools
      .filter((t): t is { name: string; description?: string } => Boolean(t && typeof t.name === "string"))
      .slice(0, 128)
      .map(t => Object.freeze({ name: t.name, description: typeof t.description === "string" ? t.description.slice(0, 240) : "" }));
    return Object.freeze({ ok: true, latencyMs: Math.max(1, Math.round(performance.now() - started)), tools: Object.freeze(tools) });
  } catch (error) {
    if (error instanceof RuntimeError) throw error;
    throw new RuntimeError("mcp_probe_failed", "unavailable");
  } finally {
    combined.removeEventListener("abort", onAbort);
    cleanup();
  }
}

async function probeHttpServer(server: StoredServer, signal?: AbortSignal): Promise<PiMcpTestResult> {
  const started = performance.now();
  const timeoutSignal = AbortSignal.timeout(TEST_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(server.headers ?? {}),
  };
  const initRes = await fetch(server.url!, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "pios", version: product.buildId } },
    }),
    signal: combined,
    redirect: "error",
  });
  if (!initRes.ok) throw new RuntimeError("mcp_probe_failed", "unavailable");
  const sessionId = initRes.headers.get("mcp-session-id");
  const nextHeaders = sessionId ? { ...headers, "Mcp-Session-Id": sessionId } : headers;
  await fetch(server.url!, {
    method: "POST", headers: nextHeaders,
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    signal: combined, redirect: "error",
  }).catch(() => {});
  const listRes = await fetch(server.url!, {
    method: "POST", headers: nextHeaders,
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    signal: combined, redirect: "error",
  });
  if (!listRes.ok) throw new RuntimeError("mcp_probe_failed", "unavailable");
  const raw = await listRes.text();
  const payload = raw.startsWith("data:") ? raw.split(/\r?\n/).find(l => l.startsWith("data:"))?.slice(5).trim() ?? "{}" : raw;
  const parsed = JSON.parse(payload) as { result?: { tools?: Array<{ name?: unknown; description?: unknown }> } };
  const rawTools = Array.isArray(parsed.result?.tools) ? parsed.result.tools : [];
  const tools = rawTools
    .filter((t): t is { name: string; description?: string } => Boolean(t && typeof t.name === "string"))
    .slice(0, 128)
    .map(t => Object.freeze({ name: t.name, description: typeof t.description === "string" ? t.description.slice(0, 240) : "" }));
  return Object.freeze({ ok: true, latencyMs: Math.max(1, Math.round(performance.now() - started)), tools: Object.freeze(tools) });
}

export function createPiMcpHub(writer: Pick<Writer, "root">): PiMcpHub {
  const configPath = join(writer.root, "pi-mcp.json");
  const logPath = join(writer.root, "logs", "pi-mcp.log");

  function loadAll(): StoredServer[] {
    if (!existsSync(configPath)) return [];
    verifyChain(configPath);
    const st = lstatSync(configPath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 1_048_576) {
      throw new RuntimeError("invalid_mcp_config", "integrity_error");
    }
    const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { servers?: unknown }).servers)) return [];
    const list: StoredServer[] = [];
    for (const row of (parsed as { servers: unknown[] }).servers) {
      try { list.push(normalizeServer(row as PiMcpServerInput)); } catch { /* skip corrupt entry */ }
    }
    return list;
  }

  function saveAll(servers: readonly StoredServer[]) {
    verifyChain(writer.root);
    const tmp = join(writer.root, `.pi-mcp-${randomBytes(6).toString("hex")}.tmp`);
    verifyChain(tmp);
    writeFileSync(tmp, JSON.stringify({ servers }, null, 2), { mode: 0o600 });
    try {
      renameSync(tmp, configPath);
    } catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  function list(): readonly PiMcpServerView[] {
    return Object.freeze(loadAll().sort((a, b) => a.id.localeCompare(b.id)).map(toView));
  }

  function put(input: PiMcpServerInput): PiMcpServerView {
    const normalized = normalizeServer(input);
    const current = loadAll();
    const idx = current.findIndex(s => s.id === normalized.id);
    if (idx >= 0) {
      // Preserve existing env/headers secrets if caller omitted them while editing other fields.
      const prev = current[idx]!;
      current[idx] = {
        ...normalized,
        ...(normalized.transport === "stdio" && !normalized.env && prev.env ? { env: prev.env } : {}),
        ...(normalized.transport === "http" && !normalized.headers && prev.headers ? { headers: prev.headers } : {}),
      };
    } else {
      if (current.length >= MAX_SERVERS) throw new RuntimeError("mcp_limit_reached", "conflict");
      current.push(normalized);
    }
    saveAll(current);
    return toView(current[idx >= 0 ? idx : current.length - 1]!);
  }

  function remove(id: string): Readonly<{ id: string; removed: true }> {
    const valid = validateId(id);
    const current = loadAll();
    const next = current.filter(s => s.id !== valid);
    if (next.length === current.length) throw new RuntimeError("mcp_not_found", "not_found");
    saveAll(next);
    return Object.freeze({ id: valid, removed: true });
  }

  async function test(input: PiMcpTestInput, signal?: AbortSignal): Promise<PiMcpTestResult> {
    if (!input || typeof input !== "object") throw new RuntimeError("invalid_mcp_config", "bad_request");
    const hasExplicitId = typeof input.id === "string" && input.id.trim().length > 0;
    const normalized = normalizeServer({ ...input, id: hasExplicitId ? input.id!.trim() : "probe-temp" });
    let target = normalized;
    if (hasExplicitId) {
      const prev = loadAll().find(s => s.id === normalized.id);
      if (prev && prev.transport === normalized.transport) {
        if (normalized.transport === "stdio" && prev.command === normalized.command && input.env === undefined && prev.env) {
          target = { ...normalized, env: prev.env };
        } else if (normalized.transport === "http" && prev.url === normalized.url && input.headers === undefined && prev.headers) {
          target = { ...normalized, headers: prev.headers };
        }
      }
    }
    return target.transport === "stdio" ? probeStdioServer(target, writer.root, signal) : probeHttpServer(target, signal);
  }

  function loadPiMcpConfig(): LoadedMcpConfig {
    const all = loadAll();
    if (all.some(s => s.enabled)) {
      mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    }
    const servers: McpServerEntry[] = all.map(s => ({
      name: s.id,
      config: toPiConfig(s, writer.root),
      source: configPath,
      scope: "global",
    }));
    return { servers, autoEnableCodemode: false, errors: [] };
  }

  return Object.freeze({ configPath, logPath, list, put, remove, test, loadPiMcpConfig });
}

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
const MAX_REPLY_BYTES = 256 * 1024;
const TOOL_NAME_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const INITIALIZE = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "pios", version: product.buildId } };
type ToolRpc = (method: "tools/list" | "tools/call", params: Record<string, unknown>) => Promise<unknown>;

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
  listTools(serverId: string, signal?: AbortSignal): Promise<PiMcpTestResult["tools"]>;
  callTool(serverId: string, toolName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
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

const rpcError = () => new RuntimeError("mcp_probe_failed", "unavailable");
const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

async function withStdioServer<T>(server: StoredServer, writerRoot: string, signal: AbortSignal, action: (rpc: ToolRpc) => Promise<T>) {
  signal.throwIfAborted();
  const child = spawn(server.command!, server.args ?? [], {
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true, env: mcpStdioEnv(writerRoot, server.env),
  });
  let bytes = 0;
  child.stdout.on("data", (chunk: Buffer) => { if ((bytes += chunk.length) > MAX_REPLY_BYTES) cleanup(); });
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let nextId = 1, closed = false;
  function cleanup() {
    if (closed) return;
    closed = true;
    rl.close();
    for (const entry of pending.values()) entry.reject(new RuntimeError("mcp_probe_closed", "unavailable"));
    pending.clear();
    child.stdout.destroy();
    child.stdin.destroy();
    if (child.kill("SIGTERM")) setTimeout(() => { child.kill("SIGKILL"); }, 300).unref();
  }
  rl.on("line", line => {
    if (closed) return;
    try {
      const msg = object(JSON.parse(line));
      if (typeof msg?.id !== "number") return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.error || !Object.hasOwn(msg, "result")) entry.reject(rpcError());
      else entry.resolve(msg.result);
    } catch { /* ignore unrelated log lines */ }
  });
  child.once("error", cleanup);
  child.once("exit", cleanup);
  child.stdin.on("error", cleanup);
  child.stdout.on("error", cleanup);
  signal.addEventListener("abort", cleanup, { once: true });

  const rpc = (method: string, params: unknown) => new Promise<unknown>((resolve, reject) => {
    if (closed || signal.aborted) { reject(rpcError()); return; }
    const id = nextId++;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  try {
    await rpc("initialize", INITIALIZE);
    signal.throwIfAborted();
    if (closed) throw rpcError();
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    return await action(rpc);
  } finally {
    signal.removeEventListener("abort", cleanup);
    cleanup();
  }
}

async function httpResult(res: Response, id: number): Promise<unknown> {
  if (!res.ok || !res.body) { await res.body?.cancel(); throw rpcError(); }
  const reader = res.body.getReader(), decoder = new TextDecoder();
  const sse = res.headers.get("Content-Type")?.includes("text/event-stream") ?? false;
  let raw = "", bytes = 0;
  function result(text: string) {
    const envelope = object(JSON.parse(text));
    if (envelope?.id !== id) return undefined;
    if (envelope.error || !Object.hasOwn(envelope, "result")) throw rpcError();
    return envelope;
  }
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if ((bytes += chunk.value.byteLength) > MAX_REPLY_BYTES) throw rpcError();
      raw += decoder.decode(chunk.value, { stream: true });
      if (!sse) continue;
      for (let boundary: RegExpExecArray | null; (boundary = /\r?\n\r?\n/.exec(raw));) {
        const data = raw.slice(0, boundary.index).split(/\r?\n/).filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).trimStart()).join("\n");
        raw = raw.slice(boundary.index + boundary[0].length);
        if (data) {
          const reply = result(data);
          if (reply) return reply.result;
        }
      }
    }
    raw += decoder.decode();
    const reply = result(sse || raw.startsWith("data:") ? raw.split(/\r?\n/).find(l => l.startsWith("data:"))?.slice(5) || "{}" : raw);
    if (!reply) throw rpcError();
    return reply.result;
  } finally { void reader.cancel().catch(() => {}); }
}

async function withHttpServer<T>(server: StoredServer, signal: AbortSignal, action: (rpc: ToolRpc) => Promise<T>) {
  const url = server.url!;
  const headers = new Headers({ ...server.headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" });
  const post = (body: Record<string, unknown>) => fetch(url, {
    method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...body }), signal, redirect: "error",
  });
  let id = 1;
  const res = await post({ id, method: "initialize", params: INITIALIZE });
  const sessionId = res.headers.get("mcp-session-id");
  const init = object(await httpResult(res, id));
  if (sessionId) headers.set("Mcp-Session-Id", sessionId);
  const version = typeof init?.protocolVersion === "string" && /^\d{4}-\d{2}-\d{2}$/.test(init.protocolVersion)
    ? init.protocolVersion : INITIALIZE.protocolVersion;
  headers.set("MCP-Protocol-Version", version);
  try {
    const notice = await post({ method: "notifications/initialized" });
    await notice.body?.cancel();
    if (!notice.ok) throw rpcError();
    return await action(async (method, params) => {
      const next = ++id;
      return httpResult(await post({ id: next, method, params }), next);
    });
  } finally {
    if (sessionId) void fetch(url, { method: "DELETE", headers, signal: AbortSignal.timeout(500), redirect: "error" })
      .then(response => response.body?.cancel()).catch(() => {});
  }
}

async function withServer<T>(server: StoredServer, writerRoot: string, signal: AbortSignal | undefined, action: (rpc: ToolRpc) => Promise<T>) {
  const timeout = AbortSignal.timeout(TEST_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    return await (server.transport === "stdio" ? withStdioServer(server, writerRoot, combined, action)
      : withHttpServer(server, combined, action));
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted();
    if (error instanceof RuntimeError) throw error;
    throw rpcError(); // Never return transport diagnostics, URLs, or credentials to the caller.
  }
}

function withoutConfigSecrets(server: StoredServer, value: unknown): unknown {
  const secrets = [...new Set([...Object.values(server.headers ?? {}), ...Object.values(server.env ?? {})]
    .flatMap(text => [text, text.replace(/^(?:Bearer|Basic)\s+/i, "")]).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!secrets.length) return value;
  const scrub = (text: string) => secrets.reduce((clean, secret) => clean.replaceAll(secret, "***"), text);
  function walk(item: unknown, depth: number): unknown {
    if (typeof item === "string") return scrub(item);
    if (depth >= 12) return null;
    if (Array.isArray(item)) return item.map(child => walk(child, depth + 1));
    const row = object(item);
    return row ? Object.fromEntries(Object.entries(row).map(([k, v]) => [scrub(k), walk(v, depth + 1)])) : item;
  }
  return walk(value, 0);
}

async function discoverTools(server: StoredServer, rpc: ToolRpc) {
  const rows = [];
  for (let cursor: string | undefined, page = 0; page < 4; page++) {
    const response = object(await rpc("tools/list", cursor ? { cursor } : {}));
    if (!Array.isArray(response?.tools)) throw rpcError();
    for (const value of response.tools as unknown[]) {
      const tool = object(value);
      if (typeof tool?.name !== "string" || !TOOL_NAME_RE.test(tool.name)) continue;
      const description = withoutConfigSecrets(server, tool.description);
      rows.push({ name: tool.name, description: typeof description === "string" ? description.slice(0, 240) : "",
        openWorld: object(tool.annotations)?.openWorldHint !== false });
      if (rows.length === 128) return rows;
    }
    if (typeof response.nextCursor !== "string" || !response.nextCursor || response.nextCursor === cursor) break;
    cursor = response.nextCursor;
  }
  return rows;
}

async function readTools(server: StoredServer, writerRoot: string, signal?: AbortSignal): Promise<PiMcpTestResult> {
  const started = performance.now();
  const rows = await withServer(server, writerRoot, signal, rpc => discoverTools(server, rpc));
  const tools = rows.map(({ name, description }) => Object.freeze({ name, description }));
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
    return readTools(target, writer.root, signal);
  }

  function enabledServer(id: string) {
    const valid = validateId(id);
    const server = loadAll().find(row => row.id === valid && row.enabled);
    if (!server) throw new RuntimeError("mcp_not_enabled", "denied");
    return server;
  }

  async function listTools(serverId: string, signal?: AbortSignal) {
    return (await readTools(enabledServer(serverId), writer.root, signal)).tools;
  }

  function callTool(serverId: string, toolName: string, args: Record<string, unknown>, signal?: AbortSignal) {
    const server = enabledServer(serverId);
    if (!TOOL_NAME_RE.test(toolName)) throw new RuntimeError("invalid_mcp_tool", "bad_request");
    return withServer(server, writer.root, signal, async rpc => {
      const tool = (await discoverTools(server, rpc)).find(row => row.name === toolName);
      if (!tool) throw new RuntimeError("mcp_tool_not_found", "not_found");
      if (tool.openWorld) throw new RuntimeError("mcp_outbound_denied", "denied");
      if (JSON.stringify(enabledServer(serverId)) !== JSON.stringify(server)) throw new RuntimeError("mcp_config_changed", "denied");
      return withoutConfigSecrets(server, await rpc("tools/call", { name: toolName, arguments: args }));
    });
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

  return Object.freeze({ configPath, logPath, list, put, remove, test, listTools, callTool, loadPiMcpConfig });
}

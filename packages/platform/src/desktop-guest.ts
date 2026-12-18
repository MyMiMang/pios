import { randomUUID } from "node:crypto";
import { request, type IncomingMessage } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { isHex32, PRODUCT_MANIFEST as product, validPort } from "../../contracts/src/index.ts";
import { DesktopError, requireDesktop } from "./desktop-cli.ts";

export const guestTools = ["get_desktop_state", "click", "type_text", "press_key", "scroll"] as const;
export type DesktopGuestTool = typeof guestTools[number];
export type DesktopGuestRecord = Readonly<Record<string, unknown>>;
export type DesktopGuestConfig = Readonly<{ launch: string; driverPort: number; cuaToken: string }>;
export type DesktopGuestClient = Readonly<{
  launch: string;
  readonly closed: boolean;
  ready(signal: AbortSignal): Promise<void>;
  call(name: DesktopGuestTool, args: DesktopGuestRecord, signal: AbortSignal): Promise<DesktopGuestRecord>;
  close(): Promise<void>;
}>;
export type DesktopGuestFixture =
  | DesktopGuestClient
  | ((config: DesktopGuestConfig) => DesktopGuestClient | Readonly<{ driverPort: number; cuaToken?: string }>);

const allowedTools = new Set<string>(guestTools);
const protocols = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const defaultProtocol = "2025-06-18";
const maxBody = 16 * 1024 * 1024;
const requestTimeoutMs = 15_000;

function isRecord(value: unknown): value is DesktopGuestRecord {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
function singleHeader(res: IncomingMessage, name: string): string | undefined {
  const values = res.headersDistinct[name];
  if (!values) return undefined;
  requireDesktop(values.length === 1, "unavailable");
  return values[0];
}
function parseFrame(data: string, id: string): DesktopGuestRecord | null {
  let frame: unknown;
  try { frame = JSON.parse(data); }
  catch { throw new DesktopError("unavailable"); }
  requireDesktop(isRecord(frame) && frame.jsonrpc === "2.0", "unavailable");
  if (frame.id === undefined && typeof frame.method === "string") return null;
  requireDesktop(frame.id === id && isRecord(frame.result) && frame.error === undefined && frame.method === undefined,
    "unavailable");
  return frame.result;
}
function isClient(value: unknown): value is DesktopGuestClient {
  return !!value && typeof value === "object" && "ready" in value && "call" in value && "close" in value && "launch" in value;
}

/** Direct loopback HTTP MCP client for the five fixed guest tools. Keeps cuaToken in memory only. */
export function createDesktopGuestClient(config: DesktopGuestConfig, fixture?: DesktopGuestFixture): DesktopGuestClient {
  requireDesktop(isHex32(config.launch), "identity_mismatch");
  let port = config.driverPort;
  let token = config.cuaToken;
  if (fixture !== undefined) {
    requireDesktop(process.env[product.envPrefix + "OFFLINE"] === "1", "denied");
    const resolved = typeof fixture === "function" ? fixture(config) : fixture;
    if (isClient(resolved)) {
      requireDesktop(resolved.launch === config.launch, "identity_mismatch");
      return resolved;
    }
    port = resolved.driverPort;
    if (resolved.cuaToken !== undefined) token = resolved.cuaToken;
  }
  requireDesktop(validPort(port) && port > 1023, "forbidden_port");
  requireDesktop(isHex32(token), "integrity_mismatch");

  const launch = config.launch;
  let secret = token;
  let sessionId: string | undefined;
  let negotiated = defaultProtocol;
  let initialized = false;
  let initializing: Promise<void> | undefined;
  let closed = false;
  let closing: Promise<void> | undefined;
  const pending = new Set<() => void>();
  const inflight = new Set<Promise<void>>();

  async function receive(res: IncomingMessage, id: string, notify: boolean): Promise<DesktopGuestRecord> {
    const status = res.statusCode ?? 0;
    if (status === 401 || status === 403) throw new DesktopError("denied");
    if (status === 503) throw new DesktopError("transport_failed");
    if (notify && (status === 202 || status === 204)) return {};
    requireDesktop(status === 200, "unavailable");
    const mime = singleHeader(res, "content-type")?.split(";")[0]?.trim().toLowerCase();
    if (notify && !mime) return {};
    requireDesktop(mime === "application/json" || mime === "text/event-stream", "unavailable");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let length = 0;
    let text = "";
    for await (const chunk of res) {
      requireDesktop(!closed, "unavailable");
      requireDesktop(Buffer.isBuffer(chunk) && (length += chunk.length) <= maxBody, "unavailable");
      text += decoder.decode(chunk, { stream: true });
      if (mime !== "text/event-stream") continue;
      const packets = text.split(/\r?\n\r?\n/);
      text = packets.pop() ?? "";
      let terminal: DesktopGuestRecord | null = null;
      for (const packet of packets) {
        const data = packet.split(/\r?\n/).filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).trimStart()).join("\n");
        if (!data) continue;
        requireDesktop(!secret || !data.includes(secret), "unavailable");
        const result = parseFrame(data, id);
        if (result) {
          requireDesktop(!terminal, "unavailable");
          terminal = result;
        }
      }
      if (terminal) return terminal;
    }
    requireDesktop(!closed && res.complete, "transport_failed");
    const full = text + decoder.decode();
    if (notify && !full.trim()) return {};
    requireDesktop(mime === "application/json", "unavailable");
    requireDesktop(!secret || !full.includes(secret), "unavailable");
    const result = parseFrame(full, id);
    requireDesktop(result, "unavailable");
    return result;
  }

  function post(body: string, signal: AbortSignal): Promise<IncomingMessage> {
    requireDesktop(!closed && !!secret, "unavailable");
    if (signal.aborted) return Promise.reject(new DesktopError("cancelled"));
    return new Promise<IncomingMessage>((resolve, reject) => {
      let settled = false;
      const req = request({
        agent: false, hostname: product.host, port, path: "/mcp", method: "POST", maxHeaderSize: 16384,
        headers: {
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer " + secret,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          "MCP-Protocol-Version": negotiated,
          ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
        },
      });
      req.maxHeadersCount = 0;
      const cleanup = () => {
        signal.removeEventListener("abort", onAbort);
        pending.delete(onClose);
      };
      const fail = (code: "cancelled" | "transport_failed" | "unavailable") => {
        if (settled) return;
        settled = true;
        cleanup();
        req.destroy();
        reject(new DesktopError(code));
      };
      const onAbort = () => fail("cancelled");
      const onClose = () => fail("unavailable");
      pending.add(onClose);
      signal.addEventListener("abort", onAbort, { once: true });
      req.once("response", res => {
        if (settled) { res.destroy(); return; }
        settled = true;
        cleanup();
        resolve(res);
      });
      req.once("error", () => fail(closed ? "unavailable" : "transport_failed"));
      req.end(body);
    });
  }

  async function rpc(method: string, params: DesktopGuestRecord, signal: AbortSignal, notify = false) {
    requireDesktop(!closed && !!secret, "unavailable");
    if (signal.aborted) throw new DesktopError("cancelled");
    const id = randomUUID();
    const payload = JSON.stringify({ jsonrpc: "2.0", ...(notify ? {} : { id }), method, params });
    const timer = new AbortController();
    const timeout = setTimeout(() => timer.abort(), requestTimeoutMs);
    const active = AbortSignal.any([signal, timer.signal]);
    const run = (async () => {
      let res: IncomingMessage | undefined;
      const onAbort = () => res?.destroy();
      const onClose = () => res?.destroy();
      try {
        res = await post(payload, active);
        pending.add(onClose);
        active.addEventListener("abort", onAbort, { once: true });
        const tag = singleHeader(res, "mcp-session-id");
        if (tag !== undefined) {
          requireDesktop(/^[\x21-\x7e]{1,160}$/.test(tag) &&
            ((method === "initialize" && res.statusCode === 200) || tag === sessionId), "unavailable");
          sessionId = tag;
        }
        return await receive(res, id, notify);
      } catch (error) {
        if (closed) throw new DesktopError("unavailable");
        if (timer.signal.aborted && !signal.aborted) throw new DesktopError("request_timeout");
        if (signal.aborted) throw new DesktopError("cancelled");
        if (error instanceof DesktopError) throw error;
        throw new DesktopError("transport_failed");
      } finally {
        clearTimeout(timeout);
        active.removeEventListener("abort", onAbort);
        pending.delete(onClose);
        res?.destroy();
      }
    })();
    const tracked = run.then(() => {}, () => {});
    inflight.add(tracked);
    try { return await run; }
    finally { inflight.delete(tracked); }
  }

  async function handshake(signal: AbortSignal) {
    for (;;) {
      requireDesktop(!closed, "unavailable");
      if (signal.aborted) throw new DesktopError("cancelled");
      try {
        const hello = await rpc("initialize", {
          protocolVersion: defaultProtocol, capabilities: {},
          clientInfo: { name: product.productId, version: product.buildId },
        }, signal);
        const version = hello.protocolVersion;
        requireDesktop(typeof version === "string" && protocols.has(version), "integrity_mismatch");
        requireDesktop(isRecord(hello.capabilities) && isRecord(hello.capabilities.tools), "integrity_mismatch");
        negotiated = version;
        await rpc("notifications/initialized", {}, signal, true);
        requireDesktop(!closed, "unavailable");
        initialized = true;
        return;
      } catch (error) {
        if (closed) throw new DesktopError("unavailable");
        if (signal.aborted) throw new DesktopError("cancelled");
        if (!(error instanceof DesktopError) || error.code !== "transport_failed") throw error;
        try { await delay(150, undefined, { signal }); }
        catch { throw new DesktopError("cancelled"); }
      }
    }
  }

  async function ready(signal: AbortSignal) {
    requireDesktop(!closed, "unavailable");
    if (initialized) return;
    if (!initializing) {
      const current = handshake(signal).finally(() => { if (initializing === current) initializing = undefined; });
      initializing = current;
    }
    await initializing;
  }

  async function call(name: DesktopGuestTool, args: DesktopGuestRecord, signal: AbortSignal) {
    requireDesktop(!closed, "unavailable");
    requireDesktop(allowedTools.has(name), "denied");
    requireDesktop(isRecord(args), "bad_request");
    if (!initialized) await ready(signal);
    requireDesktop(!closed, "unavailable");
    const result = await rpc("tools/call", { name, arguments: args }, signal);
    requireDesktop(result.isError === undefined || result.isError === false, "unavailable");
    if (result.structuredContent !== undefined) {
      requireDesktop(isRecord(result.structuredContent), "unavailable");
      return result.structuredContent;
    }
    if (Array.isArray(result.content) && result.content.length > 0 && result.content.every(isRecord)) {
      if (result.content.length === 1 && result.content[0]?.type === "text" && typeof result.content[0].text === "string") {
        try {
          const parsed: unknown = JSON.parse(result.content[0].text);
          if (isRecord(parsed)) return parsed;
        } catch { /* Non-JSON text summary is acceptable for action acknowledgements. */ }
      }
      return {};
    }
    throw new DesktopError("unavailable");
  }

  function close() {
    if (closing) return closing;
    closed = true;
    initialized = false;
    secret = "";
    sessionId = undefined;
    for (const cancel of pending) cancel();
    pending.clear();
    closing = Promise.allSettled([...inflight]).then(() => undefined);
    return closing;
  }

  return Object.freeze({
    launch,
    get closed() { return closed; },
    ready,
    call,
    close,
  });
}

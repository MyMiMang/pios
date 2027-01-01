import { BridgeLease } from "./bridge-lease.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { isParallelReadOnlyCall, PRODUCT_MANIFEST as product, validPort } from "../../contracts/src/index.ts";
import { ensure, object, parse, text, type Obj } from "./guard.ts";
import type { AdapterIO, ToolReply } from "./protocol.ts";

export type McpAccess = Readonly<{ url: string; authorization: string }>;

/** A single shutdown deadline for the transport and its pending work. */
export async function drainTransport(work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([work, new Promise<void>(resolve => { timer = setTimeout(resolve, 2_000).unref(); })]);
  } finally { clearTimeout(timer); }
}
const send = (res: ServerResponse, code: number, data?: Obj, extra?: Record<string, string>) => {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", Connection: "close", ...extra });
  res.end(data ? JSON.stringify(data) : "");
};
const sensitiveErrorRe = /(?:\/(?:Users|home|var|etc|private)\/|[A-Za-z]:\\|Bearer\s|sk-[\w-]{8,}|AIza[\w-]{16,}|ya29\.|eyJ[\w-]+\.|-----BEGIN|password|secret|token=)/i;
function safeToolError(error: unknown) {
  const raw = error instanceof Error ? error.message.replace(/[\r\n\p{Cc}]+/gu, " ").trim() : "";
  if (!raw || sensitiveErrorRe.test(raw)) return "Request denied or expired";
  return raw.slice(0, 240);
}

/** FIFO barriers: later reads can join one another, but cannot pass an enqueued exclusive call. */
export function createToolLane() {
  let writer = Promise.resolve();
  const readers = new Set<Promise<void>>();
  return function enqueueTool<T>(name: string, args: unknown, work: () => Promise<T>): Promise<T> {
    const read = isParallelReadOnlyCall(name, args);
    const gate = read ? writer : Promise.all([writer, ...readers]);
    const next = gate.then(work);
    const settled = next.then(() => {}, () => {});
    if (read) {
      readers.add(settled);
      void settled.then(() => readers.delete(settled));
    } else {
      writer = settled;
      readers.clear();
    }
    return next;
  };
}

/** A short-lived Streamable HTTP MCP endpoint. A fresh capability, port and whitelisted schema for each attempt. */
export async function withBridge(io: AdapterIO & { readonly parallelReadCalls?: true },
  execute: (access: McpAccess | null, activate: () => void, lease: BridgeLease) => Promise<void>) {
  const lease = new BridgeLease(io.tools);
  if (!io.tools.length) {
    try { return await execute(null, () => {}, lease); }
    finally { lease.drain(); }
  }
  const authorization = "Bearer " + randomBytes(32).toString("hex");
  const expected = Buffer.from(authorization);
  const pending = new Set<Promise<void>>();
  let port = 0, open = false, closing = false;
  const enqueueTool = createToolLane();
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const actual = Buffer.from(req.headers.authorization ?? "");
    if (req.url !== "/mcp" || req.socket.remoteAddress !== product.host ||
      req.headers.host !== product.host + ":" + port || req.headers.origin !== undefined ||
      req.headersDistinct.authorization?.length !== 1 || actual.length !== expected.length || !timingSafeEqual(actual, expected))
      return send(res, 403);
    if (req.method === "GET" || req.method === "DELETE") return send(res, 405, undefined, { Allow: "POST" });
    if (req.method !== "POST") return send(res, 403);
    let value = "";
    req.setEncoding("utf8");
    for await (const part of req) {
      value += String(part);
      ensure(value.length <= 1_048_576, "bridge_input_limit");
    }
    if (closing) return;
    io.assertLive();
    const row = parse(value);
    ensure(row.jsonrpc === "2.0");
    const id = row.id;
    if (id == null && typeof row.method === "string" && row.method.length <= 128 &&
      /^notifications\/[a-z0-9_./-]+$/i.test(row.method)) {
      if (row.method === "notifications/initialized") lease.notifyInitialized();
      return send(res, 202);
    }
    ensure(typeof id === "string" || Number.isSafeInteger(id));
    const result = (data: Obj) => send(res, 200, { jsonrpc: "2.0", id, result: data });
    switch (row.method) {
      case "initialize": {
        const requested = object(row.params).protocolVersion;
        lease.negotiate();
        const protocolVersion = requested === "2025-03-26" || requested === "2025-11-25" ? requested : "2025-06-18";
        return result({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: product.productId, version: product.buildId } });
      }
      case "ping": return result({});
      case "tools/list": {
        const tools = structuredClone(io.tools);
        res.once("finish", () => lease.listed(tools));
        return result({ tools });
      }
      case "tools/call": {
        ensure(open && !lease.isInvalidated(), "inactive_bridge");
        const p = object(row.params);
        const toolName = text(p.name);
        const toolArgs = p.arguments ?? {};
        const callId = "mcp:" + typeof id + ":" + String(id);
        // Older hosts did not support overlapping calls; only a read-aware host can open the shared lane.
        const outcome = await enqueueTool(io.parallelReadCalls ? toolName : "", toolArgs, async (): Promise<
          { ok: true; reply: ToolReply } | { ok: false; text: string }> => {
          ensure(open && !lease.isInvalidated(), "inactive_bridge");
          io.assertLive();
          if (typeof io.terminal === "function" && io.terminal()) {
            return { ok: true, reply: { value: { skipped: true, reason: "turn_completed" } } };
          }
          try {
            return { ok: true, reply: await io.tool(callId, toolName, toolArgs) };
          } catch (error) {
            return { ok: false, text: safeToolError(error) };
          }
        });
        if (outcome.ok) return result({ content: [
          { type: "text", text: JSON.stringify(outcome.reply.value) ?? "null" },
          ...(outcome.reply.images ?? []).map(({ mediaType, base64 }) => ({ type: "image", mimeType: mediaType, data: base64 })),
        ] });
        return result({ isError: true, content: [{ type: "text", text: outcome.text }] });
      }
      default: return send(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Unavailable" } });
    }
  }
  for (let tries = 0; tries < 16; tries++) {
    closing = false;
    const server = createServer({ maxHeaderSize: 4096, requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
      const work = handle(req, res).catch(() => { if (!res.headersSent) send(res, 400); });
      pending.add(work);
      void work.finally(() => pending.delete(work));
    });
    server.maxConnections = 8;
    server.setTimeout(310_000, socket => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: product.host, port: 0, exclusive: true }, resolve);
    });
    try {
      const address = server.address();
      ensure(address && typeof address !== "string");
      port = address.port;
      if (!validPort(port)) continue;
      io.assertLive();
      await execute({ url: "http://" + product.host + ":" + port + "/mcp", authorization }, () => {
        if (!closing && !lease.isInvalidated()) { lease.activate(); open = true; }
      }, lease);
      return;
    } finally {
      if (validPort(port)) lease.drain();
      closing = true;
      open = false;
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      server.closeAllConnections();
      try { io.disconnect(); }
      finally { await drainTransport(Promise.allSettled([closed, ...pending])); }
    }
  }
  throw new Error("No permitted port");
}

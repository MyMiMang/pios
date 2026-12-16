import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { pipeline } from "node:stream/promises";
import { connect as secureConnect } from "node:tls";
import type { Socket } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { endpoint } from "./catalog.ts";
import { ensure, parse, RuntimeError, type Obj } from "./guard.ts";

export function checkOffline(url: URL) {
  ensure(process.env[product.envPrefix + "OFFLINE"] !== "1" || url.hostname === product.host,
    "network_disabled", "denied");
}

/** Only the chosen proxy is dialled. A refusal, timeout or malformed CONNECT never restarts without it. */
export function tunnel(proxy: URL, target: URL, signal: AbortSignal) {
  const host = target.hostname + ":" + (target.port || (target.protocol === "https:" ? "443" : "80"));
  return new Promise<Socket>((resolve, reject) => {
    const req = httpRequest(proxy, { method: "CONNECT", path: host, headers: { Host: host }, agent: false, signal });
    req.once("connect", (response, socket, head) => {
      if (signal.aborted || response.statusCode !== 200 || head.length) {
        socket.destroy();
        reject(new RuntimeError("proxy_unavailable", "unavailable"));
      } else resolve(socket as Socket);
    });
    req.once("response", res => { res.destroy(); reject(new RuntimeError("proxy_unavailable", "unavailable")); });
    req.once("error", reject);
    req.end();
  });
}
async function resourceRequest(url: URL, proxy: URL | null, headers: Record<string, string>, data: Buffer | null, signal: AbortSignal) {
  signal.throwIfAborted();
  checkOffline(url);
  if (proxy) checkOffline(proxy);
  const tls = url.protocol === "https:";
  // Keep the legacy absolute-form HTTP POST. New GETs tunnel even to a loopback HTTP fixture.
  const through = !tls && data !== null && proxy;
  const socket = proxy && !through ? await tunnel(proxy, url, signal) : null;
  if (signal.aborted) { socket?.destroy(); signal.throwIfAborted(); }
  const options = {
    method: data === null ? "GET" : "POST", signal,
    headers: { ...headers, Host: url.host, "Accept-Encoding": "identity", Connection: "close",
      ...(data ? { "Content-Type": "application/json", Accept: "text/event-stream, application/json",
        "Content-Length": data.byteLength } : {}) },
    ...(through ? { path: url.href } : {}),
  };
  try {
    return await new Promise<IncomingMessage>((resolve, reject) => {
      if (tls) {
        const agent = new Agent({ keepAlive: false });
        if (socket) agent.createConnection = () => secureConnect({
          socket, servername: url.hostname, rejectUnauthorized: true, ALPNProtocols: ["http/1.1"],
        });
        const req = httpsRequest(url, { ...options, agent, rejectUnauthorized: true }, resolve);
        req.once("error", reject);
        req.end(data ?? undefined);
      } else {
        const agent = new HttpAgent({ keepAlive: false });
        if (socket) agent.createConnection = () => socket;
        const req = httpRequest(through || url, { ...options, agent }, resolve);
        req.once("error", reject);
        req.end(data ?? undefined);
      }
    });
  } catch (error) { socket?.destroy(); throw error; }
}

type ResourceBody = Pick<IncomingMessage, "headers"> & AsyncIterable<unknown>;
type Consumer<T> = (reply: ResourceBody, signal: AbortSignal) => Promise<T>;

async function consumeResource<T>(reply: IncomingMessage, signal: AbortSignal, consume: Consumer<T>, decompress: boolean) {
  const encoding = (reply.headers["content-encoding"] ?? "identity").trim().toLowerCase();
  if (encoding === "identity") return consume(reply, signal);
  ensure(decompress, "provider_rejected", "provider_rejected");
  const decoder = encoding === "gzip" || encoding === "x-gzip" ? createGunzip()
    : encoding === "deflate" ? createInflate() : encoding === "br" ? createBrotliDecompress() : null;
  ensure(decoder, "unsupported_encoding", "provider_rejected");
  try {
    // The consumer counts decoded bytes. Pipeline propagates its early rejection to both
    // the decoder and the socket, even if the peer has not finished writing the response.
    return await pipeline(reply, decoder, (body: AsyncIterable<unknown>) => consume({
      headers: reply.headers, [Symbol.asyncIterator]: () => body[Symbol.asyncIterator](),
    }, signal), { signal });
  } catch (error) {
    if (error instanceof RuntimeError || signal.aborted || !reply.complete) throw error;
    throw new RuntimeError("invalid_compressed_response", "provider_rejected");
  }
}

/** No redirects or ambient proxies. Only catalog requests opt in; pinned releases require exact bytes. */
export async function getResource<T>(url: string, proxy: string | null, headers: Record<string, string>,
  parent: AbortSignal, timeout: number, consume: Consumer<T>, decompress = false) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(timeout)]);
  let reply: IncomingMessage | undefined;
  try {
    reply = await resourceRequest(endpoint(url), proxy ? endpoint(proxy, true) : null, headers, null, signal);
    const status = reply.statusCode;
    if (status === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
    if (status === 401 || status === 403) throw new RuntimeError("unauthorized", "unauthorized");
    if (status === 404 || status === 405) throw new RuntimeError("models_route_missing", "provider_rejected");
    ensure(status === 200, "provider_rejected", "provider_rejected");
    const result = await consumeResource(reply, signal, consume, decompress);
    signal.throwIfAborted();
    ensure(reply.complete, "incomplete_response", "transport_failed");
    return result;
  } catch (err) {
    parent.throwIfAborted();
    if (signal.aborted) throw new RuntimeError("request_timeout", "request_timeout");
    if (err instanceof RuntimeError && err.reason !== "proxy_unavailable") throw err;
    const reason = proxy ? "proxy_unavailable" : "transport_failed";
    throw new RuntimeError(reason, reason);
  } finally { reply?.destroy(); }
}

const limit = 8 * 1024 * 1024;
type Event = Readonly<{ event: string; data: Obj }>;
/** Decode only complete SSE records. Multiline data, UTF-8 chunk boundaries and keepalives are supported. */
export async function* streamRecords(response: IncomingMessage): AsyncGenerator<Event> {
  const mime = response.headers["content-type"]?.split(";")[0]?.trim();
  ensure(mime === "text/event-stream" || mime === "application/json", "invalid_content_type");
  let buffer = "", bytes = 0, event = "", data: string[] = [];
  const decode = new TextDecoder("utf-8", { fatal: true });
  function record(): Event | null {
    if (!data.length) { event = ""; return null; }
    const body = data.join("\n");
    const result = body.trim() === "[DONE]" ? { event: "done", data: {} } : { event, data: parse(body) };
    data = [];
    event = "";
    return result;
  }
  function line(row: string) {
    if (!row) return record();
    if (row.startsWith("data:")) data.push(row.slice(5).replace(/^ /, ""));
    if (row.startsWith("event:")) {
      const value = row.slice(6).trim();
      // These two markers belong to our HTTP decoder, not a provider-controlled SSE event name.
      event = value === "json" || value === "done" ? "" : value;
    }
    return null;
  }
  for await (const chunk of response) {
    ensure(Buffer.isBuffer(chunk) && (bytes += chunk.length) <= limit, "response_too_large");
    buffer += decode.decode(chunk, { stream: true });
    if (mime === "application/json") continue;
    let at = 0;
    for (;;) {
      const newline = buffer.indexOf("\n", at);
      if (newline < 0) break;
      const parsed = line(buffer.slice(at, newline).replace(/\r$/, ""));
      at = newline + 1;
      if (parsed) yield parsed;
    }
    buffer = buffer.slice(at);
  }
  buffer += decode.decode();
  ensure(response.complete, "incomplete_stream");
  if (mime === "application/json") { yield { event: "json", data: parse(buffer) }; return; }
  if (buffer) line(buffer.replace(/\r$/, ""));
  const end = record();
  if (end) yield end;
}

export async function* receive(resource: string, proxy: string | null, headers: Record<string, string>,
  body: Obj, parent: AbortSignal, timeout: number) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(timeout)]);
  const data = Buffer.from(JSON.stringify(body));
  ensure(data.byteLength <= 20_971_520, "request_too_large");
  let reply: IncomingMessage | undefined;
  try {
    signal.throwIfAborted();
    const target = resource.endsWith("?alt=sse") ? endpoint(resource.slice(0, -8)) : endpoint(resource);
    if (resource.endsWith("?alt=sse")) target.search = "?alt=sse";
    reply = await resourceRequest(target, proxy ? endpoint(proxy, true) : null, headers, data, signal);
    ensure(reply.statusCode === 200, reply.statusCode === 407 ? "proxy_unavailable" : "provider_rejected", "unavailable");
    yield* streamRecords(reply);
  } catch (error) {
    parent.throwIfAborted();
    if (signal.aborted) throw new RuntimeError("request_timeout", "unavailable");
    if (error instanceof RuntimeError) throw error;
    throw new RuntimeError(proxy ? "proxy_unavailable" : "transport_failed", "unavailable");
  } finally { reply?.destroy(); }
}

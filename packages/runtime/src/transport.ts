import { request as httpRequest, type IncomingMessage } from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { connect as secureConnect } from "node:tls";
import type { Socket } from "node:net";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { endpoint } from "./catalog.ts";
import { ensure, parse, RuntimeError, type Obj } from "./guard.ts";

export function checkOffline(url: URL) {
  ensure(process.env[product.envPrefix + "OFFLINE"] !== "1" || url.hostname === product.host,
    "network_disabled", "denied");
}

/** Only the chosen proxy is dialled. A refusal, timeout or malformed CONNECT never restarts without it. */
export function tunnel(proxy: URL, target: URL, signal: AbortSignal) {
  const host = target.hostname + ":" + (target.port || "443");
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
async function post(url: URL, proxy: URL | null, headers: Record<string, string>, data: Buffer, signal: AbortSignal) {
  checkOffline(url);
  if (proxy) checkOffline(proxy);
  const tls = url.protocol === "https:";
  let agent: Agent | false = false;
  if (proxy && tls) {
    const socket = await tunnel(proxy, url, signal);
    if (signal.aborted) { socket.destroy(); signal.throwIfAborted(); }
    agent = new Agent({ keepAlive: false });
    agent.createConnection = () => secureConnect({
      socket, servername: url.hostname, rejectUnauthorized: true, ALPNProtocols: ["http/1.1"],
    });
  }
  const through = !tls && proxy;
  const options = {
    method: "POST", agent, signal,
    headers: { ...headers, Host: url.host, "Content-Type": "application/json", Accept: "text/event-stream, application/json",
      "Content-Length": data.byteLength, "Accept-Encoding": "identity", Connection: "close" },
    ...(through ? { path: url.href } : {}),
  };
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = tls ? httpsRequest(url, options, resolve) : httpRequest(through || url, { ...options, agent: false }, resolve);
    req.once("error", reject);
    req.end(data);
  });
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
    reply = await post(target, proxy ? endpoint(proxy, true) : null, headers, data, signal);
    ensure(reply.statusCode === 200, reply.statusCode === 407 ? "proxy_unavailable" : "provider_rejected", "unavailable");
    yield* streamRecords(reply);
  } catch (error) {
    parent.throwIfAborted();
    if (signal.aborted) throw new RuntimeError("request_timeout", "unavailable");
    if (error instanceof RuntimeError) throw error;
    throw new RuntimeError(proxy ? "proxy_unavailable" : "transport_failed", "unavailable");
  } finally { reply?.destroy(); }
}

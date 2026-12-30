import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { pipeline } from "node:stream/promises";
import { connect as secureConnect } from "node:tls";
import type { Socket } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { classifyQuotaSignal, parseRetryAfterMs } from "./failover.ts";
import { isUnsupportedFastError } from "./fast-overrides.ts";
import { endpoint } from "./catalog.ts";
import { ensure, parse, RuntimeError, type Obj } from "./guard.ts";
import type { ManagedDownload } from "./settings.ts";

export function checkOffline(url: URL) {
  ensure(process.env[product.envPrefix + "OFFLINE"] !== "1" || url.hostname === product.host,
    "network_disabled", "denied");
}

function configureSocket(socket: Socket) {
  if (typeof socket.setKeepAlive === "function") socket.setKeepAlive(true, 15_000);
  if (typeof socket.setNoDelay === "function") socket.setNoDelay(true);
}

/** Only the chosen proxy is dialled. A refusal, timeout or malformed CONNECT never restarts without it. */
export function tunnel(proxy: URL, target: URL, signal: AbortSignal) {
  const host = target.hostname + ":" + (target.port || (target.protocol === "https:" ? "443" : "80"));
  return new Promise<Socket>((resolve, reject) => {
    const req = httpRequest(proxy, { method: "CONNECT", path: host, headers: { Host: host }, agent: false, signal });
    req.once("connect", (response, socket, head) => {
      if (signal.aborted || response.statusCode !== 200 || head.length) {
        socket.destroy();
        reject(new RuntimeError("proxy_unavailable", "proxy_unavailable"));
      } else {
        configureSocket(socket);
        resolve(socket as Socket);
      }
    });
    req.once("response", res => { res.destroy(); reject(new RuntimeError("proxy_unavailable", "proxy_unavailable")); });
    req.once("error", () => reject(new RuntimeError("proxy_unavailable", "proxy_unavailable")));
    req.end();
  });
}
export async function resourceRequest(url: URL, proxy: URL | null, headers: Record<string, string>, data: Buffer | null,
  signal: AbortSignal, method?: string) {
  signal.throwIfAborted();
  checkOffline(url);
  if (proxy) checkOffline(proxy);
  const tls = url.protocol === "https:";
  // Keep the legacy absolute-form HTTP POST. New GETs tunnel even to a loopback HTTP fixture.
  const through = !method && !tls && data !== null && proxy;
  const socket = proxy && !through ? await tunnel(proxy, url, signal) : null;
  if (signal.aborted) { socket?.destroy(); signal.throwIfAborted(); }
  const options = {
    method: method ?? (data === null ? "GET" : "POST"), signal,
    headers: { ...headers, Host: url.host, "Accept-Encoding": "identity", Connection: "close",
      ...(data ? { "Content-Type": headers["Content-Type"] ?? "application/json",
        Accept: headers.Accept ?? "text/event-stream, application/json",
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
        req.once("socket", socket => {
          configureSocket(socket);
          const tlsSocket = socket as Socket & { once(event: "secureConnect", listener: () => void): Socket };
          tlsSocket.once("secureConnect", () => configureSocket(socket));
        });
        req.once("error", reject);
        req.end(data ?? undefined);
      } else {
        const agent = new HttpAgent({ keepAlive: false });
        if (socket) agent.createConnection = () => socket;
        const req = httpRequest(through || url, { ...options, agent }, resolve);
        req.once("socket", configureSocket);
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

type HeaderObserver = (status: number, headers: IncomingMessage["headers"]) => void;

/** No redirects or ambient proxies. Only catalog requests opt in; pinned releases require exact bytes. */
export async function getResource<T>(url: string, proxy: string | null, headers: Record<string, string>,
  parent: AbortSignal, timeout: number, consume: Consumer<T>, decompress = false, observe?: HeaderObserver,
  inspectQuotaError = false) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(timeout)]);
  let reply: IncomingMessage | undefined;
  try {
    reply = await resourceRequest(endpoint(url), proxy ? endpoint(proxy, true) : null, headers, null, signal);
    const status = reply.statusCode;
    observe?.(status ?? 0, reply.headers);
    if (inspectQuotaError && status !== 200) await checkRejection(reply, signal);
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

const redirects = new Set([301, 302, 303, 307, 308]);
const npmRegistry = "https://registry.npmjs.org";
const npmMirror = "https://registry.npmmirror.com";

/** Exact byte-for-byte Location, derived from the original manifest path, not the redirect.
 * No URL normalization of credentials, traversal, alternate ports or encoded separators. */
export function npmCdnTarget(path: string, location: string) {
  const parts = /^\/(?:@([a-z0-9-]+)\/)?([a-z0-9-]+)\/-\/([a-z0-9.-]+)\.tgz$/.exec(path);
  ensure(parts && parts[3]!.startsWith(parts[2] + "-"), "invalid_package", "denied");
  const version = parts[3]!.slice(parts[2]!.length + 1);
  ensure(/^\d+\.\d+\.\d+(?:-[a-z0-9-]+)?$/.test(version), "invalid_version", "denied");
  const scope = parts[1] ? "%40" + parts[1] + "/" : "";
  const expected = `https://cdn.npmmirror.com/packages/${scope}${parts[2]}/${version}/${parts[3]}.tgz`;
  ensure(location === expected, "invalid_redirect", "denied");
  return new URL(expected);
}

function releaseFailure(error: unknown, parent: AbortSignal, active: AbortSignal, proxy: URL | null): never {
  parent.throwIfAborted();
  if (error instanceof RuntimeError && error.reason !== "proxy_unavailable") throw error;
  if (error instanceof Error && error.message === "integrity_mismatch") throw error;
  if (active.aborted) throw new RuntimeError("request_timeout", "request_timeout");
  const code = error instanceof Error && "code" in error ? String(error.code) : "";
  if (/^(?:CERT_|ERR_TLS_|ERR_SSL_|DEPTH_|UNABLE_TO_|SELF_SIGNED|EACCES|EPERM)/.test(code))
    throw new RuntimeError("release_denied", "denied");
  if (proxy) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
  if (["ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "EAI_AGAIN",
    "ENOTFOUND", "ERR_STREAM_PREMATURE_CLOSE"].includes(code)) throw new RuntimeError("transport_failed", "transport_failed");
  throw new RuntimeError("release_io_failed", "unavailable");
}

async function releaseBody(reply: IncomingMessage, active: AbortSignal, consume: Parameters<ManagedDownload>[1]) {
  if (reply.statusCode === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
  ensure(reply.statusCode === 200, "release_rejected", "provider_rejected");
  const size = reply.headers["content-length"];
  await consumeResource(reply, active, (stream, signal) =>
    consume(stream, size === undefined ? null : Number(size), signal), false);
  active.throwIfAborted();
  ensure(reply.complete, "incomplete_response", "transport_failed");
}

/** A fresh closure per install. Only the platform's pinned second attempt can use the mirror.
 * Never reuse discovery/API headers or follow redirects on the official registry. */
export function cliDownloader(proxy: string | null, parent: AbortSignal): ManagedDownload {
  const bound = proxy ? endpoint(proxy, true) : null;
  let first: string | undefined, attempts = 0;
  return async (url, consume) => {
    // The installer verifies this exact pinned asset and digest; never relax the generic endpoint guard.
    const muse = /^https:\/\/lookaside\.facebook\.com\/lookaside\/muse\/download\/\?channel=muse&version=1\.5\.5-R11585\.1&file=muse-(?:aarch64|x86)-(?:macos|linux|windows\.exe)$/.test(url);
    const target = muse ? new URL(url) : endpoint(url);
    const fixture = target.protocol === "http:" && target.hostname === product.host && process.env[product.envPrefix + "OFFLINE"] === "1";
    const mirrored = target.origin === npmMirror;
    if (mirrored) {
      ensure(attempts === 1 && first === npmRegistry + target.pathname && url === npmMirror + target.pathname,
        "invalid_release", "denied");
    } else {
      ensure(fixture || muse || target.origin === npmRegistry || target.origin === "https://storage.googleapis.com", "invalid_release", "denied");
      first ??= url;
      ensure(url === first, "invalid_release", "denied");
    }
    ensure(++attempts <= 3, "retry_budget", "denied");
    const active = AbortSignal.any([parent, AbortSignal.timeout(muse ? 1_200_000 : 600_000)]);
    let next = target;
    try {
      for (;;) {
        const reply = await resourceRequest(next, bound, {
          Accept: "application/octet-stream", "User-Agent": `${product.productId}/${product.buildId}`,
        }, null, active);
        try {
          if (redirects.has(reply.statusCode ?? 0)) {
            const locations = reply.headersDistinct.location;
            ensure(mirrored && next === target && locations?.length === 1, "invalid_redirect", "denied");
            next = npmCdnTarget(target.pathname, locations[0]!);
            continue;
          }
          if (reply.statusCode === 401 || reply.statusCode === 403) throw new RuntimeError("unauthorized", "unauthorized");
          return await releaseBody(reply, active, consume);
        } finally { reply.destroy(); }
      }
    } catch (error) { releaseFailure(error, parent, active, bound); }
  };
}

const dockerPackages = [
  "https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe",
  "https://desktop.docker.com/mac/main/arm64/Docker.dmg",
  "https://desktop.docker.com/mac/main/amd64/Docker.dmg",
];
export function dockerDownloader(proxy: string | null) { return installerDownloader(proxy, true); }
export function tailscaleDownloader(proxy: string | null) { return installerDownloader(proxy, false); }
function installerDownloader(proxy: string | null, docker: boolean): (parent: AbortSignal) => ManagedDownload {
  const bound = proxy === null ? null : endpoint(proxy, true);
  return parent => async (raw, consume) => {
    const initial = endpoint(raw);
    const local = process.env[product.envPrefix + "OFFLINE"] === "1" && initial.protocol === "http:" && initial.hostname === "127.0.0.1";
    ensure((!docker || !/[\s\\@#?\p{Cc}]/u.test(raw)) && (local || (docker ? dockerPackages.includes(raw) :
      raw === "https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe" ||
      raw === "https://pkgs.tailscale.com/stable/Tailscale-latest-macos.pkg")), "invalid_release", "denied");
    const active = AbortSignal.any([parent, AbortSignal.timeout(docker ? 1_800_000 : 180_000)]);
    let next = initial;
    try {
      for (let hop = 0; ; hop++) {
        const reply = await resourceRequest(next, bound, {
          Accept: "application/octet-stream", "User-Agent": `${product.productId}/${product.buildId}`,
        }, null, active);
        try {
          if (!redirects.has(reply.statusCode ?? 0)) return await releaseBody(reply, active, consume);
          const locations = reply.headersDistinct.location, location = locations?.[0];
          ensure(hop < 3 && locations?.length === 1 && location && location.length <= 2048 &&
            !/[\s\\@#?\p{Cc}]/u.test(location), "invalid_redirect", "denied");
          next = endpoint(new URL(location, next).href);
          const validPath = docker ? /^\/(?:win|mac)\/main\/(?:amd64|arm64)\/[a-zA-Z0-9._%-]+$/.test(next.pathname) &&
            !/%(?!20)/.test(next.pathname) && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(location) :
            local || /^\/stable\/[a-zA-Z0-9._-]+$/.test(next.pathname);
          ensure(next.origin === initial.origin && validPath,
            "invalid_redirect", "denied");
        } finally { reply.destroy(); }
      }
    } catch (error) { releaseFailure(error, parent, active, bound); }
  };
}

const assetHosts = new Set(["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"]);

/** The signed query on a release asset is opaque. Never copy it, credentials or response
 * headers into another request. A local fixture can only redirect within its own origin. */
export function driverTarget(initial: URL, location: string, mirrorOrigin?: string) {
  ensure(location.length <= 8192 && !/[\s\\#\p{Cc}]/u.test(location) &&
    !/^(?:https?:)?\/{2,}[^/?#]*@/i.test(location), "invalid_redirect", "denied");
  let next: URL;
  try { next = new URL(location, initial); } catch { throw new RuntimeError("invalid_redirect", "denied"); }
  ensure(!next.username && !next.password && !next.hash, "invalid_redirect", "denied");
  if (initial.protocol === "http:" && initial.hostname === product.host &&
      process.env[product.envPrefix + "OFFLINE"] === "1") {
    ensure(next.origin === initial.origin, "invalid_fixture_redirect", "denied");
  } else {
    ensure(next.protocol === "https:" && (next.origin === mirrorOrigin || (!next.port && assetHosts.has(next.hostname))),
      "invalid_redirect", "denied");
  }
  return next;
}

/** Only the pinned driver installer receives this factory. It cannot be used for API/CLI redirects. */
export function driverDownloader(proxy: string | null, mirror?: string | null): (parent: AbortSignal) => ManagedDownload {
  return releaseDownloader(proxy, mirror, false);
}
export function localAsrDownloader(proxy: string | null, mirror?: string | null): (parent: AbortSignal) => ManagedDownload {
  return releaseDownloader(proxy, mirror, true);
}
function releaseDownloader(proxy: string | null, mirror: string | null | undefined, asr: boolean): (parent: AbortSignal) => ManagedDownload {
  const bound = proxy ? endpoint(proxy, true) : null;
  const prefix = mirror == null ? null : endpoint(mirror);
  ensure(!prefix || prefix.protocol === "https:", "invalid_mirror");
  return parent => {
    let tryMirror = !!prefix;
    return async (url, consume) => {
      let target = new URL(url);
      const fixture = target.protocol === "http:" && target.hostname === product.host &&
        process.env[product.envPrefix + "OFFLINE"] === "1";
      ensure(fixture || (target.origin === "https://github.com" && (!asr || url.startsWith("https://github.com/k2-fsa/sherpa-onnx/releases/download/")) &&
        target.pathname.startsWith(asr ? "/k2-fsa/sherpa-onnx/releases/download/" : "/trycua/cua/releases/download/cua-driver-rs-v")), "invalid_release", "denied");
      target = driverTarget(target, url);
      // A retry after a broken mirror stream must go through downloadAsset's fresh file + hash.
      const mirrorOrigin = tryMirror ? prefix?.origin : undefined;
      if (tryMirror && prefix) {
        const path = prefix.pathname.replace(/\/?$/, "/") + url;
        target = new URL(path, fixture ? target.origin : prefix.origin);
        ensure(target.origin === (fixture ? new URL(url).origin : prefix.origin), "invalid_mirror", "denied");
      }
      const active = AbortSignal.any([parent, AbortSignal.timeout(asr ? 900_000 : 600_000)]);
      try {
        for (let hops = 0;; hops++) {
          const res = await resourceRequest(target, bound, {}, null, active);
          try {
            if (redirects.has(res.statusCode ?? 0)) {
              const locations = res.headersDistinct.location;
              ensure(hops < 2 && locations?.length === 1 && locations[0], "invalid_redirect", "denied");
              target = driverTarget(target, locations[0], mirrorOrigin);
              continue;
            }
            return await releaseBody(res, active, consume);
          } finally { res.destroy(); }
        }
      } catch (err) {
        tryMirror = false;
        releaseFailure(err, parent, active, bound);
      }
    };
  };
}

const limit = 8 * 1024 * 1024;
type Event = Readonly<{ event: string; data: Obj }>;
/** Decode only complete SSE records. Multiline data, UTF-8 chunk boundaries and keepalives are supported. */
export async function* streamRecords(response: IncomingMessage, onChunk?: () => void): AsyncGenerator<Event> {
  const mime = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  ensure(mime === "text/event-stream" || mime === "application/json", "invalid_content_type");
  let buffer = "", bytes = 0, event = "", data: string[] = [];
  const decode = new TextDecoder("utf-8", { fatal: true });
  function record(): Event | null {
    if (!data.length) { event = ""; return null; }
    const body = data.join("\n");
    if (event === "error" || event === "response.failed") {
      // Some SSE providers send plain text rather than a JSON error object.
      let payload: Obj;
      try { payload = parse(body); } catch { payload = { error: body.slice(0, 8192) }; }
      const failure = { event, data: payload };
      data = [];
      event = "";
      return failure;
    }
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
    onChunk?.();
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
  ensure(response.complete, "incomplete_stream", "transport_failed");
  if (mime === "application/json") { yield { event: "json", data: parse(buffer) }; return; }
  if (buffer) line(buffer.replace(/\r$/, ""));
  const end = record();
  if (end) yield end;
}

const transientStatuses = new Set([500, 502, 503, 504, 529]);
const inspectedStatuses = new Set([400, 402, 403, 413, 422, 429, 500, 502, 503, 504, 529]);

export function isApiContextOverflowText(value: unknown): boolean {
  return typeof value === "string" && /\b(?:context_length_exceeded|maximum context length|prompt (?:is )?too long|input exceeds|exceeds the maximum number of tokens|context window)\b/i.test(value.slice(0, 8192));
}

/** Inspect only a short prefix. A stalled or truncated peer cannot hide the HTTP status. */
async function checkRejection(reply: IncomingMessage, signal: AbortSignal, onChunk?: () => void) {
  const status = reply.statusCode;
  if (status === 401) throw new RuntimeError("unauthorized", "unauthorized");
  if (status === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
  if (!status || !inspectedStatuses.has(status)) return;
  signal.throwIfAborted();
  const prefix = Buffer.alloc(8192);
  let used = 0;
  await new Promise<void>(resolve => {
    const timer = setTimeout(done, 350);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      reply.off("readable", read).off("end", done).off("close", done).off("error", done);
      resolve();
    }
    function read() {
      while (used < prefix.length && reply.readableLength) {
        const chunk: unknown = reply.read(Math.min(reply.readableLength, prefix.length - used));
        if (!Buffer.isBuffer(chunk) || !chunk.length) break;
        used += chunk.copy(prefix, used);
        onChunk?.();
      }
      if (used === prefix.length || reply.readableEnded || reply.destroyed || reply.complete) done();
      else reply.read(0);
    }
    signal.addEventListener("abort", done, { once: true });
    reply.on("readable", read).once("end", done).once("close", done).once("error", done);
    read();
  });
  signal.throwIfAborted();
  const raw = prefix.toString("utf8", 0, used);
  let detail: unknown = raw;
  try { detail = JSON.parse(raw); } catch { /* Plain text or truncated JSON. */ }
  if (status === 400 || status === 413 || status === 422) {
    if (isApiContextOverflowText(raw)) throw new RuntimeError("context_too_long", "bad_request");
    if ((status === 400 || status === 422) && (isUnsupportedFastError(raw) || isUnsupportedFastError(detail)))
      throw new RuntimeError("unsupported_fast", "bad_request");
    return;
  }
  const retryAfter = parseRetryAfterMs(reply.headers["retry-after"]);
  const found = classifyQuotaSignal({ status, detail });
  if (found) throw new RuntimeError(found.reason, found.code, retryAfter ?? found.retryAfterMs);
  if (transientStatuses.has(status)) throw new RuntimeError("upstream_unavailable", "unavailable", retryAfter);
}

export type ReceiveTimeout = number | Readonly<{ firstByteMs: number; idleMs: number }>;

function timeoutPair(timeout: ReceiveTimeout) {
  const pair = typeof timeout === "number" ? { firstByteMs: timeout, idleMs: timeout } : timeout;
  ensure(Number.isFinite(pair.firstByteMs) && pair.firstByteMs > 0 &&
    Number.isFinite(pair.idleMs) && pair.idleMs > 0, "invalid_timeout");
  return pair;
}

function errorCode(error: unknown) {
  return error instanceof Error && "code" in error ? String(error.code) : "";
}

function classifyReceiveFailure(error: unknown, proxy: string | null, reply: IncomingMessage | undefined): RuntimeError {
  const code = errorCode(error);
  if (["ECONNRESET", "EPIPE", "ECONNABORTED", "ERR_STREAM_PREMATURE_CLOSE"].includes(code))
    return new RuntimeError("connection_reset", "transport_failed");
  if (["ETIMEDOUT", "ESOCKETTIMEDOUT"].includes(code))
    return new RuntimeError("socket_timeout", "request_timeout");
  if (/^(?:CERT_|ERR_TLS_|ERR_SSL_|DEPTH_|UNABLE_TO_|SELF_SIGNED)/.test(code))
    return new RuntimeError("tls_error", "denied");
  if (proxy && !reply) return new RuntimeError("proxy_unavailable", "proxy_unavailable");
  return new RuntimeError("transport_failed", "transport_failed");
}

export async function* receive(resource: string, proxy: string | null, headers: Record<string, string>,
  body: Obj, parent: AbortSignal, timeout: ReceiveTimeout, observe?: HeaderObserver) {
  const pair = timeoutPair(timeout);
  const timeoutController = new AbortController();
  const signal = AbortSignal.any([parent, timeoutController.signal]);
  const data = Buffer.from(JSON.stringify(body));
  ensure(data.byteLength <= 20_971_520, "request_too_large");
  let reply: IncomingMessage | undefined;
  let firstTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const clearTimers = () => {
    if (firstTimer) clearTimeout(firstTimer);
    if (idleTimer) clearTimeout(idleTimer);
    firstTimer = undefined;
    idleTimer = undefined;
  };
  const abortForTimeout = () => {
    timedOut = true;
    reply?.destroy();
    timeoutController.abort();
  };
  const armFirst = () => {
    if (firstTimer) clearTimeout(firstTimer);
    firstTimer = setTimeout(abortForTimeout, pair.firstByteMs);
  };
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(abortForTimeout, pair.idleMs);
  };
  const stopOnParentAbort = () => {
    reply?.destroy();
    timeoutController.abort(parent.reason);
  };
  if (parent.aborted) parent.throwIfAborted();
  parent.addEventListener("abort", stopOnParentAbort, { once: true });
  try {
    signal.throwIfAborted();
    armFirst();
    const target = resource.endsWith("?alt=sse") ? endpoint(resource.slice(0, -8)) : endpoint(resource);
    if (resource.endsWith("?alt=sse")) target.search = "?alt=sse";
    reply = await resourceRequest(target, proxy ? endpoint(proxy, true) : null, headers, data, signal);
    observe?.(reply.statusCode ?? 0, reply.headers);
    const onChunk = () => {
      if (firstTimer) clearTimeout(firstTimer);
      firstTimer = undefined;
      armIdle();
    };
    if (reply.statusCode !== 200) await checkRejection(reply, signal, onChunk);
    ensure(reply.statusCode === 200, reply.statusCode === 407 ? "proxy_unavailable" : "provider_rejected",
      reply.statusCode === 407 ? "proxy_unavailable" : "unavailable");
    yield* streamRecords(reply, onChunk);
  } catch (error) {
    parent.throwIfAborted();
    if (timedOut) throw new RuntimeError("request_timeout", "request_timeout");
    if (error instanceof RuntimeError) throw error;
    throw classifyReceiveFailure(error, proxy, reply);
  } finally {
    clearTimers();
    parent.removeEventListener("abort", stopOnParentAbort);
    reply?.destroy();
  }
}

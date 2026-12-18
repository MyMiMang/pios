import { PRODUCT_MANIFEST as product, validPort } from "../../contracts/src/index.ts";
import { guard, object, ToolError, type Fields } from "./core.ts";

const unavailable = () => new ToolError("unavailable", "browser_disconnected");
const maxFrame = 1024 * 1024;
const maxSocketFrame = 3 * 1024 * 1024;
const maxScreenshotBase64 = 2_800_000;
export function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const done = () => { signal.removeEventListener("abort", abort); resolve(); };
    const timer = setTimeout(done, ms);
    const abort = () => { clearTimeout(timer); reject(unavailable()); };
    signal.addEventListener("abort", abort, { once: true });
  });
}
export function pageUrl(raw: unknown, offline: boolean, debuggerPort?: number) {
  guard(typeof raw === "string" && raw.length <= 2048, "invalid_browser_url");
  let url: URL;
  try { url = new URL(raw); } catch { throw new ToolError("denied", "invalid_browser_url"); }
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  const local = url.hostname === product.host;
  guard((url.protocol === "https:" || (local && url.protocol === "http:")) && !url.username && !url.password &&
    validPort(port) && (!local || port !== debuggerPort), "invalid_browser_url");
  guard(!offline || local, "offline_only");
  return url.href;
}

async function pageEndpoint(port: number, signal: AbortSignal) {
  // Chromium's browser endpoint can precede the first page target by a few scheduler ticks.
  const http = "http://" + product.host + ":" + port;
  const prefix = "ws://" + product.host + ":" + port + "/devtools/page/";
  for (;;) {
    const response = await fetch(http + "/json/list", { redirect: "error", signal, cache: "no-store" });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw unavailable();
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        guard((size += part.value.byteLength) <= maxFrame, "invalid_target_list", "unavailable");
        chunks.push(part.value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    const targets: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    guard(Array.isArray(targets), "invalid_target_list", "unavailable");
    const target: unknown = targets.find((t: unknown) => object(t) && t.type === "page" && t.url === "about:blank") ??
      targets.find((t: unknown) => object(t) && t.type === "page");
    if (!target) { await pause(40, signal); continue; }
    const endpoint = object(target) && target.webSocketDebuggerUrl;
    guard(typeof endpoint === "string" && endpoint.startsWith(prefix) &&
      /^[a-zA-Z0-9_-]{1,160}$/.test(endpoint.slice(prefix.length)), "foreign_debugger", "denied");
    return endpoint;
  }
}

type Pending = { accept(data: Fields): void; reject(): void };
/** One socket per launched page. No reconnect or replay, including when input lost its acknowledgement. */
export async function connectPage(port: number, offline: boolean, lifetime: AbortSignal, setup: AbortSignal) {
  guard(validPort(port), "invalid_debug_port");
  const start = AbortSignal.any([lifetime, setup, AbortSignal.timeout(5000)]);
  const endpoint = await pageEndpoint(port, start);
  start.throwIfAborted();
  const socket = new WebSocket(endpoint);
  const connecting = Promise.withResolvers<void>();
  const pending = new Map<number, Pending>();
  const closed = new AbortController();
  let id = 0, loads = 0, generation = 0;
  let world: number | undefined;
  function close() {
    if (closed.signal.aborted) return;
    closed.abort();
    lifetime.removeEventListener("abort", close);
    connecting.reject(unavailable());
    for (const request of pending.values()) request.reject();
    socket.close();
  }
  function call(method: string, params: Fields, signal: AbortSignal, timeout = 6000) {
    signal.throwIfAborted();
    guard(!closed.signal.aborted && socket.readyState === WebSocket.OPEN && pending.size < 512,
      "browser_not_connected", "unavailable");
    const seq = ++id;
    return new Promise<Fields>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        pending.delete(seq);
        signal.removeEventListener("abort", fail);
      };
      const fail = () => { cleanup(); reject(unavailable()); };
      const timer = setTimeout(fail, timeout);
      signal.addEventListener("abort", fail, { once: true });
      pending.set(seq, { accept(data) { cleanup(); resolve(data); }, reject: fail });
      try { socket.send(JSON.stringify({ id: seq, method, params })); } catch { fail(); }
    });
  }
  function filter(params: Fields) {
    const requestId = params.requestId;
    guard(typeof requestId === "string" && object(params.request), "invalid_network_event");
    let allowed = false;
    try {
      const { resourceType } = params;
      const { url } = params.request;
      // In-memory subresources need no network access. Never extend this exception to navigation.
      const embedded = typeof resourceType === "string" && resourceType.length > 0 && resourceType !== "Document" &&
        typeof url === "string" && /^(?:data|blob):/i.test(url);
      if (!embedded) pageUrl(url, offline, port);
      allowed = true;
    } catch { /* Fail closed on a redirect, a forbidden port or a non-web scheme. */ }
    const method = allowed ? "Fetch.continueRequest" : "Fetch.failRequest";
    void call(method, allowed ? { requestId } : { requestId, errorReason: "BlockedByClient" }, lifetime).catch(close);
  }
  function accept(value: unknown) {
    guard(object(value), "malformed_cdp");
    if (typeof value.id === "number") {
      const item = pending.get(value.id);
      if (!item) return;
      if (value.error || !object(value.result)) item.reject();
      else item.accept(value.result);
      return;
    }
    if (value.method === "Page.loadEventFired" || value.method === "Page.domContentEventFired") loads++;
    else if (value.method === "Page.frameNavigated" && object(value.params) &&
      object(value.params.frame) && !value.params.frame.parentId) {
      generation++;
      world = undefined;
    }
    else if (value.method === "Fetch.requestPaused" && object(value.params)) filter(value.params);
    else if (value.method === "Inspector.detached" || value.method === "Inspector.targetCrashed") close();
  }
  socket.addEventListener("open", () => connecting.resolve(), { once: true });
  socket.addEventListener("message", event => {
    try {
      const raw: unknown = event.data;
      guard(typeof raw === "string" && Buffer.byteLength(raw) <= maxSocketFrame, "malformed_cdp");
      accept(JSON.parse(raw));
    } catch { close(); }
  });
  socket.addEventListener("error", close);
  socket.addEventListener("close", close, { once: true });
  lifetime.addEventListener("abort", close, { once: true });
  start.addEventListener("abort", close, { once: true });
  try {
    await connecting.promise;
    await call("Page.enable", {}, start);
    await call("Page.setDownloadBehavior", { behavior: "deny" }, start);
    await call("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, start);
  } catch (error) { close(); throw error; }
  finally { start.removeEventListener("abort", close); }

  async function navigate(raw: string, stop: AbortSignal) {
    const url = pageUrl(raw, offline, port);
    const before = loads;
    const result = await call("Page.navigate", { url }, stop, 10_000);
    guard(!result.errorText && !result.isDownload && typeof result.frameId === "string",
      "navigation_failed", "unavailable");
    const deadline = performance.now() + 6500;
    const signal = AbortSignal.any([stop, closed.signal]);
    // Same-document navigation (no loaderId) does not fire a new load event.
    while (result.loaderId && loads === before && performance.now() < deadline) await pause(25, signal);
    await pause(80, signal);
  }
  async function isolated(stop: AbortSignal) {
    // A named world isn't an identity guarantee. Keep the exact context holding our WeakMap
    // for this document, but never reuse a numeric id across top-level navigations.
    stop.throwIfAborted();
    if (world !== undefined) return world;
    const document = generation;
    const { frameTree } = await call("Page.getFrameTree", {}, stop);
    guard(object(frameTree) && object(frameTree.frame) && typeof frameTree.frame.id === "string", "missing_main_frame");
    const { executionContextId } = await call("Page.createIsolatedWorld", {
      frameId: frameTree.frame.id, worldName: product.productId + "-references",
    }, stop);
    guard(typeof executionContextId === "number" && Number.isSafeInteger(executionContextId) && executionContextId > 0,
      "missing_isolated_world");
    guard(document === generation, "page_changed", "conflict");
    world = executionContextId;
    return executionContextId;
  }
  async function evaluate(expression: string, contextId: number, stop: AbortSignal, userGesture = false) {
    const response = await call("Runtime.evaluate", { expression, returnByValue: true, contextId, userGesture,
      awaitPromise: false, timeout: 3000 }, stop);
    guard(!response.exceptionDetails && object(response.result) && "value" in response.result,
      "browser_evaluation_failed", "unavailable");
    return response.result.value;
  }
  async function captureScreenshot(stop: AbortSignal): Promise<string | null> {
    if (stop.aborted || closed.signal.aborted || socket.readyState !== WebSocket.OPEN) return null;
    try {
      const response = await call("Page.captureScreenshot", { format: "jpeg", quality: 68 }, stop, 4000);
      const data = response.data;
      if (typeof data !== "string" || !data || data.length > maxScreenshotBase64) return null;
      return /^[A-Za-z0-9+/]+=*$/.test(data) ? data : null;
    } catch {
      return null;
    }
  }
  return { port, navigate, isolated, evaluate, captureScreenshot, close, closed: closed.signal, generation: () => generation,
    shutdown: (signal: AbortSignal) => call("Browser.close", {}, signal, 400) };
}
export type PageClient = Awaited<ReturnType<typeof connectPage>>;

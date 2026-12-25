import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { PRODUCT_MANIFEST as product, validPort, type StageCard, type StageCardSandboxView } from "../../packages/contracts/src/index.ts";
import { RuntimeError } from "../../packages/runtime/src/guard.ts";

type Theme = "dark" | "light";
type PrototypeSpec = Extract<StageCard, { kind: "prototype" }>["spec"];
type Ticket = {
  cardId: string; revision: number; theme: Theme; spec: Pick<PrototypeSpec, "html" | "css" | "js">;
  expiresAt: number; timer: NodeJS.Timeout;
};
type Issuance = { cardId: string; revoked: boolean };
type Socket = IncomingMessage["socket"];

const lifetime = 10 * 60_000;
const maxTickets = 64;
const maxBindAttempts = 4;
const unavailable = () => new RuntimeError("stage_sandbox_unavailable", "unavailable");
const invalidCard = () => new RuntimeError("stage_sandbox_invalid_card", "bad_request");

// Match stage-cards.ts's per-field bounds at the sandbox boundary too.
function validSource(value: unknown, max: number, required = false): value is string {
  return typeof value === "string" && value.length <= max && Buffer.byteLength(value) <= max &&
    !value.includes("\0") && (!required || value.trim().length > 0);
}
const security = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-DNS-Prefetch-Control": "off",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), clipboard-write=(), payment=(), usb=()",
  "Content-Security-Policy": [
    "default-src 'none'", "style-src 'unsafe-inline'", "script-src 'unsafe-inline'", "img-src data: blob:",
    "font-src 'none'", "connect-src 'none'", "object-src 'none'", "media-src 'none'", "frame-src 'none'",
    "worker-src 'none'", "base-uri 'none'", "form-action 'none'", "sandbox allow-scripts",
    `frame-ancestors ${product.desktopOrigin} ${product.windowsOrigin} http://${product.host}:*`,
  ].join("; "),
};

// Keep this subset of the console's tokens.css in sync. No assets are loaded by the preview.
const tokens = `
:root {
  color-scheme: dark;
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif;
  --font-mono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --bg-canvas: #111113; --bg-surface: #1C1C20; --bg-soft: #232328;
  --bg-hover: rgba(255, 255, 255, 0.055); --bg-active: rgba(255, 255, 255, 0.095);
  --border-hairline: rgba(255, 255, 255, 0.07); --border-default: rgba(255, 255, 255, 0.115); --border-strong: rgba(255, 255, 255, 0.19);
  --text-primary: #ECECEF; --text-secondary: #8E8E93; --text-tertiary: #5E5E66;
  --accent: #E5A030; --accent-hover: #F0B24A; --accent-soft: rgba(229, 160, 48, 0.12); --accent-border: rgba(229, 160, 48, 0.28);
  --ok: #2DD481; --ok-soft: rgba(45, 212, 129, 0.11); --ok-border: rgba(45, 212, 129, 0.28);
  --warn: #E5A030; --warn-soft: rgba(229, 160, 48, 0.12); --warn-border: rgba(229, 160, 48, 0.28);
  --danger: #E5534B; --danger-soft: rgba(229, 83, 75, 0.12); --danger-border: rgba(229, 83, 75, 0.28);
  --send-bg: #F2F2F5; --send-fg: #111113; --r-sm: 7px; --r-md: 10px; --r-lg: 13px; --r-pill: 999px;
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg-canvas: #FBFBF9; --bg-surface: #FFFFFF; --bg-soft: #EFEFEB;
  --bg-hover: rgba(0, 0, 0, 0.045); --bg-active: rgba(0, 0, 0, 0.08);
  --border-hairline: rgba(0, 0, 0, 0.08); --border-default: rgba(0, 0, 0, 0.13); --border-strong: rgba(0, 0, 0, 0.21);
  --text-primary: #18181B; --text-secondary: #5F5F68; --text-tertiary: #8F8F98;
  --accent: #B47008; --accent-hover: #975C05; --accent-soft: rgba(217, 138, 18, 0.11); --accent-border: rgba(180, 112, 8, 0.28);
  --ok: #138A52; --ok-soft: rgba(20, 152, 90, 0.10); --ok-border: rgba(20, 152, 90, 0.26);
  --warn: #B47008; --warn-soft: rgba(217, 138, 18, 0.11); --warn-border: rgba(180, 112, 8, 0.28);
  --danger: #C93A34; --danger-soft: rgba(214, 64, 58, 0.10); --danger-border: rgba(214, 64, 58, 0.26);
  --send-bg: #18181B; --send-fg: #FBFBF9;
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg-canvas); color: var(--text-primary); font: 13.5px/1.55 var(--font-sans); -webkit-font-smoothing: antialiased; }
body, #pios-stage-root { display: flow-root; min-width: 0; }
button, input, select, textarea { font: inherit; color: inherit; }
:focus-visible { outline: 1.5px solid var(--border-strong); outline-offset: 2px; }
img, video, canvas { max-width: 100%; }
#pios-stage-status { margin: 0; padding: 8px 12px; color: var(--danger); }
`;

function documentFor({ cardId, theme, spec }: Ticket): string {
  // A JSON literal, never inline program source: escaping every '<' covers script closing tags
  // in every casing and all other HTML script-data state transitions.
  const payload = JSON.stringify({ cardId, html: spec.html, js: spec.js ?? "", origins: [product.desktopOrigin, product.windowsOrigin], host: product.host })
    .replaceAll("<", "\\u003c");
  const css = (spec.css ?? "").replace(/<\/style/gi, tag => "<\\" + tag.slice(1));
  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>PiOS 原型预览</title><style>${tokens}</style><style>${css}</style></head>
<body><p id="pios-stage-status" role="alert" hidden></p><div id="pios-stage-root"></div>
<script>(${bootstrap})(${payload});</script></body></html>`;
}

// Browser-only code. No guest HTML or JS is inserted into the response's executable markup.
const bootstrap = String.raw`function (payload) {
  "use strict";
  const { cardId, html, js, origins, host } = payload;
  const root = document.getElementById("pios-stage-root");
  const status = document.getElementById("pios-stage-status");
  const owner = window.parent;
  const ancestor = location.ancestorOrigins?.[0];
  const knownAncestor = ancestor && ancestor !== "null";
  function report(message) {
    status.textContent = message;
    status.hidden = false;
  }
  function allowedParent(origin) {
    if (origins.includes(origin)) return true;
    try {
      const parsed = new URL(origin);
      return parsed.origin === origin && parsed.protocol === "http:" && parsed.hostname === host;
    } catch { return false; }
  }
  if (owner === window || owner !== window.top || (knownAncestor && !allowedParent(ancestor))) {
    report("请在 PiOS 展台中打开此原型。");
    return;
  }

  function trustedParent(origin) {
    // A WebView may serialize the custom scheme as "null". Only accept it with
    // independent browser evidence of the exact Tauri ancestor, not a claimed origin.
    if (origin === "null") return ancestor === origins[0];
    return allowedParent(origin) && (!knownAncestor || origin === ancestor);
  }
  window.addEventListener("message", event => {
    if (!event.isTrusted || event.source !== owner || !trustedParent(event.origin)) return;
    const data = event.data;
    if (data?.type === "pios:stage:theme" && (data.theme === "dark" || data.theme === "light")) {
      document.documentElement.dataset.theme = data.theme;
    }
  });

  // Outbound messages remain untrusted to the receiving console, including messages that skip this API.
  const post = data => owner.postMessage(data, "*");
  let lastDraft = -Infinity;
  Object.defineProperty(window, "piosStage", { value: Object.freeze({
    sendToChat(text, label = "发送到聊天") {
      if (typeof text !== "string" || text.length > 2000 || typeof label !== "string" || label.length > 80) return false;
      text = text.trim();
      label = label.trim();
      const now = performance.now();
      if (!text || !label || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) || /[\x00-\x1f\x7f]/.test(label) || now - lastDraft < 250) return false;
      lastDraft = now;
      post({ type: "pios:stage:action", cardId, label, text });
      return true;
    },
  }) });

  let timer, lastHeight = 0;
  function queueHeight() {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      const body = document.body;
      if (!body || !root.isConnected) return;
      const height = Math.min(4096, Math.max(1, Math.ceil(Math.max(body.scrollHeight, body.getBoundingClientRect().height))));
      if (height === lastHeight) return;
      lastHeight = height;
      post({ type: "pios:stage:height", cardId, height });
    }, 80);
  }
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(queueHeight) : null;
  observer?.observe(root);
  observer?.observe(document.body);
  window.addEventListener("load", queueHeight, { once: true });
  window.addEventListener("pagehide", () => { observer?.disconnect(); clearTimeout(timer); }, { once: true });

  // Block normal document navigations. These handlers and the static markup filter are
  // defense in depth, not a network sandbox for arbitrary guest JS or WebView navigation APIs.
  for (const type of ["click", "auxclick"]) window.addEventListener(type, event => {
    if (event.composedPath().some(node => node.localName === "a" || node.localName === "area")) event.preventDefault();
  }, true);
  for (const type of ["submit", "dragover", "drop"]) window.addEventListener(type, event => event.preventDefault(), true);
  window.navigation?.addEventListener("navigate", event => { if (event.cancelable) event.preventDefault(); });

  const scriptError = () => { report("原型脚本发生错误，仍可查看静态内容。"); queueHeight(); };
  window.addEventListener("error", event => { if (event instanceof ErrorEvent) scriptError(); });
  window.addEventListener("unhandledrejection", scriptError);
  window.addEventListener("pios:stage:script-error", scriptError);

  try {
    mount(html, root);
    if (js) {
      const script = document.createElement("script");
      // textContent keeps JS out of the HTML parser. An inline script needs no eval;
      // syntax errors go to the window's error handler, runtime errors to this guard.
      script.textContent = '"use strict";\ntry {\n' + js + "\n} catch { window.dispatchEvent(new Event('pios:stage:script-error')); }";
      document.body.append(script);
    }
  } catch {
    report("无法显示此原型的部分内容。");
  }
  queueHeight();

  function mount(markup, target) {
    const htmlNamespace = "http://www.w3.org/1999/xhtml";
    const svgNamespace = "http://www.w3.org/2000/svg";
    const htmlTags = new Set(("a abbr article aside b bdi bdo blockquote br button canvas caption code col colgroup data dd del details dfn dialog div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img input kbd label legend li main mark menu meter nav ol optgroup option output p pre progress q rp rt ruby s samp section select small span strong sub summary sup table tbody td textarea tfoot th thead time tr u ul var wbr").split(" "));
    const svgTags = new Set(("svg g defs desc title use path rect circle ellipse line polyline polygon text tspan linearGradient radialGradient stop clipPath mask pattern").split(" "));
    const attrs = new Set(("id class style title role lang dir hidden inert tabindex width height alt loading decoding type disabled value name placeholder min max step checked readonly required multiple selected size rows cols maxlength minlength autocomplete inputmode for open start reversed colspan rowspan scope datetime viewBox preserveAspectRatio x y x1 x2 y1 y2 cx cy r rx ry d points transform fill fill-rule fill-opacity stroke stroke-width stroke-linecap stroke-linejoin stroke-opacity stroke-dasharray opacity clip-path mask offset stop-color stop-opacity gradientUnits gradientTransform fx fy patternUnits patternTransform text-anchor dominant-baseline font-size font-weight").split(" "));
    const template = document.createElement("template");
    template.innerHTML = markup; // Inert until the filtered fragment below is adopted.
    const pending = Array.from(template.content.children);
    while (pending.length) {
      const node = pending.pop();
      const tag = node.localName;
      const isHtml = node.namespaceURI === htmlNamespace;
      const isSvg = node.namespaceURI === svgNamespace;
      if (isHtml && tag === "form") {
        for (const child of node.children) pending.push(child);
        while (node.firstChild) node.before(node.firstChild);
        node.remove();
        continue;
      }
      if (!(isHtml && htmlTags.has(tag)) && !(isSvg && svgTags.has(tag))) {
        node.remove();
        continue;
      }
      for (const attr of Array.from(node.attributes)) {
        const name = attr.localName;
        const fragment = name === "href" && (tag === "a" || tag === "use") && attr.value.startsWith("#");
        const localImage = isHtml && tag === "img" && name === "src" && /^(data|blob):/i.test(attr.value);
        if (attr.namespaceURI !== null || !(attrs.has(name) || name.startsWith("data-") || name.startsWith("aria-") || fragment || localImage)) {
          node.removeAttributeNode(attr);
        }
      }
      if (isHtml && tag === "input") {
        if (node.type === "file") { node.remove(); continue; }
        if (node.type === "image") node.type = "button";
      }
      for (const child of node.children) pending.push(child);
    }
    target.append(template.content);
  }
}`;

function send(res: ServerResponse, body?: string): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(body === undefined ? 404 : 200, {
    ...security, Connection: "close", "Content-Length": body === undefined ? 0 : Buffer.byteLength(body),
    ...(body === undefined ? {} : { "Content-Type": "text/html; charset=utf-8" }),
  }).end(body);
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    const ready = () => { server.off("error", failed); resolve(); };
    const failed = (error: unknown) => { server.off("listening", ready); reject(error); };
    server.once("error", failed).once("listening", ready);
    try { server.listen(0, product.host); }
    catch (error) { server.off("error", failed); failed(error); }
  });
}

export function createStageSandbox(): {
  issue(card: StageCard, theme?: Theme): Promise<StageCardSandboxView>;
  revoke(cardId: string): void;
  close(): Promise<void>;
} {
  const tickets = new Map<string, Ticket>();
  const pending = new Set<Issuance>();
  const sockets = new Map<Socket, string | null>();
  let server: Server | undefined;
  let starting: Promise<string> | undefined;
  let closing: Promise<void> | undefined;
  let authority = "";
  let closed = false;

  function forget(token: string): void {
    const ticket = tickets.get(token);
    if (!ticket) return;
    clearTimeout(ticket.timer);
    tickets.delete(token);
    for (const [socket, serving] of sockets) if (serving === token) socket.destroy();
  }

  function revoke(cardId: string): void {
    for (const issuance of pending) if (issuance.cardId === cardId) issuance.revoked = true;
    for (const [token, ticket] of tickets) if (ticket.cardId === cardId) forget(token);
  }

  function get(req: IncomingMessage, res: ServerResponse): void {
    const headers = req.headersDistinct;
    const length = headers["content-length"];
    if (closed || !authority || req.httpVersion !== "1.1" || req.method !== "GET" ||
        headers.host?.length !== 1 || headers.host[0] !== authority || headers.upgrade ||
        headers.connection?.some(value => value.split(",").some(item => item.trim().toLowerCase() === "upgrade")) ||
        headers.expect || headers["transfer-encoding"] || (length && (length.length !== 1 || length[0] !== "0"))) return send(res);
    const route = /^\/stage\/([0-9a-f]{64})$/.exec(req.url ?? "");
    const token = route && route[0] === req.url ? route[1] : undefined;
    const ticket = token && tickets.get(token);
    if (!token || !ticket) return send(res);
    if (Date.now() >= ticket.expiresAt) { forget(token); return send(res); }
    sockets.set(req.socket, token);
    try { send(res, documentFor(ticket)); }
    catch { res.destroy(); }
  }

  function openServer(): Server {
    const listener = createServer({ maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 5000,
      connectionsCheckingInterval: 1000, requireHostHeader: false, shouldUpgradeCallback: () => false }, get);
    listener.maxHeadersCount = 0; // Inspect every field within maxHeaderSize, even duplicate Host.
    listener.maxConnections = 64;
    listener.maxRequestsPerSocket = 1;
    listener.setTimeout(5000, socket => socket.destroy());
    listener.on("checkContinue", (_, res) => send(res));
    listener.on("checkExpectation", (_, res) => send(res));
    listener.on("clientError", (_, socket) => socket.destroy());
    listener.on("connect", (_, socket) => socket.destroy());
    listener.on("upgrade", (_, socket) => socket.destroy());
    listener.on("connection", socket => {
      sockets.set(socket, null);
      socket.on("error", () => socket.destroy()).once("close", () => sockets.delete(socket));
      if (closed || !authority) socket.destroy();
    });
    listener.on("error", () => { if (authority) void close(); });
    return listener;
  }

  async function stop(listener: Server): Promise<void> {
    const drained = [...sockets.keys()].map(socket => new Promise<void>(resolve => socket.once("close", () => resolve())));
    const stopped = new Promise<void>(resolve => listener.close(() => resolve()));
    for (const socket of sockets.keys()) socket.destroy();
    await Promise.all([stopped, ...drained]);
  }

  async function bind(listener: Server): Promise<string> {
    for (let attempt = 0; attempt < maxBindAttempts && !closed; ++attempt) {
      try {
        await listen(listener);
        const address = listener.address();
        if (!closed && address && typeof address !== "string" && address.address === product.host &&
            address.port >= 1024 && validPort(address.port)) {
          listener.unref();
          authority = `${product.host}:${address.port}`;
          return authority;
        }
      } catch { /* Try another ephemeral bind without exposing transport details. */ }
      await stop(listener);
    }
    throw unavailable();
  }

  function originAuthority(): Promise<string> {
    if (starting) return starting;
    const listener = openServer();
    server = listener;
    starting = bind(listener).catch((error: unknown) => {
      starting = undefined;
      server = undefined;
      throw error;
    });
    return starting;
  }

  async function issue(card: StageCard, theme: Theme = "dark"): Promise<StageCardSandboxView> {
    if (closed) throw unavailable();
    if (!card || typeof card !== "object") throw invalidCard();
    if (card.kind !== "prototype") throw new RuntimeError("stage_card_not_prototype", "bad_request");
    if (theme !== "dark" && theme !== "light") throw new RuntimeError("stage_sandbox_invalid_theme", "bad_request");
    const { id: cardId, revision, spec } = card;
    if (!spec || typeof spec !== "object" || typeof cardId !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/.test(cardId) ||
        !Number.isSafeInteger(revision) || revision < 1) throw invalidCard();
    const { html, css, js } = spec;
    if (!validSource(html, 96 * 1024, true) || (css !== undefined && !validSource(css, 32 * 1024)) ||
        (js !== undefined && !validSource(js, 32 * 1024))) throw invalidCard();
    const now = Date.now();
    for (const [token, ticket] of tickets) if (ticket.expiresAt <= now) forget(token);
    if (tickets.size + pending.size >= maxTickets) throw new RuntimeError("stage_sandbox_capacity", "busy");
    const issuance = { cardId, revoked: false };
    pending.add(issuance);
    try {
      const bound = await originAuthority();
      if (closed) throw unavailable();
      if (issuance.revoked) throw new RuntimeError("stage_sandbox_revoked", "stale_version");
      let token: string;
      try { token = randomBytes(32).toString("hex"); }
      catch { throw unavailable(); }
      if (tickets.has(token)) throw unavailable();
      const expiresAt = Date.now() + lifetime;
      const timer = setTimeout(() => forget(token), lifetime).unref();
      tickets.set(token, { cardId, revision, theme, spec: { html, ...(css === undefined ? {} : { css }), ...(js === undefined ? {} : { js }) }, expiresAt, timer });
      return { cardId, revision, url: `http://${bound}/stage/${token}`, expiresAt };
    } finally {
      pending.delete(issuance);
    }
  }

  function close(): Promise<void> {
    if (closing) return closing;
    closed = true;
    authority = "";
    for (const token of tickets.keys()) forget(token);
    closing = (async () => {
      // Do not close an unbound server while listen() is still outstanding.
      await starting?.catch(() => undefined);
      if (server) await stop(server);
      server = undefined;
      starting = undefined;
    })();
    return closing;
  }

  return { issue, revoke, close };
}

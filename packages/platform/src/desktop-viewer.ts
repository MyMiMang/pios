import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { PRODUCT_MANIFEST as product, validPort, type DesktopView } from "../../contracts/src/index.ts";
import { DesktopKasm, singleHeader, websocketAccept, websocketHeaders } from "./desktop-kasm.ts";

const lifetime = 120_000;
const token = () => randomBytes(32).toString("hex");
const unavailable = () => Error("desktop_viewer_unavailable");
const js = "text/javascript; charset=utf-8";
const security = {
  "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

type Grant = { launch: string; takenOver: boolean; expiresAt: number; timer: NodeJS.Timeout; used: boolean };
type Viewer = { issue(): DesktopView; revoke(takenOver: boolean): void; close(): Promise<void> };

function assets() {
  const html = readFileSync(new URL("../assets/desktop-viewer.html", import.meta.url), "utf8");
  const [before, after, ...more] = html.split("__PIOS_DESKTOP_CONFIG__");
  if (!before?.endsWith('<script id="pios-desktop-config" type="application/json">') ||
      !after?.startsWith("</script>") || more.length) throw unavailable();
  return {
    before, after, viewer: readFileSync(new URL("../assets/desktop-viewer.js", import.meta.url)),
    rfb: readFileSync(new URL("../assets/desktop-rfb.js", import.meta.url)),
  };
}

async function bind(server: Server, parent: string) {
  for (;;) {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject).listen(0, product.host, () => { server.off("error", reject); resolve(); });
    });
    const addr = server.address();
    if (addr && typeof addr !== "string" && addr.address === product.host && addr.port >= 1024 && validPort(addr.port)) {
      const authority = product.host + ":" + addr.port;
      if (parent !== "http://" + authority) return authority;
    }
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

function send(res: ServerResponse, status: number, body: Buffer | string = "", type = js, policy?: string) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    ...security, Connection: "close", "Content-Length": Buffer.byteLength(body),
    ...(body.length ? { "Content-Type": type } : {}), ...(policy ? { "Content-Security-Policy": policy } : {}),
  }).end(body);
}

function deny(socket: Duplex, status = 404) {
  if (socket.destroyed || socket.writableEnded) return;
  const reason = status === 502 ? "Bad Gateway" : status === 410 ? "Gone" : "Not Found";
  socket.end(["HTTP/1.1 " + status + " " + reason, "Connection: close", "Content-Length: 0",
    ...Object.entries(security).map(([key, value]) => key + ": " + value), "", ""].join("\r\n"), () => socket.destroy());
}

export async function createDesktopViewer(config: {
  launch: string; vncPort: number; vncPw: string; cert: string; fingerprint: string; platform: string;
}, fixture?: { parentOrigin?: string; sha256?: string; now?: () => number }): Promise<Viewer> {
  if (!config.launch || (fixture !== undefined && process.env[product.envPrefix + "OFFLINE"] !== "1")) throw unavailable();
  let parent = process.platform === "win32" ? product.windowsOrigin : product.desktopOrigin;
  if (fixture?.parentOrigin !== undefined) {
    const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(fixture.parentOrigin);
    if (!match || Number(match[1]) < 1024 || !validPort(Number(match[1]))) throw unavailable();
    parent = fixture.parentOrigin;
  }
  const kasm = new DesktopKasm(config, fixture?.sha256);
  try {
    // The server closures must not retain the caller's config, fixture or boot credentials.
    return await listen(config.launch, kasm, parent, fixture?.now ?? Date.now);
  } catch {
    await kasm.close();
    throw unavailable();
  }
}

async function listen(launch: string, kasm: DesktopKasm, parent: string, now: () => number): Promise<Viewer> {
  const files = assets();
  const tickets = new Map<string, Grant>(), sessions = new Map<string, Grant>();
  const clients = new Set<Duplex>();
  let takenOver = false, closed = false, closing: Promise<void> | undefined;
  let authority = "", origin = "";

  function grant(map: Map<string, Grant>, id: string) {
    const timer = setTimeout(() => map.delete(id), lifetime).unref();
    const entry = { launch, takenOver, expiresAt: now() + lifetime, timer, used: false };
    map.set(id, entry);
    return entry;
  }
  function remove(map: Map<string, Grant>, id: string) {
    clearTimeout(map.get(id)?.timer);
    map.delete(id);
  }
  function live(map: Map<string, Grant>, id: string) {
    const entry = map.get(id);
    if (!entry) return undefined;
    if (!closed && entry.launch === launch && entry.takenOver === takenOver && now() < entry.expiresAt) return entry;
    remove(map, id);
    return undefined;
  }
  function valid(req: IncomingMessage) {
    return !closed && !!authority && req.method === "GET" && req.httpVersion === "1.1" &&
      singleHeader(req, "host") === authority && !req.headersDistinct.expect && !req.headersDistinct["transfer-encoding"] &&
      (!req.headersDistinct["content-length"] || singleHeader(req, "content-length") === "0");
  }

  async function get(req: IncomingMessage, res: ServerResponse) {
    const raw = req.url ?? "";
    if (!valid(req) || req.headersDistinct.upgrade) return send(res, 404);
    // An iframe navigation or a same-origin GET can omit Origin. Never accept a different supplied origin.
    const ticket = /^\/view\/([0-9a-f]{64})$/.exec(raw)?.[1];
    if (req.headersDistinct.origin && singleHeader(req, "origin") !== (ticket ? parent : origin)) return send(res, 404);
    if (ticket) {
      const access = live(tickets, ticket);
      if (!access) return send(res, 410);
      remove(tickets, ticket);
      const id = token(), root = "/session/" + id, websocketPath = root + "/websockify";
      grant(sessions, id);
      const config = JSON.stringify({ parentOrigin: parent, assetsBase: root + "/guest", websocketPath,
        takenOver: access.takenOver }).replaceAll("<", "\\u003c");
      const policy = "default-src 'none'; script-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; " +
        "frame-ancestors " + parent + "; connect-src ws://" + authority;
      return send(res, 200, files.before + config + files.after, "text/html; charset=utf-8", policy);
    }
    if (raw === "/view/desktop-viewer.js") return send(res, 200, files.viewer);
    const route = /^\/session\/([0-9a-f]{64})\/guest\/core\/(rfb|kasm)\.js$/.exec(raw);
    const id = route?.[1];
    if (!id) return send(res, 404);
    const access = live(sessions, id);
    if (!access) return send(res, 410);
    if (route?.[2] === "rfb") return send(res, 200, files.rfb);
    const script = await kasm.script();
    if (live(sessions, id) !== access) return send(res, 410);
    send(res, 200, script);
  }

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const id = /^\/session\/([0-9a-f]{64})\/websockify$/.exec(req.url ?? "")?.[1];
    const key = singleHeader(req, "sec-websocket-key");
    if (!id || !valid(req) || singleHeader(req, "origin") !== origin || !websocketHeaders(req) ||
        singleHeader(req, "sec-websocket-version") !== "13" || !key || !/^[A-Za-z0-9+/]{22}==$/.test(key) ||
        Buffer.from(key, "base64").toString("base64") !== key) return deny(socket);
    const access = live(sessions, id);
    if (!access || access.used) return deny(socket, 410);
    access.used = true; // Claim before dialing, including when the handshake later fails.
    const controller = new AbortController();
    let upstream: Duplex | undefined;
    const stop = () => {
      if (sessions.get(id) === access) remove(sessions, id);
      controller.abort();
      upstream?.destroy();
      socket.destroy();
    };
    socket.pause();
    socket.once("close", stop).once("end", stop).once("error", stop);
    const opened = await kasm.open(access.takenOver, controller.signal);
    upstream = opened.stream;
    if (socket.destroyed || upstream.destroyed || controller.signal.aborted || live(sessions, id) !== access) return stop();
    upstream.once("close", stop).once("end", stop).once("error", stop);
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade",
      "Sec-WebSocket-Protocol: binary", "Sec-WebSocket-Accept: " + websocketAccept(key),
      ...Object.entries(security).map(([name, value]) => name + ": " + value), "", ""].join("\r\n"));
    // Both HTTP parsers may already have read frame bytes. Pipe the buffered data with backpressure too.
    if (head.length) socket.unshift(head);
    if (opened.head.length) upstream.unshift(opened.head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  }

  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 5000,
    connectionsCheckingInterval: 1000, requireHostHeader: false }, (req, res) => {
    void get(req, res).catch(() => send(res, 502));
  });
  server.maxHeadersCount = 0; // Inspect all fields within maxHeaderSize, including duplicate Host and Origin.
  server.on("connection", socket => {
    clients.add(socket);
    socket.on("error", () => socket.destroy()).once("close", () => clients.delete(socket));
    if (closed) socket.destroy();
  });
  server.on("checkContinue", (_, res) => send(res, 404));
  server.on("checkExpectation", (_, res) => send(res, 404));
  server.on("clientError", (_, socket) => deny(socket));
  server.on("connect", (_, socket) => deny(socket));
  server.on("upgrade", (req, socket, head) => { void upgrade(req, socket, head).catch(() => deny(socket, 502)); });
  authority = await bind(server, parent);
  origin = "http://" + authority;

  function revoke(next: boolean) {
    takenOver = next === true;
    for (const map of [tickets, sessions]) {
      for (const grant of map.values()) clearTimeout(grant.timer);
      map.clear();
    }
    for (const socket of clients) socket.destroy();
    kasm.revoke();
  }
  return {
    issue() {
      if (closed) throw unavailable();
      const id = token(), { expiresAt, takenOver } = grant(tickets, id);
      return { url: origin + "/view/" + id, expiresAt, takenOver };
    },
    revoke,
    close() {
      if (closing) return closing;
      closed = true;
      const drained = Array.from(clients, socket => new Promise<void>(resolve => socket.once("close", () => resolve())));
      revoke(false);
      const stopped = new Promise<void>(resolve => server.close(() => resolve()));
      closing = Promise.all([stopped, kasm.close(), ...drained]).then(() => undefined);
      return closing;
    },
  };
}

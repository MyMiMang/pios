// Offline test peer, not a browser. Run the production CDP expressions on a small deterministic DOM.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { basename, join } from "node:path";
import { createContext, runInContext } from "node:vm";

const mode = basename(process.argv[1], ".mjs");
const dir = process.argv.find(arg => arg.startsWith("--user-data-dir="))?.split("=").slice(1).join("=");
if (!dir || dir !== process.cwd() || dir !== process.env.HOME) process.exit(99);
const audit = (kind, data = {}) => appendFileSync(join(dir, "fixture.jsonl"), JSON.stringify({ kind, pid: process.pid, ...data }) + "\n");
const visible = !process.argv.includes("--headless=new");
audit("start", { argv: process.argv.slice(2), visible, home: process.env.HOME, tmp: process.env.TMPDIR,
  leaked: ["HTTP_PROXY", "HTTPS_PROXY", "NODE_OPTIONS", "SSH_AUTH_SOCK"].some(k => k in process.env) });
if (mode === "stubborn") {
  const child = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});" +
    "require('fs').writeFileSync('child.pid',String(process.pid));setInterval(()=>{},500)"],
  { cwd: dir, env: { HOME: dir }, stdio: "ignore" });
  child.unref();
}
const marker = join(dir, "user-location");
if (mode === "manual" && visible) {
  setInterval(() => { if (existsSync(join(dir, "close-window"))) process.exit(0); }, 20);
}
let world, document, location, buttons, context = 0;

function load(href) {
  ++context;
  const path = new URL(href).pathname;
  location = { href };
  class Control {
    constructor(tagName, text, attrs = {}) {
      this.tagName = tagName; this.innerText = text; this.attrs = attrs; this.dataset = {};
      this.isConnected = true; this.ownerDocument = document; this.hidden = false;
    }
    closest() { return null; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    matches(selector) { return selector.startsWith("a,button") ? this.tagName === "BUTTON" : true; }
    getClientRects() { return [1]; }
    click() { audit("click", { label: this.innerText }); document.title = "已点击"; }
    focus() {
      document.activeElement = this;
      if (path === "/challenge-on-focus") this.attrs.autocomplete = "one-time-code";
    }
    dispatchEvent(event) { audit("field", { event: event.type, length: this.length }); }
  }
  class HTMLInputElement extends Control {
    constructor(type, name, attrs) {
      super("INPUT", "", { name, "aria-label": name, ...attrs });
      this.type = type;
    }
    get value() { throw Error("No field may be read"); }
    set value(text) { this.length = text.length; document.title = "已填写"; }
  }
  class HTMLTextAreaElement extends HTMLInputElement {}
  document = { title: "页面标题", activeElement: null };
  const normal = new HTMLInputElement("text", "正文");
  const hidden = new Control("A", "隐藏项"); hidden.hidden = true;
  buttons = [hidden, new Control("BUTTON", "确认"), normal, new Control("TEXTAREA", "正文")];
  if (path === "/unicode") {
    document.title = "甲".repeat(511) + "🌍";
    buttons[1].innerText = "乙".repeat(159) + "🌍";
  }
  const frames = [];
  if (path === "/login") buttons.push(new HTMLInputElement("password", "私人内容"));
  if (path === "/mfa") buttons.push(new HTMLInputElement("text", "短信", { autocomplete: "one-time-code" }));
  if (path === "/current") buttons.push(new HTMLInputElement("text", "姓名", { autocomplete: "current-password" }));
  if (path === "/many") for (let i = 0; i < 180; i++) buttons.push(new Control("BUTTON", String(i)));
  if (["/turnstile", "/recaptcha", "/hcaptcha", "/challenge"].includes(path))
    frames.push(new Control("IFRAME", "", { src: path }));
  document.querySelectorAll = selector => selector === "iframe" ? frames :
    selector.startsWith("input,textarea") ? buttons.filter(el => el.tagName === "INPUT") : buttons;
  world = createContext({ document, location, HTMLInputElement, HTMLTextAreaElement, Event,
    getComputedStyle: () => ({ opacity: "1", display: "block" }) }, { codeGeneration: { strings: false, wasm: false } });
  audit("load", { href, visible });
}
function evaluate(params) {
  if (params.contextId !== context || !params.returnByValue) throw Error("Wrong context");
  if (visible && params.expression === "location.href" && existsSync(marker)) location.href = readFileSync(marker, "utf8");
  if (params.userGesture && location.href.endsWith("/replace")) {
    buttons[1].isConnected = false;
    buttons[2].dataset.piosRef = "el-1";
  }
  if (params.userGesture && location.href.endsWith("/become-sensitive")) buttons[2].type = "password";
  const value = runInContext(params.expression, world, { timeout: 500 });
  return { result: { type: typeof value, value } };
}

function send(socket, msg) {
  const payload = Buffer.from(JSON.stringify(msg));
  const header = payload.length < 126 ? Buffer.from([129, payload.length]) :
    Buffer.from([129, 126, payload.length >> 8, payload.length & 255]);
  socket.write(Buffer.concat([header, payload]));
}
function message(socket, { id, method, params }) {
  const reply = result => send(socket, { id, result });
  const event = (method, params = {}) => send(socket, { method, params });
  switch (method) {
    case "Page.enable": case "Page.setDownloadBehavior": return reply({});
    case "Fetch.enable": audit(method, { patterns: params.patterns }); return reply({});
    case "Page.getFrameTree": return reply({ frameTree: { frame: { id: "top" } } });
    case "Page.createIsolatedWorld":
      delete world.__piosPage;
      audit("world", { context });
      return reply({ executionContextId: context });
    case "Page.navigate": {
      if (params.url.endsWith("/disconnect")) return socket.destroy();
      load(params.url);
      if (params.url.endsWith("/stall")) return;
      event("Page.frameNavigated", { frame: { id: "top" } });
      event("Page.domContentEventFired");
      event("Fetch.requestPaused", { requestId: "redirect", request: { url: "https://blocked.invalid/" } });
      event("Fetch.requestPaused", { requestId: "local", request: { url: params.url } });
      if (params.url.endsWith("/assets")) {
        const data = "data:image/png;base64,AA==", blob = "blob:http://127.0.0.1:32209/asset";
        for (const [requestId, resourceType, url] of [
          ["image", "Image", data], ["font", "Font", "data:font/woff2;base64," + "A".repeat(4096)],
          ["media", "Media", blob], ["data-doc", "Document", data], ["blob-doc", "Document", blob],
          ["untyped", undefined, data], ["file-image", "Image", "file:///private.png"],
          ["file-doc", "Document", "file:///private.html"], ["internal", "Image", "chrome://settings/"],
          ["external", "Image", "https://blocked.invalid/data:asset"], ["invalid-port", "Image", "http://127.0.0.1:0/"],
          ["debugger", "Image", "http://127.0.0.1:" + port + "/json/list"],
        ]) event("Fetch.requestPaused", { requestId, resourceType, request: { url } });
      }
      return reply({ frameId: "top", loaderId: "l" });
    }
    case "Fetch.continueRequest": case "Fetch.failRequest":
      audit(method, { requestId: params.requestId, errorReason: params.errorReason }); return reply({});
    case "Runtime.evaluate":
      try { return reply(evaluate(params)); }
      catch (e) { audit("exception", { error: e.message }); return reply({ exceptionDetails: {} }); }
    case "Browser.close":
      audit("graceful");
      reply({});
      return setImmediate(() => process.exit(0));
    default: send(socket, { id, error: { code: -32601 } });
  }
}
let port;
const server = createServer((req, res) => {
  if (req.url !== "/json/list") return res.writeHead(404).end();
  const endpoint = "ws://127.0.0.1:" + (mode === "foreign" ? 1 : port) + "/devtools/page/PAGE";
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify([
    { type: "worker" }, { type: "page", url: "about:blank", webSocketDebuggerUrl: endpoint },
  ]));
});
server.on("upgrade", (req, socket) => {
  if (req.url !== "/devtools/page/PAGE") return socket.destroy();
  const key = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + key + "\r\n\r\n");
  let stash = Buffer.alloc(0);
  socket.on("error", () => {});
  socket.on("data", data => {
    stash = Buffer.concat([stash, data]);
    while (stash.length >= 2) {
      if ((stash[0] & 15) === 8) { socket.end(Buffer.from([136, 0])); return; }
      if (stash[0] !== 129 || !(stash[1] & 128)) return socket.destroy();
      const short = stash[1] & 127;
      const offset = short < 126 ? 2 : short === 126 ? 4 : 10;
      if (stash.length < offset + 4) return;
      const size = short < 126 ? short : short === 126 ? stash.readUInt16BE(2) : Number(stash.readBigUInt64BE(2));
      if (stash.length < offset + 4 + size) return;
      const body = stash.subarray(offset + 4, offset + 4 + size);
      for (let i = 0; i < body.length; i++) body[i] ^= stash[offset + i % 4];
      stash = stash.subarray(offset + 4 + size);
      message(socket, JSON.parse(body.toString()));
    }
  });
});
server.listen(0, "127.0.0.1", () => {
  port = server.address().port;
  process.stderr.write("DevTools listen");
  setTimeout(() => process.stderr.write("ing on ws://127.0.0.1:" + port + "/devtools/browser/PARENT\n"), 8);
});

// Offline only. KASM_MODULE points to the read-only, extracted arm64 ES module.
// Use existing PW_CORE and PLAYWRIGHT_BROWSERS_PATH. No image, sidecar or accounts.
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { validPort } from "../packages/contracts/src/product.ts";

const expectedHash = "7cd8a81a91c7a19c7eca5e88445d45c858377d6d15955c3e185e9672fd27b04c";
const temp = resolve(".local/m13-rfb/tmp");
mkdirSync(temp, { recursive: true, mode: 0o700 });
process.env.TMPDIR = process.env.TMP = process.env.TEMP = temp;
const require = createRequire(import.meta.url);
const core = require.resolve(process.env.PW_CORE || "playwright-core");
const { chromium } = require(core);
// The existing Playwright cache bundles its WS server. Never install or download one.
const { wsServer: WebSocketServer } = require(resolve(dirname(core), "lib/utilsBundle.js"));
const readAsset = name => readFileSync(resolve("packages/platform/assets", name), "utf8");
const html = readAsset("desktop-viewer.html");
const viewer = readAsset("desktop-viewer.js");
const adapter = readAsset("desktop-rfb.js");
const ready = "pios.desktop.ready";
const offline = "pios.desktop.disconnected";
const randomId = () => randomBytes(32).toString("base64url");
const servers = [];
const sessions = [];
const totals = { unexpected: 0, otherSockets: 0, storage: 0, cookies: 0, referrers: 0,
  outside: 0, violations: 0, errors: 0, diagnostics: 0, extraMessages: 0 };
let upstream, browser, page, cdp, childContext, parentOrigin, origin, current;
let step = "verify local input";
function pass(label) { console.log("PASS", label); }

async function waitUntil(ok, label) {
  const deadline = Date.now() + 4000;
  while (!(await ok())) {
    if (Date.now() >= deadline) throw Error(label);
    await pause(15);
  }
}

async function listen(respond) {
  const server = createServer((req, res) => {
    const send = (type, body, code = 200) => {
      res.writeHead(code, {
        "Cache-Control": "no-store", "Content-Type": type + "; charset=utf-8",
        "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
        "Permissions-Policy": "camera=(), microphone=(), clipboard-read=(), clipboard-write=()",
      });
      res.end(body);
    };
    if (req.headers.authorization || req.headers.cookie) totals.cookies++;
    if (req.headers.referer) totals.referrers++;
    if (req.method !== "GET" || req.headers.host !== server.address().address + ":" + server.address().port) {
      totals.unexpected++;
      return send("text/plain", "", 403);
    }
    respond(req, res, send);
  });
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  servers.push(server);
  assert.ok(validPort(server.address().port));
  return "http://127.0.0.1:" + server.address().port;
}

function serve(req, res, send) {
  const s = current;
  if (s && req.url === s.route && !s.served) {
    s.served = true;
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; img-src data:; " +
      "base-uri 'none'; form-action 'none'; frame-ancestors " + parentOrigin + "; connect-src " + s.url);
    const config = JSON.stringify({
      parentOrigin, assetsBase: s.prefix + "/guest", websocketPath: s.prefix + "/websockify",
      takenOver: s.take,
    }).replaceAll("<", "\\u003c");
    return send("text/html", html.replace("__PIOS_DESKTOP_CONFIG__", () => config));
  }
  if (req.url === "/view/desktop-viewer.js") return send("text/javascript", viewer);
  if (s && req.url === s.prefix + "/guest/core/rfb.js") {
    s.adapters++;
    return send("text/javascript", adapter);
  }
  if (s && req.url === s.prefix + "/guest/core/kasm.js") {
    s.modules++;
    return send("text/javascript", upstream);
  }
  totals.unexpected++;
  send("text/plain", "", 404);
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
const version = Buffer.from("RFB 003.008\n");
function upgrade(req, socket, head) {
  const s = current;
  socket.on("error", () => { totals.errors++; });
  if (!s?.served || s.peer || req.url !== s.prefix + "/websockify" || req.headers.origin !== origin
    || "http://" + req.headers.host !== origin || req.headers["sec-websocket-protocol"] !== "binary"
    || req.headers.cookie || req.headers.authorization || req.headers.referer) {
    totals.otherSockets++;
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, peer => {
    s.peer = peer;
    peer.on("close", () => { s.closed = true; });
    peer.on("error", () => { totals.errors++; });
    peer.on("message", (bytes, binary) => {
      try {
        assert.ok(binary);
        if (s.phase === 0) {
          assert.ok(bytes.equals(version));
          peer.send(Buffer.of(1, 1)); // Only this synthetic RFB 3.8 fixture has no authentication.
        } else if (s.phase === 1) {
          assert.ok(bytes.equals(Buffer.of(1)));
          peer.send(Buffer.alloc(4));
        } else if (s.phase === 2) {
          assert.ok(bytes.equals(Buffer.of(1))); // Shared client. Hold ServerInit until the test allows it.
        } else {
          assert.ok(s.started);
          const type = bytes[0];
          s.types.push(type);
          if (type === 2) {
            const count = bytes.readUInt16BE(2);
            assert.equal(bytes.length, 4 + count * 4);
            s.encodings = Array.from({ length: count }, (_, i) => bytes.readInt32BE(4 + i * 4));
            for (const code of [3231835598 | 0, -309, -308, -1997, -1886, -261]) {
              assert.ok(!s.encodings.includes(code));
            }
          } else if (type === 4 && bytes.length === 8) s.keys.push([bytes[1], bytes.readUInt32BE(4)]);
          else if (type === 5 && bytes.length === 11) {
            s.mouse.push([bytes.readUInt16BE(1), bytes.readUInt16BE(3), bytes.readUInt16BE(5)]);
          } else if (![0, 2, 3].includes(type)) totals.unexpected++;
        }
        s.phase++;
      } catch {
        totals.errors++;
        peer.close();
      }
    });
    if (!s.manual) peer.send(version);
  });
}

async function setup() {
  upstream = readFileSync(process.env.KASM_MODULE);
  assert.equal(createHash("sha256").update(upstream).digest("hex"), expectedHash);
  pass("Pinned module digest checked before starting loopback servers");
  parentOrigin = await listen((req, res, send) => {
    if (req.url !== "/") return send("text/plain", "", 204);
    send("text/html", '<!doctype html><html lang="zh-CN"><title>离线测试</title>' +
      '<button id="before">前</button><main></main><button id="after">后</button></html>');
  });
  origin = await listen(serve);
  servers[1].on("upgrade", upgrade);
  browser = await chromium.launch({
    headless: true,
    args: ["--disable-background-networking", "--disable-sync", "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
  });
  page = await browser.newPage({ viewport: { width: 1000, height: 640 }, serviceWorkers: "block" });
  page.setDefaultTimeout(4500);
  page.on("pageerror", () => totals.errors++);
  page.on("console", msg => {
    if (msg.type() === "error") totals.errors++;
    if (/\/view\/|\/session\/|websockify|fixture-private/.test(msg.text())) totals.diagnostics++;
  });
  page.on("popup", p => { totals.unexpected++; void p.close(); });
  page.on("download", () => totals.unexpected++);
  page.on("worker", () => totals.unexpected++);
  page.on("websocket", ws => {
    if (ws.url() !== current?.url || ++current.sockets !== 1) totals.otherSockets++;
  });
  await page.route("**/*", route => {
    if ([parentOrigin, origin].includes(new URL(route.request().url()).origin)) return route.continue();
    totals.outside++;
    return route.abort();
  });

  // Observe the isolated browser as-is. No hooks into built-ins, events or guest source.
  cdp = await page.context().newCDPSession(page);
  cdp.on("Runtime.executionContextCreated", ({ context }) => {
    if (context.origin === origin && context.auxData?.isDefault) childContext = context.id;
  });
  cdp.on("Log.entryAdded", ({ entry }) => {
    if (entry.source === "security" && entry.level === "error") totals.violations++;
  });
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("DOMStorage.enable");
  for (const suffix of ["Added", "Updated", "Removed", "sCleared"]) {
    cdp.on("DOMStorage.domStorageItem" + suffix, () => totals.storage++);
  }

  await page.goto(parentOrigin);
  await page.evaluate(expected => {
    const main = document.querySelector("main");
    window.addEventListener("message", event => {
      const frame = main.querySelector("iframe");
      const kind = event.data?.kind;
      if (event.source !== frame?.contentWindow || event.origin !== expected || event.ports.length
        || Object.keys(event.data ?? {}).length !== 1
        || !["pios.desktop.ready", "pios.desktop.disconnected"].includes(kind)) {
        main.dataset.unexpected = "1";
        return;
      }
      main.dataset.signals += kind + ";";
    });
  }, origin);
}

async function load(take, manual = false) {
  const prefix = "/session/" + randomId();
  const s = current = { take, manual, prefix, route: "/view/" + randomId(),
    url: origin.replace("http:", "ws:") + prefix + "/websockify",
    types: [], keys: [], mouse: [], phase: 0, sockets: 0, modules: 0, adapters: 0 };
  sessions.push(s);
  childContext = undefined;
  await page.evaluate(src => {
    const frame = document.createElement("iframe");
    frame.referrerPolicy = "no-referrer";
    frame.sandbox.add("allow-scripts", "allow-same-origin");
    frame.width = "640";
    frame.height = "360";
    frame.title = "助理电脑画面";
    frame.src = src;
    const main = document.querySelector("main");
    main.dataset.signals = "";
    main.replaceChildren(frame);
    document.getElementById("before").focus();
  }, origin + s.route);
  s.frame = await (await page.locator("iframe").elementHandle()).contentFrame();
  await waitUntil(() => manual ? s.peer : s.phase === 3, "handshake");
  assert.equal(s.adapters, 1);
  assert.equal(s.modules, 1);
  assert.equal(s.sockets, 1);
  assert.equal(await page.locator("main").getAttribute("data-signals"), "");
  assert.ok(await s.frame.evaluate(() => {
    const input = document.querySelector("#desktop textarea");
    return document.getElementById("desktop").inert && input?.id === "noVNC_keyboardinput"
      && input.hidden && !input.name && !input.spellcheck && input.autocomplete === "off" && input.tabIndex === -1;
  }));
  return s;
}

async function signals(...list) {
  const expected = list.map(name => name + ";").join("");
  await page.waitForFunction(value => document.querySelector("main").dataset.signals === value, expected);
  const extra = await page.locator("main").getAttribute("data-unexpected");
  if (extra) totals.extraMessages++;
  assert.ok(!extra);
}

async function begin(s) {
  s.started = true;
  // ServerInit: 320x180, true-colour, little endian RGBX, no desktop name.
  s.peer.send(Buffer.of(1, 64, 0, 180, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0, 0, 0, 0, 0));
  await signals(ready);
  await waitUntil(() => s.types.length >= 3, "initial formats");
  assert.deepEqual(s.types, [0, 2, 3]);
  assert.ok([0, 7, -224].every(code => s.encodings.includes(code)));
  assert.equal(await s.frame.evaluate(() => document.getElementById("desktop").inert), !s.take);
  // Two actual raw pixels plus LastRect. This must come through the module's decoder, not a DOM mock.
  s.peer.send(Buffer.of(0, 0, 0, 2,
    0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 0, 18, 76, 151, 0, 71, 38, 191, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 32));
  await waitUntil(() => s.frame.evaluate(() => {
    const canvas = document.querySelector("#desktop canvas");
    return canvas?.width === 320 && canvas.height === 180
      && String(canvas.getContext("2d").getImageData(0, 0, 2, 1).data) === "18,76,151,255,71,38,191,255";
  }), "decoded pixels");
  assert.ok(await page.evaluate(() => document.activeElement.id === "before"));
}

async function splitUpdate(s, tight) {
  // A fragment ending in the middle of a pixel, followed by the rest and LastRect.
  const rgb = tight ? [89, 36, 190] : [70, 123, 52];
  const update = Buffer.of(0, 0, 0, 2,
    0, 8, 0, 6, 0, 1, 0, 1, 0, 0, 0, tight ? 7 : 0,
    ...(tight ? [128, ...rgb] : [...rgb, 0]),
    0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 32);
  s.peer.send(update.subarray(0, 18));
  s.peer.send(update.subarray(18));
  await waitUntil(() => s.frame.evaluate(color => {
    const canvas = document.querySelector("#desktop canvas");
    return canvas && String(canvas.getContext("2d").getImageData(8, 6, 1, 1).data) === color;
  }, [...rgb, 255].join(",")), "split update");
}

async function verifyResources(s) {
  assert.ok(childContext);
  for (const type of ["RTCPeerConnection", "RTCDataChannel"]) {
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: type + ".prototype", contextId: childContext, objectGroup: "offline",
    });
    assert.ok(result.objectId);
    const { objects } = await cdp.send("Runtime.queryObjects", {
      prototypeObjectId: result.objectId, objectGroup: "offline",
    });
    const count = await cdp.send("Runtime.callFunctionOn", {
      objectId: objects.objectId, functionDeclaration: "function() {return this.length}", returnByValue: true,
    });
    assert.equal(count.result.value, 0);
  }
  await cdp.send("Runtime.releaseObjectGroup", { objectGroup: "offline" });
  assert.ok(await s.frame.evaluate(() => !localStorage.length && !sessionStorage.length
    && !document.cookie && !document.querySelector("iframe") && !document.referrer));
  assert.deepEqual(totals, Object.fromEntries(Object.keys(totals).map(k => [k, 0])));
}

async function disposed(s, ...expected) {
  await waitUntil(() => s.closed, "socket closed");
  await signals(...expected);
  assert.ok(await s.frame.evaluate(() => document.getElementById("desktop").inert
    && !document.querySelector("textarea, canvas") && document.getElementById("status").textContent.includes("已断开")));
  await verifyResources(s);
  await page.locator("iframe").evaluate(frame => frame.remove());
  assert.ok(s.frame.isDetached());
}

async function check() {
  step = "read-only handshake and pixels";
  const readOnly = await load(false);
  await begin(readOnly);
  pass("Real wrapper + pinned ESM + simulated RFB 3.8 peer: no ready on load, then decoded pixels");

  step = "split RAW and Tight";
  await splitUpdate(readOnly, false);
  await splitUpdate(readOnly, true);
  pass("Split RAW and Tight colours; negotiated no clipboard, power, multi-screen, UDP or QOI extensions");

  step = "read-only gestures";
  await readOnly.frame.evaluate(() => document.querySelector("#desktop canvas").focus());
  await page.locator("iframe").click({ position: { x: 120, y: 92 } });
  await page.keyboard.press("a");
  await page.evaluate(target => document.querySelector("iframe").contentWindow.postMessage({ takenOver: true }, target), origin);
  await pause(120);
  assert.equal(readOnly.keys.length + readOnly.mouse.length, 0);
  await verifyResources(readOnly);
  readOnly.peer.close();
  await disposed(readOnly, ready, offline);
  pass("Read-only does not send input or upgrade from a parent message; server close releases frame");

  step = "takeover handshake";
  const active = await load(true);
  await page.mouse.click(120, 92);
  await page.keyboard.press("a");
  assert.equal(active.mouse.length + active.keys.length, 0);
  assert.ok(await active.frame.evaluate(() => !document.activeElement.closest("#desktop")));
  await page.locator("#before").focus();
  await begin(active);
  step = "takeover click";
  const view = active.frame.locator("#desktop canvas");
  const box = await view.boundingBox();
  assert.ok(box && box.width === 640 && box.height === 360);
  for (const [button, mask] of [["left", 1], ["middle", 2], ["right", 4]]) {
    const start = active.mouse.length;
    await view.click({ button });
    await waitUntil(() => active.mouse.slice(start).some((m, i, all) => m[0] === mask && all[i + 1]?.[0] === 0),
      "button pair");
    const down = active.mouse.slice(start).find(m => m[0] === mask);
    assert.ok(Math.abs(down[1] - 160) <= 1 && Math.abs(down[2] - 90) <= 1);
  }
  assert.ok(await active.frame.evaluate(() => document.activeElement === document.querySelector("#desktop canvas")));
  step = "takeover keyboard";
  await page.keyboard.press("b");
  await waitUntil(() => active.keys.length === 2, "key pair");
  assert.deepEqual(active.keys, [[1, 98], [0, 98]]);
  await page.keyboard.press("Tab");
  await page.waitForFunction(() => document.activeElement.id === "after");
  assert.equal(active.keys.length, 2);
  pass("No pre-connect input; takeover produces actual scaled left/middle/right events and key down/up; Tab exits");

  step = "resize and privacy";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("iframe").evaluate(frame => { frame.width = "352"; frame.height = "198"; });
  await waitUntil(() => active.frame.evaluate(() => {
    const canvas = document.querySelector("#desktop canvas");
    return canvas.getBoundingClientRect().width === 352 && canvas.width === 320;
  }), "local scale");
  await view.click();
  await page.keyboard.press("c");
  await waitUntil(() => active.keys.length === 4, "after resize");
  // Plain and extended clipboard frames must not trigger sync. Leave enough time for the
  // default Kasm UDP timer (3s) to have fired if not disabled.
  active.peer.send(Buffer.of(3, 0, 0, 0, 0));
  active.peer.send(Buffer.of(0, 0, 3, 65));
  active.peer.send(Buffer.of(66, 67));
  active.peer.send(Buffer.of(3, 0, 0, 0, 255, 255, 255, 248, 1, 0, 0, 1, 0, 0, 0, 0));
  active.peer.send(Buffer.concat([Buffer.of(180, 1, 0, 0, 0, 1, 10), Buffer.from("text/plain"),
    Buffer.of(0, 0, 0, 3, 65, 66, 67)]));
  await splitUpdate(active, true);
  await pause(3100);
  await verifyResources(active);
  assert.equal(active.sockets, 1);
  assert.ok(active.types.every(type => [0, 2, 3, 4, 5].includes(type)));
  await signals(ready);
  pass("390px local scaling; no observed RTC peer, sync, printer relay, extra screens, storage or audio messages");

  step = "pagehide disposal";
  await active.frame.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  await disposed(active, ready, offline);
  pass("Pagehide closes the real socket once and removes the input, cursor and canvas");

  step = "bad protocol";
  const failed = await load(false, true);
  failed.peer.send(Buffer.from("RFB 123.456\n"));
  await disposed(failed, offline);
  pass("Rejected protocol closes without ready or a redial");

  step = "detach before init";
  const pending = await load(true);
  await page.locator("iframe").evaluate(frame => frame.remove());
  await waitUntil(() => pending.closed, "unmount");
  assert.ok(sessions.every(s => s.sockets === 1 && s.closed));
  assert.equal((await page.context().cookies()).length, 0);
  assert.ok(Object.values(totals).every(n => n === 0));
  pass("Unmount during handshake closes pending socket. No unexpected network, cookie, referrer or console output");
}

try {
  await setup();
  await check();
} catch (error) {
  const line = error.stack?.match(/desktop-rfb\.browser\.mjs:(\d+)/)?.[1];
  const reason = ["eval", "context", "detached", "closed", "undefined", "protocol", "navigation", "null"]
    .find(key => error.message.toLowerCase().includes(key));
  console.error("FAIL", step, error.name, reason, "line", line, totals);
  if (current) console.error("Handshake stage / outbound packet types:", current.phase, current.types.slice(0, 20));
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const s of sessions) s.peer?.terminate();
  wss.close();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

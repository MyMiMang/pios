// Run serially with an existing local Chromium and PW_CORE pointing to playwright-core.
// No container, upstream installation, real WebSocket, credentials or remote endpoints.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { build } from "vite";

const { chromium } = createRequire(import.meta.url)(process.env.PW_CORE || "playwright-core");
const assets = resolve("packages/platform/assets");
const template = readFileSync(resolve(assets, "desktop-viewer.html"), "utf8");
const script = readFileSync(resolve(assets, "desktop-viewer.js"), "utf8");
const slot = "__PIOS_DESKTOP_CONFIG__";
const ready = "pios.desktop.ready";
const offline = "pios.desktop.disconnected";
const token = () => randomBytes(32).toString("base64url");
const serialise = value => JSON.stringify(value).replaceAll("<", "\\u003c");
let phase = "startup";
const check = label => { phase = label; };
const pass = () => console.log("PASS", phase);
const counts = { outside: 0, sockets: 0, unexpected: 0, referrers: 0, cookies: 0, errors: 0, leaks: 0 };
const origins = [];
const servers = [];
let browser, page, child, consoleOrigin, viewerOrigin, parentModule, fixture, engine;

async function listen(handle) {
  const server = createServer((req, res) => {
    const send = (type, body, code = 200) => {
      res.writeHead(code, {
        "Content-Type": type + "; charset=utf-8", "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      });
      res.end(body);
    };
    handle(req, res, send);
  });
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  servers.push(server);
  const origin = "http://127.0.0.1:" + server.address().port;
  origins.push(origin);
  return origin;
}

function serveViewer(req, res, send) {
  if (req.headers.referer) counts.referrers++;
  if (req.headers.cookie || req.headers.authorization) counts.cookies++;
  res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; connect-src 'none'; " +
    "base-uri 'none'; frame-src 'none'; form-action 'none'; frame-ancestors " + consoleOrigin);
  if (req.url === "/peer") return send("text/html", "<!doctype html><title>peer</title>");
  if (req.url === "/view/desktop-viewer.js") return send("text/javascript", script);
  if (req.url === fixture.route) return send("text/html", template.replace(slot, () => fixture.raw));
  if (engine && req.url === engine.path) {
    engine.requests++;
    return engine.respond(send);
  }
  counts.unexpected++;
  send("text/plain", "", 404);
}

async function setup() {
  // Bundle the real parent component and validator without editing either one.
  const entry = resolve("apps/console/src/viewer-test-entry.js");
  const harness = `
    export { claimViewOrigin, screenSignal } from "./api/desktop-view.ts";
    import { DesktopScreen } from "./components/DesktopScreen.tsx";
    import { createRoot } from "react-dom/client";
    import { createElement } from "react";
    export function mountScreen(takenOver) {
      const root = createRoot(document.getElementById("mount"));
      const state = { takenOver, pending: null };
      const view = async () => {
        window.reads++;
        const url = window.views.shift();
        if (!url) throw Error("No ticket");
        return { url, expiresAt: Date.now() + 30000, takenOver: state.takenOver };
      };
      const run = cmd => { window.writes++; window.lastCommand = cmd; };
      const render = () => root.render(createElement(DesktopScreen, {
        actions: { status: { takenOver: state.takenOver }, demo: false, pending: state.pending, uncertain: false, view, run },
      }));
      render();
      const release = () => root.unmount();
      release.update = patch => { Object.assign(state, patch); render(); };
      return release;
    }
  `;
  const out = await build({
    root: resolve("apps/console"), configFile: false, cacheDir: resolve(process.env.TMPDIR || ".local/m13-viewer", "vite"),
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [{
      name: "offline-viewer-parent", enforce: "pre",
      resolveId(id) { if (id === entry) return id; },
      load(id) { if (id === entry) return harness; },
    }],
    logLevel: "silent", build: {
      write: false, minify: false,
      lib: { entry, formats: ["es"], fileName: "parent" },
    },
  });
  const chunks = [out].flat().flatMap(item => item.output);
  assert.equal(chunks.length, 1);
  parentModule = chunks[0].code;
  consoleOrigin = await listen((req, res, send) => {
    if (req.url === "/parent.js") return send("text/javascript", parentModule);
    if (req.url === "/") return send("text/html", '<!doctype html><html lang="zh-CN">' +
      '<meta name="referrer" content="no-referrer"><title>离线测试</title><button id="before">前</button>' +
      '<div id="mount"></div><button id="after">后</button></html>');
    send("text/plain", "", 204);
  });
  viewerOrigin = await listen(serveViewer);
  browser = await chromium.launch({ headless: true, args: ["--disable-background-networking", "--disable-sync"] });
  page = await browser.newPage({ viewport: { width: 1120, height: 780 }, serviceWorkers: "block" });
  page.setDefaultTimeout(3500);
  page.on("pageerror", () => counts.errors++);
  page.on("console", msg => {
    if (msg.type() === "error") counts.errors++;
    if (/\/view\/|\/session\/|mock-private|websockify/.test(msg.text())) counts.leaks++;
  });
  page.on("popup", popup => { counts.unexpected++; void popup.close(); });
  page.on("download", () => counts.unexpected++);
  await page.route("**/*", route => {
    if (origins.includes(new URL(route.request().url()).origin)) return route.continue();
    counts.outside++;
    return route.abort();
  });
  await page.routeWebSocket(/.*/, socket => { counts.sockets++; void socket.close(); });
  await page.goto(consoleOrigin);
  await page.evaluate(async origin => {
    const { claimViewOrigin, screenSignal, mountScreen } = await import("/parent.js");
    window.claim = claimViewOrigin;
    window.mountScreen = mountScreen;
    window.childOrigin = origin;
    window.expected = origin;
    window.signals = [];
    window.observed = 0;
    window.addEventListener("message", event => {
      window.observed++;
      const signal = screenSignal(event, window.frame, window.expected);
      if (signal) window.signals.push(signal);
    });
  }, viewerOrigin);
}

function config(takenOver = false) {
  const session = "/session/" + token();
  return {
    parentOrigin: consoleOrigin, assetsBase: session + "/guest",
    websocketPath: session + "/websockify", takenOver,
  };
}

async function mount(input, path = "/view/" + token()) {
  fixture = { route: path.split("#")[0], raw: typeof input === "string" ? input : serialise(input) };
  await page.evaluate(async path => {
    document.getElementById("mount").replaceChildren();
    const frame = document.createElement("iframe");
    frame.referrerPolicy = "no-referrer";
    frame.sandbox.add("allow-scripts", "allow-same-origin");
    frame.width = "868";
    frame.height = "480";
    frame.title = "助理电脑画面";
    window.frame = frame;
    window.expected = window.childOrigin;
    window.signals = [];
    window.observed = 0;
    await new Promise(resolve => {
      frame.onload = () => resolve();
      frame.src = window.childOrigin + path;
      document.getElementById("mount").append(frame);
    });
  }, path);
  child = await (await page.locator("iframe").first().elementHandle()).contentFrame();
  assert.ok(child);
}

async function settle() {
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}
async function signals(expected) {
  if (expected.length) await page.waitForFunction(n => window.signals.length >= n, expected.length);
  await settle();
  const accepted = await page.evaluate(() => window.signals);
  assert.deepEqual(accepted, expected);
}
async function disconnected(notify) {
  await child.waitForFunction(() => document.getElementById("status")?.textContent.includes("已断开"));
  assert.ok(await child.evaluate(() => {
    const surface = document.getElementById("desktop");
    return surface.inert && !surface.querySelector("canvas") && !document.getElementById("pios-desktop-config")
      && !/\/session\/|\/view\/|mock-private/.test(document.body.innerText);
  }));
  await signals(notify ? [offline] : []);
  assert.equal(await page.evaluate(() => window.observed), Number(notify));
  assert.equal(counts.unexpected, 0);
}

async function configuration() {
  check("One inert slot, one relative module, no inline execution or wildcard sends");
  assert.equal(template.split(slot).length, 2);
  assert.equal(template.match(/<script\b/g)?.length, 2);
  assert.match(template, /<script id="pios-desktop-config" type="application\/json">__PIOS_DESKTOP_CONFIG__<\/script>/);
  assert.match(template, /<script [^>]*src="\.\/desktop-viewer\.js"><\/script>/);
  assert.doesNotMatch(script, /postMessage\([^)]*,\s*["']\*|\.innerHTML|document\.cookie|\bconsole\.|addEventListener\(["']message/);
  pass();

  check("Missing or untrusted parent, invalid JSON and invalid view routes never notify or request a module");
  const valid = config();
  for (const value of [null, [], {}, "{", "null", ...["*", "null", viewerOrigin, consoleOrigin + "/",
    "https://invalid.invalid", "http://127.0.0.1:1", "http://127.0.0.1:65536",
    consoleOrigin + "?x", "http://localhost:43210"].map(parentOrigin => ({ ...valid, parentOrigin }))]) {
    await mount(value);
    await disconnected(false);
  }
  for (const tail of ["tiny", token() + "?x", token() + "#x", token() + "%20"]) {
    await mount(valid, "/view/" + tail);
    await disconnected(false);
  }
  pass();

  check("Session must be identical, canonical and local; rejected input yields one exact disconnect only");
  const base = valid.assetsBase;
  for (const patch of [
    { unknown: true }, { takenOver: "false" }, { takenOver: 1 }, { takenOver: null },
    { websocketPath: null }, { assetsBase: null }, { assetsBase: [base] },
    { websocketPath: config().websocketPath }, { websocketPath: viewerOrigin + valid.websocketPath },
    { websocketPath: valid.websocketPath + "?x" }, { websocketPath: valid.websocketPath + "#" },
    ...[base + "/", base + "?", base + "#x", base + "/../guest", base.replace("guest", "%67uest"),
      viewerOrigin + base, "/" + base, "mock-private</script>", base + "\n", "https://invalid.invalid/x",
    ].map(assetsBase => ({ assetsBase })),
    ...["x", "a".repeat(129), "x/../" + token(), token() + "%2Ftest", token() + "\\test"].map(id => ({
      assetsBase: "/session/" + id + "/guest", websocketPath: "/session/" + id + "/websockify",
    })),
  ]) {
    await mount({ ...valid, ...patch });
    await disconnected(true);
  }
  pass();
}

async function parentChecks() {
  check("Actual console ticket validator rejects stale, cross-origin, ambiguous and reused tickets");
  assert.ok(await page.evaluate(async key => {
    const origin = window.childOrigin;
    const url = origin + "/view/" + key;
    const reply = { url, expiresAt: Date.now() + 30000, takenOver: false };
    for (const patch of [{ expiresAt: Date.now() }, { expiresAt: Date.now() + 180000 },
      { url: location.origin + "/view/" + key }, { url: url + "?x" },
      { url: url.replace("127.0.0.1", "localhost") }, { url: url.replace("/view/", "/a/../view/") }]) {
      if (await window.claim({ ...reply, ...patch }, location.origin)) return false;
    }
    const results = await Promise.all([window.claim(reply, location.origin), window.claim(reply, location.origin)]);
    return results.filter(r => r === origin).length === 1 && results.includes(null);
  }, token()));
  pass();

  check("Actual parent accepts only live exact-source ready/disconnected, not load, commands, copies or ports");
  await mount({}, "/peer");
  await signals([]);
  await page.evaluate(kind => {
    window.dispatchEvent(new MessageEvent("message", {
      data: { kind }, origin: window.childOrigin, source: window.frame.contentWindow,
    }));
  }, ready);
  await child.evaluate(({ to, kind }) => {
    for (const data of [null, kind, [kind], { kind: "desktop.control" }, { kind, extra: 0 },
      { action: "enable_audio", value: null }]) parent.postMessage(data, to);
    const channel = new MessageChannel();
    parent.postMessage({ kind }, to, [channel.port1]);
    channel.port2.close();
  }, { to: consoleOrigin, kind: ready });
  await page.waitForFunction(() => window.observed === 8);
  await signals([]);
  await page.evaluate(async () => {
    const peer = document.createElement("iframe");
    peer.referrerPolicy = "no-referrer";
    peer.src = window.childOrigin + "/peer";
    await new Promise(done => { peer.onload = () => done(); document.body.append(peer); });
  });
  const sibling = page.frames().find(f => f !== child && f !== page.mainFrame());
  const emit = (frame, kind) => frame.evaluate(([origin, kind]) => parent.postMessage({ kind }, origin), [consoleOrigin, kind]);
  await emit(sibling, ready);
  await page.waitForFunction(() => window.observed === 9);
  await page.evaluate(() => { window.expected = location.origin; });
  await emit(child, ready);
  await page.waitForFunction(() => window.observed === 10);
  await signals([]);
  await page.evaluate(() => { window.expected = window.childOrigin; });
  await emit(child, ready);
  await emit(child, offline);
  await signals([ready, offline]);
  await page.evaluate(() => { window.frame = document.querySelectorAll("iframe")[1]; });
  await emit(child, ready);
  await page.waitForFunction(() => window.observed === 13);
  await signals([ready, offline]);
  await page.evaluate(() => document.querySelectorAll("iframe").forEach(node => node.remove()));
  pass();
}

const mockAdapter = readFileSync(resolve("test/fixtures/desktop-viewer-client.mjs"), "utf8");

function adapter(takenOver, respond = send => send("text/javascript", mockAdapter)) {
  const data = config(takenOver);
  engine = { path: data.assetsBase + "/core/rfb.js", requests: 0, respond };
  return data;
}

async function prepare(takenOver, respond) {
  await mount(adapter(takenOver, respond));
}

async function start(takenOver) {
  await prepare(takenOver);
  await child.waitForFunction(() => window.probe);
  assert.equal(engine.requests, 1);
  await signals([]);
  assert.ok(await child.evaluate(taken => {
    const api = window.probe.client;
    const mount = document.getElementById("desktop");
    return !document.getElementById("pios-desktop-config") && mount.inert
      && api.viewOnly === !taken && api.focusOnClick === taken
      && api.scaleViewport === true && api.resizeSession === false;
  }, takenOver));
}

async function dispatch(type) {
  await child.evaluate(name => window.probe.client.dispatchEvent(
    new CustomEvent(name, { detail: { message: "mock-private" } }),
  ), type);
}

async function closed(expected) {
  await child.waitForFunction(() => document.getElementById("status").textContent.includes("已断开"));
  await dispatch("connect");
  await dispatch("disconnect");
  await child.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await signals(expected);
  assert.equal(await page.evaluate(() => window.observed), expected.length);
  assert.equal(engine.requests, 1);
  assert.ok(await child.evaluate(() => {
    const input = document.querySelector("#desktop textarea");
    return window.probe.exits === 1 && !document.querySelector("canvas") && !input?.value
      && document.getElementById("desktop").inert && !document.body.innerText.includes("mock-private")
      && !localStorage.length && !sessionStorage.length && !document.cookie;
  }));
}

async function mockCases() {
  check("Mock host adapter: two arguments, same-session address, no credentials, scaling without guest resize");
  await start(false);
  await dispatch("connect");
  await dispatch("connect");
  await signals([ready]);
  assert.equal(await page.evaluate(() => window.observed), 1);
  pass();

  check("Read-only stays inert after foreign control messages, mouse and keyboard; late events are ignored");
  await page.evaluate(() => {
    for (const message of [{ takenOver: true }, { kind: "desktop.control", takenOver: true }]) {
      window.frame.contentWindow.postMessage(message, window.childOrigin);
    }
  });
  await settle();
  await child.evaluate(() => document.querySelector("canvas").focus());
  await page.keyboard.press("s");
  await page.mouse.click(120, 160);
  assert.ok(await child.evaluate(() => window.probe.client.viewOnly && document.getElementById("desktop").inert
    && window.probe.clicks === 0 && window.probe.keys === 0 && document.activeElement.tagName !== "CANVAS"));
  await child.evaluate(() => { window.testFailure = "teardown"; });
  await dispatch("disconnect");
  await closed([ready, offline]);
  pass();

  check("Takeover: no pre-connect input; click/typing after connect, Tab and Shift+Tab escape, 390px resize");
  await start(true);
  await page.mouse.click(120, 160);
  await page.keyboard.press("a");
  assert.ok(await child.evaluate(() => window.probe.keys === 0 && window.probe.clicks === 0));
  await dispatch("connect");
  await signals([ready]);
  await page.mouse.click(120, 160);
  await page.keyboard.press("b");
  await child.evaluate(() => {
    const canvas = document.querySelector("canvas");
    for (const event of ["copy", "cut", "paste", "dragstart", "dragover", "drop"]) {
      canvas.dispatchEvent(new Event(event, { bubbles: true, cancelable: true }));
    }
  });
  assert.ok(await child.evaluate(() => window.probe.keys === 1 && window.probe.clicks === 1
    && window.probe.clipboard === 0 && document.activeElement === document.querySelector("canvas")));
  await page.keyboard.press("Tab");
  await page.waitForFunction(() => document.activeElement.id === "after");
  await page.keyboard.press("Shift+Tab");
  await child.waitForFunction(() => document.activeElement.tagName === "CANVAS");
  await page.keyboard.press("Shift+Tab");
  await page.waitForFunction(() => document.activeElement.id === "before");
  // The second reverse traversal starts inside the frame: Shift alone is a legitimate remote modifier.
  assert.deepEqual(await child.evaluate(() => {
    const { keys, shifts, tabs } = window.probe;
    return { keys, shifts, tabs };
  }), { keys: 2, shifts: 1, tabs: 0 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { window.frame.width = "352"; window.frame.height = "202"; });
  await child.waitForFunction(() => innerWidth === 352);
  assert.ok(await child.evaluate(() => {
    const size = document.getElementById("desktop").getBoundingClientRect();
    return size.width === innerWidth && size.height === innerHeight
      && document.documentElement.scrollWidth === innerWidth && document.documentElement.scrollHeight === innerHeight;
  }));
  await child.evaluate(() => {
    document.querySelector("#desktop textarea").value = "mock-private";
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
  });
  await closed([ready, offline]);
  await page.setViewportSize({ width: 1120, height: 780 });
  pass();

  check("Disconnect, security, credential and verification failures each close exactly once without ready");
  for (const error of ["disconnect", "securityfailure", "credentialsrequired", "serververification"]) {
    await start(false);
    await dispatch(error);
    await closed([offline]);
  }
  pass();

  check("Missing export, module error and constructor failure cannot emit ready, credentials or diagnostics");
  for (const source of ["export const R = null;", "export default class { disconnect() {} }", 'throw Error("mock-private");',
    'window.testFailure = "constructor";\n' + mockAdapter]) {
    await prepare(true, send => send("text/javascript", source));
    await disconnected(true);
    assert.equal(engine.requests, 1);
  }
  pass();

  check("Pagehide while import is pending prevents late construction or a second connection");
  let release;
  const waiting = new Promise(done => { release = done; });
  await prepare(false, async send => { await waiting; send("text/javascript", mockAdapter); });
  try {
    await child.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await signals([offline]);
  } finally { release(); }
  await child.waitForFunction(() => performance.getEntriesByType("resource").length >= 2);
  await settle();
  assert.equal(await child.evaluate(() => Boolean(window.probe)), false);
  assert.equal(engine.requests, 1);
  await signals([offline]);
  pass();

  check("No handshake before the deadline fails closed without redial");
  await start(true);
  // Observe the external result first so teardown isn't coupled to a poll in the closing child.
  await page.waitForFunction(() => window.signals.length > 0, undefined, { timeout: 12500 });
  assert.ok(await child.evaluate(() => performance.now() >= 9900 && window.probe.exits === 1));
  await closed([offline]);
  pass();
}

async function integration() {
  check("Real DesktopScreen: loading stays locked; disconnect discards the old frame and asks for a fresh ticket");
  const issue = (takenOver = true) => {
    fixture = { route: "/view/" + token(), raw: serialise(adapter(takenOver)) };
    return viewerOrigin + fixture.route;
  };
  const statusText = () => page.evaluate(() => document.querySelector('[role="status"]')?.textContent);
  const receiving = async (takenOver = true, connect = true, timeout = 3500) => {
    const iframe = page.locator(".ds-frame iframe");
    await iframe.waitFor({ timeout });
    child = await (await iframe.elementHandle()).contentFrame();
    await child.waitForFunction(() => window.probe, undefined, { timeout });
    assert.equal(engine.requests, 1);
    assert.ok(await iframe.evaluate(node => node.sandbox.length === 2 && node.sandbox.contains("allow-scripts")
      && node.sandbox.contains("allow-same-origin") && node.referrerPolicy === "no-referrer"
      && node.tabIndex < 0 && node.parentElement.inert));
    assert.equal(await child.evaluate(() => window.probe.client.viewOnly), !takenOver);
    if (!connect) return;
    await dispatch("connect");
    if (takenOver) await page.locator('.ds-frame:not([inert]) iframe[tabindex="0"]').waitFor();
    else {
      await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === "画面已连接");
      assert.ok(await iframe.evaluate(node => node.tabIndex < 0 && node.parentElement.inert));
    }
  };
  const open = takenOver => page.evaluate(([ticket, taken]) => {
    document.getElementById("mount").replaceChildren();
    window.reads = window.writes = 0;
    window.views = [ticket];
    window.release = window.mountScreen(taken);
  }, [issue(takenOver), takenOver]);
  const drop = async (ticketTaken, connect = true, wait = 3500) => {
    const prev = child;
    if (ticketTaken !== null) await page.evaluate(t => window.views.push(t), issue(ticketTaken));
    await dispatch("disconnect");
    await page.waitForFunction(() => !document.querySelector(".ds-frame iframe"));
    assert.ok(prev.isDetached());
    if (ticketTaken !== null) { await receiving(ticketTaken, connect, wait); assert.ok(child !== prev); }
  };
  await open(true);
  await receiving(true);
  await drop(true);
  await page.evaluate(() => window.release());
  await settle();
  assert.ok(child.isDetached());
  assert.ok(await page.evaluate(() => window.reads === 2 && !window.writes && !window.views.length
    && !document.querySelector("iframe") && !localStorage.length && !sessionStorage.length));
  pass();

  check("Real DesktopScreen: control switches refresh cleanly, ready resets retries, and two consecutive failures enter failed");
  const switchControl = async (label, nextTaken, dropFirst = false) => {
    const prev = child;
    const reads = await page.evaluate(() => window.reads);
    await page.getByRole("button", { name: label }).click();
    assert.deepEqual(await page.evaluate(() => window.lastCommand), { kind: "desktop.control", takenOver: nextTaken });
    await page.evaluate(() => window.release.update({ pending: "desktop.control" }));
    await settle();
    assert.ok(!prev.isDetached() && await page.evaluate(() => window.reads) === reads);
    assert.ok(await page.locator(".ds-frame[inert] iframe").evaluate(node => node.tabIndex < 0));
    if (!nextTaken) {
      await page.evaluate(() => window.release.update({ pending: null }));
      await page.locator('.ds-frame:not([inert]) iframe[tabindex="0"]').waitFor();
      assert.ok(!prev.isDetached() && await page.evaluate(() => window.reads) === reads);
      await page.evaluate(() => window.release.update({ pending: "desktop.control" }));
    }
    if (dropFirst) await drop(null);
    await page.evaluate(([ticket, taken]) => {
      window.views.push(ticket);
      window.release.update({ takenOver: taken, pending: null });
    }, [issue(nextTaken), nextTaken]);
    await page.waitForFunction(n => window.reads === n, reads + 1);
    assert.ok(prev.isDetached());
    await receiving(nextTaken, false);
    assert.ok(child !== prev && await statusText() === "正在等待画面确认…");
    await dispatch("connect");
    if (nextTaken) await page.locator('.ds-frame:not([inert]) iframe[tabindex="0"]').waitFor();
    else {
      await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === "画面已连接");
      assert.ok(await page.locator(".ds-frame[inert] iframe").evaluate(node => node.tabIndex < 0));
    }
  };
  await open(false);
  await receiving(false);
  await switchControl("接管电脑", true);
  await switchControl("交回控制", false);
  await switchControl("接管电脑", true, true);
  for (let i = 0; i < 3; i++) await drop(true);
  assert.equal(await page.evaluate(() => window.reads), 7);
  for (const wait of [3500, 5000]) {
    await drop(true, false, wait);
    assert.equal(await statusText(), "连接中断，正在重连…");
  }
  await drop(null);
  await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === "还没连上，请重新连接。");
  await page.waitForTimeout(1100);
  assert.equal(await statusText(), "还没连上，请重新连接。");
  assert.ok(await page.evaluate(() => window.reads === 9 && window.writes === 3 && !window.views.length
    && !document.querySelector(".ds-frame iframe")));
  await page.evaluate(() => window.release());
  await settle();
  assert.ok(await page.evaluate(() => !document.querySelector("iframe") && !localStorage.length && !sessionStorage.length));
  pass();

  check("A top-level visit refuses a valid-looking config without loading the adapter");
  await page.goto(issue());
  await page.waitForFunction(() => document.getElementById("status")?.textContent.includes("已断开"));
  assert.equal(engine.requests, 0);
  pass();
}

try {
  await setup();
  await configuration();
  await parentChecks();
  await mockCases();
  await integration();
  check("No unintended requests, WebSockets, referrers, secrets in diagnostics or browser errors");
  assert.ok(Object.values(counts).every(value => value === 0));
  pass();
} catch (error) {
  // Never emit browser errors, frame URLs, generated IDs or assertion payloads.
  const line = error.stack?.match(/desktop-viewer\.browser\.mjs:(\d+)/)?.[1];
  const category = ["timeout", "detached", "closed", "destroyed", "undefined", "not a function", "navigation"]
    .find(msg => error.message.toLowerCase().includes(msg));
  console.error("FAIL", phase, error.name, category, "line", line, counts);
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

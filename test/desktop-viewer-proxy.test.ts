import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { connect } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PRODUCT_MANIFEST as product, validPort, type DesktopView } from "../packages/contracts/src/index.ts";
import release from "../packages/platform/src/desktop-releases.json" with { type: "json" };
import { createDesktopViewer } from "../packages/platform/src/desktop-viewer.ts";
import { startKasmFixture } from "./desktop-kasm-fixture.ts";

type Boot = Parameters<typeof createDesktopViewer>[0];
type Viewer = Awaited<ReturnType<typeof createDesktopViewer>>;
type Fixture = Awaited<ReturnType<typeof startKasmFixture>>;
type Reply = { status: number; body: Buffer; headers: IncomingHttpHeaders };
type Config = { parentOrigin: string; assetsBase: string; websocketPath: string; takenOver: boolean };

async function setup(t: TestContext) {
  const guest = await startKasmFixture();
  const viewers = new Set<Viewer>();
  t.after(async () => {
    try { for (const viewer of viewers) await viewer.close(); }
    finally { await guest.close(); }
  });
  const clock = { now: Date.now() };
  const options = { parentOrigin: guest.parentOrigin, sha256: guest.sha256, now: () => clock.now };
  async function start(overrides: Partial<Boot> = {}, fixture: Parameters<typeof createDesktopViewer>[1] | null = options) {
    const viewer = await createDesktopViewer({
      launch: randomBytes(32).toString("hex"), platform: "arm64", vncPort: guest.vncPort,
      vncPw: guest.vncPw, cert: guest.cert, fingerprint: guest.fingerprint, ...overrides,
    }, fixture ?? undefined);
    viewers.add(viewer);
    return viewer;
  }
  return { start, guest, clock };
}

function get(url: URL, path = url.pathname, headers: Record<string, string> = {}, method = "GET") {
  return new Promise<Reply>((resolve, reject) => {
    const req = request({ agent: false, hostname: product.host, port: url.port, method, path, headers }, res => {
      const chunks: Buffer[] = [];
      res.on("error", reject).on("data", (data: Buffer) => chunks.push(data));
      res.once("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(12_500, () => req.destroy(Error("viewer response timeout")));
    req.on("error", reject).end();
  });
}

function secure(reply: Reply) {
  assert.equal(reply.headers["cache-control"], "no-store");
  assert.equal(reply.headers["referrer-policy"], "no-referrer");
  assert.equal(reply.headers["x-content-type-options"], "nosniff");
  assert.match(String(reply.headers["content-security-policy"]), /^default-src 'none';/);
  for (const name of ["set-cookie", "location", "www-authenticate", "authorization", "access-control-allow-origin"]) {
    assert.equal(reply.headers[name], undefined);
  }
}
function denied(reply: Reply, expected = 404) {
  assert.equal(reply.status, expected);
  assert.equal(reply.body.length, 0);
  secure(reply);
}
function privateDataAbsent(data: string, guest: Fixture) {
  const reserved = [guest.vncPw, guest.fingerprint, "BEGIN CERTIFICATE", "fixture=private",
    ...["kasm_user", "kasm_viewer"].map(role => Buffer.from(role + ":" + guest.vncPw).toString("base64"))];
  assert.ok(reserved.every(value => !data.includes(value)), "unexpected upstream data");
}
async function claim(view: DesktopView, parentOrigin: string, withOrigin = false) {
  const url = new URL(view.url);
  assert.ok(/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/view\/[0-9a-f]{64}$/.test(view.url));
  assert.ok(validPort(Number(url.port)) && Number(url.port) >= 1024);
  const reply = await get(url, url.pathname, withOrigin ? { Origin: parentOrigin } : {});
  assert.equal(reply.status, 200);
  secure(reply);
  assert.match(String(reply.headers["content-type"]), /^text\/html/);
  const html = reply.body.toString();
  assert.ok(!html.includes("__PIOS_DESKTOP_CONFIG__") && !html.includes(url.pathname.slice(6)));
  const matches = [...html.matchAll(/<script id="pios-desktop-config" type="application\/json">([^<]+)<\/script>/g)];
  assert.equal(matches.length, 1);
  const config = JSON.parse(matches[0]?.[1] ?? "null") as Config;
  const id = /^\/session\/([0-9a-f]{64})\/guest$/.exec(config.assetsBase)?.[1];
  assert.ok(id && id !== url.pathname.slice(6));
  const websocketPath = "/session/" + id + "/websockify";
  assert.deepEqual(config, { parentOrigin, assetsBase: "/session/" + id + "/guest", websocketPath, takenOver: view.takenOver });
  assert.equal(reply.headers["content-security-policy"], "default-src 'none'; script-src 'self'; img-src data:; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors " + parentOrigin + "; connect-src ws://" + url.host);
  return { url, html, websocketPath, rfb: config.assetsBase + "/core/rfb.js", kasm: config.assetsBase + "/core/kasm.js" };
}

async function until(condition: () => boolean, timeout = 2000) {
  const end = performance.now() + timeout;
  while (!condition()) {
    if (performance.now() > end) throw Error("viewer condition timed out");
    await delay(5);
  }
}

// Keep raw targets and repeated headers intact and expose both parsers' first frame bytes.
function raw(url: URL, lines: string[], head = Buffer.alloc(0)) {
  const socket = connect(Number(url.port), product.host);
  let bytes = Buffer.alloc(0), closed = false;
  socket.on("error", () => socket.destroy()).once("close", () => { closed = true; });
  socket.on("data", (chunk: Buffer) => { bytes = Buffer.concat([bytes, chunk]); });
  socket.write(Buffer.concat([Buffer.from([...lines, "", ""].join("\r\n")), head]));
  return {
    socket, get closed() { return closed; },
    async response(status: number, timeout = 2000) {
      await until(() => closed || bytes.includes("\r\n\r\n"), timeout);
      const end = bytes.indexOf("\r\n\r\n");
      assert.ok(end > 0);
      const headers = bytes.subarray(0, end).toString("ascii");
      assert.equal(Number(headers.split(" ")[1]), status);
      if (status !== 101) {
        await until(() => closed);
        assert.equal(bytes.length, end + 4);
        assert.match(headers, /\r\nContent-Length: 0/i);
        assert.match(headers, /\r\nCache-Control: no-store/i);
      }
      return headers;
    },
    async frames(...values: number[]) {
      const offset = bytes.indexOf("\r\n\r\n") + 4;
      await until(() => bytes.length >= offset + 3 * values.length);
      assert.deepEqual([...bytes.subarray(offset)], values.flatMap(value => [0x82, 1, value]));
    },
  };
}
function masked(value: number) {
  const mask = randomBytes(4);
  return Buffer.concat([Buffer.from([0x82, 0x81]), mask, Buffer.from([value ^ (mask[0] ?? 0)])]);
}
type Page = Awaited<ReturnType<typeof claim>>;
function dial(page: Page, changes: Record<string, string | null> = {}, extras: string[] = [], head = Buffer.alloc(0)) {
  const { url, websocketPath } = page;
  const key = randomBytes(16).toString("base64");
  const headers = { Host: url.host, Origin: url.origin, Upgrade: "websocket", Connection: "Upgrade",
    "Sec-WebSocket-Key": key, "Sec-WebSocket-Version": "13", "Sec-WebSocket-Protocol": "binary",
    Cookie: "unused=true", "X-Extra": "unused", ...changes };
  const fields = Object.entries(headers).flatMap(([name, value]) => value === null ? [] : [name + ": " + value]);
  const peer = raw(url, ["GET " + websocketPath + " HTTP/1.1", ...fields, ...extras], head);
  return Object.assign(peer, { async ready(guest: Fixture) {
    const reply = await peer.response(101);
    privateDataAbsent(reply, guest);
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    assert.ok(reply.includes("\r\nSec-WebSocket-Accept: " + accept));
    assert.match(reply, /\r\nSec-WebSocket-Protocol: binary/);
    assert.doesNotMatch(reply, /set-cookie|authorization|sec-websocket-extensions/i);
  } });
}

test("viewer tickets bind raw routes, Host, parent, launch, role, lifetime and a four-field CSP page", async t => {
  const { start, guest, clock } = await setup(t);
  const reserved = product.forbiddenLegacyPorts.map(port => "http://" + product.host + ":" + port);
  for (const parentOrigin of ["*", "null", "http://localhost:1234", ...reserved, guest.parentOrigin + "/"]) {
    await assert.rejects(start({}, { parentOrigin }));
  }
  const viewer = await start(), view = viewer.issue(), url = new URL(view.url);
  assert.equal(view.takenOver, false);
  assert.ok(view.expiresAt > clock.now && view.expiresAt <= clock.now + 120000);
  for (const path of [url.href, "/x/.." + url.pathname, url.pathname + "?", url.pathname + "#fragment",
    url.pathname.replace("/view/", "/view%2f"), "/" + url.pathname, url.pathname + "/"]) denied(await get(url, path));
  denied(await get(url, url.pathname, { Host: "localhost:" + url.port }));
  denied(await get(url, url.pathname, { Origin: url.origin }));
  denied(await get(url, url.pathname, { Origin: "null" }));
  denied(await get(url, url.pathname, {}, "POST"));
  for (const fields of [[], ["Host: " + url.host, "Host: " + url.host],
    ["Host: " + url.host, "Origin: " + guest.parentOrigin, "Origin: " + guest.parentOrigin]]) {
    await raw(url, ["GET " + url.pathname + " HTTP/1.1", ...fields]).response(404);
  }
  const page = await claim(view, guest.parentOrigin, true);
  privateDataAbsent(page.html, guest);
  denied(await get(url), 410);
  const another = new URL(viewer.issue().url);
  const results = await Promise.all([get(another), get(another)]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 410]);
  const expired = viewer.issue();
  clock.now = expired.expiresAt;
  denied(await get(new URL(expired.url)), 410);
  denied(await get(url, page.rfb), 410);
  await dial(page).response(410);
  const fresh = viewer.issue(), other = await start();
  const otherUrl = new URL(other.issue().url);
  denied(await get(otherUrl, new URL(fresh.url).pathname), 410);
  const active = await claim(fresh, guest.parentOrigin);
  denied(await get(otherUrl, active.rfb), 410);
  await dial({ ...active, url: otherUrl }).response(410);
  assert.equal(guest.connections, 0);
});

test("viewer serves only fixed modules and caches authenticated, pinned script bytes per launch", async t => {
  const { start, guest } = await setup(t);
  const viewer = await start(), page = await claim(viewer.issue(), guest.parentOrigin);
  const { url, rfb, kasm, websocketPath } = page;
  for (const path of [rfb + "?x", kasm + "#", kasm.replace("/core/", "/core/../core/"),
    kasm.replace("/core/", "%2fcore/"), kasm.replace("kasm", "other"), url.origin + kasm, websocketPath,
    "/view/desktop-viewer.js?", release.viewer.path, "/websockify"]) denied(await get(url, path));
  denied(await get(url, kasm, { Origin: guest.parentOrigin }));
  denied(await get(url, rfb, { Host: product.host }));
  assert.deepEqual(guest.scripts, []);
  for (const [path, file] of [["/view/desktop-viewer.js", "desktop-viewer.js"], [rfb, "desktop-rfb.js"]] as const) {
    const reply = await get(url, path, { Origin: url.origin });
    assert.equal(reply.status, 200);
    secure(reply);
    assert.match(String(reply.headers["content-type"]), /javascript/);
    assert.deepEqual(reply.body, readFileSync(new URL("../packages/platform/assets/" + file, import.meta.url)));
  }
  for (const reply of await Promise.all([get(url, kasm), get(url, kasm, { Origin: url.origin })])) {
    assert.equal(reply.status, 200);
    secure(reply);
    assert.deepEqual(reply.body, guest.script);
    privateDataAbsent(JSON.stringify(reply.headers), guest);
  }
  viewer.revoke(true);
  denied(await get(url, kasm), 410);
  const writable = await claim(viewer.issue(), guest.parentOrigin);
  assert.deepEqual((await get(url, writable.kasm)).body, guest.script);
  assert.deepEqual(guest.scripts, ["kasm_viewer"]);
  await viewer.close();
  const next = await start();
  next.revoke(true);
  const fresh = await claim(next.issue(), guest.parentOrigin);
  assert.deepEqual((await get(fresh.url, fresh.kasm)).body, guest.script);
  assert.deepEqual(guest.scripts, ["kasm_viewer", "kasm_viewer"]);
});

test("viewer fails closed on CA, fingerprint, digest, unknown architecture, redirects and oversized scripts", async t => {
  const { start, guest } = await setup(t);
  const wrong = await startKasmFixture();
  try {
    for (const override of [{ cert: wrong.cert }, { fingerprint: wrong.fingerprint }]) {
      const viewer = await start(override), page = await claim(viewer.issue(), guest.parentOrigin);
      denied(await get(page.url, page.kasm), 502);
      await dial(page).response(502);
      await viewer.close();
    }
  } finally { await wrong.close(); }
  assert.deepEqual(guest.roles, []);
  assert.deepEqual(guest.scripts, []);
  const productionParent = process.platform === "win32" ? product.windowsOrigin : product.desktopOrigin;
  const unpinned = Object.keys(release.digests).filter(platform => !Object.hasOwn(release.viewer.sha256, platform));
  for (const platform of ["unknown", ...unpinned]) {
    const unsupported = await start({ platform }, null);
    const unknown = await claim(unsupported.issue(), productionParent);
    denied(await get(unknown.url, unknown.kasm), 502);
    await unsupported.close();
  }
  assert.deepEqual(guest.scripts, []);
  const pinned = await start({}, null), wrongBytes = await claim(pinned.issue(), productionParent);
  denied(await get(wrongBytes.url, wrongBytes.kasm), 502);
  assert.deepEqual(guest.scripts, ["kasm_viewer"]);
  const viewer = await start(), page = await claim(viewer.issue(), guest.parentOrigin);
  for (const mode of ["redirect", "deny", "oversize"] as const) {
    guest.responses.script = mode;
    const count: number = guest.scripts.length;
    denied(await get(page.url, page.kasm), 502);
    assert.equal(guest.scripts.length, count + 1);
  }
  guest.responses.script = "ok";
  assert.deepEqual((await get(page.url, page.kasm)).body, guest.script);
});

test("viewer accepts only a single same-origin binary upgrade and revokes both directions on role changes", async t => {
  const { start, guest } = await setup(t);
  const viewer = await start(), page = await claim(viewer.issue(), guest.parentOrigin);
  const { url, websocketPath } = page;
  for (const change of [{ Origin: null }, { Origin: guest.parentOrigin }, { Host: "localhost:" + url.port },
    { "Sec-WebSocket-Protocol": "binary, text" }, { "Sec-WebSocket-Protocol": null }, { "Sec-WebSocket-Version": "12" },
    { "Sec-WebSocket-Key": "invalid" }, { Upgrade: "other" }]) await dial(page, change).response(404);
  for (const duplicate of ["Host: " + url.host, "Origin: " + url.origin, "Sec-WebSocket-Protocol: binary"]) {
    await dial(page, {}, [duplicate]).response(404);
  }
  for (const path of [websocketPath + "?", url.origin + websocketPath, "/a/.." + websocketPath, "/websockify"]) {
    await dial({ ...page, websocketPath: path }).response(404);
  }
  assert.deepEqual(guest.roles, []);
  const viewerPeer = dial(page, {}, [], masked(9));
  await viewerPeer.ready(guest);
  await viewerPeer.frames(42, 0);
  viewerPeer.socket.write(masked(4));
  await viewerPeer.frames(42, 0, 0);
  assert.deepEqual(guest.input, []);
  await dial(page).response(410);
  assert.deepEqual(guest.roles, ["kasm_viewer"]);
  const unused = viewer.issue(), stale = await claim(viewer.issue(), guest.parentOrigin);
  viewer.revoke(true);
  const taken = viewer.issue();
  assert.equal(taken.takenOver, true);
  await until(() => viewerPeer.closed && !guest.live);
  denied(await get(new URL(unused.url)), 410);
  denied(await get(url, stale.rfb), 410);
  await dial(stale).response(410);
  const writable = await claim(taken, guest.parentOrigin), writer = dial(writable);
  await writer.ready(guest);
  writer.socket.write(masked(15));
  await writer.frames(42, 15);
  assert.deepEqual(guest.input, [15]);
  viewer.revoke(false);
  await until(() => writer.closed && !guest.live);
  await dial(writable).response(410);
  const back = viewer.issue();
  assert.equal(back.takenOver, false);
  const restored = await claim(back, guest.parentOrigin), reader = dial(restored);
  await reader.ready(guest);
  assert.deepEqual(guest.roles, ["kasm_viewer", "kasm_user", "kasm_viewer"]);
  guest.disconnect();
  await until(() => reader.closed && !guest.live);
  await dial(restored).response(410);
  denied(await get(url, restored.rfb), 410);
});

test("viewer checks the upstream status, Upgrade, protocol and RFC6455 accept before exposing a socket", async t => {
  const { start, guest } = await setup(t);
  const viewer = await start();
  for (const mode of ["deny", "upgrade", "protocol", "accept"] as const) {
    guest.responses.socket = mode;
    const page = await claim(viewer.issue(), guest.parentOrigin);
    const response = await dial(page).response(502);
    privateDataAbsent(response, guest);
    await dial(page).response(410);
    await until(() => !guest.live);
  }
  assert.equal(guest.roles.length, 4);
});

test("viewer interrupts pending upgrades and module loads, and close drains live clients and listeners", async t => {
  const { start, guest } = await setup(t);
  const viewer = await start(), page = await claim(viewer.issue(), guest.parentOrigin);
  guest.responses.socket = "hold";
  guest.responses.script = "hold";
  const pending = dial(page);
  const script = get(page.url, page.kasm).then(() => false, () => true);
  await until(() => guest.live === 1 && guest.scripts.length === 1);
  await dial(page).response(410);
  assert.equal(guest.roles.length, 1);
  viewer.revoke(true);
  await until(() => pending.closed && !guest.connections);
  assert.ok(await script);
  guest.responses.socket = "ok";
  guest.responses.script = "ok";
  const next = await claim(viewer.issue(), guest.parentOrigin);
  assert.deepEqual((await get(next.url, next.kasm)).body, guest.script);
  const first = dial(next);
  await first.ready(guest);
  first.socket.destroy();
  await until(() => !guest.live);
  const live = dial(await claim(viewer.issue(), guest.parentOrigin));
  await live.ready(guest);
  guest.responses.socket = "hold";
  const held = dial(await claim(viewer.issue(), guest.parentOrigin));
  await until(() => guest.live === 2);
  const closing = viewer.close();
  assert.throws(() => viewer.issue());
  await Promise.all([closing, viewer.close()]);
  await until(() => live.closed && held.closed && !guest.connections);
  await assert.rejects(get(page.url));
});

test("viewer bounds stalled upstream exchanges and permits retry after a failed script load", async t => {
  const { start, guest } = await setup(t);
  const viewer = await start();
  guest.responses.socket = "hold";
  guest.responses.script = "hold";
  const a = await claim(viewer.issue(), guest.parentOrigin), b = await claim(viewer.issue(), guest.parentOrigin);
  const [reply] = await Promise.all([get(a.url, a.kasm), dial(b).response(502, 12_500)]);
  denied(reply, 502);
  await until(() => !guest.connections);
  guest.responses.script = "ok";
  assert.deepEqual((await get(a.url, a.kasm)).body, guest.script);
});

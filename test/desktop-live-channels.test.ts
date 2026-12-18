import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect as netConnect, type Socket } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PRODUCT_MANIFEST as product, validPort, type DesktopView } from "@pios/contracts";
import { acquireWriter, commandClient, createDesktopLifecycle, type DesktopCli,
  type DesktopLifecycleFixture } from "@pios/platform";
import { createManagedDesktopEngine } from "../packages/tools/src/index.ts";
import { startHost } from "../apps/desktop/host.ts";
import { DesktopError, desktopImage } from "../packages/platform/src/desktop-cli.ts";
import release from "../packages/platform/src/desktop-releases.json" with { type: "json" };
import { binding } from "./company-support.ts";
import { callTool, obj, ok, until } from "./runtime-support.ts";
import { artifact, scenario, setup as companySetup } from "./scenario.ts";
import { fixture } from "./support.ts";
import { lab, poll } from "./tools-support.ts";

const pin = desktopImage();
const imageId = "sha256:" + "b".repeat(64);
const parentOrigin = "http://127.0.0.1:19001";

type GuestCall = { name: string; arguments: Record<string, unknown> };
type MockWindow = {
  pid: number; window_id: number; app_name: string; title: string;
  is_on_screen?: boolean; visible?: boolean; minimized?: boolean;
  z_index?: number; active?: boolean; secure_input?: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
};

function makeLeafCert() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const der = (tag: number, ...items: Buffer[]) => {
    const data = Buffer.concat(items), n = data.length;
    const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
    return Buffer.concat([Buffer.from([tag, ...len]), data]);
  };
  const seq = (...items: Buffer[]) => der(0x30, ...items);
  const alg = seq(der(6, Buffer.from("2a8648ce3d040302", "hex")));
  const dn = seq(der(0x31, seq(der(6, Buffer.from("550403", "hex")), der(12, Buffer.from("test.invalid")))));
  const val = seq(der(23, Buffer.from("200101000000Z")), der(24, Buffer.from("21000101000000Z")));
  const body = seq(der(2, Buffer.from([1])), alg, dn, val, dn, publicKey.export({ format: "der", type: "spki" }));
  const leaf = new X509Certificate(seq(body, alg, der(3, Buffer.from([0]), sign("sha256", body, privateKey))));
  return { cert: leaf.toString(), fingerprint: leaf.fingerprint256, key: privateKey.export({ format: "pem", type: "pkcs8" }) };
}

async function startKasmOnPort(vncPort: number, vncPw: string) {
  const { cert, fingerprint, key } = makeLeafCert();
  const script = Buffer.from("export default class OfflineRFB {}\n");
  const sha256 = createHash("sha256").update(script).digest("hex");
  const authority = product.host + ":" + vncPort;
  const sockets = new Set<Socket>();
  const roles: ("kasm_viewer" | "kasm_user")[] = [];
  const input: number[] = [];
  const auth = (header: string | undefined) => {
    for (const role of ["kasm_viewer", "kasm_user"] as const)
      if (header === "Basic " + Buffer.from(role + ":" + vncPw).toString("base64")) return role;
    return undefined;
  };
  const server = createHttpsServer({ cert, key }, (req, res) => {
    if (req.method !== "GET" || req.url !== release.viewer.path || !auth(req.headers.authorization) || req.headers.host !== authority) {
      res.writeHead(403).end(); return;
    }
    res.writeHead(200, { "Content-Type": "application/javascript" }).end(script);
  });
  server.on("connection", s => { sockets.add(s); s.once("close", () => sockets.delete(s)); });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const role = auth(req.headers.authorization), nonce = req.headers["sec-websocket-key"];
    if (req.url !== "/websockify" || !role || req.headers.host !== authority || req.headers.origin !== "https://" + authority || !nonce) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"); return;
    }
    roles.push(role);
    const accept = createHash("sha1").update(nonce + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade",
      "Sec-WebSocket-Protocol: binary", "Sec-WebSocket-Accept: " + accept, "", ""].join("\r\n"));
    let buf = head;
    const consume = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 7) {
        const [op, sz, m, , , , b] = buf;
        if (op !== 0x82 || sz !== 0x81 || m === undefined || b === undefined) return socket.destroy();
        buf = buf.subarray(7);
        const val = b ^ m;
        if (role === "kasm_user") input.push(val);
        socket.write(Buffer.from([0x82, 1, role === "kasm_user" ? val : 0]));
      }
    };
    socket.on("data", consume); consume(Buffer.alloc(0));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(vncPort, product.host, () => { server.off("error", reject); resolve(); });
  });
  return {
    cert, fingerprint, sha256, roles, input,
    async close() { for (const s of sockets) s.destroy(); await new Promise<void>(r => server.close(() => r())); },
  };
}

async function startGuestMcpFixture(expectedToken: () => string) {
  let sessionId = "guest-" + randomBytes(8).toString("hex");
  let captures = 0, initialized = false, notified = false, locked = false;
  let windows: MockWindow[] = [
    { pid: 101, window_id: 1, app_name: "Xfdesktop", title: "Desktop", is_on_screen: true, z_index: 0,
      bounds: { x: 0, y: 0, width: 1024, height: 768 } },
    { pid: 202, window_id: 2, app_name: "Xfce4-terminal", title: "Terminal", is_on_screen: true, z_index: 1, active: true,
      bounds: { x: 10, y: 40, width: 800, height: 500 } },
  ];
  const calls: GuestCall[] = [];
  let holdCall: { tool: string; entered: () => void; release: Promise<void> } | undefined;
  const sockets = new Set<Socket>();
  const server = createHttpServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/mcp") { res.writeHead(404).end(); return; }
    if (req.headers.authorization !== "Bearer " + expectedToken()) { res.writeHead(401).end(); return; }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (async () => {
        const msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: string; method: string; params?: Record<string, unknown> };
        if (msg.method === "initialize") {
          initialized = true;
          sessionId = "guest-" + randomBytes(8).toString("hex");
          res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": sessionId });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } }));
          return;
        }
        assert.equal(req.headers["mcp-session-id"], sessionId);
        if (msg.method === "notifications/initialized") { notified = true; res.writeHead(202).end(); return; }
        if (msg.method !== "tools/call") { res.writeHead(400).end(); return; }
        const name = String(msg.params?.name ?? ""), args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
        calls.push({ name, arguments: args });
        if (holdCall?.tool === name) { const cur = holdCall; holdCall = undefined; cur.entered(); await cur.release; }
        res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": sessionId });
        const structuredContent = name === "get_desktop_state"
          ? { capture_id: "capture_" + (++captures).toString().padStart(6, "0"), display: "primary", platform: "linux",
            screen_width: 1024, screen_height: 768, scale_factor: 1.0, ...(locked ? { locked: true } : {}), windows }
          : { delivery: { mode: "not_applicable" }, effect: "unverifiable", route: "global_input" };
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: name }], structuredContent } }));
      })().catch(() => { if (!res.writableEnded) res.writeHead(500).end(); });
    });
  });
  server.on("connection", s => { sockets.add(s); s.once("close", () => sockets.delete(s)); });
  let port = 0;
  do {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject).listen(0, product.host, () => { server.off("error", reject); resolve(); });
    });
    const addr = server.address();
    if (addr && typeof addr !== "string" && addr.port >= 1024 && validPort(addr.port)) port = addr.port;
    else await new Promise<void>(resolve => server.close(() => resolve()));
  } while (!port);
  return {
    port, calls, get initialized() { return initialized; }, get notified() { return notified; },
    setLocked(next: boolean) { locked = next; }, setWindows(next: MockWindow[]) { windows = next; },
    holdNext(tool: string) {
      const entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
      holdCall = { tool, entered: entered.resolve, release: gate.promise };
      return { entered: entered.promise, release: gate.resolve };
    },
    async close() { for (const s of sockets) s.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

function createFakeDocker() {
  const daemon = "live-test-daemon-0001";
  let disk: { Name: string; Labels: Record<string, string>; Driver: string; Scope: string; CreatedAt: string } | undefined;
  let box: {
    Id: string; Name: string; Image: string; State: { Running: boolean };
    Config: { Image: string; Labels: Record<string, string>; User: string; Entrypoint: string[]; Cmd: string[] };
    HostConfig: Record<string, unknown>;
    Mounts: { Name: string; Type: string; Destination: string; RW: boolean }[];
    vncPort: number; driverPort: number;
  } | undefined;
  let serial = 0;
  const calls: string[][] = [], effects: string[] = [];
  const flag = (args: string[], name: string) => { const i = args.indexOf(name); assert(i >= 0 && args[i + 1]); return args[i + 1]!; };
  const parseLabels = (args: string[]) => Object.fromEntries(
    args.flatMap((a, i) => a === "--label" ? [(args[i + 1] ?? "").split("=") as [string, string]] : []),
  );
  const cli: DesktopCli = async args => {
    calls.push([...args]);
    const key = args.at(-1) ?? "", op = args[0] === "info" ? "info" : args.slice(0, 2).join(" ");
    switch (op) {
      case "info": return daemon;
      case "image inspect":
        assert.equal(key, pin.ref);
        return JSON.stringify({ Id: imageId, Os: "linux", Architecture: pin.platform, RepoDigests: [pin.ref] });
      case "volume inspect":
        if (!disk || key !== disk.Name) throw new DesktopError("not_found");
        return JSON.stringify(disk);
      case "container inspect":
        if (!box || (key !== box.Id && "/" + key !== box.Name)) throw new DesktopError("not_found");
        return JSON.stringify(box);
      case "volume create":
        disk = { Name: key, Labels: parseLabels(args), Driver: flag(args, "--driver"), Scope: "local", CreatedAt: "c-" + ++serial };
        effects.push(op); return key;
      case "container create": {
        const mount = /^type=volume,source=([^,]+),target=(.+)$/.exec(flag(args, "--mount"));
        assert(mount && mount[1] && mount[2]);
        const bindings: Record<string, { HostIp: string; HostPort: string }[]> = {};
        let vncPort = 0, driverPort = 0;
        for (const [i, a] of args.entries()) if (a === "-p") {
          const m = /^(127\.0\.0\.1):(\d+):(\d+)$/.exec(args[i + 1] ?? "");
          assert(m && m[1] && m[2] && m[3]);
          bindings[m[3] + "/tcp"] = [{ HostIp: m[1], HostPort: m[2] }];
          if (Number(m[3]) === release.vnc) vncPort = Number(m[2]);
          if (Number(m[3]) === release.driver) driverPort = Number(m[2]);
        }
        assert(vncPort > 1023 && driverPort > 1023 && vncPort !== driverPort);
        box = {
          Id: (++serial).toString(16).padStart(64, "0"), Name: "/" + flag(args, "--name"), Image: imageId, State: { Running: false },
          Config: { Image: args.at(-3)!, Labels: parseLabels(args), User: "1000", Entrypoint: ["/bin/bash"], Cmd: args.slice(-2) },
          HostConfig: { Privileged: false, NetworkMode: "bridge", RestartPolicy: { Name: "no" }, NanoCpus: 2_000_000_000,
            Memory: 2_147_483_648, ShmSize: 536_870_912, PidsLimit: 512, PublishAllPorts: false,
            SecurityOpt: ["no-new-privileges"], Binds: null, PortBindings: bindings, CapAdd: null, Devices: null, IpcMode: "private" },
          Mounts: [{ Name: mount[1], Type: "volume", Destination: mount[2], RW: true }],
          vncPort, driverPort,
        };
        effects.push(op); return box.Id;
      }
      case "container start": assert(box && key === box.Id); box.State.Running = true; effects.push(op); return key;
      case "container stop": assert(box && key === box.Id); box.State.Running = false; effects.push(op); return key;
      case "container rm": assert(box && key === box.Id && !box.State.Running); box = undefined; effects.push(op); return key;
      case "volume rm": assert(!box && disk && disk.Name === key); disk = undefined; effects.push(op); return key;
      default: assert.fail("unexpected CLI op: " + op);
    }
  };
  return { cli, calls, effects, get box() { return box; } };
}

function httpGet(url: URL, path = url.pathname, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest({ agent: false, hostname: product.host, port: url.port, method: "GET", path, headers }, res => {
      const chunks: Buffer[] = [];
      res.on("error", reject).on("data", (d: Buffer) => chunks.push(d));
      res.once("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.setTimeout(5000, () => req.destroy(Error("get timeout")));
    req.on("error", reject).end();
  });
}

async function claimView(view: DesktopView) {
  const url = new URL(view.url);
  assert.match(view.url, /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/view\/[0-9a-f]{64}$/);
  const reply = await httpGet(url, url.pathname, { Origin: parentOrigin });
  assert.equal(reply.status, 200);
  const match = /<script id="pios-desktop-config" type="application\/json">([^<]+)<\/script>/.exec(reply.body);
  assert(match?.[1]);
  const config = JSON.parse(match[1]) as { parentOrigin: string; assetsBase: string; websocketPath: string; takenOver: boolean };
  assert.equal(config.takenOver, view.takenOver);
  return { url, config };
}

async function openViewerWs(url: URL, wsPath: string) {
  const key = randomBytes(16).toString("base64");
  const socket = netConnect(Number(url.port), product.host);
  let bytes = Buffer.alloc(0), closed = false;
  socket.on("error", () => socket.destroy()).once("close", () => { closed = true; });
  socket.on("data", (c: Buffer) => { bytes = Buffer.concat([bytes, c]); });
  socket.write(["GET " + wsPath + " HTTP/1.1", "Host: " + url.host, "Origin: " + url.origin,
    "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Key: " + key,
    "Sec-WebSocket-Version: 13", "Sec-WebSocket-Protocol: binary", "", ""].join("\r\n"));
  await until(() => closed || bytes.includes("\r\n\r\n"));
  const head = bytes.subarray(0, bytes.indexOf("\r\n\r\n")).toString("ascii");
  const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  assert(head.startsWith("HTTP/1.1 101 ") && head.includes("Sec-WebSocket-Accept: " + accept), head);
  const mask = randomBytes(4);
  return {
    socket, get closed() { return closed; },
    sendByte(v: number) { socket.write(Buffer.concat([Buffer.from([0x82, 0x81]), mask, Buffer.from([v ^ (mask[0] ?? 0)])])); },
  };
}

async function makeDesktopEnv(t: TestContext, drainTimeoutMs?: number) {
  const docker = createFakeDocker();
  let token = randomBytes(32).toString("hex");
  const mcp = await startGuestMcpFixture(() => token);
  let kasm: Awaited<ReturnType<typeof startKasmOnPort>> | undefined;
  const sha256 = createHash("sha256").update(Buffer.from("export default class OfflineRFB {}\n")).digest("hex");
  t.after(async () => { await kasm?.close(); await mcp.close(); });
  const desktopFixture: DesktopLifecycleFixture = {
    cli: docker.cli,
    async boot(_cli, _id, signal) {
      signal.throwIfAborted();
      const vncPw = randomBytes(32).toString("hex");
      token = randomBytes(32).toString("hex");
      await kasm?.close();
      assert(docker.box);
      kasm = await startKasmOnPort(docker.box.vncPort, vncPw);
      return { vncPw, cuaToken: token, cert: kasm.cert, fingerprint: kasm.fingerprint };
    },
    viewer: { parentOrigin, sha256 },
    guest: () => ({ driverPort: mcp.port }),
    ...(drainTimeoutMs !== undefined ? { drainTimeoutMs } : {}),
  };
  return { docker, mcp, desktopFixture, get kasm() { assert(kasm); return kasm; } };
}

test("默认不开机；开机就绪后开放画面与能力；冷重启不猜旧密码；停机/重置/删除/关宿主立拆通道", async t => {
  const f = fixture(t), env = await makeDesktopEnv(t);
  const host = await startHost(f, {}, undefined, undefined, undefined, undefined, env.desktopFixture);
  let closedHost = false;
  try {
    const call = commandClient(host.bootstrap);
    assert.equal(env.docker.calls.length, 0);
    assert.deepEqual(ok(await call({ kind: "tools.capabilities" })).assistantDesktop,
      { available: false, reason: "desktop_unchecked", detail: "尚未检查本机容器服务" });
    assert.deepEqual(await call({ kind: "desktop.view" }), { ok: false, code: "unavailable" });
    assert.deepEqual(await call({ kind: "desktop.control", takenOver: true }), { ok: false, code: "unavailable" });

    const started = ok(await call({ kind: "desktop.start" }));
    assert(started.state === "running" && started.error === null && started.takenOver === false && env.mcp.initialized && env.mcp.notified);
    const caps1 = ok(await call({ kind: "tools.capabilities" }));
    assert(caps1.assistantDesktop.available === true && caps1.assistantDesktop.reason === null);

    const claimed1 = await claimView(ok(await call({ kind: "desktop.view" })));
    assert.equal((await httpGet(claimed1.url)).status, 410);
    const ws1 = await openViewerWs(claimed1.url, claimed1.config.websocketPath);
    assert.deepEqual(env.kasm.roles, ["kasm_viewer"]);
    ws1.sendByte(7); await delay(20); assert.deepEqual(env.kasm.input, []);

    assert.equal(ok(await call({ kind: "desktop.stop" })).state, "ready");
    await until(() => ws1.closed);
    await assert.rejects(httpGet(claimed1.url));
    assert.equal(ok(await call({ kind: "tools.capabilities" })).assistantDesktop.available, false);

    assert.equal(ok(await call({ kind: "desktop.start" })).state, "running");
    const view2 = ok(await call({ kind: "desktop.view" }));
    assert.equal(ok(await call({ kind: "desktop.reset", confirm: true })).state, "ready");
    await assert.rejects(httpGet(new URL(view2.url)));
    assert.equal(ok(await call({ kind: "desktop.start" })).state, "running");
    const view3 = ok(await call({ kind: "desktop.view" }));
    const removed = ok(await call({ kind: "desktop.remove", confirm: true }));
    assert(removed.state === "ready" && removed.hasData === false);
    await assert.rejects(httpGet(new URL(view3.url)));
    await host.close(); closedHost = true;
  } finally { if (!closedHost) await host.close(); }

  const writer = acquireWriter(f);
  let crashed: ReturnType<typeof createDesktopLifecycle> | undefined;
  try {
    crashed = createDesktopLifecycle(writer, env.desktopFixture);
    assert.equal((await crashed.execute({ kind: "desktop.start" })).state, "running");
  } finally { writer.close(); await crashed?.close().catch(() => {}); }
  env.docker.calls.length = 0;
  const coldHost = await startHost(f, {}, undefined, undefined, undefined, undefined, env.desktopFixture);
  try {
    const coldCall = commandClient(coldHost.bootstrap);
    assert.equal(env.docker.calls.length, 0);
    assert.equal(ok(await coldCall({ kind: "desktop.status", check: true })).state, "running");
    const coldCaps = ok(await coldCall({ kind: "tools.capabilities" }));
    assert(coldCaps.assistantDesktop.available === false && coldCaps.assistantDesktop.reason === "desktop_running");
    assert.deepEqual(await coldCall({ kind: "desktop.view" }), { ok: false, code: "unavailable" });
    assert.deepEqual(await coldCall({ kind: "desktop.control", takenOver: true }), { ok: false, code: "unavailable" });
  } finally { await coldHost.close(); }
  assert.equal(env.docker.box, undefined);
});

test("接管先关闸并等待在途输入排空（超时拒放可写画面），交回立撤可写画面并恢复员工资格", async t => {
  const f = fixture(t), env = await makeDesktopEnv(t, 180);
  let deniedDuringTakeover = false, stage = 1;
  const opts: Parameters<typeof scenario>[1] = {
    capabilities: ["desktop.attach", "desktop.input", "desktop.screen"],
    worker(goal, model, res, replies) {
      if (stage === 1) {
        if (replies.length === 0) callTool(res, "desktop.attach", {}, "a1");
        else if (replies.length === 1) callTool(res, "desktop.input", { kind: "click", display: "primary", x: 50, y: 60 }, "c1");
        else if (replies.length === 2) {
          assert.equal(obj(replies[1]).confirmed, true);
          callTool(res, "desktop.input", { kind: "type", text: "blocked-during-takeover" }, "t1");
        } else {
          assert.equal(obj(replies[2]).denied, true);
          deniedDuringTakeover = true;
          callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "d1");
        }
      } else {
        if (replies.length === 0) callTool(res, "desktop.attach", {}, "a2");
        else if (replies.length === 1) callTool(res, "desktop.screen", {}, "s2");
        else if (replies.length === 2) {
          assert.equal(obj(replies[1]).display, "primary");
          callTool(res, "desktop.input", { kind: "type", text: "after-handback" }, "t2");
        } else {
          assert.equal(obj(replies[2]).confirmed, true);
          callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "d2");
        }
      }
      return true;
    },
  };
  const provider = await scenario(t, opts);
  const host = await startHost(f, {}, undefined, undefined, undefined, undefined, env.desktopFixture);
  try {
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "channel.put", channel: provider.definition, expectedRevision: 0 }));
    ok(await call({ kind: "account.put", expectedRevision: 1,
      account: { channel: "loop", id: "test", auth: "api_key", proxyId: null }, secret: "offline-only" }));
    ok(await call({ kind: "company.initialize", setup: companySetup }));
    ok(await call({ kind: "tools.policy.set", expectedRev: 1, patch: { assistantDesktop: true } }));
    assert.equal(ok(await call({ kind: "desktop.start" })).state, "running");

    const readPage = await claimView(ok(await call({ kind: "desktop.view" })));
    const readWs = await openViewerWs(readPage.url, readPage.config.websocketPath);
    const cursor0 = ok(await call({ kind: "stream.after", cursor: 0, waitMs: 0 })).nextCursor;
    ok(await call({ kind: "message.submit", message: { clientId: "takeover-1", content: "接管演练1" } }));
    const view = async () => ok(await call({ kind: "console.snapshot" }));
    const nextCard = () => poll(async () => (await view()).waiting[0]);

    ok(await call({ kind: "decision.respond", response: { ...binding(await nextCard()), decision: "approve" } }));
    const clickCard = await nextCard();
    const held = env.mcp.holdNext("click");
    ok(await call({ kind: "decision.respond", response: { ...binding(clickCard), decision: "approve" } }));
    await held.entered;

    // Timeout protection keeps read-only viewer untouched when in-flight action exceeds drainTimeoutMs.
    assert.deepEqual(await call({ kind: "desktop.control", takenOver: true }), { ok: false, code: "busy" });
    assert(readWs.closed === false && env.kasm.roles.length === 1 && env.kasm.roles[0] === "kasm_viewer");

    // Normal drain waits for in-flight action before revoking read-only and switching to kasm_user.
    let settledControl = false;
    const taking = call({ kind: "desktop.control", takenOver: true }).then(r => { settledControl = true; return r; });
    await delay(40); assert.equal(settledControl, false);
    held.release();
    assert.equal(ok(await taking).takenOver, true);
    await until(() => readWs.closed);
    assert.equal((await httpGet(readPage.url, readPage.config.assetsBase + "/core/rfb.js")).status, 410);
    const capsTaken = ok(await call({ kind: "tools.capabilities" }));
    assert(capsTaken.assistantDesktop.available === false && capsTaken.assistantDesktop.reason === "desktop_running");
    assert(ok(await call({ kind: "stream.after", cursor: cursor0, waitMs: 500 })).frames.some(x => x.kind === "desktop.changed"));

    const writeView = ok(await call({ kind: "desktop.view" }));
    assert.equal(writeView.takenOver, true);
    const writePage = await claimView(writeView);
    const writeWs = await openViewerWs(writePage.url, writePage.config.websocketPath);
    writeWs.sendByte(23);
    await until(() => env.kasm.input.includes(23));
    assert.deepEqual(env.kasm.roles, ["kasm_viewer", "kasm_user"]);

    await until(() => deniedDuringTakeover);
    await poll(async () => { const s = await view(); return s.recent.length === 1 ? s : undefined; });
    assert.equal(env.mcp.calls.filter(c => c.name === "type_text").length, 0);

    // Handback revokes writable session immediately, restores capability, and rejects replayed tickets.
    assert.equal(ok(await call({ kind: "desktop.control", takenOver: false })).takenOver, false);
    await until(() => writeWs.closed);
    assert.equal((await httpGet(writePage.url, writePage.config.assetsBase + "/core/rfb.js")).status, 410);
    assert.equal(ok(await call({ kind: "tools.capabilities" })).assistantDesktop.available, true);
    assert.equal((await call({ kind: "decision.respond", response: { ...binding(clickCard), decision: "approve" } })).ok, false);

    stage = 2;
    opts.reuse = ok(await call({ kind: "department.view" }))[0]!.id;
    ok(await call({ kind: "message.submit", message: { clientId: "takeover-2", content: "接管演练2" } }));
    ok(await call({ kind: "decision.respond", response: { ...binding(await nextCard()), decision: "approve" } }));
    ok(await call({ kind: "decision.respond", response: { ...binding(await nextCard()), decision: "approve" } }));
    await poll(async () => { const s = await view(); return s.recent.length === 2 ? s : undefined; });
    assert.deepEqual(env.mcp.calls.filter(c => c.name === "type_text").map(c => c.arguments),
      [{ scope: "desktop", text: "after-handback" }]);
  } finally { await host.close(); }
});

test("单租约控制：并发 attach 在审批或消费票据前干净报 desktop_busy 且无 unknown；detach/结束只释租不关机", async t => {
  const f = fixture(t), env = await makeDesktopEnv(t);
  const writer = acquireWriter(f);
  const lifecycle = createDesktopLifecycle(writer, env.desktopFixture);
  try {
    assert.equal((await lifecycle.execute({ kind: "desktop.start" })).state, "running");
    const h = await lab(t, { desktop: createManagedDesktopEngine(lifecycle) });
    h.policy({ assistantDesktop: true });
    const caps = ["desktop.attach", "desktop.screen", "desktop.input", "desktop.detach"];
    const a = h.open("岗位A", caps), b = h.open("岗位B", caps);

    const attachA = a.call("desktop.attach"), attachB = b.call("desktop.attach");
    a.decide();
    assert.equal((await attachA).ready, true);
    const cardB = b.decide();
    const resB = await attachB;
    assert(resB.denied === true && resB.code === "conflict" && resB.reason === "desktop_busy");
    assert.equal(h.s.getMissionTree(b.root.id).approvals.find(c => c.id === cardB.id)?.consumedAt, null);
    assert.deepEqual(h.s.getMissionTree(b.root.id).runs.find(r => r.id === b.run.id)?.pendingUnknownEffects, []);

    const immediateB = await b.call("desktop.attach");
    assert(immediateB.code === "conflict" && immediateB.reason === "desktop_busy" && h.s.getConsoleSnapshot().waiting.length === 0);

    const stopsBefore = env.docker.effects.filter(e => e === "container stop").length;
    const detachA = a.call("desktop.detach"); a.decide();
    assert.equal((await detachA).closed, true);
    assert(env.docker.effects.filter(e => e === "container stop").length === stopsBefore && lifecycle.capability().available);

    const attachB2 = b.call("desktop.attach"); b.decide();
    assert.equal((await attachB2).ready, true);
    b.stop(); await h.kit.finish(b.run.id);
    assert(env.docker.effects.filter(e => e === "container stop").length === stopsBefore && lifecycle.capability().available);

    const c = h.open("岗位C", caps), attachC = c.call("desktop.attach"); c.decide();
    assert.equal((await attachC).ready, true);
    await h.kit.finish(c.run.id);
  } finally { try { await lifecycle.close(); } finally { writer.close(); } }
});

test("客体 MCP 端到端：click/type/hotkey(cmd->super)/scroll 全闭环，硬拒 clipboard 与可见敏感窗口", async t => {
  const f = fixture(t), env = await makeDesktopEnv(t);
  const writer = acquireWriter(f), lifecycle = createDesktopLifecycle(writer, env.desktopFixture);
  try {
    assert.equal((await lifecycle.execute({ kind: "desktop.start" })).state, "running");
    const h = await lab(t, { desktop: createManagedDesktopEngine(lifecycle) });
    h.policy({ assistantDesktop: true });
    const a = h.open("操作员", ["desktop.attach", "desktop.screen", "desktop.input", "desktop.detach"]);
    const attached = a.call("desktop.attach"); a.decide();
    assert.equal((await attached).ready, true);

    const screen = await a.call("desktop.screen");
    assert(screen.display === "primary" && screen.index === 1 && Array.isArray(screen.elements) && screen.elements.length === 2);

    const approveInput = async (args: Record<string, unknown>) => {
      const pending = a.call("desktop.input", args);
      const card = await poll(async () => h.s.getConsoleSnapshot().waiting.find(v => v.runId === a.run.id));
      a.decide("approve", card);
      return pending;
    };
    for (const action of [
      { kind: "click", display: "primary", x: 320, y: 240 },
      { kind: "type", text: "hello pios" },
      { kind: "hotkey", keys: ["cmd", "shift", "k"] },
      { kind: "scroll", display: "primary", x: 400, y: 330, direction: "down", amount: 5 },
    ]) assert.equal((await approveInput(action)).confirmed, true);

    const clickCall = env.mcp.calls.find(c => c.name === "click");
    assert(clickCall && clickCall.arguments.scope === "desktop" && clickCall.arguments.x === 320 &&
      clickCall.arguments.y === 240 && clickCall.arguments.button === "left" && clickCall.arguments.count === 1);
    assert.match(String(clickCall.arguments.capture_id), /^capture_\d{6}$/);
    assert.deepEqual(env.mcp.calls.find(c => c.name === "type_text")?.arguments, { scope: "desktop", text: "hello pios" });
    assert.deepEqual(env.mcp.calls.find(c => c.name === "press_key")?.arguments,
      { scope: "desktop", key: "k", modifiers: ["super", "shift"] });
    assert.deepEqual(env.mcp.calls.find(c => c.name === "scroll")?.arguments,
      { scope: "desktop", direction: "down", amount: 5, x: 400, y: 330 });

    assert.equal((await a.call("desktop.input", { kind: "click", display: "primary", x: 1024, y: 10 })).denied, true);
    const clip = await a.call("desktop.input", { kind: "clipboard", text: "secret" });
    assert(clip.denied === true && clip.reason === "clipboard_unsupported");
    assert.equal(env.mcp.calls.filter(c => c.name !== "get_desktop_state").length, 4);

    env.mcp.setWindows([
      { pid: 101, window_id: 1, app_name: "1Password", title: "Vault", is_on_screen: true, z_index: 0 },
      { pid: 202, window_id: 2, app_name: "Xfce4-terminal", title: "Terminal", is_on_screen: true, z_index: 5, active: true },
    ]);
    assert.equal((await a.call("desktop.screen")).reason, "protected_screen");
    assert.equal((await a.call("desktop.input", { kind: "type", text: "nope" })).reason, "protected_screen");

    env.mcp.setWindows([{ pid: 202, window_id: 2, app_name: "Xfce4-terminal", title: "Terminal", is_on_screen: true, z_index: 1, active: true }]);
    env.mcp.setLocked(true); assert.equal((await a.call("desktop.screen")).reason, "protected_screen");
    env.mcp.setLocked(false);

    env.mcp.setWindows([
      { pid: 101, window_id: 1, app_name: "1Password", title: "Hidden", is_on_screen: false, z_index: 0 },
      { pid: 202, window_id: 2, app_name: "Xfce4-terminal", title: "Terminal", is_on_screen: true, z_index: 1, active: true },
    ]);
    assert.equal((await a.call("desktop.screen")).display, "primary");

    await lifecycle.execute({ kind: "desktop.control", takenOver: true });
    assert(lifecycle.capability().available === false && lifecycle.capability().reason === "desktop_running");
    assert((await a.call("desktop.screen")).denied === true && (await a.call("desktop.input", { kind: "type", text: "blocked" })).denied === true);
    assert.equal(env.mcp.calls.filter(c => c.name === "type_text").length, 1);
    await h.kit.finish(a.run.id);
  } finally { try { await lifecycle.close(); } finally { writer.close(); } }
});

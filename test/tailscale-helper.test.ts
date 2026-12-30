import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { Server } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CompanyError } from "@pios/company";
import { isRemotePeerCommandName, isToolsAdminCommandName, PRODUCT_MANIFEST } from "@pios/contracts";
import { commandClient, createDesktopLifecycle } from "@pios/platform";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createRemoteGateway } from "../apps/desktop/remote-gateway.ts";
import { addressHints, findTailscaleIpv4, postPeer } from "../apps/desktop/remote-network.ts";
import { createTailscaleHelper, type TailscaleHelper } from "../apps/desktop/tailscale-helper.ts";
import { desktopBinary, missingDesktop } from "../packages/platform/src/containers.ts";
import { tailscaleDownloader } from "../packages/runtime/src/transport.ts";
import { environment, ok, server } from "./runtime-support.ts";
import { fixture, repo } from "./support.ts";
import { poll } from "./tools-support.ts";

type Fixture = NonNullable<Parameters<typeof createTailscaleHelper>[0]["fixture"]>;
const base: Fixture = { platform: "win32", exists: () => false, ipv4: () => null,
  cli: async () => assert.fail("unexpected CLI"), launch: async () => assert.fail("unexpected launch") };
const mock = (t: TestContext, overrides: Partial<Fixture> = {}) =>
  createTailscaleHelper({ ...environment(t), fixture: { ...base, ...overrides } });
const finish = (helper: TailscaleHelper) => poll(async () => {
  const view = await helper.status();
  return view.state === "installing" ? undefined : view;
});
function interfaces(t: TestContext, ips: () => string[]) {
  const stub = t.mock.method(os, "networkInterfaces", () => ({ lan: ips().map(address => ({
    family: "IPv4" as const, address, internal: false, netmask: "255.255.255.0", mac: "", cidr: null,
  })) }));
  syncBuiltinESMExports();
  t.after(() => { stub.mock.restore(); syncBuiltinESMExports(); });
}

test("Tailscale 只读状态、网卡兜底与固定 Windows 目录；非法登录地址和 Peer 信息不回显", async t => {
  const h = environment(t);
  const create = (overrides: Partial<Fixture>) => createTailscaleHelper({ ...h, fixture: { ...base, ...overrides } });
  assert.equal((await create({}).status()).state, "not_installed");
  const unsupported = create({ platform: "linux" });
  assert.equal((await unsupported.status()).state, "unsupported");
  await assert.rejects(unsupported.install(), { code: "unavailable" });
  assert.equal((await create({ ipv4: () => "100.127.21.9" }).status()).state, "connected");
  assert.equal((await create({ ipv4: () => "100.128.21.9" }).status()).state, "not_installed");
  const bin = "F:\\Apps\\Tailscale\\tailscale.exe", gui = bin.replace(".exe", "-ipn.exe");
  for (const alt of ["D:\\Program Files\\Tailscale\\tailscale.exe", "E:\\Program Files\\Tailscale\\tailscale-ipn.exe"]) {
    assert.equal((await create({ exists: f => f === alt }).status()).installed, true);
  }
  const targets: string[] = [];
  let url = "https://login.tailscale.com.evil.invalid/hidden", running = false;
  const helper = create({ env: { ProgramW6432: "F:\\Apps", ProgramFiles: "C:\\..\\unsafe", PATH: "bad" },
    exists(file) { assert.doesNotMatch(file, /unsafe|bad/); return file === bin || file === gui; },
    async cli(path) {
      assert.equal(path, bin);
      return JSON.stringify({ BackendState: running ? "Running" : "NeedsLogin", Version: "1.2.3\nhidden",
        AuthURL: url, Peer: [{ name: "hidden" }], User: "hidden", TailscaleIPs: ["::1", "100.63.1.2", "100.64.1.1"] });
    }, async launch(target) { targets.push(target); } });
  const before = await helper.status();
  assert.equal(before.state, "needs_login"); assert.equal(before.version, "1.2.3"); assert.equal(before.authUrl, null);
  assert.doesNotMatch(JSON.stringify(before), /hidden|Peer|User/);
  for (url of ["http://login.tailscale.com/", "https://user@login.tailscale.com/", "https://login.tailscale.com:8443/"])
    assert.equal((await helper.status()).authUrl, null);
  url = "https://login.tailscale.com/a/example";
  await helper.login(); assert.deepEqual(targets, [url, gui]);
  running = true;
  const after = await helper.login();
  assert.equal(after.state, "connected"); assert.equal(after.ipv4, "100.64.1.1"); assert.equal(targets.length, 2);
});

test("macOS 检测固定应用，CLI 不可用时读取网卡，登录打开客户端", async t => {
  let ip: string | null = null;
  const opened: string[] = [];
  const helper = mock(t, { platform: "darwin", exists: file => file.startsWith("/Applications/Tailscale.app"),
    ipv4: () => ip, cli: async () => { throw Error("not available"); }, async launch(file) { opened.push(file); } });
  assert.equal((await helper.login()).state, "needs_login"); assert.deepEqual(opened, ["/Applications/Tailscale.app"]);
  ip = "100.80.1.1";
  assert.equal((await helper.status()).state, "connected");
});

for (const platform of ["win32", "darwin"] as const) test(`${platform} 安装流、重入保护、下载进度、拉起与就绪`, async t => {
  const mac = platform === "darwin", name = mac ? "Tailscale-latest-macos.pkg" : "tailscale-setup-latest.exe";
  const bytes = Buffer.alloc(mac ? 1048576 : 102400, 7);
  bytes.write(mac ? "xar!" : "MZ");
  const go = Promise.withResolvers<void>(), launched = Promise.withResolvers<void>();
  let hits = 0, opens = 0, ip: string | null = null;
  const site = await server(t, async (_, res, req) => {
    hits++;
    assert.equal(req.headers["user-agent"], `${PRODUCT_MANIFEST.productId}/${PRODUCT_MANIFEST.buildId}`);
    if (req.url === "/start") { res.writeHead(302, { Location: "/asset" }).end(); return; }
    res.writeHead(200, { "Content-Length": bytes.length }); res.write(bytes.subarray(0, 1));
    await go.promise; res.end(bytes.subarray(1));
  });
  const h = environment(t);
  const helper = createTailscaleHelper({ ...h, fixture: { ...base, platform, url: site.url + "/start", ipv4: () => ip,
    async launch(file, kind) {
      assert.equal(kind, "installer"); assert.equal(file, join(h.writer.root, "tmp", name));
      assert.deepEqual(readFileSync(file), bytes); opens++; await launched.promise;
    } } });
  await assert.rejects(helper.install("missing"), { code: "proxy_unavailable" });
  const [a, b] = await Promise.all([helper.install(null), helper.install()]);
  assert.equal(a.state, "installing"); assert.equal(b.installPhase, "downloading");
  await poll(async () => (await helper.status()).downloadedBytes === 1 ? true : undefined);
  assert.equal((await helper.status()).totalBytes, bytes.length); go.resolve();
  await poll(async () => opens ? true : undefined);
  assert.equal((await helper.install()).installPhase, "launching"); launched.resolve();
  const done = await finish(helper);
  assert.equal(done.installPhase, "launched"); assert.equal(done.downloadedBytes, bytes.length);
  assert.equal(hits, 2); assert.equal(opens, 1);
  ip = "100.70.1.2";
  assert.equal((await helper.status()).installPhase, null);
  await helper.close();
});

test("坏魔数、大小不符、跨源及第四跳全部拒绝，关闭清理部分下载", async t => {
  let foreign = 0, hops = 0;
  const other = await server(t, (_, res) => { foreign++; res.end(); });
  const site = await server(t, (_, res, req) => {
    switch (req.url) {
      case "/large": res.writeHead(200, { "Content-Length": 64 * 1048576 + 1 }); res.write("MZ"); break;
      case "/small": res.end("MZ"); break;
      case "/stall": res.write("MZ"); break;
      case "/cross": res.writeHead(302, { Location: other.url }).end(); break;
      case "/loop": hops++; res.writeHead(307, { Location: "/loop" }).end(); break;
      default: res.end(Buffer.alloc(102400));
    }
  });
  const h = environment(t);
  for (const route of ["bad", "small", "large", "cross", "loop", "stall"]) {
    const helper = createTailscaleHelper({ ...h, fixture: { ...base, url: site.url + "/" + route } });
    await helper.install();
    if (route === "stall") await poll(async () => (await helper.status()).downloadedBytes === 2 ? true : undefined);
    else {
      const result = await finish(helper);
      assert.equal(result.installPhase, "error");
      assert.match(result.lastError!, /cross|loop/.test(route) ? /网络/ : /校验/);
    }
    await helper.close();
    assert.deepEqual(readdirSync(join(h.writer.root, "tmp")).filter(p => /\.part$|\.exe$/.test(p)), []);
  }
  assert.equal(foreign, 0); assert.equal(hops, 4);
});

test("取消下载会回收临时文件、重置状态并允许重试；管理命令不暴露给岗位工具", async t => {
  const h = environment(t); let requests = 0;
  const site = await server(t, (_, res) => { requests++; res.writeHead(200, { "Content-Length": 204800 }); res.write("MZ"); });
  const helper = createTailscaleHelper({ ...h, fixture: { ...base, url: site.url } });
  const idle = await helper.cancel();
  assert.equal(idle.state, "not_installed");
  await helper.install();
  await poll(async () => (await helper.status()).downloadedBytes === 2 ? true : undefined);
  const cancelled = await helper.cancel();
  assert.match(cancelled.detail, /已取消下载/);
  assert.equal(cancelled.state, "not_installed"); assert.equal(cancelled.installPhase, null);
  assert.equal(cancelled.downloadedBytes, 0); assert.equal(cancelled.totalBytes, null); assert.equal(cancelled.lastError, null);
  assert.deepEqual(readdirSync(join(h.writer.root, "tmp")).filter(p => p.endsWith(".part")), []);
  await helper.install();
  await poll(async () => (await helper.status()).downloadedBytes === 2 ? true : undefined);
  await helper.close();
  assert.equal(requests, 2);
  assert.deepEqual(readdirSync(join(h.writer.root, "tmp")).filter(p => p.endsWith(".part")), []);
  for (const name of ["remote.tailscale.cancel", "remote__configure", "ｐｅｅｒ．connect", "peer.remove"]) {
    assert(isRemotePeerCommandName(name) && isToolsAdminCommandName(name), name);
  }
  for (const roleTool of ["pi.peer.list", "pi.peer.ping", "pi.peer.ask"]) {
    assert(!isRemotePeerCommandName(roleTool) && !isToolsAdminCommandName(roleTool), roleTool);
  }
});

test("官方源精确匹配、离线拒真实下载、固定代理拒绝时不直连", async t => {
  const download = tailscaleDownloader(null)(new AbortController().signal);
  const consume = async () => assert.fail("unexpected bytes");
  for (const path of ["tailscale-setup-latest.exe", "Tailscale-latest-macos.pkg"]) {
    const url = "https://pkgs.tailscale.com/stable/" + path;
    await assert.rejects(download(url, consume), { reason: "network_disabled" });
    await assert.rejects(download(url + ".other", consume), { reason: "invalid_release" });
    await assert.rejects(download(url.replace("pkgs.", "other."), consume), { reason: "invalid_release" });
  }
  let direct = 0, connects = 0;
  const site = await server(t, (_, res) => { direct++; res.end(); });
  const proxy = await server(t, () => assert.fail("CONNECT expected"));
  proxy.h.on("connect", (_, socket) => { connects++; socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); });
  const h = environment(t);
  await h.runtime.change({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "bound", url: proxy.url } });
  const helper = createTailscaleHelper({ ...h, fixture: { ...base, url: site.url } });
  await helper.install("bound");
  assert.match((await finish(helper)).lastError!, /固定代理不可用/);
  assert.equal(connects, 1); assert.equal(direct, 0);
  await assert.rejects(createTailscaleHelper(h).install(), { code: "unavailable" });
});

test("Windows 系统启动器仅用固定 .NET BCL 脚本，目标不拼入脚本文本", () => {
  const src = readFileSync(join(repo, "apps/desktop/tailscale-helper.ts"), "utf8");
  const script = /const windowsOpen = String.raw`([^`]+)`/.exec(src)?.[1];
  assert(script); assert.match(script, /PIOS_TS_TARGET_B64/); assert.match(script, /UseShellExecute = \$true/);
  assert.doesNotMatch(script, /\||\$\{|\b[a-z]+-[a-z]+\b/i);
});

test("选择 LAN 时局域网地址排第一；Tailscale 模式只返回专网地址", t => {
  interfaces(t, () => ["100.64.2.3", "192.168.1.8", "100.128.2.3"]);
  assert.deepEqual(addressHints("lan", 18421).map(x => x.host), ["192.168.1.8", "100.64.2.3", "127.0.0.1"]);
  assert.equal(addressHints("tailscale", 18421)[0]?.host, "100.64.2.3");
  assert.equal(findTailscaleIpv4(), "100.64.2.3");
});

test("远端不可达时提示检查防火墙与本地网络，不回显请求或底层异常", async t => {
  const site = await server(t, (_, res) => { res.destroy(); });
  await assert.rejects(postPeer(site.url, "/api/peer/pair", Buffer.from('{}'), { "x-example": "private-marker" },
    AbortSignal.timeout(2000)), (e: unknown) => {
    assert(e instanceof CompanyError); assert.equal(e.code, "unavailable");
    const detail = e.presentation?.userDetail ?? "";
    assert(detail.includes(new URL(site.url).host)); assert.match(detail, /防火墙.*本地网络/);
    assert.doesNotMatch(detail, /private-marker|ECONNRESET|socket/); return true;
  });
});

for (const action of ["tailscaleStatus", "tailscaleLogin"] as const) test(`${action} 就绪后重新监听 Tailscale，不重复重绑`, async t => {
  let ready = false;
  interfaces(t, () => ready ? ["100.75.1.9"] : []);
  const h = environment(t);
  const tailscale = createTailscaleHelper({ ...h, fixture: { ...base, ipv4: findTailscaleIpv4 } });
  const gateway = createRemoteGateway({ ...h, tailscale, orchestrator: () => { throw Error(); },
    approvals: createChatApprovals(h.store, () => {}), dispatchCommand: async () => ({ ok: false, code: "denied" }) });
  const requested: string[] = [];
  // Exercise the real listener lifecycle, but never bind a non-loopback test socket.
  const listen = Server.prototype.listen, address = Server.prototype.address;
  const mapped = new WeakSet<Server>();
  t.mock.method(Server.prototype, "listen", new Proxy(listen, { apply(fn, self: Server, args: unknown[]) {
    requested.push(String(args[1]));
    if (args[1] === "100.75.1.9") { mapped.add(self); args[1] = "127.0.0.1"; }
    assert.equal(args[1], "127.0.0.1"); return Reflect.apply(fn, self, args);
  } }));
  t.mock.method(Server.prototype, "address", function(this: Server) {
    const a = address.call(this);
    return mapped.has(this) && a && typeof a === "object" ? { ...a, address: "100.75.1.9" } : a;
  });
  try {
    assert.equal((await gateway.configure({ enabled: true, bindMode: "tailscale", port: 0 })).boundHost, "127.0.0.1");
    ready = true;
    await Promise.all([gateway[action](), gateway[action]()]);
    assert.equal(gateway.status().boundHost, "100.75.1.9");
    assert.deepEqual(requested, ["127.0.0.1", "100.75.1.9"]);
    assert.equal(gateway.status().lastError, null);
  } finally { await gateway.close(); }
});

test("本机 IPC 允许空或省略代理与取消，已配对手机四条命令均被硬拒绝", async t => {
  const host = await startHost(fixture(t));
  try {
    const call = commandClient(host.bootstrap);
    assert(ok(await call({ kind: "remote.tailscale.status" })).downloadPageUrl.startsWith("https://tailscale.com/"));
    assert(ok(await call({ kind: "remote.tailscale.cancel" })).downloadPageUrl.startsWith("https://tailscale.com/"));
    for (const patch of [{}, { proxyId: null }]) {
      const result = await call({ kind: "remote.tailscale.install", ...patch });
      assert(!result.ok); assert.equal(result.code, "unavailable");
    }
    const cfg = ok(await call({ kind: "remote.configure", patch: { enabled: true, bindMode: "loopback", port: 0 } }));
    const ticket = ok(await call({ kind: "remote.pair.create" }));
    const post = (path: string, body: object, cookie = "") => fetch(`http://127.0.0.1:${cfg.boundPort}/api/remote/${path}`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Pios-Remote": "1", cookie }, body: JSON.stringify(body),
    });
    const reply = await post("pair", { code: ticket.code });
    assert.equal(reply.status, 200);
    const session = reply.headers.get("set-cookie")!.split(";")[0]!;
    for (const action of ["install", "cancel", "login", "status"]) {
      const r = await post("command", { kind: "remote.tailscale." + action }, session);
      assert.equal(r.status, 403); assert.equal((await r.json()).code, "denied");
    }
  } finally { await host.close(); }
});

test("Windows Docker 白名单支持自定义目录、多盘符和 Rancher，不扫描 PATH", () => {
  const env = { ProgramFiles: "F:\\Apps", ProgramW6432: "G:\\Software", LOCALAPPDATA: "H:\\Local",
    "ProgramFiles(x86)": "I:\\Apps", PATH: "X:\\unknown" };
  for (const target of ["D:\\Docker\\resources\\bin\\docker.exe", "E:\\Docker\\Docker\\resources\\bin\\docker.exe",
    "F:\\Apps\\Docker\\Docker\\resources\\bin\\docker.exe", "G:\\Software\\Rancher Desktop\\resources\\resources\\win32\\bin\\docker.exe",
    "H:\\Local\\Programs\\Docker\\Docker\\resources\\bin\\docker.exe", "I:\\Apps\\Docker\\Docker\\resources\\bin\\docker.exe"])
    assert.equal(desktopBinary("win32", file => file === target, env), target);
  const paths: string[] = [];
  desktopBinary("win32", file => { paths.push(file); return false; }, { ...env, ProgramFiles: "F:\\..\\bad" });
  assert.equal(paths[0], "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe");
  assert.equal(paths.length, new Set(paths).size); assert.doesNotMatch(paths.join(" "), /unknown|bad/);
  assert.doesNotMatch(missingDesktop(null, "win32").detail, /OrbStack|Lima/);
});

test("同一个桌面生命周期中，重新检查可从缺失进入 Docker 服务检测", async t => {
  const h = environment(t);
  let binary: string | undefined;
  const desktop = createDesktopLifecycle(h.writer, { probeBinary: () => binary });
  const check = () => desktop.execute({ kind: "desktop.status", check: true });
  try {
    assert.equal((await check()).state, "runtime_missing");
    binary = join(h.f.testBase, "fixture-no-daemon");
    const refreshed = await check();
    assert.equal(refreshed.runtime, "Docker"); assert.equal(refreshed.state, "daemon_unavailable");
    binary = undefined;
    assert.equal((await check()).runtime, null);
  } finally { await desktop.close(); }
});

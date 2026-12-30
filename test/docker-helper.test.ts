import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CompanyError } from "@pios/company";
import { isDesktopCommandName, isToolsAdminCommandName, PRODUCT_MANIFEST } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { createDockerHelper, type DockerHelper } from "../apps/desktop/docker-helper.ts";
import { startHost } from "../apps/desktop/host.ts";
import { dockerDownloader } from "../packages/runtime/src/transport.ts";
import { environment, ok, server } from "./runtime-support.ts";
import { fixture, repo } from "./support.ts";
import { poll } from "./tools-support.ts";

type Fixture = NonNullable<Parameters<typeof createDockerHelper>[0]["fixture"]>;
const base: Fixture = { platform: "win32", arch: "x64", minBytes: 512, exists: () => false,
  launch: async () => assert.fail("unexpected launch") };
const finish = (d: DockerHelper) => poll(async () => d.status().state === "installing" ? undefined : d.status());
const assets = [
  ["win32", "x64", "win/main/amd64/Docker%20Desktop%20Installer.exe"],
  ["darwin", "arm64", "mac/main/arm64/Docker.dmg"],
  ["darwin", "x64", "mac/main/amd64/Docker.dmg"],
] as const;

test("Docker 各架构状态、盘符和固定 GUI 探测，打开失败仅返回中文说明", async t => {
  const h = environment(t), targets: string[] = [];
  const create = (overrides: Partial<Fixture>) => createDockerHelper({ ...h, fixture: { ...base, ...overrides } });
  for (const options of [{ platform: "linux" }, { arch: "arm64" }, { platform: "darwin", arch: "ia32" }] as const) {
    const d = create(options);
    assert.equal(d.status().state, "unsupported");
    await assert.rejects(d.install(), { code: "unavailable" });
    await assert.rejects(d.open(), { code: "unavailable" });
  }
  for (const path of ["D:\\Docker\\Docker Desktop.exe", "E:\\Program Files\\Docker\\Docker\\Docker Desktop.exe",
    "F:\\Apps\\Docker\\Docker Desktop.exe"]) {
    const d = create({ env: { ProgramW6432: "F:\\Apps", PATH: "G:\\unsafe" }, exists: p => p === path,
      async launch(target, kind) { assert.equal(kind, "client"); targets.push(target); } });
    assert.equal(d.status().runtimeName, "Docker Desktop"); assert.equal(d.status().state, "installed");
    assert.equal(d.status().canOpenApp, true); assert.match((await d.open()).detail, /已尝试打开/);
    assert.equal(targets.at(-1), path);
  }
  const cli = create({ exists: path => path === "D:\\Docker\\resources\\bin\\docker.exe" });
  assert.equal(cli.status().runtimeName, "Docker"); assert.equal(cli.status().canOpenApp, false);
  await assert.rejects(cli.open(), { code: "unavailable" });
  const orb = create({ platform: "darwin", exists: path => path === "/Applications/OrbStack.app",
    async launch(target) { targets.push(target); } });
  assert.equal((await orb.open()).runtimeName, "OrbStack"); assert.equal(targets.at(-1), "/Applications/OrbStack.app");
  const both = create({ platform: "darwin", exists: path => path.endsWith(".app") || path === "/usr/local/bin/docker",
    resolveCli: () => "/Applications/OrbStack.app/Contents/MacOS/bin/docker" });
  assert.equal(both.status().runtimeName, "OrbStack");
  const mac = create({ platform: "darwin", exists: path => path.endsWith(".app"), async launch() { throw Error("internal"); } });
  assert.equal(mac.status().runtimeName, "Docker Desktop");
  await assert.rejects(mac.open(), e => e instanceof CompanyError && e.code === "unavailable" &&
    !!e.presentation?.userDetail?.includes("未能打开 Docker Desktop") && !e.message.includes("internal"));
});

test("仅放行三个官方固定入口，离线模式禁止真实安装与启动，代理失败不直连", async t => {
  const download = dockerDownloader(null)(new AbortController().signal);
  const consume = async () => assert.fail("no bytes expected");
  for (const [, , path] of assets) {
    const url = "https://desktop.docker.com/" + path;
    await assert.rejects(download(url, consume), { reason: "network_disabled" });
    for (const invalid of [url + ".bin", url.replace("desktop.", "other."), url.replace("main", "edge")])
      await assert.rejects(download(invalid, consume), { reason: "invalid_release" });
    for (const invalid of [url + "?q=x", url + "#", url.replace("//", "//example@")])
      await assert.rejects(download(invalid, consume), { reason: "invalid_endpoint" });
  }
  const h = environment(t), real = createDockerHelper(h);
  await assert.rejects(real.install(), { code: "unavailable" });
  await assert.rejects(real.open(), { code: "unavailable" });
  let direct = 0, tunnels = 0;
  const site = await server(t, (_, res) => { direct++; res.end(); });
  const proxy = await server(t, () => assert.fail("CONNECT only"));
  proxy.h.on("connect", (_, socket) => { tunnels++; socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); });
  await h.runtime.change({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "bound", url: proxy.url } });
  const d = createDockerHelper({ ...h, fixture: { ...base, url: site.url } });
  await assert.rejects(d.install("missing"), { code: "proxy_unavailable" });
  await d.install("bound"); assert.match((await finish(d)).lastError!, /代理不可用/);
  assert.equal(direct, 0); assert.equal(tunnels, 1);
});

test("Docker 重定向仅限同源受管路径，拒绝跨域、四跳、参数及编码分隔符", async t => {
  let foreign = 0, hops = 0;
  const other = await server(t, (_, res) => { foreign++; res.end(); });
  const path = "/mac/main/arm64/Docker.dmg";
  let location = path;
  const site = await server(t, (_, res) => { hops++; res.writeHead(302, { Location: location }).end(); });
  const fetch = () => dockerDownloader(null)(new AbortController().signal)(site.url, async () => assert.fail());
  await assert.rejects(fetch(), { reason: "invalid_redirect" }); assert.equal(hops, 4);
  for (location of [other.url + path, "/mac/other/arm64/Docker.dmg", path + "?q=1", path + "#bad", path + "%2fhidden"]) {
    hops = 0; await assert.rejects(fetch(), { reason: "invalid_redirect" }); assert.equal(hops, 1);
  }
  assert.equal(foreign, 0);
});

for (const [platform, arch, path] of assets) test(`${platform}-${arch} 下载、重入保护、格式校验和原子落盘`, async t => {
  const h = environment(t), mac = platform === "darwin", data = Buffer.alloc(4096);
  data.write(mac ? "koly" : "MZ", mac ? data.length - 512 : 0);
  const dir = join(h.writer.root, "tmp"), file = join(dir, mac ? "DockerDesktop.dmg" : "DockerDesktopInstaller.exe");
  let hits = 0, launches = 0;
  const resume = Promise.withResolvers<void>();
  const site = await server(t, async (_, res, req) => {
    hits++;
    assert.equal(req.headers["user-agent"], `${PRODUCT_MANIFEST.productId}/${PRODUCT_MANIFEST.buildId}`);
    if (req.url === "/") { res.writeHead(302, { Location: "/" + path }).end(); return; }
    assert.equal(req.url, "/" + path);
    res.writeHead(200, { "Content-Length": data.length }); res.write(data.subarray(0, 1));
    await resume.promise; res.end(data.subarray(1));
  });
  const d = createDockerHelper({ ...h, fixture: { ...base, platform, arch, url: site.url,
    async launch(target, kind) {
      assert.equal(kind, "installer"); assert.equal(target, file); assert.deepEqual(readFileSync(file), data);
      assert.equal(d.status().installPhase, "launching"); launches++;
    } } });
  assert.equal(d.status().state, "not_installed");
  assert.equal((await d.install(null)).state, "installing");
  await poll(async () => d.status().downloadedBytes === 1 ? true : undefined);
  assert.equal((await d.install()).totalBytes, data.length);
  assert.equal(readdirSync(dir).filter(p => p.endsWith(".part")).length, 1);
  resume.resolve(); const done = await finish(d);
  assert.equal(done.installPhase, "launched"); assert.match(done.detail, mac ? /拖入应用程序/ : /WSL2/);
  assert.equal(done.downloadedBytes, data.length); assert.equal(hits, 2); assert.equal(launches, 1);
  assert.deepEqual(await d.cancel(), done);
  data.fill(0); data.write(mac ? "koly" : "MZ", mac ? 0 : 1);
  await d.install(); assert.match((await finish(d)).lastError!, /格式校验失败/);
  assert.equal(launches, 1); assert.notDeepEqual(readFileSync(file), data);
  assert(!readdirSync(dir).some(p => p.endsWith(".part")));
  await d.close();
});

test("超限、过小及截断的响应不拉起安装器，不残留临时文件", async t => {
  const h = environment(t); let launched = false;
  const site = await server(t, (_, res, req) => {
    if (req.url === "/big") { res.writeHead(200, { "Content-Length": 1536 * 1024 * 1024 + 1 }); res.write("MZ"); }
    else if (req.url === "/cut") { res.writeHead(200, { "Content-Length": 4096 }); res.write("MZ"); setImmediate(() => res.destroy()); }
    else res.end("MZ");
  });
  for (const path of ["/big", "/cut", "/small"]) {
    const d = createDockerHelper({ ...h, fixture: { ...base, url: site.url + path, async launch() { launched = true; } } });
    await d.install(); assert.equal((await finish(d)).installPhase, "error"); assert(!launched);
    assert(!readdirSync(join(h.writer.root, "tmp")).some(p => /\.part$|\.exe$/.test(p)));
  }
});

test("取消时等待回收，允许重新安装；退出中断下一次独立下载", async t => {
  const h = environment(t); let requests = 0;
  const site = await server(t, (_, res) => { requests++; res.writeHead(200, { "Content-Length": 2048 }); res.write("MZ"); });
  const d = createDockerHelper({ ...h, fixture: { ...base, url: site.url } });
  for (const action of ["cancel", "close"] as const) {
    await d.install(); await poll(async () => d.status().downloadedBytes === 2 ? true : undefined);
    const result = await d[action]();
    if (result) assert.match(result.detail, /已取消下载/);
    assert.equal(d.status().installPhase, null); assert.equal(d.status().downloadedBytes, 0);
    assert.equal(d.status().totalBytes, null); assert.equal(d.status().lastError, null);
    assert(!readdirSync(join(h.writer.root, "tmp")).some(p => p.endsWith(".part")));
  }
  assert.equal(requests, 2); await assert.rejects(d.install(), { code: "unavailable" });
});

test("桌面安装管理命令及规范化别名不得作为岗位工具；Windows 启动器无 cmdlet", () => {
  for (const action of ["status", "install", "cancel", "open"]) {
    const name = "desktop.runtime." + action;
    for (const variant of [name, name.replaceAll(".", "__"), "ｄｅｓｋｔｏｐ．ｒｕｎｔｉｍｅ．" + action]) {
      assert(isDesktopCommandName(variant)); assert(isToolsAdminCommandName(variant));
    }
  }
  const src = readFileSync(join(repo, "apps/desktop/docker-helper.ts"), "utf8");
  const script = /const windowsOpen = String.raw`([^`]+)`/.exec(src)?.[1];
  assert(script); assert.match(script, /UseShellExecute = \$true/); assert.doesNotMatch(script, /\||\$\{|\b[a-z]+-[a-z]+\b/i);
});

test("桌面 IPC 四命令接线；已配对手机仍不能操作宿主安装器", async t => {
  const host = await startHost(fixture(t));
  try {
    const call = commandClient(host.bootstrap);
    const current = ok(await call({ kind: "desktop.runtime.status" }));
    assert.equal(current.downloadPageUrl, "https://www.docker.com/products/docker-desktop/");
    assert.deepEqual(ok(await call({ kind: "desktop.runtime.cancel" })), current);
    for (const patch of [{}, { proxyId: null }]) {
      const install = await call({ kind: "desktop.runtime.install", ...patch });
      assert(!install.ok); assert.equal(install.code, "unavailable");
    }
    const result = await call({ kind: "desktop.runtime.open" }); assert(!result.ok); assert.equal(result.code, "unavailable");
    const cfg = ok(await call({ kind: "remote.configure", patch: { enabled: true, bindMode: "loopback", port: 0 } }));
    const ticket = ok(await call({ kind: "remote.pair.create" }));
    const post = (path: string, body: object, cookie = "") => fetch(`http://127.0.0.1:${cfg.boundPort}/api/remote/${path}`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Pios-Remote": "1", cookie }, body: JSON.stringify(body),
    });
    const pair = await post("pair", { code: ticket.code }); assert.equal(pair.status, 200);
    const session = pair.headers.get("set-cookie")!.split(";")[0]!;
    for (const action of ["status", "install", "cancel", "open"]) {
      const r = await post("command", { kind: "desktop.runtime." + action }, session);
      assert.equal((await r.json()).code, "denied");
    }
  } finally { await host.close(); }
});

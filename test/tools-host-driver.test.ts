import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { acquireWriter, cuaInstaller, cuaRelease, type CuaAsset } from "@pios/platform";
import { createManagedHostControl, ToolError, type InputAction } from "@pios/tools";
import { containerRuntime, missingDesktop } from "../packages/platform/src/containers.ts";
import { driverDownloader, driverTarget } from "../packages/runtime/src/transport.ts";
import { binding } from "./company-support.ts";
import { archive } from "./runtime-cli-fixtures.ts";
import { callTool, obj, ok, server, until } from "./runtime-support.ts";
import { artifact } from "./scenario.ts";
import { fixture } from "./support.ts";
import { connected, poll } from "./tools-support.ts";
import { drained, folder, latest, noStages, peer, release, settled, setupDriver, signal, signed, standard,
  trace, writeState, zip } from "./tools-driver-support.ts";

const click = { kind: "click", x: 315, y: 100, display: "primary" } as const;
const exe = { name: "cua-driver.exe", contents: "binary" };
const bin = { name: "cua-driver", content: "binary" };
const admin = { kind: "host.driver.install" } as const;
const denied = (e: unknown) => e instanceof ToolError && (e.code === "denied" || e.code === "conflict");
const busy = (e: unknown) => e instanceof ToolError && e.code === "busy";

test("官方五份固定发行物、两种 macOS 架构；容器检测只认标准位置且不能冒充桌面镜像", () => {
  const assets = ["darwin", "linux", "win32"].flatMap(os => ["x64", "arm64"].map(arch => cuaRelease(os, arch)!));
  assert.equal(new Set(assets.map(a => a.url)).size, 5);
  assert.equal(new Set(assets.map(a => a.sha256)).size, 5);
  for (const pin of assets) {
    assert.match(pin.sha256, /^[0-9a-f]{64}$/);
    assert(pin.url.startsWith("https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.76.3/"));
    assert(pin.url.endsWith("." + pin.archive));
    assert(Object.isFrozen(pin));
  }
  assert.equal(assets[0]?.sha256, "75152a94d69f0fd3577aeb0c49049e4912af0e5e59c4976cddede0938c7f6bbb");
  assert.equal(assets[1]?.entry, "cua-driver-rs-0.76.3-darwin-universal/CuaDriver.app/Contents/MacOS/cua-driver");
  assert.deepEqual(assets.slice(2).map(a => a.entry), [bin.name, bin.name, exe.name, exe.name]);
  assert.equal(cuaRelease("linux", "ia32"), null);
  assert.equal(cuaRelease("freebsd", "x64"), null);
  assert.equal(containerRuntime("darwin", s => s === "/opt/homebrew/bin/colima"), "Colima");
  assert.equal(containerRuntime("darwin", s => s === "/Applications/OrbStack.app/Contents/MacOS/bin/orbctl"), "OrbStack");
  assert.equal(containerRuntime("linux", s => s === "/usr/bin/podman"), "Podman");
  assert.equal(containerRuntime("win32", s => s.endsWith("\\docker.exe")), "Docker");
  assert.equal(containerRuntime("linux", s => s.startsWith("/home/")), null);
  assert.deepEqual(missingDesktop("Docker"), { available: false, reason: "desktop_image_not_configured",
    detail: "已检测到本机容器工具（Docker），但尚未配置独立虚拟桌面镜像；绝不借用你的本机代替" });
  assert.equal(missingDesktop(null).reason, "desktop_runtime_missing");
});

test("下载只允许 3 个 HTTPS 站点，禁任意端口、明文、域名混淆、凭据和超过两跳", async t => {
  const origin = new URL(cuaRelease("darwin", "x64")!.url);
  for (const h of ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"])
    assert.equal(driverTarget(origin, "https://" + h + "/asset?signature=XYZ").hostname, h);
  for (const h of ["http://github.com/asset", "https://github.com.evil.invalid/asset", "https://github.com:44/",
    "https://user@github.com/", "https://evil.example/asset", "file:///danger", "https://github.com/#x",
    "http://127.0.0.1/anything", "//other.invalid/asset"]) assert.throws(() => driverTarget(origin, h));
  let hit = 0, next = "/again";
  const bad = await server(t, (_b, res) => { hit++; res.writeHead(302, { location: next }); res.end(); });
  const other = await server(t, () => assert.fail("No other origin"));
  const { call, f } = await signed(t, release(bad.url, archive(bin)));
  for (const path of ["/again", other.url, "https://github.com/not-fixture", "http://untrusted.invalid"]) {
    hit = 0; next = path;
    ok(await call(admin));
    assert.equal((await settled(call)).error, "denied");
    assert.equal(hit, path === "/again" ? 3 : 1);
    noStages(f.root);
    assert(!existsSync(join(folder(f.root), "current.json")));
  }
});

test("双向认证安装、状态广播和卸载：完整保留签名包同级文件，不碰聊天、权限或真实驱动", async t => {
  const path = cuaRelease("darwin", "arm64")!.entry, contents = path.slice(0, -("MacOS/cua-driver".length));
  const bundle = archive({ name: path, content: "mock-exe" }, { name: contents + "Info.plist", content: "metadata" },
    { name: contents + "_CodeSignature/CodeResources", content: "signature" },
    { name: contents + "Resources/Agent Theme.txt", content: "theme" });
  const seen: string[] = [];
  const source = await server(t, (_b, res, req) => {
    assert.equal(req.method, "GET");
    assert(!req.headers.cookie && !req.headers.authorization && !req.headers["proxy-authorization"]);
    seen.push(req.url!);
    if (req.url === "/") res.writeHead(302, { location: "/download?key=temporary", "set-cookie": "no=1" }).end();
    else res.end(bundle);
  });
  const { call, f } = await signed(t, release(source.url, bundle, "tar.gz", path));
  const before = await latest(call);
  assert.equal(before.availableVersion, "0.76.3");
  assert(!before.installed && !before.operation && !before.daemonRunning);
  assert(!ok(await call({ kind: "tools.capabilities" })).hostControl.available);
  assert(!existsSync(join(f.root, "managed")) && !existsSync(join(f.root, "run")));
  assert.equal(seen.length, 0);
  assert.deepEqual(await call({ ...admin, proxyId: "missing" }), { ok: false, code: "proxy_unavailable" });
  const wrong = { ...admin, endpoint: source.url };
  assert.deepEqual(await call(wrong), { ok: false, code: "bad_request" });
  const accepted = ok(await call(admin));
  assert.equal(accepted.operation, "install");
  const after = await settled(call);
  assert.deepEqual(seen, ["/", "/download?key=temporary"]);
  assert.equal(after.version, "0.76.3");
  assert.equal(after.error, null);
  assert(!after.daemonRunning);
  assert.deepEqual(after.progress, { phase: "ready", downloadedBytes: bundle.length, totalBytes: bundle.length });
  assert(ok(await call({ kind: "tools.capabilities" })).hostControl.available);
  const page = ok(await call({ kind: "stream.after", cursor: 0 }));
  assert(page.frames.length >= 4);
  page.frames.forEach((frame, n) => assert.deepEqual(frame, { seq: n + 1, kind: "driver.changed",
    runId: null, attempt: 0, missionId: null, messageId: null, text: "" }));
  const dir = join(folder(f.root), "0.76.3");
  for (const [file, expected] of [["Info.plist", "metadata"], ["_CodeSignature/CodeResources", "signature"],
    ["Resources/Agent Theme.txt", "theme"]] as const)
    assert.equal(readFileSync(join(dir, contents + file), "utf8"), expected);
  assert(!JSON.stringify(after).includes("temporary"));
  const removed = ok(await call({ kind: "host.driver.uninstall" }));
  assert(!removed.installed && !removed.daemonRunning && !existsSync(dir) && !existsSync(join(f.root, "run")));
  assert.equal(ok(await call({ kind: "tools.capabilities" })).hostControl.reason, "host_driver_not_installed");
});

test("Windows ZIP 先核对全部目录、描述符、CRC 和解压总量；拒绝穿越、别名、链接与炸弹，tar 同样拒绝", async t => {
  const valid = zip({ ...exe, descriptor: true }, { name: "helper.exe", method: 0 });
  let bytes = valid;
  const source = await server(t, (_b, res) => { res.end(bytes); });
  const f = fixture(t), writer = acquireWriter(f);
  try {
    const install = async (asset: CuaAsset) => {
      const owned = cuaInstaller(writer, asset);
      const sig = signal();
      await owned.install(driverDownloader(null)(sig), sig, () => {});
      return owned;
    };
    const installed = await install(release(source.url, valid, "zip"));
    assert.equal(readFileSync(installed.program(), "utf8"), "binary");
    const stamp = readFileSync(join(folder(f.root), "current.json"));
    bytes = Buffer.from(valid);
    bytes[44] = bytes[44]! ^ 1;
    await assert.rejects(install(release(source.url, valid, "zip")), /integrity_mismatch/);
    assert.deepEqual(readFileSync(join(folder(f.root), "current.json")), stamp);
    assert(installed.describe().installed);
    installed.uninstall();
    for (const attack of [
      zip(exe, { name: "../escape" }), zip(exe, { name: "/escape" }), zip(exe, { name: "C:/escape" }),
      zip(exe, { name: "ok", localName: "../escape" }), zip(exe, { name: "link", mode: 0o120777 }),
      zip(exe, { name: "CUA-DRIVER.EXE" }), zip(exe, { name: "canary", bytes: 384 * 1024 * 1024 }),
      zip({ ...exe, bytes: 1 }), zip({ ...exe, checksum: 0 }), zip({ ...exe, flag: 1 }),
      zip({ ...exe, method: 99 }), zip({ name: "wrong.exe" }),
    ]) {
      bytes = attack;
      await assert.rejects(install(release(source.url, bytes, "zip")), /unsafe_archive/);
      noStages(f.root);
    }
    for (const member of [{ name: "../escape" }, { name: "a/../b" }, { name: "b", type: "2", link: bin.name },
      { name: "a", type: "1", link: bin.name }, { name: "name. /x" }]) {
      bytes = archive(bin, member);
      await assert.rejects(install(release(source.url, bytes)), /unsafe_archive/);
      noStages(f.root);
    }
    assert.deepEqual(readdirSync(folder(f.root)), []);
    assert(!existsSync(join(f.root, "escape")));
  } finally { writer.close(); }
});

test("代理约束贯穿每一跳：两次 CONNECT 后重定向抵达，第二跳断线不尝试直连", async t => {
  const bytes = archive(bin);
  const seen: string[] = [];
  const source = await server(t, (_b, res, req) => {
    seen.push(req.url!);
    if (req.url === "/") res.writeHead(302, { location: "/second" }).end();
    else res.end(bytes);
  });
  const proxy = await server(t, () => assert.fail("Expected CONNECT only"));
  let hops = 0;
  const port = Number(new URL(source.url).port);
  proxy.h.on("connect", (req, client) => {
    assert.equal(req.url, new URL(source.url).host);
    assert(!req.headers.authorization);
    client.on("error", () => client.destroy());
    if (++hops === 4) { client.destroy(); return; }
    const target = connect(port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 OK\r\n\r\n");
      target.pipe(client).pipe(target);
    });
    target.on("error", () => client.destroy());
    client.on("close", () => target.destroy());
  });
  const { call, f } = await signed(t, release(source.url, bytes));
  ok(await call({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "only", url: proxy.url } }));
  ok(await call({ ...admin, proxyId: "only" }));
  assert.equal((await settled(call)).error, null);
  assert.deepEqual(seen, ["/", "/second"]);
  ok(await call({ ...admin, proxyId: "only" }));
  const second = await settled(call);
  assert.equal(second.error, "proxy_unavailable");
  assert(second.installed);
  assert.equal(hops, 4);
  assert.deepEqual(seen, ["/", "/second", "/"]);
  noStages(f.root);
});

test("下载中途取消或关闭宿主均真实断流、回收私有暂存；重复安装与卸载均不得插队", async t => {
  const bytes = archive(bin);
  let closes = 0, hit = 0;
  const source = await server(t, (_b, res) => {
    hit++;
    res.on("close", () => { closes++; });
    res.writeHead(200, { "content-length": bytes.length });
    res.write(bytes.subarray(0, 7));
  });
  const { call, f, host } = await signed(t, release(source.url, bytes));
  ok(await call(admin));
  await poll(async () => (await latest(call)).progress?.downloadedBytes === 7 ? true : undefined);
  for (const kind of ["host.driver.install", "host.driver.uninstall"] as const)
    assert.deepEqual(await call({ kind }), { ok: false, code: "busy" });
  const result = ok(await call({ kind: "host.driver.cancel" }));
  assert.equal(result.error, "cancelled");
  assert(!result.operation && !result.installed);
  await until(() => closes === 1);
  noStages(f.root);
  ok(await call(admin));
  await until(() => hit === 2);
  await host.close();
  await until(() => closes === 2);
  noStages(f.root);
});

test("版本与当前指针不能带到别处：入口软链接、同长替换和未登记文件均不能执行或被误删", async t => {
  const f = fixture(t), writer = acquireWriter(f);
  const body = archive(bin);
  const service = await server(t, (_b, res) => { res.end(body); });
  try {
    const inst = cuaInstaller(writer, release(service.url, body)), active = signal();
    await inst.install(driverDownloader(null)(active), active, () => {});
    const exe = inst.program(), outside = join(f.testBase, "other");
    writeFileSync(outside, "untouched");
    unlinkSync(exe);
    symlinkSync(outside, exe);
    assert.throws(inst.program);
    assert.throws(inst.uninstall);
    assert.equal(readFileSync(outside, "utf8"), "untouched");
    unlinkSync(exe);
    writeFileSync(exe, "binarY", { mode: 0o700 });
    assert.throws(inst.program);
    assert.throws(inst.describe);
    assert.throws(inst.uninstall);
  } finally { writer.close(); }
});

test("守护进程仅在已启用且已安装并按需调用时启动；版本不一致不建会话，未就绪不能发输入", async t => {
  const h = await setupDriver(t);
  assert.equal(h.manager.status().daemonRunning, false);
  assert.equal(h.requests(), 0);
  assert(h.driver.inspect().locked);
  h.enable();
  await assert.rejects(h.driver.refresh(signal(), false), /host_unavailable/);
  assert.equal(h.requests(), 0);
  h.enable(false);
  await h.install();
  assert.equal(h.requests(), 1);
  await assert.rejects(h.driver.refresh(signal(), false), /host_disabled/);
  assert.deepEqual(h.rows(), []);
  h.enable();
  await assert.rejects(h.driver.input(click, "forged", signal()), /focus_changed/);
  assert.deepEqual(h.rows(), []);
  h.write({ version: "0.76.3-preview" });
  await assert.rejects(h.driver.refresh(signal(), false), (e: unknown) =>
    e instanceof ToolError && e.code === "identity_mismatch");
  assert.deepEqual(h.rows().map(v => v.verb), ["--version"]);
  assert(!h.manager.status().daemonRunning && h.driver.inspect().locked);
  await drained(h.root);
});

test("真子进程、独立 socket、受限清单与窗口定向：屏幕只给安全摘要，四种写动作各一次，卸载连后代收回", async t => {
  const h = await setupDriver(t);
  await h.install();
  h.enable();
  h.write({ descendant: true });
  await h.driver.refresh(signal(), false);
  const focus = h.driver.inspect();
  assert(!focus.locked && focus.generation);
  assert(h.driver.isRunning() && h.manager.status().daemonRunning);
  const view = await h.driver.screen(focus.generation, signal());
  assert.deepEqual(view, { generation: focus.generation, index: 1, display: "primary",
    elements: [{ role: "button", label: "New" }] });
  const actions: InputAction[] = [click, { kind: "type", text: "示例" }, { kind: "hotkey", keys: ["ctrl", "a"] },
    { kind: "hotkey", keys: ["enter"] }, { kind: "clipboard", text: "离线" }];
  for (const action of actions) {
    await h.driver.refresh(signal(), false);
    const current = h.driver.inspect().generation;
    assert.deepEqual(await h.driver.input(action, current, signal()), { confirmed: true });
    await assert.rejects(h.driver.input(action, current, signal()), /focus_changed/);
  }
  const writes = h.rows().filter(v => ["click", "type_text", "hotkey", "press_key", "clipboard_write"].includes(String(v.verb)));
  assert.deepEqual(writes.map(v => v.verb), ["click", "type_text", "hotkey", "press_key", "clipboard_write"]);
  const target = { kind: "window", pid: 123, window_id: 47 };
  assert.deepEqual(writes.map(v => v.input), [
    { target, x: 215, y: 50, button: "left", count: 1, delivery_mode: "foreground" },
    { target, text: "示例" }, { target, keys: ["ctrl", "a"] }, { target, key: "enter" }, { text: "离线" },
  ]);
  assert.equal(h.rows().filter(v => v.verb === "serve").length, 1);
  await until(() => h.rows().some(v => v.verb === "child"));
  const after = await h.manager.uninstall();
  assert(!after.installed && !after.daemonRunning && !existsSync(folder(h.root)));
  await drained(h.root);
});

test("每次写入临门再检：拒绝系统锁、权限缺失、密码框、键盘保护、窗口漂移和显示器变化，零输入", async t => {
  const h = await setupDriver(t);
  await h.install();
  h.enable();
  for (const change of [{ password: true }, { app: "SecurityAgent" }, { title: "系统设置" },
    { secure: true }, { width: 1080 }, { pid: 567 }, { covered: true }, { denied: true },
    { noScreen: true }, { noCapture: true }, { attribution: "caller" }, { truncated: true }, { label: "钥匙串" }]) {
    h.write({});
    await h.driver.refresh(signal(), false);
    const { generation } = h.driver.inspect();
    h.write(change);
    await assert.rejects(h.driver.input(click, generation, signal()), e =>
      e instanceof ToolError && ["denied", "unavailable", "conflict"].includes(e.code));
    assert(h.driver.inspect().locked);
  }
  h.write({});
  for (const change of [{ locked: true }, { secureInput: true }, { windowId: 48 }]) {
    h.set(standard);
    await h.driver.refresh(signal(), false);
    const { generation } = h.driver.inspect();
    h.set({ ...standard, ...change });
    await assert.rejects(h.driver.input(click, generation, signal()), denied);
  }
  assert(!h.rows().some(r => r.verb === "click"));
  await drained(h.root);
});

test("不确定副作用绝不重复：伪造代次、窗口外坐标不下发，未证实与断线都不得返回成功", async t => {
  const h = await setupDriver(t);
  await h.install(); h.enable();
  await h.driver.refresh(signal(), false);
  await assert.rejects(h.driver.screen("", signal()), /focus_changed/);
  await assert.rejects(h.driver.input(click, "forged", signal()), /focus_changed/);
  await assert.rejects(h.driver.input({ ...click, x: 10 }, h.driver.inspect().generation, signal()), /outside_window/);
  assert(!h.rows().some(r => r.verb === "click"));
  for (const state of [{ effect: "unverifiable" }, { committed: "unproven" }, { dropReply: true }]) {
    h.write(state);
    await h.driver.refresh(signal(), false);
    await assert.rejects(h.driver.input(click, h.driver.inspect().generation, signal()), ToolError);
  }
  assert.equal(h.rows().filter(r => r.verb === "click").length, 3);
  await drained(h.root);
});

test("本机动作被占用不得卸载，挂起途中关闭不提前释放，重开仍需新私有端点", async t => {
  const h = await setupDriver(t);
  await h.install(); h.enable();
  await h.driver.refresh(signal(), false);
  const id = h.driver.inspect().generation;
  h.write({ waitForStop: true });
  const active = h.driver.input(click, id, signal());
  const rejected = assert.rejects(active);
  await until(() => h.rows().some(v => v.verb === "click"));
  await assert.rejects(h.manager.uninstall(), busy);
  await h.manager.stop();
  await rejected;
  await drained(h.root);
  h.write({});
  await h.driver.refresh(signal(), false);
  assert.notEqual(id, h.driver.inspect().generation);
  assert.equal(new Set(h.rows().filter(v => v.verb === "serve").map(v => v.socket)).size, 2);
  await h.manager.close();
  await drained(h.root);
});

test("生产入口使用认证命令，老板开启不拉进程，等单次确认时禁止卸载；提交后关开关、退出均完整回收", async t => {
  const stub = await peer(t);
  const h = await connected(t, { capabilities: ["host.screen", "host.input"], worker(goal, model, res, replies) {
    if (!replies.length) callTool(res, "host.screen", {});
    else if (replies.length === 1) {
      assert.equal(obj(replies[0]).display, "primary");
      callTool(res, "host.input", click, "one-click");
    } else {
      assert.equal(obj(replies[1]).confirmed, true);
      callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "finish");
    }
    return true;
  } }, {}, undefined, undefined, stub.injected);
  const { root } = h.f;
  const update = async (hostControl: boolean) => ok(await h.call({ kind: "tools.policy.set",
    expectedRev: ok(await h.call({ kind: "tools.policy.get" })).rev, patch: { hostControl } }));
  assert.equal(stub.requests(), 0);
  ok(await h.call(admin));
  assert((await settled(h.call)).installed);
  await update(true);
  assert.deepEqual(trace(root), []);
  for (const name of ["one", "two"]) {
    await h.post(name);
    const card = await h.card(name);
    assert.equal(card.kind, "computer");
    assert((await latest(h.call)).daemonRunning);
    assert.deepEqual(await h.call({ kind: "host.driver.uninstall" }), { ok: false, code: "busy" });
    assert.equal(trace(root).filter(x => x.verb === "click").length, name === "one" ? 0 : 1);
    await h.approve(card);
    assert.deepEqual(await h.call({ kind: "decision.respond", response: { ...binding(card), decision: "approve" } }),
      { ok: false, code: "conflict", reason: "approval_already_settled", detail: "这张审批卡已处理，不需要再操作。" });
    await h.done(name);
    if (name === "one") {
      await update(false);
      assert(!(await latest(h.call)).daemonRunning);
      await drained(root);
      await update(true);
    }
  }
  assert.equal(trace(root).filter(x => x.verb === "click").length, 2);
  assert.equal(stub.requests(), 1);
  await h.host.close();
  await drained(root);
});

test("待确认期间切换窗口，旧票不得领用、不得发送或留下虚假外部操作", async t => {
  const stub = await peer(t);
  const h = await connected(t, { capability: "host.input", worker(goal, model, res, replies) {
    if (!replies.length) callTool(res, "host.input", click);
    else {
      assert.equal(obj(replies[0]).denied, true);
      callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "finish");
    }
    return true;
  } }, {}, undefined, undefined, stub.injected);
  ok(await h.call(admin));
  assert((await settled(h.call)).installed);
  ok(await h.call({ kind: "tools.policy.set", expectedRev: 1, patch: { hostControl: true } }));
  await h.post("changed");
  const card = await h.card("changed");
  writeState(h.f.root, { title: "Other" });
  await h.approve(card);
  const done = await h.done("changed");
  const tree = ok(await h.call({ kind: "mission.tree", missionId: done.id }));
  assert.equal(tree.approvals.find(c => c.id === card.id)?.consumedAt, null);
  assert(tree.runs.every(r => !r.pendingUnknownEffects.length));
  assert(!trace(h.f.root).some(v => v.verb === "click"));
});

test("夹具不能走生产路径：只接受离线本地镜像，且不允许读取宿主程序", t => {
  const f = fixture(t), writer = acquireWriter(f);
  try {
    const release = cuaRelease("linux", "arm64")!;
    assert.throws(() => createManagedHostControl(writer, () => true, { release, focus: () => standard }));
    assert.throws(() => cuaInstaller(writer, { ...release, url: "http://localhost:1234/driver" }));
    assert.throws(() => cuaInstaller(writer, { ...release, url: "http://127.0.0.1/driver", entry: "../not-mine" }));
    assert(!existsSync(folder(f.root)));
  } finally { writer.close(); }
});

test("签名包 PAX 元数据只读兼容：忽略苹果扩展属性，拒绝 linkpath 和藏在扩展路径里的穿越", async t => {
  const f = fixture(t), writer = acquireWriter(f);
  function record(value: string) {
    let length = 0, row = "";
    do {
      length = Buffer.byteLength(row);
      row = String(length) + " " + value + "\n";
    } while (Buffer.byteLength(row) !== length);
    return row;
  }
  const metadata = record("LIBARCHIVE.creationtime=100") + record("SCHILY.xattr.com.apple.provenance=x\0y");
  const bundle = (extra: string) => archive({ name: "PaxHeader", type: "x", content: metadata + record(extra) }, bin);
  let data = bundle("path=CuaDriver.app/Contents/MacOS/cua-driver");
  const http = await server(t, (_b, res) => { res.end(data); });
  async function tryInstall(entry: string) {
    const manager = cuaInstaller(writer, release(http.url, data, "tar.gz", entry)), active = signal();
    await manager.install(driverDownloader(null)(active), active, () => {});
    return manager;
  }
  try {
    const good = await tryInstall("CuaDriver.app/Contents/MacOS/cua-driver");
    assert.equal(readFileSync(good.program(), "utf8"), bin.content);
    const foreign = join(folder(f.root), "unknown");
    writeFileSync(foreign, "keep");
    assert.throws(good.uninstall);
    assert.equal(readFileSync(foreign, "utf8"), "keep");
    unlinkSync(foreign);
    good.uninstall();
    assert.equal(good.describe().installed, false);
    for (const extra of ["path=../escape", "linkpath=/outside", "path=Contents/../escape", "path=/absolute",
      "path\0=cua-driver", "path=cua-driver\0"]) {
      data = bundle(extra);
      await assert.rejects(tryInstall(bin.name), /unsafe_archive/);
      noStages(f.root);
    }
  } finally { writer.close(); }
});

test("宣称已就绪却不是 bounded 的进程不能取得动作通道，拒绝后清理私有端点", async t => {
  const h = await setupDriver(t);
  await h.install();
  h.enable();
  h.write({ mode: "standard" });
  await assert.rejects(h.driver.refresh(signal(), false), /host_unavailable/);
  assert(h.driver.inspect().locked && !h.driver.isRunning());
  assert(!h.rows().some(row => row.verb === "mcp"));
  await drained(h.root);
});

test("签名关停打断已领票且未返回的真实进程：停止后仍需核实，不能盲目重发", async t => {
  const stub = await peer(t);
  const h = await connected(t, { capability: "host.input", worker(_goal, _model, res, replies) {
    assert.equal(replies.length, 0);
    callTool(res, "host.input", click);
    return true;
  } }, {}, undefined, undefined, stub.injected);
  ok(await h.call(admin));
  assert((await settled(h.call)).installed);
  const on = ok(await h.call({ kind: "tools.policy.set", expectedRev: 1, patch: { hostControl: true } }));
  writeState(h.f.root, { waitForStop: true });
  await h.post("未证实");
  const card = await h.card("未证实");
  await h.approve(card);
  await until(() => trace(h.f.root).some(v => v.verb === "click"));
  assert.deepEqual(await h.call({ kind: "host.driver.uninstall" }), { ok: false, code: "busy" });
  const off = ok(await h.call({ kind: "tools.policy.set", expectedRev: on.rev, patch: { hostControl: false } }));
  assert.equal(off.hostControl, false);
  await drained(h.f.root);
  const tree = await poll(async () => {
    const result = ok(await h.call({ kind: "mission.tree", missionId: card.missionId }));
    return result.root.controlState === "paused" ? result : undefined;
  });
  assert(tree.approvals.find(c => c.id === card.id)?.consumedAt);
  assert.deepEqual(tree.runs.find(r => r.id === card.runId)?.pendingUnknownEffects, ["host.input:" + card.id]);
  assert.deepEqual(await h.call({ kind: "mission.resume", missionId: card.missionId, expectedEpoch: tree.root.epoch }),
    { ok: false, code: "conflict" });
  assert.equal(trace(h.f.root).filter(v => v.verb === "click").length, 1);
});

test("版本核验与启动之间替换入口：即便内容相同也拒绝启动，未创建操控通道", async t => {
  const stub = await peer(t);
  const f = fixture(t), writer = acquireWriter(f);
  let changed = false;
  const { driver, driverManager } = createManagedHostControl(writer, () => true, {
    release: stub.injected.release,
    focus() {
      const file = join(folder(f.root), "0.76.3", "cua-driver");
      const replaced = join(f.root, "new-file");
      writeFileSync(replaced, readFileSync(file), { flag: "wx", mode: 0o700 });
      renameSync(replaced, file);
      changed = true;
      return standard;
    },
  });
  try {
    driverManager.install(driverDownloader(null));
    await until(() => !driverManager.status().operation);
    assert(driverManager.status().installed);
    await assert.rejects(driver.refresh(signal(), false), /host_unavailable/);
    assert(changed && driver.inspect().locked && !driver.isRunning());
    assert.equal(driverManager.status().error, "integrity_error");
    assert.deepEqual(trace(f.root).map(v => v.verb), ["--version"]);
    await drained(f.root);
  } finally { try { await driverManager.close(); } finally { writer.close(); } }
});

test("两套实例各有私有端点，卸载 A 不关闭 B 的进程或清掉 B 的安装", async t => {
  const a = await setupDriver(t), b = await setupDriver(t);
  for (const h of [a, b]) {
    await h.install();
    h.enable();
    await h.driver.refresh(signal(), false);
  }
  const sockets = [a, b].map(h => h.rows().find(v => v.verb === "serve")?.socket);
  assert(sockets.every(s => typeof s === "string"));
  assert.notEqual(sockets[0], sockets[1]);
  const before = b.driver.inspect().generation;
  assert(before && before !== a.driver.inspect().generation);
  await a.manager.uninstall();
  await drained(a.root);
  assert(!existsSync(folder(a.root)));
  assert(b.driver.isRunning() && b.manager.status().installed && existsSync(folder(b.root)));
  assert.equal((await b.driver.screen(before, signal())).generation, before);
  assert.equal(b.rows().filter(v => v.verb === "serve").length, 1);
  await b.manager.close();
  await drained(b.root);
});

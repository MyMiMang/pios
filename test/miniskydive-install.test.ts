import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, truncateSync, unlinkSync,
  writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { acquireWriter, createMiniSkydiveMcpClient, miniSkydiveInstaller, miniSkydiveRelease, verifyMiniSkydiveManifest } from "@pios/platform";
import pins from "../packages/platform/src/miniskydive-releases.json" with { type: "json" };
import { archive } from "./runtime-cli-fixtures.ts";
import { server } from "./runtime-support.ts";
import { dataKey, repo } from "./support.ts";

const entry = "bin/miniskydive-mcp";
const signal = new AbortController().signal;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function workspace(t: TestContext) {
  mkdirSync(join(repo, ".local"), { recursive: true, mode: 0o700 });
  const testBase = mkdtempSync(join(repo, ".local", "miniskydive-test-"));
  const root = join(testBase, "store"), writer = acquireWriter({ testBase, env: { [dataKey]: root } });
  t.after(() => { try { writer.close(); } finally { rmSync(testBase, { recursive: true, force: true }); } });
  return { writer, testBase, root, base: join(root, "managed", "miniskydive") };
}

test("清单防篡改；仅 macOS arm64 返回真实冻结 DMG 钉版，其他平台拒绝", () => {
  verifyMiniSkydiveManifest();
  assert.throws(() => verifyMiniSkydiveManifest({ ...pins, commit: "0".repeat(40) }), /integrity_error/);
  assert.throws(() => verifyMiniSkydiveManifest({ ...pins, source: { ...pins.source, sha256: "0".repeat(64) } }), /integrity_error/);
  const release = miniSkydiveRelease("darwin", "arm64");
  assert.equal(release.status, "verified");
  assert.deepEqual(release.asset, pins.assets["darwin-arm64"]);
  assert.equal(release.asset?.assetCommit, release.commit);
  assert.notEqual(release.asset?.url, pins.source.url);
  assert(Object.isFrozen(release.asset) && Object.isFrozen(release.asset?.args));
  for (const [os, arch, status] of [["darwin", "x64", "awaiting_verified_binary"], ["win32", "x64", "preview"],
    ["win32", "arm64", "preview"], ["linux", "arm64", "unsupported_platform"]] as const) {
    assert.deepEqual(miniSkydiveRelease(os, arch), { commit: pins.commit, status, asset: null });
  }
});

test("离线全程无联网：真实下载在准备暂存及回报进度前即拒绝", async t => {
  const { writer, base } = workspace(t);
  const installer = miniSkydiveInstaller(writer);
  assert.equal(installer.describe().installed, false);
  const release = miniSkydiveRelease();
  await assert.rejects(installer.install(signal, () => assert.fail("unexpected download")),
    { message: release.asset ? "offline" : release.status });
  assert.equal(existsSync(base), false);
});

test("回环夹具经 SHA-256 校验、归档限制与原子指针；损坏全树及符号链接拒绝", async t => {
  const { writer, base, testBase } = workspace(t);
  const extra = "data/notes";
  const bytes = archive({ name: entry, content: "fixture" }, { name: extra, content: "notes" });
  let served = archive({ name: entry, content: "wrong" });
  let redirect = false;
  const mock = await server(t, (_, res) => {
    if (redirect) { res.writeHead(302, { location: "http://127.0.0.1:1/" }).end(); return; }
    res.end(served);
  });
  const pin = { url: mock.url, sha256: digest(bytes), archive: "tar.gz" as const, entry };
  assert.throws(() => miniSkydiveInstaller(writer, { ...pin, url: "https://example.test/" }), /integrity_error/);
  const installer = miniSkydiveInstaller(writer, pin);
  await assert.rejects(installer.install(signal), /integrity_mismatch/);
  assert.deepEqual(readdirSync(base), []);
  redirect = true;
  await assert.rejects(installer.install(signal), /download_failed/);
  assert.deepEqual(readdirSync(base), []);
  redirect = false;
  served = archive({ name: entry, content: "fixture" }, { name: "../../escape", content: "outside" });
  await assert.rejects(miniSkydiveInstaller(writer, { ...pin, sha256: digest(served) }).install(signal), /unsafe_archive/);
  assert(!existsSync(join(testBase, "escape")));
  assert.deepEqual(readdirSync(base), []);
  served = bytes;
  await installer.install(signal);
  const target = pins.commit.slice(0, 12);
  assert.deepEqual(readdirSync(base).sort(), [target, "current.json"]);
  assert.equal(installer.program(), join(base, target, entry));
  assert.equal(readFileSync(installer.program(), "utf8"), "fixture");
  const second = join(base, target, extra);
  writeFileSync(second, "alien");
  assert.throws(() => installer.program(), /integrity_error/);
  unlinkSync(second);
  symlinkSync(join(base, target, entry), second);
  assert.throws(() => installer.program());
});

test("模拟 DMG 安装：只复制指定子树；跳过链接并拒绝越界根、特殊文件和超限", async t => {
  const { writer, base, testBase } = workspace(t);
  const bytes = Buffer.from("synthetic DMG fixture");
  const mock = await server(t, (_, res) => { res.end(bytes); });
  const extractRoot = "Bundle.app/Contents/Resources/backend/python";
  const pin = { url: mock.url, sha256: digest(bytes), archive: "dmg" as const, extractRoot,
    entry: "python/bin/python3.12", args: ["-m", "skydive_agent.mcp_server"] };
  assert.throws(() => miniSkydiveInstaller(writer, { ...pin, extractRoot: "Bundle.app/../outside" }));
  assert.throws(() => miniSkydiveInstaller(writer, { ...pin, entry: "python/../outside" }));
  assert.throws(() => miniSkydiveInstaller(writer, { ...pin, args: ["-c", "disallowed"] }), /integrity_error/);
  await assert.rejects(miniSkydiveInstaller(writer, { ...pin, sha256: "0".repeat(64),
    mountFixture: () => assert.fail("unverified bytes must not reach the mount") }).install(signal), /integrity_mismatch/);
  assert.deepEqual(readdirSync(base), []);
  const outside = join(testBase, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "private"), "not part of DMG");
  async function rejected(mountFixture: (mount: string) => void, failure = /unsafe_archive/) {
    await assert.rejects(miniSkydiveInstaller(writer, { ...pin, mountFixture }).install(signal), failure);
    assert.deepEqual(readdirSync(base), []);
  }
  await rejected(mount => { symlinkSync(outside, join(mount, "Bundle.app"), "dir"); });
  await rejected(mount => { mkdirSync(join(mount, extractRoot), { recursive: true }); }, /integrity_error/);
  // Rejection must happen before reading a deliberately over-budget sparse file.
  await rejected(mount => {
    const source = join(mount, extractRoot);
    mkdirSync(source, { recursive: true });
    const large = join(source, "oversized");
    writeFileSync(large, "");
    truncateSync(large, 768 * 1024 * 1024 + 1);
  });
  if (process.platform !== "win32") await rejected(mount => {
    const source = join(mount, extractRoot);
    mkdirSync(source, { recursive: true });
    execFileSync("mkfifo", [join(source, "not-a-file")], { shell: false });
  });
  const installer = miniSkydiveInstaller(writer, { ...pin, mountFixture(mount) {
    const source = join(mount, extractRoot);
    mkdirSync(join(source, "bin"), { recursive: true });
    writeFileSync(join(source, "bin", "python3.12"), "dmglike");
    symlinkSync(join(outside, "private"), join(source, "link"), "file");
    symlinkSync(outside, join(source, "dir-link"), "dir");
    symlinkSync(outside, join(source, "跳过链接"), "dir");
    writeFileSync(join(mount, "unrelated"), "ignored");
  } });
  await installer.install(signal);
  const target = join(base, pins.commit.slice(0, 12)), marker = join(base, "current.json");
  assert.deepEqual(readdirSync(target), ["python"]);
  assert.deepEqual(readdirSync(join(target, "python")), ["bin"]);
  assert.equal(readFileSync(installer.program(), "utf8"), "dmglike");
  const data = JSON.parse(readFileSync(marker, "utf8"));
  assert.deepEqual(data.args, pin.args);
  writeFileSync(marker, JSON.stringify({ ...data, args: [] }));
  assert.throws(() => installer.program(), /integrity_error/);
});

test("本地 stdio 两次握手：钉版参数及无 pyc 环境传递，宿主变量不传递，暂存无残留", async t => {
  if (process.platform === "win32" || process.execPath.includes(" ")) return t.skip("POSIX executable fixture");
  const { writer, base } = workspace(t);
  const fixture = `#!${process.execPath}\n` + `
if (process.env.HOME !== process.cwd() || process.env.PIOS_OFFLINE || process.env.PIOS_FIXTURE_MARKER ||
  process.env.PYTHONDONTWRITEBYTECODE !== '1' || JSON.stringify(process.argv.slice(2)) !== '["-m","skydive_agent.mcp_server"]') process.exit(3);
import('node:readline').then(({createInterface}) => createInterface({input: process.stdin}).on('line', line => {
  const msg = JSON.parse(line);
  if (!msg.id) return;
  const result = msg.method === 'initialize' ? { protocolVersion: '2024-11-05', serverInfo: { name: 'skydive-computer-use', version: '0.1.0' }, capabilities: { tools: {} } } : { isError: false, content: [{ type: 'text', text: 'fixture' }] };
  process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:msg.id, result}) + '\\n');
}));`;
  const contents = archive({ name: entry, content: fixture });
  const mock = await server(t, (_, res) => { res.end(contents); });
  const installer = miniSkydiveInstaller(writer, { url: mock.url, sha256: digest(contents), archive: "tar.gz", entry,
    args: ["-m", "skydive_agent.mcp_server"] });
  await installer.install(signal);
  const prior = process.env.PIOS_FIXTURE_MARKER;
  process.env.PIOS_FIXTURE_MARKER = "offline-fixture";
  try {
    const mcp = createMiniSkydiveMcpClient(installer);
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await mcp.use(signal, invoke => invoke("open_url", { url: "https://example.test/" })), { confirmed: true });
      assert.deepEqual(readdirSync(base).sort(), [pins.commit.slice(0, 12), "current.json"]);
    }
  } finally {
    if (prior === undefined) delete process.env.PIOS_FIXTURE_MARKER;
    else process.env.PIOS_FIXTURE_MARKER = prior;
  }
  assert.deepEqual(readdirSync(base).sort(), [pins.commit.slice(0, 12), "current.json"]);
});

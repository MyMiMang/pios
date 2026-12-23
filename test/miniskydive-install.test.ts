import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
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

test("清单防篡改，源码钉版不充当生产可执行物；Windows 仅预览", async t => {
  verifyMiniSkydiveManifest();
  assert.throws(() => verifyMiniSkydiveManifest({ ...pins, commit: "0".repeat(40) }), /integrity_error/);
  assert.throws(() => verifyMiniSkydiveManifest({ ...pins, source: { ...pins.source, sha256: "0".repeat(64) } }), /integrity_error/);
  assert.equal(miniSkydiveRelease("darwin", "arm64").status, "awaiting_verified_binary");
  assert.equal(miniSkydiveRelease("darwin", "x64").asset, null);
  assert.equal(miniSkydiveRelease("win32", "x64").status, "preview");
  const { writer, base } = workspace(t);
  const installer = miniSkydiveInstaller(writer);
  assert.equal(installer.describe().installed, false);
  await assert.rejects(installer.install(signal), /awaiting_verified_binary|unsupported_platform|preview/);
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

test("本地 stdio 实际握手与关闭：仅隔离 HOME/CWD，宿主环境标记不传递，暂存无残留", async t => {
  if (process.platform === "win32" || process.execPath.includes(" ")) return t.skip("POSIX executable fixture");
  const { writer, base } = workspace(t);
  const fixture = `#!${process.execPath}\n` + `
if (process.env.HOME !== process.cwd() || process.env.PIOS_OFFLINE || process.env.PIOS_FIXTURE_MARKER) process.exit(3);
import('node:readline').then(({createInterface}) => createInterface({input: process.stdin}).on('line', line => {
  const msg = JSON.parse(line);
  if (!msg.id) return;
  const result = msg.method === 'initialize' ? { protocolVersion: '2024-11-05', serverInfo: { name: 'skydive-computer-use', version: '0.1.0' }, capabilities: { tools: {} } } : { isError: false, content: [{ type: 'text', text: 'fixture' }] };
  process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:msg.id, result}) + '\\n');
}));`;
  const contents = archive({ name: entry, content: fixture });
  const mock = await server(t, (_, res) => { res.end(contents); });
  const installer = miniSkydiveInstaller(writer, { url: mock.url, sha256: digest(contents), archive: "tar.gz", entry });
  await installer.install(signal);
  const prior = process.env.PIOS_FIXTURE_MARKER;
  process.env.PIOS_FIXTURE_MARKER = "offline-fixture";
  try {
    const mcp = createMiniSkydiveMcpClient(installer);
    assert.deepEqual(await mcp.use(signal, invoke => invoke("open_url", { url: "https://example.test/" })), { confirmed: true });
  } finally {
    if (prior === undefined) delete process.env.PIOS_FIXTURE_MARKER;
    else process.env.PIOS_FIXTURE_MARKER = prior;
  }
  assert.deepEqual(readdirSync(base).sort(), [pins.commit.slice(0, 12), "current.json"]);
});

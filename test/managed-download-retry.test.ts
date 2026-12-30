import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { PRODUCT_MANIFEST } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { RuntimeError } from "@pios/runtime";
import { startHost } from "../apps/desktop/host.ts";
import { downloadAsset, pinnedRelease } from "../packages/platform/src/managed-install.ts";
import { unpackZip } from "../packages/platform/src/managed-zip.ts";
import { cliDownloader, driverTarget } from "../packages/runtime/src/transport.ts";
import { archive, asset, entry, finished, installed } from "./runtime-cli-fixtures.ts";
import { ok, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { noStages, release, settled, signed, signal } from "./tools-driver-support.ts";

const bytes = archive({ name: "cua-driver", content: "offline fixture" });
const admin = { kind: "host.driver.install", mirror: "https://mirror.example/fast/" } as const;

test("Muse 下载携带产品标识，避免无 User-Agent 时被重定向到不支持的浏览器页面", async t => {
  const expected = `${PRODUCT_MANIFEST.productId}/${PRODUCT_MANIFEST.buildId}`;
  const seen: (string | undefined)[] = [];
  const { url } = await server(t, (_body, res, req) => {
    const agent = req.headers["user-agent"];
    seen.push(agent);
    if (!agent) { res.writeHead(302, { Location: "https://www.facebook.com/unsupportedbrowser" }).end(); return; }
    if (agent !== expected || req.headers.accept !== "application/octet-stream") { res.writeHead(403).end(); return; }
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bytes.length }).end(bytes);
  });
  const dest = join(fixture(t).testBase, "muse"), active = signal();
  await downloadAsset(asset(bytes, url + "/muse"), dest, cliDownloader(null, active), active, () => {});
  assert.deepEqual(seen, [expected]);
  assert.deepEqual(readFileSync(dest), bytes);
});

test("半包写盘后超时和断线：每次独占重建，摘要、计数清零；总上限三次", async t => {
  const dest = join(fixture(t).testBase, "asset"), release = asset(bytes, "fixture");
  const progress: number[] = [];
  const active = signal();
  let count = 0;
  await downloadAsset(release, dest, async (_, consume) => {
    assert(!existsSync(dest));
    count++;
    if (count === 3) return consume((async function* () { yield bytes; })(), bytes.length, active);
    await consume((async function* () {
      yield bytes.subarray(0, 13);
      if (count === 1) throw new RuntimeError("expired", "request_timeout");
      throw Error("incomplete_response");
    })(), bytes.length, active);
  }, active, p => { if (p.phase === "downloading") progress.push(p.downloadedBytes); });
  assert.deepEqual(progress, [0, 13, 0, 13, 0, bytes.length]);
  assert.deepEqual(readFileSync(dest), bytes);
  let capped = 0;
  await assert.rejects(downloadAsset(release, dest + ".part", async (_, consume) => {
    capped++;
    await consume((async function* () { yield bytes; throw Error("transport_failed"); })(), null, active);
  }, active, () => {}), /transport_failed/);
  assert.equal(capped, 3);
  assert(!existsSync(dest + ".part"));
});

test("不可重试错误、取消和非本次创建的文件绝不重试或误删", async t => {
  const dest = join(fixture(t).testBase, "part"), pin = asset(bytes, "fixture");
  for (const code of ["denied","bad_request","forbidden_port","proxy_unavailable","provider_rejected",
    "integrity_mismatch","unsafe_archive","cancelled"] as const) {
    let hits = 0;
    await assert.rejects(downloadAsset(pin, dest, async () => {
      hits++; throw new RuntimeError("transport_failed", code);
    }, signal(), () => {}), { code });
    assert.equal(hits, 1);
  }
  const stop = new AbortController();
  let calls = 0;
  await assert.rejects(downloadAsset(pin, dest, async (_, consume) => {
    calls++;
    await consume((async function* () { yield bytes; stop.abort(); throw Error("transport_failed"); })(), null, stop.signal);
  }, stop.signal, () => {}), { name: "AbortError" });
  assert.equal(calls, 1);
  assert(!existsSync(dest));
  writeFileSync(dest, "other");
  await assert.rejects(downloadAsset(pin, dest, (_url, consume) =>
    consume((async function* () { yield bytes; })(), bytes.length, signal()), signal(), () => {}), { code: "EEXIST" });
  assert.equal(readFileSync(dest, "utf8"), "other");
});

test("CLI 与本机驱动各两次真实半包断线，第三次下载激活；CLI 403 不重试", async t => {
  const cli = archive({ name: entry, content: "offline" });
  const hits = new Map<string,number>();
  const { url } = await server(t, (_b, res, req) => {
    const path = req.url!, n = (hits.get(path) ?? 0) + 1;
    hits.set(path, n);
    if (path === "/deny") { res.writeHead(403).end(); return; }
    const chunk = path === "/cli" ? cli : bytes;
    res.writeHead(200, { "Content-Length": chunk.length });
    if (n < 3) res.write(chunk.subarray(0, 23), () => res.destroy());
    else res.end(chunk);
  });
  const f = fixture(t);
  const host = await startHost(f, {}, undefined, { mirrors: {
    codex: asset(cli, url + "/cli"), opencode: asset(cli, url + "/deny"),
  } }, { release: release(url + "/driver", bytes), focus: () => assert.fail("no input") });
  try {
    const call = commandClient(host.bootstrap);
    assert((await installed(call, "codex")).installed);
    ok(await call({ kind: "cli.install", channelKind: "opencode" }));
    assert.equal((await finished(call, "opencode")).opencode.error, "unauthorized");
    ok(await call({ ...admin, mirror: null }));
    assert.equal((await settled(call)).installed, true);
    assert.deepEqual([...hits], [["/cli",3],["/deny",1],["/driver",3]]);
    noStages(f.root);
  } finally { await host.close(); }
});

test("镜像优先，传输中断后换官方；篡改、拒绝与非法跳转不回退", async t => {
  const paths: string[] = [];
  let mode = "success";
  const { url } = await server(t, (_body, res, req) => {
    paths.push(req.url!);
    assert(!req.headers.authorization && !req.headers.cookie);
    if (req.url === "/official" || mode === "success") { res.end(bytes); return; }
    if (mode === "broken") {
      res.writeHead(200, { "Content-Length": bytes.length });
      res.write(bytes.subarray(0, 19), () => res.destroy());
    } else if (mode === "corrupt") {
      const altered = Buffer.from(bytes);
      altered[19] = altered[19]! ^ 1;
      res.end(altered);
    } else if (mode === "rejected") res.writeHead(404).end();
    else res.writeHead(302, { location: "https://untrusted.invalid/" }).end();
  });
  const official = url + "/official", mirrored = "/fast/" + official;
  const { call, f } = await signed(t, release(official, bytes));
  for (const [scenario, error] of [["corrupt","integrity_mismatch"],["rejected","provider_rejected"],
    ["redirect","denied"],["broken",null],["success",null]] as const) {
    mode = scenario;
    ok(await call(admin));
    const status = await settled(call);
    assert.equal(status.error, error);
    assert.equal(status.installed, !error);
    assert.deepEqual(paths.splice(0), mode === "broken" ? [mirrored, "/official"] : [mirrored]);
    noStages(f.root);
  }
});

test("镜像拒绝凭据、控制字符、明文、禁用端口；同源与指定 GitHub 资源跳转之外全部拒绝", async t => {
  const { url } = await server(t, () => assert.fail("invalid input must not download"));
  const { call } = await signed(t, release(url, bytes));
  for (const mirror of ["", "http://127.0.0.1:1/", "https://user@host/", "https://user:pass@host/",
    "https://h/a b","https://h/#frag","https://h/?q","https://h/\r", "https://h/\x01", "https://h/../x"]) {
    assert.deepEqual(await call({ ...admin, mirror }), { ok: false, code: "bad_request" });
  }
  for (const port of PRODUCT_MANIFEST.forbiddenLegacyPorts)
    assert.deepEqual(await call({ ...admin, mirror: "https://h:" + port }), { ok: false, code: "forbidden_port" });
  const m = new URL(admin.mirror);
  for (const host of [m.hostname, "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"])
    assert.equal(driverTarget(m, "https://" + host + "/ok?sig=ok", m.origin).hostname, host);
  for (const ref of ["//evil.invalid", "https://@github.com/", "https://mirror.example.evil.invalid/",
    "https://mirror.example:449/", "http://github.com/", "https://x@github.com/x"])
    assert.throws(() => driverTarget(m, ref, m.origin), { code: "denied" });
});

test("指定固定代理后镜像也必须走 CONNECT，拒绝后不尝试任何直连", async t => {
  let tunnels = 0;
  const direct = await server(t, () => assert.fail("No direct download"));
  const proxy = await server(t, () => assert.fail("CONNECT required"));
  proxy.h.on("connect", (req, socket) => {
    assert.equal(req.url, new URL(direct.url).host);
    tunnels++;
    socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
  });
  const { call } = await signed(t, release(direct.url, bytes));
  ok(await call({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "bound", url: proxy.url } }));
  ok(await call({ ...admin, proxyId: "bound" }));
  assert.equal((await settled(call)).error, "proxy_unavailable");
  assert.equal(tunnels, 1);
});

function buildDataDescriptorZip(name: string, content: Buffer, localCrc: number, localComp: number, localSize: number, metadata?: Buffer) {
  const nameBuf = Buffer.from(name, "utf8");
  const compressed = deflateRawSync(content);
  const sum = crc32(content) >>> 0;
  const comp = compressed.length;
  const size = content.length;
  // Info-ZIP Extended Timestamp (0x5455, 5B payload) + Info-ZIP New Unix (0x7875, 11B payload)
  const info = Buffer.alloc(9 + 15);
  info.writeUInt16LE(0x5455, 0); info.writeUInt16LE(5, 2); info[4] = 1; info.writeUInt32LE(1_766_000_000, 5);
  info.writeUInt16LE(0x7875, 9); info.writeUInt16LE(11, 11); info[13] = 1;
  info[14] = 4; info.writeUInt32LE(501, 15); info[19] = 4; info.writeUInt32LE(20, 20);

  const extra = metadata ?? info;
  const lfh = Buffer.alloc(30);
  lfh.writeUInt32LE(0x04034b50, 0); lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(8, 6); lfh.writeUInt16LE(8, 8);
  lfh.writeUInt32LE(localCrc >>> 0, 14); lfh.writeUInt32LE(localComp >>> 0, 18); lfh.writeUInt32LE(localSize >>> 0, 22);
  lfh.writeUInt16LE(nameBuf.length, 26); lfh.writeUInt16LE(extra.length, 28);

  const dd = Buffer.alloc(16);
  dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(sum, 4); dd.writeUInt32LE(comp, 8); dd.writeUInt32LE(size, 12);

  const localRecord = Buffer.concat([lfh, nameBuf, extra, compressed, dd]);
  const cdh = Buffer.alloc(46);
  cdh.writeUInt32LE(0x02014b50, 0); cdh.writeUInt16LE((3 << 8) | 20, 4); cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(8, 8); cdh.writeUInt16LE(8, 10);
  cdh.writeUInt32LE(sum, 16); cdh.writeUInt32LE(comp, 20); cdh.writeUInt32LE(size, 24);
  cdh.writeUInt16LE(nameBuf.length, 28); cdh.writeUInt16LE(extra.length, 30);
  cdh.writeUInt32LE((0o100644 << 16) >>> 0, 38); cdh.writeUInt32LE(0, 42);
  const cd = Buffer.concat([cdh, nameBuf, extra]);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(localRecord.length, 16);
  return Buffer.concat([localRecord, cd, eocd]);
}

test("unpackZip 兼容 macOS FlashRank data descriptor（local crc=0, comp=0, size=真实大小），仍严格拒绝冲突与伪造 crc", async t => {
  const base = fixture(t).testBase;
  const payload = Buffer.from("flashrank-onnx-model-bytes-payload-1234567890", "utf8");
  const entryName = "ms-marco-MiniLM-L-12-v2/flashrank-MiniLM-L-12-v2_Q.onnx";
  const match = (p: string) => p.startsWith("ms-marco-MiniLM-L-12-v2/") && p.endsWith(".onnx");

  const validZip = join(base, "valid.zip");
  const validDest = join(base, "out-valid");
  mkdirSync(validDest, { mode: 0o700 });
  writeFileSync(validZip, buildDataDescriptorZip(entryName, payload, 0, 0, payload.length), { mode: 0o600 });
  await unpackZip(validZip, validDest, match, signal());
  assert.deepEqual(readFileSync(join(validDest, entryName)), payload);

  const badSizeZip = join(base, "bad-size.zip");
  const badSizeDest = join(base, "out-bad-size");
  mkdirSync(badSizeDest, { mode: 0o700 });
  writeFileSync(badSizeZip, buildDataDescriptorZip(entryName, payload, 0, 0, payload.length + 1), { mode: 0o600 });
  await assert.rejects(unpackZip(badSizeZip, badSizeDest, match, signal()), /unsafe_archive/);

  const badCrcZip = join(base, "bad-crc.zip");
  const badCrcDest = join(base, "out-bad-crc");
  mkdirSync(badCrcDest, { mode: 0o700 });
  writeFileSync(badCrcZip, buildDataDescriptorZip(entryName, payload, 1, 0, payload.length), { mode: 0o600 });
  await assert.rejects(unpackZip(badCrcZip, badCrcDest, match, signal()), /unsafe_archive/);
});

test("603 MiB 下载仅允许 Muse 固定 URL 和摘要；768 MiB 上限仍有效", async t => {
  const dest = join(fixture(t).testBase, "muse"), release = pinnedRelease("muse", "darwin-x64")!;
  for (const [pin, size, allowed] of [[release, 603, true], [release, 769, false],
    [{ ...release, url: release.url + "&extra=1" }, 603, false], [{ ...release, integrity: asset(bytes, "fixture").integrity }, 603, false]] as const) {
    let read = false;
    await assert.rejects(downloadAsset(pin, dest, async (_, consume) => {
      await consume((async function* () { read = true; yield bytes; })(), size * 1024 * 1024, signal());
    }, signal(), () => {}), /integrity_mismatch/);
    assert.equal(read, allowed);
    assert(!existsSync(dest));
  }
});

test("Windows uv.exe 仅接受严格的 PKWARE NTFS 时间戳；本地记录与中央目录分别校验", async t => {
  const base = fixture(t).testBase, zip = join(base, "uv.zip"), payload = Buffer.from("MZ fixture");
  const extra = Buffer.alloc(36);
  extra.writeUInt16LE(0x000a); extra.writeUInt16LE(32, 2);
  extra.writeUInt16LE(1, 8); extra.writeUInt16LE(24, 10);
  extra.fill(0x55, 12);
  const bytes = buildDataDescriptorZip("uv.exe", payload, 0, 0, payload.length, extra);
  const match = (path: string) => path === "uv.exe";
  for (const entry of ["uv.exe", match]) {
    writeFileSync(zip, bytes, { mode: 0o600 });
    const dest = join(base, "out-" + typeof entry);
    await unpackZip(zip, dest, entry, signal());
    assert.deepEqual(readFileSync(join(dest, "uv.exe")), payload);
    for (const at of [bytes.indexOf(extra), bytes.lastIndexOf(extra)]) {
      for (const [offset, value] of [[2, 31], [4, 1], [8, 2], [10, 23], [0, 0x1234], [0, 1], [0, 0x7075]] as const) {
        const corrupt = Buffer.from(bytes);
        corrupt.writeUInt16LE(value, at + offset);
        writeFileSync(zip, corrupt);
        await assert.rejects(unpackZip(zip, join(base, "reject"), entry, signal()), /unsafe_archive/);
      }
    }
  }
  writeFileSync(zip, buildDataDescriptorZip("uv.exe", payload, 0, 0, payload.length));
  await assert.rejects(unpackZip(zip, join(base, "literal"), "uv.exe", signal()), /unsafe_archive/);
});

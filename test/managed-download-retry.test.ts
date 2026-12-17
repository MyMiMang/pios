import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PRODUCT_MANIFEST } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { RuntimeError } from "@pios/runtime";
import { startHost } from "../apps/desktop/host.ts";
import { downloadAsset } from "../packages/platform/src/managed-install.ts";
import { driverTarget } from "../packages/runtime/src/transport.ts";
import { archive, asset, entry, finished, installed } from "./runtime-cli-fixtures.ts";
import { ok, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { noStages, release, settled, signed, signal } from "./tools-driver-support.ts";

const bytes = archive({ name: "cua-driver", content: "offline fixture" });
const admin = { kind: "host.driver.install", mirror: "https://mirror.example/fast/" } as const;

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

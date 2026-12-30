import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PRODUCT_MANIFEST as p, assertProductManifest, validPort } from "@pios/contracts";
import { createAdapterRegistry, type ExecutionAdapter } from "@pios/runtime";
import { resolveDataRoot } from "@pios/platform";
import { connect } from "../apps/console/src/handshake.ts";
import { legacy } from "./fixtures/legacy.ts";
import { dataKey, fixture, repo } from "./support.ts";

test("产品标识唯一且冻结；桌面配置和可执行文件不漂移", () => {
  assert(Object.isFrozen(p) && Object.isFrozen(p.forbiddenLegacyPorts));
  assertProductManifest(structuredClone(p));
  assert.deepEqual(p.forbiddenLegacyPorts, legacy.ports);
  for (const field of Object.keys(p)) assert.throws(() => assertProductManifest({ ...p, [field]: "invalid" }));
  assert.throws(() => assertProductManifest({ ...p, extra: true }));
  for (const invalid of [...legacy.ports, 0, 65536, -1, 1.5, Infinity, NaN]) assert(!validPort(invalid));
  assert(validPort(49152));
  assert.equal(p.productName, "PiOS");
  assert.equal(p.zhName, "派司");
  assert.equal(p.bundleId, "com.pios.app");
  assert.equal(p.desktopBin, "pios-desktop");
  assert.equal(p.dbFileName, "pios-company.sqlite");
  assert.equal(p.sandboxPrefix, p.productId + "-sbx-");
  assert.equal(p.desktopPrefix, p.productId + "-desk-");
  assert.equal(p.vmName, p.productId + "-vm");
  assert.equal(p.wslName, p.productName + "-Desktop");
  const tauri = join(repo, "apps/desktop/src-tauri");
  const config: { identifier: string; productName: string; version: string; bundle: { createUpdaterArtifacts: boolean } } =
    JSON.parse(readFileSync(join(tauri, "tauri.conf.json"), "utf8"));
  assert.equal(config.identifier, p.bundleId);
  assert.equal(config.productName, p.productName);
  assert.equal(config.version, p.buildId);
  assert.equal(config.bundle.createUpdaterArtifacts, false);
  assert(readFileSync(join(tauri, "Cargo.toml"), "utf8").includes('name = "' + p.desktopBin + '"'));
});

test("污染的旧变量不能接管三平台目录；生产忽略测试覆盖", () => {
  const env = new Proxy({ ...legacy.env, [dataKey]: "/poison", LOCALAPPDATA: "C:\\Local" }, {
    get(target, key, receiver) {
      if (Object.hasOwn(legacy.env, key)) throw Error("Read a forbidden environment variable");
      return Reflect.get(target, key, receiver);
    },
  });
  const home = "/home/example";
  assert.equal(resolveDataRoot({ platform: "linux", home, env }), home + "/.local/share/pios");
  assert.equal(resolveDataRoot({ platform: "linux", home, env: { ...legacy.env, XDG_DATA_HOME: "/appdata" } }), "/appdata/pios");
  assert.equal(resolveDataRoot({ platform: "darwin", home, env }), home + "/Library/Application Support/PiOS");
  const windowsRoot = resolveDataRoot({ platform: "win32", env });
  assert.equal(windowsRoot, "C:\\Local\\PiOS-Data");
  assert.notEqual(windowsRoot, "C:\\Local\\PiOS");
  assert.notEqual(windowsRoot, "C:\\Local\\com.pios.app");
  assert.throws(() => resolveDataRoot({ platform: "win32", env: { LOCALAPPDATA: "\\\\share\\public" } }));
  assert.throws(() => resolveDataRoot({ platform: "linux", env: { XDG_DATA_HOME: "rel" } }));
  assert.throws(() => resolveDataRoot({ platform: "linux", env: { XDG_DATA_HOME: "/app/../tmp" } }));
  assert.throws(() => resolveDataRoot({ platform: "win32", env: { LOCALAPPDATA: "C:\\NUL" } }));
  assert.throws(() => resolveDataRoot({ platform: "darwin", home: "/" + legacy.paths[0] }));
});

test("原生 TS 包和侧车入口单纯 import 不落盘、不启动服务", t => {
  const { testBase, env } = fixture(t);
  const files = ["company", "runtime", "platform", "contracts", "tools", "learning", "pi-adapter"].map(name => "packages/" + name + "/src/index.ts");
  files.push("apps/desktop/sidecar.ts");
  const code = files.map(path => "await import(" + JSON.stringify(pathToFileURL(join(repo, path)).href) + ");").join("\n");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: testBase, timeout: 4000, windowsHide: true, encoding: "utf8",
    env: { ...process.env, ...env, HOME: testBase, XDG_DATA_HOME: testBase, LOCALAPPDATA: testBase },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.deepEqual(readdirSync(testBase), []);
});

test("适配器注册表按宿主独立；拒绝重复或未配置渠道", () => {
  const first = createAdapterRegistry();
  const second = createAdapterRegistry();
  const adapter: ExecutionAdapter = {
    id: "offline", capabilities() { throw Error("Not invoked"); },
    async *execute() { yield { kind: "finished", outcome: "cancelled" }; },
  };
  first.register(adapter);
  assert.deepEqual(first.list(), ["offline"]);
  assert.equal(first.require("offline"), adapter);
  assert.throws(() => second.require("offline"));
  assert.throws(() => first.register(adapter));
  assert.throws(() => first.register({ ...adapter, id: "../invalid" }));
});

test("主台只调用本地壳，拒绝浏览器回退和异产品，剥离多余字段", async () => {
  await assert.rejects(connect(undefined), /desktop_required/);
  await assert.rejects(connect(async () => legacy.payload), /identity_mismatch/);
  const id = {
    productId: p.productId, buildId: p.buildId, protocolVersion: p.protocolVersion,
    instanceId: "1".repeat(64), bootId: "2".repeat(64),
  };
  assert.deepEqual(await connect(async name => {
    assert.equal(name, "verify_sidecar");
    return { ...id, port: 12345, sessionToken: "not-for-the-view" };
  }), id);
});

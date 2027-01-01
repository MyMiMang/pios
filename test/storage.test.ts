import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { checkOwner, createWindowsOwnerCache, resetWindowsOwnerCache } from "../packages/platform/src/ownership.ts";
import { privateDirectory } from "../packages/platform/src/root.ts";
import { test } from "node:test";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { openCompany, utcNow } from "@pios/company";
import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import { acquireWriter, assertWriter, createHousekeeping, guardPath, resolveDataRoot } from "@pios/platform";
import { legacy } from "./fixtures/legacy.ts";
import { fixture, dataKey } from "./support.ts";

function dirLink(target: string, destination: string) {
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

test("受控测试覆盖不能越过临时边界，拒绝根、越界、穿越和既有非空目录", t => {
  const f = fixture(t);
  assert.equal(resolveDataRoot(f), f.root);
  for (const path of [f.testBase, f.testBase + "-other", f.root + sep + ".." + sep + "x", "."]) {
    assert.throws(() => acquireWriter({ testBase: f.testBase, env: { [dataKey]: path } }));
  }
  mkdirSync(f.root, { mode: 0o700 });
  writeFileSync(join(f.root, "unrelated"), "preserve");
  assert.throws(() => openCompany(f), /adopt/);
  assert(!existsSync(join(f.root, product.dbFileName)));
});

test("数据根拒绝链接/伪造标识和非私有权限；SQLite 伴生文件也受保护", t => {
  const f = fixture(t);
  const other = join(f.testBase, "dir");
  mkdirSync(other, { mode: 0o700 });
  dirLink(other, f.root);
  assert.throws(() => acquireWriter(f), /Link|canonical/);
  assert(!existsSync(join(other, "instance.json")));
  const g = fixture(t);
  mkdirSync(g.root, { mode: 0o700 });
  if (process.getuid) {
    chmodSync(g.root, 0o755);
    assert.throws(() => acquireWriter(g), /permissions/);
    chmodSync(g.root, 0o700);
  }
  writeFileSync(join(g.root, "instance.json"), JSON.stringify(legacy.payload), { mode: 0o600 });
  assert.throws(() => openCompany(g), /mismatch/);
  const h = fixture(t);
  openCompany(h).close();
  const outside = join(h.testBase, "untouchable");
  writeFileSync(outside, "safe");
  linkSync(outside, join(h.root, product.dbFileName + "-wal"));
  assert.throws(() => openCompany(h), /Link/);
  assert.equal(readFileSync(outside, "utf8"), "safe");
});

test("硬闸拒绝凭据、双产品、路径穿越、硬链接、目录链接和保护根的祖先", t => {
  const f = fixture(t);
  const workspace = join(f.testBase, "work");
  mkdirSync(workspace);
  const protectedRoots = [join(workspace, "external", "store")];
  const ctx = { workspace, protectedRoots, testBase: f.testBase };
  assert.equal(guardPath("draft.md", ctx), join(workspace, "draft.md"));
  for (const path of [
    ...legacy.paths, ".ssh/key", ".aws/config", ".env.local", "id_ed25519", "credentials/data",
    "private.pem", ".profile", ".git/config", product.desktopPrefix + "a", product.sandboxPrefix + "b", "auth.json", "Keychains/login", "PiOS.app/app", "pios/secret", "PiOS-Data/secret", product.dbFileName,
    product.dbFileName + "-shm", "external", "external/store/private", "x/../ok", "../sibling",
    "nested/．．/test", "dir\0name", f.root, workspace,
  ]) assert.throws(() => guardPath(path, ctx), path);
  mkdirSync(f.root);
  const victim = join(f.root, "data");
  writeFileSync(victim, "important");
  dirLink(f.root, join(workspace, "alias"));
  linkSync(victim, join(workspace, "hard"));
  assert.throws(() => guardPath("alias/data", ctx));
  assert.throws(() => guardPath("hard", ctx));
  assert.equal(readFileSync(victim, "utf8"), "important");
});

test("清理仅认登记的独占文件；拒绝外部、换名替身、链接和失效句柄", t => {
  const f = fixture(t);
  const writer = acquireWriter(f);
  const a = createHousekeeping(writer);
  const b = createHousekeeping(writer);
  try {
    const path = a.create("tmp", "discard");
    const log = a.create("logs", "audit");
    const other = join(f.testBase, "other");
    writeFileSync(other, "keep");
    for (const target of [writer.root, other, join(writer.root, "instance.json"), path + sep + ".."]) {
      assert.throws(() => a.remove(target), /registered/);
    }
    assert.throws(() => b.remove(path), /registered/);
    a.remove(log);
    assert(!existsSync(log));
    assert.throws(() => a.remove(log));
    renameSync(path, path + ".old");
    writeFileSync(path, "other");
    assert.throws(() => a.remove(path), /replaced/);
    renameSync(path, path + ".new");
    dirLink(f.testBase, path);
    assert.throws(() => a.remove(path), /Link|canonical/);
    assert.equal(readFileSync(other, "utf8"), "keep");
  } finally { a.dispose(); b.dispose(); writer.close(); }
  assert.throws(() => assertWriter(writer), /Inactive/);
  assert.throws(() => a.create("logs", "x"));
});

test("同库第二写者失败，两个独立实例互不干扰；重开保留实例但更换代次", t => {
  const f = fixture(t);
  const a = acquireWriter(f);
  const b = acquireWriter(fixture(t));
  try {
    assert.equal(a.info.pid, process.pid);
    assert(a.info.startedAt <= Date.now());
    assert.notEqual(a.info.instanceId, b.info.instanceId);
    assert.throws(() => openCompany(f), /Writer unavailable/);
  } finally { b.close(); a.close(); }
  a.close();
  const next = acquireWriter(f);
  try {
    assert.equal(a.info.instanceId, next.info.instanceId);
    assert.notEqual(a.info.bootNonce, next.info.bootNonce);
  } finally { next.close(); }
});

test("WAL、UTC、外键实际拒绝非法写入；重复迁移不增行且保留时间戳", t => {
  const f = fixture(t);
  const before = utcNow();
  const first = openCompany(f);
  let timestamp: number;
  try {
    const { db } = first;
    assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
    assert.equal(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
    assert.throws(() => db.exec("UPDATE installation SET created_schema=99"), /FOREIGN KEY/);
    timestamp = Number(db.prepare("SELECT applied_at FROM schema_migrations").get()?.applied_at);
    assert(Number.isSafeInteger(timestamp) && timestamp >= before && timestamp <= utcNow());
    assert.throws(() => openCompany(f), /Writer unavailable/);
  } finally { first.close(); }
  const second = openCompany(f);
  try {
    const rows = second.db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
    assert.deepEqual(rows.map(r => r.version), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    // Frozen released v1–v10 checksums in order, independent of the migration implementation.
    assert.deepEqual(rows.slice(0, 10).map(r => r.checksum), [
      "82a9b3e73843acd1afd0fb3dd5ef997388c9f02241ed71462be0ae2552ca1860",
      "77a93a0add78df17561dc60d2528c266ba58518573dd3264ed3568a28e091708",
      "61be947484ad47a6120cb83b885ff5c877af09f9d1994d67539138ffe5944b82",
      "443f99b3060b92f72094ffa72ed386b24668026b754805e66a2ebcf28b1a99f7",
      "25b590af20b901a4cdce821dffbfecb7cb62423e22718b5106bb1518a611aecc",
      "1c02ed517fe933f81b2f665f8e0dd4dc3dfb8a890b53ef84e754a762f673a128",
      "6dec2d0237feaf0d76a8566ad60811c424d4b465ff8b4e3e660cd8bf21a19123",
      "6238de281684aa9031c19aea8612c75d7b36ca87c2f878f0d3cb0ed4b36d4a98",
      "245b77fe16cfb737ef55f0769c48a381feff983134dc597167c817d9a27f1af6",
      "36fca2b0f588dc67acd120c6423045a3b9b2c10c43820426c7c83c27a026a28e",
    ]);
    assert.equal(rows[0]?.applied_at, timestamp);
    assert.equal(second.instanceId, first.instanceId);
    assert.notEqual(second.bootId, first.bootId);
    assert.equal(second.db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  } finally { second.close(); }
});

test("拒绝未知版本、校验和漂移、身份漂移与缺失初始表，错误后能释放写锁", t => {
  for (const change of [
    "INSERT INTO schema_migrations VALUES(999,'bad',0)", "UPDATE schema_migrations SET checksum='bad'",
    "UPDATE installation SET instance='bad'", "DROP TABLE installation",
  ]) {
    const f = fixture(t);
    const store = openCompany(f);
    try { store.db.exec(change); } finally { store.close(); }
    assert.throws(() => openCompany(f), /Unsupported|drift|Foreign/);
    acquireWriter(f).close();
  }
});

test("Windows ACL 脚本仅使用语言结构与 .NET，禁止管道或 cmdlet 触发模块自动加载", () => {
  const source = readFileSync(new URL("../packages/platform/src/ownership.ts", import.meta.url), "utf8");
  const query = /const aclQuery = String\.raw`([^`]+)`;/.exec(source)?.[1];
  assert(query && query.includes('if ($mode -eq "harden")'), "未提取完整 ACL 脚本");
  assert.match(query, /if \(\$owner -ne \$sid\) \{ \$security\.SetOwner\(\[Security\.Principal\.SecurityIdentifier\]::new\(\$sid\)\)/);
  assert.match(query, /\$owner -eq "S-1-5-32-544" -and !\$isAdmin[\s\S]*\$isDir -and !\$acl\.AreAccessRulesProtected[\s\S]*!\$isDir -or !\$rule\.IsInherited[\s\S]*!\$userFull/);
  assert.match(query, /\$rule\.IdentityReference\.Value -notin @\(\$sid,"S-1-5-18","S-1-5-32-544"\)/);
  assert.doesNotMatch(query, /\|/);
  assert.doesNotMatch(query, /\b[a-z]+-[a-z][a-z0-9]*\b/i);
});

test("Windows 验权缓存按路径、私有模式和全部身份元数据区分；失败不缓存，十秒过期且最多 256 项", () => {
  let calls = 0, now = 0, fail = false;
  const cache = createWindowsOwnerCache(() => { calls++; if (fail) throw Error("rejected"); }, () => now);
  const stamp = { dev: 1, ino: 2, ctimeMs: 3, mtimeMs: 4, size: 5 };
  const check = (path = "a", mode = true) => cache.check(path, stamp, mode);
  check(); check(); check("a", false); check("b");
  assert.equal(calls, 3);
  now = 9999; check(); assert.equal(calls, 3);
  now++; check(); assert.equal(calls, 4);
  for (const key of Object.keys(stamp) as (keyof typeof stamp)[]) {
    const before: number = calls;
    stamp[key]++; check(); check();
    assert.equal(calls, before + 1, key);
  }
  fail = true; stamp.ino++;
  assert.throws(() => check(), /rejected/);
  assert.throws(() => check(), /rejected/);
  fail = false; cache.reset(); calls = 0;
  for (let i = 0; i <= 256; i++) check(String(i));
  check("256"); assert.equal(calls, 257);
  check("0"); assert.equal(calls, 258);
  cache.reset(); check("0"); assert.equal(calls, 259);
});

test("侧车启动失败只在私管道返回单个脱敏错误，不输出路径或异常原文", t => {
  const module = pathToFileURL(join(import.meta.dirname, "../apps/desktop/sidecar.ts")).href;
  const code = `import {runSidecar} from ${JSON.stringify(module)}; await runSidecar({testBase:process.cwd(),env:process.env})`;
  for (const bootError of ["denied", "busy"]) {
    const f = fixture(t);
    const lock = bootError === "busy" ? acquireWriter(f) : undefined;
    try {
      if (!lock) {
        mkdirSync(f.root, { mode: 0o700 });
        writeFileSync(join(f.root, "do-not-adopt"), "keep");
      }
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
        cwd: f.testBase, env: { ...process.env, ...f.env }, encoding: "utf8", windowsHide: true, timeout: 30_000,
        input: `${product.productId}:${product.protocolVersion}:${"ab".repeat(32)}\n`,
      });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, JSON.stringify({ bootError }) + "\n");
      assert(!result.stderr.includes(f.root));
    } finally { lock?.close(); }
  }
});

test("Windows 私有目录移除继承，仅修复空目录，非空目录只拒绝不改写", { skip: process.platform !== "win32" }, t => {
  const { testBase, root } = fixture(t);
  const acl = (...args: string[]) => execFileSync(join(process.env.SystemRoot!, "System32", "icacls.exe"), args, { windowsHide: true });
  const parent = join(testBase, "local");
  mkdirSync(parent);
  acl(parent, "/grant", "*S-1-5-32-545:(OI)(CI)R");
  const fresh = join(parent, "PiOS-Data");
  const st = privateDirectory(fresh);
  resetWindowsOwnerCache();
  checkOwner(fresh, st, true);
  const empty = join(parent, "interrupted");
  mkdirSync(empty);
  const repaired = privateDirectory(empty);
  resetWindowsOwnerCache();
  checkOwner(empty, repaired, true);
  mkdirSync(root);
  writeFileSync(join(root, "existing"), "keep");
  acl(root, "/grant", "*S-1-5-32-545:R");
  const before = acl(root);
  assert.throws(() => privateDirectory(root));
  assert.deepEqual(acl(root), before);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CLI_KINDS, type CliChannelKind } from "@pios/contracts";
import { acquireWriter, commandClient, pinnedRelease, runtimeFiles } from "@pios/platform";
import { solve } from "@pios/runtime";
import { endpoint } from "../packages/runtime/src/catalog.ts";
import { openCodeModels, googleModels } from "../packages/runtime/src/cli-models.ts";
import { shouldDetach } from "../packages/runtime/src/cli-process.ts";
import { windowsAuthLauncher } from "../packages/runtime/src/terminal-auth.ts";
import { startHost } from "../apps/desktop/host.ts";
import { fixture } from "./support.ts";
import { configure, environment, model, ok, selection, server, turn, until } from "./runtime-support.ts";
import { add, archive, asset, checkForegroundLogin, entry, finished, installed, program, samples } from "./runtime-cli-fixtures.ts";
const platforms = ["darwin", "linux", "win32"].flatMap(os => ["x64", "arm64"].map(arch => os + "-" + arch));
const sub = (kind: CliChannelKind) => kind === "antigravity" ? "agy-acp" : "profiles";
const profilePath = (root: string, channel: CliChannelKind, ref: string) => join(root, sub(channel), ref);
const pending = (path: string) => readdirSync(path).filter(s => s.startsWith(".staging-") || s.startsWith(".auth-"));
test("30 份发布针脚：版本、官方来源、哈希长度、Windows 原始文件与平台入口", () => {
  const versions = { antigravity: "1.5.4-5037094733742080", codex: "0.167.0", "claude-code": "2.1.322", opencode: "1.19.5", muse: "1.5.5-R11585.1" };
  const seen = new Set<string>();
  for (const kind of CLI_KINDS) {
    for (const platform of platforms) {
      const r = pinnedRelease(kind, platform)!;
      const google = kind === "antigravity", windows = platform.startsWith("win32");
      assert.equal(r.version, versions[kind]);
      const meta = kind === "muse";
      const url = meta ? new URL(r.url) : endpoint(r.url);
      assert.equal(url.href, r.url);
      assert.equal(url.origin, meta ? "https://lookaside.facebook.com" : google ? "https://storage.googleapis.com" : "https://registry.npmjs.org");
      assert(meta ? url.searchParams.get("version") === r.version : url.pathname.includes(r.version));
      assert.equal(r.archive, meta || google && windows ? "binary" : "tar.gz");
      assert.equal(r.entry.endsWith(".exe"), windows);
      if (kind === "codex") assert.match(r.entry, /^package\/vendor\/[^/]+\/bin\/codex(\.exe)?$/);
      const [alg, data] = r.integrity.split("-");
      assert.equal(alg, google || meta ? "sha256" : "sha512");
      assert.equal(Buffer.from(data!, "base64").length, google || meta ? 32 : 64);
      assert(!seen.has(r.integrity));
      seen.add(r.integrity);
    }
    assert.equal(pinnedRelease(kind, "other"), null);
  }
  assert.equal(seen.size, 30);
  for (const bad of ["https://user@registry.npmjs.org/@openai/codex", "https://user:pass@example.com/v1",
    "https://@example.com/v1", "http://user@127.0.0.1:8080/"]) assert.throws(() => endpoint(bad), /invalid_endpoint/);
  assert.throws(() => endpoint("http://user@127.0.0.1:8080/", true), /invalid_endpoint/);
});
test("Codex 作用域路径安装：先验摘要再检查全包；篡改一字节不覆盖旧版，后置穿越、硬链接、软链接及重复名全部拒绝", async t => {
  const f = fixture(t);
  const good = archive({ name: entry, content: "mock" });
  const tampered = Buffer.from(good);
  tampered[10] = tampered[10]! ^ 1;
  let body = good;
  const pathName = "/@openai/codex/-/codex.tgz";
  const { url } = await server(t, (_b, res, req) => { assert.equal(req.url, pathName); res.end(body); });
  const path = join(f.root, "managed", "codex");
  const pointer = join(path, "current.json");
  let original = "";
  for (const [key, item] of [
    ["ok", good], ["integrity_mismatch", tampered],
    ...[
      { name: "../escape", content: "not allowed" }, { name: "/absolute" }, { name: "C:/windows" },
      { name: "good/link", type: "2", link: entry }, { name: "hard", type: "1", link: entry },
      { name: "escape", type: "2" }, { name: "file", type: "1" },
      { name: entry }, { name: "PACKAGE/BIN/MANAGED" }, { name: "bad\\escape" },
    ].map(bad => ["unsafe_archive", archive({ name: entry, content: "valid first" }, bad)] as const),
  ] as const) {
    body = item;
    const trial = key === "unsafe_archive" ? fixture(t) : f;
    const host = await startHost(trial, {}, undefined, { mirrors: { codex: asset(item === tampered ? good : item, url + pathName) } });
    try {
      const call = commandClient(host.bootstrap);
      ok(await call({ kind: "cli.install", channelKind: "codex" }));
      const result = (await finished(call, "codex")).codex;
      if (key === "ok") {
        assert.equal(result.error, null);
        assert(result.installed && result.progress?.phase === "ready");
        original = readFileSync(pointer, "utf8");
        assert.equal(result.progress?.downloadedBytes, good.length);
      } else {
        assert.equal(result.error, key);
        assert.equal(result.progress?.phase, "error");
        assert.equal(result.installed, key === "integrity_mismatch");
      }
      const folder = join(trial.root, "managed", "codex");
      assert.deepEqual(pending(folder), []);
      if (key === "unsafe_archive") assert.deepEqual(readdirSync(folder), []);
      assert.equal(readFileSync(pointer, "utf8"), original);
    } finally { await host.close(); }
  }
});
test("GNU 长文件名只忽略已验全名的 100 字节截断别名；恶意长名或无关越界别名仍拒绝", async t => {
  const path = "package/vendor/x86_64-unknown-linux-musl/codex-resources/voice/lib/gstreamer-1.0/libgstaudioconvert.so";
  const alias = path.slice(0, 100);
  assert(alias.endsWith("."));
  let body: Buffer = Buffer.alloc(0);
  const { url } = await server(t, (_b, res) => { res.end(body); });
  for (const [full, short, safe] of [
    [path, alias, true], ["../outside", alias, false], [path, "../outside", false], [path, "/absolute", false],
  ] as const) {
    const f = fixture(t);
    body = archive({ name: entry, content: "mock" }, { name: "././@LongLink", type: "L", content: full + "\0" },
      { name: short, content: "resource" });
    const host = await startHost(f, {}, undefined, { mirrors: { codex: asset(body, url) } });
    try {
      const call = commandClient(host.bootstrap);
      ok(await call({ kind: "cli.install", channelKind: "codex" }));
      const result = (await finished(call, "codex")).codex;
      assert.equal(result.installed, safe);
      assert.equal(result.error, safe ? null : "unsafe_archive");
      const kindDir = join(f.root, "managed", "codex");
      if (safe) assert.equal(readFileSync(join(kindDir, "1.2.3", path), "utf8"), "resource");
      else assert.deepEqual(readdirSync(kindDir), []);
    } finally { await host.close(); }
  }
});
test("旧位置升级、独立 SHA-256 二进制、程序解析与指针校验；一旦遇到替换链接绝不退回旧路径", async t => {
  const f = fixture(t);
  const files = acquireWriter(f);
  const folder = join(f.root, "managed"), old = join(folder, "codex");
  try {
    mkdirSync(folder, { mode: 0o700 });
    writeFileSync(old, "legacy", { mode: 0o700 });
    assert.equal(runtimeFiles(files).program("codex").file, old);
  } finally { files.close(); }
  const standalone = Buffer.from("standalone");
  const codex = archive({ name: entry, content: program("codex") });
  const { url } = await server(t, (_b, res, req) => { res.end(req.url === "/bin" ? standalone : codex); });
  const mirrors = { codex: asset(codex, url), antigravity: { ...asset(standalone, url + "/bin", "sha256"),
    archive: "binary" as const, entry: "antigravity.exe" } };
  const host = await startHost(f, {}, undefined, { mirrors });
  try {
    const call = commandClient(host.bootstrap);
    await installed(call, "codex");
    await installed(call, "antigravity");
  } finally { await host.close(); }
  const writer = acquireWriter(f);
  try {
    const files = runtimeFiles(writer, mirrors);
    assert.deepEqual(readFileSync(files.program("antigravity").file), standalone);
    const binary = files.program("codex").file;
    assert.equal(binary, join(old, "1.2.3", entry));
    assert.equal(readFileSync(join(old, "legacy"), "utf8"), "legacy");
    if (process.platform !== "win32") assert.equal(statSync(binary).mode & 0o777, 0o755);
    const pointer = join(old, "current.json");
    const data = JSON.parse(readFileSync(pointer, "utf8"));
    assert(data.installedAt > 0 && data.version === "1.2.3" && data.entry === entry && data.integrity === mirrors.codex.integrity);
    renameSync(binary, binary + ".original");
    symlinkSync(binary + ".original", binary);
    assert.throws(() => files.program("codex"));
    unlinkSync(binary);
    renameSync(binary + ".original", binary);
    writeFileSync(pointer, JSON.stringify({ ...data, entry: "../../legacy" }));
    assert.throws(() => files.program("codex"));
    renameSync(pointer, pointer + ".original");
    symlinkSync(pointer + ".original", pointer);
    assert.throws(() => files.program("codex"));
    assert.throws(() => runtimeFiles(writer, { codex: asset(codex, "https://other.invalid") }));
  } finally { writer.close(); }
});
test("模型目录的解压兼容不扩展到受管下载：即使归档摘要匹配也拒绝 HTTP 压缩包装", async t => {
  const f = fixture(t);
  const payload = archive({ name: entry, content: "test" });
  const { url } = await server(t, (_input, res) => {
    res.setHeader("Content-Encoding", "gzip");
    res.end(payload);
  });
  const host = await startHost(f, {}, undefined, { mirrors: { codex: asset(payload, url) } });
  try {
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "cli.install", channelKind: "codex" }));
    const result = (await finished(call, "codex")).codex;
    assert.equal(result.error, "provider_rejected");
    assert.equal(result.installed, false);
    assert.deepEqual(readdirSync(join(f.root, "managed", "codex")), []);
  } finally { await host.close(); }
});

test("中止网络安装立即关流、回收暂存、同种作业互斥；代理拒绝不重试，离线不请求公网", async t => {
  const f = fixture(t);
  let started = 0, disconnected = false, connects = 0;
  const { url } = await server(t, (_b, res) => {
    started++;
    res.writeHead(200, { "Content-Length": 4096 });
    res.write("first");
    res.once("close", () => { disconnected = true; });
  });
  const proxy = await server(t, () => assert.fail("expected CONNECT"));
  proxy.h.on("connect", (req, socket) => {
    connects++;
    assert.equal(req.url, new URL(url).host);
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  const host = await startHost(f, {}, undefined, { mirrors: { codex: asset(Buffer.from("payload"), url) } });
  try {
    const call = commandClient(host.bootstrap);
    const install = { kind: "cli.install", channelKind: "codex" } as const;
    ok(await call(install));
    await until(() => started === 1);
    const snapshot = ok(await call({ kind: "cli.status" }));
    assert.equal(snapshot.codex.operation, "install");
    assert.equal(snapshot.codex.progress?.phase, "downloading");
    assert.deepEqual(await call(install), { ok: false, code: "busy" });
    assert.deepEqual(await call({ kind: "cli.cancel", channelKind: "codex", accountId: "other" }),
      { ok: false, code: "conflict" });
    const outcome = ok(await call({ kind: "cli.cancel", channelKind: "codex" }));
    assert.equal(outcome.codex.error, "cancelled");
    assert.equal(outcome.codex.operation, null);
    await until(() => disconnected);
    assert.deepEqual(readdirSync(join(f.root, "managed", "codex")), []);
    ok(await call({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "fixed", url: proxy.url } }));
    ok(await call({ ...install, proxyId: "fixed" }));
    assert.equal((await finished(call, "codex")).codex.error, "proxy_unavailable");
    assert.equal(connects, 1);
    assert.equal(started, 1);
    ok(await call({ kind: "cli.install", channelKind: "opencode" }));
    assert.equal((await finished(call, "opencode")).opencode.error, "denied");
    const forged = { ...install, url };
    assert.deepEqual(await call(forged), { ok: false, code: "bad_request" });
  } finally { await host.close(); }
});

for (const channel of CLI_KINDS) test(channel + "：空目录开户、独立登录、无提示探测、能力回写、账号隔离与退出", async t => {
  const { f, call, terminals, close } = await samples(t);
  try {
    const { profile, target } = await add(call, channel);
    assert.equal(profile.configured, false);
    const signin = { kind: "cli.login.start", ...target } as const;
    assert.deepEqual(await call(signin), { ok: false, code: "not_installed" });
    const cursor = ok(await call({ kind: "stream.after", cursor: 0 })).frames.at(-1)?.seq ?? 0;
    const notice = call({ kind: "stream.after", cursor, waitMs: 2000 });
    await installed(call, channel);
    const frame = ok(await notice).frames[0]!;
    assert.equal(frame.kind, "cli.changed");
    assert.equal(frame.runId, null);
    const first = ok(await call({ kind: "cli.probe", ...target }));
    const key = channel + ":one";
    assert.equal(first.status[channel].accounts[key]!.loggedIn, false);
    assert.equal(first.status[channel].accounts[key]!.error, "login_required");
    assert.equal(first.runtimeView.channels[0]!.models.length, 0);
    const accepted = ok(await call(signin));
    assert.equal(accepted[channel].operation, "login");
    const final = await finished(call, channel, "login");
    const signed = final[channel].accounts[key]!;
    assert.equal(signed.loggedIn, true, JSON.stringify(final[channel]));
    assert.equal(signed.error, null);
    assert(signed.lastCheckedAt && signed.modelCount >= (channel === "muse" ? 1 : 2));
    const view = ok(await call({ kind: "runtime.view" }));
    assert(view.accounts[0]?.configured);
    assert.equal(view.revision, first.runtimeView.revision + 1);
    assert.deepEqual(signed.models, view.channels[0]!.models);
    const models = signed.models;
    if (channel === "antigravity") {
      const native = models.find(m => m.id === "classic")!;
      assert.deepEqual(native.family, { base: "classic", variants: { low: "classic-low", high: "classic-high" } });
      const reason = models.find(m => m.id === "reason")!;
      assert.equal(reason.family!.base, null);
      assert.deepEqual(reason.capabilities.exactThinkingLevels, ["medium", "xhigh", "max"]);
      assert(models.some(m => m.id === "single-high" && !m.family));
      const pick = { provider: channel, model: "reason", thinking: "xhigh", fast: false };
      assert.equal(solve(view.channels[0]!, pick).sent.model, "reason-xhigh");
      assert.throws(() => solve(view.channels[0]!, { ...pick, model: "reason-max" }), /variant_conflict/);
    } else if (channel === "codex") {
      assert.equal(signed.credentialsPresent, true);
      assert.deepEqual(models.map(m => m.id), ["core", "fast"]);
      assert(models.every(m => m.capabilities.supportsFast));
      assert(models[0]!.capabilities.supportsImageInput);
      assert.deepEqual(models[0]!.capabilities.exactThinkingLevels, ["low", "medium", "high", "xhigh", "ultra", "persistent"]);
    } else if (channel === "claude-code") {
      assert.deepEqual(models[0]!.capabilities.exactThinkingLevels, ["low", "medium", "high"]);
    } else if (channel === "muse") {
      assert(models.some(m => m.capabilities.exactThinkingLevels.includes("ultra")));
    } else {
      assert.deepEqual(models[0]!.capabilities.exactThinkingLevels, ["low", "high"]);
      assert.deepEqual(models[1]!.capabilities.exactThinkingLevels, []);
    }
    const tmp = profilePath(f.root, channel, profile.profileRef);
    const log = readFileSync(join(tmp, "observed"), "utf8");
    assert(!/session\/prompt|thread\/start|turn\/start|^user$/m.test(log));
    assert.deepEqual(pending(tmp), []);
    const stream = ok(await call({ kind: "stream.after", cursor: 0 }));
    assert([final, view, stream].every(item => !/simulated-credential|auth\.json|private-relay/.test(JSON.stringify(item))));
    assert(!/example\.invalid/.test(JSON.stringify(stream)));
    assert.deepEqual(terminals, ["opencode", "antigravity", "muse"].includes(channel) ? [channel] : []);
    const peek = ok(await call({ kind: "cli.probe", ...target, syncChannel: false }));
    assert.equal(peek.runtimeView.revision, view.revision);
    assert.equal(peek.status[channel].accounts[key]!.loggedIn, true);
    const { target: other } = await add(call, channel, "two");
    const probeTwo = ok(await call({ kind: "cli.probe", ...other }));
    assert.equal(probeTwo.status[channel].accounts[channel + ":two"]!.loggedIn, false);
    assert.equal(probeTwo.status[channel].accounts[channel + ":two"]!.error, "login_required");
    assert.equal(probeTwo.status[channel].error, null);
    assert.equal(probeTwo.status[channel].accounts[key]!.loggedIn, true);
    ok(await call({ kind: "cli.logout", ...other }));
    assert(existsSync(tmp));
    const logout = ok(await call({ kind: "cli.logout", ...target }));
    assert.equal(logout[channel].accounts[key]!.loggedIn, false);
    assert.equal(ok(await call({ kind: "runtime.view" })).accounts[0]!.configured, false);
    assert.equal(existsSync(tmp), false);
    assert.equal(ok(await call({ kind: "cli.probe", ...target })).status[channel].accounts[key]!.loggedIn, false);
  } finally { await close(); }
});

test("Claude 平铺回包保留 [1m] 型号，显式不支持思考时忽略所有候选档位，不接受非法 ID", async t => {
  const { f, call, close } = await samples(t);
  try {
    await installed(call, "claude-code");
    const { target, profile } = await add(call, "claude-code");
    const dir = profilePath(f.root, "claude-code", profile.profileRef);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "flat"), "");
    const absent = ok(await call({ kind: "cli.probe", ...target }));
    assert.equal(absent.status["claude-code"].accounts["claude-code:one"]!.loggedIn, false);
    ok(await call({ kind: "cli.login.start", ...target }));
    const status = (await finished(call, "claude-code"))["claude-code"];
    const models = status.accounts["claude-code:one"]!.models;
    assert.deepEqual(models.map(m => [m.id, m.capabilities.exactThinkingLevels]),
      [["haiku", []], ["opus[1m]", []], ["sonnet[1m]", ["medium", "high"]]]);
    const channel = ok(await call({ kind: "runtime.view" })).channels[0]!;
    assert.deepEqual(channel.models, models);
    const pick = selection({ provider: target.channel, model: "sonnet[1m]", thinking: "high" });
    assert.equal(solve(channel, pick).sent.model, pick.model);
    assert.throws(() => solve(channel, selection({ provider: target.channel, model: "haiku", thinking: "high" })), /stale_thinking/);
    unlinkSync(join(dir, "flat"));
    writeFileSync(join(dir, "signed-out"), "");
    const denied = ok(await call({ kind: "cli.probe", ...target }));
    assert.equal(denied.status["claude-code"].accounts["claude-code:one"]!.error, "login_required");
    assert.deepEqual(denied.runtimeView.channels[0]!.models, models);
  } finally { await close(); }
});

test("账号 B 未登录、空目录均只标记 B：保留 A 的认证和目录，清除组件旧作业错误", async t => {
  const { f, call, close } = await samples(t);
  try {
    const kind = "claude-code";
    await installed(call, kind);
    const a = await add(call, kind);
    const b = await add(call, kind, "two");
    ok(await call({ kind: "cli.login.start", ...a.target }));
    const first = (await finished(call, kind))[kind].accounts["claude-code:one"]!;
    assert(first.loggedIn && first.modelCount);
    const dir = profilePath(f.root, kind, b.profile.profileRef);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "reject"), "");
    ok(await call({ kind: "cli.login.start", ...b.target }));
    assert.equal((await finished(call, kind))[kind].error, "login_failed");
    unlinkSync(join(dir, "reject"));
    const missing = ok(await call({ kind: "cli.probe", ...b.target })).status[kind];
    assert.equal(missing.error, null);
    assert.equal(missing.accounts["claude-code:two"]!.error, "login_required");
    writeFileSync(join(dir, "empty"), "");
    ok(await call({ kind: "cli.login.start", ...b.target }));
    const checked = (await finished(call, kind))[kind];
    assert.equal(checked.error, null);
    assert.deepEqual(checked.accounts["claude-code:one"], first);
    assert.equal(checked.accounts["claude-code:two"]!.error, "model_unavailable");
    assert.equal(checked.accounts["claude-code:two"]!.loggedIn, true);
    assert.deepEqual(ok(await call({ kind: "runtime.view" })).channels[0]!.models, first.models);
  } finally { await close(); }
});

test("模拟前台 TTY：登录子进程继承前台进程组，取消只终止本次子进程", t => {
  const posix = process.platform !== "win32";
  assert.equal(shouldDetach(true, true), false);
  assert.equal(shouldDetach(true, undefined), posix);
  assert.equal(shouldDetach(true, false), posix);
  assert.equal(shouldDetach(false, true), posix);
  assert.equal(shouldDetach(false, false), posix);
  if (posix) checkForegroundLogin(t);
});

test("精确取消登录：杀灭隐藏后代、拒绝串号取消、并发探测、删除和退出；错误账号不得新建目录", async t => {
  const { f, call, close } = await samples(t);
  try {
    await installed(call, "antigravity");
    const { profile, target } = await add(call, "antigravity");
    const { target: other } = await add(call, "antigravity", "two");
    const dir = profilePath(f.root, "antigravity", profile.profileRef);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "stall"), "");
    ok(await call({ kind: "cli.login.start", ...target }));
    await until(() => existsSync(join(dir, "pid")));
    const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
    assert(Number.isSafeInteger(pid) && pid > 1);
    assert.deepEqual(await call({ kind: "cli.login.cancel", ...other }), { ok: false, code: "conflict" });
    for (const op of ["cli.logout", "cli.probe", "cli.login.start"] as const) {
      assert.deepEqual(await call({ kind: op, ...target }), { ok: false, code: "busy" });
    }
    const view = ok(await call({ kind: "runtime.view" }));
    assert.deepEqual(await call({ kind: "channel.remove", channelId: target.channel, expectedRevision: view.revision }),
      { ok: false, code: "busy" });
    const stopped = ok(await call({ kind: "cli.login.cancel", ...target }));
    assert.equal(stopped.antigravity.operation, null);
    assert.equal(stopped.antigravity.error, "cancelled");
    await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
    assert.deepEqual(pending(dir), []);
    assert.deepEqual(await call({ kind: "cli.login.start", ...target, accountId: "unknown" }), { ok: false, code: "not_found" });
    assert.deepEqual(readdirSync(join(f.root, "agy-acp")), [profile.profileRef]);
  } finally { await close(); }
});

test("已有真实尝试租约未释放前，换程序、探测或退出都不得碰该账号；关机释放登录维护锁", async t => {
  const h = environment(t, { signedInCli: true });
  const { runtime, f } = h;
  const dir = join(f.root, "managed");
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, "codex"), program("codex"), { mode: 0o700 });
  const channel = { id: "loop", kind: "codex" as const, models: [model("chat", { requiresIsolatedHome: true })] };
  await configure(runtime, channel);
  const { session } = turn(h);
  const target = { channel: "loop", accountId: "one" } as const;
  try {
    for (const kind of ["cli.login.start", "cli.probe", "cli.logout"] as const) {
      await assert.rejects(runtime.cli.execute({ kind, ...target }), /cli_busy/);
    }
    await assert.rejects(runtime.cli.execute({ kind: "cli.install", channelKind: "codex" }), /cli_busy/);
  } finally { session.abort(); }
  await runtime.cli.execute({ kind: "cli.logout", ...target });
  await runtime.cli.close();
  await assert.rejects(runtime.cli.execute({ kind: "cli.status" }), /runtime_closed/);
});

test("同渠道多账号：只在选中后应用目标目录；失败的分页不能覆盖已有模型，重开不冒充已认证", async t => {
  const { call, close, f, mirrors } = await samples(t);
  try {
    await installed(call, "codex");
    const first = await add(call, "codex");
    const second = await add(call, "codex", "other");
    ok(await call({ kind: "cli.login.start", ...second.target }));
    const synced = (await finished(call, "codex")).codex.accounts["codex:other"]!;
    assert(synced.loggedIn);
    const before = ok(await call({ kind: "runtime.view" }));
    assert.equal(before.channels[0]!.models.length, 0);
    assert.equal(before.accounts[0]!.configured, false);
    assert.equal(before.accounts[1]!.configured, true);
    const selected = ok(await call({ kind: "account.select", ...second.target, drain: "wait", expectedRevision: before.revision }));
    assert.deepEqual(selected.channels[0]!.models, synced.models);
    const unprobed = ok(await call({ kind: "account.select", ...first.target, drain: "wait", expectedRevision: selected.revision }));
    assert.deepEqual(unprobed.channels[0]!.models, []);
    const restored = ok(await call({ kind: "account.select", ...second.target, drain: "wait", expectedRevision: unprobed.revision }));
    assert.deepEqual(restored.channels[0]!.models, synced.models);
    const folder = profilePath(f.root, "codex", second.profile.profileRef);
    writeFileSync(join(folder, "loop"), "");
    assert.deepEqual(await call({ kind: "cli.probe", ...second.target }), { ok: false, code: "probe_failed" });
    const failed = ok(await call({ kind: "runtime.view" }));
    assert.equal(failed.revision, restored.revision);
    assert.deepEqual(failed.channels[0]!.models, selected.channels[0]!.models);
    unlinkSync(join(folder, "loop"));
    assert.deepEqual(await call({ kind: "cli.install", channelKind: "bad" as CliChannelKind }),
      { ok: false, code: "bad_request" });
    assert(!existsSync(profilePath(f.root, "codex", first.profile.profileRef)));
    assert.deepEqual(pending(folder), []);
  } finally { await close(); }
  const host = await startHost(f, {}, undefined, { mirrors });
  try {
    const next = commandClient(host.bootstrap);
    const status = ok(await next({ kind: "cli.status" })).codex;
    assert.equal(status.accounts["codex:other"]!.credentialsPresent, true);
    assert.equal(status.accounts["codex:other"]!.state, "unknown");
    assert.equal(status.accounts["codex:other"]!.loggedIn, false);
    const { runtimeView } = ok(await next({ kind: "cli.probe", channel: "codex", accountId: "other" }));
    assert.equal(runtimeView.accounts[1]!.configured, true);
    assert.equal(runtimeView.channels[0]!.models.length, 2);
  } finally { await host.close(); }
});

test("主管理进程关闭同样撤去登录，收回尝试目录与写锁；没有真实终端兜底", async t => {
  const { call, close, f, mirrors } = await samples(t);
  let place = "";
  try {
    await installed(call, "opencode");
    const { profile, target } = await add(call, "opencode");
    place = profilePath(f.root, "opencode", profile.profileRef);
    mkdirSync(place, { recursive: true, mode: 0o700 });
    writeFileSync(join(place, "stall"), "");
    ok(await call({ kind: "cli.login.start", ...target }));
    await until(() => existsSync(join(place, "pid")));
  } finally { await close(); }
  assert.deepEqual(pending(place), []);
  const child = Number(readFileSync(join(place, "pid"), "utf8"));
  assert(child > 1 && Number.isInteger(child));
  await until(() => { try { process.kill(child, 0); return false; } catch { return true; } });
  const host = await startHost(f, {}, undefined, { mirrors });
  try {
    const client = commandClient(host.bootstrap);
    const status = ok(await client({ kind: "cli.status" }));
    assert.equal(status.opencode.operation, null);
    assert.equal(status.opencode.accounts["opencode:one"]!.state, "unknown");
  } finally { await host.close(); }
});

test("登录与探测均走该账号的强制出口包装；配置及账号文件指向外部时既不执行也不误删", async t => {
  const proxy = await server(t, () => { assert.fail("no provider traffic in a metadata-only fixture"); });
  const { call, close, f } = await samples(t);
  try {
    await installed(call, "codex");
    ok(await call({ kind: "proxy.put", proxy: { id: "fixed", url: proxy.url }, expectedRevision: 0 }));
    const { profile, target } = await add(call, "codex", "bound", "fixed");
    const dir = profilePath(f.root, "codex", profile.profileRef);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "proxy"), "");
    ok(await call({ kind: "cli.login.start", ...target }));
    const result = await finished(call, "codex");
    if (process.platform === "darwin") {
      assert.equal(result.codex.error, null, JSON.stringify(result.codex));
      const log = readFileSync(join(dir, "observed"), "utf8");
      assert.equal(log.split("private-relay").length - 1, 2);
      assert(!JSON.stringify(result).includes(proxy.url));
    } else {
      assert.equal(result.codex.error, "denied"); // No OS isolation: preserve the launcher's explicit refusal.
      assert(!existsSync(join(dir, "observed")));
    }
    const targetPath = join(f.testBase, "other-profile");
    writeFileSync(targetPath, "other-owner", { mode: 0o600 });
    const path = join(dir, "vendor", "auth.json");
    if (existsSync(path)) unlinkSync(path);
    symlinkSync(targetPath, path);
    const before = existsSync(join(dir, "observed")) ? statSync(join(dir, "observed")).size : 0;
    assert.equal(ok(await call({ kind: "cli.status" })).codex.accounts["codex:bound"]!.error, "integrity_error");
    assert.equal((await call({ kind: "cli.probe", ...target })).ok, false);
    assert.equal((await call({ kind: "cli.logout", ...target })).ok, false);
    assert.equal(readFileSync(targetPath, "utf8"), "other-owner");
    if (before) assert.equal(statSync(join(dir, "observed")).size, before);
  } finally { await close(); }
});

test("目录解析保留真实变体与无基础模型家族；冲突不猜测，旧式 ACP 目录也可用", () => {
  assert.throws(() => googleModels("example-high\tHigh\nexample_high\tHigh"), /ambiguous_variant/);
  assert.deepEqual(googleModels("abc\tABC\nabc-low\tLow\nabc-max\tMax")[0]!.family,
    { base: "abc", variants: { low: "abc-low", max: "abc-max" } });
  assert.deepEqual(openCodeModels({ models: { currentModelId: "a", availableModels: [
    { modelId: "a" }, { modelId: "a" }, { modelId: "../b" },
  ] } }).map(row => row.id), ["a"]);
});

test("受管登录不采信嵌套、重复或多行文本里的存储选项，启动前拒绝且保留原配置", async t => {
  const { f, call, close } = await samples(t);
  try {
    await installed(call, "codex");
    const { target, profile } = await add(call, "codex");
    const place = profilePath(f.root, "codex", profile.profileRef);
    const config = join(place, "vendor", "config.toml");
    mkdirSync(join(place, "vendor"), { recursive: true, mode: 0o700 });
    const local = 'cli_auth_credentials_store = "file"';
    for (const text of ['[profiles.another]\n' + local, 'description = """\n' + local + '\n"""',
      "description = '''\n" + local + "\n'''", 'model = "gpt-5"\n[profiles.work]\n' + local,
      local + '\ncli_auth_credentials_store = "auto"', local + "\n" + local,
      local + '\n[profiles.work]\n"cli_auth_credentials_store" = "file"',
      local + "\n[[profile]]\n'cli_auth_credentials_store' = 'keyring'",
      local + '\n[profile]\n"cli_auth_\\u0063redentials_store" = "keyring"',
      local + '\nprofile.' + local, local + '\nprofile = { ' + local + ' }',
      "note = '''\n" + local + "\n'''\n[profiles.work]\n" + local,
      'note = """\n' + local + '\n"""\ncli_auth_credentials_store = "keyring"',
      'model = "gpt-5"\ncli_auth_credentials_store = "file" # ok\n[other]\n' + local,
      local + '\ndescription = """unterminated', 'samples = [\n' + local + '\n]',
      'cli_auth_credentials_store = "auto"\n# ' + local]) {
      writeFileSync(config, text, { mode: 0o600 });
      const response = await call({ kind: "cli.probe", ...target });
      assert.deepEqual(response, { ok: false, code: "integrity_error" });
      assert.equal(readFileSync(config, "utf8"), text);
      assert(!existsSync(join(place, "observed")));
      assert.deepEqual(pending(place), []);
    }
    for (const text of ['model = "gpt-5"\n' + local + '\n[profiles.work]\n',
      'model = "x # [not a section]" # """\r\n' + local + ' # codex\r\n[profiles.work]\r\n',
      'items = [\n  "[section]", # example\n]\n' + local + '\n[profiles.work]\n',
      'text = "literal \\"# [header]\\"" # [not a header]\n' + local + "\n",
      'description = """\n\\"""\n[profile]\n' + local + '\n"""\n' + local + '\n',
      'description = """\n[profile]\n' + local + '\n"""\n' + local + '\n',
      "description = '''\n[profile]\n" + local + "\n'''\n" + local + "\n"]) {
      writeFileSync(config, text);
      ok(await call({ kind: "cli.probe", ...target }));
      assert.equal(readFileSync(config, "utf8"), text);
      assert.deepEqual(pending(place), []);
    }
    writeFileSync(config, 'model = "gpt-5"\n' + local + "\n[profiles.work]\n");
    ok(await call({ kind: "cli.login.start", ...target }));
    assert.equal((await finished(call, "codex")).codex.accounts["codex:one"]!.loggedIn, true);
  } finally { await close(); }
});

test("Windows 终端启动参数仅作数据传递：固定系统程序、不读用户配置、不拼接路径到脚本文本", () => {
  const root = "C:\\Windows", home = "C:\\Owned & Work\\home", dir = home + "\\.auth-test";
  const node = "C:\\Program Files\\App\\node.exe";
  const args = ["C:\\App 'user'\\auth.ts", "--terminal-auth", dir, "a".repeat(64)];
  const plan = windowsAuthLauncher(root, home, dir, node, args);
  assert.equal(plan.file, root + "\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert(plan.flags.includes("-NoProfile") && plan.flags.includes("-NonInteractive"));
  assert.equal(plan.env.USERPROFILE, home);
  assert.equal(plan.env.PATH, root + "\\System32");
  assert(Object.values(plan.env).includes(args.map(a => '"' + a + '"').join(" ")));
  assert(![...args, home, node].some(s => plan.flags.join(" ").includes(s)));
  assert.throws(() => windowsAuthLauncher(root, home, dir, node, ['bad"arg']));
});

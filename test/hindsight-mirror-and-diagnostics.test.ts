import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, rmSync, symlinkSync, readFileSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { test, type TestContext } from "node:test";
import { PRODUCT_MANIFEST as product, type HindsightConfig } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { resourceRequest } from "@pios/runtime";
import { startHost } from "../apps/desktop/host.ts";
import { hindsightHttp, indices, sources } from "../packages/platform/src/hindsight-http.ts";
import pins from "../packages/platform/src/hindsight-releases.json" with { type: "json" };
import { startupPolicy } from "../packages/platform/src/hindsight-daemon.ts";
import { hindsightInstaller, renameWithRetry, uvInstallPlan, type HindsightFixture } from "../packages/platform/src/hindsight-install.ts";
import { describeUvFailure, HindsightCommandError, privateEnv, runUv, windowsUvEnv, windowsUvPath } from "../packages/platform/src/hindsight-process.ts";
import { hindsightStore, windowsSystemRoot } from "../packages/platform/src/hindsight-store.ts";
import { acquireWriter } from "../packages/platform/src/writer.ts";
import { archive, quote } from "./runtime-cli-fixtures.ts";
import { ok, server } from "./runtime-support.ts";
import { fixture, repo } from "./support.ts";
import { hash } from "./tools-driver-support.ts";
import { poll } from "./tools-support.ts";

const config: HindsightConfig = { mode: "local", mirror: "china", enabled: false, proxyId: null,
  embeddingModel: "intfloat/multilingual-e5-small", reranker: "off", llmModel: null, remoteUrl: null, hasRemoteKey: false };
const signal = new AbortController().signal;

test("uv 索引固定顺序，阿里云仅作为 wheel 兜底；跨域下载严格检查宿主", async () => {
  const ali = "https://mirrors.aliyun.com/pypi/simple";
  assert.deepEqual(indices, ["https://pypi.org/simple", "https://mirror.sjtu.edu.cn/pypi/web/simple",
    "https://mirrors.lzu.edu.cn/pypi/web/simple"]);
  assert.deepEqual(sources("auto"), [...indices, ali]);
  assert.deepEqual(sources("china"), [indices[1], indices[2], ali]);
  assert.deepEqual(sources("official"), [indices[0]]);
  const seen: string[] = [];
  const http = hindsightHttp(async url => { seen.push(url.hostname); throw Error("provider_rejected"); }, null);
  const download = (host: string) => http.download(signal)(`https://${host}/uv.whl`, async () => assert.fail());
  const allowed = ["mirror.sjtu.edu.cn", "ftp.sjtu.edu.cn", "mirrors.lzu.edu.cn", "mirrors.aliyun.com"];
  for (const host of allowed) await assert.rejects(download(host), /provider_rejected/);
  for (const host of ["pypi.tuna.tsinghua.edu.cn", "mirror.sjtu.edu.cn.invalid", "example.invalid"])
    await assert.rejects(download(host), /denied/);
  assert.deepEqual(seen, allowed);
});

test("各次同步仅激活单一源；Windows 只读系统白名单与隔离 home", () => {
  const dir = (...parts: string[]) => win32.join("E:\\isolated", ...parts);
  const store = { directory: dir } as ReturnType<typeof hindsightStore>;
  const official = privateEnv(store, config, null, false);
  assert.equal(official.UV_DEFAULT_INDEX, indices[0]);
  assert(!Object.hasOwn(official, "UV_INDEX"));
  for (const source of indices.slice(1)) {
    const env = privateEnv(store, config, null, true, source);
    assert.equal(env.UV_INDEX, source); assert.equal(env.UV_DEFAULT_INDEX, source);
    assert.equal(env.UV_PYTHON_INSTALL_MIRROR, "https://registry.npmmirror.com/-/binary/python-build-standalone");
    assert.equal(env.HTTPS_PROXY, undefined);
    if (process.platform === "win32") assert.equal(env.HOMEPATH, "\\isolated\\home");
  }
  const env = windowsUvEnv(dir("home"), dir, { SystemRoot: "D:\\Windows", USERPROFILE: "host", HOMEPATH: "host",
    HOMEDRIVE: "C:", HTTP_PROXY: "ignored", HTTPS_PROXY: "ignored", OPENAI_API_KEY: "ignored", APPDATA: "host",
    LOCALAPPDATA: "host", ProgramFiles: "D:\\Program Files", NUMBER_OF_PROCESSORS: "8" });
  assert.deepEqual(env, { SystemRoot: "D:\\Windows", WINDIR: "D:\\Windows", SystemDrive: "D:", OS: "Windows_NT",
    COMSPEC: "D:\\Windows\\System32\\cmd.exe", PATHEXT: ".COM;.EXE;.BAT;.CMD", HOMEDRIVE: "E:", HOMEPATH: "\\isolated\\home",
    APPDATA: dir("home", "roaming"), LOCALAPPDATA: dir("home", "local"), ProgramFiles: "D:\\Program Files", NUMBER_OF_PROCESSORS: "8" });
  for (const unsafe of ["relative", "C:\\Win;D:\\bin", "C:\\..\\tmp", "D:/win", "D:\\x|y", ""]) assert.equal(windowsSystemRoot(unsafe), "C:\\Windows");
});

test("Windows DPAPI 使用受限系统环境和纯 .NET 加载安全程序集", () => {
  const text = readFileSync(join(repo, "packages/platform/src/hindsight-store.ts"), "utf8");
  const script = /const script = ([\s\S]*?);\s*return run\(ps/.exec(text)?.[1];
  assert(script);
  assert.match(script, /\[Reflection.Assembly\]::LoadWithPartialName\('System.Security'\)/);
  assert.doesNotMatch(script, /\||\b[a-z]+-[a-z]+\b/i);
  assert.match(text, /windowsSystemEnv\(sysRoot, \{ PIOS_DPAPI_PAYLOAD: data \}\)/);
});

test("uv 诊断只返回固定中文与退出码，不拼接路径、密钥和服务响应", () => {
  const cases = [["403 Forbidden", "镜像源拒绝访问（403）"], ["非常用软件", "镜像源拒绝访问"],
    ["exclude-newer", "索引元数据不完整"], ["No solution found", "索引元数据不完整"], ["unsatisfiable", "索引元数据不完整"],
    ["TLS handshake", "证书校验失败"], ["unknown issuer", "证书校验失败"], ["no space left", "磁盘空间不足"],
    ["0x70", "磁盘空间不足"], ["sharing violation", "占用"], ["Access is denied", "占用"], ["EBUSY", "占用"],
    ["failed to fetch", "网络连接异常"], ["connection reset", "网络连接异常"], ["unexpected EOF", "网络连接异常"],
    ["unrecognized", "退出码 7"]] as const;
  for (const [raw, match] of cases) {
    const detail = describeUvFailure("sync", 7, `${raw} /isolated-fixture/hidden https://fake:private@example.invalid/?token=hidden`);
    assert(detail.startsWith("安装隔离 Python 环境失败") && detail.includes(match), detail);
    assert.doesNotMatch(detail, /hidden|example|private|isolated|token/);
  }
  assert.match(describeUvFailure("models", null, "", { timeout: true }), /下载本地语义模型超时/);
  assert.match(describeUvFailure("daemon", null, "", { timeout: true }), /语义引擎响应超时/);
  assert.match(describeUvFailure("daemon", null, ""), /本地语义服务执行失败，请稍后重试/);
});

test("真实子进程 stderr 只保留末尾 8192 字节，容错 CP936；超时、取消及代理错误区分", async t => {
  const writer = acquireWriter(fixture(t));
  try {
    const store = hindsightStore(writer);
    const node = join(store.directory(), process.platform === "win32" ? "node.exe" : "node");
    if (process.platform === "win32") copyFileSync(process.execPath, node);
    else writeFileSync(node, `#!/bin/sh\nexec ${quote(process.execPath)} "$@"\n`, { mode: 0o700 });
    const run = (script: string, timeout = 15000, proxy = "", parent = signal) => runUv(store, node,
      { PATH: "", ...(process.platform === "win32" ? windowsUvEnv(store.directory(), store.directory) : {}), HTTPS_PROXY: proxy },
      ["-e", script], parent, timeout, undefined, "sync");
    await assert.rejects(run(`process.stderr.write('403 '+'x'.repeat(9000));process.stderr.write(Buffer.from([0xd6,0xd0,0xff]));
      process.stderr.write('ENOSPC hidden');process.exitCode=4`), e => e instanceof HindsightCommandError &&
      e.message === "unavailable" && e.userDetail === "安装隔离 Python 环境失败：磁盘空间不足，请清理磁盘后重试");
    await assert.rejects(run("setInterval(()=>{},500)", 500), e => e instanceof HindsightCommandError &&
      e.message === "request_timeout" && e.userDetail.includes("安装隔离 Python 环境超时"));
    await assert.rejects(run("", 15000, "http://proxy.invalid:80"), e => e instanceof HindsightCommandError &&
      e.message === "proxy_unavailable" && e.userDetail.includes("不设代理"));
    await assert.rejects(run("", 15000, "", AbortSignal.abort(Error("cancelled"))), /cancelled/);
  } finally { writer.close(); }
});

// The archive fixture wraps Node with /bin/sh; Windows uses the native node.exe test above instead.
async function distribution(t: TestContext) {
  const f = fixture(t), script = join(f.testBase, "mirror.mjs");
  writeFileSync(script, `import { existsSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
    import { join } from 'node:path';
    const e = process.env;
    if (process.argv[2] === 'sync') {
      if (existsSync('uv.lock') || e.UV_INDEX !== e.UV_DEFAULT_INDEX) process.exit(8);
      appendFileSync('trace', e.UV_INDEX + '\\n');
      writeFileSync('uv.lock', e.UV_INDEX, { mode: 0o600 });
      if (e.UV_INDEX.includes('sjtu') || existsSync('fail')) {
        console.error('403 Forbidden hidden-response'); process.exitCode = 1;
      } else {
        writeFileSync(join(e.UV_CACHE_DIR, 'wheel'), Buffer.alloc(65536));
        mkdirSync('.venv/bin', {recursive:true, mode:0o700});
        writeFileSync('.venv/bin/hindsight-embed', 'ok');
      }
    } else {
      mkdirSync(join(e.PIOS_ONNX,'onnx'), {recursive:true, mode:0o700});
      writeFileSync(join(e.PIOS_ONNX,'onnx','model.onnx'), 'model');
    }`);
  const entry = "fixture/uv";
  const tar = archive({ name: entry, content: `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n` });
  const { url } = await server(t, (_, res) => { res.end(tar); });
  const injected: HindsightFixture = { origin: url, release: { url: url + "/git", entry, sha256: hash(tar), wheel: "uv.whl", wheelSha256: hash(tar) } };
  return { f, injected };
}

test("国内源 SJTU 失败留下锁，LZU 同步前清旧锁，uv-cache 增量计入环境进度", { skip: process.platform === "win32" }, async t => {
  const { f, injected } = await distribution(t);
  const writer = acquireWriter(f);
  try {
    const store = hindsightStore(writer), installer = hindsightInstaller(store, injected);
    const project = store.directory("project");
    writeFileSync(join(project, "uv.lock"), "old-official", { mode: 0o600 });
    const progress: number[] = [];
    await installer.install(config, hindsightHttp(resourceRequest, null, injected.origin), null, signal, (detail, p) => {
      if (detail.includes("Python")) progress.push(p.downloadedBytes);
    });
    assert(installer.ready(config).installed);
    assert.deepEqual(readFileSync(join(project, "trace"), "utf8").trim().split("\n"), indices.slice(1));
    assert.equal(readFileSync(join(project, "uv.lock"), "utf8"), indices[2]);
    assert(Math.max(...progress) >= 65536);
  } finally { writer.close(); }
});

test("宿主安装失败后 lastError 保持 unavailable，lastErrorDetail 展示脱敏中文原因", { skip: process.platform === "win32" }, async t => {
  const { f, injected } = await distribution(t);
  const host = await startHost(f, {}, undefined, undefined, undefined, injected);
  try {
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "memory.hindsight.configure", patch: { mirror: "china", reranker: "off" } }));
    const project = join(f.root, "hindsight", "project");
    mkdirSync(project, { recursive: true, mode: 0o700 });
    writeFileSync(join(project, "fail"), "1");
    ok(await call({ kind: "memory.hindsight.install" }));
    const status = await poll(async () => {
      const view = ok(await call({ kind: "memory.hindsight.status" }));
      return !view.operation ? view : undefined;
    });
    assert.equal(status.lastError, "unavailable");
    assert.equal(status.state, "error");
    assert.equal(status.lastErrorDetail, describeUvFailure("sync", 1, "Forbidden"));
    assert(!JSON.stringify(status).includes("hidden-response"));
  } finally { await host.close(); }
});

test("交大 302 → FTP 301 → 云存储，每跳及阿里云均携带产品标识，索引和文件分设超时", async t => {
  const seen: string[] = [], agents: unknown[] = [];
  const { url } = await server(t, (_, res, req) => {
    agents.push(req.headers["user-agent"]);
    if (req.url === "/uv/") res.end('<a href="https://mirror.sjtu.edu.cn/uv.whl#sha256=abc">wheel</a>');
    else if (req.url === "/mirror.sjtu.edu.cn") res.writeHead(302, { location: "https://ftp.sjtu.edu.cn/uv.whl" }).end();
    else if (req.url === "/ftp.sjtu.edu.cn") res.writeHead(301, { location: "https://s3.jcloud.sjtu.edu.cn/uv.whl" }).end();
    else res.end("bytes");
  });
  const http = hindsightHttp((target, proxy, headers, body, active, method) => {
    seen.push(target.hostname);
    const path = target.pathname.endsWith("/uv/") ? "/uv/" : "/" + target.hostname;
    return resourceRequest(new URL(path, url), proxy, headers, body, active, method);
  }, null);
  const timeout = t.mock.method(AbortSignal, "timeout");
  const wheel = await http.wheel(indices[1], "uv.whl", signal);
  for (const link of [wheel, "https://mirrors.aliyun.com/uv.whl"]) {
    let data = "";
    await http.download(signal)(link, async stream => { for await (const part of stream) data += String(part); });
    assert.equal(data, "bytes");
  }
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]), [30_000, 180_000, 180_000]);
  assert.deepEqual(seen, ["mirror.sjtu.edu.cn", "mirror.sjtu.edu.cn", "ftp.sjtu.edu.cn", "s3.jcloud.sjtu.edu.cn", "mirrors.aliyun.com"]);
  assert.deepEqual(agents, seen.map(() => `${product.productId}/${product.buildId}`));
  for (const bad of ["http://s3.jcloud.sjtu.edu.cn", "https://s3.jcloud.sjtu.edu.cn:9443", "https://user@s3.jcloud.sjtu.edu.cn",
    "https://s3.jcloud.sjtu.edu.cn.invalid"]) await assert.rejects(http.download(signal)(bad, async () => {}), /denied/);
});

test("只有国内模式优先 wheel；夹具始终先直连", () => {
  const direct = { kind: "direct" };
  for (const mirror of ["china", "auto", "official"] as const) {
    const wheels = sources(mirror).map(index => ({ kind: "wheel", index }));
    assert.deepEqual(uvInstallPlan(mirror), mirror === "china" ? [...wheels, direct] : [direct, ...wheels]);
    assert.deepEqual(uvInstallPlan(mirror, "http://127.0.0.1"), [direct, { kind: "wheel", index: "http://127.0.0.1/simple" }]);
  }
});

test("单源 denied 回退并保留最后错误；取消、代理、离线和完整性失败均不换源", async t => {
  const { f, injected } = await distribution(t);
  const writer = acquireWriter(f);
  try {
    const installer = hindsightInstaller(hindsightStore(writer), injected);
    for (const first of ["denied", "transport_failed", "request_timeout", "provider_rejected", "integrity_mismatch",
      "unsafe_archive", "network_disabled", "proxy_unavailable", "cancelled"]) {
      const ctrl = new AbortController();
      let fallbacks = 0;
      const http = hindsightHttp(resourceRequest, null, injected.origin);
      http.download = () => async () => {
        if (first === "cancelled") ctrl.abort(Error(first));
        throw Error(first);
      };
      http.wheel = async () => { fallbacks++; throw Error("provider_rejected"); };
      const fallback = ["denied", "transport_failed", "request_timeout", "provider_rejected"].includes(first);
      await assert.rejects(installer.install(config, http, null, ctrl.signal, () => {}), error => fallback ?
        error instanceof HindsightCommandError && error.message === "provider_rejected" && error.userDetail.includes("下载 uv") &&
          !error.userDetail.includes(injected.origin) : error instanceof Error && error.message === first);
      assert.equal(fallbacks, Number(fallback));
    }
  } finally { writer.close(); }
});

test("无指针的孤立 uv 仅允许替换普通私有文件，目录及符号链接拒绝", { skip: process.platform === "win32" }, async t => {
  const { f, injected } = await distribution(t);
  const writer = acquireWriter(f);
  try {
    const store = hindsightStore(writer), installer = hindsightInstaller(store, injected);
    const uv = join(store.directory("uv", pins.version), "uv");
    const install = () => installer.install(config, hindsightHttp(resourceRequest, null, injected.origin), null, signal, () => {});
    mkdirSync(uv, { mode: 0o700 });
    await assert.rejects(install(), /integrity_error/);
    rmSync(uv, { recursive: true });
    const target = join(store.root, "sentinel");
    writeFileSync(target, "unchanged", { mode: 0o600 });
    symlinkSync(target, uv);
    await assert.rejects(install());
    assert.equal(readFileSync(target, "utf8"), "unchanged");
    rmSync(uv);
    writeFileSync(uv, "old", { mode: 0o700 });
    await install();
    assert.equal(installer.binary(), uv);
    assert.notEqual(readFileSync(uv, "utf8"), "old");
    assert(installer.ready(config).installed);
  } finally { writer.close(); }
});

test("Windows 瞬态文件锁退避、上限、取消与非 Windows 快速失败", async () => {
  const lock = (code: string) => Object.assign(Error("hidden"), { code });
  let tries = 0;
  await renameWithRetry("a", "b", signal, { platform: "win32", rename() {
    const code = ["EBUSY", "EPERM", "EACCES"][tries++];
    if (code) throw lock(code);
  } });
  assert.equal(tries, 4);
  for (const platform of ["win32", "linux"] as const) {
    tries = 0;
    await assert.rejects(renameWithRetry("a", "b", signal, { platform, rename() { tries++; throw lock("EPERM"); } }),
      e => e instanceof HindsightCommandError && e.message === "unavailable" && e.userDetail.includes("占用") && !e.userDetail.includes("hidden"));
    assert.equal(tries, platform === "win32" ? 9 : 1);
  }
  const ctrl = new AbortController();
  const pending = renameWithRetry("a", "b", ctrl.signal, { platform: "win32", rename() { throw lock("EBUSY"); } });
  ctrl.abort(Error("cancelled"));
  await assert.rejects(pending, /cancelled/);
});

test("Windows 仅系统路径与 pg0 冷启动预算；429 和模型下载异常不回显响应", () => {
  assert.equal(windowsUvPath("D:\\Windows"), String.raw`D:\Windows\System32;D:\Windows;D:\Windows\System32\Wbem;D:\Windows\System32\WindowsPowerShell\v1.0`);
  assert.deepEqual(startupPolicy("win32"), { totalMs: 210000, controlMs: 180000, env: { HINDSIGHT_EMBED_DAEMON_STARTUP_TIMEOUT: "180" } });
  for (const os of ["linux", "darwin"] as const) assert.deepEqual(startupPolicy(os), { totalMs: 120000, controlMs: 90000, env: {} });
  for (const msg of ["429", "Too Many Requests"]) assert.match(describeUvFailure("models", 1, msg), /429/);
  for (const msg of ["ConnectTimeout", "ConnectionError", "RemoteProtocolError", "ReadError", "LocalEntryNotFoundError",
    "MaxRetryError", "RemoteDisconnected", "ChunkedEncodingError", "EOF occurred in violation of protocol"]) {
    const detail = describeUvFailure("models", 1, `huggingface_hub.errors.${msg}: hidden`);
    assert.match(detail, /网络连接异常/); assert(!detail.includes("hidden"));
  }
});

test("uv 压缩包损坏：摘要匹配但 ZIP 无效，明确标注解压阶段", async t => {
  const { f, injected } = await distribution(t);
  const writer = acquireWriter(f);
  try {
    const release = { ...injected.release, url: injected.origin + "/invalid.zip" };
    const installer = hindsightInstaller(hindsightStore(writer), { ...injected, release });
    await assert.rejects(installer.install(config, hindsightHttp(resourceRequest, null, injected.origin), null, signal, () => {}),
      e => e instanceof HindsightCommandError && e.message === "unsafe_archive" && e.userDetail.includes("解压 uv"));
    assert.equal(installer.binary(), null);
  } finally { writer.close(); }
});

test("重排器缺包与安装后检查失败分别保留错误码，失败模型不激活", { skip: process.platform === "win32" }, async t => {
  const { f, injected } = await distribution(t);
  const writer = acquireWriter(f);
  try {
    const installer = hindsightInstaller(hindsightStore(writer), injected);
    const http = hindsightHttp(resourceRequest, null, injected.origin);
    await assert.rejects(installer.install({ ...config, reranker: "ms-marco-MiniLM-L-12-v2" }, http, null, signal, () => {}),
      e => e instanceof HindsightCommandError && e.message === "unsafe_archive" && e.userDetail.includes("解压本地重排器"));
    await assert.rejects(installer.install(config, http, null, signal, detail => {
      if (detail.includes("向量模型")) rmSync(join(installer.project, ".pios-installed"), { force: true });
    }), e => e instanceof HindsightCommandError && e.message === "not_installed" && e.userDetail.includes("安装后检查失败"));
    assert.equal(installer.ready(config).embeddingReady, false);
  } finally { writer.close(); }
});

import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { test, type TestContext } from "node:test";
import type { HindsightConfig } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { resourceRequest } from "@pios/runtime";
import { startHost } from "../apps/desktop/host.ts";
import { hindsightHttp, indices, sources } from "../packages/platform/src/hindsight-http.ts";
import { hindsightInstaller, type HindsightFixture } from "../packages/platform/src/hindsight-install.ts";
import { describeUvFailure, HindsightCommandError, privateEnv, runUv, windowsUvEnv } from "../packages/platform/src/hindsight-process.ts";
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

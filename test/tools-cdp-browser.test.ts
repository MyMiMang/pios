import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { commandClient } from "@pios/platform";
import { createCdpBrowserEngine, type BrowserEngine, type BrowserPort } from "@pios/tools";
import { startHost } from "../apps/desktop/host.ts";
import { captureExpression, unpackFrame } from "../packages/tools/src/cdp-dom.ts";
import { trustedChromiumMode } from "../packages/platform/src/chromium.ts";
import { fixture, repo } from "./support.ts";
import { array, obj, ok } from "./runtime-support.ts";
import { lab, poll } from "./tools-support.ts";

const url = "http://127.0.0.1:32209";
const common = { offline: true, fixedProxy: null };
function engine(testBase: string, mode = "peer") {
  const script = join(testBase, mode + ".mjs");
  writeFileSync(script, readFileSync(join(repo, "test/fixtures/cdp-peer.mjs")), { mode: 0o600 });
  return createCdpBrowserEngine({ testBase, script });
}
function records(dataDir: string) {
  return readFileSync(join(dataDir, "fixture.jsonl"), "utf8").trim().split("\n").map(row => obj(JSON.parse(row)));
}
function peer(t: TestContext, mode = "peer", fixedProxy: string | null = null) {
  let port: BrowserPort | undefined;
  t.after(async () => { await port?.close(); });
  const f = fixture(t);
  const dataDir = join(f.testBase, "browser");
  mkdirSync(dataDir, { mode: 0o700 });
  const abort = new AbortController();
  port = engine(f.testBase, mode).launch({ dataDir, fixedProxy, signal: abort.signal, offline: true });
  const open = (path: string) => port!.perform({ kind: "open", url: url + path }, null, abort.signal);
  return { port, dataDir, abort, signal: abort.signal, open, rows: () => records(dataDir) };
}
function gone(pid: unknown) {
  assert(typeof pid === "number" && pid > 1);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
}

test("系统浏览器权限：macOS 接受本人或 root 的 0775，Linux 拒绝组写，两者均拒绝全员可写和其他所有者", () => {
  const self = 501;
  for (const owner of [0, self]) {
    assert(trustedChromiumMode("darwin", 0o775, owner, self));
    assert(!trustedChromiumMode("linux", 0o775, owner, self));
    for (const platform of ["darwin", "linux"] as const) {
      assert(trustedChromiumMode(platform, 0o755, owner, self));
      assert(!trustedChromiumMode(platform, 0o777, owner, self));
      assert(!trustedChromiumMode(platform, 0o757, owner, self));
    }
  }
  for (const platform of ["darwin", "linux"] as const) {
    assert(!trustedChromiumMode(platform, 0o755, 502, self));
    assert(!trustedChromiumMode(platform, 0o755, self, undefined));
    assert(trustedChromiumMode(platform, 0o755, 0, undefined));
  }
});

test("CDP 回环真实握手与 DOM：进程参数、回环代理、重定向、稳定引用、版本互斥、输入和点击都只执行一次", async t => {
  const { port, open, signal, rows, dataDir } = peer(t, "peer", "http://127.0.0.1:32210");
  await assert.rejects(port.perform({ kind: "open", url: "https://example.invalid" }, null, signal), /offline_only/);
  assert.deepEqual(readdirSync(dataDir), []);
  const first = await open("/plain");
  const info = rows()[0]!;
  assert.equal(info.home, dataDir);
  assert.equal(info.tmp, dataDir);
  assert.equal(info.leaked, false);
  const args = array(info.argv);
  for (const flag of ["--user-data-dir=" + dataDir, "--no-first-run", "--no-default-browser-check", "--disable-sync",
    "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--password-store=basic",
    "--use-mock-keychain", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--window-size=1280,820",
    "--headless=new", "--proxy-server=http://127.0.0.1:32210", "--proxy-bypass-list=<-loopback>"]) assert(args.includes(flag), flag);
  assert(!args.includes("--no-sandbox") && !args.includes("--no-proxy-server"));
  assert(rows().some(e => e.kind === "Fetch.continueRequest" && e.requestId === "local"));
  assert(rows().some(e => e.kind === "Fetch.failRequest" && e.requestId === "redirect"));
  assert.deepEqual(first.elements.map(e => e.label), ["确认", "正文", ""]);
  const latest = await port.perform({ kind: "snapshot" }, first.revision, signal);
  assert.notEqual(first.revision, latest.revision);
  assert.equal(latest.screenshotIndex, 2);
  assert.deepEqual(first.elements, latest.elements);
  const click = { kind: "click", ref: first.elements[0]!.ref } as const;
  await assert.rejects(port.perform(click, first.revision, signal), /stale_revision/);
  const op = port.perform(click, latest.revision, signal);
  await assert.rejects(port.perform(click, latest.revision, signal), /browser_busy/);
  const changed = await op;
  assert.equal(changed.title, "已点击");
  await assert.rejects(port.perform(click, latest.revision, signal), /stale_revision/);
  const text = "中文\"'); throw 'not executable'; //";
  const typed = await port.perform({ kind: "type", ref: changed.elements[1]!.ref, text }, changed.revision, signal);
  assert.equal(typed.title, "已填写");
  assert.equal(rows().filter(e => e.kind === "click").length, 1);
  assert.equal(rows().filter(e => e.kind === "world").length, 1);
  assert.deepEqual(rows().filter(r => r.kind === "field").map(r => [r.event, r.length]), [["input", text.length], ["change", text.length]]);
  const many = await open("/many");
  assert.equal(many.elements.length, 128);
  assert.equal(new Set(many.elements.map(v => v.ref)).size, 128);
  await assert.rejects(port.perform(click, many.revision, signal), /stale_element/);
  const unicode = await open("/unicode");
  assert.equal(unicode.title, "甲".repeat(511));
  assert.equal(unicode.elements[0]?.label, "乙".repeat(159));
  assert.equal(rows().filter(e => e.kind === "world").length, 3);
  await port.close();
  gone(info.pid);
});

test("离线 CDP：仅非文档子资源放行 data 和 blob；不放宽导航、文件、外网或调试端口", async t => {
  const { port, signal, open, rows } = peer(t);
  await open("/assets");
  for (const address of ["data:text/html,hello", "blob:" + url + "/asset", "file:///private.html", "chrome://settings/"]) {
    await assert.rejects(port.perform({ kind: "open", url: address }, null, signal), /invalid_browser_url/);
  }
  const log = rows();
  assert.deepEqual(log.find(r => r.kind === "Fetch.enable")?.patterns, [{ urlPattern: "*", requestStage: "Request" }]);
  assert.equal(log.filter(r => r.kind === "load").length, 1);
  const allowed = ["local", "image", "font", "media"];
  const denied = ["redirect", "data-doc", "blob-doc", "untyped", "file-image", "file-doc", "internal",
    "external", "invalid-port", "debugger"];
  for (const id of [...allowed, ...denied]) {
    const decisions = log.filter(r => r.requestId === id).map(r => [r.kind, r.errorReason]);
    assert.deepEqual(decisions, [allowed.includes(id) ? ["Fetch.continueRequest", undefined] :
      ["Fetch.failRequest", "BlockedByClient"]], id);
  }
});

test("敏感框、验证码与嵌套挑战不能点击；元素替换、冒用标记以及快照后变成密码框均拒绝", async t => {
  const { port, open, signal, rows } = peer(t);
  for (const [path, reason] of [["login", "login"], ["current", "login"], ["mfa", "mfa"], ["turnstile", "captcha"],
    ["recaptcha", "captcha"], ["hcaptcha", "captcha"], ["challenge", "challenge"]] as const) {
    const frame = await open("/" + path);
    assert.equal(frame.challenge, reason);
    if (reason === "login" || reason === "mfa") {
      const target = frame.elements.at(-1)!;
      assert(target.sensitive && !target.label);
      await assert.rejects(port.perform({ kind: "type", text: "不可发送", ref: target.ref }, frame.revision, signal), /protected_input/);
    }
    await assert.rejects(port.perform({ kind: "click", ref: frame.elements[0]!.ref }, frame.revision, signal), /protected_input/);
  }
  const changed = await open("/replace");
  await assert.rejects(port.perform({ kind: "click", ref: changed.elements[0]!.ref }, changed.revision, signal), /stale_element/);
  const sensitive = await open("/become-sensitive");
  const blocked = await port.perform({ kind: "type", ref: sensitive.elements[1]!.ref, text: "禁止" }, sensitive.revision, signal);
  assert.equal(blocked.challenge, "login");
  const focus = await open("/challenge-on-focus");
  const otp = await port.perform({ kind: "type", ref: focus.elements[1]!.ref, text: "不发送" }, focus.revision, signal);
  assert.equal(otp.challenge, "mfa");
  assert(!rows().some(r => r.kind === "field" || r.kind === "click"));
});

test("CDP DOM 检查区分公开导航与实际登录，忽略隐藏的挑战框", () => {
  const node = (tagName: string, innerText: string, attributes: Record<string, string> = {}, type = "", hidden = false) => ({
    tagName, innerText, type, hidden, dataset: {}, isConnected: true,
    getAttribute: (name: string) => attributes[name] ?? null,
    matches: (selector: string) => selector.startsWith("input,textarea") ? tagName === "INPUT" : true,
    getClientRects: () => [1], closest: () => null,
  });
  const link = node("A", "Sign in"), signIn = { ...node("BUTTON", "登录", {}, "submit") };
  const email = { ...node("INPUT", "", { autocomplete: "email" }, "email"), form: { elements: [signIn] } };
  const frame = (title: string, inputs: typeof email[] = [], path = "/docs/login") => {
    const controls = [link, signIn, ...inputs];
    const document = { title, querySelectorAll(selector: string) {
      if (selector === "iframe") return [
        node("IFRAME", "", { src: "/hcaptcha" }, "", true),
        node("IFRAME", "", { src: "/docs/captcha-guide", title: "CAPTCHA documentation" }),
      ];
      if (selector.startsWith("h1")) return [];
      if (selector.startsWith("input,textarea")) return inputs;
      return controls;
    } };
    const result: unknown = runInNewContext(captureExpression("1", 0), {
      document, location: { href: "https://example.test" + path }, getComputedStyle: () => ({ display: "block" }),
    });
    return unpackFrame(JSON.parse(JSON.stringify(result)), "1", 1).frame;
  };
  const publicPage = frame("Product documentation — sign in");
  assert.equal(publicPage.challenge, undefined);
  assert.deepEqual(Array.from(publicPage.elements, element => element.label), ["Sign in", "登录"]);
  assert.equal(frame("Account access", [], "/login").challenge, "login");
  assert.equal(frame("Account access", [], "/oauth?state=demo").challenge, "login");
  assert.equal(frame("Account access", [], "/auth/mfa").challenge, "mfa");
  assert.equal(frame("MFA — Account").challenge, "mfa");
  assert.equal(frame("Account access", [email]).challenge, "login");
  const captcha = { ...node("INPUT", "", { placeholder: "图片验证码" }, "text"), form: { elements: [] } };
  assert.equal(frame("Account access", [captcha]).challenge, "captcha");
});

test("真实工具网关接管闭环：同一独立档案切换可见窗口、未通过仍可接管、交回最新页面、停后回收", async t => {
  let browser: BrowserEngine, port: BrowserPort | undefined, dir = "";
  const h = await lab(t, { browser: { launch(options) {
    dir = options.dataDir;
    port = browser.launch(options);
    return port;
  } } });
  browser = engine(h.f.testBase);
  const a = h.open("需本人验证", ["browser.open", "browser.snapshot", "browser.type"]);
  const request = a.call("browser.open", { url: url + "/login" });
  a.decide();
  await poll(async () => h.s.browserView(a.run.id)?.state === "takeover_requested" ? true : undefined);
  assert.equal(h.s.browserView(a.run.id)?.takeoverReason, "login");
  assert.equal((await h.kit.takeover(a.target)).state, "human_control");
  const marker = join(dir, "user-location");
  writeFileSync(marker, url + "/hcaptcha");
  await assert.rejects(h.kit.release(a.target), /challenge_pending/);
  assert.equal(h.s.browserView(a.run.id)?.state, "human_control");
  assert.equal(h.s.browserView(a.run.id)?.takeoverReason, "captcha");
  await assert.rejects(a.call("browser.snapshot"), { code: "busy" }); // original browser.open is still waiting
  assert(port);
  await assert.rejects(port.perform({ kind: "snapshot" }, null, a.active.controller.signal), /human_control/);
  assert.equal(records(dir).filter(e => e.kind === "start").at(-1)?.visible, true);
  writeFileSync(marker, url + "/success?secret=hidden");
  const back = await h.kit.release(a.target);
  assert.equal(back.title, "页面标题");
  assert.equal(back.url, url + "/success");
  assert.deepEqual(await request, back);
  const log = records(dir), starts = log.filter(e => e.kind === "start");
  assert.deepEqual(starts.map(e => e.visible), [false, true, false, true, false]);
  assert.equal(log.filter(e => e.kind === "graceful").length, 4);
  assert.equal(log.filter(e => e.kind === "load").at(-1)?.href, url + "/success?secret=hidden");
  assert(starts.every(e => e.home === dir));
  for (const e of starts.slice(0, -1)) gone(e.pid);
  a.stop();
  await h.kit.finish(a.run.id);
  gone(starts.at(-1)!.pid);
  assert(!existsSync(dir));
});

test("接管时直接关窗：结束原等待，不误报完成、不重放、保留已领票动作待核实并回收档案", async t => {
  let browser: BrowserEngine, dir = "";
  const h = await lab(t, { browser: { launch(options) {
    dir = options.dataDir;
    return browser.launch(options);
  } } });
  browser = engine(h.f.testBase, "manual");
  const a = h.open("关闭窗口", ["browser.open"]);
  const request = assert.rejects(a.call("browser.open", { url: url + "/mfa" }), /browser_disconnected/);
  const card = a.decide();
  await poll(async () => h.s.browserView(a.run.id)?.state === "takeover_requested" ? true : undefined);
  assert.equal((await h.kit.takeover(a.target)).state, "human_control");
  const starts = records(dir).filter(row => row.kind === "start");
  assert.deepEqual(starts.map(row => row.visible), [false, true]);
  writeFileSync(join(dir, "close-window"), "");
  await request;
  assert.equal(h.s.browserView(a.run.id)?.state, "closed");
  assert(a.active.pending.has("browser.open:" + card.id));
  await assert.rejects(h.kit.release(a.target), /browser_closed/);
  await h.kit.finish(a.run.id);
  for (const row of starts) gone(row.pid);
  assert(!existsSync(dir));
});

test("启动隔离：不接任意路径、非回环代理、链接或使用过的配置目录，拒绝异端口调试目标", async t => {
  const f = fixture(t), driver = engine(f.testBase), signal = new AbortController().signal;
  const dataDir = join(f.testBase, "browser");
  mkdirSync(dataDir, { mode: 0o700 });
  for (const fixedProxy of ["http://proxy.invalid:8080", "http://user:pass@127.0.0.1:8080", "file:///tmp", "direct://",
    "http://127.0.0.1:32210/unwanted/..", "http:127.0.0.1:32210"]) {
    assert.throws(() => driver.launch({ dataDir, signal, fixedProxy, offline: true }), /unsafe_browser/);
  }
  const external = fixture(t);
  assert.throws(() => createCdpBrowserEngine({ testBase: external.testBase, script: join(f.testBase, "peer.mjs") }));
  symlinkSync(join(f.testBase, "peer.mjs"), join(f.testBase, "link.mjs"));
  assert.throws(() => createCdpBrowserEngine({ testBase: f.testBase, script: join(f.testBase, "link.mjs") }));
  writeFileSync(join(dataDir, "personal"), "unrelated");
  assert.throws(() => driver.launch({ dataDir, signal, ...common }), /unsafe_browser/);
  const other = peer(t, "foreign");
  await assert.rejects(other.open("/plain"), /foreign_debugger/);
  await other.port.close();
  gone(other.rows()[0]!.pid);
});

test("页面意外断开或导航中取消，真实进程组退出且没有第二次动作或遗留子进程", async t => {
  const broken = peer(t);
  await assert.rejects(broken.open("/disconnect"), /browser_unavailable/);
  await broken.port.close();
  gone(broken.rows()[0]!.pid);
  const a = peer(t, "stubborn");
  const pending = assert.rejects(a.open("/stall"));
  const childFile = join(a.dataDir, "child.pid");
  await poll(async () => existsSync(childFile) && a.rows().some(r => r.kind === "load") ? true : undefined);
  const pid = Number(readFileSync(childFile, "utf8"));
  a.abort.abort();
  await pending;
  await a.port.close();
  gone(a.rows()[0]!.pid);
  gone(pid);
  assert.equal(a.rows().filter(v => v.kind === "load").length, 1);
});

test("浏览器未安装或等确认时失效：不发无效确认、不领旧票、不启动替代程序", async t => {
  let installed = false;
  const h = await lab(t, { browser: { available: () => installed, launch() { throw Error("must not spawn"); } } });
  const a = h.open("不可用", ["browser.open"]);
  assert.equal((await a.call("browser.open", { url })).code, "unavailable");
  assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);
  installed = true;
  const pending = a.call("browser.open", { url });
  installed = false;
  const ticket = a.decide();
  assert.equal((await pending).code, "unavailable");
  assert.equal(h.s.getMissionTree(a.root.id).approvals.find(row => row.id === ticket.id)?.consumedAt, null);
  assert.equal(a.active.pending.size, 0);
  assert.equal(h.s.browserView(a.run.id), null);
});

test("签名能力只读探测：缺驱动明确报缺失；注入后不查屏、不拉进程、不更改开关", async t => {
  const f = fixture(t);
  const none = await startHost(f);
  try {
    const call = commandClient(none.bootstrap);
    const status = ok(await call({ kind: "desktop.status", check: true }));
    assert.equal(status.state, "runtime_missing");
    const caps = ok(await call({ kind: "tools.capabilities" }));
    assert.equal(caps.assistantDesktop.detail, status.detail);
    assert.deepEqual(Object.values(caps).map(v => v.reason),
      ["browser_not_found", "desktop_runtime_missing", "host_driver_not_installed"]);
    assert(Object.values(caps).every(v => !v.available && v.detail));
  } finally { await none.close(); }
  const fail = (): never => { throw Error("probe may not execute a driver"); };
  const available = await startHost(f, { browser: engine(f.testBase), desktop: { create: fail },
    host: { version: "0.76.3", inspect: fail, input: fail, screen: fail } });
  try {
    const call = commandClient(available.bootstrap);
    const policy = ok(await call({ kind: "tools.policy.get" }));
    assert.equal(policy.hostControl, false);
    const caps = ok(await call({ kind: "tools.capabilities" }));
    assert(Object.values(caps).every(v => v.available && v.reason === null && v.detail));
    assert.equal(ok(await call({ kind: "desktop.status" })).state, "runtime_missing");
    assert.equal(caps.assistantDesktop.available, true);
    assert.deepEqual(ok(await call({ kind: "tools.policy.get" })), policy);
    assert(!existsSync(join(f.root, "attempts")));
  } finally { await available.close(); }
});

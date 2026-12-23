import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { existsSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { get } from "node:http";
import { startHost as startAgain } from "../apps/desktop/host.ts";
import { commandClient } from "@pios/platform";
import { challenge, cleanBrowserText, sanitizeBrowserFrame, sanitizeBrowserUrl,
  type BrowserEngine, type BrowserFrame } from "../packages/tools/src/index.ts";
import { sanitizeBrowserFrame as sanitizeChatBrowserFrame, summarizeArgs } from "../apps/desktop/chat-tools-format.ts";
import { binding, first } from "./company-support.ts";
import { callTool, obj, ok, server } from "./runtime-support.ts";
import { artifact } from "./scenario.ts";
import { connected, lab, poll } from "./tools-support.ts";

const names = ["browser.open", "browser.snapshot", "browser.type", "browser.click"];
async function pages(t: TestContext, prompt = "") {
  const dirs: string[] = [], actions: string[] = [];
  let closed = 0, transferred = 0, released = 0;
  const remote = await server(t, (_body, res) => { res.end("local-test-only"); });
  const url = remote.url + "/docs/20261222?session=not-for-events#anchor";
  const engine: BrowserEngine = {
    launch({ dataDir, offline }) {
      assert(offline);
      dirs.push(dataDir);
      assert.equal(basename(dataDir), "browser");
      assert.match(basename(dirname(dataDir)), /^[a-f0-9]{64}$/);
      assert.equal(basename(dirname(dirname(dataDir))), "attempts");
      writeFileSync(join(dataDir, "owned-marker"), "attempt profile");
      let owner = false;
      let n = 0;
      function snapshot(): BrowserFrame {
        return { url, revision: String(++n), title: prompt || "已处理", screenshotIndex: n, elements: [
          { ref: "new", role: "button", label: "查看详情" },
          { ref: "other", role: "text", label: "private@invalid.test" },
        ] };
      }
      return {
        async perform(input, expected, signal) {
          assert(!owner);
          actions.push(input.kind);
          if (input.kind === "open") {
            assert.equal(input.url, url);
            await new Promise<void>((resolve, reject) => {
              get(input.url, { signal, agent: false }, res => {
                res.resume();
                res.once("end", resolve);
                res.once("error", reject);
              }).once("error", reject);
            });
          } else assert.equal(expected, String(n));
          return snapshot();
        },
        async handToOwner() { assert(!owner); owner = true; transferred++; },
        async returnToAgent() { assert(owner); released++; if (!prompt) owner = false; return snapshot(); },
        async close() { closed++; },
      };
    },
  };
  return { url, engine, dirs, actions, set(text: string) { prompt = text; },
    counts: () => ({ closed, transferred, released }) };
}

test("手动接管后本尝试全部网页操作封锁，交回仅新动作可执行；旧卡即使本人同意也不能抢点", async t => {
  const p = await pages(t);
  const h = await lab(t, { browser: p.engine });
  const a = h.open("A", names);
  const started = a.call("browser.open", { url: p.url });
  assert.equal(p.dirs.length, 0);
  a.decide();
  const result = await started;
  assert.equal(result.url, new URL(p.url).origin + "/docs/20261222");
  assert(!JSON.stringify(result).includes("private"));
  assert.equal(h.s.browserView(a.run.id)?.state, "agent_active");
  const click = a.call("browser.click", { ref: "new" });
  const request = first(h.s.getConsoleSnapshot().waiting);
  const transfer = h.kit.takeover(a.target);
  assert.equal(h.s.browserView(a.run.id)?.state, "takeover_requested");
  assert.equal((await transfer).state, "human_control");
  a.decide("approve", request);
  assert.equal((await click).denied, true);
  assert.equal(h.s.getMissionTree(a.root.id).approvals.find(c => c.id === request.id)?.consumedAt, null);
  for (const [name, args] of [
    ["browser.open", { url: p.url }], ["browser.click", { ref: "new" }],
    ["browser.snapshot", {}], ["browser.type", { ref: "new", text: "不应输入" }],
  ] as const) assert.equal((await a.call(name, args)).denied, true);
  assert.equal(h.s.getConsoleSnapshot().waiting.length, 0);
  assert.deepEqual(p.actions, ["open"]);
  const back = h.kit.release(a.target);
  assert.equal(h.s.browserView(a.run.id)?.state, "returning");
  const safe = await back;
  assert.equal(safe.title, "已处理");
  assert.equal(safe.elements[1]?.label, "（已隐藏）");
  assert.equal((await a.call("browser.click", { ref: "stale" })).denied, true);
  const again = a.call("browser.click", { ref: "new" });
  a.decide();
  assert.equal((await again).title, "已处理");
  assert.deepEqual(p.actions, ["open", "click"]);
  a.stop();
  assert.equal(h.s.browserView(a.run.id)?.state, "closed");
  await h.kit.finish(a.run.id);
  assert(!existsSync(p.dirs[0]!));
  assert.equal(p.counts().closed, 1);
});

test("登录、MFA、验证码与人机挑战均挂起：分尝试独立档案，停 A 只关闭 A；B 交回不回放导致挑战的动作", async t => {
  const p = await pages(t, "请登录");
  const h = await lab(t, { browser: p.engine });
  const a = h.open("A", names), b = h.open("B", names);
  const firstOpen = a.call("browser.open", { url: p.url });
  const cancelled = assert.rejects(firstOpen, /browser_closed/);
  a.decide();
  await poll(async () => h.s.browserView(a.run.id)?.state === "takeover_requested" ? true : undefined);
  assert.equal(h.s.browserView(a.run.id)?.takeoverReason, "login");
  p.set("MFA");
  const otherOpen = b.call("browser.open", { url: p.url });
  b.decide();
  await poll(async () => h.s.browserView(b.run.id)?.state === "takeover_requested" ? true : undefined);
  assert.notEqual(p.dirs[0], p.dirs[1]);
  assert.equal(h.s.browserView(b.run.id)?.takeoverReason, "mfa");
  await h.kit.takeover(a.target);
  await h.kit.takeover(b.target);
  a.stop();
  await cancelled;
  await h.kit.finish(a.run.id);
  assert.equal(h.s.browserView(a.run.id)?.state, "closed");
  assert(!existsSync(p.dirs[0]!) && existsSync(p.dirs[1]!));
  assert.throws(() => h.kit.release(a.target));
  for (const [prompt, reason] of [["CAPTCHA", "captcha"], ["验证你是人类", "challenge"]] as const) {
    p.set(prompt);
    await assert.rejects(h.kit.release(b.target), /challenge_pending/);
    const locked = h.s.browserView(b.run.id);
    assert.equal(locked?.state, "human_control");
    assert.equal(locked?.takeoverReason, reason);
  }
  p.set("");
  await h.kit.release(b.target);
  assert.equal((await otherOpen).title, "已处理");
  assert.deepEqual(p.actions, ["open", "open"]);
  assert.equal(h.s.getMission(b.root.id).controlState, "active");
  assert.deepEqual(p.counts(), { closed: 1, transferred: 2, released: 3 });
});

test("认证主台贯穿六条增量命令：策略乐观锁、现场、真人接管、交回、交付、基于原件续改并重开", async t => {
  const p = await pages(t, "CAPTCHA");
  let source = "";
  const h = await connected(t, { capabilities: names, worker(goal, model, res, replies, prompt) {
    if (goal === "续做") {
      assert.equal(obj(prompt.revision).id, source);
      assert.equal(obj(prompt.original).preview, "浏览材料-write");
      callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "revision");
    } else if (!replies.length) callTool(res, "browser.open", { url: p.url });
    else {
      assert.equal(obj(replies[0]).title, "已处理");
      assert(!JSON.stringify(replies[0]).includes("private"));
      callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "ready");
    }
    return true;
  } }, { browser: p.engine });
  const { call } = h;
  const policy = ok(await call({ kind: "tools.policy.get" }));
  assert.equal(policy.hostControl, false);
  assert.match(policy.conflictWarning, /键鼠/);
  const command = { kind: "tools.policy.set", expectedRev: policy.rev, patch: { assistantDesktop: true } } as const;
  const badAuth = commandClient({ ...h.host.bootstrap, sessionToken: "0".repeat(64) });
  await assert.rejects(badAuth(command));
  const updated = ok(await call(command));
  assert.equal(updated.rev, policy.rev + 1);
  assert.equal(updated.assistantDesktop, true);
  assert.deepEqual(await call(command), { ok: false, code: "conflict" });
  assert.deepEqual(await call({ ...command, expectedRev: updated.rev, patch: {} }), { ok: false, code: "bad_request" });
  await h.post("浏览材料");
  const approved = await h.card("浏览材料");
  await h.approve(approved);
  const list = () => call({ kind: "scene.list" }).then(ok);
  const scene = await poll(async () => (await list()).scenes.find(s => s.awaitingTakeover));
  assert.equal(scene.roleTitle, "write");
  assert.equal(scene.step, "browser.open");
  assert.equal(scene.browser?.takeoverReason, "captcha");
  assert.equal(scene.screenshotIndex, null);
  assert(!JSON.stringify(scene.browser).includes("private"));
  assert.equal((await list()).policy.rev, updated.rev);
  const where = { runId: scene.runId, missionId: scene.missionId, expectedEpoch: scene.missionEpoch };
  assert.deepEqual(await call({ kind: "browser.takeover", ...where, expectedEpoch: 9 }), { ok: false, code: "conflict" });
  assert.deepEqual(await call({ kind: "browser.release", ...where }), { ok: false, code: "conflict" });
  const handoff = ok(await call({ kind: "browser.takeover", ...where }));
  assert.equal(handoff.state, "human_control");
  assert.deepEqual(await call({ kind: "browser.takeover", ...where }), { ok: false, code: "conflict" });
  assert.equal((await list()).scenes[0]?.browser?.state, "human_control");
  p.set("");
  const returned = ok(await call({ kind: "browser.release", ...where }));
  assert.equal(returned.elements[0]?.ref, "new");
  assert.equal(returned.url, new URL(p.url).origin + "/docs/20261222");
  const firstMission = await h.done("浏览材料");
  assert.deepEqual(await call({ kind: "browser.release", ...where }), { ok: false, code: "conflict" });
  assert.deepEqual(await call({ kind: "decision.respond", response: { ...binding(approved), decision: "approve" } }),
    { ok: false, code: "conflict", reason: "approval_already_settled", detail: "这张审批卡已处理，不需要再操作。" });
  assert(!existsSync(p.dirs[0]!));
  const id = firstMission.resultArtifactId!;
  source = id;
  const exportOld = () => call({ kind: "artifact.export", id }).then(ok);
  const old = await exportOld();
  const before = ok(await call({ kind: "mission.tree", missionId: firstMission.id }));
  const request = { kind: "artifact.revise.request", id, instruction: "续做", clientId: "follow" } as const;
  const receipt = ok(await call(request));
  assert.deepEqual(receipt.attachments, [id]);
  assert.deepEqual(ok(await call(request)), receipt);
  assert.deepEqual(await call({ ...request, instruction: "改参" }), { ok: false, code: "conflict" });
  assert.deepEqual(await call({ kind: "message.submit", message: {
    clientId: request.clientId, content: request.instruction, attachments: [id],
  } }), { ok: false, code: "conflict" });
  const revision = await h.done("续做");
  assert.notEqual(revision.id, firstMission.id);
  assert.notEqual(revision.resultArtifactId, id);
  assert.deepEqual(revision.hardConstraints, firstMission.hardConstraints);
  assert.deepEqual(await exportOld(), old);
  const after = ok(await call({ kind: "mission.tree", missionId: firstMission.id }));
  assert.deepEqual(after.artifacts, before.artifacts);
  assert.deepEqual(after.root, before.root);
  assert.equal((await list()).scenes.length, 0);
  const events = ok(await call({ kind: "events.after", cursor: 0, limit: 500 }));
  const states = events.events.filter(v => v.kind.startsWith("browser.")).map(v => v.kind);
  assert.deepEqual(states, ["browser.idle", "browser.agent_active", "browser.takeover_requested",
    "browser.human_control", "browser.returning", "browser.agent_active", "browser.closed"]);
  assert.equal(events.events.filter(v => v.kind === "artifact.revision_requested").length, 1);
  assert(!JSON.stringify(events).includes("private"));
  await h.host.close();
  const next = await startAgain(h.f);
  try {
    const reopen = commandClient(next.bootstrap);
    assert.deepEqual(ok(await reopen({ kind: "tools.policy.get" })), updated);
    assert.deepEqual(ok(await reopen(request)), receipt);
    assert.deepEqual(ok(await reopen({ kind: "artifact.export", id })), old);
  } finally { await next.close(); }
});

test("公开页面导航不挂起；只有挑战提示、登录表单和受保护的输入触发接管", () => {
  const frame: BrowserFrame = { url: "https://example.test/docs/login?mfa=enabled#captcha", revision: "r1",
    title: "Account login and MFA documentation", elements: [
      { ref: "nav", role: "link", label: "Sign in" },
      { ref: "cta", role: "button", label: "登录" },
      { ref: "faq", role: "link", label: "CAPTCHA and OTP documentation" },
      { ref: "email", role: "textbox", label: "Newsletter email" },
    ] };
  assert.equal(challenge(frame), null);
  assert.equal(challenge({ ...frame, title: "登录", elements: [frame.elements[1]!] }), null);
  for (const [path, reason] of [["/login", "login"], ["/oauth", "login"], ["/oauth2/authorize", "login"],
    ["/auth/mfa?redirect=/home", "mfa"], ["/login/2fa", "mfa"]] as const) {
    assert.equal(challenge({ ...frame, url: "https://example.test" + path, title: "Account", elements: [] }), reason);
  }
  assert.equal(challenge({ ...frame, title: "MFA — Account", elements: [] }), "mfa");
  assert.equal(challenge({ ...frame, title: "登录" }), "login");
  assert.equal(challenge({ ...frame, title: "Sign in", elements: [
    { ref: "sso", role: "button", label: "Continue with local identity" },
  ] }), "login");
  for (const [role, label, reason] of [["heading", "CAPTCHA", "captcha"], ["dialog", "请登录", "login"],
    ["alert", "Checking your browser…", "challenge"], ["textbox", "one-time-code", "mfa"], ["input", "图片验证码", "captcha"],
    ["input", "newPassword", "login"], ["textbox", "APIKey", "login"]] as const) {
    assert.equal(challenge({ ...frame, elements: [{ ref: "el-1", role, label }] }), reason);
  }
});

test("员工与直聊复用网页脱敏：保留公开路径和普通数字，不传路径密钥、查询、锚点或用户信息", () => {
  const origin = "https://example.test";
  const publicUrl = origin + "/docs/20261222/how-to-use-the-public-guide";
  assert.equal(cleanBrowserText("编号 1234567890"), "编号 1234567890");
  assert.equal(cleanBrowserText(`公开资料 ${publicUrl}?query=private#hidden`), `公开资料 ${publicUrl}`);
  for (const secret of ["APIKey: synthetic", "Bearer synthetic", "恢复口令 654321", "private@invalid.test", "to\u200bken: synthetic"]) {
    assert.equal(cleanBrowserText(secret), "（已隐藏）");
  }
  const raw = origin.replace("//", "//user:pw@") + "/docs/aB1dEf2hIj3lMn4pQr5tUv6x/%2574oken/12345678?secret=x#frag";
  const clean = origin + "/docs/[redacted]/[redacted]/[redacted]";
  assert.equal(sanitizeBrowserUrl(raw), clean);
  assert.equal(sanitizeBrowserUrl("file:///private"), "");
  const frame = { url: raw, title: `报告 ${publicUrl}`, revision: "r1", elements: [
    { ref: "ok", role: "link", label: "20261222" }, { ref: "locked", role: "textbox", label: "API key", sensitive: true },
  ] };
  const expected = { url: clean, title: `报告 ${publicUrl}`, elements: [{ ref: "ok", role: "link", label: "20261222" }] };
  assert.deepEqual(sanitizeBrowserFrame(frame), expected);
  assert.deepEqual(sanitizeChatBrowserFrame(frame), expected);
  assert.equal(summarizeArgs("pi.browser.open", { url: raw }).parameters.url, clean);
});

test("浏览器不可用不会调用个人浏览器；拒绝非网页、未授权文件与离线非回环地址", async t => {
  const h = await lab(t);
  const a = h.open("无浏览器", names);
  assert.equal((await a.call("browser.open", { url: "http://127.0.0.1:32190/" })).code, "unavailable");
  const p = await pages(t);
  const withDriver = await lab(t, { browser: p.engine });
  const b = withDriver.open("拦截", names);
  for (const url of ["file:///local", "data:text/plain,test", "javascript:noop", "https://invalid.test/"]) {
    assert.equal((await b.call("browser.open", { url })).denied, true);
  }
  assert.equal(p.dirs.length, 0);
});

test("浏览器没有回应也能单停：先关闸再收档案；迟到的页面和截屏不再能写回", async t => {
  const late = Promise.withResolvers<BrowserFrame>();
  const started = Promise.withResolvers<string>();
  let closes = 0;
  const engine: BrowserEngine = {
    launch({ dataDir }) {
      return {
        async perform() { started.resolve(dataDir); return late.promise; },
        async handToOwner() { assert.fail("No handoff"); },
        async returnToAgent() { throw Error("No return"); },
        async close() { closes++; },
      };
    },
  };
  const h = await lab(t, { browser: engine });
  const a = h.open("断线", names);
  const op = a.call("browser.open", { url: "http://127.0.0.1:32001/test" });
  const card = a.decide();
  const path = await started.promise;
  const cancelled = assert.rejects(op, /driver_aborted/);
  a.stop();
  assert.equal(h.s.browserView(a.run.id)?.state, "closed");
  await h.kit.finish(a.run.id);
  await cancelled;
  assert.deepEqual([...a.active.pending], ["browser.open:" + card.id]);
  assert.equal(closes, 1);
  assert(!existsSync(path));
  const before = h.s.scenes().cursor;
  late.resolve({ title: "失效", url: "http://127.0.0.1:32001/late", revision: "7", elements: [], screenshotIndex: 7 });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(h.s.scenes().cursor, before);
  assert.equal(h.s.browserView(a.run.id)?.title, "");
  assert.equal(h.kit.screenshot(a.run.id), null);
});

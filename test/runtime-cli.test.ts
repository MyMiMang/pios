import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdirSync, readFileSync, readdirSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ChannelDefinition, ChannelKind, ModelDefinition } from "@pios/contracts";
import { createAccounts, createCatalog, solve, type RunInput } from "@pios/runtime";
import { api, configure, environment, model, obj, selection, turn, until } from "./runtime-support.ts";
import { repo } from "./support.ts";
import { server } from "./runtime-support.ts";
import { localPortsOnly } from "../packages/platform/src/runtime-files.ts";
import { AGY_MAX_CHARS } from "../packages/runtime/src/protocol.ts";

const agy = {
  ...model("family", { requiresIsolatedHome: true, nativeExecution: true, history: "unknown",
    exactThinkingLevels: ["low", "high"] }),
  family: { base: null, variants: { high: "family-wire-h", low: "family-wire-l" } },
} satisfies ModelDefinition;
const chooseAgy = selection({ model: "family", thinking: "high" });
const channel = (kind: ChannelKind): ChannelDefinition => ({ id: "loop", kind, models: [
  kind === "antigravity" ? agy : model("chat", {
    nativeExecution: kind === "codex", requiresIsolatedHome: true, history: "unknown",
    supportsFast: kind === "codex", exactThinkingLevels: kind === "codex" ? ["ultra", "persistent"] : ["high"],
  }),
] });
const cli = (t: TestContext, scenario = "normal", timeout = 4000) => environment(t, {
  signedInCli: true, program: kind => ({ file: process.execPath, args: [join(repo, "test", "fixtures", "model-cli.mjs"), kind, scenario] }),
  timeout,
});

test("按平台和能力矩阵求解：固定名称不猜档、旧完整 ID 不切兄弟、缺档或非法 Fast 不静默退回", () => {
  const c = channel("antigravity");
  const cat = createCatalog([c]);
  const legacy = selection({ model: "family-wire-l" });
  assert.equal(cat.solve(legacy).sent.thinking, "low");
  assert.equal(cat.solve(selection({ model: "family" })).sent.model, "family-wire-h");
  assert.throws(() => cat.solve({ ...legacy, thinking: "high" }), /variant_conflict/);
  assert.throws(() => cat.solve({ ...legacy, fast: true }), /unsupported_fast/);
  assert.throws(() => cat.solve({ ...chooseAgy, thinking: "max" }), /stale_thinking/);
  assert.throws(() => solve(c, chooseAgy, "other"), /model_unavailable/);
  assert.throws(() => createCatalog([c, c]), /duplicate/);
  assert.throws(() => createCatalog([{ ...c, models: [agy, { ...agy, id: "family-wire-h" }] }]), /ambiguous/);
  const fixed = model("exact-high", { requiresIsolatedHome: true, nativeExecution: true });
  const exact = createCatalog([{ ...c, models: [fixed] }]);
  assert.equal(exact.solve(selection({ model: "exact-high" })).sent.thinking, null);
  assert.throws(() => exact.solve(selection({ model: "exact-high", thinking: "high" })), /stale/);
  const ref = api("http://127.0.0.1:3000", "openai", [model("codex-ultra")]);
  assert.throws(() => createCatalog([ref]).solve(selection({ model: "codex-ultra", thinking: "ultra" })), /stale/);
  assert.throws(() => createCatalog([{ ...ref, models: [model("x", { exactThinkingLevels: ["ultra"] })] }]), /unsupported/);
  assert.throws(() => createCatalog([{ ...c, models: [model()] }]), /unsafe/);
});

test("官方多档案：真实 ACP 子进程通过鉴权 MCP，仅使用私有 HOME/XDG/TMP，切号后不同目录及会话", async t => {
  const h = cli(t);
  const r = h.runtime;
  await configure(r, channel("antigravity"));
  await assert.rejects(r.change({ kind: "account.put", expectedRevision: 2,
    account: { channel: "loop", id: "other", auth: "api_key", proxyId: null }, secret: "forbidden" }), /private_login/);
  await r.change({ kind: "account.put", expectedRevision: 2,
    account: { channel: "loop", id: "two", auth: "google_official", proxyId: null } });
  const run = async () => {
    const { session, input } = turn(h, chooseAgy, ["department.view"]);
    const got = await session.execute(input);
    const raw = obj(JSON.parse(got.text));
    const home = String(raw.home);
    assert.match(relative(h.f.root, home).replaceAll("\\", "/"), /^agy-acp\/[0-9a-f]{64}\/home$/);
    assert.equal(raw.config, join(home, ".config"));
    assert.equal(raw.cwd, session.context.workspaceRoot);
    for (const k of ["cache", "state", "tmp"]) assert(!relative(h.f.root, String(raw[k])).startsWith(".."));
    assert.equal(raw.model, "family-wire-h");
    assert.equal(raw.effort, "high");
    assert.equal(raw.bridge, true);
    assert.equal(got.receipt.route.providerReportedModel, "family-wire-h");
    assert.deepEqual(got.receipt.usage, { inputTokens: 5, outputTokens: 3 });
    return raw;
  };
  const first = await run();
  await r.change({ kind: "account.select", channel: "loop", accountId: "two", drain: "wait", expectedRevision: 3 });
  const next = await run();
  assert.notEqual(first.home, next.home);
  const profiles = r.view().accounts;
  assert.equal(profiles.length, 2);
  assert.notEqual(profiles[0]?.profileRef, profiles[1]?.profileRef);
  assert.equal(join(h.f.root, "agy-acp", profiles[1]!.profileRef, "home"), next.home);
  assert.notEqual(first.sessionId, next.sessionId);
  assert.notEqual(first.tmp, next.tmp);
  const path = join(String(first.home), "Library", "Keychains");
  const outside = join(h.f.testBase, "sentinel");
  mkdirSync(outside);
  writeFileSync(join(outside, "marker"), "unchanged");
  const sub = join(String(next.home), "Library", "Keychains", "nested");
  mkdirSync(sub, { mode: 0o700 });
  symlinkSync(outside, join(sub, "alias"), process.platform === "win32" ? "junction" : "dir");
  const nested = turn(h, chooseAgy);
  await assert.rejects(nested.session.execute(nested.input), /Link denied/);
  rmdirSync(path);
  symlinkSync(outside, path, process.platform === "win32" ? "junction" : "dir");
  await r.change({ kind: "account.select", channel: "loop", accountId: "one", drain: "wait", expectedRevision: 4 });
  const unsafe = turn(h, chooseAgy);
  await assert.rejects(unsafe.session.execute(unsafe.input), /Link denied/);
  assert.deepEqual(readdirSync(outside), ["marker"]);
  assert.equal(readFileSync(join(outside, "marker"), "utf8"), "unchanged");
});

test("切号先封新准入，再等旧桥排空；代次不可复用，换回原账号也拒绝迟到回调", async t => {
  const h = cli(t);
  const r = h.runtime;
  await configure(r, channel("antigravity"));
  const accounts = createAccounts(h.store.instanceId, h.files);
  await accounts.change({ kind: "account.put", expectedRevision: 2,
    account: { channel: "loop", id: "two", auth: "google_official", proxyId: null } });
  const lease = accounts.acquire(chooseAgy);
  let done = false;
  const selection = accounts.change({ kind: "account.select", expectedRevision: 3, channel: "loop", accountId: "two", drain: "wait" })
    .then(() => done = true);
  await Promise.resolve();
  assert.equal(done, false);
  assert.throws(() => accounts.acquire(chooseAgy), /switching/);
  lease.assertCurrent();
  lease.release();
  await selection;
  const next = accounts.acquire(chooseAgy);
  assert(next.generation > lease.generation);
  assert.notEqual(next.entry.scope, lease.entry.scope);
  assert.throws(lease.assertCurrent, /stale/);
  const back = accounts.change({ kind: "account.select", expectedRevision: 4, channel: "loop", accountId: "one", drain: "cancel" });
  assert(next.signal.aborted);
  assert.throws(next.assertCurrent, /stale/);
  next.release();
  await back;
  assert.throws(lease.assertCurrent, /stale/);
  assert.equal(accounts.view().accounts.find(a => a.active)?.generation, 5);
});

test("反重力首包字符按实际提示与工具合计；旧思考选项和一次性 CLI 对话硬停", async t => {
  const h = cli(t, "stale");
  await configure(h.runtime, channel("antigravity"));
  const oversized = turn(h, chooseAgy, ["department.view"]);
  const prompt = "a".repeat(AGY_MAX_CHARS - oversized.input.system.length - 1);
  await assert.rejects(oversized.session.execute({ ...oversized.input, prompt }), /context_too_long/);
  const stale = turn(h, chooseAgy);
  await assert.rejects(stale.session.execute(stale.input), /unsupported_option/);
  assert.throws(() => turn(h, chooseAgy, [], new AbortController(), true), /ephemeral_unsupported/);
});

test("Codex 私有线程、扩展思考、Fast 回显、拒绝原生写入；单次请求与动态工具轮严格区分", async t => {
  for (const scenario of ["once", "normal"]) {
    const h = cli(t, scenario);
    await configure(h.runtime, channel("codex"));
    const pick = selection({ thinking: scenario === "once" ? "persistent" : "ultra", fast: true });
    const names = scenario === "once" ? [] : ["department.view"];
    const tasks = [turn(h, pick, names), turn(h, pick, names)];
    const snapshots = await Promise.all(tasks.map(async ({ session, input }) => {
      const result = await session.execute(input);
      const raw = obj(JSON.parse(result.text));
      assert.equal(raw.effort, pick.thinking);
      assert.equal(raw.bridge, names.length ? true : undefined);
      assert.equal(raw.cwd, session.context.workspaceRoot);
      assert(!relative(h.f.root, String(raw.vendor)).startsWith(".."));
      assert.deepEqual(result.receipt.route.fast, { requested: true, dispatched: true, observed: "standard" });
      return raw;
    }));
    assert.notEqual(snapshots[0]?.sessionId, snapshots[1]?.sessionId);
    assert.notEqual(snapshots[0]?.cwd, snapshots[1]?.cwd);
  }
});

test("Claude Code 与 OpenCode：实际子进程检查禁用参数，经过真实私有工具桥，桥配置退出即回收", async t => {
  for (const kind of ["claude-code", "opencode"] as const) {
    const h = cli(t);
    await configure(h.runtime, channel(kind));
    const { session, input } = turn(h, selection({ thinking: "high" }), ["department.view"]);
    let verified = 0;
    const call: RunInput = { ...input, async invoke(ctx, name) {
      assert.equal(ctx.execSessionId, session.context.execSessionId);
      assert.equal(name, "department.view");
      verified++;
      return { value: { ok: true } };
    } };
    const result = await session.execute(call);
    const raw = obj(JSON.parse(result.text));
    assert.equal(raw.bridge, true);
    assert.equal(verified, 1);
    assert.deepEqual(result.receipt.usage, { inputTokens: 5, outputTokens: 3 });
    assert.deepEqual(readdirSync(dirname(session.context.workspaceRoot)).sort(), ["tmp", "work"]);
  }
});

test("在途 ACP 切号取消只停旧执行，排空后切换；缺少强制出口能力的 CLI 不得带代理侥幸运行", async t => {
  const h = cli(t, "hold");
  const r = h.runtime;
  await configure(r, channel("antigravity"));
  await r.change({ kind: "proxy.put", expectedRevision: 2, proxy: { id: "locked", url: "http://127.0.0.1:41001" } });
  await r.change({ kind: "account.put", expectedRevision: 3,
    account: { channel: "loop", id: "two", proxyId: "locked", auth: "google_official" } });
  const { session, input } = turn(h, chooseAgy);
  let ready = false;
  const pending = assert.rejects(session.execute({ ...input, onDelta() { ready = true; } }), /AbortError/);
  await until(() => ready);
  const selected = await r.change({ kind: "account.select", expectedRevision: 4, channel: "loop", accountId: "two", drain: "cancel" });
  await pending;
  assert.equal(selected.accounts.find(a => a.active)?.id, "two");
  const blocked = turn(h, chooseAgy);
  await assert.rejects(blocked.session.execute(blocked.input), /proxy_isolation/);
});

test("闲置会话在切号或父级撤销时释放；移除后同名重建不复用旧官方档案", async t => {
  const h = cli(t);
  const r = h.runtime;
  const account = { channel: "loop", id: "one", auth: "google_official", proxyId: null } as const;
  await configure(r, channel("antigravity"));
  await r.change({ kind: "account.put", expectedRevision: 2, account: { ...account, id: "two" } });
  const old = turn(h, chooseAgy);
  const scope = old.session.context.modelRoute.accountScope;
  await r.change({ kind: "account.select", accountId: "two", channel: "loop", expectedRevision: 3, drain: "cancel" });
  assert(old.session.context.abortSignal.aborted);
  await assert.rejects(old.session.execute(old.input), /session_already_used/);
  const other = turn(h, chooseAgy);
  other.controller.abort();
  await r.change({ kind: "account.remove", channel: "loop", accountId: "one", expectedRevision: 4 });
  await r.change({ kind: "account.put", account, expectedRevision: 5 });
  await r.change({ kind: "account.select", accountId: "one", channel: "loop", expectedRevision: 6, drain: "wait" });
  const fresh = turn(h, chooseAgy);
  assert.notEqual(fresh.session.context.modelRoute.accountScope, scope);
  fresh.session.abort();
});

test("工具已交活也等本次 CLI 终帧，真实回显计量；不再接纳后续普通输出", async t => {
  for (const kind of ["antigravity", "claude-code", "codex", "opencode", "muse"] as const) {
    const h = cli(t);
    await configure(h.runtime, kind === "muse" ? { ...channel(kind), models: [model("muse-spark", { requiresIsolatedHome: true, nativeExecution: true, exactThinkingLevels: ["high"] })] } : channel(kind));
    const pick = kind === "muse" ? selection({ model: "muse-spark", thinking: "high" }) : kind === "antigravity" ? chooseAgy : selection(kind === "codex"
      ? { thinking: "ultra", fast: true } : { thinking: "high" });
    const { session, input } = turn(h, pick, ["department.view"]);
    const result = await session.execute({ ...input, async invoke() { return { terminal: true, value: { ok: true } }; } });
    assert.equal(result.text, "");
    assert.deepEqual(result.receipt.usage, kind === "muse" ? { inputTokens: 18, outputTokens: 3, cachedInputTokens: 9 } : { inputTokens: 5, outputTokens: 3 });
  }
});

test("本机代理策略：受限子进程只能连临时工具桥与指定出口，代理失败不向其他端口重发", async t => {
  if (process.platform !== "darwin") {
    assert.throws(() => localPortsOnly([41000]), /Unsupported/);
    return;
  }
  let directHits = 0, proxied = 0;
  const direct = await server(t, () => assert.fail("unexpected direct HTTP"));
  direct.h.on("connection", () => directHits++);
  const proxy = await server(t, () => assert.fail("unexpected cleartext"));
  proxy.h.on("connect", (req, socket) => {
    proxied++;
    assert.equal(req.url, "example.invalid:443");
    assert.equal(req.headers["proxy-authorization"], undefined);
    socket.on("error", () => socket.destroy());
    socket.on("end", () => socket.destroy());
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  });
  const h = environment(t, { signedInCli: true, program: kind => ({ file: process.execPath, args: [
    join(repo, "test", "fixtures", "model-cli.mjs"), kind, "pinned:" + new URL(direct.url).port,
  ], localPortsOnly }), timeout: 4000 });
  await h.runtime.change({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "fixed", url: proxy.url } });
  await configure(h.runtime, channel("antigravity"), "fixed");
  const first = turn(h, chooseAgy, ["department.view"]);
  const res = await first.session.execute(first.input);
  const actual = obj(JSON.parse(res.text));
  assert.equal(actual.pinned, 200);
  assert.equal(actual.bridge, true);
  assert.equal(proxied, 1);
  await new Promise<void>(resolve => proxy.h.close(() => resolve()));
  const second = turn(h, chooseAgy, ["department.view"]);
  await assert.rejects(second.session.execute(second.input));
  assert.equal(directHits, 0);
  assert.equal(proxied, 1);
});

test("Codex 启动前按当前档案翻页核验真实目录，旧扩展档不存在时不建线程、不降档", async t => {
  const h = cli(t, "stale");
  await configure(h.runtime, channel("codex"));
  const { session, input } = turn(h, selection({ thinking: "ultra", fast: true }), ["department.view"]);
  await assert.rejects(session.execute(input), /stale_thinking/);
});

test("子进程等待私有工具回包不计为模型卡死；真实空转仍超时，显式取消不必等工具超时", async t => {
  const timeout = 800;
  const h = cli(t, "normal", timeout);
  await configure(h.runtime, channel("antigravity"));
  const first = turn(h, chooseAgy, ["department.view"]);
  const result = await first.session.execute({ ...first.input, async invoke() {
    await delay(timeout + 250);
    return { value: { ok: true } };
  } });
  assert.equal(obj(JSON.parse(result.text)).bridge, true);

  const second = turn(h, chooseAgy, ["department.view"]);
  let entered = false;
  const aborted = assert.rejects(second.session.execute({ ...second.input, async invoke(ctx) {
    entered = true;
    await delay(5000, null, { signal: ctx.abortSignal });
    assert.fail("cancelled call must not finish");
  } }), /AbortError/);
  await until(() => entered);
  second.controller.abort();
  await aborted;

  const silent = cli(t, "hold", timeout);
  await configure(silent.runtime, channel("antigravity"));
  const third = turn(silent, chooseAgy, ["department.view"]);
  await assert.rejects(third.session.execute(third.input), /cli_timeout/);
});

test("反重力 1.6.0 拆分 configOptions：按目录精确映射主家族 ID 后设 thought_level，缺档或移除思考项绝不降档", async t => {
  const solo = model("solo", { requiresIsolatedHome: true, nativeExecution: true, history: "unknown" });
  const splitChannel: ChannelDefinition = { id: "loop", kind: "antigravity", models: [agy, solo] };

  const h = cli(t, "split");
  await configure(h.runtime, splitChannel);
  const { session, input } = turn(h, chooseAgy, ["department.view"]);
  const got = await session.execute(input);
  const raw = obj(JSON.parse(got.text));
  assert.deepEqual(raw.steps, [["model", "family"], ["thought_level", "high"]]);
  assert.equal(raw.model, "family");
  assert.equal(raw.thought_level, "high");
  assert.equal(raw.bridge, true);

  // Independent model without family/thinking still selects directly when thought_level is removed.
  const soloEnv = cli(t, "split");
  await configure(soloEnv.runtime, splitChannel);
  const soloRun = turn(soloEnv, selection({ model: "solo" }), ["department.view"]);
  const soloOut = await soloRun.session.execute(soloRun.input);
  assert.deepEqual(obj(JSON.parse(soloOut.text)).steps, [["model", "solo"]]);

  // Even when modelOption.currentValue already matches family id, thought_level must still be applied.
  const same = cli(t, "split-current");
  await configure(same.runtime, splitChannel);
  const cur = turn(same, chooseAgy, ["department.view"]);
  const curOut = obj(JSON.parse((await cur.session.execute(cur.input)).text));
  assert.deepEqual(curOut.steps, [["thought_level", "high"]]);
  assert.equal(curOut.thought_level, "high");

  // Missing thought_level after switching to family id must fail closed with stale_thinking.
  const missing = cli(t, "split-no-effort");
  await configure(missing.runtime, splitChannel);
  const noEffort = turn(missing, chooseAgy);
  await assert.rejects(noEffort.session.execute(noEffort.input), /stale_thinking/);

  // Target level absent from refreshed thought_level options must fail closed with unsupported_option.
  const stale = cli(t, "split-stale-effort");
  await configure(stale.runtime, splitChannel);
  const badLevel = turn(stale, chooseAgy);
  await assert.rejects(badLevel.session.execute(badLevel.input), /unsupported_option/);
});

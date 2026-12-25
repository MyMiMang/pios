import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ErrorCode, Run } from "@pios/contracts";
import { createAccounts, createRuntime, RuntimeError } from "@pios/runtime";
import { attemptFailover, ready } from "../apps/desktop/dispatch.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { canRetryClosureForRev, createSelfHealController } from "../apps/desktop/self-heal.ts";
import { AGY_USAGE_TIMEOUT_MS } from "../packages/runtime/src/cli-probe.ts";
import { CLI_PROBE_TIMEOUT_MS } from "../packages/runtime/src/cli-process.ts";
import { quota, INELIGIBLE_REASON } from "../packages/runtime/src/quota-cache.ts";
import { classifyCliError, classifyInlineCliError, classifyQuotaSignal, parseResetDurationMs } from "../packages/runtime/src/failover.ts";
import { brief, chat, file, first, harness, instruction, profile, project, start, taskRequest } from "./company-support.ts";
import { add, finished, installed, samples } from "./runtime-cli-fixtures.ts";
import { api, configure, environment, model, obj, ok, selection, signedInCli, until } from "./runtime-support.ts";
import { repo } from "./support.ts";

const agy = "antigravity";
const quotaBanner = "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 14m59s.\n";
const pick = selection();
const ref = { provider: pick.provider, model: pick.model };
const company = { executive: profile("总经理", pick), allowedModels: [ref] };

test("CLI 探测保留生产超时，只接受有效的正整数时限", t => {
  assert.equal(CLI_PROBE_TIMEOUT_MS, 35_000);
  assert.equal(AGY_USAGE_TIMEOUT_MS, 20_000);
  const { store, files } = environment(t);
  for (const value of [0, -1, 0.5, Number.NaN, Infinity, 2 ** 31]) {
    for (const key of ["totalMs", "agyUsageMs"] as const) {
      assert.throws(() => createRuntime(store.instanceId, files, undefined, undefined, { probeTimeouts: { [key]: value } }),
        { message: "invalid_timeout" });
    }
  }
});

test("额度刷新只查 login 与 usage，保留模型目录和 tier；资格错误只返回固定文案", async t => {
  const { f, call, close } = await samples(t);
  try {
    await installed(call, agy);
    const { profile: account, target } = await add(call, agy);
    ok(await call({ kind: "cli.login.start", ...target }));
    const key = `${agy}:${account.id}`, seed = (await finished(call, agy, "login"))[agy].accounts[key]!;
    assert(seed.loggedIn && seed.modelCount > 0 && seed.quota?.tier);
    const dir = join(f.root, "agy-acp", account.profileRef), trace = join(dir, "observed");
    const prior = ok(await call({ kind: "runtime.view" }));
    const refresh = async () => {
      writeFileSync(trace, "");
      const result = ok(await call({ kind: "runtime.quota.refresh", ...target }));
      assert.deepEqual(readFileSync(trace, "utf8").trim().split("\n").sort(), ["login --status", "usage --json"]);
      assert.equal(result.runtimeView.revision, prior.revision);
      assert.deepEqual(result.runtimeView.channels, prior.channels);
      const state = result.cliStatus[agy].accounts[key]!;
      assert.equal(state.loggedIn, true);
      assert.equal(state.error, null);
      assert.equal(state.modelCount, seed.modelCount);
      assert.deepEqual(state.models, seed.models);
      return { state, result };
    };
    const { state } = await refresh();
    assert.equal(state.quotaState, "available");
    assert.equal(state.quota?.tier, seed.quota.tier);
    writeFileSync(join(dir, "usage-ineligible"), "");
    const { state: restricted, result } = await refresh();
    assert.equal(restricted.quotaState, "probe_failed");
    assert.equal(restricted.quotaReason, "该账号未通过 Antigravity 资格校验，请先验证账号");
    assert.equal(restricted.quota, null);
    assert.equal(result.failedCount, 1);
    assert.doesNotMatch(JSON.stringify([result, ok(await call({ kind: "stream.after", cursor: 0 }))]),
      /sk-fixture-ineligible|synthetic-profile|Eligibility check failed|not eligible/);
  } finally { await close(); }
});

test("只分类首部错误横幅，解析并限幅相对恢复时间", () => {
  for (const [text, ms] of [[quotaBanner, 899_000], ["Resets in 2h15m30s", 8_130_000], ["Resets in 45s", 45_000],
    ["try again in 1m30s", 90_000], ["Resets in 0s", 1_000], ["Resets in 999h", 86_400_000], ["retry tomorrow", null]] as const)
    assert.equal(parseResetDurationMs(text), ms);
  assert.equal(classifyQuotaSignal({ error: { status: 429, message: quotaBanner } })?.retryAfterMs, 899_000);
  assert.equal(classifyInlineCliError("⚠️ HTTP 429: Too many requests, try again in 45s")?.retryAfterMs, 45_000);
  assert.equal(classifyInlineCliError("Error: upstream 503 service unavailable")?.reason, "upstream_unavailable");
  assert.equal(classifyInlineCliError("⚠ OAuth session expired")?.reason, "login_required");
  for (const text of ["", "429 quota reached", "说明：⚠ quota", "Error: 示例\n429", "⚠ quota " + "x".repeat(600)])
    assert.equal(classifyInlineCliError(text), null);
});

type CliReply = { chunks: readonly string[]; stopReason?: string; deliver?: ReturnType<typeof file> };
async function cli(t: TestContext, replies: Record<string, CliReply>, eligible = Object.keys(replies)) {
  const h = environment(t), trace = join(h.f.testBase, "failover-calls");
  const plan: Record<string, CliReply & { account: string }> = {};
  const files = signedInCli(h.files, scope => eligible.includes(plan[scope]?.account ?? ""));
  const runtime = createRuntime(h.store.instanceId, { ...files,
    managed: { ...files.managed, describe: () => ({ installed: true, availableVersion: null, version: null }) },
    program: () => ({ file: process.execPath, args: [join(repo, "test/fixtures/failover-cli.mjs"), agy, JSON.stringify(plan), trace] }),
  }, 4000);
  await runtime.change({ kind: "channel.put", expectedRevision: 0,
    channel: { id: ref.provider, kind: agy, models: [model(ref.model, { requiresIsolatedHome: true })] } });
  for (const [id, reply] of Object.entries(replies)) {
    const view = await runtime.change({ kind: "account.put", expectedRevision: runtime.view().revision,
      account: { id, channel: ref.provider, proxyId: null, auth: "google_official" } });
    plan[view.accounts.find(a => a.id === id)!.profileRef] = { account: id, ...reply };
  }
  h.store.initializeCompany(company);
  const calls = () => readFileSync(trace, "utf8").trim().split("\n").map(row => obj(JSON.parse(row)).account);
  return { store: h.store, runtime, calls };
}

const normalChunks = ["\n", "正常答复 / Normal output: quota", " or 429 示例；⚠ 仅作说明。"] as const;
for (const [name, banner, reason, span, stopReason] of [
  ["额度用尽", quotaBanner, "quota_exhausted", 899_000, "end_turn"],
  ["账号资格", "\n⚠ Eligibility check failed. Verify your account.\n", "account_ineligible", 0, "end_turn"],
  ["限流", "⚠️ HTTP 429: Too many requests. Try again in 1m30s.", "rate_limited", 90_000, "cancelled"],
  ["瞬时故障", "Error: HTTP 503 upstream service unavailable", "upstream_unavailable", 60_000, "end_turn"],
] as const) test(`ACP ${name}横幅不外泄；按顺位切到同模型，正常回复仍逐块输出`, async t => {
  const chunks = stopReason === "cancelled" ? ["⚠", banner.slice(1)] : [banner.slice(0, 2), banner.slice(2, 5), banner.slice(5)];
  const { store, runtime, calls } = await cli(t, { a: { chunks, stopReason }, b: { chunks: normalChunks }, c: { chunks: ["不应调用"] } });
  const host = createCompanyOrchestrator(store, runtime);
  try {
    const now = Date.now();
    const msg = host.submitMessage({ clientId: "banner", content: "测试一轮" });
    await host.whenIdle();
    const result = store.getMessageResult(msg.id), output = first(result.outputs), route = output.receipt.route;
    assert.deepEqual(calls(), ["a", "b"]);
    assert.deepEqual(result.runs.map(r => [r.state, r.failureKey]), [["succeeded", null]]);
    assert.equal(route.accountId, "b");
    assert.deepEqual(route.failoverFrom, ["a"]);
    assert.deepEqual(route.sent, pick);
    assert.equal(output.text.trim(), normalChunks.join("").trim());
    const deltas = host.streamAfter(0).frames.filter(f => f.kind === "delta" && f.messageId === msg.id).map(f => f.text);
    assert.deepEqual(deltas, [normalChunks[0] + normalChunks[1], normalChunks[2]]);
    const cooled = runtime.view().accounts.find(a => a.id === "a")!;
    if (reason === "account_ineligible") {
      assert.equal(cooled.quota.state, "probe_failed");
      assert.equal(cooled.configured, false);
      assert.equal(cooled.cooldownReason, null);
    } else {
      assert.equal(cooled.cooldownReason, reason);
      assert(cooled.cooldownUntil && cooled.cooldownUntil >= now + span && cooled.cooldownUntil <= Date.now() + span);
    }
  } finally { await host.close(); }
});

test("任务撞 ACP 文本额度后由备用号在同一账本尝试交成品，不产生缺交付工单", async t => {
  const { store, runtime, calls } = await cli(t, { a: { chunks: [quotaBanner] }, b: { chunks: ["已核对。"], deliver: file("可验收的正式材料") } });
  const root = store.openMission(chat(store, "提交材料").id, brief("文本额度切号", [
    { department: { name: "材料小组", charter: "核对材料", kind: "project", head: profile("组长", pick) }, task: instruction("统筹") },
  ]));
  const head = start(store, root, first(store.getMissionTree(root.id).tasks));
  const child = first(store.staffAndAssign(head.id, [{ hire: profile("专员", pick), task: instruction("交付") }]));
  const queued = store.queueRun(taskRequest(root, child));
  const host = createCompanyOrchestrator(store, runtime);
  try {
    await host.whenIdle();
    const tree = store.getMissionTree(root.id);
    assert.deepEqual(calls(), ["a", "b"]);
    assert.deepEqual(tree.runs.filter(r => r.target.kind === "task" && r.target.taskId === child.id)
      .map(r => [r.id, r.state, r.failureKey]), [[queued.id, "succeeded", null]]);
    assert.equal(store.getTask(child.id).state, "review");
    assert.equal(first(tree.outputs.filter(o => o.runId === queued.id)).receipt.route.accountId, "b");
    assert.equal(tree.incidents.length, 0);
  } finally { await host.close(); }
});

async function retryCase(t: TestContext, failures: readonly RuntimeError[], abort = false) {
  let calls = 0;
  const { runtime, store } = environment(t, { runtime: { directPerform: async (_ctx, _signal, io) => {
    io.dispatched(false);
    const error = failures[calls++];
    if (error) throw error;
    io.delta("恢复成功");
    io.observed(ref.model, null);
  } } });
  t.after(() => runtime.close());
  await configure(runtime, api("http://127.0.0.1:43991"));
  store.initializeCompany(company);
  const run = chat(store, "退避重试");
  const stop = new AbortController();
  const retry = attemptFailover(runtime, run, false, { transientBackoffMs: [10, 20] });
  const binding = { run, companyId: store.getCompany().id, role: store.getRoleVersion(run.roleVersionId), tools: [],
    abortSignal: stop.signal, oneShot: true, ephemeral: true, assertLive() { assert.equal(store.getRun(run.id).state, "running"); } };
  for (;;) {
    const session = retry.session(binding);
    assert.equal(session.context.modelRoute.accountId, "one");
    try {
      const result = await session.execute({ system: "测试系统", prompt: "测试请求", tools: [],
        async invoke() { return { value: {} }; }, onDelta: retry.recordDelta });
      return { calls, result: result.text };
    } catch (error) {
      const wait = retry.retry(error, session.context.modelRoute, true, stop.signal);
      if (abort) {
        stop.abort();
        await assert.rejects(wait, { name: "AbortError" });
        return { calls, result: "cancelled" };
      }
      if (!await wait) {
        assert(error instanceof RuntimeError);
        return { calls, result: error.reason };
      }
    }
  }
}
const unavailable = new RuntimeError("upstream_unavailable", "unavailable");
const timeout = new RuntimeError("request_timeout", "request_timeout");
const reset = new RuntimeError("connection_reset", "transport_failed");

test("单账号瞬时故障有限退避，恢复即成功；耗尽或取消不再发送请求", async t => {
  await t.test("两次退避后恢复", async t => assert.deepEqual(await retryCase(t, [unavailable, timeout]), { calls: 3, result: "恢复成功" }));
  await t.test("达到上限", async t => assert.deepEqual(await retryCase(t, [unavailable, reset, timeout]), { calls: 3, result: "request_timeout" }));
  await t.test("取消可打断等待", async t => assert.deepEqual(await retryCase(t, [unavailable], true), { calls: 1, result: "cancelled" }));
});

test("确定性拒绝、额度用尽与资格受限不在同账号重试", async t => {
  const cases: [string, ErrorCode][] = [["tool_denied", "denied"], ["invalid_argument", "bad_request"],
    ["model_not_allowed", "denied"], ["policy_violation", "denied"], ["quota_exhausted", "quota_exhausted"], ["account_ineligible", "unavailable"]];
  for (const [reason, code] of cases)
    await t.test(reason, async t => assert.deepEqual(await retryCase(t, [new RuntimeError(reason, code)]), { calls: 1, result: reason }));
});

function acceptDepartment(store: Parameters<typeof project>[0], p: ReturnType<typeof project>) {
  const a = store.submitArtifact(p.head.id, file("验收材料"));
  store.verifyArtifact(a.id, { level: "checked" });
  store.finishRun(p.head.id, a.id);
  const run = start(store, p.root);
  store.reviewTask(run.id, p.parent.id, p.parent.rev, "pass", "验收通过");
  return run;
}

for (const [reason, tier] of [["upstream_unavailable", "L0"], ["missing_delivery", "L1"]] as const) {
  test(`${tier} 终审经两次自愈后熔断；原地合并异常工单，不向老板发卡`, async t => {
    const { store } = harness(t), p = project(store, tier);
    let run = acceptDepartment(store, p);
    const wakes: string[] = [], events: Record<string, unknown>[] = [];
    const controller = createSelfHealController(store, id => wakes.push(id), { backoffMs: [10, 20],
      onEvent: (kind, detail) => { if (kind === "run.self_heal_exhausted") events.push(detail); } });
    t.after(controller.dispose);
    let incidentId: string | undefined;
    for (let n = 1; n <= 3; n++) {
      store.failRun(run.id, reason);
      const tree = store.getMissionTree(p.root.id);
      assert.equal(tree.incidents.length, 1);
      const item = first(tree.incidents);
      incidentId ??= item.id;
      assert.equal(item.id, incidentId);
      assert.equal(item.runId, run.id);
      assert.equal(item.kind, n === 3 ? "circuit_open" : "run_failed");
      assert.equal(item.detail.occurrences, n);
      assert.equal(item.escalatedTo, "executive");
      assert.equal(tree.approvals.length, 0);
      assert.equal(controller.handleL1Failure(run, reason), n < 3);
      if (n < 3) { await until(() => wakes.length === n); run = start(store, p.root); }
    }
    assert.equal(store.isRunCircuitOpen(run.id), true);
    // Exhaustion wakes the scheduler to route the incident, not to grant another closure attempt.
    assert.deepEqual(wakes, [p.root.id, p.root.id, p.root.id]);
    const fused = store.getMissionTree(p.root.id), canRetryClosure = canRetryClosureForRev(store, fused);
    assert.equal(canRetryClosure, false);
    assert.deepEqual(ready(fused, new Set(store.pendingIncidentIds(p.root.id)), { canRetryClosure }), []);
    assert.equal(events.length, 1);
    assert.equal(first(events).tier, tier);
    assert.equal(first(events).escalateTo, "executive");
  });
}

test("同渠道有健康号或只有短限流时不升级；全渠道耗尽才交老板", async t => {
  const { store, runtime } = environment(t);
  t.after(() => runtime.close());
  await configure(runtime, api("http://127.0.0.1:43991"));
  const view = await runtime.change({ kind: "account.put", expectedRevision: runtime.view().revision,
    account: { id: "two", channel: ref.provider, proxyId: null, auth: "api_key" }, secret: "fixture-key" });
  store.initializeCompany(company);
  let sequence = 0;
  const closure = () => start(store, store.openMission(chat(store, `额度${++sequence}`).id, brief("额度校验", [])));
  const run = closure(), retry = attemptFailover(runtime, run, true);
  const [one, two] = view.accounts;
  assert(one && two);
  runtime.markCooldown(ref.provider, one.profileRef, "quota_exhausted", 100_000);
  assert.equal(retry.escalateApiFailure(store, "总经理", new RuntimeError("quota_exhausted", "quota_exhausted")), false);
  runtime.markCooldown(ref.provider, two.profileRef, "rate_limited", 20_000);
  assert.equal(retry.escalateApiFailure(store, "总经理", new RuntimeError("rate_limited", "rate_limited")), false);
  assert.equal(retry.escalateApiFailure(store, "总经理", unavailable), false);
  assert.equal(store.getRun(run.id).state, "running");
  runtime.markCooldown(ref.provider, two.profileRef, "quota_exhausted", 100_000);
  for (const [r, failure] of [[run, new RuntimeError("quota_exhausted", "quota_exhausted")],
    [closure(), new RuntimeError("rate_limited", "rate_limited")],
    [closure(), new RuntimeError("account_ineligible", "unavailable")]] as const) {
    assert.equal(attemptFailover(runtime, r, true).escalateApiFailure(store, "总经理", failure), true);
    const i = first(store.getMissionTree(r.missionId!).incidents);
    assert.equal(i.escalatedTo, "owner");
    assert.equal(i.detail.allAccountsExhausted, true);
  }
});

test("硬阻塞仍升级老板，不进入自动重试", t => {
  const { store } = harness(t);
  const controller = createSelfHealController(store, () => assert.fail("hard blocker was retried"), { backoffMs: [0, 0] });
  t.after(controller.dispose);
  for (const reason of ["policy_violation", "unknown_effects", "upstream_unavailable"] as const) {
    const p = project(store, reason), run: Run = acceptDepartment(store, p);
    const kind = reason === "upstream_unavailable" ? "run_failed" : reason;
    const detail = reason === "upstream_unavailable" ? { allAccountsExhausted: true } : undefined;
    store.failRun(run.id, reason, { kind, severity: "critical", ...(detail ? { detail } : {}) });
    assert.equal(controller.handleL1Failure(run, reason, detail), false);
    assert.equal(first(store.getMissionTree(p.root.id).incidents).escalatedTo, "owner");
  }
});

test("A1/A2 六账号：长多行无图标报错只试 account-2 → main，下一轮直接 main", async t => {
  const unused = { chunks: ["不应调用"] };
  const { store, runtime, calls } = await cli(t, {
    "account-2": { chunks: ["Er", "ror:\n", "x".repeat(840), "\nRESOURCE_EXHAUSTED\nresetDuration: 3000s"] },
    account: unused, "account-3": unused, "account-4": unused, "account-5": unused, main: { chunks: ["正常结束"] },
  }, ["account-2", "main", "account-4"]);
  const restricted = runtime.view().accounts.find(a => a.id === "account-4")!;
  runtime.markAccountFailure(ref.provider, restricted.profileRef, "account_ineligible");
  const host = createCompanyOrchestrator(store, runtime);
  try {
    const now = Date.now();
    assert.deepEqual(runtime.view().accounts.filter(a => a.configured).map(a => a.id), ["account-2", "main"]);
    for (const round of [1, 2]) {
      const message = host.submitMessage({ clientId: "six-" + round, content: "继续" });
      await host.whenIdle();
      const result = store.getMessageResult(message.id);
      assert.deepEqual(result.runs.map(r => [r.state, r.failureKey]), [["succeeded", null]]);
      const route = first(result.outputs).receipt.route;
      assert.equal(route.accountId, "main");
      assert.deepEqual(route.failoverFrom, round === 1 ? ["account-2"] : undefined);
      assert.deepEqual(calls(), round === 1 ? ["account-2", "main"] : ["account-2", "main", "main"]);
    }
    const exhausted = first(runtime.view().accounts);
    assert.equal(exhausted.cooldownReason, "quota_exhausted");
    assert(exhausted.cooldownUntil && exhausted.cooldownUntil >= now + 3_000_000 && exhausted.cooldownUntil <= Date.now() + 3_000_000);
    assert.equal(runtime.hasCandidate(pick, new Set([runtime.view().accounts.find(a => a.id === "main")!.profileRef])), false);
  } finally { await host.close(); }
});

test("A2 只依赖正向证据准入，重开仍区分未验证、资格失败、未登录、耗尽与限流", async t => {
  const { store, runtime, files } = environment(t);
  t.after(() => runtime.close());
  await configure(runtime, { id: pick.provider, kind: agy, models: [model(ref.model, { requiresIsolatedHome: true })] });
  const pool = createAccounts(store.instanceId, files);
  const scope = first(pool.view().accounts).profileRef;
  const denied = (reason: string) => {
    for (const p of [pool, createAccounts(store.instanceId, files)]) {
      assert.throws(() => p.acquire(pick), { reason });
      assert.equal(p.hasCandidate(pick, new Set()), false);
    }
  };
  denied("account_unavailable");
  pool.observeQuota(scope, quota("probe_failed", INELIGIBLE_REASON));
  pool.observeQuota(scope, quota("probe_failed", "超时"));
  denied("account_ineligible");
  pool.observeQuota(scope, quota("logged_out", "账号尚未登录"));
  denied("login_required");
  pool.observeQuota(scope, remaining(85.8));
  assert.equal(createAccounts(store.instanceId, files).inspect(pick).entry.profile.id, "one");
  pool.markCooldown(pick.provider, scope, "rate_limited");
  denied("rate_limited");
  pool.markCooldown(pick.provider, scope, "quota_exhausted");
  denied("quota_exhausted");
});

function remaining(weekly: number) {
  return { ...quota("available", null), groups: [{ name: "Gemini", buckets: [
    { id: "5h", label: "5h", window: "5h" as const, remainingPercent: 100, resetAt: null },
    { id: "weekly", label: "weekly", window: "weekly" as const, remainingPercent: weekly, resetAt: null },
  ] }] };
}

test("A3 旧 current 不是偏好；主号自然到期、复探可用即回切；手选跨重启优先", async t => {
  const { store, runtime, files } = environment(t);
  t.after(() => runtime.close());
  const channel = pick.provider;
  await runtime.change({ kind: "channel.put", expectedRevision: 0,
    channel: { id: channel, kind: agy, models: [model(ref.model, { requiresIsolatedHome: true })] } });
  for (const id of ["main", "account-2"]) await runtime.change({ kind: "account.put", expectedRevision: runtime.view().revision,
    account: { id, channel, auth: "google_official", proxyId: null } });
  const pool = createAccounts(store.instanceId, { ...files, load() {
    const legacy = obj(files.load());
    assert(Array.isArray(legacy.bindings));
    obj(legacy.bindings[0]).current = "account-2";
    return legacy;
  } });
  const [main, backup] = pool.view().accounts;
  assert(main && backup);
  pool.observeQuota(main.profileRef, remaining(85.8));
  pool.observeQuota(backup.profileRef, remaining(50.4));
  const check = (id: string) => {
    assert.equal(pool.inspect(pick).entry.profile.id, id);
    assert.deepEqual(pool.view().accounts.filter(a => a.active).map(a => a.id), [id]);
  };
  check("main");
  pool.markCooldown(channel, main.profileRef, "quota_exhausted", 3000);
  check("account-2");
  const until = first(pool.view().accounts).cooldownUntil!;
  t.mock.method(Date, "now", () => until);
  check("main");
  pool.markCooldown(channel, main.profileRef, "quota_exhausted", 5000);
  check("account-2");
  pool.observeQuota(main.profileRef, remaining(85.8));
  check("main");
  await pool.change({ kind: "account.select", expectedRevision: pool.view().revision, accountId: "account-2", channel, drain: "wait" });
  check("account-2");
  assert.equal(createAccounts(store.instanceId, files).inspect(pick).entry.profile.id, "account-2");
  pool.markCooldown(channel, backup.profileRef, "quota_exhausted", 5000);
  check("main");
  pool.observeQuota(backup.profileRef, remaining(50.4));
  check("account-2");
  await pool.change({ kind: "channel.failover.set", expectedRevision: pool.view().revision, channel,
    autoFailover: true, order: ["main", "account-2"] });
  check("main");
});

test("ACP 错误信封和无图标横幅分类，不吞正常段落", () => {
  for (const [text, reason] of [["Individual quota reached. Resets in 50m", "quota_exhausted"],
    ["Error:\nNot signed in", "login_required"], ["Eligibility check failed", "account_ineligible"],
    ["Rate limit exceeded", "rate_limited"], ["RESOURCE_EXHAUSTED", "quota_exhausted"]])
    assert.equal(classifyInlineCliError(text!)?.reason, reason);
  const error = { code: -32000, data: { details: [{ reason: "QUOTA_EXCEEDED", resetDuration: { seconds: "3000" } }] } };
  assert.equal(classifyCliError(error)?.retryAfterMs, 3_000_000);
  assert.equal(classifyInlineCliError(JSON.stringify({ jsonrpc: "2.0", id: 1, error }))?.reason, "quota_exhausted");
  assert.equal(classifyCliError({ code: -32000, data: { status: 401 } })?.reason, "login_required");
  assert.equal(classifyCliError({ code: -32000, data: { reason: "ACCOUNT_INELIGIBLE" } })?.reason, "account_ineligible");
  assert.equal(classifyCliError({ code: 429, data: { retryAfter: "3.5s" } })?.retryAfterMs, 3500);
  assert.equal(classifyInlineCliError("这是分析，不是错误：\nError: quota exceeded"), null);
});

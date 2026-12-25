import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ApiChannelKind, ChannelDefinition, CliChannelKind, MessageResult, RuntimeView } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { allowedTools, createAccounts, createRuntime, RuntimeError, type Runtime } from "@pios/runtime";
import { classifyQuotaSignal, DEFAULT_QUOTA_COOLDOWN_MS, DEFAULT_RATE_LIMIT_COOLDOWN_MS,
  parseRetryAfterMs } from "../packages/runtime/src/failover.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { installedTools } from "../apps/desktop/tool-definitions.ts";
import { startHost } from "../apps/desktop/host.ts";
import { first, profile, rejects } from "./company-support.ts";
import { api, array, callTool, chatReply, environment, event, model, obj, ok, selection, server, turn, until,
  type Json } from "./runtime-support.ts";
import { artifact } from "./scenario.ts";
import { fixture, repo } from "./support.ts";
import { connected, lab, poll } from "./tools-support.ts";

const channel = "loop", quota = "quota_exhausted", rate = "rate_limited";
const secret = "private-error-canary";
const setup = { executive: profile("总经理", selection()), allowedModels: [{ provider: channel, model: "chat" }] };
const entry = (v: RuntimeView, id: string) => first(v.accounts.filter(a => a.channel === channel && a.id === id));
const auth = (id: string, provider = channel) => ({ kind: "account.put" as const, secret: "offline-key-" + id,
  account: { channel: provider, id, auth: "api_key" as const, proxyId: null } });

test("限额信号只取错误类别、结构化时长，限制嵌套和无效日期，不泄漏诊断", () => {
  for (const text of ["insufficient_quota", "quota_exceeded", "RESOURCE_EXHAUSTED", "usage_limit", "usage limit",
    "UsageLimitExceeded", "billing_hard_limit", "credit balance is too low", "exceeded your current quota",
    "out of credits", "limit reached", "hit your limit", "quota", "exhausted"])
    assert.equal(classifyQuotaSignal({ code: 429, data: { message: text } })?.code, quota, text);
  for (const text of ["429", "rate_limit", "rate limit", "too many requests", "overloaded_error", "overloaded",
    "capacity", "throttled"]) assert.equal(classifyQuotaSignal(text)?.code, rate);
  assert.equal(classifyQuotaSignal({ error: { code: 8 } })?.code, quota);
  assert.equal(classifyQuotaSignal({ codexErrorInfo: { usageLimitExceeded: {} } })?.code, quota);
  assert.equal(classifyQuotaSignal({ code: 403, requestId: 8, message: secret }), null);
  const cyclic: Json = {}; cyclic.self = cyclic;
  assert.equal(classifyQuotaSignal(cyclic), null);
  const found = classifyQuotaSignal({ code: 429, error: { message: secret, retry_after_ms: 2400 } });
  assert(found instanceof RuntimeError);
  assert.equal(found.retryAfterMs, 2400);
  assert(!JSON.stringify(found).includes(secret));
  assert.equal(found.message, rate);
  assert.equal(DEFAULT_QUOTA_COOLDOWN_MS, 1_800_000);
  assert.equal(DEFAULT_RATE_LIMIT_COOLDOWN_MS, 300_000);
  for (const value of [null, -1, "-2", "1.2", "12 seconds", "2020-02-01", Infinity, true, {}, ""])
    assert.equal(parseRetryAfterMs(value), null);
  assert.equal(parseRetryAfterMs("0"), 1000);
  assert.equal(parseRetryAfterMs({ retryAfterMs: 17 }), 1000);
  assert.equal(parseRetryAfterMs({ retry_after: "10" }), 10000);
  assert.equal(parseRetryAfterMs({ resetsInSeconds: 300000 }), 86_400_000);
  const date = new Date(Date.now() + 30000).toUTCString();
  const ms = parseRetryAfterMs(date)!;
  assert(ms > 27000 && ms <= 30000);
  assert.equal(parseRetryAfterMs(new Date(0).toUTCString()), 1000);
  assert.equal(parseRetryAfterMs("Sunday, 06-Nov-94 08:49:37 GMT"), 1000);
  assert.equal(parseRetryAfterMs("Sun Nov  6 08:49:37 1994"), 1000);
  assert.equal(parseRetryAfterMs("Mon, 31 Feb 2025 00:00:00 GMT"), null);
  assert.equal(classifyQuotaSignal({ error: "rejected", retry_after: "429" }), null);
});

function runner(h: ReturnType<typeof environment>, runtime: Runtime) {
  h.store.initializeCompany(setup);
  const host = createCompanyOrchestrator(h.store, runtime);
  const post = (content: string) => host.submitMessage({ clientId: crypto.randomUUID(), content });
  async function ask(content = "提问", traced = false) {
    const msg = post(content);
    await host.whenIdle();
    const answer = h.store.getMessageResult(msg.id);
    const stream = host.streamAfter(0).frames;
    assert.doesNotMatch(JSON.stringify([answer, stream, runtime.view(), h.store.getEventsAfter(0)]),
      /private-error-canary|offline-key-/);
    assert.equal(answer.runs.length, 1);
    assert.deepEqual(stream.filter(f => f.messageId === msg.id && f.kind !== "delta").map(f => f.kind),
      traced ? ["started", "tool.start", "tool.end", "settled"] : ["started", "settled"]);
    return answer;
  }
  return { ...h, runtime, host, post, ask };
}
function success(answer: MessageResult, id = "b", from: string[] | undefined = ["a"]) {
  assert.equal(first(answer.runs).state, "succeeded", JSON.stringify(answer.runs));
  const route = first(answer.outputs).receipt.route;
  assert.equal(route.accountId, id);
  assert.equal(route.selected.provider, channel);
  assert.equal(route.sent.provider, channel);
  assert.deepEqual(route.failoverFrom, from?.length ? from : undefined);
  return route;
}
function failed(answer: MessageResult, cause: string) {
  assert.equal(first(answer.runs).state, "failed");
  assert.equal(first(answer.runs).failureKey, cause);
  assert.deepEqual(answer.outputs, []);
}
async function register(runtime: Runtime, definition: ChannelDefinition, ids: string[]) {
  await runtime.change({ kind: "channel.put", channel: definition, expectedRevision: runtime.view().revision });
  for (const id of ids) {
    const expectedRevision = runtime.view().revision;
    if (definition.endpoint) await runtime.change({ ...auth(id, definition.id), expectedRevision });
    else await runtime.change({ kind: "account.put", expectedRevision, account: {
      id, channel: definition.id, proxyId: null, auth: definition.kind === "antigravity" ? "google_official" : "managed",
    } });
  }
}
async function cli(t: TestContext, kind: CliChannelKind, modes: Record<string, string>) {
  const h = environment(t, { signedInCli: true });
  const trace = join(h.f.testBase, "calls");
  const plan: Json = {};
  const runtime = createRuntime(h.store.instanceId, {
    ...h.files,
    managed: { ...h.files.managed, describe: () => ({ installed: true, availableVersion: null, version: null }) },
    program: () => ({ file: process.execPath, args: [
      join(repo, "test/fixtures/failover-cli.mjs"), kind, JSON.stringify(plan), trace,
    ] }),
  }, 4000);
  await register(runtime, { id: channel, kind, models: [model("chat", { requiresIsolatedHome: true })] }, Object.keys(modes));
  for (const a of runtime.view().accounts) plan[a.profileRef] = { account: a.id, mode: modes[a.id] };
  const calls = () => readFileSync(trace, "utf8").trim().split("\n").map(s => obj(JSON.parse(s)));
  return { ...runner(h, runtime), calls };
}
for (const [kind, mode, reason] of [
  ["codex", "codex", quota], ["codex", "rate", rate], ["codex", "rpc", rate], ["antigravity", "grpc", quota],
  ["antigravity", "acp", rate], ["opencode", "acp", rate], ["claude-code", "claude", rate],
] as const) test(kind + " " + mode + "：私有档案切换、独立工作目录、冻结回执、一次通知、临时接管不改配置", async t => {
  const { runtime, ask, host, calls, store, files } = await cli(t, kind, { a: mode, b: "ok" });
  try {
    const before = runtime.view(), now = Date.now();
    const route = success(await ask());
    const view = runtime.view(), a = entry(view, "a"), b = entry(view, "b");
    assert.equal(a.cooldownReason, reason);
    assert(a.cooldownUntil && a.cooldownUntil >= now + 34000 && a.cooldownUntil <= Date.now() + 34000);
    assert.equal(route.accountScope, b.profileRef);
    assert.equal(route.accountGeneration, entry(before, "a").generation);
    assert.equal(view.revision, before.revision);
    assert.equal(b.generation, route.accountGeneration);
    assert(b.active && !a.active);
    const notifications = host.streamAfter(0).frames.filter(f => f.kind === "runtime.changed");
    assert.equal(notifications.length, 1);
    for (const f of notifications) assert.deepEqual(f, { seq: f.seq, kind: "runtime.changed", channel,
      runId: null, attempt: 0, missionId: null, messageId: null, text: "" });
    success(await ask(), "b", []);
    const rows = calls();
    assert.deepEqual(rows.map(x => x.account), ["a", "b", "b"]);
    assert.equal(new Set(rows.map(x => x.cwd)).size, 3);
    assert.notEqual(rows[0]!.home, rows[1]!.home);
    const reopened = createAccounts(store.instanceId, files).view();
    assert(entry(reopened, "b").active);
    assert.deepEqual([entry(reopened, "a").cooldownReason, entry(reopened, "a").cooldownUntil, entry(reopened, "a").quota?.source], [reason, a.cooldownUntil, "cache"]);
  } finally { await host.close(); }
});

for (const mode of ["other", "no-tools", "logged-out", "login"]) test("Codex 备用账号 " + mode + "：只用合格目录，认证失败不误标限额", async t => {
  const { runtime, host, ask, calls } = await cli(t, "codex", { a: "codex", b: mode, c: "ok" });
  try {
    for (const id of mode === "login" ? ["c"] : ["b", "c"])
      await runtime.cli.execute({ kind: "cli.probe", channel, accountId: id });
    const prior = calls().length;
    const tried = mode === "login" ? ["a", "b"] : ["a"];
    success(await ask(), "c", tried);
    assert.deepEqual(calls().slice(prior).map(r => r.account), [...tried, "c"]);
    assert.equal(entry(runtime.view(), "b").cooldownUntil, null);
    assert.equal(runtime.view().channels[0]?.models[0]?.capabilities.supportsImageInput, true);
  } finally { await host.close(); }
});

type Serve = (account: string, res: ServerResponse, body: Json) => void;
async function http(t: TestContext, serve: Serve, ids = ["a", "b"], kind: ApiChannelKind = "openai") {
  const seen: string[] = [];
  const mock = await server(t, (body, res, req) => {
    const key = req.headers.authorization ?? req.headers["x-api-key"] ?? req.headers["x-goog-api-key"];
    assert(typeof key === "string" && /^(?:Bearer )?offline-key-/.test(key));
    const account = key.split("-").at(-1)!;
    seen.push(account);
    serve(account, res, body);
  });
  const h = environment(t, { timeout: 3500 });
  const def = api(mock.url + (kind === "gemini" ? "/models/{model}:streamGenerateContent" : ""), kind);
  await register(h.runtime, def, ids);
  const policy = (autoFailover: boolean, order?: string[]) => h.runtime.change({
    kind: "channel.failover.set", channel, expectedRevision: h.runtime.view().revision, autoFailover, ...(order ? { order } : {}),
  });
  return { ...runner(h, h.runtime), seen, policy, def };
}
function reject(res: ServerResponse, status = 429, message = "insufficient_quota", retryAfter = "26") {
  res.writeHead(status, { "Content-Type": "application/json", "Retry-After": retryAfter });
  res.end(JSON.stringify({ error: { message: message + " " + secret, retry_after: 35 } }));
}
function reply(res: ServerResponse, kind: ApiChannelKind) {
  if (kind === "openai" || kind === "openai-compatible") return chatReply(res, "ok");
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(kind === "anthropic" ? { content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" } :
    kind === "gemini" ? { candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }] } :
    { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }] }));
}

for (const [kind, status, message, reason] of [
  ["openai", 429, "retry later", rate], ["openai-compatible", 429, "usage_limit", quota],
  ["openai-responses", 402, "out of credits", quota], ["anthropic", 529, "overloaded_error", rate],
  ["gemini", 403, "RESOURCE_EXHAUSTED", quota],
] as const) test(kind + " 直接 API：" + status + " 有界识别，Retry-After 头优先，成功后切成 B", async t => {
  const { runtime, host, ask, seen } = await http(t, (id, res) => id === "a" ? reject(res, status, message) : reply(res, kind),
    ["a", "b"], kind);
  try {
    const start = Date.now();
    success(await ask());
    const a = entry(runtime.view(), "a");
    assert.equal(a.cooldownReason, reason);
    assert(a.cooldownUntil && a.cooldownUntil >= start + 26000 && a.cooldownUntil <= Date.now() + 26000);
    success(await ask(), "b", []);
    assert.deepEqual(seen, ["a", "b", "b"]);
  } finally { await host.close(); }
});

test("SSE 错误事件、错误对象和 Responses 失败终帧在输出前允许换号", async t => {
  for (const mode of ["error", "plain", "body", "response.failed"]) {
    const { host, runtime, ask, seen } = await http(t, (id, res) => {
      if (id === "b") return chatReply(res, "ok");
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (mode === "plain") { res.end("event: error\ndata: usage limit " + secret + "\n\n"); return; }
      const error = { message: "usage limit " + secret, retryAfterMs: 12000 };
      if (mode === "error") res.write("event: error\n");
      event(res, mode === "error" ? error : mode === "body" ? { error } : { type: mode, response: { error } });
      res.end();
    });
    try {
      const now = Date.now();
      success(await ask());
      const a = entry(runtime.view(), "a");
      assert.equal(a.cooldownReason, quota);
      const ms = mode === "plain" ? DEFAULT_QUOTA_COOLDOWN_MS : 12000;
      assert(a.cooldownUntil && a.cooldownUntil >= now + ms && a.cooldownUntil <= Date.now() + ms);
      assert.deepEqual(seen, ["a", "b"]);
    } finally { await host.close(); }
  }
});

test("正文已发出后限流：保留原流、不在本轮重放；下一条消息跳过冷却号", async t => {
  const { runtime, ask, host, seen } = await http(t, (id, res) => {
    if (id === "b") return chatReply(res, "新消息");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    event(res, { choices: [{ delta: { content: "已收到一部分" } }] });
    event(res, { error: { code: 429, message: secret } });
    res.end();
  });
  try {
    const before = runtime.view().revision;
    failed(await ask(), rate);
    assert.deepEqual(host.streamAfter(0).frames.filter(f => f.kind === "delta").map(f => f.text), ["已收到一部分"]);
    assert.deepEqual(seen, ["a"]);
    assert.equal(runtime.view().revision, before);
    assert.equal(entry(runtime.view(), "a").cooldownReason, rate);
    success(await ask(), "b", []);
    assert.deepEqual(seen, ["a", "b"]);
    assert(entry(runtime.view(), "b").active);
  } finally { await host.close(); }
});

test("已进入工具网关后收到 429：工具回填只一次，禁止同轮重试", async t => {
  let calls = 0;
  const { seen, ask, host, runtime } = await http(t, (_id, res, body) => {
    const results = array(body.messages).map(obj).filter(row => row.role === "tool");
    if (!results.length) { calls++; return callTool(res, "department.view", {}); }
    assert.equal(results.length, 1);
    reject(res, 429, "rate_limit");
  });
  try {
    failed(await ask(undefined, true), rate);
    assert.deepEqual(seen, ["a", "a"]);
    assert.equal(calls, 1);
    assert.equal(entry(runtime.view(), "a").cooldownReason, rate);
  } finally { await host.close(); }
});

test("员工绑定先排空再切号，第二个独立目录能执行已授权工具并正常交付", async t => {
  let requests = 0;
  const { call, post, done } = await connected(t, { capability: "workspace.list", worker(goal, model, res, output) {
    requests++;
    if (requests === 1) reject(res);
    else if (!output.length) callTool(res, "workspace.list", {});
    else {
      assert.deepEqual(obj(output[0]).entries, []);
      callTool(res, "artifact.submit", { artifact: artifact(goal + "-" + model) }, "submit");
    }
    return true;
  } });
  ok(await call({ ...auth("b"), expectedRevision: 2 }));
  await post("员工重试");
  const mission = await done("员工重试");
  const tree = ok(await call({ kind: "mission.tree", missionId: mission.id }));
  const route = first(tree.outputs.filter(o => o.receipt.route.selected.model === "write")).receipt.route;
  assert.equal(route.accountId, "b");
  assert.deepEqual(route.failoverFrom, ["test"]);
  assert.equal(requests, 3);
});

test("自动切换关闭：只用首选；调整顺序后尊重新首选，校验排列并跨重开保留", async t => {
  const { runtime, host, ask, seen, policy, files, store, def } = await http(t,
    (id, res) => id === "a" ? reject(res) : chatReply(res, "ok"), ["a", "b", "c"]);
  try {
    await register(runtime, { ...def, id: "other" }, ["x", "y"]);
    const before = runtime.view();
    assert.deepEqual(before.failover, { loop: true, other: true });
    for (const order of [["a", "b"], ["a", "a", "c"], ["a", "b", "x"], ["a", "b", "c", "x"]])
      await assert.rejects(policy(false, order), /invalid_account_order/);
    assert.deepEqual(runtime.view(), before);
    const off = await policy(false, ["c", "b", "a"]);
    assert(!off.failover.loop);
    assert.deepEqual(off.accounts.map(a => a.id), ["c", "b", "a", "x", "y"]);
    assert.deepEqual(createAccounts(store.instanceId, files).view(), off);
    success(await ask(), "c", []);
    await policy(false, ["a", "c", "b"]);
    failed(await ask(), quota);
    failed(await ask(), quota);
    assert.deepEqual(seen, ["c", "a"]);
    assert.equal(entry(runtime.view(), "a").cooldownReason, quota);
    await policy(true);
    await runtime.change({ kind: "account.select", channel, accountId: "a", drain: "wait",
      expectedRevision: runtime.view().revision });
    assert.equal(entry(runtime.view(), "a").cooldownUntil, null);
    success(await ask(), "c");
    assert.deepEqual(seen, ["c", "a", "a", "c"]);
    assert(runtime.view().accounts.some(a => a.channel === "other" && a.id === "x" && a.active));
  } finally { await host.close(); }
});

test("同渠道耗尽不越界、不循环：保留最明确的错误，冷却全部命中不触网，按账号与整组解除", async t => {
  const { runtime, host, ask, seen, def } = await http(t, (id, res) =>
    reject(res, 429, id === "a" ? "quota_exceeded" : "throttled", id === "a" ? "26" : "0"));
  try {
    await register(runtime, { ...def, id: "other" }, ["x"]);
    const before = runtime.view();
    failed(await ask(), quota);
    // Quota exhaustion goes straight to the healthy standby. With no remaining standby,
    // a transient throttle retries four times on the last account and then stops.
    assert.deepEqual(seen, ["a", "b", "b", "b", "b", "b"]);
    assert.equal(entry(runtime.view(), "b").cooldownReason, rate);
    failed(await ask(), quota);
    assert.deepEqual(seen, ["a", "b", "b", "b", "b", "b"]);
    const cleared = runtime.clearCooldown(channel, "b");
    assert.equal(cleared.revision, before.revision);
    assert.equal(entry(cleared, "a").cooldownReason, quota);
    assert.equal(entry(cleared, "b").cooldownReason, null);
    const all = runtime.clearCooldown(channel);
    assert.deepEqual({ ...all, accounts: all.accounts.map((a, i) => ({ ...a, quota: before.accounts[i]!.quota })) }, before);
    assert.equal(entry(all, "a").quota?.state, "exhausted");
    assert.equal(entry(all, "b").quota?.state, "exhausted");
    assert.throws(() => runtime.clearCooldown(channel, "x"), /unknown_account/);
    assert.throws(() => runtime.clearCooldown("unknown"), /unknown_channel/);
  } finally { await host.close(); }
});

test("每条消息至多 16 个账号；认证失效不标冷却，混合失败保留限额原因", async t => {
  const ids = Array.from({ length: 18 }, (_, n) => "p" + n);
  const { runtime, host, ask, seen } = await http(t, (id, res) =>
    id === "p0" ? reject(res) : reject(res, 401, "unauthorized"), ids);
  try {
    failed(await ask(), quota);
    assert.deepEqual(seen, ids.slice(0, 16));
    assert.equal(runtime.view().accounts.filter(a => a.cooldownUntil !== null).length, 1);
  } finally { await host.close(); }
});

test("两轮并发：A 正常回调不被 B 成功承接打断；B 立即接管，租约代次不漂移", async t => {
  let held: ServerResponse | undefined;
  const { runtime, host, store, post, ask, seen } = await http(t, (id, res) => {
    if (!held) { held = res; return; }
    if (id === "a") reject(res); else chatReply(res, "ok");
  });
  try {
    const initial = runtime.view();
    const firstMessage = post("保持");
    await until(() => !!held);
    const second = post("同时");
    await until(() => store.getMessageResult(second.id).outputs.length > 0);
    success(store.getMessageResult(second.id));
    assert.equal(runtime.view().revision, initial.revision);
    assert(entry(runtime.view(), "b").active);
    assert.equal(first(store.getMessageResult(firstMessage.id).runs).state, "running");
    chatReply(held!, "正常结束");
    await host.whenIdle();
    const route = success(store.getMessageResult(firstMessage.id), "a", []);
    assert.equal(route.accountGeneration, entry(initial, "a").generation);
    success(await ask(), "b", []);
    assert(entry(runtime.view(), "b").active);
    assert.deepEqual(seen, ["a", "a", "b", "b"]);
  } finally { held?.destroy(); await host.close(); }
});

test("403、402 无限额信号时拒绝；529 归类上游暂不可用而不误读超限正文；卡住的 429 有小超时", async t => {
  let scenario = 0;
  const { ask, seen, runtime, host } = await http(t, (id, res) => {
    if (id === "b") return chatReply(res, "ok");
    if (scenario === 3) {
      res.writeHead(429);
      res.write("wait " + secret);
    } else {
      res.writeHead([403, 402, 529][scenario]!);
      res.end(secret + " ".repeat(8192) + "quota_exceeded");
    }
  });
  try {
    for (; scenario < 2; scenario++) {
      failed(await ask(), "provider_rejected");
      assert.equal(entry(runtime.view(), "a").cooldownReason, null);
    }
    // 529 without quota signal inside 8 KiB retries and fails over as upstream_unavailable (never quota_exhausted).
    scenario = 2;
    success(await ask());
    assert.equal(entry(runtime.view(), "a").cooldownReason, "upstream_unavailable");
    runtime.clearCooldown(channel);
    await runtime.change({ kind: "account.select", channel, accountId: "a", drain: "wait", expectedRevision: runtime.view().revision });
    seen.length = 0;
    scenario = 3;
    const now = Date.now();
    success(await ask());
    const a = entry(runtime.view(), "a");
    assert.equal(a.cooldownReason, rate);
    assert(a.cooldownUntil && a.cooldownUntil >= now + DEFAULT_RATE_LIMIT_COOLDOWN_MS);
    assert.deepEqual(seen, ["a", "b"]);
  } finally { await host.close(); }
});

test("接收错误体时中止，立即断开，不能借 429 切到下个档案", async t => {
  let pending = false, closed = false;
  const { host, seen, store, post, runtime } = await http(t, (_id, res) => {
    res.on("close", () => { closed = true; });
    res.writeHead(429);
    res.write(secret);
    pending = true;
  });
  const msg = post("中断");
  await until(() => pending);
  await host.close();
  await until(() => closed);
  const run = first(store.getMessageResult(msg.id).runs);
  assert.equal(run.state, "cancelled");
  assert(store.getEventsAfter(0).events.some(e => e.entityId === run.id && e.kind === "run.interrupted"));
  assert.deepEqual(seen, ["a"]);
  const cursor = host.streamAfter(0).watermark;
  runtime.clearCooldown(channel);
  assert.equal(host.streamAfter(cursor).frames.length, 0);
});

test("按不可变作用域冷却：到期自动隐藏，删后重建不继承，关开关后排除首选不走备用", async t => {
  const h = environment(t);
  await register(h.runtime, api("http://127.0.0.1:1"), ["a", "b"]);
  const pool = createAccounts(h.store.instanceId, h.files);
  const a = entry(pool.view(), "a");
  const b = entry(pool.view(), "b");
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  pool.markCooldown(channel, a.profileRef, quota, 0);
  pool.markCooldown(channel, b.profileRef, rate);
  assert.equal(entry(pool.view(), "a").cooldownUntil, now + 1000);
  assert.throws(() => pool.acquire(selection()), /quota_exhausted/);
  t.mock.timers.tick(1000);
  const { quota: expiredQuota, ...expired } = entry(pool.view(), "a");
  const { quota: initialQuota, ...initial } = a;
  assert.deepEqual([expired, initialQuota?.state, expiredQuota?.state], [initial, "unchecked", "exhausted"]);
  const lease = pool.acquire(selection());
  assert.equal(lease.entry.scope, a.profileRef);
  lease.release();
  pool.markCooldown(channel, a.profileRef, quota);
  assert.equal(entry(pool.view(), "a").cooldownUntil, Date.now() + DEFAULT_QUOTA_COOLDOWN_MS);
  const removed = await pool.change({ kind: "account.remove", channel, expectedRevision: pool.view().revision, accountId: "b" });
  const added = await pool.change({ ...auth("b"), expectedRevision: removed.revision });
  assert.notEqual(entry(added, "b").profileRef, b.profileRef);
  pool.markCooldown(channel, b.profileRef, rate);
  assert.equal(entry(pool.view(), "b").cooldownReason, null);
  await pool.change({ kind: "channel.failover.set", expectedRevision: added.revision, channel, autoFailover: false });
  assert.throws(() => pool.acquire(selection(), new Set([a.profileRef])), /account_unavailable/);
  assert(!pool.hasCandidate(selection(), new Set([a.profileRef])));
});

test("手动切号和维护期间不准入、不自动晋升；显式选中立刻清除冷却", async t => {
  const h = environment(t, { signedInCli: true });
  await register(h.runtime, { id: channel, kind: "codex", models: [model("chat", { requiresIsolatedHome: true })] }, ["a", "b"]);
  const pool = createAccounts(h.store.instanceId, h.files);
  const a = entry(pool.view(), "a"), b = entry(pool.view(), "b");
  const lease = pool.acquire(selection());
  pool.markCooldown(channel, a.profileRef, quota);
  const switching = pool.change({ kind: "account.select", channel, expectedRevision: pool.view().revision,
    accountId: "a", drain: "wait" });
  assert(!pool.hasCandidate(selection(), new Set()));
  lease.assertCurrent();
  lease.release();
  pool.promoteAccount(channel, b.profileRef);
  const selected = await switching;
  assert(entry(selected, "a").active);
  assert.equal(entry(selected, "a").cooldownReason, null);
  pool.promoteAccount(channel, b.profileRef, lease.generation);
  const lock = pool.reserve("codex");
  try {
    pool.promoteAccount(channel, b.profileRef);
    assert.throws(() => pool.acquire(selection()), /account_switching/);
    assert.deepEqual(pool.view(), selected);
  } finally { lock.release(); }
});

test("真实主台验签：空视图、配置修订、错误字段、清除通知、重开后的新旧回执", async t => {
  const f = fixture(t);
  const mock = await server(t, (_body, res, req) => {
    if (req.headers.authorization === "Bearer offline-key-a") reject(res);
    else chatReply(res, "ok");
  });
  const host = await startHost(f);
  const call = commandClient(host.bootstrap);
  const policy = { kind: "channel.failover.set" as const, channel, autoFailover: true, order: ["a", "b"], expectedRevision: 3 };
  const clear = { kind: "account.cooldown.clear" as const, channel };
  let message;
  try {
    assert.deepEqual(ok(await call({ kind: "runtime.view" })), {
      revision: 0, accounts: [], channels: [], proxies: [], failover: {},
    });
    ok(await call({ kind: "channel.put", channel: api(mock.url), expectedRevision: 0 }));
    ok(await call({ ...auth("a"), expectedRevision: 1 }));
    ok(await call({ ...auth("b"), expectedRevision: 2 }));
    assert.deepEqual(await call({ ...policy, order: ["b", "b"] }), { ok: false, code: "bad_request" });
    assert.deepEqual(await call({ ...clear, expectedRevision: 3 }), { ok: false, code: "bad_request" });
    assert.equal(ok(await call(policy)).revision, 4);
    assert.deepEqual(await call(policy), { ok: false, code: "conflict" });
    ok(await call({ kind: "company.initialize", setup }));
    message = ok(await call({ kind: "message.submit", message: { clientId: "multi", content: "你好" } }));
    const messageId = message.id;
    await poll(async () => ok(await call({ kind: "message.result", messageId })).outputs[0]);
    const v = ok(await call({ kind: "runtime.view" }));
    assert.equal(entry(v, "a").cooldownReason, quota);
    assert.equal(v.revision, 4);
    const cursor = ok(await call({ kind: "stream.after", cursor: 0 })).nextCursor;
    const fresh = ok(await call({ ...clear, accountId: "a" }));
    assert.equal(fresh.revision, v.revision);
    assert.equal(entry(fresh, "a").cooldownReason, null);
    assert.deepEqual(ok(await call(clear)), fresh);
    const frames = ok(await call({ kind: "stream.after", cursor })).frames;
    assert.deepEqual(frames.map(x => x.kind), ["runtime.changed", "runtime.changed"]);
  } finally { await host.close(); }
  const second = await startHost(f);
  try {
    const reload = commandClient(second.bootstrap);
    success(ok(await reload({ kind: "message.result", messageId: message.id })));
    assert(entry(ok(await reload({ kind: "runtime.view" })), "a").active);
  } finally { await second.close(); }
});

test("旧 SQLite 回执不补造新字段；伪造或重复账号审计拒绝入账", async t => {
  const mock = await server(t, (_body, res) => chatReply(res, "ok"));
  const h = environment(t);
  await register(h.runtime, api(mock.url), ["a"]);
  const { run, session, input } = turn(h);
  const result = await session.execute(input);
  const { accountId, ...old } = result.receipt.route;
  assert.equal(accountId, "a");
  const settle = (route: typeof result.receipt.route) => h.store.settleModelRun(run.id,
    { text: result.text, receipt: { ...result.receipt, route } }, { type: "finish" });
  rejects("bad_request", () => settle({ ...old, accountId: "arbitrary diagnostic" }));
  rejects("bad_request", () => settle({ ...old, accountId, failoverFrom: ["b", "b"] }));
  rejects("bad_request", () => settle({ ...old, accountId, failoverFrom: ["a"] }));
  settle(old);
  assert(run.target.kind === "chat");
  assert.deepEqual(first(h.store.getMessageResult(run.target.messageId).outputs).receipt.route, old);
});

test("岗位既不能注册也不能借工具网关调用两个主台命令，包括线名和全角别名", async t => {
  const { open } = await lab(t);
  const { ctx, run, role, call } = open("权限", ["workspace.list"]);
  const names = ["channel.failover.set", "account.cooldown.clear", "channel__failover__set",
    "account__cooldown__clear", "ａｃｃｏｕｎｔ．cooldown.clear"];
  const grants = allowedTools({ ...role, toolCaps: names }, run.target, names);
  for (const name of names) {
    assert.throws(() => installedTools([{ name, description: "替身", authorization: "read",
      inputSchema: { type: "object", properties: {} }, async execute() { assert.fail("owner only"); } }]), /Owner command/);
    assert(!grants.includes(name) && !ctx.toolWhitelist.includes(name));
    await assert.rejects(call(name), /tool_denied/);
  }
});

test("供应商头被动采集：精确冷却不过度延长，过期只复探同渠道账号", async t => {
  let headerTime = 0;
  const { runtime, host, ask, seen } = await http(t, (id, res, body) => {
    if (id === "a" && Object.keys(body).length === 0) {
      res.writeHead(200, { "Content-Type": "application/json", "X-RateLimit-Limit-Requests": "99", "X-RateLimit-Remaining-Requests": "43" });
      return res.end('{"object":"list","data":[]}');
    }
    if (id === "a") { headerTime = Date.now(); return reject(res, 429, "insufficient_quota", "2"); }
    return reply(res, "openai");
  });
  try {
    success(await ask());
    const a = entry(runtime.view(), "a");
    assert.equal(a.quota?.state, "exhausted");
    assert.equal(a.quota?.source, "response_header");
    assert(a.cooldownUntil && a.cooldownUntil >= headerTime + 1900 && a.cooldownUntil <= headerTime + 2200);
    assert.deepEqual(seen, ["a", "b"]);
    await until(() => entry(runtime.view(), "a").quota?.state === "available");
    const restored = entry(runtime.view(), "a");
    assert.equal(restored.cooldownUntil, null);
    assert.equal(restored.health, "healthy");
    assert.equal(restored.quota?.groups[0]?.buckets[0]?.remaining, 43);
    assert.deepEqual(seen, ["a", "b", "a"]);
  } finally { await host.close(); }
});

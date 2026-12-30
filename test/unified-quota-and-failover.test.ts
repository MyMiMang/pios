import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { commandClient } from "@pios/platform";
import { startHost } from "../apps/desktop/host.ts";
import { probeApiQuota, readApiQuota } from "../packages/runtime/src/api-quota.ts";
import { isProtectedLocalReference } from "../packages/pi-adapter/src/pi-tools-guard.ts";
import { createQuotaCache, quota } from "../packages/runtime/src/quota-cache.ts";
import { add, installed, samples } from "./runtime-cli-fixtures.ts";
import { api, ok, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";

const agy = "antigravity";

test("隔离 CLI profile 批量运行反重力额度查询并区分错误、超时、耗尽和离线账号", async t => {
  const { call, f, close } = await samples(t, { probeTimeouts: { totalMs: 12_000, agyUsageMs: 4_500 } });
  try {
    await installed(call, agy);
    await installed(call, "opencode");
    await installed(call, "muse");
    await add(call, "muse", "sub");
    for (const id of ["one", "two", "failed", "slow", "out"]) await add(call, agy, id);
    await add(call, "opencode", "ready");
    const before = ok(await call({ kind: "runtime.view" }));
    for (const a of before.accounts) {
      const profile = join(f.root, a.channel === agy ? "agy-acp" : "profiles", a.profileRef);
      mkdirSync(join(profile, "vendor"), { recursive: true, mode: 0o700 });
      if (a.id !== "out") writeFileSync(join(profile, "vendor", "test-signin"), "", { mode: 0o600 });
      if (a.id === "two") writeFileSync(join(profile, "usage-exhausted"), "");
      if (a.id === "failed") writeFileSync(join(profile, "usage-fail"), "");
      if (a.id === "slow") writeFileSync(join(profile, "usage-stall"), "");
    }
    const out = ok(await call({ kind: "runtime.quota.refresh" }));
    assert.equal(out.refreshedCount, 7);
    assert.equal(out.failedCount, 2);
    const recent = ok(await call({ kind: "stream.after", cursor: 0 }));
    assert(recent.frames.some(f => f.kind === "runtime.changed" && f.channel === agy));
    assert(recent.frames.some(f => f.kind === "cli.changed" && f.channelKind === agy));
    const statuses = out.cliStatus[agy].accounts;
    assert.equal(statuses[agy + ":one"]?.quotaState, "available");
    assert.equal(statuses[agy + ":two"]?.quotaState, "exhausted");
    assert(statuses[agy + ":two"]?.unifiedQuota?.groups.some(g => g.buckets.some(b => b.remainingPercent === 0 && b.resetAt)));
    assert.equal(statuses[agy + ":failed"]?.quotaState, "probe_failed");
    assert.match(statuses[agy + ":failed"]?.quotaReason ?? "", /可解析|失败/);
    assert.equal(statuses[agy + ":slow"]?.quotaState, "probe_failed");
    assert.equal(statuses[agy + ":slow"]?.error, "request_timeout");
    assert.match(statuses[agy + ":slow"]?.quotaReason ?? "", /超时/);
    assert.equal(statuses[agy + ":out"]?.quotaState, "logged_out");
    assert.equal(out.cliStatus.muse.accounts["muse:sub"]?.quotaState, "available");
    assert.equal(out.cliStatus.opencode.accounts["opencode:ready"]?.quotaState, "unsupported");
    for (const a of out.runtimeView.accounts.filter(a => a.channel === agy && a.id !== "out")) {
      assert.match(readFileSync(join(f.root, "agy-acp", a.profileRef, "observed"), "utf8"), /^usage --json$/m);
    }
  } finally { await close(); }
});

test("额度缓存过滤异常字符串、重启保留时间、损坏不阻止启动，运行文件受保护", async t => {
  const f = fixture(t);
  mkdirSync(f.root, { mode: 0o700 });
  const path = join(f.root, "quota-cache-v1.json");
  const cache = createQuotaCache({ load: () => null, save(contents) { writeFileSync(path, contents, { mode: 0o600 }); } });
  const scope = "a".repeat(64);
  cache.set(scope, { ...quota("available", "Bearer mock-credential", "active_probe", 42), tier: "ya29.fake",
    groups: [{ name: "https://fake:password@invalid.test", buckets: [] }],
    balance: { currency: "USD", amount: 0.7, label: "sk-fake" } });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(isProtectedLocalReference(path, f.root), true);
  const raw = readFileSync(path, "utf8");
  assert.doesNotMatch(raw, /mock-credential|ya29\.fake|invalid\.test|sk-fake/);
  const persisted = createQuotaCache({ load: () => JSON.parse(readFileSync(path, "utf8")), save() { assert.fail(); } });
  assert.equal(persisted.get(scope)?.source, "cache");
  assert.equal(persisted.get(scope)?.fetchedAt, 42);
  assert.equal(persisted.get(scope)?.balance?.amount, 0.7);
  writeFileSync(path, "{broken");
  assert.equal(createQuotaCache({ load: () => JSON.parse(readFileSync(path, "utf8")), save() { assert.fail(); } }).get(scope), undefined);
});

const now = Date.parse("2026-02-01T00:00:00Z");

test("统一 API 限流窗口：兼容响应头、Anthropic 精确重置、429 和额度错误", () => {
  const q = readApiQuota({ "x-ratelimit-limit-requests": "20", "x-ratelimit-remaining-requests": "0",
    "x-ratelimit-reset-requests": "1s250ms", "anthropic-ratelimit-input-tokens-limit": "100",
    "anthropic-ratelimit-input-tokens-remaining": "33", "anthropic-ratelimit-input-tokens-reset": new Date(now + 60_000).toISOString() }, 200, now);
  assert.equal(q.observation?.state, "exhausted");
  assert.equal(q.observation?.source, "response_header");
  assert.equal(q.retryAfterMs, 1250);
  assert.deepEqual(q.observation?.groups.flatMap(g => g.buckets.map(b => [b.remaining, b.limit, b.resetAt])),
    [[0, 20, new Date(now + 1250).toISOString()], [33, 100, new Date(now + 60_000).toISOString()]]);
  assert.equal(readApiQuota({ "retry-after": "0.5" }, 429, now).retryAfterMs, 500);
  assert.equal(readApiQuota({ "retry-after": new Date(now + 5_000).toUTCString() }, 403, now, true).retryAfterMs, 5000);
  const resetOnly = readApiQuota({ "x-ratelimit-reset-requests": "2s" }, 429, now);
  assert.equal(resetOnly.retryAfterMs, 2000);
  assert.equal(resetOnly.observation?.groups[0]?.buckets[0]?.resetAt, new Date(now + 2000).toISOString());
  const limitOnly = readApiQuota({ "x-ratelimit-limit-requests": "20" }, 200, now);
  assert.equal(limitOnly.observation?.state, "unsupported");
  assert.equal(limitOnly.observation?.groups[0]?.buckets[0]?.remainingPercent, null);
});

test("DeepSeek 官方余额结构与兼容 API 无额度接口均经回环真实请求", async t => {
  const seen: string[] = [];
  const { url } = await server(t, (_body, res, req) => {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization === "Bearer local-only", true);
    seen.push(req.url ?? "");
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/denied/v1/models") {
      res.writeHead(403, { "Retry-After": "2" });
      res.end('{"error":{"code":"insufficient_quota","message":"redact this body"}}');
      return;
    }
    res.end(req.url === "/user/balance" ? JSON.stringify({ is_available: true,
      balance_infos: [{ currency: "CNY", total_balance: "2.25", granted_balance: "0.25", topped_up_balance: "2" }] }) : '{"data":[]}');
  });
  const signal = new AbortController().signal;
  const deep = await probeApiQuota("openai", url + "/deepseek/v1", "local-only", null, signal);
  assert.equal(deep.observation.state, "available");
  assert.deepEqual(deep.observation.balance, { currency: "CNY", amount: 2.25, granted: 0.25, toppedUp: 2 });
  const generic = await probeApiQuota("openai", url + "/v1", "local-only", null, signal);
  assert.equal(generic.observation.state, "unsupported");
  assert.match(generic.observation.reason ?? "", /未提供官方余额接口/);
  assert.equal(generic.observation.balance, null);
  const denied = await probeApiQuota("openai", url + "/denied/v1", "local-only", null, signal);
  assert.equal(denied.observation.state, "exhausted");
  assert.equal(denied.retryAfterMs, 2000);
  assert.doesNotMatch(JSON.stringify(denied), /redact this body/);
  assert.deepEqual(seen, ["/user/balance", "/v1/models", "/denied/v1/models"]);
});

test("真实签名 IPC 配置账号、执行额度刷新并返回完整运行时投影", async t => {
  let requests = 0;
  const { url } = await server(t, (_body, res, req) => {
    assert.equal(req.url, "/v1/models");
    requests++;
    res.writeHead(401, { "content-type": "application/json" });
    res.end('{"error":"private upstream details"}');
  });
  const f = fixture(t);
  const host = await startHost(f);
  try {
    const call = commandClient(host.bootstrap);
    const put = ok(await call({ kind: "channel.put", channel: api(url + "/v1"), expectedRevision: 0 }));
    ok(await call({ kind: "account.put", expectedRevision: put.revision,
      account: { channel: "loop", id: "a", proxyId: null, auth: "api_key" }, secret: "fixture-only" }));
    const before = ok(await call({ kind: "runtime.view" }));
    assert.equal(before.accounts[0]?.quota.state, "unchecked");
    const cursor = ok(await call({ kind: "stream.after", cursor: 0 })).frames.at(-1)?.seq ?? 0;
    const result = ok(await call({ kind: "runtime.quota.refresh", channel: "loop", accountId: "a" }));
    assert(ok(await call({ kind: "stream.after", cursor })).frames.some(f => f.kind === "runtime.changed" && f.channel === "loop"));
    assert.equal(requests, 1);
    assert.equal(result.refreshedCount, 1);
    assert.equal(result.failedCount, 0);
    assert(result.cliStatus);
    for (const account of result.runtimeView.accounts) {
      assert.equal(typeof account.priority, "number");
      assert(account.health);
      assert(account.quota);
    }
    const [account] = result.runtimeView.accounts;
    assert.equal(account?.quota?.state, "logged_out");
    assert.equal(account?.health, "logged_out");
    assert.equal(JSON.stringify(result).includes("private upstream details"), false);
    assert.equal(JSON.stringify(result).includes("fixture-only"), false);
    const persisted = join(f.root, "quota-cache-v1.json");
    assert(existsSync(persisted));
    assert.equal(statSync(persisted).mode & 0o777, 0o600);
    assert.doesNotMatch(readFileSync(persisted, "utf8"), /fixture-only|private upstream details/);
  } finally { await host.close(); }
});


test("正在进行的 API 探测不能把旧账号代次的结果写入新凭据状态", async t => {
  const arrived = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { url } = await server(t, (_body, res) => {
    arrived.resolve();
    void release.promise.then(() => { res.writeHead(401); res.end('{}'); });
  });
  const host = await startHost(fixture(t));
  try {
    const call = commandClient(host.bootstrap);
    const put = ok(await call({ kind: "channel.put", channel: api(url + "/v1"), expectedRevision: 0 }));
    const account = { channel: "loop", id: "a", proxyId: null, auth: "api_key" } as const;
    const before = ok(await call({ kind: "account.put", expectedRevision: put.revision, account, secret: "old-fixture-only" }));
    const refresh = call({ kind: "runtime.quota.refresh" });
    await arrived.promise;
    ok(await call({ kind: "account.put", expectedRevision: before.revision, account, secret: "new-fixture-only" }));
    release.resolve();
    const result = ok(await refresh);
    assert.equal(result.refreshedCount, 0);
    assert.equal(result.runtimeView.accounts[0]?.quota.state, "unchecked");
  } finally { release.resolve(); await host.close(); }
});

test("自动复探若再次限流，下一次精确冷却到期仍会复探直至恢复", async t => {
  let requests = 0;
  const { url } = await server(t, (_body, res) => {
    requests++;
    if (requests < 3) {
      res.writeHead(429, { "X-RateLimit-Reset-Requests": "100ms" });
      res.end('{"error":{"code":"rate_limit_exceeded"}}');
    } else {
      res.writeHead(200, { "X-RateLimit-Limit-Requests": "5", "X-RateLimit-Remaining-Requests": "4" });
      res.end('{"data":[]}');
    }
  });
  const host = await startHost(fixture(t));
  try {
    const call = commandClient(host.bootstrap);
    const put = ok(await call({ kind: "channel.put", channel: api(url + "/v1"), expectedRevision: 0 }));
    ok(await call({ kind: "account.put", expectedRevision: put.revision,
      account: { channel: "loop", id: "a", proxyId: null, auth: "api_key" }, secret: "recovery-fixture-only" }));
    const [limited] = ok(await call({ kind: "runtime.quota.refresh" })).runtimeView.accounts;
    assert.equal(limited?.quota.state, "exhausted");
    assert(limited.quota.groups[0]?.buckets[0]?.resetAt);
    for (let i = 0; i < 80; i++) {
      const [account] = ok(await call({ kind: "runtime.view" })).accounts;
      if (account?.quota.state === "available") {
        assert.equal(requests, 3);
        assert.equal(account.health, "healthy");
        assert.equal(account.cooldownUntil, null);
        return;
      }
      await delay(25);
    }
    assert.fail("second cooldown did not recover");
  } finally { await host.close(); }
});

test("宿主重开恢复真实额度文件及精确冷却；不发隐式运行请求", async t => {
  let requests = 0;
  const { url } = await server(t, (_body, res) => {
    requests++;
    res.writeHead(429, { "Retry-After": "20", "X-RateLimit-Limit-Requests": "5", "X-RateLimit-Remaining-Requests": "0" });
    res.end('{"error":{"code":"insufficient_quota"}}');
  });
  const f = fixture(t);
  let host = await startHost(f);
  try {
    let call = commandClient(host.bootstrap);
    const put = ok(await call({ kind: "channel.put", channel: api(url + "/v1"), expectedRevision: 0 }));
    ok(await call({ kind: "account.put", expectedRevision: put.revision,
      account: { channel: "loop", id: "a", proxyId: null, auth: "api_key" }, secret: "restart-fixture-only" }));
    const current = ok(await call({ kind: "runtime.quota.refresh" })).runtimeView.accounts[0];
    assert.equal(current?.quota?.state, "exhausted");
    assert(current?.cooldownUntil);
    await host.close();
    host = await startHost(f);
    call = commandClient(host.bootstrap);
    const restored = ok(await call({ kind: "runtime.view" })).accounts[0];
    assert.equal(restored?.quota?.source, "cache");
    assert.equal(restored?.quota?.fetchedAt, current.quota?.fetchedAt);
    assert.equal(restored?.cooldownUntil, current.cooldownUntil);
    assert.equal(restored?.health, "cooldown");
    assert.equal(requests, 1);
  } finally { await host.close(); }
});

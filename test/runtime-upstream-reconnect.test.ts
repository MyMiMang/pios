import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { MessageId } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { DEFAULT_UPSTREAM_COOLDOWN_MS } from "../packages/runtime/src/failover.ts";
import { startHost } from "../apps/desktop/host.ts";
import { first, profile } from "./company-support.ts";
import { api, callTool, chatReply, configure, environment, event, model, ok, selection, server, turn, until } from "./runtime-support.ts";
import { fixture } from "./support.ts";

const channel = "loop";
const secret = "upstream-canary-secret-xyz";
const setup = { executive: profile("总经理", selection()), allowedModels: [{ provider: channel, model: "chat" }] };

test("首轮 502（含上游拒绝/暂不可用）、503 与连接重置自动重连成功；已吐字断流与 400 绝不重连", async t => {
  // 1a) Two 502 errors with upstream_error JSON then 200 success; calls === 1 and no secret leakage.
  let hits = 0;
  const mock1 = await server(t, (_body, res) => {
    hits++;
    if (hits === 1) {
      res.writeHead(502, { "Content-Type": "application/json", "Retry-After": "0" });
      res.end(JSON.stringify({ message: "Upstream access forbidden, please contact administrator " + secret, type: "upstream_error" }));
      return;
    }
    if (hits === 2) {
      res.writeHead(502, { "Content-Type": "application/json", "Retry-After": "0" });
      res.end(JSON.stringify({ message: "Upstream service temporarily unavailable", type: "upstream_error" }));
      return;
    }
    chatReply(res, "恢复成功");
  });
  const h1 = environment(t);
  await configure(h1.runtime, api(mock1.url));
  const t1 = turn(h1);
  const res1 = await t1.session.execute(t1.input);
  assert.equal(hits, 3);
  assert.equal(res1.text, "恢复成功");
  assert.equal(res1.receipt.calls, 1);

  // 1b) 503 + ECONNRESET socket destroy then 200 success.
  let hits2 = 0;
  const mock2 = await server(t, (_body, res) => {
    hits2++;
    if (hits2 === 1) { res.writeHead(503); res.end("unavailable"); return; }
    if (hits2 === 2) { res.socket?.destroy(); return; }
    chatReply(res, "闪断恢复");
  });
  const h2 = environment(t);
  await configure(h2.runtime, api(mock2.url));
  const t2 = turn(h2);
  const res2 = await t2.session.execute(t2.input);
  assert.equal(hits2, 3);
  assert.equal(res2.text, "闪断恢复");
  assert.equal(res2.receipt.calls, 1);

  // 1c) Partial delta emitted before mid-stream disconnect must NEVER retry or splice duplicate text.
  let hits3 = 0;
  const mock3 = await server(t, (_body, res) => {
    hits3++;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    event(res, { model: "echo", choices: [{ delta: { content: "半截正文" }, finish_reason: null }] });
    setTimeout(() => res.socket?.destroy(), 20);
  });
  const h3 = environment(t);
  await configure(h3.runtime, api(mock3.url));
  const t3 = turn(h3);
  const chunks: string[] = [];
  await assert.rejects(t3.session.execute({ ...t3.input, onDelta(s) { chunks.push(s); } }), /incomplete_stream|transport_failed/);
  assert.equal(hits3, 1);
  assert.deepEqual(chunks, ["半截正文"]);

  // 1d) Non-transient 400 must never retry.
  let hits4 = 0;
  const mock4 = await server(t, (_body, res) => {
    hits4++;
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "invalid_request" } }));
  });
  const h4 = environment(t);
  await configure(h4.runtime, api(mock4.url));
  const t4 = turn(h4);
  await assert.rejects(t4.session.execute(t4.input), /provider_rejected/);
  assert.equal(hits4, 1);
});

test("多步工具调用中途遇 502 自动重连成功，且前序已执行工具严格零重放", async t => {
  let reqCount = 0;
  let toolExecCount = 0;
  const mock = await server(t, (body, res) => {
    reqCount++;
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const hasToolResult = msgs.some((m: unknown) => !!m && typeof m === "object" && (m as Record<string, unknown>).role === "tool");
    if (!hasToolResult) {
      callTool(res, "department.view", {}, "tool-step-1");
      return;
    }
    // Second logical turn hits 502 twice before succeeding on 3rd attempt.
    if (reqCount <= 3) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Upstream service temporarily unavailable", type: "upstream_error" }));
      return;
    }
    chatReply(res, "两步完成");
  });
  const h = environment(t);
  await configure(h.runtime, api(mock.url));
  const t0 = turn(h, selection(), ["department.view"]);
  const out = await t0.session.execute({
    ...t0.input,
    async invoke() {
      toolExecCount++;
      return { value: { departments: [] } };
    },
  });
  assert.equal(out.text, "两步完成");
  assert.equal(out.receipt.calls, 2);
  assert.equal(reqCount, 4); // turn 1 (1 req) + turn 2 (2x 502 + 1x 200)
  assert.equal(toolExecCount, 1); // Strictly zero replay of already-executed tool!
});

test("原账号四次有界重试后切同模型备用账号；故障账号进入 60s 冷却且可清除", async t => {
  const seen: string[] = [];
  const mock = await server(t, (_body, res, req) => {
    const auth = String(req.headers.authorization ?? "");
    const id = auth.includes("key-a") ? "a" : "b";
    seen.push(id);
    if (id === "a") {
      // Shorten the test's backoffs, but omit Retry-After on exhaustion to exercise the default cooldown.
      res.writeHead(502, { "Content-Type": "application/json", ...(seen.length < 5 ? { "Retry-After": "0" } : {}) });
      res.end(JSON.stringify({ message: "Upstream access forbidden " + secret, type: "upstream_error" }));
      return;
    }
    chatReply(res, "备用账号答复");
  });
  const f = fixture(t);
  const host = await startHost(f);
  try {
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(mock.url, "openai", [model("chat")]) }));
    ok(await call({ kind: "account.put", expectedRevision: 1,
      account: { channel, id: "a", auth: "api_key", proxyId: null }, secret: "key-a" }));
    ok(await call({ kind: "account.put", expectedRevision: 2,
      account: { channel, id: "b", auth: "api_key", proxyId: null }, secret: "key-b" }));
    ok(await call({ kind: "company.initialize", setup }));

    const before = Date.now();
    const msg = ok(await call({ kind: "message.submit", message: { clientId: "failover-502", content: "问状态" } }));
    let cursor = 0;
    for (let i = 0; i < 40; i++) {
      const page = ok(await call({ kind: "stream.after", cursor, waitMs: 500 }));
      cursor = page.nextCursor;
      if (page.frames.some(frame => frame.kind === "settled" && frame.messageId === msg.id)) break;
    }
    const result = ok(await call({ kind: "message.result", messageId: msg.id }));
    assert.equal(first(result.runs).state, "succeeded");
    assert.equal(first(result.outputs).text, "备用账号答复");
    assert.equal(first(result.outputs).receipt.route.accountId, "b");
    assert.deepEqual(first(result.outputs).receipt.route.failoverFrom, ["a"]);
    assert.deepEqual(seen, ["a", "a", "a", "a", "a", "b"]);
    assert(!JSON.stringify(result).includes(secret));

    const rv = ok(await call({ kind: "runtime.view" }));
    const after = Date.now();
    const accA = first(rv.accounts.filter(a => a.id === "a"));
    assert.equal(accA.cooldownReason, "upstream_unavailable");
    assert(accA.cooldownUntil !== null && accA.cooldownUntil >= before + DEFAULT_UPSTREAM_COOLDOWN_MS &&
      accA.cooldownUntil <= after + DEFAULT_UPSTREAM_COOLDOWN_MS);

    const cleared = ok(await call({ kind: "account.cooldown.clear", channel, accountId: "a" }));
    const accAfter = first(cleared.accounts.filter(a => a.id === "a"));
    assert.equal(accAfter.cooldownReason, null);
    assert.equal(accAfter.cooldownUntil, null);
  } finally { await host.close(); }
});

test("单账号与全渠道持续 502 有界停止无死循环", async t => {
  const seen: string[] = [];
  const mock = await server(t, (_body, res, req) => {
    const id = String(req.headers.authorization ?? "").includes("key-a") ? "a" : "b";
    seen.push(id);
    res.writeHead(502, { "Content-Type": "application/json", "Retry-After": "0" });
    res.end(JSON.stringify({ message: "Upstream service temporarily unavailable", type: "upstream_error" }));
  });
  const f = fixture(t);
  const host = await startHost(f);
  try {
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(mock.url, "openai", [model("chat")]) }));
    ok(await call({ kind: "account.put", expectedRevision: 1,
      account: { channel, id: "a", auth: "api_key", proxyId: null }, secret: "key-a" }));
    ok(await call({ kind: "company.initialize", setup }));

    const waitSettled = async (messageId: MessageId) => {
      let cursor = 0;
      for (let i = 0; i < 40; i++) {
        const page = ok(await call({ kind: "stream.after", cursor, waitMs: 500 }));
        cursor = page.nextCursor;
        if (page.frames.some(frame => frame.kind === "settled" && frame.messageId === messageId)) break;
      }
      return ok(await call({ kind: "message.result", messageId }));
    };

    const m1 = ok(await call({ kind: "message.submit", message: { clientId: "single-502", content: "问单号" } }));
    const r1 = await waitSettled(m1.id);
    assert.equal(first(r1.runs).state, "failed");
    assert.equal(first(r1.runs).failureKey, "upstream_unavailable");
    assert.deepEqual(seen, Array(5).fill("a"));

    // Both failing accounts may be tried once with four transport retries each.
    ok(await call({ kind: "account.cooldown.clear", channel }));
    ok(await call({ kind: "account.put", expectedRevision: 2,
      account: { channel, id: "b", auth: "api_key", proxyId: null }, secret: "key-b" }));
    seen.length = 0;
    const m2 = ok(await call({ kind: "message.submit", message: { clientId: "all-502", content: "问全渠道" } }));
    const r2 = await waitSettled(m2.id);
    assert.equal(first(r2.runs).state, "failed");
    assert.deepEqual(seen, [...Array(5).fill("a"), ...Array(5).fill("b")]);
  } finally { await host.close(); }
});

test("固定代理不可达或 407 绝不重试也绝不绕过代理直连目标（含开切号时）", async t => {
  let directHits = 0;
  const target = await server(t, (_body, res) => { directHits++; chatReply(res, "forbidden-direct"); });
  let proxyHits = 0;
  const proxy407 = await server(t, (_body, res) => {
    proxyHits++;
    res.writeHead(407, { "Proxy-Authenticate": "Basic" }).end();
  });
  // Direct HTTP proxy returning 407: must fail immediately with proxy_unavailable, 0 direct hits, 1 proxy hit.
  const h = environment(t);
  await h.runtime.change({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "p407", url: proxy407.url } });
  await configure(h.runtime, api(target.url + "/v1/chat"), "p407");
  const t1 = turn(h);
  await assert.rejects(t1.session.execute(t1.input), /proxy_unavailable/);
  assert.equal(proxyHits, 1);
  assert.equal(directHits, 0);

  // Dead proxy with a second direct backup account and autoFailover ON must STILL never bypass proxy via failover.
  const deadProxy = await server(t, () => assert.fail("unreachable"));
  const closed = once(deadProxy.h, "close");
  deadProxy.h.close();
  await closed;

  const f = fixture(t);
  const host = await startHost(f);
  try {
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "dead", url: deadProxy.url } }));
    ok(await call({ kind: "channel.put", expectedRevision: 1, channel: api(target.url + "/v1/chat", "openai", [model("chat")]) }));
    ok(await call({ kind: "account.put", expectedRevision: 2,
      account: { channel, id: "a", auth: "api_key", proxyId: "dead" }, secret: "key-a" }));
    ok(await call({ kind: "account.put", expectedRevision: 3,
      account: { channel, id: "b", auth: "api_key", proxyId: null }, secret: "key-b" }));
    ok(await call({ kind: "company.initialize", setup }));

    const m = ok(await call({ kind: "message.submit", message: { clientId: "proxy-guard", content: "问代理" } }));
    let cursor = 0;
    for (let i = 0; i < 30; i++) {
      const page = ok(await call({ kind: "stream.after", cursor, waitMs: 500 }));
      cursor = page.nextCursor;
      if (page.frames.some(frame => frame.kind === "settled" && frame.messageId === m.id)) break;
    }
    const result = ok(await call({ kind: "message.result", messageId: m.id }));
    assert.equal(first(result.runs).state, "failed");
    assert.equal(first(result.runs).failureKey, "proxy_unavailable");
    assert.equal(directHits, 0);
  } finally { await host.close(); }
});

test("取消信号在退避等待期间立即中断，不再发出下一次 HTTP 请求", async t => {
  let hits = 0;
  const mock = await server(t, (_body, res) => {
    hits++;
    res.writeHead(502, { "Content-Type": "application/json", "Retry-After": "5" });
    res.end(JSON.stringify({ message: "Upstream service temporarily unavailable", type: "upstream_error" }));
  });
  const h = environment(t);
  await configure(h.runtime, api(mock.url));
  const t0 = turn(h);
  const started = performance.now();
  const running = t0.session.execute(t0.input);
  await until(() => hits === 1);
  await sleep(30);
  t0.controller.abort();
  await assert.rejects(running);
  const elapsed = performance.now() - started;
  assert(elapsed < 1500, "Abort during Retry-After backoff took too long: " + elapsed + "ms");
  await sleep(100);
  assert.equal(hits, 1);
});

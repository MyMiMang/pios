import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { createCatalog, createRunSession, effectiveThinkingLevels } from "@pios/runtime";
import { api, array, callTool, chatReply, configure, environment, event, model, obj, selection, server, turn, until,
  type Json } from "./runtime-support.ts";

test("真实 SSE：分段工具 JSON、回填、UTF-8 分片、被选/已发/回显与真实用量，尝试不可伪造或重放", async t => {
  let calls = 0;
  const mock = await server(t, (body, res, req) => {
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.headers.authorization, "Bearer local-only");
    assert.equal(body.service_tier, "priority");
    assert.equal(body.reasoning_effort, "high");
    assert.equal(body.stream, true);
    const messages = array(body.messages);
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    if (!calls++) {
      assert.equal(messages.length, 2);
      const tool = obj(obj(array(body.tools)[0]).function);
      assert.equal(tool.name, "department__view");
      event(res, { model: "wire-revision", choices: [{ delta: { tool_calls: [
        { index: 0, id: "r1", function: { name: tool.name, arguments: "{" } },
      ] } }] });
      event(res, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "}" } }] }, finish_reason: "tool_calls" }] });
    } else {
      assert.equal(obj(messages.at(-1)).tool_call_id, "r1");
      assert.deepEqual(JSON.parse(String(obj(messages.at(-1)).content)), { departments: 0 });
      const chunk = Buffer.from(': keepalive\r\n\r\ndata: {"choices":\r\ndata: [{"delta":{"content":"派司"}}]}\r\n\r\n');
      const split = chunk.indexOf(Buffer.from("派")) + 1;
      res.write(chunk.subarray(0, split));
      res.write(chunk.subarray(split));
      event(res, { model: "wire-revision", service_tier: "priority",
        choices: [{ delta: { content: "收到" }, finish_reason: "stop" }] });
    }
    event(res, { choices: [], usage: { prompt_tokens: 11, completion_tokens: 4 } });
    res.end("data: [DONE]\n\n");
  });
  const h = environment(t);
  await configure(h.runtime, api(mock.url + "/v1/chat/completions", "openai",
    [model("chat", { supportsFast: true, exactThinkingLevels: ["high"] })]));
  const config = selection({ fast: true, thinking: "high" });
  const { session, input, run } = turn(h, config, ["department.view"]);
  const chunks: string[] = [];
  assert(Object.isFrozen(session.context) && Object.isFrozen(session.context.role.toolCaps));
  assert.throws(() => createRunSession({ ...session.context }), /unissued/);
  assert.throws(() => createRunSession(session.context), /unissued/);
  const result = await session.execute({ ...input, onDelta: d => chunks.push(d), async invoke(ctx, name, args) {
    assert.equal(ctx.runId, run.id);
    assert.equal(ctx.execSessionId, run.execSessionId);
    assert.equal(name, "department.view");
    assert.deepEqual(args, {});
    return { value: { departments: 0 } };
  } });
  assert.deepEqual(chunks, ["派司", "收到"]);
  assert.equal(result.text, "派司收到");
  assert.equal(result.receipt.calls, 2);
  assert.equal(result.receipt.route.providerReportedModel, "wire-revision");
  assert.deepEqual(result.receipt.route.fast, { requested: true, dispatched: true, observed: "unconfirmed" });
  assert.equal(result.receipt.observations.length, 2);
  assert.equal(result.receipt.observations[1]?.fast.observed, "unconfirmed");
  assert.deepEqual(result.receipt.usage, { inputTokens: 22, outputTokens: 8 });
  await assert.rejects(session.execute(input), /already_used/);
});

test("兼容 API 不把 HTTP 成功当加速；Fast 关闭不注入，标准回显与未知明确区分", async t => {
  for (const [enabled, tier, observed] of [[true, "default", "standard"], [true, null, "unconfirmed"],
    [false, "fast", "fast"], [true, "priority", "fast"]] as const) {
    const mock = await server(t, (body, res) => {
      assert.equal(body.service_tier, enabled ? "priority" : undefined);
      assert.equal(body.stream, false);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ service_tier: tier, choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }));
    });
    const h = environment(t);
    await configure(h.runtime, api(mock.url, "openai-compatible", [model("chat", { supportsFast: true, supportsStreaming: false })]));
    const { session, input } = turn(h, selection({ fast: enabled }));
    const got = await session.execute(input);
    assert.deepEqual(got.receipt.route.fast, { requested: enabled, dispatched: enabled, observed });
    assert.equal(got.receipt.usage.inputTokens, null);
  }
});

test("真实 HTTP 请求收到 AbortSignal 或到期立即断流；半个工具调用、重定向和异常绝不重试", async t => {
  let started = 0, disconnected = 0;
  const mock = await server(t, (_body, res, req) => {
    started++;
    if (req.url === "/redirect") { res.writeHead(302, { Location: "/again" }); res.end(); return; }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    event(res, { choices: [{ delta: { tool_calls: [{ id: "q", function: { name: "department__view", arguments: "{}" } }] } }] });
    if (req.url === "/partial") { res.end(); return; }
    res.on("close", () => disconnected++);
  });
  for (const path of ["stop", "timeout", "partial", "redirect"]) {
    const h = environment(t, { timeout: path === "timeout" ? 250 : 4000 });
    await configure(h.runtime, api(mock.url + "/" + path));
    const { session, input, controller } = turn(h, selection(), ["department.view"]);
    let invoked = false;
    const task = session.execute({ ...input, async invoke() { invoked = true; return { value: false }; } });
    const rejected = assert.rejects(task, /AbortError|timeout|incomplete|rejected/);
    if (path === "stop") { await until(() => started === 1); controller.abort(); }
    await rejected;
    assert.equal(invoked, false);
  }
  await until(() => disconnected === 2);
  assert.equal(started, 4);
});

test("Anthropic、Gemini、Responses：真实分协议 SSE、工具回填、原生签名和终态校验", async t => {
  for (const protocol of ["anthropic", "gemini", "openai-responses"] as const) {
    let called = 0;
    const fake = await server(t, (body, res, req) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const again = !!called++;
      const name = "department__view";
      if (again) assert.match(JSON.stringify(body), /confirmed/);
      if (protocol === "anthropic") {
        assert.equal(req.headers["x-api-key"], "local-only");
        event(res, { type: "message_start", message: { model: "returned", usage: { input_tokens: 2 } } });
        if (!again) {
          event(res, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "call", name, input: {} } });
          event(res, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{}" } });
        } else event(res, { type: "content_block_start", index: 0, content_block: { type: "text", text: "好" } });
        event(res, { type: "message_delta", delta: { stop_reason: again ? "end_turn" : "tool_use" }, usage: { output_tokens: 1 } });
        event(res, { type: "message_stop" });
      } else if (protocol === "gemini") {
        assert.equal(req.headers["x-goog-api-key"], "local-only");
        assert.equal(req.url, "/models/chat:streamGenerateContent?alt=sse");
        const tools = obj(array(body.tools)[0]);
        const schema = obj(array(tools.functionDeclarations)[0]);
        assert.deepEqual(schema.parametersJsonSchema, { type: "object" });
        assert.equal(schema.parameters, undefined);
        if (again) assert.match(JSON.stringify(body), /opaque/);
        const part = again ? { text: "好" } : { functionCall: { name, args: {} }, thoughtSignature: "opaque" };
        event(res, { candidates: [{ content: { parts: [part] }, finishReason: "STOP" }],
          modelVersion: "returned", usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1 } });
      } else {
        assert.equal(body.store, false);
        event(res, { type: "response.created", response: { service_tier: "priority" } });
        if (again) event(res, { type: "response.output_text.delta", delta: "好" });
        const output = again ? [] : [{ type: "function_call", name, call_id: "call", arguments: "{}" }];
        event(res, { type: "response.completed", response: { status: "completed", output, model: "returned",
          usage: { input_tokens: 2, output_tokens: 1 } } });
      }
      res.end();
    });
    const h = environment(t);
    const endpoint = protocol === "gemini" ? fake.url + "/models/{model}:streamGenerateContent" : fake.url;
    await configure(h.runtime, api(endpoint, protocol));
    const { session, input } = turn(h, selection(), ["department.view"]);
    const output = await session.execute({ ...input, async invoke() { return { value: "confirmed" }; } });
    assert.equal(output.text, "好");
    assert.equal(output.receipt.route.providerReportedModel, "returned");
    assert.equal(output.receipt.route.fast.observed, "unconfirmed");
    assert.deepEqual(output.receipt.usage, { inputTokens: 4, outputTokens: 2 });
    assert.equal(called, 2);
  }
});

test("固定代理强绑定：仅代理收到请求、失联硬停、配置持久化、渠道换地址不可转走旧密钥", async t => {
  let direct = 0;
  const destination = await server(t, (_body, res) => { direct++; chatReply(res, "wrong"); });
  const proxy = await server(t, (_body, res, req) => {
    assert.equal(req.url, destination.url + "/mock");
    assert.equal(req.headers.host, new URL(destination.url).host);
    chatReply(res, "through");
  });
  const h = environment(t);
  const r = h.runtime;
  await r.change({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "fixed", url: proxy.url } });
  await configure(r, api(destination.url + "/mock"), "fixed");
  assert(!JSON.stringify(r.view()).includes("local-only"));
  await assert.rejects(r.change({ kind: "proxy.remove", expectedRevision: 3, proxyId: "fixed" }), /bound_proxy/);
  await assert.rejects(r.change({ kind: "channel.put", expectedRevision: 3, channel: api(proxy.url) }), /immutable_channel/);
  const one = turn(h);
  assert.equal((await one.session.execute(one.input)).text, "through");
  const closed = once(proxy.h, "close");
  proxy.h.close();
  await closed;
  const two = turn(h);
  await assert.rejects(two.session.execute(two.input), /proxy_unavailable/);
  assert.equal(direct, 0);
  const settings = obj(h.files.load());
  assert.equal(settings.instanceId, h.store.instanceId);
  assert.equal(obj(obj(array(settings.accounts)[0]).profile).proxyId, "fixed");
});

test("注册、桥接、调用：未授予的管理工具、嵌套伪造身份、越权函数均止于宿主之前", async t => {
  const forbidden = [{ tool: "role.configure", args: {} }, { tool: "department.view", args: { nested: { runId: "forged" } } }];
  for (const item of forbidden) {
    const mock = await server(t, (_body, res) => callTool(res, item.tool, item.args));
    const h = environment(t);
    await configure(h.runtime, api(mock.url));
    assert.throws(() => turn(h, selection(), ["staffing.assign"]), /tool_denied/);
    const { session, input } = turn(h, selection(), ["department.view"]);
    let called = 0;
    await assert.rejects(session.execute({ ...input, async invoke() { called++; return { value: "bad" }; } }), /denied|forged/);
    assert.equal(called, 0);
  }
});

test("Responses 只信完整终帧，不信 created 的请求回声；工具多轮混合档保留逐次回执", async t => {
  for (const [first, last, expected] of [["priority", "priority", "fast"], ["default", "default", "standard"],
    ["default", "fast", "unconfirmed"], [null, null, "unconfirmed"]] as const) {
    let turnNumber = 0;
    const provider = await server(t, (body, res) => {
      assert.equal(body.service_tier, "priority");
      const previous = turnNumber++;
      res.writeHead(200, { "content-type": "text/event-stream" });
      event(res, { type: "response.created", response: { service_tier: "priority" } });
      event(res, { type: previous ? "response.done" : "response.completed", response: {
        model: "verified", status: "completed", service_tier: previous ? last : first,
        output: previous ? [{ type: "message", content: [{ type: "output_text", text: "核对完毕" }] }] :
          [{ type: "function_call", name: "department__view", call_id: "turn", arguments: "{}" }],
        usage: previous ? { input_tokens: 2, output_tokens: 4 } : { input_tokens: 1 },
      } });
      res.end();
    });
    const h = environment(t);
    await configure(h.runtime, api(provider.url, "openai-responses", [model("chat", { supportsFast: true })]));
    const { session, input } = turn(h, selection({ fast: true }), ["department.view"]);
    const result = await session.execute(input);
    assert.equal(result.receipt.route.fast.observed, expected);
    assert.equal(result.receipt.usage.inputTokens, 3);
    assert.equal(result.receipt.usage.outputTokens, null);
    assert.equal(result.receipt.observations.at(-1)?.usage.outputTokens, 4);
    assert.equal(result.receipt.calls, 2);
  }
});

test("HTTPS 固定出口：CONNECT 被拒绝时不发业务正文、账号凭证，也不向目标直连", async t => {
  let direct = 0;
  const destination = await server(t, () => assert.fail("No fallback requests"));
  destination.h.on("connection", () => direct++);
  const proxy = await server(t, () => assert.fail("Expected CONNECT, not a POST"));
  const attempts: { method: string | undefined; url: string | undefined; bytes: number; credentials: boolean }[] = [];
  proxy.h.on("connect", (req, socket, head) => {
    attempts.push({ method: req.method, url: req.url, bytes: head.length, credentials: !!req.headers.authorization });
    socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  });
  const h = environment(t, { timeout: 1500 });
  await h.runtime.change({ kind: "proxy.put", expectedRevision: 0, proxy: { id: "p", url: proxy.url } });
  await configure(h.runtime, api(destination.url.replace("http:", "https:") + "/v1/responses", "openai-responses"), "p");
  const { session, input } = turn(h);
  await assert.rejects(session.execute(input), /proxy_unavailable/);
  assert.deepEqual(attempts, [{ method: "CONNECT", url: new URL(destination.url).host, bytes: 0, credentials: false }]);
  assert.equal(direct, 0);
});

test("SSE 自报整包类型不能冒充 Fast 终态，只有真整包回显能确认服务档", async t => {
  const mock = await server(t, (_body, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("event: json\n");
    event(res, { service_tier: "priority", choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] });
    res.end("data: [DONE]\n\n");
  });
  const h = environment(t);
  await configure(h.runtime, api(mock.url, "openai", [model("chat", { supportsFast: true })]));
  const { session, input } = turn(h, selection({ fast: true }));
  assert.equal((await session.execute(input)).receipt.route.fast.observed, "unconfirmed");
});

test("等待切号必须覆盖最终账本接收窗口：旧尝试先结算，新账号后放行；取消分支禁止结算", async t => {
  let waiting: import("node:http").ServerResponse | undefined;
  const mock = await server(t, (_body, res) => { waiting = res; });
  const h = environment(t);
  const r = h.runtime;
  await configure(r, api(mock.url));
  await r.change({ kind: "account.put", expectedRevision: 2,
    account: { channel: "loop", id: "two", auth: "api_key", proxyId: null }, secret: "test-two" });
  const old = turn(h);
  const events: string[] = [];
  const result = old.session.execute({ ...old.input, accept(receipt) {
    const profile = r.view().accounts.find(a => a.active)!;
    assert.equal(profile.id, "one");
    assert.equal(profile.generation, receipt.receipt.route.accountGeneration);
    events.push("accepted");
  } });
  await until(() => !!waiting);
  const changed = r.change({ kind: "account.select", channel: "loop", accountId: "two", drain: "wait", expectedRevision: 3 })
    .then(() => events.push("switched"));
  assert.throws(() => r.capabilities(selection()), /switching/);
  chatReply(waiting!, "ok");
  await Promise.all([result, changed]);
  assert.deepEqual(events, ["accepted", "switched"]);
  waiting = undefined;
  const current = turn(h);
  const aborted = assert.rejects(current.session.execute({ ...current.input, accept() { events.push("late"); } }));
  await until(() => !!waiting);
  await r.change({ kind: "account.select", channel: "loop", accountId: "one", drain: "cancel", expectedRevision: 4 });
  await aborted;
  assert.deepEqual(events, ["accepted", "switched"]);
});

test("流式正文的 type 不能冒充整包 Responses 或 Anthropic 的终态证据", async t => {
  for (const kind of ["openai-responses", "anthropic"] as const) {
    const mock = await server(t, (_body, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const text = { type: "output_text", text: "not a committed turn" };
      event(res, { type: "json", service_tier: "priority", status: "completed",
        output: [{ type: "message", content: [text] }], stop_reason: "end_turn",
        content: [{ type: "text", text: "not a committed turn" }] });
      res.end();
    });
    const h = environment(t);
    await configure(h.runtime, api(mock.url, kind));
    const { session, input } = turn(h);
    const deltas: string[] = [];
    await assert.rejects(session.execute({ ...input, onDelta(s) { deltas.push(s); } }), /invalid_frame|incomplete_stream/);
    assert.deepEqual(deltas, []);
  }
});

test("API/中转渠道未声明 exactThinkingLevels 时按协议回退标准思考档；显式列表与 CLI 渠道保持严格校验", async t => {
  const standards = [
    ["openai-compatible", ["low", "medium", "high", "xhigh"]],
    ["openai", ["low", "medium", "high", "xhigh"]],
    ["openai-responses", ["low", "medium", "high", "xhigh"]],
    ["anthropic", ["low", "medium", "high", "max"]],
    ["gemini", ["minimal", "low", "medium", "high"]],
  ] as const;
  for (const [kind, levels] of standards) {
    assert.deepEqual(effectiveThinkingLevels(kind, []), levels);
    const endpoint = kind === "gemini"
      ? "http://127.0.0.1:3000/models/{model}:streamGenerateContent"
      : "http://127.0.0.1:3000/v1/chat/completions";
    const cat = createCatalog([api(endpoint, kind, [model("chat")])]);
    for (const level of levels) {
      const solved = cat.solve(selection({ thinking: level }));
      assert.equal(solved.sent.thinking, level);
      assert.deepEqual(solved.capabilities.exactThinkingLevels, []);
    }
    assert.equal(cat.solve(selection({ thinking: null })).sent.thinking, null);
    const allowed: readonly string[] = levels;
    for (const bad of ["ultra", "persistent", "bogus", "minimal", "xhigh", "max"]) {
      if (allowed.includes(bad)) continue;
      assert.throws(() => cat.solve(selection({ thinking: bad })), /stale_thinking/);
    }
  }

  const bodies: Json[] = [];
  const mock = await server(t, (body, res) => {
    bodies.push(body);
    chatReply(res, "ok");
  });
  for (const thinking of ["xhigh", null] as const) {
    const h = environment(t);
    await configure(h.runtime, api(mock.url, "openai-compatible", [model("chat")]));
    assert.deepEqual(h.runtime.view().channels[0]!.models[0]!.capabilities.exactThinkingLevels, []);
    assert.deepEqual(h.runtime.staffingOptions([{ provider: "loop", model: "chat" }])[0]!.exactThinkingLevels,
      ["low", "medium", "high", "xhigh"]);
    const { session, input } = turn(h, selection({ thinking }));
    assert.equal((await session.execute(input)).text, "ok");
  }
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0]!.reasoning_effort, "xhigh");
  assert.equal(Object.hasOwn(bodies[1]!, "reasoning_effort"), false);

  assert.deepEqual(effectiveThinkingLevels("openai-compatible", ["high"]), ["high"]);
  const explicit = environment(t);
  await configure(explicit.runtime, api(mock.url, "openai-compatible", [model("chat", { exactThinkingLevels: ["high"] })]));
  assert.deepEqual(explicit.runtime.staffingOptions([{ provider: "loop", model: "chat" }])[0]!.exactThinkingLevels, ["high"]);
  assert.deepEqual(explicit.runtime.capabilities(selection({ thinking: "high" })).exactThinkingLevels, ["high"]);
  assert.throws(() => explicit.runtime.capabilities(selection({ thinking: "low" })), /stale_thinking/);

  for (const kind of ["antigravity", "codex", "claude-code", "opencode"] as const) {
    assert.deepEqual(effectiveThinkingLevels(kind, []), []);
    const cliChannel = { id: "loop", kind, models: [model("chat", { requiresIsolatedHome: true, nativeExecution: true })] };
    assert.throws(() => createCatalog([cliChannel]).solve(selection({ thinking: "high" })), /stale_thinking/);
    const cliEnv = environment(t);
    await configure(cliEnv.runtime, cliChannel);
    assert.deepEqual(cliEnv.runtime.staffingOptions([{ provider: "loop", model: "chat" }])[0]!.exactThinkingLevels, []);
  }
});

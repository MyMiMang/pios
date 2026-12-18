import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { SegmentId } from "@pios/contracts";
import { acquireWriter, commandClient } from "@pios/platform";
import { createPiSessionStore } from "../packages/pi-adapter/src/index.ts";
import { readTurn } from "../packages/runtime/src/api-response.ts";
import type { AdapterIO } from "../packages/runtime/src/index.ts";
import { startHost } from "../apps/desktop/host.ts";
import { profile } from "./company-support.ts";
import { api, array, callTool, chatReply, event, model, obj, ok, selection, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

const execSetup = {
  executive: profile("派司", selection()),
  allowedModels: [{ provider: "loop", model: "chat" }],
};

test("OpenAI-compat SSE 与非流式 reasoning_content：精准捕获、绝不泄露可见输出，且多轮工具回传完整保留", async t => {
  // Part A: Streaming SSE
  {
    let closeHost: (() => Promise<void>) | undefined;
    t.after(async () => { await closeHost?.(); });
    const f = fixture(t);
    const wsDir = join(f.testBase, "ws-sse");
    mkdirSync(wsDir, { recursive: true });
    writeFileSync(join(wsDir, "sample.txt"), "ok\n");

    const receivedBodies: Record<string, unknown>[] = [];
    let reqCount = 0;
    const mock = await server(t, (body, res) => {
      receivedBodies.push(body);
      reqCount++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (reqCount === 1) {
        event(res, { model: "deepseek-flash", choices: [{ delta: { reasoning_content: "先检查文件列表；" }, finish_reason: null }] });
        event(res, { model: "deepseek-flash", choices: [{ delta: { reasoning_content: "再调用 pi__ls。" }, finish_reason: null }] });
        event(res, {
          model: "deepseek-flash",
          choices: [{
            delta: { tool_calls: [{ index: 0, id: "tc_1", type: "function", function: { name: "pi__ls", arguments: "{}" } }] },
            finish_reason: "tool_calls",
          }],
        });
        res.end("data: [DONE]\n\n");
        return;
      }
      event(res, { model: "deepseek-flash", choices: [{ delta: { reasoning_content: "内部总结，不可外露" }, finish_reason: null }] });
      event(res, { model: "deepseek-flash", choices: [{ delta: { content: "最终结论：已列出工作区。" }, finish_reason: "stop" }] });
      res.end("data: [DONE]\n\n");
    });

    const host = await startHost(f);
    closeHost = host.close;
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "workspace.dir.set", path: wsDir }));
    const ch = ok(await call({
      kind: "channel.put",
      channel: api(mock.url, "openai-compatible", [model("chat")]),
      expectedRevision: 0,
    }));
    ok(await call({
      kind: "account.put", expectedRevision: ch.revision,
      account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key",
    }));
    ok(await call({ kind: "company.initialize", setup: execSetup }));

    const msg = ok(await call({ kind: "message.submit", message: { clientId: "ds-sse-1", content: "看看目录" } }));
    const out = await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0]);
    assert.equal(out.text, "最终结论：已列出工作区。");
    assert(!out.text.includes("先检查文件列表") && !out.text.includes("内部总结"));

    const stream = JSON.stringify(ok(await call({ kind: "stream.after", cursor: 0, limit: 200 })));
    assert(!stream.includes("先检查文件列表") && !stream.includes("内部总结"));

    assert.equal(receivedBodies.length, 2);
    const secondMsgs = array(receivedBodies[1]!.messages).map(obj);
    const assistantTurn = secondMsgs.find(m => m.role === "assistant" && Array.isArray(m.tool_calls));
    assert(assistantTurn, "expected assistant tool_calls message on turn 2");
    assert.equal(assistantTurn.reasoning_content, "先检查文件列表；再调用 pi__ls。");
  }

  // Part B: Non-streaming JSON response
  {
    let closeHost: (() => Promise<void>) | undefined;
    t.after(async () => { await closeHost?.(); });
    const f = fixture(t);
    const wsDir = join(f.testBase, "ws-json");
    mkdirSync(wsDir, { recursive: true });
    writeFileSync(join(wsDir, "item.txt"), "v\n");

    const receivedBodies: Record<string, unknown>[] = [];
    let reqCount = 0;
    const mock = await server(t, (body, res) => {
      receivedBodies.push(body);
      reqCount++;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (reqCount === 1) {
        res.end(JSON.stringify({
          model: "deepseek-reasoner",
          choices: [{
            message: {
              role: "assistant",
              content: null,
              reasoning_content: "非流式内部思考过程",
              tool_calls: [{ id: "tc_ns_1", type: "function", function: { name: "pi__ls", arguments: "" } }],
            },
            finish_reason: "stop",
          }],
        }));
        return;
      }
      res.end(JSON.stringify({
        model: "deepseek-reasoner",
        choices: [{
          message: { role: "assistant", reasoning_content: "最终不可见思考", content: "非流式回复通过" },
          finish_reason: "stop",
        }],
      }));
    });

    const host = await startHost(f);
    closeHost = host.close;
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "workspace.dir.set", path: wsDir }));
    const ch = ok(await call({
      kind: "channel.put",
      channel: api(mock.url, "openai-compatible", [model("chat", { supportsStreaming: false })]),
      expectedRevision: 0,
    }));
    ok(await call({
      kind: "account.put", expectedRevision: ch.revision,
      account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key",
    }));
    ok(await call({ kind: "company.initialize", setup: execSetup }));

    const msg = ok(await call({ kind: "message.submit", message: { clientId: "ds-json-1", content: "非流式检查" } }));
    const out = await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0]);
    assert.equal(out.text, "非流式回复通过");
    assert(!out.text.includes("非流式内部思考过程") && !out.text.includes("最终不可见思考"));

    const secondMsgs = array(receivedBodies[1]!.messages).map(obj);
    const assistantTurn = secondMsgs.find(m => m.role === "assistant" && Array.isArray(m.tool_calls));
    assert.equal(assistantTurn?.reasoning_content, "非流式内部思考过程");
  }
});

test("OpenAI-compat 网关容错（tool_calls + finish_reason:stop、续片省略 function、零参空串）与非法边界严格拒绝", async t => {
  // Part A: Tolerates stop finish_reason with tool_calls, chunk omitting function, and empty arguments
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);
  const wsDir = join(f.testBase, "ws-compat");
  mkdirSync(wsDir, { recursive: true });
  writeFileSync(join(wsDir, "flag.txt"), "yes\n");

  let reqCount = 0;
  const mock = await server(t, (body, res) => {
    reqCount++;
    if (reqCount === 1) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      event(res, {
        model: "deepseek-flash",
        choices: [{
          delta: { tool_calls: [{ index: 0, id: "tc_zero", type: "function", function: { name: "pi__ls", arguments: "" } }] },
          finish_reason: null,
        }],
      });
      // Subsequent chunk omits `function` entirely and closes with `finish_reason: "stop"`.
      event(res, {
        model: "deepseek-flash",
        choices: [{ delta: { tool_calls: [{ index: 0 }] }, finish_reason: "stop" }],
      });
      res.end("data: [DONE]\n\n");
      return;
    }
    const msgs = array(body.messages).map(obj);
    const toolMsg = msgs.find(m => m.role === "tool");
    assert(String(toolMsg?.content ?? "").includes("flag.txt"));
    chatReply(res, "网关容错成功");
  });

  const host = await startHost(f);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "workspace.dir.set", path: wsDir }));
  const ch = ok(await call({
    kind: "channel.put",
    channel: api(mock.url, "openai-compatible", [model("chat")]),
    expectedRevision: 0,
  }));
  ok(await call({
    kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key",
  }));
  ok(await call({ kind: "company.initialize", setup: execSetup }));

  const msg = ok(await call({ kind: "message.submit", message: { clientId: "compat-1", content: "列出目录" } }));
  const out = await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0]);
  assert.equal(out.text, "网关容错成功");

  // Part B: Strict rejections in readTurn
  const fakeIo = {
    account: { channel: { kind: "openai-compatible" } },
    assertLive() {},
    delta() {},
  } as unknown as AdapterIO;

  const emptyToolStop = readTurn(fakeIo, 0);
  emptyToolStop.push("message", { choices: [{ delta: { content: "hi" }, finish_reason: "tool_calls" }] });
  assert.throws(() => emptyToolStop.finish(), /invalid_tool_stop/);

  const badJson = readTurn(fakeIo, 0);
  badJson.push("message", {
    choices: [{
      delta: { tool_calls: [{ index: 0, id: "tc_bad", function: { name: "pi__ls", arguments: "{broken" } }] },
      finish_reason: "tool_calls",
    }],
  });
  assert.throws(() => badJson.finish(), /malformed_response/);
});

test("超大工具返回值（> 48 KiB）在回填 continueDialog 前截断至 ≤ 32 KiB，且会话摘要过滤伪工具归档行", async t => {
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);
  const wsDir = join(f.testBase, "ws-big");
  mkdirSync(wsDir, { recursive: true });
  const middle = "这是一段用于测试超大工具返回安全截断的长日志内容-0123456789\n".repeat(595);
  const bigContent = "HEAD_MARKER_BEGIN\n" + middle + "TAIL_MARKER_END\n";
  assert(Buffer.byteLength(bigContent, "utf8") > 48 * 1024 && Buffer.byteLength(bigContent, "utf8") < 50 * 1024);
  writeFileSync(join(wsDir, "big.txt"), bigContent, "utf8");

  let observedToolPayload = "";
  let reqCount = 0;
  const mock = await server(t, (body, res) => {
    reqCount++;
    if (reqCount === 1) {
      callTool(res, "pi.read", { path: "big.txt", limit: 2000 }, "big-r1");
      return;
    }
    const msgs = array(body.messages).map(obj);
    const toolMsg = msgs.find(m => m.role === "tool");
    observedToolPayload = String(toolMsg?.content ?? "");
    chatReply(res, "大文件截断已处理");
  });

  const host = await startHost(f);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "workspace.dir.set", path: wsDir }));
  const ch = ok(await call({
    kind: "channel.put",
    channel: api(mock.url, "openai-compatible", [model("chat")]),
    expectedRevision: 0,
  }));
  ok(await call({
    kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key",
  }));
  ok(await call({ kind: "company.initialize", setup: execSetup }));

  const msg = ok(await call({ kind: "message.submit", message: { clientId: "big-1", content: "读大文件" } }));
  const out = await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0]);
  assert.equal(out.text, "大文件截断已处理");
  assert(observedToolPayload.length > 0);
  assert(Buffer.byteLength(observedToolPayload, "utf8") <= 32_768,
    "tool result must be clamped to <= 32_768 UTF-8 bytes, got " + Buffer.byteLength(observedToolPayload, "utf8"));
  assert(observedToolPayload.includes("HEAD_MARKER_BEGIN"));
  assert(observedToolPayload.includes("TAIL_MARKER_END"));
  assert(observedToolPayload.includes("输出过长已截断"));
  assert(!observedToolPayload.includes("\uFFFD"), "UTF-8 truncation must not split multi-byte characters");

  // Verify historySummary filters pseudo-tool archived lines cleanly
  const f2 = fixture(t);
  const writer = acquireWriter(f2);
  t.after(() => writer.close());
  const sessions = createPiSessionStore(writer);
  const seg = "seg-clean-test" as SegmentId;
  sessions.create(seg, "清洗测试");
  sessions.recordTurn(seg, "帮我查日志", [
    "真实结论第一行",
    "[Archived tool records: history_read] • bash(...) -> ok #abc",
    "调用参数原文：#abc",
    "等待你的回复，你可以考虑是否需要继续调用工具。",
    "真实结论第二行",
  ].join("\n"), { appendJsonl: true });
  const summary = sessions.historySummary(seg);
  assert(summary.includes("真实结论第一行") && summary.includes("真实结论第二行"));
  assert(!summary.includes("[Archived tool records"));
  assert(!summary.includes("调用参数原文"));
  assert(!summary.includes("你可以考虑是否需要继续调用工具"));
});

test("伪工具归档文本自动触发有界 1 次纠偏并完成真实工具调用；持续输出伪文本时绝不死循环", async t => {
  const pseudoReply = [
    "[Archived tool records: history_read]",
    "• bash(ls) -> ok #9f12a3",
    "调用参数原文：#9f12a3",
    "等待你的回复，你可以考虑是否需要继续调用工具。",
  ].join("\n");

  // Part A: Self-corrects on retry #1 and invokes real tool
  {
    let closeHost: (() => Promise<void>) | undefined;
    t.after(async () => { await closeHost?.(); });
    const f = fixture(t);
    const wsDir = join(f.testBase, "ws-retry-ok");
    mkdirSync(wsDir, { recursive: true });
    writeFileSync(join(wsDir, "proof.txt"), "real-proof\n");

    let reqCount = 0;
    let sawCorrectionPrompt = false;
    let sawRealToolOutput = false;
    const mock = await server(t, (body, res) => {
      reqCount++;
      const msgs = array(body.messages).map(obj);
      if (reqCount === 1) {
        chatReply(res, pseudoReply);
        return;
      }
      if (reqCount === 2) {
        sawCorrectionPrompt = msgs.some(m => m.role === "user" && String(m.content).includes("并未真正调用工具"));
        callTool(res, "pi.ls", {}, "real-ls-1");
        return;
      }
      sawRealToolOutput = msgs.some(m => m.role === "tool" && String(m.content).includes("proof.txt"));
      chatReply(res, "已通过真实工具核对到 proof.txt");
    });

    const host = await startHost(f);
    closeHost = host.close;
    const call = commandClient(host.bootstrap);
    ok(await call({ kind: "workspace.dir.set", path: wsDir }));
    const ch = ok(await call({
      kind: "channel.put",
      channel: api(mock.url, "openai-compatible", [model("chat")]),
      expectedRevision: 0,
    }));
    ok(await call({
      kind: "account.put", expectedRevision: ch.revision,
      account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key",
    }));
    ok(await call({ kind: "company.initialize", setup: execSetup }));

    const msg = ok(await call({ kind: "message.submit", message: { clientId: "pseudo-ok", content: "核对工作区文件" } }));
    const out = await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0]);
    assert.equal(reqCount, 3);
    assert.equal(sawCorrectionPrompt, true);
    assert.equal(sawRealToolOutput, true);
    assert(out.text.includes("已通过真实工具核对到 proof.txt"));
  }

  // Part B: Never loops infinitely when model keeps outputting pseudo-tool text
  {
    let closeHost: (() => Promise<void>) | undefined;
    t.after(async () => { await closeHost?.(); });
    const f = fixture(t);

    let reqCount = 0;
    const mock = await server(t, (_body, res) => {
      reqCount++;
      chatReply(res, pseudoReply);
    });

    const host = await startHost(f);
    closeHost = host.close;
    const call = commandClient(host.bootstrap);
    const ch = ok(await call({
      kind: "channel.put",
      channel: api(mock.url, "openai-compatible", [model("chat")]),
      expectedRevision: 0,
    }));
    ok(await call({
      kind: "account.put", expectedRevision: ch.revision,
      account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key",
    }));
    ok(await call({ kind: "company.initialize", setup: execSetup }));

    const msg = ok(await call({ kind: "message.submit", message: { clientId: "pseudo-bound", content: "检查项目" } }));
    await poll(async () => ok(await call({ kind: "message.result", messageId: msg.id })).outputs[0]);
    assert.equal(reqCount, 2, "pseudo-tool retry must be strictly bounded to at most 1 retry (2 requests total)");
  }
});

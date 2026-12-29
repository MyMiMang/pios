import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer as createNetServer, Socket } from "node:net";
import { RuntimeError, allowedTools } from "@pios/runtime";
import { receive } from "../packages/runtime/src/transport.ts";
import { AGY_MAX_CHARS, toolSchemaChars } from "../packages/runtime/src/protocol.ts";
import { trimAgyChatPrompt } from "../apps/desktop/brief.ts";
import { createGateway, type ActiveAttempt } from "../apps/desktop/gateway.ts";
import { definitions, installedTools } from "../apps/desktop/tool-definitions.ts";
import { first, instruction, profile } from "./company-support.ts";
import { lab } from "./tools-support.ts";
import { api, chatReply, configure, environment, event, model, selection, server, turn } from "./runtime-support.ts";

const receiveBody = { model: "chat", messages: [{ role: "user", content: "phase2" }], stream: true };

async function collect(resource: string, timeout: number | { firstByteMs: number; idleMs: number }) {
  const events: unknown[] = [];
  const prior = process.env.PIOS_OFFLINE;
  process.env.PIOS_OFFLINE = "0";
  try {
    for await (const item of receive(resource, null, {}, receiveBody, new AbortController().signal, timeout)) events.push(item);
    return events;
  } finally {
    if (prior === undefined) delete process.env.PIOS_OFFLINE;
    else process.env.PIOS_OFFLINE = prior;
  }
}

test("传输层配置 TCP 保活/NoDelay，200 头后的首包预算与 SSE 心跳独立生效", async t => {
  let keepAlive = 0;
  let noDelay = 0;
  const oldKeepAlive = Socket.prototype.setKeepAlive;
  const oldNoDelay = Socket.prototype.setNoDelay;
  Socket.prototype.setKeepAlive = function (this: Socket, ...args: unknown[]) {
    const enabled = args[0];
    const delay = args[1];
    if (enabled === true && delay === 15_000) keepAlive++;
    return Reflect.apply(oldKeepAlive, this, args) as Socket;
  } as typeof Socket.prototype.setKeepAlive;
  Socket.prototype.setNoDelay = function (enabled?: boolean) {
    if (enabled === true) noDelay++;
    return oldNoDelay.call(this, enabled);
  };
  const mock = await server(t, (_body, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    setTimeout(() => res.write(": ping\n\n"), 50);
    setTimeout(() => res.write(": keepalive\n\n"), 130);
    setTimeout(() => {
      event(res, { choices: [{ delta: { content: "收到" }, finish_reason: "stop" }] });
      res.end("data: [DONE]\n\n");
    }, 210);
  });
  try {
    const result = await collect(mock.url, { firstByteMs: 120, idleMs: 140 });
    assert(result.length >= 1);
    assert.equal(keepAlive > 0, true);
    assert.equal(noDelay > 0, true);
  } finally {
    Socket.prototype.setKeepAlive = oldKeepAlive;
    Socket.prototype.setNoDelay = oldNoDelay;
  }
});

test("响应头后首包仍受 firstByteMs 约束，首个字节后才切换 idleMs", async t => {
  const mock = await server(t, (_body, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    setTimeout(() => res.end("data: [DONE]\n\n"), 90);
  });
  await assert.rejects(
    async () => { await collect(mock.url, { firstByteMs: 30, idleMs: 200 }); },
    (error: unknown) => error instanceof RuntimeError && error.reason === "request_timeout",
  );
});

test("连接重置与上游暂不可用只重试有界次数；未吐出工具副作用且成功后不重放", async t => {
  let resetHits = 0;
  const resetMock = await server(t, (_body, res) => {
    resetHits++;
    if (resetHits === 1) { res.socket?.destroy(); return; }
    chatReply(res, "重连成功");
  });
  const resetEnv = environment(t);
  await configure(resetEnv.runtime, api(resetMock.url, "openai", [model("chat")]));
  const resetTurn = turn(resetEnv, selection(), []);
  const resetResult = await resetTurn.session.execute(resetTurn.input);
  assert.equal(resetResult.text, "重连成功");
  assert.equal(resetHits, 2);

  let upstreamHits = 0;
  const upstreamMock = await server(t, (_body, res) => {
    upstreamHits++;
    if (upstreamHits < 3) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ type: "upstream_error", message: "temporary" }));
      return;
    }
    chatReply(res, "上游恢复");
  });
  const upstreamEnv = environment(t);
  await configure(upstreamEnv.runtime, api(upstreamMock.url, "openai", [model("chat")]));
  const upstreamTurn = turn(upstreamEnv, selection(), []);
  const upstreamResult = await upstreamTurn.session.execute(upstreamTurn.input);
  assert.equal(upstreamResult.text, "上游恢复");
  assert.equal(upstreamHits, 3);
});

test("固定代理不可用时归类 proxy_unavailable，目标端零请求且不绕过代理", async t => {
  let targetHits = 0;
  const target = await server(t, (_body, res) => { targetHits++; chatReply(res, "不应直连"); });
  const listener = createNetServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => resolve());
  });
  const address = listener.address();
  assert(address && typeof address !== "string");
  const proxy = `http://127.0.0.1:${address.port}`;
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  const prior = process.env.PIOS_OFFLINE;
  process.env.PIOS_OFFLINE = "0";
  try {
    const events: unknown[] = [];
    for await (const item of receive(target.url, proxy, {}, receiveBody, new AbortController().signal, 200)) events.push(item);
    assert.fail(`unexpected events ${events.length}`);
  } catch (error: unknown) {
    assert(error instanceof RuntimeError);
    assert.equal(error.reason, "proxy_unavailable");
  } finally {
    if (prior === undefined) delete process.env.PIOS_OFFLINE;
    else process.env.PIOS_OFFLINE = prior;
  }
  assert.equal(targetHits, 0);
});

test("Antigravity 简报按真实工具定义扣减字符；长历史可裁剪，硬约束不可丢弃", () => {
  const system = "安全规则".repeat(300);
  const payload = {
    request: "任务".repeat(500),
    conversationHistory: "历史😀".repeat(12_000),
    importedFiles: [1, 2, 3].map(index => ({ id: `file-${index}`, name: `附件-${index}`, content: "正文甲乙😀".repeat(12_000) })),
    materials: [1, 2, 3].map(index => ({ title: `材料-${index}`, preview: "预览".repeat(2_000) })),
    project: { id: "mission", title: "项目", goal: "目标", description: "冗余".repeat(10_000), hardConstraints: ["不得越权"] },
    team: [1, 2, 3].map(index => ({ id: `dept-${index}`, name: "部门".repeat(2_000), charter: "说明".repeat(2_000), employees: [] })),
    progress: { children: [1, 2, 3].map(index => ({ id: `task-${index}`, title: "任务".repeat(2_000), state: "review" })) },
  };
  const tools = Array.from({ length: 24 }, (_, i) => ({ name: `pi.tool${i}`, description: "能力说明".repeat(200),
    inputSchema: { type: "object", properties: { path: { type: "string" } } } }));
  const serialized = trimAgyChatPrompt(system, payload, tools);
  const toolChars = toolSchemaChars(tools);
  assert(toolChars > 18_000);
  assert(system.length + 1 + serialized.length + toolChars <= AGY_MAX_CHARS);
  assert(system.length + 1 + trimAgyChatPrompt(system, payload).length + toolChars > AGY_MAX_CHARS);
  const parsed = JSON.parse(serialized) as Record<string, unknown>;
  assert.equal(Array.isArray(parsed.importedFiles), true);
  assert.equal(Array.isArray(parsed.materials), true);

  const fixed = { project: { hardConstraints: [""] } };
  const room = AGY_MAX_CHARS - system.length - 1 - toolChars - JSON.stringify(fixed).length;
  fixed.project.hardConstraints[0] = "x".repeat(room);
  assert.equal(trimAgyChatPrompt(system, fixed, tools), JSON.stringify(fixed));
  fixed.project.hardConstraints[0] += "x";
  assert.throws(() => trimAgyChatPrompt(system, fixed, tools),
    (error: unknown) => error instanceof RuntimeError && error.reason === "context_budget_exceeded");
});

test("artifact.read 按责任树分页、UTF-8 安全切片并保护二进制；大成品复核必须先读", async t => {
  const h = await lab(t);
  const worker = h.open("成品验收", ["artifact.read"]);
  const text = "甲😀乙中".repeat(3_000);
  const large = h.s.submitArtifact(worker.run.id, { title: "大文本", kind: "deliverable", mediaType: "text/plain", content: text });
  h.s.verifyArtifact(large.id, { level: "checked" });
  let offset = 0;
  let joined = "";
  for (;;) {
    const page = await worker.call("artifact.read", { id: large.id, offsetBytes: offset, maxBytes: 256 });
    assert.equal(page.binary, false);
    joined += String(page.content);
    if (!page.hasMore) break;
    assert(Number(page.nextOffsetBytes) > offset);
    offset = Number(page.nextOffsetBytes);
  }
  assert.equal(joined, text);

  const binary = h.s.submitArtifact(worker.run.id, {
    title: "二进制", kind: "deliverable", mediaType: "application/octet-stream", content: new Uint8Array([0, 1, 2, 255]),
  });
  h.s.verifyArtifact(binary.id, { level: "checked" });
  const binaryPage = await worker.call("artifact.read", { id: binary.id });
  assert.equal(binaryPage.binary, true);
  assert.equal(binaryPage.content, "");

  const foreignMessage = h.s.submitMessage({ clientId: "foreign-project", content: "另一项目" });
  const foreignChat = h.s.startRun({ kind: "chat", messageId: foreignMessage.id });
  const foreignRoot = h.s.openMission(foreignChat.id, {
    title: "另一项目", goal: "另一项目", hardConstraints: [],
    acceptance: [{ id: "facts", check: "验证", requirement: "准确" }],
    assignments: [{ department: { name: "外部部", kind: "standing", charter: "外部",
      head: profile("外主管", selection({ model: "chat" })) }, task: instruction("外部任务") }],
  });
  const foreignTask = first(h.s.getMissionTree(foreignRoot.id).tasks);
  const foreignHead = h.s.startRun({ kind: "task", taskId: foreignTask.id, expectedRev: 1, expectedEpoch: 1 });
  const foreign = h.s.submitArtifact(foreignHead.id, {
    title: "越权", kind: "deliverable", mediaType: "text/plain", content: "secret",
  });
  h.s.verifyArtifact(foreign.id, { level: "checked" });
  await assert.rejects(worker.call("artifact.read", { id: foreign.id }), /Artifact outside scope/);

  const manifest = installedTools(h.kit.catalog());
  const headRole = h.s.getRoleVersion(worker.head.roleVersionId);
  const headNames = allowedTools(headRole, worker.head.target, [...manifest.keys()]);
  const active: ActiveAttempt = { run: worker.head, controller: new AbortController(), pending: new Set(), ended: Promise.resolve() };
  const session = h.runtime.createRunSession({ run: worker.head, role: headRole, companyId: h.s.getCompany().id,
    tools: headNames, oneShot: false, ephemeral: false, abortSignal: active.controller.signal,
    assertLive() { assert.equal(h.s.getRun(worker.head.id).state, "running"); } });
  t.after(() => { session.abort(); });
  const headGateway = createGateway(h.s, h.runtime, active, new Map(), definitions(headNames, manifest), manifest);
  const headCall = async (name: string, args: Record<string, unknown>) =>
    (await headGateway.invoke(session.context, name, args)).value as Record<string, unknown>;
  await assert.rejects(headCall("artifact.review", { id: large.id, note: "未读" }), /Read full artifact/);
  await headCall("artifact.read", { id: large.id });
  const reviewed = await headCall("artifact.review", { id: large.id, note: "已逐段核对" });
  assert.equal(typeof reviewed.contentHash, "string");

  const small = h.s.submitArtifact(worker.run.id, { title: "小文本", kind: "deliverable", mediaType: "text/plain", content: "小成品" });
  h.s.verifyArtifact(small.id, { level: "checked" });
  const smallReviewed = await headCall("artifact.review", { id: small.id, note: "首屏已完整展示" });
  assert.equal(typeof smallReviewed.contentHash, "string");
  session.abort();
});

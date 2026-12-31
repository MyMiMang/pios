import { mountSource } from "./runtime-resilience-transport-cases.ts";
import assert from "node:assert/strict";
import { isAbsolute, relative } from "node:path";
import { test, type TestContext } from "node:test";
import type { CliChannelKind } from "@pios/contracts";
import type { RunInput } from "@pios/runtime";
import { profile } from "./company-support.ts";
import { configure, environment, model, obj, selection } from "./runtime-support.ts";

// A new offline child is launched every turn. Only the runtime can supply the previous id.
const mock = String.raw`
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const [kind, mode, ...flags] = process.argv.slice(1);
const calls = [];
const send = row => process.stdout.write(JSON.stringify(row) + '\n');
const result = (id, data) => send({ jsonrpc: '2.0', id, result: data });
const update = (method, params) => send({ jsonrpc: '2.0', method, params });
const fail = id => send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'session unavailable' } });
const value = (key) => flags.includes(key) ? flags[flags.indexOf(key) + 1] : null;
let currentModel = 'chat';
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', async line => {
  const row = JSON.parse(line);
  if (kind === 'claude-code') {
    if (row.type !== 'user') return;
    const prior = value('--resume');
    if (prior && mode !== 'normal') {
      if (mode === 'after-text') send({ type: 'stream_event', event: {
        type: 'content_block_delta', delta: { type: 'text_delta', text: '已有输出' },
      } });
      send({ type: 'result', subtype: 'error', is_error: true, result: 'session unavailable' });
      return;
    }
    const sessionId = prior || randomUUID();
    send({ type: 'result', subtype: 'success', session_id: sessionId, result: JSON.stringify({
      sessionId, prior, prompt: row.message.content[0].text, cwd: process.cwd(),
      noPersistence: flags.includes('--no-session-persistence'), config: process.env.CLAUDE_CONFIG_DIR,
      home: process.env.HOME,
    }), usage: { input_tokens: 17, output_tokens: 3, cache_read_input_tokens: 11, cache_creation_input_tokens: 4 } });
    return;
  }
  if (row.id == null) return;
  const { method, id, params: p } = row;
  switch (method) {
    case 'initialize':
      result(id, { protocolVersion: 1, agentCapabilities: {
        loadSession: mode !== 'unsupported', mcpCapabilities: { http: true },
      } });
      break;
    case 'model/list':
      result(id, { data: ['chat', 'other'].map(model => ({ id: model, model,
        inputModalities: ['text'], supportedReasoningEfforts: [], serviceTiers: [],
      })) });
      break;
    case 'thread/resume':
    case 'thread/start': {
      calls.push({ method, prior: p.threadId, cwd: p.cwd, approval: p.approvalPolicy, sandbox: p.sandbox,
        system: p.baseInstructions });
      if (p.threadId && mode === 'reject') { fail(id); break; }
      result(id, { thread: { id: p.threadId || randomUUID() }, model: p.model });
      break;
    }
    case 'turn/start': {
      const turnId = randomUUID(), threadId = p.threadId;
      const base = { threadId, turnId };
      result(id, { turn: { id: turnId } });
      update('thread/tokenUsage/updated', { ...base, tokenUsage: {
        total: { inputTokens: 90, outputTokens: 10, cachedInputTokens: 77 },
        last: { inputTokens: 14, outputTokens: 2, cached_input_tokens: 12 },
      } });
      update('item/agentMessage/delta', { ...base, delta: JSON.stringify({
        calls, sessionId: threadId, prompt: p.input[0].text, cwd: process.cwd(), home: process.env.CODEX_HOME,
      }) });
      update('turn/completed', { ...base, turn: { id: turnId, status: 'completed', model: p.model } });
      break;
    }
    case 'session/new':
    case 'session/load': {
      await (${mountSource})(p.mcpServers[0]);
      calls.push({ method, prior: p.sessionId, cwd: p.cwd, hasBridge: p.mcpServers.length === 1 });
      if (p.sessionId && mode === 'reject') { fail(id); break; }
      result(id, { sessionId: p.sessionId || randomUUID(), models: {
        currentModelId: currentModel, availableModels: ['chat', 'other'].map(modelId => ({ modelId, name: modelId })),
      } });
      break;
    }
    case 'session/set_model':
      currentModel = p.modelId;
      result(id, {});
      break;
    case 'session/prompt': {
      const sendUpdate = updateRow => update('session/update', { sessionId: p.sessionId, update: updateRow });
      sendUpdate({ sessionUpdate: 'usage_update', inputTokens: 21, outputTokens: 5, cached_tokens: 13,
        cacheCreationInputTokens: 2 });
      sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({
        calls, sessionId: p.sessionId, prompt: p.prompt[0].text, cwd: process.cwd(), home: process.env.HOME,
      }) } });
      result(id, { stopReason: 'end_turn', modelId: currentModel, usage: {
        inputTokens: 22, outputTokens: 6, cacheReadInputTokens: 14,
      } });
      break;
    }
    default: fail(id);
  }
});
`;

const system = "固定系统提示";
const full = JSON.stringify({ request: "当前问题", conversationHistory: ["完整历史"], importedFiles: ["新附件"] });
const increment = JSON.stringify({ request: "当前问题", importedFiles: ["新附件"] });

type Mode = "normal" | "reject" | "unsupported" | "after-text";
async function setup(t: TestContext, kind: CliChannelKind) {
  let mode: Mode = "normal";
  const h = environment(t, { signedInCli: true, program: () => ({ file: process.execPath, args: ["-e", mock, kind, mode] }) });
  const models = ["chat", "other"].map(id => model(id, { requiresIsolatedHome: true, nativeExecution: kind === "codex" }));
  await configure(h.runtime, { kind, id: "loop", models });
  const pick = selection();
  h.store.initializeCompany({ executive: profile("总经理", pick),
    allowedModels: models.map(({ id }) => ({ provider: "loop", model: id })) });
  const auth = kind === "antigravity" ? "google_official" : "managed";
  const addAccount = (id: string) => h.runtime.change({ kind: "account.put", expectedRevision: h.runtime.view().revision,
    account: { channel: "loop", id, auth, proxyId: null } });
  const switchAccount = (id: string) => h.runtime.change({ kind: "account.select", expectedRevision: h.runtime.view().revision,
    channel: "loop", accountId: id, drain: "wait" });
  const ask = async (threadKey: string | null = "segment-one", name = "chat", tools = ["department.view"],
    oneShot = false, onDelta: RunInput["onDelta"] = () => {}) => {
    const { store, runtime } = h;
    const company = store.getCompany();
    const executive = store.getRole(company.executiveRoleId);
    if (executive.profile.modelRoute.model !== name) store.configureExecutive(selection({ model: name }), executive.rev);
    const message = store.submitMessage({ clientId: crypto.randomUUID(), content: "问题" });
    const run = store.startRun({ kind: "chat", messageId: message.id });
    const session = runtime.createRunSession({ run,
      companyId: company.id, role: store.getRoleVersion(run.roleVersionId), tools, threadKey,
      oneShot, ephemeral: false, abortSignal: new AbortController().signal,
      assertLive() { assert.equal(store.getRun(run.id).state, "running"); } });
    const receipt = await session.execute({ system, prompt: full, resumePrompt: increment, onDelta,
      tools: tools.map(name => ({ name, description: "查询", inputSchema: { type: "object" } })),
      async invoke() { assert.fail("Offline CLI must not execute a tool"); } });
    return { data: obj(JSON.parse(receipt.text)), usage: receipt.receipt.usage };
  };
  return { ...h, ask, addAccount, switchAccount, mode: (v: Mode) => { mode = v; } };
}

function calls(data: Record<string, unknown>): Record<string, unknown>[] {
  assert(Array.isArray(data.calls));
  return data.calls.map(obj);
}

const names = (data: Record<string, unknown>) => calls(data).map(row => row.method);

test("Codex 原生续聊用增量简报，恢复拒绝回全量，模型/话题/账号隔离", async t => {
  const h = await setup(t, "codex");
  await h.addAccount("two");
  const first = await h.ask();
  assert.deepEqual(names(first.data), ["thread/start"]);
  assert.equal(first.data.prompt, full);
  const again = await h.ask();
  assert.deepEqual(names(again.data), ["thread/resume"]);
  assert.equal(again.data.sessionId, first.data.sessionId);
  assert.equal(again.data.prompt, increment);
  assert.deepEqual(again.usage, { inputTokens: 14, outputTokens: 2, cachedInputTokens: 12 });
  assert.deepEqual(calls(again.data)[0], { method: "thread/resume", prior: first.data.sessionId,
    cwd: first.data.cwd, approval: "never", sandbox: "read-only", system });
  h.mode("reject");
  const fallback = await h.ask();
  assert.deepEqual(names(fallback.data), ["thread/resume", "thread/start"]);
  assert.equal(fallback.data.prompt, full);
  assert.notEqual(fallback.data.sessionId, first.data.sessionId);
  h.mode("normal");
  assert.equal((await h.ask()).data.sessionId, fallback.data.sessionId);
  for (const changed of [await h.ask("segment-two"), await h.ask("segment-one", "other")]) {
    assert.deepEqual(names(changed.data), ["thread/start"]);
    assert.notEqual(changed.data.sessionId, fallback.data.sessionId);
  }
  await h.switchAccount("two");
  const switched = await h.ask();
  assert.deepEqual(names(switched.data), ["thread/start"]);
  assert.notEqual(switched.data.home, first.data.home);
  await h.switchAccount("one");
  assert.deepEqual(names((await h.ask()).data), ["thread/start"]);
  await h.runtime.close();
});

test("A4 在飞原生续聊可用旧快照跑完；保存账号后再开新会话", async t => {
  const h = await setup(t, "codex");
  try {
    const one = await h.ask();
    const inFlight = h.ask();
    await h.addAccount("two");
    const old = await inFlight;
    assert.deepEqual(names(old.data), ["thread/resume"]);
    assert.equal(old.data.sessionId, one.data.sessionId);
    assert.equal(old.data.cwd, one.data.cwd);
    const next = await h.ask();
    assert.deepEqual(names(next.data), ["thread/start"]);
    assert.notEqual(next.data.cwd, old.data.cwd);
    assert.notEqual(next.data.sessionId, old.data.sessionId);
  } finally { await h.runtime.close(); }
});

test("Claude Code 只在隔离档案内续聊；早期失败回全量、吐字后不重试、临时轮不持久化", async t => {
  const h = await setup(t, "claude-code");
  const first = await h.ask();
  const again = await h.ask();
  assert.equal(first.data.prior, null);
  assert.equal(first.data.prompt, full);
  assert.equal(again.data.prior, first.data.sessionId);
  assert.equal(again.data.prompt, increment);
  assert.equal(again.data.noPersistence, false);
  assert.equal(again.data.config, first.data.config);
  assert.equal(again.data.cwd, first.data.cwd);
  assert.equal(typeof again.data.config, "string");
  const path = relative(h.f.root, String(again.data.config));
  assert(path && !path.startsWith("..") && !isAbsolute(path));
  assert.deepEqual(again.usage, { inputTokens: 17, outputTokens: 3, cachedInputTokens: 11, cacheWriteTokens: 4 });
  h.mode("reject");
  const fallback = await h.ask();
  assert.equal(fallback.data.prior, null);
  assert.equal(fallback.data.prompt, full);
  assert.notEqual(fallback.data.sessionId, first.data.sessionId);
  h.mode("after-text");
  const emitted: string[] = [];
  await assert.rejects(h.ask("segment-one", "chat", ["department.view"], false, text => emitted.push(text)), /claude_failed/);
  assert.deepEqual(emitted, ["已有输出"]);
  h.mode("normal");
  for (const standalone of [await h.ask("segment-one", "chat", [], true), await h.ask(null)]) {
    assert.equal(standalone.data.noPersistence, true);
    assert.equal(standalone.data.prior, null);
    assert.equal(standalone.data.prompt, full);
  }
  await h.runtime.close();
});

for (const kind of ["antigravity", "opencode", "muse"] as const) {
  test(`${kind} 按能力恢复 ACP 会话；回退仍发全量，工具/账号变化不续聊`, async t => {
    const h = await setup(t, kind);
    await h.addAccount("two");
    const initial = kind !== "opencode" ? /完整历史/ : full;
    const checkFull = (data: Record<string, unknown>) => {
      if (typeof initial === "string") assert.equal(data.prompt, initial);
      else assert.match(String(data.prompt), initial);
    };
    const first = await h.ask();
    assert.deepEqual(names(first.data), ["session/new"]);
    checkFull(first.data);
    const again = await h.ask();
    assert.deepEqual(names(again.data), ["session/load"]);
    assert.equal(again.data.sessionId, first.data.sessionId);
    assert.equal(again.data.prompt, increment);
    assert.deepEqual(calls(again.data)[0], { method: "session/load", prior: first.data.sessionId,
      cwd: first.data.cwd, hasBridge: true });
    assert.deepEqual(again.usage, { inputTokens: 22, outputTokens: 6, cachedInputTokens: 14, cacheWriteTokens: 2 });
    h.mode("reject");
    const fallback = await h.ask();
    assert.deepEqual(names(fallback.data), ["session/load", "session/new"]);
    checkFull(fallback.data);
    h.mode("unsupported");
    const unsupported = await h.ask();
    assert.deepEqual(names(unsupported.data), ["session/new"]);
    checkFull(unsupported.data);
    h.mode("normal");
    const changed = await h.ask("segment-one", "chat", ["department.view", "skill.read"]);
    assert.deepEqual(names(changed.data), ["session/new"]);
    assert.notEqual(changed.data.sessionId, unsupported.data.sessionId);
    await h.switchAccount("two");
    const switched = await h.ask();
    assert.deepEqual(names(switched.data), ["session/new"]);
    assert.notEqual(switched.data.home, first.data.home);
    await h.runtime.close();
  });
}

import { mountSource } from "./runtime-resilience-transport-cases.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { openCompanyWithWriter } from "@pios/company";
import { acquireWriter, runtimeFiles } from "@pios/platform";
import { createRuntime } from "@pios/runtime";
import { attemptFailover, isTransientFailure } from "../apps/desktop/dispatch.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { classifyFailureTier, createSelfHealController, guarded } from "../apps/desktop/self-heal.ts";
import { isSoftFailure } from "../packages/company/src/incidents.ts";
import { isObj, object, parse, RuntimeError } from "../packages/runtime/src/guard.ts";
import { brief, chat, file, first, harness, instruction, project, profile, start, taskRequest } from "./company-support.ts";
import { configure, model, obj, selection, signedInCli, until } from "./runtime-support.ts";
import { fixture } from "./support.ts";

const modelId = "gemini-4-neon";
const pick = selection({ provider: "antigravity", model: modelId });
const upstream = { reason: "acp_invalid_payload", code: "unavailable" };
const artifact = file("ACP 恢复后提交的离线材料");
const mock = String.raw`
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const mode = process.argv[1], modelId = process.argv[2];
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const available = { currentModelId: 'old', availableModels: [{ modelId }] };
const config = currentValue => [{ id: 'model', category: 'model', currentValue, options: [{ value: modelId }] }];
let sessionId, bridge, loaded = false, acknowledged = false, finish;
createInterface({ input: process.stdin }).on('line', async line => {
  const frame = JSON.parse(line), { id, method, params: p } = frame;
  const result = value => send({ id, result: value });
  const delta = text => send({ method: 'session/update', params: { sessionId, update: {
    sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
  } } });
  if (method === 'session/new' || method === 'session/load') await (${mountSource})(p.mcpServers[0]);
  switch (method) {
    case 'initialize': return result(mode === 'init-null' ? null : {
      protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
    });
    case 'session/new':
      bridge = p.mcpServers[0];
      sessionId = randomUUID();
      return result(mode === 'new-array' ? [] : { sessionId, ...(mode === 'model-null' || mode === 'model-mismatch'
        ? { models: available } : { configOptions: config('old') }) });
    case 'session/load':
      sessionId = p.sessionId;
      loaded = true;
      return result(mode === 'load-null' ? null : mode === 'load-empty' ? {} : {
        sessionId: mode === 'wrong-session' ? 'other-session' : sessionId, configOptions: config('old'),
      });
    case 'session/set_model':
      acknowledged = sessionId === p.sessionId && p.modelId === modelId;
      return result(mode === 'model-mismatch' ? { modelId: 'old' } : null);
    case 'session/set_config_option':
      acknowledged = sessionId === p.sessionId && p.configId === 'model' && p.value === modelId;
      return result(mode === 'option-mismatch' || (loaded && mode === 'loaded-option-mismatch')
        ? { configOptions: config('old') } : mode === 'config-null' || mode === 'load-null' ? null : {});
    case 'session/prompt':
      if (mode === 'wire-json') return process.stdout.write('{broken\n');
      if (mode === 'wire-array') return process.stdout.write('[]\n');
      if (mode === 'missing-result') return send({ id });
      if (mode === 'ambiguous-envelope') return send({ id, result: { stopReason: 'end_turn' }, error: { code: -32000 } });
      if (mode === 'missing-stop') return result({});
      if (mode === 'always-null' || (loaded && mode === 'resume-null')) return result(null);
      if (loaded && mode === 'resume-array') return result([]);
      if (loaded && mode === 'after-delta') { delta('已交付片段'); return result([]); }
      if (mode === 'notifications') {
        send({ method: 'other/notice', params: [] });
        send({ method: 'other/notice', params: 'text' });
        send({ method: 'session/update', params: [] });
        send({ method: 'session/update', params: { sessionId } });
        send({ method: 'session/update', params: { sessionId, update: null } });
        send({ method: 'session/update', params: { sessionId, update: [] } });
        send({ method: 'session/update', params: { sessionId: 'other-session', update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'wrong session' },
        } } });
        finish = () => { delta('正常输出'); result({ stopReason: 'end_turn' }); };
        return send({ id: 'unknown-call', method: 'other/callback', params: [] });
      }
      if (mode === 'deliver') {
        assert(bridge && new URL(bridge.url).hostname === '127.0.0.1');
        const response = await fetch(bridge.url, { method: 'POST', headers: {
          ...Object.fromEntries(bridge.headers.map(h => [h.name, h.value])), 'Content-Type': 'application/json',
        }, body: JSON.stringify({ jsonrpc: '2.0', id: 'submit', method: 'tools/call', params: {
          name: 'artifact__submit', arguments: { artifact: JSON.parse(process.argv[3]) },
        } }) });
        assert.equal(response.status, 200);
        const reply = (await response.json()).result;
        assert.equal(JSON.parse(reply.content[0].text).accepted, true);
        return result({ stopReason: 'end_turn' });
      }
      delta(JSON.stringify({ sessionId, loaded, acknowledged, prompt: p.prompt[0].text }));
      return result({ stopReason: 'end_turn' });
    default:
      if (id === 'unknown-call' && frame.error?.code === -32601) {
        finish && finish();
      } else process.exitCode = 2;
  }
});
`;

async function acp(t: TestContext, onLaunch?: () => string) {
  let close = () => {}, mode = "normal";
  t.after(() => close());
  const writer = acquireWriter(fixture(t)), store = openCompanyWithWriter(writer);
  close = () => store.close();
  const files = signedInCli(runtimeFiles(writer));
  const runtime = createRuntime(store.instanceId, { ...files,
    program: () => ({ file: process.execPath, args: ["-e", mock, onLaunch?.() ?? mode, modelId, JSON.stringify(artifact)] }) }, 1_500);
  close = () => { try { runtime.close(); } finally { store.close(); } };
  await configure(runtime, { kind: "antigravity", id: pick.provider,
    models: [model(modelId, { requiresIsolatedHome: true })] });
  store.initializeCompany({ executive: profile("总经理", pick), allowedModels: [pick] });
  const run = () => chat(store, crypto.randomUUID());
  const bind = (r: ReturnType<typeof run>) => ({ run: r, companyId: store.getCompany().id,
    role: store.getRoleVersion(r.roleVersionId), tools: [], abortSignal: new AbortController().signal,
    threadKey: "same-thread", oneShot: false, ephemeral: false, assertLive() {
      assert.equal(store.getRun(r.id).state, "running");
    } });
  const input = { system: "system", prompt: "完整简报", resumePrompt: "增量简报", tools: [],
    async invoke() { assert.fail("Fixture cannot invoke a host action"); } };
  return { store, runtime, bind, run, input, use: (value: string) => { mode = value; },
    async ask(value: string, onDelta = (_text: string) => {}) {
      mode = value;
      const r = run();
      try {
        const result = await runtime.createRunSession(bind(r)).execute({ ...input, onDelta });
        store.finishRun(r.id);
        return result.text;
      } catch (error) {
        store.failRun(r.id, error instanceof RuntimeError ? error.reason : "fixture_failure");
        throw error;
      }
    } };
}

test("ACP 忽略坏通知和异会话更新；未知请求仍回复拒绝", async t => {
  const h = await acp(t);
  assert.equal(await h.ask("notifications"), "正常输出");
});

for (const ack of ["load-null", "load-empty"]) test(`ACP ${ack} 不凭空确认旧模型；重开后用完整简报`, async t => {
  const h = await acp(t);
  const before = obj(JSON.parse(await h.ask("normal")));
  const after = obj(JSON.parse(await h.ask(ack)));
  assert.equal(after.loaded, true, "fixture received session/load");
  assert.notEqual(after.sessionId, before.sessionId);
  assert.match(String(after.prompt), /完整简报/);
  assert.doesNotMatch(String(after.prompt), /增量简报/);
});

for (const ack of ["config-null", "model-null"]) test(`ACP 接受 ${ack} 空确认`, async t => {
  const h = await acp(t);
  const frame = obj(JSON.parse(await h.ask(ack)));
  assert.equal(typeof frame.sessionId, "string");
  assert.equal(frame.acknowledged, true, "fixture received a model- and session-bound set RPC");
});

for (const mode of ["resume-null", "resume-array"]) test(`ACP ${mode} 丢弃污染会话；无可见进度时只重开一次`, async t => {
  const h = await acp(t);
  const before = obj(JSON.parse(await h.ask("normal")));
  const recovered = obj(JSON.parse(await h.ask(mode)));
  assert.equal(recovered.loaded, false);
  assert.notEqual(recovered.sessionId, before.sessionId);
  assert.match(String(recovered.prompt), /完整简报/);
  const next = obj(JSON.parse(await h.ask("normal")));
  assert.equal(next.loaded, true);
  assert.equal(next.sessionId, recovered.sessionId);
  assert.equal(next.prompt, "增量简报");
});

test("ACP 已交付流片段不得重放；坏会话不会被下一次续载", async t => {
  const h = await acp(t);
  const before = obj(JSON.parse(await h.ask("normal")));
  const output: string[] = [];
  await assert.rejects(h.ask("after-delta", s => output.push(s)), upstream);
  assert.deepEqual(output, ["已交付片段"]);
  const after = obj(JSON.parse(await h.ask("normal")));
  assert.equal(after.loaded, false);
  assert.notEqual(after.sessionId, before.sessionId);
});

for (const mode of ["init-null", "new-array", "always-null", "missing-result", "ambiguous-envelope", "missing-stop", "wire-json", "wire-array"])
  test(`ACP ${mode} 是上游畸形，不是本地 bad_request`, async t => {
    const h = await acp(t);
    await assert.rejects(h.ask(mode), upstream);
  });

for (const [mode, fault, seed] of [
  ["wrong-session", { reason: "wrong_acp_session", code: "denied" }, true],
  ["option-mismatch", { reason: "option_not_applied", code: "stale_version" }, false],
  ["loaded-option-mismatch", { reason: "option_not_applied", code: "stale_version" }, true],
  ["model-mismatch", { reason: "option_not_applied", code: "stale_version" }, false],
] as const) test(`ACP ${mode} 仍硬拒而非回退掩盖`, async t => {
  const h = await acp(t);
  if (seed) await h.ask("normal");
  await assert.rejects(h.ask(mode), fault);
});

test("派发层：实际假 CLI 回包至多两次退避，恢复成功或保留专用失败键", async t => {
  for (const recovers of [true, false]) await t.test(recovers ? "恢复" : "熔断重试预算", async t => {
    const h = await acp(t), r = h.run(), binding = h.bind(r);
    const retry = attemptFailover(h.runtime, r, false, { transientBackoffMs: [1, 1, 1] });
    for (let i = 0; i < 3; i++) {
      h.use(recovers && i === 2 ? "normal" : "always-null");
      const session = retry.session(binding);
      assert.equal(session.context.modelRoute.transport, "antigravity");
      const execute = () => session.execute({ ...h.input, onDelta: retry.recordDelta });
      if (recovers && i === 2) {
        assert.equal(typeof obj(JSON.parse((await execute()).text)).sessionId, "string");
      } else {
        const error = await execute().catch((reason: unknown) => reason);
        assert(error instanceof RuntimeError);
        assert.equal(error.reason, upstream.reason);
        assert.equal(error.code, upstream.code);
        assert.equal(await retry.retry(error, session.context.modelRoute, true), i < 2);
        assert.equal(retry.failure(error), error);
      }
    }
  });
});

test("Antigravity/Gemini 项目任务收到 null 后续跑，在同一账本尝试交付", async t => {
  let launches = 0;
  const { store, runtime } = await acp(t, () => launches++ === 0 ? "always-null" : "deliver");
  const root = store.openMission(chat(store, "交付材料").id, brief("ACP 任务回包恢复", [
    { department: { name: "材料小组", charter: "核对材料", kind: "project", head: profile("组长", pick) }, task: instruction("统筹") },
  ]));
  const head = start(store, root, first(store.getMissionTree(root.id).tasks));
  const child = first(store.staffAndAssign(head.id, [{ hire: profile("专员", pick), task: instruction("交付") }]));
  const queued = store.queueRun(taskRequest(root, child));
  const host = createCompanyOrchestrator(store, runtime);
  try {
    await host.whenIdle();
    const tree = store.getMissionTree(root.id);
    assert.equal(launches, 2);
    assert.deepEqual(tree.runs.filter(r => r.target.kind === "task" && r.target.taskId === child.id)
      .map(r => [r.id, r.state, r.failureKey]), [[queued.id, "succeeded", null]]);
    assert.equal(store.getTask(child.id).state, "review");
    assert.deepEqual(tree.incidents, []);
  } finally { await host.close(); }
});

test("派发/自愈/工单一致：回包故障可续跑两次，随后熔断不升级到老板", async t => {
  assert.equal(isTransientFailure(upstream.reason), true);
  assert.equal(isSoftFailure(upstream.reason), true);
  assert.equal(classifyFailureTier(upstream.reason), "L0");
  assert.equal(classifyFailureTier(upstream.reason, { requiresOwner: true }), "L3");
  const { store } = harness(t), p = project(store, "可恢复上游故障");
  const wakes: string[] = [];
  const controller = createSelfHealController(store, id => wakes.push(id), { backoffMs: [5, 10] });
  t.after(controller.dispose);
  let run = p.head;
  for (let i = 0; i < 3; i++) {
    const failed = store.failRun(run.id, upstream.reason);
    const tree = store.getMissionTree(p.root.id);
    assert.equal(guarded(tree), false);
    assert.equal(tree.incidents.some(item => item.escalatedTo === "owner"), false);
    assert.equal(controller.handleL1Failure(failed, upstream.reason), i < 2);
    if (i < 2) {
      await until(() => wakes.length === i + 1);
      run = start(store, tree.root, store.getTask(p.parent.id));
    }
  }
  assert.equal(store.isRunCircuitOpen(run.id), true);
  assert.equal(store.countSelfHealEvents(p.root.id, "task", p.parent.id, p.root.epoch, p.parent.rev), 2);
});

test("非 ACP 的 guard 与失败归类仍严格拒绝非法入参", async t => {
  for (const input of [null, [], "bad", 1, new Date()]) {
    assert.equal(isObj(input), false);
    assert.throws(() => object(input), { reason: "invalid_payload", code: "bad_request" });
  }
  for (const line of ["null", "[]", "{bad"])
    assert.throws(() => parse(line), { reason: "malformed_response", code: "bad_request" });
  for (const key of ["invalid_payload", "malformed_response", "wrong_acp_session", "option_not_applied", "policy_violation"]) {
    assert.equal(isTransientFailure(key), false);
    assert.equal(isSoftFailure(key), false);
    assert.equal(classifyFailureTier(key), "L3");
  }
  const h = await acp(t), r = h.run(), retry = attemptFailover(h.runtime, r, false, { transientBackoffMs: [0] });
  const session = retry.session(h.bind(r));
  const error = new RuntimeError("invalid_payload", "bad_request");
  assert.equal(await retry.retry(error, session.context.modelRoute, true), false);
  assert.equal(retry.failure(error), error);
  session.abort();
});

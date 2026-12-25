import assert from "node:assert/strict";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createGateway } from "../apps/desktop/gateway.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { createRuntimeOps, RUNTIME_OPS_NAMES } from "../apps/desktop/runtime-ops-tools.ts";
import { createPiDirectPerform, createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { allowedTools, RuntimeError } from "../packages/runtime/src/index.ts";
import { api, array, callTool, chatReply, configure, environment, model, obj, selection, server, until } from "./runtime-support.ts";
import { profile } from "./company-support.ts";
import type { ModelPick } from "../packages/contracts/src/index.ts";
import { setup } from "./scenario.ts";
import { repo } from "./support.ts";

const noGate = async (): Promise<boolean> => assert.fail("Unexpected approval request");
async function harness(t: TestContext, chat?: Parameters<typeof server>[1], directFront?: ModelPick) {
  let close = async () => {};
  t.after(() => close());
  const { store, runtime, writer } = environment(t, directFront ? { runtime: { directPerform: createPiDirectPerform() } } : {});
  t.after(() => runtime.close());
  store.initializeCompany(directFront ? { executive: profile("总经理", directFront),
    allowedModels: [...setup.allowedModels, { provider: directFront.provider, model: directFront.model }] } : setup);
  store.setChatRoutes(store.chatRoutes().rev, { front: directFront ? null : selection(), brain: selection() });
  const keys = ["test-fixture-1", "test-fixture-2", "test-fixture-3"];
  const seen: number[] = [];
  const { url } = await server(t, (body, res, req) => {
    if (chat) return chat(body, res, req);
    const i = keys.findIndex(s => req.headers.authorization === `Bearer ${s}`);
    assert(i >= 0);
    seen.push(i);
    if (i === 2) { res.writeHead(500); res.end('{}'); return; }
    res.writeHead(200, { "x-ratelimit-limit-requests": "40", "x-ratelimit-remaining-requests": String(i + 10),
      "x-ratelimit-reset-requests": "15m" });
    res.end('{}');
  });
  await runtime.change({ kind: "channel.put", expectedRevision: 0, channel: { ...api(url + "/v1", "openai", [model(), model("lead"), model("write")]), title: "Loop" } });
  await runtime.change({ kind: "channel.put", expectedRevision: runtime.view().revision, channel: { ...api(url + "/v1"), id: "other" } });
  for (const [channel, id, index] of [["loop", "one", 0], ["loop", "two", 1], ["loop", "three", 2], ["other", "sibling", 0]] as const)
    await runtime.change({ kind: "account.put", expectedRevision: runtime.view().revision, account: { channel, id, proxyId: null, auth: "api_key" }, secret: keys[index]! });
  await runtime.change({ kind: "account.select", expectedRevision: runtime.view().revision, channel: "loop", accountId: "one", drain: "wait" });
  const approvals = createChatApprovals(store, () => {});
  const stats = () => ({ mcp: { count: 1, enabled: 1 }, skills: { count: 2 }, routines: { count: 3, enabled: 1 } });
  const ops = createRuntimeOps(runtime, store, stats);
  const learning = createLearning(store);
  const chatTools = createChatTools(writer.root, store, createPiWorkspaceConfig(writer), approvals, learning, {},
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, ops);
  close = async () => { approvals.clearAll(); await chatTools.close(); };
  return { store, runtime, approvals, stats, ops, learning, chatTools, seen, url, setClose: (fn: typeof close) => { close = fn; } };
}

test("前台 DeepSeek/Pi SDK：查错渠道两次仍可查询正确渠道并完成，且实际缺路由时用模型不可用分类", async t => {
  const pick = selection({ provider: "deepseek", model: "deepseek-flash", thinking: "low" });
  let requests = 0;
  const { store, runtime, chatTools, learning, approvals, setClose, url, ops } = await harness(t, (body, res) => {
    const replies = array(body.messages).map(obj).filter(m => m.role === "tool").map(m => obj(JSON.parse(String(m.content))));
    switch (++requests) {
      case 1: return callTool(res, "pi.runtime.probe", { channel: "deepseek-flash" }, "bad_probe");
      case 2:
        assert.equal(replies.at(-1)?.reason, "unknown_channel");
        return callTool(res, "pi.runtime.account_ops", { channel: "missing", action: "promote_account", accountId: "one" }, "bad_account");
      case 3:
        assert.equal(replies.at(-1)?.recoverable, true);
        assert.match(String(replies.at(-1)?.hint), /pi\.runtime\.status/);
        return callTool(res, "pi.runtime.status", {}, "current_status");
      default:
        assert(array(replies.at(-1)?.channels).some(c => obj(c).id === pick.provider));
        return chatReply(res, "已找到并核对当前渠道。");
    }
  }, pick);
  assert.equal(store.chatRoutes().front, null);
  assert.deepEqual(store.chatRoutes().effective.front, pick);
  await configure(runtime, { ...api(url + "/v1", "openai-compatible", [model(pick.model, { exactThinkingLevels: ["low"] })]), id: pick.provider });
  const controller = new AbortController();
  await assert.rejects(ops.invoke("pi.runtime.probe", { channel: "missing" }, controller.signal, noGate),
    (e: unknown) => e instanceof RuntimeError && e.reason === "unknown_channel" && e.code === "not_found");
  const orchestrator = createCompanyOrchestrator(store, runtime, [], undefined, learning, undefined, { chatTools, approvals });
  setClose(async () => { await orchestrator.close(); approvals.clearAll(); await chatTools.close(); });
  const ask = async (clientId: string) => {
    const message = orchestrator.submitMessage({ chatLane: "front", clientId, content: "检查渠道" });
    await orchestrator.whenIdle();
    return store.getMessageResult(message.id);
  };
  const ok = await ask("valid-route");
  assert.equal(ok.outputs.at(-1)?.text, "已找到并核对当前渠道。");
  assert.equal(requests, 4);
  await runtime.change({ kind: "channel.remove", channelId: pick.provider, expectedRevision: runtime.view().revision });
  const unavailable = await ask("missing-route");
  assert.equal(unavailable.outputs.length, 0);
  const diagnostics = obj((await ops.invoke("pi.diagnostics.recent", {}, controller.signal, noGate)).value);
  const failures = array(diagnostics.items).map(obj).filter(item => item.kind === "run_failed");
  assert.deepEqual(failures.map(item => [item.channel, obj(item.detail).failureKey, obj(item.detail).streak]),
    [[pick.provider, "model_unavailable", 1]]);
  assert.equal(requests, 4);
});

test("聊天工具直调：错误渠道可更正，但取消或等待中会话失效必须抛出", async t => {
  const { store, runtime, chatTools, ops, approvals, setClose } = await harness(t);
  const run = store.startRun({ kind: "chat", messageId: store.submitMessage({ clientId: "liveness", content: "测试" }).id });
  const controller = new AbortController();
  const role = store.getRoleVersion(run.roleVersionId);
  const session = runtime.createRunSession({ run, role, companyId: store.getCompany().id, tools: [...RUNTIME_OPS_NAMES],
    oneShot: false, ephemeral: false, abortSignal: controller.signal, assertLive() {} });
  setClose(async () => { session.abort(); approvals.clearAll(); await chatTools.close(); });
  const signal = session.context.abortSignal;
  const call = (name: string, args: Record<string, unknown>, assertLive?: () => void) =>
    chatTools.invokeChatTool(session.context, run, name, args, null, undefined, assertLive);
  const targets = [["pi.runtime.probe", { channel: "missing" }],
    ["pi.runtime.account_ops", { channel: "missing", action: "clear_cooldown", accountId: "one" }]] as const;
  for (const [name, args] of targets) {
    await assert.rejects(ops.invoke(name, args, signal, noGate), { code: "not_found", reason: "unknown_channel" });
    const result = obj((await call(name, args)).value);
    assert.deepEqual([result.ok, result.recoverable, result.code, result.reason], [false, true, "not_found", "unknown_channel"]);
  }
  const invalidated = new RuntimeError("attempt_invalidated", "conflict");
  await assert.rejects(call("pi.runtime.status", {}, () => { throw invalidated; }), e => e === invalidated);
  const args = { channel: "loop", action: "clear_cooldown", accountId: "one" };
  const conflict = call("pi.runtime.account_ops", args);
  const first = approvals.list().find(a => a.state === "pending");
  assert(first);
  await runtime.change({ kind: "channel.failover.set", channel: "loop", expectedRevision: runtime.view().revision, autoFailover: false });
  approvals.respond(first.id, "approved");
  assert.equal(obj((await conflict).value).reason, "runtime_settings_changed_retry");
  const pending = call("pi.runtime.account_ops", args);
  assert(approvals.list().some(a => a.state === "pending"));
  const stopped = new Error("cancelled fixture");
  controller.abort(stopped);
  await assert.rejects(pending, e => e === stopped);
  store.finishRun(run.id);
  await assert.rejects(chatTools.invokeChatTool({ ...session.context, abortSignal: new AbortController().signal }, run,
    "pi.runtime.probe", { channel: "missing" }, null), /Execution no longer running/);
});

test("前台与大脑直聊实际收到四个工具，并执行状态查询", async t => {
  const answers: unknown[] = [];
  const { store, runtime, chatTools, learning, approvals, setClose } = await harness(t, (body, res) => {
    const names = array(body.tools ?? []).map(tool => obj(obj(tool).function).name);
    for (const name of RUNTIME_OPS_NAMES) assert(names.includes(name.replaceAll(".", "__")));
    const reply = array(body.messages).map(obj).find(m => m.role === "tool");
    if (!reply) return callTool(res, "pi.runtime.status", {});
    answers.push(JSON.parse(String(reply.content)));
    return chatReply(res, "已核对");
  });
  const orchestrator = createCompanyOrchestrator(store, runtime, [], undefined, learning, undefined, { chatTools, approvals });
  setClose(async () => { await orchestrator.close(); approvals.clearAll(); await chatTools.close(); });
  for (const chatLane of ["front", "brain"] as const) {
    orchestrator.submitMessage({ chatLane, clientId: chatLane, content: "检查运行时" });
    await until(() => answers.length === (chatLane === "front" ? 1 : 2));
  }
  for (const reply of answers) {
    const value = obj(reply);
    assert.deepEqual(value.permissionMode, { fullAccess: false });
    assert.equal(array(value.channels).map(obj).find(c => c.id === "loop")?.name, "Loop");
    assert.doesNotMatch(JSON.stringify(value), /test-fixture-/);
  }
});

test("大脑 mission 接入网关；组长和专员无法看到或调用", async t => {
  const { store, runtime, chatTools, approvals, setClose } = await harness(t);
  const chat = store.startRun({ kind: "chat", messageId: store.submitMessage({ clientId: "mission", content: "运行时验收" }).id });
  const mission = store.openMission(chat.id, { title: "运行时验收", goal: "验证角色边界", hardConstraints: [],
    acceptance: [{ id: "A4", check: "执行测试", requirement: "角色隔离" }], assignments: [] });
  const run = store.startRun({ kind: "mission", missionId: mission.id, expectedRev: mission.rev, expectedEpoch: mission.epoch });
  const role = store.getRoleVersion(run.roleVersionId);
  const definitions = chatTools.chatDefinitionsFor(store.toolsPolicy(), { mission: true, roleKind: "executive" });
  assert.deepEqual(definitions.map(d => d.name), [...RUNTIME_OPS_NAMES]);
  const controller = new AbortController();
  const session = runtime.createRunSession({ run, role, companyId: store.getCompany().id, tools: [...RUNTIME_OPS_NAMES],
    oneShot: false, ephemeral: false, abortSignal: controller.signal, assertLive() {} });
  setClose(async () => { controller.abort(); approvals.clearAll(); await chatTools.close(); });
  const gateway = createGateway(store, runtime, { run, controller, pending: new Set(), ended: Promise.resolve() }, new Map(),
    definitions, new Map(), undefined, chatTools);
  assert.deepEqual(obj((await gateway.invoke(session.context, "pi.runtime.status", {})).value).permissionMode, { fullAccess: false });
  const attempt = gateway.invoke(session.context, "pi.runtime.account_ops", { action: "clear_cooldown", channel: "loop", accountId: "one" });
  const card = approvals.list().find(a => a.runId === run.id);
  assert.equal(card?.state, "pending");
  assert.equal(card.parameters.accountId, "one");
  assert.equal(card.parameters.revision, String(runtime.view().revision));
  approvals.respond(card.id, "denied");
  assert.equal(obj((await attempt).value).denied, true);
  const allowed = gateway.invoke(session.context, "pi.runtime.account_ops", { action: "clear_cooldown", channel: "loop", accountId: "one" });
  const approved = approvals.list().find(a => a.state === "pending");
  assert(approved);
  approvals.respond(approved.id, "approved");
  assert.equal(obj((await allowed).value).ok, true);
  const stale = gateway.invoke(session.context, "pi.runtime.account_ops", { action: "clear_cooldown", channel: "loop", accountId: "one" });
  const staleCard = approvals.list().find(a => a.state === "pending");
  assert(staleCard);
  await runtime.change({ kind: "channel.failover.set", channel: "loop", expectedRevision: runtime.view().revision, autoFailover: false });
  approvals.respond(staleCard.id, "approved");
  await assert.rejects(stale, /runtime_settings_changed_retry/);
  for (const kind of ["head", "specialist"] as const) {
    const worker = { ...role, kind, toolCaps: [...RUNTIME_OPS_NAMES] };
    const ctx = { ...session.context, role: worker };
    assert(!allowedTools(worker, chat.target, [...RUNTIME_OPS_NAMES]).some(n => RUNTIME_OPS_NAMES.has(n)));
    for (const name of RUNTIME_OPS_NAMES) {
      assert(!chatTools.chatDefinitionsFor(store.toolsPolicy(), { roleKind: kind }).some(d => d.name === name));
      await assert.rejects(chatTools.invokeChatTool(ctx, run, name, {}, null), { code: "denied" });
    }
  }
});

test("真实批量探测、冷却/首选/顺位闭环；标准模式确认，跨模型拒绝", async t => {
  const { store, runtime, ops, seen } = await harness(t);
  const signal = new AbortController().signal;
  let approvals = 0;
  const withGate = async (_summary: string, parameters: Readonly<Record<string, string>>) => {
    approvals++;
    assert.equal(parameters.channel, "loop");
    return false;
  };
  const probe = (gate: Parameters<typeof ops.invoke>[3] = noGate) => ops.invoke("pi.runtime.probe", { channel: "loop" }, signal, gate);
  const account = (args: Record<string, unknown>, gate: Parameters<typeof ops.invoke>[3] = noGate) =>
    ops.invoke("pi.runtime.account_ops", { channel: "loop", ...args }, signal, gate);
  const a = (id: string) => runtime.view().accounts.find(x => x.channel === "loop" && x.id === id)!;
  assert.equal(obj((await probe(withGate)).value).denied, true);
  assert.equal(seen.length, 0);
  assert.equal(obj((await account({ action: "clear_cooldown" }, withGate)).value).denied, true);
  assert.equal(approvals, 2);
  for (const extra of [{ model: "lead" }, { targetModel: "lead" }, { targetChannel: "other" }, { switchModel: true }, { provider: "other" }])
    await assert.rejects(account({ action: "clear_cooldown", ...extra }), /cross_channel_or_model_switch_forbidden/);
  await assert.rejects(account({ action: "switch_model" }), /unsupported_same_channel_action/);
  await assert.rejects(account({ action: "set_failover_order", order: ["two", "one", "sibling"] }), /invalid_same_channel_account_order/);
  await assert.rejects(account({ action: "promote_account", accountId: "sibling" }), /unknown_account_in_channel/);
  store.setFullAccess(store.fullAccessState().rev, true);
  const refreshed = obj((await probe()).value);
  assert.deepEqual(seen.sort(), [0, 1, 2]);
  assert.equal(refreshed.refreshedCount, 3);
  assert.equal(refreshed.failedCount, 1);
  const reports = array(obj(array(refreshed.channels)[0]).accounts).map(obj);
  assert.equal(obj(reports.find(x => x.id === "one")?.quota).state, "available");
  assert.equal(obj(reports.find(x => x.id === "three")?.quota).state, "probe_failed");
  assert(obj(reports.find(x => x.id === "three")?.quota).reason);
  assert.doesNotMatch(JSON.stringify(refreshed), /test-fixture-|profileRef/);
  runtime.markCooldown("loop", a("two").profileRef, "rate_limited", 60_000);
  await assert.rejects(account({ action: "promote_account", accountId: "two" }), /account_is_not_configured_and_healthy/);
  await account({ action: "clear_cooldown", accountId: "two" });
  assert.equal(a("two").cooldownUntil, null);
  await account({ action: "set_failover_order", order: ["three", "one", "two"], autoFailover: false });
  assert.equal(runtime.view().failover.loop, false);
  assert(a("three").priority < a("one").priority && a("one").priority < a("two").priority);
  await ops.invoke("pi.runtime.probe", { channel: "loop", accountId: "two" }, signal, noGate);
  await account({ action: "promote_account", accountId: "two" });
  assert.equal(a("two").active, true);
  assert.equal(runtime.view().failover.loop, false);
  assert.equal(store.chatRoutes().front?.provider ?? store.getCompany().allowedModels[0]?.provider, selection().provider);
  const recent = obj((await ops.invoke("pi.diagnostics.recent", { kind: "probe_failed", channel: "loop", limit: 50 }, signal, noGate)).value);
  assert.equal(recent.count, 1);
});

test("深层脱敏覆盖额度、代理和近期诊断，保留数字与重置时间", async t => {
  const { store, runtime, stats, url } = await harness(t);
  const run = store.startRun({ kind: "chat", messageId: store.submitMessage({ clientId: "diag", content: "检查" }).id });
  store.submitDiagnosis({ targetRunId: run.id, signal: "friction", category: "experience", summary: "Bearer fixture-bearer",
    proposalTitle: 'remote returned {"cookie":"fixture-cookie"}', proposalSuggestion: "OAuth Token=fixture-oauth" });
  store.failRun(run.id, "test_failure");
  const base = runtime.view(), fetchedAt = Date.now();
  const ops = createRuntimeOps({ ...runtime, view: () => ({ ...base, proxies: [{ id: "local-proxy", url: url.replace("://", "://proxy-user:proxy-pass@") }], accounts: base.accounts.map(a => ({ ...a, identity: "owner@example.invalid", quota: {
    state: "probe_failed", reason: "API Key: fixture-key", source: "active_probe", tier: "ya29.fixture", fetchedAt,
    groups: [{ name: "sk-fixture", buckets: [{ id: "eyJfake", window: "daily", label: "正常标签", resetAt: new Date(fetchedAt).toISOString(),
      remaining: 2, limit: 4, remainingPercent: 50 }] }], balance: { currency: "USD", amount: 7, label: "AIzaExample" },
  } })) }) }, store, stats);
  const call = (name: string) => ops.invoke(name, {}, new AbortController().signal, noGate);
  const status = obj((await call("pi.runtime.status")).value);
  assert.deepEqual(status.proxies, [{ id: "local-proxy", url }]);
  assert.deepEqual(status.mcp, { count: 1, enabled: 1 });
  assert.equal(obj(status.allowedModels).count, setup.allowedModels.length);
  const a = obj(array(obj(array(status.channels).map(obj).find(c => c.id === "loop")).accounts)[0]);
  const q = obj(a.quota);
  assert.equal(obj(q.balance).amount, 7);
  assert.equal(q.fetchedAt, fetchedAt);
  const bucket = obj(array(obj(array(q.groups)[0]).buckets)[0]);
  assert.deepEqual([bucket.remaining, bucket.limit, bucket.resetAt], [2, 4, new Date(fetchedAt).toISOString()]);
  assert.equal(a.identity, "[已隐藏邮箱]");
  const diag = obj((await call("pi.diagnostics.recent")).value);
  assert.equal(diag.limit, 20);
  const items = array(diag.items).map(obj);
  assert(items.some(d => d.source === "diagnostic"));
  assert(items.some(d => d.kind === "run_failed" && obj(d.detail).failureKey === "test_failure"));
  assert.doesNotMatch(JSON.stringify([status, diag]), /owner@example|proxy-user|proxy-pass|sk-fixture|Bearer|fixture-(?:bearer|cookie|oauth|key)|ya29\.|AIzaExample|eyJfake/);
});

test("桌面暂存白名单包含新模块；校验已暂存副本和符号链接", () => {
  const modulePath = "apps/desktop/runtime-ops-tools.ts";
  const script = readFileSync(join(repo, "scripts/stage-desktop.mjs"), "utf8");
  assert.match(script, /"runtime-ops-tools"(?:,|\])/);
  const staged = join(repo, "apps/desktop/src-tauri/runtime", modulePath);
  const entry = lstatSync(staged, { throwIfNoEntry: false });
  if (entry) {
    assert(entry.isFile() && !entry.isSymbolicLink());
    assert.equal(readFileSync(staged, "utf8"), readFileSync(join(repo, modulePath), "utf8"));
  }
});

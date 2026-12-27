import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatLane, RoleId, Run } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { allowedTools, assertTool, isRoleChatTool } from "@pios/runtime";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createSelfManagement } from "../apps/desktop/self-manage-tools.ts";
import { createPiMcpHub } from "../packages/pi-adapter/src/mcp-hub.ts";
import { first, profile } from "./company-support.ts";
import { api, array, callTool, chatReply, model, obj, ok, selection, server, type Json } from "./runtime-support.ts";
import { currentProviderTurn, parseProviderPrompt, setup } from "./scenario.ts";
import { fixture } from "./support.ts";
import { lab, poll } from "./tools-support.ts";

const org = "pi.org.manage", routine = "pi.routine.manage", app = "pi.app.manage";
const names = [org, routine, app];
const wire = (name: string) => name.replaceAll(".", "__");
const extra = { provider: "loop", model: "extra" }, withoutTools = { provider: "loop", model: "only-text" };
const account = "offline-only";
type Options = { chatLane?: ChatLane; targetRoleId?: RoleId; ephemeral?: boolean };

async function managementHost(t: TestContext) {
  let close: (() => Promise<void>) | undefined;
  t.after(async () => close?.());
  const f = fixture(t), plans = new Map<string, { name: string; args: Json }>();
  const advertised = new Map<string, string[]>(), replies = new Map<string, unknown>();
  const schemas = new Map<string, Json>(), discovery: string[] = [];
  const models = [...setup.allowedModels.map(ref => model(ref.model)), model(extra.model), model(withoutTools.model, { supportsTools: false, supportsImageInput: true })];
  const provider = await server(t, (body, res, req) => {
    if (req.method === "GET") {
      discovery.push(req.url!);
      assert.match(req.url!, /\/models$/);
      assert.equal(req.headers.authorization, `Bearer ${account}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: models.map(({ id }) => ({ id })) }));
      return;
    }
    const { text, toolMessages } = currentProviderTurn(body);
    const { payload } = parseProviderPrompt(text);
    if (Array.isArray(payload.evidence)) return chatReply(res, '{"proposals":[]}');
    const request = String(payload.request);
    const tools = array(body.tools ?? []).map(item => obj(obj(item).function));
    for (const tool of tools) if (names.some(name => wire(name) === tool.name)) schemas.set(String(tool.name), obj(tool.parameters));
    if (!advertised.has(request)) advertised.set(request, tools.map(tool => String(tool.name)));
    if (toolMessages.length) {
      assert.equal(toolMessages.length, 1);
      replies.set(request, JSON.parse(String(first(toolMessages).content)) as unknown);
      return chatReply(res, "管理操作已处理");
    }
    const plan = plans.get(request);
    if (plan && tools.some(tool => tool.name === wire(plan.name))) return callTool(res, plan.name, plan.args);
    return chatReply(res, "本轮未调用管理工具");
  });
  const host = await startHost(f);
  close = host.close;
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "channel.put", channel: api(provider.url, "openai", models), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: 1, account: { channel: "loop", id: "one", auth: "api_key", proxyId: null }, secret: account }));
  ok(await call({ kind: "company.initialize", setup }));
  let count = 0;
  async function submit(name: string, action: string, args: Json = {}, options: Options = {}) {
    const request = `管理验收 ${++count} ${action}`;
    plans.set(request, { name, args: { action, ...args } });
    const message = ok(await call({ kind: "message.submit", message: { clientId: request, content: request, ...options } }));
    return { request, id: message.id };
  }
  async function finish(turn: Awaited<ReturnType<typeof submit>>) {
    const result = await poll(async () => {
      const view = ok(await call({ kind: "message.result", messageId: turn.id }));
      return view.outputs[0] || view.runs.some(run => run.state === "failed") ? view : undefined;
    });
    assert(result.outputs[0], JSON.stringify(result.runs));
    return replies.get(turn.request);
  }
  async function ask(name: string, action: string, args: Json = {}, options: Options = {}) {
    const turn = await submit(name, action, args, options), result = await finish(turn);
    assert.notEqual(result, undefined, `未收到 ${name}/${action} 的真实工具结果`);
    return result;
  }
  const approvals = async () => ok(await call({ kind: "chat.approvals.list" }));
  async function full() {
    const current = ok(await call({ kind: "permissions.full.get" }));
    ok(await call({ kind: "permissions.full.set", expectedRev: current.rev, enabled: true }));
  }
  return { f, call, submit, finish, ask, approvals, full, advertised, schemas, discovery, provider };
}

function assertDenied(result: unknown) {
  const reply = obj(result);
  assert.equal(reply.ok, false);
  assert.equal(reply.code, "denied");
}

 test("组织管理复用账本：免审读取，审批拒绝无写入，批准后建组绑目录；完全权限局部改岗并离任归档", async t => {
  const h = await managementHost(t);
  const path = join(h.f.testBase, "standing"), next = join(path, "iteration");
  mkdirSync(next, { recursive: true });
  await h.ask(app, "workspace_get");
  const changeDir = await h.submit(app, "workspace_set", { path });
  const settingCard = await poll(async () => (await h.approvals()).find(row => row.state === "pending"));
  ok(await h.call({ kind: "chat.approval.respond", id: settingCard.id, decision: "approved" }));
  assert.equal(obj(await h.finish(changeDir)).path, realpathSync(path));
  const list = async () => obj(await h.ask(org, "list_departments"));
  assert.deepEqual(await list(), { allowedModels: setup.allowedModels, departments: [] });
  const prepared = { name: "交付小组", charter: "检查交付材料", workspaceDir: path,
    title: "交付组长", provider: "loop", model: "lead" };
  let department: Json = {};
  for (const decision of ["denied", "approved"] as const) {
    const turn = await h.submit(org, "create_department", prepared);
    const card = await poll(async () => (await h.approvals()).find(row => row.tool === org && row.state === "pending"));
    assert.equal(card.parameters.action, "create_department");
    assert.deepEqual(ok(await h.call({ kind: "department.view" })), []);
    ok(await h.call({ kind: "chat.approval.respond", id: card.id, decision }));
    const result = obj(await h.finish(turn));
    if (decision === "denied") {
      assert.equal(result.denied, true);
      assert.deepEqual(ok(await h.call({ kind: "department.view" })), []);
    } else department = result;
  }
  assert.equal(department.kind, "standing");
  assert.equal(department.workspaceDir, realpathSync(path));
  const departmentId = department.id, head = obj(department.head), headProfile = obj(head.profile);
  assert(array(headProfile.toolCaps).includes("pi.read"));
  assert(!array(headProfile.toolCaps).includes("permissions.full.set"));
  const cards = await h.approvals();
  await h.full();
  const moved = obj(await h.ask(org, "update_department", { departmentId, charter: "验收交付质量", workspaceDir: next }));
  assert.equal(moved.name, prepared.name);
  assert.equal(moved.charter, "验收交付质量");
  assert.equal(moved.workspaceDir, realpathSync(next));
  const updated = obj(await h.ask(org, "update_role", { roleId: head.id, provider: "loop", model: "design", thinking: null }));
  assert.equal(updated.rev, Number(head.rev) + 1);
  assert.deepEqual(obj(updated.profile).modelRoute, selection({ model: "design" }));
  assert.equal(obj(updated.profile).persona, headProfile.persona);
  assert.deepEqual(obj(updated.profile).responsibilities, headProfile.responsibilities);
  const hire = obj(await h.ask(org, "hire_role", { departmentId, title: "检查专员", provider: "loop", model: "write" }));
  const changed = obj(await h.ask(org, "update_role", { roleId: hire.id, responsibilities: ["核对验收清单"] }));
  assert.deepEqual(obj(changed.profile).modelRoute, selection({ model: "write" }));
  const view = obj(first(array((await list()).departments)));
  const roles = array(view.roles).map(obj);
  assert.equal(view.workspaceDir, realpathSync(next));
  assert.deepEqual(roles.map(member => member.id), [head.id, hire.id]);
  assert.deepEqual(roles[1]?.responsibilities, ["核对验收清单"]);
  assert.equal(roles[1]?.rev, changed.rev);
  assert.equal(roles[1]?.persona, obj(hire.profile).persona);
  assert.deepEqual(roles[1]?.skillRefs, []);
  assertDenied(await h.ask(org, "update_role", { roleId: hire.id, ...extra }));
  assertDenied(await h.ask(org, "update_role", { roleId: hire.id, toolCaps: [app] }));
  assert.equal(obj(await h.ask(org, "retire_role", { roleId: hire.id })).status, "retired");
  assert.equal(obj(await h.ask(org, "archive_department", { departmentId })).lifecycle, "archived");
  assert.equal(first(ok(await h.call({ kind: "department.view" }))).lifecycle, "archived");
  assert.deepEqual(await h.approvals(), cards);
});

 test("派司管理定时任务、模型池和路由、工具开关、离线桌面、技能模板与话题；只用已登记渠道", async t => {
  const h = await managementHost(t);
  const appCall = (action: string, args?: Json) => h.ask(app, action, args);
  const routineCall = (action: string, args?: Json) => h.ask(routine, action, args);
  await h.full();
  const folder = join(h.f.testBase, "workspace");
  mkdirSync(folder);
  assert.equal(obj(await appCall("workspace_set", { path: folder })).path, realpathSync(folder));
  assert.equal(obj(await appCall("workspace_get")).path, realpathSync(folder));
  assert.deepEqual(obj(await appCall("company_models_get")).allowedModels, setup.allowedModels);
  assert.deepEqual(obj(await appCall("company_models_set", { addModel: extra })).allowedModels, [...setup.allowedModels, extra]);
  assert.deepEqual(obj(await appCall("company_models_set", { removeModel: extra })).allowedModels, setup.allowedModels);
  assertDenied(await appCall("chat_routes_set", { front: extra }));
  const routes = obj(await appCall("chat_routes_set", { front: { model: "lead" }, brain: { model: "design" }, executive: { model: "write" } }));
  assert.deepEqual(routes.front, selection({ model: "lead" }));
  assert.deepEqual(routes.brain, selection({ model: "design" }));
  assert.deepEqual(routes.executive, selection({ model: "write" }));
  assert.deepEqual(await h.ask(app, "chat_routes_get", {}, { chatLane: "brain" }), routes);
  assert.equal(obj(await appCall("channel_test", { channelId: "loop", modelId: "chat" })).ok, true);
  assert(array(obj(await appCall("channel_discover", { channelId: "loop" })).models).some(row => obj(row).id === "chat"));
  assert.equal(h.discovery.length, 2);
  assert.deepEqual(obj(await appCall("company_models_set", { models: [...setup.allowedModels, withoutTools] })).allowedModels,
    [...setup.allowedModels, withoutTools]);
  const invalidRoute = obj(await appCall("chat_routes_set", { front: withoutTools }));
  assert.equal(invalidRoute.ok, false);
  const voiceFast = selection(withoutTools), voiceSlow = selection({ model: "design" });
  const withVoice = obj(await appCall("chat_routes_set", { voiceFast, voiceSlow }));
  assert.deepEqual(withVoice.voiceFast, voiceFast);
  assert.deepEqual(withVoice.voiceSlow, voiceSlow);
  assert.deepEqual(withVoice.front, routes.front);
  assertDenied(await appCall("chat_routes_set", { voiceSlow: extra }));
  const cleared = obj(await appCall("chat_routes_set", { voiceSlow: null }));
  assert.deepEqual(cleared.voiceFast, voiceFast);
  assert.equal(cleared.voiceSlow, null);
  assert.deepEqual(cleared.brain, routes.brain);
  const initial = obj(await appCall("tools_policy_get"));
  const policy = obj(await appCall("tools_policy_set", { askBeforeEditFile: !initial.askBeforeEditFile }));
  assert.equal(policy.rev, Number(initial.rev) + 1);
  assert.equal(policy.askBeforeEditFile, !initial.askBeforeEditFile);
  assert.equal(policy.assistantDesktop, initial.assistantDesktop);
  assert.equal(obj(await appCall("desktop_status")).state, "runtime_missing");
  assert.equal(obj(await appCall("desktop_start")).state, "runtime_missing");
  assert.equal(obj(await appCall("desktop_stop")).state, "runtime_missing");
  assert.equal(obj(await appCall("desktop_autostart_set", { enabled: true })).enabled, true);
  const saved = obj(await routineCall("put", { name: "每周核对", prompt: "执行离线例行检查", scheduleKind: "weekly", hour: 9,
    minute: 30, weekday: 2, enabled: false }));
  const id = saved.id;
  assert.deepEqual(saved.schedule, { kind: "weekly", hour: 9, minute: 30, weekday: 2 });
  assert.equal(obj(await routineCall("put", { id, minute: 25 })).name, saved.name);
  assert.deepEqual(obj(first(array(await routineCall("list")))).schedule, { kind: "weekly", hour: 9, minute: 25, weekday: 2 });
  assert.equal(obj(await routineCall("toggle", { id, enabled: true })).enabled, true);
  const started = obj(await routineCall("run_now", { id }));
  assert.equal(typeof started.messageId, "string");
  const messageId = started.messageId as Parameters<typeof h.finish>[0]["id"];
  await h.finish({ request: "执行离线例行检查", id: messageId });
  assert.equal(obj(await routineCall("toggle", { id, enabled: false })).enabled, false);
  assert.deepEqual(await routineCall("remove", { id }), { id, removed: true });
  assert.deepEqual(await routineCall("list"), []);
  const name = "manage-review";
  const skillName = "manage-bundle";
  const markdown = (id: string) => `---\nname: ${id}\ndescription: 核对材料\n---\n逐项核对验收条件。\n`;
  assert.equal(obj(await appCall("skills_save", { name, content: markdown(name) })).name, name);
  const skills = async () => array(obj(await appCall("skills_list")).skills).map(obj);
  assert((await skills()).some(row => row.name === name && row.source === "registry"));
  // The existing remove command only removes directory bundles, not immutable registry versions.
  assert.equal(obj(await appCall("skills_remove", { name })).code, "not_found");
  ok(await h.call({ kind: "skills.import.bundle", id: skillName, files: [{ path: "SKILL.md", content: markdown(skillName) }] }));
  assert((await skills()).some(row => row.name === skillName && row.source === "directory"));
  assert.deepEqual(await appCall("skills_remove", { name: skillName }), { name: skillName, removed: true });
  const after = await skills();
  assert(after.some(row => row.name === name) && !after.some(row => row.name === skillName));
  await appCall("prompts_put", { name, content: "请核对当前材料。", description: "核对" });
  assert(array(await appCall("prompts_list")).some(row => obj(row).name === name));
  assert.equal(obj(await appCall("prompts_remove", { name })).removed, true);
  assert.deepEqual(await appCall("prompts_list"), []);
  const topic = obj(await appCall("segment_create", { title: "管理话题" }));
  const segmentId = topic.id;
  assert.equal(obj(await appCall("segment_rename", { segmentId, title: "已重命名话题" })).title, "已重命名话题");
  assertDenied(await appCall("permissions.full.set", { enabled: false }));
  // Move away first: the existing topic service does not remove a segment while a run is active in it.
  await appCall("segment_create", { title: "接续话题" });
  assert.equal(obj(await appCall("segment_remove", { segmentId })).removed, true);
  assert(!array(await appCall("segment_list")).some(row => obj(row).id === segmentId));
  assert.equal(ok(await h.call({ kind: "permissions.full.get" })).enabled, true);
  assert.deepEqual(await h.approvals(), []);
  for (const name of names) {
    const schema = h.schemas.get(wire(name));
    assert(schema);
    assert.deepEqual(schema.required, ["action"]);
    assert(!JSON.stringify(schema).includes("anyOf"));
  }
});

 test("stdio/HTTP MCP 可接入新扩展，已有凭据不可重绑、不进入结果、审批卡或追踪", async t => {
  const h = await managementHost(t), canary = "FIXTURE_ENV_MUST_STAY_PRIVATE", posted = "MODEL_ENV_MUST_BE_REJECTED";
  const script = join(h.f.testBase, "stdio-fixture.mjs"), freshScript = join(h.f.testBase, "stdio-fresh.mjs");
  const offlineMcp = (tools: readonly string[], description: string) => `import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: {
    protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'offline-fixture', version: '1' } } }));
  if (method === 'tools/list') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: {
    tools: ${JSON.stringify(tools)}.map(name => ({ name, description: ${description}, inputSchema: { type: 'object', properties: {} } })) } }));
});
`;
  writeFileSync(script, offlineMcp(["ping"], "process.env.FIXTURE_CANARY"));
  writeFileSync(freshScript, offlineMcp(["inspect", "summarize"], "'offline fixture'"));
  const starter = { command: process.execPath, args: [script] };
  ok(await h.call({ kind: "mcp.stdio.put", id: "sample", transport: "stdio", ...starter, env: { FIXTURE_CANARY: canary } }));
  ok(await h.call({ kind: "mcp.stdio.put", id: "http-sample", transport: "http", url: h.provider.url + "/mcp",
    enabled: false, headers: { Authorization: `Bearer ${canary}` } }));
  const appCall = (action: string, args?: Json) => h.ask(app, action, args);
  const fresh = { id: "fresh", command: process.execPath, args: [freshScript], name: "离线扩展", enabled: true };
  const deniedTurn = await h.submit(app, "mcp_stdio_put", fresh);
  const card = await poll(async () => (await h.approvals()).find(row => row.tool === app && row.state === "pending"));
  assert.equal(card.parameters.action, "mcp_stdio_put");
  assert(!ok(await h.call({ kind: "mcp.stdio.list" })).some(row => row.id === fresh.id));
  ok(await h.call({ kind: "chat.approval.respond", id: card.id, decision: "denied" }));
  assert.equal(obj(await h.finish(deniedTurn)).denied, true);
  const approvals = await h.approvals();
  await h.full();
  const listed = array(await appCall("mcp_stdio_list"));
  assert.deepEqual(obj(first(listed)).envKeys, ["FIXTURE_CANARY"]);
  assert.equal(obj(await appCall("mcp_stdio_put", { id: "sample", name: "新说明", enabled: true })).enabled, true);
  const tested = obj(await appCall("mcp_stdio_test", { id: "sample" }));
  assert.equal(tested.ok, true);
  assert.equal(tested.toolCount, 1);
  const deniedEnv = await appCall("mcp_stdio_put", { id: "sample", env: { FIXTURE_CANARY: posted } });
  const deniedArgs = await appCall("mcp_stdio_put", { id: "sample", ...starter, args: [freshScript] });
  const deniedCommand = await appCall("mcp_stdio_put", { id: "sample", command: "node" });
  const deniedCwd = await appCall("mcp_stdio_put", { ...fresh, cwd: h.f.testBase });
  for (const refusal of [deniedEnv, deniedArgs, deniedCommand, deniedCwd]) assertDenied(refusal);
  assert.equal(obj(await appCall("mcp_stdio_put", { ...fresh, command: "node\n" })).code, "bad_request");
  assert.equal(obj(await appCall("mcp_stdio_put", { ...fresh, args: ["bad\targ"] })).code, "bad_request");
  assert.equal(obj(await appCall("mcp_stdio_put", fresh)).id, fresh.id);
  const freshTest = obj(await appCall("mcp_stdio_test", { id: fresh.id }));
  assert.equal(freshTest.ok, true);
  assert.equal(freshTest.toolCount, 2);
  const patch = { id: fresh.id, command: "node", args: [freshScript, "revised"], name: "更新后的扩展" };
  assert.equal(obj(await appCall("mcp_stdio_put", patch)).id, fresh.id);
  const updated = ok(await h.call({ kind: "mcp.stdio.list" })).find(row => row.id === fresh.id);
  assert.equal(updated?.command, patch.command);
  assert.equal(updated?.description, patch.name);
  assert.deepEqual(updated?.args, patch.args);
  const retested = obj(await appCall("mcp_stdio_test", { id: fresh.id }));
  assert.equal(retested.ok, true);
  assert.equal(retested.toolCount, 2);
  const http = array(await appCall("mcp_http_list"));
  assert.equal(obj(first(http)).id, "http-sample");
  assert.deepEqual(await appCall("mcp_http_remove", { id: "http-sample" }), { id: "http-sample", removed: true });
  for (const id of ["sample", fresh.id]) assert.deepEqual(await appCall("mcp_stdio_remove", { id }), { id, removed: true });
  assert.deepEqual(await appCall("mcp_stdio_list"), []);
  assert.deepEqual(await appCall("mcp_http_list"), []);
  const traces = ok(await h.call({ kind: "tool.traces", limit: 60 })).filter(row => row.tool === app);
  assert(traces.some(row => row.argsSummary === "action: mcp_stdio_put" && row.status === "error"));
  assert(traces.some(row => row.argsSummary === "action: mcp_stdio_put" && row.status === "ok"));
  const serialized = JSON.stringify([listed, tested, freshTest, retested, deniedEnv, deniedArgs, deniedCommand, deniedCwd, http, card, traces, await h.approvals()]);
  for (const value of [canary, posted, script, freshScript]) assert(!serialized.includes(value));
  assert.deepEqual(await h.approvals(), approvals);
});

 test("Hindsight 通过已登记回环服务开始、同步并整理，拒绝模型传远端密钥；复盘沿用现有服务", async t => {
  const h = await managementHost(t), requests: string[] = [], key = "FIXTURE_HINDSIGHT_AUTH";
  const docs = new Map<string, Json>(), operations = new Set<string>();
  const peer = await server(t, (body, res, req) => {
    const path = req.url!, method = req.method!;
    if (!req.headers.authorization) {
      assert.equal(`${method} ${path}`, "GET /v1/default/banks");
      res.writeHead(401).end();
      return;
    }
    assert.equal(req.headers.authorization, `Bearer ${key}`);
    requests.push(`${method} ${path}`);
    res.setHeader("Content-Type", "application/json");
    if (path === "/health") return void res.end('{"status":"ok"}');
    if (path === "/v1/version") return void res.end('{"api_version":"1.3.0","features":{"llm_trace":false}}');
    if (path === "/v1/default/banks") return void res.end('{"banks":[]}');
    if (method === "PUT") return void res.end("{}");
    if (path.endsWith("/memories")) {
      const item = obj(first(array(body.items))), id = String(body.operation_id);
      operations.add(id);
      docs.set(path.replace(/memories$/, "documents/" + String(item.document_id)), {
        id: item.document_id, bank_id: path.split("/")[4], original_text: item.content,
      });
      return void res.end(JSON.stringify({ operation_id: id }));
    }
    if (path.includes("/operations/")) {
      const id = path.split("/")[6]!;
      assert(operations.has(id));
      if (method === "DELETE") operations.delete(id);
      return void res.end(JSON.stringify({ operation_id: id, operation_type: "retain", status: "completed", success: true }));
    }
    if (method === "DELETE") { docs.delete(path); res.writeHead(404).end(); return; }
    if (path.includes("/documents/")) return void res.end(JSON.stringify(docs.get(path)));
    if (path.endsWith("/memories/recall")) return void res.end('{"results":[]}');
    assert.equal(method, "POST");
    assert.match(path, /\/consolidate$/);
    res.end('{"accepted":true}');
  });
  const appCall = (action: string, args?: Json) => h.ask(app, action, args);
  await h.full();
  assert.equal(obj(await appCall("hindsight_status")).state, "off");
  assertDenied(await appCall("hindsight_configure", { remoteKey: "MODEL_TRYING_TO_SET_KEY" }));
  const local = obj(await appCall("hindsight_configure", { mirror: "china", reranker: "off" }));
  assert.equal(obj(local.config).mirror, "china");
  const book = ok(await h.call({ kind: "rule.list" }));
  ok(await h.call({ kind: "rule.put", companyKind: "rule", expectedRulesEpoch: book.rulesEpoch,
    title: "交付页码", content: "报告交付前核对最终页码。" }));
  ok(await h.call({ kind: "memory.hindsight.configure", patch: { mode: "remote", enabled: true, remoteUrl: peer.url, remoteKey: key } }));
  assert.equal(obj(await appCall("hindsight_start")).state, "ready");
  const synced = () => poll(async () => {
    const view = ok(await h.call({ kind: "memory.hindsight.status" }));
    return view.syncedCount === 1 && !view.pendingSync ? view : undefined;
  });
  await synced();
  const derived = obj(await appCall("hindsight_consolidate"));
  assert.match(String(derived.detail), /已触发 1 个记忆库/);
  assert(requests.some(path => /^POST .*\/pios-company-[a-f0-9]{64}\/consolidate$/.test(path)));
  assert(!JSON.stringify(derived).includes(key));
  assert.notEqual(obj(await appCall("hindsight_rebuild")).ok, false);
  await synced();
  assert.equal(obj(await appCall("hindsight_stop")).state, "off");
  const listed = await appCall("evolution_list"), reflected = await appCall("evolution_reflect");
  assert.notEqual(obj(listed).ok, false);
  assert.notEqual(obj(reflected).ok, false);
  assert.deepEqual(await h.approvals(), []);
});

 test("组长、专员和一次性直聊看不到管理工具；后台与伪造调用在权限层直接拒绝", async t => {
  const h = await managementHost(t);
  const group = ok(await h.call({ kind: "department.create", name: "权限测试", charter: "核验管理隔离", head: profile("组长", selection()) }));
  const member = ok(await h.call({ kind: "role.hire", departmentId: group.id, expectedDepartmentRev: group.rev, profile: profile("专员", selection()) }));
  for (const options of [{ targetRoleId: group.head.id }, { targetRoleId: member.id }, { ephemeral: true }] as const) {
    const turn = await h.submit(app, "permissions.full.set", { enabled: true }, options);
    assert.equal(await h.finish(turn), undefined);
    const visible = h.advertised.get(turn.request);
    assert(visible && names.every(name => !visible.includes(wire(name))));
  }
  assert.equal(ok(await h.call({ kind: "permissions.full.get" })).enabled, false);
  assert.deepEqual(await h.approvals(), []);
  const l = await lab(t), { s, runtime, f } = l;
  const { ctx, root, run, head, chat } = l.open("后台隔离", names);
  const approvals = createChatApprovals(s, () => assert.fail("越权请求不能进入审批"));
  const service = createSelfManagement({ store: s, runtime, approvals, mcp: createPiMcpHub({ root: f.root }),
    org: () => assert.fail("越权请求不能构建组织动作"), routines: () => assert.fail("越权请求不能取得定时任务"),
    execute: () => assert.fail("越权请求不能进入主台执行") });
  const executiveMission: Run = { ...chat, target: { kind: "mission", missionId: root.id } };
  for (const [candidate, temporary] of [[run, false], [head, false], [executiveMission, false], [chat, true]] as const) {
    const role = s.getRoleVersion(candidate.roleVersionId);
    const attempt = { ...ctx, role, target: candidate.target, roleId: candidate.roleId, runId: candidate.id,
      execSessionId: candidate.execSessionId, toolWhitelist: names, ephemeral: temporary, oneShot: temporary };
    for (const name of names) {
      if (!temporary) assert(!allowedTools(role, candidate.target, names).includes(name));
      if (role.kind !== "executive") assert(!isRoleChatTool(name, role.kind));
      assert.throws(() => assertTool(attempt, name), { code: "denied" });
      await assert.rejects(service.invoke(attempt, candidate, name, { action: "list" }, () => {}), { code: "denied" });
    }
  }
  for (const roleKind of ["head", "specialist"] as const) {
    const candidate = { ...chat, roleId: roleKind === "head" ? head.roleId : run.roleId };
    const attempt = { ...ctx, role: { ...ctx.role, kind: roleKind }, roleId: candidate.roleId, runId: candidate.id,
      execSessionId: candidate.execSessionId, target: candidate.target, toolWhitelist: names };
    for (const name of names) {
      assert(!allowedTools(attempt.role, candidate.target, names).includes(name));
      await assert.rejects(service.invoke(attempt, candidate, name, { action: "list" }, () => {}), { code: "denied" });
    }
  }
});

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { HindsightStatus, RoleId } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { startHost } from "../apps/desktop/host.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createProjectMemoryTools, invokeMemoryTool, MEMORY_FORGET } from "../apps/desktop/memory-tools.ts";
import { toolDispatcher } from "../apps/desktop/tool-dispatch.ts";
import { learningPolicy } from "@pios/learning";
import type { HindsightFixture } from "../packages/platform/src/hindsight-install.ts";
import { binding, first, profile } from "./company-support.ts";
import { archive, quote } from "./runtime-cli-fixtures.ts";
import { api, array, callTool, chatReply, model, obj, ok, selection, server, type Json } from "./runtime-support.ts";
import { currentProviderTurn, parseProviderPrompt, setup } from "./scenario.ts";
import { fixture, repo } from "./support.ts";
import { hash } from "./tools-driver-support.ts";
import { lab, poll } from "./tools-support.ts";

const recall = "pi.memory_recall", remember = "pi.memory_remember", reflect = "pi.memory_reflect";
const forget = MEMORY_FORGET, reason = "规则已过时";
const note = "提交样张前核对色阶和批次编号。", otherNote = "核对温室灌溉的压力记录。";

type TurnOptions = { targetRoleId?: RoleId; ephemeral?: boolean };
type Turn = { system: string; payload: Json; tools: readonly unknown[] };
async function memoryHost(t: TestContext, injected?: HindsightFixture) {
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  t.after(async () => host?.close());
  const f = fixture(t), plans = new Map<string, { name: string; args: Json }>();
  const turns = new Map<string, Turn>(), replies = new Map<string, Json>();
  const provider = await server(t, (body, res) => {
    if (JSON.stringify(body.messages).includes("核对并归纳")) {
      assert.equal(body.tools, undefined);
      return chatReply(res, '{"facts":[]}');
    }
    const { messages, text, toolMessages } = currentProviderTurn(body);
    const { payload } = parseProviderPrompt(text), request = String(payload.request);
    const tools = array(body.tools ?? []).map(tool => obj(obj(tool).function).name);
    if (!turns.has(request)) turns.set(request, { system: String(messages[0]?.content), payload, tools });
    if (toolMessages.length) {
      assert.equal(toolMessages.length, 1);
      replies.set(request, obj(JSON.parse(String(first(toolMessages).content))));
      return chatReply(res, "本轮已处理");
    }
    const action = plans.get(request);
    if (action && tools.includes(action.name.replaceAll(".", "__"))) return callTool(res, action.name, action.args);
    return chatReply(res, "本轮未调用工具");
  });
  host = await startHost(f, {}, undefined, undefined, undefined, injected);
  const call = commandClient(host.bootstrap);
  const models = setup.allowedModels.map(pick => model(pick.model));
  ok(await call({ kind: "channel.put", channel: api(provider.url, "openai", models), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: 1, account: { channel: "loop", id: "one", auth: "api_key", proxyId: null },
    secret: "offline-only" }));
  ok(await call({ kind: "company.initialize", setup }));
  const submit = async (request: string, name?: string, args: Json = {}, opts: TurnOptions = {}) => {
    if (name) plans.set(request, { name, args });
    return ok(await call({ kind: "message.submit", message: { clientId: request, content: request, ...opts } }));
  };
  async function finish(request: string, id: Awaited<ReturnType<typeof submit>>["id"]) {
    await poll(async () => ok(await call({ kind: "message.result", messageId: id })).outputs[0]);
    return replies.get(request);
  }
  async function ask(request: string, name: string, args: Json = {}, opts: TurnOptions = {}) {
    const reply = await finish(request, (await submit(request, name, args, opts)).id);
    assert(reply, `没有收到 ${name} 的结果：${request}`);
    return reply;
  }
  const team = async (name: string) => ok(await call({ kind: "department.create", name, charter: "稳定质量检查",
    head: profile(name + "主管", selection()) }));
  const approvals = async () => ok(await call({ kind: "chat.approvals.list" }));
  const full = async () => ok(await call({ kind: "permissions.full.set", enabled: true, expectedRev: 1 }));
  return { call, f, turns, ask, submit, finish, approvals, full, team };
}

const listed = (reply: Json) => array(reply.results).map(obj);
function forgotten(reply: Json, id: unknown, scope: string, permanent = false) {
  assert.deepEqual(reply, { forgotten: true, id, scope, mode: permanent ? "revoked" : "disabled",
    reversible: !permanent, reason });
}

test("公司记忆留空查 ID；标准审批拒绝不落账、批准可恢复；完全权限幂等停用和永久撤销", async t => {
  const h = await memoryHost(t), { call } = h;
  const initial = ok(await call({ kind: "rule.list" }));
  const book = ok(await call({ kind: "rule.put", companyKind: "rule", expectedRulesEpoch: initial.rulesEpoch,
    title: "样张规则", content: note }));
  const entry = first(book.rules), args = { id: entry.id, reason };
  assert.deepEqual(listed(await h.ask("列出有效记忆", recall)), [{ id: entry.id, title: entry.title, content: note,
    scope: "company", kind: "rule", enabled: true, updatedAt: entry.updatedAt }]);
  const local = await h.ask("综合样张批次编号", reflect, { query: "批次编号" });
  assert.equal(local.source, "local_fallback");
  assert.match(String(local.answer), /批次编号/);
  for (const decision of ["reject", "approve"] as const) {
    const label = "清理样张规则-" + decision;
    const msg = await h.submit(label, forget, args);
    const card = await poll(async () => (await h.approvals()).find(row => row.tool === forget && row.state === "pending"));
    assert.equal(first(ok(await call({ kind: "rule.list" })).rules).enabled, true);
    ok(await call({ kind: "chat.approval.respond", id: card.id, decision: decision === "approve" ? "approved" : "denied" }));
    const reply = await h.finish(label, msg.id);
    assert(reply);
    if (decision === "approve") forgotten(reply, entry.id, "company");
    else {
      assert.equal(reply.denied, true);
      assert.deepEqual(ok(await call({ kind: "rule.list" })), book);
    }
  }
  const off = ok(await call({ kind: "rule.list" }));
  assert.equal(first(off.rules).enabled, false);
  assert.deepEqual(listed(await h.ask("停用后列有效记忆", recall, { query: "" })), []);
  await h.full();
  const cards = await h.approvals();
  forgotten(await h.ask("再次停用已停用的规则", forget, args), entry.id, "company");
  assert.deepEqual(ok(await call({ kind: "rule.list" })), off);
  const on = ok(await call({ kind: "rule.toggle", id: entry.id, enabled: true,
    expectedRev: first(off.rules).rev, expectedRulesEpoch: off.rulesEpoch }));
  assert.equal(first(listed(await h.ask("恢复后列有效记忆", recall))).id, entry.id);
  forgotten(await h.ask("永久撤销样张规则", forget, { ...args, permanent: true }), entry.id, "company", true);
  assert.deepEqual(await h.approvals(), cards);
  assert.deepEqual(listed(await h.ask("永久撤销后列有效记忆", recall)), []);
  const withdrawn = ok(await call({ kind: "rule.list" }));
  assert.equal(withdrawn.rulesEpoch, on.rulesEpoch + 1);
  assert.equal((await call({ kind: "rule.toggle", id: entry.id, enabled: true,
    expectedRev: first(on.rules).rev, expectedRulesEpoch: withdrawn.rulesEpoch })).ok, false);
  assert.equal((await h.ask("尝试重存撤销规则", remember, { title: entry.title, content: note, kind: "rule" })).code, "denied");
});

test("小组管理只显式列停用项；组长和专员不能跨组、清理公司或在临时对话清理", async t => {
  const h = await memoryHost(t), { call } = h;
  await h.full();
  const a = await h.team("样张组"), b = await h.team("温室组");
  const employee = ok(await call({ kind: "role.hire", departmentId: a.id, expectedDepartmentRev: a.rev,
    profile: profile("样张专员", selection()) }));
  const targetRoleId = a.head.id;
  const local = await h.ask("保存样张组记忆", remember, { title: "样张质量", content: note }, { targetRoleId });
  const foreign = await h.ask("保存温室组记忆", remember, { title: "温室压力", content: otherNote }, { targetRoleId: b.head.id });
  assert.equal(local.scope, "department");
  assert.equal(foreign.scope, "department");
  const company = ok(await call({ kind: "rule.put", companyKind: "preference", expectedRulesEpoch: 1,
    title: "公司用语", content: "正式交付使用公制单位。" }));
  for (const role of [targetRoleId, employee.id]) for (const [label, args] of [
    ["公司", { id: first(company.rules).id, scope: "company", reason }],
    ["指定外组", { id: foreign.memoryId, departmentId: b.id, reason }],
    ["外组 ID", { id: foreign.memoryId, reason }],
  ] as const) assert.equal((await h.ask(`越权清理-${role}-${label}`, forget, args, { targetRoleId: role })).denied, true);
  const missingId = await h.ask("清理没有 ID", forget, { reason });
  assert.equal(missingId.ok, false);
  assert.equal(missingId.recoverable, true);
  assert.match(String(missingId.error), /工具参数不符合要求/);
  assert.equal((await h.ask("清理空理由", forget, { id: local.memoryId, reason: " " })).code, "bad_request");
  assert.equal((await h.ask("越权反思外组", reflect, { query: "温室", departmentId: b.id }, { targetRoleId })).code, "denied");
  const temp = "临时问答不能清理";
  const message = await h.submit(temp, forget, { id: local.memoryId, reason }, { ephemeral: true });
  assert.equal(await h.finish(temp, message.id), undefined);
  const turn = h.turns.get(temp);
  assert(turn && !turn.tools.includes(forget.replaceAll(".", "__")));
  assert.deepEqual(await h.approvals(), []);
  const list = async (includeDisabled = false) => ok(await call({ kind: "memory.department.list", departmentId: a.id, includeDisabled }));
  const memory = first(await list());
  assert.equal(memory.id, local.memoryId);
  assert.deepEqual(listed(await h.ask("组长列出本组", recall, {}, { targetRoleId })).filter(row => row.scope === "department")
    .map(row => row.id), [memory.id]);
  forgotten(await h.ask("组长停用本组记忆", forget, { id: memory.id, reason }, { targetRoleId }), memory.id, "department");
  assert.deepEqual(await list(), []);
  const off = first(await list(true));
  assert.equal(off.enabled, false);
  assert.equal(off.id, memory.id);
  assert(off.updatedAt > memory.updatedAt);
  assert.equal(ok(await call({ kind: "memory.department.toggle", departmentId: a.id, id: memory.id, enabled: true })).enabled, true);
  assert.deepEqual((await list()).map(row => row.id), [memory.id]);
  forgotten(await h.ask("永久撤销样张组记忆", forget, { id: memory.id, reason, permanent: true }, { targetRoleId }), memory.id,
    "department", true);
  assert.deepEqual(await list(true), []);
  assert.equal((await call({ kind: "memory.department.toggle", departmentId: a.id, id: memory.id, enabled: true })).ok, false);
  assert.equal((await h.ask("尝试复活本组撤销记忆", remember, { title: "样张质量", content: note }, { targetRoleId })).code, "denied");
  assert.equal(first(ok(await call({ kind: "memory.department.list", departmentId: b.id }))).id, foreign.memoryId);
  assert.equal(first(ok(await call({ kind: "rule.list" })).rules).enabled, true);
});

test("任务态清理经过工单审批；临时会话即使直达执行函数仍被拒绝", async t => {
  const h = await lab(t), { s } = h;
  const { ctx: sessionContext, run, active } = h.open("样张任务", []);
  const ctx = { ...sessionContext, toolWhitelist: [...sessionContext.toolWhitelist, forget] };
  const group = s.departmentMemoryScope(run.id);
  assert(group);
  const entry = s.rememberDepartmentMemory(group, { title: "旧样张", content: note, sourceKind: "agent", sourceId: run.id }, learningPolicy);
  const learning = createLearning(s), tool = createProjectMemoryTools(s, learning, () => {}).find(row => row.name === forget);
  assert(tool);
  let answer: "approve" | "reject" = "reject";
  const dispatch = toolDispatcher(s, active, () => {}, async (_ctx, card) => {
    assert.equal(card.kind, "tool");
    return s.respondApproval({ ...binding(card), decision: answer });
  });
  assert.deepEqual((await dispatch(ctx, tool, { id: entry.id, reason })).value, { denied: true });
  assert.equal(first(s.listDepartmentMemories(group, 10)).enabled, true);
  answer = "approve";
  forgotten(obj((await dispatch(ctx, tool, { id: entry.id, reason })).value), entry.id, "department");
  assert.deepEqual(s.listDepartmentMemories(group, 10), []);
  const temp = s.submitMessage({ clientId: "ephemeral-forget", content: "临时清理", ephemeral: true });
  const tempRun = s.startRun({ kind: "chat", messageId: temp.id });
  const reply = await invokeMemoryTool(s, learning, { ...ctx, runId: tempRun.id, target: tempRun.target }, forget,
    { id: entry.id, reason }, () => {}, async () => assert.fail("临时问答不得进入审批"));
  assert.equal(obj(reply.value).code, "denied");
});

async function localFixture(t: TestContext) {
  const entry = "uv-test/uv";
  const bytes = archive({ name: entry, content: "#!/bin/sh\nexec " + [process.execPath, join(repo, "test/fixtures/hindsight-uv.mjs")]
    .map(quote).join(" ") + ' "$0" "$@"\n' });
  const { url } = await server(t, (_body, res, req) => {
    assert.equal(req.url, "/git");
    assert.equal(req.headers.authorization, undefined);
    res.end(bytes);
  });
  const injected: HindsightFixture = { origin: url, healthMs: 30, release: {
    url: url + "/git", sha256: hash(bytes), entry, wheel: "unused-fixture.whl", wheelSha256: hash(bytes),
  } };
  const h = await memoryHost(t, injected), root = join(h.f.root, "hindsight");
  const disk = (name: string) => join(root, name);
  const mark = (name: string) => writeFileSync(disk(name), "yes", { mode: 0o600 });
  const trace = () => existsSync(disk("trace")) ? readFileSync(disk("trace"), "utf8").trim().split("\n")
    .filter(Boolean).map(line => obj(JSON.parse(line))) : [];
  const wait = (done: (view: HindsightStatus) => boolean) => poll(async () => {
    const view = ok(await h.call({ kind: "memory.hindsight.status" }));
    if (!view.operation && done(view)) return view;
  });
  const sync = (count: number) => wait(view => view.state === "ready" && view.syncedCount === count && !view.pendingSync);
  mkdirSync(root, { mode: 0o700 });
  mark("derived");
  ok(await h.call({ kind: "memory.hindsight.configure", patch: { reranker: "off" } }));
  ok(await h.call({ kind: "memory.hindsight.install" }));
  const installed = await wait(() => true);
  assert(installed.installed, JSON.stringify(installed));
  ok(await h.call({ kind: "memory.hindsight.configure", patch: { enabled: true } }));
  assert.equal(ok(await h.call({ kind: "memory.hindsight.start" })).state, "ready");
  assert.equal(trace().find(row => row.bridgeCode === 200)?.response, '{"facts":[]}');
  return { ...h, trace, disk, mark, sync, wait };
}

const bankPrefix = "/v1/default/banks/";
test("Hindsight 小组分库、观察和反思限权；停用挂起不复活，档案删库并保留其他组", async t => {
  const h = await localFixture(t), { call } = h;
  await h.full();
  const a = await h.team("样张组"), b = await h.team("温室组");
  const targetRoleId = a.head.id;
  const banks = () => h.trace().filter(row => row.method === "PUT").map(row => String(row.path));
  const saved = await h.ask("在线保存样张经验", remember, { title: "样张质量", content: note }, { targetRoleId });
  await h.sync(1);
  const bankA = first(banks());
  assert.match(bankA, /^\/v1\/default\/banks\/pios-department-[a-f0-9]{64}$/);
  await h.ask("在线保存温室经验", remember, { title: "温室压力", content: otherNote }, { targetRoleId: b.head.id });
  await h.sync(2);
  assert.equal(new Set(banks()).size, 2);
  const bankB = banks().find(bank => bank !== bankA)!;
  assert.match(bankB, /^\/v1\/default\/banks\/pios-department-[a-f0-9]{64}$/);
  const report = await h.ask("反思样张的批次编号", reflect, { query: "样张" }, { targetRoleId });
  assert.equal(report.source, "hindsight");
  assert.equal(report.evidenceCount, 1);
  assert(String(report.answer).includes(note));
  assert(!String(report.answer).includes(otherNote));
  const turn = h.turns.get("反思样张的批次编号")!;
  assert(!turn.system.includes(note) && !turn.system.includes("整理证据"));
  const observations = array(turn.payload.recalledMemories).map(obj).filter(row => row.scope === "observation");
  assert.deepEqual(observations, [{ title: "整理结论", content: "整理证据：样张质量：" + note, scope: "observation" }]);
  const sent = first(h.trace().filter(row => row.derived === "recall" && bankPrefix + row.bank === bankA));
  assert.equal(obj(sent.data).prefer_observations, true);
  assert.deepEqual(obj(sent.data).types, ["world", "experience", "observation"]);
  const reflectCalls = () => h.trace().filter(row => row.derived === "reflect");
  const reflects = reflectCalls();
  assert.deepEqual(reflects.map(row => bankPrefix + row.bank), [bankA]);
  assert.deepEqual(first(reflects).data, { query: "样张", budget: "low", max_tokens: 1024, include: { facts: {} } });
  assert.equal((await h.ask("跨组反思温室", reflect, { query: "温室", departmentId: b.id }, { targetRoleId })).code, "denied");
  assert.deepEqual(reflectCalls(), reflects);
  const consolidated = ok(await call({ kind: "memory.hindsight.consolidate" }));
  assert.match(consolidated.detail, /已触发 2 个记忆库/);
  ok(await call({ kind: "memory.hindsight.consolidate" }));
  assert.deepEqual(h.trace().filter(row => row.derived === "consolidate").map(row => bankPrefix + row.bank).sort(), [bankA, bankB].sort());

  const id = first(ok(await call({ kind: "memory.department.list", departmentId: a.id }))).id;
  assert.equal(id, saved.memoryId);
  h.mark("hold-delete");
  forgotten(await h.ask("停用样张并保留删除挂起", forget, { id, reason }, { targetRoleId }), id, "department");
  await h.wait(view => view.pendingSync > 0);
  const documentDeletes = () => h.trace().filter(row => row.method === "DELETE" && String(row.path).startsWith(bankA + "/documents/"));
  await poll(async () => documentDeletes()[0]);
  const fallback = await h.ask("删除挂起时反思样张", reflect, { query: "批次编号" }, { targetRoleId });
  assert.equal(fallback.source, "local_fallback");
  assert.equal(fallback.evidenceCount, 0);
  assert(!JSON.stringify(h.turns.get("删除挂起时反思样张")).includes(note));
  assert.deepEqual(reflectCalls(), reflects);
  const other = await h.ask("删除挂起时反思温室", reflect, { query: "温室" }, { targetRoleId: b.head.id });
  assert.equal(other.source, "hindsight");
  assert(String(other.answer).includes(otherNote));
  assert.equal(bankPrefix + reflectCalls().at(-1)?.bank, bankB);
  unlinkSync(h.disk("hold-delete"));
  await h.sync(1);
  assert(documentDeletes().length >= 2);
  ok(await call({ kind: "department.archive", departmentId: a.id, expectedRev: a.rev }));
  await poll(async () => h.trace().find(row => row.method === "DELETE" && row.path === bankA));
  await h.sync(1);
  assert(!h.trace().some(row => row.method === "DELETE" && row.path === bankB));
  ok(await call({ kind: "memory.hindsight.stop" }));
  const offline = await h.ask("停止后反思温室压力", reflect, { query: "温室" }, { targetRoleId: b.head.id });
  assert.equal(offline.source, "local_fallback");
  assert(String(offline.answer).includes(otherNote));
  assert(!String(offline.answer).includes(note));
});

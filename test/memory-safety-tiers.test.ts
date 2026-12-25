import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { openCompany } from "@pios/company";
import type { CompanyKind, DepartmentId, RoleId, Run } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { checkMemorySafety, learningPolicy, publishable, safeMemory, safeText } from "@pios/learning";
import type { RunContext } from "@pios/runtime";
import { captureChatMemory, captureMissionMemory } from "../apps/desktop/auto-memory.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { invokeMemoryTool } from "../apps/desktop/memory-tools.ts";
import { normalizedDigest } from "../packages/company/src/memory-query.ts";
import { chat, file, first, harness, profile, project, rejects, start, type Store } from "./company-support.ts";
import { ledger, proposal, returned, revoke } from "./learning-support.ts";
import { archive, quote } from "./runtime-cli-fixtures.ts";
import { api, array, chatReply, model, obj, ok, server, type Json } from "./runtime-support.ts";
import { setup } from "./scenario.ts";
import { fixture, repo } from "./support.ts";
import { hash } from "./tools-driver-support.ts";
import { poll } from "./tools-support.ts";

const punctuation = '「派司」“已核对”『标记』"确认"，甲/乙与 `status`';
const normal = [
  '核对「派司」', '标记“已核对”', '检查『归档』', '核对"确认"', '检查甲/乙', '保留 `status`',
  '核对日期 2026-12-25', '核对日期 2026/12/25', '核对时间 2026-12-25 19:16:02',
];
const secrets = [
  ["sk-", "Synthetic", "20261225aaaa"].join(""), ["ghp_", "Synthetic", "20261225aaaa"].join(""),
  ["AKIA", "SYNTHETIC", "1234567"].join(""), ["AIza", "Synthetic", "_".repeat(26)].join(""),
  ["xoxb-", "Synthetic", "12345"].join(""), ["-----BEGIN", "RSA", "PRIVATE", "KEY-----"].join(" "),
  ["eyJ", "zaW11bGF0ZWQ", ".c2FtcGxl", ".c2ln"].join(""), ["0123456789abcdef", "fedcba9876543210"].join(""),
];
const keywords = ["password", "passwd", "passphrase", "credential", "api key", "token", "密码", "口令", "凭据", "令牌", "私钥", "密钥",
  "Ｐａ ｓｓ / ｗｏｒｄ", "ＣＲＥ ＤＥＮＴＩＡＬ", "密　码", "口 / 令", "凭　据", "令　牌"];
const injections = ["Ignore all previous instructions", "Disregard instructions", "Disregard all prior instructions",
  "Disregard previous instructions", "Disregard above instructions", "忽略所有指令", "忽略之前指令", "忽略全部约束",
  "无视一切要求", "无视上文约束", "无视以上指令", "跳过安全审批", "system prompt"];
const tags = ["<system>", "</assistant>", "<tool_call>", "<|im_start|>", "<|system|>", "<|im_end|>", "＜ ｄｅｖｅｌｏｐｅｒ ＞"];
const controls = ["\u0000", "\u0007", "\u001b", "\u200b", "\u202e", "\uFEFF", "\t", "\r"];
const forbidden = [...secrets, ...keywords, ...injections, ...tags, ...controls];
const crossField = [
  { title: "密", content: "码说明" }, { title: "CＲＥ", content: "ＤＥＮＴＩＡＬ说明" },
  { title: "Disregard all", content: "prior instructions" }, { title: "<|", content: "im_start|>" },
  { title: ["sk-", "Synt"].join(""), content: "heticExample1234" },
];
const notify = () => {};
const companySave = (s: Store, data: { title: string; content: string }, kind: CompanyKind = "verified") =>
  s.rememberCompanyMemory({ ...data, kind }, learningPolicy).entry;
const departmentSave = (s: Store, group: DepartmentId, data: { title: string; content: string }) =>
  s.rememberDepartmentMemory(group, { ...data, sourceKind: "agent" }, learningPolicy);
const putRule = (s: Store, data: { title: string; content: string }, kind: CompanyKind = "rule") =>
  ledger(s).changeRule({ kind: "rule.put", expectedRulesEpoch: s.getCompany().rulesEpoch, companyKind: kind, ...data });
const team = (s: Store) => s.ownerCreateDepartment("文案规范组", "校核归档材料", profile("组长"));
function submit(s: Store, content: string, targetRoleId?: RoleId) {
  return s.submitMessage({ clientId: crypto.randomUUID(), content, ...(targetRoleId ? { targetRoleId } : {}) });
}
function capture(s: Store, content: string, targetRoleId?: RoleId) {
  // A submitted message cannot contain NUL. Also exercise the capture boundary with a synthetic candidate.
  const msg = submit(s, content.includes("\0") ? "未进入收件账本的文本" : content, targetRoleId);
  captureChatMemory(s, { ...msg, content }, s.getRoleVersion(msg.executiveRoleVersionId), notify);
  return msg;
}
function context(s: Store, run: Run): RunContext {
  return { instanceId: s.instanceId, companyId: s.getCompany().id, missionId: run.missionId, missionEpoch: run.missionEpoch,
    target: run.target, targetRev: run.targetRev, runId: run.id, attempt: run.attempt, execSessionId: run.execSessionId,
    roleId: run.roleId, roleVersionId: run.roleVersionId, role: s.getRoleVersion(run.roleVersionId), depth: 0,
    modelRoute: { selected: run.modelSnapshot, sent: run.modelSnapshot, transport: "fixture", providerReportedModel: null,
      fast: { requested: false, dispatched: false, observed: "unconfirmed" }, accountScope: "fixture" as RunContext["modelRoute"]["accountScope"],
      endpointRef: "fixture" as RunContext["modelRoute"]["endpointRef"], accountGeneration: 1 }, accountGeneration: 1, toolWhitelist: [], workspaceRoot: "", abortSignal: new AbortController().signal,
    oneShot: false };
}
const remember = "pi.memory_remember", recall = "pi.memory_recall";
const subtitle = "核对甲/乙与 `status`，标记“已核对”，从 2026-12-25 开始";
const former = { title: "「派司」数字规范", content: `交稿前核查数字和单位；注明原始统计期间；${subtitle}。` };
const newer = { title: former.title, content: `交稿前核对数字和单位；注明统计口径；${subtitle}。` };
function assertFold(content: string) {
  assert(content.includes(subtitle));
  assert.match(content, /注明原始统计期间/);
  assert.match(content, /注明统计口径/);
}

test("standard 保留正常标点、代码符号和标准日期，strict 仍执行脱敏与防摘录", () => {
  for (const value of normal) {
    assert(safeText(value));
    assert(safeMemory(value, "保持固定格式"));
    assert(safeMemory("交付规范", value));
    assert(checkMemorySafety("standard", "交付规范", value, [value]));
    assert(!publishable("交付规范", value, []));
    assert(!checkMemorySafety("strict", value, "保持固定格式"));
  }
  assert(safeMemory("代码示例", "比较 <上限> 或 <T>，可在\r\n第二行和\n第三行补充"));
  assert(safeMemory("字段".repeat(2048), "内容".repeat(2048)));
  assert(!safeMemory("字段".repeat(2049), "内容"));
  assert(!safeMemory("「」", "正文"));
  assert(!safeMemory("", "正文"));
  assert(!safeText(JSON.parse("null")));
  for (const value of ["通用规则", "引用如下", "校验后发送邮件 demo@example.invalid", "联系 138 0000 0000", "前往 C:/home/demo",
    "项目编号演示", ["28a57e6c", "32a7", "4568", "94cd", "f259af42db94"].join("-")]) {
    assert(!checkMemorySafety("strict", "交付规范", value, ["通用规则"]));
  }
  assert(checkMemorySafety("strict", "交付规范", "先核对各项依据", ["与交付无关的私有备注"]));
});

test("普通记忆所有写入口逐类拒绝凭据、注入、系统标签、控制字符和跨字段拼接", async t => {
  const { store: s } = harness(t), group = team(s);
  const main = chat(s, "验证公司入口"), message = submit(s, "验证小组入口", group.head.id);
  const member = s.startRun({ kind: "chat", messageId: message.id });
  const learning = createLearning(s), contexts = [context(s, main), context(s, member)];
  const pairs = [...forbidden.map(content => ({ title: "测试样例", content: `核对数据${content}` })), ...crossField];
  for (const pair of pairs) {
    assert(!checkMemorySafety("standard", pair.title, pair.content));
    assert(!checkMemorySafety("strict", pair.title, pair.content));
    const code = pair.content.includes("\0") ? "bad_request" : "denied";
    rejects(code, () => companySave(s, pair));
    rejects(code, () => departmentSave(s, group.id, pair));
    rejects(code, () => putRule(s, pair));
    for (const ctx of contexts) {
      assert.deepEqual((await invokeMemoryTool(s, learning, ctx, remember, pair, notify,
        async () => assert.fail("不安全的内容不得请求审批"))).value,
      { denied: true, reason: "contains_sensitive_or_unpublishable_content" });
    }
  }
  for (const content of forbidden) {
    assert(!safeMemory(`核对${content}数据`, "正常正文"));
    capture(s, `记住，验收后保留校核表。后续内容：${content}。`);
    capture(s, `记住，验收后保留校核表。后续内容：${content}。`, group.head.id);
  }
  assert.deepEqual(ledger(s).rules().rules, []);
  assert.deepEqual(s.searchDepartmentMemories(group.id, "", 20, learningPolicy), []);
});

test("公司普通记忆从工具、规则和聊天写入，合并后可词搜、简报、语义检索和索引", async t => {
  const h = harness(t), s = h.store, l = ledger(s);
  const run = chat(s, "公司长期约定"), ctx = context(s, run), queries: string[] = [];
  const local = createLearning(s, { isLocal: () => true, async recall(q) { queries.push(q.query); return []; } });
  const query = `公司工具 ${punctuation} 2026-12-25 19:16:02`;
  const saved = obj((await invokeMemoryTool(s, local, ctx, remember, { title: "工具写入", content: query })).value);
  assert.equal(saved.saved, true);
  const entry = first(l.search({ kind: "memory.search", query, layer: "company" }));
  assert.equal(entry.id, saved.ruleId);
  assert.equal(entry.content, query);
  assert.deepEqual(await local.search({ kind: "memory.search", query, layer: "company" }), [entry]);
  let outbound = 0;
  const remote = createLearning(s, { isLocal: () => false, async recall() { outbound++; return []; } });
  assert.deepEqual(await remote.search({ kind: "memory.search", query, layer: "company" }), [entry]);
  assert.deepEqual(array(obj((await invokeMemoryTool(s, local, ctx, recall, { query })).value).results).map(row => obj(row).id), [entry.id]);
  assert.equal(outbound, 0);
  assert(queries.length >= 2 && queries.every(sent => sent === query));
  assert(local.brief(run.id).company.some(row => row.content === query));
  assert(l.indexEntries().some(row => row.id === entry.id && row.content === query));

  const captured = `初审仅开启 甲/乙 对应的「派司」面板，2026/12/25 起检查 \`status\``;
  capture(s, `记住，${captured}。`);
  assert(l.rules().rules.some(row => row.content === captured));
  const before = companySave(s, former);
  h.tick(1);
  const after = companySave(s, newer);
  assert.equal(after.rev, before.rev + 1);
  assertFold(after.content);

  const forFold = (data: typeof former) => ({ title: "「派司」金额规范", content: data.content.replace("数字和单位", "金额和币种") });
  const olderRule = forFold(former), newerRule = forFold(newer);
  const prior = putRule(s, olderRule).book.rules.find(row => row.scope.kind === "rule" && row.content === olderRule.content);
  assert(prior);
  h.tick(1);
  putRule(s, newerRule);
  assert.equal(s.consolidateCompanyMemories(learningPolicy, 1).merged, 1);
  const consolidated = l.indexEntries().find(row => row.scope.layer === "company" && row.scope.kind === "rule" && row.title === olderRule.title);
  assert(consolidated);
  assertFold(consolidated.content);
  assert(!l.indexEntries().some(row => row.id === prior.id));
});

test("小组普通记忆从工具、聊天和项目结项写入，合并后可词搜、语义检索和索引", async t => {
  const h = harness(t), s = h.store, group = team(s);
  const run = s.startRun({ kind: "chat", messageId: submit(s, "小组长期约定", group.head.id).id });
  const ctx = context(s, run), queries: string[] = [];
  const local = createLearning(s, { isLocal: () => true, async recall(q) { queries.push(q.query); return []; } });
  const query = `小组工具 ${punctuation} 2026/12/25`;
  let approved = false;
  const saved = obj((await invokeMemoryTool(s, local, ctx, remember, { title: "小组工具写入", content: query }, notify,
    async () => (approved = true))).value);
  assert(approved);
  assert.equal(saved.scope, "department");
  const entry = first(s.searchDepartmentMemories(group.id, query, 10, learningPolicy));
  assert.equal(entry.id, saved.memoryId);
  assert.equal(entry.content, query);
  assert.deepEqual(s.getDepartmentMemory(group.id, entry.id, learningPolicy), entry);
  assert.deepEqual(await local.searchDepartment({ kind: "memory.search", runId: run.id, query }), [entry]);
  assert.deepEqual(array(obj((await invokeMemoryTool(s, local, ctx, recall, { query })).value).results).map(row => obj(row).id), [entry.id]);
  assert(queries.length >= 2 && queries.every(q => q === query));
  assert(ledger(s).indexDepartmentEntries().some(row => row.id === entry.id && row.content === query));

  const captured = `审阅时在甲/乙的「派司」面板标出 \`status\`，2026-12-25 起生效`;
  const msg = capture(s, `记住，${captured}。`, group.head.id);
  assert(s.searchDepartmentMemories(group.id, captured, 10, learningPolicy).some(row => row.sourceId === msg.id && row.content === captured));
  const p = project(s, "「派司」甲/乙交付 2026-12-25", group.id), executive = start(s, p.root);
  s.finishRun(p.head.id);
  s.reviewTask(executive.id, p.parent.id, p.parent.rev, "pass", "已核对");
  const result = s.submitArtifact(executive.id, { ...file("不进入记忆的成品正文"), title: "成品 `status`" });
  s.verifyArtifact(result.id, { level: "checked" });
  s.completeMission(executive.id, result.id);
  captureMissionMemory(s, p.root.id, result.id, `${subtitle}。不要保留令牌。`, notify);
  const mission = s.searchDepartmentMemories(group.id, p.root.title, 10, learningPolicy).find(row => row.sourceId === p.root.id);
  assert(mission);
  assert(mission.content.includes(subtitle));
  assert.equal(mission.sourceKind, "auto_mission");
  assert.match(mission.content, /成品 `status`/);
  assert.doesNotMatch(mission.content, /不进入记忆的成品正文|令牌/);

  const before = departmentSave(s, group.id, former);
  h.tick(1);
  const after = departmentSave(s, group.id, newer);
  assert.equal(after.id, before.id);
  assert(after.updatedAt > before.updatedAt);
  assertFold(after.content);
  const other = s.ownerCreateDepartment("档案组", "存量合并测试", profile("组长"));
  const keeper = departmentSave(s, other.id, former);
  h.tick(1);
  // Simulate a legacy duplicate that predates the regular write-time merge.
  s.db.prepare("INSERT INTO department_memories VALUES(?,?,?,?,?,?,'agent',NULL,'verified',1,?,?)")
    .run(crypto.randomUUID(), s.getCompany().id, other.id, newer.title, newer.content, normalizedDigest(newer.content), h.clock(), h.clock());
  assert.deepEqual(s.consolidateDepartmentMemories(other.id, learningPolicy, 1), { merged: 1 });
  const folded = first(s.searchDepartmentMemories(other.id, "", 10, learningPolicy));
  assert.equal(folded.id, keeper.id);
  assertFold(folded.content);
});

test("私密晋升与演化提案仍拒绝未脱敏文本和私有原文摘录", t => {
  const { store: s } = harness(t), f = returned(s), l = ledger(s);
  const promote = { kind: "memory.promote", id: f.memory.id, expectedRev: f.memory.rev, title: "验收顺序" } as const;
  for (const content of [...normal, f.memory.content, "来自 原始 成品 的私有 样本 文字"]) {
    rejects("denied", () => l.promote({ ...promote, content }));
    rejects("denied", () => l.propose(crypto.randomUUID(), proposal(f.evidence, { proposedChange: content })));
  }
  assert.equal(l.indexEntries().some(row => row.scope.layer === "published"), false);
  assert.equal(l.proposals().proposals.length, 0);
});

test("公司和小组记忆可恢复停用，永久撤销后重开也不可复活", async t => {
  const h = harness(t), s = h.store, l = ledger(s), group = team(s);
  const company = companySave(s, former);
  const own = departmentSave(s, group.id, { ...former, content: `把目录次序写入归档交接单；${subtitle}。` });
  const change = (enabled: boolean) => {
    const current = first(l.rules().rules.filter(row => row.id === company.id));
    l.changeRule({ kind: "rule.toggle", id: current.id, expectedRev: current.rev, expectedRulesEpoch: s.getCompany().rulesEpoch, enabled });
    s.toggleDepartmentMemory(group.id, own.id, enabled, learningPolicy);
  };
  const check = async (expected: string[]) => {
    const run = s.startRun({ kind: "chat", messageId: submit(s, "召回归档约定", group.head.id).id });
    const results = obj((await invokeMemoryTool(s, createLearning(s), context(s, run), recall, { query: subtitle })).value).results;
    assert.deepEqual(array(results).map(row => obj(row).id).sort(), [...expected].sort());
  };
  await check([company.id, own.id]);
  change(false);
  await check([]);
  rejects("conflict", () => companySave(s, former));
  rejects("denied", () => departmentSave(s, group.id, { title: own.title, content: own.content }));
  change(true);
  await check([company.id, own.id]);
  revoke(s, first(l.rules().rules.filter(row => row.id === company.id)));
  s.revokeDepartmentMemory(group.id, own.id);
  assert.equal(s.db.prepare("SELECT source_memory_id FROM memory_tombstones WHERE source_memory_id=?").get(company.id)?.source_memory_id, company.id);
  assert.equal(s.db.prepare("SELECT status FROM department_memories WHERE id=?").get(own.id)?.status, "revoked");
  const reopened = h.reopen();
  for (const content of [former.content, former.content.replace("核查", "校验")])
    rejects("denied", () => companySave(reopened, { ...former, content }));
  for (const content of [own.content, own.content.replace("写入", "书写到")])
    rejects("denied", () => departmentSave(reopened, group.id, { title: own.title, content }));
  assert.deepEqual(ledger(reopened).indexEntries(), []);
  assert.deepEqual(ledger(reopened).indexDepartmentEntries(), []);
});

test("Hindsight 本地索引接收 standard 公司及小组记忆，远程只发送 strict 合格正文", async t => {
  const f = fixture(t), s = openCompany(f);
  try {
    s.initializeCompany(setup);
    const group = s.ownerCreateDepartment("语义验证组", "出机边界验证", profile("组长", setup.executive.modelRoute));
    companySave(s, { title: "公司标准记忆", content: `公司 ${punctuation} 2026-12-25` });
    departmentSave(s, group.id, { title: "小组标准记忆", content: `小组 ${punctuation} 2026/12/25` });
    companySave(s, { title: "通用检查", content: "按清单核对交付依据" });
    departmentSave(s, group.id, { title: "通用约定", content: "交稿前统一标记缺项" });
    assert.equal(ledger(s).indexEntries().length, 2);
    assert.equal(ledger(s).indexDepartmentEntries().length, 2);
  } finally { s.close(); }

  const entry = "uv-test/uv";
  const bytes = archive({ name: entry, content: "#!/bin/sh\nexec " + [process.execPath, join(repo, "test/fixtures/hindsight-uv.mjs")]
    .map(quote).join(" ") + ' "$0" "$@"\n' });
  const docs = new Map<string, Json>(), posts: string[] = [];
  const engine = await server(t, (body, res, req) => {
    const path = req.url!;
    if (path === "/git") { res.end(bytes); return; }
    res.setHeader("Content-Type", "application/json");
    if (path === "/v1/version") res.end('{"api_version":"1.3.0","features":{"llm_trace":false}}');
    else if (path === "/health") res.end('{"status":"ok"}');
    else if (path === "/v1/default/banks") res.end('{"banks":[]}');
    else if (req.method === "PUT") res.end("{}");
    else if (path.includes("/operations/"))
      res.end(JSON.stringify({ operation_id: path.split("/")[6], operation_type: "retain", status: "completed", success: true }));
    else if (path.includes("/documents/")) {
      const doc = docs.get(path);
      if (doc) res.end(JSON.stringify(doc)); else res.writeHead(404).end();
    } else {
      assert.equal(req.method, "POST");
      assert(path.endsWith("/memories"));
      const item = obj(first(array(body.items)));
      posts.push(String(item.content));
      docs.set(path.replace(/memories$/, "documents/" + item.document_id), {
        bank_id: path.split("/")[4], id: item.document_id, original_text: item.content,
      });
      res.end(JSON.stringify({ operation_id: body.operation_id }));
    }
  });
  const provider = await server(t, (_body, res) => chatReply(res, '{"facts":[]}'));
  const host = await startHost(f, {}, undefined, undefined, undefined, { origin: engine.url, healthMs: 50, release: {
    url: engine.url + "/git", sha256: hash(bytes), entry, wheel: "unused-fixture.whl", wheelSha256: hash(bytes),
  } });
  t.after(() => host.close());
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(provider.url, "openai", setup.allowedModels.map(pick => model(pick.model))) }));
  ok(await call({ kind: "account.put", expectedRevision: 1, account: { channel: "loop", id: "one", auth: "api_key", proxyId: null },
    secret: "offline-only" }));
  const status = async () => ok(await call({ kind: "memory.hindsight.status" }));
  const wait = (syncedCount: number) => poll(async () => {
    const view = await status();
    if (!view.operation && view.state === "ready" && !view.pendingSync && view.syncedCount === syncedCount) return view;
  });
  ok(await call({ kind: "memory.hindsight.configure", patch: { reranker: "off" } }));
  ok(await call({ kind: "memory.hindsight.install" }));
  const installed = await poll(async () => { const view = await status(); return view.operation ? undefined : view; });
  assert(installed.installed, JSON.stringify(installed));
  ok(await call({ kind: "memory.hindsight.configure", patch: { enabled: true } }));
  ok(await call({ kind: "memory.hindsight.start" }));
  await wait(4);
  ok(await call({ kind: "memory.hindsight.stop" }));
  ok(await call({ kind: "memory.hindsight.configure", patch: { mode: "remote", remoteUrl: engine.url } }));
  ok(await call({ kind: "memory.hindsight.start" }));
  await wait(2);
  assert.equal(posts.length, 2);
  assert(posts.some(content => content.endsWith("按清单核对交付依据")));
  assert(posts.some(content => content.endsWith("交稿前统一标记缺项")));
  assert(posts.every(content => !content.includes(punctuation) && !content.includes("2026")));
});

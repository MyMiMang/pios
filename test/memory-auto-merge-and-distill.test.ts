import assert from "node:assert/strict";
import { test } from "node:test";
import type { CompanyStore } from "@pios/company";
import type { CompanyKind, DepartmentId, LearningBrief, RoleVersion } from "@pios/contracts";
import { learningPolicy } from "@pios/learning";
import { distillExperienceFromEvidence } from "../apps/desktop/auto-distill.ts";
import { briefing } from "../apps/desktop/brief.ts";
import { recallCandidateLimit, recallMemoryCandidates } from "../apps/desktop/context-memory.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createRunMemorySearch } from "../apps/desktop/memory-tools.ts";
import { findMergeCandidate, hasPolarityConflict, memorySimilarity, mergeMemoryContent } from "../packages/company/src/memory-merge.ts";
import { normalizedDigest } from "../packages/company/src/memory-query.ts";
import { action, brief, chat, first, harness, pool, profile, project, rejects, start, worker, type Store } from "./company-support.ts";
import { ledger, proposal, returned, revoke } from "./learning-support.ts";
import { environment } from "./runtime-support.ts";

type MemoryText = { title: string; content: string };
const oldData = { title: "数据表核对", content: "交稿前核查数字和单位；注明原始统计期间。" };
const newData = { title: "数据表核对", content: "交稿前核对数字和单位；注明统计口径。" };
const note = (content: string, title = "报告用语") => ({ title, content });
const remember = (s: Store, data: MemoryText, kind: CompanyKind = "rule") =>
  s.rememberCompanyMemory({ ...data, kind }, learningPolicy);
const active = (s: Store, kind?: CompanyKind) => ledger(s).rules().rules.filter(row => row.enabled && (!kind || row.scope.kind === kind));
const group = (s: Store, title: string) => s.ownerCreateDepartment(title, "独立复核", profile(`${title}长`)).id;
const rememberGroup = (s: CompanyStore, id: DepartmentId, data: MemoryText) =>
  s.rememberDepartmentMemory(id, { ...data, sourceKind: "agent" }, learningPolicy);
const rawCompany = (s: CompanyStore, data: MemoryText, companyKind: CompanyKind) => s.learning(learningPolicy).changeRule({
  kind: "rule.put", ...data, companyKind, expectedRulesEpoch: s.getCompany().rulesEpoch,
}).book.rules.find(row => row.content === data.content)!;
const distill = (s: Store) => distillExperienceFromEvidence(s, () => {}, { cooldownMs: 0 });

test("公司近义记忆合并增量；已涵盖的段落幂等，不作废待批卡", t => {
  const h = harness(t), s = h.store;
  const prior = remember(s, oldData, "preference").entry;
  h.tick(1);
  const saved = remember(s, newData, "preference");
  assert.deepEqual(active(s, "preference"), [saved.entry]);
  assert.equal(saved.entry.rev, prior.rev + 1);
  assert.match(saved.entry.content, /注明原始统计期间/);
  assert.match(saved.entry.content, /注明统计口径/);
  assert.equal(saved.entry.content.match(/交稿前核[对查]数字和单位/gu)?.length, 1);
  const p = project(s, "报表"), w = worker(s, p);
  const pending = s.createApproval({ runId: w.employee.id, kind: "computer", action, expiresAt: h.clock() + 60_000 });
  for (const content of [oldData.content, "交稿前核对数字和单位。", saved.entry.content]) {
    assert.deepEqual(remember(s, note(content), "preference"), { ...saved, invalidated: [] });
    assert.equal(s.getCompany().rulesEpoch, saved.rulesEpoch);
    assert.equal(s.getMissionTree(p.root.id).approvals.find(card => card.id === pending.id)?.state, pending.state);
  }
  remember(s, note("每周一归档材料且保留附件。", oldData.title), "preference");
  assert.equal(active(s, "preference").length, 2);
  // Even perfectly matching wording is not a candidate in another company category.
  remember(s, note("交稿前核查数字和单位。", oldData.title), "verified");
  assert.equal(active(s, "verified").length, 1);
});

test("相同主题的否定新规覆盖旧规；中英文近义保留且不把无关规则判成冲突", t => {
  const s = harness(t).store;
  const old = note("报告里保留英文术语"), next = note("以后不要再保留英文术语，统一用中文", "报告术语的语言规范");
  assert(hasPolarityConflict(old.content, next.content));
  assert(!hasPolarityConflict(old.content, "禁止用截图代替验收清单"));
  remember(s, old);
  const saved = remember(s, next).entry;
  assert.deepEqual(active(s), [saved]);
  assert.equal(saved.title, next.title);
  assert.equal(saved.content, next.content);
  const english = { ...note("Verify the numbers before publishing the report", "Number checks"), updatedAt: 12 };
  const longer = note("Check the numbers before publishing the report and confirm the units", english.title);
  assert(memorySimilarity(english.content, longer.content) >= 0.62);
  assert.equal(findMergeCandidate(longer, [english]), english);
  assert.equal(mergeMemoryContent(english, longer).action, "replace");
  assert.equal(findMergeCandidate(note("Archive the closing meeting notes", english.title), [english]), null);
});

test("用户手动撤销的公司记忆不能按原文或近义同源内容复活", t => {
  const h = harness(t), s = h.store;
  const previous = remember(s, oldData).entry;
  const current = remember(s, newData).entry;
  assert.notEqual(previous.id, current.id);
  revoke(s, current);
  const epoch = s.getCompany().rulesEpoch;
  const tombstones = s.db.prepare("SELECT source_memory_id FROM memory_tombstones ORDER BY epoch").all();
  assert.deepEqual(tombstones.map(row => row.source_memory_id), [previous.id, current.id]);
  const reopened = h.reopen();
  for (const content of [current.content, "交稿前校验数字和单位；注明统计口径；注明原始统计期间。", "注明原始统计期间。"])
    rejects("denied", () => remember(reopened, note(content, current.title)));
  assert.deepEqual(active(reopened), []);
  assert.equal(reopened.getCompany().rulesEpoch, epoch);
});

test("小组近义记忆原地更新、跨组分开，显式撤销不能复活", t => {
  const h = harness(t), s = h.store;
  const a = group(s, "甲组"), b = group(s, "乙组");
  const old = rememberGroup(s, a, oldData);
  h.tick(1);
  const merged = rememberGroup(s, a, newData);
  assert.equal(merged.id, old.id);
  assert(merged.updatedAt > old.updatedAt);
  assert.match(merged.content, /统计口径/);
  assert.match(merged.content, /原始统计期间/);
  const separate = rememberGroup(s, b, { title: merged.title, content: merged.content });
  assert.notEqual(separate.id, old.id);
  assert.equal(s.db.prepare("SELECT count(*) n FROM department_memories").get()?.n, 2);
  assert.deepEqual(s.listDepartmentMemories(a, 10), [merged]);
  s.revokeDepartmentMemory(a, merged.id);
  for (const content of [merged.content, "交稿前复核数字和单位。"])
    rejects("denied", () => rememberGroup(s, a, note(content, merged.title)));
  assert.deepEqual(s.listDepartmentMemories(a, 10), []);
  assert.deepEqual(s.listDepartmentMemories(b, 10), [separate]);
});

test("存量只在本层同类或本组收敛，保留真实撤销，报告审批卡失效", t => {
  const h = harness(t), s = h.store;
  const older = rawCompany(s, oldData, "rule");
  h.tick(1);
  const newer = rawCompany(s, newData, "rule");
  rawCompany(s, note("注明原始统计期间", oldData.title), "preference");
  const p = project(s, "并行有待批工作"), w = worker(s, p);
  const pending = s.createApproval({ runId: w.employee.id, kind: "computer", action, expiresAt: h.clock() + 60_000 });
  assert.deepEqual(s.consolidateCompanyMemories(learningPolicy, 0), { merged: 0, invalidated: [] });
  const folded = s.consolidateCompanyMemories(learningPolicy, 1);
  assert.equal(folded.merged, 1);
  assert.deepEqual(folded.invalidated.map(card => card.id), [pending.id]);
  assert.equal(active(s, "rule").length, 1);
  const company = first(active(s, "rule"));
  assert.equal(active(s, "preference").length, 1);
  assert.match(company.content, /统计口径/);
  assert.match(company.content, /原始统计期间/);
  assert.deepEqual(s.db.prepare("SELECT source_memory_id FROM memory_tombstones ORDER BY epoch").all()
    .map(row => row.source_memory_id), [older.id, newer.id]);
  assert.equal(s.consolidateCompanyMemories(learningPolicy).merged, 0);

  const a = group(s, "材料甲组"), b = group(s, "材料乙组");
  const previous = note("编写纪要时列出议题和表决结果；备注未到人员。", "纪要制作");
  const latest = note("撰写纪要时列出议题和表决结果；附上复核名单。", previous.title);
  const keeper = rememberGroup(s, a, previous);
  h.tick(1);
  // A pre-existing row written before automatic merging, not exposed as another production add path.
  const at = h.clock();
  s.db.prepare("INSERT INTO department_memories VALUES(?,?,?,?,?,?,'agent',NULL,'verified',1,?,?)")
    .run(crypto.randomUUID(), s.getCompany().id, a, latest.title, latest.content, normalizedDigest(latest.content), at, at);
  const peer = rememberGroup(s, b, latest);
  const withdrawn = rememberGroup(s, a, note("答疑结束后发送课件摘要", "课件"));
  s.revokeDepartmentMemory(a, withdrawn.id);
  assert.deepEqual(s.consolidateDepartmentMemories(a, learningPolicy, 1), { merged: 1 });
  const result = first(s.listDepartmentMemories(a, 10));
  assert.equal(result.id, keeper.id);
  assert.match(result.content, /备注未到人员/);
  assert.match(result.content, /附上复核名单/);
  assert.deepEqual(s.listDepartmentMemories(a, 10), [result]);
  assert.deepEqual(s.listDepartmentMemories(b, 10), [peer]);
  rejects("denied", () => rememberGroup(s, a, note(withdrawn.content, withdrawn.title)));
  assert.deepEqual(s.consolidateDepartmentMemories(a, learningPolicy), { merged: 0 });
  assert.equal(s.db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
});

test("真实跨组退回和单组核实自动沉淀，不采用软件提案或程序缺陷诊断", t => {
  const { store: s } = harness(t);
  const a = returned(s, "甲组交付", "需要补来源"), b = returned(s, "乙组交付", "依据不足，必须列来源");
  assert.notEqual(a.scope.departmentId, b.scope.departmentId);
  const paused = s.pauseMission(a.root.id, a.root.epoch);
  for (const run of paused.draining) s.markRunDrained(run.id, ["等待实地核实"]);
  assert(!ledger(s).proposals().evidence.some(item => item.kind === "confirmed_effect"));
  s.confirmEffects(a.root.id, paused.mission.epoch, first(paused.draining).id, "已逐项核实");
  for (const clientId of ["缺陷甲", "缺陷乙"]) {
    const run = chat(s, clientId);
    s.failRun(run.id, "unexpected_host_failure");
    s.submitDiagnosis({ targetRunId: run.id, category: "design", signal: "friction", summary: "程序缺陷导致数字计算错误",
      proposalTitle: "复核状态转换", proposalSuggestion: "先在离线样本核实缺项" });
  }
  const software = ledger(s).propose("software-example", proposal(b.evidence, { kind: "software_proposal" }));
  assert.equal(software.status, "proposed");
  const before = s.getCompany().rulesEpoch;
  assert.deepEqual(distill(s), { written: 2, consolidated: 0 });
  const saved = first(active(s, "verified"));
  assert.equal(saved.title, "成品提交前追溯事实来源");
  assert.doesNotMatch(saved.content, /样本文字|甲组|乙组/);
  assert.equal(s.getCompany().rulesEpoch, before + 1);
  const scoped = first(s.listDepartmentMemories(a.scope.departmentId, 10));
  assert.equal(scoped.title, "继续工作前核实实际结果");
  assert.equal(scoped.sourceKind, "auto_mission");
  assert.deepEqual(s.listDepartmentMemories(b.scope.departmentId, 10), []);
  assert.deepEqual(distill(s), { written: 0, consolidated: 0 });
  assert.deepEqual(active(s, "verified"), [saved]);
  assert.equal(first(ledger(s).brief(chat(s, "后续任务").id).company).title, saved.title);
  assert.equal(first(ledger(s).proposals().proposals).status, "proposed");
  revoke(s, saved);
  assert.equal(distill(s).written, 0);
  assert.deepEqual(active(s, "verified"), []);
});

test("诊断须有两次独立的可核实摩擦；临时会话不计入，冷却内不重复触发", t => {
  const h = harness(t), s = h.store;
  function diagnose(clientId: string, ephemeral = false) {
    const message = s.submitMessage({ clientId, content: "数据校对", ephemeral });
    const run = s.startRun({ kind: "chat", messageId: message.id });
    s.failRun(run.id, "invalid_data");
    s.submitDiagnosis({ targetRunId: run.id, category: "experience", signal: "friction", summary: "数据中的数字和单位不一致" });
  }
  diagnose("已核实甲");
  diagnose("临时乙", true);
  const trigger = () => distillExperienceFromEvidence(s, () => {}, { now: h.clock });
  assert.equal(trigger().written, 0);
  diagnose("已核实丙");
  assert.equal(trigger().written, 0);
  h.tick(5 * 60_000);
  assert.equal(trigger().written, 1);
  assert.equal(first(active(s, "verified")).title, "发布前复算数字和单位");
});

test("经验达到公司软上限时只加强既有条目，不新增", t => {
  const s = harness(t).store;
  const prior = rawCompany(s, note("提交成品前为关键结论和数据列出可查的依据", "成品提交前追溯事实来源"), "verified");
  for (let i = 0; i < 24; i++) rawCompany(s, note(String.fromCodePoint(0x5000 + i).repeat(12), `独立经验 ${i}`), "verified");
  returned(s, "数据退回甲", "需要补来源、复核数字和验收项");
  returned(s, "数据退回乙", "来源不明、数字有误、验收缺项");
  const before = active(s, "verified").length;
  assert.equal(distill(s).written, 1);
  const rules = active(s, "verified");
  assert.equal(rules.length, before);
  const refreshed = rules.find(item => item.title === prior.title);
  assert(refreshed && refreshed.id !== prior.id);
  assert.match(refreshed.content, /标注未证实之处/);
  assert(!rules.some(item => item.title === "发布前复算数字和单位"));
});

test("简报按层有界；按需召回排除已注入的全量键并补长尾和小组项", async t => {
  const { store: s, runtime } = environment(t);
  s.initializeCompany({ executive: profile("总经理"), allowedModels: pool });
  const title = "定向召回";
  const root = s.openMission(chat(s, title).id, brief(title));
  const parent = first(s.getMissionTree(root.id).tasks), head = start(s, root, parent);
  for (let i = 0; i < 26; i++) rawCompany(s, note(`核实数据需要核对字段口径和规则版本第${i}项。`, `规则 ${i}`), i % 2 ? "rule" : "preference");
  for (let i = 0; i < 9; i++) rawCompany(s, note(`核实数据需要检查成品校对经验第${i}项。` + (i === 8 ? "具体内容".repeat(170) : ""),
    `经验 ${i}`), "verified");
  const groupNote = rememberGroup(s, parent.departmentId, note("核实数据时查小组对照表并校验批次。", "小组对照表"));
  const learning = createLearning(s), scope = new AbortController().signal;
  const candidates = await recallMemoryCandidates(createRunMemorySearch(s, learning), head, null, scope, s, recallCandidateLimit);
  assert(candidates.some(row => row.title === "经验 8" && row.content.length > 600));
  const role: RoleVersion = s.getRoleVersion(head.roleVersionId);
  const { system, prompt } = briefing(s, head, role, [], runtime, [], undefined, learning, undefined, { recallCandidates: candidates });
  const data = JSON.parse(prompt) as { contextBaseline: { learning: LearningBrief }; recalledMemories: { title: string; content: string; scope: string }[] };
  assert.doesNotMatch(system, /"learning"\s*:/);
  const company = data.contextBaseline.learning.company;
  assert.equal(company.length, 30);
  assert.deepEqual(company.filter(row => row.kind === "verified").map(row => row.title), ["经验 8", "经验 7", "经验 6", "经验 5", "经验 4", "经验 3"]);
  assert(!company.some(row => row.title === "规则 0" || row.title === "规则 1"));
  assert(company.every(row => row.content.length <= 600));
  assert.equal(first(company).content.length, 600);
  const recalled = data.recalledMemories;
  assert(recalled.every(row => !company.some(item => item.title === row.title)));
  assert(recalled.some(row => row.scope === "company" && row.title === "经验 2"));
  assert(recalled.some(row => row.scope === "department" && row.content === groupNote.content));
  assert(recalled.length <= 6);
});

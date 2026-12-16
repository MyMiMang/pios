import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { normalizeMemoryText, type MemoryView, type RecallHit } from "@pios/contracts";
import { semanticNamespace, type SemanticAdapter, type SemanticCandidate } from "@pios/learning";
import { CompanyError } from "@pios/company";
import { createLearning } from "../apps/desktop/learning.ts";
import { action, binding, chat, deliver, first, formation, harness, project, rejects, start, worker } from "./company-support.ts";
import { ledger, put, returned, revoke } from "./learning-support.ts";

const hash = (s: string) => createHash("sha256").update(normalizeMemoryText(s)).digest("hex");
function candidate(e: MemoryView): SemanticCandidate {
  return { sourceMemoryId: e.id, version: e.version, normalizedDigest: hash(e.content), content: e.content };
}

test("公司规矩、偏好和事实即时生效，停用/恢复、旧版冲突、改文换源和永久墓碑，重开不复活", t => {
  const h = harness(t), s = h.store, l = ledger(s);
  const existing = put(s, "交付先列 ABC 摘要。");
  assert.equal(l.rules().rulesEpoch, 2);
  const run = chat(s, "对话").id;
  const work = project(s, "工作"), employee = worker(s, work);
  for (const target of [run, work.head.id, employee.employee.id])
    assert.equal(first(l.brief(target).company).content, existing.content);
  const toggle = { kind: "rule.toggle", id: existing.id, expectedRulesEpoch: 2, expectedRev: existing.rev, enabled: false } as const;
  assert.equal(first(l.changeRule(toggle).book.rules).enabled, false);
  assert.deepEqual(l.brief(run).company, []);
  assert.deepEqual(l.search({ kind: "memory.search", query: "ABC" }), []);
  rejects("conflict", () => l.changeRule(toggle));
  rejects("conflict", () => l.changeRule({ ...toggle, expectedRulesEpoch: 3 }));
  const restored = first(l.changeRule({ ...toggle, enabled: true, expectedRulesEpoch: 3, expectedRev: 2 }).book.rules);
  assert.equal(first(l.search({ kind: "memory.search", query: "ａｂＣ" })).id, restored.id);
  const replacement = put(s, "交付先列 DEF 要点。", restored);
  assert.notEqual(replacement.id, existing.id);
  assert.equal(replacement.rev, restored.rev + 1);
  assert.equal(first(l.brief(run).company).content, replacement.content);
  assert.equal(s.db.prepare("SELECT count(*) n FROM memory_tombstones").get()?.n, 1);
  rejects("conflict", () => put(s, "交付先列 ａｂｃ    摘要"));
  revoke(s, replacement);
  assert.deepEqual(l.brief(run).company, []);
  const removed = s.db.prepare("SELECT * FROM memory_tombstones ORDER BY epoch").all();
  assert.deepEqual(removed.map(v => v.source_memory_id), [existing.id, replacement.id]);
  assert.deepEqual(removed.map(v => v.revoked_version), [existing.version, replacement.version]);
  assert.deepEqual(removed.map(v => v.epoch), [5, 6]);
  assert.equal(removed[0]?.normalized_digest, hash("交 付 先列 aBＣ 摘要"));
  assert.throws(() => s.db.exec("UPDATE memory_tombstones SET epoch=99"), /immutable/);
  assert.throws(() => s.db.exec("DELETE FROM memory_tombstones"), /permanent/);
  assert.throws(() => s.db.exec("UPDATE memory_entries SET enabled=1,status='verified',rev=rev+1"), /sealed/);
  assert.throws(() => s.db.exec("DELETE FROM memory_entries"), /permanent/);
  for (const companyKind of ["preference", "verified"] as const)
    l.changeRule({ kind: "rule.put", companyKind, title: "其他", content: companyKind === "preference" ? "喜欢简洁" : "惯用简体中文",
      expectedRulesEpoch: s.getCompany().rulesEpoch });
  assert.deepEqual(l.brief(run).company.map(z => z.kind).sort(), ["preference", "verified"]);
  const reopened = h.reopen();
  assert.equal(ledger(reopened).rules().rules.length, 2);
  rejects("conflict", () => put(reopened, "交付先 列 ＤＥＦ要点"));
  assert.equal(reopened.db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
});

test("撤销触发器与事件失败均原子回滚；在途旧卡作废，已消费授权不被假装撤销", t => {
  const s = harness(t).store, l = ledger(s), before = put(s);
  const p = project(s, "卡片"), a = worker(s, p), b = worker(s, p);
  function create(runId: typeof a.employee.id) {
    return s.createApproval({ runId, kind: "computer", action, expiresAt: 1_900_000_000_000 });
  }
  const waiting = create(a.employee.id), approved = create(b.employee.id);
  s.respondApproval({ ...binding(approved), decision: "approve" });
  const epoch = s.getCompany().rulesEpoch;
  for (const table of ["memory_tombstones", "events"]) {
    s.db.exec("CREATE TEMP TRIGGER fail_memory BEFORE INSERT ON " + table +
      " BEGIN SELECT RAISE(ABORT,'forced-rollback'); END");
    assert.throws(() => revoke(s, before), /forced-rollback/);
    s.db.exec("DROP TRIGGER fail_memory");
    assert.equal(s.getCompany().rulesEpoch, epoch);
    assert.equal(s.db.prepare("SELECT COUNT(*) n FROM memory_tombstones").get()?.n, 0);
    assert.deepEqual(l.rules().rules, [before]);
    assert.equal(s.getRun(a.employee.id).state, "waiting_approval");
  }
  const invalidated = revoke(s, before).invalidated;
  assert.deepEqual(invalidated.map(c => c.id).sort(), [waiting.id, approved.id].sort());
  assert.equal(s.getRun(a.employee.id).state, "running");
  rejects("conflict", () => s.respondApproval({ ...binding(waiting), decision: "approve" }));
  rejects("conflict", () => s.consumeApproval(approved.id, b.employee.id, "computer", action));
  const current = create(a.employee.id);
  s.respondApproval({ ...binding(current), decision: "approve" });
  s.consumeApproval(current.id, a.employee.id, "computer", action);
  put(s, "每条结论单独列出");
  assert(s.getMissionTree(p.root.id).approvals.find(c => c.id === current.id)?.consumedAt);
});

test("异步语义召回只返回本地原件；在途删除、同摘要异来源、禁用和旧版伪造命中一律丢弃", async t => {
  const h = harness(t), s = h.store;
  const old = put(s, "请用蓝色标注重点"), other = put(s, "请用绿色标注标题");
  let complete!: (hits: readonly SemanticCandidate[]) => void;
  const deferred = new Promise<readonly SemanticCandidate[]>(resolve => { complete = resolve; });
  const bridge = createLearning(s, { recall: () => deferred });
  const query = { kind: "memory.search", query: "同义词", layer: "company" } as const;
  const slow = bridge.search(query);
  assert(!s.db.isTransaction);
  revoke(s, old);
  complete([candidate(old), { ...candidate(other), content: "请 用 蓝 色 标注重点" },
    { ...candidate(old), sourceMemoryId: other.id }, { ...candidate(other), version: old.version }]);
  assert.deepEqual(await slow, []);
  const view = createLearning(s, { async recall() { return [candidate(old), candidate(other)]; } });
  assert.deepEqual(await view.search(query), [other]);
  const alias = { ...candidate(other), normalizedDigest: hash("请 用蓝色标注重点!") };
  assert.deepEqual(await createLearning(s, { async recall() { return [alias]; } }).search(query), []);
  ledger(s).changeRule({ kind: "rule.toggle", expectedRulesEpoch: s.getCompany().rulesEpoch,
    id: other.id, expectedRev: other.rev, enabled: false });
  assert.deepEqual(await view.search(query), []);
  assert.deepEqual(await view.search({ ...query, query: "请用" }), []);
  assert(!JSON.stringify(s.getEventsAfter(0)).includes(old.content));
});

test("真实分区：同根不同部门、同部不同项目、主管/员工、无归属查询和外部命中全都隔离", async t => {
  const h = harness(t), s = h.store, l = ledger(s);
  const f = returned(s, "项目甲");
  const rootRun = s.startRun({ kind: "mission", missionId: f.root.id, expectedEpoch: f.root.epoch, expectedRev: f.root.rev });
  const task = s.assignDepartment(rootRun.id, formation("第二个部"));
  const second = { root: f.root, parent: task, head: start(s, f.root, task) };
  const secondWorker = worker(s, second);
  const otherMission = project(s, "项目乙", f.scope.departmentId);
  const third = worker(s, otherMission, f.employee.roleId);
  const rerun = f.again(), names: string[] = [];
  const remote = createLearning(s, { async recall({ namespace }) { names.push(namespace); return [candidate(f.memory)]; } });
  const q = { kind: "memory.search", query: "近义查询", layer: "private" } as const;
  for (const run of [f.head, rerun]) {
    assert.deepEqual(await remote.search({ ...q, runId: run.id }), [f.memory]);
    assert.deepEqual(l.brief(run.id).private, [f.memory.content]);
  }
  for (const run of [second.head, secondWorker.employee, otherMission.head, third.employee, rootRun]) {
    assert.deepEqual(await remote.search({ ...q, runId: run.id }), []);
    assert.deepEqual(l.brief(run.id).private, []);
  }
  assert.equal(new Set(names).size, 3);
  assert(!names.join("").includes(f.scope.departmentId));
  assert.equal(names[0], semanticNamespace(s.instanceId, l.plan({ ...q, scope: f.scope }), "private"));
  assert.notEqual(names[0], semanticNamespace("other-instance", l.plan({ ...q, scope: f.scope }), "private"));
  assert.deepEqual(l.search({ kind: "memory.search", query: "" }), []);
  rejects("denied", () => l.search({ ...q, scope: { departmentId: task.departmentId, missionId: otherMission.root.id } }));
  const hit: RecallHit = { ...candidate(f.memory), layer: "private" };
  assert.deepEqual(l.search({ ...q, runId: second.head.id }, [hit]), []);
  assert.throws(() => s.db.prepare("UPDATE memory_entries SET department_id=? WHERE id=?").run(task.departmentId, f.memory.id),
    /immutable|sealed/);
});

test("归档部门保留已核对的只读记录，不接受新写、撤销和晋升", t => {
  const s = harness(t).store, l = ledger(s), p = project(s, "封存");
  deliver(s, p, worker(s, p), "本次交付正文");
  const dept = first(s.getDepartmentViews());
  const query = { kind: "memory.search", query: "", scope: { departmentId: dept.id, missionId: p.root.id } } as const;
  const source = first(l.search(query));
  s.archiveDepartment(chat(s, "封存组织").id, dept.id, dept.rev);
  assert.deepEqual(l.search(query), [source]);
  rejects("denied", () => revoke(s, source));
  rejects("denied", () => l.promote({ kind: "memory.promote", id: source.id, expectedRev: source.rev, title: "复核",
    content: "依次确认交付结构" }));
  assert.throws(() => s.db.prepare("UPDATE memory_entries SET enabled=0,rev=rev+1 WHERE id=?").run(source.id), /sealed/);
  assert.deepEqual(l.search(query), [source]);
});

test("一次性对话三重封口：无注入、无语义查询、不可沉淀或作证；普通已核对记录不受影响", async t => {
  const s = harness(t).store, l = ledger(s), f = returned(s);
  let attempts = 0;
  const bridge = createLearning(s, { async recall() { attempts++; return []; } });
  const before = s.db.prepare("SELECT * FROM memory_entries").all();
  const msg = s.submitMessage({ content: "一次性文本", clientId: "once", ephemeral: true });
  const run = s.startRun({ kind: "chat", messageId: msg.id });
  rejects("denied", () => l.brief(run.id));
  rejects("denied", () => bridge.brief(run.id));
  rejects("denied", () => l.captureReview(run.id, f.child.id, 1));
  rejects("denied", () => l.search({ kind: "memory.search", query: "文本", runId: run.id }));
  await assert.rejects(bridge.search({ kind: "memory.search", query: "文本", runId: run.id }), CompanyError);
  assert.equal(attempts, 0);
  s.failRun(run.id, "failed");
  assert(!JSON.stringify(l.proposals()).includes(run.id));
  assert.deepEqual(s.db.prepare("SELECT * FROM memory_entries").all(), before);
});

test("长尾和异常均降级：外部适配器即使忽略取消也最多等一个短期限，不阻塞另一次简报", async t => {
  const s = harness(t).store, rule = put(s, "交付时必须标明日期"), r = chat(s, "急问");
  const active: AbortSignal[] = [];
  const slow: SemanticAdapter = {
    timeoutMs: 10_000,
    async recall({ signal }) {
      active.push(signal);
      await delay(1800, undefined, { ref: false });
      return [];
    },
  };
  const bridge = createLearning(s, slow);
  const query = { kind: "memory.search", query: "日期" } as const;
  const at = performance.now();
  const waiting = bridge.search(query);
  assert.equal(first(bridge.brief(r.id).company).content, rule.content);
  assert(performance.now() - at < 300);
  assert.deepEqual(await waiting, [rule]);
  const elapsed = performance.now() - at;
  assert(elapsed >= 680 && elapsed < 1400, String(elapsed));
  assert.equal(active.length, 2);
  assert(active.every(s => s.aborted));
  const bad = createLearning(s, { async recall() { throw Error("unavailable"); } });
  assert.deepEqual(await bad.search(query), [rule]);
  const controller = new AbortController();
  const interrupted = bridge.search(query, controller.signal);
  controller.abort();
  await assert.rejects(interrupted, CompanyError);
  assert.equal(active.length, 4);
  assert(active.every(s => s.aborted));
});

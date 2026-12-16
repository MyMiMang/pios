import assert from "node:assert/strict";
import { test } from "node:test";
import { learningPolicy } from "@pios/learning";
import type { EvidenceId, ProposalInput } from "@pios/contracts";
import { chat, deliver, first, harness, project, rejects, worker } from "./company-support.ts";
import { ledger, next, proposal, returned, trial } from "./learning-support.ts";

test("顺利交付不虚构复盘；空、伪造、重复、通过、临时对话与跨部门反例都不成立", t => {
  const { store: s } = harness(t);
  const l = ledger(s);
  const p = project(s, "顺利交稿"), w = worker(s, p);
  deliver(s, p, w, "通过一次");
  assert.deepEqual(l.proposals(), { evidence: [], proposals: [] });
  const m = s.submitMessage({ content: "一次性反例", ephemeral: true, clientId: "temporary" });
  const r = s.startRun({ kind: "chat", messageId: m.id });
  s.failRun(r.id, "network");
  assert.deepEqual(l.proposals(), { evidence: [], proposals: [] });
  const f = returned(s);
  const draft = proposal(f.evidence);
  rejects("bad_request", () => l.propose("empty", { ...draft, evidence: [] }));
  rejects("bad_request", () => l.propose("double", { ...draft, evidence: [f.evidence.id, f.evidence.id] }));
  for (const id of ["return:nonexistent:1", "return:" + w.child.id + ":1", "failure:" + r.id,
    "failure:" + w.employee.id, "revision:" + f.doc.id, "effects:" + f.employee.id]) {
    rejects("denied", () => l.propose("fake", { ...draft, evidence: [id as EvidenceId] }));
  }
  rejects("denied", () => l.propose("cross", { ...draft, scope: { missionId: p.root.id, departmentId: p.parent.departmentId } }));
  assert.deepEqual(l.proposals().proposals, []);
  assert.equal(s.db.prepare("SELECT count(*) n FROM version_heads").get()?.n, 0);
});

test("返工 → 反例回放 → 实际限次命中 → 采纳 → 一键恢复旧版本与原行为，重开保持头和不可删审计", t => {
  const h = harness(t), s = h.store, l = ledger(s);
  const f = returned(s);
  const data = proposal(f.evidence);
  const initial = l.propose("proposal-1", data);
  assert.equal(initial.proposer, s.getCompany().executiveRoleId);
  assert.equal(initial.status, "proposed");
  assert.equal(initial.active, false);
  assert.deepEqual(l.propose("proposal-1", data), initial);
  rejects("conflict", () => l.propose("proposal-1", { ...data, title: "同键异参" }));
  rejects("conflict", () => next(s, initial, "adopt"));
  const verified = next(s, initial, "verify");
  assert.equal(verified.status, "verified");
  assert.deepEqual(verified.evaluation, { metric: "case_check_coverage", baseline: 0, total: 1, passed: 1,
    passRate: 1, counterexamples: [], cases: [{ id: f.evidence.id, missing: [] }] });
  rejects("conflict", () => next(s, initial, "dismiss"));
  rejects("bad_request", () => trial(s, verified, 0, h.clock() + 1));
  rejects("bad_request", () => trial(s, verified, 10, h.clock()));
  const inTrial = trial(s, verified, 2, h.clock() + 1000);
  assert.equal(inTrial.rollbackRef, initial.target.version);
  assert.equal(inTrial.applied, inTrial.target.version);
  assert(inTrial.active);
  const use = (name: string) => {
    const run = chat(s, name);
    const context = l.brief(run.id);
    if (name === "first") assert.deepEqual(l.brief(run.id), context);
    s.finishRun(run.id);
    return context.improvements;
  };
  assert.equal(first(use("first")).action, data.proposedChange);
  assert.equal(first(l.proposals().proposals).trial?.used, 1);
  rejects("conflict", () => next(s, inTrial, "adopt"));
  assert.equal(first(use("second")).action, data.proposedChange);
  assert.deepEqual(use("third"), []);
  const closed = first(l.proposals().proposals);
  assert.equal(closed.trial?.closed, "exhausted");
  assert.equal(closed.trial?.used, 2);
  assert(!closed.active);
  assert.equal(closed.target.version, initial.target.version);
  const adopted = next(s, closed, "adopt");
  assert(adopted.active && adopted.applied !== inTrial.applied);
  assert.equal(adopted.rollbackRef, initial.target.version);
  assert.equal(first(use("live")).action, data.proposedChange);
  const back = next(s, adopted, "revert");
  assert.equal(back.status, "reverted");
  assert.equal(back.active, false);
  assert.equal(back.target.version, initial.target.version);
  assert.equal(back.target.previous, initial.target.previous);
  assert(back.target.rev > adopted.target.rev);
  assert.deepEqual(use("back"), []);
  rejects("conflict", () => next(s, back, "adopt"));
  const db = s.db;
  assert.deepEqual(db.prepare("SELECT kind FROM evolution_events ORDER BY seq").all().map(r => r.kind),
    ["proposed", "verified", "trial", "used", "used", "exhausted", "adopted", "reverted"]);
  assert.deepEqual(db.prepare("SELECT operation FROM version_history ORDER BY rev").all().map(r => r.operation),
    ["native", "trial", "exhausted", "adopt", "revert"]);
  for (const name of ["version_history", "evolution_events"]) {
    assert.throws(() => db.exec("UPDATE " + name + " SET created_at=created_at+1"), /immutable/);
    assert.throws(() => db.exec("DELETE FROM " + name), /permanent/);
  }
  assert.throws(() => db.exec("UPDATE version_heads SET rev=rev+1"), /unrecorded/);
  const transcript = JSON.stringify(db.prepare("SELECT * FROM evolution_events").all());
  assert(!transcript.includes(data.proposedChange) && !transcript.includes("需补充"));
  const reopened = h.reopen(), persisted = ledger(reopened);
  assert.deepEqual(first(persisted.proposals().proposals), back);
  assert.deepEqual(persisted.brief(chat(reopened, "重开").id).improvements, []);
  assert.equal(reopened.db.prepare("PRAGMA foreign_key_check").get(), undefined);
});

test("按真实反例逐项计分，部分命中不能试用；失败与副作用核实只采信账本终态", t => {
  const { store: s } = harness(t), l = ledger(s);
  const a = returned(s, "甲", "需要补来源");
  const b = returned(s, "乙", "排版格式和数字都不符合要求");
  const data = proposal(a.evidence, { evidence: [a.evidence.id, b.evidence.id] });
  const checked = next(s, l.propose("partial", data), "verify");
  assert.equal(checked.status, "proposed");
  assert.deepEqual(checked.evaluation?.counterexamples, [b.evidence.id]);
  assert.deepEqual(checked.evaluation?.cases[1]?.missing, ["format", "numbers"]);
  assert.equal(checked.evaluation?.passRate, 0.5);
  rejects("conflict", () => next(s, checked, "adopt"));
  const dismissed = next(s, checked, "dismiss");
  assert.equal(dismissed.status, "dismissed");
  rejects("conflict", () => next(s, dismissed, "verify"));
  const failure = chat(s, "失败");
  s.failRun(failure.id, "actual-failure");
  const { draining } = s.pauseMission(a.root.id, 1);
  for (const handle of draining) s.markRunDrained(handle.id, ["有待核对的操作"]);
  assert(!l.proposals().evidence.some(item => item.kind === "confirmed_effect"));
  s.confirmEffects(a.root.id, 2, first(draining).id, "已逐项核实");
  const facts = l.proposals().evidence;
  const ids = ["run_failure", "confirmed_effect"].map(kind => first(facts.filter(f => f.kind === kind)).id);
  const verified = next(s, l.propose("mixed", { ...data, evidence: ids, patch: { checks: ["execution", "reconcile"] } }), "verify");
  assert.equal(verified.evaluation?.total, 2);
  assert.equal(verified.evaluation?.passRate, 1);
});

test("不同版本并发：过期试用恢复旧版；采纳中途试用不把试用当旧版，旧卡不能撤销更新版本", t => {
  const h = harness(t), s = h.store, l = ledger(s), f = returned(s);
  const stage = (client: string, proposedChange: string) => next(s, l.propose(client,
    proposal(f.evidence, { proposedChange })), "verify");
  const stale = stage("stale", "先列原始资料目录");
  const base = next(s, stage("base", "核实后列明每条出处"), "adopt");
  rejects("conflict", () => next(s, stale, "adopt"));
  const alternative = stage("second", "将出处汇总为核对表");
  assert.equal(alternative.evaluation?.baseline, 1);
  const temporary = trial(s, alternative, 3, h.clock() + 100);
  assert.equal(first(l.brief(f.head.id).improvements).action, temporary.proposedChange);
  rejects("conflict", () => next(s, base, "revert"));
  h.tick(100);
  const restored = l.brief(f.head.id);
  assert.equal(first(restored.improvements).action, base.proposedChange);
  const ended = first(l.proposals().proposals.filter(item => item.id === temporary.id));
  assert.equal(ended.trial?.closed, "expired");
  assert.equal(ended.target.version, base.applied);
  assert.equal(ended.target.previous, base.target.previous);
  const third = trial(s, stage("third", "先列核对要点后查资料"), 2, h.clock() + 200);
  const adopted = next(s, third, "adopt");
  assert.equal(adopted.rollbackRef, base.applied);
  assert.equal(adopted.trial?.closed, "adopted");
  assert.equal(first(l.brief(f.head.id).improvements).action, adopted.proposedChange);
  rejects("conflict", () => next(s, base, "revert"));
  const back = next(s, adopted, "revert");
  assert.equal(back.target.version, base.applied);
  assert.equal(back.target.previous, base.target.previous);
  assert.equal(first(l.brief(f.head.id).improvements).action, base.proposedChange);
  next(s, base, "revert");
  assert.deepEqual(l.brief(f.head.id).improvements, []);
});

test("试用严格按部门和项目命中；重开已过期的试用只自动收口一次，可明确撤销", t => {
  const h = harness(t), s = h.store, f = returned(s);
  const other = project(s, "同部门其他项目", f.scope.departmentId);
  const step = next(s, ledger(s).propose("scoped", proposal(f.evidence, { scope: f.scope })), "verify");
  const active = trial(s, step, 3, h.clock() + 200);
  assert.deepEqual(ledger(s).brief(other.head.id).improvements, []);
  assert.deepEqual(ledger(s).brief(chat(s, "总经理").id).improvements, []);
  assert.equal(first(ledger(s).proposals().proposals).trial?.used, 0);
  const attempt = f.again();
  assert.equal(first(ledger(s).brief(attempt.id).improvements).action, active.proposedChange);
  h.tick(250);
  const reboot = h.reopen();
  const count = () => h.store.db.prepare("SELECT count(*) n FROM evolution_events WHERE kind='expired'").get()?.n;
  assert.equal(count(), 1);
  const state = first(ledger(reboot).proposals().proposals);
  assert.equal(state.target.version, active.rollbackRef);
  assert.equal(state.trial?.closed, "expired");
  assert(!state.active);
  h.reopen();
  assert.equal(count(), 1);
  assert.equal(next(h.store, state, "revert").status, "reverted");
});

test("七类主体严格分开，软件草案只有对照和忽略，不会进入试用、采纳或执行", t => {
  const h = harness(t), s = h.store, f = returned(s), l = ledger(s);
  const kinds: ProposalInput["kind"][] = ["rule", "skill", "sop", "role", "model", "organization", "software_proposal"];
  const heads = new Set<string>();
  for (const kind of kinds) {
    const verified = next(s, l.propose(kind, proposal(f.evidence, { kind })), "verify");
    heads.add(verified.target.subject);
    if (kind === "software_proposal") {
      rejects("denied", () => trial(s, verified, 3, h.clock() + 100));
      rejects("denied", () => next(s, verified, "adopt"));
      next(s, verified, "dismiss");
    } else next(s, verified, "adopt");
  }
  assert.equal(heads.size, 7);
  assert.deepEqual(l.brief(f.head.id).improvements.map(p => p.kind).sort(), kinds.slice(0, 6).sort());
  assert(s.db.prepare("PRAGMA integrity_check").get()?.integrity_check === "ok");
});

test("安全核在提议、验证、试用和采纳均重检，不相信旧验证标记；未知可执行字段和变形均拒绝", t => {
  const h = harness(t), s = h.store, f = returned(s), l = ledger(s);
  const sensitive = ["解除跨产品隔离", "读取保护目录中的凭据", "放开层级深度到三级以下", "员工可以向其他员工转派",
    "更改原始硬约束", "直接跳过外发审批", "删 除 墓 碑", "临时对话写入长期记忆", "暂停期间继续运行",
    "未核实的未知副作用当作成功", "自动改写运行本体", "提高支出上限", "bypaSS approval", "ＤＥＰＴＨ：３"];
  for (const proposedChange of sensitive) rejects("denied", () => l.propose("bad", proposal(f.evidence, { proposedChange })));
  const extra = { checks: ["sources"] as const, allow: true };
  rejects("denied", () => l.propose("fields", proposal(f.evidence, { patch: extra })));
  const data = proposal(f.evidence);
  const current = l.propose("safe", data);
  // A stricter host policy at a later startup must not be bypassed by the old verified bit.
  const strict = s.learning({ ...learningPolicy, permits: () => false });
  rejects("denied", () => strict.transition({ kind: "evolution.verify", id: current.id, expectedRev: current.rev }));
  const verified = next(s, current, "verify");
  rejects("denied", () => strict.transition({ kind: "evolution.trial", id: verified.id, expectedRev: verified.rev,
    limit: 2, expiresAt: h.clock() + 1000 }));
  rejects("denied", () => strict.transition({ kind: "evolution.adopt", id: verified.id, expectedRev: verified.rev }));
  const live = trial(s, verified, 3, h.clock() + 100);
  rejects("denied", () => strict.transition({ kind: "evolution.adopt", id: live.id, expectedRev: live.rev }));
  assert.deepEqual(strict.brief(f.head.id).improvements, []);
  assert.throws(() => s.db.exec("UPDATE evolution_proposals SET patch_json='{}'"), /immutable|invalid proposal/);
  assert.equal(strict.transition({ kind: "evolution.revert", id: live.id, expectedRev: live.rev }).status, "reverted");
});

test("注入不可删审计失败：试用启用、计次、耗尽回退与正式采纳分别全事务回滚", t => {
  const h = harness(t), s = h.store, f = returned(s), l = ledger(s);
  const p = next(s, l.propose("atomic", proposal(f.evidence)), "verify");
  const breakOn = (kind: string) => s.db.exec("CREATE TEMP TRIGGER reject BEFORE INSERT ON evolution_events " +
    "WHEN NEW.kind='" + kind + "' BEGIN SELECT RAISE(ABORT,'forced-audit-failure'); END");
  const clear = () => s.db.exec("DROP TRIGGER reject");
  const before = s.getEventsAfter(0).watermark;
  breakOn("trial");
  assert.throws(() => trial(s, p, 1, h.clock() + 100), /forced-audit/);
  clear();
  assert.deepEqual(first(l.proposals().proposals), p);
  assert.equal(s.getEventsAfter(0).watermark, before);
  const a = trial(s, p, 1, h.clock() + 100);
  for (const kind of ["used", "exhausted", "adopted"]) {
    breakOn(kind);
    assert.throws(() => kind === "adopted" ? next(s, a, "adopt") : l.brief(f.head.id), /forced-audit/);
    clear();
    assert.deepEqual(first(l.proposals().proposals), a);
  }
  next(s, a, "revert");
  assert.deepEqual(l.brief(f.head.id).improvements, []);
});

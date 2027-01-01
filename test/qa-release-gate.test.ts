import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { brief, chat, file, harness, profile, project, start, worker } from "./company-support.ts";
import type { QaVerificationInput } from "../packages/company/src/qa-gate.ts";

const evidence = { device: "MacBook Pro", themes: ["light", "dark"], steps: ["切换主题"], expectedActual: "切换后均清晰，符合预期",
  evidenceRefs: ["screenshots/qa-dark.png"], counterexampleChecked: true };
const buildHash = "aabbccdd.01";
function scenario(t: TestContext) {
  const s = harness(t).store, p = project(s, "独立验收"), departmentId = p.parent.departmentId;
  const hire = () => s.ownerHireRole(departmentId, s.getDepartment(departmentId).rev, profile("验收专员"));
  const qa = hire(), { id: missionId, rev } = p.root;
  const base = { missionId, rev, buildHash, round: 1, departmentId, actorId: qa.id };
  function record(state: QaVerificationInput["state"], data: Partial<QaVerificationInput> = {}) {
    return s.recordQaVerification({ ...base, state, evidence: state === "passed" ? evidence : {}, ...data });
  }
  function begin(round = 1, build = buildHash) {
    record("pending", { round, buildHash: build });
    record("testing", { round, buildHash: build });
  }
  const gate = (expectedBuildHash = buildHash) => s.verifyQaGate(missionId, { expectedBuildHash });
  return { s, p, qa, hire, base, record, gate, begin };
}

test("同部门验收按轮 CAS，不可跳步、重复、换人或覆盖终态", t => {
  const { s, hire, base, record, gate, begin } = scenario(t);
  const other = hire();
  assert.equal(gate().ok, false);
  assert.equal(s.verifyQaGate(base.missionId, { expectedBuildHash: buildHash, isQaTask: true }).ok, true);
  assert.throws(() => record("pending", { rev: 2 }), { code: "conflict" });
  for (const buildHash of ["00000000", "abc", "ghijklmn", "a".repeat(129)]) assert.throws(() => record("pending", { buildHash }));
  assert.throws(() => record("pending", { round: 2 }));
  assert.throws(() => record("testing"));
  record("pending");
  assert.throws(() => record("passed"));
  assert.throws(() => record("pending"));
  assert.throws(() => record("testing", { actorId: other.id }));
  record("testing");
  assert.throws(() => record("passed", { actorId: other.id }));
  assert.throws(() => record("pending", { round: 2 }));
  const { receipt } = record("passed");
  assert.deepEqual(s.listQaReceipts(base.missionId), [receipt]);
  assert.equal(JSON.parse(receipt.evidenceJson).version, 1);
  assert.equal(gate().ok, true);
  assert.equal(gate("deadbeef").ok, false);
  assert.throws(() => record("rejected", { failureCauseKey: "late" }));
  assert.throws(() => record("pending", { round: 3 }));
  begin(2);
  assert.equal(gate().ok, false);
  assert.throws(() => record("passed", { round: 2 }));
  record("passed", { round: 2, evidence: { ...evidence, retestVerified: true } });
  assert.equal(gate().ok, true);
});

test("设备、双主题、步骤、预期实际、脱敏引用和反例逐一验证", t => {
  const { begin, record, gate } = scenario(t);
  begin();
  for (const missing of [{ device: " " }, { themes: ["light"] }, { themes: ["dark"] }, { steps: [] },
    { expectedActual: "" }, { counterexampleChecked: false }, { evidenceRefs: [] },
    ...["", "/Users/example/x.png", "/home/example/x", "C:\\Users\\example\\shot", "https://user:pw@host/file",
      "file:///%55sers/name/x", "token=123", "Bearer abc", "https://host/x?api_key=123"].map(ref => ({ evidenceRefs: [ref] }))]) {
    assert.throws(() => record("passed", { evidence: { ...evidence, ...missing } }), { code: "bad_request" });
  }
  assert.equal(gate().ok, false);
  record("passed");
  assert.equal(gate().ok, true);
});

test("同因连续两轮才发重设计事件，跨构建延续、换因清零", t => {
  const { s, begin, record, base } = scenario(t);
  begin();
  assert.throws(() => record("rejected"));
  assert.throws(() => record("rejected", { failureCauseKey: " " }));
  assert.equal(record("rejected", { failureCauseKey: " Dark_Layout " }).sameCauseStreak, 1);
  begin(2);
  const repeat = record("rejected", { round: 2, failureCauseKey: "dark-layout" });
  assert.equal(repeat.redesignRequired, true);
  assert.equal(repeat.sameCauseStreak, 2);
  begin(3);
  assert.equal(record("rejected", { round: 3, failureCauseKey: "light" }).sameCauseStreak, 1);
  begin(1, "deadbeef");
  assert.equal(record("rejected", { buildHash: "deadbeef", failureCauseKey: "light" }).redesignRequired, true);
  assert.equal(s.getMissionEvents(base.missionId, { kinds: ["mission.qa_redesign_required"] }).length, 2);
  begin(1, "abcdef12");
  assert.throws(() => record("passed", { buildHash: "abcdef12" }));
  record("passed", { buildHash: "abcdef12", evidence: { ...evidence, retestVerified: true } });
});

test("原作者、改派后实际负责人和历史执行者不能借验收岗位或自报自签", t => {
  const { s, p, record, hire, gate, begin, qa } = scenario(t);
  begin();
  record("passed");
  const w = worker(s, p), next = hire();
  s.failRun(w.employee.id, "test_failure");
  const reassigned = s.reassignTask(p.head.id, w.child.id, qa.id);
  assert.equal(gate().ok, false);
  const run = start(s, p.root, reassigned);
  s.submitArtifact(run.id, file("交付物"));
  s.failRun(run.id, "test_failure");
  s.reassignTask(p.head.id, w.child.id, next.id);
  for (const actorId of [p.parent.ownerRoleId, w.child.ownerRoleId, qa.id, next.id]) {
    assert.throws(() => record("pending", { round: 2, actorId, evidence: { isQaTask: true } }),
      { code: "denied", message: /Author cannot self-verify delivery|Active QA specialist/ });
  }
});

test("部门、在岗身份和真实修订重验；旧接口直接写入通过不能放行", t => {
  const { s, p, base, qa, begin, record, gate } = scenario(t);
  const other = s.ownerCreateDepartment("其他部门", "核验", profile("主管"));
  assert.throws(() => record("pending", { departmentId: other.id }), { code: "denied" });
  s.recordQaReceipt({ ...base, buildHash: "deadbeef", state: "passed", evidenceJson: JSON.stringify({ ...evidence, version: 1 }) });
  assert.equal(gate("deadbeef").ok, false);
  begin();
  record("passed");
  assert.equal(gate().ok, true);
  s.ownerRetireRole(qa.id, qa.rev);
  assert.equal(gate().ok, false);
  assert.throws(() => record("pending", { round: 2 }), { code: "denied" });
  const replacement = s.ownerHireRole(base.departmentId, s.getDepartment(base.departmentId).rev, profile("复验专员"));
  for (const state of ["pending", "testing", "passed"] as const)
    record(state, { actorId: replacement.id, round: 2, evidence: { ...evidence, retestVerified: true } });
  assert.equal(gate().ok, true);
  s.pauseMission(p.root.id, p.root.epoch);
  assert.equal(gate().ok, false);
});

test("真实交付结案阻止缺验、退回、复测中及旧构建，最新轮复验通过后不受历史退回影响", t => {
  const { s, p, begin, record } = scenario(t);
  const w = worker(s, p), result = s.submitArtifact(w.employee.id, file("结果"));
  s.verifyArtifact(result.id, { level: "checked" });
  s.finishRun(w.employee.id, result.id);
  s.reviewTask(p.head.id, w.child.id, w.child.rev, "pass", "符合");
  assert.equal(s.preflightHeadDirectCompletion(p.head.id, result.id, buildHash).ok, false);
  s.finishRun(p.head.id, result.id);
  const gm = start(s, p.root);
  s.reviewTask(gm.id, p.parent.id, p.parent.rev, "pass", "符合");
  assert.throws(() => s.completeMission(gm.id, result.id, buildHash), { code: "conflict" });
  begin();
  record("rejected", { failureCauseKey: "theme" });
  assert.equal(s.preflightMissionCompletion(gm.id, result.id).ok, false);
  begin(2);
  assert.throws(() => s.completeMission(gm.id, result.id));
  record("passed", { round: 2, evidence: { ...evidence, retestVerified: true } });
  assert.equal(s.preflightMissionCompletion(gm.id, result.id).ok, true);
  assert.throws(() => s.completeMission(gm.id, result.id, "deadbeef"));
  assert.equal(s.completeMission(gm.id, result.id, buildHash).controlState, "completed");
});

test("项目目标、约束、验收标准引用的部门在暂停时仍不可归档，冲突列明项目", t => {
  const s = harness(t).store;
  const [a, b, c] = ["目标", "约束", "标准"].map(name => s.ownerCreateDepartment(name, "核验", profile("主管")));
  assert(a && b && c);
  const root = s.openMission(chat(s, "关联").id, {
    ...brief("真机复验", []), goal: `交由 ${a.id} 核验`, hardConstraints: [`须经 ${b.id} 审核`],
    acceptance: [{ id: "facts", requirement: "逐项有据", check: `${c.id} 复查` }],
  });
  const blocked = () => {
    for (const d of [a, b, c]) assert.throws(() => s.ownerArchiveDepartment(d.id, d.rev), {
      code: "conflict", message: new RegExp(`${root.id}.*${root.title}`),
    });
  };
  blocked();
  s.pauseMission(root.id, root.epoch);
  blocked();
  s.cancelMission(root.id, s.getMissionTree(root.id).root.epoch);
  for (const d of [a, b, c]) assert.equal(s.ownerArchiveDepartment(d.id, d.rev).lifecycle, "archived");
});

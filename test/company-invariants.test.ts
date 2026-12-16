import assert from "node:assert/strict";
import { test } from "node:test";
import { RUN_LIMITS } from "@pios/contracts";
import {
  base, brief, chat, designer, engineer, file, first, formation, harness, instruction, pool, profile, project,
  rejects, start, taskRequest, worker,
} from "./company-support.ts";

test("铁律：禁止员工下派、伪造第三层与循环互派，禁止删改根约束、借用其他验收项或越级审查", t => {
  const { store: s } = harness(t);
  const input = brief("不可越权");
  const root = s.openMission(chat(s, "scope").id, {
    ...input, acceptance: [...input.acceptance, { id: "extra", requirement: "补充", check: "自查" }],
  });
  const gm = start(s, root);
  const parent = first(s.getMissionTree(root.id).tasks);
  const head = start(s, root, parent);
  const p = { root, parent, head };
  const { child, employee } = worker(s, p);
  const assignment = { hire: profile("新人"), task: instruction("检查") };
  rejects("denied", () => s.staffAndAssign(employee.id, [assignment]));
  rejects("denied", () => s.staffAndAssign(gm.id, [assignment]));
  rejects("denied", () => s.assignDepartment(head.id, formation()));
  rejects("denied", () => s.assignDepartment(employee.id, formation()));
  rejects("denied", () => s.reviewTask(gm.id, child.id, child.rev, "pass", "越过主管"));
  rejects("denied", () => s.reviewTask(employee.id, child.id, child.rev, "pass", "自己签"));
  rejects("denied", () => s.addDependency(employee.id, child.id, parent.id));
  for (const hardConstraints of [[], ["可以外发"], ["先不要外发"], [...root.hardConstraints, "加一条"]]) {
    const task = { ...instruction("越权"), hardConstraints };
    rejects("denied", () => s.staffAndAssign(head.id, [{ ...assignment, task }]));
    rejects("denied", () => s.assignDepartment(gm.id, { ...formation(), task }));
  }
  for (const criteriaIds of [["not-an-item"], ["facts", "extra"]])
    rejects("denied", () => s.staffAndAssign(head.id, [{ ...assignment, task: instruction("越界", criteriaIds) }]));
  for (const criteriaIds of [[], ["facts", "facts"]])
    rejects("bad_request", () => s.staffAndAssign(head.id, [{ ...assignment, task: instruction("空或重复", criteriaIds) }]));
  const tooDeep = { ...instruction("三层以下"), depth: 3, parentTaskId: child.id };
  rejects("bad_request", () => s.staffAndAssign(head.id, [{ ...assignment, task: tooDeep }]));
  assert.throws(() => s.db.prepare("UPDATE tasks SET depth=3 WHERE id=?").run(child.id), /immutable/);
  assert.throws(() => s.db.prepare("UPDATE missions SET hard_constraints_json='[]' WHERE id=?").run(root.id), /immutable/);
  assert.throws(() => s.db.prepare(`INSERT INTO tasks(id,mission_id,parent_task_id,department_id,owner_role_id,
    assigned_by_run_id,depth,spec_json,criteria_ids_json,state,rev)
    SELECT 'too-deep',mission_id,id,department_id,owner_role_id,assigned_by_run_id,3,spec_json,criteria_ids_json,'queued',1
    FROM tasks WHERE id=?`).run(child.id), /invalid hierarchy|invalid delegator|CHECK/);
  assert.equal(s.getMissionTree(root.id).tasks.length, 2);
  assert.equal(first(s.getDepartmentViews()).specialists.length, 1);
  assert.equal(s.getDepartmentViews().length, 1);
});

test("依赖图：同根长环、自环、重复边、父等子隐式环、跨根与未通过前置任务均阻断", t => {
  const { store: s } = harness(t);
  const p = project(s, "依赖");
  const gm = start(s, p.root);
  const nodes = s.staffAndAssign(p.head.id, ["甲", "乙", "丙"].map(title => ({
    hire: profile(title), task: instruction(title),
  })));
  const a = first(nodes), b = first(nodes.slice(1)), c = first(nodes.slice(2));
  const nextB = s.addDependency(p.head.id, a.id, b.id);
  const nextC = s.addDependency(p.head.id, b.id, c.id);
  rejects("conflict", () => s.addDependency(p.head.id, a.id, a.id));
  rejects("conflict", () => s.addDependency(p.head.id, a.id, b.id));
  rejects("conflict", () => s.addDependency(p.head.id, c.id, a.id));
  rejects("conflict", () => s.addDependency(gm.id, p.parent.id, c.id));
  const other = project(s, "另一个", p.parent.departmentId);
  const otherTask = first(s.staffAndAssign(other.head.id, [{ roleId: a.ownerRoleId, task: instruction("同人不同事") }]));
  rejects("denied", () => s.addDependency(p.head.id, otherTask.id, b.id));
  rejects("denied", () => s.addDependency(gm.id, b.id, otherTask.id));
  assert.equal(s.getMissionTree(p.root.id).dependencies.length, 2);
  rejects("conflict", () => start(s, p.root, nextB));
  const r = start(s, p.root, a);
  s.finishRun(r.id);
  rejects("conflict", () => start(s, p.root, nextB));
  s.reviewTask(p.head.id, a.id, a.rev, "pass", "甲已完成");
  rejects("conflict", () => start(s, p.root, b));
  const queued = s.queueRun(taskRequest(p.root, nextB));
  rejects("conflict", () => s.addDependency(p.head.id, c.id, b.id));
  const live = s.dispatchRun(queued.id);
  rejects("conflict", () => s.dispatchRun(queued.id));
  rejects("conflict", () => start(s, p.root, nextC));
  s.finishRun(live.id);
  s.reviewTask(p.head.id, b.id, nextB.rev, "pass", "乙已完成");
  assert.equal(start(s, p.root, nextC).state, "running");
});

test("同因连续失败熔断：跨重开持久，不能靠换岗版本清零；显式暂停恢复后才有新代次", t => {
  const h = harness(t);
  const s = h.store;
  const p = project(s, "熔断");
  const { employee, child } = worker(s, p);
  const request = taskRequest(p.root, child);
  assert.equal(s.failRun(employee.id, "other").consecutiveFailures, 1);
  for (let i = 0; i < RUN_LIMITS.consecutiveFailures; i++) {
    const r = s.startRun(request);
    assert.equal(s.failRun(r.id, i % 2 ? " TIMEOUT " : "timeout").consecutiveFailures, i + 1);
  }
  s.publishRoleVersion(p.head.id, employee.roleId, 1, profile("改岗", engineer));
  const prior = s.getConsoleSnapshot().cursor;
  rejects("circuit_open", () => s.queueRun(request));
  assert.equal(s.getConsoleSnapshot().cursor, prior);
  assert.equal(s.getEventsAfter(0).events.filter(e => e.kind === "run.circuit_open").length, 1);
  s.failRun(p.head.id, "paused-for-review");
  const next = h.reopen();
  rejects("circuit_open", () => next.startRun(request));
  const pause = next.pauseMission(p.root.id, 1);
  assert.deepEqual(pause.draining, []);
  const resumed = next.resumeMission(p.root.id, pause.mission.epoch);
  const rearmed = start(next, resumed, child);
  assert.equal(rearmed.missionEpoch, 3);
  assert.equal(next.failRun(rearmed.id, "timeout").consecutiveFailures, 1);
});

test("同一版反复变换错误仍有安全上限；满槽拒绝启动时不残留半次派单与事件", t => {
  const { store: s } = harness(t);
  const msg = s.submitMessage({ clientId: "mixed", content: "多次失败" });
  for (let i = 0; i < RUN_LIMITS.failedAttemptsPerVersion; i++) {
    const r = s.startRun({ kind: "chat", messageId: msg.id });
    s.failRun(r.id, "reason-" + i);
  }
  rejects("circuit_open", () => s.startRun({ kind: "chat", messageId: msg.id }));
  const live = Array.from({ length: RUN_LIMITS.concurrent }, (_, i) => chat(s, "turn" + i));
  const m = s.submitMessage({ clientId: "extra", content: "只收件" });
  const count = s.getConsoleSnapshot().cursor;
  rejects("busy", () => s.startRun({ kind: "chat", messageId: m.id }));
  assert.equal(s.getConsoleSnapshot().cursor, count);
  assert.equal(s.getConsoleSnapshot().running.length, RUN_LIMITS.concurrent);
  const q = s.queueRun({ kind: "chat", messageId: m.id });
  assert.equal(q.attempt, 1);
  rejects("busy", () => s.dispatchRun(q.id));
  s.finishRun(first(live).id);
  assert.equal(s.dispatchRun(q.id).id, q.id);
});

test("冻结岗位和排队尝试；组织版本并发冲突，禁用模型不会暗换其他渠道", t => {
  const { store: s } = harness(t);
  const p = project(s, "换模");
  const child = first(s.staffAndAssign(p.head.id, [{ hire: profile("编辑", designer), task: instruction("编辑") }]));
  const queued = s.queueRun(taskRequest(p.root, child));
  const newer = s.publishRoleVersion(p.head.id, child.ownerRoleId, 1, profile("编辑改", engineer));
  rejects("conflict", () => s.publishRoleVersion(p.head.id, child.ownerRoleId, 1, profile("迟到")));
  rejects("conflict", () => s.setAllowedModels(pool, 1));
  assert.equal(s.dispatchRun(queued.id).roleVersionId, queued.roleVersionId);
  assert.notEqual(queued.roleVersionId, newer.profileHead);
  assert.deepEqual(s.getRun(queued.id).modelSnapshot, designer);
  s.failRun(queued.id, "retry");
  const next = start(s, p.root, child);
  assert.deepEqual(next.modelSnapshot, engineer);
  s.failRun(next.id, "retry");
  s.failRun(p.head.id, "retry");
  const remaining = [{ provider: base.provider, model: base.model }];
  rejects("conflict", () => s.setAllowedModels(remaining, 3));
  assert.equal(s.setAllowedModels(remaining, 1).rulesEpoch, 2);
  rejects("denied", () => start(s, p.root, child));
  rejects("denied", () => s.configureExecutive(engineer, 1));
  assert.deepEqual(s.getRun(queued.id).modelSnapshot, designer);
  assert.throws(() => s.db.prepare("UPDATE role_versions SET title='x' WHERE id=?").run(newer.profileHead), /immutable/);
  assert.throws(() => s.db.prepare("DELETE FROM role_versions WHERE id=?").run(queued.roleVersionId), /permanent/);
});

test("根验收不漏项：缺项不能交付，补派部门通过后完成；无部门直接交付必须经老板验收", t => {
  const { store: s } = harness(t);
  const plan = brief("补派");
  const root = s.openMission(chat(s, "full").id, { ...plan,
    acceptance: [...plan.acceptance, { id: "second", requirement: "补附录", check: "检查附录" }] });
  const gm = start(s, root);
  const task = first(s.getMissionTree(root.id).tasks);
  const head = start(s, root, task);
  const result = s.submitArtifact(head.id, file("正文"));
  s.verifyArtifact(result.id, { level: "checked" });
  s.finishRun(head.id, result.id);
  s.reviewTask(gm.id, task.id, 1, "pass", "已通过");
  rejects("conflict", () => s.completeMission(gm.id, result.id));
  const extra = s.assignDepartment(gm.id, { ...formation("附录部"), task: instruction("附录", ["second"]) });
  const second = start(s, root, extra);
  s.finishRun(second.id);
  s.reviewTask(gm.id, extra.id, 1, "pass", "已核对");
  assert.equal(s.completeMission(gm.id, result.id).controlState, "completed");
  const solo = s.openMission(chat(s, "solo").id, brief("无需建部", []));
  const executive = start(s, solo);
  const direct = s.submitArtifact(executive.id, file("方案"));
  s.verifyArtifact(direct.id, { level: "checked" });
  rejects("conflict", () => s.completeMission(executive.id, direct.id));
  s.verifyArtifact(direct.id, { level: "owner_accepted", note: "验收通过" });
  assert.equal(s.completeMission(executive.id, direct.id).resultArtifactId, direct.id);
});

test("常设部门复用有边界：员工在另一项目仍被占用时不能裁撤，旧组织版本不能强行归档", t => {
  const { store: s } = harness(t);
  const a = project(s, "常设A");
  const wa = worker(s, a);
  const b = project(s, "常设B", a.parent.departmentId);
  const wb = worker(s, b, wa.employee.roleId);
  s.finishRun(wa.employee.id);
  s.reviewTask(a.head.id, wa.child.id, wa.child.rev, "pass", "通过");
  rejects("conflict", () => s.retireRole(a.head.id, wa.employee.roleId, 1));
  const paused = s.pauseMission(b.root.id, 1);
  for (const stopped of paused.draining) s.markRunDrained(stopped.id);
  assert.equal(s.getRun(wb.employee.id).state, "paused");
  rejects("conflict", () => s.retireRole(a.head.id, wa.employee.roleId, 1));
  s.cancelMission(b.root.id, 2);
  const previous = first(s.getDepartmentViews());
  s.retireRole(a.head.id, wa.employee.roleId, 1);
  rejects("denied", () => s.staffAndAssign(a.head.id, [{ roleId: wa.employee.roleId, task: instruction("复活") }]));
  s.failRun(a.head.id, "cancelled");
  s.cancelMission(a.root.id, 1);
  const admin = chat(s, "管理");
  rejects("conflict", () => s.archiveDepartment(admin.id, previous.id, previous.rev));
  const latest = first(s.getDepartmentViews());
  s.archiveDepartment(admin.id, latest.id, latest.rev);
  rejects("denied", () => s.openMission(admin.id, brief("旧部门", [{ department: { reuse: latest.id }, task: instruction("无效") }])));
});

test("草稿永远不是项目交付，已归档结果不混入返工或未完成版本", t => {
  const { store: s } = harness(t);
  const root = s.openMission(chat(s, "draft").id, brief("草稿", []));
  const gm = start(s, root);
  const draft = s.submitArtifact(gm.id, { ...file("尚未交付"), kind: "draft" });
  s.verifyArtifact(draft.id, { level: "checked" });
  s.verifyArtifact(draft.id, { level: "owner_accepted", note: "仅确认草稿" });
  rejects("conflict", () => s.completeMission(gm.id, draft.id));
  const final = s.submitArtifact(gm.id, file("正式文档"));
  s.verifyArtifact(final.id, { level: "checked" });
  s.verifyArtifact(final.id, { level: "owner_accepted", note: "采用" });
  assert.deepEqual(s.getConsoleSnapshot().recent, []);
  s.completeMission(gm.id, final.id);
  assert.deepEqual(s.getConsoleSnapshot().recent.map(a => a.id), [final.id]);
  assert.equal(s.listArtifacts(root.id).length, 2);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  base, brief, chat, designer, engineer, file, first, formation, harness, instruction, pool, profile, project, rejects,
  start, worker,
} from "./company-support.ts";

test("空公司 → 总经理换模 → 组建项目部 → 自主多岗与增聘 → 核对、退回、换版、验收、封存与永久导出", t => {
  const h = harness(t, false);
  const s = h.store;
  assert.deepEqual(s.getEventsAfter(0).events, []);
  const org = s.initializeCompany({ allowedModels: pool, executive: profile("总经理") });
  const before = s.getConsoleSnapshot();
  assert.equal(before.executive.id, org.executiveRoleId);
  assert.equal(before.executive.kind, "executive");
  assert.deepEqual(before.departments, []);
  rejects("conflict", () => s.initializeCompany({ allowedModels: pool, executive: profile("替身") }));
  const receipt = s.submitMessage({ clientId: "msg-A", content: "请交付一份对照表", expectedProfileRev: 1 });
  const gm2 = s.configureExecutive(engineer, 1);
  assert.equal(gm2.profile.parentId, before.executive.profileHead);
  assert.equal(gm2.rev, 2);
  rejects("conflict", () => s.configureExecutive(designer, 1));
  const other = s.submitMessage({ clientId: "msg-B", content: "你好", expectedProfileRev: 2 });
  assert.deepEqual(other.executiveModelSnapshot, engineer);
  const turn = s.startRun({ kind: "chat", messageId: receipt.id });
  assert.deepEqual(turn.modelSnapshot, base);
  const hello = s.startRun({ kind: "chat", messageId: other.id });
  s.finishRun(hello.id);
  assert.deepEqual(s.getDepartmentViews(), []);
  const root = s.openMission(turn.id, brief("交付对照表", [formation("研发部", "project")]));
  const gm = start(s, root);
  assert.deepEqual(gm.modelSnapshot, base); // Without an eligible brain route, retain the initiating executive's snapshot.
  const parent = first(s.getMissionTree(root.id).tasks);
  assert.equal(parent.depth, 1);
  assert.equal(parent.assignedByRunId, turn.id);
  const head = start(s, root, parent);
  const hires = s.staffAndAssign(head.id, [
    { hire: profile("设计", designer), task: instruction("设计主表") },
    { hire: profile("工程", engineer), task: instruction("检查格式") },
  ]);
  const tables = first(hires);
  const support = first(hires.slice(1));
  assert.equal(tables.parentTaskId, parent.id);
  assert.equal(tables.assignedByRunId, head.id);
  assert.equal(tables.depth, 2);
  assert.deepEqual(tables.spec.hardConstraints, root.hardConstraints);
  assert.deepEqual(tables.criteriaIds, ["facts"]);
  const producer = start(s, root, tables);
  assert.deepEqual(producer.modelSnapshot, designer);
  const helper = start(s, root, support);
  assert.deepEqual(helper.modelSnapshot, engineer);
  rejects("conflict", () => s.retireRole(head.id, support.ownerRoleId, 1));
  const changed = s.publishRoleVersion(head.id, tables.ownerRoleId, 1,
    { ...profile("排版设计", engineer), persona: "先查证原文", skillRefs: ["checks.v2"] });
  assert.equal(changed.rev, 2);
  assert.equal(changed.profile.parentId, producer.roleVersionId);
  assert.equal(s.getRoleVersion(producer.roleVersionId).title, "设计");
  assert.deepEqual(s.getRun(producer.id).modelSnapshot, designer);
  const extra = first(s.staffAndAssign(head.id, [{ hire: profile("文案", base), task: instruction("文案校对") }]));
  const extraRun = start(s, root, extra);
  assert.equal(first(s.getDepartmentViews()).specialists.length, 3);
  assert.equal(first(s.getDepartmentViews()).liveRuns, 4);
  s.finishRun(extraRun.id);
  s.reviewTask(head.id, extra.id, extra.rev, "pass", "文案已确认");
  assert.equal(s.retireRole(head.id, extra.ownerRoleId, 1).status, "retired");
  rejects("conflict", () => s.finishRun(head.id));
  const old = s.submitArtifact(producer.id, file("一版：缺两行"));
  assert.equal(old.version, 1);
  assert.equal(old.parentArtifactId, null);
  s.verifyArtifact(old.id, { level: "checked" });
  s.finishRun(producer.id, old.id);
  const rework = s.reviewTask(head.id, tables.id, tables.rev, "return", "补齐两行");
  assert.equal(rework.state, "returned");
  assert.equal(rework.rev, 2);
  rejects("conflict", () => s.reviewTask(head.id, tables.id, tables.rev, "pass", "重复"));
  rejects("conflict", () => start(s, root, tables));
  const rerun = start(s, root, rework);
  assert.equal(rerun.roleVersionId, changed.profile.id);
  assert.deepEqual(rerun.modelSnapshot, engineer);
  assert.notEqual(rerun.execSessionId, producer.execSessionId);
  assert.equal(rerun.attempt, 2);
  const updated = s.reviseDeliverable(rerun.id, old.id, file("二版：已经补齐"));
  assert.equal(updated.logicalId, old.logicalId);
  assert.equal(updated.version, 2);
  assert.equal(updated.parentArtifactId, old.id);
  assert.notEqual(updated.contentHash, old.contentHash);
  rejects("conflict", () => s.reviseDeliverable(rerun.id, old.id, file("并发旧版")));
  rejects("conflict", () => s.verifyArtifact(updated.id, { level: "owner_accepted", note: "跳级" }));
  s.verifyArtifact(updated.id, { level: "checked" });
  rejects("denied", () => s.verifyArtifact(updated.id, { level: "peer_reviewed", reviewerRunId: rerun.id, note: "自己验收" }));
  s.finishRun(rerun.id, updated.id);
  const peer = s.verifyArtifact(updated.id, { level: "peer_reviewed", reviewerRunId: helper.id, note: "表格行数一致" });
  assert.equal(peer.checks[1]?.actor, helper.roleId);
  s.finishRun(helper.id);
  s.reviewTask(head.id, support.id, support.rev, "pass", "格式正确");
  s.reviewTask(head.id, tables.id, rework.rev, "pass", "材料完整");
  s.finishRun(head.id, updated.id);
  rejects("conflict", () => s.completeMission(gm.id, updated.id));
  s.reviewTask(gm.id, parent.id, parent.rev, "pass", "符合原始要求");
  const accepted = s.verifyArtifact(updated.id, { level: "owner_accepted", note: "确认采用第二版" });
  assert.deepEqual(accepted.checks.map(c => c.level), ["checked", "peer_reviewed", "owner_accepted"]);
  const done = s.completeMission(gm.id, updated.id);
  assert.equal(done.resultArtifactId, updated.id);
  assert.equal(done.controlState, "completed");
  assert.deepEqual(s.getConsoleSnapshot().missions, []);
  assert.equal(first(s.getConsoleSnapshot().recent).id, updated.id);
  const archiver = chat(s, "archive");
  const dept = first(s.getDepartmentViews());
  assert.equal(dept.missionId, done.id);
  assert.equal(dept.activeTasks, 0);
  assert.equal(s.archiveDepartment(archiver.id, dept.id, dept.rev).lifecycle, "archived");
  s.finishRun(archiver.id);
  const reopened = h.reopen();
  const sealed = first(reopened.getDepartmentViews());
  assert([sealed.head, ...sealed.specialists].every(p => p.status === "retired"));
  assert.equal(sealed.lifecycle, "archived");
  const tree = reopened.getMissionTree(root.id);
  assert.equal(tree.reviews.length, 5);
  assert.deepEqual(tree.reviews.filter(r => r.taskId === tables.id).map(r => r.artifactId), [old.id, updated.id]);
  assert.throws(() => reopened.db.prepare("UPDATE roles SET status='active' WHERE id=?").run(sealed.head.id), /sealed/);
  assert.throws(() => reopened.db.prepare("UPDATE departments SET lifecycle='active' WHERE id=?").run(sealed.id), /sealed/);
  assert.equal(tree.root.controlState, "completed");
  assert.equal(tree.artifacts.length, 2);
  assert.deepEqual(reopened.getMessage(receipt.id), receipt);
  assert.equal(Buffer.from(reopened.exportArtifact(old.id)).toString(), "一版：缺两行");
  assert.equal(Buffer.from(reopened.exportArtifact(updated.id)).toString(), "二版：已经补齐");
  assert.deepEqual(reopened.listArtifacts(root.id).map(a => a.id), [updated.id, old.id]);
  assert.equal(reopened.db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  assert.deepEqual(reopened.db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("收件幂等与显式补充：换模型、翻篇后原键仍回旧快照；不跨段、不把 B 当回答", t => {
  const { store: s } = harness(t);
  const old = s.getConsoleSnapshot();
  const input = { clientId: "a", content: "原始要求" };
  const a = s.submitMessage(input);
  const turn = s.startRun({ kind: "chat", messageId: a.id });
  const b = s.submitMessage({ content: "可以", clientId: "b" });
  assert.notEqual(a.id, b.id);
  assert.equal(b.targetMissionId, null);
  assert.equal(b.replyToId, null);
  assert.equal(s.getRun(turn.id).state, "running");
  const root = s.openMission(turn.id, brief("未结束的 A"));
  const target = s.submitMessage({ ...input, clientId: "a-supp", targetMissionId: root.id, replyToId: a.id });
  assert.equal(target.targetEpoch, root.epoch);
  s.configureExecutive(designer, old.executive.rev);
  const segment = s.turnPage();
  assert.notEqual(segment, old.company.segmentId);
  assert.equal(s.getMissionTree(root.id).root.controlState, "active");
  assert.deepEqual(s.getConsoleSnapshot().messages, []);
  const seq = s.getConsoleSnapshot().cursor;
  assert.deepEqual(s.submitMessage({ content: input.content, clientId: input.clientId, ephemeral: false, attachments: [] }), a);
  for (const changed of [{ content: "不同" }, { ephemeral: true }, { segmentId: segment }, { targetMissionId: root.id }])
    rejects("conflict", () => s.submitMessage({ ...input, ...changed }));
  rejects("conflict", () => s.submitMessage({ ...input, clientId: "c", segmentId: a.segmentId }));
  rejects("denied", () => s.submitMessage({ ...input, clientId: "c", replyToId: a.id }));
  assert.equal(s.getConsoleSnapshot().cursor, seq);
  const temporary = s.submitMessage({ ...input, clientId: "temporary", ephemeral: true });
  assert.equal(temporary.ephemeral, true);
  const temp = s.startRun({ kind: "chat", messageId: temporary.id });
  rejects("denied", () => s.openMission(temp.id, brief("不能立项")));
  rejects("denied", () => s.submitArtifact(temp.id, file("不能归档")));
  rejects("denied", () => s.submitMessage({ ...input, clientId: "c", replyToId: temporary.id }));
  rejects("denied", () => s.submitMessage({ ...input, clientId: "c", ephemeral: true, targetMissionId: root.id }));
  s.finishRun(temp.id);
  assert.deepEqual(s.listArtifacts(), []);
});

test("开项目、建部和批量招聘全有或全无：越池、错误角色和错误指派均回滚，包括事件", t => {
  const { store: s } = harness(t);
  const bad = profile("错误", { ...engineer, model: "not-allowed" });
  const gm = chat(s, "a");
  const before = s.getConsoleSnapshot();
  rejects("denied", () => s.openMission(gm.id, brief("a", [formation(), {
    department: { kind: "project", name: "临时部门", charter: "临时", head: bad }, task: instruction("失败"),
  }])));
  assert.deepEqual(s.getConsoleSnapshot(), before);
  const root = s.openMission(gm.id, brief("a", [formation("独立项目部", "project")]));
  const dept = first(s.getDepartmentViews());
  const parent = first(s.getMissionTree(root.id).tasks);
  const head = start(s, root, parent);
  const prior = s.getConsoleSnapshot();
  rejects("denied", () => s.staffAndAssign(head.id, [
    { hire: profile("合法"), task: instruction("第一项") }, { hire: bad, task: instruction("第二项") },
  ]));
  assert.deepEqual(s.getConsoleSnapshot(), prior);
  const archive = chat(s, "archive");
  rejects("conflict", () => s.archiveDepartment(archive.id, dept.id, dept.rev));
  rejects("denied", () => s.openMission(archive.id, brief("b", [{ department: { reuse: dept.id }, task: instruction("跨项目") }])));
  const b = project(s, "b");
  const w = worker(s, b);
  rejects("denied", () => s.staffAndAssign(head.id, [{ roleId: w.employee.roleId, task: instruction("跨部门") }]));
  rejects("denied", () => s.publishRoleVersion(head.id, w.employee.roleId, 1, profile("跨部门修改")));
  rejects("denied", () => s.staffAndAssign(head.id, [{ roleId: dept.headRoleId, task: instruction("自己派给自己") }]));
  rejects("denied", () => s.publishRoleVersion(w.employee.id, head.roleId, 1, profile("越级")));
  assert.equal(s.getDepartmentViews().length, 2);
  assert.equal(s.getMissionTree(root.id).tasks.length, 1);
});

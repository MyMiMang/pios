import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { openCompany } from "@pios/company";
import { fixture } from "./support.ts";
import {
  action, binding, chat, deliver, file, first, harness, instruction, profile, project, rejects, start, taskRequest, worker,
} from "./company-support.ts";

test("同一主管、同一员工并行 A/B：关闸、撤销票据与队列、精准排空、B 交付、重开 A 不自行恢复", t => {
  const h = harness(t);
  const s = h.store;
  const a = project(s, "A");
  const wa = worker(s, a);
  const b = project(s, "B", a.parent.departmentId);
  const wb = worker(s, b, wa.child.ownerRoleId);
  assert.equal(a.head.roleId, b.head.roleId);
  assert.equal(wa.employee.roleVersionId, wb.employee.roleVersionId);
  assert.notEqual(wa.employee.execSessionId, wb.employee.execSessionId);
  assert.notEqual(wa.employee.workspace, wb.employee.workspace);
  const gm = start(s, a.root);
  const extra = first(s.staffAndAssign(a.head.id, [{ hire: profile("后续人员"), task: instruction("后续") }]));
  const queued = s.queueRun(taskRequest(a.root, extra));
  const msg = s.submitMessage({ content: "补一句", clientId: "supp", targetMissionId: a.root.id });
  const supplement = s.startRun({ kind: "chat", messageId: msg.id });
  const unrelated = chat(s, "普通聊天");
  rejects("denied", () => s.submitMessage({ clientId: "cross-wire", content: "错锚", targetMissionId: b.root.id,
    replyToId: a.root.sourceMessageId }));
  const beforeA = s.submitArtifact(wa.employee.id, file("只留底稿"));
  const pending = s.createApproval({ runId: wa.employee.id, kind: "computer", action, expiresAt: h.clock() + 1000 });
  const headCard = s.createApproval({ runId: a.head.id, kind: "tool", action, expiresAt: h.clock() + 1000 });
  s.respondApproval({ ...binding(headCard), decision: "approve" });
  const bCard = s.createApproval({ runId: wb.employee.id, kind: "tool", action, expiresAt: h.clock() + 1000 });
  s.saveCheckpoint(gm.id, { progress: "尚未交付" });
  const beforeB = s.getMissionTree(b.root.id);
  const paused = s.pauseMission(a.root.id, a.root.epoch);
  assert.equal(paused.mission.controlState, "pausing");
  assert.equal(paused.mission.epoch, a.root.epoch + 1);
  const expected = [gm, a.head, wa.employee, supplement];
  assert.equal(paused.draining.length, expected.length);
  assert.deepEqual(new Set(paused.draining.map(r => r.execSessionId)), new Set(expected.map(r => r.execSessionId)));
  for (const r of expected) assert.equal(s.getRun(r.id).state, "draining");
  assert.equal(s.getRun(queued.id).state, "cancelled");
  assert.equal(s.getRun(unrelated.id).state, "running");
  assert.deepEqual(s.getConsoleSnapshot().waiting, [bCard]);
  assert.deepEqual(s.getMissionTree(a.root.id).approvals.map(r => r.state), ["cancelled", "cancelled"]);
  assert.deepEqual(s.getMissionTree(b.root.id), { ...beforeB, cursor: s.getConsoleSnapshot().cursor });
  const seq = s.getConsoleSnapshot().cursor;
  for (const rejected of [
    () => s.respondApproval({ ...binding(pending), decision: "approve" }),
    () => s.consumeApproval(headCard.id, a.head.id, "tool", action),
    () => s.dispatchRun(queued.id),
    () => s.submitArtifact(wa.employee.id, file("迟到")),
    () => s.verifyArtifact(beforeA.id, { level: "checked" }),
    () => s.reviseDeliverable(wa.employee.id, beforeA.id, file("迟到的续改")),
    () => s.createApproval({ runId: wa.employee.id, kind: "tool", action, expiresAt: h.clock() + 2000 }),
    () => s.failRun(wa.employee.id, "late"),
    () => s.saveCheckpoint(gm.id, { progress: "覆盖" }),
    () => s.finishRun(a.head.id),
    () => s.staffAndAssign(a.head.id, [{ hire: profile("不应建岗"), task: instruction("迟到") }]),
    () => s.resumeMission(a.root.id, paused.mission.epoch),
    () => s.pauseMission(a.root.id, a.root.epoch),
    () => s.markRunDrained(wb.employee.id),
    () => s.cancelMission(a.root.id, paused.mission.epoch),
    () => s.submitMessage({ content: "旧版本", clientId: "late", targetMissionId: a.root.id }),
  ]) rejects("conflict", rejected);
  assert.equal(s.getConsoleSnapshot().cursor, seq);
  assert.deepEqual(s.getRun(gm.id).checkpoint, { progress: "尚未交付" });
  s.respondApproval({ ...binding(bCard), decision: "approve" });
  s.consumeApproval(bCard.id, wb.employee.id, "tool", action);
  const resultB = deliver(s, b, wb, "乙项目成品");
  assert.equal(s.getMissionTree(a.root.id).root.controlState, "pausing");
  assert.equal(s.markRunDrained(a.head.id).controlState, "pausing");
  rejects("conflict", () => s.markRunDrained(a.head.id));
  s.markRunDrained(wa.employee.id, ["外部结果需要核实"]);
  s.markRunDrained(supplement.id);
  const closed = s.markRunDrained(gm.id);
  assert.equal(closed.controlState, "paused");
  assert.equal(closed.epoch, 2);
  s.finishRun(unrelated.id);
  const next = h.reopen();
  assert.equal(next.getMissionTree(a.root.id).root.controlState, "paused");
  assert.equal(next.getMissionTree(b.root.id).root.controlState, "completed");
  assert.equal(Buffer.from(next.exportArtifact(resultB.id)).toString(), "乙项目成品");
  assert.deepEqual(next.getMissionTree(a.root.id).unresolvedEffects, [
    { runId: wa.employee.id, effects: ["外部结果需要核实"] },
  ]);
  assert.equal(next.getConsoleSnapshot().running.length, 0);
  rejects("conflict", () => next.resumeMission(closed.id, 2));
  rejects("conflict", () => next.cancelMission(closed.id, 2));
  rejects("conflict", () => next.confirmEffects(closed.id, 2, wb.employee.id, "错误根"));
  const verified = next.confirmEffects(closed.id, 2, wa.employee.id, "已核对，操作未发生");
  assert.equal(verified.reconciliation?.note, "已核对，操作未发生");
  assert.deepEqual(verified.pendingUnknownEffects, []);
  rejects("conflict", () => next.confirmEffects(closed.id, 2, wa.employee.id, "重复"));
  rejects("conflict", () => next.resumeMission(closed.id, 1));
  const resumed = next.resumeMission(closed.id, 2);
  assert.equal(resumed.epoch, 3);
  rejects("conflict", () => next.submitMessage({ clientId: "old-epoch", content: "迟到补充",
    targetMissionId: resumed.id, expectedEpoch: a.root.epoch }));
  assert.equal(next.getConsoleSnapshot().running.length, 0);
  rejects("conflict", () => next.respondApproval({ ...binding(pending), decision: "approve" }));
  rejects("conflict", () => next.consumeApproval(headCard.id, a.head.id, "tool", action));
  rejects("conflict", () => next.startRun({ kind: "chat", messageId: msg.id }));
  rejects("conflict", () => start(next, a.root, wa.child));
  const retry = start(next, resumed, wa.child);
  assert.notEqual(retry.execSessionId, wa.employee.execSessionId);
  assert.equal(retry.missionEpoch, 3);
  rejects("conflict", () => next.finishRun(wa.employee.id));
  rejects("conflict", () => next.saveCheckpoint(wa.employee.id, { state: "迟到" }));
  assert.equal(next.getRun(retry.id).state, "running");
  assert.equal(next.listArtifacts(closed.id).length, 1);
});

test("没有在途执行：直接暂停，排队的全部失效；显式恢复后新代次可取消，取消永久关闭", t => {
  const { store: s } = harness(t);
  const p = project(s, "无在途");
  s.failRun(p.head.id, "stopped");
  const queued = s.queueRun(taskRequest(p.root, p.parent));
  const paused = s.pauseMission(p.root.id, 1);
  assert.equal(paused.mission.controlState, "paused");
  assert.deepEqual(paused.draining, []);
  assert.equal(s.getRun(queued.id).state, "cancelled");
  const resumed = s.resumeMission(p.root.id, 2);
  rejects("conflict", () => s.dispatchRun(queued.id));
  const next = s.queueRun(taskRequest(resumed, p.parent));
  const closed = s.cancelMission(resumed.id, 3);
  assert.equal(closed.controlState, "cancelled");
  assert.equal(s.getRun(next.id).state, "cancelled");
  assert.equal(first(s.getMissionTree(resumed.id).tasks).state, "cancelled");
  rejects("conflict", () => s.resumeMission(closed.id, closed.epoch));
  rejects("conflict", () => start(s, closed, p.parent));
});

test("中途断开重开库：进行中与排空中均不重复执行，未知结果要逐项核实；再次重开不写重复事件", t => {
  const h = harness(t);
  const s = h.store;
  const p = project(s, "排空中");
  const w = worker(s, p);
  const q = project(s, "运行中", p.parent.departmentId);
  for (const actor of [w.employee, q.head]) {
    const card = s.createApproval({ runId: actor.id, kind: "computer", action, expiresAt: h.clock() + 3000 });
    s.respondApproval({ ...binding(card), decision: "approve" });
    s.consumeApproval(card.id, actor.id, card.kind, action);
  }
  const qCard = s.createApproval({ runId: q.head.id, action, expiresAt: h.clock() + 3000, kind: "tool" });
  const unbound = chat(s, "聊天");
  s.pauseMission(p.root.id, 1);
  s.markRunDrained(p.head.id);
  const reopened = h.reopen();
  const firstTree = reopened.getMissionTree(p.root.id);
  assert.equal(firstTree.root.controlState, "paused");
  assert.equal(firstTree.unresolvedEffects.length, 1);
  assert.equal(first(firstTree.unresolvedEffects).runId, w.employee.id);
  const second = reopened.getMissionTree(q.root.id);
  assert.equal(second.root.controlState, "paused");
  assert.equal(first(second.unresolvedEffects).runId, q.head.id);
  assert.equal(second.approvals.find(card => card.id === qCard.id)?.state, "cancelled");
  assert.equal(reopened.getRun(unbound.id).state, "cancelled");
  rejects("conflict", () => reopened.respondApproval({ ...binding(qCard), decision: "approve" }));
  rejects("conflict", () => reopened.resumeMission(second.root.id, second.root.epoch));
  assert.equal(reopened.getConsoleSnapshot().running.length, 0);
  const before = reopened.getConsoleSnapshot();
  assert.deepEqual(h.reopen().getConsoleSnapshot(), before);
});

test("暂停事务遇错整体回滚，不会先发停机句柄或留下半张审批", t => {
  const h = harness(t);
  const s = h.store;
  const p = project(s, "暂停故障");
  const w = worker(s, p);
  const card = s.createApproval({ runId: w.employee.id, kind: "tool", action, expiresAt: h.clock() + 200 });
  const before = s.getMissionTree(p.root.id);
  s.db.exec(`CREATE TEMP TRIGGER fail_pause BEFORE INSERT ON main.events
    WHEN NEW.kind='mission.pausing' BEGIN SELECT RAISE(ABORT,'stop fault'); END`);
  assert.throws(() => s.pauseMission(p.root.id, p.root.epoch), /stop fault/);
  assert.deepEqual(s.getMissionTree(p.root.id), before);
  assert.deepEqual(s.getConsoleSnapshot().waiting, [card]);
  s.db.exec("DROP TRIGGER fail_pause");
  assert.equal(s.pauseMission(p.root.id, p.root.epoch).draining.length, 2);
});

test("已消费的单次票据没有停机报告时保守待核实；核实与恢复分离，原根可以用全新会话完成", t => {
  const h = harness(t);
  const s = h.store;
  const a = project(s, "收尾");
  const w = worker(s, a);
  const card = s.createApproval({ runId: w.employee.id, kind: "computer", action, expiresAt: h.clock() + 500 });
  s.respondApproval({ ...binding(card), decision: "approve" });
  s.consumeApproval(card.id, w.employee.id, card.kind, action);
  const stop = s.pauseMission(a.root.id, a.root.epoch);
  for (const handle of stop.draining) s.markRunDrained(handle.id);
  const tree = s.getMissionTree(a.root.id);
  assert.equal(first(tree.unresolvedEffects).runId, w.employee.id);
  rejects("conflict", () => s.resumeMission(a.root.id, tree.root.epoch));
  s.confirmEffects(a.root.id, tree.root.epoch, w.employee.id, "已查看实际结果，无需重做该动作");
  assert.equal(s.getMissionTree(a.root.id).root.controlState, "paused");
  const root = s.resumeMission(a.root.id, tree.root.epoch);
  const head = start(s, root, a.parent);
  const employee = start(s, root, w.child);
  assert.notEqual(head.execSessionId, a.head.execSessionId);
  assert.notEqual(employee.execSessionId, w.employee.execSessionId);
  assert.notEqual(employee.workspace, w.employee.workspace);
  rejects("conflict", () => s.consumeApproval(card.id, employee.id, card.kind, action));
  const final = deliver(s, { root, head, parent: a.parent }, { child: w.child, employee }, "新尝试结束");
  assert.equal(s.getMissionTree(root.id).root.resultArtifactId, final.id);
  assert.equal(s.getRun(w.employee.id).state, "paused");
});

test("真实进程未关库直接退出：已交付 B 仍可读，A 未排空员工转待核实，未提交写入消失", t => {
  const f = fixture(t);
  const moduleUrl = new URL("./company-support.ts", import.meta.url).href;
  const code = "import { prepareInterruptedStore } from " + JSON.stringify(moduleUrl) +
    ";prepareInterruptedStore({testBase:process.cwd(),env:process.env});process.exit(31);";
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: f.testBase, env: { ...process.env, ...f.env, HOME: f.testBase, TMPDIR: f.testBase, TEMP: f.testBase, TMP: f.testBase },
    encoding: "utf8", windowsHide: true, timeout: 12_000,
  });
  assert.equal(child.status, 31, child.stderr);
  const s = openCompany(f);
  try {
    const snap = s.getConsoleSnapshot();
    assert.notEqual(snap.company.orgRev, 50000);
    const root = first(snap.missions);
    assert.equal(root.title, "A");
    assert.equal(root.controlState, "paused");
    const tree = s.getMissionTree(root.id);
    assert.equal(tree.unresolvedEffects.length, 1);
    const unredeemed = first(tree.approvals.filter(card => card.state === "cancelled"));
    assert.equal(first(tree.unresolvedEffects).runId, unredeemed.runId);
    assert.deepEqual(snap.running, []);
    assert.deepEqual(snap.waiting, []);
    const b = first(snap.recent);
    assert.equal(s.getMissionTree(b.missionId).root.title, "B");
    assert.equal(Buffer.from(s.exportArtifact(b.id)).toString(), "跨进程保留的 B");
    assert.equal(s.db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  } finally { s.close(); }
});

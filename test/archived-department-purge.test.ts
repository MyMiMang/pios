import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as immediate } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { ARCHIVED_DEPARTMENT_RETENTION_MS as retention, type DepartmentId } from "@pios/contracts";
import { learningPolicy } from "@pios/learning";
import { createArchivedDepartmentPurgeObserver } from "../apps/desktop/archived-department-purge.ts";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/workspace-config.ts";
import { purgeExpiredArchivedDepartments } from "../packages/company/src/department-purge.ts";
import { write } from "../packages/company/src/ledger.ts";
import { action, binding, brief, chat, deliver, first, formation, harness, profile, project, rejects, worker, type Store } from "./company-support.ts";
import { put, revoke } from "./learning-support.ts";

const day = 86_400_000;
const standing = (s: Store, name: string) => s.ownerCreateDepartment(name, "维持稳定", profile("组长"));
const archive = (s: Store, name: string) => {
  const dept = standing(s, name);
  return s.ownerArchiveDepartment(dept.id, dept.rev);
};

function archiveEvent(s: Store, id: DepartmentId, at: number | bigint) {
  s.db.prepare(`INSERT INTO events(event_id,company_id,entity_type,entity_id,entity_rev,kind,safe_summary,payload_json,created_at)
    VALUES (?,?,'department',?,1,'department.archived','fixture','{}',?)`).run(crypto.randomUUID(), s.getCompany().id, id, at);
}

test("归档 59 天及满 60 天保留；+1ms 或 61 天才清，重复调用不生成第二份墓碑或事件", t => {
  const h = harness(t), s = h.store;
  assert.equal(retention, 60 * day);
  assert.equal(s.nextArchivedDepartmentPurgeDelay(), null);
  const old = archive(s, "61 天");
  h.tick(day);
  const at = h.clock(), threshold = archive(s, "60 天");
  h.tick(day);
  const recent = archive(s, "59 天");
  h.tick(59 * day);
  const rev = s.getCompany().orgRev;
  const cursor = s.getConsoleSnapshot().cursor;
  assert.deepEqual(s.purgeExpiredArchivedDepartments(), { purgedDepartmentIds: [old.id], nextDueInMs: 1 });
  assert.deepEqual(s.getDepartmentViews().map(d => d.id), [threshold.id, recent.id]);
  assert.equal(first(s.getDepartmentViews(threshold.id)).archivedAt, at);
  assert.equal(s.getCompany().orgRev, rev + 1);
  h.tick(1);
  assert.deepEqual(s.purgeExpiredArchivedDepartments(), { purgedDepartmentIds: [threshold.id], nextDueInMs: day });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(s.purgeExpiredArchivedDepartments(), { purgedDepartmentIds: [], nextDueInMs: day });
    assert.equal(s.getCompany().orgRev, rev + 2);
  }
  assert.deepEqual(s.getEventsAfter(cursor).events.map(event => [event.entityId, event.kind, event.payload]), [
    [old.id, "department.purged", { archivedAt: at - day, purgedAt: at + retention, retentionDays: 60 }],
    [threshold.id, "department.purged", { archivedAt: at, purgedAt: at + retention + 1, retentionDays: 60 }],
  ]);
  for (const sql of ["DELETE FROM department_purges", "UPDATE department_purges SET purged_at=purged_at+1",
    "INSERT OR REPLACE INTO department_purges SELECT * FROM department_purges LIMIT 1"]) {
    assert.throws(() => s.db.exec(sql), /immutable department purge/);
  }
});

test("用最新归档事件计时；时钟回拨、异常归档时间和活跃/收尾中小组不清理", t => {
  const h = harness(t), s = h.store;
  const active = standing(s, "老常设组");
  const root = s.openMission(chat(s, "专项不清理").id, brief("专项", [formation("在用专项", "project"), formation("收尾专项", "project")]));
  const projects = s.getDepartmentViews().filter(d => d.missionId === root.id);
  const closing = first(projects.slice(1));
  s.db.prepare("UPDATE departments SET lifecycle='closing' WHERE id=?").run(closing.id);
  const forceArchived = (name: string) => {
    const dept = standing(s, name);
    s.db.prepare("UPDATE departments SET lifecycle='archived' WHERE id=?").run(dept.id);
    return dept;
  };
  const missing = forceArchived("没有事件");
  const negative = forceArchived("负数时间");
  archiveEvent(s, negative.id, -1);
  const invalid = archive(s, "最新时间损坏");
  archiveEvent(s, invalid.id, 9_223_372_036_854_775_807n);
  const refreshed = archive(s, "最新事件计时");
  h.tick(121 * day);
  archiveEvent(s, refreshed.id, h.clock());
  for (const dept of [active, ...projects]) archiveEvent(s, dept.id, 0);
  h.tick(-2);
  assert.deepEqual(s.purgeExpiredArchivedDepartments(), { purgedDepartmentIds: [], nextDueInMs: retention + 3 });
  h.tick(retention + 3);
  assert.deepEqual(s.purgeExpiredArchivedDepartments(), { purgedDepartmentIds: [refreshed.id], nextDueInMs: null });
  for (const dept of [active, ...projects, missing, negative, invalid]) {
    assert.equal(s.getDepartmentViews().find(d => d.id === dept.id)?.archivedAt, null);
  }
  assert.deepEqual(s.listPurgedDepartmentIds(), [refreshed.id]);
});

test("任务、未完结事项、审批和未核实副作用任一仍在用就保留异常归档小组", t => {
  const h = harness(t), s = h.store;
  const p = project(s, "未终结任务");
  const w = worker(s, p);
  const pending = s.createApproval({ runId: w.employee.id, kind: "tool", action, expiresAt: h.clock() + 30_000 });
  const dept = first(s.getDepartmentViews(p.parent.departmentId));
  const set = (sql: string, id: string) => s.db.prepare(sql).run(id);
  // Insert an inconsistent archived state to exercise the purge's independent defense in depth.
  set("UPDATE departments SET lifecycle='archived' WHERE id=?", dept.id);
  archiveEvent(s, dept.id, h.clock());
  h.tick(retention + 1);
  // Exercise the retention guards before the normal service wrapper reconciles stale approvals.
  const unavailable = () => { throw Error("Retention MUST NOT touch artifact storage"); };
  const ledger = { db: s.db, clock: h.clock, storage: { put: unavailable, read: unavailable } };
  const retained = () => assert.deepEqual(write(ledger, () => purgeExpiredArchivedDepartments(ledger)),
    { purgedDepartmentIds: [], nextDueInMs: 1 });
  retained();
  s.db.exec("DROP TRIGGER sealed_runs"); // Inject a terminal run with unresolved effects after the other guards are cleared.
  s.db.exec("UPDATE runs SET state='cancelled' WHERE state IN ('queued','running','waiting_approval','draining')");
  s.db.exec("UPDATE tasks SET state='cancelled'");
  retained(); // The related mission is still open despite all tasks being terminal.
  set("UPDATE missions SET control_state='cancelled' WHERE id=?", p.root.id);
  retained(); // Pending approval alone.
  set("UPDATE approvals SET state='approved' WHERE id=?", pending.id);
  retained(); // Approved but not consumed.
  set("UPDATE approvals SET state='expired' WHERE id=?", pending.id);
  set("UPDATE runs SET pending_unknown_effects_json='[{}]' WHERE id=?", w.employee.id);
  retained();
  set("UPDATE runs SET pending_unknown_effects_json='[]',state='draining' WHERE id=?", w.employee.id);
  retained();
  set("UPDATE runs SET state='cancelled' WHERE id=?", w.employee.id);
  assert.deepEqual(s.purgeExpiredArchivedDepartments(), { purgedDepartmentIds: [dept.id], nextDueInMs: null });
});

test("清理原子入账；保留历史引用、撤销墓碑与其他组记忆，只去除本组 verified 记忆和列表项", t => {
  const h = harness(t), s = h.store;
  const p = project(s, "历史交付"), w = worker(s, p);
  const dept = first(s.getDepartmentViews(p.parent.departmentId));
  const other = standing(s, "其他组");
  const remember = (group: DepartmentId, content: string) =>
    s.rememberDepartmentMemory(group, { title: "检查步骤", content, sourceKind: "agent" }, learningPolicy);
  const withdrawn = remember(dept.id, "不再使用旧版校对规范");
  s.revokeDepartmentMemory(dept.id, withdrawn.id);
  remember(dept.id, "交付前完整性检查");
  const muted = remember(dept.id, "临时停用目录检查");
  s.toggleDepartmentMemory(dept.id, muted.id, false, learningPolicy);
  const unrelated = remember(other.id, "其他组的核对步骤");
  const memory = put(s);
  revoke(s, memory);
  const approve = s.createApproval({ runId: w.employee.id, kind: "question", action, expiresAt: h.clock() + 30_000 });
  s.respondApproval({ ...binding(approve), decision: "answer", answer: "是" });
  const result = deliver(s, p, w, "最终交付材料");
  s.ownerArchiveDepartment(dept.id, dept.rev);
  h.tick(retention + 1);
  const sealed = first(s.getDepartmentViews(dept.id));
  const rows = (table: string) => s.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const history = () => ["departments", "roles", "role_versions", "tasks", "runs", "approvals", "artifacts", "memory_entries", "memory_tombstones"].map(rows);
  const past = history(), mem = rows("department_memories"), before = s.getConsoleSnapshot();
  assert.equal(rows("memory_tombstones").length, 1);
  const tree = s.getMissionTree(p.root.id);
  s.db.exec(`CREATE TEMP TRIGGER reject_purge_event BEFORE INSERT ON events WHEN NEW.kind='department.purged'
    BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`);
  assert.throws(() => s.purgeExpiredArchivedDepartments(), /audit unavailable/);
  assert.deepEqual(rows("department_purges"), []);
  assert.deepEqual(rows("department_memories"), mem);
  assert.deepEqual(s.getConsoleSnapshot(), before);
  s.db.exec("DROP TRIGGER reject_purge_event");
  assert.deepEqual(s.purgeExpiredArchivedDepartments(), { purgedDepartmentIds: [dept.id], nextDueInMs: null });
  assert.deepEqual(history(), past);
  assert.deepEqual(rows("department_memories"), mem.filter(row => row.id === withdrawn.id || row.id === unrelated.id));
  assert.deepEqual(s.db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.deepEqual(s.getDepartmentViews(dept.id), [sealed]);
  assert.equal(s.getDepartment(dept.id).lifecycle, "archived");
  assert.deepEqual(s.getDepartmentViews().map(d => d.id), [other.id]);
  assert.deepEqual(s.getConsoleSnapshot().departments.map(d => d.id), [other.id]);
  const after = s.getMissionTree(p.root.id);
  assert.deepEqual({ ...after, cursor: tree.cursor }, tree);
  assert.equal(first(s.listArtifacts(p.root.id)).id, result.id);
  assert.equal(Buffer.from(s.exportArtifact(result.id)).toString(), "最终交付材料");
  rejects("conflict", () => put(s, memory.content));
  const reopened = h.reopen();
  assert.deepEqual(reopened.listPurgedDepartmentIds(), [dept.id]);
  assert.deepEqual(reopened.getDepartmentViews(dept.id), [sealed]);
});

function mockTimers(t: TestContext) {
  const scheduled: { fn: () => void; delay: number; unref: ReturnType<typeof t.mock.fn>; handle: ReturnType<typeof setTimeout> }[] = [];
  const cancel = t.mock.method(globalThis, "clearTimeout", () => {});
  t.mock.method(globalThis, "setTimeout", (fn: () => void, delay: number) => {
    const unref = t.mock.fn();
    const handle = { unref } as unknown as ReturnType<typeof setTimeout>;
    scheduled.push({ fn, delay, handle, unref });
    return handle;
  });
  return { scheduled, cancel };
}

test("观察器在 setImmediate 启动，变更提早截止时间、不因自身提交递归，且按 32 位上限分段", async t => {
  const { scheduled, cancel } = mockTimers(t);
  const h = harness(t), s = h.store;
  let commit: (() => void) | undefined;
  const unsubscribe = t.mock.fn(() => { commit = undefined; });
  const purge = t.mock.fn(() => { commit?.(); return s.purgeExpiredArchivedDepartments(); });
  const next = t.mock.fn(s.nextArchivedDepartmentPurgeDelay);
  const observer = createArchivedDepartmentPurgeObserver({
    purgeExpiredArchivedDepartments: purge, nextArchivedDepartmentPurgeDelay: next,
    onCommit: ready => { commit = ready; return unsubscribe; },
  });
  assert.equal(typeof commit, "undefined");
  const stop = observer.start();
  assert.equal(observer.start(), stop);
  assert.equal(purge.mock.callCount(), 0);
  await immediate();
  assert.equal(purge.mock.callCount(), 1);
  assert.equal(next.mock.callCount(), 0);
  assert.equal(scheduled.length, 0);
  const dept = archive(s, "启动之后归档");
  commit?.();
  commit?.();
  await immediate();
  const segment = first(scheduled);
  assert.equal(segment.delay, 2_147_000_000);
  assert.equal(segment.unref.mock.callCount(), 1);
  commit?.();
  await immediate();
  assert.equal(scheduled.length, 1);
  h.tick(segment.delay);
  segment.fn();
  const rest = scheduled.at(-1)!;
  assert.equal(rest.delay, 2_147_000_000);
  h.tick(rest.delay);
  rest.fn();
  const boundary = scheduled.at(-1)!;
  assert.equal(boundary.delay, retention - segment.delay - rest.delay + 1);
  h.tick(boundary.delay - 1);
  boundary.fn();
  assert.equal(scheduled.at(-1)?.delay, 1);
  assert(first(s.getDepartmentViews()).id === dept.id);
  h.tick(1);
  scheduled.at(-1)?.fn();
  assert.deepEqual(s.getDepartmentViews(), []);
  commit?.();
  const readCount = next.mock.callCount();
  stop();
  stop();
  assert.equal(unsubscribe.mock.callCount(), 1);
  await immediate();
  assert.equal(next.mock.callCount(), readCount);
  const cancelBeforeBoot = observer.start();
  const before = purge.mock.callCount();
  cancelBeforeBoot();
  await immediate();
  assert.equal(purge.mock.callCount(), before);
  assert(cancel.mock.calls.some(call => call.arguments[0] === segment.handle));
});

test("SQLite 出错和外围落盘失败都退避；重启可恢复墓碑对应的路径索引，且不会删项目文件", async t => {
  const { scheduled, cancel } = mockTimers(t);
  const h = harness(t), s = h.store, writer = { root: join(h.f.root, "purge-workspaces") };
  const config = createPiWorkspaceConfig(writer);
  const ws = createMissionWorkspaces(writer.root, config);
  const local = join(h.f.root, "project-dir");
  mkdirSync(local, { recursive: true });
  const keep = join(local, "keep.txt");
  writeFileSync(keep, "业务文件，清理索引时不删");
  const index = join(writer.root, "run", "department-workspaces.json");
  const archived = standing(s, "归档且有绑定");
  const previous = standing(s, "前次启动已清理");
  const active = standing(s, "不清理本组绑定");
  for (const dept of [archived, previous, active]) ws.bindForDepartment(dept.id, dept.name, local, true);
  const reloaded = createMissionWorkspaces(writer.root, config);
  const savedIndex = readFileSync(index);
  writeFileSync(index, "truncated");
  assert.throws(() => reloaded.clearDepartmentWorkspace(previous.id), SyntaxError);
  writeFileSync(index, savedIndex);
  assert.equal(Object.keys(reloaded.listDepartments()).length, 3);
  s.ownerArchiveDepartment(previous.id, previous.rev);
  h.tick(1);
  s.ownerArchiveDepartment(archived.id, archived.rev);
  h.tick(retention);
  assert.deepEqual(s.purgeExpiredArchivedDepartments().purgedDepartmentIds, [previous.id]);
  h.tick(1);
  let unavailable = true, failWorkspace = true;
  const purge = t.mock.fn(() => {
    if (unavailable) throw Error("SQLite busy");
    return s.purgeExpiredArchivedDepartments();
  });
  const observer = createArchivedDepartmentPurgeObserver({ ...s, purgeExpiredArchivedDepartments: purge }, { onPurged: id => {
    if (id === archived.id && failWorkspace) {
      // An obstruction to the index rename must leave this binding intact for the next attempt.
      rmSync(index);
      mkdirSync(index);
      try { ws.clearDepartmentWorkspace(id); }
      finally { rmSync(index, { recursive: true }); }
    } else ws.clearDepartmentWorkspace(id);
  } });
  const stop = observer.start();
  t.after(stop);
  await immediate();
  assert.equal(first(scheduled).delay, 60_000);
  assert.equal(Object.keys(ws.listDepartments()).length, 3);
  unavailable = false;
  first(scheduled).fn();
  assert.equal(purge.mock.callCount(), 2);
  assert.deepEqual(Object.keys(ws.listDepartments()), [archived.id, active.id]);
  assert.equal(scheduled.at(-1)?.delay, 60_000);
  failWorkspace = false;
  scheduled.at(-1)?.fn();
  assert.deepEqual(Object.keys(ws.listDepartments()), [active.id]);
  assert.deepEqual(createMissionWorkspaces(writer.root, config).listDepartments(), ws.listDepartments());
  assert.equal(ws.clearDepartmentWorkspace(archived.id), false);
  assert(existsSync(keep));
  archive(s, "停止后不再调度");
  await immediate();
  const timer = scheduled.at(-1)!;
  stop();
  assert(cancel.mock.calls.some(call => call.arguments[0] === timer.handle));
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { openCompany } from "@pios/company";
import { PRODUCT_MANIFEST } from "@pios/contracts";
import { acquireWriter, companyFile } from "@pios/platform";
import { action, base, binding, deliver, designer, engineer, file, first, harness, omitFifteenth, omitFifth, omitThirteenth, profile, project, rejects, v2Seals, v2TaskScope, worker } from "./company-support.ts";
import { fixture } from "./support.ts";
import { migrate } from "../packages/company/src/migrations.ts";

// Frozen setup from the published M1 revision. Never derive these statements from the migration under test.
const firstDigest = "82a9b3e73843acd1afd0fb3dd5ef997388c9f02241ed71462be0ae2552ca1860";
function m1(t: TestContext, drift = false) {
  const f = fixture(t);
  const writer = acquireWriter(f);
  const path = companyFile(writer);
  try {
    const db = new DatabaseSync(path);
    try {
      db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT");
      db.exec("CREATE TABLE installation (singleton INTEGER PRIMARY KEY CHECK(singleton=1), product TEXT NOT NULL, instance TEXT NOT NULL, created_schema INTEGER NOT NULL REFERENCES schema_migrations(version)) STRICT");
      db.prepare("INSERT INTO schema_migrations VALUES(1,?,1234)").run(drift ? "bad" : firstDigest);
      db.prepare("INSERT INTO installation VALUES(1,?,?,1)").run(PRODUCT_MANIFEST.productId, writer.info.instanceId);
    } finally { db.close(); }
    return { path, f, original: writer.info.instanceId };
  } finally { writer.close(); }
}

test("真实 M1 库原地升至 v13：安装身份、旧摘要与时间不变；STRICT 全表、校验和、索引和触发器漂移受保护", t => {
  const { f, original } = m1(t);
  const s = openCompany(f);
  let digest: string;
  try {
    const db = s.db;
    assert.equal(s.instanceId, original);
    assert.equal(db.prepare("SELECT created_schema FROM installation").get()?.created_schema, 1);
    const migrations = db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
    assert.equal(migrations.length, 16);
    assert.deepEqual({ ...migrations[0] }, { version: 1, checksum: firstDigest, applied_at: 1234 });
    digest = String(migrations[1]?.checksum);
    assert.equal(digest, "77a93a0add78df17561dc60d2528c266ba58518573dd3264ed3568a28e091708");
    const v2 = db.prepare(`SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'
      AND name NOT IN ('schema_migrations','installation') AND rowid < (SELECT rowid FROM sqlite_schema WHERE name='run_outputs')
      ORDER BY rowid`).all();
    // v10 moves task_scope to a new rowid. Reinsert the released v2 definition at its original position.
    assert(!v2.some(row => row.name === "task_scope"));
    const afterScope = v2.findIndex(row => row.name === "dependency_cycle");
    assert(afterScope > 0);
    const statements = v2.map(row => row.sql);
    statements.splice(afterScope, 0, v2TaskScope);
    const afterSeals = statements.findIndex(sql => String(sql).startsWith("CREATE TRIGGER sealed_departments ")) + 1;
    assert(afterSeals > 0);
    statements.splice(afterSeals, 0, ...v2Seals);
    const ddl = statements.join(";\n");
    const added = ", imported_files_json TEXT NOT NULL DEFAULT '[]' CHECK(json_type(imported_files_json)='array')";
    assert.equal(ddl.split(added).length, 2);
    assert.equal(createHash("sha256").update(ddl.replace(added, "")).digest("hex"), digest);
    const v3 = db.prepare(`SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'
      AND rowid >= (SELECT rowid FROM sqlite_schema WHERE name='run_outputs')
      AND rowid < (SELECT rowid FROM sqlite_schema WHERE name='tool_audit_log') ORDER BY rowid`).all().map(r => r.sql).join(";\n");
    assert.equal(createHash("sha256").update(v3).digest("hex"), migrations[2]?.checksum);
    assert.equal(migrations[2]?.checksum, "61be947484ad47a6120cb83b885ff5c877af09f9d1994d67539138ffe5944b82");
    const tables = db.prepare("SELECT name,strict FROM pragma_table_list WHERE schema='main' AND name NOT GLOB 'sqlite_*'").all();
    assert(tables.every(r => r.strict === 1));
    assert.deepEqual(tables.map(r => r.name).sort(), [
      "schema_migrations", "installation", "company", "departments", "roles", "role_versions", "inbox_messages",
      "chat_lanes", "chat_routes", "diagnoses",
      "missions", "tasks", "task_deps", "runs", "approvals", "artifacts", "task_reviews", "events", "run_outputs",
      "tool_audit_log", "browser_sessions", "tool_policies", "memory_entries", "memory_tombstones",
      "version_heads", "version_history", "evolution_proposals", "evolution_events", "full_access_state",
      "incidents", "run_heartbeats", "task_reassignments", "department_memories", "department_purges", "proactive_items", "proactive_policy", "proactive_deliveries",
      "origin", "origin_link", "progress", "effect_receipt", "release_attempt", "watch_state", "defect", "qa_receipt",
    ].sort());
    assert.deepEqual(s.getDepartmentViews(), []);
    assert.equal(s.getEventsAfter(0).watermark, 0);
  } finally { s.close(); }
  const next = openCompany(f);
  try {
    assert.equal(next.db.prepare("SELECT checksum FROM schema_migrations WHERE version=2").get()?.checksum, digest);
  } finally { next.close(); }
  for (const change of ["DROP INDEX one_live_attempt", "DROP TRIGGER task_scope", "DROP TRIGGER freeze_output", "DROP INDEX outputs_root",
    "DROP INDEX idx_department_memories_scope", "DROP TRIGGER keep_department_purges", "DROP INDEX events_department_archive", `DROP TRIGGER task_scope; ${v2TaskScope}`,
    "UPDATE schema_migrations SET checksum='old' WHERE version=2"]) {
    const other = fixture(t);
    const db = openCompany(other);
    try { db.db.exec(change); } finally { db.close(); }
    assert.throws(() => openCompany(other), /drift/);
    acquireWriter(other).close();
  }
});

test("在用 v12 升级 v13：登记失败原子回滚，原有摘要、时间、归档记录保持原样", t => {
  const { store: s } = harness(t);
  const dept = s.ownerCreateDepartment("历史归档", "迁移测试", profile("组长"));
  s.ownerArchiveDepartment(dept.id, dept.rev);
  const db = s.db;
  omitThirteenth(db);
  const snapshot = () => ["sqlite_schema", "schema_migrations", "departments", "roles", "events"]
    .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  const before = snapshot();
  db.exec(`CREATE TEMP TRIGGER reject_thirteenth BEFORE INSERT ON main.schema_migrations WHEN NEW.version=13
    BEGIN SELECT RAISE(ABORT,'interrupted thirteenth'); END`);
  assert.throws(() => migrate(db, s.instanceId), /interrupted thirteenth/);
  assert.equal(db.isTransaction, false);
  assert.deepEqual(snapshot(), before);
  db.exec("DROP TRIGGER temp.reject_thirteenth");
  migrate(db, s.instanceId);
  const after = snapshot();
  assert.deepEqual(after[1]?.slice(0, -4), before[1]);
  assert.deepEqual(after[1]?.slice(-4).map(row => row.version), [13, 14, 15, 16]);
  assert.deepEqual(after.slice(2), before.slice(2));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM department_purges").get()?.n, 0);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  migrate(db, s.instanceId);
  assert.deepEqual(snapshot(), after);
});

test("不受信的历史库拒绝升级，不残留任何 v2 表或版本号", t => {
  const { f, path } = m1(t, true);
  assert.throws(() => openCompany(f), /drift/);
  const read = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(read.prepare("SELECT COUNT(*) n FROM schema_migrations").get()?.n, 1);
    assert.equal(read.prepare("SELECT 1 FROM sqlite_schema WHERE name='company'").get(), undefined);
  } finally { read.close(); }
  acquireWriter(f).close();
});

test("增量游标同水位：分页间插入、重连、空页无跳漏；事件不带正文、答复或参数", t => {
  const h = harness(t);
  const s = h.store;
  const snap = s.getConsoleSnapshot();
  assert.equal(snap.cursor, snap.snapshotSeq);
  const p = project(s, "私密标题");
  const w = worker(s, p);
  const card = s.createApproval({ runId: w.employee.id, kind: "question", action,
    expiresAt: h.clock() + 10_000 });
  s.respondApproval({ ...binding(card), decision: "answer", answer: "绝密答复" });
  s.saveCheckpoint(w.employee.id, { progress: "机密状态" });
  const at = s.getConsoleSnapshot();
  const firstPage = s.getEventsAfter(snap.cursor, 2);
  assert.equal(firstPage.watermark, at.cursor);
  assert(firstPage.hasMore && firstPage.nextCursor < at.cursor);
  s.turnPage();
  const end = s.getMissionTree(p.root.id).cursor;
  assert(end > at.cursor);
  const events = [...firstPage.events];
  let cursor = firstPage.nextCursor;
  while (cursor < end) {
    const page = s.getEventsAfter(cursor, 3);
    assert(page.nextCursor > cursor);
    assert.equal(page.watermark, end);
    assert.equal(page.hasMore, page.nextCursor < end);
    cursor = page.nextCursor;
    events.push(...page.events);
  }
  assert.deepEqual(events, s.getEventsAfter(snap.cursor, 500).events);
  assert.deepEqual(events.map(e => e.seq), Array.from({ length: end - snap.cursor }, (_, i) => snap.cursor + i + 1));
  assert.equal(new Set(events.map(e => e.eventId)).size, events.length);
  assert(!/绝密答复|私密标题|this-window|机密状态/.test(JSON.stringify(events)));
  assert.deepEqual(s.getEventsAfter(end), { events: [], nextCursor: end, hasMore: false, watermark: end });
  rejects("cursor_expired", () => s.getEventsAfter(end + 1));
  for (const bad of [0, 501, NaN, 1.5]) rejects("bad_request", () => s.getEventsAfter(0, bad));
  for (const bad of [-1, 1.5, Infinity]) rejects("bad_request", () => s.getEventsAfter(bad));
  assert.throws(() => s.db.exec("DELETE FROM events"), /permanent/);
  const reopened = h.reopen();
  assert.deepEqual(reopened.getEventsAfter(snap.cursor).events.filter(e => e.seq <= end), events);
  assert(reopened.getEventsAfter(end).events.every(e => e.seq > end));
});

test("注入事件写入失败：收件、岗位变更和成品内容均不半提交；按原键重试可成功", t => {
  const h = harness(t);
  const s = h.store;
  const p = project(s, "回滚");
  const w = worker(s, p);
  const snapshot = s.getConsoleSnapshot();
  const req = { clientId: "abort", content: "唯一收件" };
  const directory = join(h.f.root, "artifacts");
  s.db.exec("CREATE TEMP TRIGGER fail_event BEFORE INSERT ON main.events BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.throws(() => s.submitMessage(req), /injected/);
  assert.throws(() => s.configureExecutive(p.head.modelSnapshot, 1), /injected/);
  assert.throws(() => s.submitArtifact(w.employee.id, file("绝不可残留")), /injected/);
  assert.deepEqual(s.getConsoleSnapshot(), snapshot);
  assert.deepEqual(s.listArtifacts(), []);
  assert.deepEqual(existsSync(directory) ? readdirSync(directory) : [], []);
  s.db.exec("DROP TRIGGER fail_event");
  // A deferred constraint fails after all INSERTs have succeeded. The file must roll back even then.
  s.db.exec(`CREATE TEMP TABLE anchors(id INTEGER PRIMARY KEY);
    CREATE TEMP TABLE broken(id INTEGER REFERENCES anchors(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TEMP TRIGGER fail_commit AFTER INSERT ON main.artifacts BEGIN INSERT INTO broken VALUES(1); END`);
  assert.throws(() => s.submitArtifact(w.employee.id, file("提交时出错")), /FOREIGN KEY/);
  assert.deepEqual(readdirSync(directory), []);
  assert.deepEqual(s.getConsoleSnapshot(), snapshot);
  s.db.exec("DROP TRIGGER fail_commit");
  assert.deepEqual(s.submitMessage(req), s.submitMessage(req));
  const a = s.submitArtifact(w.employee.id, file("提交"));
  assert.equal(readdirSync(directory).length, 1);
  assert.equal(first(s.listArtifacts()).id, a.id);
});

test("只认可原路径原内容：外部传入路径、换字节、硬链接与目录替换均拒绝；不信任文件名", t => {
  const h = harness(t);
  const s = h.store;
  const p = project(s, "存储");
  const w = worker(s, p);
  const original = Uint8Array.from([1, 2, 3, 0, 255]);
  const inject = { ...file("payload"), storageRelPath: "../other" };
  rejects("bad_request", () => s.submitArtifact(w.employee.id, inject));
  const a = s.submitArtifact(w.employee.id, { ...file(original), title: "../../不是路径" });
  const before = Buffer.from(original);
  original.fill(0);
  assert.deepEqual(Buffer.from(s.exportArtifact(a.id)), before);
  assert(!("storageRelPath" in a));
  assert.throws(() => s.db.prepare("UPDATE artifacts SET title='改写' WHERE id=?").run(a.id), /immutable/);
  assert.throws(() => s.db.exec("DELETE FROM artifacts"), /permanent/);
  s.verifyArtifact(a.id, { level: "checked" });
  assert.throws(() => s.db.exec("UPDATE artifacts SET checks_json='[]'"), /immutable/);
  const dir = join(h.f.root, "artifacts");
  const path = join(dir, first(readdirSync(dir)));
  writeFileSync(path, Buffer.alloc(before.length));
  rejects("integrity_error", () => s.exportArtifact(a.id));
  rejects("integrity_error", () => s.verifyArtifact(a.id, { level: "owner_accepted", note: "已改坏" }));
  rejects("integrity_error", () => s.reviseDeliverable(w.employee.id, a.id, file("不能悄悄从坏链续改")));
  writeFileSync(path, before);
  const hard = join(h.f.testBase, "other");
  linkSync(path, hard);
  rejects("integrity_error", () => s.exportArtifact(a.id));
  unlinkSync(hard);
  assert.deepEqual(Buffer.from(s.exportArtifact(a.id)), before);
  const out = join(h.f.testBase, "not-ours");
  mkdirSync(out, { mode: 0o700 });
  writeFileSync(join(out, "untouched"), before);
  renameSync(dir, dir + ".original");
  symlinkSync(out, dir, process.platform === "win32" ? "junction" : "dir");
  rejects("integrity_error", () => s.exportArtifact(a.id));
  assert.throws(() => s.submitArtifact(w.employee.id, file("新文件")), /Link|canonical/);
  assert.deepEqual(readFileSync(join(out, "untouched")), before);
  assert.deepEqual(readdirSync(out), ["untouched"]);
  assert.equal(s.listArtifacts().length, 1);
});

test("产物防串台：跨根与其他任务不能借用、续改或复核；草稿与未经检查的文件不能冒充交付", t => {
  const { store: s } = harness(t);
  const a = project(s, "A");
  const w = worker(s, a);
  const b = project(s, "B", a.parent.departmentId);
  const other = worker(s, b, w.employee.roleId);
  const proposal = s.submitArtifact(w.employee.id, { ...file("临时文本"), kind: "draft" });
  rejects("conflict", () => s.reviseDeliverable(w.employee.id, proposal.id, file("跳过")));
  const a1 = s.submitArtifact(w.employee.id, file("来自甲"));
  s.verifyArtifact(a1.id, { level: "checked" });
  rejects("denied", () => s.reviseDeliverable(other.employee.id, a1.id, file("错误续改")));
  rejects("denied", () => s.reviseDeliverable(a.head.id, a1.id, file("抢改")));
  rejects("denied", () => s.verifyArtifact(a1.id, { level: "peer_reviewed", reviewerRunId: b.head.id, note: "错项目" }));
  rejects("conflict", () => s.finishRun(other.employee.id, a1.id));
  const unchecked = s.submitArtifact(other.employee.id, file("未核对"));
  s.finishRun(other.employee.id, unchecked.id);
  rejects("conflict", () => s.reviewTask(b.head.id, other.child.id, 1, "pass", "不应通过"));
  assert.deepEqual(s.getMissionTree(b.root.id).reviews, []);
  assert.deepEqual(s.getConsoleSnapshot().recent, []);
});

test("写入迁移记录时突发失败：整版 DDL 连同索引和触发器一起回滚，下一次原库可再升级", t => {
  const { f, original } = m1(t);
  const writer = acquireWriter(f);
  try {
    const db = new DatabaseSync(companyFile(writer));
    try {
      db.exec(`CREATE TEMP TRIGGER reject_v2 BEFORE INSERT ON main.schema_migrations
        WHEN NEW.version=2 BEGIN SELECT RAISE(ABORT,'injected migration fault'); END`);
      assert.throws(() => migrate(db, original), /injected migration fault/);
      assert.equal(db.isTransaction, false);
      assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all()
        .map(row => row.name), ["installation", "schema_migrations"]);
      assert.deepEqual({ ...db.prepare("SELECT * FROM schema_migrations").get() },
        { version: 1, checksum: firstDigest, applied_at: 1234 });
    } finally { db.close(); }
  } finally { writer.close(); }
  const next = openCompany(f);
  try {
    assert.equal(next.db.prepare("SELECT COUNT(*) n FROM schema_migrations").get()?.n, 16);
    assert.equal(next.instanceId, original);
  } finally { next.close(); }
});

test("带在用公司、岗位、成品的 v2 原库：v3 单步失败完整回滚、再升级不伪造旧回执", t => {
  const h = harness(t);
  const s = h.store;
  const p = project(s, "存量项目");
  const item = deliver(s, p, worker(s, p), "存量成品");
  const untouched = s.submitMessage({ clientId: "old-only", content: "未执行" });
  const before = s.getConsoleSnapshot();
  const db = s.db;
  omitFifth(db);
  db.exec("DROP TABLE tool_audit_log; DROP TABLE browser_sessions; DROP TABLE tool_policies;" +
    "DROP TABLE run_outputs; DELETE FROM schema_migrations WHERE version>=3");
  const previous = db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
  assert.equal(previous.length, 2);
  db.exec(`CREATE TEMP TRIGGER reject_new BEFORE INSERT ON schema_migrations WHEN new.version=3
    BEGIN SELECT RAISE(ABORT,'interrupted-v3'); END`);
  assert.throws(() => migrate(db, s.instanceId), /interrupted-v3/);
  assert.deepEqual(db.prepare("SELECT * FROM schema_migrations ORDER BY version").all(), previous);
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='run_outputs'").get(), undefined);
  const upgraded = h.reopen();
  assert.deepEqual(upgraded.db.prepare("SELECT * FROM schema_migrations WHERE version<3 ORDER BY version").all(), previous);
  assert.deepEqual(upgraded.getConsoleSnapshot(), before);
  assert.equal(upgraded.getMissionTree(p.root.id).outputs.length, 0);
  assert.equal(Buffer.from(upgraded.exportArtifact(item.id)).toString(), "存量成品");
  const replay = upgraded.acceptMessage({ clientId: untouched.clientId, content: untouched.content });
  assert.equal(replay.queued, null);
  assert.deepEqual(replay.message, untouched);
  assert.deepEqual(upgraded.getMessageResult(untouched.id), { runs: [], outputs: [] });
});

test("收件和首个运行原子入账；断电未发出的对话不得卡住槽位或在重开时自动重派", t => {
  const h = harness(t);
  const s = h.store;
  const before = s.getConsoleSnapshot();
  const data = { clientId: "atomic", content: "你好" };
  s.db.exec(`CREATE TEMP TRIGGER reject_queue BEFORE INSERT ON runs
    BEGIN SELECT RAISE(ABORT,'no-queue'); END`);
  assert.throws(() => s.acceptMessage(data), /no-queue/);
  assert.deepEqual(s.getConsoleSnapshot(), before);
  s.db.exec("DROP TRIGGER reject_queue");
  const { message, queued } = s.acceptMessage(data);
  assert(queued);
  assert.equal(s.getMessageResult(message.id).runs.length, 1);
  const reopened = h.reopen();
  assert.equal(reopened.getRun(queued.id).state, "cancelled");
  assert.equal(reopened.acceptMessage(data).queued, null);
  assert.equal(reopened.getConsoleSnapshot().running.length, 0);
  const stable = reopened.getConsoleSnapshot();
  assert.deepEqual(h.reopen().getConsoleSnapshot(), stable);
});

test("v14→v15 保留原路由与迁移校验和，语音槽可独立更新、清空并重开复检", t => {
  const h = harness(t);
  const old = h.store.setChatRoutes(1, { front: engineer, brain: designer });
  omitFifteenth(h.store.db);
  const history = h.store.db.prepare("SELECT * FROM schema_migrations WHERE version<15 ORDER BY version").all();
  assert.equal(history.length, 14);
  assert.deepEqual(h.store.db.prepare("PRAGMA table_info(chat_routes)").all().map(c => c.name),
    ["singleton", "rev", "front_json", "brain_json"]);
  const s = h.reopen();
  assert.deepEqual(s.chatRoutes(), old);
  assert.deepEqual(s.db.prepare("SELECT * FROM schema_migrations WHERE version<15 ORDER BY version").all(), history);
  assert.ok(s.db.prepare("SELECT checksum FROM schema_migrations WHERE version=15").get());
  const firstVoice = s.setChatRoutes(old.rev, { front: old.front, brain: old.brain, voiceFast: base });
  const configured = s.setChatRoutes(firstVoice.rev, { front: old.front, brain: old.brain, voiceSlow: designer });
  assert.deepEqual(configured.effective, { ...old.effective, voiceFast: base, voiceSlow: designer });
  const restarted = h.reopen();
  assert.deepEqual(restarted.chatRoutes(), configured);
  const cleared = restarted.setChatRoutes(configured.rev, { front: old.front, brain: old.brain, voiceFast: null });
  assert.deepEqual(cleared.effective, { ...old.effective, voiceFast: null, voiceSlow: designer });
  assert.throws(() => restarted.setChatRoutes(cleared.rev, { front: old.front, brain: old.brain,
    voiceFast: { ...base, model: "not-allowed" } }));
  assert.deepEqual(h.reopen().chatRoutes(), cleared);
});

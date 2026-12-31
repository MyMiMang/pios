import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openCompany } from "@pios/company";
import { PRODUCT_MANIFEST } from "@pios/contracts";
import { acquireWriter, artifactStorage, companyFile } from "@pios/platform";
import { write } from "../packages/company/src/ledger.ts";
import { migrate } from "../packages/company/src/migrations.ts";
import { initializeCompany } from "../packages/company/src/organization.ts";
import { outputSchema } from "../packages/company/src/outputs.ts";
import { v2Statements } from "../packages/company/src/schema-v2.ts";
import { v4Statements } from "../packages/company/src/schema-v4.ts";
import { v5Statements } from "../packages/company/src/schema-v5.ts";
import { v6Statements } from "../packages/company/src/schema-v6.ts";
import { v7Statements } from "../packages/company/src/schema-v7.ts";
import { v8Statements } from "../packages/company/src/schema-v8.ts";
import { v9Statements } from "../packages/company/src/schema-v9.ts";
import { fixture } from "./support.ts";
import { harness, omitTwelfth, pool, profile, v2TaskScope, v12Replaces } from "./company-support.ts";
import { ledger, next, proposal, put, returned } from "./learning-support.ts";

const v16Objects = new Set(["origin", "origin_link", "progress", "effect_receipt", "release_attempt", "watch_state",
  "defect", "qa_receipt", "progress_run_seq", "defect_state_next", "origin_link_origin"]);
const laterAdds = (row: { tbl_name?: unknown; name?: unknown }) =>
  v16Objects.has(String(row.name)) || v16Objects.has(String(row.tbl_name)) ||
  (typeof row.name === "string" && row.name.startsWith("proactive_")) || (typeof row.tbl_name === "string" && row.tbl_name.startsWith("proactive_")) || row.tbl_name === "department_purges" || (typeof row.name === "string" &&
    ["department_purges", "department_purges_by_time", "events_department_archive", "keep_department_purges", "freeze_department_purges"].includes(row.name));

const old = [
  "82a9b3e73843acd1afd0fb3dd5ef997388c9f02241ed71462be0ae2552ca1860",
  "77a93a0add78df17561dc60d2528c266ba58518573dd3264ed3568a28e091708",
  "61be947484ad47a6120cb83b885ff5c877af09f9d1994d67539138ffe5944b82",
  "443f99b3060b92f72094ffa72ed386b24668026b754805e66a2ebcf28b1a99f7",
];
const install = "CREATE TABLE installation (singleton INTEGER PRIMARY KEY CHECK(singleton=1), product TEXT NOT NULL, instance TEXT NOT NULL, created_schema INTEGER NOT NULL REFERENCES schema_migrations(version)) STRICT";
const checksum = (ddl: readonly string[]) => createHash("sha256").update(ddl.join(";\n")).digest("hex");
const v11Objects = ["department_memories", "idx_department_memories_scope"];
function withVoiceColumns(row: Readonly<Record<string, unknown>>) {
  if (row.name !== "chat_routes") return { ...row };
  assert(typeof row.sql === "string" && row.sql.endsWith(") STRICT"));
  return { ...row, sql: row.sql.slice(0, -8) + ", voice_fast_json TEXT, voice_slow_json TEXT) STRICT" };
}

// A frozen, pre-v6 insert (including the original request digest). Never use the new writer on old DDL.
function oldMessage(db: DatabaseSync, clientId: string, content: string, ephemeral: boolean) {
  const hash = createHash("sha256").update(JSON.stringify([content, ephemeral, null, null, null, null, null, []])).digest("hex");
  db.prepare(`INSERT INTO inbox_messages
    SELECT ?,?,?,c.segment_id,?,NULL,NULL,NULL,v.id,v.model_route_json,?,'[]',3456
    FROM company c JOIN roles r ON r.id=c.executive_role_id JOIN role_versions v ON v.id=r.profile_head`)
    .run(clientId, clientId, hash, Number(ephemeral), content);
}

test("在用 M4 原库直接升级：历史不变、校验 v6/v10 DDL 变更；v5 登记失败完整回滚，重试与重开不倒入旧对话", t => {
  const f = fixture(t), writer = acquireWriter(f), instanceId = writer.info.instanceId;
  const db = new DatabaseSync(companyFile(writer));
  const request = { clientId: "older", content: "历史收件不能作为记忆" };
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA journal_mode=WAL");
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT");
    // Create a pre-v5 database directly, not by deleting objects from the schema under test.
    for (const [index, ddl] of [[install], v2Statements, outputSchema, v4Statements].entries()) {
      assert.equal(checksum(ddl), old[index]);
      db.exec(ddl.join(";\n"));
      db.prepare("INSERT INTO schema_migrations VALUES(?,?,?)").run(index + 1, checksum(ddl), 2000 + index);
    }
    db.prepare("INSERT INTO installation VALUES(1,?,?,1)").run(PRODUCT_MANIFEST.productId, instanceId);
    db.exec("INSERT INTO tool_policies VALUES(1,0,0,0,1,1,7)");
    const l = { db, clock: () => 3456, storage: artifactStorage(writer) };
    write(l, () => {
      initializeCompany(l, { executive: profile("总经理"), allowedModels: pool });
      oldMessage(db, request.clientId, request.content, false);
      oldMessage(db, "once", "只交流一次", true);
    });
    const schema = () => db.prepare("SELECT name,type,sql FROM sqlite_schema ORDER BY rowid").all();
    const versions = () => db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
    const before = schema(), saved = versions();
    assert.equal(before.some(r => r.name === "version_heads"), false);
    const org = db.prepare("SELECT * FROM company").get();
    const events = db.prepare("SELECT * FROM events ORDER BY seq").all();
    db.exec(`CREATE TEMP TRIGGER fail_fifth BEFORE INSERT ON main.schema_migrations WHEN NEW.version=5
      BEGIN SELECT RAISE(ABORT,'interrupted fifth version'); END`);
    assert.throws(() => migrate(db, instanceId), /interrupted fifth/);
    assert(!db.isTransaction);
    assert.deepEqual(schema(), before);
    assert.deepEqual(versions(), saved);
    db.exec("DROP TRIGGER temp.fail_fifth");
    migrate(db, instanceId);
    const once = versions(), current = schema();
    assert.deepEqual(once.slice(0, 4), saved);
    assert.equal(once.length, 16);
    assert.equal(once[4]?.checksum, checksum(v5Statements));
    assert.equal(once[4]?.checksum, "25b590af20b901a4cdce821dffbfecb7cb62423e22718b5106bb1518a611aecc");
    // v10 replaces exactly one object. Check it separately, since DROP/CREATE moves its rowid.
    const scope = current.find(row => row.name === "task_scope");
    assert(scope?.type === "trigger" && typeof scope.sql === "string");
    assert.notEqual(scope.sql, v2TaskScope);
    assert.equal(once[9]?.version, 10);
    assert.equal(once[9]?.checksum, checksum(["DROP TRIGGER task_scope", scope.sql]));
    const oldObjects = before.filter(row => row.name !== "task_scope" && !v12Replaces(row.name));
    const otherObjects = current.filter(row => row.name !== "task_scope" && !v12Replaces(row.name));
    assert.deepEqual(otherObjects.slice(0, oldObjects.length).map(row => ({ ...row, sql: String(row.sql).replace(
      ", imported_files_json TEXT NOT NULL DEFAULT '[]' CHECK(json_type(imported_files_json)='array')", "") })),
    oldObjects.map(row => ({ ...row, sql: String(row.sql) })));
    const added = otherObjects.slice(oldObjects.length).filter(r => !String(r.name).startsWith("sqlite_") && !laterAdds(r));
    assert.deepEqual(added.slice(0, -2).map(r => r.sql), [...v5Statements, ...v7Statements, ...v8Statements,
      ...v9Statements.map(sql => withVoiceColumns({ name: sql.startsWith("CREATE TABLE chat_routes (") ? "chat_routes" : null, sql }).sql)]);
    assert.deepEqual(added.slice(-2).map(r => r.name), v11Objects);
    migrate(db, instanceId);
    assert.deepEqual(schema(), current);
    assert.deepEqual(versions(), once);
    assert.deepEqual(db.prepare("SELECT * FROM company").get(), org);
    assert.deepEqual(db.prepare("SELECT * FROM events ORDER BY seq").all(), events);
    assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined);
    assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
    for (const table of ["memory_entries", "memory_tombstones", "version_heads", "version_history",
      "evolution_proposals", "evolution_events"]) {
      assert.equal(db.prepare("SELECT strict FROM pragma_table_list WHERE name=?").get(table)?.strict, 1);
      assert.equal(db.prepare("SELECT count(*) n FROM " + table).get()?.n, 0);
    }
  } finally { db.close(); writer.close(); }
  const s = openCompany(f);
  try {
    assert.equal(s.instanceId, instanceId);
    assert.equal(s.toolsPolicy().rev, 7);
    assert.equal(s.submitMessage(request).createdAt, 3456);
    assert.deepEqual(ledger(s).rules(), { rulesEpoch: 1, rules: [] });
    assert.deepEqual(ledger(s).proposals(), { proposals: [], evidence: [] });
    put(s);
  } finally { s.close(); }
});

test("真实 v5 在用收件原地升 v6：登记失败整版回滚；历史请求幂等、新列约束、摘要和重开校验", t => {
  const f = fixture(t), writer = acquireWriter(f), instance = writer.info.instanceId;
  const db = new DatabaseSync(companyFile(writer));
  const request = { clientId: "before-imports", content: "旧消息" };
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON");
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT");
    const released = [...old, "25b590af20b901a4cdce821dffbfecb7cb62423e22718b5106bb1518a611aecc"];
    for (const [i, ddl] of [[install], v2Statements, outputSchema, v4Statements, v5Statements].entries()) {
      assert.equal(checksum(ddl), released[i]);
      db.exec(ddl.join(";\n"));
      db.prepare("INSERT INTO schema_migrations VALUES(?,?,?)").run(i + 1, checksum(ddl), 1234 + i);
    }
    db.prepare("INSERT INTO installation VALUES(1,?,?,1)").run(PRODUCT_MANIFEST.productId, instance);
    db.exec("INSERT INTO tool_policies VALUES(1,1,0,0,1,1,1)");
    const l = { db, clock: () => 2345, storage: artifactStorage(writer) };
    write(l, () => {
      initializeCompany(l, { executive: profile("总经理"), allowedModels: pool });
      oldMessage(db, request.clientId, request.content, false);
    });
    const objects = () => db.prepare("SELECT * FROM sqlite_schema ORDER BY rowid").all();
    const messages = () => db.prepare("SELECT * FROM inbox_messages").all();
    const migrations = () => db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
    const before = [objects(), messages(), migrations()];
    db.exec(`CREATE TEMP TRIGGER reject_six BEFORE INSERT ON main.schema_migrations WHEN NEW.version=6
      BEGIN SELECT RAISE(ABORT,'interrupted sixth'); END`);
    assert.throws(() => migrate(db, instance), /interrupted sixth/);
    assert(!db.isTransaction);
    assert.deepEqual([objects(), messages(), migrations()], before);
    db.exec("DROP TRIGGER temp.reject_six");
    migrate(db, instance);
    assert.equal(messages()[0]?.imported_files_json, "[]");
    const once = migrations();
    assert.equal(once.length, 16);
    assert.deepEqual(once.slice(0, 5), before[2]);
    assert.equal(once[5]?.checksum, "1c02ed517fe933f81b2f665f8e0dd4dc3dfb8a890b53ef84e754a762f673a128");
    assert.throws(() => db.exec(`INSERT INTO inbox_messages
      SELECT 'bad','bad',request_hash,segment_id,0,NULL,NULL,NULL,executive_role_version_id,
      executive_model_snapshot_json,'bad','[]',3456,'{}' FROM inbox_messages`), /CHECK/);
    migrate(db, instance);
    assert.deepEqual(migrations(), once);
  } finally { db.close(); writer.close(); }
  const s = openCompany(f);
  try {
    const result = s.acceptMessage(request);
    assert.equal(result.queued, null);
    assert.deepEqual(result.message.importedFiles, []);
    assert.equal(result.message.createdAt, 3456);
    s.db.exec("ALTER TABLE inbox_messages DROP COLUMN imported_files_json");
    assert.throws(() => migrate(s.db, instance), /DDL drift/);
  } finally { s.close(); }
});

test("真实 v9 在用原库经 v10 升至 v16：v10 登记失败恢复原 task_scope 与历史，原库重试成功且幂等", t => {
  const f = fixture(t), writer = acquireWriter(f), instance = writer.info.instanceId;
  const db = new DatabaseSync(companyFile(writer));
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON");
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT");
    const released = [[install], v2Statements, outputSchema, v4Statements, v5Statements, v6Statements,
      v7Statements, v8Statements, v9Statements];
    for (const [i, ddl] of released.entries()) {
      db.exec(ddl.join(";\n"));
      db.prepare("INSERT INTO schema_migrations VALUES(?,?,?)").run(i + 1, checksum(ddl), 2000 + i);
    }
    db.prepare("INSERT INTO installation VALUES(1,?,?,1)").run(PRODUCT_MANIFEST.productId, instance);
    db.exec("INSERT INTO tool_policies VALUES(1,1,0,0,1,1,1); INSERT INTO full_access_state VALUES(1,0,1,NULL,NULL)");
    const l = { db, clock: () => 3456, storage: artifactStorage(writer) };
    write(l, () => initializeCompany(l, { executive: profile("总经理"), allowedModels: pool }));
    const snapshot = () => ({
      objects: db.prepare("SELECT rowid,* FROM sqlite_schema ORDER BY rowid").all(),
      history: db.prepare("SELECT * FROM schema_migrations ORDER BY version").all(),
      org: db.prepare("SELECT * FROM company").all(),
      events: db.prepare("SELECT * FROM events ORDER BY seq").all(),
    });
    const before = snapshot();
    assert.equal(before.objects.find(row => row.name === "task_scope")?.sql, v2TaskScope);
    db.exec(`CREATE TEMP TRIGGER reject_v10 BEFORE INSERT ON main.schema_migrations WHEN NEW.version=10
      BEGIN SELECT RAISE(ABORT,'interrupted-v10'); END`);
    assert.throws(() => migrate(db, instance), /interrupted-v10/);
    assert(!db.isTransaction);
    assert.deepEqual(snapshot(), before);
    db.exec("DROP TRIGGER temp.reject_v10");

    migrate(db, instance);
    const after = snapshot();
    const scope = after.objects.filter(row => row.name === "task_scope");
    assert.equal(scope.length, 1);
    assert.equal(scope[0]?.type, "trigger");
    assert.notEqual(scope[0]?.sql, v2TaskScope);
    assert.deepEqual(after.history.slice(-7).map(row => row.version), [10, 11, 12, 13, 14, 15, 16]);
    assert.deepEqual(after.objects.filter(row => v11Objects.includes(String(row.name))).map(row => row.name), v11Objects);
    const unchanged = (row: (typeof before.objects)[number]) => row.name !== "task_scope" && !v12Replaces(row.name);
    assert.deepEqual({ ...after, objects: after.objects.filter(row => unchanged(row) && row.tbl_name !== "department_memories" && !laterAdds(row)).map(row => ({ ...row })),
      history: after.history.slice(0, -7) }, { ...before, objects: before.objects.filter(unchanged).map(withVoiceColumns) });
    assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined);
    migrate(db, instance);
    assert.deepEqual(snapshot(), after);
  } finally { db.close(); writer.close(); }
});

test("v10 原库升级：登记失败回滚新表及索引，重试验证 v11 的两个显式对象且保留旧账本", t => {
  const h = harness(t), { db, instanceId } = h.store;
  omitTwelfth(db);
  // Remove the additive v11 table including its indexes.
  db.exec("DROP TABLE department_memories; DELETE FROM schema_migrations WHERE version=11");
  const objects = () => db.prepare("SELECT rowid,* FROM sqlite_schema ORDER BY rowid").all();
  const history = () => db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
  const beforeObjects = objects(), beforeHistory = history();
  assert.equal(beforeHistory.at(-1)?.version, 10);
  db.exec(`CREATE TEMP TRIGGER reject_v11 BEFORE INSERT ON main.schema_migrations WHEN NEW.version=11
    BEGIN SELECT RAISE(ABORT,'interrupted-v11'); END`);
  assert.throws(() => migrate(db, instanceId), /interrupted-v11/);
  assert(!db.isTransaction);
  assert.deepEqual(objects(), beforeObjects);
  assert.deepEqual(history(), beforeHistory);
  db.exec("DROP TRIGGER temp.reject_v11");

  migrate(db, instanceId);
  const afterObjects = objects(), afterHistory = history();
  const unchanged = beforeObjects.filter(row => !v12Replaces(row.name));
  const afterWithoutSeals = afterObjects.filter(row => !v12Replaces(row.name));
  assert.deepEqual(afterWithoutSeals.slice(0, unchanged.length).map(row => ({ ...row })), unchanged.map(withVoiceColumns));
  const added = afterWithoutSeals.slice(unchanged.length).filter(row => !laterAdds(row) && !String(row.name).startsWith("sqlite_"));
  assert.deepEqual(added.map(row => [row.name, row.type, row.tbl_name]), [
    ["department_memories", "table", "department_memories"],
    ["idx_department_memories_scope", "index", "department_memories"],
  ]);
  assert.deepEqual(afterHistory.slice(0, -6), beforeHistory);
  const eleventh = afterHistory.find(row => row.version === 11);
  assert.equal(eleventh?.checksum, checksum(added.map(row => String(row.sql))));
  assert.equal(db.prepare("SELECT strict FROM pragma_table_list WHERE name='department_memories'").get()?.strict, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM department_memories").get()?.n, 0);
  assert.deepEqual(db.prepare("SELECT name FROM pragma_index_info('idx_department_memories_scope') ORDER BY seqno")
    .all().map(row => row.name), ["company_id", "department_id", "status", "enabled", "updated_at"]);
  assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined);
  migrate(db, instanceId);
  assert.deepEqual(objects(), afterObjects);
  assert.deepEqual(history(), afterHistory);
});

test("v5 存储约束拦截伪造层级、空证据、越级采纳、错误版本头与跨主体回滚", t => {
  const { store: s } = harness(t), db = s.db, f = returned(s);
  const initial = ledger(s).propose("check", proposal(f.evidence));
  const rule = put(s);
  const clone = (table: string, id: string, overrides: Record<string, string>) => {
    const fields = db.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid").all(table);
    const parts = fields.map(r => overrides[String(r.name)] ?? String(r.name));
    db.prepare("INSERT INTO " + table + " SELECT " + parts.join(",") + " FROM " + table + " WHERE id=?").run(id);
  };
  const identity = { id: "'other'", version: "'other-version'" };
  assert.throws(() => clone("memory_entries", rule.id, { ...identity, layer: "'company'", department_id: "'fake'" }), /CHECK/);
  assert.throws(() => clone("memory_entries", rule.id, { ...identity, layer: "'private'" }), /invalid private/);
  assert.throws(() => clone("memory_entries", rule.id, { ...identity, layer: "'published'" }), /invalid public/);
  assert.throws(() => clone("evolution_proposals", initial.id, { id: "'other'", client_id: "'other'",
    patch_id: "'other'", evidence_json: "'[]'" }), /CHECK/);
  assert.throws(() => db.exec("UPDATE evolution_proposals SET status='adopted',rev=rev+1"), /invalid proposal transition/);
  const adopted = next(s, next(s, initial, "verify"), "adopt");
  const other = ledger(s).propose("other", proposal(f.evidence, { kind: "skill" }));
  assert.throws(() => db.prepare("UPDATE version_heads SET version_id=?,rev=rev+1 WHERE subject_id=?")
    .run(adopted.applied, other.target.subject), /unrecorded/);
  assert.throws(() => db.exec("DELETE FROM version_heads"), /permanent/);
  assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined);
});

test("v5 账本触发器漂移时拒绝重开，并在失败后交还独占写锁", t => {
  const h = harness(t);
  h.store.db.exec("DROP TRIGGER keep_memory_tombstones");
  h.store.close();
  assert.throws(() => openCompany(h.f), /drift/);
  acquireWriter(h.f).close();
});

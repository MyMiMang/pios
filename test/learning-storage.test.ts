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
import { v7Statements } from "../packages/company/src/schema-v7.ts";
import { v8Statements } from "../packages/company/src/schema-v8.ts";
import { v9Statements } from "../packages/company/src/schema-v9.ts";
import { fixture } from "./support.ts";
import { harness, pool, profile } from "./company-support.ts";
import { ledger, next, proposal, put, returned } from "./learning-support.ts";

const old = [
  "82a9b3e73843acd1afd0fb3dd5ef997388c9f02241ed71462be0ae2552ca1860",
  "77a93a0add78df17561dc60d2528c266ba58518573dd3264ed3568a28e091708",
  "61be947484ad47a6120cb83b885ff5c877af09f9d1994d67539138ffe5944b82",
  "443f99b3060b92f72094ffa72ed386b24668026b754805e66a2ebcf28b1a99f7",
];
const install = "CREATE TABLE installation (singleton INTEGER PRIMARY KEY CHECK(singleton=1), product TEXT NOT NULL, instance TEXT NOT NULL, created_schema INTEGER NOT NULL REFERENCES schema_migrations(version)) STRICT";
const checksum = (ddl: readonly string[]) => createHash("sha256").update(ddl.join(";\n")).digest("hex");

// A frozen, pre-v6 insert (including the original request digest). Never use the new writer on old DDL.
function oldMessage(db: DatabaseSync, clientId: string, content: string, ephemeral: boolean) {
  const hash = createHash("sha256").update(JSON.stringify([content, ephemeral, null, null, null, null, null, []])).digest("hex");
  db.prepare(`INSERT INTO inbox_messages
    SELECT ?,?,?,c.segment_id,?,NULL,NULL,NULL,v.id,v.model_route_json,?,'[]',3456
    FROM company c JOIN roles r ON r.id=c.executive_role_id JOIN role_versions v ON v.id=r.profile_head`)
    .run(clientId, clientId, hash, Number(ephemeral), content);
}

test("在用 M4 原库直接升级：旧版 DDL 和时间戳不动，末条失败回滚所有 v5 对象，重试与重开不倒入旧对话", t => {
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
    assert.equal(once.length, 9);
    assert.equal(once[4]?.checksum, checksum(v5Statements));
    assert.equal(once[4]?.checksum, "25b590af20b901a4cdce821dffbfecb7cb62423e22718b5106bb1518a611aecc");
    assert.deepEqual(current.slice(0, before.length).map(row => ({ ...row, sql: String(row.sql).replace(
      ", imported_files_json TEXT NOT NULL DEFAULT '[]' CHECK(json_type(imported_files_json)='array')", "") })),
    before.map(row => ({ ...row, sql: String(row.sql) })));
    assert.deepEqual(current.slice(before.length).filter(r => !String(r.name).startsWith("sqlite_")).map(r => r.sql), [...v5Statements, ...v7Statements, ...v8Statements, ...v9Statements]);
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
    assert.equal(once.length, 9);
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

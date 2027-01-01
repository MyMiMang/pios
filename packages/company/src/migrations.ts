import { v16Statements } from "./schema-v16.ts";
import { v14Statements } from "./schema-v14.ts";
import { expectedV15Object, v15Statements } from "./schema-v15.ts";
import { v9Statements } from "./schema-v9.ts";
import { v13Statements } from "./schema-v13.ts";
import { v11Statements } from "./schema-v11.ts";
import { sealedMissionsV12, sealedTasksV12, v12Statements } from "./schema-v12.ts";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { CompanyError } from "./ledger.ts";
import { outputSchema } from "./outputs.ts";
import { v2Statements } from "./schema-v2.ts";
import { v4Statements } from "./schema-v4.ts";
import { v5Statements } from "./schema-v5.ts";
import { expectedV6Object, v6Statements } from "./schema-v6.ts";
import { v7Statements } from "./schema-v7.ts";
import { v8Statements } from "./schema-v8.ts";

export function utcNow(): number { return Date.now(); }
const ledger = "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT";
const installation = "CREATE TABLE installation (singleton INTEGER PRIMARY KEY CHECK(singleton=1), product TEXT NOT NULL, instance TEXT NOT NULL, created_schema INTEGER NOT NULL REFERENCES schema_migrations(version)) STRICT";
// Replace only the task trigger in v10; leave the published v2 statement and digest intact.
const taskScopeV10 = `CREATE TRIGGER task_scope BEFORE INSERT ON tasks BEGIN
    SELECT RAISE(ABORT,'invalid hierarchy') WHERE
      (SELECT kind FROM roles WHERE id=NEW.owner_role_id) IS NOT CASE NEW.depth WHEN 1 THEN 'head' ELSE 'specialist' END OR
      (NEW.depth=2 AND (SELECT depth FROM tasks WHERE id=NEW.parent_task_id) IS NOT 1);
    SELECT RAISE(ABORT,'invalid delegator') WHERE NOT EXISTS (
      SELECT 1 FROM runs r JOIN missions m ON m.id=NEW.mission_id
      WHERE r.id=NEW.assigned_by_run_id AND r.state='running' AND m.control_state='active' AND (
        (NEW.depth=1 AND r.role_id=m.executive_role_id AND
          ((r.target_kind='chat' AND r.message_id=m.source_message_id) OR
           (r.target_kind='mission' AND r.mission_id=m.id AND r.mission_epoch=m.epoch))) OR
        (NEW.depth=2 AND r.mission_id=m.id AND r.mission_epoch=m.epoch AND r.task_id=NEW.parent_task_id) OR
        (r.target_kind='chat' AND r.mission_id IS NULL AND r.message_id=m.source_message_id AND EXISTS (
          SELECT 1 FROM departments d JOIN roles p ON p.id=d.head_role_id JOIN inbox_messages i ON i.id=r.message_id
          WHERE d.id=NEW.department_id AND d.kind='standing' AND d.lifecycle='active'
            AND p.id=r.role_id AND p.kind='head' AND p.status='active' AND i.ephemeral=0
            AND ((NEW.depth=1 AND NEW.owner_role_id=p.id) OR (NEW.depth=2 AND EXISTS (
              SELECT 1 FROM tasks t WHERE t.id=NEW.parent_task_id AND t.mission_id=m.id
                AND t.department_id=d.id AND t.depth=1 AND t.owner_role_id=p.id AND t.assigned_by_run_id=r.id
            )))
        ))
      )
    );
    SELECT RAISE(ABORT,'constraints changed') WHERE json_extract(NEW.spec_json,'$.hardConstraints')
      IS NOT (SELECT hard_constraints_json FROM missions WHERE id=NEW.mission_id);
    SELECT RAISE(ABORT,'unmapped criterion') WHERE EXISTS (
      SELECT value FROM json_each(NEW.criteria_ids_json)
      EXCEPT SELECT json_extract(value,'$.id') FROM json_each((SELECT acceptance_json FROM missions WHERE id=NEW.mission_id))
    ) OR (NEW.depth=2 AND EXISTS (
      SELECT value FROM json_each(NEW.criteria_ids_json)
      EXCEPT SELECT value FROM json_each((SELECT criteria_ids_json FROM tasks WHERE id=NEW.parent_task_id))
    ));
  END`;
const migrations = [
  { version: 1, statements: [installation] },
  { version: 2, statements: v2Statements },
  { version: 3, statements: outputSchema },
  { version: 4, statements: v4Statements },
  { version: 5, statements: v5Statements },
  { version: 6, statements: v6Statements },
  { version: 7, statements: v7Statements },
  { version: 8, statements: v8Statements },
  { version: 9, statements: v9Statements },
  { version: 10, statements: ["DROP TRIGGER task_scope", taskScopeV10] },
  { version: 11, statements: v11Statements },
  { version: 12, statements: v12Statements },
  { version: 13, statements: v13Statements },
  { version: 14, statements: v14Statements },
  { version: 15, statements: v15Statements },
  { version: 16, statements: v16Statements },
] as const;
function checksum(sql: string) { return createHash("sha256").update(sql).digest("hex"); }

function objects(db: DatabaseSync) {
  return new Map(db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all()
    .map(row => [row.name, row.sql] as const));
}

function verify(db: DatabaseSync, instanceId: string, through: number) {
  const actual = objects(db);
  const ddl = [ledger, ...migrations.slice(0, through).flatMap(m => m.version === 6 || m.version === 10 || m.version === 12 || m.version === 15 ? [] : [...m.statements])]
    .map(sql => through >= 10 && sql.startsWith("CREATE TRIGGER task_scope ") ? taskScopeV10 : sql)
    .map(sql => through < 12 ? sql : sql.startsWith("CREATE TRIGGER sealed_missions ") ? sealedMissionsV12
      : sql.startsWith("CREATE TRIGGER sealed_tasks ") ? sealedTasksV12 : sql);
  if (actual.size !== ddl.length) throw new Error("Unsupported schema or DDL drift");
  for (const sql of ddl) {
    const name = /^CREATE (?:UNIQUE )?(?:TABLE|INDEX|TRIGGER) (\w+)\b/.exec(sql)?.[1];
    const expected = through >= 15 ? expectedV15Object(through >= 6 ? expectedV6Object(sql) : sql)
      : through >= 6 ? expectedV6Object(sql) : sql;
    if (!name || actual.get(name) !== expected) throw new Error("DDL drift: " + name);
  }
  const row = db.prepare("SELECT * FROM installation WHERE singleton=1").get();
  if (row?.product !== product.productId || row.instance !== instanceId || row.created_schema !== 1)
    throw new Error("Foreign database");
  if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Broken foreign keys");
}

export const CURRENT_SCHEMA_VERSION = 16;

/** Trial startup: no bootstrap, DDL, journal mode switch or recovery writes. */
export function verifyCurrentSchema(db: DatabaseSync, expectedInstanceId?: string): string {
  try {
    const instance = db.prepare("SELECT instance FROM installation WHERE singleton=1").get()?.instance;
    if (typeof instance !== "string" || !instance || (expectedInstanceId !== undefined && instance !== expectedInstanceId))
      throw new Error("Foreign database");
    const done = db.prepare("SELECT version,checksum FROM schema_migrations ORDER BY version").all();
    if (done.length !== CURRENT_SCHEMA_VERSION || done.length !== migrations.length || migrations.some((m, i) =>
      done[i]?.version !== m.version || done[i]?.checksum !== checksum(m.statements.join(";\n")))) throw new Error("Migration drift");
    verify(db, instance, CURRENT_SCHEMA_VERSION);
    if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok") throw new Error("Broken database");
    return instance;
  } catch {
    throw new CompanyError("conflict", "schema_mismatch");
  }
}

/** Validate the installed version *before* applying the next one. Never rewrite a published digest. */
export function migrate(db: DatabaseSync, instanceId: string) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const before = objects(db);
    if (!before.size) db.exec(ledger);
    else if (before.get("schema_migrations") !== ledger) throw new Error("Unrecognized database");
    const done = db.prepare("SELECT version,checksum FROM schema_migrations ORDER BY version").all();
    if (done.length > migrations.length || (before.size && !done.length)) throw new Error("Unsupported schema");
    if (done.length) verify(db, instanceId, done.length);
    for (const [index, migration] of migrations.entries()) {
      const recorded = done[index];
      const sql = migration.statements.join(";\n");
      const hash = checksum(sql);
      if (recorded) {
        if (recorded.version !== migration.version || recorded.checksum !== hash) throw new Error("Migration drift");
        continue;
      }
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations VALUES(?,?,?)").run(migration.version, hash, utcNow());
      if (migration.version === 4) db.exec("INSERT INTO tool_policies VALUES(1,1,0,0,1,1,1)");
      if (migration.version === 7) db.exec("INSERT INTO full_access_state VALUES(1,0,1,NULL,NULL)");
      if (migration.version === 14)
        db.prepare("INSERT INTO proactive_policy VALUES(1,1,1380,480,3,12,30,1,?)").run(utcNow());
      if (migration.version === 1)
        db.prepare("INSERT INTO installation VALUES(1,?,?,?)").run(product.productId, instanceId, migration.version);
    }
    if (done.length !== migrations.length) verify(db, instanceId, migrations.length);
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

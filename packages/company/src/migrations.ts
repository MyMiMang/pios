import { v9Statements } from "./schema-v9.ts";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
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
] as const;
function checksum(sql: string) { return createHash("sha256").update(sql).digest("hex"); }

function objects(db: DatabaseSync) {
  return new Map(db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all()
    .map(row => [row.name, row.sql] as const));
}

function verify(db: DatabaseSync, instanceId: string, through: number) {
  const actual = objects(db);
  const ddl = [ledger, ...migrations.slice(0, through).flatMap(m => m.version === 6 ? [] : [...m.statements])];
  if (actual.size !== ddl.length) throw new Error("Unsupported schema or DDL drift");
  for (const sql of ddl) {
    const name = /^CREATE (?:UNIQUE )?(?:TABLE|INDEX|TRIGGER) (\w+)\b/.exec(sql)?.[1];
    if (!name || actual.get(name) !== (through >= 6 ? expectedV6Object(sql) : sql))
      throw new Error("DDL drift: " + name);
  }
  const row = db.prepare("SELECT * FROM installation WHERE singleton=1").get();
  if (row?.product !== product.productId || row.instance !== instanceId || row.created_schema !== 1)
    throw new Error("Foreign database");
  if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Broken foreign keys");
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

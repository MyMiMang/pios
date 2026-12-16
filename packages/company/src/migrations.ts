import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";

export function utcNow(): number { return Date.now(); }
const ledger = "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT";
const installation = "CREATE TABLE installation (singleton INTEGER PRIMARY KEY CHECK(singleton=1), product TEXT NOT NULL, instance TEXT NOT NULL, created_schema INTEGER NOT NULL REFERENCES schema_migrations(version)) STRICT";
const migrations = [{ version: 1, sql: installation }] as const;
function checksum(sql: string) { return createHash("sha256").update(sql).digest("hex"); }

function tables(db: DatabaseSync) {
  return new Map(db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all()
    .map(row => [row.name, row.sql] as const));
}
function verifyInstallation(db: DatabaseSync, instanceId: string) {
  const schema = tables(db);
  if (schema.size !== 2 || schema.get("schema_migrations") !== ledger || schema.get("installation") !== installation)
    throw new Error("Unsupported schema or DDL drift");
  const row = db.prepare("SELECT * FROM installation WHERE singleton=1").get();
  if (row?.product !== product.productId || row.instance !== instanceId || row.created_schema !== 1)
    throw new Error("Foreign database");
  if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Broken foreign keys");
}

/** One transaction; schema changes and their checksums either both persist or neither does. */
export function migrate(db: DatabaseSync, instanceId: string) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const before = tables(db);
    if (!before.size) db.exec(ledger);
    else if (before.get("schema_migrations") !== ledger) throw new Error("Unrecognized database");
    const done = db.prepare("SELECT version,checksum FROM schema_migrations ORDER BY version").all();
    if (done.length > migrations.length || (before.size && !done.length)) throw new Error("Unsupported schema");
    for (const [index, migration] of migrations.entries()) {
      const recorded = done[index];
      const hash = checksum(migration.sql);
      if (recorded) {
        if (recorded.version !== migration.version || recorded.checksum !== hash) throw new Error("Migration drift");
        continue;
      }
      db.exec(migration.sql);
      db.prepare("INSERT INTO schema_migrations VALUES(?,?,?)").run(migration.version, hash, utcNow());
      if (migration.version === 1)
        db.prepare("INSERT INTO installation VALUES(1,?,?,?)").run(product.productId, instanceId, migration.version);
    }
    verifyInstallation(db, instanceId);
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

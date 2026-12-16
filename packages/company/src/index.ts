import { DatabaseSync } from "node:sqlite";
import { acquireWriter, companyFile, type Fixture } from "../../platform/src/index.ts";
import { migrate } from "./migrations.ts";

export { utcNow } from "./migrations.ts";

/** The database lifetime is nested inside the writer's. Never expose a separate release handle. */
export function openCompany(fixture?: Fixture) {
  const writer = acquireWriter(fixture);
  let opened: DatabaseSync | undefined;
  try {
    const db = opened = new DatabaseSync(companyFile(writer), {
      allowExtension: false, enableForeignKeyConstraints: true, timeout: 2_000,
    });
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY");
    if (db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1) throw new Error("Foreign keys required");
    migrate(db, writer.info.instanceId);
    if (db.prepare("PRAGMA journal_mode=WAL").get()?.journal_mode !== "wal") throw new Error("WAL required");
    db.exec("PRAGMA synchronous=FULL");
    return Object.freeze({
      db, instanceId: writer.info.instanceId, bootId: writer.info.bootNonce,
      close() {
        if (db.isOpen) db.close();
        writer.close();
      },
    });
  } catch (error) {
    if (opened?.isOpen) opened.close();
    writer.close();
    throw error;
  }
}

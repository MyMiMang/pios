import { join } from "node:path";
import { PRODUCT_MANIFEST } from "../../contracts/src/index.ts";
import { CompanyError } from "./ledger.ts";
import { DatabaseSync } from "node:sqlite";
import { acquireWriter, artifactStorage, companyFile, entry, type Fixture, type Writer } from "../../platform/src/index.ts";
import { recoverInterrupted } from "./control.ts";
import { migrate, utcNow, verifyCurrentSchema } from "./migrations.ts";
import { services } from "./services.ts";

export { hasQaRequirement, recordQaVerificationForRun, recordQaVerification, verifyQaGate, type QaVerificationInput, type QaGateOptions } from "./qa-gate.ts";
export { classifyToolEffectTier, formatTierCUnknownEffectHint, type ToolEffectTier } from "./effect-tier.ts";
export { MAX_HANDOFFS_PER_REV, type Disposition } from "./outputs.ts";
export type { MissionOriginReadCursors, MissionOriginReadInput, MissionOriginSegment } from "./origin-read.ts";
export { nextProactiveOccurrence, PROACTIVE_CLAIM_MS } from "./proactive.ts";
export { CompanyError } from "./ledger.ts";
export { readReleaseRecoveryPlanReadOnly } from "./release-continuity.ts";
export { utcNow, CURRENT_SCHEMA_VERSION } from "./migrations.ts";
export type { AskToolOptions } from "./tools.ts";

export type CompanyStore = Readonly<ReturnType<typeof services> & {
  instanceId: string; bootId: string; close(): void;
}>;
export type CompanyFixtureStore = CompanyStore & Readonly<{ db: DatabaseSync }>;
type FixtureOptions = Readonly<{ clock?: () => number }>;

/** Only an explicitly isolated fixture has a raw SQL handle or a controlled clock. */
export function openCompany(fixture: Fixture, options?: FixtureOptions): CompanyFixtureStore;
export function openCompany(fixture?: Fixture): CompanyStore;
export function openCompany(fixture?: Fixture, options?: FixtureOptions): CompanyStore {
  return openCompanyWithWriter(acquireWriter(fixture), fixture, options);
}

type ValidationHandle = Readonly<{ instanceId: string; bootId: string; close(): void; detach(): void }>;
type ValidationOptions = Readonly<{ allowMigration: false }>;

/** Composition root owns the exclusive writer; only a successful trial can hand it off. */
export function openCompanyWithWriter(writer: Writer, options: ValidationOptions): ValidationHandle;
export function openCompanyWithWriter(writer: Writer, fixture?: Fixture | { allowMigration: true }, options?: FixtureOptions): CompanyStore;
export function openCompanyWithWriter(writer: Writer, fixture?: Fixture | { allowMigration: boolean }, options?: FixtureOptions): CompanyStore | ValidationHandle {
  let opened: DatabaseSync | undefined;
  try {
    if (fixture && "allowMigration" in fixture && fixture.allowMigration) fixture = undefined;
    if (fixture && "allowMigration" in fixture) {
      if (!entry(join(writer.root, PRODUCT_MANIFEST.dbFileName))?.isFile()) throw new CompanyError("conflict", "schema_mismatch");
      const db = opened = new DatabaseSync(companyFile(writer), { readOnly: true, allowExtension: false, timeout: 2_000 });
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
      const instanceId = verifyCurrentSchema(db, writer.info.instanceId);
      db.exec("COMMIT");
      return Object.freeze({ instanceId, bootId: writer.info.bootNonce,
        detach() { if (db.isOpen) db.close(); },
        close() { if (db.isOpen) { db.close(); writer.close(); } },
      });
    }
    const db = opened = new DatabaseSync(companyFile(writer), {
      allowExtension: false, enableForeignKeyConstraints: true, timeout: 2_000,
    });
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA temp_store=MEMORY");
    if (db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1) throw new Error("Foreign keys required");
    migrate(db, writer.info.instanceId);
    if (db.prepare("PRAGMA journal_mode=WAL").get()?.journal_mode !== "wal") throw new Error("WAL required");
    db.exec("PRAGMA synchronous=FULL");
    const ledger = { db, clock: fixture ? options?.clock ?? utcNow : utcNow, storage: artifactStorage(writer) };
    recoverInterrupted(ledger);
    const store = {
      ...services(ledger), instanceId: writer.info.instanceId, bootId: writer.info.bootNonce,
      close() {
        if (db.isOpen) db.close();
        writer.close();
      },
    };
    return Object.freeze(fixture ? { ...store, db } : store);
  } catch (error) {
    if (opened?.isOpen) opened.close();
    writer.close();
    if (fixture && "allowMigration" in fixture) throw new CompanyError("conflict", "schema_mismatch");
    throw error;
  }
}

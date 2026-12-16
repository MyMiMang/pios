import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Stats } from "node:fs";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { checkOwner } from "./ownership.ts";
import { prepareDatabaseFile, prepareRoot, type Fixture } from "./root.ts";
import { entry, verifyChain } from "./hard-guard/index.ts";

export type WriterInfo = Readonly<{
  instanceId: string; bootNonce: string; pid: number; startedAt: number;
}>;
export type Writer = Readonly<{ info: WriterInfo; root: string; close(): void }>;
type Lock = { dir: Stats; file: string; inode: Stats; handle: DatabaseSync; fixtureBase?: string };
const active = new WeakMap<Writer, Lock>();

export function assertWriter(writer: Writer) {
  const lock = active.get(writer);
  if (!lock || !lock.handle.isOpen) throw new Error("Inactive writer");
  verifyChain(lock.file);
  for (const [path, orig] of [[writer.root, lock.dir], [lock.file, lock.inode]] as const) {
    const current = entry(path);
    if (!current || current.dev !== orig.dev || current.ino !== orig.ino) throw new Error("Writer path replaced");
    checkOwner(path, current, true);
  }
}

/** Only the factory that acquired this live writer can establish a fixture boundary. */
export function writerFixtureBase(writer: Writer) {
  assertWriter(writer);
  return active.get(writer)?.fixtureBase;
}

/** A separate SQLite file holds the OS byte-range lock for this handle's lifetime.
 * The recorded PID is diagnostic; neither PID probing nor unlinking participates in ownership. */
export function acquireWriter(fixture?: Fixture): Writer {
  const { root, instanceId, st } = prepareRoot(fixture);
  const file = prepareDatabaseFile(root, product.lockFile);
  const inode = entry(file);
  if (!inode) throw new Error("Missing writer file");
  const handle = new DatabaseSync(file, { timeout: 0, allowExtension: false });
  try {
    handle.exec("PRAGMA trusted_schema=OFF; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE");
    handle.exec("CREATE TABLE IF NOT EXISTS holder (id INTEGER PRIMARY KEY CHECK(id=1), instance TEXT NOT NULL, metadata TEXT NOT NULL) STRICT");
    const previous = handle.prepare("SELECT instance FROM holder WHERE id=1").get();
    if (previous && previous.instance !== instanceId) throw new Error("Lock instance mismatch");
    const info = Object.freeze({ instanceId, bootNonce: randomBytes(32).toString("hex"), pid: process.pid, startedAt: Date.now() });
    handle.prepare("INSERT OR REPLACE INTO holder VALUES(1,?,?)").run(instanceId, JSON.stringify(info));
    handle.exec("COMMIT");
    const writer: Writer = Object.freeze({ info, root, close() {
      if (active.has(writer)) { handle.close(); active.delete(writer); }
    } });
    active.set(writer, { dir: st, file, inode, handle, ...(fixture ? { fixtureBase: fixture.testBase } : {}) });
    return writer;
  } catch (cause) {
    handle.close();
    throw new Error("Writer unavailable: busy or invalid lock", { cause });
  }
}

export function companyFile(writer: Writer) {
  assertWriter(writer);
  return prepareDatabaseFile(writer.root, product.dbFileName);
}

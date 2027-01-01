import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync, type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import { isHex32, PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { verifyChain } from "./hard-guard/index.ts";
import { checkOwner } from "./ownership.ts";
import { resolveDataRoot, type Fixture } from "./root.ts";

function directory(path: string, privateMode = true) {
  verifyChain(path);
  const st = lstatSync(path);
  if (!st.isDirectory()) throw Error("Expected directory");
  checkOwner(path, st, privateMode);
  return st;
}

function privateFile(path: string) {
  verifyChain(path);
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st) {
    if (!st.isFile() || st.nlink !== 1) throw Error("Invalid private file");
    checkOwner(path, st, true);
  }
  return st;
}

function same(actual: Stats | undefined, expected: Stats) {
  if (!actual || actual.dev !== expected.dev || actual.ino !== expected.ino) throw Error("Private path replaced");
}

/** Missing is distinct from corrupt or unsafe. Callers validate the JSON shape. */
export function readPrivateJson<T>(path: string, maxBytes = 1024 * 1024): T | null {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw Error("Invalid JSON size limit");
  const st = privateFile(path);
  if (!st) return null;
  if (st.size > maxBytes) throw Error("Private JSON too large");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = fstatSync(fd);
    same(current, st);
    if (!current.isFile() || current.nlink !== 1 || current.size !== st.size) throw Error("Private file changed");
    const bytes = Buffer.alloc(st.size);
    for (let offset = 0; offset < bytes.length;) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) throw Error("Truncated private JSON");
      offset += n;
    }
    const after = fstatSync(fd);
    if (after.size !== st.size || after.ctimeMs !== st.ctimeMs) throw Error("Private JSON changed");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } finally { closeSync(fd); }
}

export function writePrivateJsonAtomic(path: string, value: unknown): void {
  const json = JSON.stringify(value);
  if (json === undefined) throw Error("Expected JSON value");
  const parent = dirname(path);
  const base = directory(parent);
  privateFile(path);
  const temp = join(parent, `.${randomUUID()}.tmp`);
  verifyChain(temp);
  const fd = openSync(temp, "wx", 0o600);
  let stamp: Stats | undefined;
  let renamed = false;
  try {
    try {
      stamp = fstatSync(fd);
      writeFileSync(fd, json);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    same(directory(parent), base);
    same(privateFile(temp), stamp);
    privateFile(path);
    renameSync(temp, path);
    renamed = true;
    // Node cannot open directory handles for fsync on Windows.
    if (process.platform !== "win32") {
      const dir = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { same(fstatSync(dir), base); fsyncSync(dir); } finally { closeSync(dir); }
    }
  } finally {
    if (!renamed && stamp) {
      same(directory(parent), base);
      same(privateFile(temp), stamp);
      unlinkSync(temp);
    }
  }
}

/** Never prepare or adopt a root, acquire a writer, open SQLite or create side files. */
export function readRootIdentityReadOnly(fixture?: Fixture): Readonly<{ root: string; instanceId: string; dbFile: string }> {
  const root = resolveDataRoot(fixture);
  if (fixture) directory(fixture.testBase);
  const base = directory(root);
  directory(dirname(root), false);
  const marker = readPrivateJson<unknown>(join(root, "instance.json"), 512);
  if (!marker || typeof marker !== "object" || !("productId" in marker) || marker.productId !== product.productId ||
      !("instanceId" in marker) || !isHex32(marker.instanceId)) throw Error("Instance mismatch");
  const dbFile = join(root, product.dbFileName);
  if (!privateFile(dbFile)) throw Error("Missing company database");
  for (const suffix of ["-wal", "-shm", "-journal"]) privateFile(dbFile + suffix);
  same(directory(root), base);
  return Object.freeze({ root, instanceId: marker.instanceId, dbFile });
}

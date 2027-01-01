import { createHash, type Hash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync, type Stats } from "node:fs";
import { join } from "node:path";
import { verifyChain } from "./hard-guard/index.ts";

const MAX_DEPTH = 64;
const MAX_ENTRIES = 100_000;

type FileEntry = { relPath: string; bytes: Uint8Array };
type DiskEntry = { relPath: string; path: string; stamp: Stats };

function length(hash: Hash, n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw Error("Invalid bundle length");
  const frame = Buffer.allocUnsafe(8);
  frame.writeBigUInt64BE(BigInt(n));
  hash.update(frame);
}

function digest<T extends { relPath: string }>(entries: readonly T[], append: (hash: Hash, file: T) => void) {
  if (entries.length > MAX_ENTRIES) throw Error("Too many bundle entries");
  const ordered = entries.map(file => {
    const path = file.relPath;
    const parts = path.split("/");
    if (parts.length > MAX_DEPTH || parts.some(part => !part || part === "." || part === "..") ||
        /[\\\0]/.test(path) || /^[A-Za-z]:/.test(path)) throw Error("Invalid bundle path");
    const key = Buffer.from(path, "utf8");
    if (key.toString("utf8") !== path) throw Error("Invalid UTF-8 bundle path");
    return { key, file };
  }).sort((a, b) => Buffer.compare(a.key, b.key));
  const hash = createHash("sha256");
  let previous: Buffer | undefined;
  for (const { key, file } of ordered) {
    if (previous?.equals(key)) throw Error("Duplicate bundle path");
    previous = key;
    length(hash, key.length);
    hash.update(key);
    append(hash, file);
  }
  return hash.digest("hex");
}

export function computeBundleDigestFromEntries(entries: readonly FileEntry[]): string {
  return digest(entries, (hash, { bytes }) => {
    length(hash, bytes.byteLength);
    hash.update(bytes);
  });
}

function unchanged(actual: Stats, expected: Stats) {
  if (!actual.isFile() || actual.nlink !== 1 || actual.dev !== expected.dev || actual.ino !== expected.ino ||
      actual.size !== expected.size || actual.ctimeMs !== expected.ctimeMs || actual.mtimeMs !== expected.mtimeMs)
    throw Error("Bundle file changed");
}

export function computeBundleDigest(bundleDir: string): string {
  const files: DiskEntry[] = [];
  let count = 0;
  function collect(dir: string, prefix: string, depth: number) {
    verifyChain(dir);
    if (!lstatSync(dir).isDirectory()) throw Error("Expected bundle directory");
    const handle = opendirSync(dir);
    try {
      for (let item; (item = handle.readSync());) {
        if (++count > MAX_ENTRIES || depth > MAX_DEPTH) throw Error("Bundle traversal limit exceeded");
        const path = join(dir, item.name);
        const relPath = prefix + item.name;
        const stamp = lstatSync(path);
        if (stamp.isDirectory()) collect(path, relPath + "/", depth + 1);
        else if (stamp.isFile() && stamp.nlink === 1) files.push({ relPath, path, stamp });
        else throw Error("Unsafe bundle entry");
      }
    } finally { handle.closeSync(); }
  }
  collect(bundleDir, "", 1);
  const chunk = Buffer.allocUnsafe(128 * 1024);
  return digest(files, (hash, { path, stamp }) => {
    verifyChain(path);
    unchanged(lstatSync(path), stamp);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      unchanged(fstatSync(fd), stamp);
      length(hash, stamp.size);
      for (let remaining = stamp.size; remaining > 0;) {
        const n = readSync(fd, chunk, 0, Math.min(chunk.length, remaining), null);
        if (!n) throw Error("Truncated bundle file");
        hash.update(chunk.subarray(0, n));
        remaining -= n;
      }
      unchanged(fstatSync(fd), stamp);
    } finally { closeSync(fd); }
  });
}

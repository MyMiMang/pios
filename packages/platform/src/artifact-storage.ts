import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, unlinkSync, writeFileSync, type Stats,
} from "node:fs";
import { join } from "node:path";
import { entry, verifyChain } from "./hard-guard/index.ts";
import { checkOwner } from "./ownership.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, type Writer } from "./writer.ts";

function key(id: string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw new Error("Invalid artifact id");
  return "artifacts/" + id + ".blob";
}
function sameFile(path: string, expected: Stats) {
  verifyChain(path);
  const actual = entry(path);
  if (!actual?.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Error("Artifact replaced");
  checkOwner(path, actual, true);
}

/** Private binary store. User titles and client paths never participate in path construction. */
export function artifactStorage(writer: Writer) {
  const directory = join(writer.root, "artifacts");
  function put(id: string, bytes: Uint8Array) {
    assertWriter(writer);
    const relative = key(id);
    privateDirectory(directory);
    const path = join(writer.root, relative);
    const fd = openSync(path, "wx", 0o600);
    const inode = fstatSync(fd);
    const rollback = () => {
      assertWriter(writer);
      sameFile(path, inode);
      unlinkSync(path);
    };
    try {
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
        sameFile(path, inode);
      } finally { closeSync(fd); }
      if (process.platform !== "win32") {
        const dir = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        try { fsyncSync(dir); } finally { closeSync(dir); }
      }
      return { relative, rollback };
    } catch (error) {
      rollback();
      throw error;
    }
  }
  function read(id: string, relative: string, expectedSize: number, hash: string): Uint8Array {
    assertWriter(writer);
    if (relative !== key(id)) throw new Error("Mismatched artifact storage key");
    const path = join(writer.root, relative);
    verifyChain(path);
    const dir = entry(directory);
    if (!dir?.isDirectory()) throw new Error("Missing artifact directory");
    checkOwner(directory, dir, true);
    const before = entry(path);
    if (!before?.isFile() || before.size !== expectedSize) throw new Error("Missing or truncated artifact");
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const actual = fstatSync(fd);
      if (actual.dev !== before.dev || actual.ino !== before.ino) throw new Error("Artifact changed");
      sameFile(path, actual);
      const bytes = readFileSync(fd);
      if (bytes.length !== expectedSize || createHash("sha256").update(bytes).digest("hex") !== hash)
        throw new Error("Artifact failed verification");
      return bytes;
    } finally { closeSync(fd); }
  }
  return Object.freeze({ put, read });
}
export type ArtifactStorage = ReturnType<typeof artifactStorage>;

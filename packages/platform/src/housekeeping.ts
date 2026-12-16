import { closeSync, fstatSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { checkOwner } from "./ownership.ts";
import { privateDirectory } from "./root.ts";
import { entry, verifyChain } from "./hard-guard/index.ts";
import { assertWriter, type Writer } from "./writer.ts";

/** Only files created by this capability. No directory walks, wildcards or registration by path. */
export function createHousekeeping(writer: Writer) {
  assertWriter(writer);
  const files = new Map<string, number>();
  let disposed = false;
  function create(kind: "tmp" | "logs", content: string | Uint8Array) {
    assertWriter(writer);
    if (disposed || (kind !== "tmp" && kind !== "logs")) throw new Error("Invalid cleanup scope");
    const base = join(writer.root, kind);
    privateDirectory(base);
    const dir = join(base, writer.info.instanceId);
    privateDirectory(dir);
    const path = join(dir, randomBytes(16).toString("hex") + (kind === "tmp" ? ".tmp" : ".log"));
    const fd = openSync(path, "wx", 0o600);
    try { writeFileSync(fd, content); } catch (error) { closeSync(fd); throw error; }
    files.set(path, fd);
    return path;
  }
  function remove(path: string) {
    assertWriter(writer);
    const fd = files.get(path);
    if (fd === undefined) throw new Error("Not registered to this instance");
    verifyChain(path);
    const st = entry(path);
    const held = fstatSync(fd);
    if (!st?.isFile() || held.dev !== st.dev || held.ino !== st.ino) throw new Error("Entry replaced");
    checkOwner(path, st, true);
    unlinkSync(path);
    files.delete(path);
    closeSync(fd);
  }
  function dispose() {
    disposed = true;
    for (const fd of files.values()) closeSync(fd);
    files.clear();
  }
  return Object.freeze({ create, remove, dispose });
}

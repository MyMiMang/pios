import { execFile } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, rmdirSync,
  writeSync, type Stats } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { assetPath } from "./managed-archive.ts";

const exec = promisify(execFile);
const tool = "/usr/bin/hdiutil";
const options = { shell: false, timeout: 120_000, env: { PATH: "/usr/bin:/bin", LANG: "C" } } as const;
const maxBytes = 768 * 1024 * 1024;
const maxEntries = 8192;

function safe(value: unknown): asserts value { if (!value) throw Error("unsafe_archive"); }
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

function copyTree(mount: string, extractRoot: string, payload: string, signal: AbortSignal) {
  const mountStat = lstatSync(mount);
  safe(mountStat.isDirectory());
  let source = mount;
  for (const part of assetPath(extractRoot).split("/")) {
    source = join(source, part);
    const st = lstatSync(source);
    safe(st.isDirectory() && st.dev === mountStat.dev); // No links, including intermediate components.
  }
  let entries = 1, bytes = 0; // Count the enclosing payload root too.
  const buffer = Buffer.allocUnsafe(128 * 1024);
  function copy(from: string, to: string, rel: string, depth: number) {
    signal.throwIfAborted();
    safe(++entries <= maxEntries && depth <= 64);
    const st = lstatSync(from);
    if (st.isSymbolicLink()) return;
    assetPath(rel, true);
    safe(st.dev === mountStat.dev);
    if (st.isDirectory()) {
      mkdirSync(to, { mode: 0o700 });
      for (const name of readdirSync(from)) copy(join(from, name), join(to, name), `${rel}/${name}`, depth + 1);
      return;
    }
    safe(st.isFile() && (bytes += st.size) <= maxBytes);
    const fd = openSync(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const current = fstatSync(fd);
      safe(current.isFile() && same(st, current) && st.size === current.size && st.mode === current.mode);
      const out = openSync(to, "wx", st.mode & 0o100 ? 0o700 : 0o600);
      try {
        for (let pos = 0; pos < st.size;) {
          signal.throwIfAborted();
          const n = readSync(fd, buffer, 0, Math.min(buffer.length, st.size - pos), pos);
          safe(n > 0);
          for (let offset = 0; offset < n;) {
            const written = writeSync(out, buffer, offset, n - offset);
            safe(written > 0);
            offset += written;
          }
          pos += n;
        }
        safe(fstatSync(fd).mtimeMs === st.mtimeMs);
      } finally { closeSync(out); }
    } finally { closeSync(fd); }
  }
  mkdirSync(payload, { mode: 0o700 });
  copy(source, join(payload, "python"), "python", 1);
}

/** Fixture driver populates a synthetic mount; traversal, copy and entry checks remain real. */
export type DmgFixture = (mount: string) => void | Promise<void>;

export async function extractMiniSkydiveDmg(source: string, mount: string, extractRoot: string, payload: string,
  signal: AbortSignal, fixture?: DmgFixture) {
  signal.throwIfAborted();
  safe(fixture || process.platform === "darwin");
  mkdirSync(mount, { mode: 0o700 });
  const before = lstatSync(mount);
  if (fixture) {
    await fixture(mount);
    safe(same(before, lstatSync(mount)));
    copyTree(mount, extractRoot, payload, signal);
    return;
  }
  let attached = false;
  try {
    // Do not interrupt attach/detach with the caller signal. Observe cancellation before copying instead.
    await exec(tool, ["attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount, source], options);
    attached = true;
    safe(!same(before, lstatSync(mount)));
    copyTree(mount, extractRoot, payload, signal);
  } finally {
    if (attached || !same(before, lstatSync(mount))) await exec(tool, ["detach", "-force", mount], options);
    safe(same(before, lstatSync(mount)));
    rmdirSync(mount);
  }
}

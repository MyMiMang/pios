import {
  closeSync, constants as flags, fstatSync, fsyncSync, mkdirSync, openSync, readSync,
  opendirSync, renameSync, rmSync, unlinkSync, writeFileSync, type Stats,
} from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { assertCleanSyntax, assertNamesAllowed, below, entry, guardPath, verifyChain } from "./hard-guard/index.ts";
import { checkOwner } from "./ownership.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";

const random = () => randomBytes(16).toString("hex");
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const same = (a: Stats, b: Stats | undefined) => b?.dev === a.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;
const ceiling = 8 * 1024 * 1024;
type Resolve = () => string;
function directory(path: string, create = false) {
  verifyChain(path);
  const meta = create ? privateDirectory(path) : entry(path);
  if (!meta?.isDirectory()) throw Error("Not an owned directory");
  checkOwner(path, meta, true);
  return () => {
    verifyChain(path);
    const current = entry(path);
    if (!current?.isDirectory() || !same(meta, current)) throw Error("Replaced directory");
    checkOwner(path, current, true);
    return path;
  };
}

/** Bound iteration before sorting; an overfull or hostile directory cannot grow host memory unboundedly. */
function scan(path: string, maximum = 4096) {
  verifyChain(path);
  const dir = opendirSync(path);
  const names: string[] = [];
  try {
    for (;;) {
      const row = dir.readSync();
      if (!row) return names.sort();
      if (names.length === maximum) throw Error("Directory limit");
      names.push(row.name);
    }
  } finally { dir.closeSync(); }
}

function readBytes(location: Resolve, limit: number, privateMode: boolean) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > ceiling) throw Error("Read limit");
  const path = location();
  verifyChain(path);
  const meta = entry(path);
  if (!meta?.isFile()) throw Error("Not a file");
  checkOwner(path, meta, privateMode);
  const fd = openSync(path, flags.O_RDONLY | (flags.O_NOFOLLOW ?? 0) | (flags.O_NONBLOCK ?? 0));
  try {
    const st = fstatSync(fd);
    if (!same(meta, st) || !st.isFile() || st.nlink !== 1) throw Error("Replaced file");
    const bytes = Buffer.alloc(Math.min(st.size, limit));
    let n = 0;
    while (n < bytes.length) {
      const got = readSync(fd, bytes, n, bytes.length - n, null);
      if (!got) throw Error("Short read");
      n += got;
    }
    const current = fstatSync(fd);
    if (!same(st, entry(location())) || current.nlink !== 1 || current.size !== st.size || current.ctimeMs !== st.ctimeMs)
      throw Error("Changed while reading");
    return { bytes, size: st.size, truncated: n < st.size, identity: [st.dev, st.ino, st.ctimeMs].join(":") };
  } finally { closeSync(fd); }
}

function createExclusive(path: string, bytes: Uint8Array) {
  verifyChain(path);
  if (entry(path)) throw Error("Destination exists");
  const fd = openSync(path, "wx", 0o600);
  const st = fstatSync(fd);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    if (!same(st, entry(path)) || fstatSync(fd).nlink !== 1) throw Error("Replaced output");
  } catch (error) {
    if (same(st, entry(path))) unlinkSync(path);
    throw error;
  } finally { closeSync(fd); }
  return st;
}
function replace(location: Resolve, bytes: Uint8Array, check: () => void) {
  const path = location(), tmp = join(dirname(path), "." + random() + ".partial");
  const st = createExclusive(tmp, bytes);
  try {
    check();
    if (!same(st, entry(tmp)) || path !== location()) throw Error("Changed destination");
    renameSync(tmp, path);
  } finally { if (same(st, entry(tmp))) unlinkSync(tmp); }
}

/** A host-selected file is an exact capability, never a directory search or a model-supplied path. */
export type SelectedFile = Readonly<{
  directory: string; name: string; mode: "import" | "export";
}>;

export function toolFiles(writer: Writer) {
  const root = () => { assertWriter(writer); return writer.root; };
  function records(category: "skills" | "extensions") {
    const dir = join(root(), category);
    verifyChain(dir);
    if (!entry(dir)) return [];
    const names = scan(directory(dir)());
    if (names.length > 4096 || names.some(k => !/^[a-z][a-z0-9-]{0,47}\.json$/.test(k))) throw Error("Invalid registry");
    return names.map(k => k.slice(0, -5)).sort();
  }
  function registry(category: "skills" | "extensions", key: string) {
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(key)) throw Error("Invalid key");
    const folder = directory(join(root(), category), true);
    function path() { root(); return join(folder(), key + ".json"); }
    function load(): unknown {
      if (!entry(path())) return null;
      const { bytes, truncated } = readBytes(path, 2_097_152, true);
      if (truncated) throw Error("Oversized registry");
      return JSON.parse(bytes.toString());
    }
    return {
      load,
      save(value: unknown, immutable = false) {
        const bytes = Buffer.from(JSON.stringify(value));
        if (bytes.length > 2_097_152) throw Error("Oversized registry");
        const file = path();
        if (immutable || !entry(file)) createExclusive(file, bytes);
        else {
          const original = readBytes(path, 2_097_152, true);
          replace(path, bytes, () => {
            if (readBytes(path, 2_097_152, true).identity !== original.identity) throw Error("Registry changed");
          });
        }
      },
    };
  }

  function bind(session: string, cwd: string) {
    const hash = createHash("sha256").update(JSON.stringify([product.productId, writer.info.instanceId, session])).digest("hex");
    const home = join(root(), "attempts", hash);
    if (cwd !== join(home, "work")) throw Error("Foreign attempt");
    const anchor = directory(home), work = directory(cwd), temp = directory(join(home, "tmp"));
    const check = () => { root(); anchor(); work(); temp(); };
    function local(name: string) {
      if (isAbsolute(name) || !name || name.length > 1024 || /[:\\]|\/\/|\/$/.test(name)) throw Error("Relative path required");
      assertCleanSyntax(name, true);
      assertNamesAllowed(name);
      const path = resolve(cwd, name);
      if (!below(cwd, path)) throw Error("Outside attempt");
      check();
      verifyChain(path);
      return path;
    }
    function file(location: Resolve, external: boolean) {
      const read = (limit: number) => readBytes(location, limit, false);
      function stamp() {
        const path = location(), st = entry(path);
        if (!st) return null;
        if (!st.isFile() || st.size > ceiling) throw Error("Invalid original");
        checkOwner(path, st, false);
        // External content is never read to prepare the card. Bind the selected file identity instead.
        const identity = digest(Buffer.from([st.dev, st.ino, st.ctimeMs, st.size].join(":")));
        return { identity, hash: external ? identity : digest(read(ceiling).bytes) };
      }
      function plan(bytes: Uint8Array) {
        if (bytes.length > 1_048_576) throw Error("Oversized write");
        const path = location(), was = stamp(), parent = dirname(path);
        const dir = entry(parent);
        if (!dir?.isDirectory()) throw Error("Missing parent");
        const validate = () => {
          const current = stamp();
          if (!same(dir, entry(parent)) || was?.identity !== current?.identity || was?.hash !== current?.hash)
            throw Error("Stale authorization");
        };
        const fingerprint = digest(bytes);
        return {
          oldHash: was?.hash ?? null, hash: fingerprint, validate,
          commit() {
            validate();
            let backup: string | null = null;
            if (!was) createExclusive(location(), bytes);
            else {
              const versions = directory(join(anchor(), "originals"), true);
              backup = random();
              const copy = read(ceiling);
              if (copy.truncated || (!external && digest(copy.bytes) !== was.hash)) throw Error("Stale original");
              createExclusive(join(versions(), backup), copy.bytes);
              replace(location, bytes, validate);
            }
            return { hash: fingerprint, size: bytes.length, backup };
          },
        };
      }
      return { read, plan, external };
    }
    function selected(grant: SelectedFile) {
      const testBase = writerFixtureBase(writer);
      if (Object.keys(grant).some(k => !["directory", "name", "mode"].includes(k))) throw Error("Unknown selection field");
      if (!grant.name || basename(grant.name) !== grant.name || grant.name.includes(":")) throw Error("Invalid selection");
      const resolveGrant = () => {
        check();
        return guardPath(grant.name, { workspace: grant.directory, protectedRoots: [writer.root],
          ...(testBase ? { testBase } : {}) });
      };
      const first = resolveGrant(), original = entry(first);
      if ((!original && grant.mode === "import") || (original && !original.isFile())) throw Error("Invalid user file");
      const parent = entry(grant.directory)!;
      checkOwner(grant.directory, parent, false);
      const selected = file(() => {
        const path = resolveGrant();
        if (path !== first || !same(parent, entry(grant.directory))) throw Error("Selection replaced");
        return path;
      }, true);
      return { ...selected, check() {
        const current = entry(resolveGrant());
        checkOwner(grant.directory, entry(grant.directory)!, false);
        if (!same(parent, entry(grant.directory)) || (original
          ? !same(original, current) || current?.ctimeMs !== original.ctimeMs : !!current)) throw Error("Selection changed");
      } };
    }
    function list(name?: string) {
      check();
      const path = name === undefined ? work() : local(name);
      if (!entry(path)?.isDirectory()) throw Error("Not a directory");
      const entries: { name: string; kind: "file" | "directory"; size: number }[] = [];
      for (const child of scan(path)) {
        const key = relative(cwd, join(path, child)).split("\\").join("/");
        try {
          const st = entry(local(key));
          if (!st?.isFile() && !st?.isDirectory()) continue;
          if (entries.length >= 256) return { entries, truncated: true };
          entries.push({ name: child, kind: st.isFile() ? "file" : "directory", size: st.isFile() ? st.size : 0 });
        } catch { /* Do not enumerate protected entries, links, devices or non-canonical names. */ }
      }
      return { entries, truncated: false };
    }
    function verifyMounts() {
      check();
      let count = 0;
      function visit(path: string, depth: number) {
        if (depth > 24) throw Error("Deep mount");
        for (const item of scan(path, 4096 - count)) {
          if (++count > 4096) throw Error("Large mount");
          const dest = join(path, item);
          const key = relative(cwd, dest);
          assertCleanSyntax(key, true);
          assertNamesAllowed(key);
          const st = entry(dest);
          if (!st || (!st.isFile() && !st.isDirectory())) throw Error("Unsupported mount");
          checkOwner(dest, st, false);
          if (st.isDirectory()) visit(dest, depth + 1);
        }
      }
      visit(work(), 0);
    }
    /** Never mount the CLI's tmp itself. The child sees one new directory for this invocation only. */
    function scratch() {
      verifyMounts();
      const name = product.sandboxPrefix + random();
      const path = join(temp(), name);
      const validate = () => {
        check();
        if (entry(path)) throw Error("Duplicate sandbox");
      };
      return {
        name, work: work(), tmp: path, validate,
        create() {
          validate();
          mkdirSync(path, { mode: 0o700 });
          const owned = directory(path);
          return () => { root(); anchor(); temp(); rmSync(owned(), { recursive: true, force: false }); };
        },
      };
    }
    function originals() {
      verifyMounts();
      const items: { name: string; bytes: Buffer; hash: string }[] = [];
      let total = 0;
      function visit(path: string) {
        for (const name of scan(path)) {
          const dest = join(path, name);
          if (entry(dest)?.isDirectory()) visit(dest);
          else {
            const key = relative(cwd, dest).split("\\").join("/");
            const data = readBytes(() => local(key), ceiling, false);
            if (data.truncated || (total += data.size) > 16_777_216) throw Error("Cannot guarantee backup");
            items.push({ name: key, bytes: data.bytes, hash: digest(data.bytes) });
          }
        }
      }
      visit(work());
      return { items, hash: digest(Buffer.from(JSON.stringify(items.map(x => [x.name, x.hash])))) };
    }
    function mountDigest() { return originals().hash; }
    function snapshotMount(expected: string) {
      const { items, hash } = originals();
      if (expected !== hash) throw Error("Changed before execution");
      if (!items.length) return;
      const dest = directory(join(anchor(), "originals", random()), true);
      items.forEach((v, i) => createExclusive(join(dest(), String(i)), v.bytes));
      createExclusive(join(dest(), "index.json"), Buffer.from(JSON.stringify(items.map(x => [x.name, x.hash]))));
    }
    function browserProfile() {
      check();
      const path = join(anchor(), "browser");
      if (entry(path)) throw Error("Browser profile already exists");
      mkdirSync(path, { mode: 0o700 });
      const owned = directory(path);
      return { path: owned(), close() { root(); anchor(); rmSync(owned(), { recursive: true, force: false }); } };
    }
    return Object.freeze({ check, file: (key: string) => file(() => local(key), false), selected, list, scratch, verifyMounts, mountDigest, snapshotMount, browserProfile });
  }
  return Object.freeze({ instanceId: writer.info.instanceId, registry, records, bind });
}
export type ToolFiles = ReturnType<typeof toolFiles>;
export type AttemptPaths = ReturnType<ToolFiles["bind"]>;

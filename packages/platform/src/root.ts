import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve, win32 } from "node:path";
import { homedir } from "node:os";
import { checkOwner, hardenWindowsPrivateDirectory, verifyWindowsPath } from "./ownership.ts";
import { isHex32, PRODUCT_MANIFEST as product } from "../../contracts/src/index.ts";
import { assertCleanSyntax, assertNamesAllowed, below, entry, verifyChain } from "./hard-guard/index.ts";

type Env = Readonly<Record<string, string | undefined>>;
type Location = Readonly<{ platform?: NodeJS.Platform; home?: string; env?: Env; testBase?: string }>;
/** Never sourced from argv, process.env, the console or an IPC payload. */
export type Fixture = Readonly<{ testBase: string; env: Env }>;

export function resolveDataRoot(options: Location = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const windows = platform === "win32";
  const paths = windows ? win32 : posix;
  const absolute = (raw: string | undefined) => {
    if (!raw || !paths.isAbsolute(raw) || (windows && !/^[a-z]:[\\/]/i.test(raw)))
      throw new Error("Missing absolute data base");
    let canonical = raw;
    if (windows && platform === process.platform && /~\d+(?:\.|[\\/]|$)/.test(raw)) {
      // Only existing local 8.3 directories can be expanded. Reject unsafe syntax before any I/O.
      assertCleanSyntax(raw.replace(/~(?=\d+(?:\.|[\\/]|$))/g, "_"), true);
      assertNamesAllowed(raw, true);
      const local = win32.normalize(raw);
      verifyWindowsPath(local, "chain");
      canonical = realpathSync.native(local);
      assertNamesAllowed(canonical, true);
      verifyChain(canonical);
    }
    assertCleanSyntax(canonical, windows);
    return paths.normalize(canonical);
  };
  if (options.testBase !== undefined) {
    if (platform !== process.platform) throw new Error("Non-native fixture");
    const base = absolute(options.testBase);
    const target = absolute(env[product.envPrefix + "DATA_DIR"]);
    if (!below(base, target)) throw new Error("Outside fixture");
    assertNamesAllowed(relative(base, target), true);
    return resolve(target);
  }
  let result: string;
  switch (platform) {
    case "darwin": result = posix.join(absolute(home), "Library", "Application Support", product.productName); break;
    case "win32": result = win32.join(absolute(env.LOCALAPPDATA), product.productName + "-Data"); break;
    case "linux": {
      const base = env.XDG_DATA_HOME ? absolute(env.XDG_DATA_HOME) : posix.join(absolute(home), ".local", "share");
      result = posix.join(base, product.productId);
      break;
    }
    default: throw new Error("Unsupported platform");
  }
  assertNamesAllowed(result, true);
  return result;
}

export function privateDirectory(path: string): Stats {
  verifyChain(path);
  if (!entry(path)) {
    const parent = dirname(path);
    if (path === parent || !isAbsolute(path)) throw new Error("Invalid directory");
    if (!entry(parent)) privateDirectory(parent);
    const enclosing = entry(parent);
    if (!enclosing?.isDirectory()) throw new Error("Invalid container");
    checkOwner(parent, enclosing, false);
    if (process.platform === "win32") {
      const tmp = join(parent, `.pios-init-${randomBytes(16).toString("hex")}`);
      mkdirSync(tmp, { mode: 0o700 });
      let moved = false;
      try {
        hardenWindowsPrivateDirectory(tmp);
        try { renameSync(tmp, path); moved = true; }
        catch (err) {
          if (!(err instanceof Error && "code" in err && ["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(String(err.code)) && entry(path))) throw err;
        }
      } finally { if (!moved) rmdirSync(tmp); }
    } else {
      try { mkdirSync(path, { mode: 0o700 }); }
      catch (err) { if (!(err instanceof Error && "code" in err && err.code === "EEXIST")) throw err; }
    }
  }
  verifyChain(path);
  const st = entry(path);
  if (!st?.isDirectory()) throw new Error("Expected directory");
  try { checkOwner(path, st, true); }
  catch (error) {
    if (process.platform !== "win32" || !(error instanceof Error) || error.message !== "Unverified owner or ACL") throw error;
    verifyChain(path);
    verifyWindowsPath(path, "chain");
    if (readdirSync(path).length) throw error;
    hardenWindowsPrivateDirectory(path);
    verifyChain(path);
    const repaired = entry(path);
    if (!repaired?.isDirectory() || repaired.dev !== st.dev || repaired.ino !== st.ino) throw error;
    checkOwner(path, repaired, true);
    return repaired;
  }
  return st;
}

/** Only transient Windows removal failures may outlive the operation, never validation failures. */
export function removePrivateTempDir(path: string, stamp: Pick<Stats, "dev" | "ino">, verify: () => void,
  options: { platform?: NodeJS.Platform; remove?: typeof rmSync; schedule?: (retry: () => void) => void } = {}) {
  function present() {
    verify();
    const current = entry(path);
    if (!current) return false;
    if (!current.isDirectory() || current.dev !== stamp.dev || current.ino !== stamp.ino)
      throw Error("Replaced private directory");
    return true;
  }
  const remove = options.remove ?? rmSync;
  const clean = (maxRetries: number) => remove(path, { recursive: true, force: true, maxRetries, retryDelay: 100 });
  if (!present()) return;
  try { clean(10); }
  catch (error) {
    if ((options.platform ?? process.platform) !== "win32" || !(error instanceof Error) || !("code" in error) ||
        (error.code !== "EBUSY" && error.code !== "EPERM" && error.code !== "ENOTEMPTY")) throw error;
    const retry = () => {
      try { if (present()) clean(5); } catch { /* Never remove an unverified replacement or retry indefinitely. */ }
    };
    if (options.schedule) options.schedule(retry);
    else setTimeout(retry, 1500).unref();
  }
}

function writeNew(path: string, content: string) {
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
}

export function prepareRoot(fixture?: Fixture) {
  const root = resolveDataRoot(fixture);
  if (fixture) {
    verifyChain(fixture.testBase);
    const base = entry(fixture.testBase);
    if (!base?.isDirectory()) throw new Error("Fixture base missing");
    checkOwner(fixture.testBase, base, true);
  }
  const st = privateDirectory(root);
  const parent = entry(dirname(root));
  if (!parent?.isDirectory()) throw new Error("Missing parent");
  checkOwner(dirname(root), parent, false);
  const marker = join(root, "instance.json");
  if (!entry(marker)) {
    if (readdirSync(root).length) throw new Error("Refusing to adopt existing data");
    writeNew(marker, JSON.stringify({ productId: product.productId, instanceId: randomBytes(32).toString("hex") }));
  }
  const metadata = entry(marker);
  if (!metadata?.isFile() || metadata.size > 512) throw new Error("Invalid instance file");
  checkOwner(marker, metadata, true);
  const data: unknown = JSON.parse(readFileSync(marker, "utf8"));
  if (!data || typeof data !== "object" || !("productId" in data) || data.productId !== product.productId ||
      !("instanceId" in data) || !isHex32(data.instanceId)) throw new Error("Instance mismatch");
  return { root, instanceId: data.instanceId, st };
}

/** SQLite opens companion files itself. Never accept a pre-existing redirect. */
export function prepareDatabaseFile(root: string, name: string) {
  if (name !== product.lockFile && name !== product.dbFileName) throw new Error("Invalid store");
  const file = join(root, name);
  verifyChain(file);
  const main = entry(file);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const st = entry(file + suffix);
    if (st) {
      if (!main || !st.isFile()) throw new Error("Unsafe database file");
      checkOwner(file + suffix, st, true);
    }
  }
  if (!main) {
    writeNew(file, "");
    const created = entry(file);
    if (!created?.isFile()) throw new Error("File creation failed");
    checkOwner(file, created, true);
  }
  return file;
}

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync,
  rmSync, type Stats } from "node:fs";
import { join } from "node:path";
import { PRODUCT_MANIFEST as product, type InstallProgress } from "../../contracts/src/index.ts";
import { assetPath, unpack } from "./managed-archive.ts";
import { downloadAsset, executableInfo, owned, syncPointer, type Download } from "./managed-install.ts";
import { unpackZip } from "./managed-zip.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";
import pins from "./cua-releases.json" with { type: "json" };

export type CuaAsset = Readonly<{ url: string; sha256: string; archive: "zip" | "tar.gz"; entry: string }>;
export type CuaDownload = (signal: AbortSignal) => Download;
const nonce = () => randomBytes(16).toString("hex");
const version = pins.version;
function valid(ok: unknown): asserts ok { if (!ok) throw Error("integrity_error"); }
function checked(asset: CuaAsset, fixture: boolean) {
  const url = new URL(asset.url);
  valid(!url.username && !url.password && !url.search && !url.hash &&
    (fixture ? url.protocol === "http:" && url.hostname === product.host :
      url.origin === "https://github.com" && url.pathname.startsWith("/trycua/cua/releases/download/cua-driver-rs-v" + version + "/")));
  valid(/^[a-f0-9]{64}$/.test(asset.sha256) && (asset.archive === "zip" || asset.archive === "tar.gz"));
  assetPath(asset.entry);
  return Object.freeze({ ...asset });
}

export function cuaRelease(os: string = process.platform, arch: string = process.arch): CuaAsset | null {
  if (arch !== "arm64" && arch !== "x64") return null;
  const key = os === "darwin" ? os : os + "-" + arch;
  if (!Object.hasOwn(pins.assets, key)) return null;
  return checked(pins.assets[key as keyof typeof pins.assets] as CuaAsset, false);
}

/** Bind all siblings (including the signed app's resources and helpers), not just the launch stub.
 * Status is metadata-only. Re-check the actual tree before launch, replacement or removal. */
function fingerprint(writer: Writer, root: string) {
  const hash = createHash("sha256"), buf = Buffer.allocUnsafe(128 * 1024);
  const rootStat = owned(writer, root, true);
  valid(rootStat?.isDirectory());
  let left = 8192, bytes = 0;
  function visit(directory: string, prefix: string) {
    for (const name of readdirSync(directory).sort()) {
      valid(--left >= 0);
      const path = join(directory, name), rel = assetPath(prefix + name, true);
      const st = owned(writer, path);
      valid(st && st.dev === rootStat?.dev);
      if (st.isDirectory()) {
        hash.update("d:" + rel + "\0");
        visit(path, rel + "/");
        continue;
      }
      valid(st.isFile() && (bytes += st.size) <= 768 * 1024 * 1024);
      hash.update("f:" + rel + ":" + st.size + "\0");
      const fd = openSync(path, "r");
      try {
        let pos = 0;
        while (pos < st.size) {
          const read = readSync(fd, buf, 0, Math.min(st.size - pos, buf.length), pos);
          valid(read > 0);
          hash.update(buf.subarray(0, read));
          pos += read;
        }
      } finally { closeSync(fd); }
    }
  }
  visit(root, "");
  return hash.digest("hex");
}

export function cuaInstaller(writer: Writer, mirror?: CuaAsset) {
  const fixture = writerFixtureBase(writer);
  if (mirror) valid(fixture && process.env[product.envPrefix + "OFFLINE"] === "1");
  const pin = mirror ? checked(mirror, true) : cuaRelease();
  const root = join(writer.root, "managed"), base = join(root, "cua-driver");
  const target = join(base, version), marker = join(base, "current.json");
  let installing = false;

  function executableId(path: string) {
    const st = executableInfo(writer, path);
    return [st.dev, st.ino, st.size, st.mtimeMs].join(":");
  }
  function locate(verify: boolean) {
    const dir = owned(writer, base, true);
    if (!dir) return null;
    valid(dir.isDirectory());
    const file = owned(writer, marker, true);
    if (!file) { valid(!owned(writer, target)); return null; }
    valid(pin && file.isFile() && file.size <= 4096);
    const data: unknown = JSON.parse(readFileSync(marker, "utf8"));
    valid(data && typeof data === "object" && "instanceId" in data && data.instanceId === writer.info.instanceId &&
      "version" in data && data.version === version && "entry" in data && data.entry === pin.entry &&
      "sha256" in data && data.sha256 === pin.sha256 && "installedAt" in data && Number.isSafeInteger(data.installedAt) &&
      "tree" in data && typeof data.tree === "string" && /^[\da-f]{64}$/.test(data.tree));
    const path = join(target, pin.entry);
    valid("executableId" in data && data.executableId === executableId(path));
    if (verify) valid(data.tree === fingerprint(writer, target));
    return path;
  }
  function describe() {
    const installed = !!locate(false);
    return { installed, availableVersion: pin ? version : null, version: installed ? version : null };
  }
  function program() {
    const path = locate(true);
    if (!path) throw Error("not_installed");
    return path;
  }
  function removeStamped(dir: string, stamp: Stats) {
    const st = owned(writer, dir, true);
    valid(st?.isDirectory() && st.dev === stamp.dev && st.ino === stamp.ino);
    rmSync(dir, { recursive: true });
  }

  async function install(download: Download, signal: AbortSignal, progress: (value: InstallProgress) => void) {
    if (!pin) throw Error("unsupported_platform");
    if (installing) throw Error("busy");
    signal.throwIfAborted();
    assertWriter(writer);
    privateDirectory(root);
    privateDirectory(base);
    const stage = join(base, ".staging-" + nonce());
    mkdirSync(stage, { mode: 0o700 });
    const stamp = privateDirectory(stage);
    installing = true;
    try {
      const source = join(stage, "download"), payload = join(stage, "payload");
      const integrity = "sha256-" + Buffer.from(pin.sha256, "hex").toString("base64");
      await downloadAsset({ url: pin.url, integrity }, source, download, signal, progress);
      signal.throwIfAborted();
      valid(owned(writer, source, true)?.isFile());
      try {
        if (pin.archive === "zip") await unpackZip(source, payload, pin.entry, signal);
        else await unpack(source, join(stage, "verified.tar"), payload, pin.entry, signal, true);
      } catch { signal.throwIfAborted(); throw Error("unsafe_archive"); }
      signal.throwIfAborted();
      const bin = join(payload, pin.entry);
      valid(owned(writer, bin)?.isFile());
      chmodSync(bin, 0o755);
      const pointer = join(stage, "activation"), previous = join(stage, "previous");
      const identity = executableId(bin);
      syncPointer(pointer, { instanceId: writer.info.instanceId, version, entry: pin.entry,
        sha256: pin.sha256, tree: fingerprint(writer, payload), executableId: identity, installedAt: Date.now() });
      // The process-wide writer owns this path. No await in the promotion/rollback section.
      const old = locate(true);
      signal.throwIfAborted();
      if (old) renameSync(target, previous);
      let moved = false;
      try {
        renameSync(payload, target);
        moved = true;
        valid(executableId(join(target, pin.entry)) === identity);
        renameSync(pointer, marker);
      } catch (err) {
        if (moved) renameSync(target, payload);
        if (old) renameSync(previous, target);
        throw err;
      }
    } finally {
      installing = false;
      removeStamped(stage, stamp);
    }
  }
  function uninstall() {
    if (installing) throw Error("busy");
    if (!locate(true)) return;
    const stamp = privateDirectory(base);
    // Move only the registered version + pointer. Never sweep an adjacent private install.
    valid(readdirSync(base).every(s => s === version || s === "current.json"));
    const retired = join(root, ".cua-removing-" + nonce());
    valid(!owned(writer, retired));
    renameSync(base, retired);
    removeStamped(retired, stamp);
  }
  return Object.freeze({ describe, program, install, uninstall });
}

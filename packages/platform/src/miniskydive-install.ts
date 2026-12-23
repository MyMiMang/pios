import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync,
  renameSync, rmSync, type Stats } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { PRODUCT_MANIFEST as product, type InstallProgress } from "../../contracts/src/index.ts";
import { assetPath, unpack } from "./managed-archive.ts";
import { downloadAsset, executableInfo, owned, syncPointer, type Download } from "./managed-install.ts";
import { unpackZip } from "./managed-zip.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";
import pins from "./miniskydive-releases.json" with { type: "json" };

// Independent in-code pin for the release metadata, not an upstream signature.
const manifestSha256 = "e6882971fe2103ceecbe2a53fc3791ffe99b9a21094cbc32fea4f75cf2209676";
const commit = "1d828838ad9a9900a343149898f28bd771608701";
const version = commit.slice(0, 12);
const hash64 = /^[a-f0-9]{64}$/;
const nonce = () => randomBytes(16).toString("hex");
export type MiniSkydiveAsset = Readonly<{ url: string; sha256: string; archive: "tar.gz" | "zip"; entry: string }>;
function valid(ok: unknown): asserts ok { if (!ok) throw Error("integrity_error"); }
export function verifyMiniSkydiveManifest(value: unknown = pins) {
  let digest: string | undefined;
  try { digest = createHash("sha256").update(JSON.stringify(value)).digest("hex"); } catch { /* invalid shape */ }
  valid(digest === manifestSha256);
}
export function miniSkydiveRelease(os: string = process.platform, arch: string = process.arch) {
  verifyMiniSkydiveManifest();
  const key = `${os}-${arch}`;
  const slot = Object.hasOwn(pins.assets, key) ? pins.assets[key as keyof typeof pins.assets] : null;
  // Source digests authenticate source only. No executable asset has been verified for this commit.
  return { commit, status: slot?.status ?? "unsupported_platform", asset: null } as const;
}

function fixturePin(value: MiniSkydiveAsset) {
  const pin = { ...value };
  let url: URL;
  try { url = new URL(pin.url); } catch { throw Error("integrity_error"); }
  valid(url.hostname === product.host && url.protocol === "http:" && !url.username && !url.password &&
    !url.search && !url.hash && hash64.test(pin.sha256) && (pin.archive === "tar.gz" || pin.archive === "zip"));
  assetPath(pin.entry);
  return Object.freeze({ ...pin, url: url.href });
}

function fingerprint(writer: Writer, root: string) {
  const hash = createHash("sha256"), buffer = Buffer.allocUnsafe(128 * 1024);
  const rootStat = owned(writer, root, true);
  valid(rootStat && rootStat.isDirectory());
  const device = rootStat.dev;
  let remaining = 8192, bytes = 0;
  function visit(path: string, name: string, st: Stats, depth: number) {
    valid(--remaining >= 0 && depth <= 64 && st.dev === device);
    hash.update(JSON.stringify([name, st.mode & 0o7777, st.isDirectory() ? null : st.size]) + "\n");
    if (st.isDirectory()) {
      for (const child of readdirSync(path).sort()) {
        const rel = assetPath(name ? name + "/" + child : child, true), file = join(path, child);
        const meta = owned(writer, file);
        valid(meta);
        visit(file, rel, meta, depth + 1);
      }
      return;
    }
    valid(st.isFile() && st.nlink === 1 && (bytes += st.size) <= 768 * 1024 * 1024);
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const actual = fstatSync(fd);
      valid(actual.dev === st.dev && actual.ino === st.ino && actual.size === st.size && actual.mode === st.mode);
      for (let pos = 0; pos < st.size;) {
        const count = readSync(fd, buffer, 0, Math.min(buffer.length, st.size - pos), pos);
        valid(count > 0);
        hash.update(buffer.subarray(0, count));
        pos += count;
      }
      valid(fstatSync(fd).mtimeMs === st.mtimeMs);
    } finally { closeSync(fd); }
  }
  visit(root, "", rootStat, 0);
  return hash.digest("hex");
}

export interface MiniSkydiveInstaller {
  describe(): Readonly<{ commit: string; installed: boolean; status: string }>;
  program(): string;
  install(signal: AbortSignal, progress?: (value: InstallProgress) => void): Promise<void>;
}
const sessions = new WeakMap<MiniSkydiveInstaller, () => { file: string; cwd: string; cleanup(): void }>();
const installing = new Set<string>();

/** Only this module allocates private runtimes and resolves checked executables. */
export function miniSkydiveRuntime(installer: MiniSkydiveInstaller) {
  const open = sessions.get(installer);
  if (!open) throw Error("not_installed");
  return open();
}

export function miniSkydiveInstaller(writer: Writer, mirror?: MiniSkydiveAsset): MiniSkydiveInstaller {
  const release = miniSkydiveRelease();
  const fixtureAllowed = () => writerFixtureBase(writer) && process.env[product.envPrefix + "OFFLINE"] === "1";
  if (mirror) valid(fixtureAllowed());
  const pin = mirror ? fixturePin(mirror) : null;
  const base = join(writer.root, "managed", "miniskydive"), target = join(base, version), marker = join(base, "current.json");
  function remove(path: string, stamp: Stats) {
    const st = owned(writer, path, true);
    valid(st?.isDirectory() && st.dev === stamp.dev && st.ino === stamp.ino);
    rmSync(path, { recursive: true });
  }
  function locate() {
    verifyMiniSkydiveManifest();
    if (!pin) return null;
    valid(fixtureAllowed());
    const data = owned(writer, marker, true);
    if (!data) { valid(!owned(writer, target)); return null; }
    valid(data.isFile() && data.nlink === 1 && data.size <= 4096);
    let value: unknown;
    try { value = JSON.parse(readFileSync(marker, "utf8")); } catch { throw Error("integrity_error"); }
    valid(value && typeof value === "object" && "instanceId" in value && value.instanceId === writer.info.instanceId &&
      "commit" in value && value.commit === commit && "entry" in value && value.entry === pin.entry &&
      "sha256" in value && value.sha256 === pin.sha256 && "tree" in value && typeof value.tree === "string" &&
      hash64.test(value.tree) && value.tree === fingerprint(writer, target));
    const file = join(target, pin.entry);
    executableInfo(writer, file);
    return file;
  }
  function program() {
    const file = locate();
    if (!file) throw Error("not_installed");
    return file;
  }
  async function install(signal: AbortSignal, progress: (value: InstallProgress) => void = () => {}) {
    verifyMiniSkydiveManifest();
    if (!pin) throw Error(release.status);
    valid(fixtureAllowed()); // No verified production installer route in Phase 1.
    if (installing.has(base)) throw Error("busy");
    signal.throwIfAborted();
    assertWriter(writer);
    if (locate()) return; // Immutable commit root: no replacement of a running tree.
    privateDirectory(base);
    const stage = join(base, ".staging-" + nonce());
    mkdirSync(stage, { mode: 0o700 });
    const stamp = privateDirectory(stage);
    installing.add(base);
    try {
      const download: Download = async (url, consume) => {
        valid(url === pin.url && fixtureAllowed());
        const request = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
        const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
          get(url, { signal: request, agent: false }, resolve).once("error", reject);
        });
        try {
          if (response.statusCode !== 200) throw Error("download_failed");
          const total = Number(response.headers["content-length"]);
          await consume(response, Number.isSafeInteger(total) && total > 0 ? total : null, request);
        } finally { response.destroy(); }
      };
      const source = join(stage, "download"), payload = join(stage, "payload");
      await downloadAsset({ url: pin.url, integrity: "sha256-" + Buffer.from(pin.sha256, "hex").toString("base64") },
        source, download, signal, progress);
      try {
        if (pin.archive === "zip") await unpackZip(source, payload, pin.entry, signal);
        else await unpack(source, join(stage, "verified.tar"), payload, pin.entry, signal, true);
      } catch { signal.throwIfAborted(); throw Error("unsafe_archive"); }
      const file = join(payload, pin.entry), next = join(stage, "current.json");
      valid(owned(writer, file)?.isFile());
      chmodSync(file, 0o700);
      syncPointer(next, { instanceId: writer.info.instanceId, commit, entry: pin.entry, sha256: pin.sha256,
        tree: fingerprint(writer, payload) });
      signal.throwIfAborted();
      valid(!locate());
      renameSync(payload, target);
      try { renameSync(next, marker); }
      catch (error) { renameSync(target, payload); throw error; }
    } finally {
      installing.delete(base);
      remove(stage, stamp);
    }
  }
  const installer = Object.freeze({ describe: () => ({ commit, installed: !!locate(), status: mirror ? "fixture" : release.status }),
    program, install });
  sessions.set(installer, () => {
    const file = program();
    const cwd = join(base, ".run-" + nonce());
    mkdirSync(cwd, { mode: 0o700 });
    const stamp = privateDirectory(cwd);
    return { file, cwd, cleanup: () => remove(cwd, stamp) };
  });
  return installer;
}

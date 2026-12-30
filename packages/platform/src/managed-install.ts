import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync,
  rmdirSync, writeFileSync, type Stats } from "node:fs";
import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { join, relative, sep } from "node:path";
import { isCliKind, PRODUCT_MANIFEST as product, type CliChannelKind, type InstallProgress } from "../../contracts/src/index.ts";
import { below, entry, verifyChain } from "./hard-guard/index.ts";
import { assetPath, unpack } from "./managed-archive.ts";
import { checkOwner } from "./ownership.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";
import pins from "./managed-releases.json" with { type: "json" };

export type ManagedRelease = Readonly<{
  version: string; url: string; integrity: string; archive: "tar.gz" | "binary"; entry: string;
}>;
export type MirrorFixtures = Partial<Record<CliChannelKind, ManagedRelease>>;
export type Download = (url: string,
  consume: (stream: AsyncIterable<unknown>, total: number | null, signal: AbortSignal) => Promise<void>) => Promise<void>;
const maxDownload = 768 * 1024 * 1024;
const legacyNames = { antigravity: "agy", "claude-code": "claude", codex: "codex", opencode: "opencode", muse: "muse" };

export function checked(release: ManagedRelease, test: boolean) {
  const target = new URL(release.url);
  const muse = !test && release.version === pins.muse.version && release.archive === "binary" &&
    Object.values(pins.muse.assets).some(a => a.url === release.url && a.entry === release.entry && a.integrity === release.integrity) &&
    release.url.startsWith(`https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=${release.version}&file=`) &&
    /^muse-(?:aarch64|x86)-(?:macos|linux|windows\.exe)$/.test(target.searchParams.get("file") ?? "");
  const host = test ? target.protocol === "http:" && target.hostname === product.host :
    target.protocol === "https:" && ["storage.googleapis.com", "registry.npmjs.org"].includes(target.hostname);
  if ((!muse && (!host || release.url.includes("?"))) || /[@#\s\\]/.test(release.url.split("/")[2]!) || release.url.includes("#") ||
    target.username || target.password ||
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(release.version) ||
    !/^sha(?:256|512)-[a-zA-Z0-9+/]+={0,2}$/.test(release.integrity) ||
    !["tar.gz", "binary"].includes(release.archive)) throw Error("Invalid managed release");
  assetPath(release.entry);
  return Object.freeze({ ...release });
}

export function pinnedRelease(kind: CliChannelKind, platform = process.platform + "-" + process.arch): ManagedRelease | null {
  if (!isCliKind(kind)) throw Error("Invalid CLI");
  const pin = pins[kind];
  if (!Object.hasOwn(pin.assets, platform)) return null;
  const asset = pin.assets[platform as keyof typeof pin.assets];
  return checked({ ...asset, version: pin.version, archive: asset.archive as ManagedRelease["archive"] }, false);
}

/** Check owner and write permissions on each component, not just the executable leaf. */
export function owned(writer: Writer, path: string, privateFile = false) {
  assertWriter(writer);
  if (!below(writer.root, path)) throw Error("Invalid managed path");
  verifyChain(path);
  let dir = writer.root;
  let stat: Stats | undefined;
  for (const part of relative(dir, path).split(sep)) {
    dir = join(dir, part);
    stat = entry(dir);
    if (!stat) return;
    checkOwner(dir, stat, privateFile && dir === path);
    if (dir !== path && !stat.isDirectory()) throw Error("Invalid managed directory");
  }
  return stat;
}

export function executableInfo(writer: Writer, path: string) {
  const st = owned(writer, path);
  if (!st?.isFile() || !st.size || (process.platform !== "win32" && !(st.mode & 0o100))) throw Error("not_installed");
  return st;
}

export function executable(writer: Writer, path: string) {
  executableInfo(writer, path);
  return path;
}

export function syncPointer(path: string, data: object) {
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, JSON.stringify(data)); fsyncSync(fd); } finally { closeSync(fd); }
}

export async function downloadAsset(release: Pick<ManagedRelease, "url" | "integrity">, dest: string, download: Download,
  signal: AbortSignal, progress: (p: InstallProgress) => void) {
  for (let attempt = 0;; attempt++) {
    signal.throwIfAborted();
    let stamp: Stats | undefined;
    try {
      progress({ phase: "downloading", downloadedBytes: 0, totalBytes: null });
      return await downloadOnce(release, dest, download, signal, progress, st => { stamp = st; });
    } catch (error) {
      if (stamp) {
        verifyChain(dest);
        const st = entry(dest);
        if (!st?.isFile() || st.dev !== stamp.dev || st.ino !== stamp.ino || st.nlink !== 1) throw Error("integrity_error");
        rmSync(dest);
      }
      signal.throwIfAborted();
      const code = error instanceof Error && "code" in error ? error.code : error instanceof Error ? error.message : error;
      if (attempt >= 2 || !["transport_failed", "request_timeout", "incomplete_response"].includes(String(code))) throw error;
      await delay(process.env[product.envPrefix + "OFFLINE"] === "1" ? 15 : attempt ? 2500 : 1000, undefined, { signal });
    }
  }
}

async function downloadOnce(release: Pick<ManagedRelease, "url" | "integrity">, dest: string, download: Download,
  signal: AbortSignal, progress: (p: InstallProgress) => void, created: (stamp: Stats) => void) {
  const limit = Object.values(pins.muse.assets).some(a => a.url === release.url && a.integrity === release.integrity)
    ? maxDownload : 384 * 1024 * 1024;
  const [algorithm, base64] = release.integrity.split("-");
  const h = createHash(algorithm!);
  let downloadedBytes = 0, totalBytes: number | null = null;
  await download(release.url, async (stream, size, active) => {
    if (size !== null && (!Number.isSafeInteger(size) || size <= 0 || size > limit)) throw Error("integrity_mismatch");
    totalBytes = size;
    const out = await open(dest, "wx", 0o600);
    try {
      created(await out.stat());
      for await (const chunk of stream) {
        active.throwIfAborted();
        if (!Buffer.isBuffer(chunk) || (downloadedBytes += chunk.length) > limit) throw Error("integrity_mismatch");
        h.update(chunk);
        await out.writeFile(chunk);
        progress({ phase: "downloading", downloadedBytes, totalBytes });
      }
      await out.sync();
    } finally { await out.close(); }
  });
  signal.throwIfAborted();
  progress({ phase: "verifying", downloadedBytes, totalBytes });
  const expected = Buffer.from(base64!, "base64"), actual = h.digest();
  if (!downloadedBytes || (totalBytes !== null && downloadedBytes !== totalBytes) ||
      expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw Error("integrity_mismatch");
  progress({ phase: "extracting", downloadedBytes, totalBytes });
}

export function managedPrograms(writer: Writer, mirrors?: MirrorFixtures) {
  const fixture = writerFixtureBase(writer);
  if (mirrors && (!fixture || process.env[product.envPrefix + "OFFLINE"] !== "1")) throw Error("Not a fixture");
  const tests = new Map<CliChannelKind, ManagedRelease>();
  if (mirrors) for (const [kind, item] of Object.entries(mirrors)) {
    if (!isCliKind(kind)) throw Error("Invalid CLI");
    tests.set(kind, checked(item, true));
  }
  const root = join(writer.root, "managed");
  const releaseFor = (kind: CliChannelKind) => tests.get(kind) ?? pinnedRelease(kind);
  function locate(kind: CliChannelKind) {
    const release = releaseFor(kind);
    const folder = join(root, kind);
    const st = owned(writer, folder);
    const pointer = join(folder, "current.json");
    const marker = st?.isDirectory() && owned(writer, pointer, true);
    if (marker) {
      if (!marker.isFile() || marker.size > 4096 || !release) throw Error("Invalid installation");
      const value: unknown = JSON.parse(readFileSync(pointer, "utf8"));
      if (!value || typeof value !== "object" || !("version" in value) || value.version !== release.version ||
          !("integrity" in value) || value.integrity !== release.integrity || !("entry" in value) ||
          value.entry !== release.entry || !("installedAt" in value) || !Number.isSafeInteger(value.installedAt))
        throw Error("Invalid installation");
      return { version: release.version, file: executable(writer, join(folder, release.version, release.entry)) };
    }
    const legacy = join(root, legacyNames[kind] + (process.platform === "win32" ? ".exe" : ""));
    if (!owned(writer, legacy)?.isFile()) return null;
    return { version: null, file: executable(writer, legacy) };
  }

  function program(kind: CliChannelKind) {
    if (!fixture && process.env[product.envPrefix + "OFFLINE"] === "1") throw Error("Offline: managed program disabled");
    const result = locate(kind);
    if (!result) throw Error("not_installed");
    return result.file;
  }
  function describe(kind: CliChannelKind) {
    const installed = locate(kind);
    return { installed: !!installed, version: installed?.version ?? null, availableVersion: releaseFor(kind)?.version ?? null };
  }

  /** No await between final ownership check, promotion and pointer swap. Retain pre-versioned binaries. */
  function activate(kind: CliChannelKind, current: ManagedRelease, stage: string, payload: string, legacy: Stats | null) {
    const base = join(root, kind), target = join(base, current.version), marker = join(base, "current.json");
    const backup = join(stage, "previous"), old = join(stage, "legacy");
    const pointer = join(stage, "activation");
    syncPointer(pointer, { version: current.version, entry: current.entry, integrity: current.integrity, installedAt: Date.now() });
    const now = owned(writer, base);
    if (legacy) {
      if (!now?.isFile() || now.dev !== legacy.dev || now.ino !== legacy.ino) throw Error("Invalid legacy entry");
      renameSync(base, old);
    }
    let created = false, replaced = false, promoted = false, stored = false;
    try {
      if (legacy) { mkdirSync(base, { mode: 0o700 }); created = true; }
      privateDirectory(base);
      const before = owned(writer, marker, true);
      if (before && !before.isFile()) throw Error("Invalid pointer");
      const used = owned(writer, target);
      if (used) {
        if (!used.isDirectory() || locate(kind)?.version !== current.version) throw Error("Unowned installation");
        renameSync(target, backup);
        replaced = true;
      }
      renameSync(payload, target);
      promoted = true;
      executable(writer, join(target, current.entry));
      if (legacy) { renameSync(old, join(base, "legacy")); stored = true; }
      renameSync(pointer, marker);
    } catch (error) {
      if (stored) renameSync(join(base, "legacy"), old);
      if (promoted) renameSync(target, payload);
      if (replaced) renameSync(backup, target);
      if (created) rmdirSync(base);
      if (legacy) renameSync(old, base);
      throw error;
    }
  }

  const pending = new Set<CliChannelKind>();
  async function install(kind: CliChannelKind, download: Download, signal: AbortSignal,
    progress: (p: InstallProgress) => void) {
    const release = releaseFor(kind);
    if (!release) throw Error("unsupported_platform");
    if (pending.has(kind)) throw Error("busy");
    assertWriter(writer);
    signal.throwIfAborted();
    privateDirectory(root);
    const base = join(root, kind);
    const old = owned(writer, base);
    const legacy = old?.isFile() && (kind === "opencode" || kind === "codex") && process.platform !== "win32" ? old : null;
    if (!legacy) privateDirectory(base);
    const stage = join(legacy ? root : base, ".staging-" + randomBytes(16).toString("hex"));
    mkdirSync(stage, { mode: 0o700 });
    const stamp = privateDirectory(stage);
    pending.add(kind);
    try {
      const asset = join(stage, "download"), payload = join(stage, "payload");
      // Only the platform can select an alternate, and only for a manifest npm tarball.
      // downloadAsset owns the single retry budget, file identity, hash and cancellation.
      const npm = "https://registry.npmjs.org/";
      const alternate = !tests.has(kind) && release.url.startsWith(npm) && release.integrity.startsWith("sha512-")
        ? "https://registry.npmmirror.com/" + release.url.slice(npm.length) : null;
      let attempt = 0;
      await downloadAsset(release, asset, (url, consume) =>
        download(alternate && ++attempt === 2 ? alternate : url, consume), signal, progress);
      signal.throwIfAborted();
      const binary = join(payload, release.entry);
      if (release.archive === "binary") {
        privateDirectory(payload);
        renameSync(asset, binary);
      } else {
        try { await unpack(asset, join(stage, "verified.tar"), payload, release.entry, signal); }
        catch { signal.throwIfAborted(); throw Error("unsafe_archive"); }
      }
      signal.throwIfAborted();
      const st = owned(writer, binary);
      if (!st?.isFile() || !st.size) throw Error("unsafe_archive");
      chmodSync(binary, 0o755);
      activate(kind, release, stage, payload, legacy);
    } finally {
      pending.delete(kind);
      const left = owned(writer, stage, true);
      if (left?.ino === stamp.ino && left.dev === stamp.dev) rmSync(stage, { recursive: true, force: true });
    }
  }
  return Object.freeze({ install, describe, program });
}

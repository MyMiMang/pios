import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync,
  renameSync, rmSync, lstatSync, type Stats } from "node:fs";
import { get as getHttp, type IncomingMessage } from "node:http";
import { get as getHttps } from "node:https";
import { join } from "node:path";
import { PRODUCT_MANIFEST as product, type InstallProgress } from "../../contracts/src/index.ts";
import { assetPath, unpack } from "./managed-archive.ts";
import { downloadAsset, executableInfo, owned, syncPointer, type Download } from "./managed-install.ts";
import { unpackZip } from "./managed-zip.ts";
import { extractMiniSkydiveDmg, type DmgFixture } from "./miniskydive-dmg.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";
import pins from "./miniskydive-releases.json" with { type: "json" };

// Independent in-code pin for the release metadata, not an upstream signature.
const manifestSha256 = "843b1da1ad95498ac643336d60587f01af07f92f156409001ada27649e6d2720";
const commit = "9cd2a19eb423d320017a5c50df64576580139c64";
const version = commit.slice(0, 12);
const hash64 = /^[a-f0-9]{64}$/;
const nonce = () => randomBytes(16).toString("hex");
const releasePrefix = "https://github.com/MiG-NJU/MiniSkydive/releases/download/";
const assetHosts = new Set(["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"]);
const offline = () => process.env[product.envPrefix + "OFFLINE"] === "1";
type AssetFields = Readonly<{ url: string; sha256: string; entry: string; args?: readonly string[] }>;
export type MiniSkydiveAsset = AssetFields & (Readonly<{ archive: "tar.gz" | "zip" }> |
  Readonly<{ archive: "dmg"; extractRoot: string }>);
type Mirror = MiniSkydiveAsset & Readonly<{ mountFixture?: DmgFixture }>;
const mcpArgs = Object.freeze(["-m", "skydive_agent.mcp_server"]);
const emptyArgs: readonly string[] = Object.freeze([]);
const equalArgs = (value: unknown, args: readonly string[]) => Array.isArray(value) && value.length === args.length &&
  args.every((arg, i) => value[i] === arg);
function valid(ok: unknown): asserts ok { if (!ok) throw Error("integrity_error"); }
export function verifyMiniSkydiveManifest(value: unknown = pins) {
  let digest: string | undefined;
  try { digest = createHash("sha256").update(JSON.stringify(value)).digest("hex"); } catch { /* invalid shape */ }
  valid(digest === manifestSha256);
}
export function miniSkydiveRelease(os: string = process.platform, arch: string = process.arch) {
  verifyMiniSkydiveManifest();
  const key = `${os}-${arch}`;
  if (key !== "darwin-arm64") {
    const status = Object.hasOwn(pins.assets, key) ? pins.assets[key as keyof typeof pins.assets].status : "unsupported_platform";
    valid(status !== "verified");
    return { commit, status, asset: null } as const;
  }
  const slot = pins.assets[key];
  if (slot.status !== "verified") return { commit, status: slot.status, asset: null } as const;
  valid(pins.commit === commit && slot.assetCommit === commit &&
    /^v[0-9]+\.[0-9]+\.[0-9]+$/.test(slot.releaseTag) && slot.archive === "dmg" &&
    slot.url === `${releasePrefix}${slot.releaseTag}/MiniSkydive-macOS-arm64.dmg` &&
    slot.entry === "python/bin/python3.12" && equalArgs(slot.args, mcpArgs));
  const asset = Object.freeze({ ...slot, archive: slot.archive, args: mcpArgs });
  checkAsset(asset);
  return { commit, status: slot.status, asset } as const;
}

function checkAsset(pin: MiniSkydiveAsset) {
  valid(hash64.test(pin.sha256) && ["tar.gz", "zip", "dmg"].includes(pin.archive));
  assetPath(pin.entry);
  if (pin.archive === "dmg") {
    assetPath(pin.extractRoot);
    valid(pin.entry.startsWith("python/"));
  }
  valid(pin.args === undefined || equalArgs(pin.args, mcpArgs) || equalArgs(pin.args, emptyArgs));
}

function fixturePin(value: Mirror): Mirror & Readonly<{ args: readonly string[] }> {
  const pin = { ...value };
  checkAsset(pin);
  let url: URL;
  try { url = new URL(pin.url); } catch { throw Error("integrity_error"); }
  valid(url.hostname === product.host && url.protocol === "http:" && !url.username && !url.password &&
    !url.search && !url.hash && (pin.mountFixture === undefined || (pin.archive === "dmg" && typeof pin.mountFixture === "function")));
  return Object.freeze({ ...pin, url: url.href, args: pin.args?.length ? mcpArgs : emptyArgs });
}

function assetDownload(pin: MiniSkydiveAsset, signal: AbortSignal, isFixture: boolean, fixtureAllowed: () => unknown): Download {
  return async (url, consume) => {
    valid(url === pin.url);
    let target = new URL(url);
    const request = AbortSignal.any([signal, AbortSignal.timeout(isFixture ? 30_000 : 180_000)]);
    for (let redirects = 0;; redirects++) {
      if (isFixture) valid(fixtureAllowed());
      else {
        if (offline()) throw Error("offline");
        valid(target.protocol === "https:" && assetHosts.has(target.hostname) && !target.port &&
          !target.username && !target.password && !target.hash);
        // A relative redirect on github.com may not leave the product's release path.
        valid(target.hostname !== "github.com" || target.href.startsWith(releasePrefix));
      }
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        (isFixture ? getHttp : getHttps)(target, { signal: request, agent: false }, resolve).once("error", reject);
      });
      try {
        if (response.statusCode === 200) {
          const total = Number(response.headers["content-length"]);
          await consume(response, Number.isSafeInteger(total) && total > 0 ? total : null, request);
          return;
        }
        const location = response.headers.location;
        if (isFixture || redirects >= 2 || !location || ![301, 302, 303, 307, 308].includes(response.statusCode ?? 0))
          throw Error("download_failed");
        target = new URL(location, target);
      } finally { response.destroy(); }
    }
  };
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
const sessions = new WeakMap<MiniSkydiveInstaller, () => { file: string; args: readonly string[]; cwd: string; cleanup(): void }>();
const installing = new Set<string>();

/** Only this module allocates private runtimes and resolves checked executables. */
export function miniSkydiveRuntime(installer: MiniSkydiveInstaller) {
  const open = sessions.get(installer);
  if (!open) throw Error("not_installed");
  return open();
}

export function miniSkydiveInstaller(writer: Writer, mirror?: Mirror): MiniSkydiveInstaller {
  const release = miniSkydiveRelease();
  const fixtureAllowed = () => writerFixtureBase(writer) && offline();
  if (mirror) valid(fixtureAllowed());
  const fixture = mirror ? fixturePin(mirror) : null;
  const pin = fixture ?? release.asset;
  const base = join(writer.root, "managed", "miniskydive"), target = join(base, version), marker = join(base, "current.json");
  function remove(path: string, stamp: Stats) {
    const st = owned(writer, path, true);
    valid(st?.isDirectory() && st.dev === stamp.dev && st.ino === stamp.ino);
    rmSync(path, { recursive: true });
  }
  function locate() {
    verifyMiniSkydiveManifest();
    if (!pin) return null;
    if (fixture) valid(fixtureAllowed());
    const data = owned(writer, marker, true);
    if (!data) { valid(!owned(writer, target)); return null; }
    valid(data.isFile() && data.nlink === 1 && data.size <= 4096);
    let value: unknown;
    try { value = JSON.parse(readFileSync(marker, "utf8")); } catch { throw Error("integrity_error"); }
    valid(value && typeof value === "object" && "instanceId" in value && value.instanceId === writer.info.instanceId &&
      "commit" in value && value.commit === commit && "entry" in value && value.entry === pin.entry &&
      "sha256" in value && value.sha256 === pin.sha256 && "args" in value && equalArgs(value.args, pin.args) &&
      "tree" in value && typeof value.tree === "string" &&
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
    if (fixture) valid(fixtureAllowed());
    else if (offline()) throw Error("offline");
    if (installing.has(base)) throw Error("busy");
    signal.throwIfAborted();
    assertWriter(writer);
    if (locate()) return; // Immutable commit root: no replacement of a running tree.
    privateDirectory(base);
    const stage = join(base, ".staging-" + nonce());
    mkdirSync(stage, { mode: 0o700 });
    const stamp = privateDirectory(stage);
    installing.add(base);
    const mount = join(stage, ".mount");
    try {
      const source = join(stage, "download"), payload = join(stage, "payload");
      await downloadAsset({ url: pin.url, integrity: "sha256-" + Buffer.from(pin.sha256, "hex").toString("base64") },
        source, assetDownload(pin, signal, !!fixture, fixtureAllowed), signal, progress);
      try {
        if (pin.archive === "dmg") await extractMiniSkydiveDmg(source, mount, pin.extractRoot, payload, signal, fixture?.mountFixture);
        else if (pin.archive === "zip") await unpackZip(source, payload, pin.entry, signal);
        else await unpack(source, join(stage, "verified.tar"), payload, pin.entry, signal, true);
      } catch { signal.throwIfAborted(); throw Error("unsafe_archive"); }
      const file = join(payload, pin.entry), next = join(stage, "current.json");
      valid(owned(writer, file)?.isFile());
      chmodSync(file, 0o700);
      executableInfo(writer, file);
      syncPointer(next, { instanceId: writer.info.instanceId, commit, entry: pin.entry, sha256: pin.sha256,
        args: pin.args, tree: fingerprint(writer, payload) });
      signal.throwIfAborted();
      valid(!locate());
      renameSync(payload, target);
      try { renameSync(next, marker); }
      catch (error) { renameSync(target, payload); throw error; }
    } finally {
      installing.delete(base);
      // If detach could not be confirmed, never recurse into the mounted image.
      const mountStat = lstatSync(mount, { throwIfNoEntry: false });
      if (mountStat && mountStat.dev !== stamp.dev) throw Error("dmg_unconfirmed_detach");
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
    return { file, args: pin?.args ?? emptyArgs, cwd, cleanup: () => remove(cwd, stamp) };
  });
  return installer;
}

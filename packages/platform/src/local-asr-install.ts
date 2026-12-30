import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, createWriteStream, mkdtempSync, openSync, readFileSync, readSync,
  readdirSync, renameSync } from "node:fs";
import { dirname, join, posix, win32 } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { InstallProgress, LocalAsrModelId } from "../../contracts/src/index.ts";
import { downloadAsset, owned, syncPointer, type Download } from "./managed-install.ts";
import { privateDirectory, removePrivateTempDir } from "./root.ts";
import { entry, verifyChain } from "./hard-guard/index.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";
import pins from "./local-asr-releases.json" with { type: "json" };

type Asset = { url: string; sha256: string };
export type LocalAsrFixture = { runtime: Asset; models: Partial<Record<LocalAsrModelId, Asset>> };
type Progress = (p: InstallProgress) => void;
// Previously pinned ASR-only runtimes remain usable for recognition until an explicit upgrade.
const previousAsrOnly: Readonly<Record<string, string>> = {
  "win32-x64": "156c0bc9d11c2e487988af145b1884e52b407930e4fbe5f0ff16fb65c7a639a8",
  "darwin-arm64": "3cc8adbcccd438e6246c830ad27dff1bae7606fe83353a0af513b4c920dda824",
  "darwin-x64": "45b7e718e7cc33421b1f19351578b8fbe74badc7672e58eb1f61314254c93a0d",
};
const max = 512 * 1024 * 1024;
const binaryFor = (platform: NodeJS.Platform) => platform === "win32" ? "bin/sherpa-onnx-offline.exe" : "bin/sherpa-onnx-offline";
const lib = /^lib\/lib(?:onnxruntime|sherpa-onnx-)[\w.-]*\.dylib$/;
const dll = /^(?:bin|lib)\/(?:onnxruntime(?:_providers_shared)?|sherpa-onnx-[\w.-]+)\.dll$/;
const ttsFor = (platform: NodeJS.Platform) => binaryFor(platform).replace("offline", "offline-tts");
function allowed(path: string, runtime: boolean, platform: NodeJS.Platform) {
  if (!runtime) return path === "tokens.txt" || path === "model.int8.onnx";
  return path === binaryFor(platform) || path === ttsFor(platform) || (platform === "win32" ? dll : lib).test(path);
}
export function windowsSystemRoot(root = process.env.SystemRoot) {
  if (!root || !/^[a-z]:\\[^.;:\/\x00-\x1f]+$/i.test(root)) throw Error("Missing system root");
  return root;
}
function tarCommand(): { path: string; env: Record<string, string> } {
  if (process.platform !== "win32") return { path: "/usr/bin/tar", env: { PATH: "/usr/bin:/bin", LC_ALL: "C", COPYFILE_DISABLE: "1" } };
  const root = windowsSystemRoot();
  return { path: win32.join(root, "System32", "tar.exe"), env: { SystemRoot: root, WINDIR: root, LC_ALL: "C" } };
}
const unsafe = (): never => { throw Error("unsafe_archive"); };
const modelIds: LocalAsrModelId[] = ["sensevoice-small", "paraformer-zh"];

// Never let tar create paths, links, devices or permissions on disk. Only pipe named regular members.
async function extract(source: string, member: string, dest: string, size: number, signal: AbortSignal) {
  const tar = tarCommand();
  const child = spawn(tar.path, ["-xOjf", source, "--", member], {
    env: tar.env, signal, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "ignore"] });
  const exited = new Promise<void>((resolve, reject) => {
    child.once("error", reject); child.once("close", code => code === 0 ? resolve() : reject(Error("unsafe_archive")));
  });
  let actual = 0;
  const flow = pipeline(child.stdout, async function* (chunks) {
    for await (const block of chunks) {
      if (!Buffer.isBuffer(block) || (actual += block.length) > size) unsafe();
      yield block;
    }
  }, createWriteStream(dest, { flags: "wx", mode: 0o600 }), { signal });
  try { await Promise.all([exited, flow]); if (actual !== size) unsafe(); }
  finally { if (child.exitCode === null) child.kill(); await Promise.allSettled([flow, exited]); }
}

export function parseLocalAsrTarList(stdout: string, runtime: boolean, platform: NodeJS.Platform, flat?: readonly string[]) {
  const windows = platform === "win32", binary = binaryFor(platform);
  if (Buffer.byteLength(stdout) > 4_194_304) unsafe();
  const files = new Map<string, { member: string; size: number }>(), aliases = new Map<string, string>();
  const seen = new Set<string>();
  let total = 0, count = 0;
  let prefix: string | undefined;
  for (const line of stdout.replace(/\r?\n$/, "").split(/\r?\n/)) {
    if (++count > 4096) unsafe();
    // BSD tar and GNU tar verbose listings, in C locale. Reject unrecognised entry types/escaping.
    const m = /^([-dl])\S+ +(?:\d+ +\S+ +\S+|\S+\/\S+) +(\d+) +(?:(?:\d{1,2}月|[A-Za-z]{3,4}\.?) +\d{1,2} +(?:\d{4}|\d{1,2}:\d{2})|\d{4}-\d\d-\d\d +\d\d:\d\d) +(.+)$/.exec(line);
    if (!m) return unsafe();
    const [, type, length, raw] = m;
    const parts = raw!.split(" -> "), member = parts[0]!, size = Number(length);
    if (type === "l" ? parts.length !== 2 : parts.length !== 1) unsafe();
    if (flat && type === "l") unsafe();
    if (windows && (type === "l" || (type === "-" && member.endsWith("/")))) unsafe();
    const name = member.replace(/^\.\//, "").replace(/\/$/, "");
    if (type === "d" && member === "./") continue;
    const key = windows ? name.toLowerCase() : name;
    // espeak-ng-data includes a voices/!v folder, which is validated but never extracted.
    const segment = flat ? /^[\w.!+ -]+$/ : /^[\w.+-]+$/;
    if (name.split("/").some(p => !segment.test(p) || p.trim() !== p || p === "." || p === ".." || ((flat || windows) && p.endsWith("."))) ||
        seen.has(key) || (total += size) > max) unsafe();
    seen.add(key);
    if (type === "d") continue;
    const target = parts[1];
    if (type === "l" && (!target || !/^[\w.+-]+$/.test(target) || target.includes("..") || target === ".")) unsafe();
    const path = runtime ? name.split("/").slice(-2).join("/") : posix.basename(name);
    if (flat) {
      if (!flat.includes(path)) continue;
      const folder = posix.dirname(name);
      if (folder.includes("/") || ["dict", "espeak-ng-data", "test_wavs"].includes(folder)) continue;
      if (!/^[\w.+-]+$/.test(path)) unsafe();
      prefix ??= folder;
      if (folder !== prefix) unsafe();
    } else if (!allowed(path, runtime, platform)) continue;
    if (files.has(path) || aliases.has(path)) unsafe();
    if (target) {
      if (!lib.test(path) || !lib.test(`lib/${target}`)) unsafe();
      aliases.set(path, `lib/${target}`);
    } else {
      if (!size) unsafe();
      files.set(path, { member, size });
    }
  }
  const hasOrt = windows ? files.has("bin/onnxruntime.dll") || files.has("lib/onnxruntime.dll")
    : [...files.keys()].some(p => p.startsWith("lib/libonnxruntime"));
  if (flat ? files.size !== flat.length : runtime ? !files.has(binary) || !hasOrt : files.size !== 2) unsafe();
  for (const [alias, target] of aliases) {
    let real = target;
    const chain = new Set<string>();
    while (aliases.has(real)) {
      if (chain.has(real)) unsafe();
      chain.add(real); real = aliases.get(real)!;
    }
    const file = files.get(real);
    if (!file || (total += file.size) > max) unsafe();
    aliases.set(alias, real);
  }
  return { files, aliases };
}

export async function unpackVoiceArchive(source: string, out: string, runtime: boolean, signal: AbortSignal, platform: NodeJS.Platform, flat?: readonly string[]) {
  const tar = tarCommand();
  const { stdout, stderr } = await promisify(execFile)(tar.path, ["-tvjf", source],
    { env: tar.env, windowsHide: true, shell: false, maxBuffer: 4_194_304, signal });
  if (stderr.trim()) unsafe();
  const { files, aliases } = parseLocalAsrTarList(stdout, runtime, platform, flat);
  for (const [path, { member, size }] of files) {
    const dest = join(out, path);
    privateDirectory(dirname(dest));
    await extract(source, member, dest, size, signal);
    if (platform !== "win32" && [binaryFor(platform), ttsFor(platform)].includes(path)) chmodSync(dest, 0o755);
  }
  for (const [alias, real] of aliases) {
    copyFileSync(join(out, real), join(out, alias));
  }
}

export function voiceFingerprint(writer: Writer, root: string, runtime: boolean, platform: NodeJS.Platform, flat?: readonly string[]) {
  const hash = createHash("sha256"), buffer = Buffer.allocUnsafe(256 * 1024);
  let total = 0;
  function visit(dir: string, prefix: string) {
    for (const name of readdirSync(dir).sort()) {
      if (dir === root && !runtime && name === "current.json") continue;
      const path = join(dir, name), st = owned(writer, path), key = prefix + name;
      if (st?.isDirectory() && runtime && (key === "lib" || key === "bin")) { visit(path, key + "/"); continue; }
      if (!st?.isFile() || !st.size || st.nlink !== 1 || (total += st.size) > max ||
          !(flat ? flat.includes(key) : allowed(key, runtime, platform))) unsafe();
      hash.update(JSON.stringify([key, st!.size]));
      const fd = openSync(path, "r");
      try {
        for (let n; (n = readSync(fd, buffer)) > 0;) hash.update(buffer.subarray(0, n));
      } finally { closeSync(fd); }
    }
  }
  visit(root, "");
  return hash.digest("hex");
}

export async function installVoiceSlot(writer: Writer, base: string, dir: string, asset: Asset | undefined,
  fixture: boolean, runtime: boolean, platform: NodeJS.Platform, download: Download, signal: AbortSignal,
  progress: Progress, flat?: readonly string[]) {
  if (fixture && !(writerFixtureBase(writer) && process.env.PIOS_OFFLINE === "1")) throw Error("denied");
  if (!asset) throw Error("unsupported_platform");
  const url = new URL(asset.url);
  if (!/^[\da-f]{64}$/.test(asset.sha256) || url.username || url.password || url.hash || url.search ||
      (fixture ? url.protocol !== "http:" || url.hostname !== "127.0.0.1" : !asset.url.startsWith("https://github.com/k2-fsa/sherpa-onnx/releases/download/"))) unsafe();
  assertWriter(writer); privateDirectory(dirname(dir));
  const stage = mkdtempSync(join(base, ".staging-"));
  const stageStamp = privateDirectory(stage);
  try {
    const source = join(stage, "download"), next = join(stage, "slot"), out = !runtime ? next : join(next, pins.version);
    privateDirectory(out);
    await downloadAsset({ url: asset.url, integrity: `sha256-${Buffer.from(asset.sha256, "hex").toString("base64")}` }, source, download, signal, progress);
    try { await unpackVoiceArchive(source, out, runtime, signal, platform, flat); } catch { signal.throwIfAborted(); unsafe(); }
    syncPointer(join(next, "current.json"), { version: pins.version, sha256: asset.sha256, tree: voiceFingerprint(writer, out, runtime, platform, flat) });
    signal.throwIfAborted();
    const prior = owned(writer, dir), backup = join(stage, randomUUID());
    if (prior) renameSync(dir, backup);
    try { renameSync(next, dir); } catch (error) { if (prior) renameSync(backup, dir); throw error; }
  } finally { removePrivateTempDir(stage, stageStamp, () => { owned(writer, stage, true); }); }
}

export function createLocalAsrInstaller(writer: Writer, fixture?: LocalAsrFixture,
  platformOverride?: { platform?: NodeJS.Platform; arch?: string }) {
  assertWriter(writer);
  if ((fixture || platformOverride) && !(fixture && writerFixtureBase(writer) && process.env.PIOS_OFFLINE === "1")) throw Error("denied");
  const platform = platformOverride?.platform ?? process.platform, binary = binaryFor(platform);
  const arch = `${platform}-${platformOverride?.arch ?? process.arch}`;
  const runtime = fixture?.runtime ?? pins.runtimes[arch as keyof typeof pins.runtimes];
  const base = join(writer.root, "managed", "local-asr");
  function slot(id?: LocalAsrModelId) {
    if (id !== undefined && !modelIds.includes(id)) throw Error("bad_request");
    const dir = id ? join(base, "models", id) : join(base, "runtime");
    const asset = id ? fixture ? fixture.models[id] : pins.models[id] : runtime;
    return { dir, asset, root: id ? dir : join(dir, pins.version), pointer: join(dir, "current.json") };
  }
  function locate(verify: boolean, id?: LocalAsrModelId) {
    const { dir, root, asset, pointer } = slot(id);
    try {
      verifyChain(pointer);
      if (!entry(pointer)) return null;
      const st = owned(writer, pointer, true);
      if (!asset || !st?.isFile() || st.nlink !== 1 || st.size > 1024 || !owned(writer, dir)?.isDirectory()) return null;
      const info = JSON.parse(readFileSync(pointer, "utf8"));
      const legacy = !fixture && !id && !!previousAsrOnly[arch] && info.sha256 === previousAsrOnly[arch];
      if (info.version !== pins.version || (!legacy && info.sha256 !== asset.sha256) || !/^[a-f0-9]{64}$/.test(info.tree)) return null;
      for (const name of id ? ["model.int8.onnx", "tokens.txt"] : [binary]) {
        const file = owned(writer, join(root, name));
        if (!file?.isFile() || !file.size || file.nlink !== 1 || (!id && platform !== "win32" && !(file.mode & 0o100))) return null;
      }
      if (verify && voiceFingerprint(writer, root, !id, platform) !== info.tree) return null;
      return { root, legacy };
    } catch { return null; }
  }
  async function install(id: LocalAsrModelId | undefined, download: Download, signal: AbortSignal, progress: Progress) {
    const { dir, asset } = slot(id);
    return installVoiceSlot(writer, base, dir, asset, !!fixture, !id, platform, download, signal, progress);
  }
  function locateRuntime(verify = true) {
    const located = locate(verify);
    if (!located) return null;
    const { root, legacy } = located;
    function optional(name: string, executable = false) {
      if (legacy) return null;
      const file = join(root, name);
      try {
        const stat = owned(writer, file);
        return stat?.isFile() && stat.nlink === 1 && stat.size > 0 &&
          (!executable || platform === "win32" || (stat.mode & 0o100)) ? file : null;
      } catch { return null; }
    }
    return { binPath: join(root, binary), libDir: join(root, "lib"), ttsBinPath: optional(ttsFor(platform), true),
      cApiLibPath: optional(platform === "win32" ? "lib/sherpa-onnx-c-api.dll" : "lib/libsherpa-onnx-c-api.dylib") };
  }
  let upgrading: Promise<void> | undefined;
  async function ensureRuntime(capability: "ttsBinPath" | "cApiLibPath" | "binPath", download: Download,
    signal: AbortSignal, progress: Progress) {
    while (upgrading) {
      const stop = Promise.withResolvers<never>();
      const abort = () => stop.reject(signal.reason);
      signal.throwIfAborted();
      signal.addEventListener("abort", abort, { once: true });
      try { await Promise.race([upgrading.catch(() => {}), stop.promise]); }
      finally { signal.removeEventListener("abort", abort); }
    }
    signal.throwIfAborted();
    if (locateRuntime(true)?.[capability]) return;
    upgrading = install(undefined, download, signal, progress);
    try {
      await upgrading;
      if (!locateRuntime(true)?.[capability]) unsafe();
    } finally { upgrading = undefined; }
  }
  return {
    supported: !!runtime,
    describe: () => modelIds.map(id => {
      const { name, description, sizeMb } = pins.models[id];
      return { id, name, description, sizeMb, installed: !!locate(false, id) };
    }),
    locateRuntime, ensureRuntime,
    locateModel(id: LocalAsrModelId, verify = true) {
      const root = locate(verify, id)?.root;
      return !root ? null : { modelPath: join(root, "model.int8.onnx"), tokensPath: join(root, "tokens.txt") };
    },
    installRuntime: (download: Download, signal: AbortSignal, progress: Progress) => install(undefined, download, signal, progress),
    installModel: (id: LocalAsrModelId, download: Download, signal: AbortSignal, progress: Progress) => install(id, download, signal, progress),
    uninstall(id?: LocalAsrModelId) {
      if (!id && upgrading) throw Error("busy");
      const dir = id === undefined ? base : slot(id).dir;
      const stamp = owned(writer, dir, true);
      if (stamp?.isDirectory()) removePrivateTempDir(dir, stamp, () => { owned(writer, dir, true); });
    },
  };
}

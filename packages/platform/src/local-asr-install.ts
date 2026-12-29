import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, createWriteStream, mkdtempSync, openSync, readFileSync, readSync,
  readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { InstallProgress, LocalAsrModelId } from "../../contracts/src/index.ts";
import { downloadAsset, owned, syncPointer, type Download } from "./managed-install.ts";
import { privateDirectory } from "./root.ts";
import { assertWriter, writerFixtureBase, type Writer } from "./writer.ts";
import pins from "./local-asr-releases.json" with { type: "json" };

type Asset = { url: string; sha256: string };
export type LocalAsrFixture = { runtime: Asset; models: Partial<Record<LocalAsrModelId, Asset>> };
type Progress = (p: InstallProgress) => void;
const max = 512 * 1024 * 1024;
const binary = "bin/sherpa-onnx-offline";
const lib = /^lib\/lib(?:onnxruntime|sherpa-onnx-)[\w.-]*\.dylib$/;
const tarEnv = { PATH: "/usr/bin:/bin", LC_ALL: "C", COPYFILE_DISABLE: "1" };
const unsafe = (): never => { throw Error("unsafe_archive"); };
const modelIds: LocalAsrModelId[] = ["sensevoice-small", "paraformer-zh"];

// Never let tar create paths, links, devices or permissions on disk. Only pipe named regular members.
async function extract(source: string, member: string, dest: string, size: number, signal: AbortSignal) {
  const child = spawn("/usr/bin/tar", ["-xOjf", source, "--", member], { env: tarEnv, signal, shell: false, stdio: ["ignore", "pipe", "ignore"] });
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

async function unpack(source: string, out: string, runtime: boolean, signal: AbortSignal) {
  const { stdout, stderr } = await promisify(execFile)("/usr/bin/tar", ["-tvjf", source],
    { env: tarEnv, shell: false, maxBuffer: 4_194_304, signal });
  if (stderr.trim()) unsafe();
  const files = new Map<string, { member: string; size: number }>(), aliases = new Map<string, string>();
  const seen = new Set<string>();
  let total = 0;
  for (const line of stdout.replace(/\n$/, "").split("\n")) {
    // BSD tar and GNU tar verbose listings, in C locale. Reject unrecognised entry types/escaping.
    const m = /^([-dl])\S+ +(?:\d+ +\S+ +\S+|\S+\/\S+) +(\d+) +(?:[A-Za-z]{3} +\d+ +[\d:]+|\d{4}-\d\d-\d\d +\d\d:\d\d) +(.+)$/.exec(line);
    if (!m) return unsafe();
    const [, type, length, raw] = m;
    const parts = raw!.split(" -> "), member = parts[0]!, size = Number(length);
    if (type === "l" ? parts.length !== 2 : parts.length !== 1) unsafe();
    const name = member.replace(/^\.\//, "").replace(/\/$/, "");
    if (type === "d" && member === "./") continue;
    if (name.split("/").some(p => !/^[\w.+-]+$/.test(p) || p === "." || p === "..") || seen.has(name) ||
      (total += size) > max || seen.size >= 4096) unsafe();
    seen.add(name);
    if (type === "d") continue;
    const target = parts[1];
    if (type === "l" && (!target || !/^[\w.+-]+$/.test(target) || target.includes("..") || target === ".")) unsafe();
    const path = runtime ? name.split("/").slice(-2).join("/") : posix.basename(name);
    if (runtime ? path !== binary && !lib.test(path) : !["tokens.txt", "model.int8.onnx"].includes(path)) continue;
    if (files.has(path) || aliases.has(path)) unsafe();
    if (target) {
      if (!lib.test(path) || !lib.test(`lib/${target}`)) unsafe();
      aliases.set(path, `lib/${target}`);
    } else {
      if (!size) unsafe();
      files.set(path, { member, size });
    }
  }
  if (runtime ? !files.has(binary) || ![...files.keys()].some(p => p.startsWith("lib/libonnxruntime")) : files.size !== 2) unsafe();
  for (const [path, { member, size }] of files) {
    const dest = join(out, path);
    privateDirectory(dirname(dest));
    await extract(source, member, dest, size, signal);
    if (path === binary) chmodSync(dest, 0o755);
  }
  for (const [alias, target] of aliases) {
    let real = target;
    const chain = new Set<string>();
    while (aliases.has(real)) {
      if (chain.has(real)) unsafe();
      chain.add(real); real = aliases.get(real)!;
    }
    const file = files.get(real);
    if (!file || (total += file.size) > max) unsafe();
    copyFileSync(join(out, real), join(out, alias));
  }
}

function fingerprint(writer: Writer, root: string, runtime: boolean) {
  const hash = createHash("sha256"), buffer = Buffer.allocUnsafe(256 * 1024);
  let total = 0;
  function visit(dir: string, prefix: string) {
    for (const name of readdirSync(dir).sort()) {
      if (dir === root && !runtime && name === "current.json") continue;
      const path = join(dir, name), st = owned(writer, path), key = prefix + name;
      if (st?.isDirectory() && runtime && (key === "lib" || key === "bin")) { visit(path, key + "/"); continue; }
      if (!st?.isFile() || !st.size || st.nlink !== 1 || (total += st.size) > max ||
          (runtime ? key !== binary && !lib.test(key) : !["tokens.txt", "model.int8.onnx"].includes(key))) unsafe();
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

export function createLocalAsrInstaller(writer: Writer, fixture?: LocalAsrFixture) {
  assertWriter(writer);
  if (fixture && !(writerFixtureBase(writer) && process.env.PIOS_OFFLINE === "1")) throw Error("denied");
  const arch = `${process.platform}-${process.arch}`;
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
      const st = owned(writer, pointer, true);
      if (!asset || !st?.isFile() || st.nlink !== 1 || st.size > 1024 || !owned(writer, dir)?.isDirectory()) return null;
      const info = JSON.parse(readFileSync(pointer, "utf8"));
      if (info.version !== pins.version || info.sha256 !== asset.sha256 || !/^[a-f0-9]{64}$/.test(info.tree)) return null;
      for (const name of id ? ["model.int8.onnx", "tokens.txt"] : [binary]) {
        const file = owned(writer, join(root, name));
        if (!file?.isFile() || !file.size || file.nlink !== 1 || (!id && !(file.mode & 0o100))) return null;
      }
      if (verify && fingerprint(writer, root, !id) !== info.tree) return null;
      return root;
    } catch { return null; }
  }
  async function install(id: LocalAsrModelId | undefined, download: Download, signal: AbortSignal, progress: Progress) {
    const { dir, asset } = slot(id);
    if (!asset) throw Error("unsupported_platform");
    const url = new URL(asset.url);
    if (!/^[\da-f]{64}$/.test(asset.sha256) || url.username || url.password || url.hash || url.search ||
        (fixture ? url.protocol !== "http:" || url.hostname !== "127.0.0.1" : !asset.url.startsWith("https://github.com/k2-fsa/sherpa-onnx/releases/download/"))) unsafe();
    assertWriter(writer); privateDirectory(dirname(dir));
    const stage = mkdtempSync(join(base, ".staging-"));
    try {
      const source = join(stage, "download"), next = join(stage, "slot"), out = id ? next : join(next, pins.version);
      privateDirectory(out);
      await downloadAsset({ url: asset.url, integrity: `sha256-${Buffer.from(asset.sha256, "hex").toString("base64")}` }, source, download, signal, progress);
      try { await unpack(source, out, !id, signal); } catch { signal.throwIfAborted(); unsafe(); }
      syncPointer(join(next, "current.json"), { version: pins.version, sha256: asset.sha256, tree: fingerprint(writer, out, !id) });
      signal.throwIfAborted();
      const prior = owned(writer, dir), backup = join(stage, randomUUID());
      if (prior) renameSync(dir, backup);
      try { renameSync(next, dir); } catch (error) { if (prior) renameSync(backup, dir); throw error; }
    } finally { rmSync(stage, { recursive: true, force: true }); }
  }
  return {
    supported: !!runtime,
    describe: () => modelIds.map(id => {
      const { name, description, sizeMb } = pins.models[id];
      return { id, name, description, sizeMb, installed: !!locate(false, id) };
    }),
    locateRuntime(verify = true) {
      const root = locate(verify);
      return !root ? null : { binPath: join(root, binary), libDir: join(root, "lib") };
    },
    locateModel(id: LocalAsrModelId, verify = true) {
      const root = locate(verify, id);
      return !root ? null : { modelPath: join(root, "model.int8.onnx"), tokensPath: join(root, "tokens.txt") };
    },
    installRuntime: (download: Download, signal: AbortSignal, progress: Progress) => install(undefined, download, signal, progress),
    installModel: (id: LocalAsrModelId, download: Download, signal: AbortSignal, progress: Progress) => install(id, download, signal, progress),
    uninstall(id?: LocalAsrModelId) {
      const dir = id === undefined ? base : slot(id).dir;
      if (owned(writer, dir)) rmSync(dir, { recursive: true });
    },
  };
}

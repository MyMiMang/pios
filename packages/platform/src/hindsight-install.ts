import { createHash, randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PRODUCT_MANIFEST as product, type HindsightConfig, type InstallProgress } from "../../contracts/src/index.ts";
import { downloadAsset, executable, owned } from "./managed-install.ts";
import { unpack } from "./managed-archive.ts";
import { unpackZip } from "./managed-zip.ts";
import { privateDirectory, removePrivateTempDir } from "./root.ts";
import { valid, type HindsightStore } from "./hindsight-store.ts";
import { indices, sources, type HindsightHttp } from "./hindsight-http.ts";
import { modelPath, privateEnv, runArgs, runUv } from "./hindsight-process.ts";
import pins from "./hindsight-releases.json" with { type: "json" };

type Pin = typeof pins.assets[keyof typeof pins.assets];
export type HindsightFixture = Readonly<{ origin: string; release: Pin; healthMs?: number }>;
export const projectText = `[project]
name = "pios-hindsight"
version = "0.0.0"
requires-python = ">=3.11,<3.14"
dependencies = [
  "hindsight-embed==1.3.0",
  "hindsight-api-slim[local-onnx,embedded-db]==1.3.0",
  "flashrank==0.2.10",
  "openai>=2.0,<3.0",
]
[tool.uv]
package = false
exclude-newer = "2026-12-02T00:00:00Z"
`;
const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const fingerprint = sha(projectText + "3.12\n" + pins.version);
const bin = process.platform === "win32" ? "uv.exe" : "uv";
const fetchModels = `import os, pathlib
from huggingface_hub import snapshot_download, hf_hub_download
dest = pathlib.Path(os.environ["PIOS_ONNX"])
snapshot_download(repo_id=os.environ["PIOS_EMBEDDING"], local_dir=str(dest),
    allow_patterns=["*.json","*.txt","*.model","onnx/model.onnx","onnx/model.onnx*","onnx/*.data"])
if not (dest / "onnx" / "model.onnx").is_file() or any(p.is_symlink() for p in dest.rglob("*")):
    raise ValueError("Invalid local snapshot")
name = os.environ["PIOS_RERANKER"]
if name != "off":
    hf_hub_download(repo_id="prithivida/flashrank",filename=name+".zip",local_dir=os.environ["PIOS_ARCHIVE"])
`;
const maxScanEntries = 16000;
const progressPollMs = 600;
function safeStat(path: string) {
  try {
    const st = lstatSync(path);
    return st.isSymbolicLink() ? null : st;
  } catch { return null; }
}
function measureTrees(roots: readonly string[], stageDir?: string) {
  let bytes = 0, seen = 0;
  const stack: string[] = [];
  if (stageDir && safeStat(stageDir)?.isDirectory()) {
    try {
      for (const entry of readdirSync(stageDir, { withFileTypes: true })) {
        if (seen++ >= maxScanEntries) return bytes;
        if (entry.isSymbolicLink() || !entry.isFile()) continue;
        if (!entry.name.endsWith(".zip") && !entry.name.endsWith(".incomplete")) continue;
        const st = safeStat(join(stageDir, entry.name));
        if (st?.isFile()) bytes += st.size;
      }
    } catch { /* Stage files may change during concurrent writes. */ }
  }
  for (const dir of roots) {
    const st = safeStat(dir);
    if (!st) continue;
    if (st.isFile()) bytes += st.size;
    else if (st.isDirectory()) stack.push(dir);
  }
  while (stack.length && seen < maxScanEntries) {
    const dir = stack.pop()!;
    if (!safeStat(dir)?.isDirectory()) continue;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); }
    catch { continue; }
    for (const entry of entries) {
      if (seen++ >= maxScanEntries) break;
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { stack.push(full); continue; }
      if (!entry.isFile()) continue;
      const st = safeStat(full);
      if (st?.isFile()) bytes += st.size;
    }
  }
  return bytes;
}

export function hindsightInstaller(store: HindsightStore, fixture?: HindsightFixture) {
  const { writer, root } = store;
  const key = process.platform + "-" + process.arch;
  const offline = process.env[product.envPrefix + "OFFLINE"] === "1";
  if (fixture) valid(store.test && offline && new URL(fixture.origin).hostname === product.host &&
    new URL(fixture.origin).protocol === "http:" && new URL(fixture.origin).origin === fixture.origin, "denied");
  const pin = fixture?.release ?? (Object.hasOwn(pins.assets, key) ? pins.assets[key as keyof typeof pins.assets] : null);
  const uv = join(root, "uv", pins.version, bin), project = join(root, "project");
  const isFile = (file: string) => {
    const st = owned(writer, file);
    return !!st?.isFile() && st.size > 0;
  };
  function binary(verify = true) {
    const pointer = store.load("uv/current.json");
    if (!pin || !pointer) return null;
    valid(typeof pointer === "object" && "version" in pointer && pointer.version === pins.version &&
      "instance" in pointer && pointer.instance === store.instance && "hash" in pointer && "pin" in pointer &&
      (pointer.pin === pin.sha256 || pointer.pin === pin.wheelSha256));
    executable(writer, uv);
    if (verify) valid(pointer.hash === sha(readFileSync(uv)), "integrity_mismatch");
    return uv;
  }
  function ready(c: HindsightConfig) {
    const uvInstalled = !!binary(false);
    const envInstalled = isFile(join(project, ".pios-installed")) &&
      readFileSync(join(project, ".pios-installed"), "utf8") === fingerprint &&
      isFile(join(project, "pyproject.toml")) && readFileSync(join(project, "pyproject.toml"), "utf8") === projectText &&
      isFile(join(project, ".python-version")) && readFileSync(join(project, ".python-version"), "utf8") === "3.12\n" &&
      isFile(join(project, ".venv", process.platform === "win32" ? "Scripts/hindsight-embed.exe" : "bin/hindsight-embed"));
    const embeddingReady = isFile(join(modelPath(store,c), "onnx", "model.onnx"));
    const dir = join(root, "models", "flashrank", c.reranker);
    const rerankerReady = c.reranker === "off" || (!!owned(writer, dir)?.isDirectory() &&
      readdirSync(dir).some(file => file.endsWith(".onnx") && isFile(join(dir, file))));
    const installed = uvInstalled && envInstalled && embeddingReady && rerankerReady;
    return { installed, uvInstalled, envInstalled, embeddingReady, rerankerReady };
  }
  async function install(c: HindsightConfig, http: HindsightHttp, proxy: string | null, signal: AbortSignal,
    report: (detail: string, progress: InstallProgress) => void) {
    valid(pin, "unsupported_platform");
    valid(!offline || fixture, "denied");
    const nonce = randomBytes(16).toString("hex");
    const stage = join(store.directory(), ".install-" + nonce);
    mkdirSync(stage, { mode: 0o700 });
    const stamp = privateDirectory(stage);
    async function watch(detail: string, measure: () => number, base: number,
      state: { best: number }, run: () => Promise<void>) {
      report(detail, { phase: "downloading", downloadedBytes: state.best, totalBytes: null });
      const sample = () => {
        if (signal.aborted) return;
        const delta = Math.max(0, measure() - base);
        if (delta > state.best) {
          state.best = delta;
          report(detail, { phase: "downloading", downloadedBytes: state.best, totalBytes: null });
        }
      };
      const timer = setInterval(sample, progressPollMs);
      timer.unref();
      try {
        await run();
        sample();
      } finally {
        clearInterval(timer);
      }
    }
    try {
      if (!binary()) {
        const file = join(stage, "source"), dest = join(stage, "payload");
        const fetch = async (url: string, digest: string) => {
          valid(/^[a-f0-9]{64}$/.test(digest));
          const integrity = "sha256-" + Buffer.from(digest, "hex").toString("base64");
          await downloadAsset({ url, integrity }, file, http.download(signal), signal, p => report("uv " + pins.version, p));
        };
        let wheel = false;
        const fallback = (error: unknown) => {
          signal.throwIfAborted();
          if (!(error instanceof Error && ["transport_failed","request_timeout","provider_rejected"].includes(error.message)))
            throw error;
        };
        try { await fetch(pin.url, pin.sha256); }
        catch (error) {
          fallback(error);
          for (const index of fixture ? [fixture.origin + "/simple"] : sources(c.mirror)) {
            try { await fetch(await http.wheel(index, pin.wheel, signal), pin.wheelSha256); wheel = true; break; }
            catch (err) { fallback(err); }
          }
          if (!wheel) throw error;
        }
        const entry = wheel ? "uv-" + pins.version + ".data/scripts/" + bin : pin.entry;
        try {
          if (wheel || pin.url.endsWith(".zip")) await unpackZip(file, dest, entry, signal);
          else await unpack(file, join(stage, "tar"), dest, entry, signal);
        } catch { signal.throwIfAborted(); throw Error("unsafe_archive"); }
        const raw = join(dest, entry);
        valid(isFile(raw));
        chmodSync(raw, 0o700);
        const hash = sha(readFileSync(raw));
        signal.throwIfAborted();
        store.directory("uv", pins.version);
        valid(!owned(writer, uv));
        renameSync(raw, uv);
        try { store.save("uv/current.json", { instance: store.instance, hash, version: pins.version,
          pin: wheel ? pin.wheelSha256 : pin.sha256 }); }
        catch (error) { renameSync(uv, raw); throw error; }
      }
      const runner = binary();
      valid(runner);
      const marker = join(store.directory("project"), ".pios-installed");
      if (owned(writer, marker, true)) rmSync(marker);
      const write = (name: string, content: string) => {
        const path = join(project, name);
        const prev = owned(writer, path, true);
        valid(!prev || prev.isFile());
        const temp = join(stage, name);
        writeFileSync(temp, content, { mode: 0o600, flag: "wx", flush: true });
        renameSync(temp, path);
      };
      write("pyproject.toml", projectText);
      write(".python-version", "3.12\n");
      for (const file of ["uv.lock", ".venv"]) owned(writer, join(project,file));
      // Never expose an unfinished snapshot at the runtime path (even if model.onnx was the first file).
      const snapshot = join(stage, "snapshot");
      privateDirectory(snapshot);
      const measureEnv = () => measureTrees([join(project, ".venv"), join(root, "python"), join(root, "uv-cache")]);
      const measureModels = () => measureTrees([snapshot, join(stage, ".cache"), join(root, "models", "hf")], stage);
      const envBase = measureEnv();
      const envProgress = { best: 0 }, modelProgress = { best: 0 };
      let modelsBase: number | undefined;
      const modes = c.mirror === "auto" ? [false, true] : [c.mirror === "china"];
      let envSynced = false;
      for (const china of modes) {
        let syncedEnv: ReturnType<typeof privateEnv> | undefined;
        try {
          if (!envSynced) {
            const syncMirrors = china ? indices.slice(1) : [indices[0]];
            for (const [i, index] of syncMirrors.entries()) {
              signal.throwIfAborted();
              const lock = join(project, "uv.lock"), lockStat = owned(writer, lock, true);
              if (lockStat) {
                valid(lockStat.isFile());
                rmSync(lock, { force: true, maxRetries: 5, retryDelay: 50 });
              }
              const env = privateEnv(store, c, proxy, china, index);
              try {
                await watch("正在安装隔离 Python 环境", measureEnv, envBase, envProgress,
                  () => runUv(store, runner, env, ["sync", "--directory", project, "--no-progress"], signal, 1800000, undefined, "sync"));
                syncedEnv = env;
                break;
              } catch (error) {
                signal.throwIfAborted();
                if (i + 1 >= syncMirrors.length || !(error instanceof Error) ||
                  !["unavailable", "request_timeout"].includes(error.message)) throw error;
              }
            }
            write(".pios-installed", fingerprint);
            envSynced = true;
          }
          const env = syncedEnv ?? privateEnv(store, c, proxy, china);
          modelsBase ??= measureModels();
          await watch("正在下载本地向量模型和重排器", measureModels, modelsBase, modelProgress,
            () => runUv(store, runner, { ...env, PIOS_ARCHIVE: stage, PIOS_ONNX: snapshot },
              runArgs(project, "python", "-I", "-c", fetchModels), signal, 3600000, undefined, "models"));
          break;
        } catch (err) {
          signal.throwIfAborted();
          if (china || c.mirror !== "auto" || !(err instanceof Error) ||
            !["unavailable","request_timeout"].includes(err.message)) throw err;
        }
      }
      const lastDownloaded = modelProgress.best;
      valid(isFile(join(snapshot, "onnx", "model.onnx")), "not_installed");
      const replacements = [[snapshot, modelPath(store,c)]] as [string, string][];
      if (c.reranker !== "off") {
        report("正在解压本地重排器", { phase: "extracting", downloadedBytes: lastDownloaded, totalBytes: null });
        const zip = join(stage, c.reranker + ".zip"), payload = join(stage, "rank");
        valid(isFile(zip) && owned(writer, zip)!.size <= 384 * 1024 * 1024, "unsafe_archive");
        try { await unpackZip(zip, payload, name => name.startsWith(c.reranker + "/") && name.endsWith(".onnx"), signal); }
        catch { signal.throwIfAborted(); throw Error("unsafe_archive"); }
        const dest = join(root, "models","flashrank", c.reranker);
        replacements.push([join(payload, c.reranker), dest]);
      }
      signal.throwIfAborted();
      const undo: (() => void)[] = [];
      try {
        for (const [source, dest] of replacements) {
          const old = owned(writer, dest, true);
          valid(!old || old.isDirectory());
          if (old) {
            const prev = join(stage, "previous-" + undo.length);
            renameSync(dest, prev);
            undo.push(() => renameSync(prev, dest));
          }
          renameSync(source, dest);
          undo.push(() => renameSync(dest, source));
        }
        valid(ready(c).installed, "not_installed");
      } catch (err) {
        for (const restore of undo.reverse()) restore();
        throw err;
      }
      report("安装完成", { phase: "ready", downloadedBytes: 0, totalBytes: null });
    } finally {
      removePrivateTempDir(stage, stamp, () => {
        const current = owned(writer, stage, true);
        valid(current?.isDirectory() && current.dev === stamp.dev && current.ino === stamp.ino);
      });
    }
  }
  return { ready, binary, install, project };
}
export type Installer = ReturnType<typeof hindsightInstaller>;

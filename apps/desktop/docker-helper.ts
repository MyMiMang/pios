import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, renameSync, type Stats } from "node:fs";
import { open as openFile, rm } from "node:fs/promises";
import { join, win32 } from "node:path";
import { promisify } from "node:util";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { DesktopRuntimeInstallPhase, DesktopRuntimeStatusView } from "../../packages/contracts/src/index.ts";
import { assertWriter, entry, verifyChain, windowsSystemEnv, type Writer } from "../../packages/platform/src/index.ts";
import { desktopBinary, windowsInstallRoots } from "../../packages/platform/src/containers.ts";
import { privateDirectory } from "../../packages/platform/src/root.ts";
import { windowsSystemRoot } from "../../packages/platform/src/hindsight-store.ts";
import { RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";

const downloadPageUrl = "https://www.docker.com/products/docker-desktop/";
const windowsOpen = String.raw`
$ErrorActionPreference = "Stop"
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:PIOS_DOCKER_TARGET_B64))
$psi = [Diagnostics.ProcessStartInfo]::new($p)
$psi.UseShellExecute = $true
[void][Diagnostics.Process]::Start($psi)
`;

type Launch = (target: string, kind: "client" | "installer") => Promise<void>;
type Fixture = Readonly<{
  platform: NodeJS.Platform; arch: string; env?: NodeJS.ProcessEnv;
  exists: (path: string) => boolean; resolveCli?: (path: string) => string; launch: Launch; url?: string; minBytes?: number;
}>;
const launch: Launch = async (target, kind) => {
  if (process.platform === "win32" && kind === "installer") {
    const root = windowsSystemRoot();
    const env = windowsSystemEnv(root, { PIOS_DOCKER_TARGET_B64: Buffer.from(target).toString("base64") });
    await promisify(execFile)(win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None", "-EncodedCommand",
        Buffer.from(windowsOpen, "utf16le").toString("base64")], { env, windowsHide: true, shell: false, timeout: 30_000 });
    return;
  }
  const mac = process.platform === "darwin";
  await new Promise<void>((resolve, reject) => {
    const child = spawn(mac ? "/usr/bin/open" : target, mac ? kind === "client" ? ["-a", target] : [target] : [],
      { detached: true, stdio: "ignore", shell: false });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
};
function unavailable(detail: string): never {
  throw new CompanyError("unavailable", detail, { userDetail: detail });
}
function diagnostic(error: unknown, opening: boolean) {
  if (opening) return "无法打开安装向导，请检查系统授权或前往官网下载。";
  if (!(error instanceof RuntimeError)) return "无法保存安装包，请检查磁盘空间和目录权限。";
  if (error.reason === "invalid_installer") return "安装包大小或格式校验失败，请重新下载。";
  if (error.code === "proxy_unavailable") return "固定代理不可用，请检查代理配置后重试。";
  if (error.code === "request_timeout") return "下载 Docker Desktop 超时，请检查网络或切换固定代理后重试。";
  return "下载失败或地址不受信任，请检查网络或前往官网手动安装。";
}
export function createDockerHelper({ writer, runtime, fixture }: {
  writer: Writer; runtime: Pick<Runtime, "dockerDownload">; fixture?: Fixture;
}) {
  const offline = process.env.PIOS_OFFLINE === "1";
  if (fixture && !offline) throw new CompanyError("denied", "仅离线测试允许模拟环境");
  const platform = fixture?.platform ?? process.platform, arch = fixture?.arch ?? process.arch;
  const mac = platform === "darwin", supported = mac ? arch === "arm64" || arch === "x64" : platform === "win32" && arch === "x64";
  const name = mac ? "DockerDesktop.dmg" : "DockerDesktopInstaller.exe";
  const url = mac ? `https://desktop.docker.com/mac/main/${arch === "arm64" ? "arm64" : "amd64"}/Docker.dmg` :
    "https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe";
  const launched = mac ? "已打开 Docker Desktop 安装镜像，请将其拖入应用程序并打开运行，完成后点击「重新检查」即可。" :
    "已打开 Docker Desktop 官方安装向导，请按系统提示完成授权与安装（如首次启用 WSL2 需重启电脑）；装好并打开 Docker Desktop 同意协议后，点击「重新检查」即可。";
  const stop = new AbortController();
  const openTarget = fixture?.launch ?? launch;
  let task: Promise<void> | undefined, currentAbort: AbortController | undefined;
  let phase: DesktopRuntimeInstallPhase | null = null, downloadedBytes = 0, totalBytes: number | null = null;
  let lastError: string | null = null;
  function detect() {
    if (!supported || (offline && !fixture)) return { gui: undefined, runtimeName: null };
    const exists = fixture?.exists ?? existsSync, env = fixture ? fixture.env ?? {} : process.env;
    const cli = desktopBinary(platform, fixture?.exists, env);
    let gui: string | undefined;
    if (mac) {
      const docker = "/Applications/Docker.app", orb = "/Applications/OrbStack.app";
      let resolved = cli;
      if (cli) {
        try { resolved = fixture ? fixture.resolveCli?.(cli) ?? cli : realpathSync.native(cli); }
        catch { /* CLI disappeared after detection; use the fixed app locations. */ }
      }
      const apps = resolved?.startsWith(orb + "/") ? [orb, docker] : [docker, orb];
      gui = apps.find(exists);
    } else {
      const roots = [...windowsInstallRoots(env), "C:\\Program Files", "D:\\Program Files", "E:\\Program Files", "C:\\", "D:\\", "E:\\"];
      gui = roots.flatMap(r => [win32.join(r, "Docker", "Docker", "Docker Desktop.exe"), win32.join(r, "Docker", "Docker Desktop.exe")]).find(exists);
    }
    return { gui, runtimeName: gui ? gui === "/Applications/OrbStack.app" ? "OrbStack" : "Docker Desktop" : cli ? "Docker" : null };
  }
  function status(): DesktopRuntimeStatusView {
    const { gui, runtimeName } = detect(), installed = !!runtimeName;
    const state = !supported ? "unsupported" : phase === "downloading" || phase === "launching" ? "installing" :
      installed ? "installed" : "not_installed";
    const detail = !supported ? "当前平台或架构不支持自动安装，请查看 Docker 官网。" :
      phase === "downloading" ? "正在下载 Docker Desktop 官方安装包。" : phase === "launching" ? "正在打开安装向导。" :
      lastError ?? (installed ? `已检测到 ${runtimeName}。` : phase === "launched" ? launched : "未检测到 Docker Desktop，请先安装。");
    return { platform, state, installed, runtimeName, canOpenApp: !!gui, downloadPageUrl,
      installPhase: phase, downloadedBytes, totalBytes, detail, lastError };
  }
  function checkEnabled() {
    if (!supported || stop.signal.aborted || (offline && !fixture)) unavailable("当前环境不支持自动安装或打开 Docker Desktop。");
  }
  async function download(factory: ReturnType<Runtime["dockerDownload"]>, signal: AbortSignal) {
    const dir = join(writer.root, "tmp"), file = join(dir, name), part = file + "." + randomUUID() + ".part";
    const min = fixture?.minBytes ?? 50 * 1024 * 1024, max = 1536 * 1024 * 1024;
    const invalid = new RuntimeError("invalid_installer", "denied");
    signal.throwIfAborted(); assertWriter(writer); privateDirectory(dir);
    const handle = await openFile(part, "wx+", 0o600);
    let stamp: Stats | undefined, st: Stats, pending = true;
    try {
      try {
        stamp = await handle.stat();
        await factory(signal)(fixture?.url ?? url, async (stream, total, active) => {
          totalBytes = total;
          if (total !== null && (!Number.isSafeInteger(total) || total < min || total > max)) throw invalid;
          for await (const chunk of stream) {
            active.throwIfAborted();
            if (!Buffer.isBuffer(chunk) || downloadedBytes + chunk.length > max) throw invalid;
            await handle.writeFile(chunk);
            downloadedBytes += chunk.length;
          }
          if (downloadedBytes < min || (total !== null && downloadedBytes !== total)) throw invalid;
        });
        await handle.sync();
        st = await handle.stat();
        if (st.size !== downloadedBytes || st.size < (mac ? 512 : 2) || st.nlink !== 1) throw invalid;
        const magic = Buffer.alloc(mac ? 4 : 2);
        const { bytesRead } = await handle.read(magic, 0, magic.length, mac ? st.size - 512 : 0);
        if (bytesRead !== magic.length || !magic.equals(Buffer.from(mac ? "koly" : "MZ"))) throw invalid;
      } finally { await handle.close(); }
      function check(path: string) {
        signal.throwIfAborted(); assertWriter(writer); verifyChain(path);
        const now = entry(path);
        if (!now?.isFile() || now.dev !== st.dev || now.ino !== st.ino || now.size !== st.size || now.mtimeMs !== st.mtimeMs) throw invalid;
      }
      check(part); verifyChain(file);
      if (entry(file)?.isDirectory()) throw invalid;
      // Commit and change phase without yielding between the final cancellation check and launch.
      renameSync(part, file);
      pending = false;
      check(file);
      phase = "launching";
      await openTarget(file, "installer");
      phase = "launched";
    } finally {
      if (pending && stamp) {
        assertWriter(writer); verifyChain(part);
        const now = entry(part);
        if (now && (!now.isFile() || now.dev !== stamp.dev || now.ino !== stamp.ino)) throw invalid;
        if (now) await rm(part, { force: true });
      }
    }
  }
  async function install(proxyId?: string | null) {
    checkEnabled();
    if (task) return status();
    const factory = runtime.dockerDownload(proxyId);
    currentAbort = new AbortController();
    const signal = AbortSignal.any([stop.signal, currentAbort.signal]);
    phase = "downloading"; downloadedBytes = 0; totalBytes = lastError = null;
    task = Promise.resolve().then(() => download(factory, signal)).catch(error => {
      if (signal.aborted && error === signal.reason) { phase = null; downloadedBytes = 0; totalBytes = lastError = null; }
      else { lastError = diagnostic(error, phase === "launching"); phase = "error"; }
    }).finally(() => { task = undefined; currentAbort = undefined; });
    return status();
  }
  async function cancel() {
    if (phase !== "downloading" || !task) return status();
    currentAbort?.abort();
    await task;
    if (lastError) return status();
    return { ...status(), detail: "已取消下载，需要时可重新点击安装。" };
  }
  async function open() {
    checkEnabled();
    const { gui, runtimeName } = detect();
    if (!gui) unavailable("没有找到可打开的客户端，请手动启动 Docker Desktop 后重新检查。");
    try { await openTarget(gui, "client"); }
    catch { unavailable(`未能打开 ${runtimeName}，请手动启动后重新检查。`); }
    return { ...status(), detail: `已尝试打开 ${runtimeName ?? "Docker Desktop"}，请等待其启动就绪后点击「重新检查」。` };
  }
  return { status, install, cancel, open, async close() { stop.abort(); await task; } };
}
export type DockerHelper = ReturnType<typeof createDockerHelper>;

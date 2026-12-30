import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, renameSync, type Stats } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join, win32 } from "node:path";
import { promisify } from "node:util";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { TailscaleStatusView, TailscaleInstallPhase } from "../../packages/contracts/src/index.ts";
import { assertWriter, entry, verifyChain, windowsSystemEnv, type Writer } from "../../packages/platform/src/index.ts";
import { privateDirectory } from "../../packages/platform/src/root.ts";
import { windowsSystemRoot } from "../../packages/platform/src/hindsight-store.ts";
import { windowsInstallRoots } from "../../packages/platform/src/containers.ts";
import { RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";
import { findTailscaleIpv4, isTailscaleIpv4 } from "./remote-network.ts";

const runFile = promisify(execFile);
const macApp = "/Applications/Tailscale.app";
const pkg = "Tailscale-latest-macos.pkg", exe = "tailscale-setup-latest.exe";
const launched = "已打开 Tailscale 官方安装向导，请按系统提示完成安装与账号登录，完成后点击「重新检测」。";
const downloadHint = "请切换固定代理重试，或打开官方下载页手动安装。";
// Only language primitives and .NET BCL: no PowerShell module discovery.
const windowsOpen = String.raw`
$ErrorActionPreference = "Stop"
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:PIOS_TS_TARGET_B64))
$psi = [Diagnostics.ProcessStartInfo]::new($p)
$psi.UseShellExecute = $true
[void][Diagnostics.Process]::Start($psi)
`;

type OpenKind = "installer" | "browser" | "client";
type Fixture = Readonly<{
  platform: NodeJS.Platform; env?: NodeJS.ProcessEnv; exists: (file: string) => boolean;
  ipv4: () => string | null; cli: (path: string) => Promise<string>;
  launch: (target: string, kind: OpenKind) => Promise<void>; url?: string;
}>;
function unavailable(detail: string): never {
  throw new CompanyError("unavailable", detail, { userDetail: detail });
}
function binaries(os: NodeJS.Platform, env: NodeJS.ProcessEnv, exists: Fixture["exists"]) {
  if (os === "darwin") return {
    cli: [macApp + "/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"].find(exists),
    gui: exists(macApp) ? macApp : undefined,
  };
  if (os !== "win32") return {};
  const roots = [...new Set([...windowsInstallRoots(env), "C:\\Program Files", "D:\\Program Files", "E:\\Program Files"].map(root => win32.normalize(root)))];
  const locate = (file: string) => roots.map(root => win32.join(root, "Tailscale", file)).find(exists);
  return { cli: locate("tailscale.exe"), gui: locate("tailscale-ipn.exe") };
}
function authUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2048 || /[\s\\#\p{Cc}]/u.test(value) ||
      !/^https:\/\/login\.tailscale\.com\//i.test(value)) return null;
  try { return new URL(value).href; } catch { return null; }
}
async function launch(target: string, kind: OpenKind) {
  if (process.platform === "win32" && kind !== "client") {
    const root = windowsSystemRoot();
    const env = windowsSystemEnv(root, { PIOS_TS_TARGET_B64: Buffer.from(target, "utf8").toString("base64") });
    await runFile(win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None", "-EncodedCommand",
        Buffer.from(windowsOpen, "utf16le").toString("base64")], { env, windowsHide: true, shell: false, timeout: 30_000 });
    return;
  }
  const mac = process.platform === "darwin";
  const args = mac ? kind === "client" ? ["-a", target] : [target] : [];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(mac ? "/usr/bin/open" : target, args, { stdio: "ignore", detached: true, shell: false });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}
function installError(error: unknown, opening: boolean) {
  if (opening) return "无法打开系统安装向导，请确认系统权限或打开官方下载页手动安装。";
  if (error instanceof RuntimeError) {
    if (error.code === "proxy_unavailable") return "固定代理不可用。" + downloadHint;
    if (error.code === "request_timeout") return "下载安装包超时。" + downloadHint;
    if (error.reason === "invalid_installer") return "安装包大小或格式校验失败。" + downloadHint;
    return "网络请求失败或下载地址不受信任。" + downloadHint;
  }
  return "无法保存安装包，请检查磁盘空间和目录权限，或打开官方下载页。";
}
export function createTailscaleHelper({ writer, runtime, fixture }: {
  writer: Writer; runtime: Pick<Runtime, "tailscaleDownload">; fixture?: Fixture;
}) {
  const offline = process.env.PIOS_OFFLINE === "1";
  if (fixture && !offline) throw new CompanyError("denied", "仅离线测试允许模拟环境");
  const platform = fixture?.platform ?? process.platform, mac = platform === "darwin";
  const supported = mac || platform === "win32";
  const downloadPageUrl = "https://tailscale.com/download" + (mac ? "/mac" : supported ? "/windows" : "");
  const paths = () => binaries(platform, fixture ? fixture.env ?? {} : process.env, fixture?.exists ?? existsSync);
  const openTarget = fixture?.launch ?? launch;
  const stop = new AbortController();
  let phase: TailscaleInstallPhase | null = null, downloadedBytes = 0, totalBytes: number | null = null;
  let lastError: string | null = null, task: Promise<void> | undefined, currentAbort: AbortController | undefined;
  const busy = () => phase === "downloading" || phase === "launching";
  function view(): TailscaleStatusView {
    const { cli, gui } = paths();
    return { platform, installed: !!(gui || cli), running: false, ipv4: null, authUrl: null, version: null,
      state: !supported ? "unsupported" : busy() ? "installing" : gui || cli ? "needs_login" : "not_installed",
      downloadPageUrl, installPhase: phase, downloadedBytes, totalBytes, lastError,
      detail: !supported ? "当前系统请从官方下载页安装 Tailscale。" : phase === "downloading" ? "正在下载 Tailscale 官方安装包。" :
        phase === "launching" ? "正在打开安装向导。" : phase === "launched" ? launched : lastError ??
        (gui || cli ? "请打开 Tailscale 客户端，登录账号并连接。" : "未检测到 Tailscale，请先安装。") };
  }
  async function status(): Promise<TailscaleStatusView> {
    if (!supported || busy()) return view();
    const nic = fixture ? fixture.ipv4() : findTailscaleIpv4();
    const { cli } = paths();
    let data: Record<string, unknown> = {};
    if (cli && (fixture || !offline)) {
      try {
        const raw = fixture ? await fixture.cli(cli) : (await runFile(cli, ["status", "--json"], {
          timeout: 3000, windowsHide: true, maxBuffer: 256 * 1024, shell: false, signal: stop.signal,
        })).stdout;
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
      } catch { /* A network interface can still confirm connectivity when the CLI is unavailable. */ }
    }
    const base = view();
    if (busy()) return base;
    const ip = Array.isArray(data.TailscaleIPs) ? data.TailscaleIPs.find(isTailscaleIpv4) : undefined;
    const ipv4 = ip ?? (isTailscaleIpv4(nic) ? nic : null);
    const running = data.BackendState === "Running" || (typeof data.BackendState !== "string" && isTailscaleIpv4(nic));
    const version = typeof data.Version === "string" ? data.Version.match(/^\d+(?:\.\d+)+(?:[-+][a-zA-Z0-9.-]+)?/)?.[0]?.slice(0, 32) ?? null : null;
    if (ipv4 && running) {
      phase = lastError = null;
      return { ...base, state: "connected", installed: true, running, ipv4, version, installPhase: null, lastError: null,
        detail: "Tailscale 已连接。" };
    }
    return { ...base, ipv4, running, version, authUrl: authUrl(data.AuthURL) };
  }
  function requireEnabled() {
    if (!supported || stop.signal.aborted) unavailable("当前环境不支持自动安装或打开 Tailscale。");
    if (!fixture && offline) unavailable("离线模式不允许下载安装包或打开客户端。");
  }
  async function login(): Promise<TailscaleStatusView> {
    const current = await status();
    if (current.state === "connected" || busy()) return current;
    requireEnabled();
    const { gui } = paths();
    const targets: Promise<void>[] = [];
    if (current.authUrl) targets.push(openTarget(current.authUrl, "browser"));
    if (gui) targets.push(openTarget(gui, "client"));
    if (!targets.length) return { ...current, detail: current.installed ? "请在 Tailscale 客户端中登录后重新检测。" : current.detail };
    const results = await Promise.allSettled(targets);
    const opened = results.filter(r => r.status === "fulfilled").length;
    if (!opened) unavailable("未能打开 Tailscale，请手动启动客户端登录。");
    const latest = await status();
    if (latest.state === "connected") return latest;
    const what = opened === 2 ? "客户端与登录页面" : current.authUrl && results[0]?.status === "fulfilled" ? "登录页面" : "客户端";
    return { ...latest, detail: `已打开 Tailscale ${what}，完成账号登录后点击「重新检测」即可自动接通。` };
  }
  async function download(factory: ReturnType<Runtime["tailscaleDownload"]>, signal: AbortSignal) {
    const dir = join(writer.root, "tmp"), name = mac ? pkg : exe, file = join(dir, name);
    const part = file + "." + randomUUID() + ".part";
    const min = mac ? 1048576 : 102400, max = mac ? 128 * 1048576 : 64 * 1048576;
    const magic = Buffer.from(mac ? "xar!" : "MZ");
    const invalidFile = new RuntimeError("invalid_installer", "denied");
    signal.throwIfAborted();
    assertWriter(writer);
    privateDirectory(dir);
    const handle = await open(part, "wx", 0o600);
    let stamp: Stats | undefined, pending = true;
    let st: Stats;
    try {
      try {
        stamp = await handle.stat();
        await factory(signal)(fixture?.url ?? "https://pkgs.tailscale.com/stable/" + name, async (stream, total, active) => {
          totalBytes = total;
          if (total !== null && (!Number.isSafeInteger(total) || total < min || total > max)) throw invalidFile;
          for await (const chunk of stream) {
            active.throwIfAborted();
            if (!Buffer.isBuffer(chunk)) throw invalidFile;
            if (downloadedBytes + chunk.length > max) throw invalidFile;
            const offset = downloadedBytes;
            if (offset < magic.length && !magic.subarray(offset, offset + chunk.length).equals(chunk.subarray(0, magic.length - offset))) throw invalidFile;
            await handle.writeFile(chunk);
            downloadedBytes += chunk.length;
          }
          if (downloadedBytes < min || (total !== null && downloadedBytes !== total)) throw invalidFile;
        });
        await handle.sync();
        st = await handle.stat();
        if (st.size !== downloadedBytes || st.size < min || st.nlink !== 1) throw invalidFile;
      } finally { await handle.close(); }
      const sameFile = (path: string) => {
        const current = entry(path);
        return current?.isFile() && current.dev === st.dev && current.ino === st.ino &&
          current.size === st.size && current.mtimeMs === st.mtimeMs;
      };
      signal.throwIfAborted();
      assertWriter(writer); verifyChain(part); verifyChain(file);
      if (!sameFile(part) || entry(file)?.isDirectory()) throw invalidFile;
      // Commit and change phase without yielding between the final cancellation check and launch.
      renameSync(part, file);
      pending = false;
      signal.throwIfAborted();
      verifyChain(file);
      if (!sameFile(file)) throw invalidFile;
      phase = "launching";
      await openTarget(file, "installer");
      phase = "launched";
    } finally {
      if (pending && stamp) {
        assertWriter(writer); verifyChain(part);
        const now = entry(part);
        if (now && (!now.isFile() || now.dev !== stamp.dev || now.ino !== stamp.ino)) throw invalidFile;
        if (now) await rm(part, { force: true });
      }
    }
  }
  async function install(proxyId?: string | null): Promise<TailscaleStatusView> {
    requireEnabled();
    if (task) return view();
    const factory = runtime.tailscaleDownload(proxyId);
    currentAbort = new AbortController();
    const signal = AbortSignal.any([stop.signal, currentAbort.signal]);
    phase = "downloading"; downloadedBytes = 0; totalBytes = lastError = null;
    task = Promise.resolve().then(() => download(factory, signal)).catch(error => {
      if (signal.aborted && error === signal.reason) { phase = null; downloadedBytes = 0; totalBytes = lastError = null; }
      else { lastError = installError(error, phase === "launching"); phase = "error"; }
    }).finally(() => { task = undefined; currentAbort = undefined; });
    return view();
  }
  async function cancel(): Promise<TailscaleStatusView> {
    if (phase !== "downloading" || !task) return status();
    currentAbort?.abort();
    await task;
    const latest = await status();
    if (latest.lastError || latest.state === "connected") return latest;
    return { ...latest, detail: "已取消下载，需要时可重新点击安装。" };
  }
  return { status, install, cancel, login, async close() { stop.abort(); await task; } };
}
export type TailscaleHelper = ReturnType<typeof createTailscaleHelper>;

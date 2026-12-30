import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { DesktopRuntimeStatusView, DesktopState, DesktopStatus, ProxyProfile } from "@pios/contracts";
import { createDemoDesktop } from "../apps/console/src/api/demo-desktop.ts";
import { createHostDesktop } from "../apps/console/src/api/host-desktop.ts";
import type { ConsolePlatform } from "../apps/console/src/api/platform.ts";

interface DockerSetupHarness {
  readonly renderDockerRow: (opts: {
    readonly desktopState: DesktopState; readonly runtimeSetup: DesktopRuntimeStatusView;
    readonly proxies?: readonly ProxyProfile[]; readonly platform?: ConsolePlatform; readonly runtimeError?: string;
  }) => string;
  readonly renderDesktopPanel: (opts: {
    readonly status: DesktopStatus; readonly runtimeSetup: DesktopRuntimeStatusView | null;
    readonly proxies?: readonly ProxyProfile[]; readonly platform?: ConsolePlatform; readonly runtimeError?: string;
  }) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-docker-setup-harness.tsx";
const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DockerSetupRow } from "/src/components/DockerSetupRow.tsx";
import { SettingsDesktopPanel } from "/src/components/SettingsDesktopPanel.tsx";

const noopAsync = async () => false;
const noopVoid = async () => {};

export const renderDockerRow = ({ desktopState, runtimeSetup, proxies = [], platform = "windows", runtimeError = "" }) =>
  renderToStaticMarkup(createElement(DockerSetupRow, {
    desktopState, runtimeSetup, proxies, platform, runtimeError,
    onInstall: noopAsync, onCancel: noopAsync, onOpenApp: noopAsync, onRecheck: noopVoid,
  }));

export const renderDesktopPanel = ({ status, runtimeSetup, proxies = [], platform = "windows", runtimeError = "" }) =>
  renderToStaticMarkup(createElement(SettingsDesktopPanel, {
    actions: {
      status, pending: null, uncertain: false, error: "", screen: 0,
      run: noopVoid, refresh: noopVoid, handleChanged: noopVoid,
      view: async () => { throw new Error("unused"); }, demo: false,
      autoStart: false, autoStartBusy: false, setAutoStart: noopVoid,
      runtimeSetup, runtimeBusy: null, runtimeError,
      refreshRuntimeSetup: async () => runtimeSetup,
      installRuntime: noopAsync, cancelRuntimeInstall: noopAsync, openRuntimeApp: noopAsync,
    },
    proxies, embedded: true, platform,
  }));
`;

let viteServer: ViteDevServer | null = null;
let harness: DockerSetupHarness | null = null;

before(async () => {
  viteServer = await createServer({
    root: consoleRoot, appType: "custom", logLevel: "error",
    optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "docker-setup-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  harness = await viteServer.ssrLoadModule(virtualId) as DockerSetupHarness;
});

after(async () => {
  await viteServer?.close();
  viteServer = null;
  harness = null;
});

function makeRuntime(patch: Partial<DesktopRuntimeStatusView> = {}): DesktopRuntimeStatusView {
  return {
    platform: "win32", state: "not_installed", installed: false, runtimeName: null, canOpenApp: false,
    downloadPageUrl: "https://www.docker.com/products/docker-desktop/", installPhase: null,
    downloadedBytes: 0, totalBytes: null, detail: "未检测到 Docker Desktop，请先安装。", lastError: null,
    ...patch,
  };
}

function makeDesktop(patch: Partial<DesktopStatus> = {}): DesktopStatus {
  return {
    state: "runtime_missing", detail: "未找到标准位置的 Docker 客户端", runtime: null, version: "1.0.0",
    operation: null, progress: null, takenOver: false, hasData: false, error: null, ...patch,
  };
}

const PROXIES: readonly ProxyProfile[] = [{ id: "corp-proxy", url: "http://127.0.0.1:7890" }];

test("1. DockerSetupRow SSR covers Windows/macOS not_installed, installing, launched, openApp, unsupported, and errors", () => {
  assert.ok(harness);
  const winHtml = harness.renderDockerRow({
    desktopState: "runtime_missing",
    runtimeSetup: makeRuntime({ state: "not_installed", platform: "win32" }),
    proxies: PROXIES, platform: "windows",
  });
  assert.match(winHtml, /590 MB/);
  assert.match(winHtml, /管理员授权/);
  assert.match(winHtml, /WSL2/);
  assert.match(winHtml, /一键安装 Docker Desktop/);
  assert.match(winHtml, /打开官方下载页/);
  assert.match(winHtml, /id="docker-install-proxy"/);
  assert.doesNotMatch(winHtml, /<select\b/i);
  assert.doesNotMatch(winHtml, /OrbStack/);

  const winNoProxyHtml = harness.renderDockerRow({
    desktopState: "runtime_missing",
    runtimeSetup: makeRuntime({ state: "not_installed", platform: "win32" }),
    proxies: [], platform: "windows",
  });
  assert.match(winNoProxyHtml, /data-goto-proxy="desktop"/);

  const macHtml = harness.renderDockerRow({
    desktopState: "runtime_missing",
    runtimeSetup: makeRuntime({ state: "not_installed", platform: "darwin" }),
    platform: "macos",
  });
  assert.match(macHtml, /官方安装镜像/);
  assert.match(macHtml, /OrbStack/);
  assert.match(macHtml, /一键安装 Docker Desktop/);

  const downloadingHtml = harness.renderDockerRow({
    desktopState: "runtime_missing",
    runtimeSetup: makeRuntime({
      state: "installing", installPhase: "downloading",
      downloadedBytes: 120 * 1024 * 1024, totalBytes: 590 * 1024 * 1024, lastError: "旧报错不应显示",
    }),
  });
  assert.match(downloadingHtml, /正在下载 Docker Desktop 官方安装包…/);
  assert.match(downloadingHtml, /120\.00 MB \/ 590\.00 MB/);
  assert.match(downloadingHtml, /class="cli-progress-bar"/);
  assert.match(downloadingHtml, /data-docker-cancel="true"/);
  assert.match(downloadingHtml, /取消下载/);
  assert.doesNotMatch(downloadingHtml, /data-docker-error="true"/);

  const launchingHtml = harness.renderDockerRow({
    desktopState: "runtime_missing",
    runtimeSetup: makeRuntime({ state: "installing", installPhase: "launching" }),
  });
  assert.match(launchingHtml, /正在打开系统安装向导…/);
  assert.doesNotMatch(launchingHtml, /data-docker-cancel="true"/);

  const launchedHtml = harness.renderDockerRow({
    desktopState: "runtime_missing",
    runtimeSetup: makeRuntime({
      state: "not_installed", installPhase: "launched",
      detail: "已打开 Docker Desktop 官方安装向导，请按系统提示完成授权与安装（如首次启用 WSL2 需重启电脑）；装好并打开 Docker Desktop 同意协议后，点击「重新检查」即可。",
    }),
  });
  assert.match(launchedHtml, /已打开 Docker Desktop 官方安装向导/);
  assert.match(launchedHtml, /data-docker-recheck="true"/);
  assert.match(launchedHtml, /重新下载安装/);
  assert.match(launchedHtml, /打开官方下载页/);

  const openWinHtml = harness.renderDockerRow({
    desktopState: "daemon_unavailable",
    runtimeSetup: makeRuntime({
      state: "installed", installed: true, runtimeName: "Docker Desktop", canOpenApp: true,
      detail: "已尝试打开 Docker Desktop，请等待其启动就绪后点击「重新检查」。",
    }),
    platform: "windows",
  });
  assert.match(openWinHtml, /data-docker-open="true"/);
  assert.match(openWinHtml, /打开 Docker Desktop/);
  assert.match(openWinHtml, /已尝试打开 Docker Desktop/);

  const openMacOrbHtml = harness.renderDockerRow({
    desktopState: "daemon_unavailable",
    runtimeSetup: makeRuntime({
      platform: "darwin", state: "installed", installed: true, runtimeName: "OrbStack", canOpenApp: true,
      detail: "已检测到 OrbStack。",
    }),
    platform: "macos",
  });
  assert.match(openMacOrbHtml, /打开 OrbStack/);

  const unsupportedHtml = harness.renderDockerRow({
    desktopState: "runtime_missing",
    runtimeSetup: makeRuntime({
      platform: "linux", state: "unsupported",
      detail: "当前平台或架构不支持自动安装，请查看 Docker 官网。",
      lastError: "下载 Docker Desktop 超时，请检查网络或切换固定代理后重试。",
    }),
    platform: "other",
  });
  assert.match(unsupportedHtml, /当前平台或架构不支持自动安装/);
  assert.match(unsupportedHtml, /打开官方下载页/);
  assert.doesNotMatch(unsupportedHtml, /一键安装 Docker Desktop/);
  assert.match(unsupportedHtml, /data-docker-error="true"/);
  assert.match(unsupportedHtml, /下载 Docker Desktop 超时/);
});

test("2. SettingsDesktopPanel mounts DockerSetupRow only for runtime_missing/daemon_unavailable when runtimeSetup exists", () => {
  assert.ok(harness);
  const missingHtml = harness.renderDesktopPanel({
    status: makeDesktop({ state: "runtime_missing" }),
    runtimeSetup: makeRuntime({ state: "not_installed" }),
    proxies: PROXIES,
  });
  assert.match(missingHtml, /data-docker-setup-row="true"/);
  assert.match(missingHtml, /一键安装 Docker Desktop/);

  const daemonHtml = harness.renderDesktopPanel({
    status: makeDesktop({ state: "daemon_unavailable", runtime: "Docker Desktop" }),
    runtimeSetup: makeRuntime({ state: "installed", installed: true, runtimeName: "Docker Desktop", canOpenApp: true }),
  });
  assert.match(daemonHtml, /data-docker-setup-row="true"/);
  assert.match(daemonHtml, /打开 Docker Desktop/);

  const readyHtml = harness.renderDesktopPanel({
    status: makeDesktop({ state: "ready", runtime: "Docker Desktop", detail: "" }),
    runtimeSetup: makeRuntime({ state: "installed", installed: true, runtimeName: "Docker Desktop", canOpenApp: true }),
  });
  assert.doesNotMatch(readyHtml, /data-docker-setup-row="true"/);

  const runningHtml = harness.renderDesktopPanel({
    status: makeDesktop({ state: "running", runtime: "Docker Desktop", detail: "" }),
    runtimeSetup: makeRuntime({ state: "installed", installed: true, runtimeName: "Docker Desktop", canOpenApp: true }),
  });
  assert.doesNotMatch(runningHtml, /data-docker-setup-row="true"/);

  const remoteNullHtml = harness.renderDesktopPanel({
    status: makeDesktop({ state: "runtime_missing" }),
    runtimeSetup: null,
  });
  assert.doesNotMatch(remoteNullHtml, /data-docker-setup-row="true"/);
  assert.doesNotMatch(remoteNullHtml, /data-docker-error="true"/);
});

test("3. createHostDesktop and createDemoDesktop wire all 4 desktop.runtime.* commands cleanly", async () => {
  const calls: Array<{ readonly command: unknown; readonly context: string | undefined }> = [];
  const stub = makeRuntime({ state: "installed", installed: true, runtimeName: "Docker Desktop", canOpenApp: true });
  const host = createHostDesktop(async <T,>(command: unknown, context?: string): Promise<T> => {
    calls.push({ command, context });
    return stub as T;
  });

  assert.equal((await host.runtimeStatus!()).runtimeName, "Docker Desktop");
  await host.runtimeInstall!();
  await host.runtimeInstall!("corp-proxy");
  await host.runtimeInstall!(null);
  await host.runtimeCancel!();
  await host.runtimeOpen!();
  assert.deepEqual(calls, [
    { command: { kind: "desktop.runtime.status" }, context: "general" },
    { command: { kind: "desktop.runtime.install" }, context: "general" },
    { command: { kind: "desktop.runtime.install", proxyId: "corp-proxy" }, context: "general" },
    { command: { kind: "desktop.runtime.install", proxyId: null }, context: "general" },
    { command: { kind: "desktop.runtime.cancel" }, context: "general" },
    { command: { kind: "desktop.runtime.open" }, context: "general" },
  ]);

  const demo = createDemoDesktop(() => {});
  assert.equal((await demo.runtimeStatus!()).state, "not_installed");
  const installing = await demo.runtimeInstall!("corp-proxy");
  assert.equal(installing.state, "installing");
  assert.equal(installing.installPhase, "downloading");
  const cancelled = await demo.runtimeCancel!();
  assert.equal(cancelled.state, "not_installed");
  assert.match(cancelled.detail, /已取消下载/);
  const opened = await demo.runtimeOpen!();
  assert.equal(opened.state, "installed");
  assert.equal(opened.canOpenApp, true);
  assert.match(opened.detail, /已尝试打开/);
});

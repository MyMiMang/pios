import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  DesktopStatus, ProxyProfile, RemoteGatewayStatus, TailscaleStatusView,
} from "@pios/contracts";
import { desktopText } from "../apps/console/src/api/desktop-format.ts";
import { createDemoRemote, createHostRemote } from "../apps/console/src/api/host-remote.ts";
import {
  ConsoleApiError, mapErrorCodeToChinese, parseIpcEnvelope,
} from "../apps/console/src/api/ipc-errors.ts";
import type { ConsolePlatform } from "../apps/console/src/api/platform.ts";

interface TailscaleDesktopHarness {
  readonly renderTailscaleRow: (opts: {
    readonly tailscale: TailscaleStatusView;
    readonly proxies?: readonly ProxyProfile[];
    readonly busyKey?: string | null;
    readonly disabled?: boolean;
  }) => string;
  readonly renderGatewayWithTailscale: (opts: {
    readonly status: RemoteGatewayStatus;
    readonly tailscale: TailscaleStatusView;
    readonly proxies?: readonly ProxyProfile[];
    readonly isRemoteSession?: boolean;
  }) => string;
  readonly renderDesktopPanel: (opts: {
    readonly status: DesktopStatus;
    readonly platform?: ConsolePlatform;
  }) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-tailscale-and-win-desktop-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RemoteGatewayCard } from "/src/components/RemoteGatewayCard.tsx";
import { SettingsDesktopPanel } from "/src/components/SettingsDesktopPanel.tsx";
import { TailscaleSetupRow } from "/src/components/TailscaleSetupRow.tsx";

const noop = () => {};
const noopAsync = async () => false;

export const renderTailscaleRow = ({ tailscale, proxies = [], busyKey = null, disabled = false }) =>
  renderToStaticMarkup(createElement(TailscaleSetupRow, {
    tailscale, proxies, busyKey, disabled,
    onRefresh: noopAsync, onInstall: noopAsync, onCancel: noopAsync, onLogin: noopAsync,
  }));

export const renderGatewayWithTailscale = ({ status, tailscale, proxies = [], isRemoteSession = false }) =>
  renderToStaticMarkup(createElement(RemoteGatewayCard, {
    status, tailscale, proxies, isRemoteSession,
    mobileTicket: null, mobileRemainingSec: 0, busyKey: null, disabled: isRemoteSession,
    onConfigure: noopAsync, onCreatePair: noopAsync, onCancelPair: noopAsync,
    onRevokeDevice: noopAsync, onRevokeAll: noopAsync,
    onRefreshTailscale: noopAsync, onInstallTailscale: noopAsync, onCancelTailscale: noopAsync, onLoginTailscale: noopAsync,
    onCopy: noop,
  }));

export const renderDesktopPanel = ({ status, platform }) =>
  renderToStaticMarkup(createElement(SettingsDesktopPanel, {
    actions: {
      status, pending: null, uncertain: false, error: "", screen: 0,
      run: async () => {}, refresh: async () => {}, handleChanged: async () => {},
      view: async () => { throw new Error("unused"); }, demo: false,
    },
    proxies: [],
    embedded: true,
    platform,
  }));
`;

let viteServer: ViteDevServer | null = null;
let harness: TailscaleDesktopHarness | null = null;

before(async () => {
  viteServer = await createServer({
    root: consoleRoot,
    appType: "custom",
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "tailscale-win-desktop-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  harness = await viteServer.ssrLoadModule(virtualId) as TailscaleDesktopHarness;
});

after(async () => {
  await viteServer?.close();
  viteServer = null;
  harness = null;
});

function makeTailscale(patch: Partial<TailscaleStatusView> = {}): TailscaleStatusView {
  return {
    platform: "darwin",
    state: "not_installed",
    installed: false,
    running: false,
    ipv4: null,
    version: null,
    authUrl: null,
    downloadPageUrl: "https://tailscale.com/download/mac",
    installPhase: null,
    downloadedBytes: 0,
    totalBytes: null,
    detail: "未检测到 Tailscale，请先安装。",
    lastError: null,
    ...patch,
  };
}

function makeGatewayStatus(): RemoteGatewayStatus {
  return {
    config: {
      enabled: true,
      bindMode: "tailscale",
      port: 18421,
      nodeName: "Boss-MacBook",
      allowMobileWeb: true,
      allowPeerInbound: true,
    },
    nodeId: "node1234abcd5678",
    platform: "darwin",
    running: false,
    boundHost: null,
    boundPort: null,
    addresses: [],
    consoleAssetsReady: true,
    lastError: null,
    devices: [],
    activeMobilePairing: null,
    activePeerPairing: null,
  };
}

function makeDesktopStatus(patch: Partial<DesktopStatus> = {}): DesktopStatus {
  return {
    state: "runtime_missing",
    detail: "未找到标准位置的 Docker 客户端",
    runtime: null,
    version: "1.0.0",
    operation: null,
    progress: null,
    takenOver: false,
    hasData: false,
    error: null,
    ...patch,
  };
}

const SAMPLE_PROXIES: readonly ProxyProfile[] = [
  { id: "hk-proxy", url: "http://127.0.0.1:7890" },
];

test("1. TailscaleSetupRow SSR covers all 5 states, error notice, and zero-<select> proxy picker", () => {
  assert.ok(harness);

  // not_installed with proxies
  const notInstalledHtml = harness.renderTailscaleRow({
    tailscale: makeTailscale({
      state: "not_installed",
      lastError: "下载安装包超时。请切换固定代理重试，或打开官方下载页手动安装。",
    }),
    proxies: SAMPLE_PROXIES,
  });
  assert.match(notInstalledHtml, /data-tailscale-state="not_installed"/);
  assert.match(notInstalledHtml, /未安装/);
  assert.match(notInstalledHtml, /一键安装 Tailscale/);
  assert.match(notInstalledHtml, /打开官方下载页/);
  assert.match(notInstalledHtml, /重新检测/);
  assert.match(notInstalledHtml, /data-tailscale-proxy-row="true"/);
  assert.match(notInstalledHtml, /下载固定代理（可选）/);
  assert.match(notInstalledHtml, /data-tailscale-error="true"/);
  assert.match(notInstalledHtml, /下载安装包超时/);
  assert.doesNotMatch(notInstalledHtml, /<select\b/i);

  // not_installed without proxies omits proxy picker
  const noProxyHtml = harness.renderTailscaleRow({
    tailscale: makeTailscale({ state: "not_installed" }),
    proxies: [],
  });
  assert.doesNotMatch(noProxyHtml, /data-tailscale-proxy-row="true"/);

  // installing (downloading with byte progress)
  const downloadingHtml = harness.renderTailscaleRow({
    tailscale: makeTailscale({
      state: "installing",
      installPhase: "downloading",
      downloadedBytes: 12 * 1024 * 1024,
      totalBytes: 24 * 1024 * 1024,
    }),
  });
  assert.match(downloadingHtml, /data-tailscale-state="installing"/);
  assert.match(downloadingHtml, /安装中/);
  assert.match(downloadingHtml, /正在下载 Tailscale 官方安装包…/);
  assert.match(downloadingHtml, /class="cli-progress-bar"/);
  assert.match(downloadingHtml, /已下载 12\.00 MB \/ 24\.00 MB（50%）/);
  assert.match(downloadingHtml, /data-tailscale-cancel="true"/);
  assert.match(downloadingHtml, /取消下载/);

  // installing (launching wizard)
  const launchingHtml = harness.renderTailscaleRow({
    tailscale: makeTailscale({
      state: "installing",
      installPhase: "launching",
    }),
  });
  assert.match(launchingHtml, /正在打开系统安装向导…/);
  assert.doesNotMatch(launchingHtml, /data-tailscale-cancel="true"/);

  // needs_login
  const needsLoginHtml = harness.renderTailscaleRow({
    tailscale: makeTailscale({
      state: "needs_login",
      installed: true,
      installPhase: "launched",
      detail: "已打开 Tailscale 官方安装向导，请按系统提示完成安装与账号登录，完成后点击「重新检测」。",
    }),
  });
  assert.match(needsLoginHtml, /data-tailscale-state="needs_login"/);
  assert.match(needsLoginHtml, /待登录/);
  assert.match(needsLoginHtml, /一键打开 Tailscale 登录/);
  assert.match(needsLoginHtml, /已打开 Tailscale 官方安装向导/);

  // connected
  const connectedHtml = harness.renderTailscaleRow({
    tailscale: makeTailscale({
      state: "connected",
      installed: true,
      running: true,
      ipv4: "100.64.0.12",
      version: "1.82.0",
      detail: "Tailscale 已连接。",
      lastError: "旧错误不应展示",
    }),
  });
  assert.match(connectedHtml, /data-tailscale-state="connected"/);
  assert.match(connectedHtml, /已就绪/);
  assert.match(connectedHtml, /Tailscale 私网地址 100\.64\.0\.12/);
  assert.match(connectedHtml, /v1\.82\.0/);
  assert.match(connectedHtml, /重新检测/);
  assert.doesNotMatch(connectedHtml, /一键安装 Tailscale/);
  assert.doesNotMatch(connectedHtml, /data-tailscale-error="true"/);

  // unsupported
  const unsupportedHtml = harness.renderTailscaleRow({
    tailscale: makeTailscale({
      platform: "linux",
      state: "unsupported",
      downloadPageUrl: "https://tailscale.com/download",
      detail: "当前系统请从官方下载页安装 Tailscale。",
    }),
  });
  assert.match(unsupportedHtml, /data-tailscale-state="unsupported"/);
  assert.match(unsupportedHtml, /需手动安装/);
  assert.match(unsupportedHtml, /打开官方下载页/);
  assert.doesNotMatch(unsupportedHtml, /一键安装 Tailscale/);
});

test("2. RemoteGatewayCard mounts TailscaleSetupRow on desktop and hides it in remote mobile session", () => {
  assert.ok(harness);
  const status = makeGatewayStatus();
  const tailscale = makeTailscale({ state: "not_installed" });

  const desktopHtml = harness.renderGatewayWithTailscale({
    status, tailscale, proxies: SAMPLE_PROXIES, isRemoteSession: false,
  });
  const bindIndex = desktopHtml.indexOf("网络监听范围");
  const setupIndex = desktopHtml.indexOf("data-tailscale-setup-row=\"true\"");
  assert.ok(bindIndex > 0 && setupIndex > bindIndex, "TailscaleSetupRow should appear below 网络监听范围");
  assert.match(desktopHtml, /一键安装 Tailscale/);
  assert.doesNotMatch(desktopHtml, /<select\b/i);

  const remoteHtml = harness.renderGatewayWithTailscale({
    status, tailscale, proxies: SAMPLE_PROXIES, isRemoteSession: true,
  });
  assert.doesNotMatch(remoteHtml, /data-tailscale-setup-row="true"/);
  assert.doesNotMatch(remoteHtml, /一键安装 Tailscale/);
});

test("3. createHostRemote and createDemoRemote handle all 4 remote.tailscale.* commands accurately", async () => {
  const recorded: Array<{ readonly command: unknown; readonly context: string | undefined }> = [];
  const fakeStatus = makeTailscale({ state: "connected", installed: true, running: true, ipv4: "100.64.0.9" });
  const hostRemote = createHostRemote(async <T,>(command: unknown, context?: string): Promise<T> => {
    recorded.push({ command, context });
    return fakeStatus as T;
  });

  const s1 = await hostRemote.getTailscaleStatus();
  const s2 = await hostRemote.installTailscale();
  const s3 = await hostRemote.installTailscale("hk-proxy");
  const s4 = await hostRemote.installTailscale(null);
  const s5 = await hostRemote.cancelTailscale();
  const s6 = await hostRemote.loginTailscale();

  assert.equal(s1.ipv4, "100.64.0.9");
  assert.equal(s2.state, "connected");
  assert.equal(s3.state, "connected");
  assert.equal(s4.state, "connected");
  assert.equal(s5.state, "connected");
  assert.equal(s6.state, "connected");
  assert.deepEqual(recorded, [
    { command: { kind: "remote.tailscale.status" }, context: "general" },
    { command: { kind: "remote.tailscale.install" }, context: "general" },
    { command: { kind: "remote.tailscale.install", proxyId: "hk-proxy" }, context: "general" },
    { command: { kind: "remote.tailscale.install", proxyId: null }, context: "general" },
    { command: { kind: "remote.tailscale.cancel" }, context: "general" },
    { command: { kind: "remote.tailscale.login" }, context: "general" },
  ]);

  const demoRemote = createDemoRemote();
  const d0 = await demoRemote.getTailscaleStatus();
  assert.equal(d0.state, "not_installed");
  assert.equal((await demoRemote.cancelTailscale()).state, "not_installed");
  const d1 = await demoRemote.installTailscale("hk-proxy");
  assert.equal(d1.state, "needs_login");
  assert.equal(d1.installPhase, "launched");
  assert.equal(d1.installed, true);
  const d2 = await demoRemote.loginTailscale();
  assert.equal(d2.state, "connected");
  assert.equal(d2.running, true);
  assert.equal(d2.ipv4, "100.64.0.12");
  const d3 = await demoRemote.getTailscaleStatus();
  assert.equal(d3.state, "connected");
  assert.equal(d3.ipv4, "100.64.0.12");
});

test("4. desktopText and SettingsDesktopPanel adapt Windows runtime_missing copy without OrbStack", () => {
  assert.ok(harness);
  const genericMissing = makeDesktopStatus({ detail: "未找到标准位置的 Docker 客户端" });
  const emptyMissing = makeDesktopStatus({ detail: "" });

  const winGeneric = desktopText(genericMissing, "windows");
  const winEmpty = desktopText(emptyMissing, "windows");
  const expectedWin = "请先安装并打开 Docker Desktop，再点击「重新检查」（无需重启 PiOS）。";
  assert.equal(winGeneric.help, expectedWin);
  assert.equal(winEmpty.help, expectedWin);
  assert.match(winGeneric.help, /Docker Desktop/);
  assert.doesNotMatch(winGeneric.help, /OrbStack/);

  const macGeneric = desktopText(genericMissing, "macos");
  const macEmpty = desktopText(emptyMissing, "macos");
  assert.equal(macGeneric.help, "请先安装并打开 Docker Desktop 或 OrbStack，再检查一次。");
  assert.equal(macEmpty.help, "请先安装并打开 Docker Desktop 或 OrbStack，再检查一次。");

  const winPanelHtml = harness.renderDesktopPanel({ status: genericMissing, platform: "windows" });
  assert.match(winPanelHtml, /请先安装并打开 Docker Desktop，再点击「重新检查」（无需重启 PiOS）。/);
  assert.doesNotMatch(winPanelHtml, /OrbStack/);

  const macPanelHtml = harness.renderDesktopPanel({ status: genericMissing, platform: "macos" });
  assert.match(macPanelHtml, /Docker Desktop 或 OrbStack/);
});

test("5. unavailable IPC error preserves backend peer connection userDetail instead of generic model error", () => {
  const peerUserDetail =
    "无法连接到对方电脑地址（100.64.0.28:18421），请确认对方已开启远程接入、防火墙与 macOS「本地网络」权限已放行，且两台电脑网络互通。";

  const envelope = parseIpcEnvelope({ ok: false, code: "unavailable", detail: peerUserDetail });
  assert.ok(envelope && !envelope.ok);
  assert.equal(envelope.code, "unavailable");
  assert.equal(envelope.detail, peerUserDetail);

  const err = new ConsoleApiError(envelope.code, "general", envelope.reason, envelope.detail);
  assert.equal(err.userMessage, peerUserDetail);
  assert.equal(mapErrorCodeToChinese("unavailable", "general", undefined, peerUserDetail), peerUserDetail);
  assert.doesNotMatch(err.userMessage, /所选模型渠道/);

  const fallbackErr = new ConsoleApiError("unavailable", "general");
  assert.match(fallbackErr.userMessage, /暂时连不上本机服务/);
  assert.doesNotMatch(fallbackErr.userMessage, /所选模型渠道|代理/);
});

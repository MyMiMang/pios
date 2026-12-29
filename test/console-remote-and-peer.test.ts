import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ChatApprovalCard, PeerExchangeRecord, PeerNodeView, PeerPairingTicket,
  RemoteGatewayStatus, RemotePairingTicket, RunId,
} from "@pios/contracts";
import { createHostTransport } from "../apps/console/src/api/client.ts";
import { createHostRemote } from "../apps/console/src/api/host-remote.ts";
import { ConsoleApiError } from "../apps/console/src/api/ipc-errors.ts";
import { formatPendingChatActionLabel } from "../apps/console/src/api/pending-inbox-format.ts";
import {
  bootstrapRemoteWebHost, createRemoteWebInvoke, extractInitialPairingCode,
  logoutRemoteWebDevice, pairRemoteWebDevice, probeRemoteWebGateway,
  type FetchLike, type RemoteWebInfo, type RemoteWebSession,
} from "../apps/console/src/api/remote-web-client.ts";
import { searchSettingsIndex } from "../apps/console/src/api/settings-search.ts";
import { formatToolDisplayName } from "../apps/console/src/api/tool-trace-format.ts";
import { buildQrSvgPayload, encodeQrMatrix, renderQrSvg } from "../apps/console/src/utils/qr-svg.ts";

interface RemoteHarnessApi {
  readonly renderPairingGate: (opts: {
    readonly info: RemoteWebInfo;
    readonly reason?: string;
    readonly initialCode?: string;
    readonly initialError?: string;
    readonly initialLocked?: boolean;
  }) => string;
  readonly renderGatewayCard: (opts: {
    readonly status: RemoteGatewayStatus;
    readonly mobileTicket?: RemotePairingTicket | null;
    readonly mobileRemainingSec?: number;
  }) => string;
  readonly renderPeerPanel: (opts: {
    readonly status: RemoteGatewayStatus;
    readonly peers: readonly PeerNodeView[];
    readonly history: readonly PeerExchangeRecord[];
    readonly peerTicket?: PeerPairingTicket | null;
    readonly peerRemainingSec?: number;
    readonly askReply?: { readonly peerId: string; readonly reply: string; readonly latencyMs: number; readonly peerName: string };
  }) => string;
  readonly renderModelsPanel: (subTab: "models" | "remote", nullRuntime?: boolean) => string;
  readonly renderRemoteTopBar: (session: RemoteWebSession) => string;
  readonly renderRemoteSettingsBanner: (session: RemoteWebSession) => string;
  readonly formatApprovalLabel: (tool: string) => string;
  readonly renderApprovalCard: (card: ChatApprovalCard) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-remote-and-peer-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { ChatApprovalInline, formatChatApprovalActionLabel } from "/src/components/ChatApprovalInline.tsx";
import { OrcaTopBar } from "/src/components/OrcaTopBar.tsx";
import { PeerConnectPanel } from "/src/components/PeerConnectPanel.tsx";
import { RemoteGatewayCard } from "/src/components/RemoteGatewayCard.tsx";
import { RemotePairingGate } from "/src/components/RemotePairingGate.tsx";
import { SettingsModelsPanel } from "/src/components/SettingsModelsPanel.tsx";
import { SettingsWorkbench } from "/src/components/SettingsWorkbench.tsx";

const noop = () => {};
const noopAsync = async () => false;
const demoProj = createDefaultDemoProjection();
const phase3 = {
  routines: [], routineBusyKey: null, refreshRoutines: async () => [],
  saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noopAsync, removeRoutine: noopAsync, runRoutineNow: noopAsync,
  voiceConfig: null, voiceBusyKey: null, speakingId: null, refreshVoiceConfig: async () => null,
  saveVoiceConfig: async () => ({ ok: false, message: "" }), speakText: noopAsync, stopAudio: noop, transcribeAudio: async () => null,
  extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [],
  saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noopAsync, testExtChannel: async () => null, sendExtChannelMessage: noopAsync,
  vaultEntries: [], vaultBusyKey: null, refreshVaultEntries: async () => [],
  saveVaultEntry: async () => ({ ok: false, message: "" }), removeVaultEntry: noopAsync, testVaultEntry: async () => ({ ok: false, message: "" }),
  evolutionEffects: [], reflectBusy: false, refreshEvolutionEffects: async () => [], runEvolutionReflect: async () => {},
  directTurns: [], directSendingKeys: new Set(), sendDirectRoleMessage: noopAsync,
};
const modelActions = {
  cliStatus: null, cliBusyKey: null, quotaRefreshing: false, proxyBusyKey: null,
  refreshRuntimeView: async () => {}, refreshCliStatus: async () => null, refreshRuntimeQuota: noopAsync, changeSettings: async () => null,
  updateChannel: async () => null, removeChannel: async () => ({ ok: true }), testChannel: async () => ({ ok: false, message: "" }),
  discoverModels: async () => ({ ok: false, message: "" }), updateAllowedModels: noopAsync, enableModelsForCompany: noopAsync,
  installCli: async () => null, cancelCliInstall: async () => null, quickAddCliAccount: noopAsync, startCliLogin: async () => null,
  cancelCliLogin: async () => null, probeCli: noopAsync, logoutCli: async () => null, setChannelFailover: noopAsync,
  clearAccountCooldown: noopAsync, handleCliChanged: async () => {}, handleRuntimeChanged: async () => {},
};
const toolsAdmin = {
  busyKey: null, policySavingKey: null, liveCapabilities: null, hostDriverStatus: null, browserBusyRunId: null, browserReleaseNotice: null,
  refreshCapabilities: async () => null, refreshHostDriverStatus: async () => null, installHostDriver: async () => null,
  cancelHostDriver: async () => null, uninstallHostDriver: async () => null, toggleToolPolicySwitch: async () => {},
  importLocalFile: async () => null, removeImportFile: noopAsync, readArtifactPreview: async () => null, readImportPreview: async () => null,
  getSkillDetail: async () => null, publishSkill: noopAsync, importSkill: async () => null, refreshSkillCatalog: async () => null,
  putMcpExtension: noopAsync, removeMcpExtension: noopAsync, testMcpExtension: async () => null,
  provisionDepartment: async () => ({ ok: false, department: null, createdMemberCount: 0 }),
  hireRole: noopAsync, updateRole: noopAsync, retireRole: noopAsync, archiveDepartment: noopAsync,
  takeoverHostBrowser: async () => {}, releaseHostBrowser: async () => {}, getBrowserFrame: async () => null, handleDriverChanged: async () => {},
};
const hindsight = {
  status: null, busyKey: null, refresh: async () => null, configure: async () => null,
  install: async () => null, cancel: async () => null, start: async () => null, stop: async () => null, rebuild: async () => null,
  handleChanged: async () => {},
};
const permissions = {
  full: { enabled: false, rev: 1, covers: [], stillAsks: [], guards: [], unavailable: [] },
  busy: false, reading: false, unconfirmed: false, error: null,
  refresh: async () => {}, handleChanged: async () => {}, setFull: noopAsync,
};
const desktop = {
  status: null, pending: null, uncertain: false, error: "", screen: 0,
  run: async () => {}, refresh: async () => {}, handleChanged: async () => {},
  view: async () => { throw new Error("unused"); }, demo: true,
};
const piSettings = {
  workspaceDir: { path: "/Users/boss/work", source: "default" }, workspaceBusy: false,
  prompts: [], promptBusyKey: null, mcpServers: [], mcpBusyKey: null, skillExtraBusyKey: null,
  refreshWorkspaceDir: async () => null, saveWorkspaceDir: noopAsync, refreshPrompts: async () => [],
  savePrompt: noopAsync, removePrompt: noopAsync, refreshMcpServers: async () => [], saveMcpServer: noopAsync, removeMcpServer: noopAsync,
  importSkillBundle: async () => null, importSkillZip: async () => null, listSkillFiles: async () => [],
  readSkillFile: async () => null, removeDirectorySkill: noopAsync,
};

export const renderPairingGate = (opts) =>
  renderToStaticMarkup(createElement(RemotePairingGate, { ...opts, onPaired: noop }));

export const renderGatewayCard = ({ status, mobileTicket = null, mobileRemainingSec = 0 }) =>
  renderToStaticMarkup(createElement(RemoteGatewayCard, {
    status, mobileTicket, mobileRemainingSec, busyKey: null,
    onConfigure: noopAsync, onCreatePair: noopAsync, onCancelPair: noopAsync,
    onRevokeDevice: noopAsync, onRevokeAll: noopAsync, onCopy: noop,
  }));

export const renderPeerPanel = ({ status, peers, history, peerTicket = null, peerRemainingSec = 0, askReply }) =>
  renderToStaticMarkup(createElement(PeerConnectPanel, {
    status, peers, history, peerTicket, peerRemainingSec, busyKey: null,
    askResults: askReply ? { [askReply.peerId]: { reply: askReply.reply, latencyMs: askReply.latencyMs, peerName: askReply.peerName, at: 1700000000000 } } : {},
    onCreatePeerPair: noopAsync, onCancelPeerPair: noopAsync, onConnectPeer: noopAsync,
    onUpdatePeer: noopAsync, onRemovePeer: noopAsync, onPingPeer: noopAsync, onAskPeer: noopAsync, onCopy: noop,
  }));

export const renderModelsPanel = (subTab, nullRuntime = false) =>
  renderToStaticMarkup(createElement(SettingsModelsPanel, {
    subTab, onChangeSubTab: noop,
    runtimeView: nullRuntime ? null : demoProj.runtimeView,
    cliStatus: null, company: demoProj.snapshot.company, executive: demoProj.snapshot.executive,
    actions: modelActions, phase3,
  }));

export const renderRemoteTopBar = (remoteSession) =>
  renderToStaticMarkup(createElement(OrcaTopBar, {
    isDemo: false, tabs: [{ id: "chat:main", kind: "main", title: "派司 · 主对话" }], activeTabId: "chat:main",
    canBack: false, canForward: false, sidebarOpen: false, inspectorOpen: false, pendingCount: 0, awaitingTakeoverCount: 0,
    onToggleSidebar: noop, onBack: noop, onForward: noop, onSelectTab: noop, onCloseTab: noop,
    onOpenBrain: noop, onOpenCreateDept: noop, onOpenAutomation: noop, onOpenGrowth: noop, onOpenFiles: noop,
    onToggleInspector: noop, remoteSession,
  }));

export const renderRemoteSettingsBanner = (remoteSession) =>
  renderToStaticMarkup(createElement(SettingsWorkbench, {
    isDemo: false, activeTab: "models", settings: demoProj.settings, runtimeView: demoProj.runtimeView,
    cliStatus: null, modelActions, toolPolicy: null, toolCapabilities: null, hostDriverStatus: null,
    skills: [], skillCatalog: null, mcpExtensions: [], policySavingKey: null,
    toolsAdmin, hindsight, permissions, desktop, piSettings, phase3,
    departments: demoProj.snapshot.departments, privateScopes: [], memorySyncSeq: 0, memoryBusyId: null,
    company: demoProj.snapshot.company, executive: demoProj.snapshot.executive, themePref: "dark",
    remoteSession, onSelectTab: noop, onClose: noop, onSelectExecutiveModel: noop, onToggleSetting: noop,
    onToggleToolSwitch: noop, onSetTheme: noop, onSearchMemory: async () => [],
    onPromoteMemory: noopAsync, onRevokeMemory: noopAsync,
  }));

export const formatApprovalLabel = formatChatApprovalActionLabel;
export const renderApprovalCard = (card) =>
  renderToStaticMarkup(createElement(ChatApprovalInline, { approvals: [card], busyId: null, onRespond: noopAsync }));
`;

let server: ViteDevServer;
let ui: RemoteHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-remote-and-peer-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  ui = (await server.ssrLoadModule(virtualId)) as RemoteHarnessApi;
});
after(async () => { await server?.close(); });

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("1. remote-web-client: 探测回落、配对状态码、X-Pios-Remote 头、401/403 处理与 URL 配对码提取清理", async () => {
  const authedInfo: RemoteWebInfo = {
    productName: "PiOS", nodeName: "公司 Mac", nodeId: "a1b2c3d4e5f60708",
    platform: "darwin", authenticated: true, deviceName: "iPhone 浏览器",
  };
  const authedFetch: FetchLike = async () => makeJsonResponse(200, { ok: true, ...authedInfo });
  assert.deepEqual(await probeRemoteWebGateway(authedFetch), authedInfo);

  const unauthedFetch: FetchLike = async () => makeJsonResponse(200, { ok: true, ...authedInfo, authenticated: false, deviceName: null });
  const unauthedGate = await bootstrapRemoteWebHost(createHostTransport, undefined, unauthedFetch);
  assert.equal(unauthedGate.state, "remote_pair");
  if (unauthedGate.state === "remote_pair") assert.equal(unauthedGate.remoteInfo.nodeName, "公司 Mac");

  const extFetch: FetchLike = async () => new Response("Not Found", { status: 404 });
  assert.equal(await probeRemoteWebGateway(extFetch), null);
  assert.deepEqual(await bootstrapRemoteWebHost(createHostTransport, undefined, extFetch), { state: "external" });

  // 配对成功 / 401 / 429
  const pairOk = await pairRemoteWebDevice(
    { code: "abcd2345", deviceName: "我的手机" },
    async (url, init) => {
      assert.equal(url, "/api/remote/pair");
      assert.equal(init?.credentials, "same-origin");
      assert.deepEqual(JSON.parse(String(init?.body)), { code: "ABCD-2345", deviceName: "我的手机" });
      return makeJsonResponse(200, { ok: true, device: { name: "我的手机" } });
    },
  );
  assert.equal(pairOk.ok, true);
  const pair401 = await pairRemoteWebDevice({ code: "ABCD-2345" }, async () => makeJsonResponse(401, { ok: false, code: "unauthorized" }));
  assert.equal(pair401.ok, false);
  assert.match(pair401.message ?? "", /配对码错误或已过期/);
  const pair429 = await pairRemoteWebDevice({ code: "ABCD-2345" }, async () => makeJsonResponse(429, { ok: false, code: "rate_limited" }));
  assert.equal(pair429.ok, false);
  assert.equal(pair429.rateLimited, true);
  assert.match(pair429.message ?? "", /60 秒后重试/);

  // createRemoteWebInvoke: 请求头、401 失效回调、403 保留后端中文原因
  let kickedCount = 0;
  let capturedHeaders: Record<string, string> = {};
  const invoke401 = createRemoteWebInvoke(
    () => { kickedCount += 1; },
    async (url, init) => {
      assert.equal(url, "/api/remote/command");
      assert.equal(init?.credentials, "same-origin");
      capturedHeaders = (init?.headers as Record<string, string>) ?? {};
      return makeJsonResponse(401, { ok: false, code: "unauthorized" });
    },
  );
  await assert.rejects(
    () => invoke401("company_command", { command: { kind: "runtime.view" } }),
    (err: unknown) => err instanceof ConsoleApiError && err.code === "unauthorized",
  );
  assert.equal(capturedHeaders["X-Pios-Remote"], "1");
  assert.equal(kickedCount, 1);

  const invoke403 = createRemoteWebInvoke(
    () => {},
    async () => makeJsonResponse(403, { ok: false, code: "denied", reason: "该安全配置项仅允许在本机桌面端操作" }),
  );
  const raw403 = await invoke403("company_command", { command: { kind: "remote.configure", patch: {} } });
  assert.deepEqual(raw403, {
    ok: false,
    code: "denied",
    reason: "该安全配置项仅允许在本机桌面端操作",
    detail: "该安全配置项仅允许在本机桌面端操作",
  });
  const hostTransport = createHostTransport(invoke403);
  await assert.rejects(
    () => hostTransport.remote!.configureRemote({ enabled: true }),
    (err: unknown) => err instanceof ConsoleApiError && err.code === "denied"
      && err.userMessage === "该安全配置项仅允许在本机桌面端操作",
  );

  // logout 带 X-Pios-Remote: 1
  let logoutHeader = "";
  await logoutRemoteWebDevice(async (url, init) => {
    assert.equal(url, "/api/remote/logout");
    logoutHeader = ((init?.headers as Record<string, string>) ?? {})["X-Pios-Remote"] ?? "";
    return makeJsonResponse(200, { ok: true });
  });
  assert.equal(logoutHeader, "1");

  // extractInitialPairingCode 从 #code= / ?code= 提取并清理 URL
  const replaced: string[] = [];
  const fakeHistory = { replaceState: (_s: unknown, _t: string, url?: string | URL | null) => { replaced.push(String(url ?? "")); } };
  assert.equal(extractInitialPairingCode({ pathname: "/", search: "", hash: "#code=abcd2345" }, fakeHistory), "ABCD-2345");
  assert.equal(replaced[0], "/");
  assert.equal(extractInitialPairingCode({ pathname: "/app", search: "?code=WXYZ-9876&foo=1", hash: "" }, fakeHistory), "WXYZ-9876");
  assert.equal(replaced[1], "/app?foo=1");
});

test("2. qr-svg.ts: 短 URL 生成标准定位块与 viewBox 的干净 SVG，空串与超长文本安全降级返回 null", () => {
  const url = "http://100.64.0.12:18421/#code=ABCD-2345";
  const matrix = encodeQrMatrix(url);
  assert.ok(matrix);
  assert.ok(matrix.size >= 21 && (matrix.size - 17) % 4 === 0);
  // 三个 7x7 标准定位方块中心 (3,3) 与外框 (0,0) 均为深色，相邻 (1,1) 为浅色
  for (const [r0, c0] of [[0, 0], [0, matrix.size - 7], [matrix.size - 7, 0]] as const) {
    assert.equal(matrix.modules[r0]?.[c0], true);
    assert.equal(matrix.modules[r0 + 1]?.[c0 + 1], false);
    assert.equal(matrix.modules[r0 + 3]?.[c0 + 3], true);
    assert.equal(matrix.modules[r0 + 6]?.[c0 + 6], true);
  }
  const payload = buildQrSvgPayload(url);
  assert.ok(payload);
  assert.equal(payload.viewBox, `-4 -4 ${matrix.size + 8} ${matrix.size + 8}`);
  assert.match(payload.path, /^M\d+,\d+h1v1h-1z/);

  const svg = renderQrSvg(url, { sizePx: 168 });
  assert.ok(svg);
  assert.match(svg, /^<svg[^>]*viewBox="-4 -4 \d+ \d+"[^>]*>/);
  assert.match(svg, /<path d="M/);

  assert.equal(encodeQrMatrix(""), null);
  assert.equal(encodeQrMatrix("   "), null);
  assert.equal(renderQrSvg(""), null);
  assert.equal(renderQrSvg("https://example.com/" + "a".repeat(320)), null);
});

test("3. SSR 覆盖 RemotePairingGate、RemoteGatewayCard、PeerConnectPanel、SettingsModelsPanel 与远程态提示", () => {
  const indexHtml = readFileSync(join(consoleRoot, "index.html"), "utf8");
  assert.match(indexHtml, /<title>PiOS<\/title>/);
  assert.match(indexHtml, /viewport-fit=cover/);
  assert.match(indexHtml, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(indexHtml, /apple-mobile-web-app-capable/);

  const gateHtml = ui.renderPairingGate({
    info: { productName: "PiOS", nodeName: "工作室 Mac", nodeId: "1234567890abcdef", platform: "darwin", authenticated: false, deviceName: null },
    reason: "当前远程会话已失效，请重新配对。",
    initialCode: "abcd2345",
    initialError: "尝试次数过多，请 60 秒后重试",
    initialLocked: true,
  });
  assert.match(gateHtml, /连接到「工作室 Mac」上的 PiOS/);
  assert.match(gateHtml, /macOS/);
  assert.match(gateHtml, /value="ABCD-2345"/);
  assert.match(gateHtml, /当前远程会话已失效/);
  assert.match(gateHtml, /data-remote-pair-locked="true"/);
  assert.doesNotMatch(gateHtml, /<select[\s>]/i);

  const offStatus: RemoteGatewayStatus = {
    config: { enabled: false, bindMode: "lan", port: 18421, nodeName: "主力 Mac", allowMobileWeb: true, allowPeerInbound: true },
    nodeId: "1234567890abcdef", platform: "darwin", running: false, boundHost: null, boundPort: null,
    addresses: [], consoleAssetsReady: true, lastError: "端口 18421 已被占用", devices: [],
    activeMobilePairing: null, activePeerPairing: null,
  };
  const offCardHtml = ui.renderGatewayCard({ status: offStatus });
  assert.match(offCardHtml, /默认关闭/);
  assert.match(offCardHtml, /data-remote-bind-mode="tailscale"/);
  assert.match(offCardHtml, /data-remote-bind-mode="lan"/);
  assert.match(offCardHtml, /data-remote-bind-mode="loopback"/);
  assert.match(offCardHtml, /仅建议在可信家庭或办公局域网使用/);
  assert.match(offCardHtml, /端口 18421 已被占用/);
  assert.doesNotMatch(offCardHtml, /<select[\s>]/i);

  const onStatus: RemoteGatewayStatus = {
    ...offStatus,
    config: { ...offStatus.config, enabled: true, bindMode: "tailscale" },
    running: true, boundHost: "100.64.0.12", boundPort: 18421, lastError: null,
    addresses: [{ kind: "tailscale", label: "Tailscale", url: "http://100.64.0.12:18421", host: "100.64.0.12" }],
    devices: [{ id: "dev-1", name: "iPhone 16 Pro", userAgent: "Safari", createdAt: 1700000000000, lastSeenAt: 1700000100000, lastIp: "100.64.0.99" }],
    activeMobilePairing: { expiresAt: Date.now() + 240_000, primaryUrl: "http://100.64.0.12:18421" },
  };
  const onCardHtml = ui.renderGatewayCard({
    status: onStatus,
    mobileTicket: { code: "QWER-5678", expiresAt: Date.now() + 240_000, urls: onStatus.addresses, primaryUrl: "http://100.64.0.12:18421" },
    mobileRemainingSec: 240,
  });
  assert.match(onCardHtml, /QWER-5678/);
  assert.match(onCardHtml, /data-remote-mobile-qr="true"/);
  assert.match(onCardHtml, /<svg[^>]*class="remote-qr-svg"/);
  assert.match(onCardHtml, /复制手机访问链接/);
  assert.match(onCardHtml, /iPhone 16 Pro/);
  assert.match(onCardHtml, /踢下线/);
  assert.match(onCardHtml, /全部踢出/);

  const peers: readonly PeerNodeView[] = [{
    id: "peer-1", remoteNodeId: "fedcba0987654321", name: "家里 Windows 台式机",
    endpoint: "http://100.64.0.28:18421", platform: "win32", enabled: true, allowInbound: true,
    autoApproveOutgoing: false, status: "online", lastSeenAt: 1700000100000, lastRttMs: 12, lastError: null, createdAt: 1700000000000,
  }];
  const history: readonly PeerExchangeRecord[] = [
    { id: "ex-1", peerId: "peer-1", peerName: "家里 Windows 台式机", direction: "outbound", promptSnippet: "帮我查一下本地构建状态", replySnippet: "已构建通过", status: "ok", latencyMs: 320, createdAt: 1700000200000 },
    { id: "ex-2", peerId: "peer-1", peerName: "家里 Windows 台式机", direction: "inbound", promptSnippet: "循环测试", replySnippet: null, status: "loop_blocked", latencyMs: 4, createdAt: 1700000300000 },
  ];
  const peerHtml = ui.renderPeerPanel({
    status: onStatus, peers, history,
    peerTicket: { code: "PEER-9988", expiresAt: Date.now() + 280_000, nodeId: onStatus.nodeId, nodeName: "主力 Mac", inviteBundle: "pios-peer://v1/eyJub2RlIjoiMSJ9", urls: onStatus.addresses },
    peerRemainingSec: 280,
    askReply: { peerId: "peer-1", peerName: "家里 Windows 台式机", reply: "一切正常，GPU 空闲。", latencyMs: 215 },
  });
  assert.match(peerHtml, /pios-peer:\/\/v1\/eyJub2RlIjoiMSJ9/);
  assert.match(peerHtml, /PEER-9988/);
  assert.match(peerHtml, /粘贴邀请串（推荐）/);
  assert.match(peerHtml, /手动填地址与配对码/);
  assert.match(peerHtml, /家里 Windows 台式机/);
  assert.match(peerHtml, /在线 · 12ms/);
  assert.match(peerHtml, /可出站派活/);
  assert.match(peerHtml, /允许入站/);
  assert.match(peerHtml, /一切正常，GPU 空闲。/);
  assert.match(peerHtml, /已拦循环/);
  assert.doesNotMatch(peerHtml, /<select[\s>]/i);

  const modelsHtml = ui.renderModelsPanel("models", false);
  assert.match(modelsHtml, /data-models-top-tab="remote"/);
  assert.match(modelsHtml, /远程与互联/);
  const remoteNoRtHtml = ui.renderModelsPanel("remote", true);
  assert.doesNotMatch(remoteNoRtHtml, /正在同步本机模型渠道与代理配置/);

  const fakeSession: RemoteWebSession = {
    nodeName: "公司 Mac", nodeId: "a1b2c3d4e5f60708", platform: "darwin", deviceName: "iPhone", logout: async () => {},
  };
  const topHtml = ui.renderRemoteTopBar(fakeSession);
  assert.match(topHtml, /远程 · 公司 Mac/);
  assert.match(topHtml, /data-remote-session-logout="true"/);
  const settingsRemoteHtml = ui.renderRemoteSettingsBanner(fakeSession);
  assert.match(settingsRemoteHtml, /当前为手机\/远程网页连接，完全权限、密码箱、远程配对与模型密钥仅限在电脑桌面端修改。/);

  for (const q of ["手机", "互联", "双机", "Tailscale"]) {
    const hits = searchSettingsIndex(q);
    assert.ok(hits.some(h => h.tab === "models" && h.modelsSubTab === "remote"), `搜索「${q}」应命中远程与互联`);
  }
});

test("4. pi.peer.* 轨迹/审批/待办中文映射与 host-remote 全部 14 个命令透传", async () => {
  assert.equal(formatToolDisplayName("pi.peer.list"), "查看互联电脑");
  assert.equal(formatToolDisplayName("pi__peer__list"), "查看互联电脑");
  assert.equal(formatToolDisplayName("pi.peer.ping"), "检测互联电脑");
  assert.equal(formatToolDisplayName("pi.peer.ask"), "向互联电脑请求协作");
  assert.equal(ui.formatApprovalLabel("pi.peer.ask"), "向互联电脑发送跨机协作请求");
  assert.equal(ui.formatApprovalLabel("pi__peer__ask"), "向互联电脑发送跨机协作请求");
  assert.equal(formatPendingChatActionLabel("pi.peer.ask"), "向互联电脑发送跨机协作请求");
  assert.equal(formatPendingChatActionLabel("pi__peer__ask"), "向互联电脑发送跨机协作请求");

  const card: ChatApprovalCard = {
    id: "ca-peer-1", runId: "run-peer-1" as RunId, tool: "pi.peer.ask",
    summary: "请家里电脑查一下日志", parameters: { peer: "家里电脑" },
    state: "pending", createdAt: 1700000000000, expiresAt: 1700000300000,
  };
  const cardHtml = ui.renderApprovalCard(card);
  assert.match(cardHtml, /派司请求你确认 · 向互联电脑发送跨机协作请求/);
  assert.doesNotMatch(cardHtml, /<select[\s>]/i);

  const kinds: string[] = [];
  const api = createHostRemote((async (cmd: { readonly kind: string }) => {
    kinds.push(cmd.kind);
    return {};
  }) as Parameters<typeof createHostRemote>[0]);
  await api.getRemoteStatus();
  await api.configureRemote({ enabled: true });
  await api.createMobilePair();
  await api.cancelMobilePair();
  await api.revokeRemoteDevice("d1");
  await api.revokeAllRemoteDevices();
  await api.listPeers();
  await api.createPeerPair();
  await api.cancelPeerPair();
  await api.connectPeer({ inviteBundle: "pios-peer://v1/abc" });
  await api.updatePeer({ peerId: "p1", enabled: false });
  await api.removePeer("p1");
  await api.pingPeer("p1");
  await api.askPeer({ peerId: "p1", prompt: "hello" });
  assert.deepEqual(kinds, [
    "remote.status", "remote.configure", "remote.pair.create", "remote.pair.cancel",
    "remote.device.revoke", "remote.device.revoke_all", "peer.list", "peer.pair.create",
    "peer.pair.cancel", "peer.connect", "peer.update", "peer.remove", "peer.ping", "peer.ask",
  ]);
});

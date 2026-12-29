import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  HostDriverStatus, LocalAsrStatusView, VoiceConfigPatch, VoiceConfigView,
} from "@pios/contracts";
import { createDemoPhase3 } from "../apps/console/src/api/demo-phase3.ts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import type { MacosPermissionsStatus } from "../apps/console/src/api/macos-perms.ts";
import {
  detectConsolePlatform, formatPlatformShortcut, type ConsolePlatform,
} from "../apps/console/src/api/platform.ts";
import { searchSettingsIndex } from "../apps/console/src/api/settings-search.ts";
import { formatMicError, resolveVoiceReadiness } from "../apps/console/src/api/voice-control.ts";

interface SaveCall {
  readonly patch: VoiceConfigPatch;
  readonly toast: string | undefined;
}

interface WindowsHarnessApi {
  readonly renderHostDriverCard: (status: HostDriverStatus | null) => string;
  readonly renderPermissionsCard: (opts: {
    readonly isDemo?: boolean;
    readonly platformOverride?: ConsolePlatform;
    readonly initialStatus?: MacosPermissionsStatus | null;
  }) => string;
  readonly renderToolsHostPanel: (status: HostDriverStatus | null) => string;
  readonly renderVoiceSettingsCard: (
    cfg: VoiceConfigView,
    platform?: ConsolePlatform,
  ) => { readonly html: string; readonly clickTts: (mode: string) => boolean; readonly clickStt: (mode: string) => boolean; readonly saveCalls: readonly SaveCall[] };
  readonly formatLocalAsrUnsupported: () => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-windows-adaptation-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MacosPermissionsCard } from "/src/components/MacosPermissionsCard.tsx";
import { SettingsHostDriverCard } from "/src/components/SettingsHostDriverCard.tsx";
import { SettingsToolsPanel } from "/src/components/SettingsToolsPanel.tsx";
import { formatLocalAsrError } from "/src/components/VoiceLocalAsrSection.tsx";
import { VoiceSettingsCard } from "/src/components/VoiceSettingsCard.tsx";

const noopAsync = async () => false;

function findElement(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findElement(item, predicate);
      if (hit) return hit;
    }
    return null;
  }
  if (predicate(node)) return node;
  if (node.props && node.props.children !== undefined) {
    return findElement(node.props.children, predicate);
  }
  return null;
}

export const renderHostDriverCard = (status) =>
  renderToStaticMarkup(createElement(SettingsHostDriverCard, {
    status, proxies: [], busyKey: null, onInstall: noopAsync, onCancel: noopAsync, onUninstall: noopAsync,
  }));

export const renderPermissionsCard = (opts = {}) =>
  renderToStaticMarkup(createElement(MacosPermissionsCard, {
    isDemo: Boolean(opts.isDemo), platformOverride: opts.platformOverride, initialStatus: opts.initialStatus ?? null,
  }));

export const renderToolsHostPanel = (status) =>
  renderToStaticMarkup(createElement(SettingsToolsPanel, {
    subTab: "host", onChangeSubTab: () => {}, isDemo: false,
    desktop: { status: null, pending: null, uncertain: false, error: "", screen: 0, run: async () => {}, refresh: async () => {}, handleChanged: async () => {}, view: async () => { throw new Error("unused"); }, demo: false },
    toolPolicy: null, toolCapabilities: null, hostDriverStatus: status, proxies: [], mcpExtensions: [],
    toolsAdmin: {
      busyKey: null, policySavingKey: null, liveCapabilities: null, hostDriverStatus: status, browserBusyRunId: null, browserReleaseNotice: null,
      refreshCapabilities: async () => null, refreshHostDriverStatus: async () => null, installHostDriver: noopAsync, cancelHostDriver: noopAsync, uninstallHostDriver: noopAsync,
      toggleToolPolicySwitch: async () => {}, importLocalFile: async () => null, removeImportFile: noopAsync, readArtifactPreview: async () => null, readImportPreview: async () => null,
      getSkillDetail: async () => null, publishSkill: noopAsync, importSkill: async () => null, refreshSkillCatalog: async () => null, putMcpExtension: noopAsync, removeMcpExtension: noopAsync,
      testMcpExtension: async () => null, provisionDepartment: async () => ({ ok: false, department: null, createdMemberCount: 0 }),
      hireRole: noopAsync, updateRole: noopAsync, retireRole: noopAsync, archiveDepartment: noopAsync,
      takeoverHostBrowser: async () => {}, releaseHostBrowser: async () => {}, getBrowserFrame: async () => null, handleDriverChanged: async () => {},
    },
    piSettings: {
      workspaceDir: null, workspaceBusy: false, prompts: [], promptBusyKey: null, mcpServers: [], mcpBusyKey: null, skillExtraBusyKey: null,
      refreshWorkspaceDir: async () => null, saveWorkspaceDir: noopAsync, refreshPrompts: async () => [], savePrompt: noopAsync, removePrompt: noopAsync,
      refreshMcpServers: async () => [], saveMcpServer: noopAsync, removeMcpServer: noopAsync, importSkillBundle: async () => null, importSkillZip: async () => null,
      listSkillFiles: async () => [], readSkillFile: async () => null, removeDirectorySkill: noopAsync,
    },
  }));

export const renderVoiceSettingsCard = (cfg, platform) => {
  const saveCalls = [];
  const phase3 = {
    routines: [], routineBusyKey: null, refreshRoutines: async () => [], saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noopAsync, removeRoutine: noopAsync, runRoutineNow: noopAsync,
    voiceConfig: cfg, voiceBusyKey: null, speakingId: null, refreshVoiceConfig: async () => cfg,
    saveVoiceConfig: async (patch, toast) => { saveCalls.push({ patch, toast }); return { ok: true, data: { ...cfg, ...patch } }; },
    speakText: noopAsync, stopAudio: () => {}, transcribeAudio: async () => null,
    localAsrStatus: cfg.localAsrStatus ?? null, localAsrBusy: null, refreshLocalAsrStatus: async () => cfg.localAsrStatus ?? null,
    installLocalAsr: async () => null, cancelLocalAsr: async () => null, uninstallLocalAsr: async () => null, selectLocalAsrModel: noopAsync,
    extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [], saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noopAsync, testExtChannel: async () => null, sendExtChannelMessage: noopAsync,
    vaultEntries: [], vaultBusyKey: null, refreshVaultEntries: async () => [], saveVaultEntry: async () => ({ ok: false, message: "" }), removeVaultEntry: noopAsync, testVaultEntry: async () => ({ ok: false, message: "" }),
    evolutionEffects: [], reflectBusy: false, refreshEvolutionEffects: async () => [], runEvolutionReflect: async () => {},
    proactiveItems: [], proactivePolicy: null, proactiveDeliveries: [], proactiveBusyKey: null, refreshProactive: async () => {}, createProactiveItem: async () => null, rescheduleProactiveItem: async () => null, cancelProactiveItem: noopAsync, saveProactivePolicy: async () => null,
    directTurns: [], directSendingKeys: new Set(), sendDirectRoleMessage: noopAsync,
  };
  let tree = null;
  function Capture() { tree = VoiceSettingsCard({ phase3, proxies: [], platform }); return tree; }
  const html = renderToStaticMarkup(createElement(Capture));
  const clickAttr = (attr, val) => {
    const btn = findElement(tree, el => el.type === "button" && el.props?.[attr] === val);
    if (!btn || typeof btn.props.onClick !== "function") return false;
    btn.props.onClick();
    return true;
  };
  return { html, clickTts: (m) => clickAttr("data-voice-tts-mode", m), clickStt: (m) => clickAttr("data-voice-stt-mode", m), saveCalls };
};

export const formatLocalAsrUnsupported = () => formatLocalAsrError("unsupported_platform");
`;

let server: ViteDevServer;
let api: WindowsHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-windows-adaptation-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as WindowsHarnessApi;
});

after(async () => {
  await server?.close();
});

function makeDriverStatus(patch: Partial<HostDriverStatus> = {}): HostDriverStatus {
  return {
    installed: false, version: null, availableVersion: "0.76.3", operation: null, progress: null,
    error: null, daemonRunning: false, permissionsGuide: "", ...patch,
  };
}

function makeAsrStatus(patch: Partial<LocalAsrStatusView> = {}): LocalAsrStatusView {
  return {
    supported: true, state: "ready", runtimeInstalled: true, activeModel: "sensevoice-small",
    installingModel: null, progress: null, error: null,
    models: [
      { id: "sensevoice-small", name: "SenseVoice Small", description: "中英粤多语", sizeMb: 158, installed: true },
      { id: "paraformer-zh", name: "Paraformer 中文高精度", description: "中文高精度", sizeMb: 218, installed: false },
    ],
    ...patch,
  };
}

function makeVoiceConfig(patch: Partial<VoiceConfigView> = {}): VoiceConfigView {
  return {
    enabled: true, ttsMode: "win_sapi", ttsVoice: "Huihui", sttMode: "local_onnx",
    localAsrModel: "sensevoice-small", localAsrStatus: makeAsrStatus(), localLocale: "zh-CN",
    endpoint: "https://api.openai.com/v1", ttsModel: "tts-1", sttModel: "whisper-1",
    proxyId: null, hasApiKey: false, ...patch,
  };
}

test("1. detectConsolePlatform 显式提示优先、防 darwin 误判与 formatPlatformShortcut 快捷键转换", () => {
  assert.equal(detectConsolePlatform({ driverEngineKind: "native_windows", navigatorPlatform: "MacIntel" }), "windows");
  assert.equal(detectConsolePlatform({ driverEngineKind: "win32", userAgent: "Macintosh" }), "windows");
  assert.equal(detectConsolePlatform({ permsPlatform: "windows", navigatorPlatform: "MacIntel" }), "windows");
  assert.equal(detectConsolePlatform({ permsPlatform: "win32" }), "windows");
  assert.equal(detectConsolePlatform({ driverEngineKind: "native_macos", navigatorPlatform: "Win32" }), "macos");
  assert.equal(detectConsolePlatform({ permsPlatform: "macos", navigatorPlatform: "Win32" }), "macos");
  assert.equal(detectConsolePlatform({ permsPlatform: "darwin" }), "macos");

  assert.equal(detectConsolePlatform({ navigatorPlatform: "Win32" }), "windows");
  assert.equal(detectConsolePlatform({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }), "windows");
  assert.equal(detectConsolePlatform({ navigatorPlatform: "MacIntel" }), "macos");
  assert.equal(detectConsolePlatform({ userAgent: "PiOS/1.0 Darwin/24.0" }), "macos", "darwin 含 win 子串不得误判为 Windows");
  assert.equal(detectConsolePlatform({ navigatorPlatform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" }), "other");
  assert.equal(detectConsolePlatform({ navigatorPlatform: "", userAgent: "" }), "other");

  assert.equal(formatPlatformShortcut("⌘K", "macos"), "⌘K");
  assert.equal(formatPlatformShortcut("⌘⇧P", "macos"), "⌘⇧P");
  assert.equal(formatPlatformShortcut("⌘K", "windows"), "Ctrl+K");
  assert.equal(formatPlatformShortcut("⌘ + K", "windows"), "Ctrl+K");
  assert.equal(formatPlatformShortcut("⌥Tab", "windows"), "Alt+Tab");
  assert.equal(formatPlatformShortcut("⌘⌥Esc", "windows"), "Ctrl+Alt+Esc");
  assert.equal(formatPlatformShortcut("⌘⇧⌫", "windows"), "Ctrl+Shift+Backspace");
  assert.equal(formatPlatformShortcut("⌘⏎", "windows"), "Ctrl+Enter");
});

test("2. SettingsHostDriverCard 与 SettingsToolsPanel 在 native_windows 渲染专属面板、UAC 说明及旧驱动清理", () => {
  const winReadyHtml = api.renderHostDriverCard(makeDriverStatus({
    installed: true,
    version: "native-windows",
    daemonRunning: true,
    engineKind: "native_windows",
    nativeReady: true,
    permissionsGuide: "Windows 原生操控仅支持已解锁的当前用户桌面；UAC、安全桌面、锁屏、密码框和提权窗口不可操作。",
  }));
  assert.match(winReadyHtml, /id="host-driver-panel"/);
  assert.match(winReadyHtml, /data-driver-state="native_ready"/);
  assert.match(winReadyHtml, /data-native-engine="native_windows"/);
  assert.match(winReadyHtml, /Windows 原生视觉操控引擎 · 内置就绪/);
  assert.match(winReadyHtml, /data-native-ready-badge="true">内置就绪/);
  assert.match(winReadyHtml, /免安装外部驱动/);
  assert.match(winReadyHtml, /多屏 DPI 精准映射/);
  assert.match(winReadyHtml, /UAC/);
  assert.doesNotMatch(winReadyHtml, /macOS|辅助功能|屏幕录制/, "Windows 原生面板带宿主 UAC 指南时不得出现 macOS 权限字样");
  assert.doesNotMatch(winReadyHtml, /id="btn-driver-install"/);
  assert.doesNotMatch(winReadyHtml, /id="btn-driver-uninstall"/);

  const fallbackGuideHtml = api.renderHostDriverCard(makeDriverStatus({
    engineKind: "native_windows",
    nativeReady: true,
    permissionsGuide: "",
  }));
  assert.match(fallbackGuideHtml, /UAC 授权/);
  assert.match(fallbackGuideHtml, /任务管理器/);
  assert.match(fallbackGuideHtml, /按 Esc 或动键鼠立即让权停手/);

  const legacyHtml = api.renderHostDriverCard(makeDriverStatus({
    installed: true,
    version: "0.76.3",
    engineKind: "native_windows",
    nativeReady: true,
    permissionsGuide: "Windows 原生操控仅支持已解锁桌面；UAC 自动拦截。",
  }));
  assert.match(legacyHtml, /data-legacy-cua-compat="true"/);
  assert.match(legacyHtml, /id="btn-driver-uninstall"/);
  assert.match(legacyHtml, /清理历史外部驱动（v0\.76\.3）/);

  const panelHtml = api.renderToolsHostPanel(makeDriverStatus({
    installed: true,
    version: "native-windows",
    engineKind: "native_windows",
    nativeReady: true,
    permissionsGuide: "UAC 与提权窗口自动硬拦截。",
  }));
  assert.match(panelHtml, /Windows 原生视觉操控引擎/);
  assert.match(panelHtml, /data-win-perms="true"/);
  assert.match(panelHtml, /data-native-engine="native_windows"/);
});

test("3. MacosPermissionsCard Windows 卡片、macOS 零回归与设置搜索索引适配", () => {
  const winOverrideHtml = api.renderPermissionsCard({ platformOverride: "windows" });
  assert.match(winOverrideHtml, /id="macos-permissions-card"/);
  assert.match(winOverrideHtml, /data-win-perms="true"/);
  assert.match(winOverrideHtml, /Windows 系统安全与权限说明/);
  assert.match(winOverrideHtml, /无需额外授权/);
  assert.match(winOverrideHtml, /重新检测/);
  assert.match(winOverrideHtml, /普通桌面窗口 · 开箱可用/);
  assert.match(winOverrideHtml, /高危与系统界面 · 自动护栏保护/);
  assert.match(winOverrideHtml, /UAC 授权框/);
  assert.match(winOverrideHtml, /注册表编辑器/);
  assert.doesNotMatch(winOverrideHtml, /当前环境无需配置 macOS 辅助功能/);

  const winStatusHtml = api.renderPermissionsCard({
    initialStatus: { supported: false, platform: "windows", accessibility: false, screenRecording: false },
  });
  assert.match(winStatusHtml, /data-win-perms="true"/);
  assert.match(winStatusHtml, /Windows 系统安全与权限说明/);

  const macHtml = api.renderPermissionsCard({
    initialStatus: { supported: true, platform: "macos", accessibility: true, screenRecording: false },
  });
  assert.match(macHtml, /data-macos-perms="true"/);
  assert.match(macHtml, /macOS 系统权限/);
  assert.match(macHtml, /待补充授权/);

  for (const query of ["windows", "uac", "提权", "macos", "辅助功能"]) {
    const hit = searchSettingsIndex(query).find(item => item.id === "host-control");
    assert.ok(hit, `搜索「${query}」应命中 host-control`);
    assert.equal(hit.title, "本机操控与系统权限");
    assert.equal(hit.toolsSubTab, "host");
  }
});

test("4. VoiceSettingsCard Windows 模式展示 win_sapi、隐藏 local_streaming、保留 local_onnx 并触发保存回调", async () => {
  const winRes = api.renderVoiceSettingsCard(
    makeVoiceConfig({ ttsMode: "off", sttMode: "off", ttsVoice: "Huihui" }),
    "windows",
  );
  assert.match(winRes.html, /Windows 系统语音/);
  assert.match(winRes.html, /data-voice-tts-mode="win_sapi"/);
  assert.match(winRes.html, /默认使用本机 Windows 系统语音，免费无延迟；也可切换到兼容接口。/);
  assert.match(winRes.html, /placeholder="例如：Huihui 或 alloy"/);
  assert.doesNotMatch(winRes.html, /macOS 系统语音/);
  assert.match(winRes.html, /data-voice-stt-mode="local_onnx"/);
  assert.match(winRes.html, /本地高精度（推荐）/);
  assert.match(winRes.html, /data-voice-stt-mode="openai_compat"/);
  assert.match(winRes.html, /data-voice-stt-mode="off"/);
  assert.doesNotMatch(winRes.html, /data-voice-stt-mode="local_streaming"/);
  assert.doesNotMatch(winRes.html, /<select\b/i);

  assert.equal(winRes.clickTts("win_sapi"), true);
  assert.equal(winRes.clickStt("local_onnx"), true);
  assert.deepEqual(winRes.saveCalls[0], {
    patch: { ttsMode: "win_sapi" },
    toast: "朗读方式已切换为「Windows 系统语音」",
  });
  assert.equal(winRes.saveCalls[1]?.patch.sttMode, "local_onnx");

  const legacySttWin = api.renderVoiceSettingsCard(
    makeVoiceConfig({ ttsMode: "win_sapi", sttMode: "local_streaming" }),
    "windows",
  );
  assert.match(legacySttWin.html, /data-voice-win-legacy-stt="true"/);
  assert.match(legacySttWin.html, /本地高精度（推荐）/);
  assert.doesNotMatch(legacySttWin.html, /data-voice-stt-mode="local_streaming"/);

  const macRes = api.renderVoiceSettingsCard(
    makeVoiceConfig({ ttsMode: "macos_say", sttMode: "local_onnx", ttsVoice: "Ting-Ting" }),
    "macos",
  );
  assert.match(macRes.html, /macOS 系统语音/);
  assert.match(macRes.html, /data-voice-stt-mode="local_streaming"/);
  assert.match(macRes.html, /系统离线/);
  assert.match(macRes.html, /placeholder="例如：Ting-Ting 或 alloy"/);

  assert.doesNotMatch(api.formatLocalAsrUnsupported(), /系统离线/);

  let demoProj = createDefaultDemoProjection();
  let seq = 0;
  const demo = createDemoPhase3({
    get: () => demoProj,
    set: next => { demoProj = next; },
    nextId: prefix => `${prefix}-${++seq}`,
  });
  const saved = await demo.setVoiceConfig({ enabled: true, ttsMode: "win_sapi", ttsVoice: "Huihui" });
  assert.equal(saved.ttsMode, "win_sapi");
  const spoken = await demo.speakVoice("测试 Windows 语音");
  assert.deepEqual(spoken, { mode: "win_sapi", ok: true });
});

test("5. resolveVoiceReadiness 与 formatMicError 在 Windows 与 macOS 下按平台输出精确引导", () => {
  const localStreamCfg = makeVoiceConfig({ enabled: true, sttMode: "local_streaming" });
  const winReadiness = resolveVoiceReadiness(localStreamCfg, false, "windows");
  assert.equal(winReadiness.state, "stt_off");
  assert.equal(winReadiness.actionLabel, "去设置语音");
  assert.match(winReadiness.detail, /Windows 请改用「本地高精度（推荐）」离线模型或自定义语音接口。/);

  const macReadiness = resolveVoiceReadiness(localStreamCfg, false, "macos");
  assert.equal(macReadiness.state, "ready");
  const defaultReadiness = resolveVoiceReadiness(localStreamCfg, false);
  assert.equal(defaultReadiness.state, "ready");

  const onnxReadyCfg = makeVoiceConfig({ enabled: true, sttMode: "local_onnx" });
  assert.equal(resolveVoiceReadiness(onnxReadyCfg, false, "windows").state, "ready");

  const winMicDenied = formatMicError({ name: "NotAllowedError", message: "Permission denied" }, "windows");
  assert.equal(winMicDenied.kind, "denied");
  assert.equal(winMicDenied.detail, "请在 Windows「设置 › 隐私和安全性 › 麦克风」允许桌面应用与 PiOS 使用麦克风");

  const macMicDenied = formatMicError({ name: "NotAllowedError", message: "Permission denied" }, "macos");
  assert.equal(macMicDenied.kind, "denied");
  assert.equal(macMicDenied.detail, "请在系统设置 › 隐私与安全性 › 麦克风允许 PiOS");

  for (const rel of [
    "src/api/platform.ts",
    "src/components/SettingsHostDriverCard.tsx",
    "src/components/MacosPermissionsCard.tsx",
    "src/components/VoiceSettingsCard.tsx",
    "src/components/VoiceLocalAsrSection.tsx",
  ]) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    assert.equal(/<select[\s>]/i.test(src), false, `${rel} 禁止原生 <select>`);
    assert.equal(/\bany\b/.test(src.replace(/\/\/.*$/gm, "")), false, `${rel} 禁止显式 any`);
  }
});

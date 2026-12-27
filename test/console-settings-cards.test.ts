import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { HindsightStatus, HostDriverStatus, ProxyProfile } from "@pios/contracts";

interface RenderApi {
  readonly renderHindsightCard: (status: HindsightStatus, busyKey?: string | null) => string;
  readonly renderInstallPanel: (
    status: HindsightStatus,
    proxies: readonly ProxyProfile[],
    busyKey?: string | null,
  ) => string;
  readonly renderHostDriverCard: (status: HostDriverStatus | null, proxies?: readonly ProxyProfile[]) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-settings-cards-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsHindsightCard } from "/src/components/SettingsHindsightCard.tsx";
import { HindsightInstallPanel } from "/src/components/HindsightInstallPanel.tsx";
import { SettingsHostDriverCard } from "/src/components/SettingsHostDriverCard.tsx";

function makeHindsightActions(busyKey) {
  const noop = async () => {};
  return {
    status: null,
    busyKey,
    loadFailed: false,
    actionError: null,
    refresh: noop,
    configure: noop,
    install: noop,
    cancel: noop,
    start: noop,
    stop: noop,
    rebuild: noop,
    consolidate: noop,
  };
}

export function renderHindsightCard(status, busyKey = null) {
  return renderToStaticMarkup(createElement(SettingsHindsightCard, {
    status,
    actions: makeHindsightActions(busyKey),
    proxies: [],
    allowedModels: [],
  }));
}

export function renderInstallPanel(status, proxies, busyKey = null) {
  return renderToStaticMarkup(createElement(HindsightInstallPanel, {
    status,
    actions: makeHindsightActions(busyKey),
    proxies,
    variant: "first",
    showInstallButton: true,
  }));
}

export function renderHostDriverCard(status, proxies = []) {
  return renderToStaticMarkup(createElement(SettingsHostDriverCard, {
    status,
    proxies,
    busyKey: null,
    onInstall: async () => true,
    onCancel: async () => true,
    onUninstall: async () => true,
  }));
}
`;

let server: ViteDevServer | null = null;
let api: RenderApi | null = null;
let viteCacheDir: string | null = null;

before(async () => {
  viteCacheDir = mkdtempSync(join(tmpdir(), "pios-console-cards-vite-"));
  server = await createServer({
    root: consoleRoot,
    cacheDir: viteCacheDir,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-settings-cards-harness",
      resolveId(id) {
        if (id === virtualId) return virtualId;
      },
      load(id) {
        if (id === virtualId) return harnessSource;
      },
    }],
  });
  api = await server.ssrLoadModule(virtualId) as RenderApi;
});

after(async () => {
  if (server) {
    await server.close();
    server = null;
  }
  if (viteCacheDir) {
    rmSync(viteCacheDir, { recursive: true, force: true });
    viteCacheDir = null;
  }
});

function makeHindsightStatus(overrides: Partial<HindsightStatus> = {}): HindsightStatus {
  return {
    version: "1.3.0",
    state: "not_installed",
    installed: false,
    uvInstalled: false,
    envInstalled: false,
    embeddingReady: false,
    rerankerReady: false,
    operation: null,
    detail: "",
    progress: null,
    lastError: null,
    lastErrorDetail: null,
    syncedCount: 3,
    pendingSync: 1,
    config: {
      enabled: true,
      mode: "local",
      mirror: "auto",
      proxyId: null,
      remoteUrl: null,
      hasRemoteKey: false,
      llmModel: null,
      embeddingModel: "intfloat/multilingual-e5-small",
      reranker: "ms-marco-MultiBERT-L-12",
    },
    ...overrides,
  };
}

const sampleProxies: readonly ProxyProfile[] = [
  { id: "px-1", url: "http://127.0.0.1:7890" },
];

function makeDriverStatus(overrides: Partial<HostDriverStatus> = {}): HostDriverStatus {
  return {
    installed: false,
    version: null,
    availableVersion: null,
    operation: null,
    progress: null,
    error: null,
    daemonRunning: false,
    permissionsGuide: "请在系统设置中授权。",
    ...overrides,
  };
}

test("语义记忆引擎安装中优先展示 detail、不重复显示、未知总量且 0 字节显示处理中", () => {
  assert(api);
  const detail = "正在下载本地向量模型和重排器";
  const html = api.renderHindsightCard(makeHindsightStatus({
    state: "installing",
    operation: "install",
    detail,
    progress: { phase: "downloading", downloadedBytes: 0, totalBytes: null },
  }));

  assert.match(html, new RegExp(`<strong>${detail}</strong>`));
  assert.equal(html.split(detail).length - 1, 1, "detail 不应在顶部状态行与进度框重复出现");
  assert.doesNotMatch(html, /data-hs-detail="true"/);
  assert.match(html, /data-hs-counts="true">已同步 3 条 · 待同步 1 条</);
  assert.match(html, /cli-progress-bytes">处理中…</);
  assert.doesNotMatch(html, /已下载 0 MB/);
  assert.doesNotMatch(html, /正在下载组件…/);
});

test("语义记忆引擎安装中未知总量有字节时显示已写入，已知总量显示百分比，空 detail 回退阶段名", () => {
  assert(api);
  const mb = 1024 * 1024;

  const unknownTotalWithBytes = api.renderHindsightCard(makeHindsightStatus({
    state: "installing",
    operation: "install",
    detail: "正在下载本地向量模型和重排器",
    progress: { phase: "downloading", downloadedBytes: 120 * mb, totalBytes: null },
  }));
  assert.match(unknownTotalWithBytes, /cli-progress-bytes">已写入 120\.0 MB</);

  const knownTotal = api.renderHindsightCard(makeHindsightStatus({
    state: "installing",
    operation: "install",
    detail: "正在下载独立运行环境",
    progress: { phase: "downloading", downloadedBytes: 50 * mb, totalBytes: 200 * mb },
  }));
  assert.match(knownTotal, /cli-progress-bytes">已下载 50\.0 MB \/ 200\.0 MB（25%）</);

  const blankDetail = api.renderHindsightCard(makeHindsightStatus({
    state: "installing",
    operation: "install",
    detail: "   ",
    progress: { phase: "extracting", downloadedBytes: 0, totalBytes: null },
  }));
  assert.match(blankDetail, /<strong>正在安全解压…<\/strong>/);
  assert.match(blankDetail, /cli-progress-bytes">处理中…</);

  const readyHtml = api.renderHindsightCard(makeHindsightStatus({
    state: "ready",
    installed: true,
    operation: null,
    detail: "语义记忆引擎运行正常",
  }));
  assert.match(readyHtml, /data-hs-detail="true">语义记忆引擎运行正常</);
});

test("HindsightInstallPanel 在安装/启动/停止/重建期间锁定安装来源、代理选择与安装按钮", () => {
  assert(api);
  const busyStates: readonly Partial<HindsightStatus>[] = [
    { state: "installing", operation: "install" },
    { state: "starting", operation: "start" },
    { state: "ready", operation: "stop" },
    { state: "ready", operation: "rebuild" },
    { state: "starting", operation: null },
  ];

  for (const patch of busyStates) {
    const html = api.renderInstallPanel(makeHindsightStatus(patch), sampleProxies, null);
    for (const mirror of ["auto", "official", "china"]) {
      const btnMatch = html.match(new RegExp(`<button[^>]*data-hs-mirror="${mirror}"[^>]*>`));
      assert(btnMatch, `缺少 ${mirror} 按钮`);
      assert.match(btnMatch[0], /\bdisabled=""/, `状态 ${JSON.stringify(patch)} 下应禁用 ${mirror}`);
    }
    const proxyMatch = html.match(/<button[^>]*id="hs-install-proxy"[^>]*>/);
    assert(proxyMatch, "缺少代理选择按钮");
    assert.match(proxyMatch[0], /\bdisabled=""/, `状态 ${JSON.stringify(patch)} 下应禁用代理选择`);

    const installBtnMatch = html.match(/<button[^>]*id="btn-hs-install"[^>]*>/);
    assert(installBtnMatch, "缺少安装按钮");
    assert.match(installBtnMatch[0], /\bdisabled=""/, `状态 ${JSON.stringify(patch)} 下应禁用安装按钮`);
  }

  const idleHtml = api.renderInstallPanel(makeHindsightStatus({ state: "not_installed", operation: null }), sampleProxies, null);
  for (const mirror of ["auto", "official", "china"]) {
    const btnMatch = idleHtml.match(new RegExp(`<button[^>]*data-hs-mirror="${mirror}"[^>]*>`));
    assert(btnMatch);
    assert.doesNotMatch(btnMatch[0], /\bdisabled=/);
  }
  const idleProxyMatch = idleHtml.match(/<button[^>]*id="hs-install-proxy"[^>]*>/);
  assert(idleProxyMatch);
  assert.doesNotMatch(idleProxyMatch[0], /\bdisabled=/);
  const idleInstallMatch = idleHtml.match(/<button[^>]*id="btn-hs-install"[^>]*>/);
  assert(idleInstallMatch);
  assert.doesNotMatch(idleInstallMatch[0], /\bdisabled=/);
});

test("本机操控驱动卡片区分完整性状态异常与系统平台暂不支持", () => {
  assert(api);

  for (const error of ["integrity_error", "integrity_mismatch"] as const) {
    const html = api.renderHostDriverCard(makeDriverStatus({ availableVersion: null, error }));
    assert.match(html, /<span class="tag tag-danger">驱动状态异常<\/span>/);
    assert.match(html, /<button[^>]*id="btn-driver-install"[^>]*disabled=""[^>]*>驱动状态异常<\/button>/);
    assert.doesNotMatch(html, /当前系统平台暂不支持|当前平台暂不支持/);
  }

  const retryableMismatch = api.renderHostDriverCard(makeDriverStatus({
    availableVersion: "0.76.3",
    error: "integrity_mismatch",
  }));
  assert.match(retryableMismatch, /可安装官方版 v0\.76\.3/);
  const retryBtn = retryableMismatch.match(/<button[^>]*id="btn-driver-install"[^>]*>安装独立驱动（v0\.76\.3）<\/button>/);
  assert(retryBtn, "存在可用版本且下载校验失败时应允许重试安装");
  assert.doesNotMatch(retryBtn[0], /\bdisabled=/);

  for (const error of [null, "unsupported_platform"] as const) {
    const unsupported = api.renderHostDriverCard(makeDriverStatus({ availableVersion: null, error }));
    assert.match(unsupported, /<span class="tag">当前系统平台暂不支持<\/span>/);
    assert.match(unsupported, /<button[^>]*id="btn-driver-install"[^>]*disabled=""[^>]*>当前平台暂不支持<\/button>/);
    assert.doesNotMatch(unsupported, /驱动状态异常/);
  }
});

test("macOS 原生视觉操控引擎就绪态直显内置就绪并折叠外部 CuaDriver 兼容区", () => {
  assert(api);
  const nativeHtml = api.renderHostDriverCard(makeDriverStatus({
    installed: true,
    version: "native-macos",
    daemonRunning: true,
    engineKind: "native_macos",
    nativeReady: true,
  }));
  assert.match(nativeHtml, /data-driver-state="native_ready"/);
  assert.match(nativeHtml, /data-native-engine="native_macos"/);
  assert.match(nativeHtml, /macOS 原生视觉操控引擎 · 内置就绪/);
  assert.match(nativeHtml, /data-native-ready-badge="true">内置就绪/);
  assert.match(nativeHtml, /免安装外部驱动/);
  assert.match(nativeHtml, /<details[^>]*data-legacy-cua-compat="true"[^>]*>/);
  assert.doesNotMatch(nativeHtml, /<details[^>]*open[^>]*data-legacy-cua-compat="true"/);
  assert.doesNotMatch(nativeHtml, /id="btn-driver-install"/, "macOS 原生引擎就绪后不再引导安装外部 CuaDriver");
});

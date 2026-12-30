import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { HindsightStatus, ProxyProfile } from "@pios/contracts";
import { SAPI_SCRIPT } from "../apps/desktop/voice-win32-tts.ts";
import {
  matchesWindowsDaemonPath, parseWindowsDaemonPids, reapStaleDaemons, WINDOWS_PROCESS_LIST_SCRIPT,
} from "../packages/platform/src/hindsight-daemon.ts";
import { hindsightStore, windowsSystemRoot } from "../packages/platform/src/hindsight-store.ts";
import { windowsSystemEnv } from "../packages/platform/src/ownership.ts";
import { acquireWriter } from "../packages/platform/src/writer.ts";
import { fixture, repo } from "./support.ts";
import type { ConsolePlatform } from "../apps/console/src/api/platform.ts";

interface HindsightPlatformHarness {
  readonly renderCard: (status: HindsightStatus, proxies: readonly ProxyProfile[], platform?: ConsolePlatform) => string;
  readonly renderPanel: (
    status: HindsightStatus,
    proxies: readonly ProxyProfile[],
    variant: "first" | "retry",
    platform?: ConsolePlatform,
  ) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0windows-hardening-hindsight-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsHindsightCard } from "/src/components/SettingsHindsightCard.tsx";
import { HindsightInstallPanel } from "/src/components/HindsightInstallPanel.tsx";

const noop = async () => {};
const actions = {
  status: null, busyKey: null, loadFailed: false, actionError: null,
  refresh: noop, configure: noop, install: noop, cancel: noop,
  start: noop, stop: noop, rebuild: noop, consolidate: noop,
};

export const renderCard = (status, proxies = [], platform) =>
  renderToStaticMarkup(createElement(SettingsHindsightCard, {
    status, actions, proxies, allowedModels: [], platform,
  }));

export const renderPanel = (status, proxies = [], variant = "first", platform) =>
  renderToStaticMarkup(createElement(HindsightInstallPanel, {
    status, actions, proxies, variant, showInstallButton: true, platform,
  }));
`;

let viteServer: ViteDevServer | null = null;
let harness: HindsightPlatformHarness | null = null;

before(async () => {
  viteServer = await createServer({
    root: consoleRoot,
    appType: "custom",
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "windows-hardening-hindsight-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  harness = await viteServer.ssrLoadModule(virtualId) as HindsightPlatformHarness;
});

after(async () => {
  await viteServer?.close();
  viteServer = null;
  harness = null;
});

function makeStatus(patch: Partial<HindsightStatus> = {}, cfgPatch: Partial<HindsightStatus["config"]> = {}): HindsightStatus {
  return {
    version: "1.3.0",
    state: "not_installed",
    installed: false,
    uvInstalled: false,
    envInstalled: false,
    embeddingReady: false,
    rerankerReady: false,
    operation: null,
    detail: "请先安装所选本地环境与模型",
    progress: null,
    pendingSync: 0,
    syncedCount: 0,
    lastError: null,
    lastErrorDetail: null,
    config: {
      enabled: true,
      mode: "local",
      mirror: "auto",
      proxyId: null,
      embeddingModel: "intfloat/multilingual-e5-small",
      reranker: "ms-marco-MultiBERT-L-12",
      llmModel: null,
      remoteUrl: null,
      hasRemoteKey: false,
      ...cfgPatch,
    },
    ...patch,
  };
}

test("Windows SAPI 与进程枚举脚本均只使用纯 .NET BCL，零 cmdlet 与管道", () => {
  assert.match(SAPI_SCRIPT, /\[Reflection\.Assembly\]::LoadWithPartialName\('System\.Speech'\)/);
  assert.match(SAPI_SCRIPT, /PIOS_SAPI_TEXT_B64/);
  assert.match(SAPI_SCRIPT, /PIOS_SAPI_VOICE_B64/);
  assert.match(SAPI_SCRIPT, /\[System\.Speech\.Synthesis\.SpeechSynthesizer\]::new\(\)/);
  assert.doesNotMatch(SAPI_SCRIPT, /\||\b(?:Add-Type|ConvertFrom-Json|Where-Object|Select-Object|ForEach-Object|New-Object)\b/i);

  assert.match(WINDOWS_PROCESS_LIST_SCRIPT, /\[Console\]::OutputEncoding = \[Text\.UTF8Encoding\]::new\(\$false\)/);
  assert.match(WINDOWS_PROCESS_LIST_SCRIPT, /\[Diagnostics\.Process\]::GetProcesses\(\)/);
  assert.doesNotMatch(WINDOWS_PROCESS_LIST_SCRIPT, /\||\b(?:Get-CimInstance|Get-WmiObject|Get-Process|Where-Object|Select-Object|ForEach-Object)\b/i);

  if (process.platform === "win32") {
    const root = windowsSystemRoot();
    const ps = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    // Empty text skips Speak() while still exercising assembly loading, voice enumeration and empty env handling.
    execFileSync(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None",
      "-EncodedCommand", Buffer.from(SAPI_SCRIPT, "utf16le").toString("base64")], {
      env: windowsSystemEnv(root, { PIOS_SAPI_TEXT_B64: "", PIOS_SAPI_VOICE_B64: "" }),
      windowsHide: true, timeout: 15_000,
    });
  }
});

test("Windows Hindsight 孤儿进程路径匹配严格限定受管根目录，并支持非 ASCII 用户名", async t => {
  const root = "C:\\Users\\example\\AppData\\Local\\PiOS-Data\\hindsight";
  const cnRoot = "D:\\示例目录\\PiOS-Data\\hindsight";
  const roots = [root, cnRoot];

  assert.equal(matchesWindowsDaemonPath(`${root}\\project\\.venv\\Scripts\\hindsight-api.exe`, roots), true);
  assert.equal(matchesWindowsDaemonPath(`${root.toUpperCase()}\\HOME\\.PG0\\installation\\bin\\postgres.exe`, roots), true);
  assert.equal(matchesWindowsDaemonPath(`${cnRoot}\\python\\cpython-3.12.8\\python.exe`, roots), true);
  assert.equal(matchesWindowsDaemonPath(`${cnRoot}\\python\\cpython-3.12.8\\pythonw.exe`, roots), true);

  for (const outsider of [
    `${root}-other\\project\\.venv\\Scripts\\hindsight-api.exe`,
    `${root}\\uv\\0.13.7\\uv.exe`,
    "C:\\Python312\\python.exe",
    "C:\\Program Files\\PostgreSQL\\16\\bin\\postgres.exe",
    "relative\\python.exe",
    "",
  ]) {
    assert.equal(matchesWindowsDaemonPath(outsider, roots), false, outsider);
  }

  const output = [
    `1\t${root}\\project\\.venv\\Scripts\\hindsight-api.exe`,
    `4200\t${root}\\project\\.venv\\Scripts\\hindsight-api.exe`,
    `4201\t${cnRoot}\\home\\.pg0\\bin\\postgres.exe`,
    `4202\t${root}\\uv\\0.13.7\\uv.exe`,
    `4203\t${cnRoot}\\python\\cpython-3.12\\python.exe`,
    `4203\t${cnRoot}\\python\\cpython-3.12\\python.exe`,
    `9999\tC:\\Windows\\System32\\cmd.exe`,
  ].join("\r\n");
  assert.deepEqual(parseWindowsDaemonPids(output, roots, 4201), [4200, 4203]);

  const writer = acquireWriter(fixture(t));
  try {
    const store = hindsightStore(writer);
    const reaped = await reapStaleDaemons(store);
    assert.deepEqual(reaped, []);
    const pgDir = join(store.directory("home"), ".pg0");
    mkdirSync(pgDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(pgDir, "marker"), "ok");
    store.resetVectors();
    assert.equal(existsSync(pgDir), false);
  } finally {
    writer.close();
  }
});

test("Windows 动态 SystemRoot、Defender 临时目录清理与 WKWebView 统一剪贴板接线", () => {
  for (const rel of [
    "packages/platform/src/process-group.ts",
    "packages/platform/src/desktop-cli.ts",
    "packages/platform/src/cua-focus.ts",
    "apps/desktop/tailscale-helper.ts",
    "apps/desktop/docker-helper.ts",
  ]) {
    const src = readFileSync(join(repo, rel), "utf8");
    assert.match(src, /windowsSystemRoot\(/, rel);
    assert.doesNotMatch(src, /"C:\\\\Windows\\\\System32\\\\/, rel);
  }

  for (const rel of [
    "packages/platform/src/hindsight-store.ts",
    "packages/platform/src/cua-install.ts",
    "packages/platform/src/local-asr-install.ts",
    "packages/platform/src/local-voice-assets.ts",
  ]) {
    const src = readFileSync(join(repo, rel), "utf8");
    assert.match(src, /removePrivateTempDir\(/, rel);
    assert.doesNotMatch(src, /rmSync\([^)]*recursive:\s*true/, rel);
  }

  for (const rel of [
    "apps/console/src/components/RemoteAndPeersSection.tsx",
    "apps/console/src/api/skill-bundle-helpers.ts",
  ]) {
    const src = readFileSync(join(repo, rel), "utf8");
    assert.match(src, /copyPlainText/, rel);
    assert.doesNotMatch(src, /navigator\.clipboard\.writeText/, rel);
  }
});

test("Windows 本地语义引擎不误导配置固定代理，且支持一键清除旧代理绑定", () => {
  assert.ok(harness);
  const proxies: readonly ProxyProfile[] = [{ id: "hk-proxy", url: "http://127.0.0.1:7890" }];

  const winCardHtml = harness.renderCard(
    makeStatus({ state: "error", lastError: "transport_failed" }),
    [],
    "windows",
  );
  assert.match(winCardHtml, /切换「国内镜像」或「自动选择」/);
  assert.doesNotMatch(winCardHtml, /固定代理后重试/);
  assert.match(winCardHtml, /data-hs-win-proxy-unsupported="true"/);
  assert.doesNotMatch(winCardHtml, /id="hs-install-proxy"/);
  assert.doesNotMatch(winCardHtml, /去配置代理/);

  const winBoundPanelHtml = harness.renderPanel(
    makeStatus({}, { proxyId: "hk-proxy" }),
    proxies,
    "retry",
    "windows",
  );
  assert.match(winBoundPanelHtml, /换个镜像来源，再试一次/);
  assert.match(winBoundPanelHtml, /data-hs-win-proxy-unsupported="true"/);
  assert.match(winBoundPanelHtml, /id="btn-hs-clear-proxy"/);
  assert.match(winBoundPanelHtml, /清除已绑定的固定代理/);
  assert.doesNotMatch(winBoundPanelHtml, /id="hs-install-proxy"/);

  const macPanelHtml = harness.renderPanel(
    makeStatus({}, { proxyId: null }),
    proxies,
    "retry",
    "macos",
  );
  assert.match(macPanelHtml, /换个来源或配代理，再试一次/);
  assert.match(macPanelHtml, /id="hs-install-proxy"/);
  assert.doesNotMatch(macPanelHtml, /data-hs-win-proxy-unsupported="true"/);
});

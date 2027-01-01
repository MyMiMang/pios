import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { ConsoleErrorCode } from "../apps/console/src/api/ipc-errors.ts";
import type { ConsolePlatform } from "../apps/console/src/api/platform.ts";

interface GateRenderOpts {
  readonly state: "checking" | "external" | "blocked" | "remote_pair";
  readonly errorCode?: ConsoleErrorCode | undefined;
  readonly platform?: ConsolePlatform | undefined;
}
interface StartupGateHarness {
  readonly renderGate: (opts: GateRenderOpts) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-startup-gate-harness.tsx";
const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StartupGate } from "/src/components/StartupGate.tsx";

export const renderGate = (opts) =>
  renderToStaticMarkup(createElement(StartupGate, {
    state: opts.state,
    errorCode: opts.errorCode,
    platform: opts.platform,
    onRetry: () => {},
  }));
`;

const RAW_CODE_RE = /\b(?:busy|denied|ipc_timeout|identity_mismatch|unavailable|transport_error|verify_sidecar|sidecar)\b/i;

let vite: ViteDevServer | null = null;
let ui: StartupGateHarness | null = null;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    appType: "custom",
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "console-startup-gate-harness",
      resolveId(id) { return id === virtualId ? id : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  ui = (await vite.ssrLoadModule(virtualId)) as StartupGateHarness;
});

after(async () => {
  await vite?.close();
  vite = null;
  ui = null;
});

test("1. blocked 按 5 类 errorCode 精准展示对应中文标题与指引，互不混淆且零英文错误码泄漏", () => {
  assert.ok(ui);
  // busy: 另一份实例占用同一数据目录
  const busyHtml = ui.renderGate({ state: "blocked", errorCode: "busy", platform: "windows" });
  assert.match(busyHtml, /<h1>数据目录正被另一份应用占用<\/h1>/);
  assert.match(busyHtml, /另一份 PiOS 正在使用同一数据目录/);
  assert.match(busyHtml, /data-state="blocked"/);
  assert.match(busyHtml, /重试连接/);
  assert.doesNotMatch(busyHtml, RAW_CODE_RE);

  // denied (Windows): 指向 %LOCALAPPDATA%\PiOS-Data，绝不误报另一份应用占用
  const deniedWin = ui.renderGate({ state: "blocked", errorCode: "denied", platform: "windows" });
  assert.match(deniedWin, /<h1>数据目录权限核验未通过<\/h1>/);
  assert.ok(deniedWin.includes("%LOCALAPPDATA%\\PiOS-Data"), "Windows denied 须给出 %LOCALAPPDATA%\\PiOS-Data 指引");
  assert.doesNotMatch(deniedWin, /另一份|同一数据目录|~\/Library\/Application Support\/PiOS/);
  assert.doesNotMatch(deniedWin, RAW_CODE_RE);

  // denied (macOS): 指向 ~/Library/Application Support/PiOS，绝不误报另一份应用占用
  const deniedMac = ui.renderGate({ state: "blocked", errorCode: "denied", platform: "macos" });
  assert.match(deniedMac, /<h1>数据目录权限核验未通过<\/h1>/);
  assert.ok(deniedMac.includes("~/Library/Application Support/PiOS"), "macOS denied 须给出 ~/Library/Application Support/PiOS 指引");
  assert.doesNotMatch(deniedMac, /另一份|同一数据目录|%LOCALAPPDATA%/);
  assert.doesNotMatch(deniedMac, RAW_CODE_RE);

  // ipc_timeout (Windows & macOS): 启动超时，不误报另一份应用占用
  const timeoutWin = ui.renderGate({ state: "blocked", errorCode: "ipc_timeout", platform: "windows" });
  assert.match(timeoutWin, /<h1>本机后台服务启动超时<\/h1>/);
  assert.match(timeoutWin, /安全软件.*扫描拦截|加入信任/);
  assert.doesNotMatch(timeoutWin, /另一份|数据目录/);
  assert.doesNotMatch(timeoutWin, RAW_CODE_RE);

  const timeoutMac = ui.renderGate({ state: "blocked", errorCode: "ipc_timeout", platform: "macos" });
  assert.match(timeoutMac, /<h1>本机后台服务启动超时<\/h1>/);
  assert.match(timeoutMac, /负载较高|初始化尚未完成/);
  assert.doesNotMatch(timeoutMac, /另一份|数据目录|Windows/);
  assert.doesNotMatch(timeoutMac, RAW_CODE_RE);

  // identity_mismatch: 服务身份指纹不匹配
  const mismatchHtml = ui.renderGate({ state: "blocked", errorCode: "identity_mismatch", platform: "macos" });
  assert.match(mismatchHtml, /<h1>本机服务身份校验不匹配<\/h1>/);
  assert.match(mismatchHtml, /身份指纹不一致/);
  assert.doesNotMatch(mismatchHtml, /另一份|数据目录/);
  assert.doesNotMatch(mismatchHtml, RAW_CODE_RE);

  // unavailable / undefined / 其他兜底: 通用未能连接本机后台服务
  for (const code of ["unavailable", undefined, "transport_error"] as const) {
    const html = ui.renderGate({ state: "blocked", errorCode: code, platform: "windows" });
    assert.match(html, /<h1>未能连接本机后台服务<\/h1>/);
    assert.match(html, /暂时无法连接到本机后台服务/);
    assert.doesNotMatch(html, /另一份|数据目录/);
    assert.doesNotMatch(html, RAW_CODE_RE);
  }
});

test("2. checking 与 external 状态保持原样，且 App.tsx 准确透传 blocked errorCode 并符合行数红线", () => {
  assert.ok(ui);
  const checkingHtml = ui.renderGate({ state: "checking", platform: "macos" });
  assert.match(checkingHtml, /data-state="checking"/);
  assert.match(checkingHtml, /<h1>正在核验本机服务<\/h1>/);
  assert.match(checkingHtml, /disabled=""/);
  assert.match(checkingHtml, /核验中…/);

  const externalHtml = ui.renderGate({ state: "external", platform: "windows" });
  assert.match(externalHtml, /data-state="external"/);
  assert.match(externalHtml, /<h1>请从桌面应用打开<\/h1>/);
  assert.doesNotMatch(externalHtml, /重试连接/);

  const appSrc = readFileSync(join(consoleRoot, "src/App.tsx"), "utf8");
  assert.match(appSrc, /<StartupGate\b[^>]*errorCode=\{app\.gate\.state === "blocked" \? app\.gate\.errorCode : undefined\}/);

  const gateSrc = readFileSync(join(consoleRoot, "src/components/StartupGate.tsx"), "utf8");
  const gateLines = (gateSrc.endsWith("\n") ? gateSrc.slice(0, -1) : gateSrc).split("\n");
  assert.ok(gateLines.length <= 120, `StartupGate.tsx exceeds 120 lines (${gateLines.length})`);
  assert.ok(!gateLines.some(l => /[ \t]$/.test(l)), "StartupGate.tsx must not have trailing whitespace");
  assert.doesNotMatch(gateSrc, /(?::\s*any\b|\bas\s+any\b|<select[\s>])/i);
});

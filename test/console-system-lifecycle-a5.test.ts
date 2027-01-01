import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  defaultSystemLifecycleState,
  type StreamFrame,
  type SystemLifecycleState,
  type UpdateHistoryRecord,
} from "@pios/contracts";
import { createServer, type ViteDevServer } from "vite";
import { createHostTransport } from "../apps/console/src/api/client.ts";
import { createDemoTransport } from "../apps/console/src/api/demo-transport.ts";
import {
  deriveEffectiveSystemLifecycle,
  EXPECTED_RESTART_GRACE_MS,
  formatLifecyclePolicySummary,
  formatLifecycleReasonToChinese,
  formatSystemLifecycleBanner,
  formatUpdateHistoryItem,
  resolveRecoveredToast,
} from "../apps/console/src/api/system-lifecycle-format.ts";
import { shouldSuppressStartupGateBlocked } from "../apps/console/src/state/useConsoleApp.ts";
import {
  executeStreamRecovery,
  extractLatestSystemLifecycle,
} from "../apps/console/src/state/useHostLiveSync.ts";

interface CssMotionViolation {
  readonly file: string;
  readonly line: number;
  readonly context: string;
  readonly property: string;
  readonly snippet: string;
}

interface MountedBanner {
  readonly html: () => string;
  readonly toggleDetail: () => boolean;
  readonly clickDismiss: () => boolean;
  readonly getDismissedKeys: () => readonly string[];
}

interface LifecycleUiHarness {
  readonly renderBannerStatic: (
    lifecycle: SystemLifecycleState | null,
    dismissedKey?: string | null,
  ) => string;
  readonly mountBanner: (
    lifecycle: SystemLifecycleState | null,
    dismissedKey?: string | null,
  ) => MountedBanner;
  readonly renderAboutStatic: (lifecycle: SystemLifecycleState | null) => string;
  readonly renderSettingsAboutStatic: (lifecycle: SystemLifecycleState | null) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const statefulReactId = "\0lifecycle-stateful-react";
const virtualId = "\0console-system-lifecycle-harness.tsx";
const { scanCssMotionViolations } = (await import(
  new URL("../scripts/css-motion-guard.mjs", import.meta.url).href,
)) as {
  readonly scanCssMotionViolations: (cssText: string, file?: string) => readonly CssMotionViolation[];
};

const statefulReactSource = `
import * as RealReact from "react";
export * from "react";
export default RealReact;
let ctx = null;
export function __setHookCtx(next) { ctx = next; }
function slot() { return ctx.path + "#" + (ctx.cursor++); }
export function useState(init) {
  if (!ctx) return RealReact.useState(init);
  const { states } = ctx, key = slot();
  if (!states.has(key)) states.set(key, typeof init === "function" ? init() : init);
  const set = (next) => { const prev = states.get(key); states.set(key, typeof next === "function" ? next(prev) : next); };
  return [states.get(key), set];
}
export function useRef(init) {
  if (!ctx) return RealReact.useRef(init);
  const key = slot();
  if (!ctx.states.has(key)) ctx.states.set(key, { current: init });
  return ctx.states.get(key);
}
export function useId() {
  if (!ctx) return RealReact.useId();
  const key = slot();
  if (!ctx.states.has(key)) ctx.states.set(key, "sl-" + (++ctx.idSeq));
  return ctx.states.get(key);
}
export function useEffect() { if (!ctx) return RealReact.useEffect(...arguments); }
export function useLayoutEffect() { if (!ctx) return RealReact.useLayoutEffect(...arguments); }
export function useCallback(fn) { return ctx ? fn : RealReact.useCallback(fn, arguments[1]); }
export function useMemo(fn) { return ctx ? fn : RealReact.useMemo(fn, arguments[1]); }
export function useContext(c) { return ctx ? c._currentValue : RealReact.useContext(c); }
`;

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { __setHookCtx } from "${statefulReactId}";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { SettingsAboutPanel } from "/src/components/SettingsAboutPanel.tsx";
import { SettingsWorkbench } from "/src/components/SettingsWorkbench.tsx";
import { SystemLifecycleBanner } from "/src/components/SystemLifecycleBanner.tsx";

const noop = () => {}, noopAsync = async () => null, FRAG = Symbol.for("react.fragment");
function expand(node, bag, path) {
  if (node == null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((c, i) => expand(c, bag, path + "[" + i + "]"));
  if (typeof node.type === "function") {
    const prev = { states: bag.states, path: path + "/" + (node.type.name || "Fn"), cursor: 0, idSeq: bag.idSeq };
    __setHookCtx(prev);
    let rendered;
    try { rendered = node.type(node.props); } finally { bag.idSeq = prev.idSeq; __setHookCtx(null); }
    return expand(rendered, bag, prev.path);
  }
  if (node.type === FRAG) return expand(node.props?.children, bag, path + "/F");
  if (node.props && node.props.children !== undefined) {
    return { ...node, props: { ...node.props, children: expand(node.props.children, bag, path + "/" + String(node.type)) } };
  }
  return node;
}
function findNode(node, pred) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const x of node) { const h = findNode(x, pred); if (h) return h; } return null; }
  if (pred(node)) return node;
  return node.props && node.props.children !== undefined ? findNode(node.props.children, pred) : null;
}

export const renderBannerStatic = (lifecycle, dismissedKey = null) =>
  renderToStaticMarkup(createElement(SystemLifecycleBanner, { lifecycle, dismissedKey, onDismiss: noop }));

export const mountBanner = (lifecycle, dismissedKey = null) => {
  const bag = { states: new Map(), idSeq: 0 };
  const dismissedKeys = [];
  const renderTree = () => expand(
    createElement(SystemLifecycleBanner, {
      lifecycle,
      dismissedKey,
      onDismiss: (k) => dismissedKeys.push(k),
    }),
    bag,
    "root",
  );
  return {
    html: () => {
      const tree = renderTree();
      return tree ? renderToStaticMarkup(tree) : "";
    },
    toggleDetail: () => {
      const btn = findNode(renderTree(), n => n.props?.["data-lifecycle-action"] === "toggle-detail");
      if (!btn?.props?.onClick) return false;
      btn.props.onClick();
      return true;
    },
    clickDismiss: () => {
      const btn = findNode(renderTree(), n => n.props?.["data-lifecycle-action"] === "dismiss");
      if (!btn?.props?.onClick) return false;
      btn.props.onClick();
      return true;
    },
    getDismissedKeys: () => [...dismissedKeys],
  };
};

export const renderAboutStatic = (lifecycle) =>
  renderToStaticMarkup(createElement(SettingsAboutPanel, { systemLifecycle: lifecycle }));

export const renderSettingsAboutStatic = (lifecycle) => {
  const demo = createDefaultDemoProjection();
  return renderToStaticMarkup(createElement(SettingsWorkbench, {
    isDemo: true,
    activeTab: "about",
    settings: demo.settings,
    runtimeView: demo.runtimeView,
    cliStatus: demo.cliStatus,
    modelActions: {},
    toolPolicy: demo.toolPolicy,
    toolCapabilities: demo.toolCapabilities,
    hostDriverStatus: demo.hostDriverStatus,
    skills: demo.skills,
    skillCatalog: demo.skillCatalog,
    mcpExtensions: demo.mcpExtensions,
    policySavingKey: null,
    toolsAdmin: { busyKey: null, hostDriverStatus: demo.hostDriverStatus },
    hindsight: { status: null },
    permissions: { full: { enabled: false, rev: 1 }, unconfirmed: false, busy: false, error: null, setFullAccess: noopAsync, refresh: noopAsync },
    desktop: { view: null },
    piSettings: { workspaceDir: null, prompts: [], departmentWorkspaces: {} },
    phase3: { routines: [], extChannels: null, voiceConfig: null, localAsrStatus: null, localTtsStatus: null, localKwsStatus: null },
    departments: demo.snapshot.departments,
    privateScopes: demo.privateScopes,
    memorySyncSeq: 0,
    memoryBusyId: null,
    company: demo.snapshot.company,
    executive: demo.snapshot.executive,
    themePref: "dark",
    systemLifecycle: lifecycle,
    onSelectTab: noop,
    onClose: noop,
    onToggleSetting: noop,
    onToggleToolSwitch: noop,
    onSetTheme: noop,
    onSearchMemory: noopAsync,
    onPromoteMemory: noopAsync,
    onRevokeMemory: noopAsync,
  }));
};
`;

function makeLifecycle(patch: Partial<SystemLifecycleState>): SystemLifecycleState {
  return { ...defaultSystemLifecycleState(true, 1_798_775_400_000), ...patch };
}

function makeUpdateRecord(patch: Partial<UpdateHistoryRecord>): UpdateHistoryRecord {
  return {
    txId: "tx-001",
    outcome: "committed",
    oldBuild: "1.0.0-m1.1",
    newBuild: "1.0.0-m1.2",
    reason: "autonomous_update",
    failureReason: null,
    quarantinedFingerprint: null,
    resumedMissions: 2,
    startedAt: 1_798_775_300_000,
    finishedAt: 1_798_775_400_000,
    ...patch,
  };
}

let vite: ViteDevServer;
let ui: LifecycleUiHarness;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "lifecycle-a5-harness",
      resolveId(id) { return id === virtualId || id === statefulReactId ? id : null; },
      load(id) {
        if (id === statefulReactId) return statefulReactSource;
        if (id === virtualId) return harnessSource;
        return null;
      },
      transform(code, id) {
        return id.includes("/src/") && code.includes(`from "react"`)
          ? code.replaceAll(`from "react"`, `from "${statefulReactId}"`)
          : null;
      },
    }],
  });
  ui = (await vite.ssrLoadModule(virtualId)) as LifecycleUiHarness;
});

after(async () => {
  await vite?.close();
});

test("1. SystemLifecycleBanner 全部 6 态渲染、L2 详情展开/关闭与 recovered 单次去重 Toast", () => {
  // idle: zero DOM
  assert.equal(ui.renderBannerStatic(makeLifecycle({ phase: "idle" })), "");
  assert.equal(ui.renderBannerStatic(null), "");
  assert.equal(formatSystemLifecycleBanner(makeLifecycle({ phase: "idle" })), null);

  // draining
  const drainingHtml = ui.renderBannerStatic(makeLifecycle({
    phase: "draining", expectedRestart: true, inFlightMissions: 3, sealedCheckpoints: 2,
  }));
  assert.match(drainingHtml, /data-system-lifecycle-banner="true"/);
  assert.match(drainingHtml, /data-lifecycle-phase="draining"/);
  assert.match(drainingHtml, /已封存 2\/3 项/);
  assert.doesNotMatch(drainingHtml, /data-lifecycle-action="dismiss"/);

  // restarting
  const restartingHtml = ui.renderBannerStatic(makeLifecycle({
    phase: "restarting", expectedRestart: true, inFlightMissions: 2, sealedCheckpoints: 2,
  }));
  assert.match(restartingHtml, /data-lifecycle-phase="restarting"/);
  assert.match(restartingHtml, /正在切换到新版并重启/);
  assert.match(restartingHtml, /2 项任务会自动续跑/);

  // recovering
  const recoveringHtml = ui.renderBannerStatic(makeLifecycle({
    phase: "recovering", expectedRestart: true, inFlightMissions: 2, resumedMissions: 1,
  }));
  assert.match(recoveringHtml, /data-lifecycle-phase="recovering"/);
  assert.match(recoveringHtml, /正在恢复重启前进行中的任务/);
  assert.match(recoveringHtml, /已续跑 1\/2 项/);

  // rolled_back: warm hairline, L2 expand/collapse, dismiss, zero raw English codes
  const rollbackRecord = makeUpdateRecord({
    txId: "tx-rb-9",
    outcome: "rolled_back",
    oldBuild: "1.0.0-m1.1",
    newBuild: "1.0.0-m1.2",
    failureReason: "probe_timeout",
    quarantinedFingerprint: "sha256:bad-build",
    resumedMissions: 2,
  });
  const rolledBack = makeLifecycle({
    phase: "rolled_back",
    txId: "tx-rb-9",
    reason: "probe_timeout",
    resumedMissions: 2,
    lastUpdate: rollbackRecord,
    recentUpdates: [rollbackRecord],
  });
  const mounted = ui.mountBanner(rolledBack);
  const collapsedHtml = mounted.html();
  assert.match(collapsedHtml, /sl-banner--warn/);
  assert.match(collapsedHtml, /role="alert"/);
  assert.match(collapsedHtml, /新版启动未通过自检，已自动退回上一版本继续运行/);
  assert.match(collapsedHtml, /aria-expanded="false"/);
  assert.doesNotMatch(collapsedHtml, /data-lifecycle-detail="true"/);
  assert.doesNotMatch(collapsedHtml, /probe_timeout/);

  assert.equal(mounted.toggleDetail(), true);
  const expandedHtml = mounted.html();
  assert.match(expandedHtml, /aria-expanded="true"/);
  assert.match(expandedHtml, /data-lifecycle-detail="true"/);
  assert.match(expandedHtml, /v1\.0\.0-m1\.1 → v1\.0\.0-m1\.2/);
  assert.match(expandedHtml, /新版启动后未在规定时间内通过健康自检/);
  assert.match(expandedHtml, /已自动恢复 2 项进行中任务/);
  assert.match(expandedHtml, /该异常版本已自动隔离/);
  assert.doesNotMatch(expandedHtml, /probe_timeout|sha256:bad-build/);

  assert.equal(mounted.toggleDetail(), true);
  assert.doesNotMatch(mounted.html(), /data-lifecycle-detail="true"/);

  assert.equal(mounted.clickDismiss(), true);
  assert.deepEqual(mounted.getDismissedKeys(), ["tx-rb-9"]);
  assert.equal(ui.renderBannerStatic(rolledBack, "tx-rb-9"), "");
  assert.match(ui.renderBannerStatic({ ...rolledBack, txId: "tx-rb-10" }, "tx-rb-9"), /新版启动未通过自检/);

  // recovered: zero DOM + single deduplicated light Toast
  const recovered = makeLifecycle({
    phase: "recovered",
    txId: "tx-ok-3",
    resumedMissions: 2,
    lastUpdate: makeUpdateRecord({ txId: "tx-ok-3", resumedMissions: 2 }),
  });
  assert.equal(ui.renderBannerStatic(recovered), "");
  const toast1 = resolveRecoveredToast(recovered, null);
  assert.ok(toast1);
  assert.equal(toast1.key, "tx:tx-ok-3");
  assert.match(toast1.message, /已完成更新.*2 项任务已自动续跑/);
  assert.equal(resolveRecoveredToast(recovered, toast1.key), null);
  const toastZero = resolveRecoveredToast(
    makeLifecycle({ phase: "recovered", txId: "tx-ok-4", resumedMissions: 0, lastUpdate: null }),
    toast1.key,
  );
  assert.ok(toastZero);
  assert.match(toastZero.message, /已完成更新/);
});

test("2. expectedRestart 宽容窗口、StartupGate blocked 正反例、bootChanged 刷新与 transport 接口", async () => {
  const now = 1_798_775_400_000;
  const idle = makeLifecycle({ phase: "idle", expectedRestart: false });
  const restarting = makeLifecycle({ phase: "restarting", expectedRestart: true });

  // Positive: suppress StartupGate blocked during expected restart / grace window
  assert.equal(shouldSuppressStartupGateBlocked({
    errorCode: "ipc_restarting", hasLoadedWorkbench: false, lifecycle: idle, graceWindowUntilMs: null, nowMs: now,
  }), true);
  assert.equal(shouldSuppressStartupGateBlocked({
    errorCode: "unavailable", hasLoadedWorkbench: true, lifecycle: restarting, graceWindowUntilMs: now + EXPECTED_RESTART_GRACE_MS, nowMs: now,
  }), true);
  assert.equal(shouldSuppressStartupGateBlocked({
    errorCode: "transport_error", hasLoadedWorkbench: false, lifecycle: null, graceWindowUntilMs: now + 10_000, nowMs: now,
  }), true);
  assert.equal(shouldSuppressStartupGateBlocked({
    errorCode: "unavailable", hasLoadedWorkbench: true, lifecycle: idle, liveSyncPhase: "restarting", graceWindowUntilMs: null, nowMs: now,
  }), true);
  assert.equal(shouldSuppressStartupGateBlocked({
    errorCode: "ipc_timeout", hasLoadedWorkbench: true, lifecycle: makeLifecycle({ phase: "draining", expectedRestart: true }), graceWindowUntilMs: null, nowMs: now,
  }), true);

  // Negative: hard security errors, domain errors, expired grace window, unexpected offline MUST block
  for (const secCode of ["identity_mismatch", "forbidden_port", "origin_denied", "unauthorized"] as const) {
    assert.equal(shouldSuppressStartupGateBlocked({
      errorCode: secCode, hasLoadedWorkbench: true, lifecycle: restarting, liveSyncPhase: "restarting",
      graceWindowUntilMs: now + EXPECTED_RESTART_GRACE_MS, nowMs: now,
    }), false, `${secCode} must never be suppressed`);
  }
  assert.equal(shouldSuppressStartupGateBlocked({
    errorCode: "integrity_error", hasLoadedWorkbench: true, lifecycle: restarting, graceWindowUntilMs: now + 10_000, nowMs: now,
  }), false);
  assert.equal(shouldSuppressStartupGateBlocked({
    errorCode: "unavailable", hasLoadedWorkbench: false, lifecycle: restarting, graceWindowUntilMs: now, nowMs: now,
  }), false);
  assert.equal(shouldSuppressStartupGateBlocked({
    errorCode: "ipc_restarting", hasLoadedWorkbench: false, lifecycle: restarting, graceWindowUntilMs: now - 1, nowMs: now,
  }), false);
  assert.equal(shouldSuppressStartupGateBlocked({
    errorCode: "unavailable", hasLoadedWorkbench: false, lifecycle: idle, liveSyncPhase: "offline", graceWindowUntilMs: null, nowMs: now,
  }), false);

  // Effective lifecycle derivation across liveSyncPhase & startup recovery
  assert.equal(deriveEffectiveSystemLifecycle({
    lifecycle: idle, liveSyncPhase: "connected", inGraceWindow: false,
  })?.phase, "idle");
  assert.equal(deriveEffectiveSystemLifecycle({
    lifecycle: makeLifecycle({ phase: "draining", expectedRestart: true }), liveSyncPhase: "restarting", inGraceWindow: true,
  })?.phase, "restarting");
  assert.equal(deriveEffectiveSystemLifecycle({
    lifecycle: null, liveSyncPhase: "connected", inGraceWindow: true, startupRecovering: true,
  })?.phase, "restarting");

  // Stream frame extraction & bootChanged lifecycle refresh
  const frames: StreamFrame[] = [
    { seq: 1, kind: "system.lifecycle", lifecycle: makeLifecycle({ phase: "draining", expectedRestart: true }), runId: null, attempt: 0, missionId: null, messageId: null, text: "" },
    { seq: 2, kind: "system.lifecycle", lifecycle: restarting, runId: null, attempt: 0, missionId: null, messageId: null, text: "" },
  ];
  assert.equal(extractLatestSystemLifecycle(frames)?.phase, "restarting");

  let lifecycleRefreshes = 0;
  const bootOutcome = await executeStreamRecovery({
    reason: "boot",
    bootChanged: true,
    outageDurationMs: 3200,
    initialized: true,
    drafts: new Map(),
    flushDrafts: () => {},
    clearHostActions: () => {},
    getEventCursor: () => 10,
    setEventCursor: () => {},
    onReconcile: async () => 12,
    onFullResync: async () => 12,
    onSystemLifecycleRefresh: async () => { lifecycleRefreshes += 1; },
  });
  assert.equal(bootOutcome.mode, "full");
  assert.equal(lifecycleRefreshes, 1);

  // Host & Demo transports expose getSystemLifecycleStatus
  const invoked: unknown[] = [];
  const sampleLifecycle = makeLifecycle({ phase: "recovering", resumedMissions: 1 });
  const hostTransport = createHostTransport(async (cmd, args) => {
    invoked.push([cmd, args]);
    return { ok: true, value: sampleLifecycle };
  });
  const gotHost = await hostTransport.getSystemLifecycleStatus?.();
  assert.deepEqual(gotHost, sampleLifecycle);
  assert.deepEqual(invoked[0], ["company_command", { command: { kind: "system.lifecycle.status" } }]);

  const demoTransport = createDemoTransport("default");
  const gotDemo = await demoTransport.getSystemLifecycleStatus?.();
  assert.equal(gotDemo?.phase, "idle");
  assert.equal(gotDemo?.policy.mode, "safe_autonomous");
  assert.equal(gotDemo?.policy.supported, true);
  assert.equal(gotDemo?.policy.rollbackProtected, true);
});

test("3. SettingsAboutPanel 与 SettingsWorkbench 真实安全无人升级策略与更新/回退历史渲染", () => {
  // Empty history with supported policy
  const emptyHtml = ui.renderAboutStatic(makeLifecycle({ recentUpdates: [] }));
  assert.match(emptyHtml, /安全无人升级/);
  assert.match(emptyHtml, /已启用 · 失败自动回滚/);
  assert.match(emptyHtml, /更新前自动排空保存各项目进度/);
  assert.match(emptyHtml, /最近更新与回退记录/);
  assert.match(emptyHtml, /data-update-history-empty="true"/);
  assert.doesNotMatch(emptyHtml, /已禁用|不静默升级/);

  // Unsupported platform policy still never says "已禁用"
  const unsupportedPolicy = formatLifecyclePolicySummary({
    mode: "safe_autonomous", supported: false, rollbackProtected: false, quarantinedBuilds: [],
  });
  assert.doesNotMatch(unsupportedPolicy.badgeText, /已禁用/);
  const unsupportedHtml = ui.renderAboutStatic(makeLifecycle({
    policy: { mode: "safe_autonomous", supported: false, rollbackProtected: false, quarantinedBuilds: [] },
  }));
  assert.match(unsupportedHtml, /当前平台未开启自动换包/);
  assert.doesNotMatch(unsupportedHtml, /已禁用|不静默升级/);

  // Populated history rendered through full SettingsWorkbench (about tab)
  const historyLifecycle = makeLifecycle({
    policy: { mode: "safe_autonomous", supported: true, rollbackProtected: true, quarantinedBuilds: ["sha256:bad"] },
    recentUpdates: [
      makeUpdateRecord({ txId: "tx-c1", outcome: "committed", oldBuild: "1.0.0-m1.0", newBuild: "1.0.0-m1.1", reason: "autonomous_update", resumedMissions: 3 }),
      makeUpdateRecord({ txId: "tx-r2", outcome: "rolled_back", oldBuild: "1.0.0-m1.1", newBuild: "1.0.0-m1.2", failureReason: "candidate_crashed", quarantinedFingerprint: "sha256:bad", resumedMissions: 2 }),
      makeUpdateRecord({ txId: "tx-d3", outcome: "deferred", oldBuild: "1.0.0-m1.1", newBuild: "1.0.0-m1.3", failureReason: "unresolved_unknown_effects", resumedMissions: 0 }),
    ],
  });
  const wbHtml = ui.renderSettingsAboutStatic(historyLifecycle);
  assert.match(wbHtml, /data-update-history-list="true"/);
  assert.match(wbHtml, /已完成/);
  assert.match(wbHtml, /已自动回退/);
  assert.match(wbHtml, /已顺延/);
  assert.match(wbHtml, /自动续跑 3 项任务/);
  assert.match(wbHtml, /新版启动过程中发生异常退出/);
  assert.match(wbHtml, /存在尚未确认结果的外部操作/);
  assert.match(wbHtml, /异常版本已隔离/);
  assert.doesNotMatch(wbHtml, /已禁用|不静默升级|candidate_crashed|unresolved_unknown_effects|autonomous_update/);
});

test("4. 英文错误码/路径零泄漏、CSS 零布局重排守卫与静态工程红线", () => {
  const rawCodes = [
    "probe_timeout",
    "candidate_crashed",
    "unresolved_unknown_effects",
    "build_quarantined",
    "drain_timeout",
    "tool_bridge_unready",
    "ledger_incompatible",
    "checkpoint_mismatch",
    "lease_expired",
    "swap_failed",
    "ipc_restarting",
    `probe_timeout: waited 15000ms on ${["", "Users", "sample", "Library", "Application Support", "PiOS", "runtime.sock"].join("/")}`,
    "新版自检失败（candidate_crashed） /tmp/pios-app.sock",
    "unknown_internal_fault_code",
  ];
  for (const raw of rawCodes) {
    const zh = formatLifecycleReasonToChinese(raw, "failure");
    assert.ok(/[\u4e00-\u9fff]/.test(zh), `Expected Chinese copy for ${raw}, got: ${zh}`);
    assert.doesNotMatch(zh, /\b[a-z]+_[a-z0-9_]+\b/i, `Leaked snake_case error code for ${raw}: ${zh}`);
    assert.doesNotMatch(zh, /\/(?:Users|tmp|Library)\//, `Leaked filesystem path for ${raw}: ${zh}`);
    const item = formatUpdateHistoryItem(makeUpdateRecord({ outcome: "rolled_back", failureReason: raw }));
    assert.doesNotMatch(item.reasonText, /\b[a-z]+_[a-z0-9_]+\b/i);
  }

  // Zero-reflow CSS motion guard on system-lifecycle.css
  const cssPath = "apps/console/src/styles/system-lifecycle.css";
  const cssText = readFileSync(join(repoRoot, cssPath), "utf8");
  assert.deepEqual(scanCssMotionViolations(cssText, cssPath), []);
  const styleCss = readFileSync(join(consoleRoot, "src/style.css"), "utf8");
  assert.ok(styleCss.includes(`@import "./styles/system-lifecycle.css";`));

  // File size, zero <select>, zero explicit any, zero raw HTML injection, zero trailing whitespace
  const forbiddenHtmlAttr = ["dangerously", "SetInnerHTML"].join("");
  const limits: readonly [string, number][] = [
    ["src/api/system-lifecycle-format.ts", 180],
    ["src/components/SystemLifecycleBanner.tsx", 200],
    ["src/styles/system-lifecycle.css", 140],
    ["src/components/SettingsAboutPanel.tsx", 200],
    ["src/components/SettingsWorkbench.tsx", 580],
    ["src/App.tsx", 580],
    ["src/state/useConsoleApp.ts", 470],
    ["src/state/useHostLiveSync.ts", 500],
    ["src/api/client.ts", 520],
    ["src/api/demo-transport.ts", 600],
    ["src/api/types.ts", 600],
  ];
  for (const [rel, cap] of limits) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    const lines = (src.endsWith("\n") ? src.slice(0, -1) : src).split("\n");
    assert.ok(lines.length <= cap, `${rel} exceeds ${cap} lines (${lines.length})`);
    assert.ok(!lines.some(l => /[ \t]$/.test(l)), `${rel} has trailing whitespace`);
    if (!rel.endsWith(".css")) {
      assert.doesNotMatch(src, /<select[\s>]/i, `${rel} must not use native <select>`);
      assert.equal(src.includes(forbiddenHtmlAttr), false, `${rel} must not inject raw HTML`);
      assert.doesNotMatch(src, /(?::\s*any\b|\bas\s+any\b)/, `${rel} must not use explicit any`);
    }
  }
});

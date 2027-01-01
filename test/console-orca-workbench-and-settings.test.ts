import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createServer, type ViteDevServer } from "vite";
import type {
  ArtifactId, ChatRoutesView, CliStatus, DesktopStatus, ModelPick, RoleId,
} from "@pios/contracts";
import type { ChannelOption } from "../apps/console/src/api/catalog.ts";
import { API_PROVIDER_PRESETS } from "../apps/console/src/api/model-presets.ts";
import { searchSettingsIndex } from "../apps/console/src/api/settings-search.ts";
import {
  canStepBack, canStepForward, classifyDesktopDot, closeWorkbenchTab, createInitialTabState,
  MAIN_CHAT_TAB, openOrFocusTab, pruneMissingRoleTabs, selectInspectorBrowserRole,
  stepHistoryBack, stepHistoryForward, summarizeCliQuotaForSidebar, type WorkbenchTab,
} from "../apps/console/src/api/workbench-tabs.ts";
import { mergeChatRoutePatch } from "../apps/console/src/state/useCoordinationState.ts";
import { resolveResponsivePanelTransition } from "../apps/console/src/state/useOrcaWorkbenchLayout.ts";

interface OrcaHarnessApi {
  readonly renderTopBar: (tabs: readonly WorkbenchTab[], activeId: WorkbenchTab["id"]) => string;
  readonly renderSidebar: (cliStatus: CliStatus | null) => string;
  readonly renderInspector: (
    tab: "scene" | "files" | "desktop" | "config", desktopStatus: DesktopStatus | null,
    opts?: { readonly workbenchTab?: WorkbenchTab; readonly chatRoutesReady?: boolean; readonly awaitingTakeoverRoleId?: RoleId; readonly archiveFirstDept?: boolean },
  ) => string;
  readonly renderSplitDiff: (artifactId: ArtifactId | null, opts?: { readonly importOnly?: boolean; readonly feedbackDisabled?: boolean }) => string;
  readonly renderDualPicker: (channels: readonly ChannelOption[], current: ModelPick, showSettingsLink: boolean, disabled?: boolean) => string;
  readonly sanitizeModelPick: (channels: readonly ChannelOption[], pick: ModelPick) => ModelPick;
  readonly renderChatRoutesCard: (routes: ChatRoutesView | null, busy?: boolean) => string;
  readonly renderSettingsWorkbench: (activeTab: "general" | "models" | "tools" | "skills" | "memory" | "about") => string;
  readonly firstDemoHeadRoleId: RoleId;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-orca-workbench-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { ModelPickerPopover, sanitizeModelPick as sanitizePickFn } from "/src/components/ModelPickerPopover.tsx";
import { OrcaInspector } from "/src/components/OrcaInspector.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";
import { OrcaTopBar } from "/src/components/OrcaTopBar.tsx";
import { SettingsChatRoutesCard } from "/src/components/SettingsChatRoutesCard.tsx";
import { SettingsWorkbench } from "/src/components/SettingsWorkbench.tsx";
import { StageDocumentTab } from "/src/components/StageDocumentTab.tsx";

const noopAsync = async () => false;
const demoProj = createDefaultDemoProjection();
const piSession = {
  segments: [{ id: "seg-1", title: "春季发布筹备", active: true, messageCount: 4, updatedAt: Date.now(), lastPreview: "好的" }],
  segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [], approvalBusyId: null,
  refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync,
  renameSegment: noopAsync, removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync,
  abortActiveRun: noopAsync, refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};
const phase3 = {
  routines: [], routineBusyKey: null, refreshRoutines: async () => [],
  saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noopAsync, removeRoutine: noopAsync, runRoutineNow: noopAsync,
  voiceConfig: null, voiceBusyKey: null, speakingId: null, refreshVoiceConfig: async () => null,
  saveVoiceConfig: async () => ({ ok: false, message: "" }), speakText: noopAsync, stopAudio: () => {}, transcribeAudio: async () => null,
  extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [],
  saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noopAsync, testExtChannel: async () => null, sendExtChannelMessage: noopAsync,
  vaultEntries: [], vaultBusyKey: null, refreshVaultEntries: async () => [],
  saveVaultEntry: async () => ({ ok: false, message: "" }), removeVaultEntry: noopAsync, testVaultEntry: async () => ({ ok: false, message: "" }),
  evolutionEffects: [], reflectBusy: false, refreshEvolutionEffects: async () => [], runEvolutionReflect: async () => {},
  directTurns: [], directSendingKeys: new Set(), sendDirectRoleMessage: noopAsync,
};
const makeDesktop = (status) => ({
  status, pending: null, uncertain: false, error: "", screen: 0,
  run: async () => {}, refresh: async () => {}, handleChanged: async () => {},
  view: async () => { throw new Error("unused"); }, demo: true,
});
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
  full: { enabled: true, rev: 1, covers: [], stillAsks: [], guards: [], unavailable: [] },
  busy: false, reading: false, unconfirmed: false, error: null,
  refresh: async () => {}, handleChanged: async () => {}, setFull: noopAsync,
};
const piSettings = {
  workspaceDir: { path: "/Users/boss/projects/pios", source: "default" }, workspaceBusy: false,
  prompts: [], promptBusyKey: null, mcpServers: [], mcpBusyKey: null, skillExtraBusyKey: null,
  refreshWorkspaceDir: async () => null, saveWorkspaceDir: noopAsync, refreshPrompts: async () => [],
  savePrompt: noopAsync, removePrompt: noopAsync, refreshMcpServers: async () => [], saveMcpServer: noopAsync, removeMcpServer: noopAsync,
  importSkillBundle: async () => null, importSkillZip: async () => null, listSkillFiles: async () => [],
  readSkillFile: async () => null, removeDirectorySkill: noopAsync,
};

export const renderTopBar = (tabs, activeTabId) =>
  renderToStaticMarkup(createElement(OrcaTopBar, {
    isDemo: false, tabs, activeTabId, canBack: false, canForward: false,
    sidebarOpen: true, inspectorOpen: true, pendingCount: 1, awaitingTakeoverCount: 0,
    onToggleSidebar: () => {}, onBack: () => {}, onForward: () => {}, onSelectTab: () => {}, onCloseTab: () => {},
    onOpenBrain: () => {}, onOpenCreateDept: () => {}, onOpenAutomation: () => {}, onOpenGrowth: () => {},
    onOpenFiles: () => {}, onToggleInspector: () => {},
  }));

export const renderSidebar = (cliStatus) =>
  renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true, data: { ...demoProj, runtimeView: null }, cliStatus, channels: CHANNEL_CATALOG, piSession,
    workProgress: [], dismissedWorkKeys: new Set(), activeTabId: "chat:main", resolvedTheme: "dark",
    pendingCount: 1, routinesCount: 2, pendingLearnCount: 1,
    onSelectMain: () => {}, onSelectBrain: () => {}, onSelectRole: () => {}, onOpenPending: () => {},
    onOpenAutomation: () => {}, onOpenGrowth: () => {}, onOpenFiles: () => {}, onOpenArtifactSplit: () => {},
    onOpenCreateDept: () => {}, onCancelAsyncTask: async () => {}, onToggleTheme: () => {},
    onOpenSettings: () => {}, onRefreshQuota: () => {},
  }));

export const renderInspector = (activeTab, desktopStatus, opts = {}) => {
  let proj = demoProj;
  if (opts.awaitingTakeoverRoleId) {
    const rid = opts.awaitingTakeoverRoleId;
    proj = {
      ...proj,
      scenes: {
        ...proj.scenes,
        [rid]: { ...(proj.scenes[rid] ?? { liveWorker: null }), awaitingTakeover: true },
      },
    };
  }
  if (opts.archiveFirstDept && proj.snapshot.departments[0]) {
    const [first, ...rest] = proj.snapshot.departments;
    proj = { ...proj, snapshot: { ...proj.snapshot, departments: [{ ...first, lifecycle: "archived" }, ...rest] } };
  }
  return renderToStaticMarkup(createElement(OrcaInspector, {
    open: true, activeTab, onChangeTab: () => {}, isDemo: true, fullAccessEnabled: true,
    data: proj, channels: CHANNEL_CATALOG, desktop: makeDesktop(desktopStatus), proxies: [], piSession,
    workbenchTab: opts.workbenchTab ?? { id: "chat:main", kind: "main", title: "派司 · 主对话" }, selectedRoleId: null,
    brainModel: proj.snapshot.executive.profile.modelRoute,
    chatRoutesReady: opts.chatRoutesReady ?? true,
    workspaceDir: "/Users/boss/work",
    browserBusyRunId: null, browserReleaseNotice: null,
    onSelectRole: () => {}, onOpenArtifactSplit: () => {}, onOpenImportSplit: () => {}, onOpenAllFiles: () => {},
    onRespondApproval: () => {}, onConfirmEffects: () => {}, onPauseMission: () => {}, onResumeMission: () => {},
    onOpenDesktopSettings: () => {}, onSelectExecutiveModel: () => {}, onSelectBrainModel: () => {},
    onSelectRoleModel: () => {}, onOpenCreateDept: () => {}, onOpenHire: () => {}, onOpenEditRole: () => {},
    onOpenRetireRole: () => {}, onOpenArchiveDept: () => {}, onHostTakeover: () => {}, onHostRelease: () => {},
  }));
};

export const renderSplitDiff = (selectedArtifactId, opts = {}) => {
  const proj = opts.importOnly
    ? { ...demoProj, artifacts: [], importedFiles: [{ id: "imp-1", name: "需求说明.md", mediaType: "text/markdown", sizeBytes: 512, importedAt: Date.now(), role: "reference" }] }
    : demoProj;
  return renderToStaticMarkup(createElement(StageDocumentTab, {
    isDemo: true, data: proj, mode: opts.importOnly ? "import" : "artifact",
    artifactId: selectedArtifactId, importId: opts.importOnly ? "imp-1" : null, onClose: () => {},
    actions: {
      showDiff: false, busyKey: null, feedbackDisabled: Boolean(opts.feedbackDisabled),
      onSelectArtifact: () => {}, onToggleDiff: () => {}, onOpenRevise: () => {}, onExport: () => {},
      onReadArtifact: async () => null, onDiffArtifact: async () => null, onReadImport: async () => null,
      onRemoveImport: noopAsync, onSendFeedback: async () => true,
    },
  }));
};

export const renderDualPicker = (channels, current, showSettingsLink, disabled = false) =>
  renderToStaticMarkup(createElement(ModelPickerPopover, {
    channels, current, showSettingsLink, disabled, onSelect: () => {}, onClose: () => {}, onOpenSettings: () => {},
  }));

export const sanitizeModelPick = sanitizePickFn;
export const firstDemoHeadRoleId = demoProj.snapshot.departments[0]?.head.id ?? "";

export const renderChatRoutesCard = (routes, busy = false) =>
  renderToStaticMarkup(createElement(SettingsChatRoutesCard, {
    channels: CHANNEL_CATALOG, mainModel: demoProj.snapshot.executive.profile.modelRoute, routes, busy,
    onSelectMainModel: () => {}, onSave: async () => true,
  }));

export const renderSettingsWorkbench = (activeTab) =>
  renderToStaticMarkup(createElement(SettingsWorkbench, {
    isDemo: true, activeTab, settings: demoProj.settings, runtimeView: demoProj.runtimeView,
    cliStatus: null, modelActions, toolPolicy: null, toolCapabilities: null, hostDriverStatus: null,
    skills: [], skillCatalog: null, mcpExtensions: [], policySavingKey: null,
    toolsAdmin, hindsight, permissions, desktop: makeDesktop(null), piSettings, phase3,
    departments: demoProj.snapshot.departments, privateScopes: [], memorySyncSeq: 0, memoryBusyId: null,
    company: demoProj.snapshot.company, executive: demoProj.snapshot.executive, themePref: "dark",
    onSelectTab: () => {}, onClose: () => {}, onSelectExecutiveModel: () => {}, onToggleSetting: () => {},
    onToggleToolSwitch: () => {}, onSetTheme: () => {}, onSearchMemory: async () => [],
    onPromoteMemory: noopAsync, onRevokeMemory: noopAsync,
  }));
`;

let server: ViteDevServer;
let api: OrcaHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-orca-workbench-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as OrcaHarnessApi;
});
after(async () => { await server?.close(); });

test("Theme boot defaults to Deep Carbon Dark unless light is explicitly saved", () => {
  const indexHtml = readFileSync(join(consoleRoot, "index.html"), "utf8");
  assert.match(indexHtml, /data-theme="dark"/);
  assert.match(indexHtml, /<script\s+src="\/theme-init\.js"><\/script>/);
  const scriptTags = [...indexHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptTags.length >= 2, "index.html should load external theme-init.js and app entry");
  for (const [, attrs, body] of scriptTags) {
    assert.match(attrs ?? "", /\bsrc=/i, "index.html must never contain inline <script> without src (CSP default-src 'self')");
    assert.equal((body ?? "").trim(), "", "external <script> tags must not contain inline code");
  }

  const themeInitPath = join(consoleRoot, "public/theme-init.js");
  assert.equal(existsSync(themeInitPath), true, "apps/console/public/theme-init.js must exist");
  const themeInitSrc = readFileSync(themeInitPath, "utf8");
  const runThemeInit = (opts: { saved?: string | null; throws?: boolean; prefersDark?: boolean }) => {
    const dataset: Record<string, string> = { theme: "dark" };
    const meta = { content: "dark" };
    runInNewContext(themeInitSrc, {
      localStorage: { getItem: (key: string) => { assert.equal(key, "pios-theme"); if (opts.throws) throw new Error("storage blocked"); return opts.saved ?? null; } },
      window: { matchMedia: (query: string) => ({ matches: query === "(prefers-color-scheme: dark)" && Boolean(opts.prefersDark) }) },
      document: { documentElement: { dataset }, querySelector: (sel: string) => (sel === 'meta[name="color-scheme"]' ? meta : null) },
    });
    return { dataset, metaContent: meta.content };
  };

  assert.deepEqual(runThemeInit({ saved: null }), { dataset: { theme: "dark", themePref: "dark" }, metaContent: "dark" });
  assert.deepEqual(runThemeInit({ saved: "light" }), { dataset: { theme: "light", themePref: "light" }, metaContent: "light" });
  assert.deepEqual(runThemeInit({ saved: "system", prefersDark: false }), { dataset: { theme: "light", themePref: "system" }, metaContent: "dark light" });
  assert.deepEqual(runThemeInit({ saved: "system", prefersDark: true }), { dataset: { theme: "dark", themePref: "system" }, metaContent: "dark light" });
  assert.deepEqual(runThemeInit({ saved: "sepia" }), { dataset: { theme: "dark", themePref: "dark" }, metaContent: "dark" });
  assert.deepEqual(runThemeInit({ throws: true }), { dataset: { theme: "dark" }, metaContent: "dark" });

  const helpersSrc = readFileSync(join(consoleRoot, "src/state/console-helpers.ts"), "utf8");
  assert.match(helpersSrc, /\? raw : "dark"/);
  const tokensCss = readFileSync(join(consoleRoot, "src/styles/tokens.css"), "utf8");
  assert.match(tokensCss, /--bg-rail:\s*#141416/);
  assert.match(tokensCss, /--bg-canvas:\s*#111113/);
  assert.match(tokensCss, /--send-bg:\s*#F2F2F5/);
  assert.match(tokensCss, /--bg-canvas:\s*#FBFBF9/);
});

test("resolveResponsivePanelTransition restores auto-collapsed panels across wide -> narrow -> wide resize", () => {
  const none = { sidebar: false, inspector: false };
  // 1. Default wide open -> narrow collapses -> wide restores both (and same-side resize keeps state)
  const wideDefault = { sidebarOpen: true, inspectorPrefOpen: true, inspectorWideOverride: false, autoCollapsed: none };
  assert.deepEqual(resolveResponsivePanelTransition(false, false, wideDefault), wideDefault);
  const narrowed = resolveResponsivePanelTransition(false, true, wideDefault);
  assert.deepEqual(narrowed, { sidebarOpen: false, inspectorPrefOpen: false, inspectorWideOverride: false, autoCollapsed: { sidebar: true, inspector: true } });
  assert.deepEqual(resolveResponsivePanelTransition(true, true, narrowed), narrowed);
  assert.deepEqual(resolveResponsivePanelTransition(true, false, narrowed), { sidebarOpen: true, inspectorPrefOpen: true, inspectorWideOverride: false, autoCollapsed: none });

  // 2. Manual wide sidebar collapse is preserved after narrow -> wide round-trip while inspector restores
  const manualClosed = { sidebarOpen: false, inspectorPrefOpen: true, inspectorWideOverride: false, autoCollapsed: none };
  const narrowedManual = resolveResponsivePanelTransition(false, true, manualClosed);
  assert.deepEqual(narrowedManual.autoCollapsed, { sidebar: false, inspector: true });
  assert.deepEqual(resolveResponsivePanelTransition(true, false, narrowedManual), { sidebarOpen: false, inspectorPrefOpen: true, inspectorWideOverride: false, autoCollapsed: none });

  // 3. Temporarily opening then closing mobile drawers in narrow mode preserves pre-narrow restore intent
  const drawerOpenedInNarrow = { ...narrowed, sidebarOpen: true };
  const drawerClosedInNarrow = { ...drawerOpenedInNarrow, sidebarOpen: false, inspectorPrefOpen: false, inspectorWideOverride: false };
  assert.deepEqual(resolveResponsivePanelTransition(true, false, drawerClosedInNarrow), { sidebarOpen: true, inspectorPrefOpen: true, inspectorWideOverride: false, autoCollapsed: none });
});

test("Multi-tab state & history support default single main tab, open/focus, close, and back/forward", () => {
  const init = createInitialTabState();
  assert.equal(init.tabs.length, 1);
  assert.equal(init.activeId, MAIN_CHAT_TAB.id);
  assert.equal(canStepBack(init), false);
  assert.equal(canStepForward(init), false);

  const s1 = openOrFocusTab(init, { id: "chat:brain", kind: "brain", title: "总控大脑" });
  const roleId = "role-dev" as RoleId;
  const s2 = openOrFocusTab(s1, { id: `role:${roleId}`, kind: "role", roleId, title: "研发组 · 架构师" });
  assert.equal(s2.tabs.length, 3);
  assert.equal(canStepBack(s2), true);

  const back = stepHistoryBack(s2);
  assert.equal(back.activeId, "chat:brain");
  assert.equal(canStepForward(back), true);

  const fwd = stepHistoryForward(back);
  assert.equal(fwd.activeId, `role:${roleId}`);

  // Main chat tab can never be closed
  assert.equal(closeWorkbenchTab(fwd, MAIN_CHAT_TAB.id).tabs.length, 3);
  const closed = closeWorkbenchTab(fwd, `role:${roleId}`);
  assert.equal(closed.tabs.length, 2);
  assert.equal(closed.activeId, "chat:brain");
});

test("Zero-duplication Orca shell: single sidebar without 46px rail, no duplicate FullAccess or Assistant Desktop entries", () => {
  const init = createInitialTabState();
  const topHtml = api.renderTopBar(init.tabs, init.activeId);
  assert.match(topHtml, /data-orca-topbar="true"/);
  assert.match(topHtml, /派司 · 主对话/);
  assert.match(topHtml, /id="btn-toggle-inspector"/);
  assert.match(topHtml, /工作台/);
  assert.doesNotMatch(topHtml, /id="btn-toggle-split"|并排对照/, "top bar must remove duplicate split-pane toggle");
  assert.doesNotMatch(topHtml, /完全权限/, "top bar must not show duplicate static Full Access pill");

  const sideDisconnected = api.renderSidebar(null);
  assert.match(sideDisconnected, /data-orca-sidebar="true"/);
  assert.match(sideDisconnected, /官方额度未连接 · 点设置配置/);
  assert.doesNotMatch(sideDisconnected, /助理电脑/, "sidebar footer must not duplicate Assistant Desktop entry");

  const inspHtml = api.renderInspector("scene", {
    state: "ready", runtime: "OrbStack", version: "1.0", operation: null, progress: null,
    takenOver: false, hasData: false, error: null, detail: "",
  });
  assert.match(inspHtml, /data-orca-inspector="true"/);
  assert.match(inspHtml, /data-inspector-tab="browser"/);
  assert.match(inspHtml, /data-inspector-tab="desktop"/);
  assert.match(inspHtml, /助理电脑/);
  assert.equal(classifyDesktopDot({ state: "ready", runtime: "OrbStack", version: "1", operation: null, progress: null, takenOver: false, hasData: false, error: null, detail: "" }, false), "ok");
  assert.equal(classifyDesktopDot({ state: "running", runtime: "OrbStack", version: "1", operation: null, progress: null, takenOver: true, hasData: false, error: null, detail: "" }, false), "warn");
  assert.equal(classifyDesktopDot(null, false), "muted");

  const splitHtml = api.renderSplitDiff(null);
  assert.match(splitHtml, /data-stage-document-tab="true"/);
  assert.doesNotMatch(splitHtml, /验收通过|确认验收|打回/, "stage deliverable showcase must never render blocking owner acceptance buttons");
});

test("summarizeCliQuotaForSidebar extracts real CLI buckets honestly and never fabricates numbers", () => {
  assert.equal(summarizeCliQuotaForSidebar(null).connected, false);
  const realCli: CliStatus = {
    antigravity: {
      installed: true, version: "1.2", availableVersion: "1.2", operation: null, channel: null, accountId: null, progress: null, error: null,
      accounts: {
        "antigravity:main": {
          state: "logged_in", loggedIn: true, credentialsPresent: true, identity: "boss@example.com",
          modelCount: 3, models: [], lastCheckedAt: Date.now(), error: null,
          quota: { tier: "Pro", fetchedAt: Date.now(), groups: [{ name: "Gemini Models", buckets: [{ id: "b1", label: "5h", window: "5h", remainingPercent: 72.4, resetAt: null }] }] },
        },
      },
    },
    codex: {
      installed: true, version: "0.9", availableVersion: "0.9", operation: null, channel: null, accountId: null, progress: null, error: null,
      accounts: {
        "codex:main": {
          state: "logged_in", loggedIn: true, credentialsPresent: true, identity: "work",
          modelCount: 2, models: [], lastCheckedAt: Date.now(), error: null,
          quota: { tier: "Plus", fetchedAt: Date.now(), groups: [{ name: "Codex", buckets: [{ id: "c1", label: "5h", window: "5h", remainingPercent: 88, resetAt: null }] }] },
        },
      },
    },
    "claude-code": { installed: false, version: null, availableVersion: "1.0", operation: null, channel: null, accountId: null, progress: null, error: null, accounts: {} },
    opencode: { installed: false, version: null, availableVersion: "1.0", operation: null, channel: null, accountId: null, progress: null, error: null, accounts: {} },
    muse: { installed: false, version: null, availableVersion: "1.5.5-R11585.1", operation: null, channel: null, accountId: null, progress: null, error: null, accounts: {} },
  };
  const sum = summarizeCliQuotaForSidebar(realCli);
  assert.equal(sum.connected, true);
  assert.equal(sum.text, "额度 · 反重力 72% · Codex 88%");
  const sideConnected = api.renderSidebar(realCli);
  assert.match(sideConnected, /额度 · 反重力 72% · Codex 88%/);
});

test("Dual-column ModelPickerPopover renders search, channel filters, effort bars, fast toggle, and conditional footer link", () => {
  const channels: readonly ChannelOption[] = [{
    id: "anthropic", name: "Anthropic 官方", note: "", kind: "anthropic",
    models: [{
      id: "claude-opus-4-6", name: "Claude Opus 4.6", shortName: "Opus 4.6", desc: "旗舰",
      thinkingLevels: ["off", "low", "medium", "high", "xhigh", "max"], defaultThinking: "high", supportsFast: true, supportsImageInput: true,
    }],
  }];
  const pick: ModelPick = { provider: "anthropic", model: "claude-opus-4-6", thinking: "high", fast: false };
  const withLink = api.renderDualPicker(channels, pick, true);
  assert.match(withLink, /data-model-picker-dual="true"/);
  assert.match(withLink, /data-mp-search="true"/);
  assert.match(withLink, /data-mp-filter="antigravity"/);
  assert.match(withLink, /data-mp-effort="xhigh"/);
  assert.match(withLink, /data-mp-fast-switch="true"/);
  assert.match(withLink, /data-mp-settings-link="true"/);
  assert.doesNotMatch(withLink, /<select\b/i);

  const withoutLink = api.renderDualPicker(channels, pick, false);
  assert.doesNotMatch(withoutLink, /data-mp-settings-link="true"/, "Settings model pickers must hide duplicate settings link");
});

test("6-group full-screen SettingsWorkbench, global cross-page search index, and 5 new API presets", () => {
  const settingsHtml = api.renderSettingsWorkbench("models");
  const navMatches = settingsHtml.match(/data-tab="(general|models|tools|skills|memory|about)"/g) ?? [];
  assert.equal(navMatches.length, 6, "Settings sidebar must strictly keep 6 top-level entries");
  assert.match(settingsHtml, /返回工作台/);
  assert.match(settingsHtml, /placeholder="搜索设置、模型、代理…"/);
  assert.match(settingsHtml, /基础/);
  assert.match(settingsHtml, /模型与网络/);
  assert.match(settingsHtml, /环境与能力/);
  assert.match(settingsHtml, /数据与系统/);
  assert.match(settingsHtml, /data-models-top-tab="models"/);
  assert.match(settingsHtml, /data-models-top-tab="accounts"/);
  assert.match(settingsHtml, /data-models-top-tab="proxies"/);
  assert.match(settingsHtml, /data-models-top-tab="channels"/);
  assert.doesNotMatch(settingsHtml, /<select\b/i);

  // Cross-page global search index
  assert.equal(searchSettingsIndex("代理")[0]?.modelsSubTab, "proxies");
  assert.equal(searchSettingsIndex("密码箱")[0]?.toolsSubTab, "vault");
  assert.equal(searchSettingsIndex("完全权限")[0]?.focusFullAccess, true);
  assert.equal(searchSettingsIndex("反重力")[0]?.modelsSubTab, "accounts");
  assert.equal(searchSettingsIndex("qwen")[0]?.tab, "models");
  assert.equal(searchSettingsIndex("hindsight")[0]?.tab, "memory");
  for (const query of ["语音操控模型", "电脑操控模型", "视觉模型"]) {
    const hit = searchSettingsIndex(query)[0];
    assert.equal(hit?.id, "chat-routes", `搜索「${query}」应直达对话与电脑操控模型分流`);
    assert.equal(hit?.tab, "models");
    assert.equal(hit?.modelsSubTab, "models");
    assert.equal(hit?.anchorSelector, "#settings-chat-routes-card");
  }

  // 5 newly added API presets
  const ids = new Set(API_PROVIDER_PRESETS.map(p => p.id));
  for (const requiredId of ["qwen", "kimi", "glm", "grok", "lmstudio"]) {
    assert.ok(ids.has(requiredId), `Missing new API provider preset: ${requiredId}`);
  }
  const lm = API_PROVIDER_PRESETS.find(p => p.id === "lmstudio");
  assert.equal(lm?.anonymousDefault, true);
  assert.equal(lm?.defaultEndpoint, "http://127.0.0.1:1234/v1");
});

test("P1 regressions: tab history deduplication, missing-role pruning, and browser takeover priority", () => {
  // 1. Closing middle tab in [main, brain, main] must collapse adjacent duplicates so back/forward never no-op
  let s = createInitialTabState();
  s = openOrFocusTab(s, { id: "chat:brain", kind: "brain", title: "总控大脑" });
  s = openOrFocusTab(s, MAIN_CHAT_TAB);
  assert.deepEqual(s.history, ["chat:main", "chat:brain", "chat:main"]);
  const afterClose = closeWorkbenchTab(s, "chat:brain");
  assert.deepEqual(afterClose.history, ["chat:main"]);
  assert.equal(canStepBack(afterClose), false);
  assert.equal(canStepForward(afterClose), false);

  // 2. Closing active tab whose fallback wasn't in history still appends nextActive cleanly
  const rA = "role-a" as RoleId;
  const rB = "role-b" as RoleId;
  const rC = "role-c" as RoleId;
  let s2 = createInitialTabState();
  s2 = openOrFocusTab(s2, { id: `role:${rA}`, kind: "role", roleId: rA, title: "A" });
  s2 = openOrFocusTab(s2, { id: `role:${rB}`, kind: "role", roleId: rB, title: "B" });
  s2 = stepHistoryBack(stepHistoryBack(s2));
  assert.equal(s2.activeId, "chat:main");
  s2 = openOrFocusTab(s2, { id: `role:${rC}`, kind: "role", roleId: rC, title: "C" });
  const closedC = closeWorkbenchTab(s2, `role:${rC}`);
  assert.equal(closedC.activeId, `role:${rB}`);
  assert.equal(canStepBack(closedC), true);
  assert.equal(stepHistoryBack(closedC).activeId, "chat:main");

  // 3. pruneMissingRoleTabs removes disappeared role tabs and falls back to main
  const pruned = pruneMissingRoleTabs(closedC, new Set<RoleId>([rA]));
  assert.equal(pruned.tabs.some(t => t.id === `role:${rB}`), false);
  assert.equal(pruned.activeId, `role:${rA}`);
  const prunedAll = pruneMissingRoleTabs(pruned, new Set<RoleId>());
  assert.equal(prunedAll.activeId, "chat:main");

  // 4. selectInspectorBrowserRole scans [head, ...specialists] by awaitingTakeover > liveBrowser > lastPageSummary
  const head = { id: "r-head" as RoleId, kind: "head", status: "active" } as never;
  const spA = { id: "r-a" as RoleId, kind: "specialist", status: "active" } as never;
  const spB = { id: "r-b" as RoleId, kind: "specialist", status: "active" } as never;
  const depts = [{ id: "d-1", head, specialists: [spA, spB] }] as never;
  const scenes = {
    "r-head": { awaitingTakeover: true },
    "r-a": {},
    "r-b": { liveBrowser: { runId: "run-1" } },
  } as never;
  // Even when spA is active (no browser), head awaiting takeover wins over spB liveBrowser
  assert.equal(selectInspectorBrowserRole(spA, depts, scenes)?.id, "r-head");
  // Without takeover, liveBrowser on spB wins even when spA is active
  const scenesNoTakeover = { "r-a": {}, "r-b": { liveBrowser: { runId: "run-1" } } } as never;
  assert.equal(selectInspectorBrowserRole(spA, depts, scenesNoTakeover)?.id, "r-b");

  // Scene tab renders prominent browser takeover alert card when awaitingTakeover is present
  const takeoverHtml = api.renderInspector("scene", null, { awaitingTakeoverRoleId: api.firstDemoHeadRoleId });
  assert.match(takeoverHtml, /data-inspector-takeover-alert="true"/);
  assert.match(takeoverHtml, /data-inspector-open-takeover="true"/);
  assert.match(takeoverHtml, /需要人工接管内置浏览器/);
});

test("P1 regressions: import-only split fallback, archived config lock, sanitizeModelPick, chatRoutes guard & Enter guard", () => {
  // 1. Import-only stage document view renders imported file preview instead of empty notice
  const importSplitHtml = api.renderSplitDiff(null, { importOnly: true });
  assert.match(importSplitHtml, /需求说明\.md/);
  assert.doesNotMatch(importSplitHtml, /暂无可预览的文件/);

  // 2. Feedback bar disabled when feedbackDisabled=true
  const disabledSplitHtml = api.renderSplitDiff(null, { importOnly: true, feedbackDisabled: true });
  assert.match(disabledSplitHtml, /无法发送修改意见/);

  // 3. Archived department role disables model picker in Inspector config
  const archivedCfgHtml = api.renderInspector("config", null, {
    workbenchTab: { id: `role:${api.firstDemoHeadRoleId}`, kind: "role", roleId: api.firstDemoHeadRoleId, title: "小组组长" },
    archiveFirstDept: true,
  });
  assert.match(archivedCfgHtml, /data-inspector-model-picker="true"[^>]*disabled=""/);
  assert.match(archivedCfgHtml, /当前配置为只读/);

  // Brain config picker disabled while chatRoutes hasn't loaded yet
  const brainLoadingCfgHtml = api.renderInspector("config", null, {
    workbenchTab: { id: "chat:brain", kind: "brain", title: "总控大脑" },
    chatRoutesReady: false,
  });
  assert.match(brainLoadingCfgHtml, /data-inspector-model-picker="true"[^>]*disabled=""/);

  // 4. sanitizeModelPick enforces allowed thinkingLevels and supportsFast, and busy disables popover controls
  const strictChannels: readonly ChannelOption[] = [{
    id: "openai", name: "OpenAI", note: "", kind: "openai",
    models: [
      { id: "m-basic", name: "Basic", shortName: "Basic", desc: "", thinkingLevels: [], defaultThinking: null, supportsFast: false, supportsImageInput: false },
      { id: "m-pro", name: "Pro", shortName: "Pro", desc: "", thinkingLevels: ["low", "high"], defaultThinking: "low", supportsFast: false, supportsImageInput: true },
    ],
  }];
  assert.deepEqual(
    api.sanitizeModelPick(strictChannels, { provider: "openai", model: "m-basic", thinking: "xhigh", fast: true }),
    { provider: "openai", model: "m-basic", thinking: null, fast: false },
  );
  assert.deepEqual(
    api.sanitizeModelPick(strictChannels, { provider: "openai", model: "m-pro", thinking: "xhigh", fast: true }),
    { provider: "openai", model: "m-pro", thinking: "low", fast: false },
  );
  const busyPickerHtml = api.renderDualPicker(strictChannels, { provider: "openai", model: "m-pro", thinking: "low", fast: false }, false, true);
  assert.match(busyPickerHtml, /disabled=""[^>]*data-model="m-pro"/);
  assert.match(busyPickerHtml, /disabled=""[^>]*data-mp-effort="low"/);

  // 5. SettingsChatRoutesCard renders 4 rows (front, brain, voiceFast, voiceSlow), disables non-front slots when routes=null, and mergeChatRoutePatch never wipes peer slots
  const routesLoadingHtml = api.renderChatRoutesCard(null, false);
  assert.match(routesLoadingHtml, /data-chat-route-row="front"/);
  assert.match(routesLoadingHtml, /data-chat-route-row="brain"/);
  assert.match(routesLoadingHtml, /data-chat-route-row="voiceFast"/);
  assert.match(routesLoadingHtml, /data-chat-route-row="voiceSlow"/);
  assert.doesNotMatch(routesLoadingHtml, /data-chat-route-row="main"/);
  assert.doesNotMatch(routesLoadingHtml, /data-route-picker="front"[^>]*disabled=""/);
  assert.match(routesLoadingHtml, /data-route-picker="brain"[^>]*disabled=""/);
  assert.match(routesLoadingHtml, /data-route-picker="voiceFast"[^>]*disabled=""/);
  assert.match(routesLoadingHtml, /data-route-picker="voiceSlow"[^>]*disabled=""/);
  assert.match(routesLoadingHtml, /加载中…/);

  const pickA: ModelPick = { provider: "api", model: "a", thinking: "low", fast: false };
  const pickB: ModelPick = { provider: "api", model: "b", thinking: "high", fast: false };
  const pickC: ModelPick = { provider: "api", model: "c", thinking: "max", fast: true };
  assert.deepEqual(mergeChatRoutePatch({ front: pickA, brain: pickB }, { brain: pickC }), { front: pickA, brain: pickC });
  assert.deepEqual(mergeChatRoutePatch({ front: pickA, brain: pickB }, { front: null }), { front: null, brain: pickB });
  assert.deepEqual(
    mergeChatRoutePatch({ front: pickA, brain: pickB, voiceFast: null, voiceSlow: null }, { voiceFast: pickC }),
    { front: pickA, brain: pickB, voiceFast: pickC, voiceSlow: null },
  );
  assert.deepEqual(
    mergeChatRoutePatch({ front: pickA, brain: pickB, voiceFast: pickC, voiceSlow: pickB }, { voiceSlow: null }),
    { front: pickA, brain: pickB, voiceFast: pickC, voiceSlow: null },
  );

  // 6. Active run Enter guard and sidebar topic switch-to-main guard
  const composerSrc = readFileSync(join(consoleRoot, "src/components/ChatComposer.tsx"), "utf8");
  assert.match(composerSrc, /if \(activeChatRunId\)\s*\{\s*if \(canSend && !controlBusy\) handleSubmit\(\{ runId: activeChatRunId, mode: "steer" \}\);\s*\}\s*else\s*\{\s*handleSubmit\(\);\s*\}/);
  const sidebarSrc = readFileSync(join(consoleRoot, "src/components/OrcaSidebar.tsx"), "utf8");
  assert.match(sidebarSrc, /const ok = await piSession\.selectSegment\(segId\);\s*if \(ok\) onSelectMain\(\);/);
  assert.match(sidebarSrc, /const ok = await piSession\.createSegment\(\);\s*if \(ok\) onSelectMain\(\);/);
});

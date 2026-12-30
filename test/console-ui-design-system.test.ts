import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ArtifactId, CliStatus, MissionId, ModelPick, QuotaState, RoleId, RuntimeQuotaRefreshResult,
  RuntimeView, UnifiedAccountQuota,
} from "@pios/contracts";
import { buildArtifactShowcase } from "../apps/console/src/api/artifact-showcase-format.ts";
import { buildOrganizationCockpitSummary } from "../apps/console/src/api/cockpit-format.ts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { normalizeDemoRuntimeView, refreshDemoRuntimeQuota } from "../apps/console/src/api/demo-quota.ts";
import { createDefaultDemoRuntime } from "../apps/console/src/api/demo-runtime.ts";
import { aggregateRoleSupervision, buildRoleNameMap } from "../apps/console/src/api/supervision-format.ts";
import { summarizeCliQuotaForSidebar } from "../apps/console/src/api/workbench-tabs.ts";

interface DesignSystemHarness {
  readonly renderUnifiedQuotaList: (props: Record<string, unknown>) => string;
  readonly renderCliAccountQuotaBar: (props: Record<string, unknown>) => string;
  readonly renderSidebar: (props: Record<string, unknown>) => string;
  readonly renderShowcaseBanner: (props: Record<string, unknown>) => string;
  readonly renderCockpitStrip: (props: Record<string, unknown>) => string;
  readonly renderGlobalMissions: (props: Record<string, unknown>) => string;
  readonly renderSettingsModels: (props: Record<string, unknown>) => string;
  readonly runDemoTransportQuotaRefresh: (channel?: string, accountId?: string) => Promise<RuntimeQuotaRefreshResult>;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-ui-design-system-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { createDemoTransport } from "/src/api/demo-transport.ts";
import { ArtifactShowcaseBanner } from "/src/components/ArtifactShowcaseBanner.tsx";
import { CliAccountQuotaBar } from "/src/components/CliAccountQuotaBar.tsx";
import { GlobalMissionsBoard } from "/src/components/GlobalMissionsBoard.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";
import { OrganizationCockpitStrip } from "/src/components/OrganizationCockpitStrip.tsx";
import { SettingsModelsPanel } from "/src/components/SettingsModelsPanel.tsx";
import { UnifiedAccountQuotaList } from "/src/components/UnifiedAccountQuotaList.tsx";

const noop = () => {};
const noopAsync = async () => false;

const dummyPiSession = {
  segments: [], activeSegmentId: null, segmentBusy: false, exportPreview: null, exportBusy: false,
  refreshSegments: async () => [], createNewTopic: async () => null, switchTopic: noopAsync,
  renameTopic: noopAsync, deleteTopic: noopAsync, exportCurrentSession: async () => null,
  clearExportPreview: noop, closeExportPreview: noop,
};

const dummyModelActions = {
  busyKey: null, cliBusyKey: null, quotaRefreshing: false, proxyTestingId: null, proxyTestResults: {},
  channelTestingId: null, channelTestResults: {}, discovering: false, discovered: [], cliActionKey: null,
  cliNotices: {}, addProxy: noopAsync, removeProxy: noopAsync, testProxy: noopAsync,
  addApiChannel: noopAsync, updateApiChannel: noopAsync, removeApiChannel: noopAsync, testApiChannel: noopAsync,
  discoverApiModels: async () => [], clearDiscovered: noop, addApiAccount: noopAsync, selectAccount: noopAsync,
  removeAccount: noopAsync, toggleFailover: noopAsync, clearCooldown: noopAsync, updateAllowedModels: noopAsync,
  refreshRuntimeQuota: noopAsync, refreshCliStatus: noopAsync, installCli: noopAsync, upgradeCli: noopAsync,
  loginCli: noopAsync, logoutCli: noopAsync, checkCliAccount: noopAsync, addCliAccount: noopAsync,
};

const dummyPhase3 = {
  routines: [], routinesBusy: false, extChannels: [], extChannelsBusy: false, reflectBusy: false,
  evolutionEffects: [], refreshRoutines: async () => [], createRoutine: noopAsync, toggleRoutine: noopAsync,
  runRoutineNow: noopAsync, deleteRoutine: noopAsync, refreshExtChannels: async () => [],
  saveExtChannel: noopAsync, toggleExtChannel: noopAsync, testExtChannel: noopAsync,
  deleteExtChannel: noopAsync, refreshEvolutionEffects: async () => [], runEvolutionReflect: noopAsync,
};

export const renderUnifiedQuotaList = (props) =>
  renderToStaticMarkup(createElement(UnifiedAccountQuotaList, props));

export const renderCliAccountQuotaBar = (props) =>
  renderToStaticMarkup(createElement(CliAccountQuotaBar, props));

export const renderSidebar = (props) =>
  renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true, channels: CHANNEL_CATALOG, piSession: dummyPiSession, workProgress: [],
    dismissedWorkKeys: new Set(), activeTabId: "main", resolvedTheme: "dark", pendingCount: 0,
    routinesCount: 0, pendingLearnCount: 0, quotaRefreshing: false, onSelectMain: noop, onSelectBrain: noop,
    onSelectRole: noop, onOpenPending: noop, onOpenAutomation: noop, onOpenGrowth: noop, onOpenFiles: noop,
    onOpenCreateDept: noop, onCancelAsyncTask: async () => {}, onToggleTheme: noop, onOpenSettings: noop,
    onRefreshQuota: noop, ...props,
  }));

export const renderShowcaseBanner = (props) =>
  renderToStaticMarkup(createElement(ArtifactShowcaseBanner, { onSelectArtifact: noop, ...props }));

export const renderCockpitStrip = (props) =>
  renderToStaticMarkup(createElement(OrganizationCockpitStrip, { onSelectRole: noop, ...props }));

export const renderGlobalMissions = (props) =>
  renderToStaticMarkup(createElement(GlobalMissionsBoard, {
    isDemo: true, onSelectRole: noop, onPauseMission: noop, onResumeMission: noop,
    onCancelMission: noop, onGoFiles: noop, ...props,
  }));

export const renderSettingsModels = (props) =>
  renderToStaticMarkup(createElement(SettingsModelsPanel, {
    subTab: "accounts", onChangeSubTab: noop, actions: dummyModelActions, phase3: dummyPhase3, ...props,
  }));

export const runDemoTransportQuotaRefresh = async (channel, accountId) => {
  const demo = createDemoTransport();
  if (!demo.refreshRuntimeQuota) {
    throw new Error("createDemoTransport().refreshRuntimeQuota is missing");
  }
  return demo.refreshRuntimeQuota(channel, accountId);
};
`;

let vite: ViteDevServer;
let api: DesignSystemHarness;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "console-ui-design-system-virtual",
      resolveId(id) { return id === virtualId ? id : undefined; },
      load(id) { return id === virtualId ? harnessSource : undefined; },
    }],
  });
  api = (await vite.ssrLoadModule(virtualId)) as DesignSystemHarness;
});

after(async () => {
  await vite?.close();
});

function walkFiles(dir: string, exts: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full, exts));
    else if (exts.some(ext => full.endsWith(ext))) out.push(full);
  }
  return out;
}

test("UnifiedAccountQuotaList renders all 6 explicit quota states, balance, reset time, cooldown and never fabricates 100%", () => {
  const { runtimeView, cliStatus } = createDefaultDemoRuntime();
  const html = api.renderUnifiedQuotaList({
    runtimeView,
    cliStatus,
    onRefresh: () => {},
  });

  assert.match(html, /data-unified-quota-list="all"/);
  assert.match(html, /账号健康与实时额度/);

  const expectedStates: readonly QuotaState[] = [
    "available",
    "exhausted",
    "probe_failed",
    "unsupported",
    "logged_out",
    "unchecked",
  ];
  for (const st of expectedStates) {
    assert.ok(
      html.includes(`data-quota-state="${st}"`),
      `Expected UnifiedAccountQuotaList to render state "${st}"`,
    );
  }

  // Primary marker and failover ordering
  assert.match(html, /主用/);
  assert.match(html, /#1/);
  assert.match(html, /#2/);
  assert.match(html, /同渠道顺位切号/);

  // Available antigravity account: progressbar with real percent (78%) and reset time
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-valuenow="78"/);
  assert.match(html, /scaleX\(0\.78\)/);
  assert.match(html, /重置/);

  // Exhausted backup account: explicit 0%, reason, and cooldown
  assert.match(html, /data-quota-account="antigravity:backup-sg"[^>]*data-quota-state="exhausted"/);
  assert.match(html, /data-quota-reason="antigravity:backup-sg"/);
  assert.match(html, /5h 窗口额度已耗尽/);
  assert.match(html, /data-quota-cooldown="antigravity:backup-sg"/);
  assert.match(html, /额度耗尽冷却/);

  // Probe failed codex main account: explicit failure reason, never 100%
  assert.match(html, /data-quota-account="codex:main"[^>]*data-quota-state="probe_failed"/);
  assert.match(html, /data-quota-reason="codex:main"/);
  assert.match(html, /探测失败/);
  assert.match(html, /探测超时/);

  // Unsupported OpenCode account: honest unsupported state + reason
  assert.match(html, /data-quota-account="opencode:main"[^>]*data-quota-state="unsupported"/);
  assert.match(html, /data-quota-reason="opencode:main"/);
  assert.match(html, /暂不支持/);

  // Logged out & unchecked Claude accounts
  assert.match(html, /data-quota-account="claude:backup"[^>]*data-quota-state="logged_out"/);
  assert.match(html, /data-quota-reason="claude:backup"/);
  assert.match(html, /data-quota-account="claude:main"[^>]*data-quota-state="unchecked"/);
  assert.match(html, /data-quota-reason="claude:main"/);

  // DeepSeek real currency balance + toppedUp/granted breakdown
  assert.match(html, /data-quota-balance="deepseek:main"/);
  assert.match(html, /CNY 48\.50/);

  // Data provenance tags (实测 / 响应头 / 缓存)
  assert.match(html, /实测/);
  assert.match(html, /响应头/);
  assert.match(html, /缓存/);

  // Refresh controls at all, channel, and account scopes
  assert.match(html, /data-quota-refresh-btn="all"/);
  assert.match(html, /data-quota-refresh-btn="antigravity"/);
  assert.match(html, /data-quota-refresh-btn="antigravity:work-main"/);
  assert.match(html, /data-quota-refresh-btn="deepseek:main"/);

  // Never fabricates 100% on demo multi-account fixture
  assert.doesNotMatch(html, />100%</);
});

test("UnifiedAccountQuotaList shows GPU spinning state on targeted refresh and SettingsModelsPanel deduplicates accounts tab", () => {
  const { runtimeView, cliStatus } = createDefaultDemoRuntime();
  const spinningHtml = api.renderUnifiedQuotaList({
    runtimeView,
    cliStatus,
    refreshing: true,
    busyKey: "quota:antigravity:work-main",
    onRefresh: () => {},
  });
  assert.match(spinningHtml, /实测中…/);
  assert.match(spinningHtml, /uql-spin-icon is-spinning/);

  const proj = createDefaultDemoProjection();
  const settingsHtml = api.renderSettingsModels({
    subTab: "accounts",
    runtimeView,
    cliStatus,
    company: proj.snapshot.company,
    executive: proj.snapshot.executive,
  });

  // Top summary uses api-only scope: keeps global refresh + API balance, omits CLI accounts
  assert.match(settingsHtml, /data-unified-quota-list="all"[^>]*data-quota-scope="api-only"/);
  assert.match(settingsHtml, /data-quota-refresh-btn="all"/);
  assert.match(settingsHtml, /data-quota-balance="deepseek:main"/);
  assert.match(settingsHtml, /CNY 48\.50/);
  assert.match(settingsHtml, /data-quota-account="api:main"/);
  assert.doesNotMatch(settingsHtml, /data-quota-account="(antigravity|codex|claude|opencode|muse):/);

  // Each CLI account renders quota bar exactly once (under its card), never duplicated on top
  const cliChannelIds = new Set(runtimeView.channels.filter(c => c.id !== "api" && c.id !== "deepseek").map(c => c.id));
  const cliAccounts = runtimeView.accounts.filter(a => cliChannelIds.has(a.channel));
  assert.ok(cliAccounts.length >= 6);
  for (const acc of cliAccounts) {
    const key = `${acc.channel}:${acc.id}`;
    const cliQuotaCount = (settingsHtml.match(new RegExp(`data-cli-quota="${key}"`, "g")) ?? []).length;
    assert.equal(cliQuotaCount, 1, `Expected data-cli-quota="${key}" to render exactly once`);
    const selectCount = (settingsHtml.match(new RegExp(`data-cli-select-btn="${key}"`, "g")) ?? []).length;
    assert.equal(selectCount, acc.active ? 0 : 1, `Expected data-cli-select-btn="${key}" count to match !active`);
  }
  assert.match(settingsHtml, /当前首选/);

  // Ordering (#1/#2), exhaustion/failure reasons, and cooldown recovery remain visible in cards
  assert.match(settingsHtml, /data-cli-order="antigravity:work-main"[^>]*>#1</);
  assert.match(settingsHtml, /data-cli-order="antigravity:backup-sg"[^>]*>#2</);
  assert.match(settingsHtml, /data-cli-quota-reason="antigravity:backup-sg"[^>]*>[\s\S]*?5h 窗口额度已耗尽/);
  assert.match(settingsHtml, /data-cli-cooldown="antigravity:backup-sg"[^>]*>额度耗尽冷却/);
  assert.match(settingsHtml, /data-cli-quota-reason="codex:main"[^>]*>[\s\S]*?探测超时/);
  assert.match(settingsHtml, /data-cli-quota-reason="opencode:main"/);

  // Edge case: zero API channels still renders top bar with global refresh button
  const cliOnlyRuntime: RuntimeView = {
    ...runtimeView,
    channels: runtimeView.channels.filter(c => cliChannelIds.has(c.id)),
    accounts: cliAccounts,
  };
  const cliOnlyHtml = api.renderSettingsModels({
    subTab: "accounts", runtimeView: cliOnlyRuntime, cliStatus,
    company: proj.snapshot.company, executive: proj.snapshot.executive,
  });
  assert.match(cliOnlyHtml, /data-unified-quota-list="all"[^>]*data-quota-scope="api-only"/);
  assert.match(cliOnlyHtml, /data-quota-refresh-btn="all"/);
  assert.match(cliOnlyHtml, new RegExp(`已配置 ${cliAccounts.length} 个官方订阅账号 · 在下方卡片管理与切主号`));
  assert.doesNotMatch(cliOnlyHtml, /data-quota-account="/);
});

test("CliAccountQuotaBar preserves legacy CliAccountQuota support and renders UnifiedAccountQuota balance & reasons", () => {
  const legacyHtml = api.renderCliAccountQuotaBar({
    accKey: "antigravity:work-main",
    quota: {
      tier: "Google AI Ultra",
      fetchedAt: Date.now(),
      groups: [{
        name: "Gemini Models",
        buckets: [{ id: "5h", window: "5h", label: "5h", remainingPercent: 63, resetAt: null }],
      }],
    },
  });
  assert.match(legacyHtml, /data-cli-quota="antigravity:work-main"/);
  assert.match(legacyHtml, /63%/);
  assert.match(legacyHtml, /scaleX\(0\.63\)/);

  const failedQuota: UnifiedAccountQuota = {
    state: "probe_failed",
    reason: "代理握手超时，未能读取官方配额",
    source: "active_probe",
    tier: null,
    fetchedAt: Date.now(),
    groups: [],
    balance: null,
  };
  const failedHtml = api.renderCliAccountQuotaBar({
    accKey: "codex:main",
    unifiedQuota: failedQuota,
  });
  assert.match(failedHtml, /data-cli-quota-state="probe_failed"/);
  assert.match(failedHtml, /代理握手超时/);
  assert.doesNotMatch(failedHtml, /100%/);

  const balanceQuota: UnifiedAccountQuota = {
    state: "available",
    reason: null,
    source: "active_probe",
    tier: null,
    fetchedAt: Date.now(),
    groups: [],
    balance: { currency: "CNY", amount: 48.5, label: "DeepSeek 可用余额" },
  };
  const balanceHtml = api.renderCliAccountQuotaBar({
    accKey: "deepseek:main",
    unifiedQuota: balanceQuota,
  });
  assert.match(balanceHtml, /CNY 48\.50/);
});

test("Demo runtime.quota.refresh updates timestamps and transitions unchecked accounts while counting failures", async () => {
  const { runtimeView, cliStatus } = createDefaultDemoRuntime();
  const normalized = normalizeDemoRuntimeView(runtimeView, cliStatus);
  const beforeChecked = normalized.accounts.find(a => a.channel === "claude" && a.id === "main");
  assert.equal(beforeChecked?.quota.state, "unchecked");

  const result = refreshDemoRuntimeQuota(normalized, cliStatus);
  assert.ok(result.refreshedCount >= 8);
  assert.ok(result.failedCount >= 1, "probe_failed codex:main should count as failed");

  const afterChecked = result.runtimeView.accounts.find(a => a.channel === "claude" && a.id === "main");
  assert.equal(afterChecked?.quota.state, "available");
  assert.equal(afterChecked?.quota.source, "active_probe");
  assert.ok(typeof afterChecked?.quota.fetchedAt === "number");

  // Full demo transport round-trip for runtime.quota.refresh
  const res = await api.runDemoTransportQuotaRefresh("antigravity", "work-main");
  assert.equal(res.refreshedCount, 1);
  assert.equal(res.failedCount, 0);
  const refreshedAgy = res.runtimeView.accounts.find(a => a.channel === "antigravity" && a.id === "work-main");
  assert.equal(refreshedAgy?.quota.state, "available");
});

test("Sidebar multi-account quota summary never fabricates 100% and OrcaSidebar wires real refresh & noise reduction", () => {
  const { runtimeView, cliStatus } = createDefaultDemoRuntime();
  const summary = summarizeCliQuotaForSidebar(cliStatus, runtimeView);
  assert.equal(summary.connected, true);
  assert.match(summary.text, /反重力 78%|CNY 48\.50/);
  assert.match(summary.text, /耗尽/);
  assert.match(summary.text, /异常/);
  assert.doesNotMatch(summary.text, /100%/);
  assert.ok((summary.exhaustedCount ?? 0) >= 1);
  assert.ok((summary.failedCount ?? 0) >= 1);
  assert.ok(summary.detail && summary.detail.includes("已耗尽") && summary.detail.includes("探测失败"));

  // Edge case: all accounts failed/exhausted -> report explicit issue, never 100%
  const allIssueRuntime: RuntimeView = {
    revision: 1,
    failover: { antigravity: true },
    proxies: [],
    channels: [{ id: "antigravity", kind: "antigravity", models: [] }],
    accounts: [
      {
        channel: "antigravity", id: "a1", auth: "google_official", proxyId: null,
        active: true, generation: 1, configured: true, profileRef: "p1",
        cooldownUntil: null, cooldownReason: null,
        priority: 1, health: "exhausted",
        quota: { state: "exhausted", reason: "已耗尽", source: "active_probe", tier: null, fetchedAt: Date.now(), groups: [], balance: null },
      },
      {
        channel: "antigravity", id: "a2", auth: "google_official", proxyId: null,
        active: false, generation: 1, configured: true, profileRef: "p2",
        cooldownUntil: null, cooldownReason: null,
        priority: 2, health: "error",
        quota: { state: "probe_failed", reason: "超时", source: "active_probe", tier: null, fetchedAt: Date.now(), groups: [], balance: null },
      },
    ],
  };
  const issueSummary = summarizeCliQuotaForSidebar(null, allIssueRuntime);
  assert.match(issueSummary.text, /1 耗尽/);
  assert.match(issueSummary.text, /1 异常/);
  assert.doesNotMatch(issueSummary.text, /100%/);

  // Edge case: only unsupported channel -> honest unsupported label
  const unsupportedRuntime: RuntimeView = {
    revision: 1,
    failover: {},
    proxies: [],
    channels: [{ id: "opencode", kind: "opencode", models: [] }],
    accounts: [{
      channel: "opencode", id: "main", auth: "managed", proxyId: null,
      active: true, generation: 1, configured: true, profileRef: "op1",
      cooldownUntil: null, cooldownReason: null,
      priority: 1, health: "healthy",
      quota: { state: "unsupported", reason: "OpenCode 不提供接口", source: "active_probe", tier: null, fetchedAt: Date.now(), groups: [], balance: null },
    }],
  };
  const unsupportedSummary = summarizeCliQuotaForSidebar(null, unsupportedRuntime);
  assert.equal(unsupportedSummary.connected, false);
  assert.match(unsupportedSummary.text, /不支持查询/);
  assert.doesNotMatch(unsupportedSummary.text, /100%/);

  // Render OrcaSidebar in normal and refreshing states
  const proj = createDefaultDemoProjection();
  const dataWithRuntime = { ...proj, runtimeView };
  const sidebarHtml = api.renderSidebar({
    data: dataWithRuntime,
    cliStatus,
    quotaRefreshing: true,
  });
  assert.match(sidebarHtml, /data-sidebar-quota="true"/);
  assert.match(sidebarHtml, /data-quota-refresh-btn="sidebar"/);
  assert.match(sidebarHtml, /orca-quota-refresh is-spinning/);
  assert.match(sidebarHtml, /disabled=""/);
  assert.doesNotMatch(sidebarHtml, /强模型深度推演/);
  assert.doesNotMatch(sidebarHtml, /主助理 · \d+ 个话题/);
  assert.doesNotMatch(sidebarHtml, />待命中</);
});

test("Deliverable showcase uses single-row flat bar + collapsed disclosure drawer with zero lost details", () => {
  const proj = createDefaultDemoProjection();
  const artifact = proj.artifacts[0];
  assert.ok(artifact, "Demo projection should contain at least one deliverable artifact");
  const model = buildArtifactShowcase(artifact, proj);
  const html = api.renderShowcaseBanner({ model });

  assert.match(html, /class="showcase-strip"/);
  assert.match(html, /class="showcase-bar"/);
  assert.match(html, /data-showcase-toggle="true"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /data-showcase-drawer="true"[^>]*data-open="false"[^>]*hidden=""/);

  // Zero-loss metadata preserved in disclosure layer
  assert.match(html, /data-showcase-verification="/);
  assert.match(html, /data-showcase-hash="/);
  assert.match(html, /data-showcase-copy-hash="true"/);
  assert.match(html, /校验码/);
  assert.match(html, /所属/);
  assert.match(html, /产出/);

  // No old bloated guide copy
  assert.doesNotMatch(html, /每一份正式交付都经过系统安全核验/);
  assert.doesNotMatch(html, /随时可按需查看或下载/);
});

test("Right inspector cockpit hides zero-value metric boxes and GlobalMissionsBoard strips boilerplate filler", () => {
  const proj = createDefaultDemoProjection();
  const roleNames = buildRoleNameMap(proj.snapshot);
  const supervision = aggregateRoleSupervision(proj.missionTrees, roleNames);

  // Create a clean zero-alert supervision to verify zero-value chips are omitted
  const quietSupervision = aggregateRoleSupervision({}, roleNames);
  const quietSummary = buildOrganizationCockpitSummary({
    snapshot: proj.snapshot,
    supervision: quietSupervision,
    fullAccessEnabled: true,
  });
  assert.equal(quietSummary.ownerAttentionCount, 0);
  assert.equal(quietSummary.activeIncidentCount, 0);
  assert.equal(quietSummary.reassignedTaskCount, 0);

  const cockpitHtml = api.renderCockpitStrip({ summary: quietSummary });
  assert.match(cockpitHtml, /data-org-cockpit="true"/);
  assert.match(cockpitHtml, /data-cockpit-metric="depts"/);
  assert.match(cockpitHtml, /data-cockpit-metric="members"/);
  assert.doesNotMatch(cockpitHtml, /data-cockpit-metric="owner"/);
  assert.doesNotMatch(cockpitHtml, /data-cockpit-metric="incidents"/);
  assert.doesNotMatch(cockpitHtml, /data-cockpit-metric="reassigned"/);

  // GlobalMissionsBoard strips boilerplate mission notes while preserving real notes
  const firstMission = proj.snapshot.missions[0];
  assert.ok(firstMission, "Demo projection should contain missions");
  const missionWithBoilerplate = {
    ...proj,
    snapshot: {
      ...proj.snapshot,
      missions: proj.snapshot.missions.map((m, idx) =>
        idx === 0
          ? { ...m, controlState: "active" as const, note: "当前有 2 个执行步骤正在推进中。" }
          : { ...m, controlState: "completed" as const, note: "已顺利完成，最终成品已放到「文件」里。" },
      ),
    },
  };
  const missionsHtml = api.renderGlobalMissions({
    data: missionWithBoilerplate,
    supervision,
  });
  assert.doesNotMatch(missionsHtml, /当前有 2 个执行步骤正在推进中/);
  assert.doesNotMatch(missionsHtml, /已顺利完成，最终成品已放到「文件」里/);
  assert.doesNotMatch(missionsHtml, />看看现场</);

  const pick: ModelPick = { provider: "api", model: "gpt-5-4", thinking: "medium", fast: false };
  assert.ok(pick.model.length > 0 && (firstMission.id as MissionId).length > 0);
  const sampleIds: readonly (ArtifactId | RoleId)[] = [proj.snapshot.executive.id];
  assert.equal(sampleIds.length, 1);
});

test("Static design-system guard: unified-quota.css imported, zero layout-reflow animations, zero hardcoded colors, all console files <= 600 lines", () => {
  const styleEntry = readFileSync(join(consoleRoot, "src/style.css"), "utf8");
  assert.match(styleEntry, /@import\s+["']\.\/styles\/unified-quota\.css["'];/);

  const uqlCss = readFileSync(join(consoleRoot, "src/styles/unified-quota.css"), "utf8");
  // Zero hardcoded colors (#hex / rgb / rgba / hsl) in unified-quota.css
  assert.doesNotMatch(uqlCss, /#[0-9a-fA-F]{3,8}\b/, "unified-quota.css must use CSS tokens, not hex colors");
  assert.doesNotMatch(uqlCss, /\brgba?\s*\(/i, "unified-quota.css must use CSS tokens, not rgb()/rgba()");

  // Zero layout-reflow properties inside transitions or @keyframes
  const forbiddenReflow = /\b(width|height|max-height|min-height|top|left|right|bottom|margin|padding)\b/i;
  for (const line of uqlCss.split("\n")) {
    if (/transition\s*:/i.test(line)) {
      assert.doesNotMatch(line, forbiddenReflow, `Layout-reflow transition forbidden: ${line.trim()}`);
    }
  }
  const keyframeMatches = uqlCss.matchAll(/@keyframes\s+[^{]+\{([\s\S]*?\})\s*\}/g);
  for (const m of keyframeMatches) {
    assert.doesNotMatch(m[1] ?? "", forbiddenReflow, `Layout-reflow keyframe forbidden: ${m[0]}`);
  }

  // Enforce <= 600 lines and zero <select> / dangerouslySetInnerHTML across apps/console/src
  const allSrcFiles = walkFiles(join(consoleRoot, "src"), [".ts", ".tsx", ".css"]);
  for (const file of allSrcFiles) {
    const content = readFileSync(file, "utf8");
    const lineCount = content.split("\n").length;
    assert.ok(lineCount <= 600, `${file} exceeds 600 lines (${lineCount})`);
    if (file.endsWith(".tsx")) {
      assert.doesNotMatch(content, /<select[\s>]/i, `${file} must not use native <select>`);
      assert.doesNotMatch(content, /dangerouslySetInnerHTML/, `${file} must not use dangerouslySetInnerHTML`);
    }
  }

  // Verify CliStatus type compatibility stays intact
  const emptyCli: CliStatus | null = null;
  assert.equal(emptyCli, null);
});

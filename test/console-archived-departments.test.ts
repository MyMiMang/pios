import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import { searchSettingsIndex } from "../apps/console/src/api/settings-search.ts";

interface ArchivedDeptsHarness {
  readonly ARCHIVED_RETENTION_DAYS: number;
  readonly ARCHIVED_RETENTION_MS: number;
  readonly formatArchivedRetentionMeta: (
    archivedAt: number | null | undefined,
    now?: number,
  ) => { readonly text: string; readonly expiring: boolean };
  readonly renderSidebarWithMultipleArchived: () => string;
  readonly renderArchivedCardEmpty: () => string;
  readonly renderArchivedCardPopulated: (now: number) => string;
  readonly renderSettingsMemoryWithArchived: () => string;
  readonly renderDepartmentsViewWithArchived: () => string;
  readonly runDemoArchiveFlow: () => Promise<{
    readonly archivedLifecycle: string;
    readonly archivedAt: number | null | undefined;
    readonly headStatus: string;
    readonly specialistStatuses: readonly string[];
    readonly sidebarHtmlAfterArchive: string;
    readonly settingsHtmlAfterArchive: string;
    readonly archivedName: string;
    readonly archivedId: string;
  }>;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-archived-departments-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { createDemoToolsAdmin } from "/src/api/demo-tools-admin.ts";
import { DepartmentsView } from "/src/components/DepartmentsView.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";
import {
  ARCHIVED_RETENTION_DAYS, ARCHIVED_RETENTION_MS, formatArchivedRetentionMeta,
  SettingsArchivedDeptsCard,
} from "/src/components/SettingsArchivedDeptsCard.tsx";
import { SettingsMemoryPanel } from "/src/components/SettingsMemoryPanel.tsx";

export { ARCHIVED_RETENTION_DAYS, ARCHIVED_RETENTION_MS, formatArchivedRetentionMeta };

const noop = () => {};
const noopAsync = async () => false;
const demoProj = createDefaultDemoProjection();
const baseDept = demoProj.snapshot.departments[0];

const piSession = {
  segments: [{ id: "seg-1", title: "日常工作", active: true, messageCount: 1, updatedAt: Date.now(), lastPreview: "好的" }],
  segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [], approvalBusyId: null,
  refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync, renameSegment: noopAsync,
  removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync, abortActiveRun: noopAsync,
  refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};

const hindsightStub = {
  status: null, pending: null, error: "",
  refresh: async () => {}, handleChanged: async () => {}, configure: async () => false,
  install: async () => {}, cancel: async () => {}, start: async () => {}, stop: async () => {}, rebuild: async () => {},
};

const phase3Stub = {
  routines: [], routineBusyId: null, voiceConfig: null, voiceBusyKey: null, speakingId: null,
  directTurns: [], directSendingKeys: new Set(),
  refreshRoutines: async () => [], saveRoutine: noopAsync, toggleRoutine: noopAsync, removeRoutine: noopAsync,
  runRoutineNow: noopAsync, refreshVoice: async () => null, saveVoice: noopAsync,
  speakText: noopAsync, stopSpeaking: noop, transcribeAudio: async () => null,
  sendDirectRoleMessage: noopAsync,
};

function makeArchivedFixture(now) {
  const dayMs = 24 * 60 * 60 * 1000;
  const recentDept = {
    ...baseDept,
    id: "dept-arch-recent",
    name: "春促专项复盘组",
    kind: "mission",
    lifecycle: "archived",
    archivedAt: now - 10 * dayMs,
    head: { ...baseDept.head, id: "head-arch-recent", status: "retired", profile: { ...baseDept.head.profile, title: "活动总监" } },
    specialists: [
      { ...baseDept.specialists[0], id: "sp-arch-1", status: "retired", profile: { ...baseDept.specialists[0].profile, title: "数据核查员" } },
      { ...baseDept.specialists[0], id: "sp-arch-2", status: "retired", profile: { ...baseDept.specialists[0].profile, title: "文案润色员" } },
    ],
  };
  const exact60Dept = {
    ...baseDept,
    id: "dept-arch-60d",
    name: "季度调研常设组",
    kind: "standing",
    lifecycle: "archived",
    archivedAt: now - 60 * dayMs,
    head: { ...baseDept.head, id: "head-arch-60d", status: "retired", profile: { ...baseDept.head.profile, title: "调研组长" } },
    specialists: [],
  };
  const legacyNoTsDept = {
    ...baseDept,
    id: "dept-arch-legacy",
    name: "早期试点小组",
    kind: "standing",
    lifecycle: "archived",
    head: { ...baseDept.head, id: "head-arch-legacy", status: "retired", profile: { ...baseDept.head.profile, title: "试点负责人" } },
    specialists: [],
  };
  return [recentDept, exact60Dept, legacyNoTsDept];
}

function renderSidebarForProjection(proj) {
  return renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true, data: proj, cliStatus: null, channels: CHANNEL_CATALOG, piSession,
    workProgress: [], dismissedWorkKeys: new Set(), departmentWorkspaces: {},
    activeTabId: "chat:main", resolvedTheme: "dark", pendingCount: 0, routinesCount: 0, pendingLearnCount: 0,
    onSelectMain: noop, onSelectBrain: noop, onSelectRole: noop, onOpenPending: noop,
    onOpenAutomation: noop, onOpenGrowth: noop, onOpenFiles: noop, onOpenCreateDept: noop,
    onCancelAsyncTask: async () => {}, onToggleTheme: noop, onOpenSettings: noop, onRefreshQuota: noop,
    onContextMenuMain: noop, onContextMenuBrain: noop, onContextMenuDept: noop, onContextMenuRole: noop,
  }));
}

export const renderSidebarWithMultipleArchived = () => {
  const now = new Date(2026, 11, 25, 12, 0, 0).getTime();
  const archived = makeArchivedFixture(now);
  const proj = {
    ...demoProj,
    snapshot: {
      ...demoProj.snapshot,
      departments: [...demoProj.snapshot.departments, ...archived],
    },
  };
  return renderSidebarForProjection(proj);
};

export const renderArchivedCardEmpty = () =>
  renderToStaticMarkup(createElement(SettingsArchivedDeptsCard, {
    departments: demoProj.snapshot.departments.filter(d => d.lifecycle !== "archived"),
    onOpenArchivedRole: noop,
  }));

export const renderArchivedCardPopulated = (now) =>
  renderToStaticMarkup(createElement(SettingsArchivedDeptsCard, {
    departments: [...demoProj.snapshot.departments.filter(d => d.lifecycle !== "archived"), ...makeArchivedFixture(now)],
    onOpenArchivedRole: noop,
    now,
  }));

export const renderSettingsMemoryWithArchived = () => {
  const now = new Date(2026, 11, 25, 12, 0, 0).getTime();
  const departments = [...demoProj.snapshot.departments.filter(d => d.lifecycle !== "archived"), ...makeArchivedFixture(now)];
  return renderToStaticMarkup(createElement(SettingsMemoryPanel, {
    isDemo: false,
    settings: demoProj.settings,
    privateScopes: [],
    memorySyncSeq: 0,
    memoryBusyId: null,
    hindsight: hindsightStub,
    proxies: [],
    allowedModels: demoProj.snapshot.company.allowedModels,
    globalMemoryCount: 3,
    onOpenMemoryHub: noop,
    onToggleSetting: noop,
    departments,
    onOpenArchivedRole: noop,
  }));
};

export const renderDepartmentsViewWithArchived = () => {
  const now = new Date(2026, 11, 25, 12, 0, 0).getTime();
  const proj = {
    ...demoProj,
    snapshot: {
      ...demoProj.snapshot,
      departments: [...demoProj.snapshot.departments, ...makeArchivedFixture(now)],
    },
  };
  return renderToStaticMarkup(createElement(DepartmentsView, {
    isDemo: true,
    data: proj,
    activeStreams: [],
    phase3: phase3Stub,
    channels: CHANNEL_CATALOG,
    selectedRoleId: baseDept.head.id,
    mobileDetailOpen: false,
    browserBusyRunId: null,
    browserReleaseNotice: null,
    onSelectRole: noop,
    onMobileBack: noop,
    onOpenCreateDept: noop,
    onOpenHire: noop,
    onOpenEditRole: noop,
    onOpenRetireRole: noop,
    onOpenArchiveDept: noop,
    onPauseMission: noop,
    onTakeover: noop,
    onHostTakeover: noop,
    onHostRelease: noop,
    onUpdateBrowser: noop,
  }));
};

export const runDemoArchiveFlow = async () => {
  let proj = createDefaultDemoProjection();
  let seq = 1;
  const admin = createDemoToolsAdmin({
    get: () => proj,
    set: next => { proj = next; },
    nextId: p => p + "-" + (seq++),
    nowHHMM: () => "10:00",
  });
  const target = proj.snapshot.departments.find(d => d.lifecycle !== "archived");
  const res = await admin.methods.archiveDepartment(target.id, target.rev);
  const sidebarHtmlAfterArchive = renderSidebarForProjection(res.projection);
  const settingsHtmlAfterArchive = renderToStaticMarkup(createElement(SettingsMemoryPanel, {
    isDemo: true,
    settings: res.projection.settings,
    privateScopes: [],
    memorySyncSeq: 0,
    memoryBusyId: null,
    hindsight: hindsightStub,
    proxies: [],
    allowedModels: res.projection.snapshot.company.allowedModels,
    onToggleSetting: noop,
    departments: res.projection.snapshot.departments,
    onOpenArchivedRole: noop,
  }));
  return {
    archivedLifecycle: res.department.lifecycle,
    archivedAt: res.department.archivedAt,
    headStatus: res.department.head.status,
    specialistStatuses: res.department.specialists.map(s => s.status),
    sidebarHtmlAfterArchive,
    settingsHtmlAfterArchive,
    archivedName: res.department.name,
    archivedId: res.department.id,
  };
};
`;

let server: ViteDevServer;
let api: ArchivedDeptsHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-archived-departments-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as ArchivedDeptsHarness;
});

after(async () => { await server?.close(); });

test("1. OrcaSidebar never renders archived departments section or archived dept names", () => {
  const html = api.renderSidebarWithMultipleArchived();
  assert.doesNotMatch(html, /data-archived-depts-section/);
  assert.doesNotMatch(html, /data-archived-dept/);
  assert.doesNotMatch(html, /已归档小组/);
  assert.doesNotMatch(html, /春促专项复盘组|季度调研常设组|早期试点小组/);
  assert.doesNotMatch(html, /<select\b|dangerouslySetInnerHTML/i);
});

test("2. SettingsArchivedDeptsCard & SettingsMemoryPanel render empty state, 60-day countdown, expiry, and member disclosure", () => {
  assert.equal(api.ARCHIVED_RETENTION_DAYS, 60);
  assert.equal(api.ARCHIVED_RETENTION_MS, 60 * 24 * 60 * 60 * 1000);

  const emptyHtml = api.renderArchivedCardEmpty();
  assert.match(emptyHtml, /data-settings-archived-depts="true"/);
  assert.match(emptyHtml, /data-settings-archived-empty="true"/);
  assert.match(emptyHtml, /当前没有已归档小组。删除的小组会保留在这里 60 天，超期自动清理。/);
  assert.doesNotMatch(emptyHtml, /0 个/);
  assert.doesNotMatch(emptyHtml, /<select\b|dangerouslySetInnerHTML/i);

  const now = new Date(2026, 11, 25, 12, 0, 0).getTime();
  const populatedHtml = api.renderArchivedCardPopulated(now);
  assert.match(populatedHtml, /data-settings-archived-depts="true"/);
  assert.match(populatedHtml, /3 个 · 超 60 天自动清理/);
  assert.match(populatedHtml, /data-settings-archived-dept="dept-arch-recent"/);
  assert.match(populatedHtml, /春促专项复盘组/);
  assert.match(populatedHtml, /专项小组/);
  assert.match(populatedHtml, /归档于 2026-12-15 · 约 50 天后自动清理/);
  assert.match(populatedHtml, /组长 活动总监 · 共 3 位历史成员/);
  assert.match(populatedHtml, /data-open-archived-dept="dept-arch-recent"/);
  assert.match(populatedHtml, /data-archived-dept-members="dept-arch-recent"/);
  assert.match(populatedHtml, /data-open-archived-member="sp-arch-1"/);
  assert.match(populatedHtml, /数据核查员/);
  assert.match(populatedHtml, /data-open-archived-member="sp-arch-2"/);

  assert.match(populatedHtml, /data-settings-archived-dept="dept-arch-60d"/);
  assert.match(populatedHtml, /常设小组/);
  assert.match(populatedHtml, /归档于 2026-10-26 · 即将自动清理/);
  assert.doesNotMatch(populatedHtml, /data-archived-dept-members="dept-arch-60d"/);

  assert.match(populatedHtml, /data-settings-archived-dept="dept-arch-legacy"/);
  assert.match(populatedHtml, /已归档 · 超 60 天自动清理/);
  assert.doesNotMatch(populatedHtml, /<select\b|dangerouslySetInnerHTML/i);

  const over60 = api.formatArchivedRetentionMeta(now - 65 * 24 * 60 * 60 * 1000, now);
  assert.equal(over60.expiring, true);
  assert.match(over60.text, /即将自动清理/);

  const memHtml = api.renderSettingsMemoryWithArchived();
  assert.match(memHtml, /data-settings-archived-depts="true"/);
  assert.match(memHtml, /保留 60 天超期自动清理/);
  assert.doesNotMatch(memHtml, /恢复到侧栏|data-hidden-archived-restore/);

  const deptsViewHtml = api.renderDepartmentsViewWithArchived();
  assert.match(deptsViewHtml, /data-archived-depts="true"/);
  assert.match(deptsViewHtml, /已归档小组（3） · 超 60 天自动清理/);
});

test("3. searchSettingsIndex routes archived-department & org-management queries to memory settings", () => {
  for (const query of ["已归档小组", "归档", "部门", "组织管理", "自动清理", "60天"]) {
    const hits = searchSettingsIndex(query);
    assert.ok(hits.length > 0, `query "${query}" should return at least one hit`);
    assert.ok(
      hits.some(hit => hit.tab === "memory" && hit.id === "archived-depts"),
      `query "${query}" should hit memory/archived-depts`,
    );
  }
});

test("4. Demo archiveDepartment writes archivedAt, removes dept from sidebar, and lists it in Settings", async () => {
  const beforeTs = Date.now();
  const res = await api.runDemoArchiveFlow();
  const afterTs = Date.now();

  assert.equal(res.archivedLifecycle, "archived");
  assert.equal(typeof res.archivedAt, "number");
  assert.ok((res.archivedAt as number) >= beforeTs - 1000 && (res.archivedAt as number) <= afterTs + 1000);
  assert.equal(res.headStatus, "retired");
  assert.ok(res.specialistStatuses.every(s => s === "retired"));

  assert.doesNotMatch(res.sidebarHtmlAfterArchive, new RegExp(`data-side-dept="${res.archivedId}"`));
  assert.doesNotMatch(res.sidebarHtmlAfterArchive, /data-archived-depts-section/);
  assert.match(res.settingsHtmlAfterArchive, new RegExp(`data-settings-archived-dept="${res.archivedId}"`));
  assert.match(res.settingsHtmlAfterArchive, new RegExp(res.archivedName));
  assert.match(res.settingsHtmlAfterArchive, /约 60 天后自动清理/);
});

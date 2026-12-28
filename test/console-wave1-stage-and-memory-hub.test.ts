import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ArtifactId, CompanyId, ConsoleSnapshot, DepartmentId, DepartmentView, Id, ImportedFileRef,
  MemoryId, MessageId, Mission, MissionId, ModelPick, RoleId, RoleView, Run, RunId, TaskId,
  UtcMillis, VersionId, WorkProgress,
} from "@pios/contracts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import {
  clampStageWidth, closeStageTab, createInitialStageState, DEFAULT_STAGE_WIDTH,
  isWideWorkbenchTab, makeArtifactStageTab, makeGalleryStageTab, makeImportStageTab,
  makeVideoStageTab, MAX_STAGE_WIDTH, MIN_STAGE_WIDTH, openOrFocusStageTab,
  resolveEffectiveStageWidth, selectStageTab,
  updateGalleryStageIndex, type DynamicStageTab, type StageTabId,
} from "../apps/console/src/api/stage-tabs.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";
import { createInitialTabState } from "../apps/console/src/api/workbench-tabs.ts";

interface CssMotionGuardModule {
  readonly scanCssMotionViolations: (
    cssText: string,
    file?: string,
  ) => readonly { readonly line: number; readonly property: string }[];
}

const guardModuleUrl = new URL("../scripts/css-motion-guard.mjs", import.meta.url).href;
const { scanCssMotionViolations } = (await import(guardModuleUrl)) as CssMotionGuardModule;

interface Wave1HarnessApi {
  readonly renderSidebar: (data: ConsoleProjection, workProgress?: readonly WorkProgress[]) => string;
  readonly renderTopBar: () => string;
  readonly renderInspector: (opts: {
    readonly data: ConsoleProjection;
    readonly activeTab: StageTabId;
    readonly dynamicTabs?: readonly DynamicStageTab[];
    readonly isDemo?: boolean;
  }) => string;
  readonly renderGalleryWithStage: (items: readonly ImportedFileRef[]) => string;
  readonly renderGrowthHub: (opts: {
    readonly isDemo: boolean;
    readonly data: ConsoleProjection;
    readonly initialTab: "global" | "departments" | "shared" | "review";
    readonly autoRuleId?: string;
  }) => string;
  readonly renderSettingsMemory: (departments: readonly DepartmentView[]) => string;
  readonly filterGlobalRules: (
    rules: NonNullable<ConsoleProjection["ruleBook"]>["rules"],
    autoIds: ReadonlySet<string>,
    sourceFilter: "all" | "manual" | "auto",
    query: string,
  ) => readonly { readonly id: string }[];
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-wave1-stage-and-memory-hub-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { ChatAttachmentGallery } from "/src/components/ChatAttachmentGallery.tsx";
import { ChatMediaContext } from "/src/components/ChatMediaContext.tsx";
import { GrowthView } from "/src/components/GrowthView.tsx";
import { filterGlobalMemoryRules } from "/src/components/MemoryGlobalSection.tsx";
import { OrcaInspector } from "/src/components/OrcaInspector.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";
import { OrcaTopBar } from "/src/components/OrcaTopBar.tsx";
import { SettingsMemoryPanel } from "/src/components/SettingsMemoryPanel.tsx";

const noop = () => {}, noopAsync = async () => false, noopNull = async () => null;
const piSession = {
  segments: [{ id: "seg-1", title: "日常工作", active: true, messageCount: 2, updatedAt: Date.now(), lastPreview: "好的" }],
  segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [], approvalBusyId: null,
  refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync, renameSegment: noopAsync,
  removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync, abortActiveRun: noopAsync,
  refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};
const desktop = {
  status: { state: "ready", runtime: "OrbStack", version: "1.0", operation: null, progress: null, takenOver: false, hasData: false, error: null, detail: "" },
  pending: null, uncertain: false, error: "", screen: 0, demo: false,
  run: async () => {}, refresh: async () => {}, handleChanged: async () => {}, view: async () => { throw new Error("unused"); },
};
const demoProj = createDefaultDemoProjection();

export const renderSidebar = (data, workProgress = []) =>
  renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true, data, cliStatus: null, channels: CHANNEL_CATALOG, piSession, workProgress,
    dismissedWorkKeys: new Set(), activeTabId: "chat:main", resolvedTheme: "dark",
    pendingCount: 2, routinesCount: 1, pendingLearnCount: 0,
    onSelectMain: noop, onSelectBrain: noop, onSelectRole: noop, onOpenPending: noop,
    onOpenAutomation: noop, onOpenGrowth: noop, onOpenFiles: noop, onOpenCreateDept: noop,
    onCancelAsyncTask: async () => {}, onToggleTheme: noop, onOpenSettings: noop, onRefreshQuota: noop,
  }));

export const renderTopBar = () =>
  renderToStaticMarkup(createElement(OrcaTopBar, {
    isDemo: false, tabs: [{ id: "chat:main", kind: "main", title: "派司 · 主对话" }], activeTabId: "chat:main",
    canBack: false, canForward: false, sidebarOpen: true, inspectorOpen: true, pendingCount: 0, awaitingTakeoverCount: 0,
    onToggleSidebar: noop, onBack: noop, onForward: noop, onSelectTab: noop, onCloseTab: noop,
    onOpenBrain: noop, onOpenCreateDept: noop, onOpenAutomation: noop, onOpenGrowth: noop, onOpenFiles: noop,
    onToggleInspector: noop,
  }));

export const renderInspector = ({ data, activeTab, dynamicTabs = [], isDemo = false }) =>
  renderToStaticMarkup(createElement(ChatMediaContext.Provider, { value: { mediaTransport: null } },
    createElement(OrcaInspector, {
      open: true, activeTab, dynamicTabs, stageWidthPx: 460, onChangeTab: noop,
      onCloseStageTab: noop, onSelectGalleryIndex: noop, onResizeStageWidth: noop, onResetStageWidth: noop,
      onCloseInspector: noop, isDemo, fullAccessEnabled: true, data,
      channels: CHANNEL_CATALOG, desktop, proxies: [], piSession,
      workbenchTab: { id: "chat:main", kind: "main", title: "派司 · 主对话" }, selectedRoleId: null,
      brainModel: data.snapshot.executive.profile.modelRoute, workspaceDir: "/Users/boss/pios",
      browserBusyRunId: null, browserReleaseNotice: null,
      docActions: {
        showDiff: false, busyKey: null, onSelectArtifact: noop, onToggleDiff: noop, onOpenRevise: noop,
        onExport: noop, onReadArtifact: noopNull, onDiffArtifact: noopNull, onReadImport: noopNull,
        onRemoveImport: noopAsync, onSendFeedback: async () => true,
      },
      onSelectRole: noop, onOpenArtifactSplit: noop, onOpenImportSplit: noop, onOpenAllFiles: noop,
      onRespondApproval: noop, onConfirmEffects: noop, onPauseMission: noop, onResumeMission: noop,
      onOpenDesktopSettings: noop, onSelectExecutiveModel: noop, onSelectBrainModel: noop, onSelectRoleModel: noop,
      onOpenCreateDept: noop, onOpenHire: noop, onOpenEditRole: noop, onOpenRetireRole: noop, onOpenArchiveDept: noop,
      onHostTakeover: noop, onHostRelease: noop,
    }),
  ));

export const renderGalleryWithStage = (items) =>
  renderToStaticMarkup(createElement(
    ChatMediaContext.Provider,
    { value: { mediaTransport: null, onOpenMediaInStage: noop, onPreviewImport: noop } },
    createElement(ChatAttachmentGallery, { importedFiles: items }),
  ));

export const renderGrowthHub = ({ isDemo, data, initialTab, autoRuleId }) =>
  renderToStaticMarkup(createElement(GrowthView, {
    isDemo, data, departments: data.snapshot.departments, memorySyncSeq: 0, initialTab,
    hostLearning: {
      ruleBusyId: null, proposalBusyId: null, saveRule: noopAsync, toggleHostRule: async () => {},
      revokeHostMemory: noopAsync, verifyProposal: async () => {}, startProposalTrial: noopAsync,
      adoptProposal: async () => {}, revertProposal: async () => {}, dismissProposal: async () => {},
    },
    phase3: {
      evolutionEffects: autoRuleId ? [{ proposalId: "prop-1", status: "active", ruleId: autoRuleId }] : [],
      reflectBusy: false, refreshEvolutionEffects: async () => [], runEvolutionReflect: async () => {},
    },
    onSearchMemory: noopNull, onPromoteMemory: noopAsync,
    onListDepartmentMemories: noopNull, onRevokeDepartmentMemory: noopAsync,
    onSetLearningStatus: noop, onTestLearning: noop, onAddRule: noop, onToggleRule: noop, onDeleteRule: noop,
  }));

export const renderSettingsMemory = (departments) =>
  renderToStaticMarkup(createElement(SettingsMemoryPanel, {
    isDemo: false, settings: demoProj.settings, privateScopes: [], memorySyncSeq: 0, memoryBusyId: null,
    hindsight: { status: null, pending: null, error: "", refresh: async () => {}, handleChanged: async () => {}, configure: async () => false, install: async () => {}, cancel: async () => {}, start: async () => {}, stop: async () => {}, rebuild: async () => {} },
    proxies: [], allowedModels: [], departments, globalMemoryCount: 4, onOpenMemoryHub: noop,
    onToggleSetting: noop, onOpenArchivedRole: noop,
  }));

export const filterGlobalRules = (rules, autoIds, sourceFilter, query) =>
  filterGlobalMemoryRules(rules, autoIds, sourceFilter, query);
`;

let server: ViteDevServer;
let api: Wave1HarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-wave1-stage-and-memory-hub-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as Wave1HarnessApi;
});
after(async () => { await server?.close(); });

const CO = "co-w1" as CompanyId;
const PICK: ModelPick = { provider: "antigravity", model: "claude-opus-4-6-thinking", thinking: "medium", fast: false };
const DEPT_ID = "dept-eng" as DepartmentId;
const HEAD_ID = "role-head" as RoleId;

function makeProjectionWithMissions(): ConsoleProjection {
  const base = emptyHostSnapshot();
  const ver = "ver-head" as VersionId;
  const head: RoleView = {
    companyId: CO, id: HEAD_ID, kind: "head", departmentId: DEPT_ID, profileHead: ver, rev: 1, status: "active",
    profile: { id: ver, roleId: HEAD_ID, kind: "head", parentId: null, version: 1, authoredBy: "owner" as Id<"owner">, createdAt: 1000, title: "研发组长", responsibilities: ["开发"], persona: "严谨", modelRoute: PICK, skillRefs: [], toolCaps: [], workspaceTemplate: "head", hireReason: "核心" },
  };
  const dept: DepartmentView = {
    id: DEPT_ID, companyId: CO, name: "核心研发组", charter: "交付", kind: "standing",
    missionId: null, headRoleId: HEAD_ID, rev: 1, lifecycle: "active", activeTasks: 1, liveRuns: 1, waiting: 0, head, specialists: [],
  };
  const mkMission = (id: string, title: string, controlState: Mission["controlState"]): Mission => ({
    id: id as MissionId, depth: 0, companyId: CO, executiveRoleId: base.executive.id,
    sourceMessageId: "msg-1" as MessageId, title, goal: title, acceptance: [], hardConstraints: [],
    rev: 1, epoch: 1, controlState, resultArtifactId: null,
  });
  const mkRun = (id: string, missionId: string): Run => ({
    id: id as RunId, target: { kind: "task", taskId: `t-${id}` as TaskId }, targetRev: 1,
    missionId: missionId as MissionId, missionEpoch: 1, roleId: HEAD_ID, roleVersionId: ver,
    attempt: 1, execSessionId: `s-${id}` as Id<"session">, workspace: `w-${id}` as Id<"workspace">,
    modelSnapshot: PICK, state: "running", checkpoint: null, pendingUnknownEffects: [],
    reconciliation: null, failureKey: null, consecutiveFailures: 0, createdAt: 1000,
  });
  const snap: ConsoleSnapshot = {
    ...base,
    company: { ...base.company, id: CO },
    departments: [dept],
    missions: [
      mkMission("m-paused-1", "已暂停的历史单A", "paused"),
      mkMission("m-paused-2", "已暂停的历史单B", "paused"),
      mkMission("m-idle-1", "无运行态的跨话题单", "active"),
      mkMission("m-live-1", "实时运行项目一", "active"),
      mkMission("m-live-2", "实时运行项目二", "active"),
      mkMission("m-live-3", "正在排空的项目三", "pausing"),
      mkMission("m-live-4", "超出上限的第四项", "active"),
    ],
    running: [
      mkRun("r-1", "m-live-1"),
      mkRun("r-2", "m-live-2"),
      mkRun("r-4", "m-live-4"),
    ],
  };
  return projectHostSnapshot({
    initialized: true, snapshot: snap, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null,
    importedFiles: [{ id: "imp-spec", name: "设计规格.md", mediaType: "text/markdown", sizeBytes: 1200, sha256: "abc", isText: true, createdAt: 1000 }],
    skills: [], skillCatalog: null, mcpExtensions: [],
    ruleBook: {
      rulesEpoch: 1,
      rules: [
        { id: "mem-manual" as MemoryId, scope: { companyId: CO, layer: "company", kind: "rule" }, version: "v1" as VersionId, rev: 1, title: "回复简洁大白话", content: "默认用大白话直接给结论", enabled: true, createdAt: 1000 as UtcMillis, updatedAt: 2000 as UtcMillis },
        { id: "mem-auto" as MemoryId, scope: { companyId: CO, layer: "company", kind: "preference" }, version: "v2" as VersionId, rev: 1, title: "发版前必核对主包体积", content: "构建后检查主包小于上限", enabled: true, createdAt: 1500 as UtcMillis, updatedAt: 2500 as UtcMillis },
        { id: "mem-verified-auto" as MemoryId, scope: { companyId: CO, layer: "company", kind: "verified" }, version: "v3" as VersionId, rev: 1, title: "后端静默沉淀经验", content: "由后台自动归纳沉淀的通用事实", enabled: true, createdAt: 1800 as UtcMillis, updatedAt: 2800 as UtcMillis },
      ],
    },
    evolution: { proposals: [], evidence: [] }, workerScenes: [], releasedSummaries: {},
    artifacts: [{ id: "art-1" as ArtifactId, missionId: "m-live-1" as MissionId, taskId: null, runId: "r-1" as RunId, logicalId: "l-1" as Id<"asset">, version: 1, parentArtifactId: null, title: "交付方案.md", kind: "deliverable", mediaType: "text/markdown", contentHash: "sha256:1", sizeBytes: 800, checks: [], verificationLevel: "peer_reviewed", createdAt: 2000 }],
    missionTrees: {}, completedTrees: {}, messageResults: {},
  });
}

test("1. 左侧栏降噪：隐藏暂停与无运行态跨话题项，活跃运行项目最多 3 条，快捷入口升级为记忆与成长", () => {
  const proj = makeProjectionWithMissions();
  const work: readonly WorkProgress[] = [
    { kind: "async", task: { id: "a-live", segmentId: proj.snapshot.company.segmentId, messageId: "msg-1" as MessageId, kind: "workspace_search", phase: "reading", title: "正在检索工作区", createdAt: 1000, elapsedMs: 3000, summary: null } },
    { kind: "department", task: { runId: "r-old" as RunId, missionId: "m-paused-1" as MissionId, taskId: "t-old" as TaskId, segmentId: proj.snapshot.company.segmentId, messageId: "msg-1" as MessageId, title: "0秒僵尸历史项", phase: "paused", startedAt: 1000, elapsedMs: 0, summary: null, missionState: "paused", active: false } },
  ];
  const html = api.renderSidebar(proj, work);
  assert.match(html, /data-side-entry="pending"/);
  assert.match(html, /data-side-entry="automation"/);
  assert.match(html, /data-side-entry="growth"[^>]*>[\s\S]*记忆与成长/);
  assert.match(html, /data-side-entry="files"/);
  assert.doesNotMatch(html, /成长与复盘/);
  assert.match(html, /正在检索工作区/);
  assert.doesNotMatch(html, /0秒僵尸历史项|已暂停的历史单A|已暂停的历史单B|无运行态的跨话题单/);
  assert.match(html, /data-sidebar-global-mission="m-live-1"/);
  assert.match(html, /data-sidebar-global-mission="m-live-2"/);
  assert.match(html, /data-sidebar-global-mission="m-live-3"/);
  assert.doesNotMatch(html, /data-sidebar-global-mission="m-live-4"/, "sidebar live mission cap must be <= 3");
});

test("2. 右侧多标签工作台纯状态机（stage-tabs.ts）：多开、切图、关闭回退、宽幅钳位与宽页自动收起判定", () => {
  const s0 = createInitialStageState(420);
  assert.equal(s0.activeId, "scene");
  assert.equal(s0.widthPx, DEFAULT_STAGE_WIDTH);

  const docTab = makeArtifactStageTab("art-1" as ArtifactId, "方案.md");
  const impTab = makeImportStageTab("imp-1", "参考.md");
  const vidRef: ImportedFileRef = { id: "vid-1", name: "demo.mp4", mediaType: "video/mp4", sizeBytes: 4096, sha256: "v1" };
  const img1: ImportedFileRef = { id: "img-1", name: "图1.png", mediaType: "image/png", sizeBytes: 1024, sha256: "i1" };
  const img2: ImportedFileRef = { id: "img-2", name: "图2.png", mediaType: "image/png", sizeBytes: 2048, sha256: "i2" };
  const vidTab = makeVideoStageTab(vidRef, "blob:vid-1");
  const galTab = makeGalleryStageTab({ kind: "image", activeRef: img2, items: [{ ref: img1, url: "blob:i1" }, { ref: img2, url: "blob:i2" }] });

  let st = openOrFocusStageTab(s0, docTab);
  st = openOrFocusStageTab(st, impTab);
  st = openOrFocusStageTab(st, vidTab);
  st = openOrFocusStageTab(st, galTab);
  assert.equal(st.dynamicTabs.length, 4);
  assert.equal(st.activeId, galTab.id);

  // Switch active image index inside gallery tab
  const stepped = updateGalleryStageIndex(st, galTab.id, 0);
  const gAfter = stepped.dynamicTabs.find(t => t.id === galTab.id);
  assert.ok(gAfter && gAfter.kind === "gallery" && gAfter.activeIndex === 0);

  // Close active gallery tab -> falls back to previous dynamic tab (video)
  const afterCloseGal = closeStageTab(stepped, galTab.id);
  assert.equal(afterCloseGal.activeId, vidTab.id);
  assert.equal(afterCloseGal.dynamicTabs.length, 3);

  // Close all remaining dynamic tabs -> falls back to "scene"
  const afterAllClosed = closeStageTab(closeStageTab(closeStageTab(afterCloseGal, vidTab.id), impTab.id), docTab.id);
  assert.equal(afterAllClosed.activeId, "scene");
  assert.equal(afterAllClosed.dynamicTabs.length, 0);
  assert.equal(selectStageTab(afterAllClosed, "browser").activeId, "browser");

  // Width clamping (respecting sidebar + center min width budget, without legacy expanded state)
  assert.equal("expanded" in createInitialStageState(420), false);
  assert.equal(clampStageWidth(200, 1440, true), MIN_STAGE_WIDTH);
  assert.equal(clampStageWidth(1200, 1440, false), MAX_STAGE_WIDTH);
  assert.equal(clampStageWidth(1200, 1440, true), 802);
  // Narrow desktop (1180px): sidebar open caps at <= 542px; sidebar closed relaxes to <= 731px
  assert.ok(clampStageWidth(800, 1180, true) <= 542);
  assert.equal(clampStageWidth(800, 1180, false), 731);
  // Compact desktop (<= 1080px): center min relaxes to 300px, preventing overflow down to 901px
  assert.equal(clampStageWidth(700, 1000, true), 442);
  assert.equal(clampStageWidth(700, 1000, false), 620);
  assert.equal(clampStageWidth(500, 910, true), 352);
  assert.equal(resolveEffectiveStageWidth({ widthPx: 700 }, 1180, true), 542);
  assert.equal(resolveEffectiveStageWidth({ widthPx: 700 }, 1180, false), 700);
  assert.equal(resolveEffectiveStageWidth({ widthPx: 800 }, 1180, false), 731);

  // Wide workbench pages auto-hide stage, conversation tabs restore it
  assert.equal(isWideWorkbenchTab("automation"), true);
  assert.equal(isWideWorkbenchTab("growth"), true);
  assert.equal(isWideWorkbenchTab("files"), true);
  assert.equal(isWideWorkbenchTab("main"), false);
  assert.equal(isWideWorkbenchTab("brain"), false);
  assert.equal(isWideWorkbenchTab("role"), false);
  assert.equal(createInitialTabState().activeId, "chat:main");
});

test("3. 右侧多标签工作台 SSR：文档对比+意见栏、视频播放、图片画板、独立浏览器/助理电脑标签与顶栏去重", () => {
  const proj = makeProjectionWithMissions();
  const topHtml = api.renderTopBar();
  assert.match(topHtml, /id="btn-toggle-inspector"/);
  assert.match(topHtml, /aria-label="(?:展开|收起)工作台"/);
  assert.doesNotMatch(topHtml, /orca-top-toggle-label/);
  assert.doesNotMatch(topHtml, /id="btn-toggle-split"|并排对照/);

  const docTab = makeArtifactStageTab("art-1" as ArtifactId, "交付方案.md");
  const vidRef: ImportedFileRef = { id: "vid-1", name: "录屏.mp4", mediaType: "video/mp4", sizeBytes: 4096, sha256: "v1" };
  const img1: ImportedFileRef = { id: "img-1", name: "首页.png", mediaType: "image/png", sizeBytes: 1024, sha256: "i1" };
  const img2: ImportedFileRef = { id: "img-2", name: "详情.png", mediaType: "image/png", sizeBytes: 2048, sha256: "i2" };
  const vidTab = makeVideoStageTab(vidRef, "blob:vid-1");
  const galTab = makeGalleryStageTab({ kind: "image", activeRef: img1, items: [{ ref: img1, url: "blob:i1" }, { ref: img2, url: "blob:i2" }] });

  const docHtml = api.renderInspector({ data: proj, activeTab: docTab.id, dynamicTabs: [docTab, vidTab, galTab] });
  assert.match(docHtml, /data-stage-resizer="true"/);
  assert.match(docHtml, /role="separator"/);
  assert.match(docHtml, /aria-orientation="vertical"/);
  assert.match(docHtml, /data-stage-fixed-row="true"/);
  assert.match(docHtml, /data-stage-dynamic-row="true"/);
  assert.match(docHtml, /data-stage-tab-close="doc:artifact:art-1"/);
  assert.match(docHtml, /data-stage-tab-close="media:video:vid-1"/);
  assert.doesNotMatch(docHtml, /orca-stage-controls|orca-stage-ctrl-btn|data-stage-expand-btn|data-stage-close-btn|data-stage-expanded|is-expanded|暂无新打开的视图/);
  assert.match(docHtml, /data-stage-document-tab="true"/);
  assert.match(docHtml, /data-stage-feedback-bar="true"/);
  assert.match(docHtml, /交付方案\.md/);

  const vidHtml = api.renderInspector({ data: proj, activeTab: vidTab.id, dynamicTabs: [vidTab] });
  assert.match(vidHtml, /data-stage-media-tab="video"/);
  assert.match(vidHtml, /<video[^>]*controls/);
  assert.match(vidHtml, /录屏\.mp4/);

  const galHtml = api.renderInspector({ data: proj, activeTab: galTab.id, dynamicTabs: [galTab] });
  assert.doesNotMatch(galHtml, /data-stage-expanded|is-expanded/);
  assert.match(galHtml, /data-stage-media-tab="gallery"/);
  assert.match(galHtml, /data-stage-gallery-zoom="true"/);
  assert.match(galHtml, /data-stage-gallery-thumbs="true"/);
  assert.match(galHtml, /data-stage-gallery-thumb="img-1"/);
  assert.match(galHtml, /data-stage-gallery-thumb="img-2"/);

  const browserHtml = api.renderInspector({ data: proj, activeTab: "browser" });
  assert.match(browserHtml, /data-stage-fixed-row="true"/);
  for (const id of ["scene", "files", "browser", "desktop", "config"]) {
    assert.match(browserHtml, new RegExp(`data-inspector-tab="${id}"`));
  }
  assert.doesNotMatch(browserHtml, /data-stage-dynamic-row="true"|orca-stage-dyn-row|暂无新打开的视图|orca-stage-controls|data-stage-expand-btn|data-stage-close-btn/);
  assert.match(browserHtml, /data-stage-browser-tab="true"/);
  assert.match(browserHtml, /data-stage-browser-empty="true"/);
  assert.doesNotMatch(browserHtml, /data-stage-desktop-tab="true"/);

  const desktopHtml = api.renderInspector({ data: proj, activeTab: "desktop" });
  assert.match(desktopHtml, /data-stage-desktop-tab="true"/);
  assert.doesNotMatch(desktopHtml, /data-stage-browser-tab="true"/);

  // Chat attachment gallery switches video action label to 右侧播放 when connected to stage
  const chatGalleryHtml = api.renderGalleryWithStage([vidRef, img1]);
  assert.match(chatGalleryHtml, /右侧播放/);
});

test("4. 记忆与成长合一中心 4 分段无手工填表，设置 › 记忆与数据聚焦引擎与归口入口", () => {
  const proj = makeProjectionWithMissions();
  const globalHtml = api.renderGrowthHub({ isDemo: false, data: proj, initialTab: "global", autoRuleId: "mem-auto" });
  assert.match(globalHtml, /data-memory-hub="true"/);
  assert.match(globalHtml, /记忆与成长/);
  assert.match(globalHtml, /自动沉淀与去重已开启/);
  for (const tab of ["global", "departments", "shared", "review"]) {
    assert.match(globalHtml, new RegExp(`data-memory-hub-tab="${tab}"`));
  }
  assert.match(globalHtml, /回复简洁大白话/);
  assert.match(globalHtml, /我定过的/);
  assert.match(globalHtml, /自动沉淀/);
  assert.doesNotMatch(globalHtml, /data-propose-section|固定主题代号|GrowthProposeCard/);

  // Backend auto-distilled global rule (scope.kind === "verified") is recognized as 自动沉淀 even when absent from evolutionEffects
  const noEffectsHtml = api.renderGrowthHub({ isDemo: false, data: proj, initialTab: "global" });
  assert.match(noEffectsHtml, /data-host-rule-id="mem-verified-auto"[^>]*data-rule-source="auto"/);
  assert.match(noEffectsHtml, /后端静默沉淀经验[\s\S]*?自动沉淀/);
  assert.match(noEffectsHtml, /data-host-rule-id="mem-manual"[^>]*data-rule-source="manual"/);
  const rules = proj.ruleBook?.rules ?? [];
  assert.deepEqual(api.filterGlobalRules(rules, new Set(), "auto", "").map(r => r.id), ["mem-verified-auto"]);
  assert.deepEqual(api.filterGlobalRules(rules, new Set(), "manual", "").map(r => r.id), ["mem-manual", "mem-auto"]);

  const deptHtml = api.renderGrowthHub({ isDemo: false, data: proj, initialTab: "departments" });
  assert.match(deptHtml, /data-dept-memory-panel="true"/);

  const sharedHtml = api.renderGrowthHub({ isDemo: false, data: proj, initialTab: "shared" });
  assert.match(sharedHtml, /data-memory-shared-section="true"/);
  assert.match(sharedHtml, /脱敏共享经验/);

  const reviewHtml = api.renderGrowthHub({ isDemo: false, data: proj, initialTab: "review" });
  assert.match(reviewHtml, /data-memory-review-section="true"/);
  assert.match(reviewHtml, /data-growth-diagnoses="true"/);
  assert.doesNotMatch(reviewHtml, /data-propose-section/);

  const settingsHtml = api.renderSettingsMemory(proj.snapshot.departments);
  assert.match(settingsHtml, /data-memory-hub-banner="true"/);
  assert.match(settingsHtml, /前往记忆与成长 →/);
  assert.match(settingsHtml, /data-host-memory-layers="true"/);
  assert.match(settingsHtml, /data-settings-archived-depts="true"/);
  assert.doesNotMatch(settingsHtml, /data-hidden-archived-restore="true"/);
  assert.doesNotMatch(settingsHtml, /data-host-memory-search="true"|data-dept-memory-panel="true"/);
});

test("5. Wave 1 工程守卫：单文件 <= 580 行、彻底清除死文件与死引用、零违禁布局动画", () => {
  for (const dead of [
    "src/components/OrcaSplitDiffPane.tsx",
    "src/components/GrowthProposeCard.tsx",
    "src/components/GrowthRulesColumn.tsx",
  ]) {
    assert.equal(existsSync(join(consoleRoot, dead)), false, `dead component must be removed: ${dead}`);
  }

  const wave1Files = [
    "src/App.tsx",
    "src/api/stage-tabs.ts",
    "src/api/workbench-tab-state.ts",
    "src/api/workbench-tabs.ts",
    "src/api/verification-badge.ts",
    "src/api/service-address.ts",
    "src/api/learning-scopes.ts",
    "src/state/useOrcaWorkbenchLayout.ts",
    "src/components/OrcaTopBar.tsx",
    "src/components/OrcaSidebar.tsx",
    "src/components/OrcaInspector.tsx",
    "src/components/OrcaStageBar.tsx",
    "src/components/StageSceneTab.tsx",
    "src/components/StageDocumentTab.tsx",
    "src/components/StageMediaTab.tsx",
    "src/components/StageBrowserTab.tsx",
    "src/components/StageDesktopTab.tsx",
    "src/components/StageFilesList.tsx",
    "src/components/ChatMediaContext.tsx",
    "src/components/ChatAttachmentGallery.tsx",
    "src/components/GrowthView.tsx",
    "src/components/GrowthEvolutionColumn.tsx",
    "src/components/MemoryGlobalSection.tsx",
    "src/components/MemorySharedSection.tsx",
    "src/components/SettingsMemoryPanel.tsx",
    "src/components/SettingsWorkbench.tsx",
    "src/styles/orca-stage.css",
    "src/styles/orca-inspector.css",
    "src/styles/orca-shell.css",
    "src/styles/learning.css",
  ];

  for (const rel of wave1Files) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    const lines = (src.endsWith("\n") ? src.slice(0, -1) : src).split("\n").length;
    assert.ok(lines <= 580, `${rel} exceeds 580 lines (${lines})`);
    assert.doesNotMatch(src, /OrcaSplitDiffPane|GrowthProposeCard|GrowthRulesColumn/, `${rel} has stale dead reference`);
    assert.doesNotMatch(src, /<select\b|dangerouslySetInnerHTML/, `${rel} violates security / native-select rule`);
    if (rel.endsWith(".css")) {
      assert.deepEqual(scanCssMotionViolations(src, rel), [], `${rel} has forbidden CSS layout-reflow motion`);
    }
  }

  const shellCss = readFileSync(join(consoleRoot, "src/styles/orca-shell.css"), "utf8");
  const toolbarCss = readFileSync(join(consoleRoot, "src/styles/composer-toolbar.css"), "utf8");
  assert.match(toolbarCss, /@container \(max-width: 620px\)/);
  assert.match(toolbarCss, /@container \(max-width: 420px\)/);
  assert.doesNotMatch(shellCss, /\.icon-action svg\s*\{\s*display:\s*none;/);
  assert.doesNotMatch(toolbarCss, /svg\s*\{\s*display:\s*none;/);
  const stageBarSrc = readFileSync(join(consoleRoot, "src/components/OrcaStageBar.tsx"), "utf8");
  assert.match(stageBarSrc, /closest<HTMLElement>\("\.orca-stage-dyn-tab"\)/);
  assert.match(stageBarSrc, /scrollIntoView\(\{\s*inline:\s*"nearest",\s*block:\s*"nearest"\s*\}\)/);
  assert.doesNotMatch(stageBarSrc, /behavior:\s*"smooth"/);
  assert.doesNotMatch(stageBarSrc, /orca-stage-controls|data-stage-expand-btn|data-stage-close-btn|暂无新打开的视图/);

  const stageCss = readFileSync(join(consoleRoot, "src/styles/orca-stage.css"), "utf8");
  assert.match(stageCss, /\.orca-stage-fixed-row\b/);
  assert.match(stageCss, /\.orca-stage-dyn-row\b/);
  assert.doesNotMatch(stageCss, /\.orca-insp-tab\.is-active::after|\.orca-stage-controls|\.orca-stage-ctrl-btn/);
  const inspCss = readFileSync(join(consoleRoot, "src/styles/orca-inspector.css"), "utf8");
  assert.doesNotMatch(inspCss, /\.orca-insp-tab\.is-active::after/);

  for (const rel of [
    "src/components/OrcaStageBar.tsx",
    "src/components/OrcaInspector.tsx",
    "src/state/useOrcaWorkbenchLayout.ts",
    "src/api/stage-tabs.ts",
    "src/App.tsx",
  ]) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    assert.doesNotMatch(
      src,
      /\bstageExpanded\b|\btoggleStageExpanded\b|\bresolveExpandedStageWidth\b|data-stage-expanded|data-stage-expand-btn|data-stage-close-btn/,
      `${rel} must not contain removed stageExpanded or stage control dead code`,
    );
  }
  const inspectorSrc = readFileSync(join(consoleRoot, "src/components/OrcaInspector.tsx"), "utf8");
  assert.match(inspectorSrc, /data-stage-resizer="true"/);
  assert.match(inspectorSrc, /onCloseInspector=\{onCloseInspector\}/);
});

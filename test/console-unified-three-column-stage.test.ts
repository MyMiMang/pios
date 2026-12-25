import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { ImportedFileRef, MissionId, StageCard, TaskId, WorktreeSummary } from "@pios/contracts";
import { createDemoStageCards } from "../apps/console/src/api/demo-stage-cards.ts";
import { makeGalleryStageTab, makeVideoStageTab, type DynamicStageTab } from "../apps/console/src/api/stage-tabs.ts";

interface CssMotionGuardModule {
  readonly scanCssMotionViolations: (
    cssText: string,
    file?: string,
  ) => readonly { readonly line: number; readonly property: string }[];
}

const guardModuleUrl = new URL("../scripts/css-motion-guard.mjs", import.meta.url).href;
const { scanCssMotionViolations } = (await import(guardModuleUrl)) as CssMotionGuardModule;

interface UnifiedStageHarness {
  readonly renderAllPanels: (args: {
    readonly cards: readonly StageCard[];
    readonly videoTab: DynamicStageTab;
    readonly galleryTab: DynamicStageTab;
    readonly worktrees: readonly WorktreeSummary[];
  }) => Readonly<Record<string, string>>;
  readonly renderEmptyPanels: () => Readonly<Record<string, string>>;
  readonly renderStageBar: (dynamicTabs: readonly DynamicStageTab[]) => string;
  readonly renderSidebarFilesActive: (filesActive: boolean) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-unified-three-column-stage-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { buildOrganizationCockpitSummary } from "/src/api/cockpit-format.ts";
import { collectOwnerPendingSummary } from "/src/api/pending-inbox-format.ts";
import { aggregateRoleSupervision, buildRoleNameMap, extractClosedApprovals } from "/src/api/supervision-format.ts";
import { MAIN_CHAT_TAB } from "/src/api/workbench-tabs.ts";
import { OrcaInspectorConfigTab } from "/src/components/OrcaInspectorConfigTab.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";
import { OrcaStageBar } from "/src/components/OrcaStageBar.tsx";
import { OwnerPendingPanel } from "/src/components/OwnerPendingPanel.tsx";
import { StageBrowserTab } from "/src/components/StageBrowserTab.tsx";
import { StageCustomCardTab } from "/src/components/StageCustomCardTab.tsx";
import { StageDesktopTab } from "/src/components/StageDesktopTab.tsx";
import { StageDocumentTab } from "/src/components/StageDocumentTab.tsx";
import { StageFilesList } from "/src/components/StageFilesList.tsx";
import { StageMediaTab } from "/src/components/StageMediaTab.tsx";
import { StageSceneTab } from "/src/components/StageSceneTab.tsx";

const noop = () => {};
const noopAsyncFalse = async () => false;
const noopAsyncTrue = async () => true;
const noopAsyncNull = async () => null;

const dummyPiSession = {
  approvalBusyId: null,
  chatApprovals: [],
  segments: [],
  activeSegmentId: null,
  segmentBusy: false,
  respondChatApproval: noopAsyncTrue,
  listSegments: async () => [],
  createSegment: noopAsyncNull,
  selectSegment: noopAsyncTrue,
  renameSegment: noopAsyncTrue,
  deleteSegment: noopAsyncTrue,
  diffArtifact: noopAsyncNull,
};

const dummyDesktop = {
  status: { state: "ready", operation: null, detail: "容器环境已就绪", updatedAt: 0 },
  uncertain: false,
  pending: false,
  screen: 0,
  run: noopAsyncNull,
};

const dummyDocActions = {
  showDiff: false,
  busyKey: null,
  onSelectArtifact: noop,
  onToggleDiff: noop,
  onOpenRevise: noop,
  onExport: noop,
  onReadArtifact: noopAsyncNull,
  onDiffArtifact: noopAsyncNull,
  onReadImport: noopAsyncNull,
  onRemoveImport: noopAsyncTrue,
  onSendFeedback: noopAsyncTrue,
};

export const renderAllPanels = ({ cards, videoTab, galleryTab, worktrees }) => {
  const data = createDefaultDemoProjection();
  const roleNames = buildRoleNameMap(data.snapshot);
  const supervision = aggregateRoleSupervision(data.missionTrees, roleNames, data.completedMissionTrees);
  const cockpitSummary = buildOrganizationCockpitSummary({ snapshot: data.snapshot, supervision, fullAccessEnabled: false });
  const pendingSummary = collectOwnerPendingSummary({
    snapshot: data.snapshot, approvals: data.approvals, chatApprovals: [],
    scenes: data.scenes, ownerEscalatedIncidents: supervision.ownerEscalatedIncidents,
    unresolvedEffects: data.unresolvedEffects,
  });
  const closedApprovals = extractClosedApprovals(data.missionTrees, data.completedMissionTrees, roleNames);
  const frontModel = data.snapshot.executive.profile.modelRoute;
  const firstArt = data.artifacts[0]?.id ?? null;
  const firstImp = data.importedFiles[0]?.id ?? null;

  return {
    scene: renderToStaticMarkup(createElement(StageSceneTab, {
      isDemo: true, data, channels: [], piSession: dummyPiSession,
      cockpitSummary, pendingSummary, supervision, closedApprovals,
      activeRoleEntry: null, activeRoleSummary: null, activeRoleMissionSummary: null,
      shouldShowRoleSupervision: false, escalationBusyId: null,
      onSelectRole: noop, onOpenBrowserTakeover: noop, onRespondApproval: noop,
      onConfirmEffects: noop, onPauseMission: noop, onResumeMission: noop,
    })),
    files: renderToStaticMarkup(createElement(StageFilesList, {
      stageCards: cards,
      artifacts: data.artifacts,
      importedFiles: data.importedFiles,
      onOpenCustomCard: noop,
      onRemoveStageCard: noopAsyncTrue,
      onOpenArtifactSplit: noop,
      onOpenImportSplit: noop,
      onImportLocalFile: noopAsyncNull,
      worktrees: {
        worktrees,
        worktreeBusyId: null,
        refreshWorktrees: async () => worktrees,
        loadWorktreeDiff: noopAsyncNull,
        mergeWorktree: noopAsyncNull,
        rollbackWorktree: noopAsyncNull,
      },
    })),
    browser: renderToStaticMarkup(createElement(StageBrowserTab, {
      isDemo: true, browserRole: null, browserScene: null,
      awaitingTakeoverItems: [], browserBusyRunId: null, browserReleaseNotice: null,
      onSelectBrowserRole: noop, onHostTakeover: noop, onHostRelease: noop,
    })),
    desktop: renderToStaticMarkup(createElement(StageDesktopTab, {
      desktop: dummyDesktop, onOpenDesktopSettings: noop,
    })),
    config: renderToStaticMarkup(createElement(OrcaInspectorConfigTab, {
      workbenchTab: MAIN_CHAT_TAB, activeRoleEntry: null, activeDeptCount: 1,
      channels: [], frontModel, brainModel: frontModel, chatRoutesReady: true, chatRoutesBusy: false,
      workspaceDir: null, departmentWorkspaces: {}, deptWorkspaceBusyId: null,
      onSelectExecutiveModel: noop, onSelectBrainModel: noop, onSelectRoleModel: noop,
      onOpenCreateDept: noop, onOpenHire: noop, onOpenEditRole: noop,
      onOpenRetireRole: noop, onOpenArchiveDept: noop,
    })),
    pending: renderToStaticMarkup(createElement(OwnerPendingPanel, {
      focusSeq: 1, summary: pendingSummary, snapshot: data.snapshot,
      channels: [], chatApprovalBusyId: null,
      onBackToScene: noop, onCloseInspector: noop, onOpenTakeover: noop,
      onRespondChatApproval: noopAsyncTrue, onRespondApproval: noop, onConfirmEffects: noop,
      onOwnerRetryTask: noopAsyncFalse, onOwnerResolveIncident: noopAsyncFalse,
    })),
    artifact: renderToStaticMarkup(createElement(StageDocumentTab, {
      isDemo: true, data, mode: "artifact", artifactId: firstArt, importId: null,
      actions: dummyDocActions, onClose: noop,
    })),
    import: renderToStaticMarkup(createElement(StageDocumentTab, {
      isDemo: true, data, mode: "import", artifactId: null, importId: firstImp,
      actions: dummyDocActions, onClose: noop,
    })),
    video: renderToStaticMarkup(createElement(StageMediaTab, { tab: videoTab })),
    gallery: renderToStaticMarkup(createElement(StageMediaTab, { tab: galleryTab })),
    custom: renderToStaticMarkup(createElement(StageCustomCardTab, {
      card: cards[0] ?? null, isDemo: true, resolvedTheme: "dark",
      onSendFeedback: noopAsyncTrue, onRequestSandbox: noopAsyncNull, onRemoveCard: noopAsyncTrue,
    })),
  };
};

export const renderEmptyPanels = () => {
  const data = createDefaultDemoProjection();
  const emptyPending = {
    totalPending: 0,
    ownerEscalatedIncidents: [],
    awaitingTakeoverItems: [],
    pendingChatApprovals: [],
    pendingApprovals: [],
    unresolvedEffects: [],
  };
  return {
    files: renderToStaticMarkup(createElement(StageFilesList, {
      stageCards: [], artifacts: [], importedFiles: [],
      onOpenArtifactSplit: noop, onOpenImportSplit: noop, onImportLocalFile: noopAsyncNull,
    })),
    browser: renderToStaticMarkup(createElement(StageBrowserTab, {
      isDemo: false, browserRole: null, browserScene: null,
      awaitingTakeoverItems: [], browserBusyRunId: null, browserReleaseNotice: null,
      onSelectBrowserRole: noop, onHostTakeover: noop, onHostRelease: noop,
    })),
    pending: renderToStaticMarkup(createElement(OwnerPendingPanel, {
      focusSeq: 0, summary: emptyPending, snapshot: data.snapshot,
      channels: [], chatApprovalBusyId: null,
      onBackToScene: noop, onCloseInspector: noop, onOpenTakeover: noop,
      onRespondChatApproval: noopAsyncTrue, onRespondApproval: noop, onConfirmEffects: noop,
      onOwnerRetryTask: noopAsyncFalse, onOwnerResolveIncident: noopAsyncFalse,
    })),
    doc: renderToStaticMarkup(createElement(StageDocumentTab, {
      isDemo: true, data: { ...data, artifacts: [], importedFiles: [] }, mode: "artifact",
      artifactId: null, importId: null, actions: dummyDocActions, onClose: noop,
    })),
    custom: renderToStaticMarkup(createElement(StageCustomCardTab, {
      card: null, isDemo: true, resolvedTheme: "light", onSendFeedback: noopAsyncTrue,
    })),
  };
};

export const renderStageBar = (dynamicTabs) =>
  renderToStaticMarkup(createElement(OrcaStageBar, {
    activeTab: "files", dynamicTabs, totalPending: 0, awaitingTakeoverCount: 0,
    hasLiveBrowser: false, desktopDot: "ok", onChangeTab: noop, onCloseStageTab: noop,
  }));

export const renderSidebarFilesActive = (filesActive) =>
  renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true, data: createDefaultDemoProjection(), cliStatus: null, channels: [],
    piSession: dummyPiSession, workProgress: [], dismissedWorkKeys: new Set(),
    activeTabId: MAIN_CHAT_TAB.id, pendingActive: false, filesActive,
    resolvedTheme: "dark", pendingCount: 0, routinesCount: 0, pendingLearnCount: 0,
    onSelectMain: noop, onSelectBrain: noop, onSelectRole: noop, onOpenPending: noop,
    onOpenAutomation: noop, onOpenGrowth: noop, onOpenFiles: noop, onOpenCreateDept: noop,
    onCancelAsyncTask: async () => {}, onToggleTheme: noop, onOpenSettings: noop, onRefreshQuota: noop,
  }));
`;

let server: ViteDevServer;
let harness: UnifiedStageHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-unified-three-column-stage-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as UnifiedStageHarness;
});

after(async () => {
  await server?.close();
});

test("AC1: all 11 right-stage tabs render inside unified StagePanel shell with consistent header and body", () => {
  const cards = createDemoStageCards();
  const videoRef: ImportedFileRef = {
    id: "imp-v1", name: "demo.mp4", mediaType: "video/mp4", sizeBytes: 102400, sha256: "a".repeat(64),
  };
  const imgRef: ImportedFileRef = {
    id: "imp-i1", name: "shot.png", mediaType: "image/png", sizeBytes: 20480, sha256: "b".repeat(64),
  };
  const worktrees: WorktreeSummary[] = [{
    taskId: "t-wt-1" as TaskId,
    missionId: "m-wt-1" as MissionId,
    missionTitle: "统一三栏框架",
    taskTitle: "统一右栏文件面板",
    departmentName: "研发维护组",
    branch: "pios/demo-wt",
    baseCommit: "abc1234",
    repoRoot: "/tmp/demo-repo",
    merged: false,
    mergeCommit: null,
    rollbackRef: null,
    hasWorktree: true,
  }];

  const rendered = harness.renderAllPanels({
    cards,
    videoTab: makeVideoStageTab(videoRef, "blob:video"),
    galleryTab: makeGalleryStageTab({ kind: "image", activeRef: imgRef, items: [{ ref: imgRef, url: "blob:img" }] }),
    worktrees,
  });

  for (const [panelId, html] of Object.entries(rendered)) {
    assert.match(html, new RegExp(`data-stage-panel="${panelId}"`), `${panelId} must set data-stage-panel`);
    assert.match(html, /role="tabpanel"/, `${panelId} must expose tabpanel role`);
    assert.match(html, /class="stage-panel-head"/, `${panelId} must render unified .stage-panel-head`);
    assert.match(html, /class="stage-panel-body scroller/, `${panelId} must render unified .stage-panel-body`);
  }

  // Empty states across panels must share unified .stage-empty primitive
  const empties = harness.renderEmptyPanels();
  for (const [key, html] of Object.entries(empties)) {
    assert.match(html, /class="stage-empty"/, `${key} empty state must use StageEmptyState (.stage-empty)`);
    assert.ok(!html.includes("orca-stage-empty"), `${key} must not fall back to legacy .orca-stage-empty`);
    assert.ok(!html.includes("owner-pending-empty\""), `${key} must not fall back to legacy .owner-pending-empty`);
  }
});

test("AC1: standalone right-stage files panel has segmented filter, search, import, flat rows, and routes from App/Sidebar", () => {
  const cards = createDemoStageCards();
  const videoRef: ImportedFileRef = {
    id: "imp-v1", name: "demo.mp4", mediaType: "video/mp4", sizeBytes: 1024, sha256: "a".repeat(64),
  };
  const imgRef: ImportedFileRef = {
    id: "imp-i1", name: "shot.png", mediaType: "image/png", sizeBytes: 1024, sha256: "b".repeat(64),
  };
  const filesHtml = harness.renderAllPanels({
    cards,
    videoTab: makeVideoStageTab(videoRef),
    galleryTab: makeGalleryStageTab({ kind: "image", activeRef: imgRef, items: [{ ref: imgRef }] }),
    worktrees: [],
  }).files!;

  assert.match(filesHtml, /data-stage-files-filter="true"/);
  assert.match(filesHtml, /data-stage-files-seg="all"/);
  assert.match(filesHtml, /data-stage-files-seg="artifacts"/);
  assert.match(filesHtml, /data-stage-files-seg="imports"/);
  assert.match(filesHtml, /data-stage-files-seg="views"/);
  assert.match(filesHtml, /data-stage-files-search="true"/);
  assert.match(filesHtml, /data-stage-files-drop="true"/);
  assert.match(filesHtml, /data-stage-files-import="true"/);
  assert.match(filesHtml, /class="stage-file-row/);
  assert.ok(!filesHtml.includes("orca-insp-card"), "files panel must not use nested .orca-insp-card");
  assert.ok(!filesHtml.includes("orca-insp-file"), "files panel must not use legacy .orca-insp-file");
  assert.ok(!filesHtml.includes("全部文件 →"), "files panel must not jump to center view");

  const sideOn = harness.renderSidebarFilesActive(true);
  const sideOff = harness.renderSidebarFilesActive(false);
  assert.match(sideOn, /class="orca-side-row is-active"[^>]*aria-pressed="true"[^>]*data-side-entry="files"/);
  assert.match(sideOff, /class="orca-side-row"[^>]*aria-pressed="false"[^>]*data-side-entry="files"/);

  const appSrc = readFileSync(join(consoleRoot, "src/App.tsx"), "utf8");
  assert.match(appSrc, /const openFilesTab = \(\) => \{\s*ws\.openInspectorTab\("files"\);/);
  assert.match(appSrc, /filesActive=\{ws\.inspectorOpen && ws\.inspectorTab === "files"\}/);
  const topBarSrc = readFileSync(join(consoleRoot, "src/components/OrcaTopBar.tsx"), "utf8");
  assert.match(topBarSrc, /<span>文件面板<\/span>/);
  const inspSrc = readFileSync(join(consoleRoot, "src/components/OrcaInspector.tsx"), "utf8");
  assert.match(inspSrc, /className="orca-insp-viewport"/);
  assert.match(inspSrc, /className="orca-stage-resizer-grip"/);
});

test("AC2 & AC3: tokens, dual themes, zero-reflow CSS motion, line caps, and zero offline/security regressions", () => {
  const tokensCss = readFileSync(join(consoleRoot, "src/styles/tokens.css"), "utf8");
  for (const tok of [
    "--space-1:", "--space-6:", "--text-meta:", "--text-body:", "--text-title:", "--text-page:",
    "--r-xs:", "--r-sm:", "--r-md:", "--r-lg:", "--r-pill:",
    "--topbar-h:", "--sidebar-w:", "--stage-fixed-row-h:", "--stage-dyn-row-h:",
    "--stage-pad-x:", "--stage-pad-y:", "--focus-ring:",
    "--ease-apple:", "--ease-snappy:", "--ease-spring:",
    "--dur-instant:", "--dur-fast:", "--dur-base:", "--dur-panel:",
    ':root[data-theme="dark"]', ':root[data-theme="light"]',
  ]) {
    assert.ok(tokensCss.includes(tok), `tokens.css must define ${tok}`);
  }

  const cssFiles = [
    "src/styles/tokens.css",
    "src/styles/stage-panel.css",
    "src/styles/orca-stage.css",
    "src/styles/orca-inspector.css",
    "src/styles/orca-shell.css",
    "src/styles/orca-stage-cards.css",
    "src/styles/orca-pending.css",
    "src/styles/motion-and-trace.css",
  ];
  for (const rel of cssFiles) {
    const css = readFileSync(join(consoleRoot, rel), "utf8");
    const lines = css.split("\n").length;
    assert.ok(lines <= 580, `${rel} exceeds 580 lines (${lines})`);
    assert.deepEqual(scanCssMotionViolations(css, rel), [], `${rel} has forbidden layout-reflow motion`);
    assert.ok(!/https?:\/\//i.test(css), `${rel} must not contain external URLs`);
    assert.ok(!/[ \t]+$/m.test(css), `${rel} must not have trailing whitespace`);
  }

  const tsxFiles = [
    "src/App.tsx",
    "src/components/StagePanel.tsx",
    "src/components/StageFilesList.tsx",
    "src/components/StageFilesRows.tsx",
    "src/components/StageSceneTab.tsx",
    "src/components/StageBrowserTab.tsx",
    "src/components/StageDesktopTab.tsx",
    "src/components/OrcaInspectorConfigTab.tsx",
    "src/components/OwnerPendingPanel.tsx",
    "src/components/StageDocumentTab.tsx",
    "src/components/StageMediaTab.tsx",
    "src/components/StageCustomCardTab.tsx",
    "src/components/OrcaInspector.tsx",
    "src/components/OrcaSidebar.tsx",
    "src/components/OrcaTopBar.tsx",
    "src/components/OrcaStageBar.tsx",
  ];
  for (const rel of tsxFiles) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    const lines = src.split("\n").length;
    assert.ok(lines <= 580, `${rel} exceeds 580 lines (${lines})`);
    assert.ok(!src.includes("<select"), `${rel} must not use native <select>`);
    assert.ok(!src.includes("dangerouslySetInnerHTML"), `${rel} must not use dangerouslySetInnerHTML`);
    assert.ok(!/(?::\s*any\b|\bas\s+any\b)/.test(src), `${rel} must not use explicit any`);
    assert.ok(!/[ \t]+$/m.test(src), `${rel} must not have trailing whitespace`);
  }

  const stagePanelCss = readFileSync(join(consoleRoot, "src/styles/stage-panel.css"), "utf8");
  assert.match(stagePanelCss, /@keyframes stage-panel-enter/);
  assert.match(stagePanelCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.ok(!readFileSync(join(consoleRoot, "src/components/StagePanel.tsx"), "utf8").includes("fetch("));
});

test("AC5: two-row stage tab bar remains intact without regressions", () => {
  const noDynHtml = harness.renderStageBar([]);
  assert.match(noDynHtml, /data-stage-fixed-row="true"/);
  assert.ok(!noDynHtml.includes('data-stage-dynamic-row="true"'));
  assert.ok(!noDynHtml.includes("暂无新打开的视图"));
  for (const id of ["scene", "files", "browser", "desktop", "config"]) {
    assert.match(noDynHtml, new RegExp(`data-inspector-tab="${id}"`));
  }

  const videoRef: ImportedFileRef = {
    id: "imp-v2", name: "clip.mp4", mediaType: "video/mp4", sizeBytes: 512, sha256: "c".repeat(64),
  };
  const withDynHtml = harness.renderStageBar([makeVideoStageTab(videoRef)]);
  assert.match(withDynHtml, /data-stage-fixed-row="true"/);
  assert.match(withDynHtml, /data-stage-dynamic-row="true"/);
  assert.ok(!withDynHtml.includes("data-stage-expand-btn"));
  assert.ok(!withDynHtml.includes("data-stage-close-btn"));

  const barSrc = readFileSync(join(consoleRoot, "src/components/OrcaStageBar.tsx"), "utf8");
  assert.match(barSrc, /closest<HTMLElement>\("\.orca-stage-dyn-tab"\)/);
  assert.match(barSrc, /scrollIntoView\(\{ inline: "nearest", block: "nearest" \}\)/);
  assert.ok(!barSrc.includes('behavior: "smooth"'));
});

import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { DepartmentId, RoleId } from "@pios/contracts";
import {
  buildGlobalContextMenuItems, buildMessageContextMenuItems, buildQuotedDraft,
  clampContextMenuPosition, clearSelectionBeforeRightClick, composeQuotedPrompt, copyPlainText,
  findAnchorHref, formatMessageClock, formatMessageFullTime, getSelectionBeforeRightClick,
  rememberSelectionBeforeRightClick, shouldAllowNativeContextMenu,
} from "../apps/console/src/api/context-menu.ts";
import {
  closeOtherWorkbenchTabs, closeTabsForRoles, closeTabsToRight, createInitialTabState,
  MAIN_CHAT_TAB, openOrFocusTab, type WorkbenchTab,
} from "../apps/console/src/api/workbench-tabs.ts";

interface ContextMenuHarness {
  readonly firstDeptId: DepartmentId;
  readonly firstDeptName: string;
  readonly firstDeptCharter: string;
  readonly firstHeadId: RoleId;
  readonly firstSpecialistId: RoleId;
  readonly runDemoUpdateDepartment: () => Promise<{
    readonly updatedName: string;
    readonly updatedCharter: string;
    readonly nextRev: number;
    readonly staleConflict: boolean;
    readonly archivedConflict: boolean;
    readonly blankBadRequest: boolean;
    readonly syncedTabTitle: string;
  }>;
  readonly renderSidebarWithArchived: () => string;
  readonly renderContextMenu: () => string;
  readonly renderOrgDialog: (kind: "editDept" | "archiveDept") => string;
  readonly renderTopicDialog: (kind: "renameTopic" | "deleteTopic") => string;
  readonly renderInspectorConfigForSpecialist: () => string;
  readonly renderMemoryPanel: (withArchivedDept: boolean) => string;
  readonly renderChatAndAgentBubbles: () => {
    readonly chatHtml: string;
    readonly agentHtml: string;
    readonly archivedAgentHtml: string;
    readonly quoteBannerHtml: string;
    readonly emptyBannerHtml: string;
  };
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-context-menu-and-org-crud-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { createDemoToolsAdmin } from "/src/api/demo-tools-admin.ts";
import { createInitialTabState, openOrFocusTab, syncRoleTabTitles } from "/src/api/workbench-tabs.ts";
import { ActionDialogs } from "/src/components/ActionDialogs.tsx";
import { ChatQuoteBanner } from "/src/components/ChatMessageQuote.tsx";
import { ChatView } from "/src/components/ChatView.tsx";
import { DepartmentAgentChat } from "/src/components/DepartmentAgentChat.tsx";
import { DepartmentManageDialogs } from "/src/components/DepartmentManageDialogs.tsx";
import { DesktopContextMenu } from "/src/components/DesktopContextMenu.tsx";
import { OrcaInspectorConfigTab } from "/src/components/OrcaInspectorConfigTab.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";
import { SettingsMemoryPanel } from "/src/components/SettingsMemoryPanel.tsx";

const noop = () => {};
const noopAsync = async () => false;
const demoProj = createDefaultDemoProjection();
const firstDept = demoProj.snapshot.departments[0];
export const firstDeptId = firstDept.id;
export const firstDeptName = firstDept.name;
export const firstDeptCharter = firstDept.charter;
export const firstHeadId = firstDept.head.id;
export const firstSpecialistId = firstDept.specialists[0].id;

const piSession = {
  segments: [
    { id: "seg-1", title: "日常工作", active: true, messageCount: 2, updatedAt: Date.now(), lastPreview: "好的" },
    { id: "seg-2", title: "发布统筹", active: false, messageCount: 1, updatedAt: Date.now(), lastPreview: "收到" },
  ],
  segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [], approvalBusyId: null,
  refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync,
  renameSegment: noopAsync, removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync,
  abortActiveRun: noopAsync, refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};

const toolsAdminStub = {
  busyKey: null, liveCapabilities: null, hostDriverStatus: null, policySavingKey: null,
  browserBusyRunId: null, browserReleaseNotice: null, toggleToolPolicySwitch: async () => {},
  takeoverHostBrowser: async () => {}, releaseHostBrowser: async () => {}, getBrowserFrame: async () => null,
  refreshCapabilities: async () => null, refreshHostDriverStatus: async () => null, handleDriverChanged: async () => {},
  installHostDriver: noopAsync, cancelHostDriver: noopAsync, uninstallHostDriver: noopAsync,
  readArtifactPreview: async () => null, importLocalFile: async () => null, readImportPreview: async () => null,
  removeImportFile: noopAsync, getSkillDetail: async () => null, publishSkill: async () => null,
  importSkill: async () => null, refreshSkillCatalog: async () => null, testMcpConnection: async () => null,
  saveMcpExtension: noopAsync, removeMcpExtension: noopAsync, createDepartment: noopAsync,
  provisionDepartment: async () => ({
    ok: true, department: null, createdMemberCount: 0, failedMemberIndex: null, failedMemberTitle: null, errorMessage: null,
  }),
  updateDepartment: noopAsync, hireRole: noopAsync, updateRole: noopAsync, retireRole: noopAsync, archiveDepartment: noopAsync,
};

export const runDemoUpdateDepartment = async () => {
  let state = createDefaultDemoProjection();
  const sim = createDemoToolsAdmin({
    get: () => state,
    set: next => { state = next; },
    nextId: p => p + "-1",
    nowHHMM: () => "10:00",
  });
  const target = state.snapshot.departments[0];
  const prevRev = target.rev;
  const res = await sim.methods.updateDepartment(target.id, prevRev, "核心研发与交付组", "负责核心功能开发、测试与稳定上线");
  let staleConflict = false;
  try {
    await sim.methods.updateDepartment(target.id, prevRev, "旧版本冲突", "不应成功");
  } catch (err) {
    staleConflict = err && err.code === "conflict";
  }
  let blankBadRequest = false;
  try {
    await sim.methods.updateDepartment(target.id, res.department.rev, "   ", "有效说明");
  } catch (err) {
    blankBadRequest = err && err.code === "bad_request";
  }
  const tabState = openOrFocusTab(createInitialTabState(), {
    id: "role:" + target.head.id,
    kind: "role",
    roleId: target.head.id,
    title: target.name + " · " + target.head.profile.title,
  });
  const synced = syncRoleTabTitles(tabState, res.projection.snapshot.departments);
  const syncedTab = synced.tabs.find(t => t.id === "role:" + target.head.id);

  await sim.methods.archiveDepartment(target.id, res.department.rev);
  const archivedDept = state.snapshot.departments.find(d => d.id === target.id);
  let archivedConflict = false;
  try {
    await sim.methods.updateDepartment(target.id, archivedDept.rev, "已归档不可改", "不应成功");
  } catch (err) {
    archivedConflict = err && err.code === "conflict";
  }
  return {
    updatedName: res.department.name,
    updatedCharter: res.department.charter,
    nextRev: res.department.rev,
    staleConflict,
    archivedConflict,
    blankBadRequest,
    syncedTabTitle: syncedTab ? syncedTab.title : "",
  };
};

const sampleArchivedDept = {
  ...firstDept, id: "dept-archived-1", name: "旧活动筹备组", lifecycle: "archived",
  archivedAt: Date.now() - 5 * 24 * 60 * 60 * 1000,
};

export const renderSidebarWithArchived = () => {
  const proj = {
    ...demoProj,
    snapshot: { ...demoProj.snapshot, departments: [...demoProj.snapshot.departments, sampleArchivedDept] },
  };
  return renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true, data: proj, cliStatus: null, channels: CHANNEL_CATALOG, piSession,
    workProgress: [], dismissedWorkKeys: new Set(), departmentWorkspaces: {},
    activeTabId: "chat:main", resolvedTheme: "dark", pendingCount: 0, routinesCount: 0, pendingLearnCount: 0,
    onSelectMain: noop, onSelectBrain: noop, onSelectRole: noop, onOpenPending: noop,
    onOpenAutomation: noop, onOpenGrowth: noop, onOpenFiles: noop, onOpenCreateDept: noop,
    onCancelAsyncTask: async () => {}, onToggleTheme: noop, onOpenSettings: noop, onRefreshQuota: noop,
    onContextMenuMain: noop, onContextMenuBrain: noop, onContextMenuDept: noop, onContextMenuRole: noop,
  }));
};

export const renderContextMenu = () =>
  renderToStaticMarkup(createElement(DesktopContextMenu, {
    menu: {
      x: 120,
      y: 80,
      items: [
        { id: "open", label: "打开组长对话", onSelect: noop },
        { id: "edit", label: "编辑小组名称与说明", hint: "Enter", onSelect: noop },
        { id: "disabled-item", label: "不可用操作", disabled: true, onSelect: noop },
        { kind: "separator", id: "sep-1" },
        { id: "delete", label: "删除小组", danger: true, onSelect: noop },
      ],
    },
    onClose: noop,
  }));

export const renderOrgDialog = (kind) =>
  renderToStaticMarkup(createElement(DepartmentManageDialogs, {
    data: demoProj, channels: CHANNEL_CATALOG, modal: { kind, departmentId: firstDeptId },
    toolsAdmin: toolsAdminStub, fullAccessEnabled: true, onCloseModal: noop,
  }));

export const renderTopicDialog = (kind) =>
  renderToStaticMarkup(createElement(ActionDialogs, {
    isDemo: true, data: demoProj,
    modal: kind === "renameTopic"
      ? { kind: "renameTopic", segmentId: "seg-1", currentTitle: "日常工作" }
      : { kind: "deleteTopic", segmentId: "seg-1", title: "日常工作" },
    drawerOpen: false, revisingBusy: false, topicBusy: false, onCloseModal: noop, onCloseDrawer: noop,
    onRespondApproval: noop, onRevise: noop, onPauseAll: noop, onRenameTopic: noopAsync, onDeleteTopic: noopAsync,
  }));

export const renderInspectorConfigForSpecialist = () => {
  const sp = firstDept.specialists[0];
  return renderToStaticMarkup(createElement(OrcaInspectorConfigTab, {
    workbenchTab: { id: "role:" + sp.id, kind: "role", roleId: sp.id, title: firstDept.name + " · " + sp.profile.title },
    activeRoleEntry: { dept: firstDept, role: sp },
    activeDeptCount: 1,
    channels: CHANNEL_CATALOG,
    frontModel: demoProj.snapshot.executive.profile.modelRoute,
    brainModel: demoProj.snapshot.executive.profile.modelRoute,
    chatRoutesReady: true,
    chatRoutesBusy: false,
    workspaceDir: "/Users/boss/workspace",
    departmentWorkspaces: {},
    deptWorkspaceBusyId: null,
    onSelectExecutiveModel: noop,
    onSelectBrainModel: noop,
    onSelectRoleModel: noop,
    onOpenCreateDept: noop,
    onOpenEditDept: noop,
    onOpenHire: noop,
    onOpenEditRole: noop,
    onOpenRetireRole: noop,
    onOpenArchiveDept: noop,
  }));
};

export const renderMemoryPanel = (withArchivedDept) =>
  renderToStaticMarkup(createElement(SettingsMemoryPanel, {
    isDemo: true, settings: demoProj.settings, privateScopes: [], memorySyncSeq: 0, memoryBusyId: null,
    hindsight: {
      status: null, loading: false, busyKey: null, error: null,
      refresh: async () => null, configure: noopAsync, toggleEnabled: noopAsync,
      installRuntime: noopAsync, startService: noopAsync, stopService: noopAsync, testConnection: async () => null,
    },
    proxies: [], allowedModels: demoProj.snapshot.company.allowedModels,
    departments: withArchivedDept ? [...demoProj.snapshot.departments, sampleArchivedDept] : demoProj.snapshot.departments,
    onToggleSetting: noop, onSearchMemory: async () => [], onPromoteMemory: noopAsync, onRevokeMemory: noopAsync,
    onOpenArchivedRole: noop,
  }));

export const renderChatAndAgentBubbles = () => {
  const sampleTs = new Date(2026, 11, 22, 0, 49, 51).getTime();
  const quotedProj = {
    ...demoProj,
    chat: [
      { id: "u-1", role: "user", time: "00:49:51", createdAt: sampleTs, text: "> 引用 · 派司：\\n> 先核对时间线\\n\\n好的，按这个版本发给团队。" },
      { id: "g-1", role: "gm", time: "00:49:55", createdAt: sampleTs + 4000, text: "收到，我已安排发布组长核对并同步进度。", gmModelLabel: "GPT-5.4" },
    ],
  };
  const phase3Stub = {
    routines: [], routineBusyId: null, voiceConfig: null, voiceBusyKey: null, speakingId: null,
    directTurns: [], directSendingKeys: new Set(),
    refreshRoutines: async () => [], saveRoutine: noopAsync, toggleRoutine: noopAsync, removeRoutine: noopAsync,
    runRoutineNow: noopAsync, refreshVoice: async () => null, saveVoice: noopAsync,
    speakText: noopAsync, stopSpeaking: noop, transcribeAudio: async () => null,
    sendDirectRoleMessage: noopAsync,
  };
  const chatHtml = renderToStaticMarkup(createElement(ChatView, {
    isDemo: true, data: quotedProj, onOpenDesktop: noop, activeStreams: [], toolTraces: [],
    piSession, phase3: phase3Stub, channels: CHANNEL_CATALOG, prompts: [], replyMissionId: null,
    importBusyKey: null, onSelectExecutiveModel: noop, onSend: noopAsync,
    onImportLocalFile: async () => null, onRemoveImport: noopAsync, onPreviewImport: noop,
    onTurnTopic: noop, onPauseMission: noop, onResumeMission: noop, onCancelMission: noop,
    onConfirmEffects: noop, onRespondApproval: noop, onPeekSpecialist: noop, onGoFiles: noop,
    onSetReplyMission: noop, onOpenModelSettings: noop, onShowToast: noop,
  }));
  const sampleHistory = [{
    message: {
      id: "m-direct-1", segmentId: "seg-1", targetRoleId: firstDept.head.id,
      content: "请帮我核对排期表", createdAt: sampleTs, importedFiles: [],
    },
    result: {
      messageId: "m-direct-1",
      outputs: [{ text: "已核对完成，没有时间冲突。", receipt: null }],
      runs: [],
    },
  }];
  const agentHtml = renderToStaticMarkup(createElement(DepartmentAgentChat, {
    mode: "role", role: firstDept.head, displayName: firstDept.head.profile.title,
    modelLabel: "GPT-5.4", departmentArchived: false, snapshot: demoProj.snapshot,
    streams: [], phase3: phase3Stub, initialHistory: sampleHistory,
  }));
  const archivedAgentHtml = renderToStaticMarkup(createElement(DepartmentAgentChat, {
    mode: "role", role: firstDept.head, displayName: firstDept.head.profile.title,
    modelLabel: "GPT-5.4", departmentArchived: true, snapshot: demoProj.snapshot,
    streams: [], phase3: phase3Stub, initialHistory: sampleHistory,
  }));
  const quoteBannerHtml = renderToStaticMarkup(createElement(ChatQuoteBanner, {
    quote: { author: "派司", excerpt: "已核对完成，没有时间冲突。", fullText: "已核对完成，没有时间冲突。" },
    onClear: noop,
  }));
  const emptyBannerHtml = renderToStaticMarkup(createElement(ChatQuoteBanner, {
    quote: null,
    onClear: noop,
  }));
  return { chatHtml, agentHtml, archivedAgentHtml, quoteBannerHtml, emptyBannerHtml };
};
`;

let server: ViteDevServer;
let api: ContextMenuHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-context-menu-and-org-crud-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as ContextMenuHarness;
});
after(async () => { await server?.close(); });

test("1. shouldAllowNativeContextMenu strictly allows editable inputs & media only, blocking WebView menus elsewhere", () => {
  const makeNode = (tagName: string, extra?: Record<string, unknown>) =>
    ({ tagName, ...extra }) as unknown as EventTarget;

  assert.equal(shouldAllowNativeContextMenu(makeNode("INPUT", { type: "text" })), true);
  assert.equal(shouldAllowNativeContextMenu(makeNode("INPUT", { type: "search" })), true);
  assert.equal(shouldAllowNativeContextMenu(makeNode("TEXTAREA")), true);
  assert.equal(shouldAllowNativeContextMenu(makeNode("DIV", { isContentEditable: true })), true);
  assert.equal(
    shouldAllowNativeContextMenu(
      makeNode("SPAN", { parentElement: { tagName: "DIV", getAttribute: (k: string) => (k === "contenteditable" ? "true" : null) } }),
    ),
    true,
  );
  assert.equal(shouldAllowNativeContextMenu(makeNode("IMG")), true);
  assert.equal(shouldAllowNativeContextMenu(makeNode("VIDEO")), true);
  assert.equal(shouldAllowNativeContextMenu(makeNode("AUDIO")), true);

  assert.equal(shouldAllowNativeContextMenu(makeNode("INPUT", { type: "checkbox" })), false);
  assert.equal(shouldAllowNativeContextMenu(makeNode("INPUT", { type: "radio" })), false);
  assert.equal(shouldAllowNativeContextMenu(makeNode("INPUT", { type: "button" })), false);
  assert.equal(shouldAllowNativeContextMenu(makeNode("BUTTON")), false);
  assert.equal(shouldAllowNativeContextMenu(makeNode("DIV")), false);
  assert.equal(shouldAllowNativeContextMenu(null), false);

  const linkSpan = makeNode("SPAN", {
    parentElement: { tagName: "A", href: "https://example.com/doc" },
  });
  assert.equal(findAnchorHref(linkSpan), "https://example.com/doc");
  assert.equal(findAnchorHref(makeNode("DIV")), null);
});

test("2. clampContextMenuPosition keeps menus inside viewport and flips near right/bottom edges", () => {
  assert.deepEqual(clampContextMenuPosition(100, 120, 210, 160, 1440, 900, 8), { left: 100, top: 120 });

  const flipped = clampContextMenuPosition(1400, 880, 210, 180, 1440, 900, 8);
  assert.equal(flipped.left, 1190);
  assert.equal(flipped.top, 700);
  assert.ok(flipped.left + 210 <= 1440 - 8);
  assert.ok(flipped.top + 180 <= 900 - 8);

  const clampedSmall = clampContextMenuPosition(10, 10, 240, 220, 200, 180, 8);
  assert.deepEqual(clampedSmall, { left: 8, top: 8 });
});

test("3. Workbench tab helpers: closeOtherWorkbenchTabs, closeTabsToRight, and closeTabsForRoles", () => {
  const roleA = "role-a" as RoleId;
  const roleB = "role-b" as RoleId;
  const tabBrain: WorkbenchTab = { id: "chat:brain", kind: "brain", title: "总控大脑" };
  const tabRoleA: WorkbenchTab = { id: `role:${roleA}`, kind: "role", roleId: roleA, title: "研发组 · 组长" };
  const tabRoleB: WorkbenchTab = { id: `role:${roleB}`, kind: "role", roleId: roleB, title: "研发组 · 开发" };
  const tabFiles: WorkbenchTab = { id: "view:files", kind: "files", title: "全部文件" };

  let st = createInitialTabState();
  st = openOrFocusTab(st, tabBrain);
  st = openOrFocusTab(st, tabRoleA);
  st = openOrFocusTab(st, tabRoleB);
  st = openOrFocusTab(st, tabFiles);

  const onlyRoleA = closeOtherWorkbenchTabs(st, tabRoleA.id);
  assert.deepEqual(onlyRoleA.tabs.map(t => t.id), [MAIN_CHAT_TAB.id, tabRoleA.id]);

  const trimmedRight = closeTabsToRight(st, tabRoleA.id);
  assert.deepEqual(trimmedRight.tabs.map(t => t.id), [MAIN_CHAT_TAB.id, tabBrain.id, tabRoleA.id]);

  const removedRoles = closeTabsForRoles(st, new Set<RoleId>([roleA, roleB]));
  assert.deepEqual(removedRoles.tabs.map(t => t.id), [MAIN_CHAT_TAB.id, tabBrain.id, tabFiles.id]);
  assert.equal(removedRoles.activeId, tabFiles.id);
});

test("4. Demo department.update persists name/charter, increments rev, syncs tab titles, and enforces conflict/validation", async () => {
  const res = await api.runDemoUpdateDepartment();
  assert.equal(res.updatedName, "核心研发与交付组");
  assert.equal(res.updatedCharter, "负责核心功能开发、测试与稳定上线");
  assert.ok(res.nextRev >= 2);
  assert.equal(res.staleConflict, true);
  assert.equal(res.archivedConflict, true);
  assert.equal(res.blankBadRequest, true);
  assert.match(res.syncedTabTitle, /^核心研发与交付组 · /);
});

test("5. OrcaSidebar renders hover overflow triggers and never renders archived departments section", () => {
  const sidebarHtml = api.renderSidebarWithArchived();
  assert.match(sidebarHtml, new RegExp(`data-dept-more="${api.firstDeptId}"`));
  assert.match(sidebarHtml, new RegExp(`data-role-more="${api.firstHeadId}"`));
  assert.match(sidebarHtml, new RegExp(`data-role-more="${api.firstSpecialistId}"`));
  assert.match(sidebarHtml, /data-main-more="true"/);
  assert.match(sidebarHtml, /data-brain-more="true"/);
  assert.doesNotMatch(sidebarHtml, /data-archived-depts-section/);
  assert.doesNotMatch(sidebarHtml, /data-archived-dept-more/);
  assert.doesNotMatch(sidebarHtml, /已归档小组/);
  assert.doesNotMatch(sidebarHtml, /旧活动筹备组/);
  assert.doesNotMatch(sidebarHtml, /<select\b/i);
});

test("6. DesktopContextMenu, Org/Topic dialogs, Inspector config tab, and Settings archived departments card render cleanly", () => {
  const menuHtml = api.renderContextMenu();
  assert.match(menuHtml, /data-desktop-context-menu="true"/);
  assert.match(menuHtml, /role="menu"/);
  assert.match(menuHtml, /role="separator"/);
  assert.match(menuHtml, /data-ctx-danger="true"/);
  assert.match(menuHtml, /data-ctx-item="disabled-item"[^>]*disabled=""/);
  assert.doesNotMatch(menuHtml, /<select\b/i);

  const editDeptHtml = api.renderOrgDialog("editDept");
  assert.match(editDeptHtml, /id="input-edit-dept-name"/);
  assert.match(editDeptHtml, /id="input-edit-dept-charter"/);
  assert.match(editDeptHtml, /id="btn-confirm-edit-dept"/);
  assert.match(editDeptHtml, new RegExp(api.firstDeptName));

  const archiveDeptHtml = api.renderOrgDialog("archiveDept");
  assert.match(archiveDeptHtml, /删除小组「/);
  assert.match(archiveDeptHtml, /确认删除小组/);
  assert.doesNotMatch(archiveDeptHtml, /data-archive-hide-checkbox/);
  assert.match(archiveDeptHtml, /设置 › 记忆与数据/);
  assert.match(archiveDeptHtml, /保留 60 天，超期后自动清理/);

  const renameTopicHtml = api.renderTopicDialog("renameTopic");
  assert.match(renameTopicHtml, /id="input-rename-topic"/);
  assert.match(renameTopicHtml, /重命名当前话题/);
  const deleteTopicHtml = api.renderTopicDialog("deleteTopic");
  assert.match(deleteTopicHtml, /id="btn-confirm-delete-topic"/);
  assert.match(deleteTopicHtml, /确认删除话题/);

  const cfgHtml = api.renderInspectorConfigForSpecialist();
  assert.match(cfgHtml, new RegExp(`data-inspector-edit-dept="${api.firstDeptId}"`));
  assert.match(cfgHtml, /编辑小组/);
  assert.match(cfgHtml, new RegExp(`data-inspector-delete-role="${api.firstSpecialistId}"`));
  assert.match(cfgHtml, /删除成员/);
  assert.match(cfgHtml, new RegExp(`data-inspector-delete-dept="${api.firstDeptId}"`));
  assert.match(cfgHtml, /删除小组/);

  const memWithArchivedHtml = api.renderMemoryPanel(true);
  assert.match(memWithArchivedHtml, /data-settings-archived-depts="true"/);
  assert.match(memWithArchivedHtml, /data-settings-archived-dept="dept-archived-1"/);
  assert.match(memWithArchivedHtml, /旧活动筹备组/);
  assert.match(memWithArchivedHtml, /data-open-archived-dept="dept-archived-1"/);
  assert.match(memWithArchivedHtml, /超 60 天自动清理/);
  assert.doesNotMatch(memWithArchivedHtml, /data-hidden-archived-restore|恢复在侧栏显示/);

  const memEmptyHtml = api.renderMemoryPanel(false);
  assert.match(memEmptyHtml, /data-settings-archived-depts="true"/);
  assert.match(memEmptyHtml, /data-settings-archived-empty="true"/);
  assert.doesNotMatch(memEmptyHtml, /data-hidden-archived-restore/);
});

test("7. Exact-to-second clock, always-visible message footers, pre-right-click selection & global/message menus", () => {
  const refNow = new Date(2026, 11, 22, 12, 0, 0).getTime();
  assert.equal(formatMessageClock(new Date(2026, 11, 22, 0, 49, 51).getTime(), refNow), "00:49:51");
  assert.equal(formatMessageClock(new Date(2026, 11, 21, 23, 5, 9).getTime(), refNow), "昨天 23:05:09");
  assert.equal(formatMessageClock(new Date(2026, 5, 3, 9, 8, 7).getTime(), refNow), "6月3日 09:08:07");
  assert.equal(formatMessageClock(new Date(2025, 10, 11, 18, 20, 30).getTime(), refNow), "2025年11月11日 18:20:30");
  assert.equal(formatMessageFullTime(new Date(2026, 11, 22, 0, 49, 51).getTime()), "2026年12月22日 00:49:51");

  // Selection memory & menu builders (selection copy + full copy + quote + link)
  const bubbleContainer = { tagName: "DIV" } as unknown as EventTarget;
  const innerTextNode = { parentElement: bubbleContainer };
  const origWin = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => "  核心结论  ",
      getRangeAt: () => ({ commonAncestorContainer: innerTextNode }),
    }),
  };
  try {
    rememberSelectionBeforeRightClick({ button: 2 });
    // Even if WKWebView clears selection before contextmenu fires, remembered text survives:
    (globalThis as { window?: unknown }).window = { getSelection: () => ({ isCollapsed: true, toString: () => "" }) };
    assert.equal(getSelectionBeforeRightClick(bubbleContainer), "核心结论");
    assert.equal(getSelectionBeforeRightClick({ tagName: "SECTION" } as unknown as EventTarget), "");
    assert.equal(getSelectionBeforeRightClick(null), "核心结论");
  } finally {
    clearSelectionBeforeRightClick();
    (globalThis as { window?: unknown }).window = origWin;
  }

  const msgSelItems = buildMessageContextMenuItems({
    text: "整段回复", selectedText: "核心结论", linkHref: "https://example.com",
    onCopySelection: () => {}, onCopyFull: () => {}, onQuote: () => {}, onCopyLink: () => {},
  });
  assert.deepEqual(msgSelItems.map(i => i.id), ["msg-copy-sel", "msg-copy", "msg-quote", "msg-copy-link"]);
  assert.equal(msgSelItems[0]?.kind !== "separator" ? msgSelItems[0]?.label : "", "复制选中的文字");
  assert.equal(msgSelItems[1]?.kind !== "separator" ? msgSelItems[1]?.label : "", "复制全文");

  const msgPlainItems = buildMessageContextMenuItems({
    text: "整段回复", onCopySelection: () => {}, onCopyFull: () => {}, onQuote: () => {}, onCopyLink: () => {},
  });
  assert.deepEqual(msgPlainItems.map(i => i.id), ["msg-copy", "msg-quote"]);
  assert.equal(msgPlainItems[0]?.kind !== "separator" ? msgPlainItems[0]?.label : "", "复制");

  const globalItems = buildGlobalContextMenuItems({
    selectedText: "选中文字", linkHref: "https://pios.local/doc",
    onCopySelection: () => {}, onCopyLink: () => {},
  });
  assert.deepEqual(globalItems.map(i => i.id), ["global-copy-sel", "global-copy-link"]);
  assert.deepEqual(buildGlobalContextMenuItems({ onCopySelection: () => {}, onCopyLink: () => {} }), []);

  const longText = `第一行结论\n\n\n${"细节说明".repeat(200)}`;
  const draft = buildQuotedDraft("派司", longText);
  assert.ok(draft.excerpt.length <= 140 && draft.excerpt.endsWith("…"));
  assert.ok(draft.fullText.length <= 600 && draft.fullText.endsWith("…"));
  assert.equal(composeQuotedPrompt(null, "普通消息"), "普通消息");
  assert.equal(
    composeQuotedPrompt(buildQuotedDraft("总控大脑", "步骤一\n步骤二"), "请把步骤二展开"),
    "> 引用 · 总控大脑：\n> 步骤一\n> 步骤二\n\n请把步骤二展开",
  );

  const { chatHtml, agentHtml, archivedAgentHtml, quoteBannerHtml, emptyBannerHtml } = api.renderChatAndAgentBubbles();
  assert.equal((chatHtml.match(/data-msg-footer="true"/g) ?? []).length, 2);
  assert.equal((chatHtml.match(/data-msg-time="true"/g) ?? []).length, 2);
  assert.match(chatHtml, /title="2026年12月22日 00:49:51"/);
  assert.equal((chatHtml.match(/data-msg-action="copy"/g) ?? []).length, 2);
  assert.equal((chatHtml.match(/data-msg-action="quote"/g) ?? []).length, 2);
  assert.doesNotMatch(chatHtml, /msg-hover-actions/);
  assert.match(chatHtml, /data-user-quote-block="true"/);

  assert.equal((agentHtml.match(/data-msg-footer="true"/g) ?? []).length, 2);
  assert.equal((agentHtml.match(/data-msg-time="true"/g) ?? []).length, 2);
  assert.equal((agentHtml.match(/data-msg-action="copy"/g) ?? []).length, 2);
  assert.equal((agentHtml.match(/data-msg-action="quote"/g) ?? []).length, 2);
  assert.equal((archivedAgentHtml.match(/data-msg-action="copy"/g) ?? []).length, 2);
  assert.equal((archivedAgentHtml.match(/data-msg-action="quote"/g) ?? []).length, 0);

  assert.match(quoteBannerHtml, /data-chat-quote-banner="true"/);
  assert.match(quoteBannerHtml, /data-chat-quote-clear="true"/);
  assert.equal(emptyBannerHtml, "");
});

test("8. copyPlainText uses synchronous execCommand first under tauri:/http: and restores focus", async () => {
  const g = globalThis as { window?: unknown; document?: unknown };
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let focusRestored = false;
  let clipboardCalled = false;
  let execCopiedText = "";
  const createdArea = { value: "", readOnly: false, style: { position: "", top: "", left: "", opacity: "", pointerEvents: "" }, focus() {}, select() {}, setSelectionRange() {} };
  g.window = { location: { protocol: "tauri:" } };
  g.document = {
    activeElement: { focus: () => { focusRestored = true; } },
    body: { appendChild() {}, removeChild() {} },
    createElement: () => createdArea,
    execCommand: (cmd: string) => { execCopiedText = cmd === "copy" ? createdArea.value : ""; return cmd === "copy"; },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: async () => { clipboardCalled = true; } } },
  });
  try {
    assert.equal(await copyPlainText("同步手势复制测试"), true);
    assert.equal(execCopiedText, "同步手势复制测试");
    assert.equal(clipboardCalled, false);
    assert.equal(focusRestored, true);
  } finally {
    g.window = prevWin;
    g.document = prevDoc;
    if (prevNavDesc) Object.defineProperty(globalThis, "navigator", prevNavDesc);
  }
});

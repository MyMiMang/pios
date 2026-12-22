import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { SegmentId, SegmentSummary } from "@pios/contracts";
import { buildTopicContextMenuItems } from "../apps/console/src/api/context-menu.ts";

interface SidebarTopicsHarness {
  readonly formatCompactTopicTime: (ts: number, now?: number) => string;
  readonly selectVisibleSidebarTopics: (
    segments: readonly SegmentSummary[],
    queryText?: string,
    expanded?: boolean,
    limit?: number,
  ) => {
    readonly visible: readonly SegmentSummary[];
    readonly total: number;
    readonly hasMore: boolean;
    readonly hiddenCount: number;
  };
  readonly renderTopicList: (segments: readonly SegmentSummary[], queryText?: string) => string;
  readonly renderSidebarWithTopics: (segments: readonly SegmentSummary[]) => string;
  readonly makeIdleAndActiveSidebarHtml: (segments: readonly SegmentSummary[]) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-sidebar-topics-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import {
  formatCompactTopicTime, selectVisibleSidebarTopics, SidebarTopicList,
} from "/src/components/ChatTopicPicker.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";

export { formatCompactTopicTime, selectVisibleSidebarTopics };

const noop = () => {};
const noopAsync = async () => false;
const demoProj = createDefaultDemoProjection();

export const renderTopicList = (segments, queryText = "") =>
  renderToStaticMarkup(createElement(SidebarTopicList, {
    segments,
    loading: false,
    busy: false,
    queryText,
    onSelect: noopAsync,
    onFocusActive: noop,
    onContextMenuTopic: noop,
  }));

export const renderSidebarWithTopics = (segments, opts = {}) =>
  renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true,
    data: opts.data ?? demoProj,
    cliStatus: null,
    channels: CHANNEL_CATALOG,
    piSession: {
      segments,
      segmentsLoading: false,
      segmentBusy: false,
      runControlBusy: false,
      chatApprovals: [],
      approvalBusyId: null,
      refreshSegments: async () => segments,
      selectSegment: noopAsync,
      createSegment: noopAsync,
      renameSegment: noopAsync,
      removeSegment: noopAsync,
      steerActiveRun: noopAsync,
      followUpActiveRun: noopAsync,
      abortActiveRun: noopAsync,
      refreshChatApprovals: async () => [],
      respondChatApproval: noopAsync,
      diffArtifact: async () => null,
    },
    workProgress: [],
    dismissedWorkKeys: new Set(),
    departmentWorkspaces: {},
    activeTabId: "chat:main",
    resolvedTheme: "dark",
    pendingCount: 0,
    routinesCount: 0,
    pendingLearnCount: 0,
    quotaRefreshing: Boolean(opts.quotaRefreshing),
    onSelectMain: noop,
    onSelectBrain: noop,
    onSelectRole: noop,
    onOpenPending: noop,
    onOpenAutomation: noop,
    onOpenGrowth: noop,
    onOpenFiles: noop,
    onOpenCreateDept: noop,
    onCancelAsyncTask: async () => {},
    onToggleTheme: noop,
    onOpenSettings: noop,
    onRefreshQuota: noop,
    onContextMenuMain: noop,
    onContextMenuTopic: noop,
    onContextMenuBrain: noop,
    onContextMenuDept: noop,
    onContextMenuArchivedDept: noop,
    onContextMenuRole: noop,
  }));

export const makeIdleAndActiveSidebarHtml = (segments) => {
  const depts = demoProj.snapshot.departments.filter(d => d.lifecycle !== "archived");
  const firstDept = depts[0];
  const scenes = { ...demoProj.scenes };
  if (firstDept) {
    scenes[firstDept.head.id] = {
      ...(scenes[firstDept.head.id] ?? { roleId: firstDept.head.id, steps: [] }),
      roleId: firstDept.head.id,
      status: "working",
      statusLabel: "思考中",
      awaitingTakeover: false,
    };
    const sp = firstDept.specialists.find(s => s.status === "active");
    if (sp) {
      scenes[sp.id] = {
        ...(scenes[sp.id] ?? { roleId: sp.id, steps: [] }),
        roleId: sp.id,
        status: "done",
        statusLabel: "待命中",
        awaitingTakeover: false,
      };
    }
  }
  return renderSidebarWithTopics(segments, {
    data: { ...demoProj, scenes },
    quotaRefreshing: true,
  });
};
`;

let server: ViteDevServer;
let api: SidebarTopicsHarness;

function makeSegment(idx: number, title: string, active: boolean, updatedAt: number): SegmentSummary {
  return {
    id: `seg-${idx}` as SegmentId,
    title,
    active,
    messageCount: idx + 1,
    createdAt: updatedAt - 60_000,
    updatedAt,
    lastPreview: `摘要 ${idx}`,
  };
}

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-sidebar-topics-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as SidebarTopicsHarness;
});
after(async () => { await server?.close(); });

test("1. selectVisibleSidebarTopics caps default at 4, keeps deep active topic visible, and filters all on search", () => {
  const baseTs = new Date(2026, 11, 22, 1, 50, 0).getTime();
  const sixTopics: readonly SegmentSummary[] = [
    makeSegment(1, "常规沟通", false, baseTs),
    makeSegment(2, "春季发布会", false, baseTs - 60_000),
    makeSegment(3, "客户回访", false, baseTs - 120_000),
    makeSegment(4, "预算汇总", false, baseTs - 180_000),
    makeSegment(5, "供应商证照核查", true, baseTs - 86_400_000),
    makeSegment(6, "官网改版", false, baseTs - 172_800_000),
  ];

  // Active topic at index 4 (> limit 4) must never be hidden in collapsed mode.
  const collapsed = api.selectVisibleSidebarTopics(sixTopics, "", false, 4);
  assert.equal(collapsed.visible.length, 4);
  assert.equal(collapsed.hasMore, true);
  assert.equal(collapsed.hiddenCount, 2);
  assert.equal(collapsed.visible[0]?.id, "seg-5");
  assert.ok(collapsed.visible.some(s => s.active));

  const expanded = api.selectVisibleSidebarTopics(sixTopics, "", true, 4);
  assert.equal(expanded.visible.length, 6);
  assert.equal(expanded.hasMore, false);

  // Search filters across ALL topics regardless of default 4-item cap.
  const searched = api.selectVisibleSidebarTopics(sixTopics, "官网", false, 4);
  assert.equal(searched.visible.length, 1);
  assert.equal(searched.visible[0]?.id, "seg-6");
  assert.equal(searched.hasMore, false);

  assert.equal(api.formatCompactTopicTime(baseTs, baseTs), "01:50");
  assert.equal(api.formatCompactTopicTime(new Date(2026, 11, 20, 9, 5, 0).getTime(), baseTs), "12-20");
});

test("2. SidebarTopicList & OrcaSidebar render inline 28px topic rows, zero giant popover, and + quick create button", () => {
  const baseTs = new Date(2026, 11, 22, 1, 50, 0).getTime();
  const sixTopics: readonly SegmentSummary[] = [
    makeSegment(1, "日常工作", true, baseTs),
    makeSegment(2, "发布会排期", false, baseTs - 60_000),
    makeSegment(3, "客户复盘", false, baseTs - 120_000),
    makeSegment(4, "采购比价", false, baseTs - 180_000),
    makeSegment(5, "供应商资质核查", false, baseTs - 86_400_000),
    makeSegment(6, "年度计划", false, baseTs - 172_800_000),
  ];

  const sidebarHtml = api.renderSidebarWithTopics(sixTopics);
  assert.match(sidebarHtml, /data-sidebar-topic-list="true"/);
  assert.equal((sidebarHtml.match(/data-topic-row="/g) ?? []).length, 4);
  assert.match(sidebarHtml, /data-topic-active="true"/);
  assert.match(sidebarHtml, /data-topic-more="seg-1"/);
  assert.match(sidebarHtml, /data-topic-expand-toggle="true"/);
  assert.match(sidebarHtml, /展开全部（共 6 个）/);
  assert.match(sidebarHtml, /data-main-new-topic="true"/);
  assert.match(sidebarHtml, /data-main-more="true"/);
  assert.match(sidebarHtml, /data-side-pios="true"/);
  assert.match(sidebarHtml, /data-side-brain="true"/);
  assert.doesNotMatch(sidebarHtml, /主助理 ·|主助理对话|强模型深度推演|待命中/);

  // Giant legacy popover and persistent card action buttons must be completely gone.
  assert.doesNotMatch(sidebarHtml, /topic-popover/);
  assert.doesNotMatch(sidebarHtml, /input-new-topic-title/);
  assert.doesNotMatch(sidebarHtml, /btn-create-topic/);
  assert.doesNotMatch(sidebarHtml, /topic-item-actions/);
  assert.doesNotMatch(sidebarHtml, /<select\b/i);

  const searchHtml = api.renderTopicList(sixTopics, "供应商");
  assert.equal((searchHtml.match(/data-topic-row="/g) ?? []).length, 1);
  assert.match(searchHtml, /供应商资质核查/);
  assert.doesNotMatch(searchHtml, /data-topic-expand-toggle="true"/);
});

test("3. buildTopicContextMenuItems renders switch/rename/delete cleanly and disables delete for sole topic", () => {
  const inactiveItems = buildTopicContextMenuItems({
    isActive: false, canDelete: true, onSwitch: () => {}, onRename: () => {}, onDelete: () => {},
  });
  assert.deepEqual(inactiveItems.map(i => i.id), ["topic-switch", "topic-rename", "topic-delete"]);
  assert.equal(inactiveItems[0]?.kind !== "separator" ? inactiveItems[0]?.label : "", "切换到此话题");
  assert.equal(inactiveItems[2]?.kind !== "separator" ? inactiveItems[2]?.danger : false, true);
  assert.equal(inactiveItems[2]?.kind !== "separator" ? Boolean(inactiveItems[2]?.disabled) : true, false);

  const soleActiveItems = buildTopicContextMenuItems({
    isActive: true, canDelete: false, onSwitch: () => {}, onRename: () => {}, onDelete: () => {},
  });
  assert.deepEqual(soleActiveItems.map(i => i.id), ["topic-rename", "topic-delete"]);
  assert.equal(soleActiveItems[1]?.kind !== "separator" ? soleActiveItems[1]?.disabled : false, true);
});

test("4. OrcaSidebarDepartments hides idle status noise while preserving active spinner and quota spin class", () => {
  const baseTs = new Date(2026, 11, 22, 1, 50, 0).getTime();
  const html = api.makeIdleAndActiveSidebarHtml([makeSegment(1, "日常工作", true, baseTs)]);
  assert.match(html, /orca-ring-spin/);
  assert.match(html, /思考中/);
  assert.match(html, /orca-quota-refresh is-spinning/);
  assert.doesNotMatch(html, /待命中|主助理 ·|强模型深度推演/);
});

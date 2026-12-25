import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, DepartmentId, DepartmentMemoryView, DepartmentView, HindsightStatus, Id, MemoryId,
  ModelPick, RoleId, RoleView, UtcMillis, VersionId,
} from "@pios/contracts";
import { hindsightOperationLabel } from "../apps/console/src/api/hindsight-format.ts";
import { formatPendingChatActionLabel } from "../apps/console/src/api/pending-inbox-format.ts";
import { formatToolDetailText, formatToolDisplayName } from "../apps/console/src/api/tool-trace-format.ts";

interface CssMotionGuardModule {
  readonly scanCssMotionViolations: (
    cssText: string,
    file?: string,
  ) => readonly { readonly line: number; readonly property: string }[];
}

const guardModuleUrl = new URL("../scripts/css-motion-guard.mjs", import.meta.url).href;
const { scanCssMotionViolations } = (await import(guardModuleUrl)) as CssMotionGuardModule;

interface HarnessApi {
  readonly renderDeptMemoryCard: (opts: {
    readonly departments: readonly DepartmentView[];
    readonly initialItems: readonly DepartmentMemoryView[];
    readonly initialConfirmRevokeId?: MemoryId | null;
  }) => string;
  readonly renderDemoGrowthDepartmentsTab: () => string;
  readonly renderHindsightCard: (status: HindsightStatus, busyKey?: string | null) => string;
  readonly formatApprovalLabel: (tool: string) => string;
  readonly verifyHostAndDemoTransports: () => Promise<{
    readonly hostCommands: readonly Readonly<Record<string, unknown>>[];
    readonly demoEnabledOnlyCount: number;
    readonly demoAllCount: number;
    readonly demoHasDisabled: boolean;
    readonly toggledEnabled: boolean;
    readonly restoredEnabled: boolean;
    readonly demoAfterRevokeCount: number;
    readonly demoConsolidateDetail: string;
    readonly demoConsolidateConflict: boolean;
  }>;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-memory-toggle-hindsight-tools-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createHostTransport } from "/src/api/client.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { createDemoTransport } from "/src/api/demo-transport.ts";
import { formatChatApprovalActionLabel } from "/src/components/ChatApprovalInline.tsx";
import { DepartmentMemoryCard } from "/src/components/DepartmentMemoryCard.tsx";
import { GrowthView } from "/src/components/GrowthView.tsx";
import { SettingsHindsightCard } from "/src/components/SettingsHindsightCard.tsx";

const noop = () => {}, noopNull = async () => null, noopBool = async () => true;

export const formatApprovalLabel = formatChatApprovalActionLabel;

export const renderDeptMemoryCard = ({ departments, initialItems, initialConfirmRevokeId = null }) =>
  renderToStaticMarkup(createElement(DepartmentMemoryCard, {
    departments, memorySyncSeq: 0, onListMemories: noopNull, onToggleMemory: noopNull, onRevokeMemory: noopBool,
    initialItems, initialLoaded: true, initialConfirmRevokeId,
  }));

export const renderDemoGrowthDepartmentsTab = () => {
  const proj = createDefaultDemoProjection();
  return renderToStaticMarkup(createElement(GrowthView, {
    isDemo: true, data: proj, departments: proj.snapshot.departments, memorySyncSeq: 0, initialTab: "departments",
    hostLearning: {
      ruleBusyId: null, proposalBusyId: null, saveRule: noopBool, toggleHostRule: async () => {},
      revokeHostMemory: noopBool, toggleDepartmentMemory: noopNull, verifyProposal: async () => {},
      startProposalTrial: noopBool, adoptProposal: async () => {}, revertProposal: async () => {}, dismissProposal: async () => {},
    },
    phase3: { evolutionEffects: [], reflectBusy: false, refreshEvolutionEffects: async () => [], runEvolutionReflect: async () => {} },
    onListDepartmentMemories: noopNull, onToggleDepartmentMemory: noopNull, onRevokeDepartmentMemory: noopBool,
    onSetLearningStatus: noop, onTestLearning: noop, onAddRule: noop, onToggleRule: noop, onDeleteRule: noop,
  }));
};

export const renderHindsightCard = (status, busyKey = null) =>
  renderToStaticMarkup(createElement(SettingsHindsightCard, {
    status,
    actions: {
      status, loadFailed: false, busyKey, actionError: null,
      refresh: async () => {}, handleChanged: async () => {},
      configure: noopBool, install: noopBool, cancel: noopBool,
      start: noopBool, stop: noopBool, rebuild: noopBool, consolidate: noopBool,
    },
    proxies: [], allowedModels: [],
  }));

export async function verifyHostAndDemoTransports() {
  const hostCommands = [];
  const invoke = async (_cmd, args) => {
    const command = args?.command ?? {};
    hostCommands.push(command);
    if (command.kind === "memory.department.list") return { ok: true, value: [] };
    if (command.kind === "memory.department.toggle") {
      return {
        ok: true,
        value: {
          id: command.id,
          scope: { layer: "department", companyId: "co-1", departmentId: command.departmentId },
          title: "测试记忆", content: "正文", sourceKind: "agent", sourceId: null,
          enabled: command.enabled, createdAt: 1000, updatedAt: 2000,
        },
      };
    }
    if (command.kind === "memory.hindsight.consolidate") {
      return {
        ok: true,
        value: {
          version: "1.3.0", state: "ready", installed: true, uvInstalled: true, envInstalled: true,
          embeddingReady: true, rerankerReady: true, operation: null, detail: "已触发 2 个记忆库的深度整理",
          progress: null, pendingSync: 0, syncedCount: 12, lastError: null, lastErrorDetail: null,
          config: { enabled: true, mode: "local", mirror: "auto", proxyId: null, embeddingModel: "intfloat/multilingual-e5-small", reranker: "ms-marco-MultiBERT-L-12", llmModel: null, remoteUrl: null, hasRemoteKey: false },
        },
      };
    }
    return { ok: true, value: null };
  };

  const host = createHostTransport(invoke);
  await host.listDepartmentMemories({ departmentId: "dept-1", includeDisabled: true, limit: 40 });
  await host.toggleDepartmentMemory({ id: "mem-1", departmentId: "dept-1", enabled: false });
  await host.hindsight.consolidate();

  const demo = createDemoTransport("default");
  const enabledOnly = await demo.listDepartmentMemories();
  const all = await demo.listDepartmentMemories({ includeDisabled: true });
  const disabledItem = all.find(item => !item.enabled);
  const reEnabled = await demo.toggleDepartmentMemory({
    id: disabledItem.id, departmentId: disabledItem.scope.departmentId, enabled: true,
  });
  const disabledAgain = await demo.toggleDepartmentMemory({
    id: disabledItem.id, departmentId: disabledItem.scope.departmentId, enabled: false,
  });
  await demo.revokeDepartmentMemory({ id: disabledItem.id, departmentId: disabledItem.scope.departmentId });
  const afterRevoke = await demo.listDepartmentMemories({ includeDisabled: true });

  let demoConsolidateConflict = false;
  try { await demo.hindsight.consolidate(); } catch { demoConsolidateConflict = true; }
  await demo.hindsight.configure({ enabled: true, mode: "remote", remoteUrl: "http://127.0.0.1:18888" });
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origWindow = globalThis.window;
  const scheduled = [];
  globalThis.window = {
    setTimeout: (fn) => { scheduled.push(fn); return scheduled.length; },
    clearTimeout: () => {},
  };
  try {
    await demo.hindsight.start();
    while (scheduled.length > 0) scheduled.shift()();
    const res = await demo.hindsight.consolidate();
    return {
      hostCommands,
      demoEnabledOnlyCount: enabledOnly.length,
      demoAllCount: all.length,
      demoHasDisabled: Boolean(disabledItem),
      toggledEnabled: reEnabled.enabled,
      restoredEnabled: disabledAgain.enabled,
      demoAfterRevokeCount: afterRevoke.length,
      demoConsolidateDetail: res.detail,
      demoConsolidateConflict,
    };
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
  }
}
`;

let server: ViteDevServer;
let api: HarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-memory-toggle-hindsight-tools-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as HarnessApi;
});

after(async () => { await server?.close(); });

const CO = "co-test" as CompanyId;
const PICK: ModelPick = { provider: "antigravity", model: "gemini-4-neon", thinking: "high", fast: false };
function makeDept(id: string, name: string): DepartmentView {
  const deptId = id as DepartmentId;
  const headId = `head-${id}` as RoleId;
  const ver = `ver-${headId}` as VersionId;
  const head: RoleView = {
    companyId: CO, id: headId, kind: "head", departmentId: deptId, profileHead: ver, rev: 1, status: "active",
    profile: {
      id: ver, roleId: headId, kind: "head", parentId: null, version: 1, authoredBy: "owner" as Id<"owner">,
      createdAt: 1000, title: `${name}组长`, responsibilities: [name], persona: name, modelRoute: PICK,
      skillRefs: [], toolCaps: [], workspaceTemplate: "head", hireReason: name,
    },
  };
  return {
    id: deptId, companyId: CO, name, charter: name, kind: "standing", missionId: null, headRoleId: headId,
    rev: 1, lifecycle: "active", activeTasks: 0, liveRuns: 0, waiting: 0, head, specialists: [],
  };
}

function makeHindsightStatus(overrides: Partial<HindsightStatus> = {}): HindsightStatus {
  return {
    version: "1.3.0", state: "ready", installed: true, uvInstalled: true, envInstalled: true,
    embeddingReady: true, rerankerReady: true, operation: null, detail: "运行正常",
    progress: null, pendingSync: 0, syncedCount: 24, lastError: null, lastErrorDetail: null,
    config: {
      enabled: true, mode: "local", mirror: "auto", proxyId: null,
      embeddingModel: "intfloat/multilingual-e5-small", reranker: "ms-marco-MultiBERT-L-12",
      llmModel: null, remoteUrl: null, hasRemoteKey: false,
    },
    ...overrides,
  };
}

test("1. 小组长期记忆停用/恢复开关渲染、includeDisabled 接线与 Demo 停用项切换", async () => {
  const depts = [makeDept("dept-launch", "发布小组"), makeDept("dept-ops", "运营小组")];
  const items: readonly DepartmentMemoryView[] = [
    {
      id: "dm-on" as MemoryId,
      scope: { layer: "department", companyId: CO, departmentId: "dept-launch" as DepartmentId },
      title: "搭建与彩排隔夜错峰", content: "搭建须在前一晚完成", sourceKind: "auto_mission",
      sourceId: null, enabled: true, createdAt: 1_700_000_000_000 as UtcMillis, updatedAt: 1_700_000_100_000 as UtcMillis,
    },
    {
      id: "dm-off" as MemoryId,
      scope: { layer: "department", companyId: CO, departmentId: "dept-ops" as DepartmentId },
      title: "旧版纸质回执流程", content: "已切换线上邀约", sourceKind: "agent",
      sourceId: null, enabled: false, createdAt: 1_700_000_000_000 as UtcMillis, updatedAt: 1_700_000_200_000 as UtcMillis,
    },
  ];
  const html = api.renderDeptMemoryCard({ departments: depts, initialItems: items, initialConfirmRevokeId: "dm-off" as MemoryId });
  assert.match(html, /class="memory-item-card"[^>]*data-dept-memory-id="dm-on"[^>]*data-dept-memory-enabled="true"/);
  assert.match(html, /class="memory-item-card off"[^>]*data-dept-memory-id="dm-off"[^>]*data-dept-memory-enabled="false"/);
  assert.match(html, /role="switch"[^>]*data-dept-memory-toggle="dm-on"[^>]*aria-checked="true"/);
  assert.match(html, /role="switch"[^>]*data-dept-memory-toggle="dm-off"[^>]*aria-checked="false"/);
  assert.match(html, /生效中/);
  assert.match(html, /已停用（可随时恢复）/);
  assert.match(html, /永久撤销/);
  assert.match(html, /永久撤销后不可恢复.*点右上角开关停用/);

  // Demo mode opens DepartmentMemoryCard inside GrowthView departments tab
  const demoGrowthHtml = api.renderDemoGrowthDepartmentsTab();
  assert.match(demoGrowthHtml, /data-dept-memory-panel="true"/);

  const cardSrc = readFileSync(join(consoleRoot, "src/components/DepartmentMemoryCard.tsx"), "utf8");
  assert.match(cardSrc, /includeDisabled:\s*true/);

  const verify = await api.verifyHostAndDemoTransports();
  assert.deepEqual(verify.hostCommands, [
    { kind: "memory.department.list", departmentId: "dept-1", limit: 40, includeDisabled: true },
    { kind: "memory.department.toggle", id: "mem-1", departmentId: "dept-1", enabled: false },
    { kind: "memory.hindsight.consolidate" },
  ]);
  assert.equal(verify.demoHasDisabled, true);
  assert.equal(verify.demoAllCount > verify.demoEnabledOnlyCount, true);
  assert.equal(verify.toggledEnabled, true);
  assert.equal(verify.restoredEnabled, false);
  assert.equal(verify.demoAfterRevokeCount, verify.demoAllCount - 1);
  assert.equal(verify.demoConsolidateConflict, true);
  assert.match(verify.demoConsolidateDetail, /深度整理/);
});

test("2. SettingsHindsightCard 简介更新、「立即整理记忆」按钮状态与 consolidate 阶段文案", () => {
  assert.equal(hindsightOperationLabel("consolidate"), "正在整理记忆");

  const readyHtml = api.renderHindsightCard(makeHindsightStatus());
  assert.match(readyHtml, /全局与各小组记忆的语义联想/);
  assert.match(readyHtml, /自动整理最新结论和综合反思/);
  assert.match(readyHtml, /删除或停用后立即生效/);
  assert.doesNotMatch(readyHtml, /memory\.hindsight|JSON-RPC|IPC/i);

  const consolidateBtn = readyHtml.match(/<button[^>]*id="btn-hs-consolidate"[^>]*>立即整理记忆<\/button>/);
  assert.ok(consolidateBtn, "就绪空闲态应展示「立即整理记忆」按钮");
  assert.doesNotMatch(consolidateBtn[0], /\bdisabled=/);
  assert.match(readyHtml, /id="btn-hs-consolidate"[\s\S]*?id="btn-hs-rebuild"/);

  const busyHtml = api.renderHindsightCard(makeHindsightStatus(), "consolidate");
  assert.match(busyHtml, /<button[^>]*id="btn-hs-consolidate"[^>]*disabled=""[^>]*>整理中…<\/button>/);

  const downHtml = api.renderHindsightCard(makeHindsightStatus({ state: "down" }));
  assert.doesNotMatch(downHtml, /id="btn-hs-consolidate"/);

  const rebuildingHtml = api.renderHindsightCard(makeHindsightStatus({ operation: "rebuild" }));
  assert.doesNotMatch(rebuildingHtml, /id="btn-hs-consolidate"/);
});

test("3. 6 个新工具在轨迹、审批与待办三处均映射为通俗中文并兼容点号/双下划线", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["pi.memory_forget", "清理过时记忆"],
    ["pi.memory.forget", "清理过时记忆"],
    ["pi__memory_forget", "清理过时记忆"],
    ["pi__memory__forget", "清理过时记忆"],
    ["pi.memory_reflect", "综合反思记忆"],
    ["pi.memory.reflect", "综合反思记忆"],
    ["pi__memory_reflect", "综合反思记忆"],
    ["pi__memory__reflect", "综合反思记忆"],
    ["pi.org.manage", "管理小组与成员"],
    ["pi__org__manage", "管理小组与成员"],
    ["pi.routine.manage", "管理定时任务"],
    ["pi__routine__manage", "管理定时任务"],
    ["pi.app.manage", "管理 PiOS 配置"],
    ["pi__app__manage", "管理 PiOS 配置"],
    ["pi.stage.present", "推送工作台视图"],
    ["pi__stage__present", "推送工作台视图"],
  ];
  for (const [tool, expected] of cases) {
    assert.equal(formatToolDisplayName(tool), expected, `tool-trace-format failed for ${tool}`);
    assert.equal(formatToolDetailText(tool), expected, `formatToolDetailText failed for ${tool}`);
    assert.equal(api.formatApprovalLabel(tool), expected, `ChatApprovalInline failed for ${tool}`);
    assert.equal(formatPendingChatActionLabel(tool), expected, `pending-inbox-format failed for ${tool}`);
  }
  assert.equal(api.formatApprovalLabel("pi.memory_remember"), "记录长期规矩或偏好");
  assert.equal(formatPendingChatActionLabel("pi.memory_remember"), "记录长期规矩或偏好");
  assert.equal(api.formatApprovalLabel("mcp__github__search"), "调用已登记的外部扩展");
  assert.equal(formatPendingChatActionLabel("mcp__github__search"), "调用已登记的外部扩展");
});

test("4. 前端改动文件行数上限、类型与样式零违规守卫", () => {
  const touched = [
    "src/api/types.ts",
    "src/api/host-learning.ts",
    "src/api/demo-learning.ts",
    "src/api/demo-transport.ts",
    "src/api/host-hindsight.ts",
    "src/api/hindsight-format.ts",
    "src/api/demo-hindsight.ts",
    "src/api/tool-trace-format.ts",
    "src/api/pending-inbox-format.ts",
    "src/state/useLearningActions.ts",
    "src/state/useHindsightActions.ts",
    "src/components/DepartmentMemoryCard.tsx",
    "src/components/GrowthView.tsx",
    "src/components/SettingsHindsightCard.tsx",
    "src/components/SettingsWorkbench.tsx",
    "src/components/SettingsMemoryPanel.tsx",
    "src/components/ChatApprovalInline.tsx",
    "src/App.tsx",
    "src/styles/learning.css",
  ];
  const forbiddenHtmlAttr = ["dangerously", "SetInnerHTML"].join("");
  for (const rel of touched) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    const lines = (src.endsWith("\n") ? src.slice(0, -1) : src).split("\n").length;
    const cap = rel === "src/App.tsx" ? 580 : 600;
    assert.ok(lines <= cap, `${rel} exceeds ${cap} lines (${lines})`);
    assert.doesNotMatch(src, /<select\b/, `${rel} must not use native <select>`);
    assert.equal(src.includes(forbiddenHtmlAttr), false, `${rel} must not inject raw HTML`);
    if (rel.endsWith(".css")) {
      assert.deepEqual(scanCssMotionViolations(src, rel), [], `${rel} violates zero-reflow motion guard`);
    }
  }
});

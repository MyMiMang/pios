import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, DepartmentId, DepartmentMemoryView, DepartmentView, Id, MemoryId, MissionId,
  ModelPick, RoleId, RoleView, TaskId, UtcMillis, VersionId, WorktreeDiffView, WorktreeMergeView,
  WorktreeSummary,
} from "@pios/contracts";
import { formatDepartmentMemorySource } from "../apps/console/src/api/learning-format.ts";
import {
  describeWorktreeMergeResult, formatWorktreeStatus, parseUnifiedDiffLines,
} from "../apps/console/src/api/worktree-format.ts";

interface Wave2HarnessApi {
  readonly renderWorktreePanel: (opts: {
    readonly worktrees: readonly WorktreeSummary[];
    readonly initialDiffByTask?: Readonly<Record<string, WorktreeDiffView>>;
    readonly initialMergeNoticeByTask?: Readonly<Record<string, WorktreeMergeView>>;
    readonly initialConfirmRollbackTaskId?: TaskId | null;
  }) => string;
  readonly renderDeptMemoryCard: (opts: {
    readonly departments: readonly DepartmentView[];
    readonly initialItems?: readonly DepartmentMemoryView[];
    readonly initialLoaded?: boolean;
    readonly initialConfirmRevokeId?: MemoryId | null;
  }) => string;
  readonly renderSettingsMemoryPanel: (departments: readonly DepartmentView[]) => string;
  readonly renderGrowthDeptMemoryTab: (departments: readonly DepartmentView[]) => string;
  readonly verifyHostTransportCalls: () => Promise<{
    readonly commands: readonly Readonly<Record<string, unknown>>[];
    readonly demoCycle: { readonly initialMerged: boolean; readonly diffFiles: number; readonly afterMerge: boolean; readonly afterRollback: boolean };
  }>;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-phase4-git-dept-memory-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createHostTransport } from "/src/api/client.ts";
import { createDemoCoordination } from "/src/api/coordination-client.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { DepartmentMemoryCard } from "/src/components/DepartmentMemoryCard.tsx";
import { GrowthView } from "/src/components/GrowthView.tsx";
import { SettingsMemoryPanel } from "/src/components/SettingsMemoryPanel.tsx";
import { WorktreeGitPanel } from "/src/components/WorktreeGitPanel.tsx";

const noop = () => {}, noopNull = async () => null, noopList = async () => [], noopBool = async () => true;

export const renderWorktreePanel = ({ worktrees, initialDiffByTask, initialMergeNoticeByTask, initialConfirmRollbackTaskId = null }) =>
  renderToStaticMarkup(createElement(WorktreeGitPanel, {
    worktrees, busyTaskId: null, onRefresh: noopList, onLoadDiff: noopNull, onMerge: noopNull, onRollback: noopNull,
    initialDiffByTask, initialMergeNoticeByTask, initialConfirmRollbackTaskId,
  }));

export const renderDeptMemoryCard = ({ departments, initialItems, initialLoaded = true, initialConfirmRevokeId = null }) =>
  renderToStaticMarkup(createElement(DepartmentMemoryCard, {
    departments, memorySyncSeq: 0, onListMemories: noopNull, onRevokeMemory: noopBool,
    initialItems, initialLoaded, initialConfirmRevokeId,
  }));

export const renderSettingsMemoryPanel = (departments) => renderToStaticMarkup(createElement(SettingsMemoryPanel, {
  isDemo: false,
  settings: { agyActive: "", agyAccounts: [], proxyOn: false, proxyText: "", builtinBrowser: true, assistantDesktop: false, hostControl: false, askBeforeOutbound: true, askBeforeEditFile: true, deptMemoryOn: true, sharedExpOn: true },
  privateScopes: [], memorySyncSeq: 0, memoryBusyId: null,
  hindsight: { status: null, pending: null, error: "", refresh: async () => {}, handleChanged: async () => {}, configure: async () => false, install: async () => {}, cancel: async () => {}, start: async () => {}, stop: async () => {}, rebuild: async () => {} },
  proxies: [], allowedModels: [], departments, globalMemoryCount: 3, onOpenMemoryHub: noop,
  onToggleSetting: noop, onSearchMemory: noopNull, onPromoteMemory: noopBool, onRevokeMemory: noopBool,
  onListDepartmentMemories: noopNull, onRevokeDepartmentMemory: noopBool,
}));

export const renderGrowthDeptMemoryTab = (departments) => {
  const proj = createDefaultDemoProjection();
  return renderToStaticMarkup(createElement(GrowthView, {
    isDemo: false,
    data: { ...proj, snapshot: { ...proj.snapshot, departments } },
    departments,
    memorySyncSeq: 0,
    initialTab: "departments",
    hostLearning: {
      ruleBusyId: null, proposalBusyId: null, saveRule: noopBool, toggleHostRule: async () => {},
      revokeHostMemory: noopBool, verifyProposal: async () => {}, startProposalTrial: noopBool,
      adoptProposal: async () => {}, revertProposal: async () => {}, dismissProposal: async () => {},
    },
    phase3: { evolutionEffects: [], reflectBusy: false, refreshEvolutionEffects: async () => [], runEvolutionReflect: async () => {} },
    onListDepartmentMemories: noopNull,
    onRevokeDepartmentMemory: noopBool,
    onSetLearningStatus: noop, onTestLearning: noop, onAddRule: noop, onToggleRule: noop, onDeleteRule: noop,
  }));
};

export async function verifyHostTransportCalls() {
  const commands = [];
  const invoke = async (_cmd, args) => {
    const command = args?.command ?? {};
    commands.push(command);
    if (command.kind === "worktree.list" || command.kind === "memory.department.list") return { ok: true, value: [] };
    if (command.kind === "worktree.diff") {
      return { ok: true, value: { taskId: command.taskId, missionId: "m-1", branch: "pios/task/t-1", baseCommit: "1111111", branchHead: "2222222", changedFiles: ["a.ts"], diffStat: "1 file", diff: "+ok", truncated: false, merged: false, mergeCommit: null, rollbackRef: null } };
    }
    if (command.kind === "worktree.merge") return { ok: true, value: { taskId: command.taskId, merged: true, rollbackRef: "refs/pios/rb", conflicts: [] } };
    if (command.kind === "worktree.rollback") return { ok: true, value: { taskId: command.taskId, rolledBackTo: "1111111", rollbackRef: "refs/pios/rb" } };
    if (command.kind === "memory.department.revoke") return { ok: true, value: { id: command.id, departmentId: command.departmentId, revoked: true } };
    return { ok: true, value: null };
  };
  const tr = createHostTransport(invoke);
  await tr.coordination.listWorktrees("m-1");
  await tr.coordination.diffWorktree("t-1", 4096);
  await tr.coordination.mergeWorktree("t-1");
  await tr.coordination.rollbackWorktree("t-1");
  await tr.listDepartmentMemories({ departmentId: "dept-1", query: "  发布口径 ", limit: 20 });
  await tr.listDepartmentMemories({ query: "   " });
  await tr.revokeDepartmentMemory({ id: "mem-1", departmentId: "dept-1" });

  const demoCoord = createDemoCoordination({ get: () => createDefaultDemoProjection() });
  const initialList = await demoCoord.listWorktrees();
  const firstId = initialList[0].taskId;
  const diff = await demoCoord.diffWorktree(firstId);
  await demoCoord.mergeWorktree(firstId);
  const afterMerge = (await demoCoord.listWorktrees())[0].merged;
  await demoCoord.rollbackWorktree(firstId);
  const afterRollback = (await demoCoord.listWorktrees())[0].merged;
  return { commands, demoCycle: { initialMerged: initialList[0].merged, diffFiles: diff.changedFiles.length, afterMerge, afterRollback } };
}
`;

let server: ViteDevServer;
let api: Wave2HarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
    plugins: [{ name: "console-phase4-git-dept-memory-harness", resolveId(id) { return id === virtualId ? virtualId : null; }, load(id) { return id === virtualId ? harnessSource : null; } }],
  });
  api = (await server.ssrLoadModule(virtualId)) as Wave2HarnessApi;
});
after(async () => { await server?.close(); });

const CO = "co-w2" as CompanyId;
const PICK: ModelPick = { provider: "antigravity", model: "claude-opus-4-6-thinking", thinking: "medium", fast: false };
const mkDept = (id: string, name: string): DepartmentView => {
  const deptId = id as DepartmentId, headId = `head-${id}` as RoleId, ver = `v-${headId}` as VersionId;
  const head: RoleView = {
    companyId: CO, id: headId, kind: "head", departmentId: deptId, profileHead: ver, rev: 1, status: "active",
    profile: { id: ver, roleId: headId, kind: "head", parentId: null, version: 1, authoredBy: "owner" as Id<"owner">, createdAt: 1000, title: `${name}组长`, responsibilities: [name], persona: name, modelRoute: PICK, skillRefs: [], toolCaps: [], workspaceTemplate: "head", hireReason: name },
  };
  return { id: deptId, companyId: CO, name, charter: name, kind: "standing", missionId: null, headRoleId: headId, rev: 1, lifecycle: "active", activeTasks: 0, liveRuns: 0, waiting: 0, head, specialists: [] };
};

test("1. WorktreeGitPanel 分支列表、彩色 Diff 行解析、合并冲突提示与回滚二次确认", () => {
  const emptyHtml = api.renderWorktreePanel({ worktrees: [] });
  assert.match(emptyHtml, /data-worktree-git-panel="true"/);
  assert.match(emptyHtml, /data-worktree-refresh="true"/);
  assert.match(emptyHtml, /data-worktree-empty="true"/);

  const sampleDiff = ["diff --git a/src/app.ts b/src/app.ts", "@@ -1,3 +1,4 @@", " const keep = 1;", "-const oldVal = '<script>';", "+const newVal = 2;"].join("\n");
  assert.deepEqual(parseUnifiedDiffLines(sampleDiff).map(l => l.kind), ["meta", "hunk", "ctx", "del", "add"]);
  assert.equal(formatWorktreeStatus({ merged: false, hasWorktree: true }).label, "待合入");
  assert.equal(formatWorktreeStatus({ merged: true, hasWorktree: false }).label, "已合入");
  assert.equal(formatWorktreeStatus({ merged: false, hasWorktree: false }).label, "目录已清理");
  assert.match(describeWorktreeMergeResult({ taskId: "t-1" as TaskId, merged: false, rollbackRef: null, conflicts: ["src/a.ts"], reason: "dirty_worktree_overlap" }).message, /未提交/);

  const wtPending: WorktreeSummary = { taskId: "t-pending" as TaskId, missionId: "m-1" as MissionId, missionTitle: "重构", taskTitle: "修复导航样式", departmentName: "研发小组", branch: "pios/task/t-pending", baseCommit: "aaaaaaa", repoRoot: "/repo", merged: false, mergeCommit: null, rollbackRef: null, hasWorktree: true };
  const wtMerged: WorktreeSummary = { taskId: "t-merged" as TaskId, missionId: "m-1" as MissionId, missionTitle: "重构", taskTitle: "补齐单测", departmentName: "质量小组", branch: "pios/task/t-merged", baseCommit: "aaaaaaa", repoRoot: "/repo", merged: true, mergeCommit: "bbbbbbb", rollbackRef: "refs/pios/rollback/t-merged", hasWorktree: false };
  const wtCleaned: WorktreeSummary = { ...wtPending, taskId: "t-clean" as TaskId, taskTitle: "历史分支", branch: "pios/task/t-clean", hasWorktree: false };
  const html = api.renderWorktreePanel({
    worktrees: [wtPending, wtMerged, wtCleaned],
    initialDiffByTask: { "t-pending": { taskId: wtPending.taskId, missionId: wtPending.missionId, branch: wtPending.branch, baseCommit: "aaaaaaa", branchHead: "ccccccc", changedFiles: ["src/app.ts"], diffStat: "src/app.ts | 2 +-", diff: sampleDiff, truncated: true, merged: false, mergeCommit: null, rollbackRef: null } },
    initialMergeNoticeByTask: { "t-pending": { taskId: wtPending.taskId, merged: false, rollbackRef: null, conflicts: ["src/app.ts", "src/nav.css"], reason: "dirty_worktree_overlap" } },
    initialConfirmRollbackTaskId: wtMerged.taskId,
  });

  assert.match(html, /待合入/);
  assert.match(html, /已合入/);
  assert.match(html, /目录已清理/);
  assert.match(html, /data-worktree-merge-btn="t-pending"/);
  assert.doesNotMatch(html, /data-worktree-merge-btn="t-clean"/);
  assert.match(html, /unified-diff-card/);
  assert.match(html, /udiff-line is-hunk/);
  assert.match(html, /udiff-line is-add/);
  assert.match(html, /udiff-line is-del/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /data-worktree-diff-truncated="true"/);
  assert.match(html, /data-worktree-conflict-file="src\/nav\.css"/);
  assert.match(html, /data-worktree-rollback-confirm="t-merged"/);
  assert.match(html, /确认回滚/);
});

test("2. DepartmentMemoryCard 小组筛选芯片、3 种来源中文标签、空态与撤销按钮", () => {
  assert.equal(formatDepartmentMemorySource("auto_chat").label, "对话自动沉淀");
  assert.equal(formatDepartmentMemorySource("auto_mission").label, "结项自动沉淀");
  assert.equal(formatDepartmentMemorySource("agent").label, "成员主动记下");

  const depts = [mkDept("dept-rd", "研发小组"), mkDept("dept-ops", "运营小组")];
  const emptyHtml = api.renderDeptMemoryCard({ departments: depts, initialItems: [], initialLoaded: true });
  assert.match(emptyHtml, /data-dept-memory-panel="true"/);
  assert.match(emptyHtml, /data-dept-memory-empty="true"/);
  assert.match(emptyHtml, /data-dept-memory-filter="all"/);
  assert.match(emptyHtml, /data-dept-memory-filter="dept-rd"/);
  assert.match(emptyHtml, /data-dept-memory-filter="dept-ops"/);
  assert.doesNotMatch(emptyHtml, /<select[\s>]/i);

  const mkMem = (id: string, deptId: string, sourceKind: DepartmentMemoryView["sourceKind"], title: string): DepartmentMemoryView => ({
    id: id as MemoryId, scope: { layer: "department", companyId: CO, departmentId: deptId as DepartmentId },
    title, content: `${title}的完整说明`, sourceKind, sourceId: null, enabled: true,
    createdAt: 1_700_000_000_000 as UtcMillis, updatedAt: 1_700_000_100_000 as UtcMillis,
  });
  const listHtml = api.renderDeptMemoryCard({
    departments: depts,
    initialItems: [
      mkMem("m-1", "dept-rd", "auto_chat", "提交前必跑静态检查"),
      mkMem("m-2", "dept-ops", "auto_mission", "季度复盘表格口径"),
      mkMem("m-3", "dept-rd", "agent", "接口错误统一中文提示"),
    ],
    initialConfirmRevokeId: "m-2" as MemoryId,
  });
  assert.match(listHtml, /对话自动沉淀/);
  assert.match(listHtml, /结项自动沉淀/);
  assert.match(listHtml, /成员主动记下/);
  assert.match(listHtml, /data-dept-memory-revoke-ask="m-1"/);
  assert.match(listHtml, /data-dept-memory-revoke-confirm="m-2"/);
  assert.match(listHtml, /确认撤销/);

  const settingsHtml = api.renderSettingsMemoryPanel(depts);
  assert.match(settingsHtml, /data-memory-hub-banner="true"/);
  assert.match(settingsHtml, /data-open-memory-hub="true"/);
  assert.doesNotMatch(settingsHtml, /data-host-memory-search="true"|data-dept-memory-panel="true"/);

  const hubDeptHtml = api.renderGrowthDeptMemoryTab(depts);
  assert.match(hubDeptHtml, /data-memory-hub="true"/);
  assert.match(hubDeptHtml, /data-dept-memory-panel="true"/);
});

test("3. Host transport 接线 worktree.* 与 memory.department.* 及重连刷新接线", async () => {
  const { commands, demoCycle } = await api.verifyHostTransportCalls();
  assert.deepEqual(commands, [
    { kind: "worktree.list", missionId: "m-1" },
    { kind: "worktree.diff", taskId: "t-1", maxDiffBytes: 4096 },
    { kind: "worktree.merge", taskId: "t-1" },
    { kind: "worktree.rollback", taskId: "t-1" },
    { kind: "memory.department.list", departmentId: "dept-1", query: "发布口径", limit: 20 },
    { kind: "memory.department.list" },
    { kind: "memory.department.revoke", id: "mem-1", departmentId: "dept-1" },
  ]);
  assert.deepEqual(demoCycle, { initialMerged: false, diffFiles: 1, afterMerge: true, afterRollback: false });

  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  assert.match(read("../apps/console/src/state/useConsoleApp.ts"), /coordination\.refreshWorktrees\(\)/);
  assert.match(read("../apps/console/src/state/useLearningActions.ts"), /已撤销该小组长期记忆，后续任务不再召回/);
  assert.match(read("../apps/console/src/components/OrcaInspector.tsx"), /<StageFilesList[\s\S]*worktrees=\{worktrees\}/);
  assert.match(read("../apps/console/src/components/StageFilesList.tsx"), /<WorktreeGitPanel[\s\S]*onRollback=/);
  assert.match(read("../apps/console/src/App.tsx"), /onListDepartmentMemories=\{app\.learning\.listDepartmentMemories\}/);
  assert.match(read("../apps/console/src/App.tsx"), /worktrees=\{app\.coordination\}/);
});

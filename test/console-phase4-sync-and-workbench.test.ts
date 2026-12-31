import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ArtifactId, ArtifactSummary, CompanyId, ConsoleSnapshot, DepartmentId, DepartmentView, Id,
  InboxMessage, IncidentId, MessageId, Mission, MissionId, MissionTree, ModelPick, RoleId, RoleView,
  Run, RunHeartbeatRecord, RunId, SegmentId, Task, TaskId, VersionId,
} from "@pios/contracts";
import type { WorkbenchTab } from "../apps/console/src/api/workbench-tabs.ts";
import { createSyncCoalescer, isTerminalMessageResult } from "../apps/console/src/api/host-sync-coalescer.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";

interface Phase4HarnessApi {
  readonly runTransportCacheAndConcurrencyCheck: () => Promise<{
    readonly maxConcurrent: number; readonly firstLowFreqCount: number; readonly secondLowFreqCount: number;
    readonly afterInvalidateLowFreqCount: number; readonly secondMsgResultCalls: number;
    readonly secondCompletedTreeCalls: number; readonly fullSyncCompletedTreeCalls: number;
  }>;
  readonly classifyStreamRecovery: (o: { bootChanged: boolean; reconnected: boolean; gap: boolean }) => string | null;
  readonly renderInspectorScene: (
    data: ConsoleProjection,
    opts?: { readonly workbenchTab?: WorkbenchTab; readonly selectedRoleId?: RoleId | null },
  ) => string;
  readonly renderSidebar: (data: ConsoleProjection) => string;
  readonly renderSidebarSearch: (data: ConsoleProjection, query: string) => string;
  readonly renderChatView: (data: ConsoleProjection) => string;
  readonly renderAgentChat: (data: ConsoleProjection, role: RoleView, dept: DepartmentView) => string;
  readonly renderRoutines: (opts: { withChannel: boolean; formOpen: boolean }) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-phase4-sync-workbench-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { createHostTransport } from "/src/api/client.ts";
import { emptyHostSnapshot } from "/src/api/host-projection.ts";
import { ChatView } from "/src/components/ChatView.tsx";
import { DepartmentAgentChat } from "/src/components/DepartmentAgentChat.tsx";
import { OrcaInspector } from "/src/components/OrcaInspector.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";
import { computeSidebarSearchHits, OrcaSidebarSearchResults } from "/src/components/OrcaSidebarSearchResults.tsx";
import { RoutinesSection } from "/src/components/RoutinesSection.tsx";
import { classifyStreamRecovery } from "/src/state/useHostLiveSync.ts";

export { classifyStreamRecovery };
const noop = () => {}, noopAsync = async () => false;
const makePiSession = () => ({
  segments: [{ id: "seg-1", title: "春季发布", active: true, messageCount: 2, updatedAt: Date.now(), lastPreview: "好的" }],
  segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [], approvalBusyId: null,
  refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync, renameSegment: noopAsync,
  removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync, abortActiveRun: noopAsync,
  refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
});
const makePhase3 = (extChannels = []) => ({
  routines: [], routineBusyKey: null, refreshRoutines: async () => [], saveRoutine: async () => ({ ok: false, message: "" }),
  toggleRoutine: noopAsync, removeRoutine: noopAsync, runRoutineNow: noopAsync, voiceConfig: null, voiceBusyKey: null,
  speakingId: null, refreshVoiceConfig: async () => null, saveVoiceConfig: async () => ({ ok: false, message: "" }),
  speakText: noopAsync, stopAudio: noop, transcribeAudio: async () => null, extChannels, channelBusyKey: null,
  refreshExtChannels: async () => [], saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noopAsync,
  testExtChannel: async () => null, sendExtChannelMessage: noopAsync, vaultEntries: [], vaultBusyKey: null,
  refreshVaultEntries: async () => [], saveVaultEntry: async () => ({ ok: false, message: "" }), removeVaultEntry: noopAsync,
  testVaultEntry: async () => ({ ok: false, message: "" }), evolutionEffects: [], reflectBusy: false,
  refreshEvolutionEffects: async () => [], runEvolutionReflect: async () => {}, directTurns: [],
  directSendingKeys: new Set(), sendDirectRoleMessage: noopAsync,
});
const desktop = {
  status: null, pending: null, uncertain: false, error: "", screen: 0, demo: true, autoStart: false, autoStartBusy: false,
  run: async () => {}, refresh: async () => {}, handleChanged: async () => {}, setAutoStart: async () => {},
  view: async () => { throw new Error("unused"); },
};

export async function runTransportCacheAndConcurrencyCheck() {
  let now = 100_000, inFlight = 0, maxConcurrent = 0;
  const counts = {}, baseSnap = emptyHostSnapshot();
  const policy = { builtinBrowser: true, assistantDesktop: false, hostControl: false, askBeforeOutbound: true, askBeforeEditFile: true, rev: 1, conflictWarning: "" };
  const snap = {
    ...baseSnap,
    messages: [{ id: "msg-term", clientId: "c1", requestHash: "h1", segmentId: baseSnap.company.segmentId, ephemeral: false, replyToId: null, targetMissionId: null, targetEpoch: null, executiveRoleVersionId: baseSnap.executive.profileHead, executiveModelSnapshot: baseSnap.executive.profile.modelRoute, content: "hi", attachments: [], createdAt: 1000 }],
    completedMissions: [{ id: "m-done", depth: 0, companyId: baseSnap.company.id, executiveRoleId: baseSnap.executive.id, sourceMessageId: "msg-term", title: "已完成项目", goal: "g", acceptance: [], hardConstraints: [], rev: 2, epoch: 1, controlState: "completed", resultArtifactId: "a-done" }],
  };
  const invoke = async (_cmd, args) => {
    const kind = args?.command?.kind ?? "unknown";
    counts[kind] = (counts[kind] ?? 0) + 1;
    inFlight += 1;
    if (inFlight > maxConcurrent) maxConcurrent = inFlight;
    await new Promise(r => setTimeout(r, 8));
    inFlight -= 1;
    const ok = (value) => ({ ok: true, value });
    if (kind === "runtime.view") return ok({ revision: 1, channels: [], accounts: [], proxies: [] });
    if (kind === "cli.status") return ok({ channels: [] });
    if (kind === "tools.policy.get") return ok(policy);
    if (kind === "tools.capabilities") return ok({ builtinBrowser: { state: "available" }, assistantDesktop: { state: "unavailable" }, hostControl: { state: "unavailable" } });
    if (kind === "host.driver.status") return ok({ supported: true, installed: false, operation: null });
    if (kind === "import.list" || kind === "skills.list" || kind === "mcp.list" || kind === "artifact.list") return ok([]);
    if (kind === "skills.catalog") return ok({ skills: [], sources: [] });
    if (kind === "console.snapshot") return ok(snap);
    if (kind === "rule.list") return ok({ rulesEpoch: 1, rules: [] });
    if (kind === "evolution.list") return ok({ proposals: [], evidence: [] });
    if (kind === "scene.list") return ok({ scenes: [], policy });
    if (kind === "mission.tree") return ok({ root: snap.completedMissions[0], tasks: [], dependencies: [], runs: [], outputs: [], approvals: [], artifacts: [], cursor: 1, incidents: [], heartbeats: [], unresolvedEffects: [], reviews: [] });
    if (kind === "message.result") return ok({ runs: [{ id: "r1", state: "succeeded", createdAt: 1000 }], outputs: [] });
    return ok(null);
  };
  const lowFreqSum = () => ["tools.capabilities", "host.driver.status", "skills.list", "skills.catalog", "mcp.list"].reduce((s, k) => s + (counts[k] ?? 0), 0);
  const tr = createHostTransport(invoke, { now: () => now, lowFreqTtlMs: 15_000 });
  await tr.load();
  const firstLowFreqCount = lowFreqSum(), msgBefore = counts["message.result"] ?? 0, treeBefore = counts["mission.tree"] ?? 0;
  now += 2000;
  await tr.load();
  const secondLowFreqCount = lowFreqSum() - firstLowFreqCount;
  const secondMsgResultCalls = (counts["message.result"] ?? 0) - msgBefore;
  const secondCompletedTreeCalls = (counts["mission.tree"] ?? 0) - treeBefore;
  tr.invalidateToolsCache();
  await tr.load();
  const afterInvalidateLowFreqCount = lowFreqSum() - firstLowFreqCount;
  const treeBeforeFull = counts["mission.tree"] ?? 0;
  await tr.forceFullSync();
  return { maxConcurrent, firstLowFreqCount, secondLowFreqCount, afterInvalidateLowFreqCount, secondMsgResultCalls, secondCompletedTreeCalls, fullSyncCompletedTreeCalls: (counts["mission.tree"] ?? 0) - treeBeforeFull };
}

export const renderInspectorScene = (data, opts = {}) => renderToStaticMarkup(createElement(OrcaInspector, {
  open: true, activeTab: "scene", onChangeTab: noop, isDemo: false, fullAccessEnabled: true, data, channels: CHANNEL_CATALOG,
  desktop, proxies: [], piSession: makePiSession(), workbenchTab: opts.workbenchTab ?? { id: "chat:main", kind: "main", title: "派司" },
  selectedRoleId: opts.selectedRoleId ?? null, brainModel: data.snapshot.executive.profile.modelRoute, workspaceDir: "/Users/boss/pios",
  browserBusyRunId: null, browserReleaseNotice: null, onSelectRole: noop, onOpenArtifactSplit: noop, onOpenImportSplit: noop,
  onOpenAllFiles: noop, onRespondApproval: noop, onConfirmEffects: noop, onPauseMission: noop, onResumeMission: noop,
  onCancelMission: noop, onGoFiles: noop, onOpenDesktopSettings: noop, onSelectExecutiveModel: noop, onSelectBrainModel: noop,
  onSelectRoleModel: noop, onOpenCreateDept: noop, onOpenHire: noop, onOpenEditRole: noop, onOpenRetireRole: noop,
  onOpenArchiveDept: noop, onHostTakeover: noop, onHostRelease: noop,
}));
export const renderSidebar = (data) => renderToStaticMarkup(createElement(OrcaSidebar, {
  open: true, data, cliStatus: null, channels: CHANNEL_CATALOG, piSession: makePiSession(), workProgress: [],
  dismissedWorkKeys: new Set(), activeTabId: "chat:main", resolvedTheme: "dark", pendingCount: 0, routinesCount: 2,
  pendingLearnCount: 0, onSelectMain: noop, onSelectBrain: noop, onSelectRole: noop, onOpenPending: noop,
  onOpenAutomation: noop, onOpenGrowth: noop, onOpenFiles: noop, onOpenArtifactSplit: noop, onOpenImportSplit: noop,
  onOpenCreateDept: noop, onCancelAsyncTask: async () => {}, onToggleTheme: noop, onOpenSettings: noop, onRefreshQuota: noop,
}));
export const renderSidebarSearch = (data, query) => {
  const hits = computeSidebarSearchHits({ queryText: query, segments: makePiSession().segments, chat: data.chat, artifacts: data.artifacts, importedFiles: data.importedFiles, fileDetails: data.fileDetails });
  return renderToStaticMarkup(createElement(OrcaSidebarSearchResults, { queryText: query, hits, matchedDeptCount: 0, activeSegmentTitle: "春季发布", onSelectMain: noop, onOpenFiles: noop, onOpenArtifactSplit: noop, onOpenImportSplit: noop }));
};
export const renderChatView = (data) => renderToStaticMarkup(createElement(ChatView, {
  isDemo: false, data, onOpenDesktop: noop, activeStreams: [], piSession: makePiSession(), phase3: makePhase3(),
  channels: CHANNEL_CATALOG, prompts: [], replyMissionId: null, importBusyKey: null, onSelectExecutiveModel: noop,
  onSend: async () => true, onImportLocalFile: async () => null, onRemoveImport: noopAsync, onPreviewImport: noop,
  onTurnTopic: noop, onPauseMission: noop, onResumeMission: noop, onCancelMission: noop, onConfirmEffects: noop,
  onRespondApproval: noop, onPeekSpecialist: noop, onGoFiles: noop, onSetReplyMission: noop, onOpenModelSettings: noop,
  onOpenBrowserTakeover: noop, onShowToast: noop,
}));
export const renderAgentChat = (data, role, dept) => renderToStaticMarkup(createElement(DepartmentAgentChat, {
  mode: "role", role, displayName: role.profile.title, modelLabel: "Claude", departmentArchived: false,
  department: dept, snapshot: data.snapshot, streams: [], scene: data.scenes[role.id] ?? null, phase3: makePhase3(), onOpenBrowserTakeover: noop,
}));
export const renderRoutines = ({ withChannel, formOpen }) => renderToStaticMarkup(createElement(RoutinesSection, {
  phase3: makePhase3(withChannel ? [{ id: "ch-1", kind: "feishu", name: "飞书群", enabled: true, lastTestOk: true }] : []),
  roleOptions: [], onOpenExtChannels: noop, defaultFormOpen: formOpen,
}));
`;

let server: ViteDevServer;
let api: Phase4HarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
    plugins: [{ name: "console-phase4-sync-workbench-harness", resolveId(id) { return id === virtualId ? virtualId : null; }, load(id) { return id === virtualId ? harnessSource : null; } }],
  });
  api = (await server.ssrLoadModule(virtualId)) as Phase4HarnessApi;
});
after(async () => { await server?.close(); });

const PICK: ModelPick = { provider: "antigravity", model: "claude-opus-4-6-thinking", thinking: "medium", fast: false };
const CO = "co-p4" as CompanyId, SEG = "seg-p4" as SegmentId, EXEC_ID = "role-exec" as RoleId;
const DEPT_ID = "dept-growth" as DepartmentId, HEAD_ID = "role-head" as RoleId, SP_ID = "role-sp" as RoleId;

function makeFixtureData(): { readonly data: ConsoleProjection; readonly dept: DepartmentView; readonly sp: RoleView } {
  const mkRole = (id: RoleId, kind: "head" | "specialist", title: string): RoleView => ({
    companyId: CO, id, kind, departmentId: DEPT_ID, profileHead: `v-${id}` as VersionId, rev: 1, status: "active",
    profile: { id: `v-${id}` as VersionId, roleId: id, kind, parentId: null, version: 1, authoredBy: "owner" as Id<"owner">, createdAt: 1000, title, responsibilities: [title], persona: title, modelRoute: PICK, skillRefs: [], toolCaps: [], workspaceTemplate: kind, hireReason: title },
  });
  const head = mkRole(HEAD_ID, "head", "增长组长"), sp = mkRole(SP_ID, "specialist", "网页调研专员");
  const dept: DepartmentView = { id: DEPT_ID, companyId: CO, name: "增长调研组", charter: "竞品调研", kind: "standing", missionId: null, headRoleId: HEAD_ID, rev: 1, lifecycle: "active", activeTasks: 2, liveRuns: 1, waiting: 0, head, specialists: [sp] };
  const mActive: Mission = { id: "m-other-topic" as MissionId, depth: 0, companyId: CO, executiveRoleId: EXEC_ID, sourceMessageId: "msg-other" as MessageId, title: "竞品定价跨话题调研", goal: "调研", acceptance: [], hardConstraints: [], rev: 1, epoch: 1, controlState: "active", resultArtifactId: null };
  const mDone: Mission = { id: "m-done-1" as MissionId, depth: 0, companyId: CO, executiveRoleId: EXEC_ID, sourceMessageId: "msg-old" as MessageId, title: "首轮复盘报告", goal: "复盘", acceptance: [], hardConstraints: [], rev: 1, epoch: 1, controlState: "completed", resultArtifactId: "art-rep" as ArtifactId };
  const mkTask = (id: TaskId, state: Task["state"]): Task => ({
    id, missionId: mActive.id, parentTaskId: "t-h" as TaskId, departmentId: DEPT_ID, ownerRoleId: SP_ID, effectiveOwnerRoleId: SP_ID,
    assignedByRunId: "r-a" as RunId, depth: 2, spec: { title: "抓取页面", instructions: "抓取", hardConstraints: [] },
    criteriaIds: [], rev: 1, resultArtifactId: null, reviewNote: null, state,
  });
  const tasks = [mkTask("t-1" as TaskId, "passed"), mkTask("t-2" as TaskId, "running")];
  const art: ArtifactSummary = { id: "art-rep" as ArtifactId, missionId: mDone.id, taskId: null, runId: "r-art" as RunId, logicalId: "asset-1" as Id<"asset">, version: 2, parentArtifactId: null, title: "季度预算对比表.md", kind: "deliverable", mediaType: "text/markdown", contentHash: "sha256:x", sizeBytes: 1024, checks: [], verificationLevel: "peer_reviewed", createdAt: 2000 };
  const base = emptyHostSnapshot();
  const snap: ConsoleSnapshot = {
    ...base, company: { ...base.company, id: CO, executiveRoleId: EXEC_ID, segmentId: SEG },
    departments: [dept], missions: [mActive], completedMissions: [mDone], tasks, recent: [art],
    messages: [{ id: "msg-cur" as MessageId, clientId: "c-cur", requestHash: "h-cur", segmentId: SEG, ephemeral: false, replyToId: null, targetMissionId: null, targetEpoch: null, executiveRoleVersionId: base.executive.profileHead, executiveModelSnapshot: PICK, content: "请核对春季发布会预算明细", attachments: [], createdAt: 3000 } satisfies InboxMessage],
  };
  const activeTree: MissionTree = { root: mActive, tasks, dependencies: [], runs: [], outputs: [], approvals: [], artifacts: [], cursor: 5, incidents: [], heartbeats: [], unresolvedEffects: [], reviews: [] };
  const data = projectHostSnapshot({
    initialized: true, snapshot: snap, runtimeView: null, cliStatus: null, toolPolicy: null, toolCapabilities: null, hostDriverStatus: null,
    importedFiles: [{ id: "imp-1", name: "客户需求清单.pdf", mediaType: "application/pdf", sizeBytes: 2048, sha256: "abc", isText: false, createdAt: 1000 }],
    skills: [], skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null,
    workerScenes: [{ runId: "r-w" as RunId, missionId: mActive.id, missionEpoch: 1, taskId: "t-2" as TaskId, roleId: SP_ID, roleTitle: sp.profile.title, model: PICK, state: "running", step: "browser", awaitingTakeover: true, lastTool: null, screenshotIndex: 1, browser: { runId: "r-w" as RunId, missionId: mActive.id, state: "takeover_requested", currentUrl: "https://example.com", title: "验证页", takeoverReason: "captcha", updatedAt: 1000 } }],
    releasedSummaries: {}, artifacts: [art], missionTrees: { [mActive.id]: activeTree }, completedTrees: {}, messageResults: {},
  });
  return { data, dept, sp };
}

test("1. IPC 并发降载、15s 低频缓存与失效、单飞防抖合并", async () => {
  const res = await api.runTransportCacheAndConcurrencyCheck();
  assert.ok(res.maxConcurrent >= 4, `expected concurrent wave >= 4, got ${res.maxConcurrent}`);
  assert.equal(res.firstLowFreqCount, 5);
  assert.equal(res.secondLowFreqCount, 0, "TTL 内常规同步应跳过 5 个低频接口");
  assert.equal(res.secondMsgResultCalls, 0, "终态 messageResult 不重复拉取");
  assert.equal(res.secondCompletedTreeCalls, 0, "已缓存 completedTree 不重复拉取");
  assert.equal(res.afterInvalidateLowFreqCount, 5, "失效后强制重拉低频接口");
  assert.equal(res.fullSyncCompletedTreeCalls, 1, "forceFullSync 穿透 completedTree 缓存");

  assert.equal(isTerminalMessageResult({ runs: [], outputs: [] }), false);
  const runs: boolean[] = [];
  let gateResolve!: () => void;
  const coalescer = createSyncCoalescer<number>(async ({ full }) => {
    runs.push(full);
    if (runs.length === 1) await new Promise<void>(r => { gateResolve = r; });
    return runs.length;
  });
  const p1 = coalescer.run(), p2 = coalescer.run(), p3 = coalescer.run({ full: true }), p4 = coalescer.run();
  gateResolve();
  assert.deepEqual(await Promise.all([p1, p2, p3, p4]), [1, 2, 2, 2]);
  assert.deepEqual(runs, [false, true], "并发合并至多 1 次 trailing 且保留 full:true");
});

test("2. 断线/重启全量重同步判定、游标同步与源码接线", () => {
  assert.equal(api.classifyStreamRecovery({ bootChanged: true, reconnected: false, gap: false }), "boot");
  assert.equal(api.classifyStreamRecovery({ bootChanged: false, reconnected: true, gap: false }), "reconnect");
  assert.equal(api.classifyStreamRecovery({ bootChanged: false, reconnected: false, gap: true }), "gap");
  assert.equal(api.classifyStreamRecovery({ bootChanged: false, reconnected: false, gap: false }), null);

  const liveSrc = readFileSync(fileURLToPath(new URL("../apps/console/src/state/useHostLiveSync.ts", import.meta.url)), "utf8");
  const resyncSrc = readFileSync(fileURLToPath(new URL("../apps/console/src/state/useResyncHandlers.ts", import.meta.url)), "utf8");
  const appHookSrc = readFileSync(fileURLToPath(new URL("../apps/console/src/state/useConsoleApp.ts", import.meta.url)), "utf8");
  assert.match(liveSrc, /eventCursorRef\.current = nextCursor/);
  assert.match(liveSrc, /shouldRunFullResync/);
  assert.match(resyncSrc, /后台服务已重连，工作台状态已同步/);
  assert.match(resyncSrc, /coordination\.workProgress[\s\S]*phase3\.routines/);
  assert.match(appHookSrc, /useResyncHandlers/);
  assert.match(appHookSrc, /coordination\.refreshWorkProgress[\s\S]*phase3\.refreshRoutines/);
});

test("3-6. 跨话题进度板、浏览器接管横幅、侧栏文件搜索、改版跳转与定时任务引导", () => {
  const { data, dept, sp } = makeFixtureData();

  const inspHtml = api.renderInspectorScene(data);
  assert.match(inspHtml, /data-global-missions-board="true"/);
  assert.match(inspHtml, /竞品定价跨话题调研/);
  assert.match(inspHtml, /增长调研组/);
  assert.match(inspHtml, /未结项 · 1\/2/);
  assert.match(inspHtml, /data-global-mission-peek="m-other-topic"/);
  assert.match(inspHtml, /data-global-mission-files="m-done-1"/);
  assert.doesNotMatch(inspHtml, /已顺利完成，最终成品已放到「文件」里|当前有 \d+ 个执行步骤正在推进中/);
  // Idle non-running cross-topic mission is kept out of the sidebar to prevent clutter; truly running missions stay visible.
  assert.doesNotMatch(api.renderSidebar(data), /data-sidebar-global-mission="m-other-topic"/);
  const activeRunForSidebar: Run = {
    id: "r-side-active" as RunId, target: { kind: "task", taskId: "t-2" as TaskId }, targetRev: 1,
    missionId: "m-other-topic" as MissionId, missionEpoch: 1, roleId: SP_ID, roleVersionId: sp.profileHead,
    attempt: 1, execSessionId: "s-side" as Id<"session">, workspace: "w-side" as Id<"workspace">,
    modelSnapshot: PICK, state: "running", checkpoint: null, pendingUnknownEffects: [],
    reconciliation: null, failureKey: null, consecutiveFailures: 0, createdAt: 4000,
  };
  const runningSidebarData: ConsoleProjection = {
    ...data,
    snapshot: { ...data.snapshot, running: [activeRunForSidebar] },
  };
  assert.match(api.renderSidebar(runningSidebarData), /data-sidebar-global-mission="m-other-topic"/);

  const chatHtml = api.renderChatView(data);
  assert.match(chatHtml, /data-chat-takeover-banner="true"/);
  assert.match(chatHtml, /网页调研专员/);
  assert.match(chatHtml, /需要完成验证码/);
  assert.match(chatHtml, /data-chat-takeover-btn="role-sp"/);
  assert.match(api.renderAgentChat(data, sp, dept), /data-chat-takeover-banner="true"/);

  const searchFileHtml = api.renderSidebarSearch(data, "预算");
  assert.match(searchFileHtml, /data-sidebar-search-chat-hit="true"/);
  assert.match(searchFileHtml, /data-sidebar-search-artifact="art-rep"/);
  assert.match(api.renderSidebarSearch(data, "需求清单"), /data-sidebar-search-import="imp-1"/);
  assert.match(api.renderSidebarSearch(data, "根本不存在关键词xyz"), /data-sidebar-search-empty="true"/);

  const routineEmptyHtml = api.renderRoutines({ withChannel: false, formOpen: true });
  assert.match(routineEmptyHtml, /data-routine-ext-channel-guide="true"/);
  assert.match(routineEmptyHtml, /data-routine-open-ext-channels="true"/);
  assert.doesNotMatch(api.renderRoutines({ withChannel: true, formOpen: true }), /data-routine-ext-channel-guide="true"/);

  const appSrc = readFileSync(fileURLToPath(new URL("../apps/console/src/App.tsx", import.meta.url)), "utf8");
  const phase3Src = readFileSync(fileURLToPath(new URL("../apps/console/src/state/usePhase3Actions.ts", import.meta.url)), "utf8");
  assert.match(appSrc, /requestRevision\(id, txt\)\.then\(ok => \{\s*if \(ok\) ws\.openTab\(MAIN_CHAT_TAB\);/);
  assert.match(appSrc, /onOpenArtifactSplit=\{handleOpenArtifactSplit\}\s+onOpenImportSplit=\{handleOpenImportSplit\}/);
  assert.match(phase3Src, /refreshRoutines\(\)[\s\S]*refreshExtChannels\(\)/);
});

test("7. 右侧现场栏合并去重：隐藏 0 值方盒、去废话句、心跳融入项目行与按需紧凑监管", () => {
  const { data, sp } = makeFixtureData();
  const baseTree = data.missionTrees["m-other-topic"]!;
  const liveRun: Run = {
    id: "r-live-sp" as RunId,
    target: { kind: "task", taskId: "t-2" as TaskId },
    targetRev: 1,
    missionId: "m-other-topic" as MissionId,
    missionEpoch: 1,
    roleId: SP_ID,
    roleVersionId: sp.profileHead,
    attempt: 1,
    execSessionId: "sess-sp" as Id<"session">,
    workspace: "ws-sp" as Id<"workspace">,
    modelSnapshot: PICK,
    state: "running",
    checkpoint: null,
    pendingUnknownEffects: [],
    reconciliation: null,
    failureKey: null,
    consecutiveFailures: 0,
    createdAt: 4000,
  };
  const standaloneRun: Run = {
    ...liveRun,
    id: "r-chat-front" as RunId,
    target: { kind: "chat", messageId: "msg-cur" as MessageId },
    missionId: null,
    missionEpoch: null,
    roleId: EXEC_ID,
    execSessionId: "sess-exec" as Id<"session">,
    workspace: "ws-exec" as Id<"workspace">,
  };
  const liveHb: RunHeartbeatRecord = {
    runId: liveRun.id,
    missionId: "m-other-topic" as MissionId,
    taskId: "t-2" as TaskId,
    roleId: SP_ID,
    phase: "thinking",
    detail: "核对多账号额度",
    lastHeartbeatAt: 4500,
    updatedAt: 4500,
  };

  const liveData: ConsoleProjection = {
    ...data,
    snapshot: { ...data.snapshot, running: [liveRun, standaloneRun] },
    missionNotes: {
      ...data.missionNotes,
      "m-other-topic": {
        missionId: "m-other-topic" as MissionId,
        latestUpdate: "当前有 1 个执行步骤正在推进中。",
        updatedAt: "02:00",
        gmSnapshotLabel: "派司",
      },
      "m-done-1": {
        missionId: "m-done-1" as MissionId,
        latestUpdate: "已顺利完成，最终成品已放到「文件」里。",
        updatedAt: "01:55",
        gmSnapshotLabel: "派司",
      },
    },
    missionTrees: {
      "m-other-topic": {
        ...baseTree,
        runs: [liveRun],
        heartbeats: [liveHb],
      },
    },
  };

  // Non-role tab with stale selectedRoleId: no duplicate 实时运行态势 card, heartbeat merged into mission row, 0-value alerts omitted
  const mainHtml = api.renderInspectorScene(liveData, { selectedRoleId: SP_ID });
  assert.match(mainHtml, /data-org-cockpit="true"/);
  assert.match(mainHtml, /data-cockpit-metric="depts"/);
  assert.match(mainHtml, /data-cockpit-metric="members"/);
  assert.match(mainHtml, /data-cockpit-metric="heartbeats"/);
  assert.doesNotMatch(mainHtml, /data-cockpit-metric="(reassigned|incidents|owner)"/);
  assert.doesNotMatch(mainHtml, /cockpit-metrics-grid|活跃小组|在岗成员|改派任务|未解决异常/);
  assert.match(mainHtml, /data-cockpit-alerts="true"/);
  assert.match(mainHtml, /data-cockpit-alert-role="role-sp"/);
  assert.match(mainHtml, /data-global-standalone-live="true"/);
  assert.match(mainHtml, /data-mission-live-heartbeat="thinking"/);
  assert.match(mainHtml, /网页调研专员 思考中/);
  assert.doesNotMatch(mainHtml, /data-role-supervision="true"|实时运行态势/);
  assert.doesNotMatch(mainHtml, /当前有 1 个执行步骤正在推进中|已顺利完成，最终成品已放到「文件」里|看看现场/);
  assert.doesNotMatch(mainHtml, /<select\b|dangerouslySetInnerHTML/);

  // Role tab shows compact hairline supervision panel with task attributes preserved
  const roleTabHtml = api.renderInspectorScene(liveData, {
    workbenchTab: { id: `role:${SP_ID}`, kind: "role", roleId: SP_ID, title: sp.profile.title },
    selectedRoleId: SP_ID,
  });
  assert.match(roleTabHtml, /sup-role-panel is-compact/);
  assert.match(roleTabHtml, /data-role-supervision="true"/);
  assert.match(roleTabHtml, /data-supervision-task="t-2"/);
  assert.match(roleTabHtml, /data-effective-owner="role-sp"/);
  assert.doesNotMatch(roleTabHtml, /实时运行态势/);

  // Active incident on non-role tab still surfaces compact supervision incidents & non-zero incident badge,
  // and genuine contextual mission notes (non-boilerplate) are preserved
  const incData: ConsoleProjection = {
    ...liveData,
    missionNotes: {
      ...liveData.missionNotes,
      "m-other-topic": {
        missionId: "m-other-topic" as MissionId,
        latestUpdate: "上游额度接口返回限流，正在等待组长重排。",
        updatedAt: "02:01",
        gmSnapshotLabel: "派司",
      },
    },
    missionTrees: {
      "m-other-topic": {
        ...liveData.missionTrees["m-other-topic"]!,
        incidents: [{
          id: "inc-1" as IncidentId,
          missionId: "m-other-topic" as MissionId,
          taskId: "t-2" as TaskId,
          runId: liveRun.id,
          ownerRoleId: SP_ID,
          supervisorRoleId: HEAD_ID,
          kind: "timeout",
          severity: "warning",
          failureKey: "timeout",
          detail: { reason: "上游接口超时" },
          state: "open",
          escalatedTo: null,
          resolutionNote: "上游接口超时重试中",
          createdAt: 4600,
          updatedAt: 4600,
          resolvedAt: null,
        }],
      },
    },
  };
  const incHtml = api.renderInspectorScene(incData, { selectedRoleId: SP_ID });
  assert.match(incHtml, /data-cockpit-metric="incidents"/);
  assert.match(incHtml, /data-role-supervision="true"/);
  assert.match(incHtml, /data-supervision-incidents="true"/);
  assert.match(incHtml, /上游接口超时重试中/);
  assert.match(incHtml, /上游额度接口返回限流，正在等待组长重排/);
  assert.doesNotMatch(incHtml, /如需调整方向或补充处理意见/);

  // Empty missions state uses crisp copy without manual clutter
  const emptyData: ConsoleProjection = {
    ...data,
    snapshot: { ...data.snapshot, missions: [], completedMissions: [], running: [] },
    missionTrees: {},
  };
  const emptyHtml = api.renderInspectorScene(emptyData);
  assert.match(emptyHtml, /暂无进行中项目/);
  assert.doesNotMatch(emptyHtml, /当前没有进行中的复杂项目|直接发消息给派司即可按需拉起专长小组/);
});

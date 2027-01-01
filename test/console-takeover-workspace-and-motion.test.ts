import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ChatRoutesView, DepartmentId, DepartmentView, Diagnosis, Id, InboxMessage, MessageId,
  MissionId, ModelPick, RoleId, RoleView, RunId, SegmentId, TaskId, VersionId, WorkProgress,
} from "@pios/contracts";
import { mergeAgentChatTurns } from "../apps/console/src/api/agent-chat-merge.ts";
import type { ChannelOption } from "../apps/console/src/api/catalog.ts";
import type { ChatHistoryEntry } from "../apps/console/src/api/coordination-client.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { formatToolDisplayName, sanitizeTraceText, summarizeToolTraces } from "../apps/console/src/api/tool-trace-format.ts";
import type { ConsoleProjection, ToolTraceEntry } from "../apps/console/src/api/types.ts";
import { formatDeptPhaseLabel, isWorkItemTicking, selectVisibleWorkItems, summarizeWorkTray } from "../apps/console/src/api/work-tray-format.ts";
import { mergeQueriedWorkProgress, workProgressKey } from "../apps/console/src/state/useCoordinationState.ts";

interface TakeoverHarnessApi {
  readonly checkDemoTraces: () => Promise<{ readonly g1Match: boolean; readonly brainMatch: boolean; readonly spMatch: boolean }>;
  readonly renderToolTrace: (traces: readonly ToolTraceEntry[], defaultExpanded?: boolean) => string;
  readonly renderWorkTray: (items: readonly WorkProgress[], dismissed?: readonly string[], defaultExpanded?: boolean) => string;
  readonly renderChatView: (data: ConsoleProjection, traces: readonly ToolTraceEntry[], work: readonly WorkProgress[]) => string;
  readonly renderDepartmentsView: (
    data: ConsoleProjection, selectedRoleId: RoleId | null,
    opts?: { readonly initialTargetMode?: "brain" | "role"; readonly initialRightTab?: "chat" | "detail"; readonly toolTraces?: readonly ToolTraceEntry[] },
  ) => string;
  readonly renderAgentChat: (params: {
    readonly mode: "brain" | "role"; readonly role: RoleView; readonly snapshot: ConsoleProjection["snapshot"];
    readonly initialHistory: readonly ChatHistoryEntry[]; readonly toolTraces: readonly ToolTraceEntry[];
  }) => string;
  readonly renderChatRoutesCard: (channels: readonly ChannelOption[], mainModel: ModelPick, routes: ChatRoutesView | null) => string;
  readonly renderGrowthView: (data: ConsoleProjection, diagnoses: readonly Diagnosis[], initialLeftTab: "proposals" | "diagnoses") => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-takeover-workspace-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createDemoCoordination } from "/src/api/coordination-client.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { BackgroundWorkTray } from "/src/components/BackgroundWorkTray.tsx";
import { ChatView } from "/src/components/ChatView.tsx";
import { DepartmentAgentChat } from "/src/components/DepartmentAgentChat.tsx";
import { DepartmentsView } from "/src/components/DepartmentsView.tsx";
import { GrowthView } from "/src/components/GrowthView.tsx";
import { SettingsChatRoutesCard } from "/src/components/SettingsChatRoutesCard.tsx";
import { ToolTraceBlock } from "/src/components/ToolTraceBlock.tsx";

const noopAsync = async () => false;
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
const piSession = {
  segments: [], segmentsLoading: false, segmentBusy: false, runControlBusy: false,
  chatApprovals: [], approvalBusyId: null,
  refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync,
  renameSegment: noopAsync, removeSegment: noopAsync,
  steerActiveRun: noopAsync, followUpActiveRun: noopAsync, abortActiveRun: noopAsync,
  refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};
const hostLearning = {
  ruleBusyId: null, proposalBusyId: null, saveRule: noopAsync, toggleHostRule: async () => {},
  revokeHostMemory: noopAsync, submitProposal: noopAsync, verifyProposal: async () => {},
  startProposalTrial: noopAsync, adoptProposal: async () => {}, revertProposal: async () => {}, dismissProposal: async () => {},
};

export const checkDemoTraces = async () => {
  const demoProj = createDefaultDemoProjection();
  const demoCoord = createDemoCoordination({ get: () => demoProj });
  const traces = await demoCoord.listToolTraces();
  const g1MsgId = demoProj.chat.find(c => c.id === "chat-g1")?.messageId;
  const firstSp = demoProj.snapshot.departments[0]?.specialists[0];
  return {
    g1Match: Boolean(g1MsgId && traces.some(t => t.messageId === g1MsgId && t.roleId === demoProj.snapshot.executive.id)),
    brainMatch: traces.some(t => t.messageId === "demo-brain-1" && t.roleId === demoProj.snapshot.executive.id),
    spMatch: Boolean(firstSp && traces.some(t => t.messageId === ("demo-role-hist-" + firstSp.id) && t.roleId === firstSp.id)),
  };
};

export const renderToolTrace = (traces, defaultExpanded = false) =>
  renderToStaticMarkup(createElement(ToolTraceBlock, { traces, defaultExpanded }));

export const renderWorkTray = (items, dismissed = [], defaultExpanded = false) =>
  renderToStaticMarkup(createElement(BackgroundWorkTray, {
    items, dismissedKeys: new Set(dismissed), defaultExpanded, onCancelAsyncTask: async () => {}, onDismissItem: () => {},
  }));

export const renderChatView = (data, traces, work) =>
  renderToStaticMarkup(createElement(ChatView, {
    isDemo: false, data, onOpenDesktop: () => {}, activeStreams: [], toolTraces: traces, workProgress: work,
    piSession, phase3, channels: [], prompts: [], replyMissionId: null, importBusyKey: null,
    onSelectExecutiveModel: () => {}, onSend: async () => true,
    onImportLocalFile: async () => null, onRemoveImport: noopAsync, onPreviewImport: () => {},
    onTurnTopic: () => {}, onPauseMission: () => {}, onResumeMission: () => {}, onCancelMission: () => {},
    onConfirmEffects: () => {}, onRespondApproval: () => {}, onPeekSpecialist: () => {},
    onGoFiles: () => {}, onSetReplyMission: () => {}, onOpenModelSettings: () => {}, onShowToast: () => {},
  }));

export const renderDepartmentsView = (data, selectedRoleId, opts = {}) =>
  renderToStaticMarkup(createElement(DepartmentsView, {
    isDemo: false, data, activeStreams: [], toolTraces: opts.toolTraces ?? [], phase3, channels: [],
    selectedRoleId, mobileDetailOpen: false, browserBusyRunId: null, browserReleaseNotice: null,
    initialTargetMode: opts.initialTargetMode, initialRightTab: opts.initialRightTab,
    onSelectRole: () => {}, onOpenMobileDetail: () => {}, onMobileBack: () => {}, onOpenCreateDept: () => {}, onOpenHire: () => {},
    onOpenEditRole: () => {}, onOpenRetireRole: () => {}, onOpenArchiveDept: () => {},
    onPauseMission: () => {}, onTakeover: () => {}, onHostTakeover: () => {}, onHostRelease: () => {},
    onUpdateBrowser: () => {}, onImportLocalFile: async () => null, onOpenModelSettings: () => {},
  }));

export const renderAgentChat = ({ mode, role, snapshot, initialHistory, toolTraces }) =>
  renderToStaticMarkup(createElement(DepartmentAgentChat, {
    mode, role, displayName: mode === "brain" ? "总控大脑" : role.profile.title, modelLabel: "Claude Opus",
    departmentArchived: false, snapshot, streams: [], toolTraces, initialHistory, piSession, phase3,
    onImportLocalFile: async () => null,
  }));

export const renderChatRoutesCard = (channels, mainModel, routes) =>
  renderToStaticMarkup(createElement(SettingsChatRoutesCard, {
    channels, mainModel, routes, busy: false, onSelectMainModel: () => {}, onSave: async () => true,
  }));

export const renderGrowthView = (data, diagnoses, initialLeftTab) =>
  renderToStaticMarkup(createElement(GrowthView, {
    isDemo: false, data, hostLearning, phase3, diagnoses, initialLeftTab,
    onReviewDiagnosis: async () => true,
    onSetLearningStatus: () => {}, onTestLearning: () => {}, onAddRule: () => {}, onToggleRule: () => {}, onDeleteRule: () => {},
  }));
`;

let server: ViteDevServer;
let api: TakeoverHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-takeover-workspace-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as TakeoverHarnessApi;
});
after(async () => { await server?.close(); });

function walkFiles(dir: string): readonly string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

const SAMPLE_MODEL: ModelPick = { provider: "api", model: "claude-opus-4-6", thinking: "high", fast: false };
const SAMPLE_CHANNELS: readonly ChannelOption[] = [{
  id: "api", name: "主模型渠道", note: "",
  models: [
    { id: "claude-opus-4-6", name: "Claude Opus 4.6", shortName: "Opus", desc: "深度推理", thinkingLevels: ["medium", "high"], defaultThinking: "high", supportsFast: false, supportsImageInput: true },
    { id: "gemini-3-flash", name: "Gemini 3 Flash", shortName: "Flash", desc: "快速响应", thinkingLevels: ["low", "medium"], defaultThinking: "low", supportsFast: false, supportsImageInput: true },
  ],
}];

test("Source-wide hygiene: zero native <select>, zero dangerouslySetInnerHTML, unified Apple motion tokens & reduced-motion", () => {
  for (const file of walkFiles(join(consoleRoot, "src"))) {
    const content = readFileSync(file, "utf8");
    assert.doesNotMatch(content, /<select\b/i, `Native <select> forbidden in ${file}`);
    assert.doesNotMatch(content, /dangerouslySetInnerHTML/, `dangerouslySetInnerHTML forbidden in ${file}`);
  }
  const tokensCss = readFileSync(join(consoleRoot, "src/styles/tokens.css"), "utf8");
  for (const token of ["--ease-apple", "--ease-snappy", "--ease-spring", "--dur-instant", "--dur-fast", "--dur-base", "--dur-panel"]) {
    assert.ok(tokensCss.includes(token), `tokens.css missing motion token ${token}`);
  }
  assert.match(readFileSync(join(consoleRoot, "src/styles/agent-workspace.css"), "utf8"), /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/);
  const motionCss = readFileSync(join(consoleRoot, "src/styles/motion-and-trace.css"), "utf8");
  assert.doesNotMatch(motionCss, /grid-template-rows/, "motion-and-trace.css must not animate grid-template-rows");
  assert.match(motionCss, /@keyframes\s+fold-panel-enter/);
  const deptSrc = readFileSync(join(consoleRoot, "src/components/DepartmentsView.tsx"), "utf8");
  assert.match(deptSrc, /<DepartmentAgentChat[\s\S]*?key="brain"/);
  assert.match(deptSrc, /<DepartmentAgentChat[\s\S]*?key=\{`role:\$\{selectedRole\.id\}`\}/);
});

test("ToolTraceBlock renders running/done/error states, redacts PEM keys, and mounts panel only when expanded", () => {
  assert.equal(formatToolDisplayName("pi.read"), "读取文件");
  assert.equal(formatToolDisplayName("pi.brain.escalate"), "交由总控大脑");
  assert.equal(formatToolDisplayName("pi.diagnosis.record"), "记录运行复盘");
  assert.doesNotMatch(sanitizeTraceText("Bearer sk-secret1234567890abcd"), /sk-secret123456/);
  const fullPem = sanitizeTraceText("ok -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA123\n-----END RSA PRIVATE KEY----- tail", 200);
  assert.match(fullPem, /ok \[已脱敏\] tail/);
  assert.doesNotMatch(fullPem, /MIIEowIBAAKCAQEA/);
  const truncPem = sanitizeTraceText("head -----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAA", 200);
  assert.match(truncPem, /head \[已脱敏\]/);
  assert.doesNotMatch(truncPem, /b3BlbnNzaC1rZXktdjE/);

  const runningTraces: readonly ToolTraceEntry[] = [
    { callId: "c1", runId: "r1" as RunId, attempt: 1, roleId: "role-exec" as RoleId, messageId: "m1" as MessageId, missionId: null, tool: "pi.read", argsSummary: "读取 docs/plan.md Bearer sk-live1234567890abcdef", status: "ok", durationMs: 420, startedAt: 1000 },
    { callId: "c2", runId: "r1" as RunId, attempt: 1, roleId: "role-exec" as RoleId, messageId: "m1" as MessageId, missionId: null, tool: "pi.bash", argsSummary: "执行验证命令", status: "running", startedAt: 1500 },
  ];
  const runningHtml = api.renderToolTrace(runningTraces, true);
  assert.match(runningHtml, /data-tool-trace-state="running"/);
  assert.match(runningHtml, /正在运行命令 · 第 2 步/);
  assert.match(runningHtml, /读取文件/);
  assert.match(runningHtml, /\[已脱敏\]/);
  assert.doesNotMatch(runningHtml, /sk-live1234567890/);

  const errorTraces: readonly ToolTraceEntry[] = [
    { callId: "c3", runId: "r2" as RunId, attempt: 1, roleId: "role-exec" as RoleId, messageId: "m2" as MessageId, missionId: null, tool: "pi.grep", argsSummary: "检索关键词", status: "error", outputPreview: "未匹配到结果", durationMs: 1350, startedAt: 2000 },
  ];
  assert.equal(summarizeToolTraces(errorTraces).errorCount, 1);
  const collapsedErrorHtml = api.renderToolTrace(errorTraces, false);
  assert.doesNotMatch(collapsedErrorHtml, /tool-trace-list|tool-trace-preview-btn/, "collapsed ToolTraceBlock must not mount hidden buttons");
  const errorHtml = api.renderToolTrace(errorTraces, true);
  assert.match(errorHtml, /class="fold-panel-enter"/);
  assert.match(errorHtml, /data-tool-trace-state="error"/);
  assert.match(errorHtml, /已执行 1 步工具（1 步异常）/);
  assert.match(errorHtml, /查看结果预览/);
});

test("host-projection hides internal brain-escalate & standing-route messages and preserves chatLane=brain", () => {
  const base = emptyHostSnapshot();
  const m1 = "msg-brain-auto" as MessageId;
  const m2 = "msg-standing-auto" as MessageId;
  const msgs: readonly InboxMessage[] = [
    {
      id: m1, clientId: "brain-escalate-01", requestHash: "h1", segmentId: base.company.segmentId,
      ephemeral: false, replyToId: null, targetMissionId: null, targetEpoch: null,
      executiveRoleVersionId: base.executive.profileHead, executiveModelSnapshot: SAMPLE_MODEL,
      content: "内部转交大脑提示词", attachments: [], createdAt: 1000, chatLane: "brain",
    },
    {
      id: m2, clientId: "standing-route-02", requestHash: "h2", segmentId: base.company.segmentId,
      ephemeral: false, replyToId: null, targetMissionId: null, targetEpoch: null,
      executiveRoleVersionId: base.executive.profileHead, executiveModelSnapshot: SAMPLE_MODEL,
      content: "内部派发常设小组提示词", attachments: [], createdAt: 1500,
    },
  ];
  const proj = projectHostSnapshot({
    initialized: true,
    snapshot: {
      ...base,
      messages: msgs,
      replies: [{
        runId: "run-brain-1" as RunId, messageId: m1, missionId: null,
        text: "总控大脑已完成深度方案分析。",
        receipt: {
          route: {
            selected: SAMPLE_MODEL, sent: SAMPLE_MODEL, transport: "host", providerReportedModel: "claude-opus-4-6",
            fast: { requested: false, dispatched: false, observed: "standard" },
            accountScope: "acc" as Id<"profile">, accountGeneration: 1, endpointRef: "ep" as Id<"endpoint">,
          },
          usage: { inputTokens: 800, outputTokens: 200 }, calls: 1, observations: [],
        },
        createdAt: 2000,
      }],
    },
    runtimeView: null, cliStatus: null, toolPolicy: null, toolCapabilities: null, hostDriverStatus: null,
    importedFiles: [], skills: [], skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null,
    workerScenes: [], releasedSummaries: {}, artifacts: [], missionTrees: {}, completedTrees: {}, messageResults: {},
  });

  assert.equal(proj.chat.filter(c => c.role === "user").length, 0, "internal handoff messages must not render fake user bubbles");
  const brainReply = proj.chat.find(c => c.role === "gm" && c.messageId === m1);
  assert.ok(brainReply);
  assert.equal(brainReply.chatLane, "brain");

  const chatHtml = api.renderChatView(proj, [{
    callId: "cb1", runId: "run-brain-1" as RunId, attempt: 1, roleId: base.executive.id,
    messageId: m1, missionId: null, tool: "pi.brain.escalate", argsSummary: "交由大脑统筹",
    status: "ok", durationMs: 310, startedAt: 1200,
  }], []);
  assert.doesNotMatch(chatHtml, /data-lane-badge="brain"/);
  assert.doesNotMatch(chatHtml, /chat-lane-badge/);
  assert.match(chatHtml, /总控大脑已完成深度方案分析。/);
  assert.match(chatHtml, /data-tool-trace-block="true"/);
  assert.doesNotMatch(chatHtml, /内部转交大脑提示词|内部派发常设小组提示词/);
});

test("BackgroundWorkTray collapses >=2 items by default, preserves Chinese phases, freezes paused tasks, and omits acceptance buttons", () => {
  assert.equal(api.renderWorkTray([]), "");

  const seg = "seg-1" as SegmentId;
  const pausedDept: WorkProgress = {
    kind: "department",
    task: { runId: "r-dept" as RunId, missionId: "m-dept" as MissionId, taskId: "t-dept" as TaskId, segmentId: seg, messageId: "msg-1" as MessageId, title: "春季发布会排期", phase: "paused", startedAt: 1000, elapsedMs: 65_000, summary: null, missionState: "paused", active: false },
  };
  const cnActiveDept: WorkProgress = {
    kind: "department",
    task: { runId: "r-cn" as RunId, missionId: "m-cn" as MissionId, taskId: "t-cn" as TaskId, segmentId: seg, messageId: "msg-1" as MessageId, title: "合同风险审校", phase: "思考规划中", startedAt: 1200, elapsedMs: 18_000, summary: null, missionState: "active", active: true },
  };
  const cnDoneDept: WorkProgress = {
    kind: "department",
    task: { runId: "r-cn-done" as RunId, missionId: "m-cn-done" as MissionId, taskId: "t-cn-done" as TaskId, segmentId: seg, messageId: "msg-2" as MessageId, title: "已通过事项", phase: "已通过", startedAt: 400, elapsedMs: 5_000, summary: null, active: false },
  };
  const cnCancelDept: WorkProgress = {
    kind: "department",
    task: { runId: "r-cn-cancel" as RunId, missionId: "m-cn-cancel" as MissionId, taskId: "t-cn-cancel" as TaskId, segmentId: seg, messageId: "msg-2" as MessageId, title: "已取消事项", phase: "已取消", startedAt: 400, elapsedMs: 5_000, summary: null, active: false },
  };
  const completedDept: WorkProgress = {
    kind: "department",
    task: { runId: "r-done" as RunId, missionId: "m-done" as MissionId, taskId: "t-done" as TaskId, segmentId: seg, messageId: "msg-2" as MessageId, title: "旧已完成任务", phase: "completed", startedAt: 500, elapsedMs: 10_000, summary: null, missionState: "completed", active: false },
  };
  const activeAsync: WorkProgress = {
    kind: "async",
    task: { id: "async-1", segmentId: seg, messageId: "msg-1" as MessageId, kind: "workspace_search", phase: "reading", title: "快速检索合同条款", createdAt: 2000, elapsedMs: 9_000, summary: null },
  };

  assert.equal(formatDeptPhaseLabel(cnActiveDept.task), "思考规划中");
  assert.equal(formatDeptPhaseLabel({ ...cnActiveDept.task, phase: "执行工具中" }), "执行工具中");
  assert.equal(formatDeptPhaseLabel({ ...cnActiveDept.task, phase: "返工修改中" }), "返工修改中");
  assert.equal(formatDeptPhaseLabel({ ...cnActiveDept.task, phase: "排队中", active: false }), "等待前置或调度");
  assert.equal(formatDeptPhaseLabel({ ...cnActiveDept.task, phase: "执行中", active: false }), "未结项");
  assert.equal(isWorkItemTicking(pausedDept), false);
  assert.equal(isWorkItemTicking(activeAsync), true);
  assert.equal(
    selectVisibleWorkItems([pausedDept, cnActiveDept, cnDoneDept, cnCancelDept, completedDept, activeAsync], new Set()).length,
    3,
  );
  assert.match(summarizeWorkTray([activeAsync, pausedDept, cnActiveDept]).headline, /后台进行中 · 3 项（1 项轻任务 · 2 项小组事项）/);

  const singleHtml = api.renderWorkTray([activeAsync]);
  assert.match(singleHtml, /data-work-tray-count="1"/);
  assert.doesNotMatch(singleHtml, /data-work-tray-collapsed/);

  const trayCollapsedHtml = api.renderWorkTray([pausedDept, cnActiveDept, cnDoneDept, cnCancelDept, completedDept, activeAsync]);
  assert.match(trayCollapsedHtml, /data-work-tray="true"/);
  assert.match(trayCollapsedHtml, /data-work-tray-count="3"/);
  assert.match(trayCollapsedHtml, /data-work-tray-collapsed="true"/);
  assert.match(trayCollapsedHtml, /后台进行中 · 3 项（1 项轻任务 · 2 项小组事项）/);
  assert.doesNotMatch(trayCollapsedHtml, /work-tray-list|data-cancel-async-task/, "collapsed tray must not mount hidden action buttons");

  const trayHtml = api.renderWorkTray([pausedDept, cnActiveDept, cnDoneDept, cnCancelDept, completedDept, activeAsync], [], true);
  assert.match(trayHtml, /class="fold-panel-enter"/);
  assert.match(trayHtml, /思考规划中/);
  assert.match(trayHtml, /data-work-frozen="true"/);
  assert.match(trayHtml, /已暂停/);
  assert.match(trayHtml, /1:05/);
  assert.match(trayHtml, /快速检索合同条款/);
  assert.match(trayHtml, /data-cancel-async-task="async-1"/);
  assert.doesNotMatch(trayHtml, /旧已完成任务|已通过事项|已取消事项/);
  assert.doesNotMatch(trayHtml, /验收通过|确认验收|打回/);

  // Stale work.progress query must NOT overwrite newer live paused/cancelled state or drop new live tasks
  const staleRunningDept: WorkProgress = { kind: "department", task: { ...pausedDept.task, phase: "running", missionState: "active", active: true } };
  const liveCancelledAsync: WorkProgress = { kind: "async", task: { ...activeAsync.task, phase: "cancelled" } };
  const freshLiveAsync: WorkProgress = { kind: "async", task: { ...activeAsync.task, id: "async-new", title: "新到达实时轻任务" } };
  const liveTouches = new Map<string, number>([
    [workProgressKey(pausedDept), 6],
    [workProgressKey(liveCancelledAsync), 7],
    [workProgressKey(freshLiveAsync), 8],
  ]);
  const mergedWork = mergeQueriedWorkProgress(
    [pausedDept, liveCancelledAsync, freshLiveAsync],
    [staleRunningDept, activeAsync, cnActiveDept],
    5,
    liveTouches,
  );
  assert.equal(mergedWork.find(w => workProgressKey(w) === workProgressKey(pausedDept))?.task.phase, "paused");
  assert.equal(mergedWork.find(w => workProgressKey(w) === workProgressKey(liveCancelledAsync))?.task.phase, "cancelled");
  assert.ok(mergedWork.some(w => workProgressKey(w) === workProgressKey(freshLiveAsync)));
  assert.ok(mergedWork.some(w => workProgressKey(w) === workProgressKey(cnActiveDept)));
});

test("DepartmentsView & DepartmentAgentChat support Brain direct chat, full >8 cross-topic history, attachments, and tool traces", () => {
  const base = emptyHostSnapshot();
  const deptId = "dept-eng" as DepartmentId;
  const headId = "role-head" as RoleId;
  const headVer = "ver-head-1" as VersionId;
  const headRole: RoleView = {
    companyId: base.company.id, id: headId, kind: "head", departmentId: deptId,
    profileHead: headVer, rev: 1, status: "active",
    profile: {
      id: headVer, roleId: headId, kind: "head", parentId: null, version: 1,
      authoredBy: base.company.ownerPrincipal, createdAt: 1000, title: "研发组长",
      responsibilities: ["统筹研发"], persona: "严谨清晰", modelRoute: SAMPLE_MODEL,
      skillRefs: [], toolCaps: [], workspaceTemplate: "head", hireReason: "常设组长",
    },
  };
  const spId = "role-sp" as RoleId;
  const spVer = "ver-sp-1" as VersionId;
  const spRole: RoleView = {
    companyId: base.company.id, id: spId, kind: "specialist", departmentId: deptId,
    profileHead: spVer, rev: 1, status: "active",
    profile: {
      id: spVer, roleId: spId, kind: "specialist", parentId: null, version: 1,
      authoredBy: base.company.ownerPrincipal, createdAt: 1000, title: "后端专员",
      responsibilities: ["实现接口"], persona: "稳健细心", modelRoute: SAMPLE_MODEL,
      skillRefs: [], toolCaps: [], workspaceTemplate: "specialist", hireReason: "常设成员",
    },
  };
  const dept: DepartmentView = {
    companyId: base.company.id, id: deptId, name: "研发工程组", charter: "负责核心开发",
    kind: "standing", missionId: null, headRoleId: headId, head: headRole, specialists: [spRole],
    lifecycle: "active", rev: 1, activeTasks: 0, liveRuns: 0, waiting: 0,
  };
  const proj = projectHostSnapshot({
    initialized: true,
    snapshot: { ...base, departments: [dept] },
    runtimeView: null, cliStatus: null, toolPolicy: null, toolCapabilities: null, hostDriverStatus: null,
    importedFiles: [], skills: [], skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null,
    workerScenes: [], releasedSummaries: {}, artifacts: [], missionTrees: {}, completedTrees: {}, messageResults: {},
  });

  const deptHtml = api.renderDepartmentsView(proj, spId);
  assert.match(deptHtml, /data-agent-brain="true"/);
  assert.match(deptHtml, /总控大脑 · 直接对话/);
  assert.match(deptHtml, /data-dept-right-tab="chat"/);
  assert.match(deptHtml, /data-dept-right-tab="detail"/);
  assert.match(deptHtml, /现场与设定/);
  assert.doesNotMatch(deptHtml, /id="btn-retire-role"|id="btn-edit-role"/, "chat tab header must keep destructive/config buttons out of top bar");

  const detailHtml = api.renderDepartmentsView(proj, spId, { initialRightTab: "detail" });
  assert.match(detailHtml, /data-agent-detail-actions="true"/);
  assert.match(detailHtml, /id="btn-edit-role"/);
  assert.match(detailHtml, /id="btn-retire-role"/);

  const brainViewHtml = api.renderDepartmentsView(proj, headId, { initialTargetMode: "brain" });
  assert.match(brainViewHtml, /data-agent-chat="brain"/);
  assert.match(brainViewHtml, /强模型独立对话/);

  // Front-lane executive run must NOT trigger Stop button inside Brain direct chat
  const frontRunMsgId = "msg-front-run" as MessageId;
  const frontRunningSnap: ConsoleProjection["snapshot"] = {
    ...proj.snapshot,
    messages: [{ id: frontRunMsgId, clientId: "c-front", requestHash: "h-front", segmentId: base.company.segmentId, ephemeral: false, replyToId: null, targetMissionId: null, targetEpoch: null, executiveRoleVersionId: base.executive.profileHead, executiveModelSnapshot: SAMPLE_MODEL, content: "前台闲聊", attachments: [], createdAt: 5000, chatLane: "front" }],
    running: [{ id: "run-front-active" as RunId, target: { kind: "chat", messageId: frontRunMsgId }, targetRev: 1, missionId: null, missionEpoch: null, roleId: base.executive.id, roleVersionId: base.executive.profileHead, attempt: 1, execSessionId: "s1" as Id<"session">, workspace: "w1" as Id<"workspace">, modelSnapshot: SAMPLE_MODEL, state: "running", checkpoint: null, pendingUnknownEffects: [], reconciliation: null, failureKey: null, consecutiveFailures: 0, createdAt: 5000 }],
  };
  const brainIdleHtml = api.renderAgentChat({ mode: "brain", role: base.executive, snapshot: frontRunningSnap, initialHistory: [], toolTraces: [] });
  assert.doesNotMatch(brainIdleHtml, /停止/, "front-lane running chat must not display stop button in Brain direct chat");

  // 12 cross-topic history turns must NOT be truncated to 8
  const history12: ChatHistoryEntry[] = Array.from({ length: 12 }, (_, idx) => {
    const mid = `m-hist-${idx + 1}` as MessageId;
    return {
      message: {
        id: mid, clientId: `c-${idx + 1}`, requestHash: `rh-${idx + 1}`,
        segmentId: (`seg-hist-${idx % 3}`) as SegmentId, ephemeral: false,
        replyToId: null, targetMissionId: null, targetEpoch: null,
        executiveRoleVersionId: headVer, executiveModelSnapshot: SAMPLE_MODEL,
        content: `历史提问第 ${idx + 1} 轮`, attachments: [], createdAt: 10_000 + idx * 1000,
        ...(idx === 0 ? { importedFiles: [{ id: "imp-1", name: "spec.md", mediaType: "text/markdown", sizeBytes: 120, sha256: "abc" }] } : {}),
      },
      result: { runs: [], outputs: [] },
    };
  });
  const merged = mergeAgentChatTurns({
    mode: "role", role: headRole, snapshot: proj.snapshot, history: history12, streams: [], directTurns: [],
  });
  assert.equal(merged.length, 12, "cross-topic agent chat history must not truncate at 8 turns");

  const agentChatHtml = api.renderAgentChat({
    mode: "role", role: headRole, snapshot: proj.snapshot, initialHistory: history12,
    toolTraces: [{
      callId: "role-trace-1", runId: "run-role-1" as RunId, attempt: 1, roleId: headId,
      messageId: "m-hist-1" as MessageId, missionId: null, tool: "pi.grep",
      argsSummary: "检索 spec.md 关键接口", status: "ok", durationMs: 280, startedAt: 10_100,
    }],
  });
  assert.match(agentChatHtml, /data-agent-history-count="12"/);
  assert.match(agentChatHtml, /历史提问第 1 轮/);
  assert.match(agentChatHtml, /历史提问第 12 轮/);
  assert.match(agentChatHtml, /附件：spec\.md/);
  assert.match(agentChatHtml, /data-tool-trace-block="true"/);

  // Both history and snapshot paths hide fake user bubbles for brain-escalate-* while preserving replies & traces
  const mhHist = "msg-esc-hist" as MessageId;
  const mhSnap = "msg-esc-snap" as MessageId;
  const mhEmpty = "msg-esc-empty" as MessageId;
  const mkEsc = (id: MessageId, cid: string, content: string, ts: number): InboxMessage => ({
    id, clientId: cid, requestHash: `rh-${id}`, segmentId: base.company.segmentId, ephemeral: false,
    replyToId: null, targetMissionId: null, targetEpoch: null, executiveRoleVersionId: base.executive.profileHead,
    executiveModelSnapshot: SAMPLE_MODEL, content, attachments: [], createdAt: ts, chatLane: "brain",
  });
  const snapWithEsc: ConsoleProjection["snapshot"] = {
    ...proj.snapshot,
    messages: [mkEsc(mhSnap, "brain-escalate-snap", "快照内部转交指令", 20_000), mkEsc(mhEmpty, "brain-escalate-empty", "空转交", 21_000)],
    replies: [{ runId: "r-esc-snap" as RunId, messageId: mhSnap, missionId: null, text: "大脑快照回复内容", receipt: { route: { selected: SAMPLE_MODEL, sent: SAMPLE_MODEL, transport: "host", providerReportedModel: "claude-opus-4-6", fast: { requested: false, dispatched: false, observed: "standard" }, accountScope: "a" as Id<"profile">, accountGeneration: 1, endpointRef: "e" as Id<"endpoint"> }, usage: { inputTokens: 100, outputTokens: 50 }, calls: 1, observations: [] }, createdAt: 20_500 }],
  };
  const escHistory: ChatHistoryEntry[] = [{
    message: mkEsc(mhHist, "brain-escalate-hist", "历史内部转交指令", 19_000),
    result: { runs: [], outputs: [{ runId: "r-esc-hist" as RunId, messageId: mhHist, missionId: null, text: "大脑历史回复内容", createdAt: 19_500, receipt: snapWithEsc.replies[0]!.receipt }] },
  }];
  const mergedEsc = mergeAgentChatTurns({ mode: "brain", role: base.executive, snapshot: snapWithEsc, history: escHistory, streams: [], directTurns: [] });
  assert.equal(mergedEsc.find(t => t.messageId === mhHist)?.hideUserBubble, true);
  assert.equal(mergedEsc.find(t => t.messageId === mhSnap)?.hideUserBubble, true);
  const brainEscHtml = api.renderAgentChat({
    mode: "brain", role: base.executive, snapshot: snapWithEsc, initialHistory: escHistory,
    toolTraces: [{ callId: "t-esc-1", runId: "r-esc-snap" as RunId, attempt: 1, roleId: base.executive.id, messageId: mhSnap, missionId: null, tool: "pi.missions.list", argsSummary: "核对进行中项目", status: "ok", durationMs: 180, startedAt: 20_100 }],
  });
  assert.match(brainEscHtml, /data-agent-history-count="2"/);
  assert.match(brainEscHtml, /data-agent-handoff="true"/);
  assert.match(brainEscHtml, /大脑历史回复内容/);
  assert.match(brainEscHtml, /大脑快照回复内容/);
  assert.match(brainEscHtml, /data-tool-trace-block="true"/);
  assert.doesNotMatch(brainEscHtml, /msg-user-wrap|历史内部转交指令|快照内部转交指令|空转交/);
});

test("SettingsChatRoutesCard uses custom popovers without <select>, and GrowthView renders 2-column diagnoses review", () => {
  const routesHtml = api.renderChatRoutesCard(SAMPLE_CHANNELS, SAMPLE_MODEL, {
    rev: 2,
    front: { provider: "api", model: "gemini-3-flash", thinking: "low", fast: false },
    brain: null,
    effective: { front: { provider: "api", model: "gemini-3-flash", thinking: "low", fast: false }, brain: SAMPLE_MODEL },
  });
  assert.match(routesHtml, /data-settings-chat-routes="true"/);
  assert.match(routesHtml, /data-chat-route-row="front"/);
  assert.match(routesHtml, /data-chat-route-row="brain"/);
  assert.match(routesHtml, /data-chat-route-row="voiceFast"/);
  assert.match(routesHtml, /data-chat-route-row="voiceSlow"/);
  assert.doesNotMatch(routesHtml, /data-chat-route-row="main"/);
  assert.match(routesHtml, /data-route-picker="front"/);
  assert.match(routesHtml, /data-route-picker="brain"/);
  assert.match(routesHtml, /data-route-picker="voiceFast"/);
  assert.match(routesHtml, /data-route-picker="voiceSlow"/);
  assert.doesNotMatch(routesHtml, /data-route-reset="front"/);
  assert.match(routesHtml, /日常主力/);
  assert.match(routesHtml, /当前同前台/);
  assert.doesNotMatch(routesHtml, /<select\b/i);

  const base = emptyHostSnapshot();
  const proj = projectHostSnapshot({
    initialized: true, snapshot: base, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [], skillCatalog: null,
    mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [], releasedSummaries: {},
    artifacts: [], missionTrees: {}, completedTrees: {}, messageResults: {},
  });
  const diagnoses: readonly Diagnosis[] = [
    { id: "d1", createdAt: 1000, runId: "r1" as RunId, roleId: base.executive.id, category: "operation", signal: "friction", summary: "偶发网络抖动已自动重试", proposal: null },
    { id: "d2", createdAt: 2000, runId: "r2" as RunId, roleId: base.executive.id, category: "experience", signal: "blocker", summary: "先列大纲再成稿更顺畅", proposal: null },
    {
      id: "d3", createdAt: 3000, runId: "r3" as RunId, roleId: base.executive.id, category: "design", signal: "friction",
      summary: "大附件预览加载提示可更早出现",
      proposal: { title: "提前展示附件读取骨架", suggestion: "文件大于 1MB 时立即展示温和加载状态", status: "pending" },
    },
  ];
  const growthHtml = api.renderGrowthView(proj, diagnoses, "diagnoses");
  assert.match(growthHtml, /data-memory-hub="true"/);
  assert.match(growthHtml, /data-memory-hub-tab="global"/);
  assert.match(growthHtml, /data-memory-hub-tab="review"/);
  assert.match(growthHtml, /data-diagnosis-pending-count="1"/);
  assert.match(growthHtml, /偶发操作/);
  assert.match(growthHtml, /柔性经验/);
  assert.match(growthHtml, /程序改进建议/);
  assert.match(growthHtml, /data-diagnosis-review="d3"/);
  assert.match(growthHtml, /data-diagnosis-dismiss="d3"/);
  assert.match(growthHtml, /仅限人工审阅留档，系统绝不会自动修改程序代码/);
});

test("Demo coordination seeds matching toolTraces for chat, brain, and specialist; mobile Brain opens right pane", async () => {
  const demoTraceCheck = await api.checkDemoTraces();
  assert.equal(demoTraceCheck.g1Match, true, "demo chat-g1 should match seeded executive toolTraces");
  assert.equal(demoTraceCheck.brainMatch, true, "demo brain direct chat should match seeded brain toolTraces");
  assert.equal(demoTraceCheck.spMatch, true, "demo specialist direct chat should match seeded role toolTraces");

  const deptSrc = readFileSync(join(consoleRoot, "src/components/DepartmentsView.tsx"), "utf8");
  const appSrc = readFileSync(join(consoleRoot, "src/App.tsx"), "utf8");
  const agentPaneSrc = readFileSync(join(consoleRoot, "src/components/AgentTabPane.tsx"), "utf8");
  assert.match(deptSrc, /onOpenMobileDetail\?\.\(\)/);
  assert.match(appSrc, /<AgentTabPane/);
  assert.match(agentPaneSrc, /<DepartmentAgentChat[\s\S]*?key=\{isBrain \? "brain" : `role:\$\{role\.id\}`\}/);

  const modelsSrc = readFileSync(join(consoleRoot, "src/components/SettingsModelsPanel.tsx"), "utf8");
  assert.match(modelsSrc, /data-models-top-tab="models"/);
  assert.match(modelsSrc, /data-models-top-tab="accounts"/);
  assert.match(modelsSrc, /<SettingsChatRoutesCard/);
  assert.match(modelsSrc, /<CliToolsSection/);
});

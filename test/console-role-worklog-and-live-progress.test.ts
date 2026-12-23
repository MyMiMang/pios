import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ArtifactId, ArtifactSummary, CompanyId, ConsoleSnapshot, DepartmentId, DepartmentView, Id,
  IncidentId, IncidentRecord, MessageId, Mission, MissionId, MissionTree, ModelPick, RoleId,
  RoleView, Run, RunHeartbeatRecord, RunId, RunOutput, SegmentId, Task, TaskId, ToolTraceRecord,
  VersionId,
} from "@pios/contracts";
import { emptyHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { buildRoleWorklog } from "../apps/console/src/api/role-worklog.ts";
import { formatToolDetailText, formatToolDisplayName } from "../apps/console/src/api/tool-trace-format.ts";
import type { StreamDraft, ToolTraceEntry } from "../apps/console/src/api/types.ts";
import { mergeTraceList } from "../apps/console/src/state/useCoordinationState.ts";

interface WorklogHarnessApi {
  readonly renderRoleChat: (opts: {
    readonly role: RoleView;
    readonly displayName: string;
    readonly department?: DepartmentView | null;
    readonly snapshot: ConsoleSnapshot;
    readonly missionTrees?: Readonly<Record<string, MissionTree>>;
    readonly completedMissionTrees?: Readonly<Record<string, MissionTree>>;
    readonly streams?: readonly StreamDraft[];
    readonly toolTraces?: readonly ToolTraceEntry[];
  }) => string;
  readonly getDemoProjection: () => {
    readonly snapshot: ConsoleSnapshot;
    readonly missionTrees: Readonly<Record<string, MissionTree>>;
  };
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-role-worklog-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { DepartmentAgentChat } from "/src/components/DepartmentAgentChat.tsx";

const noop = () => {};
const noopAsync = async () => false;

const phase3 = {
  routines: [], routineBusyKey: null, refreshRoutines: async () => [],
  saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noopAsync, removeRoutine: noopAsync, runRoutineNow: noopAsync,
  voiceConfig: null, voiceBusyKey: null, speakingId: null, refreshVoiceConfig: async () => null,
  saveVoiceConfig: async () => ({ ok: false, message: "" }), speakText: noopAsync, stopAudio: noop, transcribeAudio: async () => null,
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

const permissions = {
  full: { enabled: true, rev: 1, covers: [], stillAsks: [], guards: [], unavailable: [] },
  busy: false, reading: false, unconfirmed: false, error: null,
  refresh: async () => {}, handleChanged: async () => {}, setFull: noopAsync,
};

export const renderRoleChat = ({
  role, displayName, department = null, snapshot, missionTrees = {}, completedMissionTrees = {},
  streams = [], toolTraces = [],
}) =>
  renderToStaticMarkup(createElement(DepartmentAgentChat, {
    mode: "role", role, displayName, modelLabel: "Gemini 4 Neon", departmentArchived: false,
    department, snapshot, missionTrees, completedMissionTrees,
    streams, toolTraces, initialHistory: [], channels: CHANNEL_CATALOG,
    fallbackModel: role.profile.modelRoute, piSession, permissions,
    phase3, onSelectRole: noop, onGoFiles: noop,
    onImportLocalFile: async () => null, onRemoveImport: noopAsync, onShowToast: noop,
  }));

export const getDemoProjection = () => {
  const proj = createDefaultDemoProjection();
  return { snapshot: proj.snapshot, missionTrees: proj.missionTrees };
};
`;

let server: ViteDevServer;
let harness: WorklogHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-role-worklog-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as WorklogHarnessApi;
});

after(async () => {
  await server?.close();
});

const PICK: ModelPick = { provider: "antigravity", model: "gemini-4-neon", thinking: "high", fast: false };
const CO = "co-wl" as CompanyId;
const SEG = "seg-wl" as SegmentId;
const EXEC_ID = "role-exec" as RoleId;
const DEPT_ID = "dept-pios" as DepartmentId;
const HEAD_ID = "role-lead" as RoleId;
const FE_ID = "role-fe" as RoleId;
const BE_ID = "role-be" as RoleId;
const IDLE_ID = "role-idle" as RoleId;
const M1 = "mission-1" as MissionId;
const M_DONE_1 = "mission-done-1" as MissionId;
const M_DONE_2 = "mission-done-2" as MissionId;

function makeRole(id: RoleId, kind: RoleView["kind"], title: string): RoleView {
  const ver = (`ver-${id}`) as VersionId;
  const profile = {
    id: ver, roleId: id, kind, parentId: null, version: 1, authoredBy: "owner" as Id<"owner">,
    createdAt: 1000, title, responsibilities: [title], persona: title, modelRoute: PICK,
    skillRefs: [], toolCaps: [], workspaceTemplate: kind, hireReason: title,
  };
  if (kind === "executive") {
    return { companyId: CO, id, kind: "executive", departmentId: null, profileHead: ver, rev: 1, status: "active", profile };
  }
  return { companyId: CO, id, kind, departmentId: DEPT_ID, profileHead: ver, rev: 1, status: "active", profile };
}

function makeReceipt(): RunOutput["receipt"] {
  const fast = { requested: false, dispatched: false, observed: "standard" as const };
  const usage = { inputTokens: 120, outputTokens: 80, cachedInputTokens: 0, cacheWriteTokens: 0 };
  return {
    calls: 1,
    route: {
      selected: PICK, sent: PICK, transport: "acp", providerReportedModel: PICK.model,
      fast, accountScope: "acct-1" as Id<"profile">, accountGeneration: 1, endpointRef: "ep-1" as Id<"endpoint">,
    },
    observations: [{ reportedModel: PICK.model, fast, usage }],
    usage,
  };
}

function makeRun(
  id: string,
  roleId: RoleId,
  missionId: MissionId,
  taskId: TaskId,
  state: Run["state"],
  attempt = 1,
  createdAt = 5000,
  failureKey: string | null = null,
): Run {
  return {
    id: id as RunId,
    target: { kind: "task", taskId },
    targetRev: 1,
    missionId,
    missionEpoch: 1,
    roleId,
    roleVersionId: (`ver-${roleId}`) as VersionId,
    attempt,
    execSessionId: (`sess-${id}`) as Id<"session">,
    workspace: (`ws-${id}`) as Id<"workspace">,
    modelSnapshot: PICK,
    state,
    checkpoint: null,
    pendingUnknownEffects: [],
    reconciliation: null,
    failureKey,
    consecutiveFailures: failureKey ? 1 : 0,
    createdAt,
  };
}

function makeBaseContext() {
  const exec = makeRole(EXEC_ID, "executive", "派司");
  const head = makeRole(HEAD_ID, "head", "PiOS 架构总管");
  const fe = makeRole(FE_ID, "specialist", "前端与交互体验研发专员");
  const be = makeRole(BE_ID, "specialist", "后端与底层研发专员");
  const idle = makeRole(IDLE_ID, "specialist", "待命测试专员");
  const dept: DepartmentView = {
    companyId: CO, id: DEPT_ID, name: "PiOS 研发维护组", charter: "负责 PiOS 前后端研发维护",
    headRoleId: head.id, kind: "standing", missionId: null, lifecycle: "active", rev: 1,
    head, specialists: [fe, be, idle], activeTasks: 2, liveRuns: 1, waiting: 0,
  };
  const mission: Mission = {
    id: M1, depth: 0, companyId: CO, executiveRoleId: exec.id, sourceMessageId: "msg-1" as MessageId,
    title: "成员页签任务上下文与实时进展修复",
    goal: "让组长和专员页签都可见当前任务上下文、历史记录与实时进展",
    acceptance: [{ id: "A1", requirement: "组长页签不空白", check: "可见派单与返工意见" }],
    hardConstraints: ["单文件 <= 600 行", "前端主包 < 500 kB"],
    rev: 2, epoch: 1, controlState: "active", resultArtifactId: null,
  };
  const base = emptyHostSnapshot();
  const snapshot: ConsoleSnapshot = {
    ...base,
    company: { ...base.company, id: CO, executiveRoleId: exec.id, segmentId: SEG },
    executive: exec,
    departments: [dept],
    missions: [mission],
  };
  return { exec, head, fe, be, idle, dept, mission, snapshot };
}

test("1. 组长无直聊且任务 queued：显示任务目标、派单/纠偏说明、排队状态、子任务概览与历史产出/审核记录", () => {
  const { head, fe, be, dept, mission, snapshot } = makeBaseContext();
  const tHead = "t-head" as TaskId;
  const tFe = "t-fe" as TaskId;
  const tBe = "t-be" as TaskId;

  const headTask: Task = {
    id: tHead, missionId: M1, departmentId: DEPT_ID, depth: 1, parentTaskId: null,
    ownerRoleId: head.id, effectiveOwnerRoleId: head.id, assignedByRunId: "run-0" as RunId,
    spec: {
      title: "统筹成员页签修复并验收换装",
      instructions: "先复现根因并划清前后端修改边界，再派发专员实施并执行全量离线门禁。",
      hardConstraints: ["禁止跨仓落盘"],
    },
    criteriaIds: ["A1"], rev: 2, resultArtifactId: null,
    reviewNote: "请确保切走再切回及刷新界面后仍能看到历史执行记录与工具调用。",
    state: "queued",
  };
  const feTask: Task = {
    id: tFe, missionId: M1, departmentId: DEPT_ID, depth: 2, parentTaskId: tHead,
    ownerRoleId: fe.id, effectiveOwnerRoleId: fe.id, assignedByRunId: "run-head-1" as RunId,
    spec: { title: "实现 RoleWorklogPanel 并接入页签", instructions: "补齐工作日志面板", hardConstraints: [] },
    criteriaIds: ["A1"], rev: 1, resultArtifactId: null, reviewNote: null, state: "running",
  };
  const beTask: Task = {
    id: tBe, missionId: M1, departmentId: DEPT_ID, depth: 2, parentTaskId: tHead,
    ownerRoleId: be.id, effectiveOwnerRoleId: be.id, assignedByRunId: "run-head-1" as RunId,
    spec: { title: "补充后端回归测试", instructions: "校验接口", hardConstraints: [] },
    criteriaIds: [], rev: 1, resultArtifactId: null, reviewNote: null, state: "queued",
  };

  const runHead1 = makeRun("run-head-1", head.id, M1, tHead, "succeeded", 1, 10_000);
  const tree: MissionTree = {
    root: mission,
    tasks: [headTask, feTask, beTask],
    dependencies: [],
    runs: [runHead1],
    outputs: [{
      runId: runHead1.id, messageId: null, missionId: M1,
      text: "已定位根因并完成分工，前端专员正在实现 RoleWorklogPanel。",
      receipt: makeReceipt(), createdAt: 12_000,
    }],
    approvals: [],
    artifacts: [],
    cursor: 5,
    incidents: [],
    heartbeats: [{
      runId: "run-fe-live" as RunId, missionId: M1, taskId: tFe, roleId: fe.id,
      phase: "thinking", detail: null, lastHeartbeatAt: 15_000, updatedAt: 15_000,
    }],
    unresolvedEffects: [],
    reviews: [{
      taskId: tHead, targetRev: 1, reviewer: "run-exec-1" as RunId,
      decision: "return", note: "补充刷新后持久化还原路径验证。", artifactId: null, createdAt: 11_000,
    }],
  };

  const html = harness.renderRoleChat({
    role: head, displayName: head.profile.title, department: dept, snapshot,
    missionTrees: { [M1]: tree },
  });

  assert.doesNotMatch(html, /data-worklog-empty="true"/, "有任务的组长页签不应落入空态");
  assert.match(html, new RegExp(`data-role-worklog="${HEAD_ID}"`));
  assert.match(html, /让组长和专员页签都可见当前任务上下文/);
  assert.match(html, /先复现根因并划清前后端修改边界/);
  assert.match(html, /data-worklog-review-note="true"/);
  assert.match(html, /请确保切走再切回及刷新界面后仍能看到历史执行记录/);
  assert.match(html, /data-worklog-live-phase="queued"/);
  assert.match(html, /已派发 2 项子任务，正等待专员执行回报/);
  assert.match(html, new RegExp(`data-worklog-child-role="${FE_ID}"`));
  assert.match(html, new RegExp(`data-worklog-child-role="${BE_ID}"`));
  assert.match(html, /已定位根因并完成分工/);
  assert.match(html, /退回修改/);
  assert.match(html, /补充刷新后持久化还原路径验证/);
  assert.doesNotMatch(html, /<select\b/i);
});

test("2. 专员无直聊且心跳 phase=thinking（仅有 ok/error 工具）：不空白，展示思考中进展与默认折叠的工具汇总（步骤零丢失）", () => {
  const { fe, dept, mission, snapshot } = makeBaseContext();
  const tFe = "t-fe-think" as TaskId;
  const feTask: Task = {
    id: tFe, missionId: M1, departmentId: DEPT_ID, depth: 2, parentTaskId: "t-head" as TaskId,
    ownerRoleId: fe.id, effectiveOwnerRoleId: fe.id, assignedByRunId: "run-head-1" as RunId,
    spec: { title: "实现成员页签工作日志面板", instructions: "聚合任务上下文与历史执行轨迹", hardConstraints: [] },
    criteriaIds: ["A1"], rev: 1, resultArtifactId: null, reviewNote: null, state: "running",
  };
  const liveRun = makeRun("run-fe-live", fe.id, M1, tFe, "running", 1, 20_000);
  const hb: RunHeartbeatRecord = {
    runId: liveRun.id, missionId: M1, taskId: tFe, roleId: fe.id,
    phase: "thinking", detail: "核对多任务工具轨迹归属逻辑", lastHeartbeatAt: 25_000, updatedAt: 25_000,
  };
  const tree: MissionTree = {
    root: mission, tasks: [feTask], dependencies: [], runs: [liveRun], outputs: [],
    approvals: [], artifacts: [], cursor: 6, incidents: [], heartbeats: [hb], unresolvedEffects: [], reviews: [],
  };
  const traces: ToolTraceEntry[] = [
    {
      callId: "c-1", runId: liveRun.id, attempt: 1, roleId: fe.id, messageId: null, missionId: M1,
      tool: "pi.read", argsSummary: "apps/console/src/components/DepartmentAgentChat.tsx",
      status: "ok", durationMs: 120, startedAt: 21_000,
    },
    {
      callId: "c-2", runId: liveRun.id, attempt: 1, roleId: fe.id, messageId: null, missionId: M1,
      tool: "task.git_diff", argsSummary: "查看分支改动",
      status: "error", outputPreview: "暂无可比对提交", durationMs: 85, startedAt: 22_000,
    },
  ];

  // Verify worklog aggregator retains all traces without loss.
  const worklog = buildRoleWorklog({
    role: fe, department: dept, snapshot: { ...snapshot, running: [liveRun] },
    missionTrees: { [M1]: tree }, streams: [], toolTraces: traces,
  });
  assert.equal(worklog.activeTasks.length, 1);
  assert.deepEqual(worklog.activeTasks[0]?.traces.map(t => t.callId), ["c-1", "c-2"]);

  const html = harness.renderRoleChat({
    role: fe, displayName: fe.profile.title, department: dept,
    snapshot: { ...snapshot, running: [liveRun] },
    missionTrees: { [M1]: tree },
    toolTraces: traces,
  });

  assert.doesNotMatch(html, /data-worklog-empty="true"/);
  assert.match(html, /data-worklog-live-phase="thinking"/);
  assert.match(html, /正在思考并规划下一步/);
  assert.match(html, /核对多任务工具轨迹归属逻辑/);
  assert.match(html, /data-worklog-traces="2"/);
  assert.match(html, /data-tool-trace-block="true"/);
  assert.match(html, /data-tool-trace-state="error"/);
  assert.match(html, /data-tool-trace-count="2"/);
  assert.match(html, /data-step-list-expanded="false"/);
  assert.match(html, /已执行 2 步工具（1 步异常）/);
  assert.match(html, /总耗时 205ms/);
  assert.doesNotMatch(html, /data-tool-step-status=/, "活跃任务工具步骤默认应折叠不铺开");
  assert.doesNotMatch(html, /查看结果预览/, "默认折叠态不应外露逐条结果预览入口");
});

test("3. 专员实时流式输出与 phase=tool（detail=pi.read）：翻译中文工具名并实时展示流式正文", () => {
  const { fe, dept, mission, snapshot } = makeBaseContext();
  const tFe = "t-fe-stream" as TaskId;
  const feTask: Task = {
    id: tFe, missionId: M1, departmentId: DEPT_ID, depth: 2, parentTaskId: "t-head" as TaskId,
    ownerRoleId: fe.id, effectiveOwnerRoleId: fe.id, assignedByRunId: "run-head-1" as RunId,
    spec: { title: "排查空态过滤条件", instructions: "检查 DepartmentAgentChat.tsx", hardConstraints: [] },
    criteriaIds: [], rev: 1, resultArtifactId: null, reviewNote: null, state: "running",
  };
  const liveRun = makeRun("run-fe-tool", fe.id, M1, tFe, "running", 1, 30_000);
  const tree: MissionTree = {
    root: mission, tasks: [feTask], dependencies: [], runs: [liveRun], outputs: [],
    approvals: [], artifacts: [], cursor: 7, incidents: [],
    heartbeats: [{
      runId: liveRun.id, missionId: M1, taskId: tFe, roleId: fe.id,
      phase: "tool", detail: "pi.read", lastHeartbeatAt: 31_000, updatedAt: 31_000,
    }],
    unresolvedEffects: [], reviews: [],
  };

  // Tool phase without stream yet -> translates detail "pi.read" into Chinese "读取文件".
  const toolHtml = harness.renderRoleChat({
    role: fe, displayName: fe.profile.title, department: dept,
    snapshot: { ...snapshot, running: [liveRun] },
    missionTrees: { [M1]: tree },
  });
  assert.match(toolHtml, /data-worklog-live-phase="tool"/);
  assert.match(toolHtml, /正在读取文件/);
  assert.doesNotMatch(toolHtml, /pi\.read/);

  // Streaming text active -> renders Markdown stream inline with streaming cursor.
  const stream: StreamDraft = {
    key: "stream-fe-1", runId: liveRun.id, attempt: 1, messageId: null, missionId: M1,
    roleId: fe.id, text: "已定位第 347 行空态判定问题，正在接入 **RoleWorklogPanel**。",
  };
  const streamHtml = harness.renderRoleChat({
    role: fe, displayName: fe.profile.title, department: dept,
    snapshot: { ...snapshot, running: [liveRun] },
    missionTrees: { [M1]: tree },
    streams: [stream],
  });
  assert.match(streamHtml, /data-worklog-live-phase="streaming"/);
  assert.match(streamHtml, /data-worklog-live-stream="true"/);
  assert.match(streamHtml, /已定位第 347 行空态判定问题/);
  assert.match(streamHtml, /<strong>RoleWorklogPanel<\/strong>/);
  assert.match(streamHtml, /class="stream-cursor"/);
});

test("4. 刷新持久化还原：无实时流与 toolTraces，仅靠 completedMissionTrees 还原上下文、产出、改派、异常与成品按钮，并折叠旧任务", () => {
  const { fe, be, dept, snapshot } = makeBaseContext();
  const artId = "art-fe-report" as ArtifactId;
  const tNew = "t-done-new" as TaskId;
  const tOld = "t-done-old" as TaskId;

  const doneMissionNew: Mission = {
    id: M_DONE_1, depth: 0, companyId: CO, executiveRoleId: EXEC_ID, sourceMessageId: "m-d1" as MessageId,
    title: "新完结项目 · 工作台体验升级", goal: "完成窄屏与深色主题打磨",
    acceptance: [{ id: "C1", requirement: "窄屏无横向溢出", check: "390px 实测通过" }],
    hardConstraints: [], rev: 1, epoch: 1, controlState: "completed", resultArtifactId: artId,
  };
  const doneMissionOld: Mission = {
    id: M_DONE_2, depth: 0, companyId: CO, executiveRoleId: EXEC_ID, sourceMessageId: "m-d2" as MessageId,
    title: "早期项目 · 主题变量重构", goal: "清理硬编码色值",
    acceptance: [], hardConstraints: [], rev: 1, epoch: 1, controlState: "completed", resultArtifactId: null,
  };

  const newTask: Task = {
    id: tNew, missionId: M_DONE_1, departmentId: DEPT_ID, depth: 2, parentTaskId: "t-p1" as TaskId,
    ownerRoleId: be.id, effectiveOwnerRoleId: fe.id, assignedByRunId: "run-0" as RunId,
    reassignment: { roleId: fe.id, assignedByRunId: "run-0" as RunId, note: "涉及 CSS 布局改由前端接手", updatedAt: 40_000 },
    spec: { title: "补齐双主题与窄屏兼容", instructions: "全部使用 tokens.css 语义变量", hardConstraints: [] },
    criteriaIds: ["C1"], rev: 2, resultArtifactId: artId, reviewNote: null, state: "passed",
  };
  const oldTask: Task = {
    id: tOld, missionId: M_DONE_2, departmentId: DEPT_ID, depth: 2, parentTaskId: "t-p2" as TaskId,
    ownerRoleId: fe.id, effectiveOwnerRoleId: fe.id, assignedByRunId: "run-0" as RunId,
    spec: { title: "清理历史样式色值", instructions: "替换全部十六进制色值", hardConstraints: [] },
    criteriaIds: [], rev: 1, resultArtifactId: null, reviewNote: null, state: "passed",
  };

  const runNew = makeRun("run-done-new", fe.id, M_DONE_1, tNew, "succeeded", 2, 42_000);
  const runOld = makeRun("run-done-old", fe.id, M_DONE_2, tOld, "succeeded", 1, 10_000);
  const art: ArtifactSummary = {
    id: artId, missionId: M_DONE_1, taskId: tNew, runId: runNew.id,
    logicalId: "asset-fe-1" as Id<"asset">, version: 2, parentArtifactId: null,
    title: "双主题兼容验收报告.md", kind: "deliverable", mediaType: "text/markdown",
    contentHash: "sha256:123", sizeBytes: 2048, checks: [], verificationLevel: "peer_reviewed", createdAt: 45_000,
  };
  const incident: IncidentRecord = {
    id: "inc-resolved-1" as IncidentId, missionId: M_DONE_1, taskId: tNew, runId: runNew.id,
    ownerRoleId: fe.id, supervisorRoleId: HEAD_ID, kind: "timeout", severity: "warning",
    failureKey: "request_timeout", detail: { reason: "初次构建超时" },
    state: "resolved", resolutionNote: "已重试并完成验收", escalatedTo: null,
    createdAt: 41_000, updatedAt: 43_000, resolvedAt: 43_000,
  };

  const treeNew: MissionTree = {
    root: doneMissionNew, tasks: [newTask], dependencies: [], runs: [runNew],
    outputs: [{ runId: runNew.id, messageId: null, missionId: M_DONE_1, text: "已完成双主题和 390px 窄屏适配并提交验收报告。", receipt: makeReceipt(), createdAt: 44_000 }],
    approvals: [], artifacts: [art], cursor: 10, incidents: [incident], heartbeats: [], unresolvedEffects: [], reviews: [],
  };
  const treeOld: MissionTree = {
    root: doneMissionOld, tasks: [oldTask], dependencies: [], runs: [runOld],
    outputs: [{ runId: runOld.id, messageId: null, missionId: M_DONE_2, text: "已清理全部旧硬编码色值。", receipt: makeReceipt(), createdAt: 11_000 }],
    approvals: [], artifacts: [], cursor: 3, incidents: [], heartbeats: [], unresolvedEffects: [], reviews: [],
  };

  const html = harness.renderRoleChat({
    role: fe, displayName: fe.profile.title, department: dept,
    snapshot: { ...snapshot, missions: [], completedMissions: [doneMissionNew, doneMissionOld] },
    completedMissionTrees: { [M_DONE_1]: treeNew, [M_DONE_2]: treeOld },
  });

  assert.doesNotMatch(html, /data-worklog-empty="true"/);
  assert.match(html, /data-worklog-reassignment="true"/);
  assert.match(html, /涉及 CSS 布局改由前端接手/);
  assert.match(html, /已完成双主题和 390px 窄屏适配/);
  assert.match(html, /已重试并完成验收/);
  assert.match(html, new RegExp(`data-worklog-open-file="${artId}"`));
  assert.match(html, /双主题兼容验收报告\.md/);
  assert.match(html, /data-worklog-past-count="1"/, "全完结时最近 1 条默认展开，其余收入过往任务折叠区");
  assert.match(html, /过往任务记录（1）/);
});

test("5. 空闲成员（无任务/无轨迹/无直聊/无审批）保持原有空态占位", () => {
  const { idle, dept, snapshot } = makeBaseContext();
  const worklog = buildRoleWorklog({
    role: idle, department: dept, snapshot, missionTrees: {}, completedMissionTrees: {},
    streams: [], toolTraces: [],
  });
  assert.equal(worklog.hasContent, false);

  const html = harness.renderRoleChat({
    role: idle, displayName: idle.profile.title, department: dept, snapshot,
  });
  assert.match(html, /data-worklog-empty="true"/);
  assert.match(html, /直接与「待命测试专员」对话/);
  assert.doesNotMatch(html, /data-role-worklog=/);
});

test("6. mergeTraceList 多角色并发按角色保底留存（每角色至少 100 条、总上限 600 条、startedAt 升序）", () => {
  const mk = (roleId: RoleId, idx: number, startedAt: number): ToolTraceRecord => ({
    seq: idx, kind: "tool.end", runId: (`run-${roleId}`) as RunId, attempt: 1,
    missionId: M1, messageId: null, roleId, callId: `${roleId}-${idx}`,
    tool: "pi.read", argsSummary: `file-${idx}.ts`, status: "ok", durationMs: 10, startedAt, text: "",
  });

  // Role B (older, 80 traces) + Role C (older, 120 traces) + Role A (newest burst, 560 traces) = 760 total.
  const incoming: ToolTraceRecord[] = [];
  for (let i = 0; i < 80; i += 1) incoming.push(mk(BE_ID, i, 1_000 + i));
  for (let i = 0; i < 120; i += 1) incoming.push(mk(HEAD_ID, i, 2_000 + i));
  for (let i = 0; i < 560; i += 1) incoming.push(mk(FE_ID, i, 10_000 + i));

  const merged = mergeTraceList([], incoming);
  assert.equal(merged.length, 600, "总条数应严格封顶 600 条");

  const beCount = merged.filter(t => t.roleId === BE_ID).length;
  const headCount = merged.filter(t => t.roleId === HEAD_ID).length;
  const feCount = merged.filter(t => t.roleId === FE_ID).length;
  assert.equal(beCount, 80, "低频角色 B 的 80 条旧轨迹不应被高频角色 A 挤掉");
  assert.equal(headCount, 100, "中频角色 C 应至少保底留存最近 100 条轨迹");
  assert.equal(feCount, 420, "高频角色 A 占用剩余全部配额（420 条）");

  for (let i = 1; i < merged.length; i += 1) {
    assert.ok(merged[i]!.startedAt >= merged[i - 1]!.startedAt, "最终结果必须按 startedAt 升序排列");
  }
});

test("7. 组长与专员内部工具中文名映射完整覆盖，且 Demo missionTrees 正常渲染", () => {
  const requiredTools = [
    "task.view", "task.review", "task.report", "task.depend", "task.retry", "task.reassign",
    "task.cancel_subtask", "task.approve_scope", "task.report_blocker",
    "task.git_diff", "task.git_merge", "task.git_rollback",
    "artifact.submit", "artifact.review", "artifact.read",
    "incident.escalate", "incident.resolve", "role.configure", "role.retire",
    "desktop.attach", "desktop.detach",
    "pi.host.app", "pi.vault.list", "pi.mail.list", "pi.mail.read", "pi.mail.send",
  ];
  for (const tool of requiredTools) {
    const label = formatToolDisplayName(tool);
    assert.notEqual(label, "调用内置能力", `工具 ${tool} 必须有专属中文名映射`);
    assert.ok(label.length >= 2, `工具 ${tool} 中文名不应为空`);
  }
  assert.equal(formatToolDetailText("pi.read"), "读取文件");
  assert.equal(formatToolDetailText("task.git_diff src/App.tsx"), "审查分支代码改动 · src/App.tsx");

  // Verify demo projection builds missionTrees cleanly and renders both head & specialist worklogs.
  const demo = harness.getDemoProjection();
  const launchDept = demo.snapshot.departments.find(d => d.id === "dept-launch");
  assert.ok(launchDept, "demo 应包含发布小组");
  const headHtml = harness.renderRoleChat({
    role: launchDept.head, displayName: launchDept.head.profile.title,
    department: launchDept, snapshot: demo.snapshot, missionTrees: demo.missionTrees,
  });
  assert.doesNotMatch(headHtml, /data-worklog-empty="true"/);
  assert.match(headHtml, /data-worklog-review-note="true"/);

  const schedSp = launchDept.specialists[0]!;
  const spHtml = harness.renderRoleChat({
    role: schedSp, displayName: schedSp.profile.title,
    department: launchDept, snapshot: demo.snapshot, missionTrees: demo.missionTrees,
  });
  assert.doesNotMatch(spHtml, /data-worklog-empty="true"/);
  assert.match(spHtml, /data-worklog-live-phase="thinking"/);
});

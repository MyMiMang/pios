import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import {
  INCIDENT_KINDS, RUN_PHASES,
  type CompanyId, type ConsoleSnapshot, type DepartmentId, type DepartmentView, type Id,
  type IncidentId, type IncidentRecord, type InboxMessage, type MessageId, type Mission,
  type MissionId, type MissionTree, type ModelPick, type RoleId, type RoleView, type Run,
  type RunHeartbeatRecord, type RunId, type SegmentId, type Task, type TaskId, type VersionId,
} from "@pios/contracts";
import { formatRunFailureText } from "../apps/console/src/api/chat-format.ts";
import { projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import {
  aggregateRoleSupervision, buildMissionSupervisionSummary, buildRoleNameMap,
  formatEscalationTargetLabel, formatIncidentKindLabel, formatIncidentStateLabel,
  formatRunPhaseLabel, resolveEffectiveTaskOwner,
} from "../apps/console/src/api/supervision-format.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";

interface SupervisionHarnessApi {
  readonly renderChatView: (data: ConsoleProjection) => string;
  readonly renderGlobalBoard: (data: ConsoleProjection) => string;
  readonly renderDepartmentsView: (data: ConsoleProjection, selectedRoleId: RoleId | null) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-supervision-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatView } from "/src/components/ChatView.tsx";
import { DepartmentsView } from "/src/components/DepartmentsView.tsx";
import { GlobalMissionsBoard } from "/src/components/GlobalMissionsBoard.tsx";
import { aggregateRoleSupervision, buildRoleNameMap } from "/src/api/supervision-format.ts";

const noop = async () => false;
const phase3 = {
  routines: [], routineBusyKey: null, refreshRoutines: async () => [],
  saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noop, removeRoutine: noop, runRoutineNow: noop,
  voiceConfig: null, voiceBusyKey: null, speakingId: null, refreshVoiceConfig: async () => null,
  saveVoiceConfig: async () => ({ ok: false, message: "" }), speakText: noop, stopAudio: () => {},
  transcribeAudio: async () => null, extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [],
  saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noop, testExtChannel: async () => null,
  sendExtChannelMessage: noop, evolutionEffects: [], reflectBusy: false, refreshEvolutionEffects: async () => [],
  runEvolutionReflect: async () => {}, directTurns: [], directSendingKeys: new Set(), sendDirectRoleMessage: noop,
};
const piSession = {
  segments: [], segmentsLoading: false, segmentBusy: false, refreshSegments: async () => [],
  selectSegment: noop, createSegment: noop, renameSegment: noop, removeSegment: noop,
  chatApprovals: [], approvalBusyId: null, refreshChatApprovals: async () => {}, respondChatApproval: noop,
  runControlBusy: false, abortActiveRun: noop, steerActiveRun: noop, followUpActiveRun: noop, diffArtifact: async () => null,
};

export const renderChatView = (data) =>
  renderToStaticMarkup(createElement(ChatView, {
    isDemo: false, data, onOpenDesktop: () => {}, activeStreams: [], piSession, phase3,
    channels: [], prompts: [], replyMissionId: null, importBusyKey: null,
    onSelectExecutiveModel: () => {}, onSend: async () => true,
    onImportLocalFile: async () => null, onRemoveImport: async () => true, onPreviewImport: () => {},
    onTurnTopic: () => {}, onPauseMission: () => {}, onResumeMission: () => {}, onCancelMission: () => {},
    onConfirmEffects: () => {}, onRespondApproval: () => {}, onPeekSpecialist: () => {}, onGoFiles: () => {},
    onSetReplyMission: () => {}, onOpenModelSettings: () => {}, onShowToast: () => {},
  }));

export const renderGlobalBoard = (data) => {
  const roleNames = buildRoleNameMap(data.snapshot);
  const supervision = aggregateRoleSupervision(data.missionTrees, roleNames);
  return renderToStaticMarkup(createElement(GlobalMissionsBoard, {
    isDemo: false, data, supervision,
    onSelectRole: () => {}, onPauseMission: () => {}, onResumeMission: () => {},
    onCancelMission: () => {}, onGoFiles: () => {},
  }));
};

export const renderDepartmentsView = (data, selectedRoleId) =>
  renderToStaticMarkup(createElement(DepartmentsView, {
    isDemo: false, data, activeStreams: [], phase3, channels: [],
    selectedRoleId, mobileDetailOpen: false, browserBusyRunId: null, browserReleaseNotice: null,
    onSelectRole: () => {}, onMobileBack: () => {}, onOpenCreateDept: () => {}, onOpenHire: () => {},
    onOpenEditRole: () => {}, onOpenRetireRole: () => {}, onOpenArchiveDept: () => {},
    onPauseMission: () => {}, onTakeover: () => {}, onHostTakeover: () => {}, onHostRelease: () => {},
    onUpdateBrowser: () => {},
  }));
`;

let server: ViteDevServer;
let harness: SupervisionHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-supervision-harness",
      resolveId(id) {
        return id === virtualId ? virtualId : null;
      },
      load(id) {
        return id === virtualId ? harnessSource : null;
      },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as SupervisionHarnessApi;
});

after(async () => {
  await server?.close();
});

const PICK: ModelPick = { provider: "api", model: "gpt-5-4", thinking: null, fast: false };
const CO = "co-sup" as CompanyId;
const SEG = "seg-sup" as SegmentId;
const EXEC_ROLE = "role-exec" as RoleId;
const HEAD_ROLE = "role-head" as RoleId;
const SP_A = "role-sp-a" as RoleId;
const SP_B = "role-sp-b" as RoleId;
const DEPT_ID = "dept-report" as DepartmentId;
const MISSION_ID = "mission-sup" as MissionId;
const MSG_ID = "msg-sup" as MessageId;
const PARENT_TASK = "task-parent" as TaskId;
const TASK_A = "task-a" as TaskId;
const TASK_B = "task-b" as TaskId;

function makeRole(id: RoleId, kind: RoleView["kind"], title: string, deptId: DepartmentId | null): RoleView {
  const ver = `ver-${id}` as VersionId;
  const profile = {
    id: ver,
    roleId: id,
    kind,
    parentId: null,
    version: 1,
    authoredBy: "owner" as Id<"owner">,
    createdAt: 1000,
    title,
    responsibilities: [title],
    persona: "务实",
    modelRoute: PICK,
    skillRefs: [],
    toolCaps: [],
    workspaceTemplate: "default",
    hireReason: title,
  };
  if (kind === "executive") {
    return {
      companyId: CO, id, kind: "executive", departmentId: null, profileHead: ver, rev: 1, status: "active", profile,
    };
  }
  return {
    companyId: CO, id, kind, departmentId: deptId ?? DEPT_ID, profileHead: ver, rev: 1, status: "active", profile,
  };
}

function makeRun(id: string, roleId: RoleId, taskId: TaskId | null, state: Run["state"]): Run {
  return {
    id: id as RunId,
    target: taskId ? { kind: "task", taskId } : { kind: "mission", missionId: MISSION_ID },
    targetRev: 1,
    missionId: MISSION_ID,
    missionEpoch: 1,
    roleId,
    roleVersionId: `ver-${roleId}` as VersionId,
    attempt: 1,
    execSessionId: `sess-${id}` as Id<"session">,
    workspace: `ws-${id}` as Id<"workspace">,
    modelSnapshot: PICK,
    state,
    checkpoint: null,
    pendingUnknownEffects: [],
    reconciliation: null,
    failureKey: state === "failed" ? "connection_reset" : null,
    consecutiveFailures: state === "failed" ? 1 : 0,
    createdAt: 1200,
  };
}

function makeTask(params: {
  readonly id: TaskId;
  readonly depth: 1 | 2;
  readonly title: string;
  readonly ownerRoleId: RoleId;
  readonly effectiveOwnerRoleId?: RoleId;
  readonly state: Task["state"];
  readonly reassignment?: Task["reassignment"];
}): Task {
  const base = {
    id: params.id,
    missionId: MISSION_ID,
    departmentId: DEPT_ID,
    ownerRoleId: params.ownerRoleId,
    effectiveOwnerRoleId: params.effectiveOwnerRoleId ?? params.ownerRoleId,
    assignedByRunId: "run-head" as RunId,
    ...(params.reassignment ? { reassignment: params.reassignment } : {}),
    spec: { title: params.title, instructions: `完成 ${params.title}`, hardConstraints: [] },
    criteriaIds: ["c1"],
    rev: 1,
    resultArtifactId: null,
    reviewNote: null,
    state: params.state,
  };
  return params.depth === 1
    ? { ...base, depth: 1, parentTaskId: null }
    : { ...base, depth: 2, parentTaskId: PARENT_TASK };
}

function makeIncident(overrides: Omit<Partial<IncidentRecord>, "id" | "runId"> & {
  readonly id: string;
  readonly runId: string;
  readonly ownerRoleId: RoleId;
  readonly kind: IncidentRecord["kind"];
}): IncidentRecord {
  return {
    missionId: MISSION_ID,
    taskId: TASK_A,
    supervisorRoleId: HEAD_ROLE,
    severity: "error",
    failureKey: "connection_reset",
    detail: {},
    state: "open",
    resolutionNote: null,
    escalatedTo: null,
    createdAt: 2000,
    updatedAt: 2000,
    resolvedAt: null,
    ...overrides,
    id: overrides.id as IncidentId,
    runId: overrides.runId as RunId,
  };
}

function makeFixture(params: {
  readonly tasks: readonly Task[];
  readonly runs: readonly Run[];
  readonly incidents: readonly IncidentRecord[];
  readonly heartbeats: readonly RunHeartbeatRecord[];
}): { readonly snapshot: ConsoleSnapshot; readonly tree: MissionTree; readonly roleNames: Readonly<Record<string, string>> } {
  const executive = makeRole(EXEC_ROLE, "executive", "派司", null);
  const head = makeRole(HEAD_ROLE, "head", "报告组长", DEPT_ID);
  const spA = makeRole(SP_A, "specialist", "员工 A", DEPT_ID);
  const spB = makeRole(SP_B, "specialist", "员工 B", DEPT_ID);
  const dept: DepartmentView = {
    companyId: CO, id: DEPT_ID, name: "报告小组", charter: "撰写分析报告",
    headRoleId: HEAD_ROLE, kind: "standing", missionId: MISSION_ID, lifecycle: "active", rev: 1,
    head, specialists: [spA, spB], activeTasks: params.tasks.length, liveRuns: params.runs.length, waiting: 0,
  };
  const mission: Mission = {
    id: MISSION_ID, depth: 0, companyId: CO, executiveRoleId: EXEC_ROLE, sourceMessageId: MSG_ID,
    title: "Q2 竞品分析报告", goal: "交付核实后的报告",
    acceptance: [{ id: "c1", requirement: "核实事实", check: "可读" }],
    hardConstraints: [], rev: 1, epoch: 1, controlState: "active", resultArtifactId: null,
  };
  const msg: InboxMessage = {
    id: MSG_ID, clientId: "c-sup", requestHash: "h-sup", segmentId: SEG, ephemeral: false,
    replyToId: null, targetMissionId: MISSION_ID, targetEpoch: 1,
    executiveRoleVersionId: executive.profileHead, executiveModelSnapshot: PICK,
    content: "帮我做一份 Q2 竞品分析报告", attachments: [], createdAt: 1000,
  };
  const snapshot: ConsoleSnapshot = {
    snapshotSeq: 5, cursor: 5,
    company: {
      id: CO, ownerPrincipal: "owner" as Id<"owner">, executiveRoleId: EXEC_ROLE, segmentId: SEG,
      allowedModels: [{ provider: "api", model: "gpt-5-4" }], orgRev: 1, rulesEpoch: 1,
    },
    executive, departments: [dept], missions: [mission], tasks: params.tasks,
    replies: [], messages: [msg], running: params.runs, waiting: [], recent: [],
  };
  const tree: MissionTree = {
    outputs: [], root: mission, tasks: params.tasks, dependencies: [], runs: params.runs,
    approvals: [], artifacts: [], cursor: 5,
    incidents: params.incidents, heartbeats: params.heartbeats,
    unresolvedEffects: [], reviews: [],
  };
  return { snapshot, tree, roleNames: buildRoleNameMap(snapshot) };
}

test("formatRunFailureText covers all 12 new supervision & network error codes with readable Chinese", () => {
  const fallback = formatRunFailureText("nonexistent_code_xyz");
  const expectedKeys = [
    "connection_reset",
    "socket_timeout",
    "tls_error",
    "context_budget_exceeded",
    "incomplete_stream",
    "turn_limit",
    "stalled",
    "approval_timeout",
    "unknown_effects",
    "policy_violation",
    "restart_interrupted",
    "circuit_open",
  ] as const;

  const seen = new Set<string>();
  for (const key of expectedKeys) {
    const text = formatRunFailureText(key);
    assert.ok(text.length >= 12, `${key} should return readable Chinese guidance`);
    assert.notEqual(text, fallback, `${key} must not fall back to generic error`);
    assert.equal(seen.has(text), false, `${key} should have a distinct message`);
    seen.add(text);
  }
  assert.match(formatRunFailureText("connection_reset"), /重置断开/);
  assert.match(formatRunFailureText("tls_error"), /安全证书/);
  assert.doesNotMatch(formatRunFailureText("context_budget_exceeded"), /翻篇/);
  assert.match(formatRunFailureText("context_budget_exceeded"), /容量上限/);
  assert.match(formatRunFailureText("context_budget_exceeded", "chat"), /翻篇/);
  assert.match(formatRunFailureText("stalled"), /直属上级/);
  assert.match(formatRunFailureText("circuit_open"), /熔断/);
});

test("phase, incident kind, state, and escalation target label mappings cover full contract enums", () => {
  for (const phase of RUN_PHASES) {
    assert.ok(formatRunPhaseLabel(phase).length > 0);
  }
  assert.equal(formatRunPhaseLabel("booting"), "启动中");
  assert.equal(formatRunPhaseLabel("thinking"), "思考中");
  assert.equal(formatRunPhaseLabel("tool"), "执行工具");
  assert.equal(formatRunPhaseLabel("streaming"), "输出中");
  assert.equal(formatRunPhaseLabel("waiting_approval"), "等待确认");
  assert.equal(formatRunPhaseLabel("draining"), "正在停下");

  for (const kind of INCIDENT_KINDS) {
    assert.ok(formatIncidentKindLabel(kind).length > 0);
  }
  assert.equal(formatIncidentStateLabel("open"), "待上级处理");
  assert.equal(formatIncidentStateLabel("acknowledged"), "处理中");
  assert.equal(formatIncidentStateLabel("escalated"), "已升级");
  assert.equal(formatIncidentStateLabel("resolved"), "已解决");
  assert.equal(formatEscalationTargetLabel("executive"), "总经理");
  assert.equal(formatEscalationTargetLabel("owner"), "老板");
});

test("buildMissionSupervisionSummary isolates failed branch A while keeping healthy branch B live", () => {
  const parent = makeTask({ id: PARENT_TASK, depth: 1, title: "统筹报告", ownerRoleId: HEAD_ROLE, state: "running" });
  const taskA = makeTask({ id: TASK_A, depth: 2, title: "数据抓取 A", ownerRoleId: SP_A, state: "failed" });
  const taskB = makeTask({ id: TASK_B, depth: 2, title: "正文撰写 B", ownerRoleId: SP_B, state: "running" });
  const runA = makeRun("run-a", SP_A, TASK_A, "failed");
  const runB = makeRun("run-b", SP_B, TASK_B, "running");
  const incA = makeIncident({
    id: "inc-a", runId: "run-a", ownerRoleId: SP_A, taskId: TASK_A,
    kind: "run_failed", failureKey: "socket_timeout", state: "open", supervisorRoleId: HEAD_ROLE,
  });
  const staleHbA: RunHeartbeatRecord = {
    runId: "run-a" as RunId, missionId: MISSION_ID, taskId: TASK_A, roleId: SP_A,
    phase: "thinking", detail: "旧心跳", lastHeartbeatAt: 1500, updatedAt: 1500,
  };
  const liveHbB: RunHeartbeatRecord = {
    runId: "run-b" as RunId, missionId: MISSION_ID, taskId: TASK_B, roleId: SP_B,
    phase: "tool", detail: "核对表格数据", lastHeartbeatAt: 2500, updatedAt: 2500,
  };

  const { tree, roleNames } = makeFixture({
    tasks: [parent, taskA, taskB],
    runs: [runA, runB],
    incidents: [incA],
    heartbeats: [staleHbA, liveHbB],
  });
  const summary = buildMissionSupervisionSummary(tree, roleNames);

  assert.equal(summary.activeIncidentCount, 1);
  assert.equal(summary.ownerEscalatedIncidents.length, 0);
  assert.equal(summary.activeIncidents[0]?.handlerLabel, "报告组长");
  assert.equal(summary.activeIncidents[0]?.stateLabel, "待上级处理");
  assert.equal(summary.activeIncidents[0]?.level, "normal");
  assert.match(summary.activeIncidents[0]?.summaryText ?? "", /超时未响应/);

  // Branch A's stale heartbeat from failed run must not show as live
  assert.equal(summary.tasksById[TASK_A]?.latestHeartbeat, null);
  assert.equal(summary.tasksById[TASK_A]?.activeIncidentCount, 1);
  assert.equal(summary.tasksById[TASK_A]?.latestActiveIncident?.id, "inc-a");

  // Branch B stays healthy with live tool heartbeat
  assert.equal(summary.tasksById[TASK_B]?.isRunning, true);
  assert.equal(summary.tasksById[TASK_B]?.activeIncidentCount, 0);
  assert.equal(summary.tasksById[TASK_B]?.latestHeartbeat?.phase, "tool");
  assert.equal(summary.tasksById[TASK_B]?.latestHeartbeat?.phaseLabel, "执行工具");
  assert.equal(summary.roles[SP_B]?.latestHeartbeat?.phaseLabel, "执行工具");
});

test("effectiveOwnerRoleId reassignment, fallback, escalation chain, and resolution zeroing", () => {
  const reassignedTask = makeTask({
    id: TASK_A, depth: 2, title: "数据抓取 A", ownerRoleId: SP_A, effectiveOwnerRoleId: SP_B, state: "running",
    reassignment: { roleId: SP_B, assignedByRunId: "run-head" as RunId, note: "A 渠道受限，改派 B 接手", updatedAt: 3000 },
  });
  const legacyTaskOwner = resolveEffectiveTaskOwner(
    { ownerRoleId: SP_A, effectiveOwnerRoleId: undefined, reassignment: undefined },
    { [SP_A]: "员工 A", [SP_B]: "员工 B" },
  );
  assert.equal(legacyTaskOwner.roleId, SP_A);
  assert.equal(legacyTaskOwner.reassigned, false);

  const runB2 = makeRun("run-b2", SP_B, TASK_A, "running");
  const incExec = makeIncident({
    id: "inc-circuit", runId: "run-a", ownerRoleId: SP_A, taskId: TASK_A,
    kind: "circuit_open", failureKey: "circuit_open", state: "escalated",
    escalatedTo: "executive", supervisorRoleId: EXEC_ROLE,
    resolutionNote: "连续失败两次，已转总经理评估", updatedAt: 2800,
  });
  const incOwner = makeIncident({
    id: "inc-owner", runId: "run-exec", ownerRoleId: EXEC_ROLE, taskId: null,
    kind: "escalated", failureKey: "unknown_effects", state: "escalated",
    escalatedTo: "owner", supervisorRoleId: null,
    resolutionNote: "已提交外部请求需老板确认结果", updatedAt: 3100,
  });
  const hbB2: RunHeartbeatRecord = {
    runId: "run-b2" as RunId, missionId: MISSION_ID, taskId: TASK_A, roleId: SP_B,
    phase: "streaming", detail: "输出报告草稿", lastHeartbeatAt: 3200, updatedAt: 3200,
  };

  const { snapshot, tree, roleNames } = makeFixture({
    tasks: [reassignedTask],
    runs: [runB2],
    incidents: [incExec, incOwner],
    heartbeats: [hbB2],
  });

  const summary = buildMissionSupervisionSummary(tree, roleNames);
  assert.equal(summary.reassignedTaskCount, 1);
  assert.equal(summary.tasksById[TASK_A]?.owner.roleId, SP_B);
  assert.equal(summary.tasksById[TASK_A]?.owner.roleName, "员工 B");
  assert.equal(summary.tasksById[TASK_A]?.owner.originalRoleId, SP_A);
  assert.equal(summary.tasksById[TASK_A]?.owner.reassigned, true);
  assert.equal(summary.tasksById[TASK_A]?.owner.reassignmentNote, "A 渠道受限，改派 B 接手");
  assert.equal(summary.roles[SP_B]?.reassignedInCount, 1);
  assert.equal(summary.roles[SP_A]?.tasks.length, 0);

  // Owner escalation sorts first and formats handler labels cleanly
  assert.equal(summary.activeIncidentCount, 2);
  assert.equal(summary.ownerEscalatedIncidents.length, 1);
  assert.equal(summary.executiveEscalatedIncidents.length, 1);
  assert.equal(summary.activeIncidents[0]?.id, "inc-owner");
  assert.equal(summary.activeIncidents[0]?.level, "owner");
  assert.equal(summary.activeIncidents[0]?.handlerLabel, "需老板核查");
  assert.equal(summary.activeIncidents[0]?.escalationLabel, "老板");
  assert.equal(summary.activeIncidents[1]?.id, "inc-circuit");
  assert.equal(summary.activeIncidents[1]?.level, "escalated");
  assert.equal(summary.activeIncidents[1]?.handlerLabel, "总经理");

  // Host projection routes reassigned task scene to effective owner SP_B
  const proj = projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [], missionTrees: { [MISSION_ID]: tree },
    completedTrees: {}, messageResults: {},
  });
  assert.ok(proj.scenes[SP_B]?.steps.some(s => s.includes("已改派接手任务：数据抓取 A")));
  assert.ok(!proj.scenes[SP_A]?.steps.some(s => s.includes("数据抓取 A")));

  // Resolving all incidents zeroes active count and owner-escalated list
  const resolvedTree: MissionTree = {
    ...tree,
    incidents: tree.incidents.map(i => ({ ...i, state: "resolved", resolvedAt: 4000 })),
  };
  const resolvedSummary = buildMissionSupervisionSummary(resolvedTree, roleNames);
  assert.equal(resolvedSummary.activeIncidentCount, 0);
  assert.equal(resolvedSummary.activeIncidents.length, 0);
  assert.equal(resolvedSummary.ownerEscalatedIncidents.length, 0);
  assert.equal(resolvedSummary.tasksById[TASK_A]?.activeIncidentCount, 0);

  const agg = aggregateRoleSupervision({ [MISSION_ID]: resolvedTree }, roleNames);
  assert.equal(agg.allActiveIncidents.length, 0);
  assert.equal(agg.ownerEscalatedIncidents.length, 0);
});

test("ChatView and DepartmentsView render read-only supervision posture without blocking approval buttons", () => {
  const parent = makeTask({ id: PARENT_TASK, depth: 1, title: "统筹报告", ownerRoleId: HEAD_ROLE, state: "running" });
  const taskA = makeTask({
    id: TASK_A, depth: 2, title: "数据抓取 A", ownerRoleId: SP_A, effectiveOwnerRoleId: SP_B, state: "running",
    reassignment: { roleId: SP_B, assignedByRunId: "run-head" as RunId, note: "改派 B 接手", updatedAt: 3000 },
  });
  const taskB = makeTask({ id: TASK_B, depth: 2, title: "正文撰写 B", ownerRoleId: SP_B, state: "running" });
  const runB = makeRun("run-b", SP_B, TASK_B, "running");
  const incOwner = makeIncident({
    id: "inc-ui-owner", runId: "run-a", ownerRoleId: SP_A, taskId: TASK_A,
    kind: "circuit_open", failureKey: "circuit_open", state: "escalated",
    escalatedTo: "owner", supervisorRoleId: null, resolutionNote: "多次熔断请老板留意方向", updatedAt: 3100,
  });
  const hbB: RunHeartbeatRecord = {
    runId: "run-b" as RunId, missionId: MISSION_ID, taskId: TASK_B, roleId: SP_B,
    phase: "tool", detail: "读取数据源", lastHeartbeatAt: 3200, updatedAt: 3200,
  };

  const { snapshot, tree } = makeFixture({
    tasks: [parent, taskA, taskB],
    runs: [runB],
    incidents: [incOwner],
    heartbeats: [hbB],
  });
  const proj = projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [], missionTrees: { [MISSION_ID]: tree },
    completedTrees: {}, messageResults: {},
  });

  const chatHtml = harness.renderChatView(proj);
  assert.match(chatHtml, /data-active-work-bar="main"/);
  assert.match(chatHtml, /data-active-work-count="1"/);
  assert.doesNotMatch(chatHtml, /data-proj-id="mission-sup"/, "主对话流不再重复堆叠大号项目进度卡");
  assert.doesNotMatch(chatHtml, /验收通过|打回重写|审批通过/);

  const boardHtml = harness.renderGlobalBoard(proj);
  assert.match(boardHtml, /data-global-mission-id="mission-sup"/);
  assert.match(boardHtml, /data-mission-live-heartbeat="tool"/);
  assert.match(boardHtml, /执行工具/);
  assert.match(boardHtml, /读取数据源/);
  assert.match(boardHtml, /data-execution-health="owner_required"/);
  assert.match(boardHtml, /需老板拍板/);
  assert.doesNotMatch(boardHtml, /验收通过|打回重写|审批通过/);

  const deptHtml = harness.renderDepartmentsView(proj, SP_B);
  assert.match(deptHtml, /data-dept-owner-incidents="true"/);
  assert.match(deptHtml, /data-role-supervision="true"/);
  assert.match(deptHtml, /已由 员工 A 改派给 员工 B（改派 B 接手）/);
  assert.match(deptHtml, /执行工具/);
  assert.match(deptHtml, /读取数据源/);
  assert.doesNotMatch(deptHtml, /验收通过|打回重写|审批通过/);

  // Once resolved, owner incident strip disappears cleanly in DepartmentsView & right-hand scene
  const resolvedProj: ConsoleProjection = {
    ...proj,
    missionTrees: {
      [MISSION_ID]: {
        ...tree,
        incidents: tree.incidents.map(i => ({ ...i, state: "resolved", resolvedAt: 4000 })),
      },
    },
  };
  const resolvedDeptHtml = harness.renderDepartmentsView(resolvedProj, SP_B);
  assert.doesNotMatch(resolvedDeptHtml, /data-dept-owner-incidents="true"/);
  const resolvedBoardHtml = harness.renderGlobalBoard(resolvedProj);
  assert.doesNotMatch(resolvedBoardHtml, /data-execution-health="owner_required"|需老板拍板/);
});

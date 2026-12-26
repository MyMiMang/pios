import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ApprovalCard, ApprovalId, ArtifactId, ArtifactSummary, CompanyId, ConsoleSnapshot, DepartmentId,
  DepartmentView, Id, InboxMessage, MessageId, Mission, MissionId, MissionQueueEntry,
  MissionTree, ModelPick, ModelReceipt, RoleId, RoleView, Run, RunId, RunOutput, Task, TaskId, VersionId, WorkProgress,
} from "@pios/contracts";
import { parseCompletionReceipt } from "../apps/console/src/api/completion-receipt-format.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";

interface A1A2Harness {
  readonly renderChatView: (data: ConsoleProjection, workProgress?: readonly WorkProgress[]) => string;
  readonly renderActiveBar: (
    data: ConsoleProjection,
    workProgress?: readonly WorkProgress[],
    defaultExpanded?: boolean,
  ) => string;
  readonly renderDeptBanner: (data: ConsoleProjection, defaultExpanded?: boolean) => string;
  readonly renderGlobalBoard: (data: ConsoleProjection) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-top-summary-and-compact-receipt.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { aggregateRoleSupervision, buildRoleNameMap } from "/src/api/supervision-format.ts";
import { ActiveWorkSummaryBar, collectMainActiveWorkItems } from "/src/components/ActiveWorkSummaryBar.tsx";
import { ChatView } from "/src/components/ChatView.tsx";
import { DepartmentMissionBanner } from "/src/components/DepartmentMissionBanner.tsx";
import { GlobalMissionsBoard } from "/src/components/GlobalMissionsBoard.tsx";

const noop = () => {};
const noopAsync = async () => false;
const piSessionStub = {
  segments: [], segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [],
  approvalBusyId: null, refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync,
  renameSegment: noopAsync, removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync,
  abortActiveRun: noopAsync, refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};
const phase3Stub = {
  routines: [], routinesLoading: false, routineBusyKey: null, voiceConfig: null, voiceBusyKey: null,
  speakingId: null, directTurns: [], directBusyRoleId: null, lastError: null, refreshRoutines: async () => [],
  createRoutine: noopAsync, updateRoutine: noopAsync, deleteRoutine: noopAsync, runRoutineNow: noopAsync,
  refreshVoice: async () => null, saveVoice: noopAsync, transcribeAudio: async () => null,
  speakText: async () => {}, stopSpeaking: noop, sendDirectToRole: noopAsync, clearDirectError: noop,
};

export const renderChatView = (data, workProgress = []) => renderToStaticMarkup(createElement(ChatView, {
  isDemo: false, data, onOpenDesktop: noop, activeStreams: [], workProgress,
  onCancelAsyncTask: async () => {}, onGoDepartments: noop,
  piSession: piSessionStub, phase3: phase3Stub, channels: CHANNEL_CATALOG, prompts: [],
  replyMissionId: null, importBusyKey: null, onSelectExecutiveModel: noop, onSend: noopAsync,
  onImportLocalFile: async () => null, onRemoveImport: noopAsync, onPreviewImport: noop,
  onTurnTopic: noop, onPauseMission: noop, onResumeMission: noop, onCancelMission: noop,
  onRestoreMission: noop, onConfirmEffects: noop, onRespondApproval: noop,
  onPeekSpecialist: noop, onGoFiles: noop, onSetReplyMission: noop,
  onOpenModelSettings: noop, onOpenBrain: noop, onShowToast: noop,
}));

export const renderActiveBar = (data, workProgress = [], defaultExpanded = false) => {
  const items = collectMainActiveWorkItems(data, workProgress);
  return renderToStaticMarkup(createElement(ActiveWorkSummaryBar, {
    scope: "main", items, defaultExpanded,
    onSelectRole: noop, onCancelAsyncTask: async () => {}, onOpenScene: noop, sceneActionLabel: "看小组",
  }));
};

export const renderDeptBanner = (data, defaultExpanded = false) => {
  const dept = data.snapshot.departments[0];
  return renderToStaticMarkup(createElement(DepartmentMissionBanner, {
    department: dept, currentRoleId: dept.head.id, snapshot: data.snapshot,
    missionTrees: data.missionTrees, completedMissionTrees: data.completedMissionTrees,
    defaultExpanded, onSelectRole: noop, onGoFiles: noop,
  }));
};

export const renderGlobalBoard = (data) => renderToStaticMarkup(createElement(GlobalMissionsBoard, {
  isDemo: false, data,
  supervision: aggregateRoleSupervision(data.missionTrees, buildRoleNameMap(data.snapshot)),
  onSelectRole: noop, onPauseMission: noop, onResumeMission: noop,
  onCancelMission: noop, onRestoreMission: noop, onGoFiles: noop,
}));
`;

let server: ViteDevServer;
let harness: A1A2Harness;

const PICK: ModelPick = { provider: "api", model: "gemini-3-flash", thinking: "medium", fast: false };
const DEPT_ID = "dept-eng" as DepartmentId;
const HEAD_ID = "role-head" as RoleId;
const SP_ID = "role-fe" as RoleId;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "console-top-summary-and-compact-receipt-virtual",
      resolveId(id) { return id === virtualId ? id : undefined; },
      load(id) { return id === virtualId ? harnessSource : undefined; },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as A1A2Harness;
});

after(async () => {
  await server?.close();
});

function makeDepartment(coId: CompanyId, missionId: MissionId | null): DepartmentView {
  const makeRole = (id: RoleId, kind: "head" | "specialist", title: string): RoleView => ({
    id, companyId: coId, departmentId: DEPT_ID, kind, status: "active", rev: 1,
    profileHead: (`ver-${id}`) as VersionId,
    profile: {
      id: (`ver-${id}`) as VersionId, roleId: id, kind, parentId: null, version: 1,
      authoredBy: "owner" as Id<"owner">, createdAt: 1000, title,
      responsibilities: ["研发交付"], persona: "克制清晰", modelRoute: PICK,
      skillRefs: [], toolCaps: [], workspaceTemplate: "default", hireReason: "测试",
    },
  });
  return {
    id: DEPT_ID, companyId: coId, name: "研发工程组", kind: "standing", charter: "负责产品研发",
    headRoleId: HEAD_ID, missionId, lifecycle: "active", rev: 1,
    head: makeRole(HEAD_ID, "head", "研发组长"),
    specialists: [makeRole(SP_ID, "specialist", "前端专员")],
    activeTasks: missionId ? 1 : 0, liveRuns: missionId ? 1 : 0, waiting: 0,
  };
}

function makeMission(
  coId: CompanyId, execId: RoleId, id: MissionId, title: string,
  controlState: Mission["controlState"], msgId: MessageId, resultArtifactId: ArtifactId | null = null,
): Mission {
  return {
    id, depth: 0, companyId: coId, executiveRoleId: execId, sourceMessageId: msgId,
    title, goal: title, acceptance: [], hardConstraints: [], controlState, epoch: 1, rev: 1,
    resultArtifactId,
  };
}

function makeReceipt(): ModelReceipt {
  return {
    route: {
      selected: PICK,
      sent: PICK,
      transport: "api",
      providerReportedModel: PICK.model,
      fast: { requested: false, dispatched: false, observed: "standard" },
      accountScope: "default" as Id<"profile">,
      accountGeneration: 1,
      endpointRef: "ep-1" as Id<"endpoint">,
    },
    usage: { inputTokens: 80, outputTokens: 40 },
    calls: 1,
    observations: [],
  };
}

function makeRun(
  id: RunId,
  roleId: RoleId,
  missionId: MissionId,
  taskId: TaskId,
  createdAt = 2000,
): Run {
  return {
    id,
    target: { kind: "task", taskId },
    targetRev: 1,
    missionId,
    missionEpoch: 1,
    roleId,
    roleVersionId: (`ver-${roleId}`) as VersionId,
    attempt: 1,
    execSessionId: (`sess-${id}`) as Id<"session">,
    workspace: (`ws-${id}`) as Id<"workspace">,
    modelSnapshot: PICK,
    state: "running",
    checkpoint: null,
    pendingUnknownEffects: [],
    reconciliation: null,
    failureKey: null,
    consecutiveFailures: 0,
    createdAt,
  };
}

function makeTask(id: TaskId, missionId: MissionId, title: string, assignedByRunId: RunId): Task {
  return {
    id,
    missionId,
    departmentId: DEPT_ID,
    depth: 2,
    parentTaskId: "task-parent" as TaskId,
    ownerRoleId: SP_ID,
    effectiveOwnerRoleId: SP_ID,
    assignedByRunId,
    spec: { title, instructions: title, hardConstraints: [] },
    criteriaIds: [],
    rev: 1,
    resultArtifactId: null,
    reviewNote: null,
    state: "running",
  };
}

function makeArtifact(id: ArtifactId, missionId: MissionId, title: string, createdAt = 4000): ArtifactSummary {
  return {
    id,
    missionId,
    taskId: null,
    runId: "run-art" as RunId,
    logicalId: (`asset-${id}`) as Id<"asset">,
    version: 1,
    parentArtifactId: null,
    kind: "deliverable",
    title,
    mediaType: "text/markdown",
    contentHash: "abc123",
    sizeBytes: 2048,
    checks: [],
    verificationLevel: "owner_accepted",
    createdAt,
  };
}

function makeReply(runId: RunId, messageId: MessageId, missionId: MissionId, text: string, createdAt: number): RunOutput {
  return { runId, messageId, missionId, text, receipt: makeReceipt(), createdAt };
}

function makePendingApproval(id: ApprovalId, missionId: MissionId, taskId: TaskId, runId: RunId): ApprovalCard {
  return {
    id,
    kind: "tool",
    missionId,
    taskId,
    runId,
    requester: SP_ID,
    roleVersionId: (`ver-${SP_ID}`) as VersionId,
    departmentId: DEPT_ID,
    originPath: ["研发工程组", "前端专员"],
    model: PICK,
    action: "确认是否写入生产配置",
    actionDigest: "dig-1",
    missionEpoch: 1,
    targetRev: 1,
    rulesEpoch: 1,
    expiresAt: 9_999_999_999_000,
    state: "pending",
    decisionNote: null,
    consumedAt: null,
  };
}

function makeMessage(id: MessageId, content: string, clientId?: string): InboxMessage {
  const base = emptyHostSnapshot();
  return {
    id, segmentId: base.company.segmentId, clientId: clientId ?? `client-${id}`,
    requestHash: `hash-${id}`, content, attachments: [], replyToId: null,
    targetMissionId: null, targetEpoch: null, ephemeral: false,
    executiveRoleVersionId: base.executive.profileHead, executiveModelSnapshot: PICK,
    createdAt: 1_700_000_000_000,
  };
}

function project(
  snapshot: ConsoleSnapshot,
  extras?: {
    readonly missionTrees?: Readonly<Record<string, MissionTree>>;
    readonly completedTrees?: Readonly<Record<string, MissionTree>>;
    readonly artifacts?: readonly ArtifactSummary[];
  },
): ConsoleProjection {
  return projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: extras?.artifacts ?? [],
    missionTrees: extras?.missionTrees ?? {}, completedTrees: extras?.completedTrees ?? {},
    messageResults: {},
  });
}

test("1. A1 zero placeholder: main chat & dept banner render nothing when idle or only completed/cancelled", () => {
  const base = emptyHostSnapshot();
  const doneId = "11111111-1111-4111-8111-111111111111" as MissionId;
  const cancelId = "22222222-2222-4222-8222-222222222222" as MissionId;
  const doneMission = makeMission(base.company.id, base.executive.id, doneId, "已完成改造", "completed", "msg-done" as MessageId, "art-done" as ArtifactId);
  const cancelledMission = makeMission(base.company.id, base.executive.id, cancelId, "已取消调研", "cancelled", "msg-cancel" as MessageId);

  const snapshot: ConsoleSnapshot = {
    ...base,
    departments: [makeDepartment(base.company.id, doneId)],
    missions: [],
    completedMissions: [doneMission, cancelledMission],
    messages: [makeMessage("msg-done" as MessageId, "请完成改造"), makeMessage("msg-cancel" as MessageId, "先取消调研")],
  };
  const proj = project(snapshot);

  const finishedWorkProgress: readonly WorkProgress[] = [
    {
      kind: "async",
      task: {
        id: "async-done", segmentId: base.company.segmentId, messageId: "msg-done" as MessageId,
        kind: "workspace_search", phase: "completed", title: "已完成的检索", createdAt: 1000, elapsedMs: 4000, summary: null,
      },
    },
    {
      kind: "department",
      task: {
        runId: "run-done" as RunId, missionId: doneId, taskId: "task-done" as TaskId,
        segmentId: base.company.segmentId, messageId: "msg-done" as MessageId,
        title: "已完成改造", phase: "已完成", startedAt: 1000, elapsedMs: 12000, summary: null,
        missionState: "completed", active: false,
      },
    },
  ];

  // Completely idle (zero missions, zero workProgress)
  const idleProj = project({ ...base, departments: [makeDepartment(base.company.id, null)] });
  assert.equal(harness.renderActiveBar(idleProj, []), "", "空闲时主顶栏必须返回 null");
  assert.equal(harness.renderDeptBanner(idleProj), "", "空闲时小组顶栏必须返回 null");
  const idleChatHtml = harness.renderChatView(idleProj, []);
  assert.doesNotMatch(idleChatHtml, /data-active-work-bar=/, "空闲时主对话不渲染顶部摘要条");
  assert.doesNotMatch(idleChatHtml, /data-work-tray=/, "空闲时主对话不渲染底部托盘");

  assert.equal(harness.renderActiveBar(proj, finishedWorkProgress), "", "仅有已完成/已取消项时主顶栏必须返回 null");
  assert.equal(harness.renderDeptBanner(proj), "", "仅有已完成项目时小组顶栏必须返回 null");

  const chatHtml = harness.renderChatView(proj, finishedWorkProgress);
  assert.doesNotMatch(chatHtml, /data-active-work-bar=/, "主对话无进行中任务时不渲染顶部摘要条");
  assert.doesNotMatch(chatHtml, /data-dept-mission-banner=/, "主对话无小组大卡片占位");
  assert.doesNotMatch(chatHtml, /data-work-tray=/, "主对话不再在底部堆叠重复的 BackgroundWorkTray");
  assert.doesNotMatch(chatHtml, /data-proj-id=/, "已完成项目不渲染消息流大号状态卡");
});

test("2. A1 single & multi active tasks: collapsed single-line by default, expandable details, disappears when finished", () => {
  const base = emptyHostSnapshot();
  const m1Id = "33333333-3333-4333-8333-333333333333" as MissionId;
  const m2Id = "44444444-4444-4444-8444-444444444444" as MissionId;
  const m1 = makeMission(base.company.id, base.executive.id, m1Id, "重构顶栏摘要", "active", "msg-1" as MessageId);
  const m2 = makeMission(base.company.id, base.executive.id, m2Id, "梳理代码地图", "paused", "msg-2" as MessageId);
  const run1 = makeRun("run-1" as RunId, SP_ID, m1Id, "task-1" as TaskId, 2000);
  const task1 = makeTask("task-1" as TaskId, m1Id, "实现单行摘要组件", run1.id);
  const queueEntry: MissionQueueEntry = {
    position: 1, waitingOnMissionId: m1Id, waitingOnTitle: m1.title, repoRoot: "/tmp/repo", queuedAt: 2500,
  };
  const asyncWork: WorkProgress = {
    kind: "async",
    task: {
      id: "async-live-1", segmentId: base.company.segmentId, messageId: "msg-1" as MessageId,
      kind: "workspace_search", phase: "reading", title: "读取样式约束", createdAt: 2100, elapsedMs: 12_000, summary: null,
    },
  };

  // Single active task
  const singleSnap: ConsoleSnapshot = {
    ...base,
    departments: [makeDepartment(base.company.id, m1Id)],
    missions: [m1],
    tasks: [task1],
    running: [run1],
    messages: [makeMessage("msg-1" as MessageId, "重构顶栏摘要")],
  };
  const singleProj = project(singleSnap);
  const singleBar = harness.renderActiveBar(singleProj, [], false);
  assert.match(singleBar, /data-active-work-bar="main"/);
  assert.match(singleBar, /data-active-work-count="1"/);
  assert.match(singleBar, /data-active-work-expanded="false"/);
  assert.match(singleBar, /正在干的活/);
  assert.match(singleBar, /1 项进行中/);
  assert.match(singleBar, /重构顶栏摘要/);
  assert.doesNotMatch(singleBar, /data-active-work-details="true"/, "默认严格收拢为单行");

  // Multiple active tasks (2 missions + 1 async = 3 items)
  const multiSnap: ConsoleSnapshot = {
    ...singleSnap,
    missions: [m1, m2],
    missionQueue: { [m2Id]: queueEntry },
    messages: [makeMessage("msg-1" as MessageId, "重构顶栏摘要"), makeMessage("msg-2" as MessageId, "梳理代码地图")],
  };
  const multiProj = project(multiSnap);
  const multiCollapsed = harness.renderActiveBar(multiProj, [asyncWork], false);
  assert.match(multiCollapsed, /data-active-work-count="3"/);
  assert.match(multiCollapsed, /data-active-work-expanded="false"/);
  assert.match(multiCollapsed, /3 项进行中/);
  assert.doesNotMatch(multiCollapsed, /data-active-work-details="true"/, "多条任务默认仍仅单行");

  const multiExpanded = harness.renderActiveBar(multiProj, [asyncWork], true);
  assert.match(multiExpanded, /data-active-work-expanded="true"/);
  assert.match(multiExpanded, /data-active-work-details="true"/);
  assert.match(multiExpanded, /重构顶栏摘要/);
  assert.match(multiExpanded, /梳理代码地图/);
  assert.match(multiExpanded, /排队 #1/);
  assert.match(multiExpanded, /读取样式约束/);
  assert.match(multiExpanded, /data-cancel-async-task="async-live-1"/);

  // Department banner collapsed -> expanded shows member chip
  const deptCollapsed = harness.renderDeptBanner(multiProj, false);
  assert.match(deptCollapsed, /data-active-work-expanded="false"/);
  assert.match(deptCollapsed, /重构顶栏摘要/);
  assert.doesNotMatch(deptCollapsed, /data-dept-mission-role=/);

  const deptExpanded = harness.renderDeptBanner(multiProj, true);
  assert.match(deptExpanded, /data-active-work-expanded="true"/);
  assert.match(deptExpanded, new RegExp(`data-dept-mission-role="${SP_ID}"`));

  // Disappears completely once finished
  const finishedProj = project({
    ...multiSnap,
    missions: [],
    completedMissions: [{ ...m1, controlState: "completed" }, { ...m2, controlState: "completed" }],
    running: [],
  });
  assert.equal(harness.renderActiveBar(finishedProj, [], false), "");
  assert.equal(harness.renderDeptBanner(finishedProj, false), "");
});

test("3. A2 compact completion receipt parses all variants and folds full verification text", () => {
  const pushedReceipt = [
    "【项目结项回执】A1/A2 界面重构（总控验收交付）",
    "结论：已完成单行活跃摘要条、紧凑回执卡片及双主题验证。",
    "代码与推送：已推送到 main（短号 81be7f0）。",
    "离线包：找到本次离线包：/opt/releases/PiOS-0.2.0-arm64.dmg",
    "还差什么：无缺失项。",
    "是否需要你操作：无需你操作，新包已就绪。",
  ].join("\n");

  const p1 = parseCompletionReceipt(pushedReceipt);
  assert.equal(p1.title, "A1/A2 界面重构");
  assert.match(p1.whatDone, /已完成单行活跃摘要条/);
  assert.equal(p1.gitPush.badge, "已推 main · 81be7f0");
  assert.equal(p1.gitPush.tone, "ok");
  assert.equal(p1.bundle.label, "PiOS-0.2.0-arm64.dmg 已就绪");
  assert.equal(p1.bundle.path, "/opt/releases/PiOS-0.2.0-arm64.dmg");
  assert.equal(p1.bundle.tone, "ok");
  assert.equal(p1.ownerAction.label, "无需操作");
  assert.equal(p1.ownerAction.tone, "ok");

  const unpushedReceipt = [
    "【项目结项回执】夜间脚本整理",
    "结论：脚本已合入本地分支。",
    "代码与推送：尚未推送至 main（短号 deadbee，本地领先 2 个提交，还有 1 个文件未提交）。",
    "离线包：只找到旧包：/tmp/old/PiOS-0.1.0.dmg",
    "还差什么：",
    "- 尚未推送至远端 main",
    "是否需要你操作：请确认是否需要补齐上述缺项。",
  ].join("\n");
  const p2 = parseCompletionReceipt(unpushedReceipt);
  assert.equal(p2.gitPush.badge, "未推 main · deadbee");
  assert.equal(p2.gitPush.tone, "warn");
  assert.match(p2.gitPush.detail ?? "", /领先 2 提交/);
  assert.equal(p2.bundle.tone, "warn");
  assert.match(p2.bundle.label, /仅见旧包/);
  assert.equal(p2.ownerAction.label, "需确认补项");
  assert.equal(p2.ownerAction.tone, "warn");

  const nonCodeReceipt = [
    "【项目结项回执】竞品调研纪要",
    "结论：已整理 3 家竞品对比表。",
    "代码与推送：非代码仓库，不涉及推送。",
    "离线包：不涉及离线打包。",
    "是否需要你操作：无需操作。",
  ].join("\n");
  const p3 = parseCompletionReceipt(nonCodeReceipt);
  assert.equal(p3.gitPush.badge, "非代码仓");
  assert.equal(p3.gitPush.tone, "muted");
  assert.equal(p3.bundle.label, "不涉及打包");
  assert.equal(p3.ownerAction.label, "无需操作");

  // Render compact receipt inside ChatView message stream
  const base = emptyHostSnapshot();
  const doneId = "55555555-5555-4555-8555-555555555555" as MissionId;
  const artId = "art-5" as ArtifactId;
  const userMsg = makeMessage("msg-u" as MessageId, "请完成 A1/A2 重构");
  const receiptMsg = makeMessage(
    "msg-r" as MessageId,
    pushedReceipt,
    `mission-receipt-${doneId}`,
  );
  const doneMission = makeMission(base.company.id, base.executive.id, doneId, "A1/A2 界面重构", "completed", userMsg.id, artId);
  const art = makeArtifact(artId, doneId, "A1/A2 交付报告", 1_700_000_001_000);
  const proj = project(
    {
      ...base,
      departments: [makeDepartment(base.company.id, null)],
      missions: [],
      completedMissions: [doneMission],
      messages: [userMsg, receiptMsg],
      replies: [makeReply("run-rep-1" as RunId, userMsg.id, doneId, "已立项推进。", 1_700_000_000_100)],
    },
    { artifacts: [art] },
  );

  const chatHtml = harness.renderChatView(proj);
  assert.equal((chatHtml.match(/data-receipt-compact="true"/g) ?? []).length, 1, "消息流渲染唯一一条紧凑结项回执");
  assert.match(chatHtml, /data-receipt-field="what"[\s\S]*做了什么[\s\S]*已完成单行活跃摘要条/);
  assert.match(chatHtml, /data-receipt-field="git"[\s\S]*推没推 main[\s\S]*已推 main · 81be7f0/);
  assert.match(chatHtml, /data-receipt-field="bundle"[\s\S]*包在哪[\s\S]*PiOS-0\.2\.0-arm64\.dmg 已就绪/);
  assert.match(chatHtml, /data-copy-bundle-path="\/opt\/releases\/PiOS-0\.2\.0-arm64\.dmg"/);
  assert.match(chatHtml, /data-receipt-field="action"[\s\S]*要不要动手[\s\S]*无需操作/);
  assert.match(chatHtml, /<details class="cr-raw-fold" data-receipt-raw-fold="true"><summary class="cr-raw-summary">查看核验全文<\/summary>/);
  assert.doesNotMatch(chatHtml, /<details[^>]*open/, "核验原文默认折叠不压屏");
  assert.match(chatHtml, new RegExp(`data-mission-go-files="${doneId}"`));
});

test("4. A2 zero 3-way duplication: top bar + message stream + right scene have clean single responsibilities", () => {
  const base = emptyHostSnapshot();
  const activeId = "66666666-6666-4666-8666-666666666666" as MissionId;
  const doneId = "77777777-7777-4777-8777-777777777777" as MissionId;
  const cancelId = "88888888-8888-4888-8888-888888888888" as MissionId;
  const artDoneId = "art-done-7" as ArtifactId;

  const mActive = makeMission(base.company.id, base.executive.id, activeId, "并发通道治理", "active", "msg-a" as MessageId);
  const mDone = makeMission(base.company.id, base.executive.id, doneId, "单行摘要改造", "completed", "msg-d" as MessageId, artDoneId);
  const mCancel = makeMission(base.company.id, base.executive.id, cancelId, "旧方案试验", "cancelled", "msg-c" as MessageId);

  const activeRun = makeRun("run-active" as RunId, SP_ID, activeId, "task-a" as TaskId, 3000);
  const artDone = makeArtifact(artDoneId, doneId, "单行摘要改造交付", 4000);
  const pendingApproval = makePendingApproval("appr-1" as ApprovalId, activeId, "task-a" as TaskId, activeRun.id);

  const snapshot: ConsoleSnapshot = {
    ...base,
    departments: [makeDepartment(base.company.id, activeId)],
    missions: [mActive],
    completedMissions: [mDone, mCancel],
    running: [activeRun],
    approvals: [pendingApproval],
    messages: [
      makeMessage("msg-a" as MessageId, "推进并发通道治理"),
      makeMessage("msg-d" as MessageId, "推进单行摘要改造"),
      makeMessage("msg-d-receipt" as MessageId, "【项目结项回执】单行摘要改造\n结论：已完成。\n代码与推送：已推送到 main（短号 1234567）。\n离线包：不涉及离线打包。\n是否需要你操作：无需操作。", `mission-receipt-${doneId}`),
    ],
    replies: [
      makeReply("run-rep-a" as RunId, "msg-a" as MessageId, activeId, "已交给研发工程组推进。", 3010),
      makeReply("run-rep-d" as RunId, "msg-d" as MessageId, doneId, "已立项。", 3500),
    ],
  };

  const proj = project(snapshot, {
    artifacts: [artDone],
    missionTrees: {
      [activeId]: {
        root: mActive, tasks: [], runs: [activeRun], outputs: [], approvals: snapshot.approvals,
        artifacts: [], dependencies: [], unresolvedEffects: [{
          runId: "run-eff" as RunId, effects: ["已发起外部通知"],
        }],
        incidents: [], heartbeats: [], reviews: [], cursor: 1,
      },
    },
  });

  const chatHtml = harness.renderChatView(proj);
  const boardHtml = harness.renderGlobalBoard(proj);

  // 1) Active mission: appears in top summary bar (1 line) + right scene (controls), NEVER as a big card in message stream
  const topActiveCount = (chatHtml.match(/data-active-work-bar="main"/g) ?? []).length;
  const streamActiveCardCount = (chatHtml.match(new RegExp(`data-proj-id="${activeId}"`, "g")) ?? []).length;
  const sceneActiveCount = (boardHtml.match(new RegExp(`data-global-mission-id="${activeId}"`, "g")) ?? []).length;
  assert.equal(topActiveCount, 1, "顶部渲染 1 行活跃摘要条");
  assert.equal(streamActiveCardCount, 0, "消息流不重复渲染大号项目状态/操控卡（三处重复计数为 0）");
  assert.equal(sceneActiveCount, 1, "右侧现场唯一承接完整项目状态与暂停/恢复操控");
  assert.match(boardHtml, /aria-label="暂停「并发通道治理」"/);
  assert.doesNotMatch(chatHtml, /aria-label="暂停「并发通道治理」"/);

  // 2) Completed & cancelled missions: NOT in top summary bar, compact receipt in stream, history & actions in right scene
  assert.doesNotMatch(harness.renderActiveBar(proj, [], true), /单行摘要改造|旧方案试验/, "顶栏不包含已完成或已取消项目");
  assert.equal((chatHtml.match(new RegExp(`data-proj-id="${doneId}"`, "g")) ?? []).length, 0);
  assert.equal((chatHtml.match(new RegExp(`data-receipt-mission="${doneId}"`, "g")) ?? []).length, 1);
  assert.match(boardHtml, new RegExp(`data-global-mission-id="${doneId}"`));
  assert.match(boardHtml, new RegExp(`data-global-mission-files="${doneId}"`), "右侧现场保留已完成项目的交付文件入口");
  assert.match(boardHtml, new RegExp(`data-global-mission-id="${cancelId}"`));
  assert.match(boardHtml, new RegExp(`data-global-mission-restore="${cancelId}"`), "右侧现场保留已取消项目的恢复入口");

  // 3) Owner-required inline cards (approvals & unresolved effects) MUST remain in message stream
  assert.match(chatHtml, /data-confirm-id="appr-1"/, "待老板审批卡保留在消息流内");
  assert.match(chatHtml, /data-effect-run="run-eff"/, "待老板核实外部结果卡保留在消息流内");
});

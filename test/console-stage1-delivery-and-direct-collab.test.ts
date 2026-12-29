import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ArtifactId, ArtifactSummary, ChatApprovalCard, CompanyId, ConsoleSnapshot, DepartmentId,
  DepartmentView, Id, InboxMessage, MessageId, Mission, MissionId, MissionSupplementReceipt,
  MissionTree, ModelPick, RoleId, RoleView, Run, RunId, RunOutput, SegmentId, Task, TaskId, VersionId,
} from "@pios/contracts";
import {
  filterDirectChatApprovals, filterMainChatApprovals, makeDirectSendKey, resolveChatApprovalOwner,
} from "../apps/console/src/api/chat-approvals-filter.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { resolveMissionArtifactId } from "../apps/console/src/api/mission-artifacts.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";
import { deriveWorkbenchMetrics } from "../apps/console/src/api/workbench-metrics.ts";

interface Stage1HarnessApi {
  readonly renderChatView: (opts: {
    readonly data: ConsoleProjection;
    readonly chatApprovals?: readonly ChatApprovalCard[];
    readonly streams?: ConsoleProjection["snapshot"]["running"] extends unknown ? readonly unknown[] : never;
  }) => string;
  readonly renderAgentChat: (opts: {
    readonly mode: "brain" | "role";
    readonly role: DepartmentView["head"];
    readonly displayName: string;
    readonly department?: DepartmentView | null;
    readonly snapshot: ConsoleSnapshot;
    readonly missionTrees?: Readonly<Record<string, MissionTree>>;
    readonly completedMissionTrees?: Readonly<Record<string, MissionTree>>;
    readonly initialHistory?: readonly unknown[];
    readonly chatApprovals?: readonly ChatApprovalCard[];
    readonly workspaceDir?: string | null;
    readonly isDepartmentWorkspace?: boolean;
    readonly directSendingKeys?: ReadonlySet<string>;
  }) => string;
  readonly renderSettingsGeneral: (data: ConsoleProjection) => string;
  readonly formatApprovalLabel: (tool: string) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-stage1-delivery-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { formatChatApprovalActionLabel } from "/src/components/ChatApprovalInline.tsx";
import { ChatView } from "/src/components/ChatView.tsx";
import { DepartmentAgentChat } from "/src/components/DepartmentAgentChat.tsx";
import { SettingsGeneralPanel } from "/src/components/SettingsGeneralPanel.tsx";

const noop = () => {};
const noopAsync = async () => false;

const makePiSession = (chatApprovals = []) => ({
  segments: [], segmentsLoading: false, segmentBusy: false, runControlBusy: false,
  chatApprovals, approvalBusyId: null,
  refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync,
  renameSegment: noopAsync, removeSegment: noopAsync,
  steerActiveRun: noopAsync, followUpActiveRun: noopAsync, abortActiveRun: noopAsync,
  refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
});

const makePhase3 = (directSendingKeys = new Set()) => ({
  routines: [], routineBusyKey: null, refreshRoutines: async () => [],
  saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noopAsync, removeRoutine: noopAsync, runRoutineNow: noopAsync,
  voiceConfig: null, voiceBusyKey: null, speakingId: null, refreshVoiceConfig: async () => null,
  saveVoiceConfig: async () => ({ ok: false, message: "" }), speakText: noopAsync, stopAudio: noop, transcribeAudio: async () => null,
  extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [],
  saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noopAsync, testExtChannel: async () => null, sendExtChannelMessage: noopAsync,
  vaultEntries: [], vaultBusyKey: null, refreshVaultEntries: async () => [],
  saveVaultEntry: async () => ({ ok: false, message: "" }), removeVaultEntry: noopAsync, testVaultEntry: async () => ({ ok: false, message: "" }),
  evolutionEffects: [], reflectBusy: false, refreshEvolutionEffects: async () => [], runEvolutionReflect: async () => {},
  directTurns: [], directSendingKeys, sendDirectRoleMessage: noopAsync,
});

const permissions = {
  full: { enabled: false, rev: 1, covers: [], stillAsks: [], guards: [], unavailable: [] },
  busy: false, reading: false, unconfirmed: false, error: null,
  refresh: async () => {}, handleChanged: async () => {}, setFull: noopAsync,
};

const piSettings = {
  workspaceDir: { path: "/Users/boss/work/demo", defaultPath: "/Users/boss/.pios/workspace", isCustom: true, agentsFiles: [] },
  workspaceBusy: false, departmentWorkspaces: {}, deptWorkspaceBusyId: null,
  piMcpServers: [], piMcpBusyKey: null, prompts: [], promptBusyKey: null, skillExtraBusyKey: null,
  refreshWorkspaceDir: async () => null, saveWorkspaceDir: async () => ({ ok: false, message: "" }),
  refreshDepartmentWorkspaces: async () => ({}), setDepartmentWorkspace: async () => ({ ok: false, message: "" }),
  refreshPiMcp: async () => [], savePiMcp: async () => ({ ok: false, message: "" }), removePiMcp: noopAsync, testPiMcp: async () => ({ ok: false, message: "" }),
  refreshPrompts: async () => [], savePrompt: async () => ({ ok: false, message: "" }), removePrompt: noopAsync,
  importSkillBundle: async () => ({ ok: false, message: "" }), importSkillZip: async () => ({ ok: false, message: "" }),
  listSkillFiles: async () => null, readSkillFile: async () => null, removeDirectorySkill: noopAsync,
};

export const formatApprovalLabel = formatChatApprovalActionLabel;

export const renderChatView = ({ data, chatApprovals = [], streams = [] }) =>
  renderToStaticMarkup(createElement(ChatView, {
    isDemo: false, data, onOpenDesktop: noop, activeStreams: streams,
    piSession: makePiSession(chatApprovals), phase3: makePhase3(),
    channels: CHANNEL_CATALOG, prompts: [], replyMissionId: null, importBusyKey: null,
    permissions, workspaceDir: "/Users/boss/work/demo",
    onSelectExecutiveModel: noop, onSend: async () => true,
    onImportLocalFile: async () => null, onRemoveImport: noopAsync, onPreviewImport: noop,
    onTurnTopic: noop, onPauseMission: noop, onResumeMission: noop, onCancelMission: noop,
    onConfirmEffects: noop, onRespondApproval: noop, onPeekSpecialist: noop, onGoFiles: noop,
    onSetReplyMission: noop, onOpenModelSettings: noop, onOpenTeamPlan: noop, onShowToast: noop,
  }));

export const renderAgentChat = ({
  mode, role, displayName, department = null, snapshot, missionTrees = {}, completedMissionTrees = {},
  initialHistory = [], chatApprovals = [], workspaceDir = null, isDepartmentWorkspace = false,
  directSendingKeys = new Set(),
}) =>
  renderToStaticMarkup(createElement(DepartmentAgentChat, {
    mode, role, displayName, modelLabel: "Claude Opus", departmentArchived: false,
    department, snapshot, missionTrees, completedMissionTrees,
    streams: [], toolTraces: [], initialHistory,
    channels: CHANNEL_CATALOG, fallbackModel: role.profile.modelRoute,
    piSession: makePiSession(chatApprovals), permissions,
    workspaceDir, isDepartmentWorkspace, phase3: makePhase3(directSendingKeys),
    onOpenTeamPlan: noop, onSelectRole: noop, onGoFiles: noop,
    onImportLocalFile: async () => null, onRemoveImport: noopAsync, onShowToast: noop,
  }));

export const renderSettingsGeneral = (data) =>
  renderToStaticMarkup(createElement(SettingsGeneralPanel, {
    isDemo: false, settings: data.settings, toolPolicy: data.toolPolicy, policySavingKey: null,
    permissions, piSettings, phase3: makePhase3(), roleOptions: [], proxies: [],
    themePref: "dark", onSetTheme: noop, onToggleToolSwitch: noop, onNavigateTools: noop,
  }));
`;

let server: ViteDevServer;
let harness: Stage1HarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-stage1-delivery-harness",
      resolveId(id) {
        return id === virtualId ? virtualId : null;
      },
      load(id) {
        return id === virtualId ? harnessSource : null;
      },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as Stage1HarnessApi;
});

after(async () => {
  await server?.close();
});

const PICK: ModelPick = { provider: "antigravity", model: "claude-opus-4-6-thinking", thinking: "medium", fast: false };
const CO = "co-s1" as CompanyId;
const SEG = "seg-s1" as SegmentId;
const EXEC_ROLE = "role-exec" as RoleId;
const EXEC_VER = "ver-exec" as VersionId;
const DEPT_ID = "dept-dev" as DepartmentId;
const HEAD_ID = "role-head-dev" as RoleId;
const HEAD_VER = "ver-head-dev" as VersionId;
const SP1_ID = "role-sp-fe" as RoleId;
const SP1_VER = "ver-sp-fe" as VersionId;
const SP2_ID = "role-sp-be" as RoleId;
const SP2_VER = "ver-sp-be" as VersionId;

function makeExecRole(id: RoleId, ver: VersionId, title: string): RoleView {
  return {
    companyId: CO, id, kind: "executive", departmentId: null, profileHead: ver, rev: 1, status: "active",
    profile: {
      id: ver, roleId: id, kind: "executive", parentId: null, version: 1, authoredBy: "owner" as Id<"owner">, createdAt: 1000,
      title, responsibilities: [title], persona: title, modelRoute: PICK, skillRefs: [], toolCaps: [],
      workspaceTemplate: "executive", hireReason: title,
    },
  };
}

function makeDeptRole(id: RoleId, ver: VersionId, kind: "head" | "specialist", title: string, deptId: DepartmentId): RoleView {
  return {
    companyId: CO, id, kind, departmentId: deptId, profileHead: ver, rev: 1, status: "active",
    profile: {
      id: ver, roleId: id, kind, parentId: null, version: 1, authoredBy: "owner" as Id<"owner">, createdAt: 1000,
      title, responsibilities: [title], persona: title, modelRoute: PICK, skillRefs: [], toolCaps: [],
      workspaceTemplate: kind, hireReason: title,
    },
  };
}

function makeDept(): DepartmentView {
  return {
    id: DEPT_ID, companyId: CO, name: "研发交付组", charter: "负责前后端交付",
    kind: "standing", missionId: null, headRoleId: HEAD_ID, rev: 1, lifecycle: "active",
    activeTasks: 2, liveRuns: 1, waiting: 0,
    head: makeDeptRole(HEAD_ID, HEAD_VER, "head", "研发组长", DEPT_ID),
    specialists: [
      makeDeptRole(SP1_ID, SP1_VER, "specialist", "前端工程师", DEPT_ID),
      makeDeptRole(SP2_ID, SP2_VER, "specialist", "后端工程师", DEPT_ID),
    ],
  };
}

function makeReceipt(calls = 1): RunOutput["receipt"] {
  const fast = { requested: false, dispatched: false, observed: "standard" as const };
  const usage = { inputTokens: 100, outputTokens: 50, cachedInputTokens: 0, cacheWriteTokens: 0 };
  return {
    calls,
    route: {
      selected: PICK,
      sent: PICK,
      transport: "acp",
      providerReportedModel: PICK.model,
      fast,
      accountScope: "acct-1" as Id<"profile">,
      accountGeneration: 1,
      endpointRef: "ep-1" as Id<"endpoint">,
    },
    observations: [{ reportedModel: PICK.model, fast, usage }],
    usage,
  };
}

function makeMission(id: MissionId, sourceMessageId: MessageId, title: string, state: Mission["controlState"], resultArtifactId: ArtifactId | null = null): Mission {
  return {
    id, depth: 0, companyId: CO, executiveRoleId: EXEC_ROLE, sourceMessageId, title, goal: title,
    hardConstraints: [], acceptance: [{ id: "c1", requirement: "完成交付", check: "复核通过" }],
    controlState: state, epoch: 1, rev: 1, resultArtifactId,
  };
}

function makeArtifact(id: ArtifactId, missionId: MissionId, title: string, createdAt: number, kind: ArtifactSummary["kind"] = "deliverable"): ArtifactSummary {
  return {
    id, missionId, taskId: null, runId: "run-art" as RunId,
    logicalId: `asset-${id}` as Id<"asset">, version: 1, parentArtifactId: null,
    title, kind, mediaType: "text/markdown", contentHash: "sha256:abc",
    sizeBytes: 512, verificationLevel: "peer_reviewed",
    checks: [], createdAt,
  };
}

function makeTask(id: TaskId, missionId: MissionId, roleId: RoleId, title: string, state: Task["state"]): Task {
  return {
    id, missionId, parentTaskId: "task-head" as TaskId,
    departmentId: DEPT_ID, ownerRoleId: roleId, effectiveOwnerRoleId: roleId, assignedByRunId: "run-assign" as RunId, depth: 2,
    spec: { title, instructions: title, hardConstraints: [] },
    criteriaIds: ["c1"], state, rev: 1, resultArtifactId: null, reviewNote: null,
  };
}

function makeMsg(
  id: MessageId,
  clientId: string,
  content: string,
  extra: Partial<InboxMessage> = {},
): InboxMessage {
  return {
    id, clientId, requestHash: `hash-${clientId}`, segmentId: SEG, ephemeral: false,
    replyToId: null, targetMissionId: null, targetEpoch: null,
    executiveRoleVersionId: EXEC_VER, executiveModelSnapshot: PICK,
    content, attachments: [], createdAt: 1000,
    ...extra,
  };
}

function makeRun(id: RunId, messageId: MessageId, roleId: RoleId, roleVersionId: VersionId, createdAt: number): Run {
  return {
    id, target: { kind: "chat", messageId }, targetRev: 1, missionId: null, missionEpoch: null,
    roleId, roleVersionId, attempt: 1, execSessionId: `s-${id}` as Id<"session">,
    workspace: `ws-${id}` as Id<"workspace">, modelSnapshot: PICK, state: "running",
    checkpoint: null, pendingUnknownEffects: [], reconciliation: null,
    failureKey: null, consecutiveFailures: 0, createdAt,
  };
}

function makeSnapshot(overrides: Partial<ConsoleSnapshot> = {}): ConsoleSnapshot {
  const base = emptyHostSnapshot();
  const dept = makeDept();
  return {
    ...base,
    company: { ...base.company, id: CO, executiveRoleId: EXEC_ROLE, segmentId: SEG },
    executive: makeExecRole(EXEC_ROLE, EXEC_VER, "派司"),
    departments: [dept],
    roleVersionOwners: {
      [EXEC_VER]: EXEC_ROLE,
      [HEAD_VER]: HEAD_ID,
      [SP1_VER]: SP1_ID,
      [SP2_VER]: SP2_ID,
    },
    ...overrides,
  };
}

function makeProjection(snapshot: ConsoleSnapshot, extra: {
  readonly artifacts?: readonly ArtifactSummary[];
  readonly missionTrees?: Readonly<Record<string, MissionTree>>;
  readonly completedTrees?: Readonly<Record<string, MissionTree>>;
} = {}): ConsoleProjection {
  return projectHostSnapshot({
    initialized: true,
    snapshot,
    runtimeView: null,
    cliStatus: null,
    toolPolicy: {
      builtinBrowser: true, assistantDesktop: true, hostControl: false,
      askBeforeOutbound: true, askBeforeEditFile: true, rev: 1, conflictWarning: "",
    },
    toolCapabilities: null,
    hostDriverStatus: null,
    importedFiles: [],
    skills: [],
    skillCatalog: null,
    mcpExtensions: [],
    ruleBook: null,
    evolution: null,
    workerScenes: [],
    releasedSummaries: {},
    artifacts: extra.artifacts ?? [],
    missionTrees: extra.missionTrees ?? {},
    completedTrees: extra.completedTrees ?? {},
    messageResults: {},
  });
}

test("阶段1-主对话完结交付永久留存、多回复仅末条挂项目卡、补充回执持久显示", () => {
  const srcMsgId = "msg-open" as MessageId;
  const supMsgId = "msg-sup" as MessageId;
  const doneMissionId = "mission-done" as MissionId;
  const doneArtId = "art-done" as ArtifactId;
  const activeMissionId = "mission-active" as MissionId;

  const doneMission = makeMission(doneMissionId, srcMsgId, "春季发布方案", "completed", doneArtId);
  const activeMission = makeMission(activeMissionId, "msg-act" as MessageId, "接口重构", "active", null);
  const msgOpen = makeMsg(srcMsgId, "c-open", "做一份春季发布方案", { createdAt: 1000 });
  const msgSup = makeMsg(supMsgId, "c-sup", "记得补上预算表", { targetMissionId: activeMissionId, targetEpoch: 1, createdAt: 3000 });
  const openReply: RunOutput = {
    runId: "run-1" as RunId, messageId: srcMsgId, missionId: doneMissionId,
    text: "已交给研发交付组启动方案起草。", receipt: makeReceipt(), createdAt: 1200,
  };
  const finalReply: RunOutput = {
    runId: "run-2" as RunId, messageId: srcMsgId, missionId: doneMissionId,
    text: "春季发布方案已终审交付，核心结论如下。", receipt: makeReceipt(), createdAt: 2500,
  };
  const supReceipt: MissionSupplementReceipt = {
    messageId: supMsgId, missionId: activeMissionId, cursor: 12,
    epoch: 1, revision: 1, text: "已收到补充，已记入项目。", createdAt: 3010,
  };

  const snap = makeSnapshot({
    messages: [msgOpen, msgSup],
    replies: [openReply, finalReply],
    missions: [activeMission],
    completedMissions: [doneMission],
    supplementReceipts: [supReceipt],
    recent: [makeArtifact(doneArtId, doneMissionId, "春季发布终版.md", 2500)],
  });
  const proj = makeProjection(snap, { artifacts: snap.recent });

  const openRepliesInChat = proj.chat.filter(c => c.messageId === srcMsgId && c.role === "gm");
  assert.equal(openRepliesInChat.length, 2, "开局回复与终审交付正文均应按序展示");
  assert.equal(openRepliesInChat[0]?.missionId, undefined, "首条回复不重复挂载项目卡");
  assert.equal(openRepliesInChat[1]?.missionId, doneMissionId, "仅最后一条回复挂载已完成项目卡");
  assert.ok(proj.missionNotes[doneMissionId], "已完成项目应保留 missionNotes");

  const supNotice = proj.chat.find(c => c.id === `supplement-${supMsgId}`);
  assert.ok(supNotice?.isSystemNotice, "补充消息下方应生成持久系统确认气泡");
  assert.match(supNotice?.text ?? "", /接口重构.*将在下一轮核对处理/);

  const html = harness.renderChatView({ data: proj });
  assert.match(html, /data-active-work-bar="main"/);
  assert.match(html, /接口重构/);
  assert.match(html, /春季发布方案已终审交付，核心结论如下。/);
  assert.match(html, new RegExp(`data-supplement-receipt="${supMsgId}"`));
  assert.equal((html.match(new RegExp(`data-proj-id="${doneMissionId}"`, "g")) ?? []).length, 0, "消息流内不再重复渲染大号项目状态卡");
});

test("阶段1-看文件精准定位当前项目成品而非盲开全局 artifacts[0]", () => {
  const m1Id = "mission-1" as MissionId;
  const m2Id = "mission-2" as MissionId;
  const mEmptyId = "mission-empty" as MissionId;
  const a1 = makeArtifact("art-1" as ArtifactId, m1Id, "项目1终稿.md", 1000);
  const a2 = makeArtifact("art-2" as ArtifactId, m2Id, "项目2终稿.md", 5000);
  const m1 = makeMission(m1Id, "m1" as MessageId, "项目1", "completed", a1.id);
  const m2 = makeMission(m2Id, "m2" as MessageId, "项目2", "completed", a2.id);
  const mEmpty = makeMission(mEmptyId, "m3" as MessageId, "无文件项目", "completed", null);

  const proj = makeProjection(
    makeSnapshot({ completedMissions: [m2, m1, mEmpty] }),
    { artifacts: [a2, a1] },
  );

  assert.equal(resolveMissionArtifactId(proj, m1Id, a1.id), a1.id);
  assert.equal(resolveMissionArtifactId(proj, m1Id, null), a1.id, "未传 artifactId 时优先打开本项目 resultArtifactId");
  assert.equal(resolveMissionArtifactId(proj, mEmptyId, null), null, "无成品项目绝不误开其它项目的 artifacts[0]");
});

test("阶段1-直聊补齐建组卡、审批卡过滤与中文标签、小组进度条、权限目录栏及并发发送键", () => {
  const dept = makeDept();
  const brainRunId = "run-brain-apr" as RunId;
  const headRunId = "run-head-apr" as RunId;
  const frontRunId = "run-front-apr" as RunId;
  const brainMsgId = "msg-brain-1" as MessageId;
  const headMsgId = "msg-head-1" as MessageId;
  const frontMsgId = "msg-front-1" as MessageId;
  const activeMissionId = "mission-dept-live" as MissionId;
  const doneMissionId = "mission-dept-done" as MissionId;
  const doneArtId = "art-dept-done" as ArtifactId;

  const brainMsg = makeMsg(brainMsgId, "brain-direct-1", "帮我设计小组", { chatLane: "brain", createdAt: 1000 });
  const headMsg = makeMsg(headMsgId, "role-direct-1", "安排开发", { executiveRoleVersionId: HEAD_VER, createdAt: 1500 });
  const frontMsg = makeMsg(frontMsgId, "front-1", "记一下偏好", { chatLane: "front", createdAt: 1800 });

  const runs: Run[] = [
    makeRun(brainRunId, brainMsgId, EXEC_ROLE, EXEC_VER, 1000),
    makeRun(headRunId, headMsgId, HEAD_ID, HEAD_VER, 1500),
    makeRun(frontRunId, frontMsgId, EXEC_ROLE, EXEC_VER, 1800),
  ];

  const approvals: ChatApprovalCard[] = [
    {
      id: "apr-brain", runId: brainRunId, tool: "pi.mcp.call", summary: "调用 GitHub MCP 查询 PR",
      parameters: { server: "github" }, createdAt: 1010, expiresAt: 999999, state: "pending",
    },
    {
      id: "apr-head", runId: headRunId, tool: "pi.edit", summary: "修改首页布局文件",
      parameters: { path: "src/App.tsx" }, createdAt: 1510, expiresAt: 999999, state: "pending",
    },
    {
      id: "apr-front", runId: frontRunId, tool: "pi.memory_remember", summary: "保存输出格式偏好",
      parameters: { title: "格式" }, createdAt: 1810, expiresAt: 999999, state: "pending",
    },
  ];

  const activeMission = makeMission(activeMissionId, headMsgId, "登录页改版", "active");
  const doneMission = makeMission(doneMissionId, "msg-prev" as MessageId, "支付回调修复", "completed", doneArtId);
  const sp1Task = makeTask("t-fe" as TaskId, activeMissionId, SP1_ID, "编写登录表单", "running");
  const sp2Task = makeTask("t-be" as TaskId, activeMissionId, SP2_ID, "补齐鉴权接口", "review");

  const snap = makeSnapshot({
    messages: [brainMsg, headMsg, frontMsg],
    running: runs,
    missions: [activeMission],
    completedMissions: [doneMission],
    tasks: [sp1Task, sp2Task],
  });
  const proj = makeProjection(snap);

  // Approval label fixes
  assert.equal(harness.formatApprovalLabel("pi.memory_remember"), "记录长期规矩或偏好");
  assert.equal(harness.formatApprovalLabel("pi.mcp.call"), "调用已登记的外部扩展");

  // Scoped approval filtering: no duplicates & no misses
  const ctx = { snapshot: snap, streams: [], toolTraces: [] };
  assert.equal(resolveChatApprovalOwner(approvals[0]!, ctx).scope, "brain");
  assert.equal(resolveChatApprovalOwner(approvals[1]!, ctx).scope, "role");
  assert.deepEqual(filterMainChatApprovals(approvals, ctx).map(a => a.id), ["apr-front"]);
  assert.deepEqual(filterDirectChatApprovals(approvals, { mode: "brain" }, ctx).map(a => a.id), ["apr-brain"]);
  assert.deepEqual(filterDirectChatApprovals(approvals, { mode: "role", roleId: HEAD_ID }, ctx).map(a => a.id), ["apr-head"]);

  // Brain direct chat: team plan card + brain approval + permission toggle + workspace dir
  const planReply = [
    "给你整理好了建组方案：",
    "```pios-team-plan",
    JSON.stringify({
      name: "内容增长组",
      charter: "负责内容策划与复盘",
      head: { title: "内容组长", responsibilities: ["排期与终审"] },
      members: [{ title: "文案专员", responsibilities: ["撰写初稿"] }],
    }),
    "```",
  ].join("\n");
  const brainHtml = harness.renderAgentChat({
    mode: "brain",
    role: snap.executive,
    displayName: "总控大脑",
    snapshot: snap,
    initialHistory: [{
      message: brainMsg,
      result: { runs: [], outputs: [{ runId: brainRunId, messageId: brainMsgId, missionId: null, text: planReply, receipt: makeReceipt(), createdAt: 1050 }] },
    }],
    chatApprovals: approvals,
    workspaceDir: "/Users/boss/work/pios",
  });
  assert.match(brainHtml, /打开预配卡并创建小组|data-team-plan-card/, "总控大脑直聊必须渲染可交互建组卡片");
  assert.match(brainHtml, /data-chat-approval-id="apr-brain"/, "大脑直聊应渲染归属审批卡");
  assert.match(brainHtml, /总控大脑请求你确认 · 调用已登记的外部扩展/);
  assert.doesNotMatch(brainHtml, /data-chat-approval-id="apr-head"/, "大脑直聊不应混入其它小组审批");
  assert.match(brainHtml, /data-composer-perm-toggle="true"/);
  assert.match(brainHtml, /data-agent-workspace-dir="true"/);
  assert.match(brainHtml, /目录：~\/work\/pios/);

  const doneMissionTree: MissionTree = {
    root: doneMission,
    tasks: [makeTask("t-done-be" as TaskId, doneMissionId, SP2_ID, "修复支付回调", "passed")],
    dependencies: [],
    runs: [],
    outputs: [],
    approvals: [],
    artifacts: [makeArtifact(doneArtId, doneMissionId, "支付回调修复报告.md", 900)],
    cursor: 10,
    incidents: [],
    heartbeats: [],
    unresolvedEffects: [],
    reviews: [],
  };

  // Role direct chat: single-line DepartmentMissionBanner (active only, completed excluded) + dept workspace + scoped approval
  const headHtml = harness.renderAgentChat({
    mode: "role",
    role: dept.head,
    displayName: dept.head.profile.title,
    department: dept,
    snapshot: snap,
    completedMissionTrees: { [doneMissionId]: doneMissionTree },
    chatApprovals: approvals,
    workspaceDir: "/Users/boss/work/dept-dev",
    isDepartmentWorkspace: true,
    directSendingKeys: new Set([makeDirectSendKey(SP1_ID)]),
  });
  assert.match(headHtml, new RegExp(`data-dept-mission-banner="${DEPT_ID}"`));
  assert.match(headHtml, /data-active-work-expanded="false"/);
  assert.match(headHtml, /正在干的活/);
  assert.match(headHtml, /登录页改版/);
  assert.doesNotMatch(headHtml, new RegExp(`data-dept-mission-files="${doneMissionId}"`), "已完成项目不再钉死在顶部横幅");
  assert.match(headHtml, /data-chat-approval-id="apr-head"/);
  assert.match(headHtml, /小组目录：~\/work\/dept-dev/);
  assert.notEqual(makeDirectSendKey(HEAD_ID), makeDirectSendKey(SP1_ID));
  assert.notEqual(makeDirectSendKey(EXEC_ROLE, "brain"), makeDirectSendKey(HEAD_ID));

  // Main ChatView excludes role/direct-brain approvals and shows front approval with right label
  const mainHtml = harness.renderChatView({ data: proj, chatApprovals: approvals });
  assert.match(mainHtml, /data-chat-approval-id="apr-front"/);
  assert.match(mainHtml, /记录长期规矩或偏好/);
  assert.doesNotMatch(mainHtml, /data-chat-approval-id="apr-head"/);
  assert.doesNotMatch(mainHtml, /data-chat-approval-id="apr-brain"/);
});

test("阶段1-孤儿外部操作待核查兜底、移除空壳确认开关与启动目录/MCP预热", () => {
  const orphanMissionId = "mission-other-seg" as MissionId;
  const snap = makeSnapshot({
    missions: [makeMission(orphanMissionId, "msg-other-topic" as MessageId, "跨话题部署任务", "paused")],
  });
  const baseProj = makeProjection(snap);
  const projWithOrphan: ConsoleProjection = {
    ...baseProj,
    unresolvedEffects: [{
      missionId: orphanMissionId,
      missionTitle: "跨话题部署任务",
      missionEpoch: 1,
      runId: "run-orphan" as RunId,
      effects: ["tool:pi.bash:deploy"],
    }],
  };

  const chatHtml = harness.renderChatView({ data: projWithOrphan });
  assert.match(chatHtml, /data-orphan-unresolved-effects="true"/, "跨话题待核查操作必须在主对话底部兜底显示");
  assert.match(chatHtml, /跨话题部署任务/);

  const settingsHtml = harness.renderSettingsGeneral(baseProj);
  assert.match(settingsHtml, /data-tool-switch="builtinBrowser"/);
  assert.match(settingsHtml, /data-tool-switch="assistantDesktop"/);
  assert.match(settingsHtml, /data-tool-switch="hostControl"/);
  assert.match(settingsHtml, /data-permissions-unified-hint="true"/);
  assert.doesNotMatch(settingsHtml, /data-tool-switch="askBeforeOutbound"/, "已删除空壳外发确认开关");
  assert.doesNotMatch(settingsHtml, /data-tool-switch="askBeforeEditFile"/, "已删除空壳改原件确认开关");
  assert.doesNotMatch(settingsHtml, /往外发邮件或消息前必须问我/);
  assert.doesNotMatch(settingsHtml, /修改原文件前必须问我/);

  // Verify App.tsx delegates totalPending to deriveWorkbenchMetrics, which includes unresolvedEffects
  const appSrc = readFileSync(fileURLToPath(new URL("../apps/console/src/App.tsx", import.meta.url)), "utf8");
  assert.match(appSrc, /const\s*\{[^}]*\btotalPending\b[^}]*\}\s*=\s*deriveWorkbenchMetrics\(/);
  const metricsSrc = readFileSync(fileURLToPath(new URL("../apps/console/src/api/workbench-metrics.ts", import.meta.url)), "utf8");
  assert.match(metricsSrc, /const totalPending =[\s\S]*?data\.unresolvedEffects\.length/);
  const baseMetrics = deriveWorkbenchMetrics({
    data: baseProj, isDemo: false, rawWorkProgress: [], chatApprovals: [], pendingDesignCount: 0,
  });
  const orphanMetrics = deriveWorkbenchMetrics({
    data: projWithOrphan, isDemo: false, rawWorkProgress: [], chatApprovals: [], pendingDesignCount: 0,
  });
  assert.equal(orphanMetrics.totalPending - baseMetrics.totalPending, 1, "孤儿待核查外部操作必须计入 totalPending");
  const settingsHookSrc = readFileSync(fileURLToPath(new URL("../apps/console/src/state/usePiSettingsActions.ts", import.meta.url)), "utf8");
  assert.match(settingsHookSrc, /void refreshWorkspaceDir\(\);[\s\S]*void refreshPiMcp\(\);/);
});

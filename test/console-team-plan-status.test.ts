import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, ConsoleSnapshot, DepartmentId, DepartmentView, Id, InboxMessage, MessageId,
  ModelPick, ModelReceipt, RoleId, RoleView, RunId, RunOutput, VersionId,
} from "@pios/contracts";
import { CHANNEL_CATALOG, type ChannelOption } from "../apps/console/src/api/catalog.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import {
  findCreatedDepartmentForTeamPlan, parseTeamPlanBlock, type ParsedTeamPlan,
} from "../apps/console/src/api/team-plan-card.ts";
import type { TeamProvisionDraft } from "../apps/console/src/api/team-templates.ts";
import type { ConsoleProjection, StreamDraft } from "../apps/console/src/api/types.ts";
import { findDefaultActiveDepartmentRole } from "../apps/console/src/api/workbench-tabs.ts";

interface RenderWithClicks {
  readonly html: string;
  readonly cardCount: number;
  readonly clickButton: (attr: string, value: string) => boolean;
}

interface TeamPlanStatusHarnessApi {
  readonly renderCard: (params: {
    readonly plan: ParsedTeamPlan; readonly channels: readonly ChannelOption[]; readonly fallbackModel: ModelPick;
    readonly existingDepartment?: DepartmentView | null;
    readonly onOpen?: (draft: TeamProvisionDraft) => void;
    readonly onOpenDepartment?: (department: DepartmentView) => void;
  }) => RenderWithClicks;
  readonly renderMarkdown: (params: {
    readonly text: string; readonly channels?: readonly ChannelOption[]; readonly fallbackModel?: ModelPick;
    readonly departments?: readonly DepartmentView[];
    readonly onOpenTeamPlan?: (draft: TeamProvisionDraft) => void;
    readonly onOpenCreatedDepartment?: (department: DepartmentView) => void;
  }) => RenderWithClicks;
  readonly renderStreamingCard: (params: {
    readonly draft: StreamDraft; readonly departments?: readonly DepartmentView[];
    readonly onOpenCreatedDepartment?: (department: DepartmentView) => void;
  }) => RenderWithClicks;
  readonly renderChatView: (params: {
    readonly data: ConsoleProjection; readonly streams?: readonly StreamDraft[];
    readonly onPeekSpecialist?: (roleId: RoleId) => void;
    readonly onOpenTeamPlan?: (draft: TeamProvisionDraft) => void;
  }) => RenderWithClicks;
  readonly renderAgentChat: (params: {
    readonly mode: "brain" | "role"; readonly role: RoleView; readonly displayName: string;
    readonly department?: DepartmentView | null; readonly snapshot: ConsoleSnapshot;
    readonly streams?: readonly StreamDraft[]; readonly onSelectRole?: (roleId: RoleId) => void;
    readonly onOpenCreatedDepartment?: (department: DepartmentView) => void;
    readonly onOpenTeamPlan?: (draft: TeamProvisionDraft) => void;
  }) => RenderWithClicks;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-team-plan-status-harness.tsx";
const spyVirtualId = "\0console-team-plan-status-spy.ts";

const spySource = `
const captured = [];
export const recordTeamPlanProps = (props) => { captured.push(props); };
export const drainTeamPlanProps = () => captured.splice(0, captured.length);
`;

const harnessSource = `
import { createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { StreamingReplyCard } from "/src/components/ChatCards.tsx";
import { ChatView } from "/src/components/ChatView.tsx";
import { DepartmentAgentChat } from "/src/components/DepartmentAgentChat.tsx";
import { MarkdownText } from "/src/components/MarkdownText.tsx";
import { TeamPlanInlineCard } from "/src/components/TeamPlanInlineCard.tsx";
import { drainTeamPlanProps } from "${spyVirtualId}";

const noop = () => {};
const noopAsync = async () => false;

const piSession = {
  segments: [], segmentsLoading: false, segmentBusy: false, runControlBusy: false,
  chatApprovals: [], approvalBusyId: null,
  refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync,
  renameSegment: noopAsync, removeSegment: noopAsync,
  steerActiveRun: noopAsync, followUpActiveRun: noopAsync, abortActiveRun: noopAsync,
  refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};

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

const permissions = {
  full: { enabled: false, rev: 1, covers: [], stillAsks: [], guards: [], unavailable: [] },
  busy: false, reading: false, unconfirmed: false, error: null,
  refresh: async () => {}, handleChanged: async () => {}, setFull: noopAsync,
};

function findButtonInNode(node, attr, value) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) { const hit = findButtonInNode(child, attr, value); if (hit) return hit; }
    return null;
  }
  if (!isValidElement(node)) return null;
  return node.type === "button" && node.props && node.props[attr] === value
    ? node
    : findButtonInNode(node.props?.children, attr, value);
}

function captureRender(renderFn) {
  drainTeamPlanProps();
  const html = renderFn();
  const cards = drainTeamPlanProps();
  return {
    html, cardCount: cards.length,
    clickButton(attr, value) {
      for (const props of cards) {
        const tree = TeamPlanInlineCard(props);
        drainTeamPlanProps();
        const btn = findButtonInNode(tree, attr, value);
        if (btn && typeof btn.props.onClick === "function") { btn.props.onClick(); return true; }
      }
      return false;
    },
  };
}

export const renderCard = (params) =>
  captureRender(() => renderToStaticMarkup(createElement(TeamPlanInlineCard, params)));

export const renderMarkdown = ({
  text, channels = CHANNEL_CATALOG, fallbackModel, departments, onOpenTeamPlan, onOpenCreatedDepartment,
}) =>
  captureRender(() => renderToStaticMarkup(createElement(MarkdownText, {
    text, teamPlanChannels: channels, teamPlanFallbackModel: fallbackModel,
    teamPlanDepartments: departments, onOpenTeamPlan, onOpenCreatedDepartment,
  })));

export const renderStreamingCard = ({ draft, departments, onOpenCreatedDepartment }) =>
  captureRender(() => renderToStaticMarkup(createElement(StreamingReplyCard, {
    draft, teamPlanDepartments: departments, onOpenCreatedDepartment,
  })));

export const renderChatView = ({ data, streams = [], onPeekSpecialist = noop, onOpenTeamPlan = noop }) =>
  captureRender(() => renderToStaticMarkup(createElement(ChatView, {
    isDemo: false, data, onOpenDesktop: noop, activeStreams: streams,
    piSession, phase3, channels: CHANNEL_CATALOG, prompts: [],
    replyMissionId: null, importBusyKey: null, permissions,
    workspaceDir: "/Users/boss/work/pios",
    onSelectExecutiveModel: noop, onSend: async () => true,
    onImportLocalFile: async () => null, onRemoveImport: noopAsync, onPreviewImport: noop,
    onTurnTopic: noop, onPauseMission: noop, onResumeMission: noop, onCancelMission: noop,
    onConfirmEffects: noop, onRespondApproval: noop, onPeekSpecialist, onGoFiles: noop,
    onSetReplyMission: noop, onOpenModelSettings: noop, onOpenTeamPlan, onShowToast: noop,
  })));

export const renderAgentChat = ({
  mode, role, displayName, department = null, snapshot, streams = [],
  onSelectRole = noop, onOpenCreatedDepartment, onOpenTeamPlan = noop,
}) =>
  captureRender(() => renderToStaticMarkup(createElement(DepartmentAgentChat, {
    mode, role, displayName, modelLabel: "Claude Opus", departmentArchived: false,
    department, snapshot, streams, toolTraces: [], initialHistory: [],
    channels: CHANNEL_CATALOG, fallbackModel: role.profile.modelRoute,
    piSession, permissions, workspaceDir: "/Users/boss/work/pios",
    phase3, onOpenTeamPlan, onOpenCreatedDepartment, onSelectRole,
    onGoFiles: noop, onImportLocalFile: async () => null, onRemoveImport: noopAsync, onShowToast: noop,
  })));
`;

const PICK: ModelPick = { provider: "anthropic", model: "claude-opus-4-6", thinking: "high", fast: false };
const RECEIPT: ModelReceipt = {
  route: {
    selected: PICK, sent: PICK, transport: "native", providerReportedModel: "claude-opus-4-6",
    fast: { requested: false, dispatched: false, observed: "standard" },
    accountScope: "prof-1" as Id<"profile">, accountGeneration: 1, endpointRef: "ep-1" as Id<"endpoint">,
  },
  usage: { inputTokens: 120, outputTokens: 80 },
  calls: 1,
  observations: [],
};

const PIOS_DEV_PLAN_JSON = JSON.stringify({
  name: "PiOS 研发维护组",
  charter: "负责 PiOS 桌面控制台与核心运行时的日常研发、缺陷排查与版本维护",
  workspaceDir: "/Users/boss/work/pios",
  head: { title: "PiOS 架构总管", responsibilities: ["把关架构与红线", "分配研发与测试任务"] },
  members: [
    { title: "后端与运行时专员", responsibilities: "维护 packages/* 核心服务与单测", effort: "deep" },
    { title: "前端与交互专员", responsibilities: "维护 apps/console/* 界面与回归测试", effort: "balanced" },
  ],
});

const TEAM_PLAN_MARKDOWN = `建议成立常设研发维护小组，确认后即可启动：\n\n\`\`\`pios-team-plan\n${PIOS_DEV_PLAN_JSON}\n\`\`\``;
const PARSED_PIOS_PLAN: ParsedTeamPlan = (() => {
  const parsed = parseTeamPlanBlock(PIOS_DEV_PLAN_JSON);
  assert.ok(parsed, "fixture team plan must parse");
  return parsed;
})();

function makeRole(
  companyId: CompanyId, departmentId: DepartmentId, id: string,
  kind: "head" | "specialist", title: string, status: "active" | "retired" = "active",
): RoleView {
  const roleId = id as RoleId;
  const verId = `ver-${id}` as VersionId;
  return {
    companyId, id: roleId, kind, departmentId, profileHead: verId, rev: 1, status,
    profile: {
      id: verId, roleId, kind, parentId: null, version: 1,
      authoredBy: "owner" as Id<"owner">, createdAt: 1700000000000,
      title, responsibilities: ["履行岗位职责"], persona: "严谨务实",
      modelRoute: PICK, skillRefs: [], toolCaps: [], workspaceTemplate: "default", hireReason: "常设建组",
    },
  };
}

function makeDepartment(params: {
  readonly companyId?: CompanyId; readonly id: string; readonly name: string;
  readonly headId?: string; readonly headTitle?: string;
  readonly kind?: "standing" | "project"; readonly lifecycle?: "active" | "archived"; readonly rev?: number;
  readonly specialists?: readonly { readonly id: string; readonly title: string; readonly status?: "active" | "retired" }[];
}): DepartmentView {
  const companyId = params.companyId ?? ("company-1" as CompanyId);
  const deptId = params.id as DepartmentId;
  const head = makeRole(companyId, deptId, params.headId ?? `head-${params.id}`, "head", params.headTitle ?? "PiOS 架构总管");
  const specialists = (params.specialists ?? []).map(sp =>
    makeRole(companyId, deptId, sp.id, "specialist", sp.title, sp.status ?? "active"));
  return {
    companyId, id: deptId, name: params.name, charter: "负责 PiOS 日常研发与维护",
    headRoleId: head.id, kind: params.kind ?? "standing", missionId: null,
    lifecycle: params.lifecycle ?? "active", rev: params.rev ?? 3,
    head, specialists, activeTasks: 0, liveRuns: 0, waiting: 0,
  };
}

function makeMessageAndReply(params: {
  readonly snapshot: ConsoleSnapshot; readonly messageId: string; readonly runId: string;
  readonly chatLane?: "front" | "brain"; readonly ownerRoleVersionId?: VersionId; readonly includeReply?: boolean;
}): { readonly message: InboxMessage; readonly reply: RunOutput | null } {
  const msgId = params.messageId as MessageId;
  const message: InboxMessage = {
    id: msgId, clientId: `cid-${params.messageId}`, requestHash: `hash-${params.messageId}`,
    segmentId: params.snapshot.company.segmentId, ephemeral: false,
    replyToId: null, targetMissionId: null, targetEpoch: null,
    ...(params.chatLane ? { chatLane: params.chatLane } : {}),
    executiveRoleVersionId: params.ownerRoleVersionId ?? params.snapshot.executive.profileHead,
    executiveModelSnapshot: PICK, content: "帮我规划一个 PiOS 研发维护组",
    attachments: [], createdAt: 1700000001000,
  };
  const reply: RunOutput | null = params.includeReply === false ? null : {
    runId: params.runId as RunId, messageId: msgId, missionId: null,
    text: TEAM_PLAN_MARKDOWN, receipt: RECEIPT, createdAt: 1700000002000,
  };
  return { message, reply };
}

function buildProjection(snapshot: ConsoleSnapshot): ConsoleProjection {
  return projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [], missionTrees: {}, completedTrees: {}, messageResults: {},
  });
}

let server: ViteDevServer;
let harness: TeamPlanStatusHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-team-plan-status-harness",
      resolveId(id) { return id === virtualId || id === spyVirtualId ? id : null; },
      load(id) { return id === virtualId ? harnessSource : (id === spyVirtualId ? spySource : null); },
      transform(code, id) {
        if (id.endsWith("/src/components/TeamPlanInlineCard.tsx") && code.includes("export function TeamPlanInlineCard(")) {
          return {
            code: `import { recordTeamPlanProps as __recordTeamPlanProps } from "${spyVirtualId}";\n`
              + code.replace(
                "export function TeamPlanInlineCard(",
                "export function TeamPlanInlineCard(__props) { __recordTeamPlanProps(__props); return __OrigTeamPlanInlineCard(__props); }\nfunction __OrigTeamPlanInlineCard(",
              ),
            map: null,
          };
        }
        return null;
      },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as TeamPlanStatusHarnessApi;
});

after(async () => { await server?.close(); });

test("1. findCreatedDepartmentForTeamPlan matches active standing teams with normalization and disambiguation", () => {
  assert.equal(findCreatedDepartmentForTeamPlan(PARSED_PIOS_PLAN, undefined), null);
  assert.equal(findCreatedDepartmentForTeamPlan(PARSED_PIOS_PLAN, []), null);
  assert.equal(
    findCreatedDepartmentForTeamPlan({ ...PARSED_PIOS_PLAN, name: "   " }, [
      makeDepartment({ id: "dept-1", name: "PiOS 研发维护组" }),
    ]),
    null,
  );

  // Whitespace folding + case-insensitive match on active standing department
  const normalizedPlan: ParsedTeamPlan = { ...PARSED_PIOS_PLAN, name: "  pios   研发维护组  " };
  const activeStanding = makeDepartment({ id: "dept-pios", name: "PiOS 研发维护组", rev: 3 });
  assert.equal(findCreatedDepartmentForTeamPlan(normalizedPlan, [activeStanding])?.id, "dept-pios");

  // Archived standing department and non-standing project department must NOT match
  const archivedStanding = makeDepartment({ id: "dept-arch", name: "PiOS 研发维护组", lifecycle: "archived", rev: 9 });
  const activeProject = makeDepartment({ id: "dept-proj", name: "PiOS 研发维护组", kind: "project", rev: 12 });
  assert.equal(findCreatedDepartmentForTeamPlan(PARSED_PIOS_PLAN, [archivedStanding, activeProject]), null);
  assert.equal(
    findCreatedDepartmentForTeamPlan(PARSED_PIOS_PLAN, [archivedStanding, activeProject, activeStanding])?.id,
    "dept-pios",
  );

  // Disambiguation: prefer normalized head.profile.title match over higher rev; tie-break by higher rev
  const otherHeadHigherRev = makeDepartment({ id: "dept-other-head", name: "PiOS 研发维护组", headTitle: "交付负责人", rev: 8 });
  const matchHeadLowRev = makeDepartment({ id: "dept-match-low", name: "PiOS 研发维护组", headTitle: "  pios   架构总管 ", rev: 2 });
  const matchHeadHighRev = makeDepartment({ id: "dept-match-high", name: "PiOS 研发维护组", headTitle: "PiOS 架构总管", rev: 5 });
  assert.equal(findCreatedDepartmentForTeamPlan(PARSED_PIOS_PLAN, [otherHeadHigherRev, matchHeadLowRev])?.id, "dept-match-low");
  assert.equal(
    findCreatedDepartmentForTeamPlan(PARSED_PIOS_PLAN, [otherHeadHigherRev, matchHeadLowRev, matchHeadHighRev])?.id,
    "dept-match-high",
  );
  const otherHeadRev2 = makeDepartment({ id: "dept-other-2", name: "PiOS 研发维护组", headTitle: "总控专员", rev: 2 });
  assert.equal(findCreatedDepartmentForTeamPlan(PARSED_PIOS_PLAN, [otherHeadRev2, otherHeadHigherRev])?.id, "dept-other-head");
});

test("2. findDefaultActiveDepartmentRole skips archived departments and prefers active specialist over head", () => {
  assert.equal(findDefaultActiveDepartmentRole([]), null);
  const archived = makeDepartment({
    id: "dept-archived", name: "已归档组", lifecycle: "archived",
    specialists: [{ id: "sp-arch", title: "旧专员", status: "active" }],
  });
  assert.equal(findDefaultActiveDepartmentRole([archived]), null);

  const activeWithSpecialists = makeDepartment({
    id: "dept-active", name: "PiOS 研发维护组", headId: "head-active",
    specialists: [
      { id: "sp-retired", title: "离任专员", status: "retired" },
      { id: "sp-live-1", title: "后端专员", status: "active" },
      { id: "sp-live-2", title: "前端专员", status: "active" },
    ],
  });
  assert.equal(findDefaultActiveDepartmentRole([archived, activeWithSpecialists])?.id, "sp-live-1");

  const activeHeadOnly = makeDepartment({
    id: "dept-head-only", name: "单核小组", headId: "head-solo",
    specialists: [{ id: "sp-old", title: "离任成员", status: "retired" }],
  });
  assert.equal(findDefaultActiveDepartmentRole([archived, activeHeadOnly])?.id, "head-solo");
});

test("3. TeamPlanInlineCard, MarkdownText, and StreamingReplyCard render uncreated vs created states accurately", () => {
  const createdDept = makeDepartment({
    id: "dept-pios-dev", name: "PiOS 研发维护组", headId: "role-head-pios", headTitle: "PiOS 架构总管", rev: 3,
    specialists: [
      { id: "role-sp-1", title: "后端与运行时专员", status: "active" },
      { id: "role-sp-2", title: "前端与交互专员", status: "active" },
      { id: "role-sp-3", title: "已离任临时工", status: "retired" },
    ],
  });

  // Uncreated card retains full provisioning flow
  const openedDrafts: TeamProvisionDraft[] = [];
  const uncreated = harness.renderCard({
    plan: PARSED_PIOS_PLAN, channels: CHANNEL_CATALOG, fallbackModel: PICK, existingDepartment: null,
    onOpen: draft => { openedDrafts.push(draft); },
  });
  assert.doesNotMatch(uncreated.html, /is-created|data-team-plan-created|data-team-plan-dept-id|data-open-created-team/);
  assert.match(uncreated.html, /aria-label="常设小组规划建议：PiOS 研发维护组"/);
  assert.match(uncreated.html, /class="tag tag-accent">常设小组规划建议</);
  assert.match(uncreated.html, /组长 \+ 2 位成员/);
  assert.match(uncreated.html, /data-open-team-plan="true"/);
  assert.match(uncreated.html, /打开预配卡并创建小组/);
  assert.doesNotMatch(uncreated.html, /<select\b|dangerouslySetInnerHTML/);
  assert.equal(uncreated.clickButton("data-open-team-plan", "true"), true);
  assert.equal(openedDrafts[0]?.deptName, "PiOS 研发维护组");
  assert.equal(openedDrafts[0]?.fromPlan, true);

  // Created card switches to created badge, active member count, jump button, and removes duplicate create button
  const openedDepts: DepartmentView[] = [];
  const created = harness.renderCard({
    plan: PARSED_PIOS_PLAN, channels: CHANNEL_CATALOG, fallbackModel: PICK, existingDepartment: createdDept,
    onOpen: () => { assert.fail("uncreated open handler must not fire when created"); },
    onOpenDepartment: dept => { openedDepts.push(dept); },
  });
  assert.match(created.html, /class="team-plan-card is-created"/);
  assert.match(created.html, /data-team-plan-created="true"/);
  assert.match(created.html, /data-team-plan-dept-id="dept-pios-dev"/);
  assert.match(created.html, /aria-label="常设小组已创建：PiOS 研发维护组"/);
  assert.match(created.html, /class="tag tag-ok">已创建小组</);
  assert.match(created.html, /组长 \+ 2 位成员/);
  assert.match(created.html, /小组「PiOS 研发维护组」已创建并在岗，可直接进入对话或调整配置。/);
  assert.match(created.html, /data-open-created-team="dept-pios-dev"/);
  assert.match(created.html, /前往小组/);
  assert.doesNotMatch(created.html, /data-open-team-plan|打开预配卡并创建小组|<select\b|dangerouslySetInnerHTML/);
  assert.equal(created.clickButton("data-open-created-team", "dept-pios-dev"), true);
  assert.deepEqual(openedDepts.map(d => d.id), ["dept-pios-dev"]);

  // Created card with 0 active specialists shows 仅组长 and hides buttons when onOpenDepartment is omitted
  const soloDept = makeDepartment({ id: "dept-solo", name: "PiOS 研发维护组", specialists: [] });
  const createdReadOnly = harness.renderCard({
    plan: PARSED_PIOS_PLAN, channels: CHANNEL_CATALOG, fallbackModel: PICK, existingDepartment: soloDept,
  });
  assert.match(createdReadOnly.html, /仅组长/);
  assert.doesNotMatch(createdReadOnly.html, /data-open-created-team|data-open-team-plan|前往小组|打开预配卡并创建小组/);

  // MarkdownText: matched dept renders created card even without onOpenTeamPlan; unmatched without onOpenTeamPlan falls back to CodeFence
  const mdCreatedNoOpen = harness.renderMarkdown({ text: TEAM_PLAN_MARKDOWN, departments: [createdDept] });
  assert.match(mdCreatedNoOpen.html, /data-team-plan-created="true"/);
  assert.doesNotMatch(mdCreatedNoOpen.html, /data-open-team-plan/);

  const mdUnmatchedNoOpen = harness.renderMarkdown({ text: TEAM_PLAN_MARKDOWN, departments: [] });
  assert.doesNotMatch(mdUnmatchedNoOpen.html, /data-team-plan-card|data-team-plan-created|data-open-team-plan/);

  // StreamingReplyCard propagates created team state and jump callback
  const streamOpened: DepartmentView[] = [];
  const streamDraft: StreamDraft = {
    key: "stream-1", runId: "run-stream-1" as RunId, attempt: 1,
    messageId: "msg-stream-1" as MessageId, missionId: null, text: TEAM_PLAN_MARKDOWN,
  };
  const streamCreated = harness.renderStreamingCard({
    draft: streamDraft, departments: [createdDept],
    onOpenCreatedDepartment: dept => { streamOpened.push(dept); },
  });
  assert.match(streamCreated.html, /data-team-plan-created="true"/);
  assert.match(streamCreated.html, /data-open-created-team="dept-pios-dev"/);
  assert.doesNotMatch(streamCreated.html, /data-open-team-plan/);
  assert.equal(streamCreated.clickButton("data-open-created-team", "dept-pios-dev"), true);
  assert.deepEqual(streamOpened.map(d => d.id), ["dept-pios-dev"]);
});

test("4. ChatView main chat syncs before/after team creation, persists on reopen, restores on archive, and routes to dept.head.id", () => {
  const baseSnap = emptyHostSnapshot();
  const { message, reply } = makeMessageAndReply({
    snapshot: baseSnap, messageId: "msg-main-plan", runId: "run-main-plan", chatLane: "front",
  });
  const createdDept = makeDepartment({
    companyId: baseSnap.company.id, id: "dept-pios-main", name: "PiOS 研发维护组",
    headId: "role-head-main", headTitle: "PiOS 架构总管", rev: 3,
    specialists: [
      { id: "role-be-main", title: "后端与运行时专员", status: "active" },
      { id: "role-fe-main", title: "前端与交互专员", status: "active" },
    ],
  });

  // Before creation: shows creatable plan card
  const beforeProj = buildProjection({ ...baseSnap, departments: [], messages: [message], replies: reply ? [reply] : [] });
  const beforeRender = harness.renderChatView({ data: beforeProj });
  assert.match(beforeRender.html, /常设小组规划建议/);
  assert.match(beforeRender.html, /data-open-team-plan="true"/);
  assert.doesNotMatch(beforeRender.html, /data-team-plan-created|data-open-created-team/);

  // Immediately after creation: snapshot updated -> card reflects created state & click routes to dept.head.id
  const afterSnap: ConsoleSnapshot = {
    ...baseSnap, departments: [createdDept], messages: [message], replies: reply ? [reply] : [],
  };
  const peekedRoleIds: RoleId[] = [];
  const afterRender = harness.renderChatView({
    data: buildProjection(afterSnap),
    onPeekSpecialist: roleId => { peekedRoleIds.push(roleId); },
  });
  assert.match(afterRender.html, /team-plan-card is-created/);
  assert.match(afterRender.html, /data-team-plan-created="true"/);
  assert.match(afterRender.html, /data-team-plan-dept-id="dept-pios-main"/);
  assert.match(afterRender.html, /已创建小组/);
  assert.match(afterRender.html, /组长 \+ 2 位成员/);
  assert.match(afterRender.html, /data-open-created-team="dept-pios-main"/);
  assert.doesNotMatch(afterRender.html, /data-open-team-plan|打开预配卡并创建小组/);
  assert.equal(afterRender.clickButton("data-open-created-team", "dept-pios-main"), true);
  assert.deepEqual(peekedRoleIds, [createdDept.head.id]);

  // Active streaming reply in ChatView also renders created state and routes to dept.head.id
  const streamPeeked: RoleId[] = [];
  const streamRender = harness.renderChatView({
    data: buildProjection({ ...baseSnap, departments: [createdDept], messages: [], replies: [] }),
    streams: [{
      key: "exec-stream", runId: "run-exec-stream" as RunId, attempt: 1,
      messageId: "msg-exec-stream" as MessageId, missionId: null,
      roleId: baseSnap.executive.id, segmentId: baseSnap.company.segmentId,
      chatLane: "front", text: TEAM_PLAN_MARKDOWN,
    }],
    onPeekSpecialist: roleId => { streamPeeked.push(roleId); },
  });
  assert.match(streamRender.html, /data-team-plan-created="true"/);
  assert.equal(streamRender.clickButton("data-open-created-team", "dept-pios-main"), true);
  assert.deepEqual(streamPeeked, [createdDept.head.id]);

  // Refresh / reopen with a freshly projected persisted snapshot stays in created state
  const reopenedRender = harness.renderChatView({ data: buildProjection(structuredClone(afterSnap)) });
  assert.match(reopenedRender.html, /data-team-plan-created="true"/);
  assert.doesNotMatch(reopenedRender.html, /data-open-team-plan/);

  // Archiving the department automatically restores creatable state
  const archivedRender = harness.renderChatView({
    data: buildProjection({ ...afterSnap, departments: [{ ...createdDept, lifecycle: "archived" }] }),
  });
  assert.match(archivedRender.html, /data-open-team-plan="true"/);
  assert.doesNotMatch(archivedRender.html, /data-team-plan-created|data-open-created-team/);
});

test("5. DepartmentAgentChat (brain completed & role streaming replies) syncs team plan state and routes to dept.head.id", () => {
  const baseSnap = emptyHostSnapshot();
  const createdDept = makeDepartment({
    companyId: baseSnap.company.id, id: "dept-pios-direct", name: "PiOS 研发维护组",
    headId: "role-head-direct", headTitle: "PiOS 架构总管", rev: 3,
    specialists: [
      { id: "role-sp-d1", title: "后端与运行时专员", status: "active" },
      { id: "role-sp-d2", title: "前端与交互专员", status: "active" },
    ],
  });

  // Brain direct chat completed reply: before -> after -> reopen
  const brainTurn = makeMessageAndReply({
    snapshot: baseSnap, messageId: "msg-brain-plan", runId: "run-brain-plan", chatLane: "brain",
  });
  const brainBeforeSnap: ConsoleSnapshot = {
    ...baseSnap, departments: [], messages: [brainTurn.message], replies: brainTurn.reply ? [brainTurn.reply] : [],
  };
  const brainBefore = harness.renderAgentChat({
    mode: "brain", role: baseSnap.executive, displayName: "总控大脑", snapshot: brainBeforeSnap,
  });
  assert.match(brainBefore.html, /常设小组规划建议/);
  assert.match(brainBefore.html, /data-open-team-plan="true"/);
  assert.doesNotMatch(brainBefore.html, /data-team-plan-created|data-open-created-team/);

  const brainAfterSnap: ConsoleSnapshot = { ...brainBeforeSnap, departments: [createdDept] };
  const selectedRoleIds: RoleId[] = [];
  const brainAfter = harness.renderAgentChat({
    mode: "brain", role: baseSnap.executive, displayName: "总控大脑", snapshot: brainAfterSnap,
    onSelectRole: roleId => { selectedRoleIds.push(roleId); },
  });
  assert.match(brainAfter.html, /data-team-plan-created="true"/);
  assert.match(brainAfter.html, /data-open-created-team="dept-pios-direct"/);
  assert.doesNotMatch(brainAfter.html, /data-open-team-plan|打开预配卡并创建小组/);
  assert.equal(brainAfter.clickButton("data-open-created-team", "dept-pios-direct"), true);
  assert.deepEqual(selectedRoleIds, [createdDept.head.id]);

  // Brain reopen stays created
  const brainReopened = harness.renderAgentChat({
    mode: "brain", role: baseSnap.executive, displayName: "总控大脑", snapshot: structuredClone(brainAfterSnap),
  });
  assert.match(brainReopened.html, /data-team-plan-created="true"/);
  assert.doesNotMatch(brainReopened.html, /data-open-team-plan/);

  // Role direct chat streaming reply: before vs after + click routes to dept.head.id
  const advisorDept = makeDepartment({
    companyId: baseSnap.company.id, id: "dept-advisor", name: "架构咨询组",
    headId: "role-advisor-head", headTitle: "技术顾问",
  });
  const streamTurn = makeMessageAndReply({
    snapshot: baseSnap, messageId: "msg-role-stream", runId: "run-role-stream",
    ownerRoleVersionId: advisorDept.head.profileHead, includeReply: false,
  });
  const roleStream: StreamDraft = {
    key: "stream-role-plan", runId: "run-role-stream" as RunId, attempt: 1,
    messageId: streamTurn.message.id, missionId: null, roleId: advisorDept.head.id, text: TEAM_PLAN_MARKDOWN,
  };

  const roleStreamBefore = harness.renderAgentChat({
    mode: "role", role: advisorDept.head, displayName: advisorDept.head.profile.title, department: advisorDept,
    snapshot: { ...baseSnap, departments: [advisorDept], messages: [streamTurn.message], replies: [] },
    streams: [roleStream],
  });
  assert.match(roleStreamBefore.html, /data-open-team-plan="true"/);
  assert.doesNotMatch(roleStreamBefore.html, /data-team-plan-created/);

  const streamSelectedIds: RoleId[] = [];
  const roleStreamAfter = harness.renderAgentChat({
    mode: "role", role: advisorDept.head, displayName: advisorDept.head.profile.title, department: advisorDept,
    snapshot: { ...baseSnap, departments: [advisorDept, createdDept], messages: [streamTurn.message], replies: [] },
    streams: [roleStream],
    onSelectRole: roleId => { streamSelectedIds.push(roleId); },
  });
  assert.match(roleStreamAfter.html, /data-team-plan-created="true"/);
  assert.match(roleStreamAfter.html, /data-open-created-team="dept-pios-direct"/);
  assert.doesNotMatch(roleStreamAfter.html, /data-open-team-plan/);
  assert.equal(roleStreamAfter.clickButton("data-open-created-team", "dept-pios-direct"), true);
  assert.deepEqual(streamSelectedIds, [createdDept.head.id]);
});

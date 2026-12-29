import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, DepartmentId, DepartmentView, Id, InboxMessage, MessageId, ModelPick,
  RoleId, RoleView, Run, RunId, VersionId,
} from "@pios/contracts";
import { mergeAgentChatTurns } from "../apps/console/src/api/agent-chat-merge.ts";
import { CHANNEL_CATALOG, type ChannelOption } from "../apps/console/src/api/catalog.ts";
import {
  buildRunDiagnosticSummary, formatRunFailureText,
} from "../apps/console/src/api/chat-format.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import {
  buildProvisionDraftFromTeamPlan, parseTeamPlanBlock, type ParsedTeamPlan,
} from "../apps/console/src/api/team-plan-card.ts";
import {
  createDraftFromTemplate, createEmptyMemberDraft, TEAM_TEMPLATES, type TeamProvisionDraft,
} from "../apps/console/src/api/team-templates.ts";
import {
  BUILTIN_ROLE_TOOLS, DEFAULT_FULL_ROLE_TOOL_CAPS,
} from "../apps/console/src/api/tools-admin-format.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";

interface TeamSimpleHarnessApi {
  readonly renderProvisionForm: (params: {
    readonly draft: TeamProvisionDraft;
    readonly channels: readonly ChannelOption[];
    readonly fullAccessEnabled: boolean;
  }) => string;
  readonly renderPlanCard: (plan: ParsedTeamPlan, channels: readonly ChannelOption[], fallback: ModelPick) => string;
  readonly renderRoleFields: (params: {
    readonly channels: readonly ChannelOption[];
    readonly modelRoute: ModelPick;
    readonly toolCaps: readonly string[];
    readonly defaultCollapsedCapabilities?: boolean;
  }) => string;
  readonly renderHireDialog: (params: {
    readonly data: ConsoleProjection;
    readonly channels: readonly ChannelOption[];
    readonly departmentId: DepartmentId;
  }) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-team-simple-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DepartmentManageDialogs } from "/src/components/DepartmentManageDialogs.tsx";
import { RoleProfileFormFields } from "/src/components/RoleProfileFormFields.tsx";
import { TeamPlanInlineCard } from "/src/components/TeamPlanInlineCard.tsx";
import { TeamProvisioningForm } from "/src/components/TeamProvisioningForm.tsx";

const noopAsync = async () => false;
const stubToolsAdmin = {
  busyKey: null, liveCapabilities: null, hostDriverStatus: null, policySavingKey: null,
  browserBusyRunId: null, browserReleaseNotice: null,
  toggleToolPolicySwitch: noopAsync, takeoverHostBrowser: noopAsync, releaseHostBrowser: noopAsync,
  getBrowserFrame: async () => null, refreshCapabilities: async () => null,
  refreshHostDriverStatus: async () => null, handleDriverChanged: async () => {},
  installHostDriver: noopAsync, cancelHostDriver: noopAsync, uninstallHostDriver: noopAsync,
  readArtifactPreview: async () => null, importLocalFile: async () => null,
  readImportPreview: async () => null, removeImportFile: noopAsync,
  getSkillDetail: async () => null, publishSkill: noopAsync, importSkill: noopAsync,
  refreshSkillCatalog: async () => null, testMcpConnection: async () => null,
  saveMcpExtension: noopAsync, removeMcpExtension: noopAsync,
  createDepartment: noopAsync,
  provisionDepartment: async () => ({
    ok: false, department: null, createdMemberCount: 0,
    failedMemberIndex: null, failedMemberTitle: null, errorMessage: null,
  }),
  hireRole: noopAsync, updateRole: noopAsync, retireRole: noopAsync, archiveDepartment: noopAsync,
};

export const renderProvisionForm = ({ draft, channels, fullAccessEnabled }) =>
  renderToStaticMarkup(createElement(TeamProvisioningForm, {
    draft, channels, skills: [], mcpExtensions: [], fullAccessEnabled, submitting: false,
    lockedDepartment: null, createdMemberCount: 0, formErr: null,
    onSelectTemplate: () => {}, onChangeDraft: () => {}, onAddMember: () => {},
    onRemoveMember: () => {}, onUpdateMember: () => {}, onToggleMemberTool: () => {},
  }));

export const renderPlanCard = (plan, channels, fallbackModel) =>
  renderToStaticMarkup(createElement(TeamPlanInlineCard, {
    plan, channels, fallbackModel, onOpen: () => {},
  }));

export const renderRoleFields = ({ channels, modelRoute, toolCaps, defaultCollapsedCapabilities }) =>
  renderToStaticMarkup(createElement(RoleProfileFormFields, {
    channels, skills: [], mcpExtensions: [], modelRoute, skillRefs: [], toolCaps,
    defaultCollapsedCapabilities,
    onChangeModel: () => {}, onChangeSkills: () => {}, onChangeTools: () => {},
  }));

export const renderHireDialog = ({ data, channels, departmentId }) =>
  renderToStaticMarkup(createElement(DepartmentManageDialogs, {
    data, channels, modal: { kind: "hire", departmentId }, toolsAdmin: stubToolsAdmin,
    fullAccessEnabled: true, onCloseModal: () => {},
  }));
`;

let server: ViteDevServer;
let harness: TeamSimpleHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-team-simple-harness",
      resolveId(id) {
        return id === virtualId ? virtualId : null;
      },
      load(id) {
        return id === virtualId ? harnessSource : null;
      },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as TeamSimpleHarnessApi;
});

after(async () => {
  await server?.close();
});

const FALLBACK_MODEL: ModelPick = { provider: "api", model: "claude-opus-4-6", thinking: "高", fast: false };

test("1. formatRunFailureText & buildRunDiagnosticSummary distinguish chat vs task scopes without leaking supervisor copy in chat", () => {
  const chatChecks: readonly [string, RegExp, string][] = [
    ["stalled", /长时间没有响应.*电脑休眠中断/, "对话超时保护"],
    ["read_only_spin", /反复翻看文件未推进结果/, "对话防空转保护"],
    ["tool_spin", /陷入重复操作未产生进展/, "对话防空转保护"],
    ["tool_error_loop", /连续多次工具执行均失败.*检查条件/, "对话防空转保护"],
    ["run_budget_exceeded", /单轮处理持续已超过 20 分钟/, "对话超时保护"],
    ["approval_timeout", /等待确认时间过长.*自动取消/, "对话超时保护"],
    ["circuit_open", /连续多次遇到相同故障.*换个模型/, "对话安全保护"],
  ];

  for (const [code, pattern, expectedStage] of chatChecks) {
    const chatText = formatRunFailureText(code, "chat");
    assert.match(chatText, pattern);
    assert.doesNotMatch(chatText, /直属上级|直属组长|交由上级|通知组长|通知上级/);

    const chatDiag = buildRunDiagnosticSummary({ failureKey: code, scope: "chat", runId: "run-chat-1" });
    assert.equal(chatDiag.stage, expectedStage);
    assert.equal(chatDiag.headline, chatText);
    assert.doesNotMatch(chatDiag.copyText, /直属上级|直属组长|任务执行监管/);

    // Task scope (and default omitted scope) keeps original supervision copy & stage
    const taskText = formatRunFailureText(code, "task");
    assert.equal(formatRunFailureText(code), taskText);
    const taskDiag = buildRunDiagnosticSummary({ failureKey: code, runId: "run-task-1" });
    assert.equal(taskDiag.stage, "任务执行监管");
  }

  // Verify host projection & agent direct chat merge both emit chat-scoped error copy
  const snap = emptyHostSnapshot();
  const msgId = "msg-stalled-1" as MessageId;
  const runId = "run-stalled-1" as RunId;
  const failedRun: Run = {
    id: runId,
    target: { kind: "chat", messageId: msgId },
    targetRev: 1,
    missionId: null,
    missionEpoch: null,
    roleId: snap.executive.id,
    roleVersionId: snap.executive.profileHead,
    attempt: 1,
    execSessionId: "sess-1" as Id<"session">,
    workspace: "ws-1" as Id<"workspace">,
    modelSnapshot: FALLBACK_MODEL,
    state: "failed",
    checkpoint: null,
    pendingUnknownEffects: [],
    reconciliation: null,
    failureKey: "stalled",
    consecutiveFailures: 1,
    createdAt: 1700000000000,
  };
  const msg: InboxMessage = {
    id: msgId,
    clientId: "cid-1",
    requestHash: "hash-1",
    segmentId: snap.company.segmentId,
    ephemeral: false,
    replyToId: null,
    targetMissionId: null,
    targetEpoch: null,
    executiveRoleVersionId: snap.executive.profileHead,
    executiveModelSnapshot: FALLBACK_MODEL,
    content: "帮我查一下今天的日志",
    attachments: [],
    createdAt: 1700000000000,
  };
  const proj = projectHostSnapshot({
    initialized: true,
    snapshot: { ...snap, messages: [msg] },
    runtimeView: null, cliStatus: null, toolPolicy: null, toolCapabilities: null,
    hostDriverStatus: null, importedFiles: [], skills: [], skillCatalog: null,
    mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [], missionTrees: {}, completedTrees: {},
    messageResults: { [msgId]: { runs: [failedRun], outputs: [] } },
  });
  const errItem = proj.chat.find(c => c.id === `err-${msgId}`);
  assert.ok(errItem);
  assert.match(errItem.text, /长时间没有响应.*电脑休眠中断/);
  assert.doesNotMatch(errItem.text, /直属上级/);
  assert.equal(errItem.diagnosticSummary?.stage, "对话超时保护");

  const brainMsg: InboxMessage = { ...msg, chatLane: "brain" };
  const brainTurns = mergeAgentChatTurns({
    mode: "brain",
    role: snap.executive,
    snapshot: { ...snap, messages: [brainMsg] },
    history: [],
    messageResults: { [msgId]: { runs: [failedRun], outputs: [] } },
    streams: [],
    directTurns: [],
  });
  assert.equal(brainTurns.length, 1);
  assert.match(brainTurns[0]!.errorText ?? "", /长时间没有响应/);
  assert.doesNotMatch(brainTurns[0]!.errorText ?? "", /直属上级/);
});

test("2. DEFAULT_FULL_ROLE_TOOL_CAPS equips all 31 valid tools and parseTeamPlanBlock passes workspaceDir + fromPlan", () => {
  assert.equal(BUILTIN_ROLE_TOOLS.length, 31);
  assert.equal(DEFAULT_FULL_ROLE_TOOL_CAPS.length, 31);
  assert.ok(!DEFAULT_FULL_ROLE_TOOL_CAPS.includes("desktop.start"), "stale desktop.start must be removed");
  assert.ok(DEFAULT_FULL_ROLE_TOOL_CAPS.includes("desktop.attach"));
  assert.ok(DEFAULT_FULL_ROLE_TOOL_CAPS.includes("desktop.detach"));
  assert.ok(DEFAULT_FULL_ROLE_TOOL_CAPS.includes("artifact.read"));
  assert.ok(DEFAULT_FULL_ROLE_TOOL_CAPS.includes("pi.patch"));
  assert.ok(DEFAULT_FULL_ROLE_TOOL_CAPS.includes("pi.terminal"));

  // Every template & empty member draft gets full 31 tools
  for (const tpl of TEAM_TEMPLATES) {
    assert.deepEqual(tpl.headToolCaps, DEFAULT_FULL_ROLE_TOOL_CAPS);
    for (const m of tpl.members) {
      assert.deepEqual(m.toolCaps, DEFAULT_FULL_ROLE_TOOL_CAPS);
    }
  }
  const customMember = createEmptyMemberDraft(CHANNEL_CATALOG, FALLBACK_MODEL, 0);
  assert.deepEqual(customMember.toolCaps, DEFAULT_FULL_ROLE_TOOL_CAPS);

  // parseTeamPlanBlock parses workspaceDir & passes through to TeamProvisionDraft
  const rawPlan = JSON.stringify({
    name: "全栈开发组",
    charter: "负责本地代码库的功能开发与测试",
    workspaceDir: "  /Users/boss/projects/acme-web  ",
    head: { title: "技术组长", responsibilities: ["拆解接口", "把关测试"] },
    members: [
      { title: "后端专员", responsibilities: "写接口与单测", effort: "deep" },
      { title: "前端专员", responsibilities: "写界面与交互", effort: "light" },
    ],
  });
  const parsed = parseTeamPlanBlock(rawPlan);
  assert.ok(parsed);
  assert.equal(parsed.workspaceDir, "/Users/boss/projects/acme-web");

  const draft = buildProvisionDraftFromTeamPlan(parsed, CHANNEL_CATALOG, FALLBACK_MODEL);
  assert.equal(draft.workspaceDir, "/Users/boss/projects/acme-web");
  assert.equal(draft.fromPlan, true);
  assert.deepEqual(draft.headToolCaps, DEFAULT_FULL_ROLE_TOOL_CAPS);
  assert.ok(draft.members.every(
    m => m.toolCaps.length === 31
      && m.toolCaps.includes("pi.patch")
      && m.toolCaps.includes("pi.terminal")
      && !m.toolCaps.includes("desktop.start"),
  ));

  const cardHtml = harness.renderPlanCard(parsed, CHANNEL_CATALOG, FALLBACK_MODEL);
  assert.match(cardHtml, /data-team-plan-workspace="true"/);
  assert.match(cardHtml, /\/Users\/boss\/projects\/acme-web/);
  assert.match(cardHtml, /只需确认每位成员的模型与思考强度/);
});

test("3. Simplified TeamProvisioningForm & RoleProfileFormFields keep advanced/tool sections collapsed by default with zero <select>", () => {
  const stdDraft = createDraftFromTemplate("engineering", CHANNEL_CATALOG, FALLBACK_MODEL);
  const stdHtml = harness.renderProvisionForm({
    draft: stdDraft,
    channels: CHANNEL_CATALOG,
    fullAccessEnabled: true,
  });
  assert.match(stdHtml, /data-team-templates="true"/);
  assert.match(stdHtml, /data-team-roster-row="head"/);
  assert.match(stdHtml, /data-member-model-picker="head"/);
  assert.match(stdHtml, /data-team-advanced-fold="true"/);
  assert.doesNotMatch(stdHtml, /<details[^>]*data-team-advanced-fold="true"[^>]*open/);
  assert.doesNotMatch(stdHtml, /team-member-model-grid|team-model-pill|<select\b|dangerouslySetInnerHTML/);

  // fromPlan draft hides preset template strip behind a quiet toggle
  const plan = parseTeamPlanBlock(JSON.stringify({
    name: "增长内容组",
    charter: "产出高质量专题文章",
    workspaceDir: "/Users/boss/docs/growth",
    head: { title: "主编", responsibilities: "定选题与终审" },
    members: [{ title: "调研员", responsibilities: "查证数据", effort: "balanced" }],
  }));
  assert.ok(plan);
  const planDraft = buildProvisionDraftFromTeamPlan(plan, CHANNEL_CATALOG, FALLBACK_MODEL);
  const planHtml = harness.renderProvisionForm({
    draft: planDraft,
    channels: CHANNEL_CATALOG,
    fullAccessEnabled: true,
  });
  assert.match(planHtml, /data-team-toggle-templates="true"/);
  assert.doesNotMatch(planHtml, /data-team-templates="true"/);
  assert.match(planHtml, /\/Users\/boss\/docs\/growth/);
  assert.doesNotMatch(planHtml, /<details[^>]*data-team-advanced-fold="true"[^>]*open/);

  // RoleProfileFormFields defaults capabilities fold to closed (no open attribute)
  const roleFieldsHtml = harness.renderRoleFields({
    channels: CHANNEL_CATALOG,
    modelRoute: FALLBACK_MODEL,
    toolCaps: DEFAULT_FULL_ROLE_TOOL_CAPS,
  });
  assert.match(roleFieldsHtml, /data-role-model-picker="true"/);
  assert.match(roleFieldsHtml, /<details class="role-caps-fold" data-role-caps-fold="true">/);
  assert.doesNotMatch(roleFieldsHtml, /<details[^>]*data-role-caps-fold="true"[^>]*open/);
  assert.match(roleFieldsHtml, /已配齐 31 项/);
  assert.doesNotMatch(roleFieldsHtml, /<select\b|dangerouslySetInnerHTML/);

  // Hire dialog renders cleanly without <select>
  const snap = emptyHostSnapshot();
  const deptId = "dept-hire-1" as DepartmentId;
  const headId = "role-h-1" as RoleId;
  const headRole: RoleView = {
    companyId: snap.company.id as CompanyId,
    id: headId,
    kind: "head",
    departmentId: deptId,
    profileHead: "ver-h1" as VersionId,
    rev: 1,
    status: "active",
    profile: { ...snap.executive.profile, id: "ver-h1" as VersionId, roleId: headId, kind: "head", title: "研发组长" },
  };
  const dept: DepartmentView = {
    companyId: snap.company.id as CompanyId,
    id: deptId,
    name: "研发工程组",
    charter: "负责核心研发",
    headRoleId: headId,
    kind: "standing",
    missionId: null,
    lifecycle: "active",
    rev: 1,
    head: headRole,
    specialists: [],
    activeTasks: 0,
    liveRuns: 0,
    waiting: 0,
  };
  const proj = projectHostSnapshot({
    initialized: true,
    snapshot: { ...snap, departments: [dept] },
    runtimeView: null, cliStatus: null, toolPolicy: null, toolCapabilities: null,
    hostDriverStatus: null, importedFiles: [], skills: [], skillCatalog: null,
    mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [], missionTrees: {}, completedTrees: {}, messageResults: {},
  });
  const hireHtml = harness.renderHireDialog({ data: proj, channels: CHANNEL_CATALOG, departmentId: deptId });
  assert.match(hireHtml, /data-role-caps-fold="true"/);
  assert.match(hireHtml, /已配齐 31 项/);
  assert.doesNotMatch(hireHtml, /<details[^>]*data-role-caps-fold="true"[^>]*open/);
  assert.doesNotMatch(hireHtml, /<select\b|dangerouslySetInnerHTML/);
});

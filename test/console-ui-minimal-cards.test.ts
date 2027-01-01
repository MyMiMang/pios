import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ApprovalId, ArtifactId, CompanyId, DepartmentId, DepartmentView, Diagnosis, Id, IncidentId,
  MessageId, Mission, MissionId, ModelPick, ModelReceipt, RoleId, RoleView, Run, RunId,
  Task, TaskId, VersionId,
} from "@pios/contracts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { buildRoleWorklog } from "../apps/console/src/api/role-worklog.ts";
import { buildMissionSupervisionSummary } from "../apps/console/src/api/supervision-format.ts";
import type { ApprovalDisplay, ConsoleProjection, StreamDraft, UnresolvedEffectItem } from "../apps/console/src/api/types.ts";

interface MinimalCardsHarness {
  readonly renderProgressCard: (props: Record<string, unknown>) => string;
  readonly renderWelcomeEmpty: () => string;
  readonly renderInlineConfirm: (approval: ApprovalDisplay) => string;
  readonly renderErrorBubble: (props: Record<string, unknown>) => string;
  readonly renderUnresolvedEffect: (item: UnresolvedEffectItem) => string;
  readonly renderReceiptBar: (receipt: ModelReceipt, time: string) => string;
  readonly renderDragOverlay: () => string;
  readonly renderStreamingCard: (draft: StreamDraft) => string;
  readonly renderSupplementNotice: (text: string, timeLabel: string) => string;
  readonly renderWorklogPanel: (props: Record<string, unknown>) => string;
  readonly renderGrowthView: (
    isDemo: boolean,
    data: ConsoleProjection,
    diagnoses: readonly Diagnosis[],
    initialTab?: "global" | "departments" | "shared" | "review",
  ) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-ui-minimal-cards-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import {
  ChatDragOverlay, ChatErrorBubble, ChatSupplementNotice, ChatWelcomeEmpty,
  InlineConfirmCard, ModelReceiptBar, StreamingReplyCard, UnresolvedEffectCard,
} from "/src/components/ChatCards.tsx";
import { ChatMissionProgressCard } from "/src/components/ChatMissionProgressCard.tsx";
import { GrowthView } from "/src/components/GrowthView.tsx";
import { RoleWorklogPanel } from "/src/components/RoleWorklogPanel.tsx";

const noop = () => {};
const noopAsync = async () => {};
const noopBool = async () => false;

const dummyPhase3 = {
  reflectBusy: false,
  evolutionEffects: [],
  refreshEvolutionEffects: noopAsync,
  runEvolutionReflect: noopAsync,
};

const dummyHostLearning = {
  ruleBusyId: null,
  proposalBusyId: null,
  saveRule: noopBool,
  toggleHostRule: noopAsync,
  revokeHostMemory: noopBool,
  submitProposal: noopBool,
  verifyProposal: noopAsync,
  startProposalTrial: noopBool,
  adoptProposal: noopAsync,
  revertProposal: noopAsync,
  dismissProposal: noopAsync,
};

export const renderProgressCard = (props) =>
  renderToStaticMarkup(createElement(ChatMissionProgressCard, {
    isDemo: false,
    channels: CHANNEL_CATALOG,
    fallbackModelLabel: "Gemini 3 Flash",
    fallbackTime: "02:35",
    hasUnresolved: false,
    onPeekSpecialist: noop,
    onGoFiles: noop,
    onPauseMission: noop,
    onResumeMission: noop,
    onCancelMission: noop,
    onSetReplyMission: noop,
    ...props,
  }));

export const renderWelcomeEmpty = () =>
  renderToStaticMarkup(createElement(ChatWelcomeEmpty, { onQuickSend: noop }));

export const renderInlineConfirm = (approval) =>
  renderToStaticMarkup(createElement(InlineConfirmCard, { approval, onRespond: noop }));

export const renderErrorBubble = (props) =>
  renderToStaticMarkup(createElement(ChatErrorBubble, props));

export const renderUnresolvedEffect = (item) =>
  renderToStaticMarkup(createElement(UnresolvedEffectCard, { item, onConfirm: noop }));

export const renderReceiptBar = (receipt, time) =>
  renderToStaticMarkup(createElement(ModelReceiptBar, { receipt, time }));

export const renderDragOverlay = () =>
  renderToStaticMarkup(createElement(ChatDragOverlay));

export const renderStreamingCard = (draft) =>
  renderToStaticMarkup(createElement(StreamingReplyCard, { draft }));

export const renderSupplementNotice = (text, timeLabel) =>
  renderToStaticMarkup(createElement(ChatSupplementNotice, {
    text, timeLabel, fullTimeTitle: timeLabel, messageId: "m-sup-1", missionId: "ms-1",
  }));

export const renderWorklogPanel = (props) =>
  renderToStaticMarkup(createElement(RoleWorklogPanel, {
    onSelectRole: noop,
    onGoFiles: noop,
    ...props,
  }));

export const renderGrowthView = (isDemo, data, diagnoses, initialTab) =>
  renderToStaticMarkup(createElement(GrowthView, {
    isDemo,
    data,
    hostLearning: dummyHostLearning,
    phase3: dummyPhase3,
    diagnoses,
    diagnosisBusyId: null,
    initialTab,
    onReviewDiagnosis: noopBool,
    onRefreshDiagnoses: async () => diagnoses,
    onSetLearningStatus: noop,
    onTestLearning: noop,
    onAddRule: noop,
    onToggleRule: noop,
    onDeleteRule: noop,
  }));
`;

let vite: ViteDevServer;
let api: MinimalCardsHarness;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "console-ui-minimal-cards-virtual",
      resolveId(id) { return id === virtualId ? id : undefined; },
      load(id) { return id === virtualId ? harnessSource : undefined; },
    }],
  });
  api = (await vite.ssrLoadModule(virtualId)) as MinimalCardsHarness;
});

after(async () => {
  await vite?.close();
});

const PICK: ModelPick = { provider: "api", model: "gemini-3-flash", thinking: "medium", fast: false };
const CO = "co-1" as CompanyId;
const DEPT_ID = "dept-ui" as DepartmentId;
const HEAD_ID = "role-head" as RoleId;
const SP_ID = "role-fe" as RoleId;
const M1 = "mission-1" as MissionId;

function makeRole(id: RoleId, kind: "head" | "specialist", title: string): RoleView {
  const ver = (`ver-${id}`) as VersionId;
  return {
    id, companyId: CO, departmentId: DEPT_ID, kind, status: "active", rev: 1,
    profileHead: ver,
    profile: {
      id: ver, roleId: id, kind, parentId: null, version: 1, authoredBy: "owner" as Id<"owner">,
      createdAt: 1000, title, persona: "克制清晰", responsibilities: ["交付前端模块"],
      modelRoute: PICK, toolCaps: ["pi.read"], skillRefs: [], workspaceTemplate: kind, hireReason: title,
    },
  };
}

function makeReceipt(): ModelReceipt {
  const fast = { requested: false, dispatched: false, observed: "standard" as const };
  const usage = { inputTokens: 1200, outputTokens: 320, cachedInputTokens: 800, cacheWriteTokens: 0 };
  return {
    route: {
      selected: PICK, sent: PICK, transport: "http", providerReportedModel: "gemini-3-flash",
      fast, accountId: "antigravity-pro-2", failoverFrom: ["antigravity-pro-1"],
      accountScope: "acct-2" as Id<"profile">, accountGeneration: 1, endpointRef: "ep-1" as Id<"endpoint">,
    },
    observations: [{ reportedModel: "gemini-3-flash", fast, usage }],
    usage,
    calls: 2,
  };
}

test("1. ChatMissionProgressCard filters boilerplate updates while preserving real progress, incidents, and hooks", () => {
  const head = makeRole(HEAD_ID, "head", "架构总管");
  const sp = makeRole(SP_ID, "specialist", "前端专员");
  const dept: DepartmentView = {
    id: DEPT_ID, companyId: CO, name: "研发组", charter: "交付", headRoleId: HEAD_ID,
    kind: "standing", missionId: null, lifecycle: "active", rev: 1,
    head, specialists: [sp], activeTasks: 1, liveRuns: 1, waiting: 0,
  };
  const mission: Mission = {
    id: M1, depth: 0, companyId: CO, executiveRoleId: "role-exec" as RoleId,
    sourceMessageId: "msg-1" as MessageId, title: "重构工作台界面", goal: "落地极简设计语言",
    acceptance: [], hardConstraints: [], rev: 1, epoch: 1, controlState: "active", resultArtifactId: null,
  };
  const task: Task = {
    id: "t-1" as TaskId, missionId: M1, departmentId: DEPT_ID, depth: 2,
    parentTaskId: "t-head" as TaskId, ownerRoleId: SP_ID, effectiveOwnerRoleId: SP_ID,
    assignedByRunId: "run-0" as RunId,
    spec: { title: "收敛进度卡样式", instructions: "去掉多层套框", hardConstraints: [] },
    criteriaIds: [], rev: 1, resultArtifactId: null, reviewNote: null, state: "running",
  };
  const run: Run = {
    id: "run-1" as RunId, target: { kind: "task", taskId: task.id }, targetRev: 1,
    missionId: M1, missionEpoch: 1, roleId: SP_ID, roleVersionId: sp.profileHead,
    attempt: 1, execSessionId: "s-1" as Id<"session">, workspace: "w-1" as Id<"workspace">,
    modelSnapshot: PICK, state: "running", checkpoint: null, pendingUnknownEffects: [],
    reconciliation: null, failureKey: null, consecutiveFailures: 0, createdAt: 1000,
  };
  const tree = {
    root: mission, tasks: [task], dependencies: [], runs: [run], outputs: [], approvals: [],
    artifacts: [], cursor: 1,
    incidents: [{
      id: "inc-1" as IncidentId, missionId: M1, taskId: task.id, runId: run.id,
      ownerRoleId: SP_ID, supervisorRoleId: HEAD_ID, kind: "timeout" as const,
      severity: "warning" as const, failureKey: "request_timeout", detail: { reason: "构建超时" },
      state: "open" as const, resolutionNote: null, escalatedTo: null, createdAt: 1100, updatedAt: 1200, resolvedAt: null,
    }],
    heartbeats: [], unresolvedEffects: [], reviews: [],
  };
  const supervision = buildMissionSupervisionSummary(tree, { [HEAD_ID]: head.profile.title, [SP_ID]: sp.profile.title });

  const boilerplateHtml = api.renderProgressCard({
    mission, dept, supervision,
    note: { missionId: M1, latestUpdate: "当前有 1 个执行步骤正在推进中。", updatedAt: "02:30", gmSnapshotLabel: "派司" },
  });
  assert.match(boilerplateHtml, /data-proj-id="mission-1"/);
  assert.match(boilerplateHtml, /data-mission-incident-count="1"/);
  assert.match(boilerplateHtml, /未结项 · 0\/1/);
  assert.match(boilerplateHtml, /class="pc-lead-name"/);
  assert.match(boilerplateHtml, /class="pc-team-sep"/);
  assert.match(boilerplateHtml, /pc-supplement-btn/);
  assert.doesNotMatch(boilerplateHtml, /class="pc-update"/, "样板播报句不应渲染 pc-update");
  assert.doesNotMatch(boilerplateHtml, /\sstyle="/);

  const realUpdateHtml = api.renderProgressCard({
    mission: { ...mission, controlState: "completed", resultArtifactId: "art-1" as ArtifactId },
    dept, supervision,
    note: { missionId: M1, latestUpdate: "已通过 CSS 零重排门禁，待主助理换装。", updatedAt: "02:35", gmSnapshotLabel: "派司" },
  });
  assert.match(realUpdateHtml, /class="pc-update"/);
  assert.match(realUpdateHtml, /已通过 CSS 零重排门禁/);
  assert.match(realUpdateHtml, /data-mission-go-files="mission-1"/);
});

test("2. ChatCards components keep diagnostics, retry, offline copy, failover receipts, and drag overlay without inline styles", () => {
  const welcomeHtml = api.renderWelcomeEmpty();
  assert.match(welcomeHtml, /class="welcome-actions"/);
  assert.match(welcomeHtml, /随时对话，或直接交付项目/);
  assert.doesNotMatch(welcomeHtml, /\sstyle="/);

  const confirmHtml = api.renderInlineConfirm({
    id: "ap-1" as ApprovalId, kind: "question", missionId: M1, missionEpoch: 1, targetRev: 1,
    actionDigest: "sha256:ap1", who: "架构总管", what: "确认是否保留历史样式变量？",
    state: "pending", yesText: "发送回答", noText: "暂不回答", note: "",
  });
  assert.match(confirmHtml, /data-confirm-id="ap-1"/);
  assert.match(confirmHtml, /class="ci-form"/);
  assert.match(confirmHtml, /待回复/);
  assert.doesNotMatch(confirmHtml, /\sstyle="/);

  const doneConfirmHtml = api.renderInlineConfirm({
    id: "ap-2" as ApprovalId, kind: "outbound", missionId: M1, missionEpoch: 1, targetRev: 1,
    actionDigest: "sha256:ap2", who: "架构总管", what: "确认发送邮件",
    state: "approved", yesText: "同意", noText: "拒绝", note: "已同意执行",
  });
  assert.match(doneConfirmHtml, /class="ci-done-note"/);

  const errHtml = api.renderErrorBubble({
    text: "请求超时，请稍后重试。", failureKey: "request_timeout",
    gmModelLabel: "Gemini 3 Flash", time: "02:35", onRetry: () => {},
  });
  assert.match(errHtml, /class="err-diag-actions"/);
  assert.match(errHtml, /data-retry-error="true"/);
  assert.match(errHtml, /data-copy-diagnostic="true"/);
  assert.match(errHtml, /fold-panel-enter/);

  const effHtml = api.renderUnresolvedEffect({
    missionId: M1, missionTitle: "外发通知", missionEpoch: 1, runId: "run-eff" as RunId,
    effects: ["向合作方发送了 1 封确认邮件"],
  });
  assert.match(effHtml, /data-effect-run="run-eff"/);
  assert.match(effHtml, /class="effect-form-row"/);
  assert.match(effHtml, /effect-note-input/);

  const receiptHtml = api.renderReceiptBar(makeReceipt(), "02:35");
  assert.match(receiptHtml, /data-receipt-sent="gemini-3-flash"/);
  assert.match(receiptHtml, /data-receipt-account="antigravity-pro-2"/);
  assert.match(receiptHtml, /data-receipt-failover="antigravity-pro-2"/);
  assert.match(receiptHtml, /data-receipt-failover-trace="true"/);
  assert.match(receiptHtml, /fold-panel-enter/);

  const dragHtml = api.renderDragOverlay();
  assert.match(dragHtml, /class="chat-drag-overlay"/);
  assert.match(dragHtml, /class="chat-drag-label"/);

  const streamHtml = api.renderStreamingCard({
    key: "s-brain", runId: "run-brain" as RunId, attempt: 1, messageId: null, missionId: null,
    roleId: "role-brain" as RoleId, chatLane: "brain", text: "正在收敛方案",
  });
  assert.match(streamHtml, /data-chat-lane="brain"/);
  assert.doesNotMatch(streamHtml, /data-lane-badge="brain"/);

  const supHtml = api.renderSupplementNotice("已静默补充给总控大脑", "02:35");
  assert.match(supHtml, /data-supplement-receipt="m-sup-1"/);

  const chatCardsSrc = readFileSync(join(consoleRoot, "src/components/ChatCards.tsx"), "utf8");
  assert.match(chatCardsSrc, /copyPlainText/);
  assert.doesNotMatch(chatCardsSrc, /copyTextWithFallback/);
});

test("3. RoleWorklogPanel flattens child rows and status labels while preserving full context & history", () => {
  const demo = createDefaultDemoProjection();
  const launchDept = demo.snapshot.departments.find(d => d.id === "dept-launch");
  assert.ok(launchDept, "demo should provide dept-launch");
  const worklog = buildRoleWorklog({
    role: launchDept.head, department: launchDept, snapshot: demo.snapshot,
    missionTrees: demo.missionTrees, completedMissionTrees: {}, streams: [], toolTraces: [],
  });
  assert.equal(worklog.hasContent, true);
  const html = api.renderWorklogPanel({ worklog, displayName: launchDept.head.profile.title });

  assert.match(html, /data-role-worklog=/);
  assert.match(html, /class="rw-alert-body"/);
  assert.match(html, /class="rw-child-row /);
  assert.match(html, /class="rw-child-sep"/);
  assert.match(html, /class="rw-inline-status /);
  assert.doesNotMatch(html, /rw-child-chip|rw-mini-tag|rw-rev-tag/);
  assert.doesNotMatch(html, /\sstyle="/);
});

test("4. GrowthView renders unified Memory & Growth hub without manual-style copy, propose form, or inline styles", () => {
  const demo = createDefaultDemoProjection();
  const demoGlobalHtml = api.renderGrowthView(true, demo, [], "global");
  assert.match(demoGlobalHtml, /data-memory-hub="true"/);
  assert.match(demoGlobalHtml, /data-memory-hub-tab="global"/);
  assert.match(demoGlobalHtml, /data-memory-hub-tab="departments"/);
  assert.match(demoGlobalHtml, /data-memory-hub-tab="shared"/);
  assert.match(demoGlobalHtml, /data-memory-hub-tab="review"/);
  assert.match(demoGlobalHtml, /class="growth-rule-list"/);
  assert.match(demoGlobalHtml, /id="btn-evolution-reflect"/);
  assert.match(demoGlobalHtml, /data-memory-add-toggle="true"/);
  assert.doesNotMatch(demoGlobalHtml, /data-propose-section|真的吃过亏才提改进|你定下的话马上生效|想确认它是不是真起作用|最近完成的「供应商资质核查」很顺利/);
  assert.doesNotMatch(demoGlobalHtml, /\sstyle="/);

  const demoReviewHtml = api.renderGrowthView(true, demo, [], "review");
  assert.match(demoReviewHtml, /class="learn-card-head"/);
  assert.match(demoReviewHtml, /id="btn-test-learn"/);
  assert.doesNotMatch(demoReviewHtml, /\sstyle="/);

  const emptyDemo: ConsoleProjection = { ...demo, learnings: [], rules: [] };
  assert.match(api.renderGrowthView(true, emptyDemo, [], "global"), /data-rules-empty="true"/);
  assert.match(api.renderGrowthView(true, emptyDemo, [], "review"), /data-learnings-empty="true"/);

  const diagnoses: readonly Diagnosis[] = [{
    id: "d-design-1", createdAt: 3000, runId: "r-1" as RunId, roleId: demo.snapshot.executive.id,
    category: "design", signal: "friction", summary: "大文件预览骨架屏可提前展示",
    proposal: { title: "提前渲染骨架屏", suggestion: "读取超过 1MB 时立即展示柔和骨架状态", status: "pending" },
  }];
  const hostDiagHtml = api.renderGrowthView(false, demo, diagnoses, "review");
  assert.match(hostDiagHtml, /data-memory-review-section="true"/);
  assert.match(hostDiagHtml, /data-diagnosis-pending-count="1"/);
  assert.match(hostDiagHtml, /data-diagnosis-review="d-design-1"/);
  assert.doesNotMatch(hostDiagHtml, /data-propose-section|绝不把一次小卡顿强行定成死规矩/);
});

test("5. Source hygiene & CSS coverage: zero inline styles, all classes defined, single-layer flattening verified", () => {
  const componentFiles = [
    "src/components/ChatCards.tsx",
    "src/components/ChatMissionProgressCard.tsx",
    "src/components/RoleWorklogPanel.tsx",
    "src/components/GrowthView.tsx",
  ];
  const cssDir = join(consoleRoot, "src/styles");
  const allCss = readdirSync(cssDir)
    .filter(f => f.endsWith(".css"))
    .map(f => readFileSync(join(cssDir, f), "utf8"))
    .join("\n");

  for (const rel of componentFiles) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    const lines = src.split("\n").length;
    assert.ok(lines <= 600, `${rel} must be <= 600 lines (got ${lines})`);
    assert.doesNotMatch(src, /style=\{\{/, `${rel} must not use inline styles`);
    assert.doesNotMatch(src, /<select\b|dangerouslySetInnerHTML/, `${rel} must follow security & native-select guard`);

    for (const m of src.matchAll(/className=(?:"([^"]+)"|\{`([^`]+)`\})/g)) {
      const raw = (m[1] ?? m[2] ?? "").replace(/\$\{[^}]+\}/g, " ");
      for (const cls of raw.split(/\s+/).filter(Boolean)) {
        if (cls.startsWith("tone-") || cls.startsWith("phase-")) continue;
        const escaped = cls.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
        assert.match(allCss, new RegExp(`\\.${escaped}(?![a-zA-Z0-9_-])`), `${rel} references undefined CSS class .${cls}`);
      }
    }
  }

  // Verify nested box flattening in key stylesheets (no L2 bordered card inside L1 surface)
  const worklogCss = readFileSync(join(cssDir, "role-worklog.css"), "utf8");
  assert.match(worklogCss, /\.rw-inline-status\.is-ok/);
  assert.match(worklogCss, /\.rw-card\s+\.tool-trace-wrap/);
  assert.doesNotMatch(worklogCss, /\.rw-instructions\s*\{[^}]*background:/);
  assert.doesNotMatch(worklogCss, /\.rw-record-row\s*\{[^}]*border:\s*1px/);

  const viewsCss = readFileSync(join(cssDir, "views.css"), "utf8");
  assert.match(viewsCss, /\.pc-lead-name/);
  assert.match(viewsCss, /\.ci-form/);
  assert.doesNotMatch(viewsCss, /\.learn-box\s*\{[^}]*background:/);

  const integrationCss = readFileSync(join(cssDir, "integration.css"), "utf8");
  assert.match(integrationCss, /\.effect-form-row/);
  assert.match(integrationCss, /\.err-diag-actions/);
  assert.match(integrationCss, /\.chat-drag-overlay/);

  const learningCss = readFileSync(join(cssDir, "learning.css"), "utf8");
  assert.match(learningCss, /\.growth-rule-list/);
  assert.doesNotMatch(learningCss, /\.replay-box\s*\{[^}]*border-radius:/);
  assert.doesNotMatch(learningCss, /\.trial-config-box\s*\{[^}]*border-radius:/);
});

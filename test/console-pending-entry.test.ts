import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ApprovalId, ChatApprovalCard, IncidentId, MissionId, MissionTree, RoleId, RunId, TaskId,
} from "@pios/contracts";
import {
  collectOwnerPendingSummary,
  formatChatApprovalParamsForOwner,
  formatPendingChatActionLabel,
  formatPendingParamLabel,
  OWNER_PENDING_ACTION_HINTS,
  OWNER_PENDING_EMPTY_DESC,
  OWNER_PENDING_EMPTY_TITLE,
} from "../apps/console/src/api/pending-inbox-format.ts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import {
  aggregateRoleSupervision,
  buildRoleNameMap,
  type FormattedIncident,
} from "../apps/console/src/api/supervision-format.ts";
import type { ApprovalDisplay, SpecialistScene, UnresolvedEffectItem } from "../apps/console/src/api/types.ts";

interface PendingHarnessApi {
  readonly renderSidebar: (opts: { readonly pendingActive?: boolean; readonly pendingCount: number }) => string;
  readonly renderPendingInspector: (opts: {
    readonly focusSeq?: number;
    readonly withAllFive?: boolean;
  }) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-pending-entry-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { OrcaInspector } from "/src/components/OrcaInspector.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";

const noopAsync = async () => false;
const baseProj = createDefaultDemoProjection();
const basePiSession = {
  segments: [{ id: "seg-1", title: "春季发布筹备", active: true, messageCount: 2, updatedAt: Date.now(), lastPreview: "好的" }],
  segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [], approvalBusyId: null,
  refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync,
  renameSegment: noopAsync, removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync,
  abortActiveRun: noopAsync, refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};
const desktopStub = {
  status: null,
  uncertain: false,
  pending: false,
  screen: null,
  run: noopAsync,
};

export const renderSidebar = ({ pendingActive, pendingCount }) =>
  renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true, data: { ...baseProj, runtimeView: null }, cliStatus: null, channels: CHANNEL_CATALOG,
    piSession: basePiSession, workProgress: [], dismissedWorkKeys: new Set(), activeTabId: "chat:main",
    pendingActive, resolvedTheme: "dark", pendingCount, routinesCount: 0, pendingLearnCount: 0,
    onSelectMain: () => {}, onSelectBrain: () => {}, onSelectRole: () => {}, onOpenPending: () => {},
    onOpenAutomation: () => {}, onOpenGrowth: () => {}, onOpenFiles: () => {}, onOpenCreateDept: () => {},
    onCancelAsyncTask: async () => {}, onToggleTheme: () => {}, onOpenSettings: () => {}, onRefreshQuota: () => {},
  }));

export const renderPendingInspector = ({ focusSeq = 0, withAllFive = false }) => {
  const firstDept = baseProj.snapshot.departments[0];
  const specRole = firstDept?.specialists[0] ?? firstDept?.head ?? baseProj.snapshot.executive;
  const execRole = baseProj.snapshot.executive;

  let proj = {
    ...baseProj,
    approvals: [],
    unresolvedEffects: [],
    missionTrees: {},
    completedMissionTrees: {},
    scenes: Object.fromEntries(
      Object.entries(baseProj.scenes).map(([k, s]) => [k, { ...s, awaitingTakeover: false }]),
    ),
  };
  let chatApprovals = [];

  if (withAllFive) {
    const missionId = baseProj.snapshot.missions[0]?.id ?? "mission-demo-1";
    const taskId = "task-esc-1";
    const runId = "run-esc-1";
    proj = {
      ...proj,
      missionTrees: {
        [missionId]: {
          root: baseProj.snapshot.missions[0] ?? {
            id: missionId, title: "竞品定价调研", goal: "调研定价", ownerRoleId: specRole.id,
            departmentId: firstDept?.id ?? "dept-1", controlState: "active", epoch: 1,
            createdAt: 1700000000000, updatedAt: 1700000000000,
          },
          tasks: [{
            id: taskId, missionId, depth: 1, ownerRoleId: specRole.id, state: "failed",
            spec: { title: "整理季度定价表", goal: "整理季度定价表" },
          }],
          dependencies: [],
          runs: [],
          outputs: [],
          artifacts: [],
          cursor: 1,
          heartbeats: [],
          incidents: [{
            id: "inc-owner-1", missionId, taskId, runId, ownerRoleId: specRole.id,
            supervisorRoleId: firstDept?.head.id ?? null, kind: "run_failed", severity: "error",
            failureKey: "quota_exhausted", detail: { message: "当前模型额度已用尽" }, state: "escalated",
            resolutionNote: "已升级由老板决定", escalatedTo: "owner",
            createdAt: 1700000000000, updatedAt: 1700000000000, resolvedAt: null,
          }],
          approvals: [],
        },
      },
      scenes: {
        ...proj.scenes,
        [specRole.id]: {
          ...(proj.scenes[specRole.id] ?? {
            roleId: specRole.id,
            status: "paused",
            statusLabel: "等待接管",
            task: "登录供应商后台导出账单",
            hasBrowser: true,
            takeover: "idle",
            steps: [],
          }),
          roleId: specRole.id,
          task: "登录供应商后台导出账单",
          browserUrl: "https://portal.example.com/login",
          awaitingTakeover: true,
        },
        [execRole.id]: {
          roleId: execRole.id,
          status: "paused",
          statusLabel: "等待接管",
          task: "确认企业邮箱验证码",
          hasBrowser: true,
          browserUrl: "https://mail.example.com/verify",
          takeover: "idle",
          steps: [],
          awaitingTakeover: true,
        },
      },
      approvals: [
        {
          id: "appr-q-1", kind: "question", missionId, missionEpoch: 1, targetRev: 1, actionDigest: "digest-q",
          who: "研发组长", what: "发布说明里是否需要附带价格调整表？", yesText: "发送回复", noText: "先跳过",
          state: "pending", note: "",
        },
        {
          id: "appr-a-1", kind: "tool", missionId, missionEpoch: 1, targetRev: 1, actionDigest: "digest-a",
          who: "法务专员", what: "把最终合同草案保存到共享目录", yesText: "同意继续", noText: "拒绝",
          state: "pending", note: "",
        },
      ],
      unresolvedEffects: [{
        missionId, missionTitle: "向客户发送报价邮件", missionEpoch: 1, runId: "run-eff-1",
        effects: ["发送邮件给 partner@example.com"],
      }],
    };
    chatApprovals = [{
      id: "chat-appr-1", runId: "run-chat-1", state: "pending", tool: "pi.mail.send",
      summary: "向合作方发送会议确认邮件",
      parameters: { to: "partner@example.com", subject: "周五沟通时间确认", rawInternalKey: "opaque-value-1" },
      createdAt: Date.now(), expiresAt: Date.now() + 60_000,
    }];
  }

  return renderToStaticMarkup(createElement(OrcaInspector, {
    open: true, activeTab: "pending", focusSeq, onChangeTab: () => {}, onCloseInspector: () => {},
    isDemo: true, fullAccessEnabled: false, data: proj, channels: CHANNEL_CATALOG, desktop: desktopStub,
    proxies: [], piSession: { ...basePiSession, chatApprovals },
    workbenchTab: { id: "chat:main", kind: "main", title: "派司" }, selectedRoleId: null,
    brainModel: baseProj.snapshot.executive.profile.modelRoute, workspaceDir: "/tmp/work",
    browserBusyRunId: null, browserReleaseNotice: null,
    onSelectRole: () => {}, onOpenArtifactSplit: () => {}, onOpenImportSplit: () => {}, onOpenAllFiles: () => {},
    onRespondApproval: () => {}, onConfirmEffects: () => {}, onPauseMission: () => {}, onResumeMission: () => {},
    onGoFiles: () => {}, onOpenDesktopSettings: () => {}, onSelectExecutiveModel: () => {},
    onSelectBrainModel: () => {}, onSelectRoleModel: () => {}, onOpenCreateDept: () => {},
    onOpenEditDept: () => {}, onOpenHire: () => {}, onOpenEditRole: () => {}, onOpenRetireRole: () => {},
    onOpenArchiveDept: () => {}, onHostTakeover: () => {}, onHostRelease: () => {},
  }));
};
`;

let vite: ViteDevServer | null = null;
let api: PendingHarnessApi;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    server: { middlewareMode: true, ws: false },
    appType: "custom",
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-pending-entry-harness",
      resolveId(id) {
        if (id === virtualId) return virtualId;
        return null;
      },
      load(id) {
        if (id === virtualId) return harnessSource;
        return null;
      },
    }],
  });
  api = await vite.ssrLoadModule(virtualId) as PendingHarnessApi;
});

after(async () => {
  if (vite) await vite.close();
});

test("collectOwnerPendingSummary preserves 5-category totalPending formula and resolves specialist/executive/fallback takeovers", () => {
  const proj = createDefaultDemoProjection();
  const snapshot = proj.snapshot;
  const firstDept = snapshot.departments[0];
  assert.ok(firstDept);
  const specialist = firstDept.specialists[0] ?? firstDept.head;
  const executive = snapshot.executive;

  const empty = collectOwnerPendingSummary({
    snapshot,
    approvals: [],
    chatApprovals: [],
    scenes: {},
    ownerEscalatedIncidents: [],
    unresolvedEffects: [],
  });
  assert.equal(empty.totalPending, 0);
  assert.equal(empty.awaitingTakeoverCount, 0);

  const approvals: ApprovalDisplay[] = [
    {
      id: "a-pending" as ApprovalId, kind: "question", missionId: "m1" as MissionId,
      missionEpoch: 1, targetRev: 1, actionDigest: "d1", who: "研发组长", what: "确认发布时间",
      yesText: "回复", noText: "取消", state: "pending", note: "",
    },
    {
      id: "a-approved" as ApprovalId, kind: "tool", missionId: "m1" as MissionId,
      missionEpoch: 1, targetRev: 1, actionDigest: "d2", who: "研发组长", what: "旧卡片",
      yesText: "同意", noText: "拒绝", state: "approved", note: "已同意",
    },
  ];
  const chatApprovals: ChatApprovalCard[] = [
    {
      id: "ca-1", runId: "r-ca-1" as RunId, state: "pending", tool: "pi.bash", summary: "运行构建脚本",
      parameters: { command: "npm run build" }, createdAt: 1, expiresAt: 60_001,
    },
    {
      id: "ca-2", runId: "r-ca-2" as RunId, state: "denied", tool: "pi.write", summary: "已拒绝写入",
      parameters: { path: "a.txt" }, createdAt: 2, expiresAt: 60_002,
    },
  ];
  const scenes: Record<string, SpecialistScene> = {
    [specialist.id]: {
      roleId: specialist.id, status: "paused", statusLabel: "等待接管", task: "登录后台",
      hasBrowser: true, browserUrl: "https://a.example.com", takeover: "idle", steps: [], awaitingTakeover: true,
    },
    [executive.id]: {
      roleId: executive.id, status: "paused", statusLabel: "等待接管", task: "验证码登录",
      hasBrowser: true, takeover: "idle", steps: [], awaitingTakeover: true,
    },
    ["role-detached" as RoleId]: {
      roleId: "role-detached" as RoleId, status: "paused", statusLabel: "等待接管", task: "下载附件",
      hasBrowser: true, takeover: "idle", steps: [], awaitingTakeover: true,
      liveWorker: {
        runId: "run-w" as RunId, missionId: "m1" as MissionId, missionEpoch: 1, taskId: "t1" as TaskId,
        roleId: "role-detached" as RoleId, roleTitle: "外联助理", model: executive.profile.modelRoute,
        state: "running", step: "等待登录", lastTool: null, browser: null, awaitingTakeover: true, screenshotIndex: null,
      },
    },
    ["role-idle" as RoleId]: {
      roleId: "role-idle" as RoleId, status: "done", statusLabel: "空闲", task: "",
      hasBrowser: false, takeover: "idle", steps: [], awaitingTakeover: false,
    },
  };
  const ownerEscalatedIncidents: FormattedIncident[] = [
    {
      id: "inc-1" as IncidentId, missionId: "m1" as MissionId, taskId: "t1" as TaskId,
      taskTitle: "汇总报表", runId: "r1" as RunId, ownerRoleId: specialist.id,
      ownerRoleName: specialist.profile.title, supervisorRoleId: firstDept.head.id,
      handlerLabel: firstDept.head.profile.title, kind: "run_failed", kindLabel: "执行中断",
      severity: "error", state: "escalated", stateLabel: "已升级",
      escalatedTo: "owner", escalationLabel: "老板", level: "owner",
      isActive: true, autoClosed: false,
      summaryText: "模型连接失败", resolutionNote: null,
      createdAt: 1700000000000, updatedAt: 1700000000000, resolvedAt: null,
    },
  ];
  const unresolvedEffects: UnresolvedEffectItem[] = [
    {
      missionId: "m1" as MissionId, missionTitle: "发送邮件", missionEpoch: 1,
      runId: "r2" as RunId, effects: ["外发邮件"],
    },
  ];

  // Single category checks
  assert.equal(collectOwnerPendingSummary({ snapshot, approvals, chatApprovals: [], scenes: {}, ownerEscalatedIncidents: [], unresolvedEffects: [] }).totalPending, 1);
  assert.equal(collectOwnerPendingSummary({ snapshot, approvals: [], chatApprovals, scenes: {}, ownerEscalatedIncidents: [], unresolvedEffects: [] }).totalPending, 1);
  assert.equal(collectOwnerPendingSummary({ snapshot, approvals: [], chatApprovals: [], scenes, ownerEscalatedIncidents: [], unresolvedEffects: [] }).totalPending, 3);
  assert.equal(collectOwnerPendingSummary({ snapshot, approvals: [], chatApprovals: [], scenes: {}, ownerEscalatedIncidents, unresolvedEffects: [] }).totalPending, 1);
  assert.equal(collectOwnerPendingSummary({ snapshot, approvals: [], chatApprovals: [], scenes: {}, ownerEscalatedIncidents: [], unresolvedEffects }).totalPending, 1);

  // Full 5-category check: 1 + 1 + 3 + 1 + 1 = 7
  const full = collectOwnerPendingSummary({
    snapshot, approvals, chatApprovals, scenes, ownerEscalatedIncidents, unresolvedEffects,
  });
  assert.equal(full.pendingApprovals.length, 1);
  assert.equal(full.pendingChatApprovals.length, 1);
  assert.equal(full.awaitingTakeoverItems.length, 3);
  assert.equal(full.awaitingTakeoverCount, 3);
  assert.equal(full.ownerEscalatedIncidents.length, 1);
  assert.equal(full.unresolvedEffects.length, 1);
  assert.equal(full.totalPending, 7);

  const specItem = full.awaitingTakeoverItems.find(i => i.roleId === specialist.id);
  const execItem = full.awaitingTakeoverItems.find(i => i.roleId === executive.id);
  const detachedItem = full.awaitingTakeoverItems.find(i => i.roleId === ("role-detached" as RoleId));
  assert.ok(specItem?.displayName.includes(firstDept.name));
  assert.ok(specItem?.displayName.includes(specialist.profile.title));
  assert.equal(execItem?.roleName, executive.profile.title);
  assert.equal(detachedItem?.roleName, "外联助理");

  // Plain-Chinese key & action formatting
  assert.equal(formatPendingParamLabel("path"), "文件");
  assert.equal(formatPendingParamLabel("command"), "命令");
  assert.equal(formatPendingParamLabel("to"), "收件人");
  assert.equal(formatPendingParamLabel("subject"), "主题");
  assert.equal(formatPendingParamLabel("url"), "网址");
  assert.equal(formatPendingParamLabel("appName"), "应用");
  assert.equal(formatPendingParamLabel("expectedEpoch"), "详情");
  assert.equal(formatPendingChatActionLabel("pi.mail.send"), "对外发送工作邮件");

  const mapped = formatChatApprovalParamsForOwner({
    to: "boss@example.com",
    subject: "周报",
    expectedEpoch: "42",
    emptyKey: "   ",
  });
  assert.deepEqual(mapped.map(m => [m.label, m.value]), [
    ["收件人", "boss@example.com"],
    ["主题", "周报"],
    ["详情", "42"],
  ]);
});

test("pending=0 renders calm plain-Chinese empty state with pulse toggle and zero internal engineering widgets", () => {
  const html1 = api.renderPendingInspector({ focusSeq: 1, withAllFive: false });
  assert.match(html1, /data-owner-pending-panel="true"/);
  assert.match(html1, /data-pending-focus-seq="1"/);
  assert.match(html1, /owner-pending-panel is-pulse-a/);
  assert.match(html1, /data-owner-pending-empty="true"/);
  assert.ok(html1.includes(OWNER_PENDING_EMPTY_TITLE));
  assert.ok(html1.includes(OWNER_PENDING_EMPTY_DESC));
  assert.ok(html1.includes("返回现场"));
  assert.ok(html1.includes("收起"));

  // Repeated click toggles pulse class A -> B so GPU animation reliably replays
  const html2 = api.renderPendingInspector({ focusSeq: 2, withAllFive: false });
  assert.match(html2, /data-pending-focus-seq="2"/);
  assert.match(html2, /owner-pending-panel is-pulse-b/);

  // Top 4 inspector tabs remain present and unselected while in dedicated pending view
  for (const tabId of ["scene", "files", "desktop", "config"]) {
    assert.match(html1, new RegExp(`aria-selected="false"[^>]*data-inspector-tab="${tabId}"`));
  }

  // Zero internal engineering widgets or terms leaked
  for (const forbidden of [
    "data-org-cockpit",
    "data-global-missions",
    "data-role-supervision",
    "data-closed-cards-history",
    "组织架构",
    "运行轮次",
    "runId",
    "taskId",
    "epoch",
    "pendingApprovals",
    "<select",
  ]) {
    assert.ok(!html1.includes(forbidden), `empty pending view must not include ${forbidden}`);
  }
});

test("pending>0 renders all 5 boss-perspective pending groups with plain-Chinese guidance and zero internal jargon", () => {
  const html = api.renderPendingInspector({ focusSeq: 3, withAllFive: true });
  assert.match(html, /data-owner-pending-list="true"/);
  assert.ok(!html.includes('data-owner-pending-empty="true"'));
  // 1 escalation + 2 takeovers + 1 chat approval + 2 approvals + 1 unresolved effect = 7 items
  assert.match(html, /data-owner-pending-count="7"[^>]*>7 项</);

  // 1. Escalation
  assert.match(html, /data-pending-group="escalation"/);
  assert.ok(html.includes("异常升级等你拍板"));
  assert.ok(html.includes(OWNER_PENDING_ACTION_HINTS.escalation));
  assert.match(html, /data-owner-escalation-card="inc-owner-1"/);

  // 2. Takeover (both specialist and executive)
  assert.match(html, /data-pending-group="takeover"/);
  assert.ok(html.includes("网页需要你亲自登录或验证"));
  assert.ok(html.includes("前往接管网页"));
  assert.match(html, /data-pending-open-takeover=/);

  // 3. Chat approval with Chinese parameter labels (no raw English internal key)
  assert.match(html, /data-pending-group="chat-approval"/);
  assert.ok(html.includes("对话里的即时操作确认"));
  assert.ok(html.includes("派司请求你确认 · 对外发送工作邮件"));
  assert.ok(html.includes(OWNER_PENDING_ACTION_HINTS.chatApproval));
  assert.ok(html.includes("<dt>收件人</dt>"));
  assert.ok(html.includes("<dt>主题</dt>"));
  assert.ok(html.includes("<dt>详情</dt>"));
  assert.ok(!html.includes("rawInternalKey"));
  assert.match(html, /data-pending-chat-allow="chat-appr-1"/);
  assert.match(html, /data-pending-chat-deny="chat-appr-1"/);

  // 4. Task approvals (question + authorization)
  assert.match(html, /data-pending-group="approval"/);
  assert.ok(html.includes("任务授权与提问"));
  assert.ok(html.includes(OWNER_PENDING_ACTION_HINTS.approvalQuestion));
  assert.ok(html.includes(OWNER_PENDING_ACTION_HINTS.approvalAction));
  assert.match(html, /data-pending-approval-id="appr-q-1"/);
  assert.match(html, /data-pending-approval-id="appr-a-1"/);
  assert.match(html, /placeholder="输入简短回复…"/);

  // 5. Unresolved effects
  assert.match(html, /data-pending-group="effect"/);
  assert.ok(html.includes("外部操作结果待核实"));
  assert.ok(html.includes(OWNER_PENDING_ACTION_HINTS.unresolvedEffect));
  assert.ok(html.includes("确认已核实"));

  // Zero org / internal engineering panels or jargon
  for (const forbidden of [
    "data-org-cockpit",
    "data-global-missions",
    "data-role-supervision",
    "data-closed-cards-history",
    "组织架构",
    "运行轮次",
    "pendingApprovals",
    "expectedEpoch",
    "<select",
  ]) {
    assert.ok(!html.includes(forbidden), `pending list must not include ${forbidden}`);
  }
});

test("OrcaSidebar reflects pendingActive on data-side-entry=pending and hides zero badge", () => {
  const inactiveHtml = api.renderSidebar({ pendingActive: false, pendingCount: 0 });
  assert.match(
    inactiveHtml,
    /class="orca-side-row" aria-pressed="false" data-side-entry="pending"/,
  );

  const activeHtml = api.renderSidebar({ pendingActive: true, pendingCount: 4 });
  assert.match(
    activeHtml,
    /class="orca-side-row is-active" aria-pressed="true" data-side-entry="pending"/,
  );
  assert.ok(activeHtml.includes(">4<"));
});

test("useOrcaWorkbenchLayout, OrcaInspector, App and orca-pending.css satisfy click-feedback and design-system invariants", () => {
  const layoutSrc = readFileSync(join(consoleRoot, "src/state/useOrcaWorkbenchLayout.ts"), "utf8");
  assert.match(layoutSrc, /const \[inspectorFocusSeq, setInspectorFocusSeq\] = useState\(0\)/);
  assert.match(layoutSrc, /setInspectorFocusSeq\(seq => seq \+ 1\)/);
  assert.match(layoutSrc, /const openPendingInbox = useCallback\(\(\) => \{\s*openInspectorTab\("pending"\);/);
  assert.match(layoutSrc, /if \(isNarrowViewport\(\)\) setSidebarOpen\(false\)/);

  const inspectorSrc = readFileSync(join(consoleRoot, "src/components/OrcaInspector.tsx"), "utf8");
  assert.match(inspectorSrc, /if \(!open \|\| activeTab !== "pending" \|\| focusSeq <= 0\) return;/);
  assert.match(inspectorSrc, /inspBodyRef\.current\.scrollTop = 0/);
  assert.match(inspectorSrc, /pendingPanelRef\.current\?\.focus\(\{ preventScroll: true \}\)/);

  const appSrc = readFileSync(join(consoleRoot, "src/App.tsx"), "utf8");
  assert.match(appSrc, /onOpenPending=\{ws\.openPendingInbox\}/);
  assert.match(appSrc, /pendingActive=\{ws\.inspectorOpen && ws\.inspectorTab === "pending"\}/);
  assert.match(appSrc, /focusSeq=\{ws\.inspectorFocusSeq\}/);
  assert.match(appSrc, /onCloseInspector=\{\(\) => ws\.setInspectorOpen\(false\)\}/);
  assert.ok(!appSrc.includes("pending-inbox-format"), "App.tsx must not statically import pending-inbox-format into entry chunk");
  assert.match(appSrc, /const OrcaTopBar = lazy\(/);
  assert.match(appSrc, /const StartupGate = lazy\(/);

  const panelSrc = readFileSync(join(consoleRoot, "src/components/OwnerPendingPanel.tsx"), "utf8");
  assert.ok(panelSrc.includes("isImeEvent(e)"));
  assert.ok(!panelSrc.includes("dangerouslySetInnerHTML"));
  assert.ok(!panelSrc.includes("<select"));

  const styleEntry = readFileSync(join(consoleRoot, "src/style.css"), "utf8");
  assert.ok(styleEntry.includes('@import "./styles/orca-pending.css";'));

  const cssSrc = readFileSync(join(consoleRoot, "src/styles/orca-pending.css"), "utf8");
  assert.match(cssSrc, /@keyframes owner-pending-pulse-a/);
  assert.match(cssSrc, /@keyframes owner-pending-pulse-b/);
  assert.match(cssSrc, /@media \(prefers-reduced-motion: reduce\)/);
  // Zero hardcoded colors
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssSrc), "orca-pending.css must use CSS variables, not hex colors");
  assert.ok(!/\brgba?\(/i.test(cssSrc), "orca-pending.css must use CSS variables, not rgb/rgba literals");
  // Zero reflow properties inside @keyframes or transition
  for (const forbidden of ["transition: all", "max-height", "border-width"]) {
    assert.ok(!cssSrc.includes(forbidden), `orca-pending.css must not use ${forbidden}`);
  }
});

test("pending inbox reuses purified ownerEscalatedIncidents and plain-Chinese unknown_channel copy", () => {
  const proj = createDefaultDemoProjection();
  const snapshot = proj.snapshot;
  const firstDept = snapshot.departments[0];
  const rootMission = snapshot.missions[0];
  assert.ok(firstDept);
  assert.ok(rootMission);
  const spec = firstDept.specialists[0] ?? firstDept.head;
  const missionId = rootMission.id;
  const taskId = "task-guard-1" as TaskId;
  const baseTree: MissionTree = {
    root: rootMission,
    tasks: [{
      id: taskId, missionId, departmentId: firstDept.id, depth: 1, parentTaskId: null,
      ownerRoleId: spec.id, effectiveOwnerRoleId: spec.id, assignedByRunId: "run-assign-1" as RunId,
      spec: { title: "核对路由", instructions: "核对渠道与模型路由", hardConstraints: [] },
      criteriaIds: [], rev: 1, resultArtifactId: null, reviewNote: null, state: "failed",
    }],
    outputs: [], cursor: 1,
    dependencies: [], runs: [], approvals: [], artifacts: [], reviews: [], unresolvedEffects: [], heartbeats: [],
    incidents: [
      {
        id: "inc-exec-only" as IncidentId, missionId, taskId, runId: "run-g-1" as RunId,
        ownerRoleId: spec.id, supervisorRoleId: firstDept.head.id, kind: "run_failed",
        severity: "error", state: "escalated", escalatedTo: "executive", failureKey: "unknown_channel",
        detail: { reason: "unknown_channel", occurrences: 2 }, resolutionNote: null,
        createdAt: 1700000001000, updatedAt: 1700000001000, resolvedAt: null,
      },
      {
        id: "inc-resolved-owner" as IncidentId, missionId, taskId, runId: "run-g-2" as RunId,
        ownerRoleId: spec.id, supervisorRoleId: firstDept.head.id, kind: "run_failed",
        severity: "error", state: "resolved", escalatedTo: "owner", failureKey: "unknown_channel",
        detail: { reason: "unknown_channel" }, resolutionNote: "已恢复",
        createdAt: 1700000002000, updatedAt: 1700000002000, resolvedAt: 1700000003000,
      },
    ],
  };
  const roleNames = buildRoleNameMap(snapshot);
  const purified = aggregateRoleSupervision({ [missionId]: baseTree }, roleNames);
  const emptySummary = collectOwnerPendingSummary({
    snapshot, approvals: [], chatApprovals: [], scenes: {},
    ownerEscalatedIncidents: purified.ownerEscalatedIncidents, unresolvedEffects: [],
  });
  assert.equal(emptySummary.totalPending, 0);

  const ownerTree: MissionTree = {
    ...baseTree,
    incidents: [
      ...baseTree.incidents,
      {
        id: "inc-owner-ch" as IncidentId, missionId, taskId, runId: "run-g-3" as RunId,
        ownerRoleId: spec.id, supervisorRoleId: firstDept.head.id, kind: "run_failed",
        severity: "error", state: "escalated", escalatedTo: "owner", failureKey: "unknown_channel",
        detail: { reason: "unknown_channel", occurrences: 3 }, resolutionNote: null,
        createdAt: 1700000004000, updatedAt: 1700000004000, resolvedAt: null,
      },
    ],
  };
  const escalated = aggregateRoleSupervision({ [missionId]: ownerTree }, roleNames);
  const oneSummary = collectOwnerPendingSummary({
    snapshot, approvals: [], chatApprovals: [], scenes: {},
    ownerEscalatedIncidents: escalated.ownerEscalatedIncidents, unresolvedEffects: [],
  });
  assert.equal(oneSummary.totalPending, 1);
  assert.equal(oneSummary.ownerEscalatedIncidents.length, 1);
  const text = oneSummary.ownerEscalatedIncidents[0]?.summaryText ?? "";
  assert.ok(!text.includes("unknown_channel"), "owner pending incident must not leak raw unknown_channel code");
  assert.ok(text.includes("累计发生 3 次"), "owner pending incident should keep 225b694 repeat count");
});

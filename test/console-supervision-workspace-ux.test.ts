import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, ConsoleSnapshot, DepartmentId, DepartmentWorkspaceEntry, DesktopStatus, Id, IncidentId,
  MissionId, ModelPick, RoleId, RoleView, RunId, SegmentId, Task, TaskId, VersionId,
} from "@pios/contracts";
import type { FormattedIncident } from "../apps/console/src/api/supervision-format.ts";

interface MinimalProjection {
  readonly snapshot: ConsoleSnapshot;
  readonly scenes: Readonly<Record<string, { readonly status: string; readonly statusLabel: string }>>;
}

interface TrackBHarness {
  readonly firstDeptId: DepartmentId;
  readonly firstHeadId: RoleId;
  readonly firstSpecialistId: RoleId;
  readonly renderSidebar: (deptWorkspaces: Readonly<Record<string, string>>) => string;
  readonly renderInspector: (
    tab: "scene" | "files" | "desktop" | "config",
    desktopStatus: DesktopStatus | null,
    opts?: {
      readonly roleId?: RoleId;
      readonly deptWorkspaces?: Readonly<Record<string, string>>;
      readonly withOwnerEscalation?: boolean;
    },
  ) => string;
  readonly renderEscalations: (incidents: readonly FormattedIncident[], withUnresolved?: boolean) => string;
  readonly renderDesktopPanel: (autoStart: boolean) => string;
  readonly renderTeamForm: (workspaceDir: string | null, fullAccessEnabled?: boolean) => string;
  readonly createDemoSnapshot: () => ConsoleSnapshot;
  readonly projectSnapshot: (snapshot: ConsoleSnapshot) => MinimalProjection;
  readonly runDemoRetryAndResolve: (opts: {
    readonly ownerRoleId: RoleId;
    readonly effectiveOwnerRoleId: RoleId;
    readonly selection: ModelPick;
    readonly resolveNote: string;
  }) => Promise<{
    readonly task: Task;
    readonly role: RoleView | null;
    readonly resolved: { readonly state: string; readonly resolutionNote: string | null };
  }>;
  readonly runDemoDesktopAutoStart: () => Promise<readonly [boolean, boolean, boolean]>;
  readonly runDemoDeptWorkspace: (deptId: DepartmentId, customPath: string) => Promise<{
    readonly autoEntry: DepartmentWorkspaceEntry;
    readonly customEntry: DepartmentWorkspaceEntry;
    readonly listed: Readonly<Record<string, string>>;
    readonly defaultDraftWorkspaceDir: string | null | undefined;
  }>;
  readonly validateDraftWorkspace: (workspaceDir: string | null) => string | null;
  readonly formatFailure: (code: string) => { readonly text: string; readonly stage: string };
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-supervision-workspace-ux-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { buildRunDiagnosticSummary, formatRunFailureText } from "/src/api/chat-format.ts";
import { createDemoCoordination } from "/src/api/coordination-client.ts";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { createDemoDesktop } from "/src/api/demo-desktop.ts";
import { createDemoPiExtras } from "/src/api/demo-pi-extras.ts";
import { projectHostSnapshot } from "/src/api/host-projection.ts";
import { createDraftFromTemplate, validateTeamProvisionDraft } from "/src/api/team-templates.ts";
import { OrcaInspector } from "/src/components/OrcaInspector.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";
import { OwnerEscalationCardList } from "/src/components/OwnerEscalationCard.tsx";
import { SettingsDesktopPanel } from "/src/components/SettingsDesktopPanel.tsx";
import { TeamProvisioningForm } from "/src/components/TeamProvisioningForm.tsx";

const noopAsync = async () => false;
const demoProj = createDefaultDemoProjection();
export const firstDeptId = demoProj.snapshot.departments[0].id;
export const firstHeadId = demoProj.snapshot.departments[0].head.id;
export const firstSpecialistId = demoProj.snapshot.departments[0].specialists[0].id;

const piSession = {
  segments: [{ id: "seg-1", title: "日常工作", active: true, messageCount: 2, updatedAt: Date.now(), lastPreview: "好的" }],
  segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [], approvalBusyId: null,
  refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync,
  renameSegment: noopAsync, removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync,
  abortActiveRun: noopAsync, refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};

const makeDesktop = (status, autoStart = false) => ({
  status, pending: null, uncertain: false, error: "", screen: 0,
  autoStart, autoStartBusy: false, setAutoStart: async () => {},
  run: async () => {}, refresh: async () => {}, handleChanged: async () => {},
  view: async () => { throw new Error("unused"); }, demo: true,
});

export const createDemoSnapshot = () => createDefaultDemoProjection().snapshot;

export const projectSnapshot = (snapshot) => projectHostSnapshot({
  initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
  toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [], skillCatalog: null,
  mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [], releasedSummaries: {},
  artifacts: [], missionTrees: {}, completedTrees: {}, messageResults: {},
});

export const renderSidebar = (departmentWorkspaces) =>
  renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true, data: demoProj, cliStatus: null, channels: CHANNEL_CATALOG, piSession,
    workProgress: [], dismissedWorkKeys: new Set(), departmentWorkspaces,
    activeTabId: "chat:main", resolvedTheme: "dark", pendingCount: 2, routinesCount: 1, pendingLearnCount: 0,
    onSelectMain: () => {}, onSelectBrain: () => {}, onSelectRole: () => {}, onOpenPending: () => {},
    onOpenAutomation: () => {}, onOpenGrowth: () => {}, onOpenFiles: () => {}, onOpenCreateDept: () => {},
    onCancelAsyncTask: async () => {}, onToggleTheme: () => {}, onOpenSettings: () => {}, onRefreshQuota: () => {},
  }));

export const renderInspector = (activeTab, desktopStatus, opts = {}) => {
  let proj = demoProj;
  if (opts.withOwnerEscalation) {
    const mId = "m-esc";
    const tId = "t-esc";
    proj = {
      ...demoProj,
      missionTrees: {
        ...demoProj.missionTrees,
        [mId]: {
          root: {
            id: mId, companyId: demoProj.snapshot.company.id, departmentId: firstDeptId,
            title: "接口契约联调", state: "running", createdAt: 1000, updatedAt: 2000,
          },
          tasks: [{
            id: tId, missionId: mId, parentTaskId: null, depth: 1, ownerRoleId: firstHeadId,
            effectiveOwnerRoleId: firstHeadId, assignedByRunId: "run-0",
            state: "failed", rev: 1,
            spec: { title: "接口契约联调", instructions: "检查接口", hardConstraints: [] },
            criteriaIds: [], resultArtifactId: null, reviewNote: null,
          }],
          dependencies: [], runs: [], approvals: [], artifacts: [], outputs: [], cursor: 1,
          heartbeats: [], unresolvedEffects: [], reviews: [],
          incidents: [{
            id: "inc-esc", companyId: demoProj.snapshot.company.id, missionId: mId, taskId: tId,
            runId: "run-esc", ownerRoleId: firstHeadId, supervisorRoleId: demoProj.snapshot.executive.id,
            kind: "circuit_open", severity: "critical", state: "escalated", escalatedTo: "owner",
            detail: { reason: "当前模型持续超时" }, resolutionNote: "组长已尝试两次均超时，请老板决定换模或暂停",
            createdAt: 1000, updatedAt: 2000, resolvedAt: null,
          }],
        },
      },
    };
  }
  const workbenchTab = opts.roleId
    ? { id: "role:" + opts.roleId, kind: "role", roleId: opts.roleId, title: "小组组长" }
    : { id: "chat:main", kind: "main", title: "派司 · 主对话" };
  return renderToStaticMarkup(createElement(OrcaInspector, {
    open: true, activeTab, onChangeTab: () => {}, isDemo: true, fullAccessEnabled: true,
    data: proj, channels: CHANNEL_CATALOG, desktop: makeDesktop(desktopStatus), proxies: [], piSession,
    workbenchTab, selectedRoleId: opts.roleId ?? null,
    brainModel: demoProj.snapshot.executive.profile.modelRoute,
    workspaceDir: "/Users/boss/workspace",
    departmentWorkspaces: opts.deptWorkspaces ?? {},
    browserBusyRunId: null, browserReleaseNotice: null,
    onSelectRole: () => {}, onOpenArtifactSplit: () => {}, onOpenImportSplit: () => {}, onOpenAllFiles: () => {},
    onRespondApproval: () => {}, onConfirmEffects: () => {}, onPauseMission: () => {}, onResumeMission: () => {},
    onOpenDesktopSettings: () => {}, onSelectExecutiveModel: () => {}, onSelectBrainModel: () => {},
    onSelectRoleModel: () => {}, onSetDepartmentWorkspace: async () => ({ ok: true, value: null }),
    onOwnerRetryTask: noopAsync, onOwnerResolveIncident: noopAsync,
    onOpenCreateDept: () => {}, onOpenHire: () => {}, onOpenEditRole: () => {}, onOpenRetireRole: () => {},
    onOpenArchiveDept: () => {}, onHostTakeover: () => {}, onHostRelease: () => {},
  }));
};

export const renderEscalations = (incidents, withUnresolved = false) =>
  renderToStaticMarkup(createElement(OwnerEscalationCardList, {
    incidents,
    snapshot: demoProj.snapshot,
    unresolvedEffects: withUnresolved ? [{
      missionId: "m-1", missionTitle: "测试项目", runId: "run-1", expectedEpoch: 1,
      roleName: "开发成员", text: "外部命令结果未知",
    }] : [],
    channels: CHANNEL_CATALOG,
    popoverPlacement: "below-right",
    onRetryTask: noopAsync,
    onResolveIncident: noopAsync,
  }));

export const renderDesktopPanel = (autoStart) =>
  renderToStaticMarkup(createElement(SettingsDesktopPanel, {
    actions: makeDesktop({
      state: "ready", runtime: "OrbStack", version: "1.0", operation: null,
      progress: null, takenOver: false, hasData: false, error: null, detail: "",
    }, autoStart),
    proxies: [],
    embedded: true,
  }));

export const renderTeamForm = (workspaceDir, fullAccessEnabled = true) => {
  const draft = {
    ...createDraftFromTemplate("engineering", CHANNEL_CATALOG, demoProj.snapshot.executive.profile.modelRoute),
    workspaceDir,
  };
  return renderToStaticMarkup(createElement(TeamProvisioningForm, {
    draft, channels: CHANNEL_CATALOG, skills: [], mcpExtensions: [], fullAccessEnabled,
    submitting: false, lockedDepartment: null, createdMemberCount: 0, formErr: null,
    onSelectTemplate: () => {}, onChangeDraft: () => {}, onAddMember: () => {},
    onRemoveMember: () => {}, onUpdateMember: () => {}, onToggleMemberTool: () => {},
  }));
};

export const runDemoRetryAndResolve = async ({ ownerRoleId, effectiveOwnerRoleId, selection, resolveNote }) => {
  let demo = createDefaultDemoProjection();
  const sampleTaskId = "t-demo-1";
  demo = {
    ...demo,
    snapshot: {
      ...demo.snapshot,
      tasks: [{
        id: sampleTaskId,
        missionId: "m-1",
        departmentId: firstDeptId,
        parentTaskId: null,
        depth: 1,
        ownerRoleId,
        effectiveOwnerRoleId,
        assignedByRunId: "run-0",
        state: "failed",
        rev: 1,
        spec: { title: "测试", instructions: "测试", hardConstraints: [] },
        criteriaIds: [],
        resultArtifactId: null,
        reviewNote: null,
      }],
    },
  };
  const coord = createDemoCoordination({ get: () => demo });
  const retried = await coord.ownerRetryTask(sampleTaskId, { selection });
  const resolved = await coord.ownerResolveIncident("inc-1", resolveNote);
  return { task: retried.task, role: retried.role, resolved };
};

export const runDemoDesktopAutoStart = async () => {
  const demoDesk = createDemoDesktop(() => {});
  const initial = Boolean((await demoDesk.getAutoStart?.())?.enabled);
  const afterSet = Boolean((await demoDesk.setAutoStart?.(true))?.enabled);
  const afterGet = Boolean((await demoDesk.getAutoStart?.())?.enabled);
  return [initial, afterSet, afterGet];
};

export const runDemoDeptWorkspace = async (deptId, customPath) => {
  let demo = createDefaultDemoProjection();
  const extras = createDemoPiExtras({
    get: () => demo,
    set: next => { demo = next; },
    nextId: p => p + "-1",
    nowHHMM: () => "10:00",
  });
  const autoEntry = await extras.setDepartmentWorkspace(deptId, null);
  const customEntry = await extras.setDepartmentWorkspace(deptId, customPath);
  const listed = await extras.listDepartmentWorkspaces();
  const draft = createDraftFromTemplate("engineering", CHANNEL_CATALOG, demo.snapshot.executive.profile.modelRoute);
  return { autoEntry, customEntry, listed, defaultDraftWorkspaceDir: draft.workspaceDir };
};

export const validateDraftWorkspace = (workspaceDir) => {
  const draft = {
    ...createDraftFromTemplate("engineering", CHANNEL_CATALOG, demoProj.snapshot.executive.profile.modelRoute),
    workspaceDir,
  };
  return validateTeamProvisionDraft(draft, true);
};

export const formatFailure = (code) => {
  const text = formatRunFailureText(code);
  const diag = buildRunDiagnosticSummary({ failureKey: code, runId: "run-wd-1" });
  return { text, stage: diag.stage };
};
`;

let server: ViteDevServer;
let api: TrackBHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-supervision-workspace-ux-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  api = (await server.ssrLoadModule(virtualId)) as TrackBHarness;
});
after(async () => { await server?.close(); });

test("1. Idle specialists project status !== working (no false spinner), while active runs project working", () => {
  const base = api.createDemoSnapshot();
  const dept = base.departments[0]!;
  const idleSp = dept.specialists[0]!;
  const activeSp = dept.specialists[1]!;
  const snapshot: ConsoleSnapshot = {
    ...base,
    company: { ...base.company, id: "co-1" as CompanyId, segmentId: "seg-1" as SegmentId },
    tasks: [],
    running: [{
      id: "run-active" as RunId,
      target: { kind: "task", taskId: "t-active" as TaskId },
      targetRev: 1,
      missionId: null,
      missionEpoch: null,
      roleId: activeSp.id,
      roleVersionId: activeSp.profileHead as VersionId,
      attempt: 1,
      execSessionId: "sess-1" as Id<"session">,
      workspace: "ws-1" as Id<"workspace">,
      modelSnapshot: activeSp.profile.modelRoute,
      state: "running",
      checkpoint: null,
      pendingUnknownEffects: [],
      reconciliation: null,
      failureKey: null,
      consecutiveFailures: 0,
      createdAt: Date.now(),
    }],
  };
  const proj = api.projectSnapshot(snapshot);
  assert.equal(proj.scenes[idleSp.id]?.status, "done");
  assert.equal(proj.scenes[idleSp.id]?.statusLabel, "待命中");
  assert.equal(proj.scenes[activeSp.id]?.status, "working");
});

test("2. OrcaSidebar removes 项目与工作区, adds top-level 文件 entry, and renders collapsible departments with workspace basename", () => {
  const html = api.renderSidebar({ [api.firstDeptId]: "/Users/boss/projects/my-app" });
  assert.doesNotMatch(html, /项目与工作区/);
  assert.doesNotMatch(html, /暂无交付成品/);
  assert.match(html, /data-side-entry="files"/);
  assert.match(html, /data-dept-toggle="/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /data-dept-workspace="/);
  assert.match(html, /📁 my-app/);
  assert.doesNotMatch(html, /<select\b/i);
});

test("3. OwnerEscalationCardList guards unknown_effects & pending mission effects, and Demo coordination prefers effectiveOwnerRoleId", async () => {
  const baseInc: FormattedIncident = {
    id: "inc-1" as IncidentId,
    missionId: "m-1" as MissionId,
    taskId: "t-1" as TaskId,
    taskTitle: "生成接口联调报告",
    runId: "run-1" as RunId,
    ownerRoleId: api.firstHeadId,
    ownerRoleName: "发布组长",
    supervisorRoleId: null,
    handlerLabel: "老板",
    kind: "circuit_open",
    kindLabel: "连续故障熔断",
    severity: "critical",
    state: "escalated",
    stateLabel: "已升级",
    escalatedTo: "owner",
    escalationLabel: "已升级给老板",
    level: "owner",
    isActive: true,
    autoClosed: false,
    summaryText: "该成员连续失败，当前模型可能限流。",
    resolutionNote: "组长已自动重试两次未果，建议换模型后再试",
    createdAt: 1000,
    updatedAt: 2000,
    resolvedAt: null,
  };
  const normalHtml = api.renderEscalations([baseInc], false);
  assert.match(normalHtml, /data-owner-escalation-card="inc-1"/);
  assert.match(normalHtml, /异常升级 · 等你拍板/);
  assert.match(normalHtml, /生成接口联调报告/);
  assert.match(normalHtml, /换模型并重试/);
  assert.match(normalHtml, /用当前模型重试/);
  assert.match(normalHtml, /先停下 \/ 知道了/);
  assert.match(normalHtml, /data-escalation-model-picker="inc-1"/);
  assert.doesNotMatch(normalHtml, /<select\b/i);

  // unknown_effects + pending effects: hide retries AND disable resolve button
  const unknownBlockedHtml = api.renderEscalations([{ ...baseInc, kind: "unknown_effects" }], true);
  assert.match(unknownBlockedHtml, /外部操作待核查/);
  assert.doesNotMatch(unknownBlockedHtml, /data-escalation-retry-swap="inc-1"/);
  assert.match(unknownBlockedHtml, /data-escalation-resolve="inc-1"[^>]*disabled=""/);

  // Non-unknown_effects incident on mission with pending effects: block retries, keep resolve enabled
  const missionEffectsBlockedHtml = api.renderEscalations([baseInc], true);
  assert.match(missionEffectsBlockedHtml, /外部操作待核查/);
  assert.doesNotMatch(missionEffectsBlockedHtml, /data-escalation-retry-swap="inc-1"/);
  assert.match(missionEffectsBlockedHtml, /data-escalation-resolve="inc-1"/);
  assert.doesNotMatch(missionEffectsBlockedHtml, /data-escalation-resolve="inc-1"[^>]*disabled=/);

  // Demo coordination mirror uses effectiveOwnerRoleId first when updating model route
  const { task, role, resolved } = await api.runDemoRetryAndResolve({
    ownerRoleId: api.firstHeadId,
    effectiveOwnerRoleId: api.firstSpecialistId,
    selection: { provider: "api", model: "gpt-5-4", thinking: "high", fast: false },
    resolveNote: "先暂停",
  });
  assert.equal(task.state, "queued");
  assert.equal(role?.id, api.firstSpecialistId);
  assert.equal(role?.profile.modelRoute.model, "gpt-5-4");
  assert.equal(resolved.state, "resolved");
  assert.equal(resolved.resolutionNote, "先暂停");
});

test("4. OrcaInspector hides DesktopExchangeCard when stopped, folds it when running, shows dept workspace & owner escalations", () => {
  const readyDesktop: DesktopStatus = {
    state: "ready", runtime: "OrbStack", version: "1.0", operation: null,
    progress: null, takenOver: false, hasData: false, error: null, detail: "",
  };
  const stoppedHtml = api.renderInspector("desktop", readyDesktop);
  assert.doesNotMatch(stoppedHtml, /data-desktop-exchange-fold="true"/);
  assert.doesNotMatch(stoppedHtml, /虚拟桌面传\/取文件/);

  const runningDesktop: DesktopStatus = { ...readyDesktop, state: "running" };
  const runningHtml = api.renderInspector("desktop", runningDesktop);
  assert.match(runningHtml, /<details class="orca-desktop-exchange-fold" data-desktop-exchange-fold="true">/);
  assert.doesNotMatch(runningHtml, /<details[^>]*open=/);
  assert.match(runningHtml, /虚拟桌面传\/取文件/);

  const boundCfgHtml = api.renderInspector("config", readyDesktop, {
    roleId: api.firstHeadId,
    deptWorkspaces: { [api.firstDeptId]: "/Users/boss/projects/launch-2026" },
  });
  assert.match(boundCfgHtml, /小组专属目录/);
  assert.match(boundCfgHtml, /\/Users\/boss\/projects\/launch-2026/);
  assert.match(boundCfgHtml, /data-inspector-pick-dir="true"/);
  assert.doesNotMatch(boundCfgHtml, /data-inspector-auto-dir="true"/);

  const unboundCfgHtml = api.renderInspector("config", readyDesktop, { roleId: api.firstHeadId });
  assert.match(unboundCfgHtml, /沿用全局默认目录/);
  assert.match(unboundCfgHtml, /data-inspector-auto-dir="true"/);

  const escSceneHtml = api.renderInspector("scene", readyDesktop, { withOwnerEscalation: true });
  assert.match(escSceneHtml, /data-owner-escalation-card="inc-esc"/);
});

test("5. SettingsDesktopPanel renders auto-start switch (default off) and demo desktop persists toggle", async () => {
  const offHtml = api.renderDesktopPanel(false);
  assert.match(offHtml, /随 PiOS 启动自动常驻开机/);
  assert.match(offHtml, /data-desktop-autostart-switch="true"/);
  assert.match(offHtml, /aria-checked="false"/);
  assert.doesNotMatch(offHtml, /<select\b/i);

  const onHtml = api.renderDesktopPanel(true);
  assert.match(onHtml, /aria-checked="true"/);

  const [initial, afterSet, afterGet] = await api.runDemoDesktopAutoStart();
  assert.equal(initial, false);
  assert.equal(afterSet, true);
  assert.equal(afterGet, true);
});

test("6. TeamProvisioningForm validates workspace paths, warns when fullAccess off, and demo pi-extras persists department workspaces", async () => {
  const autoHtml = api.renderTeamForm(null, true);
  assert.match(autoHtml, /data-team-workspace-field="true"/);
  assert.match(autoHtml, /自动新建独立文件夹/);
  assert.match(autoHtml, /data-team-pick-workspace="true"/);
  assert.doesNotMatch(autoHtml, /data-team-reset-workspace="true"/);
  assert.doesNotMatch(autoHtml, /data-team-workspace-perm-hint="true"/);
  assert.doesNotMatch(autoHtml, /<select\b/i);

  const standardPermHtml = api.renderTeamForm(null, false);
  assert.match(standardPermHtml, /data-team-workspace-perm-hint="true"/);
  assert.match(standardPermHtml, /设置 › 常规/);

  const customHtml = api.renderTeamForm("/Users/boss/code/pios-app", true);
  assert.match(customHtml, /\/Users\/boss\/code\/pios-app/);
  assert.match(customHtml, /data-team-reset-workspace="true"/);
  assert.match(customHtml, /改回自动新建/);

  assert.equal(api.validateDraftWorkspace(null), null);
  assert.equal(api.validateDraftWorkspace("/Users/boss/code/pios-app"), null);
  assert.equal(api.validateDraftWorkspace("~/projects/pios-app"), null);
  assert.equal(api.validateDraftWorkspace("C:\\projects\\pios-app"), null);
  const relErr = api.validateDraftWorkspace("relative/path");
  assert.ok(relErr && /绝对路径/.test(relErr));

  const { autoEntry, customEntry, listed, defaultDraftWorkspaceDir } =
    await api.runDemoDeptWorkspace(api.firstDeptId, "/Users/boss/code/my-app");
  assert.equal(autoEntry.autoCreated, true);
  assert.ok(autoEntry.projectDir.includes("/projects/"));
  assert.equal(customEntry.autoCreated, false);
  assert.equal(customEntry.projectDir, "/Users/boss/code/my-app");
  assert.equal(listed[api.firstDeptId], "/Users/boss/code/my-app");
  assert.equal(defaultDraftWorkspaceDir, null);
});

test("7. Watchdog failure codes map to plain Chinese guidance under 任务执行监管 without leaking raw codes", () => {
  for (const [code, expectedSnippet] of [
    ["tool_spin", "反复重复相同操作"],
    ["tool_error_loop", "陷入死循环"],
    ["run_budget_exceeded", "超过 20 分钟"],
  ] as const) {
    const res = api.formatFailure(code);
    assert.match(res.text, new RegExp(expectedSnippet));
    assert.ok(!res.text.includes(code), `raw code leaked: ${code}`);
    assert.equal(res.stage, "任务执行监管");
  }
});

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, ConsoleSnapshot, DepartmentId, DepartmentView, Id, IncidentId, IncidentRecord,
  Mission, MissionId, MissionTree, ModelPick, RoleId, RoleView, Run, RunHeartbeatRecord, RunId,
  SegmentId, Task, TaskId, VersionId,
} from "@pios/contracts";
import { formatRunFailureText } from "../apps/console/src/api/chat-format.ts";
import { buildOrganizationCockpitSummary } from "../apps/console/src/api/cockpit-format.ts";
import { projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import {
  aggregateRoleSupervision, buildRoleNameMap, formatIncident,
} from "../apps/console/src/api/supervision-format.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";

interface CockpitHarnessApi {
  readonly renderDepartmentsView: (params: {
    readonly data: ConsoleProjection;
    readonly selectedRoleId: RoleId | null;
    readonly fullAccessEnabled: boolean;
  }) => string;
}

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const virtualId = "\0console-phase3-cockpit-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DepartmentsView } from "/src/components/DepartmentsView.tsx";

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

export const renderDepartmentsView = ({ data, selectedRoleId, fullAccessEnabled }) =>
  renderToStaticMarkup(createElement(DepartmentsView, {
    isDemo: false, fullAccessEnabled, data, activeStreams: [], phase3, channels: [],
    selectedRoleId, mobileDetailOpen: false, browserBusyRunId: null, browserReleaseNotice: null,
    onSelectRole: () => {}, onMobileBack: () => {}, onOpenCreateDept: () => {}, onOpenHire: () => {},
    onOpenEditRole: () => {}, onOpenRetireRole: () => {}, onOpenArchiveDept: () => {},
    onPauseMission: () => {}, onTakeover: () => {}, onHostTakeover: () => {}, onHostRelease: () => {},
    onUpdateBrowser: () => {},
  }));
`;

let server: ViteDevServer;
let harness: CockpitHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-phase3-cockpit-harness",
      resolveId(id) {
        return id === virtualId ? virtualId : null;
      },
      load(id) {
        return id === virtualId ? harnessSource : null;
      },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as CockpitHarnessApi;
});

after(async () => {
  await server?.close();
});

const PICK: ModelPick = { provider: "api", model: "claude-opus-4-6", thinking: "高", fast: false };
const CO = "co-cockpit" as CompanyId;
const SEG = "seg-cockpit" as SegmentId;
const EXEC_ROLE = "role-exec" as RoleId;
const DEPT_ENG = "dept-eng" as DepartmentId;
const DEPT_RW = "dept-rw" as DepartmentId;
const DEPT_OLD = "dept-old" as DepartmentId;
const HEAD_ENG = "role-head-eng" as RoleId;
const SP_BE = "role-sp-be" as RoleId;
const SP_FE = "role-sp-fe" as RoleId;
const SP_RET = "role-sp-retired" as RoleId;
const HEAD_RW = "role-head-rw" as RoleId;
const SP_RES = "role-sp-res" as RoleId;
const HEAD_OLD = "role-head-old" as RoleId;
const MISSION_ID = "mission-p3" as MissionId;
const TASK_BE = "task-be" as TaskId;
const TASK_FE = "task-fe" as TaskId;
const TASK_RES = "task-res" as TaskId;
const TASK_DONE = "task-done" as TaskId;

function makeRole(
  id: RoleId, kind: RoleView["kind"], title: string, deptId: DepartmentId | null,
  status: RoleView["status"] = "active",
): RoleView {
  const ver = `ver-${id}` as VersionId;
  const profile = {
    id: ver, roleId: id, kind, parentId: null, version: 1,
    authoredBy: "owner" as Id<"owner">, createdAt: 1000, title,
    responsibilities: [title], persona: "务实", modelRoute: PICK,
    skillRefs: [], toolCaps: [], workspaceTemplate: "default", hireReason: title,
  };
  if (kind === "executive") {
    return {
      companyId: CO, id, kind: "executive", departmentId: null,
      profileHead: ver, rev: 1, status, profile,
    };
  }
  return {
    companyId: CO, id, kind, departmentId: deptId ?? DEPT_ENG,
    profileHead: ver, rev: 1, status, profile,
  };
}

function makeRun(id: string, roleId: RoleId, taskId: TaskId, state: Run["state"]): Run {
  return {
    id: id as RunId, target: { kind: "task", taskId }, targetRev: 1,
    missionId: MISSION_ID, missionEpoch: 1, roleId, roleVersionId: `ver-${roleId}` as VersionId,
    attempt: 1, execSessionId: `sess-${id}` as Id<"session">, workspace: `ws-${id}` as Id<"workspace">,
    modelSnapshot: PICK, state, checkpoint: null, pendingUnknownEffects: [],
    reconciliation: null, failureKey: null, consecutiveFailures: 0, createdAt: 1200,
  };
}

function makeFixture(): { readonly projection: ConsoleProjection; readonly snapshot: ConsoleSnapshot; readonly tree: MissionTree } {
  const executive = makeRole(EXEC_ROLE, "executive", "派司", null);
  const headEng = makeRole(HEAD_ENG, "head", "研发组长", DEPT_ENG);
  const spBe = makeRole(SP_BE, "specialist", "后端开发", DEPT_ENG);
  const spFe = makeRole(SP_FE, "specialist", "前端开发", DEPT_ENG);
  const spRet = makeRole(SP_RET, "specialist", "已离岗成员", DEPT_ENG, "retired");
  const headRw = makeRole(HEAD_RW, "head", "调研组长", DEPT_RW);
  const spRes = makeRole(SP_RES, "specialist", "资料研究员", DEPT_RW);
  const headOld = makeRole(HEAD_OLD, "head", "旧归档组长", DEPT_OLD);

  const departments: readonly DepartmentView[] = [
    {
      companyId: CO, id: DEPT_ENG, name: "研发工程组", charter: "前后端开发",
      headRoleId: HEAD_ENG, kind: "standing", missionId: MISSION_ID, lifecycle: "active", rev: 1,
      head: headEng, specialists: [spBe, spFe, spRet], activeTasks: 2, liveRuns: 2, waiting: 0,
    },
    {
      companyId: CO, id: DEPT_RW, name: "调研写作组", charter: "资料调研",
      headRoleId: HEAD_RW, kind: "standing", missionId: null, lifecycle: "active", rev: 1,
      head: headRw, specialists: [spRes], activeTasks: 1, liveRuns: 1, waiting: 0,
    },
    {
      companyId: CO, id: DEPT_OLD, name: "已归档旧组", charter: "历史项目",
      headRoleId: HEAD_OLD, kind: "project", missionId: null, lifecycle: "archived", rev: 1,
      head: headOld, specialists: [], activeTasks: 0, liveRuns: 0, waiting: 0,
    },
  ];

  const mission: Mission = {
    id: MISSION_ID, depth: 0, companyId: CO, executiveRoleId: EXEC_ROLE,
    sourceMessageId: "msg-p3" as Id<"message">,
    title: "核心模块联调升级", goal: "完成联调与文档核对",
    acceptance: [{ id: "c1", requirement: "全量单测通过", check: "绿灯" }],
    hardConstraints: [], rev: 1, epoch: 1, controlState: "active", resultArtifactId: null,
  };

  const tasks: readonly Task[] = [
    {
      id: TASK_BE, missionId: MISSION_ID, departmentId: DEPT_ENG,
      ownerRoleId: SP_BE, effectiveOwnerRoleId: SP_BE, assignedByRunId: "run-h" as RunId,
      spec: { title: "接口契约扩展", instructions: "补齐字段", hardConstraints: [] },
      criteriaIds: ["c1"], rev: 1, resultArtifactId: null, reviewNote: null,
      state: "failed", depth: 2, parentTaskId: "task-p" as TaskId,
    },
    {
      id: TASK_FE, missionId: MISSION_ID, departmentId: DEPT_ENG,
      ownerRoleId: SP_BE, effectiveOwnerRoleId: SP_FE, assignedByRunId: "run-h" as RunId,
      reassignment: { roleId: SP_FE, assignedByRunId: "run-h" as RunId, note: "改派前端联调", updatedAt: 2200 },
      spec: { title: "控制台面板对接", instructions: "渲染态势条", hardConstraints: [] },
      criteriaIds: ["c1"], rev: 2, resultArtifactId: null, reviewNote: null,
      state: "running", depth: 2, parentTaskId: "task-p" as TaskId,
    },
    {
      id: TASK_RES, missionId: MISSION_ID, departmentId: DEPT_RW,
      ownerRoleId: SP_RES, effectiveOwnerRoleId: SP_RES, assignedByRunId: "run-h" as RunId,
      spec: { title: "竞品数据核实", instructions: "核对来源", hardConstraints: [] },
      criteriaIds: ["c1"], rev: 1, resultArtifactId: null, reviewNote: null,
      state: "running", depth: 2, parentTaskId: "task-p" as TaskId,
    },
    {
      id: TASK_DONE, missionId: MISSION_ID, departmentId: DEPT_ENG,
      ownerRoleId: SP_BE, effectiveOwnerRoleId: SP_FE, assignedByRunId: "run-h" as RunId,
      reassignment: { roleId: SP_FE, assignedByRunId: "run-h" as RunId, note: "已完成改派项", updatedAt: 1500 },
      spec: { title: "历史已完成改派", instructions: "已结束", hardConstraints: [] },
      criteriaIds: ["c1"], rev: 2, resultArtifactId: null, reviewNote: null,
      state: "passed", depth: 2, parentTaskId: "task-p" as TaskId,
    },
  ];

  const runs: readonly Run[] = [
    makeRun("run-be", SP_BE, TASK_BE, "failed"),
    makeRun("run-fe", SP_FE, TASK_FE, "running"),
    makeRun("run-res", SP_RES, TASK_RES, "running"),
  ];

  const incidents: readonly IncidentRecord[] = [
    {
      id: "inc-blocker" as IncidentId, missionId: MISSION_ID, taskId: TASK_BE, runId: "run-be" as RunId,
      ownerRoleId: SP_BE, supervisorRoleId: HEAD_ENG, kind: "policy_violation", severity: "warning",
      failureKey: "blocker_scope_request",
      detail: { reason: "需同步修改共享类型定义", requestedPath: "packages/contracts/src/runtime.ts" },
      state: "open", resolutionNote: null, escalatedTo: null,
      createdAt: 2100, updatedAt: 2100, resolvedAt: null,
    },
    {
      id: "inc-owner" as IncidentId, missionId: MISSION_ID, taskId: TASK_FE, runId: "run-fe" as RunId,
      ownerRoleId: HEAD_ENG, supervisorRoleId: null, kind: "escalated", severity: "critical",
      failureKey: "read_only_spin",
      detail: { reason: "连续 6 轮只读排查无产出" },
      state: "escalated", resolutionNote: "请老板确认是否切换实现路径", escalatedTo: "owner",
      createdAt: 2300, updatedAt: 2300, resolvedAt: null,
    },
  ];

  const heartbeats: readonly RunHeartbeatRecord[] = [
    {
      runId: "run-be" as RunId, missionId: MISSION_ID, taskId: TASK_BE, roleId: SP_BE,
      phase: "thinking", detail: "旧失败心跳", lastHeartbeatAt: 1900, updatedAt: 1900,
    },
    {
      runId: "run-fe" as RunId, missionId: MISSION_ID, taskId: TASK_FE, roleId: SP_FE,
      phase: "tool", detail: "运行单元测试", lastHeartbeatAt: 2500, updatedAt: 2500,
    },
    {
      runId: "run-res" as RunId, missionId: MISSION_ID, taskId: TASK_RES, roleId: SP_RES,
      phase: "streaming", detail: "整理对比结论", lastHeartbeatAt: 2400, updatedAt: 2400,
    },
  ];

  const snapshot: ConsoleSnapshot = {
    snapshotSeq: 10, cursor: 10,
    company: {
      id: CO, ownerPrincipal: "owner" as Id<"owner">, executiveRoleId: EXEC_ROLE, segmentId: SEG,
      allowedModels: [{ provider: "api", model: "claude-opus-4-6" }], orgRev: 1, rulesEpoch: 1,
    },
    executive, departments, missions: [mission], tasks,
    replies: [], messages: [], running: runs, waiting: [], recent: [],
  };

  const tree: MissionTree = {
    outputs: [], root: mission, tasks, dependencies: [], runs,
    approvals: [], artifacts: [], cursor: 10,
    incidents, heartbeats, unresolvedEffects: [], reviews: [],
  };

  const projection = projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [], missionTrees: { [MISSION_ID]: tree },
    completedTrees: {}, messageResults: {},
  });

  return { projection, snapshot, tree };
}

test("formatRunFailureText and formatIncident cover 4 new spin/blocker codes and detail hints safely", () => {
  const fallback = formatRunFailureText("unknown_phase3_key");
  assert.equal(
    formatRunFailureText("read_only_spin"),
    "该成员连续多步反复翻看文件未推进改动，系统已自动刹车并交由直属组长介入诊断。",
  );
  assert.equal(
    formatRunFailureText("blocker_scope_request"),
    "该成员遇到配套文件边界限制，已主动向直属组长申请临时扩权或协调。",
  );
  assert.equal(
    formatRunFailureText("blocker_dependency"),
    "该成员遇到前置依赖阻塞，已上报直属组长协调处理。",
  );
  assert.equal(
    formatRunFailureText("blocker_ambiguous_spec"),
    "该成员发现任务需求细节有歧义，已向直属组长求助澄清。",
  );
  for (const k of ["read_only_spin", "blocker_scope_request", "blocker_dependency", "blocker_ambiguous_spec"]) {
    assert.notEqual(formatRunFailureText(k), fallback);
  }

  const baseInc: IncidentRecord = {
    id: "inc-d1" as IncidentId, missionId: MISSION_ID, taskId: TASK_BE, runId: "run-be" as RunId,
    ownerRoleId: SP_BE, supervisorRoleId: HEAD_ENG, kind: "policy_violation", severity: "warning",
    failureKey: "blocker_scope_request",
    detail: { reason: "需改共享契约", requestedPath: "packages/contracts/src/runtime.ts" },
    state: "open", resolutionNote: null, escalatedTo: null,
    createdAt: 1000, updatedAt: 1000, resolvedAt: null,
  };
  const formatted = formatIncident(baseInc, { [SP_BE]: "后端开发", [HEAD_ENG]: "研发组长" });
  assert.match(formatted.summaryText, /配套文件边界限制/);
  assert.match(formatted.summaryText, /原因：需改共享契约；涉及：packages\/contracts\/src\/runtime\.ts/);
  assert.doesNotMatch(formatted.summaryText, /requestedPath|\breason\b/);

  // Long detail strings are gently clipped so the parenthetical stays <= 120 chars
  const longInc: IncidentRecord = {
    ...baseInc,
    detail: { reason: "长原因".repeat(60), requestedPath: "very/long/path/".repeat(20) },
  };
  const longFormatted = formatIncident(longInc, { [SP_BE]: "后端开发" });
  const parenMatch = /（([^）]+)）/.exec(longFormatted.summaryText);
  assert.ok(parenMatch, "should append parenthetical hint");
  assert.ok(parenMatch[0]!.length <= 120, `parenthetical length ${parenMatch[0]!.length} should be <= 120`);
  assert.match(parenMatch[1]!, /原因：/);
  assert.match(parenMatch[1]!, /涉及：/);
});

test("buildOrganizationCockpitSummary aggregates counts accurately and orders quickAlerts by urgency", () => {
  const { snapshot, tree } = makeFixture();
  const roleNames = buildRoleNameMap(snapshot);
  const supervision = aggregateRoleSupervision({ [MISSION_ID]: tree }, roleNames);

  const summary = buildOrganizationCockpitSummary({
    snapshot, supervision, fullAccessEnabled: true,
  });

  // 2 active depts (archived excluded); active members = 研发组长 + 后端 + 前端 + 调研组长 + 资料研究员 = 5 (retired excluded)
  assert.equal(summary.activeDepartmentCount, 2);
  assert.equal(summary.activeMemberCount, 5);
  // 2 live heartbeats (failed run-be heartbeat ignored)
  assert.equal(summary.liveHeartbeatCount, 2);
  // 1 active reassigned task (passed TASK_DONE excluded)
  assert.equal(summary.reassignedTaskCount, 1);
  assert.equal(summary.activeIncidentCount, 2);
  assert.equal(summary.ownerAttentionCount, 1);
  assert.equal(summary.fullAccessEnabled, true);
  assert.equal(summary.permissionModeLabel, "完全权限模式");

  // Quick alerts ordered: owner escalated (danger) -> open blocker (warn) -> newest live heartbeats (accent)
  assert.equal(summary.quickAlerts.length, 4);
  assert.equal(summary.quickAlerts[0]?.roleId, HEAD_ENG);
  assert.equal(summary.quickAlerts[0]?.tone, "danger");
  assert.equal(summary.quickAlerts[1]?.roleId, SP_BE);
  assert.equal(summary.quickAlerts[1]?.tone, "warn");
  assert.equal(summary.quickAlerts[2]?.roleId, SP_FE);
  assert.equal(summary.quickAlerts[2]?.tone, "accent");
  assert.equal(summary.quickAlerts[3]?.roleId, SP_RES);
  assert.equal(summary.quickAlerts[3]?.tone, "accent");

  const stdSummary = buildOrganizationCockpitSummary({
    snapshot, supervision, fullAccessEnabled: false,
  });
  assert.equal(stdSummary.permissionModeLabel, "标准确认模式");
});

test("DepartmentsView SSR renders read-only cockpit strip, permission badge, and blocker details cleanly", () => {
  const { projection } = makeFixture();

  const fullHtml = harness.renderDepartmentsView({
    data: projection, selectedRoleId: SP_BE, fullAccessEnabled: true,
  });
  assert.match(fullHtml, /data-org-cockpit="true"/);
  assert.match(fullHtml, /data-cockpit-permission-mode="full"/);
  assert.match(fullHtml, /完全权限模式/);
  assert.match(fullHtml, /data-cockpit-metric="depts"/);
  assert.match(fullHtml, /data-cockpit-metric="members"/);
  assert.match(fullHtml, /data-cockpit-metric="heartbeats"/);
  assert.match(fullHtml, /data-cockpit-metric="reassigned"/);
  assert.match(fullHtml, /data-cockpit-metric="incidents"/);
  assert.match(fullHtml, /data-cockpit-metric="owner"/);
  assert.match(fullHtml, /data-cockpit-alerts="true"/);
  assert.match(fullHtml, /data-cockpit-alert-role="role-head-eng"/);
  assert.match(fullHtml, /配套文件边界限制/);
  assert.match(fullHtml, /原因：需同步修改共享类型定义；涉及：packages\/contracts\/src\/runtime\.ts/);
  assert.doesNotMatch(fullHtml, /dangerouslySetInnerHTML|<select\b|确认验收|验收通过|打回重写|审批通过|预算锁|花销限额/);

  const stdHtml = harness.renderDepartmentsView({
    data: projection, selectedRoleId: SP_FE, fullAccessEnabled: false,
  });
  assert.match(stdHtml, /data-cockpit-permission-mode="standard"/);
  assert.match(stdHtml, /标准确认模式/);
  assert.doesNotMatch(stdHtml, /dangerouslySetInnerHTML|<select\b|确认验收|验收通过|打回重写/);
});

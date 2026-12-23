import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, ConsoleSnapshot, DepartmentId, Id, IncidentId, MessageId, Mission, MissionId,
  MissionTree, ModelPick, RoleId, RoleView, RunId, SegmentId, TaskId, VersionId,
} from "@pios/contracts";
import { formatRunFailureText } from "../apps/console/src/api/chat-format.ts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import {
  classifySelfHealEvent,
  collectMissionSelfHealSignals,
  formatSelfHealEventSummary,
  pickLatestSelfHealSignal,
  resolveExecutionHealthBadge,
  type ExecutionHealthBadge,
} from "../apps/console/src/api/self-heal-format.ts";
import {
  aggregateRoleSupervision,
  buildMissionSupervisionSummary,
} from "../apps/console/src/api/supervision-format.ts";
import {
  formatToolDetailText,
  formatToolDisplayName,
  sanitizeTraceText,
  summarizeToolTraces,
} from "../apps/console/src/api/tool-trace-format.ts";
import type { ConsoleProjection, MissionProgressNote, ToolTraceEntry } from "../apps/console/src/api/types.ts";

interface SelfHealRenderHarness {
  readonly renderProgressCard: (props: Readonly<Record<string, unknown>>) => string;
  readonly renderGlobalBoard: (data: ConsoleProjection) => string;
  readonly renderRolePanel: (props: Readonly<Record<string, unknown>>) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-self-heal-status-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { aggregateRoleSupervision } from "/src/api/supervision-format.ts";
import { ChatMissionProgressCard } from "/src/components/ChatMissionProgressCard.tsx";
import { GlobalMissionsBoard } from "/src/components/GlobalMissionsBoard.tsx";
import { RoleSupervisionPanel } from "/src/components/SupervisionStrip.tsx";

const noop = () => {};

function makeRoleNames(snapshot) {
  const map = new Map([[snapshot.executive.id, snapshot.executive.profile.title]]);
  for (const dept of snapshot.departments) {
    map.set(dept.head.id, dept.head.profile.title);
    for (const sp of dept.specialists) map.set(sp.id, sp.profile.title);
  }
  return map;
}

export const renderProgressCard = (props) =>
  renderToStaticMarkup(createElement(ChatMissionProgressCard, {
    isDemo: false,
    channels: CHANNEL_CATALOG,
    fallbackModelLabel: "Gemini 3 Flash",
    fallbackTime: "10:30",
    hasUnresolved: false,
    onPeekSpecialist: noop,
    onGoFiles: noop,
    onPauseMission: noop,
    onResumeMission: noop,
    onCancelMission: noop,
    onSetReplyMission: noop,
    ...props,
  }));

export const renderGlobalBoard = (data) => {
  const roleNames = makeRoleNames(data.snapshot);
  const supervision = aggregateRoleSupervision(data.missionTrees, roleNames);
  return renderToStaticMarkup(createElement(GlobalMissionsBoard, {
    isDemo: false,
    data,
    supervision,
    onSelectRole: noop,
    onPauseMission: noop,
    onResumeMission: noop,
    onCancelMission: noop,
    onGoFiles: noop,
  }));
};

export const renderRolePanel = (props) =>
  renderToStaticMarkup(createElement(RoleSupervisionPanel, {
    roleKind: "head",
    roleSummary: null,
    missionSummary: null,
    ...props,
  }));
`;

let vite: ViteDevServer;
let harness: SelfHealRenderHarness;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "console-self-heal-status-virtual",
      resolveId(id) { return id === virtualId ? id : undefined; },
      load(id) { return id === virtualId ? harnessSource : undefined; },
    }],
  });
  harness = (await vite.ssrLoadModule(virtualId)) as SelfHealRenderHarness;
});

after(async () => {
  await vite?.close();
});

test("1. tool-trace-format maps pi.team.*, pi.runtime.*, pi.brain.supplement, pi.diagnostics.recent and sanitizes secrets", () => {
  const expectedLabels: Readonly<Record<string, string>> = {
    "pi.team.dispatch": "派发本组任务",
    "pi.team.status": "查看本组项目",
    "pi.team.inspect": "查看项目诊断",
    "pi.team.resolve_incident": "组长关闭软故障工单",
    "pi.team.retry_task": "组长重试子任务",
    "pi.team.reopen_review": "组长撤回返工",
    "pi.team.control": "组长调整项目进度",
    "pi.team.retry_closure": "组长续跑项目终审",
    "pi.brain.supplement": "补充转交总控大脑",
    "pi.runtime.status": "查看运行状态与额度",
    "pi.runtime.probe": "探测渠道额度",
    "pi.runtime.account_ops": "同渠道账号调度",
    "pi.diagnostics.recent": "查看近期诊断",
  };

  for (const [tool, label] of Object.entries(expectedLabels)) {
    assert.equal(formatToolDisplayName(tool), label);
    assert.equal(formatToolDetailText(tool), label);
    assert.equal(formatToolDetailText(`${tool} mission-1`), `${label} · mission-1`);
  }

  // Fallback prefix rules never leak raw English tool names
  assert.equal(formatToolDisplayName("pi.team.future_action"), "组长自助调度");
  assert.equal(formatToolDisplayName("pi.runtime.quota_check"), "运行时自省与调度");

  // Sensitive secrets in traces are redacted cleanly
  assert.equal(
    sanitizeTraceText("Bearer sk-secret123456789 token=abcdef123456 ok"),
    "[已脱敏] [已脱敏] ok",
  );
  assert.equal(
    sanitizeTraceText("-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----"),
    "[已脱敏]",
  );

  const traces: readonly ToolTraceEntry[] = [{
    callId: "c-1",
    runId: "run-1" as RunId,
    attempt: 1,
    roleId: "role-head" as RoleId,
    messageId: null,
    missionId: "m-1" as MissionId,
    tool: "pi.team.retry_task",
    argsSummary: "task-1",
    status: "running",
    startedAt: 1000,
  }];
  const summary = summarizeToolTraces(traces);
  assert.equal(summary.headline, "正在组长重试子任务 · 第 1 步");
});

test("2. formatSelfHealEventSummary covers all self-heal and head-assisted events without jargon", () => {
  const cases: readonly {
    readonly event: { readonly kind: string; readonly payload?: unknown };
    readonly expectedKind: "self_healing" | "head_assisted" | "owner_required" | null;
    readonly match: RegExp | null;
  }[] = [
    { event: { kind: "run.self_heal_scheduled", payload: { attempt: 2 } }, expectedKind: "self_healing", match: /自动自愈.*第 2 次/ },
    { event: { kind: "run.self_heal_scheduled" }, expectedKind: "self_healing", match: /自动自愈/ },
    { event: { kind: "mission.ghost_wakeup" }, expectedKind: "self_healing", match: /唤醒/ },
    { event: { kind: "mission.restart_auto_resumed" }, expectedKind: "self_healing", match: /重启后.*续跑/ },
    { event: { kind: "mission.closure_retried", payload: { by: "system" } }, expectedKind: "self_healing", match: /系统.*续跑项目终审/ },
    { event: { kind: "mission.closure_retried", payload: { by: "head" } }, expectedKind: "head_assisted", match: /组长.*续跑项目终审/ },
    { event: { kind: "mission.closure_retried", payload: { by: "owner" } }, expectedKind: null, match: null },
    { event: { kind: "incident.resolved", payload: { by: "head" } }, expectedKind: "head_assisted", match: /组长.*关闭软故障工单/ },
    { event: { kind: "incident.resolved", payload: { by: "owner" } }, expectedKind: null, match: null },
    { event: { kind: "task.retried", payload: { by: "head" } }, expectedKind: "head_assisted", match: /组长.*重试/ },
    { event: { kind: "task.retried", payload: { by: "system" } }, expectedKind: null, match: null },
    { event: { kind: "task.reopened" }, expectedKind: "head_assisted", match: /组长.*撤回.*返工/ },
    { event: { kind: "department.rescheduled" }, expectedKind: "head_assisted", match: /组长.*排程/ },
    { event: { kind: "scope.auto_approved" }, expectedKind: "head_assisted", match: /放行无冲突/ },
    { event: { kind: "run.self_heal_exhausted" }, expectedKind: "owner_required", match: /需老板拍板/ },
    { event: { kind: "run.started" }, expectedKind: null, match: null },
  ];

  for (const item of cases) {
    const classified = classifySelfHealEvent(item.event);
    const summary = formatSelfHealEventSummary(item.event);
    if (item.expectedKind === null) {
      assert.equal(classified, null);
      assert.equal(summary, null);
    } else {
      assert.ok(classified);
      assert.equal(classified.kind, item.expectedKind);
      assert.ok(summary);
      assert.match(summary, item.match!);
      assert.doesNotMatch(summary, /missing_delivery|tool_spin|self_heal/i);
    }
  }

  // chat-format failure copy for missing_delivery & self_heal_exhausted
  assert.match(formatRunFailureText("missing_delivery"), /尚未提交正式交付/);
  assert.match(formatRunFailureText("self_heal_exhausted"), /需你拍板/);
});

test("3. resolveExecutionHealthBadge enforces strict priority and suppresses terminal false positives", () => {
  const selfHealSig = classifySelfHealEvent({ kind: "run.self_heal_scheduled", payload: { attempt: 1 } });
  const headSig = classifySelfHealEvent({ kind: "task.reopened" });
  const exhaustedSig = classifySelfHealEvent({ kind: "run.self_heal_exhausted" });
  assert.ok(selfHealSig && headSig && exhaustedSig);

  // Normal active mission -> null (no visual noise)
  assert.equal(resolveExecutionHealthBadge({ missionState: "active" }), null);

  // Head assisted alone -> 组长已自助推进 (neutral)
  const headBadge = resolveExecutionHealthBadge({
    missionState: "active",
    latestSignal: headSig,
  });
  assert.deepEqual(
    headBadge ? { kind: headBadge.kind, label: headBadge.label, tone: headBadge.tone } : null,
    { kind: "head_assisted", label: "组长已自助推进", tone: "neutral" },
  );

  // Self healing -> 自动自愈中 (accent)
  const healBadge = resolveExecutionHealthBadge({
    missionState: "active",
    latestSignal: selfHealSig,
  });
  assert.deepEqual(
    healBadge ? { kind: healBadge.kind, label: healBadge.label, tone: healBadge.tone } : null,
    { kind: "self_healing", label: "自动自愈中", tone: "accent" },
  );

  // Owner escalated overrides self_healing & head_assisted -> 需老板拍板 (danger)
  const ownerBadge = resolveExecutionHealthBadge({
    missionState: "active",
    ownerEscalatedCount: 1,
    latestSignal: selfHealSig,
  });
  assert.deepEqual(
    ownerBadge ? { kind: ownerBadge.kind, label: ownerBadge.label, tone: ownerBadge.tone } : null,
    { kind: "owner_required", label: "需老板拍板", tone: "danger" },
  );

  // Exhausted self-heal event also escalates to 需老板拍板
  const exhaustedBadge = resolveExecutionHealthBadge({
    missionState: "active",
    latestSignal: exhaustedSig,
  });
  assert.equal(exhaustedBadge?.kind, "owner_required");
  assert.equal(exhaustedBadge?.label, "需老板拍板");

  // Unresolved unknown effects is top priority even if paused or cancelled
  const unresolvedBadge = resolveExecutionHealthBadge({
    missionState: "cancelled",
    hasUnresolved: true,
    latestSignal: selfHealSig,
  });
  assert.equal(unresolvedBadge?.kind, "owner_required");
  assert.equal(unresolvedBadge?.label, "需老板拍板");

  // Completed / cancelled missions without unresolved effects never false-positive
  assert.equal(resolveExecutionHealthBadge({ missionState: "completed", latestSignal: selfHealSig }), null);
  assert.equal(resolveExecutionHealthBadge({ missionState: "cancelled", latestSignal: headSig }), null);
  assert.equal(resolveExecutionHealthBadge({ missionState: "completed", ownerEscalatedCount: 1 }), null);
  assert.equal(resolveExecutionHealthBadge({ missionState: "paused", latestSignal: selfHealSig }), null);

  // Event stream settling: run.succeeded clears self_healing; mission.completed clears all
  assert.equal(
    pickLatestSelfHealSignal([
      { kind: "run.self_heal_scheduled" },
      { kind: "run.succeeded" },
    ]),
    null,
  );
  assert.equal(
    pickLatestSelfHealSignal([
      { kind: "task.reopened" },
      { kind: "mission.completed" },
    ]),
    null,
  );
  const byMission = collectMissionSelfHealSignals([
    { kind: "run.self_heal_scheduled", missionId: "m-1", payload: { attempt: 1 } },
    { kind: "incident.resolved", payload: { missionId: "m-2", by: "head" } },
    { kind: "mission.cancelled", missionId: "m-1" },
  ]);
  assert.equal(byMission["m-1"], undefined);
  assert.equal(byMission["m-2"]?.kind, "head_assisted");
});

function buildFixture(controlState: Mission["controlState"] = "active") {
  const base = emptyHostSnapshot();
  const coId = base.company.id as CompanyId;
  const deptId = "dept-eng" as DepartmentId;
  const headId = "role-head" as RoleId;
  const spId = "role-fe" as RoleId;
  const missionId = "mission-heal-1" as MissionId;
  const msgId = "msg-1" as MessageId;
  const segId = base.company.segmentId as SegmentId;
  const pick: ModelPick = { provider: "api", model: "gemini-3-flash", thinking: "medium", fast: false };

  const makeRole = (id: RoleId, kind: "head" | "specialist", title: string): RoleView => ({
    id, companyId: coId, departmentId: deptId, kind, status: "active", rev: 1,
    profileHead: (`ver-${id}`) as VersionId,
    profile: {
      id: (`ver-${id}`) as VersionId,
      roleId: id, kind, parentId: null, version: 1,
      authoredBy: "owner" as Id<"owner">, createdAt: 1000, title,
      responsibilities: ["推进项目"], persona: "克制清晰",
      modelRoute: pick, skillRefs: [], toolCaps: [], workspaceTemplate: "default", hireReason: "测试",
    },
  });

  const mission: Mission = {
    id: missionId, depth: 0, companyId: coId, executiveRoleId: base.executive.id,
    sourceMessageId: msgId, title: "自愈底座前端验证",
    goal: "验证极简胶囊", acceptance: [], hardConstraints: [], controlState, epoch: 1, rev: 1,
    resultArtifactId: null,
  };
  const snapshot: ConsoleSnapshot = {
    ...base,
    departments: [{
      id: deptId, companyId: coId, name: "研发部", kind: "standing" as const,
      charter: "工程研发", headRoleId: headId, missionId: null, lifecycle: "active" as const, rev: 1,
      head: makeRole(headId, "head", "研发组长"),
      specialists: [makeRole(spId, "specialist", "前端专员")],
      activeTasks: 1,
      liveRuns: 1,
      waiting: 0,
    }],
    missions: [mission],
    messages: [{
      id: msgId, clientId: "c-1", requestHash: "hash-1", segmentId: segId,
      ephemeral: false, replyToId: null, targetMissionId: null, targetEpoch: null,
      content: "推进项目", attachments: [], createdAt: 1000,
      executiveRoleVersionId: base.executive.profileHead,
      executiveModelSnapshot: pick,
    }],
  };
  const tree: MissionTree = {
    root: mission,
    tasks: [],
    runs: [],
    outputs: [],
    approvals: [],
    artifacts: [],
    dependencies: [],
    unresolvedEffects: [],
    incidents: [],
    heartbeats: [],
    reviews: [],
    cursor: 1,
  };
  return { snapshot, mission, tree, dept: snapshot.departments[0]!, headId, spId, missionId };
}

test("4. host-projection, ChatMissionProgressCard, GlobalMissionsBoard, and RoleSupervisionPanel render minimal health tags cleanly", () => {
  const { snapshot, mission, tree, dept, headId, missionId } = buildFixture("active");

  // (a) Self-healing event projected via host-projection
  const healingProj = projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [], missionTrees: { [missionId]: tree },
    completedTrees: {}, messageResults: {},
    recentEvents: [{ kind: "mission.ghost_wakeup", missionId, at: 2000 }],
  });
  const healingNote = healingProj.missionNotes[missionId];
  assert.equal(healingNote?.executionHealth?.kind, "self_healing");
  assert.equal(healingNote?.executionHealth?.label, "自动自愈中");

  const cardHealHtml = harness.renderProgressCard({
    mission, dept, note: healingNote, supervision: null,
  });
  assert.match(cardHealHtml, /data-execution-health="self_healing"/);
  assert.match(cardHealHtml, /tag-accent/);
  assert.match(cardHealHtml, /自动自愈中/);

  const boardHealHtml = harness.renderGlobalBoard(healingProj);
  assert.match(boardHealHtml, /data-execution-health="self_healing"/);
  assert.match(boardHealHtml, /自动自愈中/);

  // (b) Head-assisted event renders neutral badge
  const headProj = projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [], missionTrees: { [missionId]: tree },
    completedTrees: {}, messageResults: {},
    recentEvents: [{ kind: "scope.auto_approved", missionId, at: 3000 }],
  });
  const cardHeadHtml = harness.renderProgressCard({
    mission, dept, note: headProj.missionNotes[missionId], supervision: null,
  });
  assert.match(cardHeadHtml, /data-execution-health="head_assisted"/);
  assert.match(cardHeadHtml, /组长已自助推进/);
  assert.doesNotMatch(cardHeadHtml, /tag-danger/);

  // (c) Owner-escalated incident renders 需老板拍板 in card header while preserving IncidentRow 需老板关注
  const ownerTree: MissionTree = {
    ...tree,
    incidents: [{
      id: "inc-owner-1" as IncidentId,
      missionId,
      taskId: "task-1" as TaskId,
      runId: "run-1" as RunId,
      ownerRoleId: headId,
      supervisorRoleId: null,
      severity: "error",
      kind: "unknown_effects",
      failureKey: "unknown_effects",
      detail: {},
      state: "escalated",
      escalatedTo: "owner",
      createdAt: 4000,
      updatedAt: 4000,
      resolvedAt: null,
      resolutionNote: "需老板核实外部写入结果",
    }],
  };
  const supSummary = buildMissionSupervisionSummary(ownerTree, new Map([[headId, "研发组长"]]));
  const ownerNote: MissionProgressNote = {
    missionId,
    latestUpdate: "当前有 1 个执行步骤正在推进中。",
    updatedAt: "10:30",
    gmSnapshotLabel: "派司",
    selfHealSignal: classifySelfHealEvent({ kind: "run.self_heal_scheduled" }),
  };
  const cardOwnerHtml = harness.renderProgressCard({
    mission, dept, note: ownerNote, supervision: supSummary,
  });
  assert.match(cardOwnerHtml, /data-execution-health="owner_required"/);
  assert.match(cardOwnerHtml, /data-mission-incident-count="1"/);
  assert.match(cardOwnerHtml, /需老板拍板/);
  assert.match(cardOwnerHtml, /需老板关注/);
  assert.doesNotMatch(cardOwnerHtml, /自动自愈中/);

  // (d) Normal mission renders zero extra health badges
  const demoProj = createDefaultDemoProjection();
  const cleanBoardHtml = harness.renderGlobalBoard(demoProj);
  assert.doesNotMatch(cleanBoardHtml, /data-execution-health=/);

  // (e) RoleSupervisionPanel renders optional ExecutionHealthTag cleanly
  const badge: ExecutionHealthBadge = {
    kind: "head_assisted",
    label: "组长已自助推进",
    tone: "neutral",
    detail: "组长已关闭软故障工单并恢复推进",
  };
  const rolePanelHtml = harness.renderRolePanel({ healthBadge: badge });
  assert.match(rolePanelHtml, /data-execution-health="head_assisted"/);
  assert.match(rolePanelHtml, /组长已自助推进/);
  assert.ok(aggregateRoleSupervision({ [missionId]: ownerTree }, new Map([[headId, "研发组长"]])).ownerEscalatedIncidents.length === 1);
});

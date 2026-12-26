import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, ConsoleSnapshot, DepartmentId, Id, MessageId, Mission, MissionId,
  MissionQueueEntry, MissionTree, ModelPick, RoleId, RoleView, SegmentId, VersionId,
} from "@pios/contracts";
import { createHostTransport } from "../apps/console/src/api/client.ts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { buildOwnerHeadlineSummary } from "../apps/console/src/api/owner-summary.ts";
import {
  classifySelfHealEvent,
  collectMissionLifecycleUpdates,
  collectMissionSelfHealSignals,
  formatSelfHealEventSummary,
  pickLatestSelfHealSignal,
  resolveExecutionHealthBadge,
} from "../apps/console/src/api/self-heal-format.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";

interface QueueRenderHarness {
  readonly renderGlobalBoard: (data: ConsoleProjection) => string;
  readonly renderDepartmentBanner: (data: ConsoleProjection, defaultExpanded?: boolean) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-queue-and-patrol-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GlobalMissionsBoard } from "/src/components/GlobalMissionsBoard.tsx";
import { DepartmentMissionBanner } from "/src/components/DepartmentMissionBanner.tsx";

const noop = () => {};
export const renderGlobalBoard = (data) => renderToStaticMarkup(createElement(GlobalMissionsBoard, {
  isDemo: false, data, onSelectRole: noop, onPauseMission: noop, onResumeMission: noop, onCancelMission: noop, onGoFiles: noop,
}));
export const renderDepartmentBanner = (data, defaultExpanded = false) => renderToStaticMarkup(createElement(DepartmentMissionBanner, {
  department: data.snapshot.departments[0], currentRoleId: data.snapshot.departments[0].head.id,
  snapshot: data.snapshot, missionTrees: data.missionTrees, completedMissionTrees: data.completedMissionTrees,
  defaultExpanded, onSelectRole: noop,
}));
`;

let vite: ViteDevServer;
let harness: QueueRenderHarness;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "console-queue-and-patrol-virtual",
      resolveId(id) { return id === virtualId ? id : undefined; },
      load(id) { return id === virtualId ? harnessSource : undefined; },
    }],
  });
  harness = (await vite.ssrLoadModule(virtualId)) as QueueRenderHarness;
});

after(async () => {
  await vite?.close();
});

function buildQueueFixture() {
  const base = emptyHostSnapshot();
  const coId = base.company.id as CompanyId;
  const deptId = "dept-eng" as DepartmentId;
  const headId = "role-head" as RoleId;
  const spId = "role-fe" as RoleId;
  const segId = base.company.segmentId as SegmentId;
  const pick: ModelPick = { provider: "api", model: "gemini-3-flash", thinking: "medium", fast: false };
  const makeRole = (id: RoleId, kind: "head" | "specialist", title: string): RoleView => ({
    id, companyId: coId, departmentId: deptId, kind, status: "active", rev: 1, profileHead: (`ver-${id}`) as VersionId,
    profile: {
      id: (`ver-${id}`) as VersionId, roleId: id, kind, parentId: null, version: 1, authoredBy: "owner" as Id<"owner">,
      createdAt: 1000, title, responsibilities: ["推进项目"], persona: "克制清晰", modelRoute: pick,
      skillRefs: [], toolCaps: [], workspaceTemplate: "default", hireReason: "测试",
    },
  });
  const makeMission = (id: MissionId, title: string, controlState: Mission["controlState"], msgId: MessageId): Mission => ({
    id, depth: 0, companyId: coId, executiveRoleId: base.executive.id, sourceMessageId: msgId,
    title, goal: title, acceptance: [], hardConstraints: [], controlState, epoch: 1, rev: 1, resultArtifactId: null,
  });
  const mActive = makeMission("m-active" as MissionId, "支付重构", "active", "msg-1" as MessageId);
  const mQueued = makeMission("m-queued" as MissionId, "订单改版", "paused", "msg-2" as MessageId);
  const mPaused = makeMission("m-paused" as MissionId, "库存盘点", "paused", "msg-3" as MessageId);
  const queueEntry: MissionQueueEntry = {
    position: 1,
    waitingOnMissionId: mActive.id,
    waitingOnTitle: mActive.title,
    repoRoot: "/tmp/repo",
    queuedAt: 2000,
  };
  const makeMsg = (id: MessageId, content: string) => ({
    id, clientId: `c-${id}`, requestHash: `h-${id}`, segmentId: segId, ephemeral: false,
    replyToId: null, targetMissionId: null, targetEpoch: null, content, attachments: [], createdAt: 1000,
    executiveRoleVersionId: base.executive.profileHead, executiveModelSnapshot: pick,
  });
  const snapshot: ConsoleSnapshot = {
    ...base,
    departments: [{
      id: deptId, companyId: coId, name: "研发部", kind: "standing", charter: "工程研发",
      headRoleId: headId, missionId: mQueued.id, lifecycle: "active", rev: 1,
      head: makeRole(headId, "head", "研发组长"), specialists: [makeRole(spId, "specialist", "前端专员")],
      activeTasks: 1, liveRuns: 1, waiting: 0,
    }],
    missions: [mActive, mQueued, mPaused],
    messages: [makeMsg("msg-1" as MessageId, "支付重构"), makeMsg("msg-2" as MessageId, "订单改版"), makeMsg("msg-3" as MessageId, "库存盘点")],
    missionQueue: { [mQueued.id]: queueEntry },
  };
  const makeTree = (root: Mission): MissionTree => ({
    root, tasks: [], runs: [], outputs: [], approvals: [], artifacts: [],
    dependencies: [], unresolvedEffects: [], incidents: [], heartbeats: [], reviews: [], cursor: 1,
  });
  return { snapshot, mActive, mQueued, mPaused, queueEntry, makeTree };
}

test("1. classifySelfHealEvent & resolveExecutionHealthBadge cover 5 patrol/queue events without false owner_required", () => {
  const cases = [
    { kind: "mission.head_takeover", expectedKind: "head_assisted", expectedText: "巡检发现异常，已自动唤醒组长接管推进", lifecycle: true },
    { kind: "mission.brain_escalation", expectedKind: "head_assisted", expectedText: "组长推进受阻，已转交总控大脑统筹纠偏", lifecycle: true },
    { kind: "mission.queue_enqueued", expectedKind: "self_healing", expectedText: "同代码仓排队中，前序项目完成后自动启动", lifecycle: false },
    { kind: "mission.queue_promoted", expectedKind: "self_healing", expectedText: "前序项目已完成，已自动接力启动", lifecycle: true },
    { kind: "run.drain_forced", expectedKind: "self_healing", expectedText: "暂停收尾超时，系统已完成安全收口", lifecycle: false },
  ] as const;

  for (const item of cases) {
    const ev = { kind: item.kind, missionId: "m-1" as MissionId, at: 1000 };
    const signal = classifySelfHealEvent(ev);
    assert.ok(signal, item.kind);
    assert.equal(signal.kind, item.expectedKind);
    assert.equal(signal.summary, item.expectedText);
    assert.equal(formatSelfHealEventSummary(ev), item.expectedText);
    assert.doesNotMatch(signal.summary, /需老板拍板/);

    const badge = resolveExecutionHealthBadge({ missionState: "active", latestSignal: signal });
    assert.ok(badge, item.kind);
    assert.equal(badge.kind, item.expectedKind);
    assert.notEqual(badge.kind, "owner_required");
    assert.notEqual(badge.label, "需老板拍板");

    const updates = collectMissionLifecycleUpdates([ev]);
    if (item.lifecycle) assert.equal(updates["m-1"], item.expectedText);
    else assert.equal(updates["m-1"], undefined);
  }

  // mission.head_completed clears both signals and lifecycle updates as a terminal event
  const prevEvents = [
    { kind: "mission.head_takeover", missionId: "m-1" as MissionId },
    { kind: "mission.head_completed", missionId: "m-1" as MissionId },
  ];
  assert.equal(pickLatestSelfHealSignal(prevEvents), null);
  assert.equal(collectMissionSelfHealSignals(prevEvents)["m-1"], undefined);
  assert.equal(collectMissionLifecycleUpdates(prevEvents)["m-1"], undefined);
});

test("2. buildHostChatTimeline distinguishes repo-queued missions from manually paused missions", () => {
  const { snapshot, mActive, mQueued, mPaused, makeTree } = buildQueueFixture();
  const projected = projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [],
    missionTrees: { [mActive.id]: makeTree(mActive), [mQueued.id]: makeTree(mQueued), [mPaused.id]: makeTree(mPaused) },
    completedTrees: {}, messageResults: {},
  });

  assert.equal(
    projected.missionNotes[mQueued.id]?.latestUpdate,
    "同仓排队中（第 1 位），等「支付重构」完成后自动启动。",
  );
  assert.doesNotMatch(projected.missionNotes[mQueued.id]?.latestUpdate ?? "", /安全暂停/);
  assert.match(projected.missionNotes[mPaused.id]?.latestUpdate ?? "", /已按要求安全暂停/);
});

test("3. buildOwnerHeadlineSummary separates active+queued, queued-only, and manual-paused headlines", () => {
  const demo = createDefaultDemoProjection();
  const baseMission = demo.snapshot.missions[0]!;
  const mActive: Mission = { ...baseMission, id: "m-a" as MissionId, title: "前端改版", controlState: "active" };
  const mActive2: Mission = { ...baseMission, id: "m-a2" as MissionId, title: "接口联调", controlState: "active" };
  const mQ1: Mission = { ...baseMission, id: "m-q1" as MissionId, title: "文档收尾", controlState: "paused" };
  const mQ2: Mission = { ...baseMission, id: "m-q2" as MissionId, title: "性能复测", controlState: "paused" };
  const mManual: Mission = { ...baseMission, id: "m-p" as MissionId, title: "历史归档", controlState: "paused" };
  const qMap: Readonly<Record<string, MissionQueueEntry>> = {
    [mQ1.id]: { position: 1, waitingOnMissionId: mActive.id, waitingOnTitle: mActive.title, repoRoot: "/tmp/r", queuedAt: 1000 },
    [mQ2.id]: { position: 2, waitingOnMissionId: mActive.id, waitingOnTitle: mActive.title, repoRoot: "/tmp/r", queuedAt: 2000 },
  };
  const makeProj = (missions: readonly Mission[], missionQueue?: Readonly<Record<string, MissionQueueEntry>>): ConsoleProjection => ({
    ...demo, approvals: [], unresolvedEffects: [], scenes: {},
    snapshot: { ...demo.snapshot, missions, completedMissions: [], ...(missionQueue ? { missionQueue } : {}) },
  });
  const summarize = (data: ConsoleProjection) => buildOwnerHeadlineSummary({ data, chatApprovals: [], ownerEscalations: [] });

  const activePlusOneQueued = summarize(makeProj([mActive, mQ1], qMap));
  assert.equal(activePlusOneQueued.tone, "active");
  assert.equal(activePlusOneQueued.queuedMissionCount, 1);
  assert.equal(activePlusOneQueued.pausedMissionCount, 0);
  assert.equal(activePlusOneQueued.text, "正在推进「前端改版」，另有 1 项排队待自动接力");

  const multiActivePlusQueued = summarize(makeProj([mActive, mActive2, mQ1, mQ2], qMap));
  assert.equal(multiActivePlusQueued.text, "正在推进「前端改版」等 2 项工作，另有 2 项排队待自动接力");

  const queuedSingle = summarize(makeProj([mQ1], qMap));
  assert.equal(queuedSingle.tone, "active");
  assert.equal(queuedSingle.text, "「文档收尾」正在排队等待自动启动");
  assert.doesNotMatch(queuedSingle.text, /已暂停/);

  const queuedMulti = summarize(makeProj([mQ1, mQ2, mManual], qMap));
  assert.equal(queuedMulti.queuedMissionCount, 2);
  assert.equal(queuedMulti.pausedMissionCount, 1);
  assert.equal(queuedMulti.text, "「文档收尾」等 2 项工作正在排队等待自动启动");

  const manualOnly = summarize(makeProj([mManual], qMap));
  assert.equal(manualOnly.tone, "idle");
  assert.equal(manualOnly.pausedMissionCount, 1);
  assert.equal(manualOnly.queuedMissionCount, 0);
  assert.equal(manualOnly.text, "「历史归档」已暂停，需要时可恢复");

  for (const s of [activePlusOneQueued, multiActivePlusQueued, queuedSingle, queuedMulti, manualOnly]) {
    assert.doesNotMatch(s.text, /任务树|子任务|执行轮次|心跳|自愈|分支|\b[a-z]+\b|\d+\/\d+/i);
  }
});

test("4. GlobalMissionsBoard & DepartmentMissionBanner render queue labels distinct from manual pause", () => {
  const { snapshot, mActive, mQueued, mPaused, makeTree } = buildQueueFixture();
  const projected = projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [],
    missionTrees: { [mActive.id]: makeTree(mActive), [mQueued.id]: makeTree(mQueued), [mPaused.id]: makeTree(mPaused) },
    completedTrees: {}, messageResults: {},
  });

  const boardHtml = harness.renderGlobalBoard(projected);
  assert.match(boardHtml, /3 未结项/);
  assert.match(boardHtml, /data-global-mission-id="m-queued"[\s\S]*排队 #1/);
  assert.match(boardHtml, /同仓排队中：前序项目完成后会自动启动/);
  assert.match(boardHtml, /同仓排队中（第 1 位），等「支付重构」完成后自动启动/);
  assert.match(boardHtml, /aria-label="取消整个项目「订单改版」"/);
  assert.match(boardHtml, /data-global-mission-id="m-paused"[\s\S]*已暂停/);

  const collapsedBannerHtml = harness.renderDepartmentBanner(projected, false);
  assert.match(collapsedBannerHtml, /data-active-work-expanded="false"/);
  assert.match(collapsedBannerHtml, /1 项排队中/);
  assert.match(collapsedBannerHtml, /订单改版/);
  assert.match(collapsedBannerHtml, /排队 #1/);
  assert.doesNotMatch(collapsedBannerHtml, /data-active-work-details="true"/);

  const bannerHtml = harness.renderDepartmentBanner(projected, true);
  assert.match(bannerHtml, /data-dept-mission-id="m-queued"[\s\S]*排队 #1/);
  assert.doesNotMatch(bannerHtml, /data-dept-mission-id="m-queued"[\s\S]*tag-warn/);
});

test("5. host transport resumeAll skips queued missions and useConsoleApp formats queued resume/restore toasts", async () => {
  const { snapshot, mActive, mQueued, mPaused, makeTree } = buildQueueFixture();
  const resumedIds: string[] = [];
  const transport = createHostTransport(async (method, args) => {
    if (method !== "company_command") return { ok: true, value: null };
    const cmd = args?.command as { kind: string; missionId?: string };
    switch (cmd.kind) {
      case "console.snapshot": return { ok: true, value: snapshot };
      case "mission.tree": return { ok: true, value: makeTree(cmd.missionId === mActive.id ? mActive : cmd.missionId === mQueued.id ? mQueued : mPaused) };
      case "message.result":
        return { ok: true, value: { message: snapshot.messages[0], runs: [], outputs: [], missionId: null } };
      case "mission.resume":
        if (cmd.missionId) resumedIds.push(cmd.missionId);
        return { ok: true, value: null };
      case "artifact.list":
      case "company.scenes":
      case "events.after":
        return { ok: true, value: cmd.kind === "events.after" ? { events: [], nextCursor: 0, hasMore: false, watermark: 0 } : [] };
      default:
        return { ok: true, value: null };
    }
  });
  await transport.load();
  await transport.resumeAll();
  assert.deepEqual(resumedIds, [mPaused.id]);

  const hookSrc = readFileSync(join(consoleRoot, "src/state/useConsoleApp.ts"), "utf8");
  assert.match(hookSrc, /同仓有项目执行中，「\$\{mission\.title\}」已排在第 \$\{queued\.position\} 位，前单完成后会自动接力/);
  assert.match(hookSrc, /已恢复「\$\{mission\.title\}」，同仓有项目在前，已排在第 \$\{queued\.position\} 位等待自动接力/);
  assert.match(hookSrc, /已恢复工作，同仓其余项目已自动按序排队接力/);
});

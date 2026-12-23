import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, ConsoleSnapshot, DepartmentId, Id, IncidentId, MessageId, Mission, MissionId,
  MissionTree, ModelPick, RoleId, RoleView, RunId, SegmentId, Task, TaskId, VersionId,
} from "@pios/contracts";
import { formatRunFailureText } from "../apps/console/src/api/chat-format.ts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { mapErrorCodeToChinese } from "../apps/console/src/api/ipc-errors.ts";
import { buildRoleWorklog } from "../apps/console/src/api/role-worklog.ts";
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
  formatIncident,
} from "../apps/console/src/api/supervision-format.ts";
import {
  formatToolDetailText,
  formatToolDisplayName,
  sanitizeTraceText,
  summarizeToolTraces,
} from "../apps/console/src/api/tool-trace-format.ts";
import type { ConsoleProjection, MissionProgressNote, ToolTraceEntry } from "../apps/console/src/api/types.ts";
interface SelfHealRenderHarness {
  readonly createDemoTransport: () => import("../apps/console/src/api/types.ts").ConsoleTransport;
  readonly renderProgressCard: (props: Readonly<Record<string, unknown>>) => string;
  readonly renderGlobalBoard: (data: ConsoleProjection, props?: Readonly<Record<string, unknown>>) => string;
  readonly renderDepartmentBanner: (data: ConsoleProjection) => string;
  readonly clickCancel: (modal: unknown, choice: "暂不取消" | "确认取消整个项目", onConfirm: (id: MissionId) => void) => void;
  readonly renderActionDialogs: (data: ConsoleProjection, modal: unknown) => string;
  readonly clickRestore: (where: "card" | "board", data: ConsoleProjection, mission: Mission, fn: (id: MissionId) => void) => void;
  readonly renderRolePanel: (props: Readonly<Record<string, unknown>>) => string;
}
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-self-heal-status-harness.tsx";
const harnessSource = `
import { Children, createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
export { createDemoTransport } from "/src/api/demo-transport.ts";
import { aggregateRoleSupervision } from "/src/api/supervision-format.ts";
import { ChatMissionProgressCard } from "/src/components/ChatMissionProgressCard.tsx";
import { GlobalMissionsBoard } from "/src/components/GlobalMissionsBoard.tsx";
import { RoleSupervisionPanel } from "/src/components/SupervisionStrip.tsx";
import { ActionDialogs, CancelMissionDialogBody } from "/src/components/ActionDialogs.tsx";
import { DepartmentMissionBanner } from "/src/components/DepartmentMissionBanner.tsx";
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
export const renderGlobalBoard = (data, props) => {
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
    ...props,
  }));
};
export const renderDepartmentBanner = (data) => renderToStaticMarkup(createElement(DepartmentMissionBanner, {
  snapshot: data.snapshot, department: data.snapshot.departments[0], missionTrees: data.missionTrees,
  completedMissionTrees: data.completedMissionTrees, onSelectRole: noop,
}));
export const renderActionDialogs = (data, modal) => renderToStaticMarkup(createElement(ActionDialogs, {
  data, modal, isDemo: false, drawerOpen: false,
}));
function getButton(nodes, attr, id) {
  for (const node of Children.toArray(nodes)) {
    if (!isValidElement(node)) continue;
    if (node.type === "button" && node.props[attr] === id) return node;
    const nested = getButton(node.props.children, attr, id);
    if (nested) return nested;
  }
}
export function clickCancel(modal, choice, onConfirm) {
  getButton(CancelMissionDialogBody({ modal, onConfirm, onDismiss: noop }), "children", choice).props.onClick();
}
export function clickRestore(where, data, mission, onRestoreMission) {
  const row = where === "board" ? GlobalMissionsBoard({ data, onRestoreMission })
    : ChatMissionProgressCard({ mission, channels: [], onRestoreMission });
  const button = getButton(row, where === "board" ? "data-global-mission-restore" : "data-restore-mission", mission.id);
  if (!button || button.props.disabled) throw new Error("Expected enabled restore button");
  button.props.onClick();
}
export const renderRolePanel = (props) =>
  renderToStaticMarkup(createElement(RoleSupervisionPanel, {
    roleKind: "head",
    roleSummary: null,
    missionSummary: null,
    ...props,
  }));
`;
test("A2: replaced F2 is history and zero runs are not shown as active", () => {
  const { snapshot, mission, tree, dept, missionId } = buildFixture();
  const template = Object.values(createDefaultDemoProjection().missionTrees).flatMap(t => t.tasks)[0]!;
  const leader: Task = { ...template, id: "leader" as TaskId, missionId, departmentId: dept.id,
    ownerRoleId: dept.head.id, effectiveOwnerRoleId: dept.head.id, depth: 1, parentTaskId: null, state: "queued" };
  const specialist = dept.specialists[0]!;
  const tasks: Task[] = [leader, ...["F2a", "F2b", "F3", "F4", "F5", "F6", "F7", "F8", "旧 F2"].map((title): Task => ({
    ...leader, id: title as TaskId, parentTaskId: leader.id, depth: 2, spec: { ...leader.spec, title },
    ownerRoleId: specialist.id, effectiveOwnerRoleId: specialist.id, state: title === "旧 F2" ? "cancelled" : "passed",
  }))];
  const missionTrees = { [missionId]: { ...tree, tasks } };
  const nextSnapshot = { ...snapshot, tasks, running: [] };
  const data = { ...createDefaultDemoProjection(), snapshot: nextSnapshot, missionTrees };
  const supervision = buildMissionSupervisionSummary(missionTrees[missionId]!, new Map());
  const card = harness.renderProgressCard({ mission, dept, supervision });
  assert.match(card, /未结项 · 8\/8/);
  assert.doesNotMatch(card, /8\/9|排队中/);
  assert.match(card, /<details[^>]+data-cancelled-tasks-disclosure[\s\S]*旧 F2[\s\S]*<\/details>/);
  const board = harness.renderGlobalBoard(data);
  assert.match(board, /未结项 · 8\/8/);
  assert.doesNotMatch(board, /8\/9|进行中|is-live/);
  assert.doesNotMatch(harness.renderDepartmentBanner(data), /旧 F2/);
  const opts = { snapshot: nextSnapshot, department: dept, missionTrees, streams: [], toolTraces: [] };
  assert.match(buildRoleWorklog({ ...opts, role: dept.head }).activeTasks[0]?.liveStatus?.headline ?? "", /等待组长复核/);
  const specialistLog = buildRoleWorklog({ ...opts, role: specialist });
  assert.equal(specialistLog.activeTasks.length, 0);
  assert.ok(specialistLog.tasks.some(t => t.taskId === "旧 F2" && t.state === "cancelled"));
});
test("A3: whole-project cancellation is wired only through explicit confirmation at the current epoch", () => {
  const data = createDefaultDemoProjection();
  const mission = data.snapshot.missions[0]!;
  assert.doesNotMatch(harness.renderActionDialogs(data, null), /data-confirm-cancel-mission/);
  const modal = { kind: "cancelMission", missionId: mission.id, expectedEpoch: mission.epoch, title: mission.title };
  const html = harness.renderActionDialogs(data, modal);
  assert.match(html, /取消整个项目.*并非取消单个子任务/);
  assert.match(html, /<button[^>]*auto[fF]ocus[^>]*>暂不取消/);
  assert.match(html, /data-confirm-cancel-mission="[^"]+">确认取消整个项目/);
  assert.match(mapErrorCodeToChinese("confirmation_required"), /整个项目.*二次确认/);
  const source = (file: string) => readFileSync(join(consoleRoot, "src", file), "utf8");
  const app = source("App.tsx");
  assert.equal(app.match(/onCancelMission=\{app\.requestCancelMission\}/g)?.length, 2);
  assert.equal(app.match(/app\.cancelMission\(/g)?.length, 1);
  assert.match(app, /onConfirmCancelMission=\{id => void app\.cancelMission\(id\)\}/);
  const dispatched: MissionId[] = [];
  const confirm = (id: MissionId) => { dispatched.push(id); };
  harness.clickCancel(modal, "暂不取消", confirm);
  assert.deepEqual(dispatched, []);
  harness.clickCancel(modal, "确认取消整个项目", confirm);
  assert.deepEqual(dispatched, [mission.id]);
  const state = source("state/useConsoleApp.ts");
  assert.match(state, /modal\?\.kind !== "cancelMission" \|\| modal\.missionId !== missionId/);
  assert.match(state, /mission\?\.epoch !== modal\.expectedEpoch[\s\S]*transport\.cancelMission\(missionId, modal\.expectedEpoch\)/);
});
test("A4: both restore buttons dispatch mission.restore and preserve the task and run history", async () => {
  for (const where of ["card", "board"] as const) {
    const transport = harness.createDemoTransport();
    const data = await transport.dispatch({ kind: "console.snapshot" });
    const mission = data.snapshot.missions.find(m => m.controlState === "active" && data.missionTrees[m.id])!;
    const originalTree = data.missionTrees[mission.id]!;
    const oldTask = originalTree.tasks.find(t => t.state !== "passed")!;
    const tasks = originalTree.tasks.map(t => t.id === oldTask.id ? { ...t, state: "cancelled" as const } : t);
    Object.assign(originalTree, { tasks });
    await assert.rejects(transport.cancelMission!(oldTask.id as string as MissionId, mission.epoch), { code: "bad_request" });
    assert.equal((await transport.dispatch({ kind: "console.snapshot" })).snapshot.missions.find(m => m.id === mission.id)?.controlState, "active");
    const cancelled = await transport.cancelMission!(mission.id, mission.epoch);
    const root = cancelled.snapshot.completedMissions?.find(m => m.id === mission.id)!;
    assert.equal(root.controlState, "cancelled");
    await assert.rejects(transport.restoreMission!(root.id, mission.epoch), { code: "stale_version" });
    let restore: Promise<ConsoleProjection> | undefined;
    const dispatch = transport.dispatch.bind(transport);
    const commands: unknown[] = [];
    transport.dispatch = async cmd => { commands.push(cmd); return dispatch(cmd); };
    harness.clickRestore(where, cancelled, root, id => { restore = transport.restoreMission!(id, root.epoch, "误点取消"); });
    assert.deepEqual(commands, [{ kind: "mission.restore", missionId: root.id, expectedEpoch: root.epoch, note: "误点取消" }]);
    const restored = await restore!;
    const restoredTree = restored.missionTrees[root.id]!;
    assert.equal(restoredTree.root.controlState, "active");
    assert.equal(restoredTree.root.epoch, root.epoch + 1);
    assert.deepEqual(restoredTree.tasks.map(t => t.state), tasks.map(t => t.state === "running" ? "queued" : t.state));
    assert.deepEqual(restoredTree.runs, originalTree.runs);
    assert.deepEqual(restoredTree.artifacts, originalTree.artifacts);
    assert.deepEqual(restoredTree.reviews, originalTree.reviews);
    const unresolved = { missionId: root.id, missionTitle: root.title, missionEpoch: root.epoch,
      runId: "unknown-run" as RunId, effects: ["unknown"] };
    const card = harness.renderProgressCard({ mission: root, hasUnresolved: true, onRestoreMission() {} });
    const board = harness.renderGlobalBoard({ ...cancelled, unresolvedEffects: [unresolved] }, { onRestoreMission() {} });
    assert.match(card, /<button(?=[^>]*disabled)[^>]*data-restore-mission=/);
    assert.match(board, /<button(?=[^>]*disabled)[^>]*data-global-mission-restore=/);
  }
});
test("A4: only the project restore event clears cancellation and a later cancellation wins", () => {
  const missionId = "m-1" as MissionId;
  const cancel = { kind: "mission.cancelled", missionId };
  const restore = { kind: "mission.restored", missionId };
  const task = { kind: "task.restored", missionId };
  const obsolete = { kind: "task.cancelled", missionId, payload: { reason: "superseded" } };
  assert.match(formatSelfHealEventSummary(restore) ?? "", /项目.*恢复/);
  assert.match(formatSelfHealEventSummary(task) ?? "", /恢复.*子任务/);
  assert.match(formatSelfHealEventSummary(obsolete) ?? "", /取代.*过期子任务/);
  assert.equal(formatSelfHealEventSummary({ ...obsolete, payload: { reason: "manual" } }), null);
  assert.deepEqual(collectMissionSelfHealSignals([cancel, task, obsolete]), {});
  assert.equal(collectMissionSelfHealSignals([cancel, restore, task])[missionId]?.eventKind, restore.kind);
  const latestSignal = classifySelfHealEvent(restore);
  assert.equal(resolveExecutionHealthBadge({ missionState: "cancelled", latestSignal })?.kind, "self_healing");
  assert.equal(resolveExecutionHealthBadge({ missionState: "cancelled", latestSignal, recentEvents: [restore, cancel] }), null);
});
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
    callId: "c-1", runId: "run-1" as RunId, attempt: 1, roleId: "role-head" as RoleId,
    messageId: null, missionId: "m-1" as MissionId, tool: "pi.team.retry_task",
    argsSummary: "task-1", status: "running", startedAt: 1000,
  }];
  assert.equal(summarizeToolTraces(traces).headline, "正在组长重试子任务 · 第 1 步");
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
    { event: { kind: "run.self_heal_exhausted", payload: { escalateTo: "owner" } }, expectedKind: "owner_required", match: /需老板拍板/ },
    { event: { kind: "run.self_heal_exhausted", payload: { escalateTo: "head", tier: "L1" } }, expectedKind: "head_assisted", match: /已转交组长处理/ },
    { event: { kind: "run.self_heal_exhausted", payload: { escalateTo: "executive", tier: "L0" } }, expectedKind: "head_assisted", match: /已转交上级处理/ },
    { event: { kind: "run.self_heal_exhausted", payload: { tier: "L1" } }, expectedKind: "head_assisted", match: /已转交上级处理/ },
    { event: { kind: "run.self_heal_exhausted" }, expectedKind: "head_assisted", match: /已转交上级处理/ },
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
      if (item.expectedKind !== "owner_required") assert.doesNotMatch(summary, /需老板拍板/);
    }
  }
  assert.match(formatRunFailureText("missing_delivery"), /尚未提交正式交付/);
  assert.match(formatRunFailureText("self_heal_exhausted"), /需你拍板/);
});
test("3. resolveExecutionHealthBadge enforces strict priority, stale signal clearing and authoritative owner count", () => {
  const selfHealSig = classifySelfHealEvent({ kind: "run.self_heal_scheduled", payload: { attempt: 1 } });
  const headSig = classifySelfHealEvent({ kind: "task.reopened" });
  const exhaustedOwnerSig = classifySelfHealEvent({ kind: "run.self_heal_exhausted", payload: { escalateTo: "owner" } });
  const exhaustedExecSig = classifySelfHealEvent({ kind: "run.self_heal_exhausted", payload: { escalateTo: "executive" } });
  const exhaustedHeadSig = classifySelfHealEvent({ kind: "run.self_heal_exhausted", payload: { escalateTo: "head" } });
  assert.ok(selfHealSig && headSig && exhaustedOwnerSig && exhaustedExecSig && exhaustedHeadSig);
  assert.equal(resolveExecutionHealthBadge({ missionState: "active" }), null);
  const pickBadge = (b: ExecutionHealthBadge | null) => (b ? { kind: b.kind, label: b.label, tone: b.tone } : null);
  assert.deepEqual(pickBadge(resolveExecutionHealthBadge({ missionState: "active", latestSignal: headSig })),
    { kind: "head_assisted", label: "组长已自助推进", tone: "neutral" });
  assert.deepEqual(pickBadge(resolveExecutionHealthBadge({ missionState: "active", latestSignal: selfHealSig })),
    { kind: "self_healing", label: "自动自愈中", tone: "accent" });
  assert.deepEqual(pickBadge(resolveExecutionHealthBadge({ missionState: "active", ownerEscalatedCount: 1, latestSignal: selfHealSig })),
    { kind: "owner_required", label: "需老板拍板", tone: "danger" });
  // Exhausted with escalateTo=owner falls back to 需老板拍板 when ownerEscalatedCount is unknown; executive/head never do
  assert.deepEqual(pickBadge(resolveExecutionHealthBadge({ missionState: "active", latestSignal: exhaustedOwnerSig })),
    { kind: "owner_required", label: "需老板拍板", tone: "danger" });
  assert.deepEqual(pickBadge(resolveExecutionHealthBadge({ missionState: "active", latestSignal: exhaustedExecSig })),
    { kind: "head_assisted", label: "组长已自助推进", tone: "neutral" });
  assert.deepEqual(pickBadge(resolveExecutionHealthBadge({ missionState: "active", latestSignal: exhaustedHeadSig })),
    { kind: "head_assisted", label: "组长已自助推进", tone: "neutral" });
  // Authoritative ownerEscalatedCount === 0 with no unresolved effects suppresses stale owner_required badge
  assert.equal(resolveExecutionHealthBadge({
    missionState: "active", ownerEscalatedCount: 0, hasUnresolved: false, latestSignal: exhaustedOwnerSig,
  }), null);
  assert.equal(resolveExecutionHealthBadge({ missionState: "active", ownerEscalatedCount: 0, latestSignal: exhaustedOwnerSig }), null);
  assert.equal(resolveExecutionHealthBadge({ missionState: "paused", ownerEscalatedCount: 1, latestSignal: exhaustedOwnerSig })?.label, "需老板拍板");
  for (const state of ["paused", "completed", "cancelled"]) {
    assert.equal(resolveExecutionHealthBadge({ missionState: state, ownerEscalatedCount: 0, hasUnresolved: true })?.label, "需老板拍板");
  }
  // Unresolved unknown effects is top priority even if paused or cancelled
  const unresolvedBadge = resolveExecutionHealthBadge({ missionState: "cancelled", hasUnresolved: true, latestSignal: selfHealSig });
  assert.deepEqual(pickBadge(unresolvedBadge), { kind: "owner_required", label: "需老板拍板", tone: "danger" });
  // Completed / cancelled / paused without unresolved effects never false-positive
  assert.equal(resolveExecutionHealthBadge({ missionState: "completed", latestSignal: selfHealSig }), null);
  assert.equal(resolveExecutionHealthBadge({ missionState: "cancelled", latestSignal: headSig }), null);
  assert.equal(resolveExecutionHealthBadge({ missionState: "completed", ownerEscalatedCount: 1 }), null);
  assert.equal(resolveExecutionHealthBadge({ missionState: "paused", latestSignal: selfHealSig }), null);
  // Event stream settling: recovery/closure events clear both self_healing and owner_required
  const ownerEvt = { kind: "run.self_heal_exhausted", missionId: "m-1", payload: { escalateTo: "owner" } };
  for (const clearEvt of [
    { kind: "incident.resolved", missionId: "m-1", payload: { by: "owner" } },
    { kind: "task.retried", missionId: "m-1", payload: { by: "system" } },
    { kind: "task.cancelled", missionId: "m-1" },
    { kind: "run.succeeded", missionId: "m-1" },
    { kind: "task.passed", missionId: "m-1" },
    { kind: "artifact.approved", missionId: "m-1" },
  ]) {
    assert.equal(pickLatestSelfHealSignal([ownerEvt, clearEvt]), null, `pickLatest clears owner_required on ${clearEvt.kind}`);
    assert.equal(pickLatestSelfHealSignal([{ kind: "run.self_heal_scheduled" }, clearEvt]), null, `clears self_healing on ${clearEvt.kind}`);
    assert.equal(collectMissionSelfHealSignals([ownerEvt, clearEvt])["m-1"], undefined, `collect clears on ${clearEvt.kind}`);
  }
  assert.equal(pickLatestSelfHealSignal([ownerEvt, { kind: "incident.resolved", payload: { by: "head" } }])?.kind, "head_assisted");
  assert.equal(pickLatestSelfHealSignal([{ kind: "task.reopened" }, { kind: "mission.completed" }]), null);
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
    id, companyId: coId, departmentId: deptId, kind, status: "active", rev: 1, profileHead: (`ver-${id}`) as VersionId,
    profile: {
      id: (`ver-${id}`) as VersionId, roleId: id, kind, parentId: null, version: 1, authoredBy: "owner" as Id<"owner">,
      createdAt: 1000, title, responsibilities: ["推进项目"], persona: "克制清晰", modelRoute: pick,
      skillRefs: [], toolCaps: [], workspaceTemplate: "default", hireReason: "测试",
    },
  });
  const mission: Mission = {
    id: missionId, depth: 0, companyId: coId, executiveRoleId: base.executive.id, sourceMessageId: msgId,
    title: "自愈底座前端验证", goal: "验证极简胶囊", acceptance: [], hardConstraints: [], controlState, epoch: 1, rev: 1,
    resultArtifactId: null,
  };
  const snapshot: ConsoleSnapshot = {
    ...base,
    departments: [{
      id: deptId, companyId: coId, name: "研发部", kind: "standing" as const, charter: "工程研发", headRoleId: headId,
      missionId: null, lifecycle: "active" as const, rev: 1, head: makeRole(headId, "head", "研发组长"),
      specialists: [makeRole(spId, "specialist", "前端专员")], activeTasks: 1, liveRuns: 1, waiting: 0,
    }],
    missions: [mission],
    messages: [{
      id: msgId, clientId: "c-1", requestHash: "hash-1", segmentId: segId, ephemeral: false, replyToId: null,
      targetMissionId: null, targetEpoch: null, content: "推进项目", attachments: [], createdAt: 1000,
      executiveRoleVersionId: base.executive.profileHead, executiveModelSnapshot: pick,
    }],
  };
  const tree: MissionTree = {
    root: mission, tasks: [], runs: [], outputs: [], approvals: [], artifacts: [],
    dependencies: [], unresolvedEffects: [], incidents: [], heartbeats: [], reviews: [], cursor: 1,
  };
  return { snapshot, mission, tree, dept: snapshot.departments[0]!, headId, spId, missionId };
}

test("4. host-projection, ChatMissionProgressCard, GlobalMissionsBoard, and RoleSupervisionPanel render minimal health tags cleanly", () => {
  const { snapshot, mission, tree, dept, headId, missionId } = buildFixture("active");
  const projBase = {
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [], completedTrees: {}, messageResults: {},
  };

  // (a) Self-healing event projected via host-projection
  const healingProj = projectHostSnapshot({
    ...projBase, missionTrees: { [missionId]: tree },
    recentEvents: [{ kind: "task.cancelled", missionId, payload: { reason: "superseded" } },
      { kind: "mission.ghost_wakeup", missionId, at: 2000 }],
  });
  const healingNote = healingProj.missionNotes[missionId];
  assert.match(healingNote?.latestUpdate ?? "", /取代.*过期子任务/);
  assert.equal(healingNote?.executionHealth?.kind, "self_healing");
  assert.equal(healingNote?.executionHealth?.label, "自动自愈中");
  const cardHealHtml = harness.renderProgressCard({ mission, dept, note: healingNote, supervision: null });
  assert.match(cardHealHtml, /data-execution-health="self_healing"/);
  assert.match(cardHealHtml, /tag-accent/);
  assert.match(cardHealHtml, /自动自愈中/);
  const boardHealHtml = harness.renderGlobalBoard(healingProj);
  assert.match(boardHealHtml, /data-execution-health="self_healing"/);
  assert.match(boardHealHtml, /自动自愈中/);

  // (b) Head-assisted event renders neutral badge
  const headProj = projectHostSnapshot({
    ...projBase, missionTrees: { [missionId]: tree },
    recentEvents: [{ kind: "scope.auto_approved", missionId, at: 3000 }],
  });
  const cardHeadHtml = harness.renderProgressCard({ mission, dept, note: headProj.missionNotes[missionId], supervision: null });
  assert.match(cardHeadHtml, /data-execution-health="head_assisted"/);
  assert.match(cardHeadHtml, /组长已自助推进/);
  assert.doesNotMatch(cardHeadHtml, /tag-danger/);

  // (b2) Loaded tree with zero owner incidents suppresses stale owner_required; unloaded tree keeps owner fallback
  const staleOwnerEvt = [{ kind: "run.self_heal_exhausted", missionId, at: 3500, payload: { escalateTo: "owner" } }];
  const loadedCleanProj = projectHostSnapshot({ ...projBase, missionTrees: { [missionId]: tree }, recentEvents: staleOwnerEvt });
  assert.equal(loadedCleanProj.missionNotes[missionId]?.executionHealth, undefined);
  assert.equal(loadedCleanProj.missionNotes[missionId]?.selfHealSignal, undefined);
  const unloadedOwnerProj = projectHostSnapshot({ ...projBase, missionTrees: {}, recentEvents: staleOwnerEvt });
  assert.equal(unloadedOwnerProj.missionNotes[missionId]?.executionHealth?.kind, "owner_required");
  const unloadedExecProj = projectHostSnapshot({
    ...projBase, missionTrees: {},
    recentEvents: [{ kind: "run.self_heal_exhausted", missionId, at: 3600, payload: { escalateTo: "executive" } }],
  });
  assert.equal(unloadedExecProj.missionNotes[missionId]?.executionHealth?.kind, "head_assisted");

  // (c) Owner-escalated incident renders 需老板拍板 in card header while preserving IncidentRow 需老板关注
  const ownerTree: MissionTree = {
    ...tree,
    incidents: [{
      id: "inc-owner-1" as IncidentId, missionId, taskId: "task-1" as TaskId, runId: "run-1" as RunId,
      ownerRoleId: headId, supervisorRoleId: null, severity: "error", kind: "unknown_effects",
      failureKey: "unknown_effects", detail: {}, state: "escalated", escalatedTo: "owner",
      createdAt: 4000, updatedAt: 4000, resolvedAt: null, resolutionNote: "需老板核实外部写入结果",
    }],
  };
  const supSummary = buildMissionSupervisionSummary(ownerTree, new Map([[headId, "研发组长"]]));
  const ownerNote: MissionProgressNote = {
    missionId, latestUpdate: "当前有 1 个执行步骤正在推进中。", updatedAt: "10:30", gmSnapshotLabel: "派司",
    selfHealSignal: classifySelfHealEvent({ kind: "run.self_heal_scheduled" }),
  };
  const cardOwnerHtml = harness.renderProgressCard({ mission, dept, note: ownerNote, supervision: supSummary });
  assert.match(cardOwnerHtml, /data-execution-health="owner_required"/);
  assert.match(cardOwnerHtml, /data-mission-incident-count="1"/);
  assert.match(cardOwnerHtml, /需老板拍板/);
  assert.match(cardOwnerHtml, /需老板关注/);
  assert.doesNotMatch(cardOwnerHtml, /自动自愈中/);
  // Merged technical incident occurrences count displays naturally without noise for count === 1
  const mergedInc = formatIncident({ ...ownerTree.incidents[0]!, kind: "timeout", failureKey: null, detail: { occurrences: 3 } },
    new Map([[headId, "研发组长"]]));
  assert.match(mergedInc.summaryText, /累计发生 3 次/);
  const singleInc = formatIncident({ ...ownerTree.incidents[0]!, kind: "timeout", failureKey: null, detail: { occurrences: 1 } },
    new Map([[headId, "研发组长"]]));
  assert.doesNotMatch(singleInc.summaryText, /累计发生/);

  // (d) Normal mission renders zero extra health badges
  assert.doesNotMatch(harness.renderGlobalBoard(createDefaultDemoProjection()), /data-execution-health=/);

  // (e) RoleSupervisionPanel renders optional ExecutionHealthTag cleanly
  const badge: ExecutionHealthBadge = {
    kind: "head_assisted", label: "组长已自助推进", tone: "neutral", detail: "组长已关闭软故障工单并恢复推进",
  };
  const rolePanelHtml = harness.renderRolePanel({ healthBadge: badge });
  assert.match(rolePanelHtml, /data-execution-health="head_assisted"/);
  assert.match(rolePanelHtml, /组长已自助推进/);
  assert.ok(aggregateRoleSupervision({ [missionId]: ownerTree }, new Map([[headId, "研发组长"]])).ownerEscalatedIncidents.length === 1);
});

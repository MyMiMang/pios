import type {
  ArtifactId, ArtifactSummary, ConsoleSnapshot, DepartmentView, Mission, MissionId,
  MissionTree, RoleId, RoleView, Run, RunHeartbeatRecord, RunId, RunOutput, RunPhase,
  Task, TaskId,
} from "@pios/contracts";
import { formatRunFailureText, isCancelledRun } from "./chat-format.ts";
import {
  resolveRunContinuationNotice,
  type ContextContinuationEventLike,
} from "./context-continuation-format.ts";
import {
  buildRoleNameMap, formatHeartbeat, formatIncident, formatRunPhaseLabel,
  formatTaskStateLabel, getEffectiveTaskOwnerRoleId, isTaskReassigned,
  resolveEffectiveTaskOwner, type FormattedHeartbeat, type FormattedIncident,
  type HeartbeatTone,
} from "./supervision-format.ts";
import { formatToolDetailText, formatToolDisplayName, sanitizeTraceText } from "./tool-trace-format.ts";
import type { StreamDraft, ToolTraceEntry } from "./types.ts";

export type RoleWorklogLivePhase = RunPhase | "queued";

export interface RoleWorklogLiveStatus {
  readonly phase: RoleWorklogLivePhase;
  readonly phaseLabel: string;
  readonly headline: string;
  readonly detail: string | null;
  readonly tone: HeartbeatTone;
  readonly updatedAt: number | null;
  readonly heartbeat: FormattedHeartbeat | null;
  readonly liveStreamText: string | null;
  readonly activeRunId: RunId | null;
}

export interface RoleWorklogChildTaskSummary {
  readonly taskId: TaskId;
  readonly roleId: RoleId;
  readonly roleTitle: string;
  readonly title: string;
  readonly state: Task["state"];
  readonly stateLabel: string;
  readonly isRunning: boolean;
  readonly heartbeatLabel: string | null;
}

export interface RoleWorklogAcceptanceItem {
  readonly id: string;
  readonly requirement: string;
  readonly check: string;
}

export interface RoleWorklogRunSummary {
  readonly runId: RunId;
  readonly attempt: number;
  readonly state: Run["state"];
  readonly stateLabel: string;
  readonly createdAt: number;
  readonly outputText: string | null;
  readonly outputCreatedAt: number | null;
  readonly failureText: string | null;
  readonly continuationText?: string | null;
}

export interface RoleWorklogReviewEntry {
  readonly taskId: TaskId;
  readonly targetRev: number;
  readonly decision: "pass" | "return";
  readonly decisionLabel: string;
  readonly note: string;
  readonly artifactId: ArtifactId | null;
  readonly createdAt: number;
}

export interface RoleWorklogArtifactItem {
  readonly id: ArtifactId;
  readonly missionId: MissionId;
  readonly taskId: TaskId | null;
  readonly title: string;
  readonly version: number;
  readonly kind: ArtifactSummary["kind"];
  readonly kindLabel: string;
  readonly verificationLevel: ArtifactSummary["verificationLevel"];
  readonly verificationLabel: string;
  readonly createdAt: number;
}

export interface RoleWorklogReassignmentInfo {
  readonly originalRoleId: RoleId;
  readonly originalRoleName: string;
  readonly note: string | null;
  readonly updatedAt: number | null;
}

export interface RoleWorklogTaskItem {
  readonly taskId: TaskId;
  readonly missionId: MissionId;
  readonly missionTitle: string;
  readonly missionGoal: string;
  readonly missionControlState: Mission["controlState"];
  readonly missionControlLabel: string;
  readonly taskTitle: string;
  readonly state: Task["state"];
  readonly stateLabel: string;
  readonly rev: number;
  readonly depth: 1 | 2;
  readonly isActive: boolean;
  readonly isLive: boolean;
  readonly instructions: string;
  readonly hardConstraints: readonly string[];
  readonly acceptance: readonly RoleWorklogAcceptanceItem[];
  readonly reviewNote: string | null;
  readonly reassignment: RoleWorklogReassignmentInfo | null;
  readonly childTasks: readonly RoleWorklogChildTaskSummary[];
  readonly liveStatus: RoleWorklogLiveStatus | null;
  readonly traces: readonly ToolTraceEntry[];
  readonly hasRunningTrace: boolean;
  readonly runSummaries: readonly RoleWorklogRunSummary[];
  readonly reviews: readonly RoleWorklogReviewEntry[];
  readonly incidents: readonly FormattedIncident[];
  readonly artifacts: readonly RoleWorklogArtifactItem[];
  readonly latestActivityAt: number;
}

export interface RoleWorklogOrphanStream {
  readonly key: string;
  readonly runId: RunId;
  readonly missionId: MissionId | null;
  readonly missionTitle: string | null;
  readonly text: string;
}

export interface RoleWorklogModel {
  readonly roleId: RoleId;
  readonly tasks: readonly RoleWorklogTaskItem[];
  readonly activeTasks: readonly RoleWorklogTaskItem[];
  readonly pastTasks: readonly RoleWorklogTaskItem[];
  readonly orphanLiveStreams: readonly RoleWorklogOrphanStream[];
  readonly orphanTraces: readonly ToolTraceEntry[];
  readonly hasContent: boolean;
}

export interface BuildRoleWorklogInput {
  readonly role: RoleView;
  readonly department?: DepartmentView | null | undefined;
  readonly snapshot: ConsoleSnapshot;
  readonly missionTrees?: Readonly<Record<string, MissionTree>> | undefined;
  readonly completedMissionTrees?: Readonly<Record<string, MissionTree>> | undefined;
  readonly streams: readonly StreamDraft[];
  readonly toolTraces: readonly ToolTraceEntry[];
  readonly recentEvents?: readonly ContextContinuationEventLike[] | undefined;
}

const TASK_RANK: Readonly<Record<Task["state"], number>> = {
  running: 0, review: 1, returned: 2, queued: 3, failed: 4, passed: 5, cancelled: 6,
};
const RUN_RANK: Readonly<Record<Run["state"], number>> = {
  running: 0, waiting_approval: 1, draining: 2, queued: 3, paused: 4, succeeded: 5, failed: 6, cancelled: 7,
};
const ACTIVE_RUNS: ReadonlySet<Run["state"]> = new Set(["running", "queued", "waiting_approval", "draining"]);
const TERMINAL_RUNS: ReadonlySet<Run["state"]> = new Set(["succeeded", "failed", "cancelled", "paused"]);
const TERMINAL_TASKS: ReadonlySet<Task["state"]> = new Set(["passed", "failed", "cancelled"]);
const MISSION_CTRL_LABELS: Readonly<Record<Mission["controlState"], string>> = {
  active: "推进中", pausing: "正在停下", paused: "已暂停", completed: "已完成", cancelled: "已取消",
};
const RUN_LABELS: Readonly<Record<Run["state"], string>> = {
  queued: "排队中", running: "执行中", waiting_approval: "待确认", draining: "收尾中",
  succeeded: "已完成", failed: "执行失败", paused: "已暂停", cancelled: "已取消",
};
const VERIFY_LABELS: Readonly<Record<ArtifactSummary["verificationLevel"], string>> = {
  owner_accepted: "老板已确认", peer_reviewed: "已复核", checked: "已检查", unverified: "待复核",
};

function mergeConstraints(a: readonly string[], b: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...a, ...b]) {
    const clean = raw.trim();
    if (clean && !seen.has(clean)) { seen.add(clean); out.push(clean); }
  }
  return out;
}

function buildMissionIndex(
  snapshot: ConsoleSnapshot,
  missionTrees: Readonly<Record<string, MissionTree>> | undefined,
  completedMissionTrees: Readonly<Record<string, MissionTree>> | undefined,
) {
  const missionById = new Map<MissionId, Mission>();
  const treeByMissionId = new Map<MissionId, MissionTree>();
  for (const src of [completedMissionTrees, missionTrees]) {
    if (!src) continue;
    for (const tree of Object.values(src)) {
      treeByMissionId.set(tree.root.id, tree);
      missionById.set(tree.root.id, tree.root);
    }
  }
  for (const m of snapshot.completedMissions ?? []) if (!missionById.has(m.id)) missionById.set(m.id, m);
  for (const m of snapshot.missions) missionById.set(m.id, m);
  return { missionById, treeByMissionId };
}

function pickActiveRun(runs: readonly Run[]): Run | null {
  let best: Run | null = null;
  for (const run of runs) {
    if (!ACTIVE_RUNS.has(run.state)) continue;
    if (!best || RUN_RANK[run.state] < RUN_RANK[best.state]
      || (RUN_RANK[run.state] === RUN_RANK[best.state] && run.createdAt > best.createdAt)) {
      best = run;
    }
  }
  return best;
}

function pickHeartbeat(
  task: Task,
  roleId: RoleId,
  heartbeats: readonly RunHeartbeatRecord[],
  runById: ReadonlyMap<RunId, Run>,
  roleNames: Readonly<Record<string, string>>,
): FormattedHeartbeat | null {
  let best: RunHeartbeatRecord | null = null;
  let bestExact = false;
  for (const hb of heartbeats) {
    if (hb.roleId !== roleId) continue;
    const exact = hb.taskId === task.id;
    if (!exact && !(hb.taskId === null && hb.missionId === task.missionId)) continue;
    const run = runById.get(hb.runId);
    if ((run && TERMINAL_RUNS.has(run.state)) || (!run && TERMINAL_TASKS.has(task.state))) continue;
    if (!best || (exact && !bestExact)
      || (exact === bestExact && Math.max(hb.updatedAt, hb.lastHeartbeatAt) >= Math.max(best.updatedAt, best.lastHeartbeatAt))) {
      best = hb;
      bestExact = exact;
    }
  }
  if (!best) return null;
  const formatted = formatHeartbeat(best, roleNames);
  if (formatted.phase === "tool" && formatted.detail) {
    const translated = formatToolDetailText(formatted.detail);
    return translated ? { ...formatted, detail: translated } : formatted;
  }
  return formatted;
}

function queuedHeadline(task: Task, children: readonly RoleWorklogChildTaskSummary[]): string {
  if (task.depth === 1 && children.length > 0) {
    const activeChildren = children.filter(c => c.state !== "cancelled");
    const unfinished = activeChildren.some(c => c.state !== "passed");
    return unfinished
      ? `已派发 ${activeChildren.length} 项子任务，正等待专员执行回报`
      : "下属子任务已收口，等待组长复核并汇总汇报";
  }
  return "任务排队中，等待调度启动";
}

function phaseHeadline(phase: RunPhase, detail: string | null): string {
  switch (phase) {
    case "thinking": return "正在思考并规划下一步…";
    case "tool": return detail ? `正在${detail}…` : "正在调用工具处理任务…";
    case "streaming": return "正在整理并输出执行结果…";
    case "waiting_approval": return "等待老板确认敏感操作后继续执行";
    case "draining": return "正在安全收尾当前步骤…";
    case "booting": return "正在启动执行环境并加载任务上下文…";
  }
}

function buildLiveStatus(
  task: Task,
  activeRun: Run | null,
  heartbeat: FormattedHeartbeat | null,
  liveStreamText: string | null,
  runningTrace: ToolTraceEntry | null,
  children: readonly RoleWorklogChildTaskSummary[],
): RoleWorklogLiveStatus | null {
  const stream = liveStreamText?.trim() ? liveStreamText : null;
  const updatedAt = (heartbeat ? Math.max(heartbeat.updatedAt, heartbeat.lastHeartbeatAt) : null)
    ?? runningTrace?.startedAt ?? activeRun?.createdAt ?? null;
  const mk = (
    phase: RoleWorklogLivePhase, phaseLabel: string, headline: string,
    detail: string | null, tone: HeartbeatTone,
    extra?: { hb?: FormattedHeartbeat | null; text?: string | null; runId?: RunId | null; at?: number | null },
  ): RoleWorklogLiveStatus => ({
    phase, phaseLabel, headline, detail, tone,
    updatedAt: extra?.at !== undefined ? extra.at : updatedAt,
    heartbeat: extra?.hb ?? null,
    liveStreamText: extra?.text ?? null,
    activeRunId: extra?.runId ?? null,
  });

  if (stream) {
    const wait = heartbeat?.phase === "waiting_approval" || activeRun?.state === "waiting_approval";
    return mk(
      wait ? "waiting_approval" : "streaming",
      wait ? "等待确认" : "输出中",
      wait ? "等待确认后继续输出任务结果" : "正在实时输出任务进展与结论…",
      heartbeat?.detail ?? null,
      wait ? "warn" : "accent",
      { hb: heartbeat, text: stream, runId: activeRun?.id ?? heartbeat?.runId ?? null },
    );
  }
  if (heartbeat) {
    const detail = heartbeat.phase === "tool"
      ? formatToolDetailText(heartbeat.detail)
      : (heartbeat.detail?.trim() || null);
    return mk(
      heartbeat.phase, heartbeat.phaseLabel, phaseHeadline(heartbeat.phase, detail),
      heartbeat.phase === "tool" ? null : detail, heartbeat.tone,
      { hb: heartbeat, runId: heartbeat.runId },
    );
  }
  if (activeRun) {
    if (activeRun.state === "waiting_approval" || activeRun.state === "draining") {
      return mk(activeRun.state, formatRunPhaseLabel(activeRun.state), phaseHeadline(activeRun.state, null), null, "warn", { runId: activeRun.id });
    }
    if (activeRun.state === "running") {
      if (runningTrace) {
        return mk(
          "tool", formatRunPhaseLabel("tool"), `正在${formatToolDisplayName(runningTrace.tool)}…`,
          sanitizeTraceText(runningTrace.argsSummary, 100) || null, "accent", { runId: activeRun.id },
        );
      }
      return mk("thinking", formatRunPhaseLabel("thinking"), "正在思考并规划下一步…", null, "accent", { runId: activeRun.id });
    }
    return mk("queued", "排队中", queuedHeadline(task, children), null, "muted", { runId: activeRun.id });
  }
  if (task.state === "queued") return mk("queued", "排队中", queuedHeadline(task, children), null, "muted", { at: null });
  if (task.state === "running") return mk("thinking", formatRunPhaseLabel("thinking"), "正在思考并推进任务，等待最新进展回报…", null, "accent");
  return null;
}

function buildChildren(
  parent: Task,
  tree: MissionTree | undefined,
  snapshot: ConsoleSnapshot,
  runById: ReadonlyMap<RunId, Run>,
  roleNames: Readonly<Record<string, string>>,
): readonly RoleWorklogChildTaskSummary[] {
  if (parent.depth !== 1) return [];
  const list = (tree?.tasks ?? snapshot.tasks).filter(
    t => t.missionId === parent.missionId && t.depth === 2 && t.parentTaskId === parent.id,
  );
  const allRuns = [...(tree?.runs ?? []), ...snapshot.running];
  return list.map(child => {
    const ownerId = getEffectiveTaskOwnerRoleId(child);
    const hb = child.state === "cancelled" ? null : pickHeartbeat(child, ownerId, tree?.heartbeats ?? [], runById, roleNames);
    const liveRun = allRuns.some(r => ACTIVE_RUNS.has(r.state) && r.target.kind === "task" && r.target.taskId === child.id);
    return {
      taskId: child.id, roleId: ownerId, roleTitle: roleNames[ownerId] ?? "小组成员",
      title: child.spec.title, state: child.state, stateLabel: formatTaskStateLabel(child.state),
      isRunning: child.state !== "cancelled" && (child.state === "running" || liveRun || hb !== null),
      heartbeatLabel: hb ? hb.phaseLabel : null,
    };
  });
}

function buildRunSummaries(
  roleId: RoleId,
  taskRuns: readonly Run[],
  outputsByRun: ReadonlyMap<RunId, readonly RunOutput[]>,
  recentEvents?: readonly ContextContinuationEventLike[],
): readonly RoleWorklogRunSummary[] {
  const out: RoleWorklogRunSummary[] = [];
  for (const run of taskRuns) {
    if (run.roleId !== roleId) continue;
    const outs = outputsByRun.get(run.id) ?? [];
    const texts = outs.map(o => o.text.trim()).filter(Boolean);
    const outputText = texts.length > 0 ? texts.join("\n\n") : null;
    const outputCreatedAt = outs.length > 0 ? Math.max(...outs.map(o => o.createdAt)) : null;
    const continuation = resolveRunContinuationNotice(run, taskRuns, recentEvents);
    const continuationText = continuation?.continuationText ?? null;
    const failureText = continuation?.suppressFailureCard
      ? null
      : (run.state === "failed" || run.state === "cancelled" || run.failureKey)
        ? (isCancelledRun(run) ? "该轮执行已中途停下。" : formatRunFailureText(run.failureKey, "task"))
        : null;
    if (!outputText && !failureText && !continuationText && !TERMINAL_RUNS.has(run.state)) continue;
    out.push({
      runId: run.id,
      attempt: run.attempt,
      state: run.state,
      stateLabel: continuation ? "已交棒续接" : RUN_LABELS[run.state],
      createdAt: run.createdAt,
      outputText,
      outputCreatedAt,
      failureText,
      continuationText,
    });
  }
  return out.sort((a, b) => ((b.outputCreatedAt ?? b.createdAt) - (a.outputCreatedAt ?? a.createdAt)) || (b.attempt - a.attempt));
}

function compareTasks(a: RoleWorklogTaskItem, b: RoleWorklogTaskItem): number {
  if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
  return (TASK_RANK[a.state] - TASK_RANK[b.state])
    || (b.latestActivityAt - a.latestActivityAt)
    || (b.rev - a.rev)
    || a.taskId.localeCompare(b.taskId);
}

export function buildRoleWorklog({
  role, department, snapshot, missionTrees, completedMissionTrees, streams, toolTraces, recentEvents,
}: BuildRoleWorklogInput): RoleWorklogModel {
  const roleNames: Record<string, string> = { ...buildRoleNameMap(snapshot), [role.id]: role.profile.title };
  if (department) {
    roleNames[department.head.id] = department.head.profile.title;
    for (const sp of department.specialists) roleNames[sp.id] = sp.profile.title;
  }
  const { missionById, treeByMissionId } = buildMissionIndex(snapshot, missionTrees, completedMissionTrees);

  const ownedTasks = new Map<TaskId, Task>();
  const allTaskTitles = new Map<TaskId, string>();
  const runById = new Map<RunId, Run>();
  const runTaskMap = new Map<RunId, TaskId>();

  const ingestTree = (tree: MissionTree, overwrite: boolean) => {
    for (const t of tree.tasks) {
      allTaskTitles.set(t.id, t.spec.title);
      if (getEffectiveTaskOwnerRoleId(t) === role.id && (overwrite || !ownedTasks.has(t.id))) ownedTasks.set(t.id, t);
    }
    for (const r of tree.runs) {
      if (overwrite || !runById.has(r.id)) runById.set(r.id, r);
      if (r.target.kind === "task") runTaskMap.set(r.id, r.target.taskId);
    }
  };
  if (completedMissionTrees) for (const tree of Object.values(completedMissionTrees)) ingestTree(tree, false);
  if (missionTrees) for (const tree of Object.values(missionTrees)) ingestTree(tree, true);
  for (const t of snapshot.tasks) {
    if (!allTaskTitles.has(t.id)) allTaskTitles.set(t.id, t.spec.title);
    if (getEffectiveTaskOwnerRoleId(t) === role.id && !ownedTasks.has(t.id)) ownedTasks.set(t.id, t);
  }
  for (const r of snapshot.running) {
    runById.set(r.id, r);
    if (r.target.kind === "task") runTaskMap.set(r.id, r.target.taskId);
  }

  const primaryByMission = new Map<MissionId, TaskId>();
  const rough = [...ownedTasks.values()].sort((a, b) => (TASK_RANK[a.state] - TASK_RANK[b.state]) || (b.rev - a.rev));
  for (const t of rough) if (!primaryByMission.has(t.missionId)) primaryByMission.set(t.missionId, t.id);

  const tracesByTask = new Map<TaskId, ToolTraceEntry[]>();
  const orphanTraces: ToolTraceEntry[] = [];
  for (const trace of toolTraces.filter(t => t.roleId === role.id && t.missionId !== null).sort((a, b) => a.startedAt - b.startedAt)) {
    const direct = runTaskMap.get(trace.runId);
    const tid = (direct && ownedTasks.has(direct)) ? direct : (trace.missionId ? primaryByMission.get(trace.missionId) : undefined);
    if (tid) {
      const list = tracesByTask.get(tid);
      if (list) list.push(trace); else tracesByTask.set(tid, [trace]);
    } else orphanTraces.push(trace);
  }

  const streamByTask = new Map<TaskId, string>();
  const orphanLiveStreams: RoleWorklogOrphanStream[] = [];
  for (const s of streams) {
    if (s.roleId !== role.id || s.missionId === null || !s.text.trim()) continue;
    const direct = runTaskMap.get(s.runId);
    const tid = (direct && ownedTasks.has(direct)) ? direct : primaryByMission.get(s.missionId);
    if (tid) streamByTask.set(tid, s.text);
    else orphanLiveStreams.push({ key: s.key, runId: s.runId, missionId: s.missionId, missionTitle: missionById.get(s.missionId)?.title ?? null, text: s.text });
  }

  const items: RoleWorklogTaskItem[] = [];
  for (const task of ownedTasks.values()) {
    const tree = treeByMissionId.get(task.missionId);
    const mission = missionById.get(task.missionId) ?? tree?.root;
    const taskRunMap = new Map<RunId, Run>();
    for (const r of tree?.runs ?? []) if (r.target.kind === "task" && r.target.taskId === task.id) taskRunMap.set(r.id, r);
    for (const r of snapshot.running) {
      if (r.target.kind === "task" && r.target.taskId === task.id) taskRunMap.set(r.id, r);
      else if (r.roleId === role.id && r.missionId === task.missionId && r.target.kind !== "chat"
        && primaryByMission.get(task.missionId) === task.id && !taskRunMap.has(r.id)) taskRunMap.set(r.id, r);
    }
    const taskRuns = [...taskRunMap.values()];
    const activeRun = task.state === "cancelled" ? null : pickActiveRun(taskRuns.filter(r => r.roleId === role.id));

    const outputsByRun = new Map<RunId, RunOutput[]>();
    for (const o of tree?.outputs ?? []) {
      const list = outputsByRun.get(o.runId);
      if (list) list.push(o); else outputsByRun.set(o.runId, [o]);
    }

    const childTasks = buildChildren(task, tree, snapshot, runById, roleNames);
    const heartbeat = task.state === "cancelled" ? null : pickHeartbeat(task, role.id, tree?.heartbeats ?? [], runById, roleNames);
    const traces = tracesByTask.get(task.id) ?? [];
    const runningTrace = task.state === "cancelled" ? null : [...traces].reverse().find(t => t.status === "running") ?? null;
    const liveStreamText = task.state === "cancelled" ? null : streamByTask.get(task.id) ?? null;
    const liveStatus = buildLiveStatus(task, activeRun, heartbeat, liveStreamText, runningTrace, childTasks);
    const runSummaries = buildRunSummaries(role.id, taskRuns, outputsByRun, recentEvents);

    const reviews: RoleWorklogReviewEntry[] = (tree?.reviews ?? [])
      .filter(rv => rv.taskId === task.id)
      .map(rv => ({
        taskId: rv.taskId, targetRev: rv.targetRev, decision: rv.decision,
        decisionLabel: rv.decision === "pass" ? "复核通过" : "退回修改",
        note: rv.note.trim(), artifactId: rv.artifactId, createdAt: rv.createdAt,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);

    const incidents: FormattedIncident[] = (tree?.incidents ?? [])
      .filter(inc => inc.taskId === task.id)
      .map(inc => formatIncident(inc, roleNames, allTaskTitles))
      .sort((a, b) => (a.isActive !== b.isActive ? (a.isActive ? -1 : 1) : b.updatedAt - a.updatedAt));

    const artMap = new Map<ArtifactId, ArtifactSummary>();
    for (const a of snapshot.recent) if (a.missionId === task.missionId) artMap.set(a.id, a);
    for (const a of tree?.artifacts ?? []) artMap.set(a.id, a);
    const runIds = new Set<RunId>(taskRuns.map(r => r.id));
    const artifacts: RoleWorklogArtifactItem[] = [...artMap.values()]
      .filter(a => a.missionId === task.missionId
        && (a.taskId === task.id || (task.resultArtifactId !== null && a.id === task.resultArtifactId) || runIds.has(a.runId)))
      .map(a => ({
        id: a.id, missionId: a.missionId, taskId: a.taskId, title: a.title, version: a.version,
        kind: a.kind, kindLabel: a.kind === "deliverable" ? "正式成品" : "阶段草稿",
        verificationLevel: a.verificationLevel, verificationLabel: VERIFY_LABELS[a.verificationLevel], createdAt: a.createdAt,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);

    const critMap = new Map((mission?.acceptance ?? []).map(c => [c.id, c]));
    const acceptance = [...new Set(task.criteriaIds)].map(id => critMap.get(id)).filter((x): x is RoleWorklogAcceptanceItem => Boolean(x));

    const reassignment = isTaskReassigned(task) ? (() => {
      const o = resolveEffectiveTaskOwner(task, roleNames);
      return { originalRoleId: o.originalRoleId, originalRoleName: o.originalRoleName, note: o.reassignmentNote, updatedAt: o.reassignedAt };
    })() : null;

    const latestActivityAt = [
      liveStatus?.updatedAt ?? 0, reassignment?.updatedAt ?? 0,
      ...runSummaries.map(r => r.outputCreatedAt ?? r.createdAt),
      ...reviews.map(r => r.createdAt), ...incidents.map(i => i.updatedAt),
      ...artifacts.map(a => a.createdAt), ...traces.map(t => t.startedAt),
    ].reduce((m, v) => (v > m ? v : m), 0);

    const ctrl = mission?.controlState ?? "active";
    items.push({
      taskId: task.id, missionId: task.missionId, missionTitle: mission?.title ?? "所属项目",
      missionGoal: mission?.goal?.trim() ?? "", missionControlState: ctrl, missionControlLabel: MISSION_CTRL_LABELS[ctrl],
      taskTitle: task.spec.title, state: task.state, stateLabel: formatTaskStateLabel(task.state),
      rev: task.rev, depth: task.depth,
      isActive: !TERMINAL_TASKS.has(task.state) || Boolean(activeRun) || Boolean(liveStreamText),
      isLive: Boolean((liveStatus && liveStatus.phase !== "queued") || activeRun || runningTrace !== null),
      instructions: task.spec.instructions.trim(),
      hardConstraints: mergeConstraints(task.spec.hardConstraints, mission?.hardConstraints ?? []),
      acceptance, reviewNote: task.reviewNote?.trim() || null, reassignment, childTasks, liveStatus,
      traces, hasRunningTrace: runningTrace !== null, runSummaries, reviews, incidents, artifacts, latestActivityAt,
    });
  }

  const tasks = items.sort(compareTasks);
  return {
    roleId: role.id,
    tasks,
    activeTasks: tasks.filter(t => t.isActive),
    pastTasks: tasks.filter(t => !t.isActive),
    orphanLiveStreams,
    orphanTraces,
    hasContent: tasks.length > 0 || orphanLiveStreams.length > 0 || orphanTraces.length > 0,
  };
}

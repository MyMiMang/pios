import type {
  ConsoleSnapshot, IncidentEscalationTarget, IncidentId, IncidentKind, IncidentRecord,
  IncidentState, MissionTree, RoleId, Run, RunHeartbeatRecord, RunId, RunPhase, Task, TaskId,
} from "@pios/contracts";
import { formatRunFailureText } from "./chat-format.ts";
import {
  compareResolvedIncidents, extractClosedApprovals, extractCompletedTreeResolvedIncidents,
  isAutoClosedIncident, mergeResolvedIncidents,
} from "./supervision-history.ts";
import { isActiveSupervisionIncident } from "./supervision-types.ts";
import type {
  AggregatedSupervision, ClosedApprovalRecord, EffectiveTaskOwner, FormattedHeartbeat, FormattedIncident,
  HeartbeatTone, IncidentLevel, MissionSupervisionSummary, RoleNameLookup, RoleSupervisionItem,
  TaskOwnerLike, TaskSupervisionItem,
} from "./supervision-types.ts";

export { extractClosedApprovals };
export { isActiveSupervisionIncident } from "./supervision-types.ts";
export type {
  AggregatedSupervision, ClosedApprovalRecord, EffectiveTaskOwner, FormattedHeartbeat, FormattedIncident,
  HeartbeatTone, IncidentLevel, MissionSupervisionSummary, RoleNameLookup, RoleSupervisionItem,
  TaskOwnerLike, TaskSupervisionItem,
};

const RUN_PHASE_LABELS: Readonly<Record<RunPhase, string>> = {
  booting: "启动中",
  thinking: "思考中",
  tool: "执行工具",
  streaming: "输出中",
  waiting_approval: "等待确认",
  draining: "正在停下",
};

const INCIDENT_KIND_LABELS: Readonly<Record<IncidentKind, string>> = {
  run_failed: "执行中断",
  circuit_open: "连续故障熔断",
  timeout: "执行超时",
  stalled: "长时间无进展",
  approval_timeout: "等待确认超时",
  unknown_effects: "外部操作待核查",
  policy_violation: "触发规范保护",
  restart_interrupted: "重启中断待核查",
  escalated: "已升级处理",
  conflict: "执行状态冲突",
};

const INCIDENT_STATE_LABELS: Readonly<Record<IncidentState, string>> = {
  open: "待上级处理",
  acknowledged: "处理中",
  escalated: "已升级",
  resolved: "已解决",
};

const ESCALATION_TARGET_LABELS: Readonly<Record<IncidentEscalationTarget, string>> = {
  executive: "总经理",
  owner: "老板",
};

const TASK_STATE_LABELS: Readonly<Record<Task["state"], string>> = {
  queued: "排队中",
  running: "进行中",
  review: "复核中",
  returned: "待修改",
  passed: "已完成",
  failed: "已中断",
  cancelled: "已取消",
};

const TASK_STATE_PRIORITY: Readonly<Record<Task["state"], number>> = {
  running: 0,
  review: 1,
  returned: 2,
  queued: 3,
  failed: 4,
  passed: 5,
  cancelled: 6,
};

const LEVEL_PRIORITY: Readonly<Record<IncidentLevel, number>> = {
  owner: 0,
  escalated: 1,
  normal: 2,
};

const TERMINAL_RUN_STATES: ReadonlySet<Run["state"]> = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "paused",
]);

const TERMINAL_TASK_STATES: ReadonlySet<Task["state"]> = new Set([
  "passed",
  "failed",
  "cancelled",
]);

function lookupRoleName(roleNames: RoleNameLookup, roleId: RoleId | null | undefined): string | null {
  if (!roleId) return null;
  if (roleNames instanceof Map) {
    return roleNames.get(roleId) ?? null;
  }
  const mapRecord = roleNames as Readonly<Record<string, string>>;
  const raw = mapRecord[roleId];
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export function buildRoleNameMap(
  snapshot: Pick<ConsoleSnapshot, "executive" | "departments">,
): Readonly<Record<string, string>> {
  const names: Record<string, string> = {
    [snapshot.executive.id]: snapshot.executive.profile.title || "总经理",
  };
  for (const dept of snapshot.departments) {
    names[dept.head.id] = dept.head.profile.title || `${dept.name}组长`;
    for (const sp of dept.specialists) {
      names[sp.id] = sp.profile.title;
    }
  }
  return names;
}

export function formatRunPhaseLabel(phase: RunPhase): string {
  return RUN_PHASE_LABELS[phase];
}

export function formatIncidentKindLabel(kind: IncidentKind): string {
  return INCIDENT_KIND_LABELS[kind];
}

export function formatIncidentStateLabel(state: IncidentState): string {
  return INCIDENT_STATE_LABELS[state];
}

export function formatEscalationTargetLabel(target: IncidentEscalationTarget): string {
  return ESCALATION_TARGET_LABELS[target];
}

export function formatTaskStateLabel(state: Task["state"]): string {
  return TASK_STATE_LABELS[state];
}

export function getEffectiveTaskOwnerRoleId(task: TaskOwnerLike): RoleId {
  if (typeof task.effectiveOwnerRoleId === "string" && task.effectiveOwnerRoleId.trim()) {
    return task.effectiveOwnerRoleId;
  }
  if (task.reassignment?.roleId) {
    return task.reassignment.roleId;
  }
  return task.ownerRoleId;
}

export function isTaskReassigned(task: TaskOwnerLike): boolean {
  return Boolean(task.reassignment) || getEffectiveTaskOwnerRoleId(task) !== task.ownerRoleId;
}

export function resolveEffectiveTaskOwner(
  task: TaskOwnerLike,
  roleNames: RoleNameLookup,
): EffectiveTaskOwner {
  const roleId = getEffectiveTaskOwnerRoleId(task);
  const reassigned = isTaskReassigned(task);
  const roleName = lookupRoleName(roleNames, roleId) ?? "相关成员";
  const originalRoleName = lookupRoleName(roleNames, task.ownerRoleId) ?? "原负责人";
  const reassignmentNote = task.reassignment?.note?.trim() || null;
  const reassignedAt = task.reassignment?.updatedAt ?? null;
  return {
    roleId,
    roleName,
    originalRoleId: task.ownerRoleId,
    originalRoleName,
    reassigned,
    reassignmentNote,
    reassignedAt,
  };
}

export function pickEffectiveTaskForRole(
  tasks: readonly Task[],
  roleId: RoleId,
): Task | undefined {
  let best: Task | undefined;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const task of tasks) {
    if (getEffectiveTaskOwnerRoleId(task) !== roleId) continue;
    const rank = TASK_STATE_PRIORITY[task.state];
    if (rank < bestRank) {
      best = task;
      bestRank = rank;
    }
  }
  return best;
}

function heartbeatToneForPhase(phase: RunPhase): HeartbeatTone {
  if (phase === "waiting_approval" || phase === "draining") return "warn";
  if (phase === "booting") return "muted";
  return "accent";
}

export function formatHeartbeat(
  hb: RunHeartbeatRecord,
  roleNames: RoleNameLookup,
): FormattedHeartbeat {
  return {
    runId: hb.runId,
    missionId: hb.missionId,
    taskId: hb.taskId,
    roleId: hb.roleId,
    roleName: lookupRoleName(roleNames, hb.roleId) ?? "相关成员",
    phase: hb.phase,
    phaseLabel: formatRunPhaseLabel(hb.phase),
    detail: hb.detail?.trim() || null,
    lastHeartbeatAt: hb.lastHeartbeatAt,
    updatedAt: hb.updatedAt,
    tone: heartbeatToneForPhase(hb.phase),
  };
}

function fallbackIncidentSummary(kind: IncidentKind): string {
  switch (kind) {
    case "circuit_open":
      return formatRunFailureText("circuit_open");
    case "stalled":
      return formatRunFailureText("stalled");
    case "approval_timeout":
      return formatRunFailureText("approval_timeout");
    case "unknown_effects":
      return formatRunFailureText("unknown_effects");
    case "policy_violation":
      return formatRunFailureText("policy_violation");
    case "restart_interrupted":
      return formatRunFailureText("restart_interrupted");
    case "timeout":
      return "任务执行超时未完成，已记录异常并转交上级处理。";
    case "escalated":
      return "上一环节未能自动恢复，已升级交由更高层级接手处理。";
    case "conflict":
      return "执行状态出现冲突，系统已停下并交由上级核查处理。";
    case "run_failed":
      return "任务执行中途失败，已转交上级评估恢复或改派。";
  }
}

function resolveIncidentLevel(incident: IncidentRecord): IncidentLevel {
  if (incident.escalatedTo === "owner") return "owner";
  if (incident.state === "escalated" || incident.escalatedTo === "executive") return "escalated";
  return "normal";
}

function resolveIncidentHandlerLabel(
  incident: IncidentRecord,
  roleNames: RoleNameLookup,
): string {
  if (incident.escalatedTo === "owner") return "需老板核查";
  if (incident.escalatedTo === "executive") return "总经理";
  return lookupRoleName(roleNames, incident.supervisorRoleId) ?? "直属上级";
}

function cleanDetailSnippet(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen - 1)}…` : normalized;
}

const BARE_INTERNAL_CODE_RE = /^[a-z][a-z0-9]*(?:[._][a-z0-9]+)+$/;

function appendIncidentDetailHint(
  base: string,
  detail: IncidentRecord["detail"] | null | undefined,
  failureKey?: string | null,
): string {
  if (!detail || typeof detail !== "object") return base;
  const rawReason = typeof detail.reason === "string" ? detail.reason.trim() : "";
  const isRedundantCode = Boolean(rawReason && (rawReason === failureKey || BARE_INTERNAL_CODE_RE.test(rawReason)));
  const hasReason = rawReason.length > 0 && !isRedundantCode;
  const hasPath = typeof detail.requestedPath === "string" && detail.requestedPath.trim().length > 0;
  const occ = typeof detail.occurrences === "number" && Number.isSafeInteger(detail.occurrences) && detail.occurrences > 1
    ? detail.occurrences : null;
  if (!hasReason && !hasPath && occ === null) return base;
  const reason = hasReason ? cleanDetailSnippet(rawReason, hasPath ? 64 : 112) : null;
  const requestedPath = hasPath ? cleanDetailSnippet(detail.requestedPath, hasReason ? 44 : 112) : null;
  const parts: string[] = [];
  if (reason) parts.push(`原因：${reason}`);
  if (requestedPath) parts.push(`涉及：${requestedPath}`);
  if (occ !== null) parts.push(`累计发生 ${occ} 次`);
  if (parts.length === 0) return base;
  const joined = parts.join("；");
  const clipped = joined.length > 118 ? `${joined.slice(0, 117)}…` : joined;
  const trimmedBase = base.replace(/[。！!]+$/, "");
  return `${trimmedBase}（${clipped}）。`;
}

export function formatIncident(
  incident: IncidentRecord,
  roleNames: RoleNameLookup,
  taskTitles?: ReadonlyMap<TaskId, string>,
): FormattedIncident {
  const failureKey = incident.failureKey?.trim() || null;
  const baseSummary = failureKey ? formatRunFailureText(failureKey) : fallbackIncidentSummary(incident.kind);
  return {
    id: incident.id,
    missionId: incident.missionId,
    taskId: incident.taskId,
    taskTitle: incident.taskId ? (taskTitles?.get(incident.taskId) ?? null) : null,
    runId: incident.runId,
    ownerRoleId: incident.ownerRoleId,
    ownerRoleName: lookupRoleName(roleNames, incident.ownerRoleId) ?? "相关成员",
    supervisorRoleId: incident.supervisorRoleId,
    handlerLabel: resolveIncidentHandlerLabel(incident, roleNames),
    kind: incident.kind,
    kindLabel: formatIncidentKindLabel(incident.kind),
    severity: incident.severity,
    state: incident.state,
    stateLabel: formatIncidentStateLabel(incident.state),
    escalatedTo: incident.escalatedTo,
    escalationLabel: incident.escalatedTo ? formatEscalationTargetLabel(incident.escalatedTo) : null,
    level: resolveIncidentLevel(incident),
    isActive: incident.state !== "resolved",
    autoClosed: isAutoClosedIncident(incident),
    summaryText: appendIncidentDetailHint(baseSummary, incident.detail, failureKey),
    resolutionNote: incident.resolutionNote?.trim() || null,
    createdAt: incident.createdAt,
    updatedAt: incident.updatedAt,
    resolvedAt: incident.resolvedAt,
  };
}

function compareIncidents(a: FormattedIncident, b: FormattedIncident): number {
  if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
  const levelDiff = LEVEL_PRIORITY[a.level] - LEVEL_PRIORITY[b.level];
  if (levelDiff !== 0) return levelDiff;
  const updDiff = b.updatedAt - a.updatedAt;
  if (updDiff !== 0) return updDiff;
  return b.createdAt - a.createdAt;
}

function pickNewerHeartbeat(
  current: FormattedHeartbeat | null,
  candidate: FormattedHeartbeat,
): FormattedHeartbeat {
  if (!current) return candidate;
  if (candidate.lastHeartbeatAt > current.lastHeartbeatAt) return candidate;
  if (candidate.lastHeartbeatAt === current.lastHeartbeatAt && candidate.updatedAt >= current.updatedAt) {
    return candidate;
  }
  return current;
}

function pickPrimaryTask(tasks: readonly TaskSupervisionItem[]): TaskSupervisionItem | null {
  let best: TaskSupervisionItem | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const item of tasks) {
    const rank = TASK_STATE_PRIORITY[item.state];
    if (rank < bestRank) {
      best = item;
      bestRank = rank;
    }
  }
  return best;
}

export function buildMissionSupervisionSummary(
  tree: MissionTree,
  roleNames: RoleNameLookup,
): MissionSupervisionSummary {
  const rawTasks = tree.tasks ?? [];
  const rawRuns = tree.runs ?? [];
  const rawHeartbeats = tree.heartbeats ?? [];

  const taskById = new Map<TaskId, Task>();
  const taskTitles = new Map<TaskId, string>();
  for (const t of rawTasks) {
    taskById.set(t.id, t);
    taskTitles.set(t.id, t.spec.title);
  }
  const rawIncidents = (tree.incidents ?? []).filter(inc => inc.state === "resolved"
    || isActiveSupervisionIncident(inc, tree.root.controlState, inc.taskId ? taskById.get(inc.taskId)?.state : undefined));

  const runById = new Map<RunId, Run>();
  const activeRunTaskIds = new Set<TaskId>();
  for (const r of rawRuns) {
    runById.set(r.id, r);
    if (!TERMINAL_RUN_STATES.has(r.state) && r.target.kind === "task") {
      activeRunTaskIds.add(r.target.taskId);
    }
  }

  const hbByTask = new Map<TaskId, FormattedHeartbeat>();
  const hbByRole = new Map<RoleId, FormattedHeartbeat>();
  for (const rawHb of rawHeartbeats) {
    const run = runById.get(rawHb.runId);
    if (run && TERMINAL_RUN_STATES.has(run.state)) continue;
    const hbTask = rawHb.taskId ? taskById.get(rawHb.taskId) : undefined;
    if (hbTask?.state === "cancelled" || (!run && hbTask && TERMINAL_TASK_STATES.has(hbTask.state))) continue;
    const formatted = formatHeartbeat(rawHb, roleNames);
    if (formatted.taskId) {
      hbByTask.set(formatted.taskId, pickNewerHeartbeat(hbByTask.get(formatted.taskId) ?? null, formatted));
    }
    hbByRole.set(formatted.roleId, pickNewerHeartbeat(hbByRole.get(formatted.roleId) ?? null, formatted));
  }

  const formattedIncidents = rawIncidents
    .map(inc => formatIncident(inc, roleNames, taskTitles))
    .sort(compareIncidents);
  const activeIncidents = formattedIncidents.filter(i => i.isActive);
  const resolvedIncidents = formattedIncidents.filter(i => !i.isActive).sort(compareResolvedIncidents);
  const ownerEscalatedIncidents = activeIncidents.filter(i => i.escalatedTo === "owner");
  const executiveEscalatedIncidents = activeIncidents.filter(i => i.escalatedTo === "executive");

  const incidentsByTask = new Map<TaskId, FormattedIncident[]>();
  for (const inc of formattedIncidents) {
    if (!inc.taskId) continue;
    const list = incidentsByTask.get(inc.taskId) ?? [];
    list.push(inc);
    incidentsByTask.set(inc.taskId, list);
  }

  const tasks: TaskSupervisionItem[] = [];
  const tasksById: Record<string, TaskSupervisionItem> = {};
  const tasksByEffectiveRole = new Map<RoleId, TaskSupervisionItem[]>();
  const roleIdSet = new Set<RoleId>();
  let reassignedTaskCount = 0;

  for (const t of rawTasks) {
    const owner = resolveEffectiveTaskOwner(t, roleNames);
    if (owner.reassigned) reassignedTaskCount += 1;
    roleIdSet.add(owner.roleId);
    const tIncidents = incidentsByTask.get(t.id) ?? [];
    const activeForTask = tIncidents.filter(i => i.isActive);
    const latestHeartbeat = hbByTask.get(t.id) ?? null;
    const item: TaskSupervisionItem = {
      taskId: t.id,
      missionId: t.missionId,
      title: t.spec.title,
      depth: t.depth,
      state: t.state,
      stateLabel: formatTaskStateLabel(t.state),
      owner,
      latestHeartbeat,
      latestIncident: tIncidents[0] ?? null,
      latestActiveIncident: activeForTask[0] ?? null,
      activeIncidentCount: activeForTask.length,
      isRunning: t.state !== "cancelled" && (t.state === "running" || activeRunTaskIds.has(t.id) || latestHeartbeat !== null),
    };
    tasks.push(item);
    tasksById[t.id] = item;
    const roleTasks = tasksByEffectiveRole.get(owner.roleId) ?? [];
    roleTasks.push(item);
    tasksByEffectiveRole.set(owner.roleId, roleTasks);
  }

  for (const roleId of hbByRole.keys()) roleIdSet.add(roleId);
  for (const inc of formattedIncidents) roleIdSet.add(inc.ownerRoleId);

  const roles: Record<string, RoleSupervisionItem> = {};
  for (const roleId of roleIdSet) {
    const roleTasks = tasksByEffectiveRole.get(roleId) ?? [];
    const roleTaskIdSet = new Set<TaskId>(roleTasks.map(t => t.taskId));
    const roleAllIncidents: FormattedIncident[] = [];
    const seenIncIds = new Set<IncidentId>();
    for (const inc of formattedIncidents) {
      const ownedByRole = inc.ownerRoleId === roleId || (inc.taskId !== null && roleTaskIdSet.has(inc.taskId));
      if (!ownedByRole || seenIncIds.has(inc.id)) continue;
      seenIncIds.add(inc.id);
      roleAllIncidents.push(inc);
    }
    const roleActiveIncidents = roleAllIncidents.filter(i => i.isActive);
    const roleResolvedIncidents = roleAllIncidents.filter(i => !i.isActive).sort(compareResolvedIncidents);
    let latestHeartbeat = hbByRole.get(roleId) ?? null;
    for (const t of roleTasks) {
      if (t.latestHeartbeat && t.latestHeartbeat.roleId === roleId) {
        latestHeartbeat = pickNewerHeartbeat(latestHeartbeat, t.latestHeartbeat);
      }
    }
    roles[roleId] = {
      roleId,
      roleName: lookupRoleName(roleNames, roleId) ?? "相关成员",
      tasks: roleTasks,
      activeTask: pickPrimaryTask(roleTasks),
      reassignedInCount: roleTasks.filter(t => t.owner.reassigned).length,
      latestHeartbeat,
      activeIncidents: roleActiveIncidents,
      resolvedIncidents: roleResolvedIncidents,
      latestIncident: roleAllIncidents[0] ?? null,
    };
  }

  return {
    missionId: tree.root.id,
    activeIncidentCount: activeIncidents.length,
    totalIncidentCount: formattedIncidents.length,
    activeIncidents,
    resolvedIncidents,
    ownerEscalatedIncidents,
    executiveEscalatedIncidents,
    tasks,
    tasksById,
    roles,
    reassignedTaskCount,
  };
}

export function aggregateRoleSupervision(
  missionTrees: Readonly<Record<string, MissionTree>>,
  roleNames: RoleNameLookup,
  completedMissionTrees?: Readonly<Record<string, MissionTree>>,
): AggregatedSupervision {
  const byMission: Record<string, MissionSupervisionSummary> = {};
  const roleBuckets = new Map<RoleId, {
    tasks: TaskSupervisionItem[];
    heartbeat: FormattedHeartbeat | null;
    activeIncidents: FormattedIncident[];
    resolvedIncidents: FormattedIncident[];
    seenIncIds: Set<IncidentId>;
    latestIncident: FormattedIncident | null;
  }>();
  const ensureBucket = (roleId: RoleId) => {
    const existing = roleBuckets.get(roleId);
    if (existing) return existing;
    const created = {
      tasks: [],
      heartbeat: null,
      activeIncidents: [],
      resolvedIncidents: [],
      seenIncIds: new Set<IncidentId>(),
      latestIncident: null,
    };
    roleBuckets.set(roleId, created);
    return created;
  };
  const allActiveIncidents: FormattedIncident[] = [];
  const resolvedLists: (readonly FormattedIncident[])[] = [];

  for (const tree of Object.values(missionTrees)) {
    const summary = buildMissionSupervisionSummary(tree, roleNames);
    byMission[tree.root.id] = summary;
    allActiveIncidents.push(...summary.activeIncidents);
    resolvedLists.push(summary.resolvedIncidents);
    const terminal = tree.root.controlState === "completed" || tree.root.controlState === "cancelled";
    for (const roleItem of Object.values(summary.roles)) {
      const bucket = ensureBucket(roleItem.roleId);
      bucket.resolvedIncidents.push(...roleItem.resolvedIncidents);
      if (terminal) continue;
      bucket.tasks.push(...roleItem.tasks);
      if (roleItem.latestHeartbeat) {
        bucket.heartbeat = pickNewerHeartbeat(bucket.heartbeat, roleItem.latestHeartbeat);
      }
      for (const inc of roleItem.activeIncidents) {
        if (!bucket.seenIncIds.has(inc.id)) {
          bucket.seenIncIds.add(inc.id);
          bucket.activeIncidents.push(inc);
        }
      }
      if (roleItem.latestIncident) {
        if (!bucket.latestIncident || compareIncidents(roleItem.latestIncident, bucket.latestIncident) < 0) {
          bucket.latestIncident = roleItem.latestIncident;
        }
      }
    }
  }

  const completed = extractCompletedTreeResolvedIncidents(completedMissionTrees, roleNames, formatIncident);
  resolvedLists.push(completed.incidents);
  for (const inc of completed.incidents) {
    ensureBucket(inc.ownerRoleId).resolvedIncidents.push(inc);
    const effOwner = completed.taskEffectiveOwners.get(inc.id);
    if (effOwner && effOwner !== inc.ownerRoleId) ensureBucket(effOwner).resolvedIncidents.push(inc);
  }

  allActiveIncidents.sort(compareIncidents);
  const byRole: Record<string, RoleSupervisionItem> = {};
  for (const [roleId, bucket] of roleBuckets.entries()) {
    bucket.activeIncidents.sort(compareIncidents);
    const roleResolved = mergeResolvedIncidents([bucket.resolvedIncidents]);
    byRole[roleId] = {
      roleId,
      roleName: lookupRoleName(roleNames, roleId) ?? "相关成员",
      tasks: bucket.tasks,
      activeTask: pickPrimaryTask(bucket.tasks),
      reassignedInCount: bucket.tasks.filter(t => t.owner.reassigned).length,
      latestHeartbeat: bucket.heartbeat,
      activeIncidents: bucket.activeIncidents,
      resolvedIncidents: roleResolved,
      latestIncident: bucket.activeIncidents[0] ?? bucket.latestIncident ?? roleResolved[0] ?? null,
    };
  }

  return {
    byMission,
    byRole,
    allActiveIncidents,
    ownerEscalatedIncidents: allActiveIncidents.filter(i => i.escalatedTo === "owner"),
    resolvedIncidents: mergeResolvedIncidents(resolvedLists),
  };
}

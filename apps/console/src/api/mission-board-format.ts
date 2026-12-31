import type {
  ArtifactId, DepartmentId, DepartmentView, Mission, MissionId, MissionQueueEntry, RoleId,
  Task, TaskId,
} from "@pios/contracts";
import { findMissionDepartment, resolveMissionArtifactId } from "./mission-artifacts.ts";
import {
  buildDepartmentRoleIndexMap, type LiveActivityTone, type RoleAvatarKind,
  type RoleAvatarStatusBadge,
} from "./role-avatars.ts";
import type {
  AggregatedSupervision, FormattedHeartbeat, MissionSupervisionSummary,
} from "./supervision-format.ts";
import type { ConsoleProjection } from "./types.ts";

export type MissionBoardLane = "queued" | "running" | "attention" | "done";

export interface MissionBoardLaneMeta {
  readonly id: MissionBoardLane;
  readonly label: string;
  readonly emptyLabel: string;
}

export const MISSION_BOARD_LANES: readonly MissionBoardLaneMeta[] = [
  { id: "running", label: "推进中", emptyLabel: "暂无推进中项目" },
  { id: "attention", label: "待确认 / 需处理", emptyLabel: "暂无待处理项" },
  { id: "queued", label: "排队 / 待启动", emptyLabel: "暂无排队项目" },
  { id: "done", label: "已完成", emptyLabel: "暂无已完成项目" },
];

export interface MissionBoardMember {
  readonly roleId: RoleId;
  readonly roleTitle: string;
  readonly roleKind: RoleAvatarKind;
  readonly departmentId: DepartmentId | null;
  readonly indexInDept: number | undefined;
  readonly statusBadge: RoleAvatarStatusBadge;
  readonly statusLabel: string;
  readonly taskTitle?: string | undefined;
  readonly detail?: string | undefined;
}

export interface MissionBoardSubtask {
  readonly taskId: TaskId;
  readonly title: string;
  readonly ownerRoleId: RoleId;
  readonly ownerTitle: string;
  readonly ownerKind: RoleAvatarKind;
  readonly departmentId: DepartmentId | null;
  readonly indexInDept: number | undefined;
  readonly statusLabel: string;
  readonly statusBadge: RoleAvatarStatusBadge;
  readonly heartbeatText?: string | undefined;
}

export interface MissionBoardActivity {
  readonly tone: LiveActivityTone;
  readonly text: string;
  readonly fullText: string;
  readonly roleId?: RoleId | undefined;
  readonly roleKind?: RoleAvatarKind | undefined;
  readonly departmentId?: DepartmentId | null | undefined;
  readonly roleName?: string | undefined;
  readonly phaseLabel?: string | undefined;
  readonly phaseAttr?: string | undefined;
}

export interface MissionBoardCard {
  readonly mission: Mission;
  readonly lane: MissionBoardLane;
  readonly cancelled: boolean;
  readonly departmentId: DepartmentId | null;
  readonly departmentName: string;
  readonly statusLabel: string;
  readonly statusTone: "accent" | "warn" | "ok" | "muted";
  readonly progress: { readonly done: number; readonly total: number } | null;
  readonly members: readonly MissionBoardMember[];
  readonly subtasks: readonly MissionBoardSubtask[];
  readonly liveActivity: MissionBoardActivity | null;
  readonly artifactId: ArtifactId | null;
  readonly primaryRoleId: RoleId | null;
  readonly hasUnresolved: boolean;
  readonly attentionReason: string | null;
  readonly queueEntry: MissionQueueEntry | null;
}

export interface MissionBoardData {
  readonly cards: readonly MissionBoardCard[];
  readonly cancelledCards: readonly MissionBoardCard[];
  readonly byLane: Readonly<Record<MissionBoardLane, readonly MissionBoardCard[]>>;
  readonly counts: Readonly<Record<MissionBoardLane, number>> & Readonly<{ readonly cancelled: number; readonly total: number }>;
}

const BOILERPLATE_NOTE_PATTERNS: readonly RegExp[] = [
  /^当前有\s*\d+\s*个执行步骤正在推进中[。.]?$/,
  /^已顺利完成，最终成品已放到「文件」里[。.]?$/,
  /^已立项，正在协调对应小组推进[。.]?$/,
  /^正在安全停下手头步骤，请稍候片刻[….]*$/,
  /^已按要求安全暂停，随时可以点击「继续做」恢复，或取消这件事[。.]?$/,
  /^这件事已取消[。.]?$/,
  /^正在等你点个头确认，确认后会自动往下推进[。.]?$/,
  /^没有受暂停影响，已经全部做好并放进「文件」里了[。.]?$/,
  /^已从刚才停下的地方继续往下推进[。.]?$/,
  /^已按你的要求暂停，这件事相关的确认已自动取消，随时可以再恢复[。.]?$/,
];

export function pickMeaningfulMissionNote(raw: string | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  if (BOILERPLATE_NOTE_PATTERNS.some(re => re.test(text))) return null;
  return text;
}

function taskStatusMeta(
  task: Task,
  liveRunState?: string,
): { readonly label: string; readonly badge: RoleAvatarStatusBadge } {
  if (task.state === "cancelled") return { label: "已取消", badge: "idle" };
  if (liveRunState === "waiting_approval") return { label: "待确认", badge: "warn" };
  if (liveRunState === "draining") return { label: "停下中", badge: "warn" };
  if (liveRunState === "running" || liveRunState === "queued") return { label: "执行中", badge: "working" };
  switch (task.state) {
    case "running": return { label: "执行中", badge: "working" };
    case "queued": return { label: "排队中", badge: "working" };
    case "review": return { label: "待验收", badge: "review" };
    case "returned": return { label: "返工中", badge: "warn" };
    case "passed": return { label: "已完成", badge: "done" };
    case "failed": return { label: "需处理", badge: "error" };
  }
}

function pickLatestHeartbeat(
  missionSup: MissionSupervisionSummary | null,
): { readonly hb: FormattedHeartbeat; readonly roleName: string } | null {
  if (!missionSup) return null;
  let best: { readonly hb: FormattedHeartbeat; readonly roleName: string } | null = null;
  for (const item of Object.values(missionSup.roles)) {
    if (!item.latestHeartbeat) continue;
    if (!best || item.latestHeartbeat.lastHeartbeatAt > best.hb.lastHeartbeatAt) {
      best = { hb: item.latestHeartbeat, roleName: item.roleName };
    }
  }
  return best;
}

function resolveMissionRoleDirectory(departments: readonly DepartmentView[]) {
  const byId = new Map<RoleId, { readonly title: string; readonly kind: RoleAvatarKind; readonly deptId: DepartmentId }>();
  for (const dept of departments) {
    byId.set(dept.head.id, { title: dept.head.profile.title, kind: "head", deptId: dept.id });
    for (const sp of dept.specialists) {
      byId.set(sp.id, { title: sp.profile.title, kind: "specialist", deptId: dept.id });
    }
  }
  return byId;
}

function buildCardForMission(params: {
  readonly mission: Mission;
  readonly data: ConsoleProjection;
  readonly supervision: AggregatedSupervision | undefined;
  readonly roleDir: ReturnType<typeof resolveMissionRoleDirectory>;
  readonly roleIndexMap: ReturnType<typeof buildDepartmentRoleIndexMap>;
}): MissionBoardCard {
  const { mission, data, supervision, roleDir, roleIndexMap } = params;
  const dept = findMissionDepartment(data, mission);
  const tree = data.missionTrees[mission.id] ?? data.completedMissionTrees?.[mission.id];
  const rawTasks = tree?.tasks ?? data.snapshot.tasks.filter(t => t.missionId === mission.id);
  const currentTasks = rawTasks.filter(t => t.state !== "cancelled");
  const leafTasks = currentTasks.filter(t => t.depth === 2);
  const effectiveTasks = leafTasks.length > 0 ? leafTasks : currentTasks;
  const progress = effectiveTasks.length > 0
    ? { done: effectiveTasks.filter(t => t.state === "passed").length, total: effectiveTasks.length }
    : null;

  const missionSup = supervision?.byMission[mission.id] ?? null;
  const queueEntry = data.snapshot.missionQueue?.[mission.id] ?? null;
  const missionRuns = data.snapshot.running.filter(r => r.missionId === mission.id);
  const hasRunning = missionRuns.some(r => r.state === "running");
  const hasPendingApproval = data.approvals.some(a => a.missionId === mission.id && a.state === "pending");
  const hasPendingHeadDecision = (data.snapshot.pendingHeadDecisions ?? []).some(
    d => d.missionId === mission.id && d.state === "pending",
  );
  const hasUnresolved = data.unresolvedEffects.some(u => u.missionId === mission.id);
  const incidentCount = missionSup?.activeIncidentCount ?? 0;

  const participantRoleIds = new Set<RoleId>();
  for (const t of effectiveTasks) participantRoleIds.add(t.effectiveOwnerRoleId);
  if (dept) {
    participantRoleIds.add(dept.head.id);
    if (participantRoleIds.size <= 1) {
      for (const sp of dept.specialists.filter(s => s.status === "active")) participantRoleIds.add(sp.id);
    }
  }
  const hasTakeover = [...participantRoleIds].some(rid => {
    const sc = data.scenes[rid];
    return Boolean(sc?.awaitingTakeover && sc.liveBrowser?.state !== "human_control");
  });

  const attentionReason = hasPendingHeadDecision
    ? "待你拍板"
    : hasPendingApproval
      ? "待确认操作"
      : hasTakeover
        ? "待接管网页"
        : hasUnresolved
          ? "待核实结果"
          : incidentCount > 0
            ? `${incidentCount} 项异常`
            : mission.controlState === "pausing"
              ? "停下中"
              : (mission.controlState === "paused" && !queueEntry ? "已暂停" : null);

  const cancelled = mission.controlState === "cancelled";
  let lane: MissionBoardLane;
  if (mission.controlState === "completed") {
    lane = "done";
  } else if (attentionReason !== null) {
    lane = "attention";
  } else if (mission.controlState === "paused" && queueEntry) {
    lane = "queued";
  } else if (mission.controlState === "active" && (hasRunning || effectiveTasks.some(t => t.state === "running" || t.state === "review"))) {
    lane = "running";
  } else {
    lane = "queued";
  }

  const statusLabel = cancelled
    ? "已取消"
    : lane === "done"
      ? "已完成"
      : attentionReason
        ? attentionReason
        : queueEntry
          ? `排队 #${queueEntry.position}`
          : lane === "running"
            ? "推进中"
            : "待启动";
  const statusTone: MissionBoardCard["statusTone"] = cancelled
    ? "muted"
    : lane === "done"
      ? "ok"
      : lane === "attention"
        ? "warn"
        : lane === "running"
          ? "accent"
          : "muted";

  const subtasks: MissionBoardSubtask[] = effectiveTasks.map(task => {
    const liveRun = missionRuns.find(r => r.target.kind === "task" && r.target.taskId === task.id);
    const st = taskStatusMeta(task, liveRun?.state);
    const ownerId = task.effectiveOwnerRoleId;
    const dir = roleDir.get(ownerId);
    const placement = roleIndexMap[ownerId];
    const hb = missionSup?.roles[ownerId]?.latestHeartbeat;
    return {
      taskId: task.id,
      title: task.spec.title,
      ownerRoleId: ownerId,
      ownerTitle: dir?.title ?? "成员",
      ownerKind: dir?.kind ?? placement?.roleKind ?? "specialist",
      departmentId: dir?.deptId ?? dept?.id ?? null,
      indexInDept: placement?.roleIndexInDept,
      statusLabel: st.label,
      statusBadge: st.badge,
      heartbeatText: hb ? (hb.detail ? `${hb.phaseLabel} · ${hb.detail}` : hb.phaseLabel) : undefined,
    };
  });

  const memberMap = new Map<RoleId, MissionBoardMember>();
  for (const sub of subtasks) {
    if (!memberMap.has(sub.ownerRoleId)) {
      memberMap.set(sub.ownerRoleId, {
        roleId: sub.ownerRoleId,
        roleTitle: sub.ownerTitle,
        roleKind: sub.ownerKind,
        departmentId: sub.departmentId,
        indexInDept: sub.indexInDept,
        statusBadge: sub.statusBadge,
        statusLabel: sub.statusLabel,
        taskTitle: sub.title,
        detail: sub.heartbeatText,
      });
    }
  }
  if (dept && !memberMap.has(dept.head.id)) {
    const headPlacement = roleIndexMap[dept.head.id];
    const headBadge: RoleAvatarStatusBadge = lane === "done"
      ? "done"
      : (missionSup?.roles[dept.head.id]?.activeIncidents.length ? "error" : (hasRunning ? "working" : "idle"));
    memberMap.set(dept.head.id, {
      roleId: dept.head.id,
      roleTitle: dept.head.profile.title,
      roleKind: "head",
      departmentId: dept.id,
      indexInDept: headPlacement?.roleIndexInDept ?? 0,
      statusBadge: headBadge,
      statusLabel: lane === "done" ? "已交付" : "统筹组长",
    });
  }
  const members = [...memberMap.values()];

  const latestLive = pickLatestHeartbeat(missionSup);
  const meaningfulNote = pickMeaningfulMissionNote(data.missionNotes[mission.id]?.latestUpdate);
  let liveActivity: MissionBoardActivity | null = null;
  if (latestLive && lane !== "done" && !cancelled) {
    const full = latestLive.hb.detail
      ? `${latestLive.roleName} · ${latestLive.hb.phaseLabel}：${latestLive.hb.detail}`
      : `${latestLive.roleName} · ${latestLive.hb.phaseLabel}`;
    const short = latestLive.hb.detail
      ? `${latestLive.roleName} ${latestLive.hb.phaseLabel} · ${latestLive.hb.detail}`
      : `${latestLive.roleName} · ${latestLive.hb.phaseLabel}`;
    const liveTone: LiveActivityTone =
      latestLive.hb.phase === "waiting_approval" || latestLive.hb.phase === "draining" ? "warn" : "working";
    const liveDir = roleDir.get(latestLive.hb.roleId);
    liveActivity = {
      tone: liveTone,
      text: short,
      fullText: full,
      roleId: latestLive.hb.roleId,
      roleKind: liveDir?.kind ?? "specialist",
      departmentId: liveDir?.deptId ?? dept?.id ?? null,
      roleName: latestLive.roleName,
      phaseLabel: latestLive.hb.phaseLabel,
      phaseAttr: latestLive.hb.phase,
    };
  } else if (meaningfulNote) {
    const noteTone: LiveActivityTone = lane === "done"
      ? "done"
      : lane === "attention"
        ? "warn"
        : lane === "running"
          ? "working"
          : "paused";
    liveActivity = { tone: noteTone, text: meaningfulNote, fullText: meaningfulNote };
  } else if (queueEntry) {
    const qText = `等待「${queueEntry.waitingOnTitle}」完成后自动启动`;
    liveActivity = { tone: "paused", text: qText, fullText: qText };
  } else if (attentionReason) {
    liveActivity = { tone: "warn", text: attentionReason, fullText: `${mission.title} · ${attentionReason}` };
  }

  const primaryRoleId = latestLive?.hb.roleId
    ?? members[0]?.roleId
    ?? dept?.specialists.find(s => s.status === "active")?.id
    ?? dept?.head.id
    ?? null;

  return {
    mission,
    lane,
    cancelled,
    departmentId: dept?.id ?? null,
    departmentName: dept?.name ?? "跨组协作",
    statusLabel,
    statusTone,
    progress,
    members,
    subtasks,
    liveActivity,
    artifactId: resolveMissionArtifactId(data, mission.id, mission.resultArtifactId),
    primaryRoleId,
    hasUnresolved,
    attentionReason,
    queueEntry,
  };
}

/**
 * Aggregates formal missions ONLY (never casual chat or standalone runs) into 4 Kanban lanes + cancelled list.
 */
export function buildMissionBoardData(
  data: ConsoleProjection,
  supervision?: AggregatedSupervision,
): MissionBoardData {
  const roleDir = resolveMissionRoleDirectory(data.snapshot.departments);
  const roleIndexMap = buildDepartmentRoleIndexMap(data.snapshot.departments, data.snapshot.executive.id);
  const seen = new Set<MissionId>();
  const allMissions: Mission[] = [];
  for (const m of [...data.snapshot.missions, ...(data.snapshot.completedMissions ?? [])]) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    allMissions.push(m);
  }

  const cards: MissionBoardCard[] = [];
  const cancelledCards: MissionBoardCard[] = [];
  for (const mission of allMissions) {
    const card = buildCardForMission({ mission, data, supervision, roleDir, roleIndexMap });
    if (card.cancelled) cancelledCards.push(card);
    else cards.push(card);
  }

  const byLane = groupMissionBoardByLane(cards);
  return {
    cards,
    cancelledCards,
    byLane,
    counts: {
      running: byLane.running.length,
      attention: byLane.attention.length,
      queued: byLane.queued.length,
      done: byLane.done.length,
      cancelled: cancelledCards.length,
      total: cards.length,
    },
  };
}

export function groupMissionBoardByLane(
  cards: readonly MissionBoardCard[],
): Readonly<Record<MissionBoardLane, readonly MissionBoardCard[]>> {
  const grouped: Record<MissionBoardLane, MissionBoardCard[]> = {
    queued: [],
    running: [],
    attention: [],
    done: [],
  };
  for (const card of cards) {
    if (!card.cancelled) grouped[card.lane].push(card);
  }
  return grouped;
}

export function filterMissionBoardCards(
  cards: readonly MissionBoardCard[],
  filter: { readonly departmentId?: DepartmentId | "all" | undefined; readonly query?: string | undefined },
): readonly MissionBoardCard[] {
  const deptFilter = filter.departmentId && filter.departmentId !== "all" ? filter.departmentId : null;
  const q = filter.query?.trim().toLowerCase() ?? "";
  return cards.filter(card => {
    if (deptFilter && card.departmentId !== deptFilter) return false;
    if (!q) return true;
    if (card.mission.title.toLowerCase().includes(q)) return true;
    if (card.departmentName.toLowerCase().includes(q)) return true;
    if (card.liveActivity?.fullText.toLowerCase().includes(q)) return true;
    if (card.members.some(m => m.roleTitle.toLowerCase().includes(q))) return true;
    if (card.subtasks.some(s => s.title.toLowerCase().includes(q))) return true;
    return false;
  });
}

import type { ApprovalCard, ArtifactId, ChatApprovalCard, DepartmentView, MissionId, RoleId } from "@pios/contracts";
import { resolveMissionArtifactId } from "./mission-artifacts.ts";
import type { FormattedIncident } from "./supervision-types.ts";
import type { ConsoleProjection, UnresolvedEffectItem } from "./types.ts";

export interface OwnerPendingBreakdown {
  readonly approvals: number;
  readonly chatApprovals: number;
  readonly ownerEscalations: number;
  readonly unresolvedEffects: number;
  readonly browserTakeovers: number;
  readonly total: number;
}

export type OwnerSummaryTone = "attention" | "active" | "done" | "idle";

export interface OwnerHeadlineSummary {
  readonly tone: OwnerSummaryTone;
  readonly text: string;
  readonly pending: OwnerPendingBreakdown;
  readonly activeMissionCount: number;
  readonly pausedMissionCount: number;
  readonly queuedMissionCount: number;
  readonly latestCompletedMissionId: MissionId | null;
  readonly latestCompletedArtifactId: ArtifactId | null;
}

type PendingSources = {
  readonly approvals: readonly ApprovalCard[];
  readonly chatApprovals: readonly ChatApprovalCard[];
  readonly ownerEscalations: readonly FormattedIncident[];
  readonly unresolvedEffects: readonly UnresolvedEffectItem[];
  readonly scenes: ConsoleProjection["scenes"];
  readonly departments: readonly DepartmentView[];
};

function countPending(input: Omit<PendingSources, "approvals"> & {
  readonly approvals: readonly Pick<ApprovalCard, "state">[];
}): OwnerPendingBreakdown {
  const awaitingTakeover = new Set<RoleId>();
  const checkScene = (id: RoleId) => {
    const scene = input.scenes[id];
    if (scene?.awaitingTakeover && scene.liveBrowser?.state !== "human_control") awaitingTakeover.add(id);
  };
  for (const dept of input.departments) {
    if (dept.lifecycle === "archived") continue;
    checkScene(dept.head.id);
    for (const specialist of dept.specialists) {
      if (specialist.status === "active") checkScene(specialist.id);
    }
  }

  const approvals = input.approvals.filter(card => card.state === "pending").length;
  const chatApprovals = input.chatApprovals.filter(card => card.state === "pending").length;
  const ownerEscalations = input.ownerEscalations.length;
  const unresolvedEffects = input.unresolvedEffects.length;
  const browserTakeovers = awaitingTakeover.size;
  const total = approvals + chatApprovals + ownerEscalations + unresolvedEffects + browserTakeovers;
  return { approvals, chatApprovals, ownerEscalations, unresolvedEffects, browserTakeovers, total };
}

export function computeOwnerPendingBreakdown(input: PendingSources): OwnerPendingBreakdown {
  return countPending(input);
}

function clipTitle(title: string, limit: number): string {
  const chars = Array.from(title.trim().replace(/\s+/g, " "));
  return chars.length > limit ? `${chars.slice(0, limit - 1).join("")}…` : chars.join("");
}

export function buildOwnerHeadlineSummary(input: {
  readonly data: ConsoleProjection;
  readonly chatApprovals: readonly ChatApprovalCard[];
  readonly ownerEscalations: readonly FormattedIncident[];
}): OwnerHeadlineSummary {
  const { data, chatApprovals, ownerEscalations } = input;
  const { snapshot } = data;
  const pending = countPending({
    // The projection has already removed stale snapshot approvals using the latest task trees.
    approvals: data.approvals, chatApprovals, ownerEscalations,
    unresolvedEffects: data.unresolvedEffects, scenes: data.scenes, departments: snapshot.departments,
  });
  const queue = snapshot.missionQueue ?? {};
  const active = snapshot.missions.filter(m => m.controlState === "active" || m.controlState === "pausing");
  const allPaused = snapshot.missions.filter(m => m.controlState === "paused");
  const queued = allPaused.filter(m => Boolean(queue[m.id]));
  const paused = allPaused.filter(m => !queue[m.id]);
  const base = {
    pending, activeMissionCount: active.length, pausedMissionCount: paused.length, queuedMissionCount: queued.length,
    latestCompletedMissionId: null, latestCompletedArtifactId: null,
  };
  if (pending.total > 0) {
    return { ...base, tone: "attention", text: pending.browserTakeovers === pending.total
      ? "有网页登录或验证需要你接手，处理完后会继续推进"
      : `有 ${pending.total} 件事等你确认，确认后会继续推进` };
  }
  if (active[0]) {
    if (queued.length > 0) {
      return { ...base, tone: "active", text: active.length === 1
        ? `正在推进「${clipTitle(active[0].title, 20)}」，另有 ${queued.length} 项排队待自动接力`
        : `正在推进「${clipTitle(active[0].title, 18)}」等 ${active.length} 项工作，另有 ${queued.length} 项排队待自动接力` };
    }
    return { ...base, tone: "active", text: active.length === 1
      ? `正在推进「${clipTitle(active[0].title, 24)}」，目前不需要你操作`
      : `正在推进「${clipTitle(active[0].title, 20)}」等 ${active.length} 项工作，目前不需要你操作` };
  }
  if (queued[0]) {
    return { ...base, tone: "active", text: queued.length === 1
      ? `「${clipTitle(queued[0].title, 24)}」正在排队等待自动启动`
      : `「${clipTitle(queued[0].title, 20)}」等 ${queued.length} 项工作正在排队等待自动启动` };
  }
  if (paused[0]) {
    return { ...base, tone: "idle", text: paused.length === 1
      ? `「${clipTitle(paused[0].title, 24)}」已暂停，需要时可恢复`
      : `有 ${paused.length} 项工作已暂停，需要时可恢复` };
  }
  const completed = snapshot.completedMissions?.find(m => m.controlState === "completed")
    ?? snapshot.missions.find(m => m.controlState === "completed");
  if (completed) {
    return {
      ...base, tone: "done", text: "近期工作已完成，目前没有需要你确认的事",
      latestCompletedMissionId: completed.id,
      latestCompletedArtifactId: resolveMissionArtifactId(data, completed.id, completed.resultArtifactId),
    };
  }
  return { ...base, tone: "idle", text: "一切就绪，目前没有需要你确认的事" };
}

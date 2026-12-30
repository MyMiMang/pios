import type { ChatApprovalCard, DepartmentView, RoleId, WorkProgress } from "@pios/contracts";
import { countOwnerEscalatedIncidents } from "./supervision-types.ts";
import type { ConsoleProjection } from "./types.ts";

export interface ActiveRoleOption {
  readonly id: RoleId;
  readonly label: string;
}

export interface WorkbenchDerivedMetrics {
  readonly workProgress: readonly WorkProgress[];
  readonly awaitingTakeoverCount: number;
  readonly pendingHeadDecisionsCount: number;
  readonly totalPending: number;
  readonly pendingLearnCount: number;
  readonly globalMemoryCount: number;
}

export function collectActiveRoleOptions(departments: readonly DepartmentView[]): readonly ActiveRoleOption[] {
  return departments
    .filter(d => d.lifecycle !== "archived")
    .flatMap(d => [d.head, ...d.specialists])
    .filter(r => r.status === "active")
    .map(r => {
      const dept = departments.find(d => d.id === r.departmentId);
      return { id: r.id, label: dept ? `${dept.name} · ${r.profile.title}` : r.profile.title };
    });
}

export function deriveWorkbenchMetrics(input: {
  readonly data: ConsoleProjection;
  readonly isDemo: boolean;
  readonly rawWorkProgress: readonly WorkProgress[];
  readonly chatApprovals: readonly ChatApprovalCard[];
  readonly pendingDesignCount: number;
}): WorkbenchDerivedMetrics {
  const { data, isDemo, rawWorkProgress, chatApprovals, pendingDesignCount } = input;
  const cancelledTasks = new Set(data.snapshot.tasks.filter(t => t.state === "cancelled").map(t => t.id));
  const openMissions = new Set(data.snapshot.missions.map(m => m.id));
  const workProgress = rawWorkProgress.filter(item => item.kind === "async"
    || (openMissions.has(item.task.missionId) && !cancelledTasks.has(item.task.taskId)));
  const pendingApprovals = data.approvals.filter(a => a.state === "pending").length;
  const pendingChatApprovals = chatApprovals.filter(a => a.state === "pending").length;
  const pendingHeadDecisionsCount = (data.snapshot.pendingHeadDecisions ?? []).filter(d => d.state === "pending").length;
  const awaitingTakeoverCount = Object.values(data.scenes).filter(s => s?.awaitingTakeover).length;
  const ownerEscalatedCount = countOwnerEscalatedIncidents(data.missionTrees);
  const totalPending = pendingApprovals + pendingChatApprovals + pendingHeadDecisionsCount + awaitingTakeoverCount
    + ownerEscalatedCount + data.unresolvedEffects.length;
  const pendingLearnCount = (isDemo
    ? data.learnings.filter(l => l.status === "pending").length
    : (data.evolution?.proposals.filter(p => p.status === "proposed" || p.status === "verified").length ?? 0)
  ) + pendingDesignCount;
  const globalMemoryCount = isDemo ? data.rules.length : (data.ruleBook?.rules.length ?? 0);
  return { workProgress, awaitingTakeoverCount, pendingHeadDecisionsCount, totalPending, pendingLearnCount, globalMemoryCount };
}

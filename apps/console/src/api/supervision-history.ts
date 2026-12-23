import type {
  ApprovalCard, ApprovalId, ApprovalKind, CompanyEventEnvelope, IncidentId, IncidentRecord, MissionTree, RoleId, TaskId,
} from "@pios/contracts";
import type { ClosedApprovalRecord, FormattedIncident, RoleNameLookup } from "./supervision-types.ts";

const AUTO_CLOSED_INCIDENT_SUFFIX = "，系统自动关闭此过期异常工单";

const APPROVAL_KIND_LABELS: Readonly<Record<ApprovalKind, string>> = {
  tool: "工具权限",
  computer: "电脑访问",
  outbound: "外发确认",
  question: "需你回答",
  org: "组织调整",
};

function lookupHistoryRoleName(roleNames: RoleNameLookup, roleId: RoleId): string | null {
  if (roleNames instanceof Map) return roleNames.get(roleId) ?? null;
  const raw = (roleNames as Readonly<Record<string, string>>)[roleId];
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export function isAutoClosedIncident(incident: Pick<IncidentRecord, "state" | "resolutionNote" | "detail">): boolean {
  if (incident.state !== "resolved") return false;
  if (incident.detail && typeof incident.detail === "object" && incident.detail.autoClosed === true) {
    return true;
  }
  const note = incident.resolutionNote?.trim() ?? "";
  return note.endsWith(AUTO_CLOSED_INCIDENT_SUFFIX);
}

export function compareResolvedIncidents(a: FormattedIncident, b: FormattedIncident): number {
  const timeA = a.resolvedAt ?? a.updatedAt;
  const timeB = b.resolvedAt ?? b.updatedAt;
  if (timeA !== timeB) return timeB - timeA;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return b.createdAt - a.createdAt;
}

export function extractCompletedTreeResolvedIncidents(
  completedMissionTrees: Readonly<Record<string, MissionTree>> | undefined,
  roleNames: RoleNameLookup,
  formatIncidentFn: (
    incident: IncidentRecord,
    roleNames: RoleNameLookup,
    taskTitles?: ReadonlyMap<TaskId, string>,
  ) => FormattedIncident,
): {
  readonly incidents: readonly FormattedIncident[];
  readonly taskEffectiveOwners: ReadonlyMap<IncidentId, RoleId>;
} {
  if (!completedMissionTrees) {
    return { incidents: [], taskEffectiveOwners: new Map() };
  }
  const byId = new Map<IncidentId, FormattedIncident>();
  const taskEffectiveOwners = new Map<IncidentId, RoleId>();

  for (const tree of Object.values(completedMissionTrees)) {
    const rawIncidents = tree.incidents ?? [];
    if (rawIncidents.length === 0) continue;
    const taskTitles = new Map<TaskId, string>();
    const effectiveOwnerByTask = new Map<TaskId, RoleId>();
    for (const task of tree.tasks ?? []) {
      taskTitles.set(task.id, task.spec.title);
      const eff = (typeof task.effectiveOwnerRoleId === "string" && task.effectiveOwnerRoleId.trim())
        ? task.effectiveOwnerRoleId
        : (task.reassignment?.roleId ?? task.ownerRoleId);
      effectiveOwnerByTask.set(task.id, eff);
    }
    for (const raw of rawIncidents) {
      if (raw.state !== "resolved" || byId.has(raw.id)) continue;
      const formatted = formatIncidentFn(raw, roleNames, taskTitles);
      byId.set(formatted.id, formatted);
      if (raw.taskId) {
        const effOwner = effectiveOwnerByTask.get(raw.taskId);
        if (effOwner) taskEffectiveOwners.set(raw.id, effOwner);
      }
    }
  }

  return {
    incidents: [...byId.values()].sort(compareResolvedIncidents),
    taskEffectiveOwners,
  };
}

export function mergeResolvedIncidents(
  lists: readonly (readonly FormattedIncident[])[],
): readonly FormattedIncident[] {
  const byId = new Map<IncidentId, FormattedIncident>();
  for (const list of lists) {
    for (const inc of list) {
      if (inc.isActive || byId.has(inc.id)) continue;
      byId.set(inc.id, inc);
    }
  }
  return [...byId.values()].sort(compareResolvedIncidents);
}

function isClosedHistoryApproval(card: ApprovalCard): boolean {
  return card.state === "cancelled" || card.state === "expired";
}

function formatClosedApproval(
  card: ApprovalCard,
  tree: MissionTree,
  roleNames: RoleNameLookup,
  taskTitles: ReadonlyMap<TaskId, string>,
): ClosedApprovalRecord {
  const note = card.decisionNote?.trim() ?? "";
  const state = card.state as Exclude<ApprovalCard["state"], "pending">;
  const autoClosed = state === "expired" || note.includes("这张审批卡已自动关闭")
    || note.includes("系统自动关闭此审批卡");
  const stateLabel = autoClosed ? "已自动关闭" : "已关闭";
  const reasonText = note || (state === "expired" ? "审批已超过有效期。" : "原记录未注明关闭原因。");
  const originText = card.originPath.filter(Boolean).slice(0, 3).join(" · ");
  const requesterLabel = originText || lookupHistoryRoleName(roleNames, card.requester) || "小组成员";
  // Expiry and consumption timestamps are not the closure audit timestamp.
  const closedAt = null;
  return {
    id: card.id,
    missionId: card.missionId,
    missionTitle: tree.root.title || null,
    taskId: card.taskId,
    taskTitle: card.taskId ? (taskTitles.get(card.taskId) ?? null) : null,
    kind: card.kind,
    kindLabel: APPROVAL_KIND_LABELS[card.kind],
    requesterLabel,
    action: card.action,
    state,
    stateLabel,
    autoClosed,
    reasonText,
    closedAt,
    expiresAt: card.expiresAt,
  };
}

export function extractClosedApprovals(
  missionTrees: Readonly<Record<string, MissionTree>>,
  completedMissionTrees: Readonly<Record<string, MissionTree>> | undefined,
  roleNames: RoleNameLookup,
): readonly ClosedApprovalRecord[] {
  const byId = new Map<ApprovalId, ClosedApprovalRecord>();
  const allTrees = [
    ...Object.values(missionTrees),
    ...Object.values(completedMissionTrees ?? {}),
  ];
  for (const tree of allTrees) {
    const rawApprovals = tree.approvals ?? [];
    if (rawApprovals.length === 0) continue;
    const taskTitles = new Map<TaskId, string>();
    for (const t of tree.tasks ?? []) taskTitles.set(t.id, t.spec.title);
    for (const card of rawApprovals) {
      if (!isClosedHistoryApproval(card) || byId.has(card.id)) continue;
      byId.set(card.id, formatClosedApproval(card, tree, roleNames, taskTitles));
    }
  }
  return [...byId.values()].sort((a, b) => {
    const timeA = a.closedAt ?? a.expiresAt;
    const timeB = b.closedAt ?? b.expiresAt;
    if (timeA !== timeB) return timeB - timeA;
    return b.id.localeCompare(a.id);
  });
}

export interface ApprovalClosureAudit {
  readonly closedAt: number;
  readonly reasonText: string;
}

export function collectApprovalClosureAudit(
  events: readonly CompanyEventEnvelope[],
  target: Map<string, ApprovalClosureAudit>,
): void {
  for (const event of events) {
    if (event.entityType !== "approval" || (event.kind !== "approval.cancelled" && event.kind !== "approval.expired")
      || event.payload.by !== "system" || event.payload.autoClosed !== true) continue;
    const { closedAt } = event.payload;
    if (typeof closedAt !== "number" || !Number.isSafeInteger(closedAt) || closedAt <= 0 || !event.safeSummary.trim()) continue;
    target.set(event.entityId, { closedAt, reasonText: event.safeSummary });
  }
}

export function formatClosedCardTime(ts: number | null): { readonly short: string; readonly full: string } | null {
  if (ts === null || !Number.isFinite(ts) || ts <= 0) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const mm = pad(d.getMonth() + 1);
  const dd = pad(d.getDate());
  const hh = pad(d.getHours());
  const mi = pad(d.getMinutes());
  const ss = pad(d.getSeconds());
  return {
    short: `${mm}-${dd} ${hh}:${mi}`,
    full: `${d.getFullYear()}-${mm}-${dd} ${hh}:${mi}:${ss}`,
  };
}

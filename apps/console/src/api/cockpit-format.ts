import type { ConsoleSnapshot, RoleId, RunId } from "@pios/contracts";
import type { AggregatedSupervision } from "./supervision-types.ts";

export type CockpitAlertTone = "danger" | "warn" | "accent";

export interface CockpitQuickAlert {
  readonly key: string;
  readonly roleId: RoleId;
  readonly roleName: string;
  readonly label: string;
  readonly tone: CockpitAlertTone;
}

export interface OrganizationCockpitSummary {
  readonly activeDepartmentCount: number;
  readonly activeMemberCount: number;
  readonly liveHeartbeatCount: number;
  readonly reassignedTaskCount: number;
  readonly activeIncidentCount: number;
  readonly ownerAttentionCount: number;
  readonly fullAccessEnabled: boolean;
  readonly permissionModeLabel: string;
  readonly quickAlerts: readonly CockpitQuickAlert[];
}

const MAX_QUICK_ALERTS = 4;

function clipShort(raw: string, maxLen: number): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

export function buildOrganizationCockpitSummary(params: {
  readonly snapshot: Pick<ConsoleSnapshot, "departments" | "executive">;
  readonly supervision: AggregatedSupervision;
  readonly fullAccessEnabled: boolean;
}): OrganizationCockpitSummary {
  const { snapshot, supervision, fullAccessEnabled } = params;
  const activeDepts = snapshot.departments.filter(d => d.lifecycle !== "archived");

  let activeMemberCount = 0;
  const deptRoleNames = new Map<RoleId, string>();
  for (const dept of snapshot.departments) {
    deptRoleNames.set(dept.head.id, dept.head.profile.title);
    for (const sp of dept.specialists) {
      deptRoleNames.set(sp.id, sp.profile.title);
    }
  }
  for (const dept of activeDepts) {
    if (dept.head.status !== "retired") activeMemberCount += 1;
    for (const sp of dept.specialists) {
      if (sp.status !== "retired") activeMemberCount += 1;
    }
  }

  const liveRunIds = new Set<RunId>();
  for (const roleItem of Object.values(supervision.byRole)) {
    if (roleItem.latestHeartbeat) liveRunIds.add(roleItem.latestHeartbeat.runId);
  }
  let reassignedTaskCount = 0;
  for (const missionSummary of Object.values(supervision.byMission)) {
    for (const task of missionSummary.tasks) {
      if (task.latestHeartbeat) liveRunIds.add(task.latestHeartbeat.runId);
      if (task.owner.reassigned && task.state !== "passed" && task.state !== "cancelled") {
        reassignedTaskCount += 1;
      }
    }
  }

  const quickAlerts: CockpitQuickAlert[] = [];
  const seenRoleIds = new Set<RoleId>();

  // Priority 1: Active incidents (already sorted owner -> escalated -> normal, then newest first)
  for (const inc of supervision.allActiveIncidents) {
    if (quickAlerts.length >= MAX_QUICK_ALERTS) break;
    const targetRoleId = deptRoleNames.has(inc.ownerRoleId)
      ? inc.ownerRoleId
      : (inc.supervisorRoleId && deptRoleNames.has(inc.supervisorRoleId)
        ? inc.supervisorRoleId
        : inc.ownerRoleId);
    if (seenRoleIds.has(targetRoleId)) continue;
    seenRoleIds.add(targetRoleId);
    const roleName = deptRoleNames.get(targetRoleId) ?? inc.ownerRoleName;
    const tone: CockpitAlertTone = inc.level === "owner" ? "danger" : "warn";
    const label = inc.level === "owner"
      ? `需老板关注 · ${inc.kindLabel}`
      : inc.level === "escalated"
        ? `已升级 · ${inc.kindLabel}`
        : inc.kindLabel;
    quickAlerts.push({
      key: `inc-${inc.id}`,
      roleId: targetRoleId,
      roleName,
      label,
      tone,
    });
  }

  // Priority 2: Active live heartbeats (newest first)
  if (quickAlerts.length < MAX_QUICK_ALERTS) {
    const liveRoles = Object.values(supervision.byRole)
      .filter(r => r.latestHeartbeat !== null && !seenRoleIds.has(r.roleId))
      .sort((a, b) => (b.latestHeartbeat!.lastHeartbeatAt - a.latestHeartbeat!.lastHeartbeatAt));
    for (const roleItem of liveRoles) {
      if (quickAlerts.length >= MAX_QUICK_ALERTS) break;
      const hb = roleItem.latestHeartbeat!;
      seenRoleIds.add(roleItem.roleId);
      const tone: CockpitAlertTone = hb.tone === "warn" ? "warn" : "accent";
      const label = hb.detail
        ? `${hb.phaseLabel} · ${clipShort(hb.detail, 14)}`
        : hb.phaseLabel;
      quickAlerts.push({
        key: `hb-${hb.runId}`,
        roleId: roleItem.roleId,
        roleName: deptRoleNames.get(roleItem.roleId) ?? roleItem.roleName,
        label,
        tone,
      });
    }
  }

  return {
    activeDepartmentCount: activeDepts.length,
    activeMemberCount,
    liveHeartbeatCount: liveRunIds.size,
    reassignedTaskCount,
    activeIncidentCount: supervision.allActiveIncidents.length,
    ownerAttentionCount: supervision.ownerEscalatedIncidents.length,
    fullAccessEnabled,
    permissionModeLabel: fullAccessEnabled ? "完全权限模式" : "标准确认模式",
    quickAlerts,
  };
}

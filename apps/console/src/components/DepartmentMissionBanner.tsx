import type {
  ArtifactId, ConsoleSnapshot, DepartmentView, Mission, MissionId, MissionQueueEntry, MissionTree, RoleId,
} from "@pios/contracts";
import { resolveMessageOwnerRoleId } from "../api/chat-format.ts";
import {
  ActiveWorkSummaryBar, buildDepartmentActiveMemberChips, isActiveMissionState, type ActiveWorkItem,
} from "./ActiveWorkSummaryBar.tsx";

interface DepartmentMissionBannerProps {
  readonly department: DepartmentView;
  readonly currentRoleId: RoleId;
  readonly snapshot: ConsoleSnapshot;
  readonly missionTrees?: Readonly<Record<string, MissionTree>> | undefined;
  readonly completedMissionTrees?: Readonly<Record<string, MissionTree>> | undefined;
  readonly defaultExpanded?: boolean | undefined;
  readonly onSelectRole?: ((roleId: RoleId) => void) | undefined;
  readonly onGoFiles?: ((missionId: MissionId, artifactId?: ArtifactId | null) => void) | undefined;
}

function missionControlMeta(
  state: Mission["controlState"],
  hasRunning: boolean,
  queueEntry?: MissionQueueEntry,
): { readonly label: string; readonly tone: ActiveWorkItem["statusTone"]; readonly title?: string } {
  switch (state) {
    case "active":
      return hasRunning ? { label: "推进中", tone: "accent" } : { label: "未结项", tone: "muted" };
    case "pausing":
      return { label: "正在停下", tone: "warn" };
    case "paused":
      return queueEntry
        ? {
          label: `排队 #${queueEntry.position}`,
          tone: "muted",
          title: `同仓排队中：等「${queueEntry.waitingOnTitle}」完成后自动启动`,
        }
        : { label: "已暂停", tone: "warn" };
    case "completed":
    case "cancelled":
      return { label: "", tone: "muted" };
  }
}

function collectActiveDepartmentMissions(
  department: DepartmentView,
  snapshot: ConsoleSnapshot,
  missionTrees: Readonly<Record<string, MissionTree>>,
): readonly Mission[] {
  const deptRoleIds = new Set<RoleId>([department.head.id, ...department.specialists.map(s => s.id)]);
  const msgOwnerById = new Map<string, RoleId | null>();
  for (const msg of snapshot.messages) {
    msgOwnerById.set(msg.id, resolveMessageOwnerRoleId(msg, snapshot));
  }

  const active: Mission[] = [];
  const seen = new Set<MissionId>();
  for (const mission of snapshot.missions) {
    if (!isActiveMissionState(mission.controlState) || seen.has(mission.id)) continue;
    const tree = missionTrees[mission.id];
    const hasDeptTask = snapshot.tasks.some(t => t.missionId === mission.id && t.departmentId === department.id)
      || Boolean(tree?.tasks.some(t => t.departmentId === department.id));
    const sourceOwner = msgOwnerById.get(mission.sourceMessageId) ?? null;
    const dispatchedByDept = sourceOwner !== null && deptRoleIds.has(sourceOwner);
    if (department.missionId === mission.id || hasDeptTask || dispatchedByDept) {
      seen.add(mission.id);
      active.push(mission);
    }
  }
  return active;
}

export function DepartmentMissionBanner({
  department,
  currentRoleId,
  snapshot,
  missionTrees = {},
  defaultExpanded = false,
  onSelectRole,
}: DepartmentMissionBannerProps) {
  const missions = collectActiveDepartmentMissions(department, snapshot, missionTrees);
  if (missions.length === 0) return null;

  const items: readonly ActiveWorkItem[] = missions.map(mission => {
    const tree = missionTrees[mission.id];
    const hasRunning = snapshot.running.some(r => r.missionId === mission.id && r.state === "running");
    const queueEntry = snapshot.missionQueue?.[mission.id];
    const meta = missionControlMeta(mission.controlState, hasRunning, queueEntry);
    const members = buildDepartmentActiveMemberChips(mission, department, snapshot, tree);
    return {
      key: `dept-mission:${mission.id}`,
      kind: "mission",
      title: mission.title,
      statusLabel: meta.label,
      statusTone: meta.tone,
      statusTitle: meta.title,
      ticking: mission.controlState === "active" && hasRunning,
      elapsedMs: 0,
      missionId: mission.id,
      members,
    };
  });

  return (
    <ActiveWorkSummaryBar
      scope={department.id}
      items={items}
      currentRoleId={currentRoleId}
      defaultExpanded={defaultExpanded}
      bannerDataAttr={department.id}
      itemDataAttrPrefix="dept"
      onSelectRole={onSelectRole}
    />
  );
}

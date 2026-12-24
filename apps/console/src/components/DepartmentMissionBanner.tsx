import type {
  ArtifactId, ConsoleSnapshot, DepartmentView, Mission, MissionId, MissionQueueEntry, MissionTree, RoleId, Run, Task,
} from "@pios/contracts";
import { resolveMessageOwnerRoleId } from "../api/chat-format.ts";

interface DepartmentMissionBannerProps {
  readonly department: DepartmentView;
  readonly currentRoleId: RoleId;
  readonly snapshot: ConsoleSnapshot;
  readonly missionTrees?: Readonly<Record<string, MissionTree>> | undefined;
  readonly completedMissionTrees?: Readonly<Record<string, MissionTree>> | undefined;
  readonly onSelectRole?: ((roleId: RoleId) => void) | undefined;
  readonly onGoFiles?: ((missionId: MissionId, artifactId?: ArtifactId | null) => void) | undefined;
}

interface MissionMemberPill {
  readonly key: string;
  readonly roleId: RoleId;
  readonly roleTitle: string;
  readonly taskTitle: string;
  readonly statusLabel: string;
  readonly tone: "working" | "review" | "done" | "warn" | "muted";
}

function missionControlMeta(
  state: Mission["controlState"],
  hasRunning: boolean,
  queueEntry?: MissionQueueEntry,
): { readonly label: string; readonly tone: string } {
  switch (state) {
    case "active": return hasRunning ? { label: "推进中", tone: "tag-accent" } : { label: "未结项", tone: "" };
    case "pausing": return { label: "正在停下", tone: "tag-warn" };
    case "paused": return queueEntry ? { label: `排队 #${queueEntry.position}`, tone: "" } : { label: "已暂停", tone: "tag-warn" };
    case "completed": return { label: "已完成", tone: "tag-ok" };
    case "cancelled": return { label: "已取消", tone: "" };
  }
}

function taskStatusMeta(
  task: Task,
  running: readonly Run[],
): { readonly label: string; readonly tone: MissionMemberPill["tone"] } {
  if (task.state === "cancelled") return { label: "已取消", tone: "muted" };
  const liveRun = running.find(
    r => r.target.kind === "task" && r.target.taskId === task.id,
  );
  if (liveRun?.state === "waiting_approval") return { label: "待确认", tone: "warn" };
  if (liveRun?.state === "draining") return { label: "停下中", tone: "warn" };
  if (liveRun?.state === "queued") return { label: "排队中", tone: "working" };
  if (liveRun?.state === "running") {
    return { label: "执行中", tone: "working" };
  }
  switch (task.state) {
    case "running": return { label: "执行中", tone: "working" };
    case "queued": return { label: "排队中", tone: "working" };
    case "review": return { label: "待验收", tone: "review" };
    case "returned": return { label: "返工中", tone: "warn" };
    case "passed": return { label: "已完成", tone: "done" };
    case "failed": return { label: "需处理", tone: "warn" };
  }
}

function collectDepartmentMissions(
  department: DepartmentView,
  snapshot: ConsoleSnapshot,
  missionTrees: Readonly<Record<string, MissionTree>>,
  completedMissionTrees: Readonly<Record<string, MissionTree>>,
): readonly Mission[] {
  const deptRoleIds = new Set<RoleId>([department.head.id, ...department.specialists.map(s => s.id)]);
  const msgOwnerById = new Map<string, RoleId | null>();
  for (const msg of snapshot.messages) {
    msgOwnerById.set(msg.id, resolveMessageOwnerRoleId(msg, snapshot));
  }

  const seen = new Map<MissionId, Mission>();
  const addIfRelevant = (mission: Mission) => {
    if (seen.has(mission.id)) return;
    const tree = missionTrees[mission.id] ?? completedMissionTrees[mission.id];
    const hasDeptTask = snapshot.tasks.some(t => t.missionId === mission.id && t.departmentId === department.id)
      || Boolean(tree?.tasks.some(t => t.departmentId === department.id));
    const sourceOwner = msgOwnerById.get(mission.sourceMessageId) ?? null;
    const dispatchedByDept = sourceOwner !== null && deptRoleIds.has(sourceOwner);
    if (department.missionId === mission.id || hasDeptTask || dispatchedByDept) {
      seen.set(mission.id, mission);
    }
  };

  for (const m of snapshot.missions) addIfRelevant(m);
  for (const m of snapshot.completedMissions ?? []) addIfRelevant(m);
  for (const tree of Object.values(completedMissionTrees)) addIfRelevant(tree.root);

  const active: Mission[] = [];
  const finished: Mission[] = [];
  for (const m of seen.values()) {
    if (m.controlState === "completed" || m.controlState === "cancelled") finished.push(m);
    else active.push(m);
  }
  return [...active.slice(0, 3), ...finished.slice(0, active.length > 0 ? 1 : 2)];
}

function buildMemberPills(
  mission: Mission,
  department: DepartmentView,
  snapshot: ConsoleSnapshot,
  tree: MissionTree | undefined,
): readonly MissionMemberPill[] {
  const roleTitles = new Map<RoleId, string>([
    [department.head.id, department.head.profile.title],
    ...department.specialists.map<[RoleId, string]>(s => [s.id, s.profile.title]),
  ]);

  const rawTasks = (tree?.tasks ?? snapshot.tasks.filter(t => t.missionId === mission.id))
    .filter(t => t.departmentId === department.id);
  const currentTasks = mission.controlState === "active" && rawTasks.some(t => t.state !== "cancelled")
    ? rawTasks.filter(t => t.state !== "cancelled") : rawTasks;
  const specialistTasks = currentTasks.filter(t => t.depth === 2);
  const chosenTasks = specialistTasks.length > 0 ? specialistTasks : currentTasks;

  const pills: MissionMemberPill[] = chosenTasks.map(task => {
    const st = taskStatusMeta(task, snapshot.running);
    const ownerId = task.effectiveOwnerRoleId;
    return {
      key: task.id,
      roleId: ownerId,
      roleTitle: roleTitles.get(ownerId) ?? "专员",
      taskTitle: task.spec.title,
      statusLabel: st.label,
      tone: st.tone,
    };
  });

  if (pills.length === 0 && mission.controlState === "active") {
    for (const sp of department.specialists.slice(0, 5)) {
      const spRun = snapshot.running.find(r => r.roleId === sp.id && r.missionId === mission.id);
      pills.push({
        key: `${mission.id}-${sp.id}`,
        roleId: sp.id,
        roleTitle: sp.profile.title,
        taskTitle: "",
        statusLabel: spRun ? "执行中" : "待分配",
        tone: spRun ? "working" : "muted",
      });
    }
  }
  return pills;
}

export function DepartmentMissionBanner({
  department,
  currentRoleId,
  snapshot,
  missionTrees = {},
  completedMissionTrees = {},
  onSelectRole,
  onGoFiles,
}: DepartmentMissionBannerProps) {
  const missions = collectDepartmentMissions(department, snapshot, missionTrees, completedMissionTrees);
  if (missions.length === 0) return null;

  return (
    <section
      className="dept-mission-banner"
      data-dept-mission-banner={department.id}
      aria-label="本组项目与专员进度"
    >
      {missions.map(mission => {
        const tree = missionTrees[mission.id] ?? completedMissionTrees[mission.id];
        const hasRunning = snapshot.running.some(r => r.missionId === mission.id && r.state === "running");
        const queueEntry = snapshot.missionQueue?.[mission.id];
        const meta = missionControlMeta(mission.controlState, hasRunning, queueEntry);
        const pills = buildMemberPills(mission, department, snapshot, tree);
        return (
          <div key={mission.id} className="dept-mission-row" data-dept-mission-id={mission.id}>
            <div className="dept-mission-head">
              <div className="dept-mission-title-wrap">
                <span className="dept-mission-title">{mission.title}</span>
                <span
                  className={`tag ${meta.tone}`}
                  title={queueEntry ? `同仓排队中：等「${queueEntry.waitingOnTitle}」完成后自动启动` : undefined}
                >{meta.label}</span>
              </div>
              {mission.controlState === "completed" && onGoFiles && (
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  data-dept-mission-files={mission.id}
                  onClick={() => onGoFiles(mission.id, mission.resultArtifactId)}
                >
                  看文件
                </button>
              )}
            </div>
            {pills.length > 0 && (
              <div className="dept-mission-chips">
                {pills.map(pill => {
                  const isCurrent = pill.roleId === currentRoleId;
                  return (
                    <button
                      key={pill.key}
                      type="button"
                      className={`dept-mission-chip is-${pill.tone}${isCurrent ? " is-current" : ""}`}
                      data-dept-mission-role={pill.roleId}
                      title={pill.taskTitle ? `${pill.roleTitle} · ${pill.taskTitle}` : pill.roleTitle}
                      onClick={() => onSelectRole?.(pill.roleId)}
                    >
                      <span className="dept-mission-chip-dot" aria-hidden="true" />
                      <span className="dept-mission-chip-name">{pill.roleTitle}</span>
                      <span className="dept-mission-chip-state">{pill.statusLabel}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

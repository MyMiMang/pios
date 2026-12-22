import type { ArtifactId, Mission, MissionId, RoleId } from "@pios/contracts";
import { findMissionDepartment, resolveMissionArtifactId } from "../api/mission-artifacts.ts";
import type { ConsoleProjection } from "../api/types.ts";

interface GlobalMissionsBoardProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly onSelectRole: (roleId: RoleId) => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onCancelMission?: ((id: MissionId) => void) | undefined;
  readonly onGoFiles?: ((missionId: MissionId, artifactId?: ArtifactId | null) => void) | undefined;
}

function summarizeMissionTaskProgress(
  data: Pick<ConsoleProjection, "snapshot" | "missionTrees" | "completedMissionTrees">,
  missionId: MissionId,
): { readonly done: number; readonly total: number } | null {
  const tree = data.missionTrees[missionId] ?? data.completedMissionTrees?.[missionId];
  const rawTasks = tree?.tasks ?? data.snapshot.tasks.filter(t => t.missionId === missionId);
  if (rawTasks.length === 0) return null;
  const specialistTasks = rawTasks.filter(t => t.depth === 2);
  const chosen = specialistTasks.length > 0 ? specialistTasks : rawTasks;
  const done = chosen.filter(t => t.state === "passed").length;
  return { done, total: chosen.length };
}

function missionStatusBadge(state: Mission["controlState"]): { readonly label: string; readonly cls: string } {
  switch (state) {
    case "active": return { label: "进行中", cls: "tag-accent" };
    case "pausing": return { label: "正在停下…", cls: "tag-warn" };
    case "paused": return { label: "已暂停", cls: "tag-warn" };
    case "completed": return { label: "已完成", cls: "tag-ok" };
    case "cancelled": return { label: "已取消", cls: "" };
  }
}

export function GlobalMissionsBoard({
  isDemo,
  data,
  onSelectRole,
  onPauseMission,
  onResumeMission,
  onCancelMission,
  onGoFiles,
}: GlobalMissionsBoardProps) {
  const activeMissions = data.snapshot.missions.filter(
    m => m.controlState === "active" || m.controlState === "pausing" || m.controlState === "paused",
  );
  const recentCompleted = (data.snapshot.completedMissions ?? [])
    .filter(m => m.controlState === "completed" && Boolean(resolveMissionArtifactId(data, m.id, m.resultArtifactId)))
    .slice(0, 3);
  const items = [...activeMissions, ...recentCompleted];

  return (
    <div className="orca-insp-card" data-global-missions-board="true">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span className="orca-insp-label">全局进行中项目（{activeMissions.length}）</span>
        {recentCompleted.length > 0 && (
          <span className="orca-insp-file-sub">近期交付 {recentCompleted.length}</span>
        )}
      </div>

      {items.length === 0 ? (
        <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          当前没有进行中的复杂项目；直接发消息给派司即可按需拉起专长小组。
        </div>
      ) : (
        <div className="global-missions-list">
          {items.map(m => {
            const dept = findMissionDepartment(data, m);
            const targetRole = dept?.specialists.find(s => s.status === "active") ?? dept?.head ?? null;
            const progress = summarizeMissionTaskProgress(data, m.id);
            const note = data.missionNotes[m.id]?.latestUpdate;
            const badge = missionStatusBadge(m.controlState);
            const hasUnresolved = data.unresolvedEffects.some(u => u.missionId === m.id);
            const isDone = m.controlState === "completed";

            return (
              <div key={m.id} className="global-mission-item" data-global-mission-id={m.id}>
                <div className="global-mission-head">
                  <span className="orca-insp-file-name" title={m.title}>{m.title}</span>
                  <span className={`tag ${badge.cls}`}>{badge.label}</span>
                </div>
                <div className="global-mission-meta">
                  {dept && <span>{dept.name}</span>}
                  {progress && <span className="tabular">{progress.done}/{progress.total} 项任务</span>}
                </div>
                {note && <div className="global-mission-note">{note}</div>}
                <div className="global-mission-actions">
                  {targetRole && (
                    <button
                      type="button"
                      className="btn btn-sm btn-soft"
                      data-global-mission-peek={m.id}
                      onClick={() => onSelectRole(targetRole.id)}
                    >
                      看看现场
                    </button>
                  )}
                  {isDone ? (
                    onGoFiles && (
                      <button
                        type="button"
                        className="btn btn-sm btn-soft"
                        data-global-mission-files={m.id}
                        onClick={() => onGoFiles(m.id, m.resultArtifactId)}
                      >
                        看文件
                      </button>
                    )
                  ) : m.controlState === "active" ? (
                    <button type="button" className="btn btn-sm" onClick={() => onPauseMission(m.id)}>
                      暂停
                    </button>
                  ) : m.controlState === "pausing" ? (
                    <button type="button" className="btn btn-sm" disabled>
                      停下中…
                    </button>
                  ) : m.controlState === "paused" ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-soft"
                        disabled={hasUnresolved}
                        onClick={() => onResumeMission(m.id)}
                      >
                        恢复
                      </button>
                      {!isDemo && onCancelMission && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger-ghost"
                          disabled={hasUnresolved}
                          onClick={() => onCancelMission(m.id)}
                        >
                          取消
                        </button>
                      )}
                    </>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

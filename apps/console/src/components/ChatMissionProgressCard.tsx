import type { ArtifactId, DepartmentView, Mission, MissionId, RoleId } from "@pios/contracts";
import { findCatalogModel, type ChannelOption } from "../api/catalog.ts";
import type { MissionSupervisionSummary } from "../api/supervision-format.ts";
import type { MissionProgressNote } from "../api/types.ts";
import { MissionSupervisionSection } from "./SupervisionStrip.tsx";

interface ChatMissionProgressCardProps {
  readonly isDemo: boolean;
  readonly mission: Mission;
  readonly dept: DepartmentView | null;
  readonly note: MissionProgressNote | undefined;
  readonly supervision: MissionSupervisionSummary | null;
  readonly hasUnresolved: boolean;
  readonly channels: readonly ChannelOption[];
  readonly fallbackModelLabel: string | undefined;
  readonly fallbackTime: string;
  readonly onPeekSpecialist: (roleId: RoleId) => void;
  readonly onGoFiles: (missionId: MissionId, artifactId?: ArtifactId | null) => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onCancelMission: (id: MissionId) => void;
  readonly onSetReplyMission: (id: MissionId) => void;
}

export function ChatMissionProgressCard({
  isDemo,
  mission,
  dept,
  note,
  supervision,
  hasUnresolved,
  channels,
  fallbackModelLabel,
  fallbackTime,
  onPeekSpecialist,
  onGoFiles,
  onPauseMission,
  onResumeMission,
  onCancelMission,
  onSetReplyMission,
}: ChatMissionProgressCardProps) {
  const isPausing = mission.controlState === "pausing";
  const isPaused = mission.controlState === "paused";
  const isDone = mission.controlState === "completed";
  const isCancelled = mission.controlState === "cancelled";
  const firstSp = dept?.specialists[0];

  return (
    <div className={`progress-card${isPaused || isPausing ? " is-paused" : ""}`} data-proj-id={mission.id}>
      <div className="pc-top">
        <div className="pc-title-side">
          <span className="pc-title">{mission.title}</span>
          <span className="pc-status">
            <span
              className={`dot${isDone ? "" : (isPausing ? " warn" : (isPaused || isCancelled ? " muted" : " accent"))}`}
            />
            {isDone
              ? "已完成，文件已放好"
              : isCancelled
                ? "已取消"
                : isPausing
                  ? "正在安全停下…"
                  : isPaused
                    ? (hasUnresolved ? "已暂停 · 有结果待核实" : "已暂停")
                    : `正在做 · ${dept ? dept.specialists.length : 0} 位成员协作中`}
          </span>
          {supervision && supervision.activeIncidentCount > 0 && (
            <span
              className={`tag ${supervision.ownerEscalatedIncidents.length > 0 ? "tag-danger" : "tag-warn"}`}
              data-mission-incident-count={supervision.activeIncidentCount}
            >
              {supervision.ownerEscalatedIncidents.length > 0
                ? `需老板关注 · ${supervision.ownerEscalatedIncidents.length}`
                : `${supervision.activeIncidentCount} 项异常待处理`}
            </span>
          )}
        </div>
        <div className="pc-actions">
          {firstSp && (
            <button type="button" className="btn btn-sm btn-soft" onClick={() => onPeekSpecialist(firstSp.id)}>
              看看现场
            </button>
          )}
          {isDone ? (
            <button
              type="button"
              className="btn btn-sm btn-soft"
              data-mission-go-files={mission.id}
              onClick={() => onGoFiles(mission.id, mission.resultArtifactId)}
            >
              看文件
            </button>
          ) : isPausing ? (
            <button type="button" className="btn btn-sm" disabled>停下中…</button>
          ) : isPaused ? (
            <>
              <button
                type="button"
                className="btn btn-sm btn-soft"
                disabled={hasUnresolved}
                onClick={() => onResumeMission(mission.id)}
              >
                继续做
              </button>
              {!isDemo && (
                <button
                  type="button"
                  className="btn btn-sm btn-danger-ghost"
                  disabled={hasUnresolved}
                  onClick={() => onCancelMission(mission.id)}
                >
                  取消这件事
                </button>
              )}
            </>
          ) : !isCancelled ? (
            <button type="button" className="btn btn-sm" onClick={() => onPauseMission(mission.id)}>暂停</button>
          ) : null}
        </div>
      </div>

      {dept && (
        <div className="pc-team">
          <span style={{ fontWeight: 550, color: "var(--text-primary)" }}>{dept.head.profile.title}</span>
          <span>→</span>
          {dept.specialists.map(sp => {
            const spModel = findCatalogModel(channels, sp.profile.modelRoute.provider, sp.profile.modelRoute.model).model.shortName;
            return (
              <button
                key={sp.id}
                type="button"
                className="pc-member"
                onClick={() => onPeekSpecialist(sp.id)}
              >
                {sp.profile.title} <span>{spModel}</span>
              </button>
            );
          })}
        </div>
      )}

      {note && <div className="pc-update">{note.latestUpdate}</div>}

      {supervision && (
        <MissionSupervisionSection summary={supervision} onPeekRole={onPeekSpecialist} />
      )}

      <div className="pc-foot">
        <span>当时由 {note?.gmSnapshotLabel ?? fallbackModelLabel} 安排 · {note?.updatedAt ?? fallbackTime}</span>
        {mission.controlState === "active" && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ height: 24, padding: "0 6px", fontSize: 12 }}
            onClick={() => onSetReplyMission(mission.id)}
          >
            + 补充一句
          </button>
        )}
      </div>
    </div>
  );
}

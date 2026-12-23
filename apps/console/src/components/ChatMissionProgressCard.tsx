import type { ArtifactId, DepartmentView, Mission, MissionId, RoleId } from "@pios/contracts";
import { findCatalogModel, type ChannelOption } from "../api/catalog.ts";
import { resolveExecutionHealthBadge } from "../api/self-heal-format.ts";
import type { MissionSupervisionSummary } from "../api/supervision-format.ts";
import type { MissionProgressNote } from "../api/types.ts";
import { ExecutionHealthTag, MissionSupervisionSection } from "./SupervisionStrip.tsx";

const BOILERPLATE_UPDATES: readonly RegExp[] = [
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

function pickMeaningfulUpdate(raw: string | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  if (BOILERPLATE_UPDATES.some(re => re.test(text))) return null;
  return text;
}

function summarizeTaskCount(
  supervision: MissionSupervisionSummary | null,
): { readonly done: number; readonly total: number } | null {
  if (!supervision || supervision.tasks.length === 0) return null;
  const leaves = supervision.tasks.filter(t => t.depth === 2);
  const chosen = leaves.length > 0 ? leaves : supervision.tasks;
  const effective = chosen.filter(t => t.state !== "cancelled");
  if (effective.length === 0) return null;
  return {
    done: effective.filter(t => t.state === "passed").length,
    total: effective.length,
  };
}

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
  readonly onRestoreMission?: ((id: MissionId) => void) | undefined;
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
  onRestoreMission,
  onSetReplyMission,
}: ChatMissionProgressCardProps) {
  const isPausing = mission.controlState === "pausing";
  const isPaused = mission.controlState === "paused";
  const isDone = mission.controlState === "completed";
  const isCancelled = mission.controlState === "cancelled";
  const firstSp = dept?.specialists[0];
  const taskProgress = summarizeTaskCount(supervision);
  const meaningfulUpdate = pickMeaningfulUpdate(note?.latestUpdate);
  const executionHealth = resolveExecutionHealthBadge({
    missionState: mission.controlState,
    ownerEscalatedCount: supervision?.ownerEscalatedIncidents.length ?? 0,
    hasUnresolved,
    latestSignal: note?.selfHealSignal ?? (note?.executionHealth
      ? {
        kind: note.executionHealth.kind,
        eventKind: note.executionHealth.kind,
        summary: note.executionHealth.detail,
      }
      : null),
  });
  const statusText = isDone
    ? "已完成，文件已放好"
    : isCancelled
      ? "已取消"
      : isPausing
        ? "停下中…"
        : isPaused
          ? (hasUnresolved ? "已暂停 · 待核实" : "已暂停")
          : taskProgress
            ? `进行中 · ${taskProgress.done}/${taskProgress.total}`
            : dept && dept.specialists.length > 0
              ? `进行中 · ${dept.specialists.length} 人`
              : "进行中";
  const footMeta = [note?.gmSnapshotLabel ?? fallbackModelLabel, note?.updatedAt ?? fallbackTime]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className={`progress-card${isPaused || isPausing ? " is-paused" : ""}`} data-proj-id={mission.id}>
      <div className="pc-top">
        <div className="pc-title-side">
          <span className="pc-title">{mission.title}</span>
          <span className="pc-status tabular">
            <span
              className={`dot${isDone ? "" : (isPausing ? " warn" : (isPaused || isCancelled ? " muted" : " accent"))}`}
            />
            {statusText}
          </span>
          {executionHealth ? (
            <ExecutionHealthTag
              badge={executionHealth}
              className="tabular"
              incidentCount={supervision?.activeIncidentCount}
            />
          ) : supervision && supervision.activeIncidentCount > 0 ? (
            <span
              className="tag tag-warn tabular"
              data-mission-incident-count={supervision.activeIncidentCount}
            >
              {`${supervision.activeIncidentCount} 项异常`}
            </span>
          ) : null}
        </div>
        <div className="pc-actions">
          {firstSp && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => onPeekSpecialist(firstSp.id)}>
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
            <button type="button" className="btn btn-sm btn-ghost" disabled>停下中…</button>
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
                  title="取消整个项目"
                  onClick={() => onCancelMission(mission.id)}
                >
                  取消
                </button>
              )}
            </>
          ) : isCancelled ? (
            onRestoreMission ? (
              <button
                type="button"
                className="btn btn-sm btn-soft"
                data-restore-mission={mission.id}
                disabled={hasUnresolved}
                title={hasUnresolved ? "请先核实未确认的外部操作结果" : "恢复已取消的项目"}
                onClick={() => onRestoreMission(mission.id)}
              >
                恢复项目
              </button>
            ) : null
          ) : (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => onPauseMission(mission.id)}>暂停</button>
          )}
        </div>
      </div>

      {dept && (
        <div className="pc-team">
          <span className="pc-lead-name">{dept.head.profile.title}</span>
          <span className="pc-team-sep" aria-hidden="true">→</span>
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

      {meaningfulUpdate && <div className="pc-update">{meaningfulUpdate}</div>}

      {supervision && (
        <MissionSupervisionSection summary={supervision} onPeekRole={onPeekSpecialist} />
      )}

      {(footMeta || mission.controlState === "active") && (
        <div className="pc-foot">
          <span className="tabular">{footMeta}</span>
          {mission.controlState === "active" && (
            <button
              type="button"
              className="btn btn-sm btn-ghost pc-supplement-btn"
              onClick={() => onSetReplyMission(mission.id)}
            >
              + 补充
            </button>
          )}
        </div>
      )}
    </div>
  );
}

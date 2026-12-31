import type { ArtifactId, Mission, MissionId, MissionQueueEntry, RoleId } from "@pios/contracts";
import { findMissionDepartment, resolveMissionArtifactId } from "../api/mission-artifacts.ts";
import { resolveExecutionHealthBadge } from "../api/self-heal-format.ts";
import type {
  AggregatedSupervision, FormattedHeartbeat, MissionSupervisionSummary,
} from "../api/supervision-format.ts";
import type { ConsoleProjection } from "../api/types.ts";
import { LiveActivityPill } from "./LiveActivityPill.tsx";
import { ExecutionHealthTag } from "./SupervisionStrip.tsx";

interface GlobalMissionsBoardProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly supervision?: AggregatedSupervision | undefined;
  readonly onSelectRole: (roleId: RoleId) => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onCancelMission?: ((id: MissionId) => void) | undefined;
  readonly onRestoreMission?: ((id: MissionId) => void) | undefined;
  readonly onGoFiles?: ((missionId: MissionId, artifactId?: ArtifactId | null) => void) | undefined;
  readonly onOpenBoard?: (() => void) | undefined;
}

interface MissionLiveInfo {
  readonly heartbeat: FormattedHeartbeat;
  readonly roleName: string;
}

interface StandaloneLiveRow {
  readonly key: string;
  readonly label: string;
  readonly detail: string;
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

function pickMeaningfulMissionNote(raw: string | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  if (BOILERPLATE_NOTE_PATTERNS.some(re => re.test(text))) return null;
  return text;
}

function clipText(raw: string, maxLen: number): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function summarizeMissionTaskProgress(
  data: Pick<ConsoleProjection, "snapshot" | "missionTrees" | "completedMissionTrees">,
  missionId: MissionId,
): { readonly done: number; readonly total: number } | null {
  const tree = data.missionTrees[missionId] ?? data.completedMissionTrees?.[missionId];
  const rawTasks = tree?.tasks ?? data.snapshot.tasks.filter(t => t.missionId === missionId);
  if (rawTasks.length === 0) return null;
  const current = rawTasks.filter(t => t.state !== "cancelled");
  const specialistTasks = current.filter(t => t.depth === 2);
  const effective = specialistTasks.length > 0 ? specialistTasks : current;
  if (effective.length === 0) return null;
  const done = effective.filter(t => t.state === "passed").length;
  return { done, total: effective.length };
}

function pickMissionPrimaryLive(
  missionSup: MissionSupervisionSummary | null,
): MissionLiveInfo | null {
  if (!missionSup) return null;
  let best: MissionLiveInfo | null = null;
  for (const roleItem of Object.values(missionSup.roles)) {
    const hb = roleItem.latestHeartbeat;
    if (!hb) continue;
    if (!best || hb.lastHeartbeatAt > best.heartbeat.lastHeartbeatAt) {
      best = { heartbeat: hb, roleName: roleItem.roleName };
    }
  }
  return best;
}

function collectStandaloneLiveRows(data: ConsoleProjection): readonly StandaloneLiveRow[] {
  const rows: StandaloneLiveRow[] = [];
  const seenRunIds = new Set<string>();
  const execTitle = data.snapshot.executive.profile.title || "派司";
  const roleTitles = new Map<string, string>([[data.snapshot.executive.id, execTitle]]);
  for (const dept of data.snapshot.departments) {
    roleTitles.set(dept.head.id, dept.head.profile.title);
    for (const sp of dept.specialists) roleTitles.set(sp.id, sp.profile.title);
  }

  for (const run of data.snapshot.running) {
    if (run.missionId !== null || (run.state !== "running" && run.state !== "waiting_approval")) continue;
    if (seenRunIds.has(run.id)) continue;
    seenRunIds.add(run.id);
    const label = roleTitles.get(run.roleId) ?? execTitle;
    rows.push({
      key: `run-${run.id}`,
      label,
      detail: run.state === "waiting_approval" ? "等待确认" : "思考中",
    });
  }

  return rows;
}

function missionStatusMeta(
  state: Mission["controlState"],
  hasRunning: boolean,
  queueEntry?: MissionQueueEntry,
): {
  readonly label: string;
  readonly tone: "accent" | "warn" | "ok" | "muted";
} {
  switch (state) {
    case "active": return hasRunning ? { label: "进行中", tone: "accent" } : { label: "未结项", tone: "muted" };
    case "pausing": return { label: "停下中", tone: "warn" };
    case "paused": return queueEntry ? { label: `排队 #${queueEntry.position}`, tone: "muted" } : { label: "已暂停", tone: "warn" };
    case "completed": return { label: "已完成", tone: "ok" };
    case "cancelled": return { label: "已取消", tone: "muted" };
  }
}

function MiniFileIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 2.5h5.2L12.5 5.8V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z" />
      <path d="M9 2.5V6h3.5" />
    </svg>
  );
}

function MiniPauseIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <rect x="4" y="3" width="2.8" height="10" rx="0.9" />
      <rect x="9.2" y="3" width="2.8" height="10" rx="0.9" />
    </svg>
  );
}

function MiniPlayIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M5 3.4a.7.7 0 0 1 1.07-.6l6.7 4.6a.7.7 0 0 1 0 1.16l-6.7 4.6A.7.7 0 0 1 5 12.6V3.4Z" />
    </svg>
  );
}

function MiniCheckIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m3.5 8.5 3 3 6-6.5" />
    </svg>
  );
}

export function GlobalMissionsBoard({
  isDemo,
  data,
  supervision,
  onSelectRole,
  onPauseMission,
  onResumeMission,
  onCancelMission,
  onRestoreMission,
  onGoFiles,
  onOpenBoard,
}: GlobalMissionsBoardProps) {
  const activeMissions = data.snapshot.missions.filter(
    m => m.controlState === "active" || m.controlState === "pausing" || m.controlState === "paused",
  );
  const recentCompleted = (data.snapshot.completedMissions ?? [])
    .filter(m => m.controlState === "completed" && Boolean(resolveMissionArtifactId(data, m.id, m.resultArtifactId)))
    .slice(0, 3);
  const recentCancelled = (data.snapshot.completedMissions ?? [])
    .filter(m => m.controlState === "cancelled")
    .slice(0, 3);
  const items = [...activeMissions, ...recentCompleted, ...recentCancelled];
  const standaloneLive = collectStandaloneLiveRows(data);

  const countParts: string[] = [];
  if (activeMissions.length > 0) countParts.push(`${activeMissions.length} 未结项`);
  if (recentCompleted.length > 0) countParts.push(`${recentCompleted.length} 交付`);
  if (recentCancelled.length > 0) countParts.push(`${recentCancelled.length} 已取消`);

  return (
    <section
      className="global-missions-section"
      data-global-missions-board="true"
      aria-label="项目与实时动态"
    >
      <div className="global-missions-head">
        <span className="orca-insp-label">项目</span>
        <span className="global-missions-head-right">
          {countParts.length > 0 && (
            <span className="global-missions-counts tabular">{countParts.join(" · ")}</span>
          )}
          {onOpenBoard && (
            <button
              type="button"
              className="global-missions-board-btn"
              data-global-open-board="true"
              title="打开跨小组任务看板"
              onClick={onOpenBoard}
            >
              看板 ↗
            </button>
          )}
        </span>
      </div>

      {standaloneLive.length > 0 && (
        <div className="global-standalone-list" data-global-standalone-live="true">
          {standaloneLive.map(row => (
            <div key={row.key} className="global-standalone-row">
              <span className="global-mission-dot is-live" aria-hidden="true" />
              <span className="global-standalone-role">{row.label}</span>
              <span className="global-standalone-detail">{row.detail}</span>
            </div>
          ))}
        </div>
      )}

      {items.length === 0 ? (
        standaloneLive.length === 0 ? (
          <div className="global-missions-empty">暂无进行中项目</div>
        ) : null
      ) : (
        <div className="global-missions-list">
          {items.map(m => {
            const dept = findMissionDepartment(data, m);
            const isDone = m.controlState === "completed";
            const isCancelled = m.controlState === "cancelled";
            const missionSup = supervision?.byMission[m.id] ?? null;
            const hasRunning = data.snapshot.running.some(r => r.missionId === m.id && r.state === "running");
            const primaryLive = m.controlState === "active" && hasRunning ? pickMissionPrimaryLive(missionSup) : null;
            const liveRoleInDept = primaryLive && dept
              ? [dept.head, ...dept.specialists].find(r => r.id === primaryLive.heartbeat.roleId) ?? null
              : null;
            const targetRole = liveRoleInDept
              ?? dept?.specialists.find(s => s.status === "active")
              ?? dept?.head
              ?? null;
            const progress = summarizeMissionTaskProgress(data, m.id);
            const missionNote = data.missionNotes[m.id];
            const note = pickMeaningfulMissionNote(missionNote?.latestUpdate);
            const queueEntry = data.snapshot.missionQueue?.[m.id];
            const status = missionStatusMeta(m.controlState, hasRunning, queueEntry);
            const hasUnresolved = data.unresolvedEffects.some(u => u.missionId === m.id);
            const incidentCount = missionSup?.activeIncidentCount ?? 0;
            const executionHealth = resolveExecutionHealthBadge({
              missionState: m.controlState,
              ownerEscalatedCount: missionSup?.ownerEscalatedIncidents.length ?? 0,
              hasUnresolved,
              latestSignal: missionNote?.selfHealSignal ?? (missionNote?.executionHealth
                ? {
                  kind: missionNote.executionHealth.kind,
                  eventKind: missionNote.executionHealth.kind,
                  summary: missionNote.executionHealth.detail,
                }
                : null),
            });
            const statusSummary = !isCancelled && progress
              ? `${status.label} · ${progress.done}/${progress.total}`
              : status.label;
            const liveRawDetail = primaryLive?.heartbeat.detail?.trim() || null;
            const livePreviewSource = liveRawDetail ?? note;
            const liveDetail = livePreviewSource ? clipText(livePreviewSource, 14) : null;
            const liveBody = !liveRawDetail
              ? note
              : (!note || liveRawDetail === note || liveRawDetail.includes(note)
                ? liveRawDetail
                : (note.includes(liveRawDetail) ? note : `${liveRawDetail} · ${note}`));
            const liveFullText = liveBody
              ?? (primaryLive ? `${primaryLive.roleName} · ${primaryLive.heartbeat.phaseLabel}` : "");
            const canOpenMain = Boolean(targetRole || (isDone && onGoFiles));
            const handleRowClick = () => {
              if (targetRole) {
                onSelectRole(targetRole.id);
              } else if (isDone && onGoFiles) {
                onGoFiles(m.id, m.resultArtifactId);
              }
            };

            return (
              <div
                key={m.id}
                className={`global-mission-row tone-${status.tone}${m.controlState === "paused" ? " is-paused" : ""}${isCancelled ? " is-cancelled" : ""}`}
                data-global-mission-id={m.id}
              >
                <button
                  type="button"
                  className="global-mission-main"
                  data-global-mission-peek={targetRole ? m.id : undefined}
                  disabled={!canOpenMain}
                  title={targetRole ? `查看 ${m.title}` : m.title}
                  onClick={handleRowClick}
                >
                  <div className="global-mission-top">
                    <span className="global-mission-title-wrap">
                      {isDone ? (
                        <span className="global-mission-check" aria-hidden="true">
                          <MiniCheckIcon />
                        </span>
                      ) : (
                        <span
                          className={`global-mission-dot${m.controlState === "active" && hasRunning ? " is-live" : ` is-${status.tone}`}`}
                          aria-hidden="true"
                        />
                      )}
                      <span className="global-mission-title">{m.title}</span>
                    </span>
                    <span className={`global-mission-status tone-${status.tone} tabular`}>
                      {statusSummary}
                    </span>
                  </div>

                  {(dept || executionHealth || incidentCount > 0) && (
                    <div className="global-mission-sub">
                      {dept && <span className="global-mission-dept">{dept.name}</span>}
                      {executionHealth && (
                        <ExecutionHealthTag
                          badge={executionHealth}
                          className="global-mission-health-tag"
                        />
                      )}
                      {!executionHealth && incidentCount > 0 && (
                        <span className="global-mission-incident tabular">
                          {dept && <span aria-hidden="true">·</span>}
                          <span>{incidentCount} 异常</span>
                        </span>
                      )}
                    </div>
                  )}

                  {primaryLive ? (
                    <div className="global-mission-pill-wrap">
                      <LiveActivityPill
                        inButton
                        tone={primaryLive.heartbeat.phase === "waiting_approval" || primaryLive.heartbeat.phase === "draining" ? "warn" : "working"}
                        roleId={primaryLive.heartbeat.roleId}
                        departmentId={dept?.id}
                        roleName={primaryLive.roleName}
                        phaseLabel={primaryLive.heartbeat.phaseLabel}
                        phaseAttr={primaryLive.heartbeat.phase}
                        text={`${primaryLive.roleName} ${primaryLive.heartbeat.phaseLabel}${liveDetail ? ` · ${liveDetail}` : ""}`}
                        fullText={liveFullText}
                      />
                    </div>
                  ) : note ? (
                    <div className="global-mission-pill-wrap">
                      <LiveActivityPill
                        inButton
                        tone={isDone ? "done" : (status.tone === "warn" ? "warn" : (status.tone === "accent" ? "working" : "paused"))}
                        text={note}
                        fullText={note}
                      />
                    </div>
                  ) : null}
                </button>

                <div className="global-mission-actions">
                  {isDone ? (
                    onGoFiles && (
                      <button
                        type="button"
                        className="global-mission-act-btn is-icon-only"
                        data-global-mission-files={m.id}
                        title="查看交付文件"
                        aria-label={`查看「${m.title}」交付文件`}
                        onClick={() => onGoFiles(m.id, m.resultArtifactId)}
                      >
                        <MiniFileIcon />
                      </button>
                    )
                  ) : m.controlState === "active" ? (
                    <button
                      type="button"
                      className="global-mission-act-btn is-icon-only"
                      title="暂停项目"
                      aria-label={`暂停「${m.title}」`}
                      onClick={() => onPauseMission(m.id)}
                    >
                      <MiniPauseIcon />
                    </button>
                  ) : m.controlState === "pausing" ? (
                    <button type="button" className="global-mission-act-btn" disabled>
                      停下中…
                    </button>
                  ) : m.controlState === "paused" ? (
                    <>
                      <button
                        type="button"
                        className="global-mission-act-btn is-icon-only"
                        disabled={hasUnresolved}
                        title={queueEntry ? "同仓排队中：前序项目完成后会自动启动" : "恢复项目"}
                        aria-label={`恢复「${m.title}」`}
                        onClick={() => onResumeMission(m.id)}
                      >
                        <MiniPlayIcon />
                      </button>
                      {!isDemo && onCancelMission && (
                        <button
                          type="button"
                          className="global-mission-act-btn is-danger"
                          disabled={hasUnresolved}
                          title="取消整个项目"
                          aria-label={`取消整个项目「${m.title}」`}
                          onClick={() => onCancelMission(m.id)}
                        >
                          取消
                        </button>
                      )}
                    </>
                  ) : isCancelled ? (
                    onRestoreMission && (
                      <button
                        type="button"
                        className="global-mission-act-btn is-icon-only"
                        data-global-mission-restore={m.id}
                        disabled={hasUnresolved}
                        title={hasUnresolved ? "请先核实未确认的外部操作结果" : "恢复已取消的项目"}
                        aria-label={`恢复「${m.title}」`}
                        onClick={() => onRestoreMission(m.id)}
                      >
                        <MiniPlayIcon />
                      </button>
                    )
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

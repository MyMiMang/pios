import { useMemo, useRef, useState } from "react";
import type { ArtifactId, DepartmentId, MissionId, RoleId } from "@pios/contracts";
import {
  buildMissionBoardData, filterMissionBoardCards, groupMissionBoardByLane, MISSION_BOARD_LANES,
  type MissionBoardCard, type MissionBoardLane,
} from "../api/mission-board-format.ts";
import { aggregateRoleSupervision, buildRoleNameMap } from "../api/supervision-format.ts";
import type { ConsoleProjection } from "../api/types.ts";
import { useSlidingIndicator } from "../hooks/useSlidingIndicator.ts";
import { ChevronRightIcon, FilesIcon, KanbanBoardIcon, SearchIcon } from "./Icons.tsx";
import { LiveActivityPill } from "./LiveActivityPill.tsx";
import { MemberAvatarStrip } from "./MemberAvatarStrip.tsx";
import { RoleAvatar } from "./RoleAvatar.tsx";

export type MissionBoardMode = "kanban" | "list";

export interface MissionKanbanViewProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly initialMode?: MissionBoardMode | undefined;
  readonly onSelectRole: (roleId: RoleId) => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onRestoreMission?: ((id: MissionId) => void) | undefined;
  readonly onGoFiles: (missionId: MissionId, artifactId?: ArtifactId | null) => void;
}

function PauseGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <rect x="4" y="3" width="2.8" height="10" rx="0.9" />
      <rect x="9.2" y="3" width="2.8" height="10" rx="0.9" />
    </svg>
  );
}

function PlayGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M5 3.4a.7.7 0 0 1 1.07-.6l6.7 4.6a.7.7 0 0 1 0 1.16l-6.7 4.6A.7.7 0 0 1 5 12.6V3.4Z" />
    </svg>
  );
}

function BoardCardActions({
  card,
  onPauseMission,
  onResumeMission,
  onRestoreMission,
  onGoFiles,
}: {
  readonly card: MissionBoardCard;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onRestoreMission?: ((id: MissionId) => void) | undefined;
  readonly onGoFiles: (missionId: MissionId, artifactId?: ArtifactId | null) => void;
}) {
  const { mission } = card;
  return (
    <div className="mb-card-actions">
      {mission.controlState === "completed" && card.artifactId && (
        <button
          type="button"
          className="mb-icon-btn"
          data-board-files={mission.id}
          title="查看交付文件"
          aria-label={`查看「${mission.title}」交付文件`}
          onClick={e => { e.stopPropagation(); onGoFiles(mission.id, card.artifactId); }}
        >
          <FilesIcon />
        </button>
      )}
      {mission.controlState === "active" && (
        <button
          type="button"
          className="mb-icon-btn"
          data-board-pause={mission.id}
          title="暂停项目"
          aria-label={`暂停「${mission.title}」`}
          onClick={e => { e.stopPropagation(); onPauseMission(mission.id); }}
        >
          <PauseGlyph />
        </button>
      )}
      {mission.controlState === "paused" && (
        <button
          type="button"
          className="mb-icon-btn"
          data-board-resume={mission.id}
          disabled={card.hasUnresolved}
          title={card.queueEntry ? "同仓排队中：前序完成后自动启动" : "恢复项目"}
          aria-label={`恢复「${mission.title}」`}
          onClick={e => { e.stopPropagation(); onResumeMission(mission.id); }}
        >
          <PlayGlyph />
        </button>
      )}
      {card.cancelled && onRestoreMission && (
        <button
          type="button"
          className="mb-icon-btn"
          data-board-restore={mission.id}
          disabled={card.hasUnresolved}
          title="恢复已取消的项目"
          aria-label={`恢复「${mission.title}」`}
          onClick={e => { e.stopPropagation(); onRestoreMission(mission.id); }}
        >
          <PlayGlyph />
        </button>
      )}
    </div>
  );
}

function KanbanTaskCard({
  card,
  expanded,
  onToggleExpand,
  onSelectRole,
  onPauseMission,
  onResumeMission,
  onRestoreMission,
  onGoFiles,
}: {
  readonly card: MissionBoardCard;
  readonly expanded: boolean;
  readonly onToggleExpand: (id: MissionId) => void;
  readonly onSelectRole: (roleId: RoleId) => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onRestoreMission?: ((id: MissionId) => void) | undefined;
  readonly onGoFiles: (missionId: MissionId, artifactId?: ArtifactId | null) => void;
}) {
  const { mission } = card;
  const progressText = card.progress ? `${card.progress.done}/${card.progress.total}` : null;

  return (
    <article
      className={`mb-card tone-${card.statusTone}${card.cancelled ? " is-cancelled" : ""}`}
      data-board-card={mission.id}
      data-board-lane={card.cancelled ? "cancelled" : card.lane}
    >
      <div className="mb-card-top">
        <button
          type="button"
          className="mb-card-title-btn"
          disabled={!card.primaryRoleId && !(mission.controlState === "completed" && card.artifactId)}
          onClick={() => {
            if (card.primaryRoleId) onSelectRole(card.primaryRoleId);
            else if (card.artifactId) onGoFiles(mission.id, card.artifactId);
          }}
        >
          <span className="mb-card-title">{mission.title}</span>
        </button>
        <span className={`mb-card-badge tone-${card.statusTone} tabular`}>
          {progressText ? `${card.statusLabel} · ${progressText}` : card.statusLabel}
        </span>
      </div>

      <div className="mb-card-mid">
        <span className="mb-card-dept">{card.departmentName}</span>
        {card.members.length > 0 && (
          <MemberAvatarStrip
            size="xs"
            roleDataAttr="board-member-role"
            onSelectRole={onSelectRole}
            items={card.members.map(m => ({
              key: `${mission.id}:${m.roleId}`,
              roleId: m.roleId,
              roleTitle: m.roleTitle,
              roleKind: m.roleKind,
              departmentId: m.departmentId,
              indexInDept: m.indexInDept,
              statusBadge: m.statusBadge,
              statusLabel: m.statusLabel,
              taskTitle: m.taskTitle,
              detail: m.detail,
            }))}
          />
        )}
      </div>

      <div className="mb-card-foot">
        <div className="mb-card-foot-left">
          {card.liveActivity && (
            <LiveActivityPill
              tone={card.liveActivity.tone}
              text={card.liveActivity.text}
              fullText={card.liveActivity.fullText}
              roleId={card.liveActivity.roleId}
              roleKind={card.liveActivity.roleKind}
              departmentId={card.liveActivity.departmentId}
              roleName={card.liveActivity.roleName}
              phaseLabel={card.liveActivity.phaseLabel}
              phaseAttr={card.liveActivity.phaseAttr}
            />
          )}
        </div>
        <div className="mb-card-foot-right">
          {card.subtasks.length > 0 && (
            <button
              type="button"
              className="mb-subtask-toggle tabular"
              data-board-subtasks-toggle={mission.id}
              aria-expanded={expanded}
              onClick={() => onToggleExpand(mission.id)}
            >
              <span>{card.subtasks.length} 项</span>
              <span className={`pios-chevron is-side${expanded ? " is-open" : ""}`} aria-hidden="true">
                <ChevronRightIcon />
              </span>
            </button>
          )}
          <BoardCardActions
            card={card}
            onPauseMission={onPauseMission}
            onResumeMission={onResumeMission}
            onRestoreMission={onRestoreMission}
            onGoFiles={onGoFiles}
          />
        </div>
      </div>

      {expanded && card.subtasks.length > 0 && (
        <div className="mb-subtasks fold-panel-enter" data-board-subtasks-list={mission.id}>
          {card.subtasks.map(sub => (
            <button
              key={sub.taskId}
              type="button"
              className="mb-subtask-row"
              data-board-subtask={sub.taskId}
              title={sub.heartbeatText ? `${sub.ownerTitle} · ${sub.heartbeatText}` : `${sub.ownerTitle} · ${sub.title}`}
              onClick={() => onSelectRole(sub.ownerRoleId)}
            >
              <RoleAvatar
                roleId={sub.ownerRoleId}
                roleKind={sub.ownerKind}
                departmentId={sub.departmentId}
                indexInDept={sub.indexInDept}
                size="xs"
                statusBadge={sub.statusBadge}
              />
              <span className="mb-subtask-title">{sub.title}</span>
              <span className="mb-subtask-state">{sub.statusLabel}</span>
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

export function MissionKanbanView({
  data,
  initialMode = "kanban",
  onSelectRole,
  onPauseMission,
  onResumeMission,
  onRestoreMission,
  onGoFiles,
}: MissionKanbanViewProps) {
  const [mode, setMode] = useState<MissionBoardMode>(initialMode);
  const [deptFilter, setDeptFilter] = useState<DepartmentId | "all">("all");
  const [query, setQuery] = useState("");
  const [showCancelled, setShowCancelled] = useState(false);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<MissionId>>(() => new Set());
  const modeSegRef = useRef<HTMLDivElement | null>(null);
  const modeInd = useSlidingIndicator(modeSegRef, {
    activeSelector: `[data-board-mode-btn="${mode}"]`,
    activeKey: mode,
  });

  const roleNames = useMemo(() => buildRoleNameMap(data.snapshot), [data.snapshot]);
  const supervision = useMemo(
    () => aggregateRoleSupervision(data.missionTrees, roleNames, data.completedMissionTrees),
    [data.missionTrees, data.completedMissionTrees, roleNames],
  );
  const board = useMemo(() => buildMissionBoardData(data, supervision), [data, supervision]);
  const activeDepts = useMemo(
    () => data.snapshot.departments.filter(d => d.lifecycle !== "archived"),
    [data.snapshot.departments],
  );

  const filteredCards = useMemo(
    () => filterMissionBoardCards(board.cards, { departmentId: deptFilter, query }),
    [board.cards, deptFilter, query],
  );
  const filteredCancelled = useMemo(
    () => filterMissionBoardCards(board.cancelledCards, { departmentId: deptFilter, query }),
    [board.cancelledCards, deptFilter, query],
  );
  const grouped = useMemo(() => groupMissionBoardByLane(filteredCards), [filteredCards]);

  const toggleExpand = (id: MissionId) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const summaryBits: string[] = [];
  if (board.counts.running > 0) summaryBits.push(`${board.counts.running} 推进中`);
  if (board.counts.attention > 0) summaryBits.push(`${board.counts.attention} 待处理`);
  if (board.counts.queued > 0) summaryBits.push(`${board.counts.queued} 排队`);
  if (board.counts.done > 0) summaryBits.push(`${board.counts.done} 已完成`);

  const hasAnyMission = board.counts.total > 0 || board.counts.cancelled > 0;

  return (
    <div className="mb-shell scroller" data-mission-board="true" data-mission-board-mode={mode}>
      <div className="mb-inner">
        <header className="mb-head">
          <div className="mb-head-left">
            <div className="mb-title-row">
              <KanbanBoardIcon />
              <h1 className="mb-title">任务看板</h1>
              {summaryBits.length > 0 && (
                <span className="mb-counts tabular" data-board-counts="true">{summaryBits.join(" · ")}</span>
              )}
            </div>
          </div>

          <div className="mb-head-right">
            <div className="mb-search-box">
              <SearchIcon />
              <input
                type="search"
                className="mb-search-input"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="筛选项目、小组或成员…"
                aria-label="筛选任务看板"
                data-board-search="true"
              />
            </div>

            <div
              className="seg-group mb-mode-seg"
              ref={modeSegRef}
              role="tablist"
              aria-label="任务看板展示方式"
              data-sliding-ready={modeInd.ready ? "true" : undefined}
            >
              <span
                ref={modeInd.indicatorRef}
                className="pios-seg-indicator"
                data-ready={modeInd.ready ? "true" : "false"}
                aria-hidden="true"
              />
              <button
                type="button"
                role="tab"
                className="seg-btn"
                data-board-mode-btn="kanban"
                aria-selected={mode === "kanban"}
                aria-pressed={mode === "kanban"}
                onClick={() => setMode("kanban")}
              >
                看板
              </button>
              <button
                type="button"
                role="tab"
                className="seg-btn"
                data-board-mode-btn="list"
                aria-selected={mode === "list"}
                aria-pressed={mode === "list"}
                onClick={() => setMode("list")}
              >
                列表
              </button>
            </div>
          </div>
        </header>

        {activeDepts.length > 0 && (
          <div className="mb-dept-filters" role="group" aria-label="按小组筛选项目" data-board-dept-filters="true">
            <button
              type="button"
              className={`mb-filter-pill${deptFilter === "all" ? " is-active" : ""}`}
              aria-pressed={deptFilter === "all"}
              data-board-dept-filter="all"
              onClick={() => setDeptFilter("all")}
            >
              全部小组
            </button>
            {activeDepts.map(dept => (
              <button
                key={dept.id}
                type="button"
                className={`mb-filter-pill${deptFilter === dept.id ? " is-active" : ""}`}
                aria-pressed={deptFilter === dept.id}
                data-board-dept-filter={dept.id}
                onClick={() => setDeptFilter(dept.id)}
              >
                {dept.name}
              </button>
            ))}
          </div>
        )}

        {!hasAnyMission ? (
          <div className="mb-empty" data-board-empty="true">
            <KanbanBoardIcon />
            <strong>当前还没有立项项目</strong>
            <span>复杂多步骤任务立项后会自动出现在这里，日常闲聊留在对话里。</span>
          </div>
        ) : filteredCards.length === 0 && (!showCancelled || filteredCancelled.length === 0) ? (
          <div className="mb-empty" data-board-empty="filtered">
            <strong>没有匹配当前筛选条件的项目</strong>
            <span>可清空搜索关键词或切换回「全部小组」查看。</span>
          </div>
        ) : mode === "kanban" ? (
          <div className="mb-lanes" data-board-lanes="true">
            {MISSION_BOARD_LANES.map(laneMeta => {
              const laneCards = grouped[laneMeta.id];
              return (
                <section
                  key={laneMeta.id}
                  className={`mb-lane is-${laneMeta.id}`}
                  data-board-column={laneMeta.id}
                  aria-label={laneMeta.label}
                >
                  <div className="mb-lane-head">
                    <span className="mb-lane-title">
                      <span className={`mb-lane-dot is-${laneMeta.id}`} aria-hidden="true" />
                      <span>{laneMeta.label}</span>
                    </span>
                    <span className="mb-lane-count tabular">{laneCards.length}</span>
                  </div>
                  {laneCards.length === 0 ? (
                    <div className="mb-lane-empty">{laneMeta.emptyLabel}</div>
                  ) : (
                    <div className="mb-lane-cards">
                      {laneCards.map(card => (
                        <KanbanTaskCard
                          key={card.mission.id}
                          card={card}
                          expanded={expandedIds.has(card.mission.id)}
                          onToggleExpand={toggleExpand}
                          onSelectRole={onSelectRole}
                          onPauseMission={onPauseMission}
                          onResumeMission={onResumeMission}
                          onRestoreMission={onRestoreMission}
                          onGoFiles={onGoFiles}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        ) : (
          <div className="mb-list-groups" data-board-list="true">
            {MISSION_BOARD_LANES.map(laneMeta => {
              const laneCards = grouped[laneMeta.id as MissionBoardLane];
              if (laneCards.length === 0) return null;
              return (
                <section key={laneMeta.id} className="mb-list-group" data-board-list-group={laneMeta.id}>
                  <div className="mb-lane-head">
                    <span className="mb-lane-title">
                      <span className={`mb-lane-dot is-${laneMeta.id}`} aria-hidden="true" />
                      <span>{laneMeta.label}</span>
                    </span>
                    <span className="mb-lane-count tabular">{laneCards.length}</span>
                  </div>
                  <div className="mb-list-rows">
                    {laneCards.map(card => (
                      <KanbanTaskCard
                        key={card.mission.id}
                        card={card}
                        expanded={expandedIds.has(card.mission.id)}
                        onToggleExpand={toggleExpand}
                        onSelectRole={onSelectRole}
                        onPauseMission={onPauseMission}
                        onResumeMission={onResumeMission}
                        onRestoreMission={onRestoreMission}
                        onGoFiles={onGoFiles}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}

        {filteredCancelled.length > 0 && (
          <div className="mb-cancelled-wrap">
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              data-board-toggle-cancelled="true"
              aria-expanded={showCancelled}
              onClick={() => setShowCancelled(v => !v)}
            >
              {showCancelled ? `收起已取消项目（${filteredCancelled.length}）` : `查看已取消项目（${filteredCancelled.length}）`}
            </button>
            {showCancelled && (
              <div className="mb-list-rows fold-panel-enter">
                {filteredCancelled.map(card => (
                  <KanbanTaskCard
                    key={card.mission.id}
                    card={card}
                    expanded={expandedIds.has(card.mission.id)}
                    onToggleExpand={toggleExpand}
                    onSelectRole={onSelectRole}
                    onPauseMission={onPauseMission}
                    onResumeMission={onResumeMission}
                    onRestoreMission={onRestoreMission}
                    onGoFiles={onGoFiles}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

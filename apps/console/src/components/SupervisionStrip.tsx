import type { IncidentId, RoleId, RoleView } from "@pios/contracts";
import type { ExecutionHealthBadge } from "../api/self-heal-format.ts";
import type {
  EffectiveTaskOwner, FormattedHeartbeat, FormattedIncident,
  MissionSupervisionSummary, RoleSupervisionItem, TaskSupervisionItem,
} from "../api/supervision-format.ts";

export function ExecutionHealthTag({
  badge,
  className = "",
  incidentCount,
}: {
  readonly badge: ExecutionHealthBadge;
  readonly className?: string;
  readonly incidentCount?: number | undefined;
}) {
  const toneCls = badge.tone === "danger"
    ? " tag-danger"
    : (badge.tone === "accent" ? " tag-accent" : "");
  const extraCls = className ? ` ${className}` : "";
  return (
    <span
      className={`tag${toneCls}${extraCls}`}
      data-execution-health={badge.kind}
      data-mission-incident-count={incidentCount && incidentCount > 0 ? incidentCount : undefined}
      title={badge.detail}
    >
      {badge.label}
    </span>
  );
}

export function HeartbeatPill({
  heartbeat,
  compact = false,
}: {
  readonly heartbeat: FormattedHeartbeat;
  readonly compact?: boolean;
}) {
  const title = heartbeat.detail
    ? `${heartbeat.phaseLabel}：${heartbeat.detail}`
    : heartbeat.phaseLabel;
  return (
    <span
      className={`sup-hb-pill tone-${heartbeat.tone}${compact ? " is-compact" : ""}`}
      data-heartbeat-phase={heartbeat.phase}
      title={title}
    >
      <span className="sup-hb-dot" aria-hidden="true" />
      <span>{heartbeat.phaseLabel}</span>
      {!compact && heartbeat.detail && (
        <span className="sup-hb-detail">· {heartbeat.detail}</span>
      )}
    </span>
  );
}

export function ReassignedBadge({
  owner,
}: {
  readonly owner?: EffectiveTaskOwner;
}) {
  const title = owner
    ? (owner.reassignmentNote
      ? `原由 ${owner.originalRoleName} 负责 · ${owner.reassignmentNote}`
      : `原由 ${owner.originalRoleName} 负责，现已改派给 ${owner.roleName}`)
    : "已改派任务";
  return (
    <span
      className="tag tag-accent sup-reassigned-tag"
      data-task-reassigned="true"
      title={title}
    >
      已改派
    </span>
  );
}

function IncidentRow({ incident }: { readonly incident: FormattedIncident }) {
  const badgeText = incident.level === "owner"
    ? "需老板关注"
    : incident.level === "escalated"
      ? "已升级"
      : incident.stateLabel;
  const badgeCls = incident.level === "owner" ? "tag tag-danger" : "tag tag-warn";
  const subject = incident.taskTitle
    ? `${incident.taskTitle} · ${incident.kindLabel}`
    : `${incident.ownerRoleName} · ${incident.kindLabel}`;

  return (
    <div
      className={`sup-incident-item level-${incident.level}`}
      data-incident-id={incident.id}
      data-incident-level={incident.level}
    >
      <div className="sup-incident-head">
        <div className="sup-incident-head-left">
          <span className={badgeCls}>{badgeText}</span>
          <strong className="sup-incident-title">{subject}</strong>
        </div>
        <span className="sup-incident-handler">当前处理：{incident.handlerLabel}</span>
      </div>
      <div className="sup-incident-summary">{incident.summaryText}</div>
      {incident.resolutionNote && (
        <div className="sup-incident-note">处理备注：{incident.resolutionNote}</div>
      )}
    </div>
  );
}

export function SupervisionIncidentList({
  incidents,
  maxVisible = 3,
  compact = false,
}: {
  readonly incidents: readonly FormattedIncident[];
  readonly maxVisible?: number;
  readonly compact?: boolean;
}) {
  if (incidents.length === 0) return null;
  const visible = incidents.slice(0, maxVisible);
  const hidden = incidents.slice(maxVisible);
  return (
    <div
      className={`sup-incident-list${compact ? " is-compact" : ""}`}
      data-supervision-incidents="true"
      role="status"
      aria-live="polite"
    >
      {visible.map(inc => <IncidentRow key={inc.id} incident={inc} />)}
      {hidden.length > 0 && (
        <details className="sup-incident-more">
          <summary>展开其余 {hidden.length} 条待处理异常</summary>
          <div className="sup-incident-more-body">
            {hidden.map(inc => <IncidentRow key={inc.id} incident={inc} />)}
          </div>
        </details>
      )}
    </div>
  );
}

function taskStateBadgeClass(task: TaskSupervisionItem): string {
  if (task.activeIncidentCount > 0) {
    return task.latestActiveIncident?.level === "owner" ? "tag tag-danger" : "tag tag-warn";
  }
  if (task.state === "passed") return "tag tag-ok";
  if (task.state === "running" || task.state === "review") return "tag tag-accent";
  if (task.state === "failed" || task.state === "returned") return "tag tag-warn";
  return "tag";
}

function taskStateBadgeLabel(task: TaskSupervisionItem): string {
  if (task.activeIncidentCount > 0) {
    return task.latestActiveIncident?.level === "owner" ? "需老板关注" : "异常跟进中";
  }
  return task.stateLabel;
}

export function MissionSupervisionSection({
  summary,
  onPeekRole,
}: {
  readonly summary: MissionSupervisionSummary;
  readonly onPeekRole?: (roleId: RoleId) => void;
}) {
  const leafTasks = summary.tasks.filter(t => t.depth === 2);
  const activeHeadTasks = summary.tasks.filter(
    t => t.depth === 1 && t.state !== "cancelled" && (t.latestHeartbeat !== null || t.activeIncidentCount > 0),
  );
  const candidateTasks = leafTasks.length > 0 ? [...activeHeadTasks, ...leafTasks] : summary.tasks;
  const activeTasks = candidateTasks.filter(t => t.state !== "cancelled");
  const cancelledTasks = candidateTasks.filter(t => t.state === "cancelled");
  if (activeTasks.length === 0 && cancelledTasks.length === 0 && summary.activeIncidents.length === 0) {
    return null;
  }

  const renderTaskRow = (task: TaskSupervisionItem) => (
    <div
      key={task.taskId}
      className="sup-task-row"
      data-supervision-task={task.taskId}
      data-effective-owner={task.owner.roleId}
    >
      <div className="sup-task-main">
        <span className="sup-task-title">{task.title}</span>
        <span className="sup-task-sep" aria-hidden="true">·</span>
        {onPeekRole ? (
          <button
            type="button"
            className="sup-task-owner-btn"
            onClick={() => onPeekRole(task.owner.roleId)}
          >
            {task.owner.roleName}
          </button>
        ) : (
          <span className="sup-task-owner">{task.owner.roleName}</span>
        )}
        {task.owner.reassigned && <ReassignedBadge owner={task.owner} />}
      </div>
      <div className="sup-task-meta">
        {task.latestHeartbeat ? (
          <HeartbeatPill heartbeat={task.latestHeartbeat} compact />
        ) : (
          <span className={taskStateBadgeClass(task)}>{taskStateBadgeLabel(task)}</span>
        )}
      </div>
    </div>
  );

  return (
    <div className="sup-mission-section" data-mission-supervision={summary.missionId}>
      {activeTasks.length > 0 && (
        <div className="sup-task-list">
          {activeTasks.map(renderTaskRow)}
        </div>
      )}

      {cancelledTasks.length > 0 && (
        <details className="sup-incident-more sup-cancelled-more" data-cancelled-tasks-disclosure={summary.missionId}>
          <summary>已取消/被取代 ({cancelledTasks.length})</summary>
          <div className="sup-task-list sup-cancelled-more-body">
            {cancelledTasks.map(renderTaskRow)}
          </div>
        </details>
      )}

      <SupervisionIncidentList incidents={summary.activeIncidents} maxVisible={3} compact />
    </div>
  );
}

export function RoleSupervisionPanel({
  roleKind,
  roleSummary,
  missionSummary,
  healthBadge = null,
  compact = false,
  roleLabel,
}: {
  readonly roleKind: RoleView["kind"];
  readonly roleSummary: RoleSupervisionItem | null;
  readonly missionSummary: MissionSupervisionSummary | null;
  readonly healthBadge?: ExecutionHealthBadge | null;
  readonly compact?: boolean;
  readonly roleLabel?: string;
}) {
  const tasks = roleSummary?.tasks ?? [];
  const activeTasks = tasks.filter(t => t.state !== "cancelled");
  const cancelledTasks = tasks.filter(t => t.state === "cancelled");
  const incidentMap = new Map<IncidentId, FormattedIncident>();
  if (roleSummary) {
    for (const inc of roleSummary.activeIncidents) incidentMap.set(inc.id, inc);
  }
  if (roleKind === "head" && missionSummary) {
    for (const inc of missionSummary.activeIncidents) {
      if (!incidentMap.has(inc.id)) incidentMap.set(inc.id, inc);
    }
  }
  const incidents = [...incidentMap.values()];
  const liveHeartbeat = roleSummary?.latestHeartbeat ?? null;

  if (tasks.length === 0 && !liveHeartbeat && incidents.length === 0 && !healthBadge) {
    return null;
  }

  const heading = compact
    ? (roleLabel ? `${roleLabel} · 任务与监管` : "当前监管")
    : "实时运行态势";

  const renderRoleTaskRow = (task: TaskSupervisionItem) => (
    <div
      key={task.taskId}
      className={`sup-task-row${compact ? " is-compact" : " is-detailed"}`}
      data-supervision-task={task.taskId}
      data-effective-owner={task.owner.roleId}
    >
      <div className="sup-task-col">
        <div className="sup-task-main">
          <span className="sup-task-title">{task.title}</span>
          {task.owner.reassigned && <ReassignedBadge owner={task.owner} />}
        </div>
        {task.owner.reassigned && (
          <div className="sup-task-reassign-note">
            已由 {task.owner.originalRoleName} 改派给 {task.owner.roleName}
            {task.owner.reassignmentNote ? `（${task.owner.reassignmentNote}）` : ""}
          </div>
        )}
      </div>
      <div className="sup-task-meta">
        {task.latestHeartbeat ? (
          <HeartbeatPill heartbeat={task.latestHeartbeat} compact />
        ) : (
          <span className={taskStateBadgeClass(task)}>{taskStateBadgeLabel(task)}</span>
        )}
      </div>
    </div>
  );

  return (
    <section
      className={`sup-role-panel${compact ? " is-compact" : ""}`}
      data-role-supervision="true"
      aria-label={heading}
    >
      <div className="sup-role-panel-head">
        <span className={compact ? "orca-insp-label" : "sup-role-panel-title"}>{heading}</span>
        {healthBadge && <ExecutionHealthTag badge={healthBadge} />}
        {liveHeartbeat && <HeartbeatPill heartbeat={liveHeartbeat} compact={compact} />}
      </div>

      {activeTasks.length > 0 && (
        <div className="sup-task-list">
          {activeTasks.map(renderRoleTaskRow)}
        </div>
      )}

      {cancelledTasks.length > 0 && (
        <details className="sup-incident-more sup-cancelled-more" data-role-cancelled-tasks="true">
          <summary>已取消/被取代 ({cancelledTasks.length})</summary>
          <div className="sup-task-list sup-cancelled-more-body">
            {cancelledTasks.map(renderRoleTaskRow)}
          </div>
        </details>
      )}

      <SupervisionIncidentList incidents={incidents} maxVisible={4} compact={compact} />
    </section>
  );
}

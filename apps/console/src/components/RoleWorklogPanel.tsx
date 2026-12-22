import { useState } from "react";
import type { ArtifactId, MissionId, RoleId, Task } from "@pios/contracts";
import { formatMessageClock, formatMessageFullTime } from "../api/context-menu.ts";
import type {
  RoleWorklogModel, RoleWorklogRunSummary, RoleWorklogTaskItem,
} from "../api/role-worklog.ts";
import { MarkdownText } from "./MarkdownText.tsx";
import { HeartbeatPill } from "./SupervisionStrip.tsx";
import { ToolTraceBlock } from "./ToolTraceBlock.tsx";

interface RoleWorklogPanelProps {
  readonly worklog: RoleWorklogModel;
  readonly displayName: string;
  readonly onSelectRole?: ((roleId: RoleId) => void) | undefined;
  readonly onGoFiles?: ((missionId: MissionId, artifactId?: ArtifactId | null) => void) | undefined;
}

const INSTRUCTION_PREVIEW_LIMIT = 260;
const OUTPUT_PREVIEW_LIMIT = 320;

function taskStateToneClass(state: Task["state"]): string {
  if (state === "passed") return "tag tag-ok";
  if (state === "running" || state === "review") return "tag tag-accent";
  if (state === "returned" || state === "failed") return "tag tag-warn";
  return "tag";
}

function childDotTone(state: Task["state"], isRunning: boolean): string {
  if (isRunning || state === "running") return "is-working";
  if (state === "passed") return "is-done";
  if (state === "review") return "is-review";
  if (state === "returned" || state === "failed") return "is-warn";
  return "is-muted";
}

function WorklogRunItem({ run }: { readonly run: RoleWorklogRunSummary }) {
  const [expanded, setExpanded] = useState(false);
  const ts = run.outputCreatedAt ?? run.createdAt;
  const clock = formatMessageClock(ts);
  const fullTime = formatMessageFullTime(ts);
  const longOutput = Boolean(run.outputText && run.outputText.length > OUTPUT_PREVIEW_LIMIT);
  const shownText = run.outputText
    ? (expanded || !longOutput ? run.outputText : `${run.outputText.slice(0, OUTPUT_PREVIEW_LIMIT)}…`)
    : null;

  return (
    <div className="rw-record-row" data-worklog-run={run.runId}>
      <div className="rw-record-head">
        <span className="rw-record-title">第 {run.attempt} 轮执行</span>
        <span className={`rw-mini-tag ${run.state === "succeeded" ? "is-ok" : run.state === "failed" ? "is-danger" : ""}`}>
          {run.stateLabel}
        </span>
        {clock && (
          <span className="rw-record-time tabular" title={fullTime}>{clock}</span>
        )}
      </div>
      {shownText && (
        <div className="rw-record-body">
          <p className="rw-record-text">{shownText}</p>
          {longOutput && (
            <button
              type="button"
              className="rw-link-btn"
              aria-expanded={expanded}
              onClick={() => setExpanded(v => !v)}
            >
              {expanded ? "收起" : "展开全文"}
            </button>
          )}
        </div>
      )}
      {run.failureText && (
        <p className="rw-record-error">{run.failureText}</p>
      )}
    </div>
  );
}

function WorklogTaskCard({
  task,
  onSelectRole,
  onGoFiles,
}: {
  readonly task: RoleWorklogTaskItem;
  readonly onSelectRole?: ((roleId: RoleId) => void) | undefined;
  readonly onGoFiles?: ((missionId: MissionId, artifactId?: ArtifactId | null) => void) | undefined;
}) {
  const [instExpanded, setInstExpanded] = useState(false);
  const [allRunsExpanded, setAllRunsExpanded] = useState(false);

  const showGoal = Boolean(
    task.missionGoal
    && task.missionGoal !== task.taskTitle
    && task.missionGoal !== task.missionTitle,
  );
  const longInstructions = task.instructions.length > INSTRUCTION_PREVIEW_LIMIT;
  const shownInstructions = longInstructions && !instExpanded
    ? `${task.instructions.slice(0, INSTRUCTION_PREVIEW_LIMIT)}…`
    : task.instructions;

  const extraCriteriaCount = task.acceptance.length + task.hardConstraints.length;
  const visibleRuns = allRunsExpanded ? task.runSummaries : task.runSummaries.slice(0, 2);
  const hiddenRunCount = Math.max(0, task.runSummaries.length - visibleRuns.length);
  const hasRecords = task.artifacts.length > 0
    || task.runSummaries.length > 0
    || task.reviews.length > 0
    || task.incidents.length > 0;

  const completedChildren = task.childTasks.filter(c => c.state === "passed").length;
  const live = task.liveStatus;
  const liveClock = live?.updatedAt ? formatMessageClock(live.updatedAt) : "";
  const liveFullTime = live?.updatedAt ? formatMessageFullTime(live.updatedAt) : "";

  return (
    <article
      className={`rw-card${task.isActive ? " is-active" : ""}${task.isLive ? " is-live" : ""}`}
      data-worklog-task={task.taskId}
      data-worklog-task-state={task.state}
    >
      <header className="rw-card-head">
        <div className="rw-card-title-col">
          <div className="rw-mission-meta">
            <span className="rw-mission-label">{task.missionTitle}</span>
            {task.missionControlState !== "active" && (
              <span className="rw-mission-ctrl">· {task.missionControlLabel}</span>
            )}
            {task.rev > 1 && <span className="rw-rev-tag tabular">v{task.rev}</span>}
          </div>
          <h3 className="rw-task-title">{task.taskTitle}</h3>
        </div>
        <div className="rw-card-badges">
          {live?.heartbeat && <HeartbeatPill heartbeat={live.heartbeat} compact />}
          <span className={taskStateToneClass(task.state)}>{task.stateLabel}</span>
        </div>
      </header>

      {live && (
        <div
          className={`rw-live-strip tone-${live.tone} phase-${live.phase}`}
          data-worklog-live-phase={live.phase}
          role="status"
          aria-live="polite"
        >
          <div className="rw-live-head">
            <span className={`rw-live-dot${live.phase === "queued" ? " is-static" : ""}`} aria-hidden="true" />
            <span className="rw-live-headline">{live.headline}</span>
            {live.detail && <span className="rw-live-detail">· {live.detail}</span>}
            {liveClock && (
              <span className="rw-live-time tabular" title={liveFullTime}>{liveClock}</span>
            )}
          </div>
          {live.liveStreamText && (
            <div
              className="rw-live-stream msg-gm-prose stream-inline-wrap"
              data-worklog-live-stream="true"
            >
              <MarkdownText text={live.liveStreamText} />
              <span className="stream-cursor" aria-hidden="true" />
            </div>
          )}
        </div>
      )}

      {task.reviewNote && (
        <div className="rw-alert-strip is-warn" data-worklog-review-note="true">
          <span className="rw-alert-label">返工 / 纠偏说明</span>
          <p className="rw-alert-text">{task.reviewNote}</p>
        </div>
      )}

      {task.reassignment && (
        <div className="rw-alert-strip is-info" data-worklog-reassignment="true">
          <span className="rw-alert-label">改派接手</span>
          <p className="rw-alert-text">
            原由「{task.reassignment.originalRoleName}」负责
            {task.reassignment.note ? `：${task.reassignment.note}` : "，已转交当前成员继续推进。"}
          </p>
        </div>
      )}

      {(showGoal || task.instructions || extraCriteriaCount > 0) && (
        <div className="rw-context">
          {showGoal && (
            <div className="rw-context-row">
              <span className="rw-field-label">项目目标</span>
              <span className="rw-field-value">{task.missionGoal}</span>
            </div>
          )}
          {task.instructions && (
            <div className="rw-instructions" data-worklog-instructions="true">
              <span className="rw-field-label">派单说明</span>
              <p className="rw-instructions-text">{shownInstructions}</p>
              {longInstructions && (
                <button
                  type="button"
                  className="rw-link-btn"
                  aria-expanded={instExpanded}
                  onClick={() => setInstExpanded(v => !v)}
                >
                  {instExpanded ? "收起" : "展开完整说明"}
                </button>
              )}
            </div>
          )}
          {extraCriteriaCount > 0 && (
            <details className="rw-fold">
              <summary className="rw-fold-summary">
                验收项与硬约束（{extraCriteriaCount}）
              </summary>
              <div className="rw-fold-body">
                {task.acceptance.length > 0 && (
                  <ul className="rw-bullet-list">
                    {task.acceptance.map(c => (
                      <li key={c.id}>
                        <strong>{c.requirement}</strong>
                        {c.check && <span className="rw-check-hint"> — {c.check}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {task.hardConstraints.length > 0 && (
                  <div className="rw-constraint-chips">
                    {task.hardConstraints.map((item, idx) => (
                      <span key={idx} className="rw-constraint-chip">{item}</span>
                    ))}
                  </div>
                )}
              </div>
            </details>
          )}
        </div>
      )}

      {task.depth === 1 && task.childTasks.length > 0 && (
        <div className="rw-children" data-worklog-children={task.childTasks.length}>
          <div className="rw-section-label">
            下属子任务进度（{completedChildren}/{task.childTasks.length}）
          </div>
          <div className="rw-child-list">
            {task.childTasks.map(child => (
              <button
                key={child.taskId}
                type="button"
                className={`rw-child-chip ${childDotTone(child.state, child.isRunning)}`}
                data-worklog-child-role={child.roleId}
                title={`${child.roleTitle} · ${child.title}`}
                onClick={() => onSelectRole?.(child.roleId)}
              >
                <span className="rw-child-dot" aria-hidden="true" />
                <span className="rw-child-role">{child.roleTitle}</span>
                <span className="rw-child-title">{child.title}</span>
                <span className="rw-child-state">
                  {child.heartbeatLabel ?? child.stateLabel}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {task.traces.length > 0 && (
        <div className="rw-traces" data-worklog-traces={task.traces.length}>
          <ToolTraceBlock
            traces={task.traces}
            defaultExpanded={task.isLive || task.hasRunningTrace}
          />
        </div>
      )}

      {hasRecords && (
        <div className="rw-records" data-worklog-records="true">
          {task.artifacts.length > 0 && (
            <div className="rw-artifacts">
              {task.artifacts.map(art => (
                <div key={art.id} className="rw-artifact-row" data-worklog-artifact={art.id}>
                  <div className="rw-artifact-info">
                    <span className="rw-artifact-title">{art.title}</span>
                    <span className="rw-mini-tag tabular">v{art.version}</span>
                    <span className="rw-mini-tag">{art.kindLabel}</span>
                    <span className="rw-artifact-verify">{art.verificationLabel}</span>
                  </div>
                  {onGoFiles && (
                    <button
                      type="button"
                      className="btn btn-sm btn-soft"
                      data-worklog-open-file={art.id}
                      onClick={() => onGoFiles(art.missionId, art.id)}
                    >
                      查看文件
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {visibleRuns.length > 0 && (
            <div className="rw-runs">
              <div className="rw-section-label">执行汇报与产出摘要</div>
              {visibleRuns.map(run => <WorklogRunItem key={run.runId} run={run} />)}
              {hiddenRunCount > 0 && (
                <button
                  type="button"
                  className="rw-link-btn"
                  onClick={() => setAllRunsExpanded(true)}
                >
                  展开其余 {hiddenRunCount} 轮执行记录
                </button>
              )}
            </div>
          )}

          {task.reviews.length > 0 && (
            <div className="rw-reviews">
              <div className="rw-section-label">审核与返工记录</div>
              {task.reviews.map((rv, idx) => {
                const clock = formatMessageClock(rv.createdAt);
                return (
                  <div key={`${rv.taskId}-${rv.targetRev}-${idx}`} className="rw-record-row">
                    <div className="rw-record-head">
                      <span className={`rw-mini-tag ${rv.decision === "pass" ? "is-ok" : "is-warn"}`}>
                        {rv.decisionLabel}
                      </span>
                      <span className="rw-record-meta tabular">v{rv.targetRev}</span>
                      {clock && <span className="rw-record-time tabular">{clock}</span>}
                    </div>
                    {rv.note && <p className="rw-record-text">{rv.note}</p>}
                  </div>
                );
              })}
            </div>
          )}

          {task.incidents.length > 0 && (
            <div className="rw-incidents">
              <div className="rw-section-label">异常与纠偏记录</div>
              {task.incidents.map(inc => {
                const clock = formatMessageClock(inc.updatedAt);
                return (
                  <div key={inc.id} className="rw-record-row">
                    <div className="rw-record-head">
                      <span className={`rw-mini-tag ${inc.isActive ? "is-warn" : "is-ok"}`}>
                        {inc.stateLabel}
                      </span>
                      <span className="rw-record-meta">{inc.kindLabel}</span>
                      {clock && <span className="rw-record-time tabular">{clock}</span>}
                    </div>
                    <p className="rw-record-text">{inc.summaryText}</p>
                    {inc.resolutionNote && (
                      <p className="rw-record-note">处理备注：{inc.resolutionNote}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export function RoleWorklogPanel({
  worklog,
  displayName,
  onSelectRole,
  onGoFiles,
}: RoleWorklogPanelProps) {
  if (!worklog.hasContent) return null;

  const primaryTasks = worklog.activeTasks.length > 0
    ? worklog.activeTasks
    : worklog.tasks.slice(0, 1);
  const archivedTasks = worklog.activeTasks.length > 0
    ? worklog.pastTasks
    : worklog.tasks.slice(1);

  return (
    <section
      className="rw-panel"
      data-role-worklog={worklog.roleId}
      aria-label={`${displayName}的任务上下文与执行记录`}
    >
      {primaryTasks.map(task => (
        <WorklogTaskCard
          key={task.taskId}
          task={task}
          onSelectRole={onSelectRole}
          onGoFiles={onGoFiles}
        />
      ))}

      {archivedTasks.length > 0 && (
        <details className="rw-past-fold" data-worklog-past-count={archivedTasks.length}>
          <summary className="rw-past-summary">
            <span>过往任务记录（{archivedTasks.length}）</span>
            <span className="rw-past-hint">展开查看历史上下文与执行记录</span>
          </summary>
          <div className="rw-past-list">
            {archivedTasks.map(task => (
              <WorklogTaskCard
                key={task.taskId}
                task={task}
                onSelectRole={onSelectRole}
                onGoFiles={onGoFiles}
              />
            ))}
          </div>
        </details>
      )}

      {(worklog.orphanLiveStreams.length > 0 || worklog.orphanTraces.length > 0) && (
        <div className="rw-card rw-orphan-card" data-worklog-orphan="true">
          <div className="rw-section-label">{displayName} 实时任务动态</div>
          {worklog.orphanLiveStreams.map(stream => (
            <div
              key={stream.key}
              className="rw-live-stream msg-gm-prose stream-inline-wrap"
              data-worklog-live-stream="true"
            >
              {stream.missionTitle && (
                <div className="rw-mission-label" style={{ marginBottom: 4 }}>{stream.missionTitle}</div>
              )}
              <MarkdownText text={stream.text} />
              <span className="stream-cursor" aria-hidden="true" />
            </div>
          ))}
          {worklog.orphanTraces.length > 0 && (
            <ToolTraceBlock traces={worklog.orphanTraces} defaultExpanded />
          )}
        </div>
      )}
    </section>
  );
}

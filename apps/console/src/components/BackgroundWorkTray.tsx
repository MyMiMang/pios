import { useEffect, useMemo, useState } from "react";
import type { WorkProgress } from "@pios/contracts";
import {
  ASYNC_ACTIVE_PHASES, formatAsyncKindTitle, formatAsyncPhaseLabel, formatDeptPhaseLabel,
  formatElapsedClock, isWorkItemTicking, selectVisibleWorkItems, summarizeWorkTray, workItemKey,
} from "../api/work-tray-format.ts";

export {
  isWorkItemTicking, selectVisibleWorkItems, summarizeWorkTray, workItemKey,
} from "../api/work-tray-format.ts";

interface BackgroundWorkTrayProps {
  readonly items: readonly WorkProgress[];
  readonly dismissedKeys: ReadonlySet<string>;
  readonly defaultExpanded?: boolean;
  readonly onCancelAsyncTask: (id: string) => Promise<void>;
  readonly onDismissItem: (key: string) => void;
  readonly onOpenDepartments?: (() => void) | undefined;
}

export function BackgroundWorkTray({
  items,
  dismissedKeys,
  defaultExpanded = false,
  onCancelAsyncTask,
  onDismissItem,
  onOpenDepartments,
}: BackgroundWorkTrayProps) {
  const visible = useMemo(
    () => selectVisibleWorkItems(items, dismissedKeys),
    [items, dismissedKeys],
  );
  const hasTicking = useMemo(() => visible.some(isWorkItemTicking), [visible]);
  const summary = useMemo(() => summarizeWorkTray(visible), [visible]);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [tickAnchor, setTickAnchor] = useState(() => ({ at: Date.now(), now: Date.now() }));

  useEffect(() => {
    const now = Date.now();
    setTickAnchor({ at: now, now });
  }, [items]);

  useEffect(() => {
    if (!hasTicking) return;
    const timer = window.setInterval(() => {
      setTickAnchor(prev => ({ ...prev, now: Date.now() }));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasTicking]);

  if (visible.length === 0) return null;

  const extraMs = Math.max(0, tickAnchor.now - tickAnchor.at);
  const isMulti = visible.length >= 2;

  const renderRow = (item: WorkProgress) => {
    const key = workItemKey(item);
    if (item.kind === "async") {
      const { task } = item;
      const active = ASYNC_ACTIVE_PHASES.has(task.phase);
      const liveElapsed = isWorkItemTicking(item) ? task.elapsedMs + extraMs : task.elapsedMs;
      const badgeCls = task.phase === "completed"
        ? "tag-ok"
        : task.phase === "failed"
          ? "tag-danger"
          : active
            ? "tag-accent"
            : "";
      return (
        <div
          key={key}
          className="work-tray-row"
          data-work-item={key}
          data-work-phase={task.phase}
        >
          <div className="work-tray-main">
            {active ? (
              <span className="tt-pulse" aria-hidden="true" />
            ) : (
              <span className={`dot${task.phase === "completed" ? "" : " muted"}`} />
            )}
            <div className="work-tray-copy">
              <span className="work-tray-title">{formatAsyncKindTitle(task)}</span>
              <span className="work-tray-sub">
                {task.summary?.preview ? task.summary.preview : formatAsyncPhaseLabel(task.phase)}
              </span>
            </div>
          </div>
          <div className="work-tray-right">
            <span className={`tag ${badgeCls}`}>{formatAsyncPhaseLabel(task.phase)}</span>
            <span className="work-tray-time">{formatElapsedClock(liveElapsed)}</span>
            {active ? (
              <button
                type="button"
                className="btn btn-sm btn-danger-ghost"
                data-cancel-async-task={task.id}
                disabled={task.phase === "cancelling"}
                onClick={() => void onCancelAsyncTask(task.id)}
              >
                {task.phase === "cancelling" ? "停止中…" : "停止"}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                data-dismiss-work={key}
                onClick={() => onDismissItem(key)}
              >
                收起
              </button>
            )}
          </div>
        </div>
      );
    }

    const { task } = item;
    const isPaused = task.missionState === "paused" || task.phase.trim() === "已暂停";
    const ticking = isWorkItemTicking(item);
    const displayElapsed = ticking ? task.elapsedMs + extraMs : task.elapsedMs;

    return (
      <div
        key={key}
        className={`work-tray-row${isPaused ? " is-paused" : ""}`}
        data-work-item={key}
        data-work-dept-state={task.missionState ?? task.phase}
        data-work-frozen={isPaused ? "true" : "false"}
      >
        <div className="work-tray-main">
          {ticking ? (
            <span className="tt-pulse" aria-hidden="true" />
          ) : (
            <span className={`dot ${isPaused ? "muted" : "warn"}`} />
          )}
          <div className="work-tray-copy">
            <span className="work-tray-title">{task.title}</span>
            <span className="work-tray-sub">
              {isPaused
                ? "已按要求暂停，计时已冻结，随时可在上方卡片恢复"
                : (task.summary?.preview || (ticking ? "专长小组正在后台推进，无需等待" : "当前没有执行中的尝试"))}
            </span>
          </div>
        </div>
        <div className="work-tray-right">
          <span className={`tag ${ticking ? "tag-accent" : ""}`}>{formatDeptPhaseLabel(task)}</span>
          <span className="work-tray-time">{formatElapsedClock(displayElapsed)}</span>
          {onOpenDepartments && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={onOpenDepartments}
            >
              看小组
            </button>
          )}
        </div>
      </div>
    );
  };

  if (!isMulti) {
    return (
      <div className="work-tray-shell" data-work-tray="true" data-work-tray-count="1" aria-label="后台进行中事项">
        <div className="work-tray">{renderRow(visible[0]!)}</div>
      </div>
    );
  }

  const summaryElapsed = hasTicking ? summary.maxElapsedMs + extraMs : summary.maxElapsedMs;

  return (
    <div
      className="work-tray-shell"
      data-work-tray="true"
      data-work-tray-count={visible.length}
      data-work-tray-collapsed={expanded ? "false" : "true"}
      aria-label="后台进行中事项"
    >
      <div className="work-tray work-tray-collapsible">
        <button
          type="button"
          className="work-tray-summary-bar"
          data-work-tray-toggle="true"
          aria-expanded={expanded}
          onClick={() => setExpanded(v => !v)}
        >
          <span className="work-tray-summary-left">
            {hasTicking ? (
              <span className="tt-pulse" aria-hidden="true" />
            ) : (
              <span className="dot muted" aria-hidden="true" />
            )}
            <span className="work-tray-summary-text">{summary.headline}</span>
          </span>
          <span className="work-tray-summary-right">
            <span className="work-tray-time">{formatElapsedClock(summaryElapsed)}</span>
            <span className="work-tray-toggle-label">{expanded ? "收起" : "展开"}</span>
            <span className={`tt-chevron${expanded ? " is-open" : ""}`} aria-hidden="true">▸</span>
          </span>
        </button>

        {expanded && (
          <div className="fold-panel-enter">
            <div className="work-tray-list">
              {visible.map(renderRow)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

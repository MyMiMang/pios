import { useEffect, useState } from "react";
import type { WorkProgress } from "@pios/contracts";

interface ChatWorkProgressStripProps {
  readonly items: readonly WorkProgress[];
  readonly busyId: string | null;
  readonly onCancelAsync: (id: string) => void;
}

const LIVE_ASYNC_PHASES = new Set(["queued", "reading", "summarizing", "cancelling"]);

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  return `${min}m ${sec % 60}s`;
}

function asyncPhaseLabel(phase: string): string {
  switch (phase) {
    case "queued": return "排队中";
    case "reading": return "后台读取中";
    case "summarizing": return "整理摘要中";
    case "cancelling": return "正在取消";
    case "completed": return "已完成";
    case "failed": return "读取失败";
    case "cancelled": return "已取消";
    default: return phase;
  }
}

export function ChatWorkProgressStrip({ items, busyId, onCancelAsync }: ChatWorkProgressStripProps) {
  const [tick, setTick] = useState(() => Date.now());
  const hasLive = items.some(item =>
    item.kind === "async"
      ? LIVE_ASYNC_PHASES.has(item.task.phase)
      : item.task.summary === null);

  useEffect(() => {
    if (!hasLive) return;
    const timer = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasLive]);

  if (items.length === 0) return null;

  return (
    <section className="work-progress-strip" aria-label="后台步骤与紧凑交付摘要" style={{ display: "grid", gap: 8, margin: "8px 0" }}>
      {items.slice(0, 6).map(item => {
        if (item.kind === "async") {
          const { task } = item;
          const live = LIVE_ASYNC_PHASES.has(task.phase);
          const elapsed = live ? Math.max(task.elapsedMs, tick - task.createdAt) : task.elapsedMs;
          const tagCls = task.phase === "completed" ? "tag-ok" : task.phase === "failed" ? "tag-warn" : "";
          return (
            <div key={`async:${task.id}`} className="inline-form-box" data-async-task={task.id} style={{ padding: "8px 12px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 13 }}>{task.kind === "file" ? "后台读取文件" : "后台查看网页"}</strong>
                  <span className={`tag ${tagCls}`}>{asyncPhaseLabel(task.phase)}</span>
                  <span className="field-help">耗时 {formatElapsed(elapsed)}</span>
                </div>
                {live && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={busyId === task.id || task.phase === "cancelling"}
                    onClick={() => onCancelAsync(task.id)}
                  >
                    {task.phase === "cancelling" ? "取消中…" : "取消"}
                  </button>
                )}
              </div>
              {task.summary?.preview && (
                <div className="field-help" style={{ marginTop: 4 }}>{task.summary.preview}</div>
              )}
            </div>
          );
        }

        const { task } = item;
        const live = task.summary === null;
        const elapsed = live ? Math.max(task.elapsedMs, tick - task.startedAt) : task.elapsedMs;
        const statusCls = task.summary?.status === "completed" ? "tag-ok" : task.summary?.status === "failed" ? "tag-warn" : "";
        return (
          <div key={`dept:${task.taskId}`} className="inline-form-box" data-dept-progress={task.taskId} style={{ padding: "8px 12px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 13 }}>{task.summary?.title ?? task.title}</strong>
                <span className={`tag ${statusCls}`}>{task.phase}</span>
                <span className="field-help">耗时 {formatElapsed(elapsed)}</span>
              </div>
            </div>
            {task.summary && (
              <div style={{ marginTop: 4, display: "grid", gap: 4 }}>
                <div className="field-help">{task.summary.preview}</div>
                {task.summary.checks && task.summary.checks.length > 0 && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {task.summary.checks.map(chk => (
                      <span key={chk.id} className={`tag ${chk.passed ? "tag-ok" : "tag-warn"}`}>
                        {chk.passed ? "✓" : "×"} {chk.requirement}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

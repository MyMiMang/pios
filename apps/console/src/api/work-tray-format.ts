import type { AsyncTaskView, DepartmentProgress, WorkProgress } from "@pios/contracts";

export const ASYNC_ACTIVE_PHASES: ReadonlySet<AsyncTaskView["phase"]> = new Set([
  "queued",
  "reading",
  "summarizing",
  "cancelling",
]);

const TERMINAL_DEPT_PHASES: ReadonlySet<string> = new Set([
  "completed",
  "cancelled",
  "已取消",
  "已通过",
  "已完成",
  "已停止",
]);

export function workItemKey(item: WorkProgress): string {
  return item.kind === "async"
    ? `async:${item.task.id}`
    : `dept:${item.task.missionId}:${item.task.taskId}`;
}

export function isWorkItemTicking(item: WorkProgress): boolean {
  if (item.kind === "async") {
    return item.task.phase === "queued" || item.task.phase === "reading" || item.task.phase === "summarizing";
  }
  return item.task.active === true
    && item.task.missionState !== "paused"
    && item.task.phase.trim() !== "已暂停";
}

export function selectVisibleWorkItems(
  items: readonly WorkProgress[],
  dismissedKeys: ReadonlySet<string>,
): readonly WorkProgress[] {
  return items.filter(item => {
    const key = workItemKey(item);
    if (item.kind === "async") {
      if (ASYNC_ACTIVE_PHASES.has(item.task.phase)) return true;
      return !dismissedKeys.has(key);
    }
    const ms = item.task.missionState;
    if (ms === "completed" || ms === "cancelled") return false;
    if (item.task.summary?.status === "cancelled" || TERMINAL_DEPT_PHASES.has(item.task.phase.trim())) return false;
    return true;
  });
}

export function formatAsyncKindTitle(task: AsyncTaskView): string {
  if (task.title && task.title.trim()) return task.title.trim();
  if (task.summary?.title && task.summary.title.trim()) return task.summary.title.trim();
  if (task.kind === "file") return "读取附带文件";
  if (task.kind === "web") return "查阅网页资料";
  return "检索工作区资料";
}

export function formatAsyncPhaseLabel(phase: AsyncTaskView["phase"]): string {
  switch (phase) {
    case "queued": return "排队准备中";
    case "reading": return "正在读取分析";
    case "summarizing": return "正在整理结论";
    case "cancelling": return "正在停止…";
    case "completed": return "已完成";
    case "failed": return "未能完成";
    case "cancelled": return "已停止";
  }
}

export function formatDeptPhaseLabel(task: DepartmentProgress): string {
  if (task.missionState === "paused") return "已暂停";
  if (task.missionState === "pausing") return "正在安全停下…";
  const raw = task.phase.trim();
  switch (raw) {
    case "排队中": return task.active === false ? "等待前置或调度" : raw;
    case "queued": return task.active === false ? "等待前置或调度" : "排队待推进";
    case "执行中": return task.active === false ? "未结项" : raw;
    case "running": return task.active === false ? "未结项" : "小组推进中";
    case "review": return "内部复核中";
    case "paused": return "已暂停";
    default:
      if (/[\u4e00-\u9fff]/.test(raw)) return raw;
      return task.active === false ? "待命中" : "小组推进中";
  }
}

export interface WorkTraySummary {
  readonly total: number;
  readonly asyncCount: number;
  readonly deptCount: number;
  readonly activeCount: number;
  readonly headline: string;
  readonly maxElapsedMs: number;
}

export function summarizeWorkTray(items: readonly WorkProgress[]): WorkTraySummary {
  let asyncCount = 0;
  let deptCount = 0;
  let activeCount = 0;
  let pausedCount = 0;
  let maxElapsedMs = 0;
  for (const item of items) {
    if (item.kind === "async") asyncCount += 1;
    else deptCount += 1;
    if (isWorkItemTicking(item)) activeCount += 1;
    else if (item.kind === "department" && (item.task.missionState === "paused" || item.task.phase.trim() === "已暂停")) {
      pausedCount += 1;
    }
    if (item.task.elapsedMs > maxElapsedMs) maxElapsedMs = item.task.elapsedMs;
  }
  const prefix = activeCount > 0 ? "后台进行中" : (pausedCount > 0 ? "后台已暂停" : "后台事项");
  const parts: string[] = [];
  if (asyncCount > 0) parts.push(`${asyncCount} 项轻任务`);
  if (deptCount > 0) parts.push(`${deptCount} 项小组事项`);
  const headline = `${prefix} · ${items.length} 项${parts.length > 0 ? `（${parts.join(" · ")}）` : ""}`;
  return { total: items.length, asyncCount, deptCount, activeCount, headline, maxElapsedMs };
}

export function formatElapsedClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

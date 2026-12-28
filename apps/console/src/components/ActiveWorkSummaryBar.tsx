import { useEffect, useMemo, useState } from "react";
import type {
  ConsoleSnapshot, DepartmentView, Mission, MissionId, MissionQueueEntry, MissionTree, RoleId, WorkProgress,
} from "@pios/contracts";
import { findMissionDepartment } from "../api/mission-artifacts.ts";
import type { ConsoleProjection } from "../api/types.ts";
import {
  ASYNC_ACTIVE_PHASES, formatAsyncKindTitle, formatAsyncPhaseLabel, formatDeptPhaseLabel,
  formatElapsedClock, isWorkItemTicking, selectVisibleWorkItems, workItemKey,
} from "../api/work-tray-format.ts";
import { ChevronRightIcon, ExternalLinkIcon } from "./Icons.tsx";

export interface ActiveWorkMemberChip {
  readonly key: string;
  readonly roleId: RoleId;
  readonly roleTitle: string;
  readonly taskTitle: string;
  readonly statusLabel: string;
  readonly tone: "working" | "review" | "done" | "warn" | "muted";
}

export interface ActiveWorkItem {
  readonly key: string;
  readonly kind: "mission" | "async";
  readonly title: string;
  readonly statusLabel: string;
  readonly statusTone: "accent" | "warn" | "muted";
  readonly statusTitle?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly ticking: boolean;
  readonly elapsedMs: number;
  readonly missionId?: MissionId | undefined;
  readonly asyncTaskId?: string | undefined;
  readonly asyncCancelling?: boolean | undefined;
  readonly targetRoleId?: RoleId | undefined;
  readonly targetRoleLabel?: string | undefined;
  readonly members?: readonly ActiveWorkMemberChip[] | undefined;
}

export interface ActiveWorkSummaryMeta {
  readonly total: number;
  readonly liveCount: number;
  readonly queuedCount: number;
  readonly pausedCount: number;
  readonly countLabel: string;
  readonly primaryTitle: string;
  readonly maxElapsedMs: number;
}

export function isActiveMissionState(state: Mission["controlState"]): boolean {
  return state === "active" || state === "pausing" || state === "paused";
}

function missionStatusInfo(
  mission: Mission,
  hasRunning: boolean,
  queueEntry?: MissionQueueEntry,
): { readonly label: string; readonly tone: "accent" | "warn" | "muted"; readonly title?: string } {
  switch (mission.controlState) {
    case "active":
      return hasRunning
        ? { label: "推进中", tone: "accent" }
        : { label: "未结项", tone: "muted" };
    case "pausing":
      return { label: "停下中", tone: "warn" };
    case "paused":
      return queueEntry
        ? {
          label: `排队 #${queueEntry.position}`,
          tone: "muted",
          title: `同仓排队中：等「${queueEntry.waitingOnTitle}」完成后自动启动`,
        }
        : { label: "已暂停", tone: "warn" };
    case "completed":
    case "cancelled":
      return { label: "", tone: "muted" };
  }
}

export function collectMainActiveWorkItems(
  data: Pick<ConsoleProjection, "snapshot" | "missionTrees" | "completedMissionTrees" | "missionNotes">,
  workProgress: readonly WorkProgress[] = [],
  dismissedKeys?: ReadonlySet<string>,
): readonly ActiveWorkItem[] {
  const visibleProgress = selectVisibleWorkItems(workProgress, dismissedKeys);
  const deptProgressByMission = new Map<MissionId, Extract<WorkProgress, { kind: "department" }>>();
  const asyncItems: ActiveWorkItem[] = [];

  for (const item of visibleProgress) {
    if (item.kind === "async") {
      if (!ASYNC_ACTIVE_PHASES.has(item.task.phase)) continue;
      asyncItems.push({
        key: workItemKey(item),
        kind: "async",
        title: formatAsyncKindTitle(item.task),
        statusLabel: formatAsyncPhaseLabel(item.task.phase),
        statusTone: item.task.phase === "cancelling" ? "warn" : "accent",
        subtitle: item.task.summary?.preview ?? undefined,
        ticking: isWorkItemTicking(item),
        elapsedMs: item.task.elapsedMs,
        asyncTaskId: item.task.id,
        asyncCancelling: item.task.phase === "cancelling",
      });
    } else if (!deptProgressByMission.has(item.task.missionId)) {
      deptProgressByMission.set(item.task.missionId, item);
    }
  }

  const missionItems: ActiveWorkItem[] = [];
  const seenMissionIds = new Set<MissionId>();

  for (const mission of data.snapshot.missions) {
    if (!isActiveMissionState(mission.controlState)) continue;
    seenMissionIds.add(mission.id);
    const dept = findMissionDepartment(data, mission);
    const queueEntry = data.snapshot.missionQueue?.[mission.id];
    const hasRunning = data.snapshot.running.some(r => r.missionId === mission.id && r.state === "running");
    const prog = deptProgressByMission.get(mission.id);
    const status = missionStatusInfo(mission, hasRunning, queueEntry);
    const label = prog && mission.controlState === "active"
      ? formatDeptPhaseLabel(prog.task)
      : status.label;
    const targetRole = dept?.specialists[0] ?? dept?.head;
    const ticking = prog
      ? isWorkItemTicking(prog)
      : (mission.controlState === "active" && hasRunning);

    missionItems.push({
      key: `mission:${mission.id}`,
      kind: "mission",
      title: mission.title,
      statusLabel: label,
      statusTone: queueEntry ? "muted" : status.tone,
      statusTitle: status.title,
      subtitle: dept ? dept.name : (prog?.task.summary?.preview ?? undefined),
      ticking,
      elapsedMs: prog?.task.elapsedMs ?? 0,
      missionId: mission.id,
      targetRoleId: targetRole?.id,
      targetRoleLabel: dept ? dept.name : targetRole?.profile.title,
    });
  }

  for (const [missionId, prog] of deptProgressByMission) {
    if (seenMissionIds.has(missionId)) continue;
    const isPaused = prog.task.missionState === "paused" || prog.task.phase.trim() === "已暂停";
    const ticking = isWorkItemTicking(prog);
    missionItems.push({
      key: workItemKey(prog),
      kind: "mission",
      title: prog.task.title,
      statusLabel: formatDeptPhaseLabel(prog.task),
      statusTone: ticking ? "accent" : (isPaused ? "warn" : "muted"),
      subtitle: prog.task.summary?.preview ?? undefined,
      ticking,
      elapsedMs: prog.task.elapsedMs,
      missionId,
    });
  }

  return [...missionItems, ...asyncItems];
}

export function summarizeActiveWorkItems(items: readonly ActiveWorkItem[]): ActiveWorkSummaryMeta {
  let liveCount = 0;
  let queuedCount = 0;
  let pausedCount = 0;
  let maxElapsedMs = 0;
  for (const item of items) {
    if (item.ticking || item.statusTone === "accent") liveCount += 1;
    else if (item.statusLabel.startsWith("排队")) queuedCount += 1;
    else if (item.statusLabel.includes("暂停") || item.statusLabel.includes("停下")) pausedCount += 1;
    if (item.elapsedMs > maxElapsedMs) maxElapsedMs = item.elapsedMs;
  }
  const total = items.length;
  const countLabel = liveCount > 0
    ? `${total} 项进行中`
    : queuedCount === total
      ? `${total} 项排队中`
      : pausedCount === total
        ? `${total} 项已暂停`
        : `${total} 项未办完`;
  const primary = items.find(i => i.ticking) ?? items[0];
  return {
    total,
    liveCount,
    queuedCount,
    pausedCount,
    countLabel,
    primaryTitle: primary?.title ?? "",
    maxElapsedMs,
  };
}

interface ActiveWorkSummaryBarProps {
  readonly scope: string;
  readonly items: readonly ActiveWorkItem[];
  readonly currentRoleId?: RoleId | undefined;
  readonly defaultExpanded?: boolean | undefined;
  readonly bannerDataAttr?: string | undefined;
  readonly itemDataAttrPrefix?: "dept" | "main" | undefined;
  readonly onSelectRole?: ((roleId: RoleId) => void) | undefined;
  readonly onCancelAsyncTask?: ((id: string) => Promise<void>) | undefined;
  readonly onOpenScene?: (() => void) | undefined;
  readonly sceneActionLabel?: string | undefined;
}

function tagClassForTone(tone: ActiveWorkItem["statusTone"]): string {
  if (tone === "accent") return "tag tag-accent";
  if (tone === "warn") return "tag tag-warn";
  return "tag";
}

function memberChipClass(tone: ActiveWorkMemberChip["tone"], isCurrent: boolean): string {
  const toneClass = tone === "working"
    ? "is-working"
    : tone === "review"
      ? "is-review"
      : tone === "done"
        ? "is-done"
        : tone === "warn"
          ? "is-warn"
          : "is-muted";
  return isCurrent ? `dept-mission-chip ${toneClass} is-current` : `dept-mission-chip ${toneClass}`;
}

export function ActiveWorkSummaryBar({
  scope,
  items,
  currentRoleId,
  defaultExpanded = false,
  bannerDataAttr,
  itemDataAttrPrefix = "main",
  onSelectRole,
  onCancelAsyncTask,
  onOpenScene,
  sceneActionLabel = "去右侧现场",
}: ActiveWorkSummaryBarProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [tickAnchor, setTickAnchor] = useState(() => ({ at: Date.now(), now: Date.now() }));
  const hasTicking = useMemo(() => items.some(i => i.ticking), [items]);
  const summary = useMemo(() => summarizeActiveWorkItems(items), [items]);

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

  if (items.length === 0) return null;

  const extraMs = Math.max(0, tickAnchor.now - tickAnchor.at);
  const hasElapsed = summary.maxElapsedMs > 0;
  const summaryElapsed = hasTicking && hasElapsed ? summary.maxElapsedMs + extraMs : summary.maxElapsedMs;
  const primaryItem = items.find(i => i.ticking) ?? items[0]!;
  const showSingleStatusBadge = items.length === 1 && primaryItem.statusLabel && primaryItem.statusLabel !== "推进中";

  return (
    <section
      className="active-work-bar-wrap"
      data-active-work-bar={scope}
      data-active-work-count={items.length}
      data-active-work-expanded={expanded ? "true" : "false"}
      data-dept-mission-banner={bannerDataAttr}
      aria-label="正在进行的事项"
    >
      <div className="active-work-bar">
        <button
          type="button"
          className="active-work-toggle"
          data-active-work-toggle="true"
          aria-expanded={expanded}
          onClick={() => setExpanded(v => !v)}
        >
          <span className="active-work-left">
            <span
              className={`active-work-dot${hasTicking ? " is-live" : summary.pausedCount > 0 && summary.queuedCount === 0 ? " is-warn" : " is-muted"}`}
              aria-hidden="true"
            />
            <span className="active-work-prefix">正在干的活</span>
            <span className="active-work-sep" aria-hidden="true">·</span>
            <span className="active-work-count tabular">{summary.countLabel}</span>
            {summary.primaryTitle && (
              <>
                <span className="active-work-sep" aria-hidden="true">·</span>
                <span className="active-work-headline" title={summary.primaryTitle}>
                  {summary.primaryTitle}
                </span>
              </>
            )}
            {showSingleStatusBadge && (
              <span
                className={tagClassForTone(primaryItem.statusTone)}
                title={primaryItem.statusTitle}
              >
                {primaryItem.statusLabel}
              </span>
            )}
          </span>
          <span className="active-work-right">
            {hasElapsed && (
              <span className="active-work-time tabular">{formatElapsedClock(summaryElapsed)}</span>
            )}
            <span className={`tt-chevron pios-chevron is-side${expanded ? " is-open" : ""}`} aria-hidden="true">
              <ChevronRightIcon />
            </span>
          </span>
        </button>
        {onOpenScene && (
          <button
            type="button"
            className="active-work-action-btn"
            data-active-work-open-scene="true"
            title={sceneActionLabel}
            aria-label={sceneActionLabel}
            onClick={onOpenScene}
          >
            <ExternalLinkIcon />
            <span>现场</span>
          </button>
        )}
      </div>

      {expanded && (
        <div className="active-work-details fold-panel-enter" data-active-work-details="true">
          {items.map(item => {
            const liveElapsed = item.ticking && item.elapsedMs > 0 ? item.elapsedMs + extraMs : item.elapsedMs;
            const deptMissionAttr = itemDataAttrPrefix === "dept" ? item.missionId : undefined;
            const mainItemAttr = itemDataAttrPrefix === "main" ? item.key : undefined;
            return (
              <div
                key={item.key}
                className="active-work-item"
                data-active-work-item={mainItemAttr}
                data-dept-mission-id={deptMissionAttr}
              >
                <div className="active-work-item-head">
                  <div className="active-work-item-main">
                    <span
                      className={`active-work-dot${item.ticking ? " is-live" : item.statusTone === "warn" ? " is-warn" : " is-muted"}`}
                      aria-hidden="true"
                    />
                    <span className="active-work-item-title">{item.title}</span>
                    {item.statusLabel && (
                      <span
                        className={tagClassForTone(item.statusTone)}
                        title={item.statusTitle}
                      >
                        {item.statusLabel}
                      </span>
                    )}
                    {item.subtitle && (
                      <span className="active-work-item-sub">{item.subtitle}</span>
                    )}
                  </div>
                  <div className="active-work-item-actions">
                    {item.elapsedMs > 0 && (
                      <span className="active-work-time tabular">{formatElapsedClock(liveElapsed)}</span>
                    )}
                    {item.kind === "async" && item.asyncTaskId && onCancelAsyncTask && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-ghost"
                        data-cancel-async-task={item.asyncTaskId}
                        disabled={item.asyncCancelling}
                        onClick={() => void onCancelAsyncTask(item.asyncTaskId!)}
                      >
                        {item.asyncCancelling ? "停止中…" : "停止"}
                      </button>
                    )}
                    {item.kind === "mission" && item.targetRoleId && onSelectRole && !item.members?.length && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        data-active-work-role={item.targetRoleId}
                        onClick={() => onSelectRole(item.targetRoleId!)}
                      >
                        {item.targetRoleLabel ? `看${item.targetRoleLabel}` : "看专员"}
                      </button>
                    )}
                  </div>
                </div>
                {item.members && item.members.length > 0 && (
                  <div className="active-work-chips">
                    {item.members.map(chip => {
                      const isCurrent = chip.roleId === currentRoleId;
                      return (
                        <button
                          key={chip.key}
                          type="button"
                          className={memberChipClass(chip.tone, isCurrent)}
                          data-dept-mission-role={chip.roleId}
                          title={chip.taskTitle ? `${chip.roleTitle} · ${chip.taskTitle}` : chip.roleTitle}
                          onClick={() => onSelectRole?.(chip.roleId)}
                        >
                          <span className="dept-mission-chip-dot" aria-hidden="true" />
                          <span className="dept-mission-chip-name">{chip.roleTitle}</span>
                          <span className="dept-mission-chip-state">{chip.statusLabel}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function buildDepartmentActiveMemberChips(
  mission: Mission,
  department: DepartmentView,
  snapshot: ConsoleSnapshot,
  tree: MissionTree | undefined,
): readonly ActiveWorkMemberChip[] {
  const roleTitles = new Map<RoleId, string>([
    [department.head.id, department.head.profile.title],
    ...department.specialists.map<[RoleId, string]>(s => [s.id, s.profile.title]),
  ]);

  const rawTasks = (tree?.tasks ?? snapshot.tasks.filter(t => t.missionId === mission.id))
    .filter(t => t.departmentId === department.id);
  const currentTasks = mission.controlState === "active" && rawTasks.some(t => t.state !== "cancelled")
    ? rawTasks.filter(t => t.state !== "cancelled")
    : rawTasks;
  const specialistTasks = currentTasks.filter(t => t.depth === 2);
  const chosenTasks = specialistTasks.length > 0 ? specialistTasks : currentTasks;

  const pills: ActiveWorkMemberChip[] = chosenTasks.map(task => {
    const liveRun = snapshot.running.find(r => r.target.kind === "task" && r.target.taskId === task.id);
    let label = "执行中";
    let tone: ActiveWorkMemberChip["tone"] = "working";
    if (task.state === "cancelled") {
      label = "已取消";
      tone = "muted";
    } else if (liveRun?.state === "waiting_approval") {
      label = "待确认";
      tone = "warn";
    } else if (liveRun?.state === "draining") {
      label = "停下中";
      tone = "warn";
    } else if (liveRun?.state === "queued") {
      label = "排队中";
      tone = "working";
    } else if (liveRun?.state === "running") {
      label = "执行中";
      tone = "working";
    } else {
      switch (task.state) {
        case "running": label = "执行中"; tone = "working"; break;
        case "queued": label = "排队中"; tone = "working"; break;
        case "review": label = "待验收"; tone = "review"; break;
        case "returned": label = "返工中"; tone = "warn"; break;
        case "passed": label = "已完成"; tone = "done"; break;
        case "failed": label = "需处理"; tone = "warn"; break;
      }
    }
    const ownerId = task.effectiveOwnerRoleId;
    return {
      key: task.id,
      roleId: ownerId,
      roleTitle: roleTitles.get(ownerId) ?? "专员",
      taskTitle: task.spec.title,
      statusLabel: label,
      tone,
    };
  });

  if (pills.length === 0 && mission.controlState === "active") {
    for (const sp of department.specialists.slice(0, 5)) {
      const spRun = snapshot.running.find(r => r.roleId === sp.id && r.missionId === mission.id);
      pills.push({
        key: `${mission.id}-${sp.id}`,
        roleId: sp.id,
        roleTitle: sp.profile.title,
        taskTitle: "",
        statusLabel: spRun ? "执行中" : "待分配",
        tone: spRun ? "working" : "muted",
      });
    }
  }
  return pills;
}

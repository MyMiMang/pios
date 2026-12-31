import type { MissionId } from "@pios/contracts";
import {
  classifyContextContinuationEvent,
  isContextContinuationSummary,
} from "./context-continuation-format.ts";

export type ExecutionHealthKind = "owner_required" | "self_healing" | "head_assisted";
export type ExecutionHealthTone = "danger" | "accent" | "neutral";

export interface ExecutionHealthBadge {
  readonly kind: ExecutionHealthKind;
  readonly label: "需老板拍板" | "自动自愈中" | "组长已自助推进";
  readonly tone: ExecutionHealthTone;
  readonly detail: string;
}

export interface SelfHealEventLike {
  readonly kind: string;
  readonly missionId?: MissionId | string | null;
  readonly entityId?: string | null;
  readonly at?: number;
  readonly createdAt?: number;
  readonly payload?: unknown;
}

export interface SelfHealSignal {
  readonly kind: ExecutionHealthKind;
  readonly eventKind: string;
  readonly summary: string;
  readonly at?: number;
}

export interface ExecutionHealthInput {
  readonly missionState: "active" | "completed" | "cancelled" | "paused" | string;
  readonly ownerEscalatedCount?: number | undefined;
  readonly hasUnresolved?: boolean;
  readonly latestSignal?: SelfHealSignal | null;
  readonly recentEvents?: readonly SelfHealEventLike[];
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Readonly<Record<string, unknown>>;
}

function readStringField(payload: Readonly<Record<string, unknown>> | null, key: string): string | null {
  if (!payload) return null;
  const val = payload[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function readNumberField(payload: Readonly<Record<string, unknown>> | null, key: string): number | null {
  if (!payload) return null;
  const val = payload[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function makeSignal(
  kind: ExecutionHealthKind,
  event: SelfHealEventLike,
  summary: string,
): SelfHealSignal {
  const at = event.at ?? event.createdAt;
  return {
    kind,
    eventKind: event.kind,
    summary,
    ...(at !== undefined ? { at } : {}),
  };
}

/**
 * 将后端自愈与组长自助推进审计事件转换为结构化轻量信号与自然中文摘要。
 * 非相关事件返回 null。
 */
export function classifySelfHealEvent(event: SelfHealEventLike): SelfHealSignal | null {
  const continuation = classifyContextContinuationEvent(event);
  if (continuation) {
    return makeSignal(continuation.kind, event, continuation.summary);
  }
  const payload = asRecord(event.payload);
  const by = readStringField(payload, "by");

  switch (event.kind) {
    case "run.self_heal_scheduled": {
      const attempt = readNumberField(payload, "attempt");
      const summary = attempt !== null && attempt > 0
        ? `系统正在自动自愈（第 ${attempt} 次重试）`
        : "系统已安排自动自愈重试";
      return makeSignal("self_healing", event, summary);
    }
    case "mission.ghost_wakeup":
      return makeSignal("self_healing", event, "系统检测到推进停滞，已自动唤醒续跑");
    case "mission.restart_auto_resumed":
      return makeSignal("self_healing", event, "重启后已自动续跑项目任务");
    case "mission.closure_retried":
      if (by === "system") return makeSignal("self_healing", event, "系统已自动续跑项目终审");
      if (by === "head") return makeSignal("head_assisted", event, "组长已自助续跑项目终审");
      return null;
    case "incident.resolved":
      return by === "head" ? makeSignal("head_assisted", event, "组长已关闭软故障工单并恢复推进") : null;
    case "task.retried":
      return by === "head" ? makeSignal("head_assisted", event, "组长已自助重试异常子任务") : null;
    case "task.reopened":
      return makeSignal("head_assisted", event, "组长已撤回交付并安排返工");
    case "department.rescheduled":
      return makeSignal("head_assisted", event, "组长已调整本组推进排程");
    case "scope.auto_approved":
      return makeSignal("head_assisted", event, "系统已原地放行无冲突目录权限");
    case "mission.restored":
      return makeSignal("self_healing", event, "项目已从误取消中恢复，正重新衔接推进");
    case "mission.head_takeover":
      return makeSignal("head_assisted", event, "巡检发现异常，已自动唤醒组长接管推进");
    case "mission.brain_escalation":
      return makeSignal("head_assisted", event, "组长推进受阻，已转交总控大脑统筹纠偏");
    case "mission.queue_enqueued":
      return makeSignal("self_healing", event, "同代码仓排队中，前序项目完成后自动启动");
    case "mission.queue_promoted":
      return makeSignal("self_healing", event, "前序项目已完成，已自动接力启动");
    case "run.drain_forced":
      return makeSignal("self_healing", event, "暂停收尾超时，系统已完成安全收口");
    case "run.self_heal_exhausted": {
      const escalateTo = readStringField(payload, "escalateTo");
      if (escalateTo === "owner") {
        return makeSignal("owner_required", event, "自动自愈次数已达上限，需老板拍板");
      }
      if (escalateTo === "head") {
        return makeSignal("head_assisted", event, "自动重试已达上限，已转交组长处理");
      }
      return makeSignal("head_assisted", event, "自动重试已达上限，已转交上级处理");
    }
    default:
      return null;
  }
}

/**
 * 格式化自愈/组长自助推进事件的极简自然中文摘要；无关事件返回 null。
 */
export function formatSelfHealEventSummary(event: SelfHealEventLike): string | null {
  if (event.kind === "task.restored") return "已恢复被连带取消的子任务，等待重新调度";
  if (event.kind === "task.cancelled" && readStringField(asRecord(event.payload), "reason") === "superseded") {
    return "系统已收敛被新任务取代的过期子任务";
  }
  return classifySelfHealEvent(event)?.summary ?? null;
}

const LIFECYCLE_UPDATE_EVENTS: ReadonlySet<string> = new Set([
  "mission.restored", "task.restored", "task.cancelled",
  "mission.queue_promoted", "mission.head_takeover", "mission.brain_escalation",
]);

/** History lines are informative, not proof that a run is executing. */
export function collectMissionLifecycleUpdates(
  events: readonly SelfHealEventLike[],
  previous: Readonly<Record<string, string>> = {},
): Readonly<Record<string, string>> {
  const next = { ...previous };
  for (const ev of events) {
    const id = resolveEventMissionId(ev);
    if (!id) continue;
    if (isClearingTerminalEvent(ev.kind)) { delete next[id]; continue; }
    const continuation = classifyContextContinuationEvent(ev);
    if (continuation) { next[id] = continuation.summary; continue; }
    if (LIFECYCLE_UPDATE_EVENTS.has(ev.kind)) {
      const summary = formatSelfHealEventSummary(ev);
      if (summary) next[id] = summary;
      continue;
    }
    if ((ev.kind === "task.passed" || ev.kind === "artifact.approved")
      && next[id]
      && isContextContinuationSummary(next[id]!)) {
      delete next[id];
    }
  }
  return next;
}

function isClearingTerminalEvent(kind: string): boolean {
  return kind === "mission.completed" || kind === "mission.cancelled" || kind === "mission.head_completed";
}

function isSelfHealSettledEvent(kind: string): boolean {
  return kind === "run.succeeded"
    || kind === "task.passed"
    || kind === "artifact.approved"
    || kind === "incident.resolved"
    || kind === "task.retried"
    || kind === "task.cancelled";
}

function isSettledSignalKind(kind: ExecutionHealthKind | undefined): boolean {
  return kind === "self_healing" || kind === "owner_required";
}

/**
 * 提取事件归属的项目 ID（兼容顶层 missionId 或 payload.missionId）。
 */
export function resolveEventMissionId(event: SelfHealEventLike): string | null {
  if (typeof event.missionId === "string" && event.missionId.trim().length > 0) {
    return event.missionId.trim();
  }
  return readStringField(asRecord(event.payload), "missionId");
}

/**
 * 按项目增量归并事件流中的最新自愈/组长推进信号；终态事件自动清理旧信号。
 */
export function collectMissionSelfHealSignals(
  events: readonly SelfHealEventLike[],
  prev: Readonly<Record<string, SelfHealSignal>> = {},
): Readonly<Record<string, SelfHealSignal>> {
  const next: Record<string, SelfHealSignal> = { ...prev };
  for (const ev of events) {
    const missionId = resolveEventMissionId(ev);
    if (!missionId) continue;
    if (isClearingTerminalEvent(ev.kind)) {
      delete next[missionId];
      continue;
    }
    const signal = classifySelfHealEvent(ev);
    if (signal) {
      next[missionId] = signal;
      continue;
    }
    if (isSettledSignalKind(next[missionId]?.kind) && isSelfHealSettledEvent(ev.kind)) {
      delete next[missionId];
    }
  }
  return next;
}

/**
 * 从按时间升序排列的事件列表中提取当前有效的最新自愈/组长推进信号。
 */
export function pickLatestSelfHealSignal(
  events: readonly SelfHealEventLike[],
): SelfHealSignal | null {
  let latest: SelfHealSignal | null = null;
  for (const ev of events) {
    if (isClearingTerminalEvent(ev.kind)) {
      latest = null;
      continue;
    }
    const signal = classifySelfHealEvent(ev);
    if (signal) {
      latest = signal;
      continue;
    }
    if (isSettledSignalKind(latest?.kind) && isSelfHealSettledEvent(ev.kind)) {
      latest = null;
    }
  }
  return latest;
}

function isRestoredAfterCancel(
  latest: SelfHealSignal | null,
  recentEvents?: readonly SelfHealEventLike[],
): boolean {
  let restored = latest?.eventKind === "mission.restored";
  for (const ev of recentEvents ?? []) {
    if (ev.kind === "mission.restored") restored = true;
    else if (isClearingTerminalEvent(ev.kind)) restored = false;
  }
  return restored;
}

/**
 * 推导项目/任务级轻量执行健康胶囊：
 * 优先级：需老板拍板 > 自动自愈中 > 组长已自助推进 > null。
 * 终态（completed / cancelled）除存在未核实未知副作用或刚收到 mission.restored 外不再误报。
 */
export function resolveExecutionHealthBadge(
  input: ExecutionHealthInput,
): ExecutionHealthBadge | null {
  const hasAuthoritativeOwnerCount = typeof input.ownerEscalatedCount === "number"
    && Number.isFinite(input.ownerEscalatedCount);
  const ownerCount = hasAuthoritativeOwnerCount ? Math.max(0, input.ownerEscalatedCount!) : 0;
  const latest = input.latestSignal !== undefined
    ? input.latestSignal
    : (input.recentEvents ? pickLatestSelfHealSignal(input.recentEvents) : null);
  const restoredAfterCancel = input.missionState === "cancelled"
    && isRestoredAfterCancel(latest, input.recentEvents);
  const isTerminal = input.missionState === "completed"
    || (input.missionState === "cancelled" && !restoredAfterCancel);
  const isActive = input.missionState === "active" || restoredAfterCancel;

  if (input.hasUnresolved) {
    return {
      kind: "owner_required",
      label: "需老板拍板",
      tone: "danger",
      detail: "存在未核实的外部操作结果，需你确认后再继续",
    };
  }
  if (isTerminal) return null;
  if (ownerCount > 0) {
    return {
      kind: "owner_required",
      label: "需老板拍板",
      tone: "danger",
      detail: ownerCount === 1
        ? "有 1 项需老板拍板的阻塞异常"
        : `有 ${ownerCount} 项需老板拍板的阻塞异常`,
    };
  }
  if (latest?.kind === "owner_required") {
    if (hasAuthoritativeOwnerCount) return null;
    return { kind: "owner_required", label: "需老板拍板", tone: "danger", detail: latest.summary };
  }
  if (!isActive || !latest) return null;
  if (latest.kind === "self_healing") {
    return { kind: "self_healing", label: "自动自愈中", tone: "accent", detail: latest.summary };
  }
  return { kind: "head_assisted", label: "组长已自助推进", tone: "neutral", detail: latest.summary };
}

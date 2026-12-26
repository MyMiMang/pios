import { useCallback, useState } from "react";
import type {
  ProactiveCreateInput, ProactiveDecision, ProactiveDeliveryView, ProactiveItemView,
  ProactivePolicyPatch, ProactivePolicyView, ProactiveRescheduleInput, ProactiveStatus,
  ProactiveTriggerSpec, RoutineSchedule,
} from "@pios/contracts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { Phase3Transport } from "../api/phase3-types.ts";
import type { ActionResult } from "./usePiSettingsActions.ts";

export type ProactiveFilterMode = "active" | "all";

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatProactiveShortTime(ts: number | null): string {
  if (!ts) return "待条件触发";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "待条件触发";
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatMinuteOfDay(mins: number): string {
  const safe = ((Math.trunc(mins) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(safe / 60))}:${pad2(safe % 60)}`;
}

export function parseMinuteOfDay(raw: string): number | null {
  const m = /^(\d{1,2})\s*[:：]\s*(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(min) || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function stepMinuteText(raw: string, deltaMinutes: number, fallback: number): string {
  const base = parseMinuteOfDay(raw) ?? fallback;
  return formatMinuteOfDay(base + deltaMinutes);
}

function formatRecurring(schedule: RoutineSchedule): string {
  if (schedule.kind === "interval") {
    return schedule.everyMinutes % 60 === 0 && schedule.everyMinutes >= 60
      ? `每 ${schedule.everyMinutes / 60} 小时`
      : `每 ${schedule.everyMinutes} 分钟`;
  }
  if (schedule.kind === "daily") return `每天 ${pad2(schedule.hour)}:${pad2(schedule.minute)}`;
  return `每${WEEKDAY_LABELS[schedule.weekday] ?? "周一"} ${pad2(schedule.hour)}:${pad2(schedule.minute)}`;
}

export function formatTriggerBadge(trigger: ProactiveTriggerSpec): string {
  if (trigger.kind === "once") return "一次性时间";
  if (trigger.kind === "recurring") return `重复 · ${formatRecurring(trigger.schedule)}`;
  if (trigger.kind === "event") {
    if (trigger.eventKind === "mission.completed") return "项目结项";
    if (trigger.eventKind === "task.failed") return "任务失败";
    return "项目卡住";
  }
  return `闲置 ${trigger.idleMinutes} 分钟`;
}

export function formatTriggerDetail(item: ProactiveItemView): string {
  const { trigger, nextFireAt, firedAt } = item;
  if (trigger.kind === "once") {
    const base = nextFireAt
      ? `下次提醒：${formatProactiveShortTime(nextFireAt)}`
      : `原定时间：${formatProactiveShortTime(trigger.fireAt)}`;
    return firedAt ? `${base} · 触发于 ${formatProactiveShortTime(firedAt)}` : base;
  }
  if (trigger.kind === "recurring") {
    const base = `${formatRecurring(trigger.schedule)}${nextFireAt ? ` · 下次提醒：${formatProactiveShortTime(nextFireAt)}` : ""}`;
    return firedAt ? `${base} · 上次触发：${formatProactiveShortTime(firedAt)}` : base;
  }
  if (trigger.kind === "event") {
    const cond = trigger.eventKind === "mission.completed"
      ? "项目结项时自动检查"
      : trigger.eventKind === "task.failed"
        ? "任务失败时自动检查"
        : "项目卡住时自动检查";
    return firedAt ? `${cond} · 触发于 ${formatProactiveShortTime(firedAt)}` : cond;
  }
  const cond = `项目超过 ${trigger.idleMinutes} 分钟无进展时自动检查`;
  return firedAt ? `${cond} · 触发于 ${formatProactiveShortTime(firedAt)}` : cond;
}

export function formatStatusTag(status: ProactiveStatus): { readonly label: string; readonly cls: string } {
  if (status === "pending") return { label: "待提醒", cls: "tag-accent" };
  if (status === "snoozed") return { label: "已改期", cls: "tag-warn" };
  if (status === "fired") return { label: "已提醒", cls: "tag-ok" };
  if (status === "silenced") return { label: "已静默", cls: "" };
  return { label: "已取消", cls: "" };
}

export function formatDecisionTag(decision: ProactiveDecision): { readonly label: string; readonly cls: string } {
  if (decision === "speak") return { label: "已发言", cls: "is-speak" };
  if (decision === "merged") return { label: "已合并", cls: "is-speak" };
  if (decision === "reschedule") return { label: "已改期", cls: "is-warn" };
  if (decision === "deferred") return { label: "已推迟", cls: "is-warn" };
  return { label: "已静默", cls: "is-muted" };
}

export function formatPolicySummary(policy: ProactivePolicyView | null): string {
  if (!policy) return "静默时段与打扰上限";
  const quiet = policy.quietHoursEnabled
    ? `静默 ${formatMinuteOfDay(policy.quietStartMinute)}–${formatMinuteOfDay(policy.quietEndMinute)}`
    : "未开静默";
  return `${quiet} · ${policy.maxPerHour}次/时 · ${policy.maxPerDay}次/日 · 冷却${policy.cooldownMinutes}分`;
}

interface UseProactiveActionsParams {
  readonly p3: Phase3Transport | null;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
}

function friendlyProactiveError(err: unknown, fallback: string): string {
  if (isConsoleApiError(err)) {
    if (err.code === "conflict") return "提醒状态刚有更新，已为你刷新，请再试一次。";
    if (err.code === "bad_request") return fallback;
    return err.userMessage;
  }
  return fallback;
}

export function useProactiveActions({ p3, showToast, handleApiError }: UseProactiveActionsParams) {
  const [proactiveItems, setProactiveItems] = useState<readonly ProactiveItemView[]>([]);
  const [proactiveFilter, setProactiveFilter] = useState<ProactiveFilterMode>("active");
  const [proactivePolicy, setProactivePolicy] = useState<ProactivePolicyView | null>(null);
  const [proactiveDeliveries, setProactiveDeliveries] = useState<readonly ProactiveDeliveryView[]>([]);
  const [proactiveBusyKey, setProactiveBusyKey] = useState<string | null>(null);

  const refreshProactiveItems = useCallback(
    async (mode: ProactiveFilterMode = proactiveFilter): Promise<readonly ProactiveItemView[]> => {
      if (!p3) return [];
      setProactiveBusyKey("list");
      try {
        const list = await p3.listProactiveItems(mode === "all" ? { includeFinished: true } : {});
        setProactiveItems(list);
        return list;
      } catch {
        return [];
      } finally {
        setProactiveBusyKey(null);
      }
    },
    [p3, proactiveFilter],
  );

  const refreshProactivePolicy = useCallback(async (): Promise<ProactivePolicyView | null> => {
    if (!p3) return null;
    try {
      const policy = await p3.getProactivePolicy();
      setProactivePolicy(policy);
      return policy;
    } catch {
      return null;
    }
  }, [p3]);

  const refreshProactiveDeliveries = useCallback(
    async (limit = 30): Promise<readonly ProactiveDeliveryView[]> => {
      if (!p3) return [];
      try {
        const list = await p3.listProactiveDeliveries({ limit });
        setProactiveDeliveries(list);
        return list;
      } catch {
        return [];
      }
    },
    [p3],
  );

  const refreshProactive = useCallback(
    async (mode: ProactiveFilterMode = proactiveFilter): Promise<void> => {
      await Promise.all([
        refreshProactiveItems(mode),
        refreshProactivePolicy(),
        refreshProactiveDeliveries(30),
      ]);
    },
    [proactiveFilter, refreshProactiveItems, refreshProactivePolicy, refreshProactiveDeliveries],
  );

  const changeProactiveFilter = useCallback(
    async (mode: ProactiveFilterMode): Promise<void> => {
      setProactiveFilter(mode);
      await refreshProactiveItems(mode);
    },
    [refreshProactiveItems],
  );

  const createProactiveItem = useCallback(
    async (input: ProactiveCreateInput): Promise<ActionResult<ProactiveItemView>> => {
      if (!p3) return { ok: false, message: "当前环境暂不支持主动提醒。" };
      setProactiveBusyKey("create");
      try {
        const created = await p3.createProactiveItem(input);
        const list = await p3.listProactiveItems(proactiveFilter === "all" ? { includeFinished: true } : {});
        setProactiveItems(list);
        showToast(`已设好主动提醒「${created.title}」`);
        return { ok: true, value: created };
      } catch (err) {
        await handleApiError(err);
        return { ok: false, message: friendlyProactiveError(err, "请检查提醒内容和时间格式，例如「明天下午3点」或「30分钟后」。") };
      } finally {
        setProactiveBusyKey(null);
      }
    },
    [p3, proactiveFilter, showToast, handleApiError],
  );

  const rescheduleProactiveItem = useCallback(
    async (input: ProactiveRescheduleInput): Promise<ActionResult<ProactiveItemView>> => {
      if (!p3) return { ok: false, message: "当前环境暂不支持改期。" };
      setProactiveBusyKey(`reschedule:${input.id}`);
      try {
        const updated = await p3.rescheduleProactiveItem(input);
        const [list, deliveries] = await Promise.all([
          p3.listProactiveItems(proactiveFilter === "all" ? { includeFinished: true } : {}),
          p3.listProactiveDeliveries({ limit: 30 }),
        ]);
        setProactiveItems(list);
        setProactiveDeliveries(deliveries);
        showToast(`已将「${updated.title}」改期`);
        return { ok: true, value: updated };
      } catch (err) {
        if (isConsoleApiError(err) && err.code === "conflict") {
          void refreshProactiveItems(proactiveFilter);
        }
        await handleApiError(err);
        return { ok: false, message: friendlyProactiveError(err, "改期时间没看懂或已过期，请试试「1小时后」或「明天 09:00」。") };
      } finally {
        setProactiveBusyKey(null);
      }
    },
    [p3, proactiveFilter, showToast, handleApiError, refreshProactiveItems],
  );

  const cancelProactiveItem = useCallback(
    async (id: string, expectedRev?: number, title?: string): Promise<boolean> => {
      if (!p3) return false;
      setProactiveBusyKey(`cancel:${id}`);
      try {
        await p3.cancelProactiveItem(id, expectedRev, "在提醒面板手动取消");
        const list = await p3.listProactiveItems(proactiveFilter === "all" ? { includeFinished: true } : {});
        setProactiveItems(list);
        showToast(title ? `已取消提醒「${title}」` : "已取消该提醒");
        return true;
      } catch (err) {
        if (isConsoleApiError(err) && err.code === "conflict") {
          void refreshProactiveItems(proactiveFilter);
        }
        await handleApiError(err);
        return false;
      } finally {
        setProactiveBusyKey(null);
      }
    },
    [p3, proactiveFilter, showToast, handleApiError, refreshProactiveItems],
  );

  const saveProactivePolicy = useCallback(
    async (patch: ProactivePolicyPatch): Promise<ActionResult<ProactivePolicyView>> => {
      if (!p3) return { ok: false, message: "当前环境暂不支持保存防打扰设置。" };
      setProactiveBusyKey("policy");
      try {
        const current = proactivePolicy ?? await p3.getProactivePolicy();
        const saved = await p3.setProactivePolicy(current.rev, patch);
        setProactivePolicy(saved);
        showToast("防打扰与静默设置已保存");
        return { ok: true, value: saved };
      } catch (err) {
        if (isConsoleApiError(err) && err.code === "conflict") {
          void refreshProactivePolicy();
        }
        await handleApiError(err);
        return { ok: false, message: friendlyProactiveError(err, "请检查频控上限和冷却时间是否在合理范围内。") };
      } finally {
        setProactiveBusyKey(null);
      }
    },
    [p3, proactivePolicy, showToast, handleApiError, refreshProactivePolicy],
  );

  return {
    proactiveItems,
    proactiveFilter,
    proactivePolicy,
    proactiveDeliveries,
    proactiveBusyKey,
    refreshProactive,
    refreshProactiveItems,
    refreshProactivePolicy,
    refreshProactiveDeliveries,
    changeProactiveFilter,
    createProactiveItem,
    rescheduleProactiveItem,
    cancelProactiveItem,
    saveProactivePolicy,
  };
}

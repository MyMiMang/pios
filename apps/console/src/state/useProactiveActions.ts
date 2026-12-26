import { useCallback, useState } from "react";
import type {
  ProactiveCreateInput, ProactiveDeliveryView, ProactiveItemView, ProactivePolicyPatch,
  ProactivePolicyView, ProactiveRescheduleInput,
} from "@pios/contracts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { Phase3Transport } from "../api/phase3-types.ts";
import type { ActionResult } from "./usePiSettingsActions.ts";

export type ProactiveFilterMode = "active" | "all";

interface UseProactiveActionsParams {
  readonly p3: Phase3Transport | null;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
}

function friendlyProactiveError(err: unknown, fallback: string): string {
  if (isConsoleApiError(err)) {
    if (err.code === "conflict") return "提醒状态刚有更新，请刷新后再试。";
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
        await handleApiError(err);
        return { ok: false, message: friendlyProactiveError(err, "改期时间没看懂或已过期，请试试「1小时后」或「明天 09:00」。") };
      } finally {
        setProactiveBusyKey(null);
      }
    },
    [p3, proactiveFilter, showToast, handleApiError],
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
        await handleApiError(err);
        return false;
      } finally {
        setProactiveBusyKey(null);
      }
    },
    [p3, proactiveFilter, showToast, handleApiError],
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
        await handleApiError(err);
        return { ok: false, message: friendlyProactiveError(err, "请检查频控上限和冷却时间是否在合理范围内。") };
      } finally {
        setProactiveBusyKey(null);
      }
    },
    [p3, proactivePolicy, showToast, handleApiError],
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

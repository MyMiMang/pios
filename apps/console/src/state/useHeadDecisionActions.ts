import { useCallback, useRef, useState } from "react";
import type { RespondHeadDecisionInput } from "../api/host-head-decisions.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";

interface UseHeadDecisionActionsParams {
  readonly transport: ConsoleTransport | null;
  readonly setData: (next: ConsoleProjection) => void;
  readonly syncSelectionDefaults: (proj: ConsoleProjection) => void;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
}

export function useHeadDecisionActions({
  transport,
  setData,
  syncSelectionDefaults,
  showToast,
  handleApiError,
}: UseHeadDecisionActionsParams) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const inFlightRef = useRef<string | null>(null);

  const respond = useCallback(async (input: RespondHeadDecisionInput): Promise<boolean> => {
    const api = transport?.headDecisions;
    if (!api) return false;
    if (inFlightRef.current === input.id) return false;
    inFlightRef.current = input.id;
    setBusyId(input.id);
    try {
      const res = await api.respond(input);
      if (input.action === "defer") {
        showToast("已保留在待你处理，暂不执行也不取消");
        return true;
      }
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      showToast(
        res.missionCancelled || input.action === "cancel_mission"
          ? "已取消本次任务，团队不会继续执行"
          : "已把你的拍板结果转给组长，团队正在继续推进",
      );
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      if (inFlightRef.current === input.id) inFlightRef.current = null;
      setBusyId(prev => (prev === input.id ? null : prev));
    }
  }, [transport, setData, syncSelectionDefaults, showToast, handleApiError]);

  return { busyId, respond };
}

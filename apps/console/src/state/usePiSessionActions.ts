import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type {
  ApprovalTrustSnapshot, ArtifactDiff, ArtifactId, ChatApprovalCard, RunControlResult, RunId,
  SegmentId, SegmentSummary,
} from "@pios/contracts";
import type { ApprovalGrantClearFilter } from "../api/pi-extras-types.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";
import { formatRunControlActionToast, type RunControlMode, type RunTextControlExtra } from "./run-control-toast.ts";

const EMPTY_APPROVAL_TRUST: ApprovalTrustSnapshot = { grants: [], missionTrustable: {} };

interface UsePiSessionActionsParams {
  readonly transport: ConsoleTransport | null;
  readonly initialized: boolean;
  readonly pendingApprovalsCount?: number | undefined;
  readonly setData: Dispatch<SetStateAction<ConsoleProjection | null>>;
  readonly syncSelectionDefaults: (proj: ConsoleProjection) => void;
  readonly onSegmentChanged?: () => void;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
}

export function usePiSessionActions({
  transport,
  initialized,
  pendingApprovalsCount = 0,
  setData,
  syncSelectionDefaults,
  onSegmentChanged,
  showToast,
  handleApiError,
}: UsePiSessionActionsParams) {
  const [segments, setSegments] = useState<readonly SegmentSummary[]>([]);
  const [segmentsLoading, setSegmentsLoading] = useState(false);
  const [segmentBusy, setSegmentBusy] = useState(false);

  const [chatApprovals, setChatApprovals] = useState<readonly ChatApprovalCard[]>([]);
  const [approvalTrust, setApprovalTrust] = useState<ApprovalTrustSnapshot>(EMPTY_APPROVAL_TRUST);
  const [trustGrantBusy, setTrustGrantBusy] = useState(false);
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);
  const [runControlBusy, setRunControlBusy] = useState(false);

  const pi = transport?.pi ?? null;

  const refreshSegments = useCallback(async (): Promise<readonly SegmentSummary[]> => {
    if (!pi) return [];
    setSegmentsLoading(true);
    try {
      const list = await pi.listSegments();
      setSegments(list);
      return list;
    } catch {
      return [];
    } finally {
      setSegmentsLoading(false);
    }
  }, [pi]);

  const refreshChatApprovals = useCallback(async (): Promise<void> => {
    if (!pi) {
      setChatApprovals([]);
      return;
    }
    try {
      const list = await pi.listChatApprovals();
      setChatApprovals(list);
    } catch {
      // Keep prior approvals on transient poll error.
    }
  }, [pi]);

  const refreshApprovalGrants = useCallback(async (): Promise<void> => {
    if (!pi?.listApprovalGrants) {
      setApprovalTrust(EMPTY_APPROVAL_TRUST);
      return;
    }
    try {
      const next = await pi.listApprovalGrants();
      setApprovalTrust(next);
    } catch {
      // Keep prior trust grants on transient error.
    }
  }, [pi]);

  const clearApprovalGrants = useCallback(async (filter?: ApprovalGrantClearFilter): Promise<boolean> => {
    if (!pi?.clearApprovalGrants) return false;
    setTrustGrantBusy(true);
    try {
      const next = await pi.clearApprovalGrants(filter);
      setApprovalTrust(next);
      const isAll = !filter || (!filter.category && !filter.missionId && (filter.scope ?? "all") === "all");
      showToast(isAll ? "已收回全部临时信任授权，后续操作将恢复逐次确认" : "已收回该类临时信任授权");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setTrustGrantBusy(false);
    }
  }, [pi, showToast, handleApiError]);

  useEffect(() => {
    if (!pi || !initialized) {
      setSegments([]);
      setChatApprovals([]);
      setApprovalTrust(EMPTY_APPROVAL_TRUST);
      return;
    }
    void refreshSegments();
    void refreshChatApprovals();
    void refreshApprovalGrants();
  }, [pi, initialized, refreshSegments, refreshChatApprovals, refreshApprovalGrants]);

  useEffect(() => {
    if (!pi || !initialized) return;
    if (chatApprovals.length > 0 || pendingApprovalsCount > 0) {
      void refreshApprovalGrants();
    }
  }, [pi, initialized, chatApprovals, pendingApprovalsCount, refreshApprovalGrants]);

  const selectSegment = useCallback(async (segmentId: SegmentId): Promise<boolean> => {
    if (!pi) return false;
    setSegmentBusy(true);
    try {
      const res = await pi.selectSegment(segmentId);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      onSegmentChanged?.();
      await refreshSegments();
      showToast(`已切换到话题「${res.segment.title || "历史话题"}」`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setSegmentBusy(false);
    }
  }, [pi, setData, syncSelectionDefaults, onSegmentChanged, refreshSegments, showToast, handleApiError]);

  const createSegment = useCallback(async (title?: string): Promise<boolean> => {
    if (!pi) return false;
    setSegmentBusy(true);
    try {
      const res = await pi.createSegment(title);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      onSegmentChanged?.();
      await refreshSegments();
      showToast("已开启全新话题，历史对话均完整保留");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setSegmentBusy(false);
    }
  }, [pi, setData, syncSelectionDefaults, onSegmentChanged, refreshSegments, showToast, handleApiError]);

  const renameSegment = useCallback(async (segmentId: SegmentId, title: string): Promise<boolean> => {
    const clean = title.trim();
    if (!pi || !clean) return false;
    setSegmentBusy(true);
    try {
      const updated = await pi.renameSegment(segmentId, clean);
      setSegments(prev => prev.map(s => (s.id === segmentId ? updated : s)));
      showToast(`已重命名话题为「${updated.title}」`);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setSegmentBusy(false);
    }
  }, [pi, showToast, handleApiError]);

  const removeSegment = useCallback(async (segmentId: SegmentId): Promise<boolean> => {
    if (!pi) return false;
    setSegmentBusy(true);
    try {
      const res = await pi.removeSegment(segmentId);
      setData(res.projection);
      syncSelectionDefaults(res.projection);
      onSegmentChanged?.();
      await refreshSegments();
      showToast("已删除该话题");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setSegmentBusy(false);
    }
  }, [pi, setData, syncSelectionDefaults, onSegmentChanged, refreshSegments, showToast, handleApiError]);

  const respondChatApproval = useCallback(async (
    id: string,
    decision: "approved" | "denied",
    note?: string,
    scope?: "once" | "session",
  ): Promise<boolean> => {
    if (!pi) return false;
    setApprovalBusyId(id);
    try {
      const updated = await pi.respondChatApproval(id, decision, note, scope);
      setChatApprovals(prev => prev.map(item => (item.id === id ? updated : item)));
      showToast(
        decision !== "approved"
          ? "已拒绝这次操作"
          : (scope === "session"
            ? "已放行，本次会话内同类安全操作将自动放行（随时可收回）"
            : "已允许这次操作，派司正在继续执行"),
      );
      void refreshChatApprovals();
      void refreshApprovalGrants();
      return true;
    } catch (err) {
      await handleApiError(err);
      void refreshChatApprovals();
      void refreshApprovalGrants();
      return false;
    } finally {
      setApprovalBusyId(null);
    }
  }, [pi, showToast, handleApiError, refreshChatApprovals, refreshApprovalGrants]);

  const abortActiveRun = useCallback(async (runId?: RunId): Promise<boolean> => {
    if (!pi) return false;
    setRunControlBusy(true);
    try {
      const res = await pi.abortRun(runId);
      showToast(formatRunControlActionToast(res.action));
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setRunControlBusy(false);
    }
  }, [pi, showToast, handleApiError]);

  const runTextControl = useCallback(async (
    mode: RunControlMode,
    runId: RunId,
    text: string,
    extra?: RunTextControlExtra,
  ): Promise<RunControlResult | null> => {
    const clean = text.trim();
    const hasAttach = Boolean(extra?.attachments?.length || extra?.importedFiles?.length);
    if (!pi || (!clean && !hasAttach)) return null;
    setRunControlBusy(true);
    try {
      const res = mode === "steer" ? await pi.steerRun(runId, clean, extra) : await pi.followUpRun(runId, clean, extra);
      showToast(formatRunControlActionToast(res.action, mode));
      return res;
    } catch (err) {
      await handleApiError(err);
      return null;
    } finally {
      setRunControlBusy(false);
    }
  }, [pi, showToast, handleApiError]);

  const steerActiveRun = useCallback(
    (runId: RunId, text: string, extra?: RunTextControlExtra) => runTextControl("steer", runId, text, extra),
    [runTextControl],
  );

  const followUpActiveRun = useCallback(
    (runId: RunId, text: string, extra?: RunTextControlExtra) => runTextControl("followUp", runId, text, extra),
    [runTextControl],
  );

  const diffArtifact = useCallback(async (id: ArtifactId): Promise<ArtifactDiff | null> => {
    if (!pi) return null;
    try {
      return await pi.diffArtifact(id);
    } catch (err) {
      await handleApiError(err);
      return null;
    }
  }, [pi, handleApiError]);

  return {
    segments,
    segmentsLoading,
    segmentBusy,
    refreshSegments,
    selectSegment,
    createSegment,
    renameSegment,
    removeSegment,
    chatApprovals,
    approvalTrust,
    trustGrantBusy,
    approvalBusyId,
    refreshChatApprovals,
    refreshApprovalGrants,
    clearApprovalGrants,
    respondChatApproval,
    runControlBusy,
    abortActiveRun,
    steerActiveRun,
    followUpActiveRun,
    diffArtifact,
  };
}

export type PiSessionActions = ReturnType<typeof usePiSessionActions>;

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ChatRouteSettings, ChatRouteSlot, ChatRoutesView, ChatTarget, Diagnosis, IncidentId, MessageId, ModelPick,
  RoleId, SegmentId, TaskId, ToolTraceFrame, ToolTraceRecord, WorkFrame, WorkProgress,
} from "@pios/contracts";
import type { ChatHistoryEntry } from "../api/coordination-client.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleTransport, ToolTraceEntry } from "../api/types.ts";
import { useWorktreeActions } from "./useWorktreeActions.ts";

interface UseCoordinationStateParams {
  readonly transport: ConsoleTransport | null;
  readonly initialized: boolean;
  readonly segmentId: SegmentId | null;
  readonly missionSignature: string;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
  readonly onRefreshProjection?: (() => Promise<void>) | undefined;
}

export function workProgressKey(item: WorkProgress): string {
  return item.kind === "async"
    ? `async:${item.task.id}`
    : `dept:${item.task.missionId}:${item.task.taskId}`;
}

export function mergeQueriedWorkProgress(
  prev: readonly WorkProgress[],
  queried: readonly WorkProgress[],
  startedEpoch: number,
  liveTouchByKey: ReadonlyMap<string, number>,
): readonly WorkProgress[] {
  const prevByKey = new Map<string, WorkProgress>();
  for (const item of prev) prevByKey.set(workProgressKey(item), item);

  const merged: WorkProgress[] = [];
  const seen = new Set<string>();
  for (const item of queried) {
    const key = workProgressKey(item);
    seen.add(key);
    const liveEpoch = liveTouchByKey.get(key);
    if (liveEpoch !== undefined && liveEpoch > startedEpoch) {
      const fresher = prevByKey.get(key);
      if (fresher) {
        merged.push(fresher);
        continue;
      }
    }
    merged.push(item);
  }
  for (const item of prev) {
    const key = workProgressKey(item);
    if (seen.has(key)) continue;
    const liveEpoch = liveTouchByKey.get(key);
    if (liveEpoch !== undefined && liveEpoch > startedEpoch) {
      merged.push(item);
    }
  }
  return merged;
}

function toTraceEntry(
  src: ToolTraceFrame | ToolTraceRecord,
  existing?: ToolTraceEntry,
): ToolTraceEntry {
  const startedAt = "startedAt" in src && typeof src.startedAt === "number"
    ? src.startedAt
    : (existing?.startedAt ?? Date.now());
  return {
    callId: src.callId,
    runId: src.runId,
    attempt: src.attempt,
    roleId: src.roleId,
    ...(src.roleTitle ? { roleTitle: src.roleTitle } : existing?.roleTitle ? { roleTitle: existing.roleTitle } : {}),
    ...(src.segmentId !== undefined ? { segmentId: src.segmentId } : existing?.segmentId !== undefined ? { segmentId: existing.segmentId } : {}),
    ...(src.chatLane ? { chatLane: src.chatLane } : existing?.chatLane ? { chatLane: existing.chatLane } : {}),
    messageId: src.messageId ?? existing?.messageId ?? null,
    missionId: src.missionId ?? existing?.missionId ?? null,
    tool: src.tool,
    argsSummary: src.argsSummary || existing?.argsSummary || "",
    status: src.status,
    ...(src.outputPreview !== undefined ? { outputPreview: src.outputPreview } : existing?.outputPreview !== undefined ? { outputPreview: existing.outputPreview } : {}),
    ...(src.durationMs !== undefined ? { durationMs: src.durationMs } : existing?.durationMs !== undefined ? { durationMs: existing.durationMs } : {}),
    startedAt,
  };
}

const TRACE_PER_ROLE_FLOOR = 100;
const TRACE_TOTAL_LIMIT = 600;

function compareTraceAsc(a: ToolTraceEntry, b: ToolTraceEntry): number {
  if (a.startedAt !== b.startedAt) return a.startedAt - b.startedAt;
  return a.callId.localeCompare(b.callId);
}

export function mergeTraceList(
  prev: readonly ToolTraceEntry[],
  incoming: readonly (ToolTraceFrame | ToolTraceRecord)[],
): readonly ToolTraceEntry[] {
  if (incoming.length === 0) return prev;
  const byId = new Map<string, ToolTraceEntry>();
  for (const item of prev) byId.set(item.callId, item);
  let changed = false;
  for (const frame of incoming) {
    const cur = byId.get(frame.callId);
    const next = toTraceEntry(frame, cur);
    if (
      !cur
      || cur.status !== next.status
      || cur.durationMs !== next.durationMs
      || cur.outputPreview !== next.outputPreview
      || cur.argsSummary !== next.argsSummary
      || cur.messageId !== next.messageId
      || cur.missionId !== next.missionId
      || cur.chatLane !== next.chatLane
    ) {
      changed = true;
    }
    byId.set(frame.callId, next);
  }
  if (!changed) return prev;

  const all = [...byId.values()].sort(compareTraceAsc);
  if (all.length <= TRACE_TOTAL_LIMIT) return all;

  const byRole = new Map<RoleId, ToolTraceEntry[]>();
  for (const entry of all) {
    const list = byRole.get(entry.roleId);
    if (list) list.push(entry);
    else byRole.set(entry.roleId, [entry]);
  }

  const perRoleFloor = Math.min(
    TRACE_PER_ROLE_FLOOR,
    Math.max(1, Math.floor(TRACE_TOTAL_LIMIT / Math.max(1, byRole.size))),
  );
  const kept = new Map<string, ToolTraceEntry>();
  const overflow: ToolTraceEntry[] = [];

  for (const list of byRole.values()) {
    const splitIdx = Math.max(0, list.length - perRoleFloor);
    for (let i = 0; i < splitIdx; i += 1) overflow.push(list[i]!);
    for (let i = splitIdx; i < list.length; i += 1) {
      const item = list[i]!;
      kept.set(item.callId, item);
    }
  }

  const remaining = TRACE_TOTAL_LIMIT - kept.size;
  if (remaining > 0 && overflow.length > 0) {
    overflow.sort((a, b) => compareTraceAsc(b, a));
    for (const item of overflow.slice(0, remaining)) {
      kept.set(item.callId, item);
    }
  }

  return [...kept.values()].sort(compareTraceAsc);
}

export type ChatRoutePatch = Partial<Pick<ChatRouteSettings, ChatRouteSlot>>;

export function mergeChatRoutePatch(
  current: Pick<ChatRouteSettings, ChatRouteSlot>,
  patch: ChatRoutePatch,
): Pick<ChatRouteSettings, ChatRouteSlot> {
  const hasVoiceFast = "voiceFast" in patch || current.voiceFast !== undefined;
  const hasVoiceSlow = "voiceSlow" in patch || current.voiceSlow !== undefined;
  return {
    front: "front" in patch ? (patch.front ?? null) : current.front,
    brain: "brain" in patch ? (patch.brain ?? null) : current.brain,
    ...(hasVoiceFast ? { voiceFast: "voiceFast" in patch ? (patch.voiceFast ?? null) : (current.voiceFast ?? null) } : {}),
    ...(hasVoiceSlow ? { voiceSlow: "voiceSlow" in patch ? (patch.voiceSlow ?? null) : (current.voiceSlow ?? null) } : {}),
  };
}

export function useCoordinationState({
  transport,
  initialized,
  segmentId,
  missionSignature,
  showToast,
  handleApiError,
  onRefreshProjection,
}: UseCoordinationStateParams) {
  const coord = transport?.coordination ?? null;
  const [toolTraces, setToolTraces] = useState<readonly ToolTraceEntry[]>([]);
  const [workProgress, setWorkProgress] = useState<readonly WorkProgress[]>([]);
  const [dismissedWorkKeys, setDismissedWorkKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [chatRoutes, setChatRoutes] = useState<ChatRoutesView | null>(null);
  const [routesBusy, setRoutesBusy] = useState(false);
  const [diagnoses, setDiagnoses] = useState<readonly Diagnosis[]>([]);
  const [diagnosisBusyId, setDiagnosisBusyId] = useState<string | null>(null);
  const [escalationBusyId, setEscalationBusyId] = useState<string | null>(null);
  const worktreeActions = useWorktreeActions({
    coord,
    initialized,
    showToast,
    handleApiError,
    onRefreshProjection,
  });
  const activeSegmentRef = useRef<SegmentId | null>(segmentId);
  const workReqIdRef = useRef(0);
  const workEpochRef = useRef(0);
  const liveTouchByKeyRef = useRef<Map<string, number>>(new Map());

  activeSegmentRef.current = segmentId;

  const handleToolTrace = useCallback((frame: ToolTraceFrame) => {
    setToolTraces(prev => mergeTraceList(prev, [frame]));
  }, []);

  const handleWorkProgress = useCallback((frame: WorkFrame) => {
    if (activeSegmentRef.current && frame.segmentId && frame.segmentId !== activeSegmentRef.current) {
      return;
    }
    const incoming = frame.work;
    const key = workProgressKey(incoming);
    workEpochRef.current += 1;
    liveTouchByKeyRef.current.set(key, workEpochRef.current);
    setWorkProgress(prev => {
      const idx = prev.findIndex(item => workProgressKey(item) === key);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = incoming;
        return copy;
      }
      return [...prev, incoming];
    });
    // If an active async task re-triggers, un-dismiss it cleanly.
    if (incoming.kind === "async" && (
      incoming.task.phase === "queued"
      || incoming.task.phase === "reading"
      || incoming.task.phase === "summarizing"
    )) {
      setDismissedWorkKeys(prev => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }, []);

  const refreshToolTraces = useCallback(async (roleId?: RoleId): Promise<void> => {
    if (!coord || !initialized) return;
    try {
      const list = await coord.listToolTraces(roleId ? { roleId, limit: 100 } : { limit: 160 });
      setToolTraces(prev => mergeTraceList(prev, list));
    } catch {
      // Keep existing live traces if transient query fails.
    }
  }, [coord, initialized]);

  const refreshWorkProgress = useCallback(async (): Promise<void> => {
    if (!coord || !initialized || !segmentId) {
      workReqIdRef.current += 1;
      setWorkProgress([]);
      return;
    }
    const reqSegment = segmentId;
    const reqId = ++workReqIdRef.current;
    const startedEpoch = workEpochRef.current;
    try {
      const list = await coord.listWorkProgress(reqSegment);
      if (activeSegmentRef.current !== reqSegment || workReqIdRef.current !== reqId) {
        return;
      }
      setWorkProgress(prev => mergeQueriedWorkProgress(prev, list, startedEpoch, liveTouchByKeyRef.current));
    } catch {
      // Keep prior work progress on transient error.
    }
  }, [coord, initialized, segmentId]);

  const refreshChatRoutes = useCallback(async (): Promise<ChatRoutesView | null> => {
    if (!coord || !initialized) return null;
    try {
      const view = await coord.getChatRoutes();
      setChatRoutes(view);
      return view;
    } catch {
      return null;
    }
  }, [coord, initialized]);

  const saveChatRoutes = useCallback(async (
    patch: ChatRoutePatch,
  ): Promise<boolean> => {
    if (!coord || !initialized) return false;
    setRoutesBusy(true);
    try {
      const current = chatRoutes ?? await coord.getChatRoutes();
      const merged = mergeChatRoutePatch(current, patch);
      const updated = await coord.setChatRoutes(current.rev, merged);
      setChatRoutes(updated);
      const voiceOnly = !("front" in patch) && !("brain" in patch) && ("voiceFast" in patch || "voiceSlow" in patch);
      showToast(voiceOnly ? "电脑操控模型分流已保存" : "对话与分流模型已保存");
      return true;
    } catch (err) {
      if (isConsoleApiError(err) && (err.code === "conflict" || err.code === "stale_version")) {
        void refreshChatRoutes();
      }
      await handleApiError(err);
      return false;
    } finally {
      setRoutesBusy(false);
    }
  }, [coord, initialized, chatRoutes, refreshChatRoutes, showToast, handleApiError]);

  const refreshDiagnoses = useCallback(async (): Promise<readonly Diagnosis[]> => {
    if (!coord || !initialized) return [];
    try {
      const list = await coord.listDiagnoses(60);
      setDiagnoses(list);
      return list;
    } catch {
      return [];
    }
  }, [coord, initialized]);

  const reviewDiagnosis = useCallback(async (
    id: string,
    status: "reviewed" | "dismissed",
  ): Promise<boolean> => {
    if (!coord || !initialized) return false;
    setDiagnosisBusyId(id);
    try {
      const updated = await coord.reviewDiagnosis(id, status);
      setDiagnoses(prev => prev.map(d => (d.id === id ? updated : d)));
      showToast(status === "reviewed" ? "已标记为已审阅" : "已忽略这条改进建议");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setDiagnosisBusyId(null);
    }
  }, [coord, initialized, showToast, handleApiError]);

  const cancelAsyncTask = useCallback(async (id: string): Promise<void> => {
    if (!coord) return;
    try {
      const updated = await coord.cancelAsyncTask(id);
      workEpochRef.current += 1;
      liveTouchByKeyRef.current.set(`async:${id}`, workEpochRef.current);
      setWorkProgress(prev => prev.map(item =>
        item.kind === "async" && item.task.id === id
          ? { kind: "async", task: updated }
          : item,
      ));
      showToast("已发出停止指令");
    } catch (err) {
      await handleApiError(err);
    }
  }, [coord, showToast, handleApiError]);

  const dismissWorkItem = useCallback((key: string) => {
    setDismissedWorkKeys(prev => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, []);

  const loadAgentHistory = useCallback(async (
    target: ChatTarget,
    activeSegmentId?: SegmentId | null,
  ): Promise<readonly ChatHistoryEntry[]> => {
    if (!coord || !initialized) return [];
    try {
      if (target.kind === "role") {
        // Cross-topic full history for department roles: omit segmentId.
        return await coord.getChatHistory(target, { limit: 100 });
      }
      if (!activeSegmentId) return [];
      return await coord.getChatHistory(target, { segmentId: activeSegmentId, limit: 100 });
    } catch {
      return [];
    }
  }, [coord, initialized]);

  const loadMessageTraces = useCallback(async (messageId: MessageId): Promise<void> => {
    if (!coord || !initialized) return;
    try {
      const list = await coord.listToolTraces({ messageId, limit: 50 });
      setToolTraces(prev => mergeTraceList(prev, list));
    } catch {
      // Ignore transient query failure.
    }
  }, [coord, initialized]);

  const ownerRetryTask = useCallback(async (
    taskId: TaskId,
    opts?: { readonly incidentId?: IncidentId; readonly selection?: ModelPick; readonly note?: string },
  ): Promise<boolean> => {
    if (!coord || !initialized) return false;
    setEscalationBusyId(taskId);
    try {
      await coord.ownerRetryTask(taskId, opts);
      await onRefreshProjection?.();
      showToast(opts?.selection ? "已换用新模型并重新启动任务" : "已用当前模型重新启动任务");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setEscalationBusyId(null);
    }
  }, [coord, initialized, onRefreshProjection, showToast, handleApiError]);

  const ownerResolveIncident = useCallback(async (
    incidentId: IncidentId,
    note?: string,
  ): Promise<boolean> => {
    if (!coord || !initialized) return false;
    setEscalationBusyId(incidentId);
    try {
      await coord.ownerResolveIncident(incidentId, note);
      await onRefreshProjection?.();
      showToast("已确认并关闭这条异常升级提醒");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setEscalationBusyId(null);
    }
  }, [coord, initialized, onRefreshProjection, showToast, handleApiError]);

  useEffect(() => {
    if (!coord || !initialized) {
      setToolTraces([]);
      setWorkProgress([]);
      setChatRoutes(null);
      setDiagnoses([]);
      return;
    }
    void refreshToolTraces();
    void refreshChatRoutes();
    void refreshDiagnoses();
  }, [coord, initialized, refreshToolTraces, refreshChatRoutes, refreshDiagnoses]);

  useEffect(() => {
    activeSegmentRef.current = segmentId;
    workReqIdRef.current += 1;
    workEpochRef.current += 1;
    liveTouchByKeyRef.current.clear();
    setWorkProgress([]);
    setDismissedWorkKeys(new Set());
  }, [segmentId]);

  useEffect(() => {
    void refreshWorkProgress();
  }, [refreshWorkProgress, segmentId, missionSignature]);

  const pendingDesignCount = useMemo(
    () => diagnoses.filter(d => d.category === "design" && d.proposal?.status === "pending").length,
    [diagnoses],
  );

  return useMemo(() => ({
    toolTraces,
    workProgress,
    dismissedWorkKeys,
    chatRoutes,
    routesBusy,
    diagnoses,
    diagnosisBusyId,
    escalationBusyId,
    pendingDesignCount,
    handleToolTrace,
    handleWorkProgress,
    refreshToolTraces,
    loadMessageTraces,
    refreshWorkProgress,
    cancelAsyncTask,
    dismissWorkItem,
    refreshChatRoutes,
    saveChatRoutes,
    refreshDiagnoses,
    reviewDiagnosis,
    ownerRetryTask,
    ownerResolveIncident,
    loadAgentHistory,
    worktrees: worktreeActions.worktrees,
    worktreeBusyId: worktreeActions.worktreeBusyId,
    refreshWorktrees: worktreeActions.refreshWorktrees,
    loadWorktreeDiff: worktreeActions.loadWorktreeDiff,
    mergeWorktree: worktreeActions.mergeWorktree,
    rollbackWorktree: worktreeActions.rollbackWorktree,
  }), [
    toolTraces,
    workProgress,
    dismissedWorkKeys,
    chatRoutes,
    routesBusy,
    diagnoses,
    diagnosisBusyId,
    escalationBusyId,
    pendingDesignCount,
    handleToolTrace,
    handleWorkProgress,
    refreshToolTraces,
    loadMessageTraces,
    refreshWorkProgress,
    cancelAsyncTask,
    dismissWorkItem,
    refreshChatRoutes,
    saveChatRoutes,
    refreshDiagnoses,
    reviewDiagnosis,
    ownerRetryTask,
    ownerResolveIncident,
    loadAgentHistory,
    worktreeActions,
  ]);
}

export type CoordinationActions = ReturnType<typeof useCoordinationState>;

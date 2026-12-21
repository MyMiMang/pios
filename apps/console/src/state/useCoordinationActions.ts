import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type {
  ArtifactId, ChatRouteSettings, ChatRoutesView, ChatTarget, ChatTargetView, Diagnosis,
  ImportedFileRef, SegmentId, WorkProgress,
} from "@pios/contracts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";
import { makeClientId } from "./console-helpers.ts";

interface UseCoordinationParams {
  readonly transport: ConsoleTransport | null;
  readonly initialized: boolean;
  readonly segmentId: SegmentId | null;
  readonly setData: Dispatch<SetStateAction<ConsoleProjection | null>>;
  readonly syncSelectionDefaults: (proj: ConsoleProjection) => void;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
}

function workItemKey(item: WorkProgress): string {
  return item.kind === "async" ? `async:${item.task.id}` : `dept:${item.task.taskId}`;
}

export function useCoordinationActions({
  transport,
  initialized,
  segmentId,
  setData,
  syncSelectionDefaults,
  showToast,
  handleApiError,
}: UseCoordinationParams) {
  const [chatRoutes, setChatRoutesState] = useState<ChatRoutesView | null>(null);
  const [routesSaving, setRoutesSaving] = useState(false);
  const [chatTargets, setChatTargets] = useState<readonly ChatTargetView[]>([]);
  const [activeTarget, setActiveTarget] = useState<ChatTarget>({ kind: "front" });
  const [workItems, setWorkItems] = useState<readonly WorkProgress[]>([]);
  const [workBusyId, setWorkBusyId] = useState<string | null>(null);
  const [diagnoses, setDiagnoses] = useState<readonly Diagnosis[]>([]);
  const [diagnosisBusyId, setDiagnosisBusyId] = useState<string | null>(null);

  const coord = transport?.coordination ?? null;

  const refreshChatRoutes = useCallback(async () => {
    if (!coord || !initialized) return null;
    try {
      const view = await coord.getChatRoutes();
      setChatRoutesState(view);
      return view;
    } catch {
      return null;
    }
  }, [coord, initialized]);

  const saveChatRoutes = useCallback(async (routes: Pick<ChatRouteSettings, "front" | "brain">) => {
    if (!coord || !chatRoutes) return false;
    setRoutesSaving(true);
    try {
      const next = await coord.setChatRoutes(chatRoutes.rev, routes);
      setChatRoutesState(next);
      showToast("已保存前台与总控大脑模型路由");
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    } finally {
      setRoutesSaving(false);
    }
  }, [coord, chatRoutes, showToast, handleApiError]);

  const refreshChatTargets = useCallback(async () => {
    if (!coord || !initialized) return;
    try {
      const list = await coord.listChatTargets();
      setChatTargets(list);
      setActiveTarget(prev => {
        if (prev.kind !== "role") return prev;
        return list.some(t => t.kind === "role" && t.roleId === prev.roleId) ? prev : { kind: "front" };
      });
    } catch {
      /* ignore transient target fetch errors */
    }
  }, [coord, initialized]);

  const refreshWorkProgress = useCallback(async (seg?: SegmentId | null) => {
    const targetSeg = seg ?? segmentId;
    if (!coord || !initialized || !targetSeg) return;
    try {
      const list = await coord.getWorkProgress(targetSeg);
      setWorkItems(list);
    } catch {
      /* ignore transient progress fetch errors */
    }
  }, [coord, initialized, segmentId]);

  const onWorkProgressFrame = useCallback((work: WorkProgress, frameSeg: SegmentId) => {
    if (segmentId && frameSeg !== segmentId) return;
    setWorkItems(prev => {
      const key = workItemKey(work);
      const next = prev.filter(item => workItemKey(item) !== key);
      return [work, ...next].slice(0, 20);
    });
  }, [segmentId]);

  const cancelAsyncTask = useCallback(async (id: string) => {
    if (!coord) return;
    setWorkBusyId(id);
    try {
      const updated = await coord.cancelAsyncTask(id);
      setWorkItems(prev => prev.map(item =>
        item.kind === "async" && item.task.id === id ? { kind: "async", task: updated } : item));
      showToast("已取消后台读取任务");
    } catch (err) {
      await handleApiError(err);
    } finally {
      setWorkBusyId(null);
    }
  }, [coord, showToast, handleApiError]);

  const refreshDiagnoses = useCallback(async () => {
    if (!coord || !initialized) return;
    try {
      setDiagnoses(await coord.listDiagnoses(60));
    } catch {
      /* ignore */
    }
  }, [coord, initialized]);

  const reviewDiagnosis = useCallback(async (id: string, status: "reviewed" | "dismissed") => {
    if (!coord) return;
    setDiagnosisBusyId(id);
    try {
      const updated = await coord.reviewDiagnosis(id, status);
      setDiagnoses(prev => prev.map(d => (d.id === id ? updated : d)));
      showToast(status === "reviewed" ? "已标记为已审阅" : "已忽略该提案");
    } catch (err) {
      await handleApiError(err);
    } finally {
      setDiagnosisBusyId(null);
    }
  }, [coord, showToast, handleApiError]);

  const sendToTarget = useCallback(async (
    target: ChatTarget,
    text: string,
    artifactIds: readonly ArtifactId[],
    importedFiles: readonly ImportedFileRef[],
  ): Promise<boolean> => {
    if (!coord || !segmentId) return false;
    try {
      const { projection } = await coord.sendChat(target, {
        clientId: makeClientId(),
        content: text,
        segmentId,
        ...(artifactIds.length > 0 ? { attachments: artifactIds } : {}),
        ...(importedFiles.length > 0 ? { importedFiles } : {}),
      });
      setData(projection);
      syncSelectionDefaults(projection);
      return true;
    } catch (err) {
      await handleApiError(err);
      return false;
    }
  }, [coord, segmentId, setData, syncSelectionDefaults, handleApiError]);

  useEffect(() => {
    if (!initialized || !coord) return;
    void refreshChatRoutes();
    void refreshChatTargets();
    void refreshDiagnoses();
  }, [initialized, coord, refreshChatRoutes, refreshChatTargets, refreshDiagnoses]);

  useEffect(() => {
    if (!initialized || !coord || !segmentId) return;
    void refreshWorkProgress(segmentId);
  }, [initialized, coord, segmentId, refreshWorkProgress]);

  return {
    chatRoutes,
    routesSaving,
    chatTargets,
    activeTarget,
    setActiveTarget,
    workItems,
    workBusyId,
    diagnoses,
    diagnosisBusyId,
    refreshChatRoutes,
    saveChatRoutes,
    refreshChatTargets,
    refreshWorkProgress,
    onWorkProgressFrame,
    cancelAsyncTask,
    refreshDiagnoses,
    reviewDiagnosis,
    sendToTarget,
  };
}

export type CoordinationActions = ReturnType<typeof useCoordinationActions>;

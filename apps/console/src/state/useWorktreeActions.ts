import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  MissionId, TaskId, WorktreeDiffView, WorktreeMergeView, WorktreeRollbackView, WorktreeSummary,
} from "@pios/contracts";
import type { CoordinationTransport } from "../api/coordination-client.ts";
import { describeWorktreeMergeResult } from "../api/worktree-format.ts";

interface UseWorktreeActionsParams {
  readonly coord: CoordinationTransport | null;
  readonly initialized: boolean;
  readonly showToast: (msg: string) => void;
  readonly handleApiError: (err: unknown) => Promise<void>;
  readonly onRefreshProjection?: (() => Promise<void>) | undefined;
}

export function useWorktreeActions({
  coord,
  initialized,
  showToast,
  handleApiError,
  onRefreshProjection,
}: UseWorktreeActionsParams) {
  const [worktrees, setWorktrees] = useState<readonly WorktreeSummary[]>([]);
  const [worktreeBusyId, setWorktreeBusyId] = useState<TaskId | null>(null);

  const refreshWorktrees = useCallback(async (missionId?: MissionId): Promise<readonly WorktreeSummary[]> => {
    if (!coord || !initialized) {
      setWorktrees([]);
      return [];
    }
    try {
      const list = await coord.listWorktrees(missionId);
      setWorktrees(list);
      return list;
    } catch {
      return [];
    }
  }, [coord, initialized]);

  const loadWorktreeDiff = useCallback(async (
    taskId: TaskId,
    maxDiffBytes?: number,
  ): Promise<WorktreeDiffView | null> => {
    if (!coord || !initialized) return null;
    try {
      return await coord.diffWorktree(taskId, maxDiffBytes);
    } catch (err) {
      await handleApiError(err);
      return null;
    }
  }, [coord, initialized, handleApiError]);

  const mergeWorktree = useCallback(async (taskId: TaskId): Promise<WorktreeMergeView | null> => {
    if (!coord || !initialized) return null;
    setWorktreeBusyId(taskId);
    try {
      const result = await coord.mergeWorktree(taskId);
      const notice = describeWorktreeMergeResult(result);
      showToast(notice.message);
      await Promise.allSettled([
        refreshWorktrees(),
        onRefreshProjection?.(),
      ]);
      return result;
    } catch (err) {
      await handleApiError(err);
      return null;
    } finally {
      setWorktreeBusyId(null);
    }
  }, [coord, initialized, refreshWorktrees, onRefreshProjection, showToast, handleApiError]);

  const rollbackWorktree = useCallback(async (taskId: TaskId): Promise<WorktreeRollbackView | null> => {
    if (!coord || !initialized) return null;
    setWorktreeBusyId(taskId);
    try {
      const result = await coord.rollbackWorktree(taskId);
      showToast("已安全回滚该分支的合并改动，主分支已恢复到合并前状态");
      await Promise.allSettled([
        refreshWorktrees(),
        onRefreshProjection?.(),
      ]);
      return result;
    } catch (err) {
      await handleApiError(err);
      return null;
    } finally {
      setWorktreeBusyId(null);
    }
  }, [coord, initialized, refreshWorktrees, onRefreshProjection, showToast, handleApiError]);

  useEffect(() => {
    if (!coord || !initialized) {
      setWorktrees([]);
      return;
    }
    void refreshWorktrees();
  }, [coord, initialized, refreshWorktrees]);

  return useMemo(() => ({
    worktrees,
    worktreeBusyId,
    refreshWorktrees,
    loadWorktreeDiff,
    mergeWorktree,
    rollbackWorktree,
  }), [
    worktrees,
    worktreeBusyId,
    refreshWorktrees,
    loadWorktreeDiff,
    mergeWorktree,
    rollbackWorktree,
  ]);
}

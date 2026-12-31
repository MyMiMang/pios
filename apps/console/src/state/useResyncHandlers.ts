import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import type { CompanyEventEnvelope } from "@pios/contracts";
import { isConsoleApiError, isLocalIpcErrorCode } from "../api/ipc-errors.ts";
import {
  createErrorToastThrottle, createReconnectToastGate, createResyncScheduler,
  type ResyncScheduler, type ResyncTask,
} from "../api/resync-scheduler.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";
import { createLiveSyncMachine, type LiveSyncMachine } from "./live-sync-machine.ts";
import {
  isLearningTriggerEvent, type FullResyncMeta, type IncrementalRecoveryMeta, type LiveResyncReason,
} from "./useHostLiveSync.ts";

export const RECONNECT_SYNCED_TOAST = "后台服务已重连，工作台状态已同步";

export interface ResyncRefreshTargets {
  readonly refreshProjectionFull: () => Promise<number>;
  readonly refreshPermissions?: (bootChanged?: boolean) => Promise<void>;
  readonly refreshDesktop?: (bootChanged?: boolean) => Promise<void>;
  readonly refreshChatApprovals?: () => Promise<unknown>;
  readonly refreshApprovalGrants?: () => Promise<unknown>;
  readonly refreshSegments?: () => Promise<unknown>;
  readonly refreshToolTraces?: () => Promise<unknown>;
  readonly refreshWorkProgress?: () => Promise<unknown>;
  readonly refreshChatRoutes?: () => Promise<unknown>;
  readonly refreshDiagnoses?: () => Promise<unknown>;
  readonly refreshWorktrees?: () => Promise<unknown>;
  readonly refreshStageCards?: () => Promise<unknown>;
  readonly refreshCli?: () => Promise<unknown>;
  readonly refreshDriver?: () => Promise<unknown>;
  readonly refreshRuntime?: () => Promise<unknown>;
  readonly refreshHindsight?: () => Promise<unknown>;
  readonly refreshWorkspaceDir?: () => Promise<unknown>;
  readonly refreshDepartmentWorkspaces?: () => Promise<unknown>;
  readonly refreshRoutines?: () => Promise<unknown>;
  readonly refreshExtChannels?: () => Promise<unknown>;
  readonly refreshVoiceConfig?: () => Promise<unknown>;
  readonly refreshLocalAsrStatus?: () => Promise<unknown>;
  readonly refreshLocalTtsStatus?: () => Promise<unknown>;
  readonly refreshLocalKwsStatus?: () => Promise<unknown>;
}

/**
 * Builds the 3-wave staged resync task graph (Critical -> Visible -> Background)
 * so recovery after a genuine sidecar restart or cursor gap never blasts 17+ unbounded IPC calls.
 */
export function buildFullResyncTasks(
  targets: ResyncRefreshTargets,
  meta: FullResyncMeta,
  onCursor?: (cursor: number) => void,
): readonly ResyncTask[] {
  const tasks: ResyncTask[] = [];
  const push = (key: string, wave: ResyncTask["wave"], fn?: () => Promise<unknown>) => {
    if (!fn) return;
    tasks.push({ key, wave, run: async () => { await fn(); } });
  };

  // Wave 1 (critical): core snapshot projection + pending approvals + permissions notice.
  if (meta.initialized) {
    tasks.push({
      key: "projection.full",
      wave: "critical",
      run: async () => {
        const cursor = await targets.refreshProjectionFull();
        if (typeof cursor === "number" && cursor > 0) onCursor?.(cursor);
      },
    });
    push("piSession.chatApprovals", "critical", targets.refreshChatApprovals);
  }
  if (targets.refreshPermissions) {
    push("permissions", "critical", () => targets.refreshPermissions!(meta.bootChanged));
  }

  // Wave 2 (visible): active workbench panels, segments, coordination state, stage cards, desktop.
  if (targets.refreshDesktop) {
    push("desktop", "visible", () => targets.refreshDesktop!(meta.bootChanged));
  }
  if (meta.initialized) {
    push("piSession.segments", "visible", targets.refreshSegments);
    push("piSession.approvalGrants", "visible", targets.refreshApprovalGrants);
    push("coordination.toolTraces", "visible", targets.refreshToolTraces);
    push("coordination.workProgress", "visible", targets.refreshWorkProgress);
    push("coordination.chatRoutes", "visible", targets.refreshChatRoutes);
    push("coordination.diagnoses", "visible", targets.refreshDiagnoses);
    push("coordination.worktrees", "visible", targets.refreshWorktrees);
    push("stageCards.cards", "visible", targets.refreshStageCards);
  }

  // Wave 3 (background): CLI/runtime/driver/hindsight/workspace/phase3 settings & status.
  push("modelWorkbench.cli", "background", targets.refreshCli);
  push("toolsAdmin.driver", "background", targets.refreshDriver);
  push("modelWorkbench.runtime", "background", targets.refreshRuntime);
  push("hindsight.status", "background", targets.refreshHindsight);
  if (meta.initialized) {
    push("piSettings.workspaceDir", "background", targets.refreshWorkspaceDir);
    push("piSettings.departmentWorkspaces", "background", targets.refreshDepartmentWorkspaces);
    push("phase3.routines", "background", targets.refreshRoutines);
    push("phase3.extChannels", "background", targets.refreshExtChannels);
    push("phase3.voiceConfig", "background", targets.refreshVoiceConfig);
    push("phase3.localAsr", "background", targets.refreshLocalAsrStatus);
    push("phase3.localTts", "background", targets.refreshLocalTtsStatus);
    push("phase3.localKws", "background", targets.refreshLocalKwsStatus);
  }

  return tasks;
}

export interface UseResyncHandlersParams {
  readonly transport: ConsoleTransport | null;
  readonly setData: Dispatch<SetStateAction<ConsoleProjection | null>>;
  readonly syncSelectionDefaults: (proj: ConsoleProjection) => void;
  readonly setMemorySyncSeq: Dispatch<SetStateAction<number>>;
  readonly showToast: (msg: string) => void;
}

export function useResyncHandlers({
  transport,
  setData,
  syncSelectionDefaults,
  setMemorySyncSeq,
  showToast,
}: UseResyncHandlersParams) {
  const topology = transport?.topology ?? "desktop";

  const liveSyncMachine = useMemo<LiveSyncMachine>(() => createLiveSyncMachine(), []);
  useEffect(() => () => { liveSyncMachine.dispose(); }, [liveSyncMachine]);

  const scheduler = useMemo<ResyncScheduler>(() => createResyncScheduler({ topology }), [topology]);
  useEffect(() => () => { scheduler.abort(); }, [scheduler]);

  const reconnectToastGate = useMemo(() => createReconnectToastGate(), []);
  const errorToastThrottle = useMemo(() => createErrorToastThrottle(), []);

  useEffect(() => {
    scheduler.abort();
    reconnectToastGate.reset();
    errorToastThrottle.reset();
  }, [transport, scheduler, reconnectToastGate, errorToastThrottle]);

  const targetsRef = useRef<Omit<ResyncRefreshTargets, "refreshProjectionFull">>({});

  const refreshProjection = useCallback(async (
    events?: readonly CompanyEventEnvelope[],
    isCurrent?: () => boolean,
    opts?: { readonly full?: boolean },
  ): Promise<number> => {
    if (!transport) return 0;
    if (events?.some(ev => ev.kind === "tools.policy.changed")) {
      transport.invalidateToolsCache?.();
    }
    const proj = opts?.full && transport.forceFullSync
      ? await transport.forceFullSync()
      : await transport.load(opts);
    if (isCurrent && !isCurrent()) return 0;
    setData(proj);
    syncSelectionDefaults(proj);
    if (events?.some(isLearningTriggerEvent)) setMemorySyncSeq(n => n + 1);
    return proj.snapshot.cursor;
  }, [transport, setData, syncSelectionDefaults, setMemorySyncSeq]);

  const refreshScenes = useCallback(async () => {
    if (!transport || liveSyncMachine.shouldPauseBackgroundLoops()) return;
    try {
      const proj = transport.refreshScenes ? await transport.refreshScenes() : await transport.load();
      setData(proj);
      syncSelectionDefaults(proj);
    } catch {
      // Keep current view if transient scene refresh fails.
    }
  }, [transport, liveSyncMachine, setData, syncSelectionDefaults]);

  const handleApiError = useCallback(async (err: unknown) => {
    if (isConsoleApiError(err)) {
      if (isLocalIpcErrorCode(err.code)) {
        if (errorToastThrottle.shouldShow(err.code)) {
          showToast(err.userMessage);
        }
        return;
      }
      showToast(err.userMessage);
      if (err.needsRefresh && transport && !liveSyncMachine.shouldPauseBackgroundLoops()) {
        try {
          const fresh = await transport.load();
          setData(fresh);
          syncSelectionDefaults(fresh);
        } catch {
          // Ignore follow-up refresh failures.
        }
      }
      return;
    }
    if (errorToastThrottle.shouldShow("unknown_error")) {
      showToast("操作未能完成，请稍后重试。");
    }
  }, [transport, liveSyncMachine, errorToastThrottle, showToast, setData, syncSelectionDefaults]);

  const handleIncrementalRecover = useCallback(async (meta: IncrementalRecoveryMeta): Promise<number> => {
    errorToastThrottle.reset();
    let cursor = 0;
    if (meta.events.length > 0) {
      cursor = await refreshProjection(meta.events);
    }
    if (reconnectToastGate.shouldNotify(meta.outageDurationMs)) {
      showToast(RECONNECT_SYNCED_TOAST);
    }
    return cursor;
  }, [errorToastThrottle, refreshProjection, reconnectToastGate, showToast]);

  const handleFullResync = useCallback(async (
    reason: LiveResyncReason,
    meta?: FullResyncMeta,
  ): Promise<number> => {
    errorToastThrottle.reset();
    const resolvedMeta: FullResyncMeta = meta ?? {
      bootChanged: reason === "boot",
      outageDurationMs: liveSyncMachine.getOutageDurationMs(),
      initialized: true,
    };
    let latestCursor = 0;
    const tasks = buildFullResyncTasks(
      {
        ...targetsRef.current,
        refreshProjectionFull: async () => {
          transport?.invalidateToolsCache?.();
          return refreshProjection(undefined, undefined, { full: true });
        },
      },
      resolvedMeta,
      cursor => { latestCursor = cursor; },
    );
    const result = await scheduler.schedule(tasks, { coalesceKey: `resync:${reason}` });
    if (!result.aborted && reconnectToastGate.shouldNotify(resolvedMeta.outageDurationMs)) {
      showToast(RECONNECT_SYNCED_TOAST);
    }
    return latestCursor;
  }, [transport, liveSyncMachine, scheduler, errorToastThrottle, reconnectToastGate, refreshProjection, showToast]);

  const onCliChanged = useCallback(async () => { await targetsRef.current.refreshCli?.(); }, []);
  const onDriverChanged = useCallback(async () => { await targetsRef.current.refreshDriver?.(); }, []);
  const onRuntimeChanged = useCallback(async () => { await targetsRef.current.refreshRuntime?.(); }, []);
  const onHindsightChanged = useCallback(async () => { await targetsRef.current.refreshHindsight?.(); }, []);
  const onVoiceAsrChanged = useCallback(async () => {
    await Promise.allSettled([
      targetsRef.current.refreshLocalAsrStatus?.(),
      targetsRef.current.refreshVoiceConfig?.(),
    ]);
  }, []);
  const onVoiceTtsChanged = useCallback(async () => {
    await Promise.allSettled([
      targetsRef.current.refreshLocalTtsStatus?.(),
      targetsRef.current.refreshVoiceConfig?.(),
    ]);
  }, []);
  const onVoiceKwsChanged = useCallback(async () => {
    await Promise.allSettled([
      targetsRef.current.refreshLocalKwsStatus?.(),
      targetsRef.current.refreshVoiceConfig?.(),
    ]);
  }, []);
  const onChatApproval = useCallback(async () => { await targetsRef.current.refreshChatApprovals?.(); }, []);
  const onApprovalGrants = useCallback(async () => { await targetsRef.current.refreshApprovalGrants?.(); }, []);
  const onRefreshSegments = useCallback(async () => targetsRef.current.refreshSegments?.(), []);

  return {
    liveSyncMachine,
    scheduler,
    targetsRef,
    refreshProjection,
    refreshScenes,
    handleApiError,
    handleIncrementalRecover,
    handleFullResync,
    onCliChanged,
    onDriverChanged,
    onRuntimeChanged,
    onHindsightChanged,
    onVoiceAsrChanged,
    onVoiceTtsChanged,
    onVoiceKwsChanged,
    onChatApproval,
    onApprovalGrants,
    onRefreshSegments,
  };
}

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CliChannelKind, CompanyEventEnvelope, EventPage, Identity, RunId, StageCardFrame,
  StreamFrame, SystemLifecycleState, ToolTraceFrame, WorkFrame,
} from "@pios/contracts";
import { isConsoleApiError, type ConsoleErrorCode } from "../api/ipc-errors.ts";
import { deriveEffectiveSystemLifecycle, EXPECTED_RESTART_GRACE_MS, isLifecycleExpectingRestart, resolveRecoveredToast, shouldSuppressStartupGateBlocked } from "../api/system-lifecycle-format.ts";
import type { ConsoleTransport, StreamDraft } from "../api/types.ts";
import type { ActiveHostActionsByRun } from "../api/voice-control.ts";
import { createLiveSyncMachine, type LiveSyncMachine, type LiveSyncPhase } from "./live-sync-machine.ts";
import {
  emitVoiceModeStreamFrame, emitVoiceModeStreamLost, registerVoiceModeTransport,
} from "./useVoiceModeFrames.ts";

export type LiveResyncReason = "boot" | "reconnect" | "gap";

export interface FullResyncMeta {
  readonly bootChanged: boolean;
  readonly outageDurationMs: number;
  readonly initialized: boolean;
}

export interface IncrementalRecoveryMeta {
  readonly outageDurationMs: number;
  readonly events: readonly CompanyEventEnvelope[];
}

export function classifyStreamRecovery(opts: {
  readonly bootChanged: boolean;
  readonly reconnected: boolean;
  readonly gap: boolean;
}): LiveResyncReason | null {
  if (opts.bootChanged) return "boot";
  if (opts.reconnected) return "reconnect";
  if (opts.gap) return "gap";
  return null;
}

/**
 * Only a genuine sidecar restart (`boot`) or stream cursor gap (`gap`) requires a staged full resync.
 * A same-boot transient disconnect (`reconnect`) must never clear live drafts or trigger a full-resync storm.
 */
export function shouldRunFullResync(reason: LiveResyncReason | null): boolean {
  return reason === "boot" || reason === "gap";
}

export interface StreamRecoveryExecutionParams {
  readonly reason: LiveResyncReason;
  readonly bootChanged: boolean;
  readonly outageDurationMs: number;
  readonly initialized: boolean;
  readonly drafts: Map<string, StreamDraft>;
  readonly flushDrafts: () => void;
  readonly clearHostActions: () => void;
  readonly emitStreamLost?: (reason: LiveResyncReason) => void;
  readonly getEventCursor: () => number;
  readonly setEventCursor: (nextCursor: number) => void;
  readonly eventsAfter?: (cursor: number, waitMs?: number) => Promise<EventPage>;
  readonly onReconcile: (events?: readonly CompanyEventEnvelope[]) => Promise<number>;
  readonly onIncrementalRecover?: (meta: IncrementalRecoveryMeta) => Promise<number | void>;
  readonly onFullResync?: (reason: LiveResyncReason, meta: FullResyncMeta) => Promise<number>;
  readonly onSystemLifecycleRefresh?: () => Promise<void>;
  readonly isCancelled?: () => boolean;
}

export interface StreamRecoveryOutcome {
  readonly mode: "full" | "incremental";
  readonly skipCurrentFrames: boolean;
}

/** Pure orchestration helper for stream recovery: staged full resync for boot/gap, incremental for same-boot reconnect. */
export async function executeStreamRecovery(params: StreamRecoveryExecutionParams): Promise<StreamRecoveryOutcome> {
  if (shouldRunFullResync(params.reason)) {
    (params.emitStreamLost ?? emitVoiceModeStreamLost)(params.reason);
    params.drafts.clear();
    params.flushDrafts();
    params.clearHostActions();
    const meta: FullResyncMeta = {
      bootChanged: params.bootChanged,
      outageDurationMs: params.outageDurationMs,
      initialized: params.initialized,
    };
    const nextCursor = params.onFullResync
      ? await params.onFullResync(params.reason, meta)
      : (params.initialized ? await params.onReconcile() : 0);
    if (typeof nextCursor === "number" && nextCursor > 0) params.setEventCursor(nextCursor);
    if (params.bootChanged && params.onSystemLifecycleRefresh && !params.isCancelled?.()) {
      try { await params.onSystemLifecycleRefresh(); } catch { /* Follow-up poll will recover. */ }
    }
    return { mode: "full", skipCurrentFrames: true };
  }

  // Same-boot transient reconnect: keep drafts intact and do incremental event catchup only.
  const missedEvents: CompanyEventEnvelope[] = [];
  if (params.initialized && params.eventsAfter) {
    try {
      let cursor = params.getEventCursor();
      let page = await params.eventsAfter(cursor, 0);
      if (!params.isCancelled?.()) {
        cursor = page.nextCursor;
        params.setEventCursor(cursor);
        missedEvents.push(...page.events);
        let guard = 0;
        while (page.hasMore && !params.isCancelled?.() && guard < 16) {
          guard += 1;
          page = await params.eventsAfter(cursor, 0);
          cursor = page.nextCursor;
          params.setEventCursor(cursor);
          missedEvents.push(...page.events);
        }
      }
    } catch (err) {
      if (isConsoleApiError(err) && err.code === "cursor_expired" && !params.isCancelled?.()) {
        const syncedCursor = await params.onReconcile();
        if (typeof syncedCursor === "number" && syncedCursor > 0) params.setEventCursor(syncedCursor);
      }
    }
  }

  if (!params.isCancelled?.()) {
    if (params.onIncrementalRecover) {
      const nextCursor = await params.onIncrementalRecover({ outageDurationMs: params.outageDurationMs, events: missedEvents });
      if (typeof nextCursor === "number" && nextCursor > 0) params.setEventCursor(nextCursor);
    } else if (missedEvents.length > 0 && params.initialized) {
      const nextCursor = await params.onReconcile(missedEvents);
      if (typeof nextCursor === "number" && nextCursor > 0) params.setEventCursor(nextCursor);
    }
  }
  return { mode: "incremental", skipCurrentFrames: false };
}

interface HostLiveSyncParams {
  readonly transport: ConsoleTransport | null;
  readonly identity: Identity | null;
  readonly initialized: boolean;
  readonly initialCursor: number;
  readonly hasActiveMissions?: boolean;
  readonly machine?: LiveSyncMachine;
  readonly onReconcile: (events?: readonly CompanyEventEnvelope[]) => Promise<number>;
  readonly onIncrementalRecover?: (meta: IncrementalRecoveryMeta) => Promise<number | void>;
  readonly onFullResync?: (reason: LiveResyncReason, meta?: FullResyncMeta) => Promise<number>;
  readonly onRefreshHeartbeats?: () => Promise<void>;
  readonly onCliChanged?: (channelKind: CliChannelKind | "all") => Promise<void>;
  readonly onDriverChanged?: () => Promise<void>;
  readonly onRuntimeChanged?: () => Promise<void>;
  readonly onHindsightChanged?: () => Promise<void>;
  readonly onVoiceAsrChanged?: () => Promise<void>;
  readonly onVoiceTtsChanged?: () => Promise<void>;
  readonly onVoiceKwsChanged?: () => Promise<void>;
  readonly onDesktopChanged?: (bootChanged?: boolean) => Promise<void>;
  readonly onPermissionsChanged?: (bootChanged?: boolean) => Promise<void>;
  readonly onChatApproval?: () => Promise<void>;
  readonly onToolTrace?: (frame: ToolTraceFrame) => void;
  readonly onWorkProgress?: (frame: WorkFrame) => void;
  readonly onStageCard?: (frame: StageCardFrame) => void;
  readonly onSystemLifecycle?: (lifecycle: SystemLifecycleState) => void;
  readonly onSystemLifecycleRefresh?: () => Promise<void>;
  readonly onHostActionsChange?: (activeByRun: ActiveHostActionsByRun) => void;
}

export const extractLatestSystemLifecycle = (frames: readonly StreamFrame[]): SystemLifecycleState | null =>
  frames.reduce<SystemLifecycleState | null>((acc, f) => (f.kind === "system.lifecycle" ? f.lifecycle : acc), null);

export function applyHostActionFrame(activeByRun: Map<RunId, Set<string>>, frame: StreamFrame): boolean {
  if (frame.kind === "host.action") {
    if (frame.phase === "started") {
      let set = activeByRun.get(frame.runId);
      if (!set) { set = new Set<string>(); activeByRun.set(frame.runId, set); }
      if (set.has(frame.callId)) return false;
      set.add(frame.callId);
      return true;
    }
    const existing = activeByRun.get(frame.runId);
    if (!existing || !existing.delete(frame.callId)) return false;
    if (existing.size === 0) activeByRun.delete(frame.runId);
    return true;
  }
  return frame.kind === "settled" ? activeByRun.delete(frame.runId) : false;
}

export function snapshotHostActions(activeByRun: ReadonlyMap<RunId, ReadonlySet<string>>): ActiveHostActionsByRun {
  const out: Record<string, readonly string[]> = {};
  for (const [runId, calls] of activeByRun.entries()) {
    if (calls.size > 0) out[runId] = [...calls];
  }
  return out;
}

export function applyDraftStreamFrame(
  drafts: Map<string, StreamDraft>,
  frame: StreamFrame,
): "started" | "delta" | "settled" | null {
  if (frame.kind !== "started" && frame.kind !== "delta" && frame.kind !== "settled") return null;
  const key = `${frame.runId}:${frame.attempt}`;
  if (frame.kind === "started") {
    drafts.set(key, {
      key, runId: frame.runId, attempt: frame.attempt, messageId: frame.messageId, missionId: frame.missionId,
      ...(frame.roleId ? { roleId: frame.roleId } : {}),
      ...(frame.roleTitle ? { roleTitle: frame.roleTitle } : {}),
      ...(frame.segmentId !== undefined ? { segmentId: frame.segmentId } : {}),
      ...(frame.chatLane ? { chatLane: frame.chatLane } : {}),
      text: "",
    });
    return "started";
  }
  if (frame.kind === "delta") {
    const prev = drafts.get(key);
    const roleId = frame.roleId ?? prev?.roleId;
    const roleTitle = frame.roleTitle ?? prev?.roleTitle;
    const segmentId = frame.segmentId !== undefined ? frame.segmentId : prev?.segmentId;
    const chatLane = frame.chatLane ?? prev?.chatLane;
    drafts.set(key, {
      key, runId: frame.runId, attempt: frame.attempt,
      messageId: frame.messageId ?? prev?.messageId ?? null,
      missionId: frame.missionId ?? prev?.missionId ?? null,
      ...(roleId ? { roleId } : {}),
      ...(roleTitle ? { roleTitle } : {}),
      ...(segmentId !== undefined ? { segmentId } : {}),
      ...(chatLane ? { chatLane } : {}),
      text: (prev?.text ?? "") + frame.text,
    });
    return "delta";
  }
  drafts.delete(key);
  return "settled";
}

const LONG_POLL_MS = 4000;
const HEARTBEAT_POLL_MS = 3000;

export const isHeadDecisionFrame = (frame: StreamFrame): boolean => frame.kind === "head.decision.changed";
export const isSceneTriggerEvent = (kind: string): boolean =>
  kind.startsWith("tool.") || kind.startsWith("browser.")
  || kind === "tools.policy.changed" || kind === "artifact.revision_requested";
export const isLearningTriggerEvent = (ev: CompanyEventEnvelope): boolean =>
  ev.entityType === "memory" || ev.entityType === "proposal" || ev.kind === "approval.cancelled"
  || ev.kind.startsWith("rule.") || ev.kind.startsWith("memory.") || ev.kind.startsWith("evolution.");

export function useHostLiveSync(params: HostLiveSyncParams): readonly StreamDraft[] {
  const { transport, identity, initialized, initialCursor, hasActiveMissions = false, machine } = params;
  const [streams, setStreams] = useState<readonly StreamDraft[]>([]);
  const eventCursorRef = useRef(initialCursor);
  const initCursorRef = useRef(initialCursor);
  initCursorRef.current = initialCursor;
  const initializedRef = useRef(initialized);
  initializedRef.current = initialized;
  const cbRef = useRef(params);
  cbRef.current = params;
  const stageCardRef = useRef(params.onStageCard);
  stageCardRef.current = params.onStageCard;

  const ownedMachineRef = useRef<LiveSyncMachine | null>(null);
  if (!machine && !ownedMachineRef.current) ownedMachineRef.current = createLiveSyncMachine();
  const activeMachine = machine ?? ownedMachineRef.current!;

  useEffect(() => () => { ownedMachineRef.current?.dispose(); ownedMachineRef.current = null; }, []);
  useEffect(() => registerVoiceModeTransport(transport?.phase3 ?? null), [transport]);

  // Durable company event loop: pauses automatically during disconnect while stream loop drives backoff.
  useEffect(() => {
    if (!transport || transport.mode !== "host" || !initialized || !transport.eventsAfter) return;
    const eventsAfter = transport.eventsAfter;
    const hasStreamLoop = Boolean(transport.streamAfter);
    let cancelled = false;
    eventCursorRef.current = initCursorRef.current;

    async function runEventLoop() {
      const waitErr = (e: unknown) => (hasStreamLoop
        ? (activeMachine.shouldPauseBackgroundLoops() ? activeMachine.waitUntilConnected() : activeMachine.waitForBackoff(600))
        : activeMachine.waitForBackoff(activeMachine.recordFailure(e)));
      while (!cancelled) {
        if (hasStreamLoop && activeMachine.shouldPauseBackgroundLoops()) {
          if (!(await activeMachine.waitUntilConnected()) || cancelled) return;
        }
        try {
          let page = await eventsAfter(eventCursorRef.current, LONG_POLL_MS);
          if (cancelled) return;
          if (!hasStreamLoop) activeMachine.recordSuccess();
          const batch: CompanyEventEnvelope[] = [...page.events];
          eventCursorRef.current = page.nextCursor;
          while (page.hasMore && !cancelled) {
            page = await eventsAfter(eventCursorRef.current, 0);
            if (cancelled) return;
            eventCursorRef.current = page.nextCursor;
            batch.push(...page.events);
          }
          if (batch.length > 0 && !cancelled) await cbRef.current.onReconcile(batch);
        } catch (err) {
          if (cancelled) return;
          if (isConsoleApiError(err) && err.code === "cursor_expired") {
            try {
              const nextCursor = await cbRef.current.onReconcile();
              if (typeof nextCursor === "number" && nextCursor > 0) eventCursorRef.current = nextCursor;
            } catch (recErr) { if (!(await waitErr(recErr)) || cancelled) return; }
          } else if (!(await waitErr(err)) || cancelled) return;
        }
      }
    }

    void runEventLoop();
    return () => { cancelled = true; };
  }, [transport, identity, initialized, activeMachine]);

  // Lightweight heartbeat & scene refresh: strictly paused while disconnected/restarting/offline.
  useEffect(() => {
    if (!transport || transport.mode !== "host" || !initialized || !hasActiveMissions) return;
    let inFlight = false;
    const timer = window.setInterval(() => {
      if (inFlight || !cbRef.current.onRefreshHeartbeats || activeMachine.shouldPauseBackgroundLoops()) return;
      inFlight = true;
      void cbRef.current.onRefreshHeartbeats().finally(() => { inFlight = false; });
    }, HEARTBEAT_POLL_MS);
    return () => { window.clearInterval(timer); };
  }, [transport, identity, initialized, hasActiveMissions, activeMachine]);

  // Ephemeral stream loop: primary liveness probe, Full-Jitter backoff, and surgical recovery.
  useEffect(() => {
    if (!transport || transport.mode !== "host" || !transport.streamAfter) {
      setStreams([]);
      cbRef.current.onHostActionsChange?.({});
      return;
    }
    const streamAfter = transport.streamAfter;
    const eventsAfter = transport.eventsAfter;
    let cancelled = false;

    async function runStreamLoop() {
      let bootId = identity?.bootId;
      let streamCursor = 0;
      const drafts = new Map<string, StreamDraft>();
      const activeHostActions = new Map<RunId, Set<string>>();
      const flush = () => { if (!cancelled) setStreams([...drafts.values()]); };
      const flushHostActions = () => {
        if (!cancelled) cbRef.current.onHostActionsChange?.(snapshotHostActions(activeHostActions));
      };
      const clearHostActions = () => {
        if (activeHostActions.size === 0) return;
        activeHostActions.clear();
        flushHostActions();
      };

      while (!cancelled) {
        try {
          const page = await streamAfter(streamCursor, bootId, LONG_POLL_MS);
          if (cancelled) return;
          const recovery = activeMachine.recordSuccess();
          const bootChanged = Boolean(bootId && page.bootId !== bootId);
          const recoveryReason = classifyStreamRecovery({ bootChanged, reconnected: recovery.wasDisconnected, gap: page.gap });
          bootId = page.bootId;
          streamCursor = page.nextCursor;

          if (recoveryReason) {
            const latestLifecycle = extractLatestSystemLifecycle(page.frames);
            const outcome = await executeStreamRecovery({
              reason: recoveryReason, bootChanged, outageDurationMs: recovery.outageDurationMs,
              initialized: initializedRef.current, drafts, flushDrafts: flush, clearHostActions,
              getEventCursor: () => eventCursorRef.current,
              setEventCursor: nextCursor => { eventCursorRef.current = nextCursor; },
              ...(eventsAfter ? { eventsAfter } : {}),
              onReconcile: events => cbRef.current.onReconcile(events),
              ...(cbRef.current.onIncrementalRecover ? { onIncrementalRecover: m => cbRef.current.onIncrementalRecover!(m) } : {}),
              ...(cbRef.current.onFullResync ? { onFullResync: (r, m) => cbRef.current.onFullResync!(r, m) } : {}),
              ...(cbRef.current.onSystemLifecycleRefresh ? { onSystemLifecycleRefresh: () => cbRef.current.onSystemLifecycleRefresh!() } : {}),
              isCancelled: () => cancelled,
            });
            if (latestLifecycle) cbRef.current.onSystemLifecycle?.(latestLifecycle);
            if (!bootChanged && recovery.previousPhase === "restarting" && cbRef.current.onSystemLifecycleRefresh && !cancelled) {
              try { await cbRef.current.onSystemLifecycleRefresh(); } catch { /* Follow-up poll will recover. */ }
            }
            if (outcome.skipCurrentFrames) continue;
          }

          let sawSettled = false, sawHeadDecisionChanged = false, touchedDrafts = false, touchedHostActions = false;
          let sawDriver = false, sawRuntime = false, sawHindsight = false, sawDesktop = false, sawPerms = false;
          let sawVoiceAsr = false, sawVoiceTts = false, sawVoiceKws = false, sawChatApproval = false;
          const cliChangedKinds = new Set<CliChannelKind>();

          for (const frame of page.frames) {
            if (frame.kind === "cli.changed") { cliChangedKinds.add(frame.channelKind); continue; }
            if (frame.kind === "driver.changed") { sawDriver = true; continue; }
            if (frame.kind === "runtime.changed") { sawRuntime = true; continue; }
            if (frame.kind === "hindsight.changed") { sawHindsight = true; continue; }
            if (frame.kind === "voice.asr.changed") { sawVoiceAsr = true; continue; }
            if (frame.kind === "voice.tts.changed") { sawVoiceTts = true; continue; }
            if (frame.kind === "voice.kws.changed") { sawVoiceKws = true; continue; }
            if (frame.kind === "desktop.changed") { sawDesktop = true; continue; }
            if (frame.kind === "permissions.changed") { sawPerms = true; continue; }
            if (frame.kind === "chat.approval") { sawChatApproval = true; continue; }
            if (frame.kind === "head.decision.changed") { sawHeadDecisionChanged = true; continue; }
            if (frame.kind === "work.progress") { cbRef.current.onWorkProgress?.(frame); continue; }
            if (frame.kind === "tool.start" || frame.kind === "tool.end") { cbRef.current.onToolTrace?.(frame); continue; }
            if (frame.kind === "host.action") {
              if (applyHostActionFrame(activeHostActions, frame)) touchedHostActions = true;
              continue;
            }
            if (frame.kind === "stage.card") { stageCardRef.current?.(frame); continue; }
            if (frame.kind === "system.lifecycle") { cbRef.current.onSystemLifecycle?.(frame.lifecycle); continue; }
            if (frame.kind === "voice.mode") { emitVoiceModeStreamFrame(page.bootId, frame); continue; }
            const draftKind = applyDraftStreamFrame(drafts, frame);
            if (draftKind) {
              touchedDrafts = true;
              if (draftKind === "settled") {
                sawSettled = true;
                if (applyHostActionFrame(activeHostActions, frame)) touchedHostActions = true;
              }
            }
          }

          if (sawDesktop) void cbRef.current.onDesktopChanged?.();
          if (sawPerms) void cbRef.current.onPermissionsChanged?.();
          if (sawChatApproval) void cbRef.current.onChatApproval?.();
          if (touchedDrafts) flush();
          if (touchedHostActions) flushHostActions();

          const safeRun = async (fn: (() => Promise<void>) | undefined) => {
            if (!fn || cancelled) return;
            try { await fn(); } catch { /* Follow-up poll will recover. */ }
          };
          if (cliChangedKinds.size > 0 && !cancelled) {
            const firstKind = cliChangedKinds.size === 1 ? [...cliChangedKinds][0]! : "all";
            await safeRun(cbRef.current.onCliChanged ? () => cbRef.current.onCliChanged!(firstKind) : undefined);
          }
          if (sawDriver) await safeRun(cbRef.current.onDriverChanged);
          if (sawRuntime) await safeRun(cbRef.current.onRuntimeChanged);
          if (sawHindsight) await safeRun(cbRef.current.onHindsightChanged);
          if (sawVoiceAsr) await safeRun(cbRef.current.onVoiceAsrChanged);
          if (sawVoiceTts) await safeRun(cbRef.current.onVoiceTtsChanged);
          if (sawVoiceKws) await safeRun(cbRef.current.onVoiceKwsChanged);
          if ((sawSettled || sawHeadDecisionChanged) && initializedRef.current && !cancelled) {
            await safeRun(async () => { await cbRef.current.onReconcile(); });
          }
        } catch (err) {
          if (cancelled) return;
          const delayMs = activeMachine.recordFailure(err);
          const snap = activeMachine.getSnapshot();
          if (snap.consecutiveFailures >= 2 || snap.phase === "restarting" || snap.phase === "offline") {
            emitVoiceModeStreamLost("disconnected");
            clearHostActions();
          }
          if (!(await activeMachine.waitForBackoff(delayMs)) || cancelled) return;
        }
      }
    }

    void runStreamLoop();
    return () => { cancelled = true; setStreams([]); cbRef.current.onHostActionsChange?.({}); };
  }, [transport, identity, activeMachine]);

  return streams;
}

export function useSystemLifecycleGuard(opts: {
  readonly transport: ConsoleTransport | null; readonly machine: LiveSyncMachine;
  readonly showToast: (msg: string) => void; readonly startupRecovering: boolean;
}) {
  const { transport, machine, showToast, startupRecovering } = opts;
  const transportRef = useRef(transport); transportRef.current = transport;
  const showToastRef = useRef(showToast); showToastRef.current = showToast;
  const machineRef = useRef(machine); machineRef.current = machine;
  const [rawLifecycle, setRawLifecycle] = useState<SystemLifecycleState | null>(null);
  const [liveSyncPhase, setLiveSyncPhase] = useState<LiveSyncPhase>(() => machine.getSnapshot().phase);
  const [graceActive, setGraceActive] = useState(false);
  const [dismissedRollbackKey, setDismissedRollbackKey] = useState<string | null>(null);
  const st = useRef<{ raw: SystemLifecycleState | null; until: number | null; gTimer: number | null; rTimer: number | null; attempt: number; toastKey: string | null; seq: number; mounted: boolean }>({ raw: null, until: null, gTimer: null, rTimer: null, attempt: 0, toastKey: null, seq: 0, mounted: true });
  const clearT = (k: "gTimer" | "rTimer") => { if (st.current[k] !== null && typeof window !== "undefined") { window.clearTimeout(st.current[k]!); st.current[k] = null; } };
  const clearGrace = useCallback(() => { clearT("gTimer"); st.current.until = null; if (st.current.mounted) setGraceActive(false); }, []);
  const openGrace = useCallback((refresh = true) => {
    if (!st.current.mounted || (!refresh && st.current.until !== null)) return;
    st.current.until = Date.now() + EXPECTED_RESTART_GRACE_MS; setGraceActive(true);
    if (typeof window !== "undefined") { clearT("gTimer"); st.current.gTimer = window.setTimeout(() => { st.current.gTimer = null; st.current.until = null; if (st.current.mounted) setGraceActive(false); }, EXPECTED_RESTART_GRACE_MS); }
  }, []);
  const commitLifecycle = useCallback((next: SystemLifecycleState) => {
    if (!st.current.mounted) return;
    st.current.raw = next; setRawLifecycle(next);
    if (isLifecycleExpectingRestart(next)) openGrace(true);
    else if (next.phase === "recovered" || next.phase === "rolled_back" || next.phase === "idle") clearGrace();
    const toast = resolveRecoveredToast(next, st.current.toastKey);
    if (toast) { st.current.toastKey = toast.key; showToastRef.current(toast.message); }
  }, [openGrace, clearGrace]);
  const applyLifecycle = useCallback((next: SystemLifecycleState) => { st.current.seq += 1; commitLifecycle(next); }, [commitLifecycle]);
  const refreshLifecycle = useCallback(async (overrideTransport?: ConsoleTransport | null) => {
    const t = overrideTransport ?? transportRef.current;
    if (!t?.getSystemLifecycleStatus) return;
    const seq = ++st.current.seq;
    try { const next = await t.getSystemLifecycleStatus(); if (st.current.mounted && seq === st.current.seq) commitLifecycle(next); } catch { /* retry later */ }
  }, [commitLifecycle]);
  const resetStartupRetry = useCallback((dropGrace = false) => { clearT("rTimer"); st.current.attempt = 0; if (dropGrace) clearGrace(); }, [clearGrace]);
  const handleStartupFailure = useCallback((errCode: ConsoleErrorCode | null | undefined, retryAfterMs: number | undefined, hasLoadedWorkbench: boolean, onRetry: () => void): boolean => {
    if (!shouldSuppressStartupGateBlocked({ errorCode: errCode, hasLoadedWorkbench, lifecycle: st.current.raw, liveSyncPhase: machineRef.current.getSnapshot().phase, graceWindowUntilMs: st.current.until })) { resetStartupRetry(true); return false; }
    openGrace(false); st.current.attempt += 1;
    const delayMs = retryAfterMs ?? Math.min(3000, 900 * Math.min(st.current.attempt, 4));
    if (typeof window !== "undefined") { clearT("rTimer"); st.current.rTimer = window.setTimeout(() => { st.current.rTimer = null; if (st.current.mounted) onRetry(); }, delayMs); }
    return true;
  }, [openGrace, resetStartupRetry]);
  useEffect(() => machine.subscribe(s => { if (!st.current.mounted) return; setLiveSyncPhase(s.phase); if (s.phase === "restarting") openGrace(true); else if (s.phase === "connected" && !isLifecycleExpectingRestart(st.current.raw)) clearGrace(); }), [machine, openGrace, clearGrace]);
  useEffect(() => () => { st.current.mounted = false; clearT("gTimer"); clearT("rTimer"); }, []);
  return { rawLifecycle, dismissedRollbackKey, dismissRollback: setDismissedRollbackKey, applyLifecycle, refreshLifecycle, handleStartupFailure, resetStartupRetry, effectiveLifecycle: deriveEffectiveSystemLifecycle({ lifecycle: rawLifecycle, liveSyncPhase, inGraceWindow: graceActive, startupRecovering }) };
}

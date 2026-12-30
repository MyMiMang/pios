import { useEffect, useRef, useState } from "react";
import type {
  CliChannelKind, CompanyEventEnvelope, Identity, RunId, StageCardFrame, StreamFrame, ToolTraceFrame, WorkFrame,
} from "@pios/contracts";
import type { ActiveHostActionsByRun } from "../api/voice-control.ts";
import { isConsoleApiError } from "../api/ipc-errors.ts";
import type { ConsoleTransport, StreamDraft } from "../api/types.ts";
import {
  emitVoiceModeStreamFrame, emitVoiceModeStreamLost, registerVoiceModeTransport,
} from "./useVoiceModeFrames.ts";

export type LiveResyncReason = "boot" | "reconnect" | "gap";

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

interface HostLiveSyncParams {
  readonly transport: ConsoleTransport | null;
  readonly identity: Identity | null;
  readonly initialized: boolean;
  readonly initialCursor: number;
  readonly hasActiveMissions?: boolean;
  readonly onReconcile: (events?: readonly CompanyEventEnvelope[]) => Promise<number>;
  readonly onFullResync?: (reason: LiveResyncReason) => Promise<number>;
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
  readonly onHostActionsChange?: (activeByRun: ActiveHostActionsByRun) => void;
}

export function applyHostActionFrame(
  activeByRun: Map<RunId, Set<string>>,
  frame: StreamFrame,
): boolean {
  if (frame.kind === "host.action") {
    if (frame.phase === "started") {
      let set = activeByRun.get(frame.runId);
      if (!set) {
        set = new Set<string>();
        activeByRun.set(frame.runId, set);
      }
      if (set.has(frame.callId)) return false;
      set.add(frame.callId);
      return true;
    }
    const existing = activeByRun.get(frame.runId);
    if (!existing || !existing.delete(frame.callId)) return false;
    if (existing.size === 0) activeByRun.delete(frame.runId);
    return true;
  }
  if (frame.kind === "settled") {
    return activeByRun.delete(frame.runId);
  }
  return false;
}

export function snapshotHostActions(
  activeByRun: ReadonlyMap<RunId, ReadonlySet<string>>,
): ActiveHostActionsByRun {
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
      key,
      runId: frame.runId,
      attempt: frame.attempt,
      messageId: frame.messageId,
      missionId: frame.missionId,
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
      key,
      runId: frame.runId,
      attempt: frame.attempt,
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

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => { window.setTimeout(resolve, ms); });
}

export function isHeadDecisionFrame(frame: StreamFrame): boolean {
  return frame.kind === "head.decision.changed";
}

export function isSceneTriggerEvent(kind: string): boolean {
  return kind.startsWith("tool.")
    || kind.startsWith("browser.")
    || kind === "tools.policy.changed"
    || kind === "artifact.revision_requested";
}

export function isLearningTriggerEvent(ev: CompanyEventEnvelope): boolean {
  return ev.entityType === "memory"
    || ev.entityType === "proposal"
    || ev.kind === "approval.cancelled"
    || ev.kind.startsWith("rule.")
    || ev.kind.startsWith("memory.")
    || ev.kind.startsWith("evolution.");
}

export function useHostLiveSync({
  transport,
  identity,
  initialized,
  initialCursor,
  hasActiveMissions = false,
  onReconcile,
  onFullResync,
  onRefreshHeartbeats,
  onCliChanged,
  onDriverChanged,
  onRuntimeChanged,
  onHindsightChanged,
  onVoiceAsrChanged,
  onVoiceTtsChanged,
  onVoiceKwsChanged,
  onDesktopChanged,
  onPermissionsChanged,
  onChatApproval,
  onToolTrace,
  onWorkProgress,
  onStageCard,
  onHostActionsChange,
}: HostLiveSyncParams): readonly StreamDraft[] {
  const [streams, setStreams] = useState<readonly StreamDraft[]>([]);
  const reconcileRef = useRef(onReconcile);
  reconcileRef.current = onReconcile;
  const fullResyncRef = useRef(onFullResync);
  fullResyncRef.current = onFullResync;
  const eventCursorRef = useRef(initialCursor);
  const cliChangedRef = useRef(onCliChanged);
  cliChangedRef.current = onCliChanged;
  const driverChangedRef = useRef(onDriverChanged);
  driverChangedRef.current = onDriverChanged;
  const runtimeChangedRef = useRef(onRuntimeChanged);
  runtimeChangedRef.current = onRuntimeChanged;
  const hindsightChangedRef = useRef(onHindsightChanged);
  hindsightChangedRef.current = onHindsightChanged;
  const voiceAsrChangedRef = useRef(onVoiceAsrChanged);
  voiceAsrChangedRef.current = onVoiceAsrChanged;
  const voiceTtsChangedRef = useRef(onVoiceTtsChanged);
  voiceTtsChangedRef.current = onVoiceTtsChanged;
  const voiceKwsChangedRef = useRef(onVoiceKwsChanged);
  voiceKwsChangedRef.current = onVoiceKwsChanged;
  const chatApprovalRef = useRef(onChatApproval);
  chatApprovalRef.current = onChatApproval;
  const toolTraceRef = useRef(onToolTrace);
  toolTraceRef.current = onToolTrace;
  const workProgressRef = useRef(onWorkProgress);
  workProgressRef.current = onWorkProgress;
  const stageCardRef = useRef(onStageCard);
  stageCardRef.current = onStageCard;
  const hostActionsChangeRef = useRef(onHostActionsChange);
  hostActionsChangeRef.current = onHostActionsChange;
  const heartbeatRefreshRef = useRef(onRefreshHeartbeats);
  heartbeatRefreshRef.current = onRefreshHeartbeats;
  const initCursorRef = useRef(initialCursor);
  initCursorRef.current = initialCursor;
  const initializedRef = useRef(initialized);
  initializedRef.current = initialized;

  useEffect(() => registerVoiceModeTransport(transport?.phase3 ?? null), [transport]);

  // Durable company event loop: runs only after company initialization.
  useEffect(() => {
    if (!transport || transport.mode !== "host" || !initialized || !transport.eventsAfter) {
      return;
    }
    const eventsAfter = transport.eventsAfter;
    let cancelled = false;
    // Keep events.after cursor shared with stream recovery so sidecar restarts reset stale cursors.
    eventCursorRef.current = initCursorRef.current;

    async function runEventLoop() {
      while (!cancelled) {
        try {
          let page = await eventsAfter(eventCursorRef.current, LONG_POLL_MS);
          if (cancelled) return;
          const batch: CompanyEventEnvelope[] = [...page.events];
          eventCursorRef.current = page.nextCursor;
          while (page.hasMore && !cancelled) {
            page = await eventsAfter(eventCursorRef.current, 0);
            if (cancelled) return;
            eventCursorRef.current = page.nextCursor;
            batch.push(...page.events);
          }
          if (batch.length > 0 && !cancelled) {
            await reconcileRef.current(batch);
          }
        } catch (err) {
          if (cancelled) return;
          if (isConsoleApiError(err) && err.code === "cursor_expired") {
            try {
              eventCursorRef.current = await reconcileRef.current();
            } catch {
              await sleep(1000);
            }
          } else {
            await sleep(900);
          }
        }
      }
    }

    void runEventLoop();
    return () => {
      cancelled = true;
    };
  }, [transport, identity, initialized]);

  // Lightweight heartbeat & scene refresh while missions are actively running.
  useEffect(() => {
    if (!transport || transport.mode !== "host" || !initialized || !hasActiveMissions) {
      return;
    }
    let inFlight = false;
    const timer = window.setInterval(() => {
      if (inFlight || !heartbeatRefreshRef.current) return;
      inFlight = true;
      void heartbeatRefreshRef.current().finally(() => {
        inFlight = false;
      });
    }, HEARTBEAT_POLL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [transport, identity, initialized, hasActiveMissions]);

  // Ephemeral stream loop: runs in host mode BEFORE and AFTER initialization so cli.changed works during onboarding.
  useEffect(() => {
    if (!transport || transport.mode !== "host" || !transport.streamAfter) {
      setStreams([]);
      hostActionsChangeRef.current?.({});
      return;
    }
    const streamAfter = transport.streamAfter;
    let cancelled = false;

    async function runStreamLoop() {
      let bootId = identity?.bootId;
      let streamCursor = 0;
      let disconnected = false;
      const drafts = new Map<string, StreamDraft>();
      const activeHostActions = new Map<RunId, Set<string>>();

      const flush = () => {
        if (!cancelled) setStreams([...drafts.values()]);
      };
      const flushHostActions = () => {
        if (!cancelled) hostActionsChangeRef.current?.(snapshotHostActions(activeHostActions));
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
          const reconnected = disconnected;
          disconnected = false;
          const bootChanged = Boolean(bootId && page.bootId !== bootId);
          const recoveryReason = classifyStreamRecovery({ bootChanged, reconnected, gap: page.gap });
          if (recoveryReason) {
            emitVoiceModeStreamLost(recoveryReason);
            drafts.clear();
            flush();
            clearHostActions();
            bootId = page.bootId;
            streamCursor = page.nextCursor;
            // Never let an unrelated failed or slow refresh swallow a permission notice.
            void onDesktopChanged?.(bootChanged);
            void onPermissionsChanged?.(bootChanged);
            void chatApprovalRef.current?.();
            await Promise.allSettled([
              cliChangedRef.current?.("all"),
              driverChangedRef.current?.(),
              runtimeChangedRef.current?.(),
              hindsightChangedRef.current?.(),
              voiceAsrChangedRef.current?.(),
              voiceTtsChangedRef.current?.(),
              voiceKwsChangedRef.current?.(),
              (async () => {
                if (!initializedRef.current) return;
                const nextCursor = fullResyncRef.current
                  ? await fullResyncRef.current(recoveryReason)
                  : await reconcileRef.current();
                if (typeof nextCursor === "number" && nextCursor > 0) {
                  eventCursorRef.current = nextCursor;
                }
              })(),
            ]);
            continue;
          }

          bootId = page.bootId;
          streamCursor = page.nextCursor;
          let sawSettled = false;
          let sawHeadDecisionChanged = false;
          let touchedDrafts = false;
          let touchedHostActions = false;
          let sawDriverChanged = false;
          let sawRuntimeChanged = false;
          let sawHindsightChanged = false;
          let sawVoiceAsrChanged = false;
          let sawVoiceTtsChanged = false;
          let sawVoiceKwsChanged = false;
          let sawDesktopChanged = false;
          let sawPermissionsChanged = false;
          let sawChatApproval = false;
          const cliChangedKinds = new Set<CliChannelKind>();

          for (const frame of page.frames) {
            if (frame.kind === "cli.changed") {
              cliChangedKinds.add(frame.channelKind);
              continue;
            }
            if (frame.kind === "driver.changed") {
              sawDriverChanged = true;
              continue;
            }
            if (frame.kind === "runtime.changed") {
              sawRuntimeChanged = true;
              continue;
            }
            // Engine status changes never become chat drafts or bubbles.
            if (frame.kind === "hindsight.changed") {
              sawHindsightChanged = true;
              continue;
            }
            if (frame.kind === "voice.asr.changed") {
              sawVoiceAsrChanged = true;
              continue;
            }
            if (frame.kind === "voice.tts.changed") {
              sawVoiceTtsChanged = true;
              continue;
            }
            if (frame.kind === "voice.kws.changed") {
              sawVoiceKwsChanged = true;
              continue;
            }
            if (frame.kind === "desktop.changed") {
              sawDesktopChanged = true;
              continue;
            }
            if (frame.kind === "permissions.changed") {
              sawPermissionsChanged = true;
              continue;
            }
            if (frame.kind === "chat.approval") {
              sawChatApproval = true;
              continue;
            }
            if (frame.kind === "head.decision.changed") {
              sawHeadDecisionChanged = true;
              continue;
            }
            if (frame.kind === "work.progress") {
              workProgressRef.current?.(frame);
              continue;
            }
            if (frame.kind === "tool.start" || frame.kind === "tool.end") {
              toolTraceRef.current?.(frame);
              continue;
            }
            if (frame.kind === "host.action") {
              if (applyHostActionFrame(activeHostActions, frame)) touchedHostActions = true;
              continue;
            }
            if (frame.kind === "stage.card") {
              stageCardRef.current?.(frame);
              continue;
            }
            if (frame.kind === "voice.mode") {
              emitVoiceModeStreamFrame(page.bootId, frame);
              continue;
            }
            const draftKind = applyDraftStreamFrame(drafts, frame);
            if (draftKind) {
              touchedDrafts = true;
              if (draftKind === "settled") {
                sawSettled = true;
                if (applyHostActionFrame(activeHostActions, frame)) touchedHostActions = true;
              }
            }
          }

          if (sawDesktopChanged) void onDesktopChanged?.();
          if (sawPermissionsChanged) void onPermissionsChanged?.();
          if (sawChatApproval) void chatApprovalRef.current?.();
          if (touchedDrafts) flush();
          if (touchedHostActions) flushHostActions();
          if (cliChangedKinds.size > 0 && !cancelled) {
            const firstKind = cliChangedKinds.size === 1 ? [...cliChangedKinds][0]! : "all";
            try {
              await cliChangedRef.current?.(firstKind);
            } catch {
              // Follow-up poll will recover.
            }
          }
          if (sawDriverChanged && !cancelled) {
            try {
              await driverChangedRef.current?.();
            } catch {
              // Follow-up poll will recover.
            }
          }
          if (sawRuntimeChanged && !cancelled) {
            try {
              await runtimeChangedRef.current?.();
            } catch {
              // Follow-up poll will recover.
            }
          }
          if (sawHindsightChanged && !cancelled) {
            try {
              await hindsightChangedRef.current?.();
            } catch {
              // Follow-up poll will recover.
            }
          }
          if (sawVoiceAsrChanged && !cancelled) {
            try {
              await voiceAsrChangedRef.current?.();
            } catch {
              // Follow-up poll will recover.
            }
          }
          if (sawVoiceTtsChanged && !cancelled) {
            try {
              await voiceTtsChangedRef.current?.();
            } catch {
              // Follow-up poll will recover.
            }
          }
          if (sawVoiceKwsChanged && !cancelled) {
            try {
              await voiceKwsChangedRef.current?.();
            } catch {
              // Follow-up poll will recover.
            }
          }
          if ((sawSettled || sawHeadDecisionChanged) && initializedRef.current && !cancelled) {
            try {
              await reconcileRef.current();
            } catch {
              // Event loop will also reconcile.
            }
          }
        } catch {
          if (cancelled) return;
          disconnected = true;
          emitVoiceModeStreamLost("disconnected");
          clearHostActions();
          await sleep(900);
        }
      }
    }

    void runStreamLoop();
    return () => {
      cancelled = true;
      setStreams([]);
      hostActionsChangeRef.current?.({});
    };
  }, [transport, identity, onPermissionsChanged, onDesktopChanged]);

  return streams;
}

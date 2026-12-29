import { useEffect, useRef, useState } from "react";
import type { RunId, SegmentId, VoiceModeFrame, VoiceModeScope } from "@pios/contracts";
import type { Phase3Transport } from "../api/phase3-types.ts";

export type VoiceModeStreamLostReason = "boot" | "reconnect" | "gap" | "disconnected";

export type VoiceModeStreamEvent =
  | { readonly kind: "frame"; readonly bootId: string; readonly frame: VoiceModeFrame }
  | { readonly kind: "lost"; readonly reason: VoiceModeStreamLostReason };

export interface VoiceModeBindingExpectation {
  readonly bootId: string | null;
  readonly scope: VoiceModeScope | null;
  readonly segmentId: SegmentId | null;
  readonly utteranceId: string | null;
  readonly boundRun: Readonly<{ runId: RunId; attempt: number }> | null;
}

export interface VoiceModeProjectionState {
  readonly bootId: string | null;
  readonly lastSeq: number;
  readonly frame: VoiceModeFrame | null;
}

export interface VoiceModeProjectionResult {
  readonly accepted: boolean;
  readonly state: VoiceModeProjectionState;
}

export type VoiceModeStreamSubscriber = (listener: (event: VoiceModeStreamEvent) => void) => () => void;

export type VoiceModeTriggerAction = "toggle" | "start";

let activeTransport: Phase3Transport | null = null;
let voiceModeActive = false;
let pendingTrigger: { readonly action: VoiceModeTriggerAction; readonly expiresAt: number } | null = null;
const transportListeners = new Set<(transport: Phase3Transport | null) => void>();
const streamListeners = new Set<(event: VoiceModeStreamEvent) => void>();
const activeListeners = new Set<(active: boolean) => void>();
const triggerListeners = new Set<(action: VoiceModeTriggerAction) => void>();

export function publishVoiceModeActive(active: boolean): void {
  if (voiceModeActive === active) return;
  voiceModeActive = active;
  for (const fn of activeListeners) fn(active);
}

export function isVoiceModeCurrentlyActive(): boolean {
  return voiceModeActive;
}

export function subscribeVoiceModeActive(listener: (active: boolean) => void): () => void {
  activeListeners.add(listener);
  return () => { activeListeners.delete(listener); };
}

export function requestVoiceModeTrigger(action: VoiceModeTriggerAction): boolean {
  if (triggerListeners.size > 0) {
    for (const fn of triggerListeners) fn(action);
    return true;
  }
  pendingTrigger = { action, expiresAt: Date.now() + 3000 };
  return false;
}

export function subscribeVoiceModeTrigger(listener: (action: VoiceModeTriggerAction) => void): () => void {
  triggerListeners.add(listener);
  if (pendingTrigger && pendingTrigger.expiresAt >= Date.now()) {
    const { action } = pendingTrigger;
    pendingTrigger = null;
    listener(action);
  }
  return () => { triggerListeners.delete(listener); };
}

export function registerVoiceModeTransport(transport: Phase3Transport | null): () => void {
  activeTransport = transport;
  for (const fn of transportListeners) fn(activeTransport);
  return () => {
    if (activeTransport === transport) {
      activeTransport = null;
      for (const fn of transportListeners) fn(null);
    }
  };
}

export function getActiveVoiceModeTransport(): Phase3Transport | null {
  return activeTransport;
}

export function subscribeVoiceModeTransport(
  listener: (transport: Phase3Transport | null) => void,
): () => void {
  transportListeners.add(listener);
  return () => { transportListeners.delete(listener); };
}

export function emitVoiceModeStreamFrame(bootId: string, frame: VoiceModeFrame): void {
  const event: VoiceModeStreamEvent = { kind: "frame", bootId, frame };
  for (const fn of streamListeners) fn(event);
}

export function emitVoiceModeStreamLost(reason: VoiceModeStreamLostReason): void {
  const event: VoiceModeStreamEvent = { kind: "lost", reason };
  for (const fn of streamListeners) fn(event);
}

export function subscribeVoiceModeStream(
  listener: (event: VoiceModeStreamEvent) => void,
): () => void {
  streamListeners.add(listener);
  return () => { streamListeners.delete(listener); };
}

export function resetVoiceModeBridgeForTests(): void {
  activeTransport = null;
  voiceModeActive = false;
  pendingTrigger = null;
  transportListeners.clear();
  streamListeners.clear();
  activeListeners.clear();
  triggerListeners.clear();
}

export function createVoiceModeProjectionState(bootId: string | null = null): VoiceModeProjectionState {
  return { bootId, lastSeq: 0, frame: null };
}

function isLegalPhaseTransition(
  prev: VoiceModeFrame | null,
  next: VoiceModeFrame,
): boolean {
  if (!prev) return true;
  if (prev.phase === "ended") return false;
  if (prev.phase === "stopping") return next.phase === "stopping" || next.phase === "ended";
  return true;
}

export function applyVoiceModeFrame(
  state: VoiceModeProjectionState,
  bootId: string,
  frame: VoiceModeFrame,
  expected: VoiceModeBindingExpectation,
): VoiceModeProjectionResult {
  if (!expected.scope || !expected.segmentId) return { accepted: false, state };
  if (expected.bootId !== null && bootId !== expected.bootId) return { accepted: false, state };
  if (state.bootId !== null && bootId !== state.bootId) return { accepted: false, state };
  if (frame.modeId !== expected.scope.modeId || frame.generation !== expected.scope.generation) {
    return { accepted: false, state };
  }
  if (frame.segmentId !== expected.segmentId) return { accepted: false, state };
  if (frame.seq <= state.lastSeq) return { accepted: false, state };
  if (!isLegalPhaseTransition(state.frame, frame)) return { accepted: false, state };

  const isModeShutdown = frame.phase === "stopping" || frame.phase === "ended";
  if (!isModeShutdown && expected.utteranceId !== null && frame.utteranceId !== null && frame.utteranceId !== expected.utteranceId) {
    return { accepted: false, state };
  }
  if (
    !isModeShutdown
    && expected.boundRun !== null
    && frame.runId !== null
    && (frame.runId !== expected.boundRun.runId || frame.attempt !== expected.boundRun.attempt)
  ) {
    return { accepted: false, state };
  }

  return {
    accepted: true,
    state: { bootId, lastSeq: frame.seq, frame },
  };
}

export function useVoiceModeTransport(override?: Phase3Transport | null): Phase3Transport | null {
  const [live, setLive] = useState<Phase3Transport | null>(() => getActiveVoiceModeTransport());
  useEffect(() => {
    if (override !== undefined) return;
    setLive(getActiveVoiceModeTransport());
    return subscribeVoiceModeTransport(setLive);
  }, [override]);
  return override !== undefined ? override : live;
}

export interface UseVoiceModeFramesParams {
  readonly expected: VoiceModeBindingExpectation;
  readonly active: boolean;
  readonly subscriber?: VoiceModeStreamSubscriber | undefined;
  readonly onFrame?: ((frame: VoiceModeFrame) => void) | undefined;
  readonly onStreamLost?: ((reason: VoiceModeStreamLostReason) => void) | undefined;
}

export function useVoiceModeFrames({
  expected,
  active,
  subscriber = subscribeVoiceModeStream,
  onFrame,
  onStreamLost,
}: UseVoiceModeFramesParams): VoiceModeFrame | null {
  const [frame, setFrame] = useState<VoiceModeFrame | null>(null);
  const stateRef = useRef<VoiceModeProjectionState>(createVoiceModeProjectionState(expected.bootId));
  const expectedRef = useRef(expected);
  const onFrameRef = useRef(onFrame);
  const onLostRef = useRef(onStreamLost);

  expectedRef.current = expected;
  onFrameRef.current = onFrame;
  onLostRef.current = onStreamLost;

  const scopeKey = expected.scope ? `${expected.bootId ?? ""}:${expected.scope.modeId}:${expected.scope.generation}` : "";

  useEffect(() => {
    stateRef.current = createVoiceModeProjectionState(expected.bootId);
    setFrame(null);
  }, [scopeKey, expected.bootId]);

  useEffect(() => {
    if (!active) return;
    return subscriber(event => {
      if (event.kind === "lost") {
        onLostRef.current?.(event.reason);
        return;
      }
      const res = applyVoiceModeFrame(stateRef.current, event.bootId, event.frame, expectedRef.current);
      if (!res.accepted) return;
      stateRef.current = res.state;
      setFrame(res.state.frame);
      if (res.state.frame) onFrameRef.current?.(res.state.frame);
    });
  }, [active, subscriber]);

  return frame;
}

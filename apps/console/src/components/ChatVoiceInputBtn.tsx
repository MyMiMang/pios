import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RunId, SegmentId } from "@pios/contracts";
import { normalizeAudioMime } from "../api/chat-format.ts";
import {
  computePcmRms,
  createVoicePauseDetectorState,
  deriveVoiceControlPhase,
  evaluateVoiceAutoSendGate,
  formatMicError,
  isVoiceCancelCommand,
  resolveVoiceReadiness,
  shouldAcceptVoiceTransaction,
  stepVoicePauseDetector,
  VOICE_VAD_CONFIG,
  type ActiveHostActionsByRun,
  type VoiceControlPhase,
  type VoiceMicErrorInfo,
  type VoiceSendMode,
} from "../api/voice-control.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { MicIcon, StopIcon } from "./Icons.tsx";
import type { VoiceControlBarProps } from "./VoiceControlBar.tsx";

export interface LatestAssistantReply {
  readonly id: string;
  readonly text: string;
}

export interface UseVoiceControlControllerParams {
  readonly phase3: Phase3Actions;
  readonly piSession: PiSessionActions;
  readonly currentSegmentId?: SegmentId | null | undefined;
  readonly activeChatRunId: RunId | null;
  readonly activeHostActions?: ActiveHostActionsByRun | null | undefined;
  readonly hasUnsentDraft: boolean;
  readonly hasPendingApproval: boolean;
  readonly hostControlDisabled: boolean;
  readonly latestAssistantReply?: LatestAssistantReply | null | undefined;
  readonly onDirectSend: (text: string) => Promise<boolean>;
  readonly onAppendDraft: (text: string) => void;
  readonly onShowToast: (msg: string) => void;
  readonly onOpenVoiceSettings?: (() => void) | undefined;
  readonly onOpenPermissionsSettings?: (() => void) | undefined;
}

export interface ChatVoiceInputBtnProps {
  readonly phase: VoiceControlPhase;
  readonly disabled?: boolean | undefined;
  readonly onClick: () => void;
}

interface PreviewDraft {
  readonly text: string;
  readonly generation: number;
  readonly segmentId: SegmentId | null;
  readonly autoDisarmed: boolean;
}

const PREFERRED_MIMES = ["audio/webm", "audio/mp4", "audio/ogg"] as const;

function bufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return btoa(parts.join(""));
}

function nowMono(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

function isDocumentInactive(): boolean {
  if (typeof document === "undefined") return false;
  return document.hidden || (typeof document.hasFocus === "function" && !document.hasFocus());
}

function stopMediaTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try { track.stop(); } catch { /* ignore */ }
  }
}

function startLocalVad(
  stream: MediaStream,
  isCurrent: () => boolean,
  onDecision: (decision: "finish" | "discard_silent") => void,
): { readonly ctx: AudioContext; readonly source: MediaStreamAudioSourceNode; readonly timer: number } | null {
  if (typeof window === "undefined") return null;
  const AudioCtxCtor = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (typeof AudioCtxCtor !== "function") return null;
  try {
    const ctx = new AudioCtxCtor();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let vadState = createVoicePauseDetectorState();
    let lastTick = nowMono();
    const timer = window.setInterval(() => {
      if (!isCurrent()) return;
      const now = nowMono();
      const dt = Math.max(1, now - lastTick);
      lastTick = now;
      analyser.getFloatTimeDomainData(samples);
      const step = stepVoicePauseDetector(vadState, computePcmRms(samples), dt);
      vadState = step.state;
      if (step.decision !== "continue") onDecision(step.decision);
    }, VOICE_VAD_CONFIG.sampleIntervalMs);
    return { ctx, source, timer };
  } catch {
    return null;
  }
}

export function useVoiceControlController({
  phase3,
  piSession,
  currentSegmentId = null,
  activeChatRunId,
  activeHostActions = null,
  hasUnsentDraft,
  hasPendingApproval,
  hostControlDisabled,
  latestAssistantReply = null,
  onDirectSend,
  onAppendDraft,
  onShowToast,
  onOpenVoiceSettings,
  onOpenPermissionsSettings,
}: UseVoiceControlControllerParams) {
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [micError, setMicError] = useState<VoiceMicErrorInfo | null>(null);
  const [capturePhase, setCapturePhase] = useState<"idle" | "listening" | "transcribing">("idle");
  const [stopSubRound, setStopSubRound] = useState(false);
  const [preview, setPreview] = useState<PreviewDraft | null>(null);
  const [sendMode, setSendMode] = useState<VoiceSendMode>("auto");
  const [countdownRemainingMs, setCountdownRemainingMs] = useState<number>(VOICE_VAD_CONFIG.countdownMs);
  const [pageInactive, setPageInactive] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [boundRunId, setBoundRunId] = useState<RunId | null>(null);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [hasUsedVoice, setHasUsedVoice] = useState(false);

  const generationRef = useRef(0);
  const cancelledGenRef = useRef(0);
  const committedGenRef = useRef(0);
  const submittingRef = useRef(false);
  const pendingRunBindRef = useRef(false);
  const pendingStopLatchRef = useRef(false);
  const activeSegmentRef = useRef<SegmentId | null>(currentSegmentId);
  const activeRunIdRef = useRef<RunId | null>(activeChatRunId);
  const boundRunIdRef = useRef<RunId | null>(boundRunId);
  const stopSubRoundRef = useRef(false);
  const discardOnStopRef = useRef(false);
  const unmountedRef = useRef(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const maxTimerRef = useRef<number | null>(null);
  const vadTimerRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);

  const baselineReplyIdRef = useRef<string | null>(null);
  const awaitingReplySpeakRef = useRef(false);
  const lastSpokenReplyIdRef = useRef<string | null>(null);

  activeSegmentRef.current = currentSegmentId;
  activeRunIdRef.current = activeChatRunId;
  boundRunIdRef.current = boundRunId;

  const readiness = useMemo(() => resolveVoiceReadiness(phase3.voiceConfig, false), [phase3.voiceConfig]);
  const ttsAvailable = Boolean(phase3.voiceConfig?.enabled && phase3.voiceConfig.ttsMode !== "off");
  const speaking = Boolean(
    phase3.speakingId && lastSpokenReplyIdRef.current && phase3.speakingId === lastSpokenReplyIdRef.current,
  );

  const isTxValid = useCallback((gen: number, seg: SegmentId | null, checkHidden = true) => shouldAcceptVoiceTransaction({
    expectedGeneration: gen,
    currentGeneration: generationRef.current,
    expectedSegmentId: seg,
    currentSegmentId: activeSegmentRef.current,
    cancelled: cancelledGenRef.current >= gen,
    pageInactive: checkHidden && typeof document !== "undefined" && document.hidden,
  }), []);

  const stopAudioSafely = useCallback((notifyHost: boolean) => {
    if (typeof phase3.stopAudio === "function") phase3.stopAudio(notifyHost);
  }, [phase3]);

  const releaseCaptureResources = useCallback(() => {
    if (maxTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(maxTimerRef.current);
      maxTimerRef.current = null;
    }
    if (vadTimerRef.current !== null && typeof window !== "undefined") {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    if (sourceNodeRef.current) {
      try { sourceNodeRef.current.disconnect(); } catch { /* ignore */ }
      sourceNodeRef.current = null;
    }
    if (audioCtxRef.current) {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      void ctx.close().catch(() => {});
    }
    stopMediaTracks(streamRef.current);
    streamRef.current = null;
    recorderRef.current = null;
    chunksRef.current = [];
  }, []);

  const resetCaptureState = useCallback(() => {
    setCapturePhase("idle");
    setStopSubRound(false);
    stopSubRoundRef.current = false;
  }, []);

  const stopRecorderNow = useCallback((discard: boolean) => {
    discardOnStopRef.current = discard;
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") {
      try { rec.stop(); return; } catch { /* fall through to immediate cleanup */ }
    }
    releaseCaptureResources();
    resetCaptureState();
  }, [releaseCaptureResources, resetCaptureState]);

  const abortRun = useCallback(async (targetRunId: RunId | null) => {
    awaitingReplySpeakRef.current = false;
    stopAudioSafely(true);
    if (submittingRef.current && !targetRunId) {
      pendingStopLatchRef.current = true;
      setStopping(true);
      return;
    }
    if (!targetRunId) return;
    setStopping(true);
    try {
      await piSession.abortActiveRun(targetRunId);
    } finally {
      if (!unmountedRef.current) {
        setStopping(false);
        setBoundRunId(prev => (prev === targetRunId ? null : prev));
        pendingRunBindRef.current = false;
        pendingStopLatchRef.current = false;
      }
    }
  }, [piSession, stopAudioSafely]);

  const invalidatePendingInput = useCallback((clearNotice = true) => {
    generationRef.current += 1;
    cancelledGenRef.current = generationRef.current;
    stopRecorderNow(true);
    setPreview(null);
    setCountdownRemainingMs(VOICE_VAD_CONFIG.countdownMs);
    if (clearNotice) {
      setSetupNeeded(false);
      setMicError(null);
    }
  }, [stopRecorderNow]);

  const handleStop = useCallback(() => {
    invalidatePendingInput(true);
    awaitingReplySpeakRef.current = false;
    stopAudioSafely(true);
    if (boundRunIdRef.current || submittingRef.current) void abortRun(boundRunIdRef.current);
  }, [invalidatePendingInput, stopAudioSafely, abortRun]);

  const commitVoiceSend = useCallback((draft: PreviewDraft) => {
    const clean = draft.text.trim();
    if (!clean || submittingRef.current || committedGenRef.current === draft.generation) return;
    if (!isTxValid(draft.generation, draft.segmentId, false)) return;

    committedGenRef.current = draft.generation;
    submittingRef.current = true;
    pendingRunBindRef.current = true;
    pendingStopLatchRef.current = false;
    baselineReplyIdRef.current = latestAssistantReply?.id ?? null;
    awaitingReplySpeakRef.current = autoSpeak && ttsAvailable;
    setHasUsedVoice(true);
    setPreview(null);
    setSubmitting(true);
    setStopping(false);

    void onDirectSend(clean)
      .then(ok => {
        if (unmountedRef.current) return;
        submittingRef.current = false;
        setSubmitting(false);
        if (!ok) {
          pendingRunBindRef.current = false;
          pendingStopLatchRef.current = false;
          awaitingReplySpeakRef.current = false;
          setStopping(false);
          return;
        }
        const liveRun = activeRunIdRef.current;
        if (liveRun) {
          pendingRunBindRef.current = false;
          if (pendingStopLatchRef.current) {
            pendingStopLatchRef.current = false;
            void abortRun(liveRun);
          } else {
            setBoundRunId(liveRun);
          }
        }
      })
      .catch(() => {
        if (unmountedRef.current) return;
        submittingRef.current = false;
        pendingRunBindRef.current = false;
        pendingStopLatchRef.current = false;
        awaitingReplySpeakRef.current = false;
        setSubmitting(false);
        setStopping(false);
      });
  }, [isTxValid, latestAssistantReply?.id, autoSpeak, ttsAvailable, onDirectSend, abortRun]);

  const startCapture = useCallback(async (opts: { readonly stopSubRound: boolean }) => {
    if (capturePhase !== "idle") return;
    if (readiness.state === "loading") {
      if (typeof phase3.refreshVoiceConfig === "function") void phase3.refreshVoiceConfig();
      onShowToast("正在读取语音设置，请稍等片刻再试。");
      return;
    }
    if (readiness.state !== "ready") {
      setMicError(null);
      setSetupNeeded(true);
      return;
    }
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setSetupNeeded(false);
      setMicError(formatMicError({ name: "NotSupportedError" }));
      return;
    }

    if (opts.stopSubRound) stopAudioSafely(true);
    else setPreview(null);
    setSetupNeeded(false);
    setMicError(null);

    generationRef.current += 1;
    const gen = generationRef.current;
    const capturedSegment = activeSegmentRef.current;
    const capturedRunId = boundRunIdRef.current ?? activeRunIdRef.current;
    stopSubRoundRef.current = opts.stopSubRound;
    discardOnStopRef.current = false;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (unmountedRef.current || generationRef.current !== gen) return;
      releaseCaptureResources();
      resetCaptureState();
      setMicError(formatMicError(err));
      return;
    }

    if (unmountedRef.current || generationRef.current !== gen || activeSegmentRef.current !== capturedSegment || isDocumentInactive()) {
      stopMediaTracks(stream);
      return;
    }

    try {
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType = PREFERRED_MIMES.find(m => MediaRecorder.isTypeSupported(m));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = ev => { if (ev.data.size > 0) chunksRef.current.push(ev.data); };
      recorder.onerror = () => {
        releaseCaptureResources();
        if (unmountedRef.current || generationRef.current !== gen) return;
        resetCaptureState();
        onShowToast("录音过程出现异常，请重试。");
      };
      recorder.onstop = () => {
        const parts = chunksRef.current.slice();
        const shouldDiscard = discardOnStopRef.current;
        const isStopRound = stopSubRoundRef.current;
        const resolvedMime = normalizeAudioMime(recorder.mimeType || mimeType || "audio/webm");
        releaseCaptureResources();

        if (unmountedRef.current || shouldDiscard || parts.length === 0 || !isTxValid(gen, capturedSegment)) {
          if (!unmountedRef.current && generationRef.current === gen) resetCaptureState();
          return;
        }

        setCapturePhase("transcribing");
        void new Blob(parts, { type: resolvedMime }).arrayBuffer()
          .then(buf => (unmountedRef.current || !isTxValid(gen, capturedSegment)
            ? null
            : phase3.transcribeAudio(bufferToBase64(buf), resolvedMime)))
          .then(spoken => {
            if (unmountedRef.current || generationRef.current !== gen) return;
            resetCaptureState();
            if (!isTxValid(gen, capturedSegment)) return;
            const clean = spoken?.trim() ?? "";
            if (!clean) return;

            if (isVoiceCancelCommand(clean)) {
              const liveTarget = capturedRunId
                && (boundRunIdRef.current === capturedRunId || activeRunIdRef.current === capturedRunId)
                ? capturedRunId
                : null;
              if (liveTarget || submittingRef.current) {
                void abortRun(liveTarget);
                onShowToast("收到停止口令，正在停止当前操作");
              } else {
                stopAudioSafely(true);
                onShowToast("已取消本次语音指令");
              }
              return;
            }
            if (isStopRound) {
              onShowToast("运行中「说停止」只响应「停止」「取消」等口令，未发送该内容");
              return;
            }
            setPageInactive(isDocumentInactive());
            setCountdownRemainingMs(VOICE_VAD_CONFIG.countdownMs);
            setPreview({ text: clean, generation: gen, segmentId: capturedSegment, autoDisarmed: false });
          })
          .catch(() => {
            if (!unmountedRef.current && generationRef.current === gen) resetCaptureState();
          });
      };

      recorder.start();
      setStopSubRound(opts.stopSubRound);
      setCapturePhase("listening");

      if (typeof window !== "undefined") {
        maxTimerRef.current = window.setTimeout(() => {
          if (generationRef.current === gen) stopRecorderNow(false);
        }, VOICE_VAD_CONFIG.maxRecordMs);

        const vad = startLocalVad(stream, () => generationRef.current === gen, decision => {
          if (decision === "finish") {
            stopRecorderNow(false);
          } else {
            stopRecorderNow(true);
            onShowToast("未检测到清晰说话声，已自动结束");
          }
        });
        if (vad) {
          audioCtxRef.current = vad.ctx;
          sourceNodeRef.current = vad.source;
          vadTimerRef.current = vad.timer;
        }
      }
    } catch (err) {
      releaseCaptureResources();
      resetCaptureState();
      setMicError(formatMicError(err));
    }
  }, [
    capturePhase, readiness.state, phase3, onShowToast, stopAudioSafely,
    releaseCaptureResources, resetCaptureState, stopRecorderNow, isTxValid, abortRun,
  ]);

  // Unmount cleanup: immediately stop recorder, audio context, timers & tracks.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      generationRef.current += 1;
      cancelledGenRef.current = generationRef.current;
      discardOnStopRef.current = true;
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        try { recorderRef.current.stop(); } catch { /* ignore */ }
      }
      releaseCaptureResources();
    };
  }, [releaseCaptureResources]);

  // Topic/segment switch cancels pending input and detaches bound run from previous topic.
  const prevSegmentRef = useRef<SegmentId | null>(currentSegmentId);
  useEffect(() => {
    if (prevSegmentRef.current === currentSegmentId) return;
    prevSegmentRef.current = currentSegmentId;
    invalidatePendingInput(false);
    pendingRunBindRef.current = false;
    pendingStopLatchRef.current = false;
    awaitingReplySpeakRef.current = false;
    setBoundRunId(null);
    setStopping(false);
  }, [currentSegmentId, invalidatePendingInput]);

  // Stop pending input if voice config becomes unready mid-round.
  useEffect(() => {
    if (readiness.state === "ready") { setSetupNeeded(false); return; }
    if (capturePhase !== "idle" || preview !== null) {
      invalidatePendingInput(false);
      if (readiness.state !== "loading") setSetupNeeded(true);
    }
  }, [readiness.state, capturePhase, preview, invalidatePendingInput]);

  // Bind runId once activeChatRunId appears after a voice submission, and clear when settled.
  useEffect(() => {
    if (activeChatRunId && (pendingRunBindRef.current || submittingRef.current) && !boundRunId) {
      pendingRunBindRef.current = false;
      if (pendingStopLatchRef.current) {
        pendingStopLatchRef.current = false;
        void piSession.abortActiveRun(activeChatRunId).finally(() => {
          if (!unmountedRef.current) setStopping(false);
        });
        return;
      }
      setBoundRunId(activeChatRunId);
      return;
    }
    if (boundRunId && activeChatRunId !== boundRunId) {
      setBoundRunId(null);
      setStopping(false);
    }
  }, [activeChatRunId, boundRunId, piSession]);

  // Auto-speak final public reply once when enabled for this round.
  useEffect(() => {
    if (!awaitingReplySpeakRef.current || !autoSpeak || !ttsAvailable) return;
    if (submitting || boundRunId || activeChatRunId || !latestAssistantReply) return;
    if (latestAssistantReply.id === baselineReplyIdRef.current || latestAssistantReply.id === lastSpokenReplyIdRef.current) return;
    awaitingReplySpeakRef.current = false;
    lastSpokenReplyIdRef.current = latestAssistantReply.id;
    if (typeof phase3.speakText === "function") {
      void phase3.speakText(latestAssistantReply.text, latestAssistantReply.id);
    }
  }, [autoSpeak, ttsAvailable, submitting, boundRunId, activeChatRunId, latestAssistantReply, phase3]);

  // Block auto-send / discard capture on visibilitychange, blur, or Escape (respecting IME).
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const handleInactive = () => {
      setPageInactive(true);
      setPreview(cur => (cur ? { ...cur, autoDisarmed: true } : cur));
      if (capturePhase === "listening" || capturePhase === "transcribing") invalidatePendingInput(false);
    };
    const handleFocus = () => { setPageInactive(document.hidden); };
    const handleVis = () => { if (document.hidden) handleInactive(); else setPageInactive(false); };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      if (capturePhase !== "idle" || preview !== null || setupNeeded || micError !== null) invalidatePendingInput(true);
    };
    window.addEventListener("blur", handleInactive);
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVis);
    document.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("blur", handleInactive);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVis);
      document.removeEventListener("keydown", handleKey);
    };
  }, [capturePhase, preview, setupNeeded, micError, invalidatePendingInput]);

  const gate = useMemo(() => evaluateVoiceAutoSendGate({
    sendMode,
    hasUnsentDraft,
    hasOtherActiveRun: Boolean(activeChatRunId),
    hasPendingApproval,
    routeChanged: preview !== null && preview.segmentId !== currentSegmentId,
    pageInactive,
  }), [sendMode, hasUnsentDraft, activeChatRunId, hasPendingApproval, preview, currentSegmentId, pageInactive]);

  const autoSendPaused = Boolean(preview && (preview.autoDisarmed || !gate.allowAutoSend));
  const autoSendPauseReason = preview?.autoDisarmed
    ? "当前预览需手动点击「立即发送」，下一轮恢复自动发送"
    : gate.reason;

  // Monotonic 2000ms countdown timer for auto-send preview.
  useEffect(() => {
    if (!preview || autoSendPaused || typeof window === "undefined") return;
    const deadline = nowMono() + VOICE_VAD_CONFIG.countdownMs;
    setCountdownRemainingMs(VOICE_VAD_CONFIG.countdownMs);
    const id = window.setInterval(() => {
      const rem = Math.max(0, deadline - nowMono());
      setCountdownRemainingMs(rem);
      if (rem <= 0) {
        window.clearInterval(id);
        commitVoiceSend(preview);
      }
    }, 40);
    return () => { window.clearInterval(id); };
  }, [preview, autoSendPaused, commitVoiceSend]);

  const phase = useMemo(() => deriveVoiceControlPhase({
    setupNeeded,
    micError: micError !== null,
    capturePhase,
    hasCountdownPreview: preview !== null,
    submitting,
    boundRunId,
    hasPendingApproval,
    activeHostActions,
    speaking,
  }), [setupNeeded, micError, capturePhase, preview, submitting, boundRunId, hasPendingApproval, activeHostActions, speaking]);

  const handleToggleSendMode = useCallback(() => {
    setSendMode(prev => {
      setPreview(cur => (cur ? { ...cur, autoDisarmed: true } : cur));
      return prev === "auto" ? "confirm" : "auto";
    });
  }, []);

  const handleEditDraft = useCallback(() => {
    if (!preview) return;
    const spoken = preview.text;
    invalidatePendingInput(true);
    onAppendDraft(spoken);
  }, [preview, invalidatePendingInput, onAppendDraft]);

  const handleMainButtonClick = useCallback(() => {
    if (phase === "idle") { void startCapture({ stopSubRound: false }); return; }
    if (phase === "setup_needed") {
      setSetupNeeded(false);
      if (readiness.state === "ready") void startCapture({ stopSubRound: false });
      return;
    }
    if (phase === "mic_error") { setMicError(null); return; }
    handleStop();
  }, [phase, readiness.state, startCapture, handleStop]);

  const barProps: VoiceControlBarProps = {
    phase,
    readiness,
    micError,
    previewText: preview?.text ?? "",
    sendMode,
    countdownRemainingMs,
    autoSendPaused,
    autoSendPauseReason,
    stopSubRound,
    stopping,
    submitting,
    hasPendingApproval,
    hostControlDisabled,
    ttsAvailable,
    autoSpeak,
    firstUseNotice: !hasUsedVoice && (phase === "listening" || phase === "countdown"),
    canSayStop: readiness.state === "ready" && capturePhase === "idle" && (boundRunId !== null || speaking),
    onFinishRecording: () => stopRecorderNow(false),
    onStop: handleStop,
    onSendNow: () => { if (preview) commitVoiceSend(preview); },
    onEditDraft: handleEditDraft,
    onToggleSendMode: handleToggleSendMode,
    onToggleAutoSpeak: () => setAutoSpeak(prev => !prev),
    onStartStopVoice: () => { void startCapture({ stopSubRound: true }); },
    onRetryMic: () => { setMicError(null); void startCapture({ stopSubRound: false }); },
    onDismiss: () => { setSetupNeeded(false); setMicError(null); },
    onOpenVoiceSettings,
    onOpenPermissionsSettings,
  };

  return { phase, barProps, buttonProps: { phase, disabled: stopping, onClick: handleMainButtonClick } };
}

function resolveButtonLabel(phase: VoiceControlPhase): string {
  switch (phase) {
    case "listening": case "transcribing": case "thinking": case "acting": case "speaking": return "停止语音操控";
    case "countdown": return "取消语音发送";
    case "setup_needed": case "mic_error": return "关闭语音提示";
    case "idle": return "语音操控";
  }
}

export function ChatVoiceInputBtn({ phase, disabled = false, onClick }: ChatVoiceInputBtnProps) {
  const isActiveStop = phase !== "idle" && phase !== "setup_needed" && phase !== "mic_error";
  const cls = phase === "listening"
    ? "icon-action is-recording"
    : phase !== "idle" ? "icon-action is-voice-active" : "icon-action";

  return (
    <button
      type="button"
      id="btn-chat-voice-input"
      className={cls}
      data-voice-control-trigger="true"
      data-voice-phase={phase}
      disabled={disabled}
      aria-pressed={isActiveStop}
      aria-label={resolveButtonLabel(phase)}
      onClick={onClick}
    >
      {isActiveStop ? <><StopIcon /> 停止</> : <><MicIcon /> 语音操控</>}
    </button>
  );
}

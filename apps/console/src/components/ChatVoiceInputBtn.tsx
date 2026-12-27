import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RunId, SegmentId, VoiceModeStopWhy } from "@pios/contracts";
import { normalizeAudioMime } from "../api/chat-format.ts";
import { arrayBufferToBase64 } from "../api/voice-mode-audio.ts";
import { createVoiceModeClient } from "../api/voice-mode-client.ts";
import {
  deriveVoiceControlPhase, evaluateVoiceAutoSendGate, formatMicError, formatVoiceTranscribeError,
  isVoiceCancelCommand, resolveVoiceReadiness, shouldAcceptVoiceTransaction, VOICE_VAD_CONFIG,
  type ActiveHostActionsByRun, type VoiceMicErrorInfo, type VoiceSendMode,
} from "../api/voice-control.ts";
import {
  startLocalVad, startSingleLocalVoiceCapture, type SingleLocalVoiceCaptureHandle,
} from "../api/voice-single-local.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { useContinuousVoiceMode } from "../state/useContinuousVoiceMode.ts";
import { useVoiceModeTransport } from "../state/useVoiceModeFrames.ts";
import type { VoiceEntryMode } from "../state/voice-mode-prefs.ts";
import type { VoiceControlBarProps } from "./VoiceControlBar.tsx";
import { ChatVoiceInputBtn, type ChatVoiceInputBtnProps } from "./voice-mode-trigger.tsx";

export { ChatVoiceInputBtn, type ChatVoiceInputBtnProps };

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
  readonly hasAttachments?: boolean | undefined;
  readonly hasPendingApproval: boolean;
  readonly hostControlDisabled: boolean;
  readonly latestAssistantReply?: LatestAssistantReply | null | undefined;
  readonly onDirectSend: (text: string) => Promise<boolean>;
  readonly onAppendDraft: (text: string) => void;
  readonly onShowToast: (msg: string) => void;
  readonly onOpenVoiceSettings?: (() => void) | undefined;
  readonly onOpenPermissionsSettings?: (() => void) | undefined;
}

interface PreviewDraft {
  readonly text: string;
  readonly generation: number;
  readonly segmentId: SegmentId | null;
  readonly autoDisarmed: boolean;
}

const PREFERRED_MIMES = ["audio/webm", "audio/mp4", "audio/ogg"] as const;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const bufferToBase64 = arrayBufferToBase64;

const nowMono = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();

const isDocumentInactive = (): boolean =>
  typeof document !== "undefined" && (document.hidden || (typeof document.hasFocus === "function" && !document.hasFocus()));

function stopMediaTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) { try { track.stop(); } catch { /* ignore */ } }
}

export function useVoiceControlController({
  phase3, piSession, currentSegmentId = null, activeChatRunId, activeHostActions = null,
  hasUnsentDraft, hasAttachments = false, hasPendingApproval, hostControlDisabled, latestAssistantReply = null,
  onDirectSend, onAppendDraft, onShowToast, onOpenVoiceSettings, onOpenPermissionsSettings,
}: UseVoiceControlControllerParams) {
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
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
  const [partialText, setPartialText] = useState("");
  const voiceTransport = useVoiceModeTransport();
  const localClientRef = useRef(createVoiceModeClient(voiceTransport));
  localClientRef.current = createVoiceModeClient(voiceTransport);

  const r = useRef({
    gen: 0, cancelledGen: 0, committedGen: 0,
    submitting: false, pendingRunBind: false, pendingStopLatch: false,
    stopSubRound: false, discardOnStop: false, unmounted: false, awaitingSpeak: false,
    segmentId: currentSegmentId as SegmentId | null, prevSegmentId: currentSegmentId as SegmentId | null,
    activeRunId: activeChatRunId as RunId | null, boundRunId: null as RunId | null,
    localCapture: null as SingleLocalVoiceCaptureHandle | null,
    recorder: null as MediaRecorder | null, stream: null as MediaStream | null, chunks: [] as Blob[],
    maxTimer: null as number | null, vadTimer: null as number | null,
    audioCtx: null as AudioContext | null, sourceNode: null as MediaStreamAudioSourceNode | null,
    baselineReplyId: null as string | null, lastSpokenReplyId: null as string | null,
  });
  r.current.segmentId = currentSegmentId;
  r.current.activeRunId = activeChatRunId;
  r.current.boundRunId = boundRunId;

  const sttMode = phase3.voiceConfig?.sttMode ?? "off";
  const isLocalStt = sttMode === "local_streaming";
  const readiness = useMemo(() => resolveVoiceReadiness(phase3.voiceConfig, false), [phase3.voiceConfig]);
  const ttsAvailable = Boolean(phase3.voiceConfig?.enabled && phase3.voiceConfig.ttsMode !== "off");
  const speaking = Boolean(
    phase3.speakingId && r.current.lastSpokenReplyId && phase3.speakingId === r.current.lastSpokenReplyId,
  );

  const isTxValid = useCallback((gen: number, seg: SegmentId | null, checkHidden = true) => shouldAcceptVoiceTransaction({
    expectedGeneration: gen, currentGeneration: r.current.gen,
    expectedSegmentId: seg, currentSegmentId: r.current.segmentId,
    cancelled: r.current.cancelledGen >= gen,
    pageInactive: checkHidden && typeof document !== "undefined" && document.hidden,
  }), []);

  const stopAudioSafely = useCallback((notifyHost: boolean) => {
    if (typeof phase3.stopAudio === "function") phase3.stopAudio(notifyHost);
  }, [phase3]);

  const clearRunLatches = useCallback(() => {
    r.current.pendingRunBind = false;
    r.current.pendingStopLatch = false;
    r.current.awaitingSpeak = false;
  }, []);

  const releaseCaptureResources = useCallback(() => {
    const s = r.current;
    if (s.maxTimer !== null && typeof window !== "undefined") { window.clearTimeout(s.maxTimer); s.maxTimer = null; }
    if (s.vadTimer !== null && typeof window !== "undefined") { window.clearInterval(s.vadTimer); s.vadTimer = null; }
    if (s.sourceNode) { try { s.sourceNode.disconnect(); } catch { /* ignore */ } s.sourceNode = null; }
    if (s.audioCtx) { const ctx = s.audioCtx; s.audioCtx = null; void ctx.close().catch(() => {}); }
    stopMediaTracks(s.stream);
    s.stream = null;
    s.recorder = null;
    s.chunks = [];
  }, []);

  const resetCaptureState = useCallback(() => {
    setCapturePhase("idle");
    setStopSubRound(false);
    setPartialText("");
    r.current.stopSubRound = false;
  }, []);

  const stopRecorderNow = useCallback((discard: boolean, abortWhy: VoiceModeStopWhy = "button") => {
    const localCap = r.current.localCapture;
    if (localCap) {
      if (discard) {
        r.current.localCapture = null;
        void localCap.abort(abortWhy);
        resetCaptureState();
      } else {
        localCap.finish();
      }
      return;
    }
    r.current.discardOnStop = discard;
    const rec = r.current.recorder;
    if (rec && rec.state !== "inactive") { try { rec.stop(); return; } catch { /* fall through */ } }
    releaseCaptureResources();
    resetCaptureState();
  }, [releaseCaptureResources, resetCaptureState]);

  const abortRun = useCallback(async (targetRunId: RunId | null) => {
    r.current.awaitingSpeak = false;
    stopAudioSafely(true);
    if (r.current.submitting && !targetRunId) { r.current.pendingStopLatch = true; setStopping(true); return; }
    if (!targetRunId) return;
    setStopping(true);
    try { await piSession.abortActiveRun(targetRunId); } finally {
      if (!r.current.unmounted) {
        setStopping(false);
        setBoundRunId(prev => (prev === targetRunId ? null : prev));
        r.current.pendingRunBind = false;
        r.current.pendingStopLatch = false;
      }
    }
  }, [piSession, stopAudioSafely]);

  const invalidatePendingInput = useCallback((clearNotice = true, abortWhy: VoiceModeStopWhy = "button") => {
    r.current.gen += 1;
    r.current.cancelledGen = r.current.gen;
    stopRecorderNow(true, abortWhy);
    setPreview(null);
    setCountdownRemainingMs(VOICE_VAD_CONFIG.countdownMs);
    if (clearNotice) { setSetupNeeded(false); setMicError(null); }
  }, [stopRecorderNow]);

  const handleStop = useCallback(() => {
    invalidatePendingInput(true);
    r.current.awaitingSpeak = false;
    stopAudioSafely(true);
    if (r.current.boundRunId || r.current.submitting) void abortRun(r.current.boundRunId);
  }, [invalidatePendingInput, stopAudioSafely, abortRun]);

  const commitVoiceSend = useCallback((draft: PreviewDraft) => {
    const clean = draft.text.trim();
    if (!clean || r.current.submitting || r.current.committedGen === draft.generation) return;
    if (!isTxValid(draft.generation, draft.segmentId, false)) return;

    const s = r.current;
    s.committedGen = draft.generation;
    s.submitting = true;
    s.pendingRunBind = true;
    s.pendingStopLatch = false;
    s.baselineReplyId = latestAssistantReply?.id ?? null;
    s.awaitingSpeak = autoSpeak && ttsAvailable;
    setHasUsedVoice(true);
    setPreview(null);
    setSubmitting(true);
    setStopping(false);

    void onDirectSend(clean)
      .then(ok => {
        if (s.unmounted) return;
        s.submitting = false;
        setSubmitting(false);
        if (!ok) { clearRunLatches(); setStopping(false); return; }
        const liveRun = s.activeRunId;
        if (liveRun) {
          s.pendingRunBind = false;
          if (s.pendingStopLatch) { s.pendingStopLatch = false; void abortRun(liveRun); }
          else setBoundRunId(liveRun);
        }
      })
      .catch(() => {
        if (s.unmounted) return;
        s.submitting = false;
        clearRunLatches();
        setSubmitting(false);
        setStopping(false);
      });
  }, [isTxValid, latestAssistantReply?.id, autoSpeak, ttsAvailable, onDirectSend, clearRunLatches, abortRun]);

  const handleSpokenText = useCallback((
    clean: string,
    gen: number,
    capturedSegment: SegmentId | null,
    capturedRunId: RunId | null,
    isStopRound: boolean,
  ) => {
    const s = r.current;
    if (isVoiceCancelCommand(clean)) {
      const liveTarget = capturedRunId
        && (s.boundRunId === capturedRunId || s.activeRunId === capturedRunId) ? capturedRunId : null;
      if (liveTarget || s.submitting) {
        void abortRun(liveTarget);
        onShowToast("收到停止口令，正在停止当前操作");
      } else {
        stopAudioSafely(true);
        onShowToast("已取消本次语音指令");
      }
      return;
    }
    if (isStopRound) { onShowToast("运行中「说停止」只响应「停止」「取消」等口令，未发送该内容"); return; }
    setPageInactive(isDocumentInactive());
    setCountdownRemainingMs(VOICE_VAD_CONFIG.countdownMs);
    setPreview({ text: clean, generation: gen, segmentId: capturedSegment, autoDisarmed: false });
  }, [abortRun, onShowToast, stopAudioSafely]);

  const startCapture = useCallback(async (opts: { readonly stopSubRound: boolean }) => {
    if (capturePhase !== "idle" || r.current.localCapture !== null) return;
    if (readiness.state === "loading") {
      if (typeof phase3.refreshVoiceConfig === "function") void phase3.refreshVoiceConfig();
      onShowToast("正在读取语音设置，请稍等片刻再试。");
      return;
    }
    if (readiness.state !== "ready") { setMicError(null); setSetupNeeded(true); return; }

    if (opts.stopSubRound) stopAudioSafely(true);
    else setPreview(null);
    setSetupNeeded(false);
    setMicError(null);

    const s = r.current;
    const gen = (s.gen += 1);
    const capturedSegment = s.segmentId;
    const capturedRunId = s.boundRunId ?? s.activeRunId;
    s.stopSubRound = opts.stopSubRound;
    s.discardOnStop = false;

    if (phase3.voiceConfig?.sttMode === "local_streaming") {
      setStopSubRound(opts.stopSubRound);
      setPartialText("");
      const locale = phase3.voiceConfig.localLocale === "en-US" ? "en-US" : "zh-CN";
      const handle = startSingleLocalVoiceCapture({
        client: localClientRef.current,
        segmentId: capturedSegment,
        locale,
        isCurrent: () => !s.unmounted && s.gen === gen && s.segmentId === capturedSegment && !isDocumentInactive(),
        onListening: () => { if (!s.unmounted && s.gen === gen) setCapturePhase("listening"); },
        onPartial: text => { if (!s.unmounted && s.gen === gen) setPartialText(text); },
        onTranscribing: () => { if (!s.unmounted && s.gen === gen) setCapturePhase("transcribing"); },
        onResult: text => {
          if (s.unmounted || s.gen !== gen) return;
          if (s.localCapture === handle) s.localCapture = null;
          resetCaptureState();
          if (!isTxValid(gen, capturedSegment)) return;
          handleSpokenText(text, gen, capturedSegment, capturedRunId, opts.stopSubRound);
        },
        onEmpty: () => {
          if (s.unmounted || s.gen !== gen) return;
          if (s.localCapture === handle) s.localCapture = null;
          resetCaptureState();
          onShowToast("没有识别到清晰语音，请再试一次");
        },
        onSilentTimeout: () => {
          if (s.unmounted || s.gen !== gen) return;
          if (s.localCapture === handle) s.localCapture = null;
          resetCaptureState();
          onShowToast("未检测到清晰说话声，已自动结束");
        },
        onMicError: info => {
          if (s.unmounted || s.gen !== gen) return;
          if (s.localCapture === handle) s.localCapture = null;
          resetCaptureState();
          setMicError(info);
        },
        onToast: msg => {
          if (s.unmounted || s.gen !== gen) return;
          if (s.localCapture === handle) s.localCapture = null;
          resetCaptureState();
          onShowToast(msg);
        },
        onCleanup: () => { if (s.localCapture === handle) s.localCapture = null; },
      });
      s.localCapture = handle;
      return;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setMicError(formatMicError({ name: "NotSupportedError" }));
      return;
    }

    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (err) {
      if (s.unmounted || s.gen !== gen) return;
      releaseCaptureResources();
      resetCaptureState();
      setMicError(formatMicError(err));
      return;
    }
    if (s.unmounted || s.gen !== gen || s.segmentId !== capturedSegment || isDocumentInactive()) {
      stopMediaTracks(stream);
      return;
    }

    try {
      s.stream = stream;
      s.chunks = [];
      const mimeType = PREFERRED_MIMES.find(m => MediaRecorder.isTypeSupported(m));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      s.recorder = recorder;
      recorder.ondataavailable = ev => { if (ev.data.size > 0) s.chunks.push(ev.data); };
      recorder.onerror = () => {
        releaseCaptureResources();
        if (s.unmounted || s.gen !== gen) return;
        resetCaptureState();
        onShowToast("录音过程出现异常，请重试。");
      };
      recorder.onstop = () => {
        const parts = s.chunks.slice();
        const shouldDiscard = s.discardOnStop;
        const isStopRound = s.stopSubRound;
        const resolvedMime = normalizeAudioMime(recorder.mimeType || mimeType || "audio/webm");
        releaseCaptureResources();
        if (s.unmounted || shouldDiscard || parts.length === 0 || !isTxValid(gen, capturedSegment)) {
          if (!s.unmounted && s.gen === gen) resetCaptureState();
          return;
        }
        setCapturePhase("transcribing");
        void new Blob(parts, { type: resolvedMime }).arrayBuffer()
          .then(buf => {
            if (s.unmounted || !isTxValid(gen, capturedSegment)) return null;
            if (buf.byteLength > MAX_AUDIO_BYTES) { onShowToast("单次录音超过 12 MB 上限，请缩短后再说。"); return null; }
            return phase3.transcribeAudio(bufferToBase64(buf), resolvedMime);
          })
          .then(spoken => {
            if (s.unmounted || s.gen !== gen) return;
            resetCaptureState();
            if (!isTxValid(gen, capturedSegment) || spoken === null) return;
            const clean = spoken.trim();
            if (!clean) {
              onShowToast("没有识别到清晰语音，请再试一次");
              return;
            }
            handleSpokenText(clean, gen, capturedSegment, capturedRunId, isStopRound);
          })
          .catch(err => {
            if (!s.unmounted && s.gen === gen) {
              resetCaptureState();
              onShowToast(formatVoiceTranscribeError(err));
            }
          });
      };

      recorder.start();
      setStopSubRound(opts.stopSubRound);
      setCapturePhase("listening");
      if (typeof window !== "undefined") {
        s.maxTimer = window.setTimeout(() => { if (s.gen === gen) stopRecorderNow(false); }, VOICE_VAD_CONFIG.maxRecordMs);
        const vad = startLocalVad(stream, () => s.gen === gen, decision => {
          if (decision === "finish") stopRecorderNow(false);
          else { stopRecorderNow(true); onShowToast("未检测到清晰说话声，已自动结束"); }
        });
        if (vad) { s.audioCtx = vad.ctx; s.sourceNode = vad.source; s.vadTimer = vad.timer; }
      }
    } catch (err) {
      releaseCaptureResources();
      resetCaptureState();
      setMicError(formatMicError(err));
    }
  }, [
    capturePhase, readiness.state, phase3, onShowToast, stopAudioSafely,
    releaseCaptureResources, resetCaptureState, stopRecorderNow, isTxValid, handleSpokenText,
  ]);

  // Unmount cleanup: immediately stop recorder, audio context, timers & tracks.
  useEffect(() => {
    r.current.unmounted = false;
    return () => {
      const s = r.current;
      s.unmounted = true;
      s.gen += 1;
      s.cancelledGen = s.gen;
      s.discardOnStop = true;
      if (s.localCapture) { const cap = s.localCapture; s.localCapture = null; void cap.abort("unmount"); }
      if (s.recorder && s.recorder.state !== "inactive") { try { s.recorder.stop(); } catch { /* ignore */ } }
      releaseCaptureResources();
    };
  }, [releaseCaptureResources]);

  // Topic switch cancels pending input and detaches bound run from previous topic.
  useEffect(() => {
    if (r.current.prevSegmentId === currentSegmentId) return;
    r.current.prevSegmentId = currentSegmentId;
    invalidatePendingInput(false, "topic_switch");
    clearRunLatches();
    setBoundRunId(null);
    setStopping(false);
  }, [currentSegmentId, invalidatePendingInput, clearRunLatches]);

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
    const s = r.current;
    if (activeChatRunId && (s.pendingRunBind || s.submitting) && !boundRunId) {
      s.pendingRunBind = false;
      if (s.pendingStopLatch) {
        s.pendingStopLatch = false;
        void piSession.abortActiveRun(activeChatRunId).finally(() => { if (!s.unmounted) setStopping(false); });
        return;
      }
      setBoundRunId(activeChatRunId);
      return;
    }
    if (boundRunId && activeChatRunId !== boundRunId) { setBoundRunId(null); setStopping(false); }
  }, [activeChatRunId, boundRunId, piSession]);

  // Auto-speak final public reply once when enabled for this round.
  useEffect(() => {
    const s = r.current;
    if (!s.awaitingSpeak || !autoSpeak || !ttsAvailable || submitting || boundRunId || activeChatRunId || !latestAssistantReply) return;
    if (latestAssistantReply.id === s.baselineReplyId || latestAssistantReply.id === s.lastSpokenReplyId) return;
    s.awaitingSpeak = false;
    s.lastSpokenReplyId = latestAssistantReply.id;
    if (typeof phase3.speakText === "function") void phase3.speakText(latestAssistantReply.text, latestAssistantReply.id);
  }, [autoSpeak, ttsAvailable, submitting, boundRunId, activeChatRunId, latestAssistantReply, phase3]);

  // Block auto-send / discard capture on visibilitychange, blur, or Escape (respecting IME).
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const handleInactive = () => {
      setPageInactive(true);
      setPreview(cur => (cur ? { ...cur, autoDisarmed: true } : cur));
      if (capturePhase === "listening" || capturePhase === "transcribing" || r.current.localCapture !== null) {
        invalidatePendingInput(false, "blur");
      }
    };
    const handleFocus = () => setPageInactive(document.hidden);
    const handleVis = () => { if (document.hidden) handleInactive(); else setPageInactive(false); };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      if (capturePhase !== "idle" || r.current.localCapture !== null || preview !== null || setupNeeded || micError !== null) {
        invalidatePendingInput(true, "escape");
      }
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
    sendMode, hasUnsentDraft, hasOtherActiveRun: Boolean(activeChatRunId), hasPendingApproval,
    routeChanged: preview !== null && preview.segmentId !== currentSegmentId, pageInactive,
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
      if (isDocumentInactive()) {
        window.clearInterval(id);
        setPageInactive(true);
        setPreview(cur => (cur ? { ...cur, autoDisarmed: true } : cur));
        return;
      }
      const rem = Math.max(0, deadline - nowMono());
      setCountdownRemainingMs(rem);
      if (rem <= 0) { window.clearInterval(id); commitVoiceSend(preview); }
    }, 40);
    return () => { window.clearInterval(id); };
  }, [preview, autoSendPaused, commitVoiceSend]);

  const phase = useMemo(() => deriveVoiceControlPhase({
    setupNeeded, micError: micError !== null, capturePhase, hasCountdownPreview: preview !== null,
    submitting, boundRunId, hasPendingApproval, activeHostActions, speaking,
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

  const continuous = useContinuousVoiceMode({
    phase3, currentSegmentId, activeChatRunId, hasUnsentDraft, hasAttachments,
    hasPendingApproval, ttsAvailable, autoSpeak, latestAssistantReply, onAppendDraft, onShowToast,
  });
  const isContinuousVisible = continuous.state.active || continuous.state.phase === "error";

  const handleSelectEntryMode = useCallback((mode: VoiceEntryMode) => {
    continuous.updatePrefs({ entryMode: mode });
    if (mode === "single" && continuous.state.active) continuous.stop();
    if (mode === "continuous" && phase !== "idle") handleStop();
    setSetupNeeded(false);
    setMicError(null);
  }, [continuous, phase, handleStop]);

  const handleMainButtonClick = useCallback(() => {
    setMenuOpen(false);
    if (continuous.state.active) { continuous.stop(); return; }
    if (continuous.state.phase === "error") { continuous.dismissError(); return; }
    if (phase === "idle" && continuous.prefs.entryMode === "continuous") {
      if (readiness.state === "loading") {
        if (typeof phase3.refreshVoiceConfig === "function") void phase3.refreshVoiceConfig();
        onShowToast("正在读取语音设置，请稍等片刻再试。");
        return;
      }
      if (readiness.state !== "ready") { setMicError(null); setSetupNeeded(true); return; }
      setSetupNeeded(false);
      setMicError(null);
      void continuous.start();
      return;
    }
    if (r.current.localCapture !== null) { handleStop(); return; }
    if (phase === "idle") { void startCapture({ stopSubRound: false }); return; }
    if (phase === "setup_needed") {
      setSetupNeeded(false);
      if (readiness.state === "ready") {
        if (continuous.prefs.entryMode === "continuous") void continuous.start();
        else void startCapture({ stopSubRound: false });
      }
      return;
    }
    if (phase === "mic_error") { setMicError(null); return; }
    handleStop();
  }, [continuous, phase, readiness.state, phase3, onShowToast, startCapture, handleStop]);

  const barProps: VoiceControlBarProps = {
    phase, readiness, micError, sttMode, partialText, previewText: preview?.text ?? "", sendMode, countdownRemainingMs,
    continuousState: isContinuousVisible ? continuous.state : null,
    continuousSendPolicy: continuous.prefs.sendPolicy,
    autoSendPaused, autoSendPauseReason, stopSubRound, stopping, submitting, hasPendingApproval,
    hostControlDisabled, ttsAvailable, autoSpeak,
    firstUseNotice: !hasUsedVoice && (phase === "listening" || phase === "countdown"),
    canSayStop: readiness.state === "ready" && capturePhase === "idle" && !(isLocalStt && boundRunId !== null)
      && (boundRunId !== null || speaking),
    onFinishRecording: () => stopRecorderNow(false), onStop: handleStop,
    onSendNow: () => { if (preview) commitVoiceSend(preview); }, onEditDraft: handleEditDraft,
    onToggleSendMode: handleToggleSendMode, onToggleAutoSpeak: () => setAutoSpeak(prev => !prev),
    onStartStopVoice: () => { void startCapture({ stopSubRound: true }); },
    onRetryMic: () => { setMicError(null); void startCapture({ stopSubRound: false }); },
    onDismiss: () => { setSetupNeeded(false); setMicError(null); },
    onContinuousFinish: continuous.finishCurrentUtterance, onContinuousStop: continuous.stop,
    onContinuousSendNow: continuous.sendPreviewNow, onContinuousCancelPreview: continuous.cancelPreviewToListening,
    onContinuousEditDraft: continuous.editPreviewDraft, onContinuousSelectSendPolicy: continuous.setSendPolicy,
    onContinuousSwitchToCloud: continuous.switchToCloudStt, onContinuousDismiss: continuous.dismissError,
    onContinuousRetry: () => { continuous.dismissError(); void continuous.start(); },
    onOpenVoiceSettings, onOpenPermissionsSettings,
  };
  const buttonProps: ChatVoiceInputBtnProps = {
    phase, continuousPhase: isContinuousVisible ? continuous.state.phase : undefined,
    entryMode: continuous.prefs.entryMode, sendPolicy: continuous.prefs.sendPolicy,
    disabled: stopping || continuous.state.phase === "stopping", menuOpen,
    onClick: handleMainButtonClick, onToggleMenu: () => setMenuOpen(v => !v), onCloseMenu: () => setMenuOpen(false),
    onSelectEntryMode: handleSelectEntryMode, onSelectSendPolicy: continuous.setSendPolicy, onOpenVoiceSettings,
  };
  return { phase, barProps, buttonProps };
}

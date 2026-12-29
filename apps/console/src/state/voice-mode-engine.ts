import type {
  VoiceLocalLocale, VoiceModeFrame, VoiceModeReason, VoiceModeScope, VoiceModeStopWhy, VoiceModeStt,
} from "@pios/contracts";
import {
  evaluateContinuousSendGate, formatVoiceModeReason, hasConfiguredCloudStt,
  resolveVoiceReadiness, type VoiceMicErrorInfo,
} from "../api/voice-control.ts";
import {
  createContinuousMicController, isVoiceModeStopCommand, VOICE_MODE_TIMING,
  type ContinuousMicCallbacks, type ContinuousMicController,
} from "../api/voice-mode-capture.ts";
import {
  extractVoiceLocalErrorReason, generateVoiceUuid, hasVoiceErrorCode, isValidVoiceSubmitText,
  isVoiceModeBusyError, VOICE_MODE_STOP_ONLY_MAX_AUDIO_BYTES,
} from "../api/voice-mode-client.ts";
import { needsWavCloudStt } from "../api/voice-tts-presets.ts";
import {
  applyVoiceModeFrame, createVoiceModeProjectionState, type VoiceModeProjectionState,
  type VoiceModeStreamEvent,
} from "./useVoiceModeFrames.ts";
import {
  buildTerminalVoiceState, classifyCaptureStopOpts, classifyTranscribeStopOpts, classifyVoiceStartError,
  extractVoiceRouteDetail, INITIAL_CONTINUOUS_VOICE_STATE, isActiveVoiceModePhase, isTerminalKeepaliveError,
  isVoiceModeStoppablePhase, mapVoiceStopReason, resolveVoiceModeStt,
  VOICE_MODE_KEEPALIVE_MAX_TRANSIENT_FAILURES, VOICE_MODE_PENDING_SPEAK_TIMEOUT_MS,
  type ContinuousVoiceEngine, type ContinuousVoiceEngineDeps, type ContinuousVoiceState, type VoiceEngineStopOpts,
} from "./voice-mode-engine-types.ts";

export type {
  ContinuousEnvSnapshot, ContinuousMicFactory, ContinuousReplySnapshot, ContinuousVoiceEngine,
  ContinuousVoiceEngineDeps, ContinuousVoicePreview, ContinuousVoiceState,
} from "./voice-mode-engine-types.ts";
export { INITIAL_CONTINUOUS_VOICE_STATE } from "./voice-mode-engine-types.ts";

export function createContinuousVoiceEngine(deps: ContinuousVoiceEngineDeps): ContinuousVoiceEngine {
  const nowMono = deps.nowMono ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  const setIntervalFn = deps.setIntervalFn ?? ((cb, ms) => setInterval(cb, ms));
  const clearIntervalFn = deps.clearIntervalFn ?? (id => clearInterval(id));
  const micFactory = deps.micFactory ?? createContinuousMicController;

  let state: ContinuousVoiceState = INITIAL_CONTINUOUS_VOICE_STATE;
  let disposed = false;
  let localGen = 0;
  let streamGen = 0;
  let mic: ContinuousMicController | null = null;
  let unsubStream: (() => void) | null = null;
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  let keepaliveInFlight = false;
  let keepaliveFailures = 0;
  let countdownTimer: ReturnType<typeof setInterval> | null = null;
  let pendingSpeakTimer: ReturnType<typeof setInterval> | null = null;
  let projection: VoiceModeProjectionState = createVoiceModeProjectionState(null);
  let commandTranscribing = false;
  let stopOnlyTranscribing = false;
  let submittedUtterances = new Set<string>();
  const spokenReplyIds = new Set<string>();
  let baselineReplyId: string | null = null;
  let pendingSpeakUtteranceId: string | null = null;

  const emit = (next: ContinuousVoiceState) => { state = next; if (!disposed) deps.onStateChange(state); };

  const patch = (partial: Partial<ContinuousVoiceState>) => {
    const nextPhase = partial.phase ?? state.phase;
    emit({ ...state, ...partial, phase: nextPhase, active: isActiveVoiceModePhase(nextPhase), canSayStop: isVoiceModeStoppablePhase(nextPhase) });
  };

  const clearCountdown = () => { if (countdownTimer !== null) { clearIntervalFn(countdownTimer); countdownTimer = null; } };
  const clearPendingSpeakTimer = () => { if (pendingSpeakTimer !== null) { clearIntervalFn(pendingSpeakTimer); pendingSpeakTimer = null; } };

  const startKeepalive = (gen: number) => {
    if (keepaliveTimer !== null) return;
    keepaliveInFlight = false;
    keepaliveFailures = 0;
    keepaliveTimer = setIntervalFn(() => {
      if (disposed || gen !== localGen || !state.scope || keepaliveInFlight) return;
      keepaliveInFlight = true;
      void deps.getClient().keepalive(state.scope)
        .then(() => { if (gen === localGen) keepaliveFailures = 0; })
        .catch(err => {
          if (disposed || gen !== localGen) return;
          if (isTerminalKeepaliveError(err) || (keepaliveFailures += 1) >= VOICE_MODE_KEEPALIVE_MAX_TRANSIENT_FAILURES) {
            stopInternal("stream_lost", { targetPhase: "error", reasonOverride: "stream_lost", extraDetail: "keepalive_failed" });
          }
        })
        .finally(() => { if (gen === localGen) keepaliveInFlight = false; });
    }, VOICE_MODE_TIMING.keepaliveIntervalMs);
  };

  const releaseCaptureLocal = () => {
    if (keepaliveTimer !== null) { clearIntervalFn(keepaliveTimer); keepaliveTimer = null; }
    keepaliveInFlight = false; keepaliveFailures = 0;
    clearCountdown(); clearPendingSpeakTimer();
    if (mic) { const m = mic; mic = null; m.stop(); }
    commandTranscribing = false; stopOnlyTranscribing = false; pendingSpeakUtteranceId = null;
    deps.stopAudio();
  };
  const releaseLocal = () => { releaseCaptureLocal(); if (unsubStream) { unsubStream(); unsubStream = null; } };

  const enterTerminal = (opts: {
    readonly phase: "ended" | "error"; readonly reason: VoiceModeReason | null;
    readonly extraDetail?: string | null; readonly micError?: VoiceMicErrorInfo | null; readonly canSwitchToCloud?: boolean;
  }) => { emit(buildTerminalVoiceState(opts)); };

  const sendStopToHost = (scope: VoiceModeScope, why: VoiceModeStopWhy, checkStatusAfter: boolean) => {
    const client = deps.getClient();
    if (!client.hasBackend) return;
    void client.stop({ ...scope, why })
      .then(() => {
        if (!checkStatusAfter || disposed) return;
        return client.status(scope).then(snap => {
          if (disposed || state.active || !snap?.reason) return;
          const info = formatVoiceModeReason(snap.reason);
          emit({ ...state, reason: snap.reason, reasonSummary: info.summary || state.reasonSummary, technicalReason: info.technical ?? state.technicalReason });
        });
      })
      .catch(() => {});
  };

  const stopInternal = (why: VoiceModeStopWhy, opts: VoiceEngineStopOpts = {}) => {
    const priorScope = state.scope;
    const wasActive = state.active || mic !== null || priorScope !== null;
    localGen += 1; streamGen += 1;
    releaseLocal();
    const mappedReason = mapVoiceStopReason(why, opts.reasonOverride);
    if (priorScope) sendStopToHost(priorScope, why, why === "stream_lost");
    if (!wasActive && opts.targetPhase !== "error") { emit(INITIAL_CONTINUOUS_VOICE_STATE); return; }
    const showError = opts.targetPhase === "error" || why === "stream_lost" || why === "capture_error" || Boolean(opts.micError);
    enterTerminal({
      phase: showError ? "error" : "ended", reason: mappedReason, extraDetail: opts.extraDetail ?? null,
      micError: opts.micError ?? null, canSwitchToCloud: opts.canSwitchToCloud ?? false,
    });
    if (!showError && why === "blur") deps.onShowToast("话题已切换，连续语音操控已自动停止并释放麦克风");
  };

  const currentGate = () => {
    const env = deps.getEnv();
    return evaluateContinuousSendGate({
      sendPolicy: env.sendPolicy, hasUnsentDraft: env.hasUnsentDraft, hasAttachments: env.hasAttachments,
      hasOtherActiveRun: env.activeChatRunId !== null, hasPendingApproval: env.hasPendingApproval,
      routeChanged: env.currentSegmentId !== state.segmentId, pageInactive: env.pageInactive,
    });
  };

  const resumeListening = (gen: number, notice: string | null = null) => {
    if (disposed || gen !== localGen || !state.scope) return;
    clearCountdown();
    clearPendingSpeakTimer();
    pendingSpeakUtteranceId = null;
    patch({
      phase: "listening", utteranceId: null, boundRun: null, round: 0, action: 0, approvalId: null,
      partialText: "", preview: null, countdownRemainingMs: VOICE_MODE_TIMING.countdownMs, notice,
    });
    mic?.setListenMode("command");
    void deps.getClient().capture({ ...state.scope, phase: "listening", utteranceId: null }).catch(() => {});
  };

  const maybeSpeakReply = (gen: number, utteranceId: string | null): boolean => {
    if (disposed || gen !== localGen || !state.scope) return false;
    const env = deps.getEnv();
    const reply = env.latestAssistantReply;
    if (!env.autoSpeak || !env.ttsAvailable || !reply || !reply.text.trim()) return false;
    if (reply.id === baselineReplyId || spokenReplyIds.has(reply.id) || isVoiceModeStopCommand(reply.text, true)) {
      return false;
    }
    spokenReplyIds.add(reply.id);
    clearPendingSpeakTimer();
    pendingSpeakUtteranceId = null;
    patch({ phase: "speaking", utteranceId, boundRun: null, round: 0, action: 0, approvalId: null, notice: null });
    mic?.setListenMode("paused");
    void deps.getClient().capture({ ...state.scope, phase: "speaking", utteranceId }).catch(() => {});
    void deps.speakText(reply.text, `vm-reply:${reply.id}`)
      .catch(() => {})
      .finally(() => { if (!disposed && gen === localGen && state.phase === "speaking") resumeListening(gen); });
    return true;
  };

  const submitUtterance = async (gen: number, utteranceId: string, rawText: string) => {
    if (disposed || gen !== localGen || !state.scope) return;
    const text = rawText.trim();
    if (!isValidVoiceSubmitText(text) || isVoiceModeStopCommand(text, true)) {
      resumeListening(gen, "该语音内容不可直接发送，请继续说下一句");
      return;
    }
    if (submittedUtterances.has(utteranceId)) return;
    submittedUtterances.add(utteranceId);
    clearCountdown();
    clearPendingSpeakTimer();
    pendingSpeakUtteranceId = null;

    const scope = state.scope;
    baselineReplyId = deps.getEnv().latestAssistantReply?.id ?? null;
    patch({
      phase: "thinking", utteranceId, partialText: "", preview: null,
      countdownRemainingMs: VOICE_MODE_TIMING.countdownMs, notice: null,
    });
    mic?.setListenMode("stop_only");

    try {
      const binding = await deps.getClient().submit({ ...scope, utteranceId, text });
      if (disposed || gen !== localGen) return;
      patch({
        boundRun: { runId: binding.runId, attempt: binding.attempt },
        phase: state.phase === "awaiting_approval" || state.phase === "acting" ? state.phase : "thinking",
      });
    } catch (err) {
      if (disposed || gen !== localGen) return;
      const reasonText = extractVoiceRouteDetail(err);
      if (isVoiceModeBusyError(err)) { resumeListening(gen, "当前有其他对话正在处理，本句未发送"); return; }
      if (hasVoiceErrorCode(err, "route_unavailable") || reasonText.includes("route_unavailable")) {
        stopInternal("capture_error", { targetPhase: "error", reasonOverride: "route_unavailable", extraDetail: reasonText });
        return;
      }
      resumeListening(gen, "本句提交未成功，请重试");
    }
  };

  const enterPreview = (gen: number, utteranceId: string, text: string, autoDisarmed: boolean, pauseReason: string | null) => {
    if (disposed || gen !== localGen || !state.scope) return;
    mic?.setListenMode("stop_only");
    patch({
      phase: "preview", utteranceId, partialText: "", notice: null,
      preview: { utteranceId, text, autoDisarmed, pauseReason },
      countdownRemainingMs: VOICE_MODE_TIMING.countdownMs,
    });
    void deps.getClient().capture({ ...state.scope, phase: "preview", utteranceId }).catch(() => {});
    if (autoDisarmed) return;
    const deadline = nowMono() + VOICE_MODE_TIMING.countdownMs;
    countdownTimer = setIntervalFn(() => {
      if (disposed || gen !== localGen || state.preview?.utteranceId !== utteranceId) { clearCountdown(); return; }
      const gate = currentGate();
      if (!gate.allowAutoSend) {
        clearCountdown();
        patch({ preview: { ...state.preview, autoDisarmed: true, pauseReason: gate.reason } });
        return;
      }
      const rem = Math.max(0, deadline - nowMono());
      patch({ countdownRemainingMs: rem });
      if (rem <= 0) { clearCountdown(); void submitUtterance(gen, utteranceId, text); }
    }, 40);
  };

  const handleFinalText = async (gen: number, utteranceId: string, rawText: string) => {
    if (disposed || gen !== localGen || !state.scope) return;
    const text = rawText.trim();
    if (!text) {
      if (pendingSpeakUtteranceId) {
        patch({ phase: "listening", utteranceId: null, partialText: "", preview: null });
        mic?.setListenMode(pendingSpeakTimer !== null ? "paused" : "command");
        return;
      }
      resumeListening(gen);
      return;
    }
    if (isVoiceModeStopCommand(text, true)) {
      stopInternal("spoken");
      deps.onShowToast("收到停止口令，已停止连续语音操控");
      return;
    }
    if (!isValidVoiceSubmitText(text)) { resumeListening(gen, "识别内容超出长度限制，已忽略"); return; }
    const gate = currentGate();
    if (deps.getEnv().sendPolicy === "direct" && gate.allowDirect) {
      await submitUtterance(gen, utteranceId, text);
      return;
    }
    enterPreview(gen, utteranceId, text, !gate.allowAutoSend, gate.reason);
  };

  const handleHostFrame = (sGen: number, gen: number, frame: VoiceModeFrame) => {
    if (disposed || sGen !== streamGen) return;
    if (frame.phase === "stopping") {
      localGen += 1;
      releaseCaptureLocal();
      patch({
        phase: "stopping", preview: null, partialText: "", approvalId: null,
        round: frame.round, action: frame.action, reason: frame.reason,
        reasonSummary: frame.reason ? formatVoiceModeReason(frame.reason).summary : "正在停止…",
      });
      return;
    }
    if (frame.phase === "ended") {
      localGen += 1;
      streamGen += 1;
      releaseLocal();
      const showError = frame.reason !== null && frame.reason !== "user_stopped" && frame.reason !== "completed";
      enterTerminal({ phase: showError ? "error" : "ended", reason: frame.reason, extraDetail: frame.text.trim() || null });
      return;
    }
    if (gen !== localGen) return;
    if (frame.phase === "thinking" || frame.phase === "awaiting_approval" || frame.phase === "acting") {
      mic?.setListenMode("stop_only");
      patch({
        phase: frame.phase,
        utteranceId: frame.utteranceId ?? state.utteranceId,
        boundRun: frame.runId ? { runId: frame.runId, attempt: frame.attempt } : state.boundRun,
        round: frame.round, action: frame.action, approvalId: frame.approvalId, reason: frame.reason, notice: null,
      });
      return;
    }
    if (frame.phase === "listening" && (state.boundRun !== null || isVoiceModeStoppablePhase(state.phase))) {
      const doneUtterance = frame.utteranceId ?? state.utteranceId;
      const doneNotice = frame.reason && frame.reason !== "completed"
        ? formatVoiceModeReason(frame.reason, frame.text.trim() || null).summary
        : null;
      if (frame.reason !== "user_stopped") {
        if (maybeSpeakReply(gen, doneUtterance)) return;
        const env = deps.getEnv();
        const wantSpeakWait = env.autoSpeak && env.ttsAvailable;
        pendingSpeakUtteranceId = doneUtterance ?? state.boundRun?.runId ?? "reply";
        clearPendingSpeakTimer();
        patch({
          phase: "listening", utteranceId: null, boundRun: null, round: 0, action: 0,
          approvalId: null, reason: frame.reason ?? "completed", notice: doneNotice,
        });
        if (wantSpeakWait) {
          mic?.setListenMode("paused");
          pendingSpeakTimer = setIntervalFn(() => {
            clearPendingSpeakTimer();
            if (disposed || gen !== localGen || state.phase !== "listening" || !pendingSpeakUtteranceId) return;
            pendingSpeakUtteranceId = null;
            mic?.setListenMode("command");
          }, VOICE_MODE_PENDING_SPEAK_TIMEOUT_MS);
        } else {
          mic?.setListenMode("command");
        }
        return;
      }
      resumeListening(gen, doneNotice);
    }
  };

  const handleStreamEvent = (sGen: number, gen: number, event: VoiceModeStreamEvent) => {
    if (disposed || sGen !== streamGen) return;
    if (event.kind === "lost") {
      stopInternal("stream_lost", { targetPhase: "error", reasonOverride: "stream_lost", extraDetail: event.reason });
      return;
    }
    const res = applyVoiceModeFrame(projection, event.bootId, event.frame, {
      bootId: state.bootId, scope: state.scope, segmentId: state.segmentId,
      utteranceId: state.utteranceId, boundRun: state.boundRun,
    });
    if (!res.accepted) return;
    projection = res.state;
    if (res.state.frame) handleHostFrame(sGen, gen, res.state.frame);
  };

  const handleCaptureError = (gen: number, stt: VoiceModeStt, err: unknown) => {
    if (disposed || gen !== localGen) return;
    stopInternal("capture_error", classifyCaptureStopOpts(stt, err, deps.getEnv().voiceConfig));
  };

  return {
    getState: () => state,

    async start(): Promise<boolean> {
      if (disposed || state.active) return false;
      const env = deps.getEnv();
      const readiness = resolveVoiceReadiness(env.voiceConfig, false);
      if (readiness.state !== "ready" || !env.voiceConfig) { deps.onShowToast(readiness.detail); return false; }
      if (!env.currentSegmentId) { deps.onShowToast("请先进入一个对话话题后再开始连续语音操控"); return false; }
      const client = deps.getClient();
      if (!client.hasBackend) {
        enterTerminal({ phase: "error", reason: "stream_lost", extraDetail: "voice_mode_transport_missing" });
        return false;
      }
      const stt: VoiceModeStt = resolveVoiceModeStt(env.voiceConfig.sttMode);
      const locale: VoiceLocalLocale = env.voiceConfig.localLocale === "en-US" ? "en-US" : "zh-CN";
      const gen = (localGen += 1);
      const sGen = (streamGen += 1);
      submittedUtterances = new Set();
      pendingSpeakUtteranceId = null;
      emit({
        ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "arming", active: true, stt,
        segmentId: env.currentSegmentId, backgrounded: env.pageInactive,
      });

      let started: { readonly modeId: string; readonly generation: number; readonly bootId: string; readonly leaseMs: number };
      try {
        started = await client.start({ segmentId: env.currentSegmentId, stt, send: env.sendPolicy });
      } catch (err) {
        if (disposed || gen !== localGen) return false;
        enterTerminal({ phase: "error", ...classifyVoiceStartError(stt, err, env.voiceConfig) });
        return false;
      }

      const scope: VoiceModeScope = { modeId: started.modeId, generation: started.generation };
      if (disposed || gen !== localGen || deps.getEnv().currentSegmentId !== env.currentSegmentId) {
        sendStopToHost(scope, "blur", false);
        return false;
      }
      projection = createVoiceModeProjectionState(started.bootId);
      patch({ scope, bootId: started.bootId });
      startKeepalive(gen);

      let useOnnxStreaming = false;
      const localAsrModel = env.voiceConfig.localAsrModel ?? "sensevoice-small";
      if (stt === "local_streaming") {
        let probe: { readonly available: boolean; readonly reason: string | null };
        try { probe = await client.local.probe(scope, locale); }
        catch (err) { probe = { available: false, reason: extractVoiceLocalErrorReason(err) }; }
        if (disposed || gen !== localGen) { sendStopToHost(scope, "button", false); return false; }
        if (!probe.available) {
          stopInternal("capture_error", {
            targetPhase: "error", reasonOverride: "local_unavailable",
            extraDetail: probe.reason ?? "local_unavailable",
            canSwitchToCloud: hasConfiguredCloudStt(deps.getEnv().voiceConfig),
          });
          return false;
        }
      } else if (stt === "local_onnx") {
        try {
          const probe = await client.local.probe(scope, locale, "local_onnx", localAsrModel);
          if (disposed || gen !== localGen) { sendStopToHost(scope, "button", false); return false; }
          useOnnxStreaming = probe.available === true;
        } catch {
          if (disposed || gen !== localGen) { sendStopToHost(scope, "button", false); return false; }
          useOnnxStreaming = false;
        }
      }

      unsubStream = deps.subscribeStream(event => handleStreamEvent(sGen, gen, event));
      const callbacks: ContinuousMicCallbacks = {
        onReady: () => {
          if (disposed || gen !== localGen) return;
          startKeepalive(gen);
          resumeListening(gen);
        },
        onSpeechStart: mode => {
          if (disposed || gen !== localGen) return;
          if (mode === "command" && state.phase === "listening" && !state.utteranceId) {
            patch({ utteranceId: generateVoiceUuid(), partialText: "", notice: null });
          }
        },
        onCloudUtterance: ({ purpose, audioBase64, mediaType }) => {
          if (disposed || gen !== localGen || !state.scope) return;
          const activeScope = state.scope;
          if (purpose === "stop_only") {
            if (stopOnlyTranscribing || audioBase64.length * 0.75 > VOICE_MODE_STOP_ONLY_MAX_AUDIO_BYTES) return;
            stopOnlyTranscribing = true;
            const stopUid = state.utteranceId ?? generateVoiceUuid();
            void deps.getClient().transcribe({ ...activeScope, utteranceId: stopUid, purpose: "stop_only", audioBase64, mediaType })
              .then(res => {
                if (!disposed && gen === localGen && res.text && isVoiceModeStopCommand(res.text, true)) {
                  stopInternal("spoken");
                  deps.onShowToast("收到停止口令，已停止连续语音操控");
                }
              })
              .catch(() => {})
              .finally(() => { if (gen === localGen) stopOnlyTranscribing = false; });
            return;
          }
          if (commandTranscribing || state.phase !== "listening") return;
          commandTranscribing = true;
          const utteranceId = state.utteranceId ?? generateVoiceUuid();
          mic?.setListenMode("stop_only");
          patch({ phase: "recognizing", utteranceId, partialText: "", notice: null });
          void (async () => {
            let res: { readonly text: string } | null = null;
            try {
              await deps.getClient().capture({ ...activeScope, phase: "recognizing", utteranceId });
              if (disposed || gen !== localGen) return;
              res = await deps.getClient().transcribe({ ...activeScope, utteranceId, purpose: "command", audioBase64, mediaType });
            } catch (err) {
              if (!disposed && gen === localGen) {
                stopInternal("capture_error", classifyTranscribeStopOpts(stt, err, deps.getEnv().voiceConfig));
              }
              return;
            } finally {
              if (gen === localGen) commandTranscribing = false;
            }
            if (res && !disposed && gen === localGen) await handleFinalText(gen, utteranceId, res.text);
          })();
        },
        onLocalPartial: text => {
          if (!disposed && gen === localGen && (state.phase === "listening" || state.phase === "recognizing")) {
            patch({ partialText: text });
          }
        },
        onLocalFinal: ({ purpose, text }) => {
          if (disposed || gen !== localGen || !state.scope) return;
          if (purpose === "stop_only") {
            if (isVoiceModeStopCommand(text, true)) {
              stopInternal("spoken");
              deps.onShowToast("收到停止口令，已停止连续语音操控");
            }
            return;
          }
          if (state.phase !== "listening" && state.phase !== "recognizing") return;
          const utteranceId = state.utteranceId ?? generateVoiceUuid();
          mic?.setListenMode("stop_only");
          patch({ phase: "recognizing", utteranceId, partialText: "", notice: null });
          void deps.getClient().capture({ ...state.scope, phase: "recognizing", utteranceId })
            .then(() => handleFinalText(gen, utteranceId, text))
            .catch(err => handleCaptureError(gen, stt, err));
        },
        onUtteranceTooLong: () => {
          if (!disposed && gen === localGen && state.phase === "listening") {
            patch({ utteranceId: null, partialText: "", notice: "单句超过 15 秒已忽略，请简短再说" });
          }
        },
    onIdleTimeout: () => {
          if (disposed || gen !== localGen) return;
          stopInternal("button", { reasonOverride: "deadline" });
          deps.onShowToast("60 秒未检测到说话，已自动退出连续语音操控并释放麦克风");
        },
        onSessionTimeout: () => {
          if (disposed || gen !== localGen) return;
          stopInternal("button", { reasonOverride: "deadline" });
          deps.onShowToast("连续语音操控已满 10 分钟，已自动退出并释放麦克风");
        },
        onError: err => handleCaptureError(gen, stt, err),
      };

      const preferWavCapture = needsWavCloudStt(env.voiceConfig);
      const controller = micFactory({ stt, scope, locale, localAsrModel, useOnnxStreaming, preferWavCapture, localBridge: client.local, callbacks });
      mic = controller;
      const ok = await controller.start();
      if (!ok || disposed || gen !== localGen) { if (mic === controller) { mic = null; controller.stop(); } return false; }
      return true;
    },

    stop(why: VoiceModeStopWhy) { stopInternal(why); },
    interruptSpeaking() { if (!disposed && state.phase === "speaking" && state.scope) { deps.stopAudio(); resumeListening(localGen); } },
    finishCurrentUtterance() { if (state.phase === "listening") mic?.finishCurrentUtterance(); },
    sendPreviewNow() { if (state.preview && state.active) void submitUtterance(localGen, state.preview.utteranceId, state.preview.text); },
    cancelPreviewToListening() { if (state.phase === "preview" && state.active) resumeListening(localGen, "已撤回本句，可继续说下一句"); },
    editPreviewDraft() {
      if (!state.preview || !state.active) return;
      deps.onAppendDraft(state.preview.text);
      resumeListening(localGen, "已放入输入框，输入框非空时不会自动覆盖发送");
    },
    async switchToCloudStt() {
      if (await deps.onSwitchToCloudStt() && !disposed) {
        emit(INITIAL_CONTINUOUS_VOICE_STATE);
        deps.onShowToast("已切换为云端语音识别，下次点击按钮生效；历史音频未上传");
      }
    },
    dismissError() { if (!state.active) emit(INITIAL_CONTINUOUS_VOICE_STATE); },
    syncEnv() {
      if (disposed || !state.active) return;
      const env = deps.getEnv();
      if (state.segmentId !== null && env.currentSegmentId !== state.segmentId) { stopInternal("blur"); return; }
      if (Boolean(state.backgrounded) !== env.pageInactive) patch({ backgrounded: env.pageInactive });
      if (pendingSpeakUtteranceId && state.phase === "listening") {
        if (!env.autoSpeak || !env.ttsAvailable) { clearPendingSpeakTimer(); pendingSpeakUtteranceId = null; mic?.setListenMode("command"); return; }
        maybeSpeakReply(localGen, pendingSpeakUtteranceId === "reply" ? null : pendingSpeakUtteranceId);
      }
    },
    dispose() { disposed = true; stopInternal("unmount"); },
  };
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RunId, SegmentId, VoiceModeSend } from "@pios/contracts";
import { createVoiceModeClient } from "../api/voice-mode-client.ts";
import type { Phase3Actions } from "./usePhase3Actions.ts";
import { publishVoiceModeActive, subscribeVoiceModeStream, useVoiceModeTransport } from "./useVoiceModeFrames.ts";
import { useVoiceModePrefs } from "./voice-mode-prefs.ts";
import {
  createContinuousVoiceEngine, type ContinuousEnvSnapshot, type ContinuousReplySnapshot,
  type ContinuousVoiceEngine, type ContinuousVoiceState,
} from "./voice-mode-engine.ts";

export interface UseContinuousVoiceModeParams {
  readonly phase3: Phase3Actions;
  readonly currentSegmentId?: SegmentId | null | undefined;
  readonly activeChatRunId: RunId | null;
  readonly hasUnsentDraft: boolean;
  readonly hasAttachments: boolean;
  readonly hasPendingApproval: boolean;
  readonly ttsAvailable: boolean;
  readonly autoSpeak: boolean;
  readonly latestAssistantReply?: ContinuousReplySnapshot | null | undefined;
  readonly onAppendDraft: (text: string) => void;
  readonly onShowToast: (msg: string) => void;
}

const isDocInactive = (): boolean =>
  typeof document !== "undefined"
  && (document.hidden || (typeof document.hasFocus === "function" && !document.hasFocus()));

export function useContinuousVoiceMode({
  phase3,
  currentSegmentId = null,
  activeChatRunId,
  hasUnsentDraft,
  hasAttachments,
  hasPendingApproval,
  ttsAvailable,
  autoSpeak,
  latestAssistantReply = null,
  onAppendDraft,
  onShowToast,
}: UseContinuousVoiceModeParams) {
  const transport = useVoiceModeTransport();
  const [prefs, updatePrefs] = useVoiceModePrefs();
  const [pageInactive, setPageInactive] = useState<boolean>(isDocInactive);

  const clientRef = useRef(createVoiceModeClient(transport));
  clientRef.current = createVoiceModeClient(transport);

  const envRef = useRef<ContinuousEnvSnapshot>({
    voiceConfig: phase3.voiceConfig,
    currentSegmentId,
    activeChatRunId,
    hasUnsentDraft,
    hasAttachments,
    hasPendingApproval,
    pageInactive,
    sendPolicy: prefs.sendPolicy,
    autoSpeak,
    ttsAvailable,
    latestAssistantReply,
  });
  envRef.current = {
    voiceConfig: phase3.voiceConfig,
    currentSegmentId,
    activeChatRunId,
    hasUnsentDraft,
    hasAttachments,
    hasPendingApproval,
    pageInactive,
    sendPolicy: prefs.sendPolicy,
    autoSpeak,
    ttsAvailable,
    latestAssistantReply,
  };

  const callbacksRef = useRef({ phase3, onAppendDraft, onShowToast });
  callbacksRef.current = { phase3, onAppendDraft, onShowToast };

  const engineRef = useRef<ContinuousVoiceEngine | null>(null);
  const [state, setState] = useState<ContinuousVoiceState>(() => {
    const engine = createContinuousVoiceEngine({
      getClient: () => clientRef.current,
      getEnv: () => envRef.current,
      subscribeStream: subscribeVoiceModeStream,
      speakText: (text, id) => callbacksRef.current.phase3.speakText(text, id),
      stopAudio: () => callbacksRef.current.phase3.stopAudio(true),
      onAppendDraft: text => callbacksRef.current.onAppendDraft(text),
      onShowToast: msg => callbacksRef.current.onShowToast(msg),
      onSwitchToCloudStt: async () => {
        const res = await callbacksRef.current.phase3.saveVoiceConfig(
          { sttMode: "openai_compat" },
          "已切换为云端语音识别，下次开启生效",
        );
        return res.ok;
      },
      onStateChange: next => setState(next),
    });
    engineRef.current = engine;
    return engine.getState();
  });

  useEffect(() => {
    publishVoiceModeActive(state.active);
  }, [state.active]);

  useEffect(() => () => {
    publishVoiceModeActive(false);
    engineRef.current?.dispose();
  }, []);

  useEffect(() => {
    engineRef.current?.syncEnv();
  }, [
    currentSegmentId, pageInactive, latestAssistantReply?.id, latestAssistantReply?.text,
    autoSpeak, ttsAvailable, hasUnsentDraft, hasAttachments, hasPendingApproval, activeChatRunId,
  ]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const onBlur = () => setPageInactive(true);
    const onFocus = () => setPageInactive(isDocInactive());
    const onVisibility = () => setPageInactive(isDocInactive());
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      if (!engineRef.current?.getState().active) return;
      e.preventDefault();
      engineRef.current.stop("escape");
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  const start = useCallback(() => engineRef.current?.start() ?? Promise.resolve(false), []);
  const stop = useCallback(() => engineRef.current?.stop("button"), []);
  const interruptSpeaking = useCallback(() => engineRef.current?.interruptSpeaking(), []);
  const finishCurrentUtterance = useCallback(() => engineRef.current?.finishCurrentUtterance(), []);
  const sendPreviewNow = useCallback(() => engineRef.current?.sendPreviewNow(), []);
  const cancelPreviewToListening = useCallback(() => engineRef.current?.cancelPreviewToListening(), []);
  const editPreviewDraft = useCallback(() => engineRef.current?.editPreviewDraft(), []);
  const switchToCloudStt = useCallback(() => { void engineRef.current?.switchToCloudStt(); }, []);
  const dismissError = useCallback(() => engineRef.current?.dismissError(), []);
  const setSendPolicy = useCallback((sendPolicy: VoiceModeSend) => updatePrefs({ sendPolicy }), [updatePrefs]);

  return useMemo(() => ({
    state,
    prefs,
    updatePrefs,
    setSendPolicy,
    start,
    stop,
    interruptSpeaking,
    finishCurrentUtterance,
    sendPreviewNow,
    cancelPreviewToListening,
    editPreviewDraft,
    switchToCloudStt,
    dismissError,
  }), [
    state, prefs, updatePrefs, setSendPolicy, start, stop, interruptSpeaking, finishCurrentUtterance,
    sendPreviewNow, cancelPreviewToListening, editPreviewDraft, switchToCloudStt, dismissError,
  ]);
}

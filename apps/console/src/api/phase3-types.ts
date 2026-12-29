import type {
  AssistantVaultEntryInput, AssistantVaultEntryView, EvolutionEffectView, EvolutionReflectResult,
  ExtChannelInput, ExtChannelSendResult, ExtChannelView, ExtVoiceReplyMode, ExtWeixinQrPollResult,
  ExtWeixinQrStartResult, LocalAsrModelId, LocalAsrStatusView,
  LocalKwsStatusView, LocalTtsModelId, LocalTtsStatusView,
  ProactiveCreateInput, ProactiveDeliveryView, ProactiveItemView, ProactiveListFilter,
  ProactivePolicyPatch, ProactivePolicyView, ProactiveRescheduleInput, RoutineInput,
  RoutineRunResult, RoutineView, SegmentId, VoiceConfigPatch, VoiceConfigView,
  VoiceModeCapturePhase, VoiceModeReplies, VoiceModeScope, VoiceModeSend, VoiceModeStopWhy,
  VoiceModeStt, VoiceSpeakResult, VoiceTranscribeResult,
} from "@pios/contracts";
import type { ConsoleProjection } from "./types.ts";

export interface Phase3Transport {
  reflectEvolution(): Promise<{
    readonly result: EvolutionReflectResult;
    readonly projection: ConsoleProjection | null;
  }>;
  listEvolutionEffects(): Promise<readonly EvolutionEffectView[]>;

  listRoutines(): Promise<readonly RoutineView[]>;
  putRoutine(input: RoutineInput): Promise<RoutineView>;
  toggleRoutine(id: string, enabled: boolean): Promise<RoutineView>;
  removeRoutine(id: string): Promise<Readonly<{ id: string; removed: true }>>;
  runRoutineNow(id: string): Promise<RoutineRunResult>;

  getVoiceConfig(): Promise<VoiceConfigView>;
  setVoiceConfig(patch: VoiceConfigPatch): Promise<VoiceConfigView>;
  speakVoice(text: string): Promise<VoiceSpeakResult>;
  stopVoice(): Promise<Readonly<{ stopped: boolean }>>;
  transcribeVoice(audioBase64: string, mediaType: string): Promise<VoiceTranscribeResult>;
  getLocalAsrStatus?(): Promise<LocalAsrStatusView>;
  installLocalAsr?(
    model: LocalAsrModelId,
    opts?: { readonly proxyId?: string | null; readonly mirror?: string | null },
  ): Promise<LocalAsrStatusView>;
  cancelLocalAsr?(): Promise<LocalAsrStatusView>;
  uninstallLocalAsr?(model?: LocalAsrModelId): Promise<LocalAsrStatusView>;
  getLocalTtsStatus?(): Promise<LocalTtsStatusView>;
  installLocalTts?(
    model: LocalTtsModelId,
    opts?: { readonly proxyId?: string | null; readonly mirror?: string | null },
  ): Promise<LocalTtsStatusView>;
  cancelLocalTts?(): Promise<LocalTtsStatusView>;
  uninstallLocalTts?(model?: LocalTtsModelId): Promise<LocalTtsStatusView>;
  getLocalKwsStatus?(): Promise<LocalKwsStatusView>;
  installLocalKws?(
    opts?: { readonly proxyId?: string | null; readonly mirror?: string | null },
  ): Promise<LocalKwsStatusView>;
  cancelLocalKws?(): Promise<LocalKwsStatusView>;
  uninstallLocalKws?(): Promise<LocalKwsStatusView>;

  voiceModeStart?(input: {
    readonly segmentId: SegmentId;
    readonly stt: VoiceModeStt;
    readonly send: VoiceModeSend;
  }): Promise<VoiceModeReplies["voice.mode.start"]>;
  voiceModeKeepalive?(scope: VoiceModeScope): Promise<VoiceModeReplies["voice.mode.keepalive"]>;
  voiceModeCapture?(
    input: VoiceModeScope & { readonly phase: VoiceModeCapturePhase; readonly utteranceId: string | null },
  ): Promise<VoiceModeReplies["voice.mode.capture"]>;
  voiceModeTranscribe?(
    input: VoiceModeScope & {
      readonly utteranceId: string;
      readonly purpose: "command" | "stop_only";
      readonly audioBase64: string;
      readonly mediaType: string;
    },
  ): Promise<VoiceModeReplies["voice.mode.transcribe"]>;
  voiceModeSubmit?(
    input: VoiceModeScope & { readonly utteranceId: string; readonly text: string },
  ): Promise<VoiceModeReplies["voice.mode.submit"]>;
  voiceModeStop?(
    input: VoiceModeScope & { readonly why: VoiceModeStopWhy },
  ): Promise<VoiceModeReplies["voice.mode.stop"]>;
  voiceModeStatus?(scope: VoiceModeScope): Promise<VoiceModeReplies["voice.mode.status"]>;

  listExtChannels(): Promise<readonly ExtChannelView[]>;
  putExtChannel(channel: ExtChannelInput): Promise<ExtChannelView>;
  removeExtChannel(id: string): Promise<Readonly<{ id: string; removed: true }>>;
  testExtChannel(id: string): Promise<ExtChannelView>;
  sendExtChannel(id: string, text: string): Promise<ExtChannelSendResult>;
  startWeixinQr?(opts?: { readonly endpoint?: string | null; readonly proxyId?: string | null }): Promise<ExtWeixinQrStartResult>;
  pollWeixinQr?(opts: {
    readonly qrcode: string;
    readonly channelId?: string | null;
    readonly name?: string | null;
    readonly endpoint?: string | null;
    readonly proxyId?: string | null;
    readonly voiceReplyMode?: ExtVoiceReplyMode | null;
  }): Promise<ExtWeixinQrPollResult>;

  listVault(): Promise<readonly AssistantVaultEntryView[]>;
  putVaultEntry(entry: AssistantVaultEntryInput): Promise<AssistantVaultEntryView>;
  removeVaultEntry(id: string): Promise<Readonly<{ id: string; removed: true }>>;
  testVaultEntry(id: string): Promise<AssistantVaultEntryView>;

  listProactiveItems(filter?: ProactiveListFilter): Promise<readonly ProactiveItemView[]>;
  createProactiveItem(input: ProactiveCreateInput): Promise<ProactiveItemView>;
  rescheduleProactiveItem(input: ProactiveRescheduleInput): Promise<ProactiveItemView>;
  cancelProactiveItem(id: string, expectedRev?: number, reason?: string): Promise<ProactiveItemView>;
  getProactivePolicy(): Promise<ProactivePolicyView>;
  setProactivePolicy(expectedRev: number, patch: ProactivePolicyPatch): Promise<ProactivePolicyView>;
  listProactiveDeliveries(filter?: { itemId?: string; limit?: number }): Promise<readonly ProactiveDeliveryView[]>;
}

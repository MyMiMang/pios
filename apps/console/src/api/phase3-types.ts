import type {
  AssistantVaultEntryInput, AssistantVaultEntryView, EvolutionEffectView, EvolutionReflectResult,
  ExtChannelInput, ExtChannelSendResult, ExtChannelView, ProactiveCreateInput, ProactiveDeliveryView,
  ProactiveItemView, ProactiveListFilter, ProactivePolicyPatch, ProactivePolicyView,
  ProactiveRescheduleInput, RoutineInput, RoutineRunResult, RoutineView, VoiceConfigPatch,
  VoiceConfigView, VoiceSpeakResult, VoiceTranscribeResult,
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

  listExtChannels(): Promise<readonly ExtChannelView[]>;
  putExtChannel(channel: ExtChannelInput): Promise<ExtChannelView>;
  removeExtChannel(id: string): Promise<Readonly<{ id: string; removed: true }>>;
  testExtChannel(id: string): Promise<ExtChannelView>;
  sendExtChannel(id: string, text: string): Promise<ExtChannelSendResult>;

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

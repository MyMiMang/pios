import type { VoiceModeCommand, VoiceModeReplies } from "./voice-control-mode.ts";
import type { ProactiveCommand, ProactiveReplies } from "./proactive.ts";
export * from "./proactive.ts";
import type { EvolutionProposal, MemoryId, ProposalId, ProposalView } from "./learning.ts";
import type { MessageId, ModelPick, ModelRef, RoleId, UtcMillis } from "./organization.ts";

export type EvolutionReflectResult = Readonly<{
  created: readonly ProposalView[];
  skippedReason: "no_new_evidence" | null;
}>;
export type EvolutionEffectView = Readonly<{
  proposalId: ProposalId;
  kind: EvolutionProposal["kind"];
  subject: string;
  title: string;
  status: "active" | "reverted";
  ruleId: MemoryId | null;
  skillId: string | null;
  skillVersion: number | null;
  appliedAt: UtcMillis;
  revertedAt: UtcMillis | null;
}>;

export type RoutineSchedule = Readonly<
  | { kind: "interval"; everyMinutes: number }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; weekday: number; hour: number; minute: number }
>;
export type RoutineHistoryEntry = Readonly<{
  runAt: UtcMillis;
  status: "ok" | "error";
  messageId: MessageId | null;
  detail: string;
}>;
export type RoutineView = Readonly<{
  id: string;
  name: string;
  prompt: string;
  enabled: boolean;
  schedule: RoutineSchedule;
  targetRoleId: RoleId | null;
  notifyChannelId: string | null;
  createdAt: UtcMillis;
  updatedAt: UtcMillis;
  lastRunAt: UtcMillis | null;
  nextRunAt: UtcMillis | null;
  lastStatus: "idle" | "ok" | "error";
  history: readonly RoutineHistoryEntry[];
}>;
export type RoutineInput = Readonly<{
  id?: string;
  name: string;
  prompt: string;
  enabled?: boolean;
  schedule: RoutineSchedule;
  targetRoleId?: RoleId | null;
  notifyChannelId?: string | null;
}>;
export type RoutineRunResult = Readonly<{
  routine: RoutineView;
  messageId: MessageId | null;
}>;

export type VoiceCloudTtsProvider = "openai_compat" | "volcengine" | "minimax" | "dashscope" | "fish_audio" | "elevenlabs" | "azure";
export type VoiceCloudSttProvider = "openai_compat" | "volcengine" | "dashscope" | "deepgram" | "azure" | "elevenlabs";
export type VoiceTtsMode = "off" | "macos_say" | "win_sapi" | "local_onnx" | "openai_compat";
export type LocalAsrModelId = "sensevoice-small" | "paraformer-zh";
export type LocalAsrModelInfo = Readonly<{ id: LocalAsrModelId; name: string; description: string; sizeMb: number; installed: boolean }>;
export type LocalAsrStatusView = Readonly<{
  supported: boolean; state: "not_installed" | "installing" | "ready" | "failed";
  runtimeInstalled: boolean; activeModel: LocalAsrModelId | null; installingModel: LocalAsrModelId | null;
  progress: import("./runtime.ts").InstallProgress | null; error: import("./ipc.ts").ErrorCode | null;
  models: readonly LocalAsrModelInfo[]; model?: LocalAsrModelId;
}>;
export type LocalTtsModelId = "melo-zh-en" | "kokoro-zh-v1_1";
export type LocalTtsSpeakerId = "zf_001" | "zf_002" | "zf_078" | "zm_009" | "zm_052";
export type LocalKwsModelId = "kws-zh-en-3m";
export type WakeWordPhrase = "nihao_paisi" | "hai_paisi";
export type LocalTtsModelInfo = Readonly<Omit<LocalAsrModelInfo, "id"> & { id: LocalTtsModelId }>;
type VoiceInstallStatus = Pick<LocalAsrStatusView, "supported" | "state" | "runtimeInstalled" | "progress" | "error">;
export type LocalTtsStatusView = Readonly<VoiceInstallStatus & {
  activeModel: LocalTtsModelId | null; installingModel: LocalTtsModelId | null; models: readonly LocalTtsModelInfo[];
}>;
export type LocalKwsStatusView = Readonly<VoiceInstallStatus & { installed: boolean; sizeMb: number }>;
export type VoiceSttMode = "local_onnx" | "off" | "openai_compat" | "local_streaming";
export type VoiceLocalLocale = "zh-CN" | "en-US";
export type VoiceControlModelIssue = "not_in_allowed_models" | "channel_unavailable" | "unsupported_transport" |
  "no_streaming" | "no_abort" | "no_thinking_off" | "no_slow_thinking" | "no_image_input";
export type VoiceModelCandidateDiagnosis = Readonly<{
  provider: string; model: string; supportsImageInput: boolean; ready: boolean;
  canUseAsVoiceFast: boolean; canUseAsVoiceSlow: boolean;
  effectiveFastThinking: string | null; effectiveSlowThinking: string | null;
  issue: VoiceControlModelIssue | null; reason: string | null;
}>;
export type VoiceControlModelStatus = Readonly<{
  usable: boolean;
  source: "front" | "override" | "chat_routes" | "auto";
  effective: ModelRef | null;
  effectiveFast?: ModelPick | null; effectiveSlow?: ModelPick | null;
  candidates?: readonly VoiceModelCandidateDiagnosis[];
  issue: VoiceControlModelIssue | null;
  message: string | null;
}>;
export type VoiceConfigView = Readonly<{
  enabled: boolean;
  ttsMode: VoiceTtsMode;
  ttsVoice: string;
  sttMode: VoiceSttMode;
  localAsrModel?: LocalAsrModelId;
  localAsrStatus?: LocalAsrStatusView;
  localTtsModel?: LocalTtsModelId;
  localTtsSpeaker?: LocalTtsSpeakerId;
  localTtsSpeed?: number;
  localTtsStatus?: LocalTtsStatusView;
  ttsPresetId?: string | null;
  wakeWordEnabled?: boolean;
  wakeWordPhrase?: WakeWordPhrase;
  hotkeyEnabled?: boolean;
  hotkeyShortcut?: string | null;
  localKwsStatus?: LocalKwsStatusView;
  localLocale?: VoiceLocalLocale;
  endpoint: string;
  ttsModel: string;
  sttModel: string;
  proxyId: string | null;
  hasApiKey: boolean;
  ttsProvider?: VoiceCloudTtsProvider;
  ttsAppId?: string | null;
  ttsRegion?: string | null;
  sttProvider?: VoiceCloudSttProvider;
  sttPresetId?: string | null;
  sttEndpoint?: string | null;
  sttAppId?: string | null;
  sttRegion?: string | null;
  hasSttApiKey?: boolean;
  controlModel?: ModelRef | null;
  controlModelStatus?: VoiceControlModelStatus;
}>;
export type VoiceConfigPatch = Readonly<
  Partial<Omit<VoiceConfigView, "hasApiKey" | "hasSttApiKey" | "controlModelStatus" | "localAsrStatus" | "localTtsStatus" | "localKwsStatus">> & {
    apiKey?: string;
    clearApiKey?: boolean;
    sttApiKey?: string;
    clearSttApiKey?: boolean;
  }
>;
export type VoiceSpeakResult = Readonly<{
  mode: VoiceTtsMode;
  ok: true;
  audioBase64?: string;
  mediaType?: string;
}>;
export type VoiceTranscribeResult = Readonly<{
  text: string;
  model: string;
}>;

export type ExtChannelKind = "webhook" | "feishu" | "telegram" | "weixin";
export type ExtVoiceReplyMode = "on_request" | "always" | "off";
export type ExtChannelConnectionState = "off" | "connecting" | "connected" | "error" | "session_expired";
export type ExtChannelView = Readonly<{
  id: string;
  name: string;
  kind: ExtChannelKind;
  enabled: boolean;
  endpoint: string | null;
  chatId: string | null;
  appId?: string | null;
  accountId?: string | null;
  proxyId: string | null;
  hasSecret: boolean;
  bidirectional?: boolean;
  ownerPeerId?: string | null;
  voiceReplyMode?: ExtVoiceReplyMode;
  connectionState?: ExtChannelConnectionState;
  lastInboundAt?: UtcMillis | null;
  lastTestAt: UtcMillis | null;
  lastTestOk: boolean | null;
  lastError: string | null;
}>;
export type ExtChannelInput = Readonly<{
  id?: string;
  name: string;
  kind: ExtChannelKind;
  enabled?: boolean;
  endpoint?: string | null;
  chatId?: string | null;
  appId?: string | null;
  accountId?: string | null;
  proxyId?: string | null;
  secret?: string;
  clearSecret?: boolean;
  bidirectional?: boolean;
  ownerPeerId?: string | null;
  voiceReplyMode?: ExtVoiceReplyMode;
}>;
export type ExtWeixinQrStartResult = Readonly<{
  qrcode: string;
  qrcodeUrl: string;
}>;
export type ExtWeixinQrPollResult = Readonly<{
  status: "wait" | "scanned" | "confirmed" | "expired";
  channel?: ExtChannelView;
  botId?: string | null;
  ownerPeerId?: string | null;
}>;
export type ExtChannelSendResult = Readonly<{
  id: string;
  ok: true;
  statusCode: number;
  detail: string;
}>;

export type Phase3Command = ProactiveCommand | VoiceModeCommand | Readonly<
  | { kind: "evolution.reflect" }
  | { kind: "evolution.effects" }
  | { kind: "routine.list" }
  | ({ kind: "routine.put" } & RoutineInput)
  | { kind: "routine.toggle"; id: string; enabled: boolean }
  | { kind: "routine.remove"; id: string }
  | { kind: "routine.run_now"; id: string }
  | { kind: "voice.config.get" }
  | { kind: "voice.config.set"; patch: VoiceConfigPatch }
  | { kind: "voice.asr.status" }
  | { kind: "voice.asr.install"; model: LocalAsrModelId; proxyId?: string | null; mirror?: string | null }
  | { kind: "voice.asr.cancel" }
  | { kind: "voice.asr.uninstall"; model?: LocalAsrModelId }
  | { kind: "voice.tts.status" }
  | { kind: "voice.tts.install"; model: LocalTtsModelId; proxyId?: string | null; mirror?: string | null }
  | { kind: "voice.tts.cancel" }
  | { kind: "voice.tts.uninstall"; model?: LocalTtsModelId }
  | { kind: "voice.kws.status" }
  | { kind: "voice.kws.install"; proxyId?: string | null; mirror?: string | null }
  | { kind: "voice.kws.cancel" }
  | { kind: "voice.kws.uninstall" }
  | { kind: "voice.speak"; text: string }
  | { kind: "voice.stop" }
  | { kind: "voice.transcribe"; audioBase64: string; mediaType: string }
  | { kind: "ext.channels.list" }
  | { kind: "ext.channels.put"; channel: ExtChannelInput }
  | { kind: "ext.channels.remove"; id: string }
  | { kind: "ext.channels.test"; id: string }
  | { kind: "ext.channels.send"; id: string; text: string }
  | { kind: "ext.channels.weixin.qr_start"; endpoint?: string | null; proxyId?: string | null }
  | {
    kind: "ext.channels.weixin.qr_poll";
    qrcode: string;
    channelId?: string | null;
    name?: string | null;
    endpoint?: string | null;
    proxyId?: string | null;
    voiceReplyMode?: ExtVoiceReplyMode | null;
  }
>;

export type Phase3Replies = ProactiveReplies & VoiceModeReplies & {
  "evolution.reflect": EvolutionReflectResult;
  "evolution.effects": readonly EvolutionEffectView[];
  "routine.list": readonly RoutineView[];
  "routine.put": RoutineView;
  "routine.toggle": RoutineView;
  "routine.remove": Readonly<{ id: string; removed: true }>;
  "routine.run_now": RoutineRunResult;
  "voice.config.get": VoiceConfigView;
  "voice.config.set": VoiceConfigView;
  "voice.asr.status": LocalAsrStatusView;
  "voice.asr.install": LocalAsrStatusView;
  "voice.asr.cancel": LocalAsrStatusView;
  "voice.asr.uninstall": LocalAsrStatusView;
  "voice.tts.status": LocalTtsStatusView;
  "voice.tts.install": LocalTtsStatusView;
  "voice.tts.cancel": LocalTtsStatusView;
  "voice.tts.uninstall": LocalTtsStatusView;
  "voice.kws.status": LocalKwsStatusView;
  "voice.kws.install": LocalKwsStatusView;
  "voice.kws.cancel": LocalKwsStatusView;
  "voice.kws.uninstall": LocalKwsStatusView;
  "voice.speak": VoiceSpeakResult;
  "voice.stop": Readonly<{ stopped: boolean }>;
  "voice.transcribe": VoiceTranscribeResult;
  "ext.channels.list": readonly ExtChannelView[];
  "ext.channels.put": ExtChannelView;
  "ext.channels.remove": Readonly<{ id: string; removed: true }>;
  "ext.channels.test": ExtChannelView;
  "ext.channels.send": ExtChannelSendResult;
  "ext.channels.weixin.qr_start": ExtWeixinQrStartResult;
  "ext.channels.weixin.qr_poll": ExtWeixinQrPollResult;
};

export function isPhase3CommandName(name: string): boolean {
  const normalized = name.normalize("NFKC").replaceAll("__", ".").toLowerCase();
  return /^(?:proactive|routine|voice|ext\.channels|evolution\.(?:reflect|effects))(?:\.|$)/.test(normalized);
}

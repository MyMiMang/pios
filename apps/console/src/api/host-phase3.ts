import type {
  AssistantVaultEntryInput, ExtChannelInput, LocalAsrModelId, LocalTtsModelId, ProactiveCreateInput,
  ProactiveListFilter, ProactivePolicyPatch, ProactiveRescheduleInput, RoutineInput, VoiceConfigPatch,
} from "@pios/contracts";
import type { CallBusinessFn } from "./host-tools-admin.ts";
import type { Phase3Transport } from "./phase3-types.ts";
import type { ConsoleProjection } from "./types.ts";

export function createHostPhase3(deps: {
  readonly callBusiness: CallBusinessFn;
  readonly syncAll: () => Promise<ConsoleProjection>;
  readonly isInitialized: () => boolean;
}): Phase3Transport {
  const { callBusiness, syncAll, isInitialized } = deps;

  return {
    async reflectEvolution() {
      const result = await callBusiness({ kind: "evolution.reflect" }, "learning_evolution");
      const projection = result.created.length > 0 && isInitialized() ? await syncAll() : null;
      return { result, projection };
    },
    async listEvolutionEffects() {
      return callBusiness({ kind: "evolution.effects" }, "learning_evolution");
    },

    async listRoutines() {
      return callBusiness({ kind: "routine.list" }, "general");
    },
    async putRoutine(input: RoutineInput) {
      return callBusiness(
        {
          kind: "routine.put",
          ...(input.id ? { id: input.id } : {}),
          name: input.name,
          prompt: input.prompt,
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          schedule: input.schedule,
          ...(input.targetRoleId !== undefined ? { targetRoleId: input.targetRoleId } : {}),
          ...(input.notifyChannelId !== undefined ? { notifyChannelId: input.notifyChannelId } : {}),
        },
        "general",
      );
    },
    async toggleRoutine(id: string, enabled: boolean) {
      return callBusiness({ kind: "routine.toggle", id, enabled }, "general");
    },
    async removeRoutine(id: string) {
      return callBusiness({ kind: "routine.remove", id }, "general");
    },
    async runRoutineNow(id: string) {
      return callBusiness({ kind: "routine.run_now", id }, "general");
    },

    async getVoiceConfig() {
      return callBusiness({ kind: "voice.config.get" }, "general");
    },
    async setVoiceConfig(patch: VoiceConfigPatch) {
      return callBusiness({ kind: "voice.config.set", patch }, "general");
    },
    async speakVoice(text: string) {
      return callBusiness({ kind: "voice.speak", text }, "general");
    },
    async stopVoice() {
      return callBusiness({ kind: "voice.stop" }, "general");
    },
    async transcribeVoice(audioBase64: string, mediaType: string) {
      return callBusiness({ kind: "voice.transcribe", audioBase64, mediaType }, "general");
    },
    async getLocalAsrStatus() {
      return callBusiness({ kind: "voice.asr.status" }, "general");
    },
    async installLocalAsr(
      model: LocalAsrModelId,
      opts?: { readonly proxyId?: string | null; readonly mirror?: string | null },
    ) {
      return callBusiness(
        {
          kind: "voice.asr.install",
          model,
          ...(opts?.proxyId !== undefined ? { proxyId: opts.proxyId } : {}),
          ...(opts?.mirror !== undefined ? { mirror: opts.mirror } : {}),
        },
        "general",
      );
    },
    async cancelLocalAsr() {
      return callBusiness({ kind: "voice.asr.cancel" }, "general");
    },
    async uninstallLocalAsr(model?: LocalAsrModelId) {
      return callBusiness(
        { kind: "voice.asr.uninstall", ...(model !== undefined ? { model } : {}) },
        "general",
      );
    },
    async getLocalTtsStatus() {
      return callBusiness({ kind: "voice.tts.status" }, "general");
    },
    async installLocalTts(
      model: LocalTtsModelId,
      opts?: { readonly proxyId?: string | null; readonly mirror?: string | null },
    ) {
      return callBusiness(
        {
          kind: "voice.tts.install",
          model,
          ...(opts?.proxyId !== undefined ? { proxyId: opts.proxyId } : {}),
          ...(opts?.mirror !== undefined ? { mirror: opts.mirror } : {}),
        },
        "general",
      );
    },
    async cancelLocalTts() {
      return callBusiness({ kind: "voice.tts.cancel" }, "general");
    },
    async uninstallLocalTts(model?: LocalTtsModelId) {
      return callBusiness(
        { kind: "voice.tts.uninstall", ...(model !== undefined ? { model } : {}) },
        "general",
      );
    },
    async getLocalKwsStatus() {
      return callBusiness({ kind: "voice.kws.status" }, "general");
    },
    async installLocalKws(opts?: { readonly proxyId?: string | null; readonly mirror?: string | null }) {
      return callBusiness(
        {
          kind: "voice.kws.install",
          ...(opts?.proxyId !== undefined ? { proxyId: opts.proxyId } : {}),
          ...(opts?.mirror !== undefined ? { mirror: opts.mirror } : {}),
        },
        "general",
      );
    },
    async cancelLocalKws() {
      return callBusiness({ kind: "voice.kws.cancel" }, "general");
    },
    async uninstallLocalKws() {
      return callBusiness({ kind: "voice.kws.uninstall" }, "general");
    },

    async voiceModeStart(input) {
      return callBusiness(
        { kind: "voice.mode.start", segmentId: input.segmentId, stt: input.stt, send: input.send },
        "general",
      );
    },
    async voiceModeKeepalive(scope) {
      return callBusiness(
        { kind: "voice.mode.keepalive", modeId: scope.modeId, generation: scope.generation },
        "general",
      );
    },
    async voiceModeCapture(input) {
      return callBusiness(
        {
          kind: "voice.mode.capture",
          modeId: input.modeId,
          generation: input.generation,
          phase: input.phase,
          utteranceId: input.utteranceId,
        },
        "general",
      );
    },
    async voiceModeTranscribe(input) {
      return callBusiness(
        {
          kind: "voice.mode.transcribe",
          modeId: input.modeId,
          generation: input.generation,
          utteranceId: input.utteranceId,
          purpose: input.purpose,
          audioBase64: input.audioBase64,
          mediaType: input.mediaType,
        },
        "general",
      );
    },
    async voiceModeSubmit(input) {
      return callBusiness(
        {
          kind: "voice.mode.submit",
          modeId: input.modeId,
          generation: input.generation,
          utteranceId: input.utteranceId,
          text: input.text,
        },
        "general",
      );
    },
    async voiceModeStop(input) {
      return callBusiness(
        { kind: "voice.mode.stop", modeId: input.modeId, generation: input.generation, why: input.why },
        "general",
      );
    },
    async voiceModeStatus(scope) {
      return callBusiness(
        { kind: "voice.mode.status", modeId: scope.modeId, generation: scope.generation },
        "general",
      );
    },

    async listExtChannels() {
      return callBusiness({ kind: "ext.channels.list" }, "general");
    },
    async putExtChannel(channel: ExtChannelInput) {
      return callBusiness({ kind: "ext.channels.put", channel }, "general");
    },
    async removeExtChannel(id: string) {
      return callBusiness({ kind: "ext.channels.remove", id }, "general");
    },
    async testExtChannel(id: string) {
      return callBusiness({ kind: "ext.channels.test", id }, "general");
    },
    async sendExtChannel(id: string, text: string) {
      return callBusiness({ kind: "ext.channels.send", id, text }, "general");
    },
    async startWeixinQr(opts) {
      return callBusiness(
        {
          kind: "ext.channels.weixin.qr_start",
          ...(opts?.endpoint !== undefined ? { endpoint: opts.endpoint } : {}),
          ...(opts?.proxyId !== undefined ? { proxyId: opts.proxyId } : {}),
        },
        "general",
      );
    },
    async pollWeixinQr(opts) {
      return callBusiness(
        {
          kind: "ext.channels.weixin.qr_poll",
          qrcode: opts.qrcode,
          ...(opts.channelId !== undefined ? { channelId: opts.channelId } : {}),
          ...(opts.name !== undefined ? { name: opts.name } : {}),
          ...(opts.endpoint !== undefined ? { endpoint: opts.endpoint } : {}),
          ...(opts.proxyId !== undefined ? { proxyId: opts.proxyId } : {}),
          ...(opts.voiceReplyMode !== undefined ? { voiceReplyMode: opts.voiceReplyMode } : {}),
        },
        "general",
      );
    },

    async listVault() {
      return callBusiness({ kind: "vault.list" }, "general");
    },
    async putVaultEntry(entry: AssistantVaultEntryInput) {
      return callBusiness({ kind: "vault.put", entry }, "general");
    },
    async removeVaultEntry(id: string) {
      return callBusiness({ kind: "vault.remove", id }, "general");
    },
    async testVaultEntry(id: string) {
      return callBusiness({ kind: "vault.test", id }, "general");
    },

    async listProactiveItems(filter?: ProactiveListFilter) {
      return callBusiness(
        {
          kind: "proactive.list",
          ...(filter?.status !== undefined ? { status: filter.status } : {}),
          ...(filter?.includeFinished !== undefined ? { includeFinished: filter.includeFinished } : {}),
        },
        "general",
      );
    },
    async createProactiveItem(input: ProactiveCreateInput) {
      return callBusiness({ kind: "proactive.create", ...input }, "general");
    },
    async rescheduleProactiveItem(input: ProactiveRescheduleInput) {
      return callBusiness({ kind: "proactive.reschedule", ...input }, "general");
    },
    async cancelProactiveItem(id: string, expectedRev?: number, reason?: string) {
      return callBusiness(
        {
          kind: "proactive.cancel",
          id,
          ...(expectedRev !== undefined ? { expectedRev } : {}),
          ...(reason !== undefined ? { reason } : {}),
        },
        "general",
      );
    },
    async getProactivePolicy() {
      return callBusiness({ kind: "proactive.policy.get" }, "general");
    },
    async setProactivePolicy(expectedRev: number, patch: ProactivePolicyPatch) {
      return callBusiness({ kind: "proactive.policy.set", expectedRev, patch }, "general");
    },
    async listProactiveDeliveries(filter?: { itemId?: string; limit?: number }) {
      return callBusiness(
        {
          kind: "proactive.deliveries",
          ...(filter?.itemId !== undefined ? { itemId: filter.itemId } : {}),
          ...(filter?.limit !== undefined ? { limit: filter.limit } : {}),
        },
        "general",
      );
    },
  };
}

import type {
  AssistantVaultEntryInput, AssistantVaultEntryView, EvidenceId, EvolutionEffectView, ExtChannelInput,
  ExtChannelSendResult, ExtChannelView, Id, MemoryId, MessageId, ProactiveCreateInput,
  ProactiveDeliveryView, ProactiveItemView, ProactiveListFilter, ProactivePolicyPatch,
  ProactivePolicyView, ProactiveRescheduleInput, ProposalId, ProposalView, RoutineInput,
  RoutineView, VersionId, VoiceConfigPatch, VoiceConfigView,
  VoiceSpeakResult, VoiceTranscribeResult,
} from "@pios/contracts";
import {
  createDemoLocalAsrHandlers, createDemoLocalKwsHandlers, createDemoLocalTtsHandlers,
} from "./demo-local-asr.ts";
import {
  computeNextDemoRun, evaluateDemoControlModelStatus, isDemoActiveProactive, parseDemoWhenText,
  sortProactive,
} from "./demo-phase3-helpers.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import type { Phase3Transport } from "./phase3-types.ts";
import type { ConsoleProjection } from "./types.ts";
import { createDemoVoiceModeHandlers } from "./voice-mode-demo.ts";

export function createDemoPhase3(deps: {
  readonly get: () => ConsoleProjection;
  readonly set: (next: ConsoleProjection) => void;
  readonly nextId: (prefix: string) => string;
}): Phase3Transport & { readonly reset: () => void } {
  let routines: RoutineView[] = [];
  let voiceConfig!: VoiceConfigView;
  let extChannels: ExtChannelView[] = [];
  let vaultEntries: AssistantVaultEntryView[] = [];
  let effects: EvolutionEffectView[] = [];
  let proactiveItems: ProactiveItemView[] = [];
  let proactiveDeliveries: ProactiveDeliveryView[] = [];
  const demoLocalAsr = createDemoLocalAsrHandlers();
  const demoLocalTts = createDemoLocalTtsHandlers();
  const demoLocalKws = createDemoLocalKwsHandlers();
  const demoVoiceMode = createDemoVoiceModeHandlers({ getVoiceConfig: () => voiceConfig, nextId: deps.nextId });
  const demoWxPolls = new Map<string, number>();
  let proactivePolicy!: ProactivePolicyView;
  let reflectedOnce = false;

  function seed() {
    const now = Date.now();
    routines = [{
      id: "rt_demo_morning",
      name: "每日晨间事项汇总",
      prompt: "帮我整理今天正在进行的小组项目进展，列出需要我确认的事项。",
      enabled: true,
      schedule: { kind: "daily", hour: 9, minute: 0 },
      targetRoleId: null,
      notifyChannelId: "ch_demo_feishu",
      createdAt: now - 86_400_000 * 3,
      updatedAt: now - 3_600_000,
      lastRunAt: now - 3_600_000,
      nextRunAt: computeNextDemoRun({ kind: "daily", hour: 9, minute: 0 }, now),
      lastStatus: "ok",
      history: [{
        runAt: now - 3_600_000, status: "ok",
        messageId: "msg-demo-rt-1" as MessageId, detail: "已派发给派司处理（演示记录）",
      }],
    }];
    demoLocalAsr.reset();
    demoLocalTts.reset();
    demoLocalKws.reset();
    voiceConfig = {
      enabled: false, ttsMode: "macos_say", ttsVoice: "Ting-Ting", sttMode: "off",
      ttsProvider: "openai_compat", ttsAppId: null, ttsRegion: null,
      sttProvider: "openai_compat", sttPresetId: null, sttEndpoint: null, sttAppId: null, sttRegion: null,
      hasSttApiKey: false,
      localAsrModel: "sensevoice-small", localAsrStatus: demoLocalAsr.getStatus(),
      localTtsModel: "melo-zh-en", localTtsSpeaker: "zf_078", localTtsSpeed: 1,
      localTtsStatus: demoLocalTts.getStatus(), ttsPresetId: null,
      wakeWordEnabled: false, wakeWordPhrase: "nihao_paisi", hotkeyEnabled: true,
      localKwsStatus: demoLocalKws.getStatus(), localLocale: "zh-CN",
      endpoint: "https://api.openai.com/v1", ttsModel: "tts-1", sttModel: "whisper-1",
      proxyId: null, hasApiKey: false, controlModel: null,
      controlModelStatus: evaluateDemoControlModelStatus(deps.get(), null),
    };
    demoVoiceMode.reset();
    extChannels = [{
      id: "ch_demo_feishu", name: "项目进展飞书群（示例）", kind: "feishu", enabled: true,
      endpoint: "https://open.feishu.cn/open-apis/bot/v2/hook/demo-placeholder",
      chatId: null, proxyId: null, hasSecret: true,
      lastTestAt: now - 7_200_000, lastTestOk: true, lastError: null,
    }];
    effects = [{
      proposalId: "lrn-overlap" as ProposalId, kind: "rule", subject: "schedule",
      title: "排期自动核查时间冲突", status: "active", ruleId: "mem-demo-overlap" as MemoryId,
      skillId: null, skillVersion: null, appliedAt: now - 43_200_000, revertedAt: null,
    }];
    const companyId = deps.get().snapshot.company.id;
    const segmentId = deps.get().snapshot.company.segmentId;
    const tomorrow15 = new Date(now);
    tomorrow15.setDate(tomorrow15.getDate() + 1);
    tomorrow15.setHours(15, 0, 0, 0);
    const tomorrowFireAt = tomorrow15.getTime();
    proactiveItems = [
      {
        id: "pro_demo_rent", companyId, title: "交下月房租",
        body: "记得转账交下月房租，并顺手核对水电费账单。",
        trigger: { kind: "once", fireAt: tomorrowFireAt }, status: "pending", segmentId,
        sourceMessageId: null, nextFireAt: tomorrowFireAt, firedAt: null, attemptCount: 0,
        cooldownUntil: null, claimUntil: null, lastDecision: null, lastDecisionReason: null,
        deliveredMessageId: null, dedupeKey: null, notifyChannelId: null, rev: 1,
        createdAt: now - 1_800_000, updatedAt: now - 1_800_000,
      },
      {
        id: "pro_demo_mission_done", companyId, title: "项目结项后提醒我验收",
        body: "新品发布会方案结项后，提醒我检查最终交付文档。",
        trigger: { kind: "event", eventKind: "mission.completed", missionId: null, departmentId: null },
        status: "pending", segmentId, sourceMessageId: null, nextFireAt: null, firedAt: null,
        attemptCount: 0, cooldownUntil: null, claimUntil: null, lastDecision: null,
        lastDecisionReason: null, deliveredMessageId: null, dedupeKey: null, notifyChannelId: null,
        rev: 1, createdAt: now - 3_600_000, updatedAt: now - 3_600_000,
      },
    ];
    proactivePolicy = {
      quietHoursEnabled: true, quietStartMinute: 1380, quietEndMinute: 480,
      maxPerHour: 3, maxPerDay: 12, cooldownMinutes: 30, rev: 1, updatedAt: now - 7_200_000,
    };
    proactiveDeliveries = [
      {
        id: "pdel_demo_1", companyId, itemId: "pro_demo_rent", action: "deferred",
        reason: "当前在静默时段，已自动推迟到白天再提醒", messageId: null, createdAt: now - 900_000,
      },
      {
        id: "pdel_demo_2", companyId, itemId: "pro_demo_mission_done", action: "speak",
        reason: "事项已到验收节点且近期未重复打扰，已在主对话轻声提醒", messageId: null,
        createdAt: now - 5_400_000,
      },
    ];
    reflectedOnce = false;
  }

  seed();

  return {
    reset: seed,

    async reflectEvolution() {
      if (reflectedOnce) {
        return { result: { created: [], skippedReason: "no_new_evidence" }, projection: null };
      }
      reflectedOnce = true;
      const cur = deps.get();
      const now = Date.now();
      const propId = deps.nextId("prop") as ProposalId;
      const patchVer = deps.nextId("ver") as VersionId;
      const evId = deps.nextId("ev") as EvidenceId;
      const created: ProposalView = {
        id: propId, proposer: cur.snapshot.executive.id,
        scope: { companyId: cur.snapshot.company.id, layer: "company", kind: "rule" },
        rev: 1, kind: "rule",
        target: { subject: "delivery-check" as Id<"subject">, version: patchVer, previous: null, rev: 1 },
        patch: patchVer, subject: "delivery-check", title: "交付前自动补全风险与前置条件说明",
        problemSummary: "近期有两次项目方案因为缺少场地进场前置条件说明被打回返工。",
        proposedChange: "所有排期与方案类交付在提交前自动附带前置条件和风险提醒清单。",
        checks: ["criteria", "review"], evidence: [evId], status: "proposed", active: false,
        evaluation: null, trial: null, applied: null, rollbackRef: null, createdAt: now, updatedAt: now,
      };
      const next: ConsoleProjection = {
        ...cur,
        learnings: [{
          id: propId, title: created.title, status: "pending",
          problem: created.problemSummary, solution: created.proposedChange, testResult: null,
        }, ...cur.learnings],
      };
      deps.set(next);
      return { result: { created: [created], skippedReason: null }, projection: next };
    },

    async listEvolutionEffects() {
      const cur = deps.get();
      return effects.map(ef => {
        const lrn = cur.learnings.find(l => l.id === ef.proposalId);
        if (!lrn) return ef;
        return {
          ...ef,
          status: lrn.status === "reverted" ? "reverted" : "active",
          revertedAt: lrn.status === "reverted" ? Date.now() : null,
        };
      });
    },

    async listRoutines() {
      return [...routines];
    },

    async putRoutine(input: RoutineInput) {
      const cleanName = input.name.trim();
      const cleanPrompt = input.prompt.trim();
      if (!cleanName || !cleanPrompt) throw new ConsoleApiError("bad_request");
      const now = Date.now();
      const id = input.id?.trim() || deps.nextId("rt");
      const existing = routines.find(r => r.id === id);
      const enabled = input.enabled ?? existing?.enabled ?? true;
      const next: RoutineView = {
        id, name: cleanName, prompt: cleanPrompt, enabled, schedule: input.schedule,
        targetRoleId: input.targetRoleId ?? null, notifyChannelId: input.notifyChannelId ?? null,
        createdAt: existing?.createdAt ?? now, updatedAt: now,
        lastRunAt: existing?.lastRunAt ?? null,
        nextRunAt: enabled ? computeNextDemoRun(input.schedule, now) : null,
        lastStatus: existing?.lastStatus ?? "idle", history: existing?.history ?? [],
      };
      routines = existing ? routines.map(r => (r.id === id ? next : r)) : [next, ...routines];
      return next;
    },

    async toggleRoutine(id: string, enabled: boolean) {
      const found = routines.find(r => r.id === id);
      if (!found) throw new ConsoleApiError("not_found");
      const now = Date.now();
      const next: RoutineView = {
        ...found, enabled, updatedAt: now,
        nextRunAt: enabled ? computeNextDemoRun(found.schedule, now) : null,
      };
      routines = routines.map(r => (r.id === id ? next : r));
      return next;
    },

    async removeRoutine(id: string) {
      if (!routines.some(r => r.id === id)) throw new ConsoleApiError("not_found");
      routines = routines.filter(r => r.id !== id);
      return { id, removed: true };
    },

    async runRoutineNow(id: string) {
      const found = routines.find(r => r.id === id);
      if (!found) throw new ConsoleApiError("not_found");
      const now = Date.now();
      const msgId = deps.nextId("msg-rt") as MessageId;
      const next: RoutineView = {
        ...found, lastRunAt: now, lastStatus: "ok",
        nextRunAt: found.enabled ? computeNextDemoRun(found.schedule, now) : null,
        history: [{ runAt: now, status: "ok", messageId: msgId, detail: "已立即触发演示运行" }, ...found.history.slice(0, 19)],
      };
      routines = routines.map(r => (r.id === id ? next : r));
      return { routine: next, messageId: msgId };
    },

    async getVoiceConfig() {
      const controlModel = voiceConfig.controlModel ?? null;
      voiceConfig = {
        ...voiceConfig,
        controlModel,
        localAsrStatus: demoLocalAsr.getStatus(),
        localTtsStatus: demoLocalTts.getStatus(),
        localKwsStatus: demoLocalKws.getStatus(),
        controlModelStatus: evaluateDemoControlModelStatus(deps.get(), controlModel),
      };
      return voiceConfig;
    },

    async setVoiceConfig(patch: VoiceConfigPatch) {
      if (
        patch.ttsMode !== undefined
        && patch.ttsMode !== "off"
        && patch.ttsMode !== "macos_say"
        && patch.ttsMode !== "win_sapi"
        && patch.ttsMode !== "local_onnx"
        && patch.ttsMode !== "openai_compat"
      ) {
        throw new ConsoleApiError("bad_request");
      }
      const hasApiKey = patch.clearApiKey ? false : (patch.apiKey !== undefined && patch.apiKey.trim() !== "" ? true : voiceConfig.hasApiKey);
      const hasSttApiKey = patch.clearSttApiKey ? false : (patch.sttApiKey !== undefined && patch.sttApiKey.trim() !== "" ? true : Boolean(voiceConfig.hasSttApiKey));
      const controlModel = patch.controlModel !== undefined ? patch.controlModel : (voiceConfig.controlModel ?? null);
      const localAsrModel = patch.localAsrModel ?? voiceConfig.localAsrModel ?? "sensevoice-small";
      const localTtsModel = patch.localTtsModel ?? voiceConfig.localTtsModel ?? "melo-zh-en";
      demoLocalAsr.selectModel(localAsrModel);
      demoLocalTts.selectModel(localTtsModel);
      voiceConfig = {
        enabled: patch.enabled ?? voiceConfig.enabled,
        ttsMode: patch.ttsMode ?? voiceConfig.ttsMode,
        ttsVoice: patch.ttsVoice ?? voiceConfig.ttsVoice,
        ttsProvider: patch.ttsProvider ?? voiceConfig.ttsProvider ?? "openai_compat",
        ttsAppId: patch.ttsAppId !== undefined ? (patch.ttsAppId || null) : (voiceConfig.ttsAppId ?? null),
        ttsRegion: patch.ttsRegion !== undefined ? (patch.ttsRegion || null) : (voiceConfig.ttsRegion ?? null),
        sttMode: patch.sttMode ?? voiceConfig.sttMode,
        sttProvider: patch.sttProvider ?? voiceConfig.sttProvider ?? "openai_compat",
        sttPresetId: patch.sttPresetId !== undefined ? (patch.sttPresetId || null) : (voiceConfig.sttPresetId ?? null),
        sttEndpoint: patch.sttEndpoint !== undefined ? (patch.sttEndpoint?.trim() || null) : (voiceConfig.sttEndpoint ?? null),
        sttAppId: patch.sttAppId !== undefined ? (patch.sttAppId || null) : (voiceConfig.sttAppId ?? null),
        sttRegion: patch.sttRegion !== undefined ? (patch.sttRegion || null) : (voiceConfig.sttRegion ?? null),
        hasSttApiKey,
        localAsrModel,
        localAsrStatus: demoLocalAsr.getStatus(),
        localTtsModel,
        localTtsSpeaker: patch.localTtsSpeaker ?? voiceConfig.localTtsSpeaker ?? "zf_078",
        localTtsSpeed: patch.localTtsSpeed ?? voiceConfig.localTtsSpeed ?? 1,
        localTtsStatus: demoLocalTts.getStatus(),
        ttsPresetId: patch.ttsPresetId !== undefined ? patch.ttsPresetId : (voiceConfig.ttsPresetId ?? null),
        wakeWordEnabled: patch.wakeWordEnabled ?? voiceConfig.wakeWordEnabled ?? false,
        wakeWordPhrase: patch.wakeWordPhrase ?? voiceConfig.wakeWordPhrase ?? "nihao_paisi",
        hotkeyEnabled: patch.hotkeyEnabled ?? voiceConfig.hotkeyEnabled ?? true,
        localKwsStatus: demoLocalKws.getStatus(),
        localLocale: patch.localLocale ?? voiceConfig.localLocale ?? "zh-CN",
        endpoint: patch.endpoint ?? voiceConfig.endpoint,
        ttsModel: patch.ttsModel ?? voiceConfig.ttsModel,
        sttModel: patch.sttModel ?? voiceConfig.sttModel,
        proxyId: patch.proxyId !== undefined ? patch.proxyId : voiceConfig.proxyId,
        hasApiKey,
        controlModel,
        controlModelStatus: evaluateDemoControlModelStatus(deps.get(), controlModel),
      };
      return voiceConfig;
    },

    async speakVoice(text: string): Promise<VoiceSpeakResult> {
      if (!text.trim()) throw new ConsoleApiError("bad_request");
      if (!voiceConfig.enabled || voiceConfig.ttsMode === "off") throw new ConsoleApiError("conflict");
      const ttsModel = voiceConfig.localTtsModel ?? "melo-zh-en";
      if (voiceConfig.ttsMode === "local_onnx" && !demoLocalTts.isModelInstalled(ttsModel)) {
        throw new ConsoleApiError("not_installed");
      }
      return { mode: voiceConfig.ttsMode, ok: true };
    },
    async stopVoice(): Promise<Readonly<{ stopped: boolean }>> { return { stopped: true }; },
    async transcribeVoice(_audioBase64: string, _mediaType: string): Promise<VoiceTranscribeResult> {
      if (!voiceConfig.enabled || voiceConfig.sttMode === "off") throw new ConsoleApiError("conflict");
      const asrModel = voiceConfig.localAsrModel ?? "sensevoice-small";
      if (voiceConfig.sttMode === "local_onnx" && !demoLocalAsr.isModelInstalled(asrModel)) throw new ConsoleApiError("not_installed");
      return { text: "帮我总结一下当前活跃小组的最新进展。", model: voiceConfig.sttMode === "local_onnx" ? asrModel : voiceConfig.sttModel };
    },
    getLocalAsrStatus: () => demoLocalAsr.getLocalAsrStatus(),
    installLocalAsr: (model, opts) => demoLocalAsr.installLocalAsr(model, opts),
    cancelLocalAsr: () => demoLocalAsr.cancelLocalAsr(),
    uninstallLocalAsr: model => demoLocalAsr.uninstallLocalAsr(model),
    getLocalTtsStatus: () => demoLocalTts.getLocalTtsStatus(),
    installLocalTts: (model, opts) => demoLocalTts.installLocalTts(model, opts),
    cancelLocalTts: () => demoLocalTts.cancelLocalTts(),
    uninstallLocalTts: model => demoLocalTts.uninstallLocalTts(model),
    getLocalKwsStatus: () => demoLocalKws.getLocalKwsStatus(),
    installLocalKws: opts => demoLocalKws.installLocalKws(opts),
    cancelLocalKws: () => demoLocalKws.cancelLocalKws(),
    uninstallLocalKws: () => demoLocalKws.uninstallLocalKws(),

    voiceModeStart: input => demoVoiceMode.voiceModeStart(input),
    voiceModeKeepalive: scope => demoVoiceMode.voiceModeKeepalive(scope),
    voiceModeCapture: input => demoVoiceMode.voiceModeCapture(input),
    voiceModeTranscribe: input => demoVoiceMode.voiceModeTranscribe(input),
    voiceModeSubmit: input => demoVoiceMode.voiceModeSubmit(input),
    voiceModeStop: input => demoVoiceMode.voiceModeStop(input),
    voiceModeStatus: scope => demoVoiceMode.voiceModeStatus(scope),

    async listExtChannels() { return [...extChannels]; },
    async putExtChannel(channel: ExtChannelInput) {
      const cleanName = channel.name.trim();
      if (!cleanName) throw new ConsoleApiError("bad_request");
      if (channel.kind === "webhook" && !channel.endpoint?.trim()) throw new ConsoleApiError("bad_request");
      if (channel.kind === "feishu" && !channel.appId?.trim() && !channel.endpoint?.trim()) throw new ConsoleApiError("bad_request");
      if (channel.kind === "telegram" && !channel.chatId?.trim() && !channel.ownerPeerId?.trim()) throw new ConsoleApiError("bad_request");
      const id = channel.id?.trim() || deps.nextId("ch");
      const existing = extChannels.find(c => c.id === id);
      const hasSecret = channel.clearSecret
        ? false
        : (channel.secret && channel.secret.trim() ? true : (existing?.hasSecret ?? false));
      const bidirectional = channel.bidirectional ?? existing?.bidirectional ?? (channel.kind === "weixin");
      const next: ExtChannelView = {
        id, name: cleanName, kind: channel.kind, enabled: channel.enabled ?? existing?.enabled ?? true,
        endpoint: channel.endpoint?.trim() ? channel.endpoint.trim() : null,
        chatId: channel.chatId?.trim() || (channel.kind === "telegram" ? channel.ownerPeerId?.trim() || null : null),
        appId: channel.appId !== undefined ? (channel.appId?.trim() || null) : (existing?.appId ?? null),
        accountId: channel.accountId !== undefined ? (channel.accountId?.trim() || null) : (existing?.accountId ?? null),
        proxyId: channel.proxyId !== undefined ? channel.proxyId : (existing?.proxyId ?? null),
        hasSecret,
        bidirectional: channel.kind === "webhook" ? false : bidirectional,
        ownerPeerId: channel.ownerPeerId !== undefined ? (channel.ownerPeerId?.trim() || null) : (existing?.ownerPeerId ?? null),
        voiceReplyMode: channel.voiceReplyMode ?? existing?.voiceReplyMode ?? "on_request",
        connectionState: (channel.enabled ?? existing?.enabled ?? true) && bidirectional ? "connected" : "off",
        lastInboundAt: existing?.lastInboundAt ?? null,
        lastTestAt: existing?.lastTestAt ?? null,
        lastTestOk: existing?.lastTestOk ?? null, lastError: existing?.lastError ?? null,
      };
      extChannels = existing ? extChannels.map(c => (c.id === id ? next : c)) : [next, ...extChannels];
      return next;
    },

    async removeExtChannel(id: string) {
      if (!extChannels.some(c => c.id === id)) throw new ConsoleApiError("not_found");
      extChannels = extChannels.filter(c => c.id !== id);
      return { id, removed: true };
    },

    async testExtChannel(id: string) {
      const found = extChannels.find(c => c.id === id);
      if (!found) throw new ConsoleApiError("not_found");
      const next: ExtChannelView = { ...found, lastTestAt: Date.now(), lastTestOk: true, lastError: null };
      extChannels = extChannels.map(c => (c.id === id ? next : c));
      return next;
    },

    async sendExtChannel(id: string, text: string): Promise<ExtChannelSendResult> {
      if (!extChannels.some(c => c.id === id)) throw new ConsoleApiError("not_found");
      if (!text.trim()) throw new ConsoleApiError("bad_request");
      return { id, ok: true, statusCode: 200, detail: "演示模式已模拟推送" };
    },

    async startWeixinQr() {
      const qrcode = deps.nextId("wxqr");
      demoWxPolls.set(qrcode, 0);
      return { qrcode, qrcodeUrl: `https://liteapp.weixin.qq.com/q/demo-${qrcode}` };
    },

    async pollWeixinQr(opts) {
      const count = (demoWxPolls.get(opts.qrcode) ?? 0) + 1;
      demoWxPolls.set(opts.qrcode, count);
      if (count === 1) return { status: "scanned" };
      const id = opts.channelId?.trim() || deps.nextId("ch");
      const saved: ExtChannelView = {
        id,
        name: opts.name?.trim() || "微信 ClawBot（演示）",
        kind: "weixin",
        enabled: true,
        endpoint: opts.endpoint?.trim() || null,
        chatId: null,
        accountId: "demo-bot@im.bot",
        proxyId: opts.proxyId ?? null,
        hasSecret: true,
        bidirectional: true,
        ownerPeerId: "demo-owner@im.wechat",
        voiceReplyMode: opts.voiceReplyMode ?? "on_request",
        connectionState: "connected",
        lastInboundAt: Date.now(),
        lastTestAt: null,
        lastTestOk: null,
        lastError: null,
      };
      const exists = extChannels.some(c => c.id === id);
      extChannels = exists ? extChannels.map(c => (c.id === id ? saved : c)) : [saved, ...extChannels];
      return { status: "confirmed", channel: saved, botId: saved.accountId ?? null, ownerPeerId: saved.ownerPeerId ?? null };
    },

    async listVault() {
      return [...vaultEntries];
    },
    async putVaultEntry(entry: AssistantVaultEntryInput) {
      const label = entry.label.trim();
      if (!label) throw new ConsoleApiError("bad_request");
      const id = entry.id?.trim() || deps.nextId("vault");
      const old = vaultEntries.find(v => v.id === id);
      const now = Date.now();
      const hasSecret = entry.clearSecret ? false : (entry.secret?.trim() ? true : (old?.hasSecret ?? false));
      const next: AssistantVaultEntryView = {
        id, label, kind: entry.kind,
        email: entry.email?.trim() || null, service: entry.service?.trim() || null,
        username: entry.username?.trim() || entry.email?.trim() || null,
        endpoint: entry.endpoint?.trim() || null,
        imapHost: entry.imapHost?.trim() || null, imapPort: entry.imapPort ?? (entry.imapHost?.trim() ? 993 : null),
        imapTls: entry.imapTls ?? true,
        smtpHost: entry.smtpHost?.trim() || null, smtpPort: entry.smtpPort ?? (entry.smtpHost?.trim() ? 465 : null),
        smtpTls: entry.smtpTls ?? true,
        proxyId: entry.proxyId ?? null, notes: entry.notes?.trim() || null, hasSecret,
        createdAt: old?.createdAt ?? now, updatedAt: now,
        lastTestedAt: old?.lastTestedAt ?? null, lastTestOk: old?.lastTestOk ?? null, lastError: old?.lastError ?? null,
      };
      vaultEntries = old ? vaultEntries.map(v => (v.id === id ? next : v)) : [next, ...vaultEntries];
      return next;
    },
    async removeVaultEntry(id: string) {
      if (!vaultEntries.some(v => v.id === id)) throw new ConsoleApiError("not_found");
      vaultEntries = vaultEntries.filter(v => v.id !== id);
      return { id, removed: true };
    },
    async testVaultEntry(id: string) {
      const found = vaultEntries.find(v => v.id === id);
      if (!found) throw new ConsoleApiError("not_found");
      const next: AssistantVaultEntryView = {
        ...found, lastTestedAt: Date.now(), lastTestOk: found.hasSecret, lastError: found.hasSecret ? null : "conflict",
      };
      vaultEntries = vaultEntries.map(v => (v.id === id ? next : v));
      return next;
    },

    async listProactiveItems(filter?: ProactiveListFilter) {
      const filtered = filter?.status !== undefined
        ? proactiveItems.filter(it => it.status === filter.status)
        : filter?.includeFinished
          ? proactiveItems
          : proactiveItems.filter(isDemoActiveProactive);
      return sortProactive(filtered);
    },

    async createProactiveItem(input: ProactiveCreateInput) {
      const title = input.title.trim();
      const body = input.body.trim() || title;
      if (!title) throw new ConsoleApiError("bad_request");
      const now = Date.now();
      let trigger = input.trigger;
      if (trigger === undefined) {
        const fireAt = parseDemoWhenText(input.whenText ?? "", now);
        if (fireAt === null) throw new ConsoleApiError("bad_request");
        trigger = { kind: "once", fireAt };
      } else if (trigger.kind === "once" && (!Number.isFinite(trigger.fireAt) || trigger.fireAt <= 0)) {
        throw new ConsoleApiError("bad_request");
      } else if (trigger.kind === "condition" && (!Number.isSafeInteger(trigger.idleMinutes) || trigger.idleMinutes < 1)) {
        throw new ConsoleApiError("bad_request");
      }
      const cur = deps.get().snapshot;
      const nextFireAt = trigger.kind === "once"
        ? trigger.fireAt
        : trigger.kind === "recurring"
          ? computeNextDemoRun(trigger.schedule, now)
          : null;
      const created: ProactiveItemView = {
        id: deps.nextId("pro"), companyId: cur.company.id, title, body, trigger, status: "pending",
        segmentId: input.segmentId ?? cur.company.segmentId, sourceMessageId: input.sourceMessageId ?? null,
        nextFireAt, firedAt: null, attemptCount: 0, cooldownUntil: null, claimUntil: null,
        lastDecision: null, lastDecisionReason: null, deliveredMessageId: null,
        dedupeKey: input.dedupeKey ?? null, notifyChannelId: input.notifyChannelId ?? null,
        rev: 1, createdAt: now, updatedAt: now,
      };
      proactiveItems = [created, ...proactiveItems];
      return created;
    },

    async rescheduleProactiveItem(input: ProactiveRescheduleInput) {
      const found = proactiveItems.find(it => it.id === input.id);
      if (!found) throw new ConsoleApiError("not_found");
      if (input.expectedRev !== undefined && found.rev !== input.expectedRev) throw new ConsoleApiError("conflict");
      if (!isDemoActiveProactive(found)) throw new ConsoleApiError("conflict");
      const now = Date.now();
      const nextFireAt = input.fireAt !== undefined ? input.fireAt : parseDemoWhenText(input.whenText ?? "", now);
      if (nextFireAt === null || !Number.isFinite(nextFireAt) || nextFireAt <= now) {
        throw new ConsoleApiError("bad_request");
      }
      const reason = input.reason?.trim() || "按你的要求改期";
      const next: ProactiveItemView = {
        ...found, status: "snoozed",
        trigger: found.trigger.kind === "once" ? { kind: "once", fireAt: nextFireAt } : found.trigger,
        nextFireAt, claimUntil: null, cooldownUntil: null,
        lastDecision: "reschedule", lastDecisionReason: reason, rev: found.rev + 1, updatedAt: now,
      };
      proactiveItems = proactiveItems.map(it => (it.id === next.id ? next : it));
      proactiveDeliveries = [{
        id: deps.nextId("pdel"), companyId: found.companyId, itemId: found.id,
        action: "reschedule", reason, messageId: null, createdAt: now,
      }, ...proactiveDeliveries];
      return next;
    },

    async cancelProactiveItem(id: string, expectedRev?: number, reason?: string) {
      const found = proactiveItems.find(it => it.id === id);
      if (!found) throw new ConsoleApiError("not_found");
      if (expectedRev !== undefined && found.rev !== expectedRev) throw new ConsoleApiError("conflict");
      if (found.status === "cancelled") return found;
      if (!isDemoActiveProactive(found)) throw new ConsoleApiError("conflict");
      const now = Date.now();
      const next: ProactiveItemView = {
        ...found, status: "cancelled", nextFireAt: null, claimUntil: null, cooldownUntil: null,
        lastDecisionReason: reason?.trim() || "按你的要求取消", rev: found.rev + 1, updatedAt: now,
      };
      proactiveItems = proactiveItems.map(it => (it.id === next.id ? next : it));
      return next;
    },

    async getProactivePolicy() {
      return { ...proactivePolicy };
    },

    async setProactivePolicy(expectedRev: number, patch: ProactivePolicyPatch) {
      if (proactivePolicy.rev !== expectedRev) throw new ConsoleApiError("conflict");
      const next = { ...proactivePolicy, ...patch };
      const inRange = (v: number, lo: number, hi: number) => Number.isSafeInteger(v) && v >= lo && v <= hi;
      if (
        typeof next.quietHoursEnabled !== "boolean"
        || !inRange(next.quietStartMinute, 0, 1439)
        || !inRange(next.quietEndMinute, 0, 1439)
        || !inRange(next.maxPerHour, 1, 50)
        || !inRange(next.maxPerDay, 1, 200)
        || !inRange(next.cooldownMinutes, 1, 1440)
      ) {
        throw new ConsoleApiError("bad_request");
      }
      proactivePolicy = { ...next, rev: proactivePolicy.rev + 1, updatedAt: Date.now() };
      return { ...proactivePolicy };
    },

    async listProactiveDeliveries(filter?: { itemId?: string; limit?: number }) {
      const base = filter?.itemId ? proactiveDeliveries.filter(d => d.itemId === filter.itemId) : proactiveDeliveries;
      const limit = Math.max(1, Math.min(500, filter?.limit ?? 50));
      return base.slice(0, limit);
    },
  };
}

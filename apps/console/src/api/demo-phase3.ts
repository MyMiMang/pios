import type {
  AssistantVaultEntryInput, AssistantVaultEntryView, EvidenceId, EvolutionEffectView, ExtChannelInput,
  ExtChannelSendResult, ExtChannelView, Id, MemoryId, MessageId, ProposalId, ProposalView,
  RoutineInput, RoutineSchedule, RoutineView, VersionId, VoiceConfigPatch, VoiceConfigView,
  VoiceSpeakResult, VoiceTranscribeResult,
} from "@pios/contracts";
import { ConsoleApiError } from "./ipc-errors.ts";
import type { Phase3Transport } from "./phase3-types.ts";
import type { ConsoleProjection } from "./types.ts";

function computeNextDemoRun(schedule: RoutineSchedule, fromMs: number): number {
  if (schedule.kind === "interval") return fromMs + schedule.everyMinutes * 60_000;
  const base = new Date(fromMs);
  if (schedule.kind === "daily") {
    const c = new Date(base.getFullYear(), base.getMonth(), base.getDate(), schedule.hour, schedule.minute, 0, 0);
    if (c.getTime() <= fromMs) c.setDate(c.getDate() + 1);
    return c.getTime();
  }
  const c = new Date(base.getFullYear(), base.getMonth(), base.getDate(), schedule.hour, schedule.minute, 0, 0);
  const delta = (schedule.weekday - c.getDay() + 7) % 7;
  c.setDate(c.getDate() + delta);
  if (c.getTime() <= fromMs) c.setDate(c.getDate() + 7);
  return c.getTime();
}

export function createDemoPhase3(deps: {
  readonly get: () => ConsoleProjection;
  readonly set: (next: ConsoleProjection) => void;
  readonly nextId: (prefix: string) => string;
}): Phase3Transport & { readonly reset: () => void } {
  let routines: RoutineView[] = [];
  let voiceConfig: VoiceConfigView = {
    enabled: false,
    ttsMode: "macos_say",
    ttsVoice: "Ting-Ting",
    sttMode: "off",
    endpoint: "https://api.openai.com/v1",
    ttsModel: "tts-1",
    sttModel: "whisper-1",
    proxyId: null,
    hasApiKey: false,
  };
  let extChannels: ExtChannelView[] = [];
  let vaultEntries: AssistantVaultEntryView[] = [];
  let effects: EvolutionEffectView[] = [];
  let reflectedOnce = false;

  function seed() {
    const now = Date.now();
    routines = [
      {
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
        history: [
          {
            runAt: now - 3_600_000,
            status: "ok",
            messageId: "msg-demo-rt-1" as MessageId,
            detail: "已派发给派司处理（演示记录）",
          },
        ],
      },
    ];
    voiceConfig = {
      enabled: false,
      ttsMode: "macos_say",
      ttsVoice: "Ting-Ting",
      sttMode: "off",
      endpoint: "https://api.openai.com/v1",
      ttsModel: "tts-1",
      sttModel: "whisper-1",
      proxyId: null,
      hasApiKey: false,
    };
    extChannels = [
      {
        id: "ch_demo_feishu",
        name: "项目进展飞书群（示例）",
        kind: "feishu",
        enabled: true,
        endpoint: "https://open.feishu.cn/open-apis/bot/v2/hook/demo-placeholder",
        chatId: null,
        proxyId: null,
        hasSecret: true,
        lastTestAt: now - 7_200_000,
        lastTestOk: true,
        lastError: null,
      },
    ];
    effects = [
      {
        proposalId: "lrn-overlap" as ProposalId,
        kind: "rule",
        subject: "schedule",
        title: "排期自动核查时间冲突",
        status: "active",
        ruleId: "mem-demo-overlap" as MemoryId,
        skillId: null,
        skillVersion: null,
        appliedAt: now - 43_200_000,
        revertedAt: null,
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
        id: propId,
        proposer: cur.snapshot.executive.id,
        scope: { companyId: cur.snapshot.company.id, layer: "company", kind: "rule" },
        rev: 1,
        kind: "rule",
        target: { subject: "delivery-check" as Id<"subject">, version: patchVer, previous: null, rev: 1 },
        patch: patchVer,
        subject: "delivery-check",
        title: "交付前自动补全风险与前置条件说明",
        problemSummary: "近期有两次项目方案因为缺少场地进场前置条件说明被打回返工。",
        proposedChange: "所有排期与方案类交付在提交前自动附带前置条件和风险提醒清单。",
        checks: ["criteria", "review"],
        evidence: [evId],
        status: "proposed",
        active: false,
        evaluation: null,
        trial: null,
        applied: null,
        rollbackRef: null,
        createdAt: now,
        updatedAt: now,
      };
      const next: ConsoleProjection = {
        ...cur,
        learnings: [
          {
            id: propId,
            title: created.title,
            status: "pending",
            problem: created.problemSummary,
            solution: created.proposedChange,
            testResult: null,
          },
          ...cur.learnings,
        ],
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
        id,
        name: cleanName,
        prompt: cleanPrompt,
        enabled,
        schedule: input.schedule,
        targetRoleId: input.targetRoleId ?? null,
        notifyChannelId: input.notifyChannelId ?? null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        lastRunAt: existing?.lastRunAt ?? null,
        nextRunAt: enabled ? computeNextDemoRun(input.schedule, now) : null,
        lastStatus: existing?.lastStatus ?? "idle",
        history: existing?.history ?? [],
      };
      routines = existing
        ? routines.map(r => (r.id === id ? next : r))
        : [next, ...routines];
      return next;
    },

    async toggleRoutine(id: string, enabled: boolean) {
      const found = routines.find(r => r.id === id);
      if (!found) throw new ConsoleApiError("not_found");
      const now = Date.now();
      const next: RoutineView = {
        ...found,
        enabled,
        updatedAt: now,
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
        ...found,
        lastRunAt: now,
        lastStatus: "ok",
        nextRunAt: found.enabled ? computeNextDemoRun(found.schedule, now) : null,
        history: [
          { runAt: now, status: "ok", messageId: msgId, detail: "已立即触发演示运行" },
          ...found.history.slice(0, 19),
        ],
      };
      routines = routines.map(r => (r.id === id ? next : r));
      return { routine: next, messageId: msgId };
    },

    async getVoiceConfig() {
      return voiceConfig;
    },

    async setVoiceConfig(patch: VoiceConfigPatch) {
      const hasApiKey = patch.clearApiKey
        ? false
        : (patch.apiKey !== undefined && patch.apiKey.trim() !== "" ? true : voiceConfig.hasApiKey);
      voiceConfig = {
        enabled: patch.enabled ?? voiceConfig.enabled,
        ttsMode: patch.ttsMode ?? voiceConfig.ttsMode,
        ttsVoice: patch.ttsVoice ?? voiceConfig.ttsVoice,
        sttMode: patch.sttMode ?? voiceConfig.sttMode,
        endpoint: patch.endpoint ?? voiceConfig.endpoint,
        ttsModel: patch.ttsModel ?? voiceConfig.ttsModel,
        sttModel: patch.sttModel ?? voiceConfig.sttModel,
        proxyId: patch.proxyId !== undefined ? patch.proxyId : voiceConfig.proxyId,
        hasApiKey,
      };
      return voiceConfig;
    },

    async speakVoice(text: string): Promise<VoiceSpeakResult> {
      if (!text.trim()) throw new ConsoleApiError("bad_request");
      if (!voiceConfig.enabled || voiceConfig.ttsMode === "off") throw new ConsoleApiError("conflict");
      return { mode: voiceConfig.ttsMode, ok: true };
    },

    async stopVoice(): Promise<Readonly<{ stopped: boolean }>> {
      return { stopped: true };
    },

    async transcribeVoice(_audioBase64: string, _mediaType: string): Promise<VoiceTranscribeResult> {
      if (!voiceConfig.enabled || voiceConfig.sttMode === "off") throw new ConsoleApiError("conflict");
      return {
        text: "（演示转写）帮我总结一下当前活跃小组的最新进展。",
        model: voiceConfig.sttModel,
      };
    },

    async listExtChannels() {
      return [...extChannels];
    },

    async putExtChannel(channel: ExtChannelInput) {
      const cleanName = channel.name.trim();
      if (!cleanName) throw new ConsoleApiError("bad_request");
      if ((channel.kind === "feishu" || channel.kind === "webhook") && !channel.endpoint?.trim()) {
        throw new ConsoleApiError("bad_request");
      }
      if (channel.kind === "telegram" && !channel.chatId?.trim()) {
        throw new ConsoleApiError("bad_request");
      }
      const id = channel.id?.trim() || deps.nextId("ch");
      const existing = extChannels.find(c => c.id === id);
      const hasSecret = channel.clearSecret
        ? false
        : (channel.secret && channel.secret.trim() ? true : (existing?.hasSecret ?? false));
      const next: ExtChannelView = {
        id,
        name: cleanName,
        kind: channel.kind,
        enabled: channel.enabled ?? existing?.enabled ?? true,
        endpoint: channel.endpoint?.trim() ? channel.endpoint.trim() : null,
        chatId: channel.chatId?.trim() ? channel.chatId.trim() : null,
        proxyId: channel.proxyId !== undefined ? channel.proxyId : (existing?.proxyId ?? null),
        hasSecret,
        lastTestAt: existing?.lastTestAt ?? null,
        lastTestOk: existing?.lastTestOk ?? null,
        lastError: existing?.lastError ?? null,
      };
      extChannels = existing
        ? extChannels.map(c => (c.id === id ? next : c))
        : [next, ...extChannels];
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
      const next: AssistantVaultEntryView = { ...found, lastTestedAt: Date.now(), lastTestOk: found.hasSecret, lastError: found.hasSecret ? null : "conflict" };
      vaultEntries = vaultEntries.map(v => (v.id === id ? next : v));
      return next;
    },
  };
}

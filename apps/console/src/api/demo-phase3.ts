import type {
  AssistantVaultEntryInput, AssistantVaultEntryView, EvidenceId, EvolutionEffectView, ExtChannelInput,
  ExtChannelSendResult, ExtChannelView, Id, MemoryId, MessageId, ModelPick, ModelRef, ProactiveCreateInput,
  ProactiveDeliveryView, ProactiveItemView, ProactiveListFilter, ProactivePolicyPatch,
  ProactivePolicyView, ProactiveRescheduleInput, ProposalId, ProposalView, RoutineInput,
  RoutineSchedule, RoutineView, VersionId, VoiceConfigPatch, VoiceConfigView,
  VoiceControlModelIssue, VoiceControlModelStatus, VoiceModelCandidateDiagnosis,
  VoiceSpeakResult, VoiceTranscribeResult,
} from "@pios/contracts";
import { getDemoVoiceRoutes } from "./coordination-demo.ts";
import { createDemoLocalAsrHandlers } from "./demo-local-asr.ts";
import { ConsoleApiError } from "./ipc-errors.ts";
import type { Phase3Transport } from "./phase3-types.ts";
import type { ConsoleProjection } from "./types.ts";
import { createDemoVoiceModeHandlers } from "./voice-mode-demo.ts";

function parseCnNum(raw: string): number {
  if (/^\d+$/.test(raw)) return Number(raw);
  const digits = "零一二三四五六七八九";
  const norm = raw.replaceAll("两", "二").replaceAll("〇", "零");
  if (/^[零一二三四五六七八九]+$/.test(norm)) return Number([...norm].map(c => digits.indexOf(c)).join(""));
  const m = /^(?:([一二三四五六七八九])百)?(?:([一二三四五六七八九])?十)?(?:零?([一二三四五六七八九]))?$/.exec(norm);
  if (!m) return NaN;
  return (m[1] ? digits.indexOf(m[1]) * 100 : 0) + (norm.includes("十") ? (m[2] ? digits.indexOf(m[2]) : 1) * 10 : 0) + (m[3] ? digits.indexOf(m[3]) : 0);
}

function parseDemoWhenText(rawText: string, nowMs: number): number | null {
  const s = rawText.normalize("NFKC").trim();
  if (!s || s.length > 500) return null;
  const rel = /(半|[0-9零〇一二两三四五六七八九十百]+)\s*(?:个)?\s*(小时|钟头|分钟|分|秒钟|秒)(?:之)?后/.exec(s);
  if (rel?.[1] && rel[2]) {
    const n = rel[1] === "半" ? 0.5 : parseCnNum(rel[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    const unit = rel[2] === "小时" || rel[2] === "钟头" ? 3_600_000 : rel[2].startsWith("秒") ? 1000 : 60_000;
    return nowMs + Math.round(n * unit);
  }
  const base = new Date(nowMs);
  const dayM = /(?:([0-9]{4})年)?([0-9零〇一二两三四五六七八九十]+)月([0-9零〇一二两三四五六七八九十]+)[日号]|(大后天|后天|明天|今天)|(下个?|本|这)?(?:周|星期)([一二三四五六日天])/.exec(s);
  const part = /(凌晨|早上|清晨|上午|中午|下午|傍晚|晚上|夜里)/.exec(s)?.[1];
  const colon = /([0-9]{1,2}):([0-9]{2})(?::([0-9]{2}))?/.exec(s);
  const pt = /([0-9零〇一二两三四五六七八九十]+)\s*点\s*(半|[一三]刻|[0-9零〇一二两三四五六七八九十]+)?(?:分(?:钟)?)?/.exec(s);
  if (!colon && !pt) return null;
  let hour = colon ? Number(colon[1]) : parseCnNum(pt?.[1] ?? "");
  const minute = colon ? Number(colon[2]) : pt?.[2] === "半" ? 30 : pt?.[2] === "一刻" ? 15 : pt?.[2] === "三刻" ? 45 : pt?.[2] ? parseCnNum(pt[2]) : 0;
  const second = colon?.[3] ? Number(colon[3]) : 0;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59 || second > 59) return null;
  if (part && /^(下午|傍晚|晚上|夜里|中午)$/.test(part) && hour < 12 && (part !== "中午" || hour < 7)) hour += 12;
  else if (part === "凌晨" && hour === 12) hour = 0;
  const y = base.getFullYear(), mo = base.getMonth(), d = base.getDate();
  const make = (yy: number, mm: number, dd: number) => new Date(yy, mm, dd, hour, minute, second, 0);
  let target: Date;
  if (dayM?.[4]) {
    target = make(y, mo, d + ["今天", "明天", "后天", "大后天"].indexOf(dayM[4]));
  } else if (dayM?.[6]) {
    const wd = "一二三四五六日天".indexOf(dayM[6]) % 7;
    const delta = wd - ((base.getDay() + 6) % 7) + (dayM[5]?.startsWith("下") ? 7 : 0);
    const first = make(y, mo, d + delta);
    target = !dayM[5] && first.getTime() <= nowMs ? make(y, mo, d + delta + 7) : first;
  } else if (dayM?.[2] && dayM[3]) {
    const mm = parseCnNum(dayM[2]) - 1, dd = parseCnNum(dayM[3]), yy = dayM[1] ? Number(dayM[1]) : y;
    const cand = make(yy, mm, dd);
    if (cand.getMonth() !== mm || cand.getDate() !== dd || cand.getFullYear() !== yy) return null;
    target = dayM[1] || cand.getTime() > nowMs ? cand : make(yy + 1, mm, dd);
  } else {
    const today = make(y, mo, d);
    target = today.getTime() > nowMs ? today : make(y, mo, d + 1);
  }
  return Number.isFinite(target.getTime()) && target.getTime() > nowMs ? target.getTime() : null;
}

function isDemoActiveProactive(item: ProactiveItemView): boolean {
  return item.status === "pending" || item.status === "snoozed";
}

function sortProactive(items: readonly ProactiveItemView[]): ProactiveItemView[] {
  return [...items].sort((a, b) => {
    if (a.nextFireAt === null && b.nextFireAt === null) return b.createdAt - a.createdAt;
    if (a.nextFireAt === null) return 1;
    if (b.nextFireAt === null) return -1;
    return a.nextFireAt - b.nextFireAt;
  });
}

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
  let voiceConfig!: VoiceConfigView;
  let extChannels: ExtChannelView[] = [];
  let vaultEntries: AssistantVaultEntryView[] = [];
  let effects: EvolutionEffectView[] = [];
  let proactiveItems: ProactiveItemView[] = [];
  let proactiveDeliveries: ProactiveDeliveryView[] = [];
  const demoLocalAsr = createDemoLocalAsrHandlers();
  const demoVoiceMode = createDemoVoiceModeHandlers({ getVoiceConfig: () => voiceConfig, nextId: deps.nextId });
  let proactivePolicy!: ProactivePolicyView;
  let reflectedOnce = false;

  function evaluateDemoControlModelStatus(controlModel: ModelRef | null): VoiceControlModelStatus {
    const state = deps.get(), routes = getDemoVoiceRoutes(state.snapshot.company.id);
    const candidates: VoiceModelCandidateDiagnosis[] = state.snapshot.company.allowedModels.map(ref => {
      const ch = state.runtimeView?.channels.find(c => c.id === ref.provider);
      const accs = state.runtimeView?.accounts.filter(a => a.channel === ref.provider) ?? [];
      const m = ch?.models.find(x => x.id === ref.model);
      const supportsImageInput = m ? Boolean(m.capabilities.supportsImageInput) : true;
      const levels = m?.capabilities.exactThinkingLevels ?? [];
      const effectiveFastThinking = levels.includes("off") ? "off" : (levels.includes("minimal") ? "minimal" : (levels.includes("low") ? "low" : null));
      const effectiveSlowThinking = levels.includes("medium") ? "medium" : (levels.includes("high") ? "high" : (levels[0] ?? null));
      const prob: readonly [VoiceControlModelIssue, string] | null =
        (state.runtimeView && !ch) || (accs.length > 0 && !accs.some(a => a.configured && a.active)) ? ["channel_unavailable", "渠道或账号暂未就绪"]
        : m && !m.capabilities.supportsStreaming ? ["no_streaming", "不支持流式输出"]
        : m && !m.capabilities.supportsAbort ? ["no_abort", "不支持中途打断"]
        : !supportsImageInput ? ["no_image_input", "仅文本，不可用于看图操控"] : null;
      const ok = prob === null;
      return { provider: ref.provider, model: ref.model, supportsImageInput, ready: ok, canUseAsVoiceFast: ok, canUseAsVoiceSlow: ok, effectiveFastThinking, effectiveSlowThinking, issue: prob?.[0] ?? null, reason: prob?.[1] ?? null };
    });
    const source: VoiceControlModelStatus["source"] = routes?.voiceFast || routes?.voiceSlow ? "chat_routes" : controlModel ? "override" : "auto";
    const autoCand = candidates.find(c => c.canUseAsVoiceFast) ?? null;
    const fail = (issue: VoiceControlModelIssue, reason: string): VoiceControlModelStatus => ({
      usable: false, source, effective: null, effectiveFast: null, effectiveSlow: null, candidates, issue,
      message: `${reason}。请前往「设置 → 模型与连接」选择已就绪且支持看图的电脑操控模型。`,
    });
    const resolveSlot = (pick: ModelPick | null, kind: "fast" | "slow") => {
      if (!pick) return { pick: null, issue: "no_image_input" as const, reason: "当前已启用的模型中暂无支持看图的就绪模型" };
      const diag = candidates.find(c => c.provider === pick.provider && c.model === pick.model);
      if (!diag) return { pick: null, issue: "not_in_allowed_models" as const, reason: "所选模型已不在当前可用模型列表中" };
      if (!diag.ready) return { pick: null, issue: diag.issue ?? ("channel_unavailable" as const), reason: diag.reason ?? "模型暂不可用" };
      const thinking = pick.thinking ?? (kind === "fast" ? diag.effectiveFastThinking : diag.effectiveSlowThinking);
      return { pick: { provider: pick.provider, model: pick.model, thinking, fast: Boolean(pick.fast) }, issue: null, reason: null };
    };
    const fastReq = routes?.voiceFast ?? (controlModel ? { ...controlModel, thinking: null, fast: false } : autoCand ? { provider: autoCand.provider, model: autoCand.model, thinking: autoCand.effectiveFastThinking, fast: false } : null);
    const fastRes = resolveSlot(fastReq, "fast");
    if (!fastRes.pick) return fail(fastRes.issue!, fastRes.reason!);
    const slowRes = resolveSlot(routes?.voiceSlow ?? fastRes.pick, "slow");
    if (!slowRes.pick) return fail(slowRes.issue!, slowRes.reason!);
    return { usable: true, source, effective: { provider: fastRes.pick.provider, model: fastRes.pick.model }, effectiveFast: fastRes.pick, effectiveSlow: slowRes.pick, candidates, issue: null, message: null };
  }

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
    voiceConfig = {
      enabled: false, ttsMode: "macos_say", ttsVoice: "Ting-Ting", sttMode: "off",
      localAsrModel: "sensevoice-small", localAsrStatus: demoLocalAsr.getStatus(), localLocale: "zh-CN",
      endpoint: "https://api.openai.com/v1", ttsModel: "tts-1", sttModel: "whisper-1",
      proxyId: null, hasApiKey: false, controlModel: null,
      controlModelStatus: evaluateDemoControlModelStatus(null),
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
      voiceConfig = { ...voiceConfig, controlModel, localAsrStatus: demoLocalAsr.getStatus(), controlModelStatus: evaluateDemoControlModelStatus(controlModel) };
      return voiceConfig;
    },

    async setVoiceConfig(patch: VoiceConfigPatch) {
      if (patch.ttsMode !== undefined && patch.ttsMode !== "off" && patch.ttsMode !== "macos_say" && patch.ttsMode !== "win_sapi" && patch.ttsMode !== "openai_compat") {
        throw new ConsoleApiError("bad_request");
      }
      const hasApiKey = patch.clearApiKey ? false : (patch.apiKey !== undefined && patch.apiKey.trim() !== "" ? true : voiceConfig.hasApiKey);
      const controlModel = patch.controlModel !== undefined ? patch.controlModel : (voiceConfig.controlModel ?? null);
      const localAsrModel = patch.localAsrModel ?? voiceConfig.localAsrModel ?? "sensevoice-small";
      demoLocalAsr.selectModel(localAsrModel);
      voiceConfig = {
        enabled: patch.enabled ?? voiceConfig.enabled, ttsMode: patch.ttsMode ?? voiceConfig.ttsMode,
        ttsVoice: patch.ttsVoice ?? voiceConfig.ttsVoice, sttMode: patch.sttMode ?? voiceConfig.sttMode,
        localAsrModel, localAsrStatus: demoLocalAsr.getStatus(),
        localLocale: patch.localLocale ?? voiceConfig.localLocale ?? "zh-CN",
        endpoint: patch.endpoint ?? voiceConfig.endpoint, ttsModel: patch.ttsModel ?? voiceConfig.ttsModel,
        sttModel: patch.sttModel ?? voiceConfig.sttModel, proxyId: patch.proxyId !== undefined ? patch.proxyId : voiceConfig.proxyId,
        hasApiKey, controlModel, controlModelStatus: evaluateDemoControlModelStatus(controlModel),
      };
      return voiceConfig;
    },

    async speakVoice(text: string): Promise<VoiceSpeakResult> {
      if (!text.trim()) throw new ConsoleApiError("bad_request");
      if (!voiceConfig.enabled || voiceConfig.ttsMode === "off") throw new ConsoleApiError("conflict");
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
      if ((channel.kind === "feishu" || channel.kind === "webhook") && !channel.endpoint?.trim()) throw new ConsoleApiError("bad_request");
      if (channel.kind === "telegram" && !channel.chatId?.trim()) throw new ConsoleApiError("bad_request");
      const id = channel.id?.trim() || deps.nextId("ch");
      const existing = extChannels.find(c => c.id === id);
      const hasSecret = channel.clearSecret
        ? false
        : (channel.secret && channel.secret.trim() ? true : (existing?.hasSecret ?? false));
      const next: ExtChannelView = {
        id, name: cleanName, kind: channel.kind, enabled: channel.enabled ?? existing?.enabled ?? true,
        endpoint: channel.endpoint?.trim() ? channel.endpoint.trim() : null,
        chatId: channel.chatId?.trim() ? channel.chatId.trim() : null,
        proxyId: channel.proxyId !== undefined ? channel.proxyId : (existing?.proxyId ?? null),
        hasSecret, lastTestAt: existing?.lastTestAt ?? null,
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

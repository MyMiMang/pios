import type {
  ModelPick, ModelRef, ProactiveItemView, RoutineSchedule,
  VoiceControlModelIssue, VoiceControlModelStatus, VoiceModelCandidateDiagnosis,
} from "@pios/contracts";
import { getDemoVoiceRoutes } from "./coordination-demo.ts";
import type { ConsoleProjection } from "./types.ts";

export function evaluateDemoControlModelStatus(
  state: ConsoleProjection,
  controlModel: ModelRef | null,
): VoiceControlModelStatus {
  const routes = getDemoVoiceRoutes(state.snapshot.company.id);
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

function parseCnNum(raw: string): number {
  if (/^\d+$/.test(raw)) return Number(raw);
  const digits = "零一二三四五六七八九";
  const norm = raw.replaceAll("两", "二").replaceAll("〇", "零");
  if (/^[零一二三四五六七八九]+$/.test(norm)) return Number([...norm].map(c => digits.indexOf(c)).join(""));
  const m = /^(?:([一二三四五六七八九])百)?(?:([一二三四五六七八九])?十)?(?:零?([一二三四五六七八九]))?$/.exec(norm);
  if (!m) return NaN;
  return (m[1] ? digits.indexOf(m[1]) * 100 : 0) + (norm.includes("十") ? (m[2] ? digits.indexOf(m[2]) : 1) * 10 : 0) + (m[3] ? digits.indexOf(m[3]) : 0);
}

export function parseDemoWhenText(rawText: string, nowMs: number): number | null {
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

export function isDemoActiveProactive(item: ProactiveItemView): boolean {
  return item.status === "pending" || item.status === "snoozed";
}

export function sortProactive(items: readonly ProactiveItemView[]): ProactiveItemView[] {
  return [...items].sort((a, b) => {
    if (a.nextFireAt === null && b.nextFireAt === null) return b.createdAt - a.createdAt;
    if (a.nextFireAt === null) return 1;
    if (b.nextFireAt === null) return -1;
    return a.nextFireAt - b.nextFireAt;
  });
}

export function computeNextDemoRun(schedule: RoutineSchedule, fromMs: number): number {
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

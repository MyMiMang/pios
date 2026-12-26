import type { ProactiveEventKind } from "../../packages/contracts/src/index.ts";

const numeral = "[0-9零〇一二两三四五六七八九十百]+";
const day = `(?:(?:[0-9]{4}年)?${numeral}月${numeral}[日号]|大后天|后天|明天|今天|(?:下(?:个)?|本|这)?(?:周|星期)[一二三四五六日天])`;
const period = "(?:凌晨|早上|清晨|上午|中午|下午|傍晚|晚上|夜里)";
const clock = `(?:[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?|${numeral}点(?:半|[一三]刻|${numeral}(?:分(?:钟)?)?)?)`;
const duration = `(?:半|${numeral})(?:个)?(?:小时|钟头|分钟|分|秒钟|秒)`;
const timePattern = new RegExp(String.raw`(?<relative>${duration})\s*(?:之)?后|(?<day>${day})?\s*(?<period>${period})?\s*(?<clock>${clock})(?![0-9:]|点|刻)`, "gu");

function number(text: string): number {
  if (/^[0-9]+$/u.test(text)) return Number(text);
  const values = "零一二三四五六七八九";
  const normalized = text.replaceAll("两", "二").replaceAll("〇", "零");
  if (/^[零一二三四五六七八九]+$/u.test(normalized)) return Number([...normalized].map(c => values.indexOf(c)).join(""));
  const match = /^(?:([一二三四五六七八九])百)?(?:([一二三四五六七八九])?十)?(?:零?([一二三四五六七八九]))?$/u.exec(normalized);
  if (!match) return NaN;
  return (match[1] ? values.indexOf(match[1]) * 100 : 0) +
    (normalized.includes("十") ? (match[2] ? values.indexOf(match[2]) : 1) * 10 : 0) +
    (match[3] ? values.indexOf(match[3]) : 0);
}

function durationMs(value: string): number {
  const m = /^(.+?)(?:个)?(小时|钟头|分钟|分|秒钟|秒)$/u.exec(value);
  if (!m?.[1]) return NaN;
  const count = m[1] === "半" ? 0.5 : number(m[1]);
  return count * (m[2] === "小时" || m[2] === "钟头" ? 3_600_000 : m[2]?.startsWith("秒") ? 1000 : 60_000);
}

function readClock(raw: string, part?: string) {
  const colon = /^([0-9]{1,2}):([0-9]{2})(?::([0-9]{2}))?$/u.exec(raw);
  const point = new RegExp(`^(${numeral})点(半|[一三]刻|${numeral})?(?:分(?:钟)?)?$`, "u").exec(raw);
  if (!colon && !point) return null;
  const mins = point?.[2];
  let hour = number(colon?.[1] ?? point?.[1] ?? "");
  const minute = colon ? Number(colon[2]) : mins === "半" ? 30 : mins === "一刻" ? 15 : mins === "三刻" ? 45 : mins ? number(mins) : 0;
  const second = Number(colon?.[3] ?? 0);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59 || second > 59) return null;
  if (part && /^(下午|傍晚|晚上|夜里|中午)$/u.test(part) && hour < 12 && (part !== "中午" || hour < 7)) hour += 12;
  else if (part === "凌晨" && hour === 12) hour = 0;
  return { hour, minute, second };
}

const pad = (n: number) => String(n).padStart(2, "0");
function localTime(d: Date, base: Date): string {
  const atDay = (n: number) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + n).toDateString();
  const offset = Array.from({ length: 4 }, (_, i) => i).find(i => d.toDateString() === atDay(i));
  const label = offset === undefined ? `${d.getFullYear() === base.getFullYear() ? "" : `${d.getFullYear()}年`}${d.getMonth() + 1}月${d.getDate()}日`
    : ["今天", "明天", "后天", "大后天"][offset];
  return `${label} ${pad(d.getHours())}:${pad(d.getMinutes())}${d.getSeconds() ? `:${pad(d.getSeconds())}` : ""}`;
}

function absolute(d: string | undefined, rawClock: string, part: string | undefined, base: Date): Date | null {
  const time = readClock(rawClock, part);
  if (!time) return null;
  const { hour, minute, second } = time;
  const make = (y: number, m: number, date: number) => new Date(y, m, date, hour, minute, second, 0);
  const y = base.getFullYear(), month = base.getMonth(), date = base.getDate();
  const offset = ["今天", "明天", "后天", "大后天"].indexOf(d ?? "");
  if (offset >= 0) return make(y, month, date + offset);
  const weekday = /^(下个?|本|这)?(?:周|星期)([一二三四五六日天])$/u.exec(d ?? "");
  if (weekday?.[2]) {
    const target = "一二三四五六日天".indexOf(weekday[2]) % 7;
    const today = (base.getDay() + 6) % 7;
    const delta = target - today;
    const initial = make(y, month, date + delta + (weekday[1]?.startsWith("下") ? 7 : 0));
    return !weekday[1] && initial <= base ? make(y, month, date + delta + 7) : initial;
  }
  const md = new RegExp(`^(?:([0-9]{4})年)?(${numeral})月(${numeral})[日号]$`, "u").exec(d ?? "");
  if (md?.[2] && md[3]) {
    const mm = number(md[2]) - 1, dd = number(md[3]), yy = md[1] ? Number(md[1]) : y;
    const result = make(yy, mm, dd);
    if (result.getMonth() !== mm || result.getDate() !== dd || result.getFullYear() !== yy) return null;
    if (md[1] || result > base) return result;
    const next = make(yy + 1, mm, dd);
    return next.getMonth() === mm && next.getDate() === dd ? next : null;
  }
  const today = make(y, month, date);
  return today > base ? today : make(y, month, date + 1);
}

type ParsedTime = Readonly<{ fireAt: number; matchedText: string; formatted: string }>;
function timeMatches(value: string, nowMs: number) {
  const base = new Date(nowMs);
  if (!Number.isFinite(base.getTime())) return [];
  const normalized = value.normalize("NFKC");
  return [...normalized.matchAll(timePattern)].map(match => {
    const { relative, day: date, period: part, clock: rawClock } = match.groups ?? {};
    const start = match.index + (match[0].length - match[0].trimStart().length);
    const end = match.index + match[0].length;
    const at = relative ? new Date(nowMs + durationMs(relative)) : rawClock ? absolute(date, rawClock, part, base) : null;
    const fireAt = at?.getTime() ?? NaN;
    // Never accept a partial clock or duration cut from a longer, malformed number.
    const badStart = start > 0 && /[0-9:点零〇一二两三四五六七八九十百.]/u.test(normalized[start - 1] ?? "");
    const parsed: ParsedTime | null = at && !badStart && Number.isFinite(fireAt) && fireAt > nowMs
      ? { fireAt, matchedText: normalized.slice(start, end), formatted: localTime(at, base) } : null;
    return { start, end, parsed };
  });
}

export function parseChineseTimeExpression(text: string, nowMs: number): ParsedTime | null {
  if (text.length > 1000) return null;
  return timeMatches(text, nowMs)[0]?.parsed ?? null;
}

export type ProactiveChatIntent = Readonly<
  | { kind: "create_once"; title: string; body: string; fireAt: number; formattedTime: string; confirmText: string }
  | { kind: "create_event"; title: string; body: string; confirmText: string } & (
    { eventKind: ProactiveEventKind; currentMission?: true } | { conditionKind: "mission_idle"; idleMinutes: number; currentMission?: true }
  )
  | { kind: "reschedule"; targetQuery: string; fireAt: number; formattedTime: string }
  | { kind: "cancel"; targetQuery: string }
>;
const clean = (v: string) => v.trim().replace(/^[，,、：:。.!！]+|[，,、：:。.!！]+$/gu, "").trim();
const requestLead = /^(?:(?:请(?:你)?|麻烦(?:你)?|帮我|给我|记得|记住|到时候|以后)\s*)+/u;
const reminderVerb = "(?:提醒我|叫我|通知我|跟我说一声)";
const targetName = (v: string) => clean(v).replace(/^(?:把|将)/u, "").replace(/(?:的)?(?:这条)?提醒$/u, "").replace(/的$/u, "").trim();
const complex = /[。；;！!？?\n]|顺便|另外再|与此同时|以及再|然后再|并且|同时(?:也|再)|[,，]\s*(?:再|还要|另外|接着|然后)/u;
const titleFrom = (body: string) => body.length > 120 ? `${body.slice(0, 119)}…` : body;

function eventIntent(text: string): ProactiveChatIntent | null {
  const match = new RegExp(`^(.+?)${reminderVerb}(.*)$`, "u").exec(text);
  if (!match?.[1]) return null;
  const lead = clean(match[1]);
  const body = clean(match[2] ?? "");
  if (/[,，]|提醒我|叫我|通知我/u.test(body)) return null;
  const scope = /^(?:这|该)(?:个)?项目/u.test(lead) ? { currentMission: true as const } : {};
  const idle = new RegExp(`^(?:(?:这|该)(?:个)?)?项目(?:超过|连续|已经)?(${duration})(?:没动|没进展|没更新|没活动)(?:了|时)?$`, "u").exec(lead);
  if (idle?.[1]) {
    const idleMinutes = durationMs(idle[1]) / 60_000;
    if (!Number.isSafeInteger(idleMinutes) || idleMinutes < 1 || idleMinutes > 525_600) return null;
    const detail = body || "看看项目进度";
    return { kind: "create_event", conditionKind: "mission_idle", idleMinutes, ...scope, title: titleFrom(detail), body: detail,
      confirmText: `记下了，项目 ${idleMinutes} 分钟没动静时提醒你${body ? `：${body}` : ""}。` };
  }
  const event: readonly [ProactiveEventKind, string, RegExp][] = [
    ["mission.completed", "项目结项", /^(?:(?:这|该)(?:个)?)?项目(?:结项|完成|结束)(?:之后|后|了|时)?$/u],
    ["task.failed", "有任务失败", /^(?:有)?任务(?:执行)?失败(?:之后|后|了|时)?$/u],
    ["mission.stalled", "项目卡住", /^(?:(?:这|该)(?:个)?)?项目(?:卡住|停滞)(?:之后|后|了|时)?$/u],
  ];
  for (const [eventKind, label, pattern] of event) if (pattern.test(lead)) {
    const detail = body || label;
    return { kind: "create_event", eventKind, ...scope, title: titleFrom(detail), body: detail,
      confirmText: `记下了，${label}时提醒你${body ? `：${body}` : ""}。` };
  }
  return null;
}

export function parseProactiveChatIntent(value: string, nowMs: number): ProactiveChatIntent | null {
  if (value.length > 500) return null;
  const text = clean(value.normalize("NFKC")).replace(requestLead, "");
  if (!text || complex.test(text) || /["“”「」]/u.test(text)) return null;
  const cancelled = /^(?:取消\s*(.*?)\s*(?:的)?提醒|(?:不用|不要|别)(?:再)?提醒我(.*?)(?:了)?|把(.+?)的?提醒取消)$/u.exec(text);
  if (cancelled) return { kind: "cancel", targetQuery: targetName(cancelled[1] ?? cancelled[2] ?? cancelled[3] ?? "") };
  const edit = /^(.*?)(?:改到|挪到|推迟到|延到|改成)\s*(.+)$/u.exec(text);
  const later = /^(.*?)(大后天|后天|明天|今天)(.*?)再说$/u.exec(text);
  if (edit?.[2] || later?.[2]) {
    const when = edit?.[2] ?? `${later?.[2]}${later?.[3] || "早上9点"}`;
    const time = timeMatches(when, nowMs);
    const parsed = time[0]?.parsed;
    const targetQuery = targetName(edit?.[1] ?? later?.[1] ?? "");
    if (parsed && time.length === 1 && clean(when) === parsed.matchedText && !/[,，]/u.test(targetQuery))
      return { kind: "reschedule", targetQuery, fireAt: parsed.fireAt, formattedTime: parsed.formatted };
    return null;
  }
  const event = eventIntent(text);
  if (event) return event;
  const matches = timeMatches(text, nowMs);
  const hit = matches[0];
  if (!hit?.parsed || matches.length !== 1) return null;
  const before = clean(text.slice(0, hit.start)), after = clean(text.slice(hit.end));
  const leadVerb = new RegExp(`^${reminderVerb}$`, "u");
  const afterVerb = new RegExp(String.raw`^(?:的时候|时)?\s*${reminderVerb}\s*(.+)$`, "u").exec(after);
  const body = clean((before === "" || before === "在") ? afterVerb?.[1] ?? "" : leadVerb.test(before) ? after : "");
  if (!body || /[,，]|提醒我|叫我|通知我/u.test(body)) return null;
  return { kind: "create_once", title: titleFrom(body), body, fireAt: hit.parsed.fireAt, formattedTime: hit.parsed.formatted,
    confirmText: `记下了，${hit.parsed.formatted} 提醒你：${body}。` };
}

/** Recall protection is deliberately broader than fast-path execution. */
export function isReminderUtterance(value: string): boolean {
  const text = value.normalize("NFKC");
  return /提醒(?:我|一下我|你|老板)|叫我|通知我|跟我说一声|(?:取消|撤销|改期|推迟|设置|添加).{0,30}(?:提醒|待办|闹钟)|(?:提醒|闹钟).{0,20}(?:取消|改到|改期|推迟)|(?:明天|后天|下次|下周|今天晚些时候).{0,12}再说|(?:记(?:得|住)|切记|帮我).{0,30}(?:待办|别忘|到时候)|(?:记(?:得|住)|切记|别忘(?:了)?).{0,16}(?:今天|明天|后天|下周|本周|下月|点钟|分钟后|小时后)|(?:待办|到期).{0,12}(?:登记|记下|通知|提醒)|\b(?:remind me|snooze|cancel (?:the |my )?reminder)\b/iu.test(text);
}

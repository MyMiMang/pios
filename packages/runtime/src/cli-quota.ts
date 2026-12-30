import type { CliAccountQuota, CliQuotaBucket, CliQuotaGroup, CliQuotaWindow } from "../../contracts/src/index.ts";
import { frozen, isObj, type Obj } from "./guard.ts";

const MAX_GROUPS = 8;
const MAX_BUCKETS = 8;
const CONTROL = /[\p{Cc}\p{Cf}\u202a-\u202e\u2066-\u2069]/gu;
const SECRET = /sk-|AIza|ya29\.|eyJ|gh[pousr]_|xox[baprs]-|bearer\s|password|token|secret|密码|凭据|授权码/iu;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function cleanText(value: unknown, max = 64): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(CONTROL, "").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > max || SECRET.test(cleaned) || cleaned.includes("://")) return null;
  return cleaned;
}

function percentFromFraction(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value)) * 100;
}

function percentFromUsed(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, 100 - value));
}

function parseResetAt(value: unknown): string | null {
  if (typeof value === "string") {
    const raw = value.trim();
    if (!ISO_DATE.test(raw)) return null;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    if (ms < 946_684_800_000 || ms > 4_102_444_800_000) return null;
    return new Date(ms).toISOString();
  }
  return null;
}

function windowFromString(value: unknown): CliQuotaWindow {
  if (typeof value !== "string") return "other";
  const key = value.trim().toLowerCase();
  if (key === "5h" || key === "weekly" || key === "daily") return key;
  return "other";
}

function windowFromMinutes(value: unknown): CliQuotaWindow {
  if (typeof value !== "number" || !Number.isFinite(value)) return "other";
  if (value >= 240 && value <= 360) return "5h";
  if (value >= 1380 && value <= 1500) return "daily";
  if (value >= 9000 && value <= 11000) return "weekly";
  return "other";
}

function defaultLabel(win: CliQuotaWindow, slot: "primary" | "secondary"): string {
  if (win === "5h") return "Five Hour Limit Remaining";
  if (win === "daily") return "Daily Limit Remaining";
  if (win === "weekly") return "Weekly Limit Remaining";
  return slot === "primary" ? "Primary Limit Remaining" : "Secondary Limit Remaining";
}

export function parseAntigravityQuota(rawJson: string, tierName?: unknown, now = Date.now()): CliAccountQuota | null {
  if (typeof rawJson !== "string" || !rawJson.trim()) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(rawJson); } catch { return null; }
  if (!isObj(parsed) || parsed.status !== "SUCCESS") return null;
  const cmd = isObj(parsed.command) ? parsed.command : null;
  const data = cmd && isObj(cmd.data) ? cmd.data : null;
  if (!data || !Array.isArray(data.groups)) return null;
  const groups: CliQuotaGroup[] = [];
  for (const rawGroup of data.groups) {
    if (groups.length >= MAX_GROUPS) break;
    if (!isObj(rawGroup) || !Array.isArray(rawGroup.buckets)) continue;
    const name = cleanText(rawGroup.name);
    if (!name) continue;
    const buckets: CliQuotaBucket[] = [];
    for (const rawBucket of rawGroup.buckets) {
      if (buckets.length >= MAX_BUCKETS) break;
      if (!isObj(rawBucket)) continue;
      const id = cleanText(rawBucket.id);
      const remainingPercent = percentFromFraction(rawBucket.remaining_fraction);
      const label = cleanText(rawBucket.name) ?? id;
      if (!id || !label || remainingPercent === null) continue;
      buckets.push({
        id,
        window: windowFromString(rawBucket.window),
        label,
        remainingPercent,
        resetAt: parseResetAt(rawBucket.reset_time),
      });
    }
    if (buckets.length) groups.push({ name, buckets });
  }
  if (!groups.length) return null;
  return frozen({ tier: cleanText(tierName), fetchedAt: now, groups });
}

/** Muse CLI usage and serve usage/read expose the same subscription windows. */
export function parseMuseQuota(rawJsonOrObj: unknown, now = Date.now()): CliAccountQuota | null {
  let raw = rawJsonOrObj;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (!isObj(raw)) return null;
  const result = isObj(raw.result) ? raw.result : raw;
  const usage = isObj(result.usage) ? result.usage : result;
  const subscription = usage.subscriptionUsage ?? usage.subscription_usage ?? usage.subscription ?? usage;
  if (!isObj(subscription)) return null;
  const buckets: CliQuotaBucket[] = [];
  for (const slot of ["window", "weekly"] as const) {
    const item = subscription[slot];
    if (!isObj(item)) continue;
    const remainingPercent = percentFromUsed(item.used_percent ?? item.usedPercent);
    if (remainingPercent === null) continue;
    const mins = item.window_duration_mins ?? item.windowDurationMins;
    const window = mins == null ? (slot === "weekly" ? "weekly" : "5h") : windowFromMinutes(mins);
    const resetAt = parseResetAt(item.resetsAtMs ?? item.resets_at ?? item.resetsAt);
    const label = defaultLabel(window, slot === "weekly" ? "secondary" : "primary");
    buckets.push({ id: `muse-${slot}`, window, label, remainingPercent, resetAt });
  }
  if (!buckets.length) return null;
  const tier = cleanText(subscription.tier);
  return frozen({ tier: tier && !/[@/\\]/.test(tier) ? tier : null, fetchedAt: now, groups: [{ name: "Muse", buckets }] });
}

function codexBuckets(entry: Obj, prefix: string): CliQuotaBucket[] {
  const buckets: CliQuotaBucket[] = [];
  for (const slot of ["primary", "secondary"] as const) {
    const raw = entry[slot];
    if (!isObj(raw)) continue;
    const remainingPercent = percentFromUsed(raw.usedPercent ?? raw.used_percent)
      ?? percentFromFraction(raw.remainingFraction ?? raw.remaining_fraction);
    if (remainingPercent === null) continue;
    const win = windowFromMinutes(raw.windowDurationMins ?? raw.window_duration_mins ?? raw.windowMinutes);
    const id = cleanText(prefix + "-" + slot) ?? slot;
    const label = cleanText(raw.label ?? raw.name) ?? defaultLabel(win, slot);
    const resetAt = parseResetAt(raw.resetsAt ?? raw.resets_at ?? raw.resetAt ?? raw.reset_time);
    buckets.push({ id, window: win, label, remainingPercent, resetAt });
  }
  return buckets;
}

export function parseCodexQuota(rawRpc: unknown, now = Date.now()): CliAccountQuota | null {
  if (!isObj(rawRpc)) return null;
  const entries: Array<[string, Obj]> = [];
  if (isObj(rawRpc.rateLimitsByLimitId)) {
    for (const [key, item] of Object.entries(rawRpc.rateLimitsByLimitId)) {
      if (isObj(item)) entries.push([key, item]);
    }
  }
  if (!entries.length && isObj(rawRpc.rateLimits)) entries.push(["codex", rawRpc.rateLimits]);
  if (!entries.length && (isObj(rawRpc.primary) || isObj(rawRpc.secondary))) entries.push(["codex", rawRpc]);
  let tier = isObj(rawRpc.rateLimits) ? cleanText(rawRpc.rateLimits.planType ?? rawRpc.rateLimits.plan_type) : null;
  tier ??= cleanText(rawRpc.planType ?? rawRpc.plan_type);
  const groups: CliQuotaGroup[] = [];
  for (const [key, entry] of entries) {
    if (groups.length >= MAX_GROUPS) break;
    tier ??= cleanText(entry.planType ?? entry.plan_type);
    const prefix = cleanText(entry.limitId ?? entry.limit_id ?? key) ?? "codex";
    const name = cleanText(entry.limitName ?? entry.limit_name ?? entry.limitId ?? key) ?? "Codex";
    const buckets = codexBuckets(entry, prefix).slice(0, MAX_BUCKETS);
    if (buckets.length) groups.push({ name, buckets });
  }
  if (!groups.length) return null;
  return frozen({ tier, fetchedAt: now, groups });
}

function claudeBucket(raw: Obj, id: string, defaultWin: CliQuotaWindow, fallbackLabel: string): CliQuotaBucket | null {
  const remainingPercent = percentFromUsed(raw.usedPercent ?? raw.used_percent ?? raw.utilization)
    ?? percentFromFraction(raw.remainingFraction ?? raw.remaining_fraction);
  if (remainingPercent === null) return null;
  const win = raw.window !== undefined ? windowFromString(raw.window)
    : raw.windowDurationMins !== undefined || raw.window_duration_mins !== undefined
      ? windowFromMinutes(raw.windowDurationMins ?? raw.window_duration_mins)
      : defaultWin;
  const label = cleanText(raw.label ?? raw.name) ?? fallbackLabel;
  const resetAt = parseResetAt(raw.resetsAt ?? raw.resets_at ?? raw.resetAt ?? raw.reset_time);
  return { id, window: win, label, remainingPercent, resetAt };
}

/** Parse official Claude Code rateLimits/quota fields when present; returns null if absent (never fabricates). */
export function parseClaudeQuota(raw: unknown, now = Date.now()): CliAccountQuota | null {
  if (!isObj(raw)) return null;
  const container = isObj(raw.rateLimits) ? raw.rateLimits
    : isObj(raw.rate_limits) ? raw.rate_limits
      : isObj(raw.quota) ? raw.quota
        : isObj(raw.limits) ? raw.limits : null;
  if (!container) return null;
  const account = isObj(raw.account) ? raw.account : null;
  const tier = cleanText(container.planType ?? container.plan_type ?? container.tier
    ?? account?.subscriptionType ?? account?.subscription_type ?? raw.subscriptionType);
  const buckets: CliQuotaBucket[] = [];
  const slots: ReadonlyArray<readonly [string, CliQuotaWindow, string]> = [
    ["fiveHour", "5h", "Five Hour Limit Remaining"],
    ["five_hour", "5h", "Five Hour Limit Remaining"],
    ["daily", "daily", "Daily Limit Remaining"],
    ["weekly", "weekly", "Weekly Limit Remaining"],
    ["sevenDay", "weekly", "Weekly Limit Remaining"],
    ["seven_day", "weekly", "Weekly Limit Remaining"],
    ["primary", "5h", "Primary Limit Remaining"],
    ["secondary", "weekly", "Secondary Limit Remaining"],
  ];
  for (const [key, win, label] of slots) {
    if (buckets.length >= MAX_BUCKETS) break;
    const item = container[key];
    if (!isObj(item)) continue;
    const parsed = claudeBucket(item, "claude-" + key.replaceAll("_", "-"), win, label);
    if (parsed) buckets.push(parsed);
  }
  if (!buckets.length && Array.isArray(container.buckets)) {
    for (const rawBucket of container.buckets) {
      if (buckets.length >= MAX_BUCKETS) break;
      if (!isObj(rawBucket)) continue;
      const id = cleanText(rawBucket.id) ?? `claude-${buckets.length + 1}`;
      const parsed = claudeBucket(rawBucket, id, "other", id);
      if (parsed) buckets.push(parsed);
    }
  }
  if (!buckets.length) return null;
  return frozen({ tier, fetchedAt: now, groups: [{ name: "Claude", buckets }] });
}

import type { AccountCooldownReason, AccountHealth, UnifiedQuotaGroup, QuotaSource, QuotaState, UnifiedAccountQuota } from "../../contracts/src/index.ts";
import { DEFAULT_QUOTA_COOLDOWN_MS, DEFAULT_RATE_LIMIT_COOLDOWN_MS, DEFAULT_UPSTREAM_COOLDOWN_MS, parseRetryAfterMs } from "./failover.ts";
import { isObj } from "./guard.ts";

export interface QuotaFiles { load(): unknown; save(value: string): void }
const sensitive = /sk-|AIza|ya29\.|eyJ|bearer\s|password|token|secret|密码|凭据|授权码|:\/\//iu;
const clean = (value: unknown) => typeof value === "string" && value.length <= 160 && value.trim() &&
  !sensitive.test(value) && !/[\p{Cc}\p{Cf}]/u.test(value) ? value : null;
const numeric = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
const states = new Set<unknown>(["available", "exhausted", "probe_failed", "unsupported", "logged_out", "unchecked"] satisfies QuotaState[]);
const sources = new Set<unknown>(["active_probe", "response_header", "cache"] satisfies QuotaSource[]);
const windows = new Set<unknown>(["5h", "weekly", "daily", "other"]);
export const quota = (state: QuotaState, reason: string | null, source: QuotaSource = "active_probe", fetchedAt: number | null = Date.now()): UnifiedAccountQuota =>
  ({ state, reason, source, fetchedAt, tier: null, groups: [], balance: null });

function scrub(raw: unknown): UnifiedAccountQuota | null {
  if (!isObj(raw) || !states.has(raw.state) || !sources.has(raw.source)) return null;
  const groups: UnifiedQuotaGroup[] = [];
  if (Array.isArray(raw.groups)) for (const group of raw.groups.slice(0, 64)) {
    if (!isObj(group)) continue;
    const name = clean(group.name);
    if (!name || !Array.isArray(group.buckets)) continue;
    const buckets: UnifiedQuotaGroup["buckets"][number][] = [];
    for (const bucket of group.buckets.slice(0, 32)) {
      if (!isObj(bucket)) continue;
      const id = clean(bucket.id), label = clean(bucket.label), percent = numeric(bucket.remainingPercent);
      const remaining = numeric(bucket.remaining), limit = numeric(bucket.limit);
      if (!id || !label || (percent === null && remaining === null && limit === null) || !windows.has(bucket.window)) continue;
      const reset = clean(bucket.resetAt);
      buckets.push({ id, label, window: bucket.window as UnifiedQuotaGroup["buckets"][number]["window"],
        remainingPercent: percent === null ? null : Math.min(100, Math.max(0, percent)),
        ...(remaining !== null && remaining >= 0 ? { remaining } : {}), ...(limit !== null && limit >= 0 ? { limit } : {}),
        resetAt: reset && Number.isFinite(Date.parse(reset)) ? new Date(reset).toISOString() : null });
    }
    if (buckets.length) groups.push({ name, buckets });
  }
  const balance = isObj(raw.balance) && typeof raw.balance.currency === "string" && /^[A-Z]{3}$/.test(raw.balance.currency)
    ? { currency: raw.balance.currency, amount: numeric(raw.balance.amount), granted: numeric(raw.balance.granted),
      toppedUp: numeric(raw.balance.toppedUp), label: clean(raw.balance.label) } : null;
  const state = raw.state === "available" && !groups.length && !balance ? "unchecked" : raw.state as QuotaState;
  return { state, reason: clean(raw.reason) ?? (state === "available" ? null : "暂无可公开的额度详情"),
    source: raw.source as QuotaSource, tier: clean(raw.tier), fetchedAt: numeric(raw.fetchedAt), groups, balance };
}

export const quotaHealth = (value: UnifiedAccountQuota): AccountHealth => value.state === "available" ? "healthy" :
  value.state === "probe_failed" ? "error" : value.state === "exhausted" || value.state === "logged_out" ? value.state : "unchecked";

export function createQuotaCache(files?: QuotaFiles) {
  const entries = new Map<string, UnifiedAccountQuota>();
  const scopePattern = /^[a-f0-9]{64}$/;
  try {
    const raw = files?.load();
    if (isObj(raw) && raw.version === 1 && isObj(raw.entries)) for (const [scope, entry] of Object.entries(raw.entries)) {
      if (!scopePattern.test(scope) || !isObj(entry)) continue;
      const value = scrub(entry.quota);
      if (value) entries.set(scope, { ...value, source: "cache" });
    }
  } catch { /* A cache miss must not block startup. */ }
  function flush() {
    if (!files) return;
    // Do not serialize arbitrary input or trust a provider's object shape.
    const snapshot = Object.fromEntries([...entries].map(([scope, value]) => [scope, { quota: scrub(value), health: quotaHealth(value) }]));
    const json = JSON.stringify({ version: 1, entries: snapshot });
    if (!sensitive.test(json)) try { files.save(json); } catch { /* Retain the latest in-memory observation. */ }
  }
  return {
    get: (scope: string) => entries.get(scope),
    set(scope: string, raw: UnifiedAccountQuota) {
      const value = scrub(raw);
      if (!value || !scopePattern.test(scope) || (value.fetchedAt ?? 0) < (entries.get(scope)?.fetchedAt ?? 0)) return false;
      entries.set(scope, value);
      flush();
      return true;
    },
    retain(scopes: ReadonlySet<string>) {
      let changed = false;
      for (const scope of entries.keys()) if (!scopes.has(scope)) { entries.delete(scope); changed = true; }
      if (changed) flush();
    },
  };
}


type Cooldown = { until: number; reason: AccountCooldownReason; observed: boolean };
export function projectQuota(cached: UnifiedAccountQuota | undefined, cooling: Cooldown | null, loggedOut: boolean) {
  let q = cached ?? quota("unchecked", "尚未探测额度", "active_probe", null);
  if (loggedOut && q.state !== "logged_out") q = quota("logged_out", "账号尚未登录或配置", "active_probe", null);
  const health: AccountHealth = q.state === "logged_out" ? "logged_out" : cooling ? "cooldown" : q.state === "exhausted" ? "unchecked" : quotaHealth(q);
  return { quota: q, health };
}
export function createQuotaCooldowns(quotas: ReturnType<typeof createQuotaCache>) {
  const cooldowns = new Map<string, Cooldown>();
  function get(scope: string, now: number) {
    const current = cooldowns.get(scope);
    if (current && current.until > now) return current;
    if (current) cooldowns.delete(scope);
    return null;
  }
  function cooldownRank(reason: AccountCooldownReason | undefined) {
    return reason === "quota_exhausted" ? 3 : reason === "rate_limited" ? 2 : reason === "upstream_unavailable" ? 1 : 0;
  }
  function mark(scope: string, reason: AccountCooldownReason, retryAfterMs?: number | null, observed = false) {
    const now = Date.now(), prior = get(scope, now);
    if (!observed && prior?.observed) return false;
    const fallback = reason === "quota_exhausted" ? DEFAULT_QUOTA_COOLDOWN_MS
      : reason === "rate_limited" ? DEFAULT_RATE_LIMIT_COOLDOWN_MS : DEFAULT_UPSTREAM_COOLDOWN_MS;
    const until = now + (observed && retryAfterMs != null ? Math.max(0, retryAfterMs) : parseRetryAfterMs({ retryAfterMs }) ?? fallback);
    cooldowns.set(scope, { until: observed ? until : Math.max(until, prior?.until ?? 0), observed,
      reason: observed || cooldownRank(prior?.reason) < cooldownRank(reason) ? reason : prior!.reason });
    return true;
  }
  function observe(scope: string, q: UnifiedAccountQuota, retryAfterMs?: number | null, reason: AccountCooldownReason = "quota_exhausted") {
    if (!quotas.set(scope, q)) return false;
    if (q.state === "exhausted") {
      const resets = q.groups.flatMap(g => g.buckets.filter(b => b.remainingPercent === 0 || b.remaining === 0).map(b => Date.parse(b.resetAt ?? ""))).filter(Number.isFinite);
      mark(scope, reason, retryAfterMs ?? (resets.length ? Math.max(...resets) - Date.now() : null), true);
    } else {
      if (q.state === "available") cooldowns.delete(scope);

    }
    return true;
  }
  return { get, mark, observe, delete: (scope: string) => cooldowns.delete(scope), keys: () => cooldowns.keys() };
}

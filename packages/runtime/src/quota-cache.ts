import type { AccountCooldownReason, AccountHealth, UnifiedQuotaGroup, QuotaSource, QuotaState, UnifiedAccountQuota } from "../../contracts/src/index.ts";
import { DEFAULT_QUOTA_COOLDOWN_MS, DEFAULT_RATE_LIMIT_COOLDOWN_MS, DEFAULT_UPSTREAM_COOLDOWN_MS, cooldownRank, parseRetryAfterMs } from "./failover.ts";
import { isObj } from "./guard.ts";

export interface QuotaFiles { load(): unknown; save(value: string): void }
const sensitive = /sk-|AIza|ya29\.|eyJ|bearer\s|gh[pousr]_|xox[baprs]-|password|token|secret|密码|凭据|授权码|:\/\//iu;
const clean = (value: unknown) => typeof value === "string" && value.length <= 160 && value.trim() &&
  !sensitive.test(value) && !/[\p{Cc}\p{Cf}]/u.test(value) ? value : null;
const numeric = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
const states = new Set<unknown>(["available", "exhausted", "probe_failed", "unsupported", "logged_out", "unchecked"] satisfies QuotaState[]);
const sources = new Set<unknown>(["active_probe", "response_header", "cache"] satisfies QuotaSource[]);
const windows = new Set<unknown>(["5h", "weekly", "daily", "other"]);
export const quota = (state: QuotaState, reason: string | null, source: QuotaSource = "active_probe", fetchedAt: number | null = Date.now()): UnifiedAccountQuota =>
  ({ state, reason, source, fetchedAt, tier: null, groups: [], balance: null });

export const INELIGIBLE_REASON = "该账号未通过 Antigravity 资格校验，请先验证账号";

/** Transient probe failures do not erase proof of login; an explicit denial always wins. */
export function cliEligibility(q: UnifiedAccountQuota | undefined, saved: boolean | undefined, legacyAccount: boolean, credentials: () => boolean) {
  if (q?.state === "probe_failed" && q.reason === INELIGIBLE_REASON) return "account_ineligible";
  if (q?.state === "logged_out" || saved === false) return "login_required";
  if (saved || legacyAccount || q?.state === "available" || q?.state === "exhausted") return "configured";
  try { if (credentials()) return "configured"; } catch { /* Invalid storage does not prove eligibility. */ }
  return "account_unavailable";
}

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
      const reset = clean(bucket.resetAt);
      const resetAt = reset && Number.isFinite(Date.parse(reset)) ? new Date(reset).toISOString() : null;
      if (!id || !label || (percent === null && remaining === null && limit === null && resetAt === null) || !windows.has(bucket.window)) continue;
      buckets.push({ id, label, window: bucket.window as UnifiedQuotaGroup["buckets"][number]["window"],
        remainingPercent: percent === null ? null : Math.min(100, Math.max(0, percent)),
        ...(remaining !== null && remaining >= 0 ? { remaining } : {}), ...(limit !== null && limit >= 0 ? { limit } : {}),
        resetAt });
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

type Cooldown = { until: number; reason: AccountCooldownReason; observed: boolean };
export function createQuotaCache(files?: QuotaFiles) {
  const entries = new Map<string, { quota: UnifiedAccountQuota; cooldown: Cooldown | null }>();
  const scopePattern = /^[a-f0-9]{64}$/;
  try {
    const raw = files?.load();
    if (isObj(raw) && raw.version === 1 && isObj(raw.entries)) for (const [scope, entry] of Object.entries(raw.entries)) {
      if (!scopePattern.test(scope) || !isObj(entry)) continue;
      const value = scrub(entry.quota), c = entry.cooldown;
      const cooldown: Cooldown | null = isObj(c) && typeof c.until === "number" && Number.isFinite(c.until) &&
        c.until > Date.now() && c.until <= Date.now() + 366 * 86_400_000 &&
        (c.reason === "quota_exhausted" || c.reason === "rate_limited" || c.reason === "upstream_unavailable")
        ? { until: c.until, reason: c.reason, observed: c.observed === true } : null;
      if (value) entries.set(scope, { quota: { ...value, source: "cache" }, cooldown });
    }
  } catch { /* A cache miss must not block startup. */ }
  function flush() {
    if (!files) return;
    const snapshot = Object.fromEntries([...entries].map(([scope, { quota: value, cooldown }]) =>
      [scope, { quota: scrub(value), health: projectQuota(value, cooldown, false).health, cooldown }]));
    const json = JSON.stringify({ version: 1, entries: snapshot });
    if (!sensitive.test(json)) try { files.save(json); } catch { /* Retain the latest in-memory observation. */ }
  }
  return {
    get: (scope: string) => entries.get(scope)?.quota,
    invalidate(scope: string) { if (entries.delete(scope)) flush(); },
    cooldown: (scope: string) => entries.get(scope)?.cooldown ?? null,
    set(scope: string, raw: UnifiedAccountQuota, cooldown?: Cooldown | null) {
      const value = scrub(raw), prior = entries.get(scope);
      if (!value || !scopePattern.test(scope) || (value.fetchedAt ?? 0) < (prior?.quota.fetchedAt ?? 0)) return false;
      entries.set(scope, { quota: value, cooldown: cooldown === undefined ? prior?.cooldown ?? null : cooldown });
      flush();
      return true;
    },
    clearCooldown(scope: string) {
      const entry = entries.get(scope);
      if (entry?.cooldown) { entry.cooldown = null; flush(); }
    },
    retain(scopes: ReadonlySet<string>) {
      let changed = false;
      for (const scope of entries.keys()) if (!scopes.has(scope)) { entries.delete(scope); changed = true; }
      if (changed) flush();
    },
  };
}

export function projectQuota(cached: UnifiedAccountQuota | undefined, cooling: Cooldown | null, loggedOut: boolean) {
  let q = cached ?? quota("unchecked", "尚未探测额度", "active_probe", null);
  if (loggedOut && q.state !== "logged_out") q = quota("logged_out", "账号尚未登录或配置", "active_probe", null);
  const health: AccountHealth = q.state === "logged_out" ? "logged_out" : cooling ? "cooldown" : q.state === "exhausted" ? "unchecked" : quotaHealth(q);
  return { quota: q, health };
}
export function createQuotaCooldowns(quotas: ReturnType<typeof createQuotaCache>) {
  const cooldowns = new Map<string, Cooldown>();
  function get(scope: string, now: number) {
    const current = cooldowns.get(scope) ?? quotas.cooldown(scope);
    if (current && current.until > now) return current;
    if (current) cooldowns.delete(scope);
    return null;
  }
  function nextCooldown(reason: AccountCooldownReason, retryAfterMs: number | null | undefined, observed: boolean, now: number, prior: Cooldown | null): Cooldown {
    const fallback = reason === "quota_exhausted" ? DEFAULT_QUOTA_COOLDOWN_MS
      : reason === "rate_limited" ? DEFAULT_RATE_LIMIT_COOLDOWN_MS : DEFAULT_UPSTREAM_COOLDOWN_MS;
    const until = now + (observed && retryAfterMs != null ? (retryAfterMs > 0 ? retryAfterMs : 1_000) : parseRetryAfterMs({ retryAfterMs }) ?? fallback);
    return { until: observed ? until : Math.max(until, prior?.until ?? 0), observed,
      reason: observed || !prior || cooldownRank(prior.reason) < cooldownRank(reason) ? reason : prior.reason };
  }
  function mark(scope: string, reason: AccountCooldownReason, retryAfterMs?: number | null) {
    const now = Date.now(), prior = get(scope, now);
    if (prior?.observed) return false;
    const next = nextCooldown(reason, retryAfterMs, false, now, prior);
    if (reason === "quota_exhausted" || reason === "rate_limited") {
      const previous = quotas.get(scope);
      const report = quota("exhausted", reason === "quota_exhausted" ? "账号额度已耗尽" : "账号暂时受供应商限流");
      if (!quotas.set(scope, previous ? { ...previous, ...report, tier: previous.tier, groups: previous.groups, balance: previous.balance } : report, next)) return false;
      cooldowns.delete(scope);
    } else cooldowns.set(scope, next);
    return true;
  }
  function observe(scope: string, q: UnifiedAccountQuota, retryAfterMs?: number | null, reason: AccountCooldownReason = "quota_exhausted", authenticated = false) {
    const now = Date.now(), prior = get(scope, now), last = quotas.get(scope);
    // Neither a timeout nor a malformed probe is evidence that a prior denial was lifted.
    if ((q.state === "unchecked" || q.state === "probe_failed" && q.reason !== INELIGIBLE_REASON) &&
        (last?.reason === INELIGIBLE_REASON || !authenticated && last?.state === "logged_out")) return false;
    if (q.state === "exhausted") {
      const resets = q.groups.flatMap(g => g.buckets.filter(b => b.remainingPercent === 0 || b.remaining === 0).map(b => Date.parse(b.resetAt ?? ""))).filter(Number.isFinite);
      const delay = retryAfterMs ?? (resets.length ? Math.max(...resets) - now : null);
      const next = delay === null && prior?.observed && prior.reason === reason ? prior : nextCooldown(reason, delay, true, now, prior);
      if (!quotas.set(scope, q, next)) return false;
      cooldowns.delete(scope);
      return true;
    }
    if (!quotas.set(scope, q, q.state === "available" ? null : undefined)) return false;
    if (q.state === "available") cooldowns.delete(scope);
    return true;
  }
  function clear(scope: string) { cooldowns.delete(scope); quotas.clearCooldown(scope); }
  return { get, mark, observe, delete: clear, keys: () => cooldowns.keys() };
}

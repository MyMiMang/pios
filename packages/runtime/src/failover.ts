import type { AccountCooldownReason } from "../../contracts/src/index.ts";
import { isObj, RuntimeError } from "./guard.ts";

export const DEFAULT_QUOTA_COOLDOWN_MS = 30 * 60 * 1000;
export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1000;
export const DEFAULT_UPSTREAM_COOLDOWN_MS = 60 * 1000;

export function cooldownRank(reason: AccountCooldownReason | undefined) {
  return reason === "quota_exhausted" ? 3 : reason === "rate_limited" ? 2 : reason === "upstream_unavailable" ? 1 : 0;
}

function bounded(ms: number) {
  return Math.max(1_000, Math.min(ms, 86_400_000));
}

// Normalize all three HTTP date formats before checking weekday, calendar and time by round trip.
function httpDate(token: string) {
  const rfc850 = /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (\d\d)-([A-Z][a-z]{2})-(\d\d) (\d\d:\d\d:\d\d) GMT$/.exec(token);
  const ascii = /^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) ( [1-9]|\d\d) (\d\d:\d\d:\d\d) (\d{4})$/.exec(token);
  if (rfc850) {
    const year = new Date().getUTCFullYear();
    const end = year + 50;
    const full = end - ((end - Number(rfc850[4])) % 100);
    token = token.slice(0, 3) + ", " + [rfc850[2], rfc850[3], full, rfc850[5], "GMT"].join(" ");
  } else if (ascii) {
    token = ascii[1] + ", " + [ascii[3]!.replace(" ", "0"), ascii[2], ascii[5], ascii[4], "GMT"].join(" ");
  }
  if (!/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(token)) return null;
  const at = Date.parse(token);
  if (!Number.isFinite(at) || new Date(at).toUTCString() !== token) return null;
  return bounded(at - Date.now());
}

function delay(value: unknown, milliseconds: boolean): number | null {
  if (typeof value === "string") {
    if (value.length > 128) return null;
    const token = value.trim();
    if (!/^\d+$/.test(token)) return milliseconds ? null : httpDate(token);
    value = Number(token);
  }
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? bounded(value * (milliseconds ? 1 : 1000)) : null;
}

export function parseRetryAfterMs(value: unknown): number | null {
  if (!isObj(value)) return delay(value, false);
  for (const key of ["retryAfterMs", "retry_after_ms", "resetsInSeconds", "retryAfter", "retryDelay", "resetDuration", "reset_duration", "retry_delay", "retry_after", "retry-after", "Retry-After"]) {
    if (!Object.hasOwn(value, key)) continue;
    const duration = value[key];
    const proto = typeof duration === "string" ? /^(\d{1,9}(?:\.\d{1,9})?)s$/.exec(duration) : null;
    if (proto) return bounded(Number(proto[1]) * 1000);
    if (isObj(duration)) {
      const seconds = duration.seconds, nanos = duration.nanos ?? 0;
      const sec = typeof seconds === "string" && /^\d{1,12}$/.test(seconds) ? Number(seconds) : seconds;
      if (typeof sec === "number" && Number.isSafeInteger(sec) && sec >= 0 && typeof nanos === "number" &&
          Number.isInteger(nanos) && nanos >= 0 && nanos < 1_000_000_000) return bounded(sec * 1000 + nanos / 1e6);
    }
    const ms = delay(duration, key === "retryAfterMs" || key === "retry_after_ms");
    if (ms !== null) return ms;
  }
  return null;
}

export const MAX_CLI_DIAGNOSTIC = 16_384;

export function parseResetDurationMs(text: string): number | null {
  const msg = text.slice(0, MAX_CLI_DIAGNOSTIC);
  const field = /\b(retry[_-]?after(?:_?ms)?|reset_?duration|retry_?delay)["']?\s*[:=]\s*["']?(\d{1,12}(?:\.\d{1,9})?)(ms|s)?\b/i.exec(msg);
  if (field) return bounded(Number(field[2]) * (/ms$/i.test(field[3] ?? field[1]!) ? 1 : 1000));
  const m = /\b(?:resets?|try again|retry)\s+in\s+(?=\d)(?:(\d+)h[ \t]*)?(?:(\d+)m[ \t]*)?(?:(\d+(?:\.\d+)?)s)?(?!\w)/i.exec(msg);
  if (!m || !m[1] && !m[2] && !m[3]) return null;
  return bounded((Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000);
}

// Only examine a bounded error envelope or an isolated error banner, never a whole transcript.
// A specific usage/quota signal takes precedence over a generic HTTP/RPC 429.
function classifyText(text: string): AccountCooldownReason | null {
  const s = text.slice(0, MAX_CLI_DIAGNOSTIC).toLowerCase().replace(/[_-]+/g, " ");
  if (/insufficient quota|quota exceeded|resource exhausted|usage ?limit|billing hard limit|credit balance is too low|exceeded your current quota|out of credits|hit your limit/.test(s))
    return "quota_exhausted";
  if (/rate ?limit|too many requests|overloaded|capacity|throttl/.test(s)) return "rate_limited";
  if (/\bquota\b|\bexhausted\b|limit reached/.test(s)) return "quota_exhausted";
  return /\b429\b/.test(s) ? "rate_limited" : null;
}

export function classifyQuotaSignal(input: unknown, envelope?: unknown): RuntimeError | null {
  let reason: AccountCooldownReason | null = null;
  let retry: number | null = null, reset: number | null = null, remaining = 256;
  function visit(value: unknown, key: string, depth: number) {
    if (--remaining < 0 || depth > 10) return;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (remaining <= 0) break;
        visit(item, "", depth + 1);
      }
    } else if (isObj(value)) {
      retry ??= parseRetryAfterMs(value);
      for (const field in value) {
        if (remaining <= 0) break;
        if (!Object.hasOwn(value, field) || /^(?:retry.*|resetsInSeconds|resetDuration|request_?id|trace_?id)$/i.test(field)) continue;
        // Codex also encodes error variants as a tagged object instead of a string.
        if (/^(usageLimitExceeded|rateLimitExceeded|resource_exhausted|quota_exceeded)$/i.test(field))
          visit(field, "type", depth + 1);
        visit(value[field], field, depth + 1);
      }
    } else {
      const status = depth === 0 || /^(?:(?:http|grpc)_?)?(?:code|status|status_?code)$/i.test(key);
      const found = status && (value === 8 || value === "8") ? "quota_exhausted" :
        status && value === 429 ? "rate_limited" : typeof value === "string" ? classifyText(value) : null;
      if (found && (reason === null || found === "quota_exhausted")) reason = found;
      if (retry === null && typeof value === "string") reset ??= parseResetDurationMs(value);
    }
  }
  visit(input, "", 0);
  return reason === null ? null : new RuntimeError(reason, reason === "upstream_unavailable" ? "unavailable" : reason,
    retry ?? parseRetryAfterMs(envelope) ?? reset);
}

export function isAccountIneligibleSignal(text: string): boolean {
  return /eligibility[ _-]+check[ _-]+failed|(?:not eligible for|ineligible for) antigravity|verify your account|account[ _-]+ineligible/i.test(text.slice(0, MAX_CLI_DIAGNOSTIC));
}

const login = /\b(?:(?:sign|log)[ _-]*in[ _-]+(?:required|first)|please[ _-]+(?:sign|log)[ _-]*in|not[ _-]*(?:logged|signed)[ _-]*in|unauthenticated|unauthorized|oauth session expired|token[^\r\n]*revoked|auth(?:entication)?[ _-]+required)\b/i;
export function classifyCliError(input: unknown, envelope?: unknown): RuntimeError | null {
  let left = 256;
  function visit(value: unknown, depth: number): RuntimeError | null {
    if (--left <= 0 || depth > 10) return null;
    if (typeof value === "string") {
      const text = value.slice(0, MAX_CLI_DIAGNOSTIC);
      if (isAccountIneligibleSignal(text) || /\baccount_ineligible\b/i.test(text)) return new RuntimeError("account_ineligible", "unavailable");
      if (login.test(text)) return new RuntimeError("login_required", "login_required");
    } else if (isObj(value) || Array.isArray(value)) {
      for (const field in value) {
        if (left <= 0) break;
        if (!Object.hasOwn(value, field)) continue;
        const nested: unknown = (value as Record<string, unknown>)[field];
        if (/^(?:status|code)$/i.test(field) && (nested === 401 || nested === "401")) return new RuntimeError("login_required", "login_required");
        const found = visit(nested, depth + 1);
        if (found) return found;
      }
    }
    return null;
  }
  return visit(input, 0) ?? classifyQuotaSignal(input, envelope) ??
    (isUpstreamTransientSignal(input) || typeof input === "string" &&
      /transport error|deadline exceeded|stream ended prematurely|connection reset|econnreset|socket hang up|\bhttp\s+(?:500|502|503|504|529)\b/i.test(input)
      ? new RuntimeError("upstream_unavailable", "unavailable") : null);
}

// Only a leading diagnostic may suppress message text; mentions later in normal prose are not errors.
const cliPrefixes = ["⚠", "error:", "error ", "http 429", "resource_exhausted", "quota_exceeded", "individual quota reached",
  "quota reached", "quota exhausted", "quota exceeded", "quota has been exhausted", "you have exhausted", "usage limit reached",
  "rate limit exceeded", "rate_limit_exceeded", "too many requests", "eligibility check failed", "not eligible for antigravity",
  "account_ineligible", "verify your account", "not logged in", "not signed in", "login required", "authentication required",
  "please sign in", "please log in", "unauthenticated", "oauth session expired", '{"error"', '{"jsonrpc"'];
export function couldBeCliError(text: string) {
  const prefix = text.trimStart().toLowerCase();
  return cliPrefixes.some(marker => marker.startsWith(prefix) || prefix.startsWith(marker));
}
export function classifyInlineCliError(text: string): RuntimeError | null {
  const banner = text.trimStart().slice(0, MAX_CLI_DIAGNOSTIC);
  if (!couldBeCliError(banner)) return null;
  if (banner.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(banner);
      return isObj(parsed) && parsed.error ? classifyCliError(parsed.error, parsed) : null;
    } catch { return null; }
  }
  const error = classifyCliError(banner);
  // A bare number, or merely discussing quotas in an example, is not an upstream denial.
  if (error?.reason === "quota_exhausted" && !/exceed|exhaust|reach|limit|insufficient|out of|too low|depleted|billing/i.test(banner)) return null;
  if (error?.reason === "rate_limited" && !/rate[ _-]*limit|too many requests|overload|throttl|capacity|(?:http|status|code|error:?)\s*[:=]?\s*429|^⚠\uFE0F?\s*429/i.test(banner)) return null;
  return error;
}

const transientStatuses = new Set([500, 502, 503, 504, 529]);
const transientText = /upstream[_ ]error|upstream[_ ]unavailable|upstream service temporarily unavailable|upstream access forbidden|temporarily unavailable|bad gateway|service unavailable|gateway timeout|internal server error|\bserver[_ ]error\b/i;

export function isUpstreamTransientSignal(input: unknown): boolean {
  let remaining = 128;
  function visit(value: unknown, key: string, depth: number): boolean {
    if (--remaining < 0 || depth > 8) return false;
    if (Array.isArray(value)) return value.some(item => visit(item, "", depth + 1));
    if (isObj(value)) {
      for (const field in value) {
        if (remaining <= 0) break;
        if (!Object.hasOwn(value, field) || /^(?:retry.*|request_?id|trace_?id)$/i.test(field)) continue;
        if (visit(value[field], field, depth + 1)) return true;
      }
      return false;
    }
    if (typeof value === "number" && (depth === 0 || /^(?:(?:http|grpc)_?)?(?:code|status|status_?code)$/i.test(key)))
      return transientStatuses.has(value);
    return typeof value === "string" && transientText.test(value.slice(0, 8192));
  }
  return visit(input, "", 0);
}

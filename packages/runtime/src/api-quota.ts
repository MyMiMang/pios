import type { IncomingHttpHeaders } from "node:http";
import type { ApiChannelKind, UnifiedAccountQuota, UnifiedQuotaGroup } from "../../contracts/src/index.ts";
import { endpoint } from "./catalog.ts";
import { modelsListUrl } from "./discovery.ts";
import { isObj, RuntimeError } from "./guard.ts";
import { quota } from "./quota-cache.ts";
import { getResource } from "./transport.ts";

const header = (value: unknown) => typeof value === "string" && value.length <= 128 ? value.trim() : "";
const number = (value: unknown) => {
  const text = typeof value === "number" ? String(value) : header(value);
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};
function resetAt(value: unknown, now: number) {
  const text = header(value);
  if (!text) return null;
  const n = number(text);
  let at: number;
  if (n !== null) at = n >= 1e12 ? n : n >= 1e9 ? n * 1000 : now + n * 1000;
  else if (/^(?:\d+(?:\.\d+)?(?:ms|[dhms]))+$/.test(text)) {
    const scales = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000, ms: 1 };
    at = now + [...text.matchAll(/(\d+(?:\.\d+)?)(ms|[dhms])/g)].reduce((ms, m) => ms + Number(m[1]) * scales[m[2] as keyof typeof scales], 0);
  } else at = Date.parse(text);
  return Number.isFinite(at) && at >= now && at <= now + 366 * 86_400_000 ? at : null;
}

export function readApiQuota(headers: IncomingHttpHeaders, status: number, now = Date.now(), quotaError = false) {
  const buckets: UnifiedQuotaGroup["buckets"][number][] = [];
  const labels = { requests: "请求", tokens: "令牌", "input-tokens": "输入令牌", "output-tokens": "输出令牌" } as const;
  let exhausted = quotaError || status === 429, reset: number | null = null, anyReset: number | null = null;
  for (const unit of Object.keys(labels) as (keyof typeof labels)[]) {
    const field = (kind: "remaining" | "limit" | "reset") => headers[`anthropic-ratelimit-${unit}-${kind}`] ?? headers[`x-ratelimit-${kind}-${unit}`] ??
      (unit === "requests" ? headers[`x-ratelimit-${kind}`] : undefined);
    const remaining = number(field("remaining")), limit = number(field("limit")), at = resetAt(field("reset"), now);
    if (at !== null) anyReset = Math.max(anyReset ?? at, at);
    if (remaining !== null && remaining <= 0) { exhausted = true; if (at !== null) reset = Math.max(reset ?? at, at); }
    if (remaining === null && limit === null && at === null) continue;
    buckets.push({ id: labels[unit], label: labels[unit], window: "other",
      remainingPercent: remaining !== null && limit !== null && limit > 0 ? Math.min(100, 100 * Math.max(0, remaining) / limit) : null,
      ...(remaining !== null ? { remaining: Math.max(0, remaining) } : {}), ...(limit !== null ? { limit: Math.max(0, limit) } : {}),
      resetAt: at === null ? null : new Date(at).toISOString() });
  }
  const retry = number(headers["retry-after"]);
  const until = resetAt(headers["retry-after"], now) ?? reset ?? (exhausted ? anyReset : null);
  const retryAfterMs = exhausted ? (retry !== null && retry >= 0 && retry <= 366 * 86400 ? Math.round(retry * 1000) : until === null ? null : until - now) : null;
  const hasRemaining = buckets.some(bucket => bucket.remaining !== undefined);
  const state = exhausted ? "exhausted" : hasRemaining ? "available" : "unsupported";
  const reason = exhausted ? "供应商报告额度耗尽或达到速率限制" : hasRemaining ? null : "供应商仅报告速率上限或重置时间，未报告剩余额度";
  const observation: UnifiedAccountQuota | null = status === 401 ? quota("logged_out", "供应商拒绝了账号认证", "response_header", now) :
    exhausted || (status >= 200 && status < 300 && buckets.length) ? {
      ...quota(state, reason, "response_header", now), groups: buckets.length ? [{ name: "供应商限流窗口", buckets }] : [],
    } : null;
  return { observation, retryAfterMs };
}

function refreshPrevious(previous?: UnifiedAccountQuota) {
  const now = Date.now();
  return previous?.state === "available" && previous.balance === null && previous.groups.length &&
    previous.groups.every(g => g.buckets.every(b => b.resetAt && Date.parse(b.resetAt) > now)) ? previous : null;
}

export async function probeApiQuota(kind: ApiChannelKind, resource: string, key: string | null, proxy: string | null,
  signal: AbortSignal, previous?: UnifiedAccountQuota) {
  const url = endpoint(resource);
  const official = url.origin === "https://api.deepseek.com";
  const fixture = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && /^\/deepseek\//.test(url.pathname);
  const balanceRoute = official || fixture;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (key) {
    if (kind === "gemini") headers["x-goog-api-key"] = key;
    else if (kind === "anthropic") { headers["x-api-key"] = key; headers["anthropic-version"] = "2023-06-01"; }
    else headers.Authorization = "Bearer " + key;
  }
  let response: { status: number; headers: IncomingHttpHeaders } | undefined;
  let observed: ReturnType<typeof readApiQuota> = { observation: null, retryAfterMs: null };
  try {
    const result = await getResource(balanceRoute ? url.origin + "/user/balance" : modelsListUrl(kind, resource), proxy, headers,
      signal, 5_000, async body => {
        let bodyText = "", size = 0;
        for await (const chunk of body) {
          if (!Buffer.isBuffer(chunk) || (size += chunk.length) > (balanceRoute ? 64 * 1024 : 4 * 1024 * 1024)) throw new Error("Invalid quota reply");
          if (balanceRoute) bodyText += chunk.toString("utf8");
        }
        if (!balanceRoute) return observed.observation ?? refreshPrevious(previous) ??
          quota("unsupported", "该供应商未提供官方余额接口，将通过请求响应头持续监测限流");
        const reply: unknown = JSON.parse(bodyText);
        if (!isObj(reply) || typeof reply.is_available !== "boolean" || !Array.isArray(reply.balance_infos)) throw new Error("Invalid quota reply");
        const row = reply.balance_infos.find((item: unknown) => isObj(item) && typeof item.currency === "string" && /^[A-Z]{3}$/.test(item.currency) && number(item.total_balance) !== null);
        if (!isObj(row) || typeof row.currency !== "string") throw new Error("Invalid quota reply");
        return { ...quota(reply.is_available ? "available" : "exhausted", reply.is_available ? null : "DeepSeek 余额不足"),
          balance: { currency: row.currency, amount: number(row.total_balance), granted: number(row.granted_balance), toppedUp: number(row.topped_up_balance) } };
      }, false, (status, headers) => { response = { status, headers }; observed = readApiQuota(headers, status); }, true);
    return { observation: result, retryAfterMs: observed.retryAfterMs };
  } catch (error) {
    signal.throwIfAborted();
    if (response && error instanceof RuntimeError && (error.code === "quota_exhausted" || error.code === "rate_limited")) {
      const report = readApiQuota(response.headers, error.code === "rate_limited" ? 429 : response.status, Date.now(), error.code === "quota_exhausted");
      if (report.observation) return { observation: report.observation, retryAfterMs: report.retryAfterMs ?? error.retryAfterMs };
    }
    if (observed.observation?.state === "exhausted" || observed.observation?.state === "logged_out") return { ...observed, observation: observed.observation };
    if (!balanceRoute && error instanceof RuntimeError && error.reason === "models_route_missing") return {
      observation: quota("unsupported", "该供应商不提供模型列表查询，将通过请求响应头持续监测限流"), retryAfterMs: null };
    return { observation: error instanceof RuntimeError && error.code === "unauthorized" ? quota("logged_out", "供应商拒绝了账号认证") :
      quota("probe_failed", error instanceof RuntimeError && error.code === "request_timeout" ? "API 额度探测超时" : "无法读取供应商额度或连接状态"), retryAfterMs: null };
  }
}

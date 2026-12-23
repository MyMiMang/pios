import {
  isCliKind, type CliAccountQuota, type CliStatus, type QuotaSource, type QuotaState,
  type RuntimeView, type UnifiedAccountQuota, type UnifiedQuotaGroup,
} from "@pios/contracts";

export interface QuotaStateMeta {
  readonly label: string;
  readonly tone: "ok" | "warn" | "danger" | "muted";
  readonly fallbackReason: string;
}

export const QUOTA_STATE_META: Readonly<Record<QuotaState, QuotaStateMeta>> = {
  available: { label: "可用", tone: "ok", fallbackReason: "" },
  exhausted: { label: "已耗尽", tone: "danger", fallbackReason: "当前账号额度已耗尽，等待服务商自动重置" },
  probe_failed: { label: "探测失败", tone: "danger", fallbackReason: "额度实测失败，请检查代理或登录状态" },
  unsupported: { label: "暂不支持", tone: "muted", fallbackReason: "该供应商暂不提供官方剩余额度查询接口" },
  logged_out: { label: "未登录", tone: "warn", fallbackReason: "当前账号尚未登录，登录后可执行额度探测" },
  unchecked: { label: "未检测", tone: "muted", fallbackReason: "尚未执行用量实测，点击右侧刷新获取状态" },
};

export const QUOTA_SOURCE_LABELS: Readonly<Record<QuotaSource, string>> = {
  active_probe: "实测",
  response_header: "响应头",
  cache: "缓存",
};

export function convertLegacyCliQuota(quota: CliAccountQuota): UnifiedAccountQuota {
  const groups: UnifiedQuotaGroup[] = quota.groups.map(g => ({
    name: g.name,
    buckets: g.buckets.map(b => ({ ...b })),
  }));
  const percents = groups
    .flatMap(g => g.buckets.map(b => b.remainingPercent))
    .filter((p): p is number => p !== null);
  const exhausted = percents.length > 0 && percents.every(p => p <= 0);
  return {
    state: exhausted ? "exhausted" : "available",
    reason: exhausted ? "可用窗口额度已耗尽" : null,
    source: "active_probe",
    tier: quota.tier,
    fetchedAt: quota.fetchedAt,
    groups,
    balance: null,
  };
}

export function pickPrimaryQuotaPercent(groups: readonly UnifiedQuotaGroup[]): number | null {
  const buckets = groups
    .flatMap(g => g.buckets)
    .filter((b): b is typeof b & { readonly remainingPercent: number } =>
      b.remainingPercent !== null && Number.isFinite(b.remainingPercent),
    );
  if (buckets.length === 0) return null;
  const picked = buckets.find(b => b.window === "5h")
    ?? buckets.find(b => b.window === "daily")
    ?? buckets[0]!;
  return Math.max(0, Math.min(100, Math.round(picked.remainingPercent)));
}

export function resolveAccountUnifiedQuota(
  account: RuntimeView["accounts"][number],
  channelKind: string | undefined,
  cliStatus: CliStatus | null,
): UnifiedAccountQuota {
  const cliAcc = isCliKind(channelKind)
    ? cliStatus?.[channelKind]?.accounts[`${account.channel}:${account.id}`]
    : undefined;

  if (account.quota) {
    const cliFresh = cliAcc?.unifiedQuota;
    if (cliFresh && (cliFresh.fetchedAt ?? 0) > (account.quota.fetchedAt ?? 0)) {
      return cliFresh;
    }
    return account.quota;
  }

  if (isCliKind(channelKind)) {
    if (cliAcc?.unifiedQuota) return cliAcc.unifiedQuota;
    if (cliAcc?.quota) return convertLegacyCliQuota(cliAcc.quota);
    if (cliAcc?.quotaState) {
      return {
        state: cliAcc.quotaState,
        reason: cliAcc.quotaReason ?? null,
        source: cliAcc.quotaSource ?? "cache",
        tier: null,
        fetchedAt: cliAcc.lastCheckedAt,
        groups: [],
        balance: null,
      };
    }
    if (!cliAcc?.loggedIn) {
      return {
        state: "logged_out",
        reason: QUOTA_STATE_META.logged_out.fallbackReason,
        source: "cache",
        tier: null,
        fetchedAt: cliAcc?.lastCheckedAt ?? null,
        groups: [],
        balance: null,
      };
    }
    if (channelKind === "opencode") {
      return {
        state: "unsupported",
        reason: "OpenCode CLI 暂不提供官方额度查询接口",
        source: "active_probe",
        tier: null,
        fetchedAt: cliAcc.lastCheckedAt,
        groups: [],
        balance: null,
      };
    }
  }

  if (
    account.cooldownUntil !== null
    && account.cooldownUntil > Date.now()
    && account.cooldownReason === "quota_exhausted"
  ) {
    return {
      state: "exhausted",
      reason: QUOTA_STATE_META.exhausted.fallbackReason,
      source: "cache",
      tier: null,
      fetchedAt: null,
      groups: [],
      balance: null,
    };
  }

  return {
    state: "unchecked",
    reason: QUOTA_STATE_META.unchecked.fallbackReason,
    source: "cache",
    tier: null,
    fetchedAt: null,
    groups: [],
    balance: null,
  };
}

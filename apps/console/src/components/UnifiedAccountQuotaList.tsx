import {
  isCliKind, type AccountCooldownReason, type CliAccountQuota, type CliStatus, type QuotaSource,
  type QuotaState, type RuntimeView, type UnifiedAccountQuota, type UnifiedQuotaGroup,
} from "@pios/contracts";
import { channelName } from "../api/catalog.ts";
import {
  formatBalanceText, formatQuotaResetTime, formatQuotaTime, quotaTone,
} from "./CliAccountQuotaBar.tsx";

const STATE_META: Readonly<Record<QuotaState, { readonly label: string; readonly tone: "ok" | "warn" | "danger" | "muted"; readonly fallbackReason: string }>> = {
  available: { label: "可用", tone: "ok", fallbackReason: "" },
  exhausted: { label: "已耗尽", tone: "danger", fallbackReason: "当前账号额度已耗尽，等待服务商自动重置" },
  probe_failed: { label: "探测失败", tone: "danger", fallbackReason: "额度实测失败，请检查代理或登录状态" },
  unsupported: { label: "暂不支持", tone: "muted", fallbackReason: "该供应商暂不提供官方剩余额度查询接口" },
  logged_out: { label: "未登录", tone: "warn", fallbackReason: "当前账号尚未登录，登录后可执行额度探测" },
  unchecked: { label: "未检测", tone: "muted", fallbackReason: "尚未执行用量实测，点击右侧刷新获取状态" },
};

const SOURCE_LABELS: Readonly<Record<QuotaSource, string>> = {
  active_probe: "实测",
  response_header: "响应头",
  cache: "缓存",
};

const COOLDOWN_LABELS: Readonly<Record<AccountCooldownReason, string>> = {
  quota_exhausted: "额度耗尽冷却",
  rate_limited: "限流冷却",
  upstream_unavailable: "上游异常冷却",
};

const GROUP_LABELS: Readonly<Record<string, string>> = {
  "Gemini Models": "Gemini",
  "Claude and GPT models": "Claude / GPT",
};

function convertLegacyCliQuota(quota: CliAccountQuota): UnifiedAccountQuota {
  const groups: UnifiedQuotaGroup[] = quota.groups.map(g => ({
    name: g.name,
    buckets: g.buckets.map(b => ({ ...b })),
  }));
  const percents = groups.flatMap(g => g.buckets.map(b => b.remainingPercent)).filter((p): p is number => p !== null);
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

export function resolveAccountUnifiedQuota(
  account: RuntimeView["accounts"][number],
  channelKind: string | undefined,
  cliStatus: CliStatus | null,
): UnifiedAccountQuota {
  if (account.quota) return account.quota;
  if (isCliKind(channelKind)) {
    const cliAcc = cliStatus?.[channelKind]?.accounts[`${account.channel}:${account.id}`];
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
        reason: STATE_META.logged_out.fallbackReason,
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
  if (account.cooldownUntil !== null && account.cooldownUntil > Date.now() && account.cooldownReason === "quota_exhausted") {
    return {
      state: "exhausted",
      reason: STATE_META.exhausted.fallbackReason,
      source: "cache",
      tier: null,
      fetchedAt: null,
      groups: [],
      balance: null,
    };
  }
  return {
    state: "unchecked",
    reason: STATE_META.unchecked.fallbackReason,
    source: "cache",
    tier: null,
    fetchedAt: null,
    groups: [],
    balance: null,
  };
}

function formatCooldownLine(until: number, reason: AccountCooldownReason | null, now: number): string {
  const label = reason ? COOLDOWN_LABELS[reason] : "临时冷却";
  const remainMin = Math.max(1, Math.ceil((until - now) / 60_000));
  const d = new Date(until);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${label} · 预计 ${hh}:${mm}（约 ${remainMin} 分钟后）恢复尝试`;
}

function RefreshGlyph({ spinning }: { readonly spinning: boolean }) {
  return (
    <svg
      className={`uql-spin-icon${spinning ? " is-spinning" : ""}`}
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6" />
      <path d="M13.5 3.2v2.7h-2.7" />
    </svg>
  );
}

export interface UnifiedAccountQuotaListProps {
  readonly runtimeView: RuntimeView;
  readonly cliStatus: CliStatus | null;
  readonly channelId?: string | undefined;
  readonly compact?: boolean | undefined;
  readonly refreshing?: boolean | undefined;
  readonly busyKey?: string | null | undefined;
  readonly onRefresh?: ((channel?: string, accountId?: string) => Promise<boolean> | void) | undefined;
}

export function UnifiedAccountQuotaList({
  runtimeView,
  cliStatus,
  channelId,
  compact = false,
  refreshing = false,
  busyKey = null,
  onRefresh,
}: UnifiedAccountQuotaListProps) {
  const now = Date.now();
  const channels = channelId
    ? runtimeView.channels.filter(c => c.id === channelId)
    : runtimeView.channels;

  const grouped = channels
    .map(ch => {
      const accounts = runtimeView.accounts
        .filter(a => a.channel === ch.id)
        .map((acc, idx) => ({ acc, order: acc.priority ?? idx + 1 }))
        .sort((a, b) => a.order - b.order);
      return { channel: ch, accounts };
    })
    .filter(item => item.accounts.length > 0);

  if (grouped.length === 0) return null;

  const totalAccounts = grouped.reduce((sum, g) => sum + g.accounts.length, 0);
  const spinningAll = refreshing && (!busyKey || busyKey === "quota:all:all");

  const isSpinningScope = (chId: string, accId?: string): boolean => {
    if (!refreshing) return false;
    if (spinningAll) return true;
    if (busyKey === `quota:${chId}:all`) return true;
    if (accId && busyKey === `quota:${chId}:${accId}`) return true;
    return false;
  };

  return (
    <section
      className={compact ? "uql-inline" : "uql-surface"}
      data-unified-quota-list={channelId ?? "all"}
      aria-label="多账号健康与额度状态"
    >
      {!compact && (
        <div className="uql-header">
          <div className="uql-header-title">
            <h2>账号健康与实时额度</h2>
            <span className="uql-header-count tabular">
              {grouped.length} 渠道 · {totalAccounts} 账号
            </span>
          </div>
          {onRefresh && (
            <button
              type="button"
              className="uql-refresh-btn"
              data-quota-refresh-btn="all"
              disabled={refreshing}
              onClick={() => void onRefresh()}
            >
              <RefreshGlyph spinning={spinningAll} />
              <span>{refreshing ? "实测中…" : "全部实测刷新"}</span>
            </button>
          )}
        </div>
      )}

      <div className="uql-channel-list">
        {grouped.map(({ channel, accounts }) => {
          const isCli = isCliKind(channel.kind);
          const failoverOn = runtimeView.failover[channel.id] !== false;
          const chSpinning = isSpinningScope(channel.id);

          return (
            <div key={channel.id} className="uql-channel-block" data-quota-channel={channel.id}>
              {!compact && (
                <div className="uql-channel-head">
                  <div className="uql-channel-title">
                    <span className="uql-channel-name">{channelName(runtimeView, channel.id)}</span>
                    <span className="uql-channel-kind">{isCli ? "官方订阅" : "API"}</span>
                    {accounts.length >= 2 && (
                      <span className="uql-channel-failover">
                        {failoverOn ? "同渠道顺位切号" : "仅用主用"}
                      </span>
                    )}
                  </div>
                  {onRefresh && (
                    <button
                      type="button"
                      className="uql-icon-btn"
                      data-quota-refresh-btn={channel.id}
                      disabled={refreshing}
                      aria-label={`实测刷新 ${channelName(runtimeView, channel.id)}`}
                      title="实测刷新当前渠道全部账号"
                      onClick={() => void onRefresh(channel.id)}
                    >
                      <RefreshGlyph spinning={chSpinning} />
                    </button>
                  )}
                </div>
              )}

              <div className="uql-rows">
                {accounts.map(({ acc, order }) => {
                  const cliAcc = isCliKind(channel.kind)
                    ? cliStatus?.[channel.kind]?.accounts[`${acc.channel}:${acc.id}`]
                    : undefined;
                  const quota = resolveAccountUnifiedQuota(acc, channel.kind, cliStatus);
                  const stateMeta = STATE_META[quota.state];
                  const identity = acc.identity?.trim() || cliAcc?.identity?.trim() || null;
                  const displayName = identity ?? acc.id;
                  const showAlias = Boolean(identity && acc.id !== identity && acc.id !== "main");
                  const reasonText = quota.reason?.trim() || (quota.state !== "available" ? stateMeta.fallbackReason : "");
                  const isCooling = acc.cooldownUntil !== null && acc.cooldownUntil > now;
                  const accSpinning = isSpinningScope(acc.channel, acc.id);
                  const sourceText = SOURCE_LABELS[quota.source];
                  const timeText = formatQuotaTime(quota.fetchedAt);
                  const balanceText = quota.balance ? formatBalanceText(quota.balance) : null;
                  const flatBuckets = quota.groups.flatMap(g =>
                    g.buckets.map(b => ({
                      key: `${g.name}:${b.id}`,
                      groupName: GROUP_LABELS[g.name] ?? g.name,
                      showGroup: quota.groups.length > 1,
                      bucket: b,
                    })),
                  );

                  return (
                    <div
                      key={`${acc.channel}:${acc.id}`}
                      className="uql-row"
                      data-quota-account={`${acc.channel}:${acc.id}`}
                      data-quota-state={quota.state}
                    >
                      <div className="uql-row-main">
                        <span className="uql-order tabular" title={`同渠道顺位 #${order}`}>
                          #{order}
                        </span>
                        <span className="uql-identity">{displayName}</span>
                        {showAlias && <span className="uql-alias">{acc.id}</span>}
                        {acc.active && <span className="uql-primary-mark">主用</span>}
                        <span className={`uql-state-pill is-${stateMeta.tone}`}>{stateMeta.label}</span>
                        {quota.tier && <span className="uql-tier">{quota.tier}</span>}

                        <span className="uql-meta tabular">
                          {sourceText} · {timeText}
                        </span>
                        {onRefresh && (
                          <button
                            type="button"
                            className="uql-icon-btn"
                            data-quota-refresh-btn={`${acc.channel}:${acc.id}`}
                            disabled={refreshing}
                            aria-label={`刷新 ${displayName} 实时额度`}
                            title="实测刷新该账号额度"
                            onClick={() => void onRefresh(acc.channel, acc.id)}
                          >
                            <RefreshGlyph spinning={accSpinning} />
                          </button>
                        )}
                      </div>

                      {balanceText && (
                        <div className="uql-balance-line tabular" data-quota-balance={`${acc.channel}:${acc.id}`}>
                          <span className="uql-balance-label">{quota.balance?.label?.trim() || "账户余额"}</span>
                          <strong className="uql-balance-amount">{balanceText}</strong>
                          {quota.balance?.toppedUp != null && quota.balance?.granted != null && (
                            <span className="uql-balance-sub">
                              充值 {quota.balance.toppedUp.toFixed(2)} · 赠金 {quota.balance.granted.toFixed(2)}
                            </span>
                          )}
                        </div>
                      )}

                      {flatBuckets.length > 0 && (
                        <div className="uql-buckets">
                          {flatBuckets.map(({ key, groupName, showGroup, bucket }) => {
                            const hasPct = bucket.remainingPercent !== null && Number.isFinite(bucket.remainingPercent);
                            const pct = hasPct ? Math.max(0, Math.min(100, Math.round(bucket.remainingPercent!))) : null;
                            const tone = pct !== null ? quotaTone(pct) : "muted";
                            const resetText = formatQuotaResetTime(bucket.resetAt);
                            const labelPrefix = showGroup ? `${groupName} · ` : "";
                            const countText = bucket.remaining !== undefined && bucket.limit !== undefined
                              ? `${bucket.remaining.toLocaleString()}/${bucket.limit.toLocaleString()}`
                              : null;

                            return (
                              <div key={key} className="uql-bucket-line">
                                <span className="uql-bucket-label">
                                  {labelPrefix}{bucket.label}
                                </span>
                                <div
                                  className="uql-bucket-track"
                                  role="progressbar"
                                  aria-label={`${displayName} ${labelPrefix}${bucket.label} 剩余额度`}
                                  aria-valuenow={pct ?? undefined}
                                  aria-valuemin={0}
                                  aria-valuemax={100}
                                >
                                  {pct !== null && (
                                    <div
                                      className={`uql-bucket-fill is-${tone}`}
                                      style={{ transform: `scaleX(${pct / 100})` }}
                                    />
                                  )}
                                </div>
                                <span className={`uql-bucket-pct tabular is-${tone}`}>
                                  {pct !== null ? `${pct}%` : "—"}
                                </span>
                                {countText && <span className="uql-bucket-count tabular">{countText}</span>}
                                {resetText && <span className="uql-bucket-reset tabular">{resetText}</span>}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {reasonText && (
                        <div className={`uql-reason is-${stateMeta.tone}`} data-quota-reason={`${acc.channel}:${acc.id}`}>
                          {reasonText}
                        </div>
                      )}

                      {isCooling && acc.cooldownUntil !== null && (
                        <div className="uql-cooldown tabular" data-quota-cooldown={`${acc.channel}:${acc.id}`}>
                          {formatCooldownLine(acc.cooldownUntil, acc.cooldownReason, now)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

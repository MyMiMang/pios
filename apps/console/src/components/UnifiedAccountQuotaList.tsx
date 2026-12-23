import { isCliKind, type CliStatus, type RuntimeView } from "@pios/contracts";
import { channelName } from "../api/catalog.ts";
import {
  QUOTA_SOURCE_LABELS as SOURCE_LABELS,
  QUOTA_STATE_META as STATE_META,
  resolveAccountUnifiedQuota,
} from "../api/quota-format.ts";
import {
  formatBalanceText, formatCooldownLine, formatQuotaResetTime, formatQuotaTime,
  formatShortCooldown, quotaTone,
} from "./CliAccountQuotaBar.tsx";

export { resolveAccountUnifiedQuota };

const GROUP_LABELS: Readonly<Record<string, string>> = {
  "Gemini Models": "Gemini",
  "Claude and GPT models": "Claude / GPT",
};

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
  readonly scope?: "all" | "api-only" | undefined;
  readonly compact?: boolean | undefined;
  readonly refreshing?: boolean | undefined;
  readonly busyKey?: string | null | undefined;
  readonly onRefresh?: ((channel?: string, accountId?: string) => Promise<boolean> | void) | undefined;
}

export function UnifiedAccountQuotaList({
  runtimeView,
  cliStatus,
  channelId,
  scope = "all",
  compact = false,
  refreshing = false,
  busyKey = null,
  onRefresh,
}: UnifiedAccountQuotaListProps) {
  const now = Date.now();
  const isApiOnly = scope === "api-only";
  const baseChannels = channelId
    ? runtimeView.channels.filter(c => c.id === channelId)
    : runtimeView.channels;
  const channels = isApiOnly
    ? baseChannels.filter(c => !isCliKind(c.kind))
    : baseChannels;

  const grouped = channels
    .map(ch => {
      const accounts = runtimeView.accounts
        .filter(a => a.channel === ch.id)
        .map((acc, idx) => ({ acc, order: acc.priority ?? idx + 1 }))
        .sort((a, b) => a.order - b.order);
      return { channel: ch, accounts };
    })
    .filter(item => item.accounts.length > 0);

  if (grouped.length === 0 && (!isApiOnly || compact)) return null;

  const cliChannelIds = isApiOnly
    ? new Set(runtimeView.channels.filter(c => isCliKind(c.kind)).map(c => c.id))
    : null;
  const cliAccountCount = cliChannelIds
    ? runtimeView.accounts.filter(a => cliChannelIds.has(a.channel)).length
    : 0;
  const totalAccounts = grouped.reduce((sum, g) => sum + g.accounts.length, 0);
  const spinningAll = refreshing && (!busyKey || busyKey === "quota:all:all");

  const isSpinningScope = (chId: string, accId?: string): boolean => {
    if (!refreshing) return false;
    if (spinningAll) return true;
    if (busyKey === `quota:${chId}:all`) return true;
    if (accId && busyKey === `quota:${chId}:${accId}`) return true;
    return false;
  };

  const apiHeaderSummary = grouped.length > 0
    ? `${grouped.length} 个 API 渠道 · ${totalAccounts} 账号${cliAccountCount > 0 ? ` · 官方订阅 ${cliAccountCount} 账号见下方` : ""}`
    : cliAccountCount > 0
      ? `已配置 ${cliAccountCount} 个官方订阅账号 · 在下方卡片管理与切主号`
      : "暂无 API 渠道账号 · 可在下方管理官方订阅账号";

  return (
    <section
      className={compact ? "uql-inline" : `uql-surface${isApiOnly ? " is-api-summary" : ""}`}
      data-unified-quota-list={channelId ?? "all"}
      data-quota-scope={scope}
      aria-label={isApiOnly ? "API 渠道余额与刷新" : "多账号健康与额度状态"}
    >
      {!compact && (
        <div className="uql-header">
          <div className="uql-header-title">
            <h2>{isApiOnly ? "API 余额摘要" : "账号健康与实时额度"}</h2>
            <span className="uql-header-count tabular">
              {isApiOnly ? apiHeaderSummary : `${grouped.length} 渠道 · ${totalAccounts} 账号`}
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

      {isApiOnly && !compact ? (
        grouped.length > 0 && (
          <div className="uql-summary-list">
            {grouped.map(({ channel, accounts }) => {
              const chSpinning = isSpinningScope(channel.id);
              return (
                <div key={channel.id} className="uql-summary-row" data-quota-channel={channel.id}>
                  <div className="uql-summary-ch">
                    <span className="uql-channel-name">{channelName(runtimeView, channel.id)}</span>
                  </div>
                  <div className="uql-summary-accounts">
                    {accounts.map(({ acc, order }) => {
                      const quota = resolveAccountUnifiedQuota(acc, channel.kind, cliStatus);
                      const stateMeta = STATE_META[quota.state];
                      const displayName = acc.identity?.trim() || acc.id;
                      const balanceText = quota.balance ? formatBalanceText(quota.balance) : null;
                      const balanceSub = quota.balance?.toppedUp != null && quota.balance?.granted != null
                        ? `充值 ${quota.balance.toppedUp.toFixed(2)} · 赠金 ${quota.balance.granted.toFixed(2)}`
                        : undefined;
                      const reasonText = quota.reason?.trim()
                        || (quota.state !== "available" ? stateMeta.fallbackReason : "");
                      const isCooling = acc.cooldownUntil !== null && acc.cooldownUntil > now;
                      const compactMetrics = quota.groups
                        .flatMap(g => g.buckets)
                        .filter(b => b.remainingPercent !== null && Number.isFinite(b.remainingPercent))
                        .slice(0, 2)
                        .map(b => `${b.label} ${Math.max(0, Math.min(100, Math.round(b.remainingPercent!)))}%`)
                        .join(" · ");
                      const showReason = Boolean(
                        reasonText && (
                          quota.state === "exhausted"
                          || quota.state === "probe_failed"
                          || (!isCooling && !balanceText && !compactMetrics)
                        ),
                      );

                      return (
                        <span
                          key={`${acc.channel}:${acc.id}`}
                          className="uql-summary-acc"
                          data-quota-account={`${acc.channel}:${acc.id}`}
                          data-quota-state={quota.state}
                          title={reasonText || balanceSub}
                        >
                          {accounts.length > 1 && <span className="uql-order tabular">#{order}</span>}
                          <span className="uql-summary-acc-name">{displayName}</span>
                          <span className={`uql-state-pill is-${stateMeta.tone}`}>{stateMeta.label}</span>
                          {balanceText && (
                            <strong
                              className="uql-balance-amount tabular"
                              data-quota-balance={`${acc.channel}:${acc.id}`}
                              title={balanceSub}
                            >
                              {balanceText}
                            </strong>
                          )}
                          {!balanceText && compactMetrics && (
                            <span className="uql-summary-metric tabular">{compactMetrics}</span>
                          )}
                          {isCooling && acc.cooldownUntil !== null && (
                            <span className="uql-summary-cool tabular" data-quota-cooldown={`${acc.channel}:${acc.id}`}>
                              {formatShortCooldown(acc.cooldownUntil, acc.cooldownReason, now)}
                            </span>
                          )}
                          {showReason && (
                            <span
                              className={`uql-summary-note is-${stateMeta.tone}`}
                              data-quota-reason={`${acc.channel}:${acc.id}`}
                            >
                              {reasonText}
                            </span>
                          )}
                        </span>
                      );
                    })}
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
              );
            })}
          </div>
        )
      ) : (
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
      )}
    </section>
  );
}

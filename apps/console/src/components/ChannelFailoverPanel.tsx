import { useEffect, useRef, useState } from "react";
import type { AccountCooldownReason, RuntimeView } from "@pios/contracts";
import { accountDisplayName, channelName } from "../api/catalog.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";

interface ChannelFailoverPanelProps {
  readonly channelId: string;
  readonly runtimeView: RuntimeView;
  readonly actions: ModelWorkbenchActions;
  readonly disabled?: boolean;
}

function formatRemainingTime(totalSec: number): string {
  const sec = Math.max(0, totalSec);
  if (sec >= 3600) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return `${h} 小时 ${m} 分`;
  }
  if (sec >= 60) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m} 分 ${s} 秒`;
  }
  return `${sec} 秒`;
}

export interface CooldownDisplay {
  readonly shortLabel: string;
  readonly badgeLabel: string;
  readonly tagClass: "tag-danger" | "tag-warn";
}

export function describeAccountCooldown(reason: AccountCooldownReason | null): CooldownDisplay {
  switch (reason) {
    case "quota_exhausted":
      return { shortLabel: "额度用尽", badgeLabel: "额度冷却中", tagClass: "tag-danger" };
    case "rate_limited":
      return { shortLabel: "请求受限", badgeLabel: "限流冷却中", tagClass: "tag-warn" };
    case "upstream_unavailable":
      return { shortLabel: "上游波动", badgeLabel: "上游波动冷却", tagClass: "tag-warn" };
    default:
      return { shortLabel: "暂时冷却", badgeLabel: "冷却中", tagClass: "tag-warn" };
  }
}

function formatCooldownBadge(reason: AccountCooldownReason | null, remainingSec: number): string {
  const { shortLabel } = describeAccountCooldown(reason);
  return `${shortLabel} · 冷却剩 ${formatRemainingTime(remainingSec)}`;
}

export type FailoverAccountStatusKind =
  | "cooldown"
  | "error"
  | "exhausted"
  | "unconfigured"
  | "unverified"
  | "standby";

export interface FailoverAccountStatus {
  readonly kind: FailoverAccountStatusKind;
  readonly label: string;
  readonly tagClass: "tag-danger" | "tag-warn" | "";
  readonly eligible: boolean;
  readonly title?: string;
}

export function describeFailoverAccountStatus(
  acc: RuntimeView["accounts"][number],
  nowMs: number,
): FailoverAccountStatus {
  const remSec = acc.cooldownUntil !== null
    ? Math.max(0, Math.ceil((acc.cooldownUntil - nowMs) / 1000))
    : 0;
  if (acc.cooldownUntil !== null && remSec > 0) {
    const cool = describeAccountCooldown(acc.cooldownReason);
    return {
      kind: "cooldown",
      label: formatCooldownBadge(acc.cooldownReason, remSec),
      tagClass: cool.tagClass,
      eligible: false,
    };
  }
  const quotaState = acc.quota?.state;
  const quotaReason = acc.quota?.reason?.trim() || undefined;
  if (acc.health === "error" || quotaState === "probe_failed") {
    return {
      kind: "error",
      label: "资格或检测异常",
      tagClass: "tag-danger",
      eligible: false,
      ...(quotaReason ? { title: quotaReason } : {}),
    };
  }
  if (acc.health === "exhausted" || quotaState === "exhausted") {
    return {
      kind: "exhausted",
      label: "额度已耗尽",
      tagClass: "tag-danger",
      eligible: false,
      ...(quotaReason ? { title: quotaReason } : {}),
    };
  }
  if (acc.auth === "api_key" && !acc.configured) {
    return {
      kind: "unconfigured",
      label: "未配置密钥",
      tagClass: "tag-warn",
      eligible: false,
    };
  }
  if (acc.health === "logged_out" || quotaState === "logged_out" || !acc.configured) {
    return {
      kind: "unverified",
      label: "未登录/未验证",
      tagClass: "tag-warn",
      eligible: false,
      ...(quotaReason ? { title: quotaReason } : {}),
    };
  }
  return {
    kind: "standby",
    label: "备用可用",
    tagClass: "",
    eligible: true,
  };
}

export function ChannelFailoverPanel({
  channelId,
  runtimeView,
  actions,
  disabled = false,
}: ChannelFailoverPanelProps) {
  const channelAccounts = runtimeView.accounts
    .filter(a => a.channel === channelId)
    .map((acc, idx) => ({ acc, order: acc.priority ?? idx + 1, idx }))
    .sort((a, b) => a.order - b.order || a.idx - b.idx)
    .map(x => x.acc);
  const autoFailover = runtimeView.failover[channelId] !== false;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const expiredKeysRef = useRef<Set<string>>(new Set());

  const hasAnyCooldownField = channelAccounts.some(a => a.cooldownUntil !== null);
  const hasActiveCooldown = channelAccounts.some(a => a.cooldownUntil !== null && a.cooldownUntil > nowMs);

  useEffect(() => {
    if (!hasAnyCooldownField) return;
    setNowMs(Date.now());
    if (!hasActiveCooldown) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasAnyCooldownField, hasActiveCooldown]);

  useEffect(() => {
    let needsRefresh = false;
    for (const acc of channelAccounts) {
      if (acc.cooldownUntil !== null && acc.cooldownUntil <= nowMs) {
        const key = `${channelId}:${acc.id}:${acc.cooldownUntil}`;
        if (!expiredKeysRef.current.has(key)) {
          expiredKeysRef.current.add(key);
          needsRefresh = true;
        }
      }
    }
    if (needsRefresh) {
      void actions.refreshRuntimeView();
    }
  }, [channelAccounts, channelId, nowMs, actions]);

  if (channelAccounts.length === 0) return null;

  const busy = disabled || actions.cliBusyKey !== null;
  const accountStatuses = channelAccounts.map(acc => ({
    acc,
    status: describeFailoverAccountStatus(acc, nowMs),
  }));
  const coolingIds = accountStatuses
    .filter(item => item.status.kind === "cooldown")
    .map(item => item.acc.id);
  const hasUnavailableAccounts = accountStatuses.some(
    item => item.status.kind !== "standby" && item.status.kind !== "cooldown",
  );
  const showPriorityList = channelAccounts.length >= 2 || coolingIds.length > 0;

  const handleMove = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= channelAccounts.length) return;
    const order = channelAccounts.map(a => a.id);
    const moved = order[index]!;
    order[index] = order[target]!;
    order[target] = moved;
    void actions.setChannelFailover(channelId, autoFailover, order);
  };

  return (
    <div className="failover-panel" data-failover-panel={channelId}>
      <div className="failover-head">
        <div className="failover-head-copy">
          <strong>额度用完自动切下一个账号</strong>
          <span>
            只在当前渠道自己的账号之间轮换，绝不会擅自切到其它渠道或付费接口；单账号额度用尽、受限或上游暂时波动时自动避开。
          </span>
        </div>
        <button
          type="button"
          className="switch-btn"
          role="switch"
          data-failover-switch={channelId}
          aria-checked={autoFailover}
          aria-label={`${channelName(runtimeView, channelId)} 额度用完自动切下一个账号`}
          disabled={busy}
          onClick={() => void actions.setChannelFailover(channelId, !autoFailover)}
        />
      </div>

      {coolingIds.length > 0 && (
        <div className="failover-cool-banner" data-failover-cool-banner={channelId}>
          <span>
            当前有 {coolingIds.length} 个账号冷却中 · 清除冷却仅恢复尝试，不代表服务商额度已恢复。
          </span>
          <button
            type="button"
            className="btn btn-sm"
            data-failover-clear-all={channelId}
            disabled={busy}
            onClick={() => void actions.clearAccountCooldown(channelId)}
          >
            全部清除冷却
          </button>
        </div>
      )}

      {showPriorityList && (
        <div className="failover-order-wrap">
          {channelAccounts.length >= 2 && (
            <div className="failover-order-hint">
              {hasUnavailableAccounts
                ? "轮换优先级顺序（仅已验证可用账号参与自动接力；调整顺序不会打断正在进行的对话，也不立刻替换当前首选）"
                : "轮换优先级顺序（调整顺序不会打断正在进行的对话，也不立刻替换当前首选）"}
            </div>
          )}
          <div className="failover-order-list" data-failover-order-list={channelId}>
            {accountStatuses.map(({ acc, status }, idx) => {
              const isCooling = status.kind === "cooldown";
              const showStatusTag = !acc.active || status.kind !== "standby";
              const tagClassName = [
                "tag",
                status.tagClass,
                isCooling ? "tabular" : "",
              ].filter(Boolean).join(" ");
              const displayName = accountDisplayName(acc);

              return (
                <div
                  key={acc.id}
                  className={`failover-order-row${isCooling ? " is-cooling" : ""}`}
                  data-failover-row={`${channelId}:${acc.id}`}
                >
                  <div className="failover-order-main">
                    {channelAccounts.length >= 2 && (
                      <span className="failover-rank tabular">#{idx + 1}</span>
                    )}
                    <strong className="failover-acc-id">{displayName}</strong>
                    {acc.active && <span className="tag tag-ok">当前首选</span>}
                    {showStatusTag && (
                      <span
                        className={tagClassName}
                        data-failover-status={`${channelId}:${acc.id}`}
                        data-failover-status-kind={status.kind}
                        {...(isCooling ? { "data-cooldown-badge": `${channelId}:${acc.id}` } : {})}
                        {...(status.title ? { title: status.title } : {})}
                      >
                        {status.label}
                      </span>
                    )}
                  </div>

                  <div className="failover-order-actions">
                    {isCooling && (
                      <button
                        type="button"
                        className="btn btn-sm btn-soft"
                        data-failover-clear={`${channelId}:${acc.id}`}
                        disabled={busy}
                        onClick={() => void actions.clearAccountCooldown(channelId, acc.id)}
                      >
                        清除冷却
                      </button>
                    )}
                    {channelAccounts.length >= 2 && (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          data-failover-up={`${channelId}:${acc.id}`}
                          aria-label={`上移 ${displayName}`}
                          disabled={busy || idx === 0}
                          onClick={() => handleMove(idx, -1)}
                        >
                          ↑ 上移
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          data-failover-down={`${channelId}:${acc.id}`}
                          aria-label={`下移 ${displayName}`}
                          disabled={busy || idx === channelAccounts.length - 1}
                          onClick={() => handleMove(idx, 1)}
                        >
                          ↓ 下移
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

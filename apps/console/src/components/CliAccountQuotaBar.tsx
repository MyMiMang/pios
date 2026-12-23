import type { AccountBalance, CliAccountQuota, CliQuotaWindow, UnifiedAccountQuota, UnifiedQuotaGroup } from "@pios/contracts";

const GROUP_LABELS: Readonly<Record<string, string>> = {
  "Gemini Models": "Gemini 系列",
  "Claude and GPT models": "Claude / GPT 系列",
};

const WINDOW_LABELS: Readonly<Record<CliQuotaWindow, string>> = {
  "5h": "5 小时",
  weekly: "每周",
  daily: "每日",
  other: "当前窗口",
};

const UNIFIED_STATE_FALLBACKS: Readonly<Record<UnifiedAccountQuota["state"], string>> = {
  available: "",
  exhausted: "额度已耗尽，等待服务商重置",
  probe_failed: "额度探测失败，请检查代理或登录态",
  unsupported: "当前渠道暂不支持官方额度查询",
  logged_out: "尚未登录，登录后可探测额度",
  unchecked: "尚未实测，点击刷新获取最新额度",
};

function formatGroupName(name: string): string {
  const trimmed = name.trim();
  return GROUP_LABELS[trimmed] ?? trimmed;
}

export function formatQuotaResetTime(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const now = new Date();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) return `今天 ${hh}:${mm} 重置`;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${month}/${day} ${hh}:${mm} 重置`;
}

export function formatQuotaTime(ts: number | null): string {
  if (!ts || !Number.isFinite(ts)) return "未采样";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatBalanceText(balance: AccountBalance): string {
  if (balance.amount === null || !Number.isFinite(balance.amount)) {
    return `${balance.currency} —`;
  }
  return `${balance.currency} ${balance.amount.toFixed(2)}`;
}

export function quotaTone(percent: number): "ok" | "warn" | "danger" {
  if (percent >= 50) return "ok";
  if (percent >= 20) return "warn";
  return "danger";
}

function isUnifiedQuota(q: CliAccountQuota | UnifiedAccountQuota): q is UnifiedAccountQuota {
  return "state" in q && "source" in q;
}

interface CliAccountQuotaBarProps {
  readonly accKey: string;
  readonly quota?: CliAccountQuota | UnifiedAccountQuota | null | undefined;
  readonly unifiedQuota?: UnifiedAccountQuota | null | undefined;
}

export function CliAccountQuotaBar({ accKey, quota, unifiedQuota }: CliAccountQuotaBarProps) {
  const effectiveUnified = unifiedQuota ?? (quota && isUnifiedQuota(quota) ? quota : null);
  const groups: readonly UnifiedQuotaGroup[] = effectiveUnified
    ? effectiveUnified.groups
    : (quota && !isUnifiedQuota(quota) ? quota.groups : []);

  const balance = effectiveUnified?.balance ?? null;
  const reason = effectiveUnified
    ? (effectiveUnified.reason?.trim() || UNIFIED_STATE_FALLBACKS[effectiveUnified.state])
    : "";

  if (groups.length === 0 && !balance && !reason) return null;
  const showGroupHeading = groups.length > 1;

  return (
    <div
      className="cli-quota-panel"
      data-cli-quota={accKey}
      data-cli-quota-state={effectiveUnified?.state ?? "available"}
    >
      {balance && (
        <div className="uql-balance-line tabular">
          <span className="uql-balance-label">{balance.label?.trim() || "可用余额"}</span>
          <strong className="uql-balance-amount">{formatBalanceText(balance)}</strong>
        </div>
      )}

      {groups.map(group => {
        if (group.buckets.length === 0) return null;
        return (
          <div key={group.name} className="cli-quota-group">
            {showGroupHeading && (
              <div className="cli-quota-group-name">{formatGroupName(group.name)}</div>
            )}
            <div className="cli-quota-buckets">
              {group.buckets.map(bucket => {
                const hasPct = bucket.remainingPercent !== null && Number.isFinite(bucket.remainingPercent);
                const pct = hasPct ? Math.max(0, Math.min(100, Math.round(bucket.remainingPercent!))) : null;
                const tone = pct !== null ? quotaTone(pct) : "warn";
                const winLabel = WINDOW_LABELS[bucket.window] ?? bucket.label;
                const resetText = formatQuotaResetTime(bucket.resetAt);
                return (
                  <div key={bucket.id} className="cli-quota-row">
                    <div className="cli-quota-row-head">
                      <span className="cli-quota-win">{winLabel}</span>
                      <span className={`cli-quota-pct tabular is-${tone}`}>
                        {pct !== null ? `${pct}%` : "—"}
                      </span>
                      {resetText && <span className="cli-quota-reset tabular">{resetText}</span>}
                    </div>
                    <div
                      className="cli-quota-track"
                      role="progressbar"
                      aria-label={`${formatGroupName(group.name)} ${winLabel} 剩余额度`}
                      aria-valuenow={pct ?? undefined}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      {pct !== null && (
                        <div
                          className={`cli-quota-fill is-${tone}`}
                          style={{ transform: `scaleX(${pct / 100})` }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {reason && (
        <div
          className={`uql-reason is-${effectiveUnified?.state === "exhausted" || effectiveUnified?.state === "probe_failed" ? "danger" : effectiveUnified?.state === "logged_out" ? "warn" : "muted"}`}
        >
          {reason}
        </div>
      )}
    </div>
  );
}

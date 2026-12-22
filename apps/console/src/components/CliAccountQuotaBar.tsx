import type { CliAccountQuota, CliQuotaWindow } from "@pios/contracts";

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

function formatGroupName(name: string): string {
  const trimmed = name.trim();
  return GROUP_LABELS[trimmed] ?? trimmed;
}

function formatResetTime(iso: string | null): string | null {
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

function quotaTone(percent: number): "ok" | "warn" | "danger" {
  if (percent >= 50) return "ok";
  if (percent >= 20) return "warn";
  return "danger";
}

interface CliAccountQuotaBarProps {
  readonly accKey: string;
  readonly quota: CliAccountQuota;
}

export function CliAccountQuotaBar({ accKey, quota }: CliAccountQuotaBarProps) {
  if (quota.groups.length === 0) return null;
  const showGroupHeading = quota.groups.length > 1;

  return (
    <div className="cli-quota-panel" data-cli-quota={accKey}>
      {quota.groups.map(group => {
        if (group.buckets.length === 0) return null;
        return (
          <div key={group.name} className="cli-quota-group">
            {showGroupHeading && (
              <div className="cli-quota-group-name">{formatGroupName(group.name)}</div>
            )}
            <div className="cli-quota-buckets">
              {group.buckets.map(bucket => {
                const pct = Math.max(0, Math.min(100, Math.round(bucket.remainingPercent)));
                const tone = quotaTone(pct);
                const winLabel = WINDOW_LABELS[bucket.window] ?? bucket.label;
                const resetText = formatResetTime(bucket.resetAt);
                return (
                  <div key={bucket.id} className="cli-quota-row">
                    <div className="cli-quota-row-head">
                      <span className="cli-quota-win">{winLabel}</span>
                      <span className={`cli-quota-pct tabular is-${tone}`}>{pct}%</span>
                      {resetText && <span className="cli-quota-reset tabular">{resetText}</span>}
                    </div>
                    <div
                      className="cli-quota-track"
                      role="progressbar"
                      aria-label={`${formatGroupName(group.name)} ${winLabel} 剩余额度`}
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className={`cli-quota-fill is-${tone}`}
                        style={{ transform: `scaleX(${pct / 100})` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

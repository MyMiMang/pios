import type { ConsoleSnapshot, RoleId } from "@pios/contracts";
import { formatTakeoverReason } from "../api/tools-format.ts";
import type { SpecialistScene } from "../api/types.ts";

export interface BrowserTakeoverAlert {
  readonly roleId: RoleId;
  readonly roleTitle: string;
  readonly reasonText: string;
}

export function collectBrowserTakeoverAlerts(
  snapshot: ConsoleSnapshot,
  scenes: Readonly<Record<string, SpecialistScene>>,
): readonly BrowserTakeoverAlert[] {
  const alerts: BrowserTakeoverAlert[] = [];
  for (const dept of snapshot.departments) {
    for (const role of [dept.head, ...dept.specialists]) {
      const sc = scenes[role.id];
      if (!sc?.awaitingTakeover) continue;
      alerts.push({
        roleId: role.id,
        roleTitle: role.profile.title,
        reasonText: formatTakeoverReason(sc.liveBrowser?.takeoverReason ?? null),
      });
    }
  }
  return alerts;
}

interface BrowserTakeoverBannerProps {
  readonly alerts: readonly BrowserTakeoverAlert[];
  readonly compact?: boolean | undefined;
  readonly onOpenTakeover?: ((roleId: RoleId) => void) | undefined;
}

export function BrowserTakeoverBanner({
  alerts,
  compact = false,
  onOpenTakeover,
}: BrowserTakeoverBannerProps) {
  if (alerts.length === 0) return null;

  if (compact) {
    const first = alerts[0]!;
    return (
      <div
        className="chat-takeover-banner is-compact"
        data-chat-takeover-banner="true"
        role="alert"
      >
        <div className="chat-takeover-info">
          <span className="dot warn" aria-hidden="true" />
          <span className="chat-takeover-text">
            <strong>{first.roleTitle}</strong> 的独立浏览器等待接管（{first.reasonText}）
          </span>
        </div>
        {onOpenTakeover && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-chat-takeover-btn={first.roleId}
            onClick={() => onOpenTakeover(first.roleId)}
          >
            立即前往接管 →
          </button>
        )}
      </div>
    );
  }

  return (
    <section
      className="chat-takeover-banner"
      data-chat-takeover-banner="true"
      aria-label="内置浏览器等待接管"
      role="alert"
    >
      <div className="chat-takeover-head">
        <span className="dot warn" aria-hidden="true" />
        <strong>内置浏览器等待你接管处理（{alerts.length}）</strong>
      </div>
      <div className="chat-takeover-list">
        {alerts.map(alert => (
          <div key={alert.roleId} className="chat-takeover-row" data-chat-takeover-role={alert.roleId}>
            <span className="chat-takeover-text">
              <strong>{alert.roleTitle}</strong> · {alert.reasonText}
            </span>
            {onOpenTakeover && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-chat-takeover-btn={alert.roleId}
                onClick={() => onOpenTakeover(alert.roleId)}
              >
                立即前往接管 →
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

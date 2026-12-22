import type { RoleId } from "@pios/contracts";
import type { CockpitAlertTone, OrganizationCockpitSummary } from "../api/cockpit-format.ts";

interface OrganizationCockpitStripProps {
  readonly summary: OrganizationCockpitSummary;
  readonly onSelectRole: (roleId: RoleId) => void;
}

function alertToneClass(tone: CockpitAlertTone): string {
  if (tone === "danger") return "is-danger";
  if (tone === "warn") return "is-warn";
  return "is-accent";
}

export function OrganizationCockpitStrip({
  summary,
  onSelectRole,
}: OrganizationCockpitStripProps) {
  const alertStats: {
    readonly key: "owner" | "incidents" | "reassigned";
    readonly value: number;
    readonly label: string;
    readonly tone: "danger" | "warn" | "accent";
  }[] = [];

  if (summary.ownerAttentionCount > 0) {
    alertStats.push({
      key: "owner",
      value: summary.ownerAttentionCount,
      label: "待关注",
      tone: "danger",
    });
  }
  if (summary.activeIncidentCount > 0) {
    alertStats.push({
      key: "incidents",
      value: summary.activeIncidentCount,
      label: "异常",
      tone: "warn",
    });
  }
  if (summary.reassignedTaskCount > 0) {
    alertStats.push({
      key: "reassigned",
      value: summary.reassignedTaskCount,
      label: "改派",
      tone: "accent",
    });
  }

  return (
    <section
      className="cockpit-strip"
      data-org-cockpit="true"
      aria-label="组织运行态势总览"
    >
      <div className="cockpit-top-row">
        <div className="cockpit-summary-line" role="list" aria-label="组织运行指标">
          <span role="listitem" className="cockpit-stat" data-cockpit-metric="depts">
            <strong className="cockpit-stat-val tabular">{summary.activeDepartmentCount}</strong>
            <span>组</span>
          </span>
          <span className="cockpit-sep" aria-hidden="true">·</span>
          <span role="listitem" className="cockpit-stat" data-cockpit-metric="members">
            <strong className="cockpit-stat-val tabular">{summary.activeMemberCount}</strong>
            <span>人</span>
          </span>
          {summary.liveHeartbeatCount > 0 && (
            <>
              <span className="cockpit-sep" aria-hidden="true">·</span>
              <span
                role="listitem"
                className="cockpit-stat is-live"
                data-cockpit-metric="heartbeats"
              >
                <span className="cockpit-live-dot" aria-hidden="true" />
                <strong className="cockpit-stat-val tabular">{summary.liveHeartbeatCount}</strong>
                <span>运行中</span>
              </span>
            </>
          )}
          {alertStats.map(item => (
            <span
              key={item.key}
              role="listitem"
              className={`cockpit-alert-chip tone-${item.tone}`}
              data-cockpit-metric={item.key}
            >
              <strong className="tabular">{item.value}</strong>
              <span>{item.label}</span>
            </span>
          ))}
        </div>

        <span
          className={`cockpit-perm-badge${summary.fullAccessEnabled ? " is-full" : ""}`}
          data-cockpit-permission-mode={summary.fullAccessEnabled ? "full" : "standard"}
        >
          <span className="cockpit-perm-dot" aria-hidden="true" />
          <span>{summary.permissionModeLabel}</span>
        </span>
      </div>

      {summary.quickAlerts.length > 0 && (
        <div className="cockpit-alerts-row" data-cockpit-alerts="true">
          {summary.quickAlerts.map(alert => (
            <button
              key={alert.key}
              type="button"
              className={`cockpit-alert-link ${alertToneClass(alert.tone)}`}
              data-cockpit-alert-role={alert.roleId}
              title={`${alert.roleName} · ${alert.label}`}
              onClick={() => onSelectRole(alert.roleId)}
            >
              <span className="cockpit-alert-dot" aria-hidden="true" />
              <span className="cockpit-alert-role">{alert.roleName}</span>
              <span className="cockpit-alert-text">{alert.label}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

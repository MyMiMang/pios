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
  const metrics = [
    {
      key: "depts",
      label: "活跃小组",
      value: summary.activeDepartmentCount,
      tone: "neutral" as const,
    },
    {
      key: "members",
      label: "在岗成员",
      value: summary.activeMemberCount,
      tone: "neutral" as const,
    },
    {
      key: "heartbeats",
      label: "实时心跳",
      value: summary.liveHeartbeatCount,
      tone: summary.liveHeartbeatCount > 0 ? ("accent" as const) : ("neutral" as const),
    },
    {
      key: "reassigned",
      label: "改派任务",
      value: summary.reassignedTaskCount,
      tone: summary.reassignedTaskCount > 0 ? ("accent" as const) : ("neutral" as const),
    },
    {
      key: "incidents",
      label: "未解决异常",
      value: summary.activeIncidentCount,
      tone: summary.activeIncidentCount > 0 ? ("warn" as const) : ("neutral" as const),
    },
    {
      key: "owner",
      label: "需老板关注",
      value: summary.ownerAttentionCount,
      tone: summary.ownerAttentionCount > 0 ? ("danger" as const) : ("neutral" as const),
    },
  ];

  return (
    <section
      className="cockpit-strip"
      data-org-cockpit="true"
      aria-label="组织运行态势总览"
    >
      <div className="cockpit-top-row">
        <div className="cockpit-title-group">
          <span className="cockpit-title">组织运行态势</span>
          <span
            className={`tag ${summary.fullAccessEnabled ? "tag-ok" : ""}`}
            data-cockpit-permission-mode={summary.fullAccessEnabled ? "full" : "standard"}
          >
            {summary.permissionModeLabel}
          </span>
        </div>

        <div className="cockpit-metrics-grid" role="list" aria-label="组织运行指标">
          {metrics.map(item => (
            <div
              key={item.key}
              role="listitem"
              className={`cockpit-metric tone-${item.tone}`}
              data-cockpit-metric={item.key}
            >
              <span className="cockpit-metric-label">{item.label}</span>
              <strong className="cockpit-metric-val tabular">{item.value}</strong>
            </div>
          ))}
        </div>
      </div>

      {summary.quickAlerts.length > 0 && (
        <div className="cockpit-alerts-row" data-cockpit-alerts="true">
          <span className="cockpit-alerts-label">实时焦点：</span>
          <div className="cockpit-alerts-list">
            {summary.quickAlerts.map(alert => (
              <button
                key={alert.key}
                type="button"
                className={`cockpit-alert-pill ${alertToneClass(alert.tone)}`}
                data-cockpit-alert-role={alert.roleId}
                onClick={() => onSelectRole(alert.roleId)}
              >
                <span className="cockpit-alert-dot" aria-hidden="true" />
                <strong className="cockpit-alert-role">{alert.roleName}</strong>
                <span className="cockpit-alert-text">{alert.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

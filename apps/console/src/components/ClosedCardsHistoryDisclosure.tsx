import { formatClosedCardTime } from "../api/supervision-history.ts";
import type { ClosedApprovalRecord, FormattedIncident } from "../api/supervision-types.ts";

export interface ClosedCardsHistoryDisclosureProps {
  readonly resolvedIncidents: readonly FormattedIncident[];
  readonly closedApprovals: readonly ClosedApprovalRecord[];
}

type HistoryEntry =
  | {
    readonly key: string;
    readonly sortTime: number;
    readonly kind: "incident";
    readonly incident: FormattedIncident;
  }
  | {
    readonly key: string;
    readonly sortTime: number;
    readonly kind: "approval";
    readonly approval: ClosedApprovalRecord;
  };

function buildSummaryLabel(incidentCount: number, approvalCount: number): string {
  if (incidentCount > 0 && approvalCount > 0) {
    return `已关闭历史异常与审批 (${incidentCount + approvalCount})`;
  }
  if (incidentCount > 0) {
    return `已关闭历史异常 (${incidentCount})`;
  }
  return `已关闭历史审批 (${approvalCount})`;
}

export function ClosedCardsHistoryDisclosure({
  resolvedIncidents,
  closedApprovals,
}: ClosedCardsHistoryDisclosureProps) {
  if (resolvedIncidents.length === 0 && closedApprovals.length === 0) {
    return null;
  }

  const entries: HistoryEntry[] = [
    ...resolvedIncidents.map(incident => ({
      key: `inc:${incident.id}`,
      sortTime: incident.resolvedAt ?? incident.updatedAt,
      kind: "incident" as const,
      incident,
    })),
    ...closedApprovals.map(approval => ({
      key: `apr:${approval.id}`,
      sortTime: approval.closedAt ?? approval.expiresAt,
      kind: "approval" as const,
      approval,
    })),
  ].sort((a, b) => (b.sortTime !== a.sortTime ? b.sortTime - a.sortTime : b.key.localeCompare(a.key)));

  const summaryLabel = buildSummaryLabel(resolvedIncidents.length, closedApprovals.length);

  return (
    <details
      className="closed-history-fold"
      data-closed-cards-history="true"
      data-resolved-incidents={resolvedIncidents.length > 0 ? "true" : undefined}
      data-closed-approvals={closedApprovals.length > 0 ? "true" : undefined}
    >
      <summary className="closed-history-summary">
        <span className="closed-history-summary-label">{summaryLabel}</span>
        <span className="closed-history-summary-hint tabular">历史记录</span>
      </summary>
      <div className="closed-history-list">
        {entries.map(entry => {
          if (entry.kind === "incident") {
            const inc = entry.incident;
            const time = formatClosedCardTime(inc.resolvedAt ?? inc.updatedAt);
            const subject = inc.taskTitle
              ? `${inc.taskTitle} · ${inc.kindLabel}`
              : `${inc.ownerRoleName} · ${inc.kindLabel}`;
            const badge = inc.autoClosed ? "已自动关闭" : "已关闭";
            const reason = inc.resolutionNote ?? "该异常已处理并关闭。";
            return (
              <div
                key={entry.key}
                className="closed-history-row"
                data-resolved-incident-id={inc.id}
                data-auto-closed={inc.autoClosed ? "true" : "false"}
              >
                <div className="closed-history-row-head">
                  <div className="closed-history-head-left">
                    <span className="closed-history-tag">{badge}</span>
                    <span className="closed-history-subject">{subject}</span>
                  </div>
                  {time && (
                    <span className="closed-history-time tabular" title={`关闭时间：${time.full}`}>
                      {time.short}
                    </span>
                  )}
                </div>
                <div className="closed-history-origin">{inc.summaryText}</div>
                <div className="closed-history-reason">
                  <span className="closed-history-reason-k">关闭原因：</span>
                  <span>{reason}</span>
                </div>
              </div>
            );
          }

          const card = entry.approval;
          const time = formatClosedCardTime(card.closedAt);
          const subject = card.taskTitle
            ? `${card.taskTitle} · ${card.kindLabel}`
            : `${card.requesterLabel} · ${card.kindLabel}`;
          const badge = card.autoClosed ? "已自动关闭" : card.stateLabel;
          return (
            <div
              key={entry.key}
              className="closed-history-row"
              data-closed-approval-id={card.id}
              data-auto-closed={card.autoClosed ? "true" : "false"}
            >
              <div className="closed-history-row-head">
                <div className="closed-history-head-left">
                  <span className="closed-history-tag">{badge}</span>
                  <span className="closed-history-subject">{subject}</span>
                </div>
                {time && (
                  <span className="closed-history-time tabular" title={`关闭时间：${time.full}`}>
                    {time.short}
                  </span>
                )}
              </div>
              <div className="closed-history-origin">{card.action}</div>
              <div className="closed-history-reason">
                <span className="closed-history-reason-k">关闭原因：</span>
                <span>{card.reasonText}</span>
              </div>
            </div>
          );
        })}
      </div>
    </details>
  );
}

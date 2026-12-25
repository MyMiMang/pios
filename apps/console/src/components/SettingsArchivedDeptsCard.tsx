import {
  ARCHIVED_DEPARTMENT_RETENTION_DAYS,
  ARCHIVED_DEPARTMENT_RETENTION_MS,
  type DepartmentView,
  type RoleId,
} from "@pios/contracts";

export type DepartmentWithArchiveMeta = DepartmentView;

export const ARCHIVED_RETENTION_DAYS = ARCHIVED_DEPARTMENT_RETENTION_DAYS;
export const ARCHIVED_RETENTION_MS = ARCHIVED_DEPARTMENT_RETENTION_MS;

const DAY_MS = 24 * 60 * 60 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatArchiveDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export interface ArchivedRetentionDisplay {
  readonly text: string;
  readonly expiring: boolean;
}

export function formatArchivedRetentionMeta(
  archivedAt: number | null | undefined,
  now = Date.now(),
): ArchivedRetentionDisplay {
  if (typeof archivedAt !== "number" || !Number.isFinite(archivedAt) || archivedAt <= 0) {
    return {
      text: `已归档 · 超 ${ARCHIVED_RETENTION_DAYS} 天自动清理`,
      expiring: false,
    };
  }
  const dateLabel = formatArchiveDate(archivedAt);
  const elapsedMs = now - archivedAt;
  if (elapsedMs >= ARCHIVED_RETENTION_MS) {
    return {
      text: `归档于 ${dateLabel} · 即将自动清理`,
      expiring: true,
    };
  }
  const remainingMs = Math.max(0, ARCHIVED_RETENTION_MS - Math.max(0, elapsedMs));
  const remainingDays = Math.max(1, Math.ceil(remainingMs / DAY_MS));
  return {
    text: `归档于 ${dateLabel} · 约 ${remainingDays} 天后自动清理`,
    expiring: false,
  };
}

interface SettingsArchivedDeptsCardProps {
  readonly departments: readonly DepartmentWithArchiveMeta[];
  readonly onOpenArchivedRole?: ((roleId: RoleId) => void) | undefined;
  readonly now?: number | undefined;
}

export function SettingsArchivedDeptsCard({
  departments,
  onOpenArchivedRole,
  now,
}: SettingsArchivedDeptsCardProps) {
  const archivedDepts = departments
    .filter(d => d.lifecycle === "archived")
    .slice()
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
  const refNow = now ?? Date.now();

  return (
    <section className="set-card" data-settings-archived-depts="true">
      <div className="set-card-title">
        <span>已归档小组</span>
        {archivedDepts.length > 0 && (
          <span className="archived-depts-summary tabular">
            {archivedDepts.length} 个 · 超 {ARCHIVED_RETENTION_DAYS} 天自动清理
          </span>
        )}
      </div>

      {archivedDepts.length === 0 ? (
        <div className="set-row" data-settings-archived-empty="true">
          <div className="set-row-desc">
            当前没有已归档小组。删除的小组会保留在这里 {ARCHIVED_RETENTION_DAYS} 天，超期自动清理。
          </div>
        </div>
      ) : (
        archivedDepts.map(dept => {
          const retention = formatArchivedRetentionMeta(dept.archivedAt, refNow);
          const totalMembers = 1 + dept.specialists.length;
          const memberSummary = dept.specialists.length > 0
            ? `组长 ${dept.head.profile.title} · 共 ${totalMembers} 位历史成员`
            : `组长 ${dept.head.profile.title}`;
          const members = [dept.head, ...dept.specialists];

          return (
            <div
              key={dept.id}
              className="set-row archived-dept-row"
              data-settings-archived-dept={dept.id}
            >
              <div className="archived-dept-main">
                <div className="archived-dept-head-line">
                  <span className="set-row-name">{dept.name}</span>
                  <span className="tag">{dept.kind === "standing" ? "常设小组" : "专项小组"}</span>
                </div>
                <div className={`set-row-desc tabular archived-dept-meta${retention.expiring ? " is-expiring" : ""}`}>
                  {retention.text} · {memberSummary}
                </div>
                {dept.specialists.length > 0 && (
                  <details className="archived-dept-members" data-archived-dept-members={dept.id}>
                    <summary className="archived-dept-members-toggle tabular">
                      查看组内 {totalMembers} 位历史成员
                    </summary>
                    <div className="archived-dept-members-list">
                      {members.map(member => (
                        <button
                          key={member.id}
                          type="button"
                          className="archived-member-btn"
                          data-open-archived-member={member.id}
                          disabled={!onOpenArchivedRole}
                          onClick={() => onOpenArchivedRole?.(member.id)}
                        >
                          <span className="archived-member-title">
                            {member.profile.title}
                            <span className="archived-member-role">
                              {member.kind === "head" ? "组长" : "专员"}
                            </span>
                          </span>
                          <span className="archived-member-open">查看历史 →</span>
                        </button>
                      ))}
                    </div>
                  </details>
                )}
              </div>

              <div className="archived-dept-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  data-open-archived-dept={dept.id}
                  disabled={!onOpenArchivedRole}
                  onClick={() => onOpenArchivedRole?.(dept.head.id)}
                >
                  查看历史
                </button>
              </div>
            </div>
          );
        })
      )}
    </section>
  );
}

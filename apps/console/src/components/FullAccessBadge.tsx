import type { PermissionsActions } from "../state/usePermissionsActions.ts";

interface FullAccessBadgeProps {
  readonly actions: PermissionsActions;
  readonly onJump: () => void;
}

/** The close button stays beside the warning until the host confirms the new state. */
export function FullAccessBadge({ actions, onJump }: FullAccessBadgeProps) {
  const { full, busy, unconfirmed, reading, refresh, setFull } = actions;
  if (!full?.enabled && !unconfirmed && !busy) return null;
  const status = unconfirmed ? "未确认" : full?.enabled ? "已开" : "打开中";
  const label = `完全权限${status}`;
  return (
    <div className="fa-badge" data-full-access-badge="true" role="group" aria-label={label}>
      <button type="button" className="fa-badge-main" id="btn-full-access-badge" aria-label={`${label}，查看开关`} onClick={onJump}>
        <span className="dot warn" aria-hidden="true" />
        <span>完全权限<span className={status === "已开" ? "fa-hide-mobile" : undefined}>{status}</span></span>
      </button>
      {unconfirmed ? (
        <button type="button" className="fa-badge-off" disabled={reading} onClick={() => void refresh()}>
          {reading ? "读取中…" : "重试读取"}
        </button>
      ) : full?.enabled && (
        <button type="button" className="fa-badge-off" id="btn-full-access-off" disabled={busy} onClick={() => void setFull(false)}>
          {busy ? "关回中…" : <><span className="fa-hide-mobile">一键</span>关回</>}
        </button>
      )}
    </div>
  );
}

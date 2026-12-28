import { lazy, Suspense, useEffect, useState } from "react";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import { ChevronDownIcon, ShieldIcon, ShieldSolidIcon } from "./Icons.tsx";

const FullAccessConfirmDialog = lazy(() =>
  import("./FullAccessConfirmDialog.tsx").then(m => ({ default: m.FullAccessConfirmDialog })),
);

interface ChatPermissionToggleProps {
  readonly permissions: PermissionsActions;
  readonly open: boolean;
  readonly onToggleOpen: () => void;
  readonly onClose: () => void;
}

export function ChatPermissionToggle({
  permissions,
  open,
  onToggleOpen,
  onClose,
}: ChatPermissionToggleProps) {
  const [askingFullAccess, setAskingFullAccess] = useState(false);
  const fullOn = Boolean(!permissions.unconfirmed && permissions.full?.enabled);

  useEffect(() => {
    if (fullOn) setAskingFullAccess(false);
  }, [fullOn]);

  const handleSwitch = (wantFull: boolean) => {
    onClose();
    if (!permissions.full || permissions.busy || permissions.unconfirmed) {
      void permissions.refresh();
      return;
    }
    if (wantFull && !fullOn) setAskingFullAccess(true);
    else if (!wantFull && fullOn) void permissions.setFull(false);
  };

  const permAriaLabel = permissions.unconfirmed
    ? "权限模式：待确认"
    : permissions.busy
      ? "权限模式：切换中"
      : fullOn
        ? "权限模式：完全权限（常规操作自动放行）"
        : "权限模式：标准确认";

  return (
    <div className="composer-perm-wrap">
      <button
        type="button"
        id="btn-composer-perm"
        className={`composer-perm-btn${fullOn ? " is-full" : ""}`}
        data-composer-perm-toggle="true"
        data-perm-mode={fullOn ? "full" : "standard"}
        aria-label={permAriaLabel}
        title={permAriaLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={permissions.busy}
        onClick={onToggleOpen}
      >
        {fullOn ? <ShieldSolidIcon /> : <ShieldIcon />}
        {permissions.unconfirmed ? (
          <span className="composer-perm-label">待定</span>
        ) : permissions.busy ? (
          <span className="composer-perm-label">切换</span>
        ) : fullOn ? (
          <>
            <span className="composer-perm-label">全权</span>
            <span className="composer-perm-dot" aria-hidden="true" />
          </>
        ) : null}
        <span className="pios-chevron is-caret composer-perm-caret" aria-hidden="true">
          <ChevronDownIcon />
        </span>
      </button>

      {open && (
        <div className="orca-menu-pop is-above" role="menu" aria-label="权限模式">
          <div className="orca-menu-title">全局执行权限</div>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={fullOn}
            className={`orca-menu-item${fullOn ? " is-selected" : ""}`}
            onClick={() => handleSwitch(true)}
          >
            <span>
              完全权限（推荐）
              <span className="orca-menu-sub">常规文件/命令自动放行，外发与底线仍拦截</span>
            </span>
            <span>{fullOn ? "✓" : ""}</span>
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={!fullOn}
            className={`orca-menu-item${!fullOn ? " is-selected" : ""}`}
            onClick={() => handleSwitch(false)}
          >
            <span>
              标准确认
              <span className="orca-menu-sub">修改文件或执行命令前逐项征求同意</span>
            </span>
            <span>{!fullOn ? "✓" : ""}</span>
          </button>
        </div>
      )}

      {askingFullAccess && !fullOn && permissions.full && (
        <Suspense fallback={null}>
          <FullAccessConfirmDialog
            open={askingFullAccess && !fullOn}
            state={permissions.full}
            actions={permissions}
            onClose={() => setAskingFullAccess(false)}
          />
        </Suspense>
      )}
    </div>
  );
}

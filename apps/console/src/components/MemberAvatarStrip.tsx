import type { RoleId } from "@pios/contracts";
import type { RoleAvatarKind, RoleAvatarStatusBadge } from "../api/role-avatars.ts";
import { RoleAvatar, type RoleAvatarSize } from "./RoleAvatar.tsx";

export interface MemberAvatarStripItem {
  readonly key: string;
  readonly roleId: RoleId;
  readonly roleTitle: string;
  readonly roleKind?: RoleAvatarKind | undefined;
  readonly departmentId?: string | null | undefined;
  readonly indexInDept?: number | undefined;
  readonly statusBadge: RoleAvatarStatusBadge;
  readonly statusLabel: string;
  readonly taskTitle?: string | undefined;
  readonly detail?: string | undefined;
}

export interface MemberAvatarStripProps {
  readonly items: readonly MemberAvatarStripItem[];
  readonly currentRoleId?: RoleId | null | undefined;
  readonly size?: RoleAvatarSize | undefined;
  readonly roleDataAttr?: "dept-mission-role" | "board-member-role" | undefined;
  readonly onSelectRole?: ((roleId: RoleId) => void) | undefined;
  readonly className?: string | undefined;
}

function shortenMemberName(raw: string): string {
  const clean = raw.trim();
  return clean.length <= 8 ? clean : `${clean.slice(0, 7)}…`;
}

export function MemberAvatarStrip({
  items,
  currentRoleId = null,
  size = "sm",
  roleDataAttr,
  onSelectRole,
  className,
}: MemberAvatarStripProps) {
  if (items.length === 0) return null;
  const cls = ["ma-strip", className ?? ""].filter(Boolean).join(" ");

  return (
    <div className={cls} data-member-avatar-strip="true">
      {items.map(item => {
        const isCurrent = currentRoleId !== null && item.roleId === currentRoleId;
        const tipBody = [item.taskTitle, item.detail].filter(Boolean).join(" · ");
        const titleAttr = tipBody
          ? `${item.roleTitle}（${item.statusLabel}）· ${tipBody}`
          : `${item.roleTitle} · ${item.statusLabel}`;

        return (
          <button
            key={item.key}
            type="button"
            className={`ma-strip-item${isCurrent ? " is-current" : ""}`}
            aria-pressed={isCurrent}
            data-member-strip-role={item.roleId}
            data-dept-mission-role={roleDataAttr === "dept-mission-role" ? item.roleId : undefined}
            data-board-member-role={roleDataAttr === "board-member-role" ? item.roleId : undefined}
            title={titleAttr}
            onClick={e => {
              e.stopPropagation();
              onSelectRole?.(item.roleId);
            }}
          >
            <RoleAvatar
              roleId={item.roleId}
              roleKind={item.roleKind}
              departmentId={item.departmentId}
              indexInDept={item.indexInDept}
              size={size}
              statusBadge={item.statusBadge}
            />
            <span className="ma-strip-name">{shortenMemberName(item.roleTitle)}</span>
            <span className="ma-strip-tip" role="tooltip" data-member-strip-tip="true">
              <span className="ma-strip-tip-head">
                {item.roleTitle} · {item.statusLabel}
              </span>
              {tipBody && <span className="ma-strip-tip-body">{tipBody}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

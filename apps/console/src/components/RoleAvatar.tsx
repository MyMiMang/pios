import { useState } from "react";
import type { RoleId } from "@pios/contracts";
import {
  getRoleAvatarPreset, resolveRoleAvatar, ROLE_AVATAR_PRESETS, type RoleAvatarId,
  type RoleAvatarKind, type RoleAvatarStatusBadge,
} from "../api/role-avatars.ts";
import { useRoleAvatars } from "./RoleAvatarContext.tsx";
import { RoleAvatarGlyph } from "./RoleAvatarGlyphs.tsx";

export type { RoleAvatarStatusBadge };
export type RoleAvatarSize = "xs" | "sm" | "md" | "lg";

export interface RoleAvatarProps {
  readonly roleId?: string | null | undefined;
  readonly avatarId?: string | null | undefined;
  readonly roleKind?: RoleAvatarKind | undefined;
  readonly departmentId?: string | null | undefined;
  readonly indexInDept?: number | undefined;
  readonly size?: RoleAvatarSize | undefined;
  readonly thinking?: boolean | undefined;
  readonly statusBadge?: RoleAvatarStatusBadge | undefined;
  readonly title?: string | undefined;
  readonly className?: string | undefined;
}

const BADGE_LABEL: Readonly<Record<RoleAvatarStatusBadge, string>> = {
  working: "执行中",
  review: "待验收",
  done: "已完成",
  warn: "需关注",
  error: "异常",
  idle: "待命",
};

export function RoleAvatar({
  roleId,
  avatarId,
  roleKind,
  departmentId,
  indexInDept,
  size = "md",
  thinking = false,
  statusBadge,
  title,
  className,
}: RoleAvatarProps) {
  const ctx = useRoleAvatars();
  const effectiveRoleId = roleId ?? (roleKind === "executive" ? ctx.executiveId : undefined);
  const placement = effectiveRoleId ? ctx.roleMetaMap[effectiveRoleId] : undefined;
  const explicitPreset = getRoleAvatarPreset(avatarId);
  const preset = explicitPreset ?? resolveRoleAvatar({
    roleId: effectiveRoleId,
    roleKind: roleKind ?? placement?.roleKind,
    departmentId: departmentId ?? placement?.departmentId,
    roleIndexInDept: indexInDept ?? placement?.roleIndexInDept,
    overrides: ctx.overrides,
  });

  const classes = [
    "ra-avatar",
    `ra-size-${size}`,
    `ra-preset-${preset.id}`,
    thinking ? "is-thinking" : "",
    className ?? "",
  ].filter(Boolean).join(" ");

  return (
    <span
      className={classes}
      data-role-avatar={preset.id}
      data-role-avatar-status={statusBadge}
      title={title}
      aria-hidden={title ? undefined : true}
    >
      <span className="ra-avatar-inner" aria-hidden="true">
        <RoleAvatarGlyph id={preset.id} />
      </span>
      {statusBadge && (
        <span
          className={`ra-badge is-${statusBadge}`}
          data-avatar-badge={statusBadge}
          aria-label={BADGE_LABEL[statusBadge]}
          title={BADGE_LABEL[statusBadge]}
        />
      )}
    </span>
  );
}

export interface AvatarStackItem {
  readonly roleId: string;
  readonly title: string;
  readonly roleKind?: RoleAvatarKind | undefined;
  readonly departmentId?: string | null | undefined;
  readonly indexInDept?: number | undefined;
  readonly avatarId?: string | null | undefined;
  readonly statusBadge?: RoleAvatarStatusBadge | undefined;
}

export interface AvatarStackProps {
  readonly items: readonly AvatarStackItem[];
  readonly maxVisible?: number | undefined;
  readonly size?: "xs" | "sm" | undefined;
  readonly className?: string | undefined;
}

export function AvatarStack({
  items,
  maxVisible = 4,
  size = "xs",
  className,
}: AvatarStackProps) {
  if (items.length === 0) return null;
  const visible = items.slice(0, Math.max(1, maxVisible));
  const extra = items.length - visible.length;
  const cls = ["ra-stack", `ra-stack-${size}`, className ?? ""].filter(Boolean).join(" ");

  return (
    <span className={cls} data-avatar-stack="true">
      {visible.map(item => (
        <span key={item.roleId} className="ra-stack-item" title={item.title}>
          <RoleAvatar
            roleId={item.roleId}
            avatarId={item.avatarId}
            roleKind={item.roleKind}
            departmentId={item.departmentId}
            indexInDept={item.indexInDept}
            statusBadge={item.statusBadge}
            size={size}
            title={item.title}
          />
        </span>
      ))}
      {extra > 0 && (
        <span className="ra-stack-more tabular" title={`还有 ${extra} 位成员`}>
          +{extra}
        </span>
      )}
    </span>
  );
}

export interface RoleAvatarPickerProps {
  readonly roleId: string;
  readonly value: RoleAvatarId;
  readonly hasOverride?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onSelect: (avatarId: RoleAvatarId) => void;
  readonly onReset: () => void;
}

export function RoleAvatarPicker({
  roleId,
  value,
  hasOverride = false,
  disabled = false,
  onSelect,
  onReset,
}: RoleAvatarPickerProps) {
  return (
    <div className="ra-picker" data-role-avatar-picker={roleId} role="group" aria-label="选择角色头像">
      <div className="ra-picker-grid">
        {ROLE_AVATAR_PRESETS.map(preset => {
          const active = preset.id === value;
          return (
            <button
              key={preset.id}
              type="button"
              className={`ra-picker-item${active ? " is-selected" : ""}`}
              data-avatar-option={preset.id}
              aria-pressed={active}
              title={preset.species}
              disabled={disabled}
              onClick={() => onSelect(preset.id)}
            >
              <RoleAvatar avatarId={preset.id} size="md" />
              <span className="ra-picker-label">{preset.label}</span>
            </button>
          );
        })}
      </div>
      <div className="ra-picker-foot">
        <span className="ra-picker-hint">
          {hasOverride ? "当前为手动自选头像" : "当前为系统自动分配（同组不重样）"}
        </span>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          data-avatar-reset={roleId}
          disabled={disabled || !hasOverride}
          onClick={onReset}
        >
          恢复自动分配
        </button>
      </div>
    </div>
  );
}

export interface RoleAvatarInlineFieldProps {
  readonly roleId: RoleId;
  readonly roleKind: RoleAvatarKind;
  readonly departmentId?: string | null | undefined;
  readonly indexInDept?: number | undefined;
  readonly disabled?: boolean | undefined;
}

/** Compact preview row + expandable picker for Inspector Config tab & Edit Role dialog. */
export function RoleAvatarInlineField({
  roleId,
  roleKind,
  departmentId,
  indexInDept,
  disabled = false,
}: RoleAvatarInlineFieldProps) {
  const [open, setOpen] = useState(false);
  const ctx = useRoleAvatars();
  const placement = ctx.roleMetaMap[roleId];
  const resolved = resolveRoleAvatar({
    roleId,
    roleKind: roleKind ?? placement?.roleKind,
    departmentId: departmentId ?? placement?.departmentId,
    roleIndexInDept: indexInDept ?? placement?.roleIndexInDept,
    overrides: ctx.overrides,
  });
  const hasOverride = Boolean(getRoleAvatarPreset(ctx.overrides[roleId]));
  const busy = ctx.busyRoleId === roleId;
  const canEdit = Boolean(ctx.setRoleAvatar) && !disabled;

  return (
    <div className="ra-inline-field" data-role-avatar-field={roleId}>
      <div className="ra-inline-head">
        <span className="ra-inline-preview">
          <RoleAvatar
            roleId={roleId}
            roleKind={roleKind}
            departmentId={departmentId}
            indexInDept={indexInDept}
            size="md"
          />
          <span className="ra-inline-meta">
            <strong>{resolved.label}</strong>
            <span>{hasOverride ? "已自定义" : "自动分配"}</span>
          </span>
        </span>
        {canEdit && (
          <button
            type="button"
            className="btn btn-sm btn-soft"
            data-avatar-picker-toggle={roleId}
            aria-expanded={open}
            disabled={busy}
            onClick={() => setOpen(v => !v)}
          >
            {open ? "收起头像" : "更换头像"}
          </button>
        )}
      </div>
      {open && canEdit && (
        <div className="fold-panel-enter">
          <RoleAvatarPicker
            roleId={roleId}
            value={resolved.id}
            hasOverride={hasOverride}
            disabled={busy}
            onSelect={id => { void ctx.setRoleAvatar?.(roleId, id); }}
            onReset={() => { void ctx.setRoleAvatar?.(roleId, null); }}
          />
        </div>
      )}
    </div>
  );
}

import type { LiveActivityTone, RoleAvatarKind } from "../api/role-avatars.ts";
import { RoleAvatar } from "./RoleAvatar.tsx";

export type { LiveActivityTone };

export interface LiveActivityPillProps {
  readonly tone: LiveActivityTone;
  readonly text: string;
  readonly fullText?: string | undefined;
  readonly roleId?: string | null | undefined;
  readonly roleKind?: RoleAvatarKind | undefined;
  readonly departmentId?: string | null | undefined;
  readonly roleName?: string | undefined;
  readonly phaseLabel?: string | undefined;
  readonly phaseAttr?: string | undefined;
  readonly inButton?: boolean | undefined;
  readonly className?: string | undefined;
}

export function LiveActivityPill({
  tone,
  text,
  fullText,
  roleId,
  roleKind,
  departmentId,
  roleName,
  phaseLabel,
  phaseAttr,
  inButton = false,
  className,
}: LiveActivityPillProps) {
  const cleanText = text.trim();
  const cleanFull = (fullText ?? cleanText).trim();
  if (!cleanText) return null;

  const metaHead = [roleName, phaseLabel].filter(Boolean).join(" · ");
  const startsWithMeta = Boolean(
    metaHead && (cleanFull === metaHead || (cleanFull.startsWith(metaHead) && /^[：:\s·\-—]/.test(cleanFull.slice(metaHead.length)))),
  );
  const titleText = metaHead && !startsWithMeta ? `${metaHead}：${cleanFull}` : cleanFull;
  const popBody = startsWithMeta
    ? cleanFull.slice(metaHead.length).replace(/^[：:\s·\-—]+/, "").trim()
    : cleanFull;
  const hasPopover = Boolean(cleanFull && (cleanFull !== cleanText || metaHead));
  const cls = ["la-pill", `is-${tone}`, className ?? ""].filter(Boolean).join(" ");

  return (
    <span
      className={cls}
      tabIndex={hasPopover && !inButton ? 0 : undefined}
      data-live-activity-pill={tone}
      data-mission-live-heartbeat={phaseAttr}
      title={titleText}
    >
      <span className={`la-pill-ind is-${tone}`} aria-hidden="true">
        {tone === "done" ? "✓" : (tone === "warn" || tone === "error" ? "!" : null)}
      </span>
      {roleId && (
        <RoleAvatar
          roleId={roleId}
          roleKind={roleKind}
          departmentId={departmentId}
          size="xs"
        />
      )}
      <span className="la-pill-text">{cleanText}</span>
      {hasPopover && (
        <span className="la-pill-pop" role="tooltip" data-live-activity-pop="true">
          {metaHead && popBody && <span className="la-pill-pop-meta">{metaHead}</span>}
          <span>{popBody || metaHead}</span>
        </span>
      )}
    </span>
  );
}

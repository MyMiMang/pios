import type { MouseEventHandler, ReactNode } from "react";

let lastAnnouncedCopy = "";

export function dedupeVoiceOverMessage(msg: string): string {
  if (!msg) return "";
  const next = msg === lastAnnouncedCopy ? `${msg}\u00A0` : msg;
  lastAnnouncedCopy = next;
  return next;
}

export function IconSwapSlot({
  icon,
  activeIcon,
  active,
  spin = false,
}: {
  readonly icon: ReactNode;
  readonly activeIcon: ReactNode;
  readonly active: boolean;
  readonly spin?: boolean | undefined;
}) {
  return (
    <span className={`icon-swap${spin ? " is-spin-swap" : ""}`} aria-hidden="true">
      <span className={`icon-swap-layer${active ? " is-hidden" : ""}`}>{icon}</span>
      <span className={`icon-swap-layer${active ? "" : " is-hidden"}`}>{activeIcon}</span>
    </span>
  );
}

export interface ActionIconButtonProps {
  readonly id?: string | undefined;
  readonly className?: string | undefined;
  readonly label: string;
  readonly title?: string | undefined;
  readonly icon: ReactNode;
  readonly activeIcon?: ReactNode | undefined;
  readonly active?: boolean | undefined;
  readonly spinSwap?: boolean | undefined;
  readonly badge?: ReactNode | undefined;
  readonly disabled?: boolean | undefined;
  readonly expanded?: boolean | undefined;
  readonly pressed?: boolean | undefined;
  readonly liveMessage?: string | undefined;
  readonly dataAttrs?: Readonly<Record<string, string | undefined>> | undefined;
  readonly onClick?: MouseEventHandler<HTMLButtonElement> | undefined;
}

export function ActionIconButton({
  id,
  className,
  label,
  title,
  icon,
  activeIcon,
  active = false,
  spinSwap = false,
  badge,
  disabled = false,
  expanded,
  pressed,
  liveMessage,
  dataAttrs,
  onClick,
}: ActionIconButtonProps) {
  const button = (
    <button
      id={id}
      type="button"
      className={className}
      aria-label={label}
      title={title ?? label}
      aria-expanded={expanded}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      {...dataAttrs}
    >
      {activeIcon ? (
        <IconSwapSlot icon={icon} activeIcon={activeIcon} active={active} spin={spinSwap} />
      ) : (
        <span aria-hidden="true" style={{ display: "inline-flex", alignItems: "center" }}>{icon}</span>
      )}
      {badge}
    </button>
  );

  if (liveMessage === undefined) return button;
  return (
    <span className="action-icon-host">
      {button}
      <span className="sr-only" role="status">{liveMessage}</span>
    </span>
  );
}

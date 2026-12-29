import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

export interface SettingHelpTipProps {
  readonly text: string;
  readonly label?: string | undefined;
  readonly align?: "left" | "center" | "right" | undefined;
}

/**
 * Compact "?" toggletip for settings rows and section titles.
 * Reveals on hover, keyboard focus, or click; dismisses on outside click or Escape (WCAG 1.4.13).
 */
export function SettingHelpTip({
  text,
  label,
  align = "left",
}: SettingHelpTipProps) {
  const tipId = useId();
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onDocKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setDismissed(true);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onDocKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onDocKeyDown);
    };
  }, [open]);

  const handleToggle = () => {
    setDismissed(false);
    setOpen(prev => !prev);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
      setDismissed(true);
    }
  };

  const wrapCls = `set-help-wrap${open ? " is-open" : ""}${dismissed ? " is-dismissed" : ""}`;
  const popCls = `set-help-pop is-align-${align}`;

  return (
    <span
      ref={wrapRef}
      className={wrapCls}
      onMouseLeave={() => { if (dismissed) setDismissed(false); }}
      onBlur={e => {
        if (!wrapRef.current?.contains(e.relatedTarget as Node | null)) {
          if (dismissed) setDismissed(false);
        }
      }}
    >
      <button
        type="button"
        className="set-help-btn"
        data-setting-help-tip="true"
        aria-label={label ?? "查看说明"}
        aria-expanded={open}
        aria-describedby={tipId}
        onClick={handleToggle}
        onKeyDown={handleKeyDown}
      >
        ?
      </button>
      <span
        id={tipId}
        role="tooltip"
        className={popCls}
        data-setting-help-pop="true"
      >
        {text}
      </span>
    </span>
  );
}

import { isImeEvent } from "../utils/ime.ts";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ProxyProfile } from "@pios/contracts";
import { ChevronDownIcon } from "./Icons.tsx";

interface CustomProxyPickerProps {
  readonly id?: string;
  readonly label?: string;
  readonly proxies: readonly ProxyProfile[];
  readonly value: string | null;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  readonly compact?: boolean;
  readonly onChange: (next: string | null) => void;
}

/** Shared keyboard and focus handling for the two settings listboxes. */
export function useSettingsPicker(disabled: boolean) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!open) return;
    if (disabled) { setOpen(false); return; }
    const selected = rootRef.current?.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]');
    (selected ?? rootRef.current?.querySelector<HTMLButtonElement>('[role="option"]'))?.focus();
    const outside = (e: Event) => {
      if (e.target instanceof Node && !rootRef.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open, disabled]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || isImeEvent(event)) return;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (!open) { setOpen(true); return; }
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    const at = items.findIndex(item => item === document.activeElement);
    const index = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : at + (event.key === "ArrowDown" ? 1 : -1);
    items[Math.max(0, Math.min(index, items.length - 1))]?.focus();
  };
  return { rootRef, trigger, listId, open, setOpen, close, onKeyDown };
}

export function CustomProxyPicker({
  id,
  label,
  proxies,
  value,
  disabled = false,
  placeholder = "不设代理（直接连接）",
  compact = false,
  onChange,
}: CustomProxyPickerProps) {
  const { rootRef, trigger, listId, open, setOpen, close, onKeyDown } = useSettingsPicker(disabled);
  const current = value ? proxies.find(p => p.id === value) ?? null : null;

  return (
    <div ref={rootRef} onKeyDown={onKeyDown} className={`proxy-picker${compact ? " is-compact" : ""}`}>
      {label && <span className="proxy-picker-label">{label}</span>}
      <button
        id={id} ref={trigger}
        type="button"
        className="proxy-picker-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => setOpen(v => !v)}
      >
        <span className="proxy-picker-text">
          {current ? `固定代理 · ${current.id}` : placeholder}
        </span>
        <ChevronDownIcon />
      </button>
      {open && (
        <div id={listId} className="proxy-picker-menu scroller" role="listbox" aria-label={label ?? "选择固定代理"}>
          <button
            type="button"
            role="option" tabIndex={-1}
            className={`proxy-picker-opt${value === null ? " is-selected" : ""}`}
            aria-selected={value === null}
            onClick={() => {
              close();
              onChange(null);
            }}
          >
            <strong>不设代理</strong>
            <span>直接连接服务地址</span>
          </button>
          {proxies.map(px => {
            const active = value === px.id;
            return (
              <button
                key={px.id}
                type="button"
                role="option" tabIndex={-1}
                className={`proxy-picker-opt${active ? " is-selected" : ""}`}
                aria-selected={active}
                onClick={() => {
                  close();
                  onChange(px.id);
                }}
              >
                <strong>{px.id}</strong>
                <span>{px.url}</span>
              </button>
            );
          })}
          {proxies.length === 0 && (
            <div className="proxy-picker-empty">暂未添加固定代理，可在下方代理区新增。</div>
          )}
        </div>
      )}
    </div>
  );
}

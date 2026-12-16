import { useEffect, useId, useRef, useState } from "react";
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
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const current = value ? proxies.find(p => p.id === value) ?? null : null;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`proxy-picker${compact ? " is-compact" : ""}`}>
      {label && <span className="proxy-picker-label">{label}</span>}
      <button
        id={id}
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
            role="option"
            className={`proxy-picker-opt${value === null ? " is-selected" : ""}`}
            aria-selected={value === null}
            onClick={() => {
              onChange(null);
              setOpen(false);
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
                role="option"
                className={`proxy-picker-opt${active ? " is-selected" : ""}`}
                aria-selected={active}
                onClick={() => {
                  onChange(px.id);
                  setOpen(false);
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

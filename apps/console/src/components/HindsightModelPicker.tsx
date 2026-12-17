import { useEffect, useId, useRef, useState } from "react";
import type { ModelRef } from "@pios/contracts";
import { formatFullModelDisplay } from "../api/catalog.ts";
import { ChevronDownIcon } from "./Icons.tsx";

interface HindsightModelPickerProps {
  readonly id?: string;
  readonly models: readonly ModelRef[];
  readonly value: ModelRef | null;
  readonly disabled?: boolean;
  readonly onChange: (next: ModelRef | null) => void;
}

function labelOf(ref: ModelRef): string {
  return formatFullModelDisplay({ provider: ref.provider, model: ref.model, thinking: null, fast: false });
}

/** Custom (non-native) chooser over the models the company already allows. "Empty" means do not tidy. */
export function HindsightModelPicker({ id, models, value, disabled = false, onChange }: HindsightModelPickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const same = (a: ModelRef | null, b: ModelRef) => a !== null && a.provider === b.provider && a.model === b.model;
  const pick = (next: ModelRef | null) => { onChange(next); setOpen(false); };

  return (
    <div ref={rootRef} className="proxy-picker">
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
        <span className="proxy-picker-text">{value ? labelOf(value) : "不整理（留空）"}</span>
        <ChevronDownIcon />
      </button>
      {open && (
        <div id={listId} className="proxy-picker-menu scroller" role="listbox" aria-label="选择记忆整理用的模型">
          <button
            type="button"
            role="option"
            className={`proxy-picker-opt${value === null ? " is-selected" : ""}`}
            aria-selected={value === null}
            onClick={() => pick(null)}
          >
            <strong>不整理</strong>
            <span>只保存和检索，不额外调用模型</span>
          </button>
          {models.map(m => {
            const active = same(value, m);
            return (
              <button
                key={`${m.provider}\0${m.model}`}
                type="button"
                role="option"
                className={`proxy-picker-opt${active ? " is-selected" : ""}`}
                aria-selected={active}
                onClick={() => pick(m)}
              >
                <strong>{labelOf(m)}</strong>
                <span>{m.model}</span>
              </button>
            );
          })}
          {models.length === 0 && (
            <div className="proxy-picker-empty">公司还没有启用任何模型，请先在「模型与账号」里启用。</div>
          )}
        </div>
      )}
    </div>
  );
}

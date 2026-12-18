import { useSettingsPicker } from "./CustomProxyPicker.tsx";
import type { ModelRef } from "@pios/contracts";
import { useContext } from "react";
import { ChannelDirectory } from "./ChannelDirectory.ts";
import { channelName } from "../api/catalog.ts";
import { ChevronDownIcon } from "./Icons.tsx";

interface HindsightModelPickerProps {
  readonly id?: string;
  readonly models: readonly ModelRef[];
  readonly value: ModelRef | null;
  readonly disabled?: boolean;
  readonly onChange: (next: ModelRef | null) => void;
}

/** Custom (non-native) chooser over the models the company already allows. An empty choice delegates model selection to the host. */
export function HindsightModelPicker({ id, models, value, disabled = false, onChange }: HindsightModelPickerProps) {
  const directory = useContext(ChannelDirectory);
  const labelOf = (ref: ModelRef) => channelName(directory, ref.provider) + " · " + ref.model;
  const { rootRef, trigger, listId, open, setOpen, close, onKeyDown } = useSettingsPicker(disabled);
  const same = (a: ModelRef | null, b: ModelRef) => a !== null && a.provider === b.provider && a.model === b.model;
  const pick = (next: ModelRef | null) => { close(); onChange(next); };

  return (
    <div ref={rootRef} onKeyDown={onKeyDown} className="proxy-picker">
      <button
        id={id} ref={trigger}
        type="button"
        className="proxy-picker-btn"
        aria-label={value ? "记忆整理用的模型：" + labelOf(value) : "记忆整理用的模型：自动选择（默认）"}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => setOpen(v => !v)}
      >
        <span className="proxy-picker-text">{value ? labelOf(value) : "自动选择（默认）"}</span>
        <ChevronDownIcon />
      </button>
      {open && (
        <div id={listId} className="proxy-picker-menu scroller" role="listbox" aria-label="选择记忆整理用的模型">
          <button
            type="button"
            role="option" tabIndex={-1}
            className={`proxy-picker-opt${value === null ? " is-selected" : ""}`}
            aria-selected={value === null}
            onClick={() => pick(null)}
          >
            <strong>自动选择（默认）</strong>
            <span>优先用总经理的模型，可能产生费用</span>
          </button>
          {models.map(m => {
            const active = same(value, m);
            return (
              <button
                key={`${m.provider}\0${m.model}`}
                type="button"
                role="option" tabIndex={-1}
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
            <div className="proxy-picker-empty">暂无可手动选择的模型，仍可自动选择。</div>
          )}
        </div>
      )}
    </div>
  );
}

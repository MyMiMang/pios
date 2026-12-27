import { useContext, useMemo } from "react";
import type { ModelRef } from "@pios/contracts";
import { channelName } from "../api/catalog.ts";
import { ChannelDirectory } from "./ChannelDirectory.ts";
import { useSettingsPicker } from "./CustomProxyPicker.tsx";
import { ChevronDownIcon } from "./Icons.tsx";

interface VoiceControlModelPickerProps {
  readonly id?: string;
  readonly models: readonly ModelRef[];
  readonly value: ModelRef | null;
  readonly frontModel?: ModelRef | null | undefined;
  readonly disabled?: boolean;
  readonly menuOpen?: boolean | undefined;
  readonly onChange: (next: ModelRef | null) => void;
}

function sameModel(a: ModelRef | null, b: ModelRef): boolean {
  return a !== null && a.provider === b.provider && a.model === b.model;
}

/** Custom (non-native) chooser for the dedicated voice-control fast/slow loop model. */
export function VoiceControlModelPicker({
  id,
  models,
  value,
  frontModel = null,
  disabled = false,
  menuOpen,
  onChange,
}: VoiceControlModelPickerProps) {
  const directory = useContext(ChannelDirectory);
  const labelOf = (ref: ModelRef) => `${channelName(directory, ref.provider)} · ${ref.model}`;
  const { rootRef, trigger, listId, open: pickerOpen, setOpen, close, onKeyDown } = useSettingsPicker(disabled);
  const open = !disabled && (menuOpen ?? pickerOpen);

  const uniqueModels = useMemo(() => {
    const seen = new Set<string>();
    const list: ModelRef[] = [];
    for (const item of models) {
      const key = `${item.provider}\0${item.model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(item);
    }
    return list;
  }, [models]);

  const missingSaved = value !== null && !uniqueModels.some(item => sameModel(value, item));
  const pick = (next: ModelRef | null) => {
    close();
    onChange(next);
  };

  const buttonText = value
    ? (missingSaved ? `${labelOf(value)}（已不在可用列表）` : labelOf(value))
    : "跟随前台对话模型（默认）";
  const buttonAriaLabel = value
    ? `语音操控模型：${labelOf(value)}${missingSaved ? "（已不在可用列表）" : ""}`
    : "语音操控模型：跟随前台对话模型（默认）";
  const defaultDesc = frontModel
    ? `当前前台模型：${labelOf(frontModel)}，不影响普通对话`
    : "与主对话前台模型保持一致，不影响普通对话";

  return (
    <div ref={rootRef} onKeyDown={onKeyDown} className="proxy-picker vc-model-picker">
      <button
        id={id}
        ref={trigger}
        type="button"
        className="proxy-picker-btn"
        aria-label={buttonAriaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => setOpen(v => !v)}
      >
        <span className="proxy-picker-text">{buttonText}</span>
        <ChevronDownIcon />
      </button>
      {open && (
        <div id={listId} className="proxy-picker-menu scroller" role="listbox" aria-label="选择语音操控模型">
          <button
            type="button"
            role="option"
            tabIndex={-1}
            className={`proxy-picker-opt${value === null ? " is-selected" : ""}`}
            aria-selected={value === null}
            onClick={() => pick(null)}
          >
            <strong>跟随前台对话模型（默认）</strong>
            <span>{defaultDesc}</span>
          </button>
          {missingSaved && value && (
            <button
              type="button"
              role="option"
              tabIndex={-1}
              className="proxy-picker-opt is-selected"
              aria-selected={true}
              onClick={() => close()}
            >
              <strong>{labelOf(value)}</strong>
              <span>当前已保存，但已不在可用模型列表中，请改选或恢复默认</span>
            </button>
          )}
          {uniqueModels.map(model => {
            const active = sameModel(value, model);
            return (
              <button
                key={`${model.provider}\0${model.model}`}
                type="button"
                role="option"
                tabIndex={-1}
                className={`proxy-picker-opt${active ? " is-selected" : ""}`}
                aria-selected={active}
                onClick={() => pick(model)}
              >
                <strong>{labelOf(model)}</strong>
                <span>{model.model}</span>
              </button>
            );
          })}
          {uniqueModels.length === 0 && (
            <div className="proxy-picker-empty">暂无可单独选择的模型，仍可跟随前台对话模型。</div>
          )}
        </div>
      )}
    </div>
  );
}

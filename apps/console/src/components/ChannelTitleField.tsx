import { useId } from "react";
import { channelTitleProblem } from "../api/catalog.ts";

export function ChannelTitleField({ value, disabled, onChange }: {
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const hint = useId();
  const error = channelTitleProblem(value);
  return (
    <label className="field-label">
      <span>渠道名称</span>
      <input type="text" data-channel-title="true" className="text-input" value={value} disabled={disabled}
        autoComplete="off" placeholder="例如：公司中转站" aria-invalid={!!error}
        aria-describedby={hint} onChange={e => onChange(e.target.value)} />
      <span id={hint} className="field-help">
        {error ?? "可以用中文。改名不会改变账号和员工的模型选择；重名时会附上固定代号。"}
      </span>
    </label>
  );
}

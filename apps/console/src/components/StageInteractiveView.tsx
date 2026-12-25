import { useEffect, useMemo, useState } from "react";
import type { StageCard, StageCardTone, StageInteractiveControl } from "@pios/contracts";
import {
  evaluateStageFormula, formatInteractiveSubmission,
  type ComputedInteractiveOutput, type InteractiveControlValues,
} from "../api/stage-card-formula.ts";

interface StageInteractiveViewProps {
  readonly card: Extract<StageCard, { kind: "interactive" }>;
  readonly onSubmitToChat: (text: string) => Promise<boolean>;
  readonly submitDisabled?: boolean | undefined;
}

function buildDefaults(controls: readonly StageInteractiveControl[]): InteractiveControlValues {
  const out: Record<string, boolean | string | number | readonly string[]> = {};
  for (const c of controls) {
    if (c.kind === "checklist") out[c.id] = c.items.filter(i => i.checked).map(i => i.id);
    else out[c.id] = c.defaultValue;
  }
  return out;
}

function toFormulaVars(
  controls: readonly StageInteractiveControl[],
  values: InteractiveControlValues,
): Readonly<Record<string, number>> {
  const vars: Record<string, number> = {};
  for (const c of controls) {
    const raw = values[c.id];
    if (c.kind === "toggle") vars[c.id] = raw ? 1 : 0;
    else if (c.kind === "slider" || c.kind === "number") vars[c.id] = typeof raw === "number" && Number.isFinite(raw) ? raw : c.defaultValue;
    else if (c.kind === "checklist") vars[c.id] = Array.isArray(raw) ? raw.length : 0;
    else {
      const asNum = Number(raw);
      if (Number.isFinite(asNum)) vars[c.id] = asNum;
      else vars[c.id] = Math.max(0, c.options.findIndex(o => o.value === raw));
    }
  }
  return vars;
}

function toneClass(tone?: StageCardTone): string {
  if (!tone || tone === "neutral") return "";
  return ` is-tone-${tone}`;
}

export function StageInteractiveView({ card, onSubmitToChat, submitDisabled = false }: StageInteractiveViewProps) {
  const { spec } = card;
  const [values, setValues] = useState<InteractiveControlValues>(() => buildDefaults(spec.controls));
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setValues(buildDefaults(spec.controls));
  }, [card.id, card.revision, spec.controls]);

  const vars = useMemo(() => toFormulaVars(spec.controls, values), [spec.controls, values]);

  const computedOutputs = useMemo<readonly (ComputedInteractiveOutput & { readonly tone?: StageCardTone | undefined; readonly note?: string | undefined })[]>(() => {
    return (spec.outputs ?? []).map(out => {
      if (out.formula) {
        const val = evaluateStageFormula(out.formula, vars);
        const formatted = val === null
          ? "—"
          : `${out.precision !== undefined ? val.toFixed(out.precision) : Number(val.toFixed(2)).toString()}${out.unit ? ` ${out.unit}` : ""}`;
        return { id: out.id, label: out.label, formatted, tone: out.tone, note: out.note };
      }
      return { id: out.id, label: out.label, formatted: out.staticValue ?? "—", tone: out.tone, note: out.note };
    });
  }, [spec.outputs, vars]);

  const setVal = (id: string, next: boolean | string | number | readonly string[]) => {
    setValues(prev => ({ ...prev, [id]: next }));
  };

  const clampNum = (v: number, min?: number, max?: number): number => {
    let n = Number.isFinite(v) ? v : (min ?? 0);
    if (min !== undefined) n = Math.max(min, n);
    if (max !== undefined) n = Math.min(max, n);
    return n;
  };

  const handleSubmit = async () => {
    if (submitting || submitDisabled) return;
    setSubmitting(true);
    try {
      await onSubmitToChat(formatInteractiveSubmission(card, values, computedOutputs));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="stg-body-stack" data-stage-interactive="true">
      {spec.summary && <p className="stg-summary">{spec.summary}</p>}

      {computedOutputs.length > 0 && (
        <div className="stg-metrics-grid" data-stage-interactive-outputs="true">
          {computedOutputs.map(out => (
            <div key={out.id} className="stg-metric-item" data-stage-output-id={out.id}>
              <div className="stg-metric-label">{out.label}</div>
              <div className={`stg-metric-val tabular${toneClass(out.tone)}`}>{out.formatted}</div>
              {out.note && <div className="stg-metric-sub">{out.note}</div>}
            </div>
          ))}
        </div>
      )}

      <div className="stg-controls-list">
        {spec.controls.map(ctrl => {
          if (ctrl.kind === "toggle") {
            const on = Boolean(values[ctrl.id]);
            return (
              <div key={ctrl.id} className="stg-ctrl-row is-inline" data-stage-control={ctrl.kind}>
                <div className="stg-ctrl-meta">
                  <span className="stg-ctrl-label">{ctrl.label}</span>
                  {ctrl.description && <span className="stg-ctrl-desc">{ctrl.description}</span>}
                </div>
                <button
                  type="button" role="switch" className="switch-btn"
                  aria-checked={on} aria-label={ctrl.label}
                  onClick={() => setVal(ctrl.id, !on)}
                />
              </div>
            );
          }
          if (ctrl.kind === "segment") {
            const current = String(values[ctrl.id] ?? ctrl.defaultValue);
            return (
              <div key={ctrl.id} className="stg-ctrl-row" data-stage-control={ctrl.kind}>
                <div className="stg-ctrl-meta">
                  <span className="stg-ctrl-label">{ctrl.label}</span>
                  {ctrl.description && <span className="stg-ctrl-desc">{ctrl.description}</span>}
                </div>
                <div className="seg-group stg-seg-wrap" role="group" aria-label={ctrl.label}>
                  {ctrl.options.map(opt => (
                    <button
                      key={opt.value} type="button" className="seg-btn"
                      aria-pressed={current === opt.value}
                      onClick={() => setVal(ctrl.id, opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          }
          if (ctrl.kind === "slider") {
            const cur = typeof values[ctrl.id] === "number" ? (values[ctrl.id] as number) : ctrl.defaultValue;
            return (
              <div key={ctrl.id} className="stg-ctrl-row" data-stage-control={ctrl.kind}>
                <div className="stg-ctrl-head">
                  <span className="stg-ctrl-label">{ctrl.label}</span>
                  <span className="stg-ctrl-val tabular">{cur}{ctrl.unit ? ` ${ctrl.unit}` : ""}</span>
                </div>
                {ctrl.description && <span className="stg-ctrl-desc">{ctrl.description}</span>}
                <input
                  type="range" className="stg-range"
                  min={ctrl.min} max={ctrl.max} step={ctrl.step ?? 1} value={cur}
                  aria-label={ctrl.label}
                  onChange={e => setVal(ctrl.id, Number(e.target.value))}
                />
                <div className="stg-range-bounds tabular">
                  <span>{ctrl.min}{ctrl.unit ?? ""}</span>
                  <span>{ctrl.max}{ctrl.unit ?? ""}</span>
                </div>
              </div>
            );
          }
          if (ctrl.kind === "number") {
            const cur = typeof values[ctrl.id] === "number" ? (values[ctrl.id] as number) : ctrl.defaultValue;
            const step = ctrl.step ?? 1;
            return (
              <div key={ctrl.id} className="stg-ctrl-row is-inline" data-stage-control={ctrl.kind}>
                <div className="stg-ctrl-meta">
                  <span className="stg-ctrl-label">{ctrl.label}</span>
                  {ctrl.description && <span className="stg-ctrl-desc">{ctrl.description}</span>}
                </div>
                <div className="stg-stepper">
                  <button
                    type="button" className="btn btn-sm btn-ghost" aria-label={`减少${ctrl.label}`}
                    disabled={ctrl.min !== undefined && cur <= ctrl.min}
                    onClick={() => setVal(ctrl.id, clampNum(cur - step, ctrl.min, ctrl.max))}
                  >
                    −
                  </button>
                  <input
                    type="number" className="text-input stg-num-input tabular"
                    min={ctrl.min} max={ctrl.max} step={step} value={cur} aria-label={ctrl.label}
                    onChange={e => setVal(ctrl.id, clampNum(Number(e.target.value), ctrl.min, ctrl.max))}
                  />
                  <button
                    type="button" className="btn btn-sm btn-ghost" aria-label={`增加${ctrl.label}`}
                    disabled={ctrl.max !== undefined && cur >= ctrl.max}
                    onClick={() => setVal(ctrl.id, clampNum(cur + step, ctrl.min, ctrl.max))}
                  >
                    +
                  </button>
                  {ctrl.unit && <span className="stg-unit-hint">{ctrl.unit}</span>}
                </div>
              </div>
            );
          }
          const checkedSet = new Set(Array.isArray(values[ctrl.id]) ? values[ctrl.id] as readonly string[] : []);
          return (
            <div key={ctrl.id} className="stg-ctrl-row" data-stage-control="checklist">
              <div className="stg-ctrl-head">
                <span className="stg-ctrl-label">{ctrl.label}</span>
                <span className="stg-ctrl-val tabular">已完成 {checkedSet.size}/{ctrl.items.length}</span>
              </div>
              {ctrl.description && <span className="stg-ctrl-desc">{ctrl.description}</span>}
              <div className="stg-checklist">
                {ctrl.items.map(item => {
                  const checked = checkedSet.has(item.id);
                  return (
                    <label key={item.id} className={`stg-check-row${checked ? " is-checked" : ""}`}>
                      <input
                        type="checkbox" checked={checked}
                        onChange={() => {
                          const next = new Set(checkedSet);
                          if (next.has(item.id)) next.delete(item.id);
                          else next.add(item.id);
                          setVal(ctrl.id, [...next]);
                        }}
                      />
                      <span className="stg-check-body">
                        <span className="stg-check-label">{item.label}</span>
                        {item.note && <span className="stg-check-note">{item.note}</span>}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="stg-interactive-actions">
        <button
          type="button" className="btn btn-sm btn-ghost"
          onClick={() => setValues(buildDefaults(spec.controls))}
        >
          重置默认
        </button>
        <button
          type="button" className="btn btn-sm btn-primary"
          disabled={submitting || submitDisabled}
          data-stage-interactive-submit="true"
          onClick={() => void handleSubmit()}
        >
          {submitting ? "发送中…" : (spec.submitLabel || "把当前配置发给对话")}
        </button>
      </div>
    </div>
  );
}

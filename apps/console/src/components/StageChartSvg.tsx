import type { StageCard, StageChartSeries } from "@pios/contracts";

const CHART_PALETTE = [
  "var(--chart-1)", "var(--chart-2)", "var(--chart-3)",
  "var(--chart-4)", "var(--chart-5)", "var(--chart-6)",
] as const;

export function seriesColor(s: StageChartSeries, idx: number): string {
  if (s.tone === "good") return "var(--ok)";
  if (s.tone === "warn") return "var(--warn)";
  if (s.tone === "bad") return "var(--danger)";
  if (s.tone === "accent") return "var(--chart-1)";
  return CHART_PALETTE[idx % CHART_PALETTE.length]!;
}

export function fmtChartNum(v: number, unit?: string): string {
  const rounded = Number.isInteger(v) ? String(v) : Number(v.toFixed(2)).toString();
  return unit ? `${rounded} ${unit}` : rounded;
}

function trimLabel(text: string, max = 10): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

interface StageChartSvgProps {
  readonly card: Extract<StageCard, { kind: "chart" }>;
  readonly categories: readonly string[];
  readonly allSeries: readonly StageChartSeries[];
  readonly visibleSeries: readonly StageChartSeries[];
  readonly horizontalBar: boolean;
  readonly numericMax: number;
  readonly activeIdx: number | null;
  readonly onActiveChange: (idx: number | null) => void;
}

export function StageChartSvg({
  card, categories, allSeries, visibleSeries, horizontalBar, numericMax, activeIdx, onActiveChange,
}: StageChartSvgProps) {
  const { spec } = card;

  if (spec.chartType === "bar" && !horizontalBar) {
    const slotW = 500 / Math.max(1, categories.length);
    const groupW = Math.min(slotW * 0.58, 44);
    const gap = 3;
    const barW = Math.min(18, Math.max(6, (groupW - Math.max(0, visibleSeries.length - 1) * gap) / Math.max(1, visibleSeries.length)));
    const actualGroupW = visibleSeries.length * barW + Math.max(0, visibleSeries.length - 1) * gap;
    return (
      <div className="stg-svg-wrap">
        <svg viewBox="0 0 560 220" className="stg-svg" role="img" aria-label={card.title}>
          {[0, 0.25, 0.5, 0.75, 1].map(ratio => {
            const y = 182 - ratio * 158;
            return (
              <g key={ratio}>
                <line x1="44" y1={y} x2="544" y2={y} className="stg-svg-grid" />
                <text x="38" y={y + 4} textAnchor="end" className="stg-svg-axis tabular">
                  {fmtChartNum(numericMax * ratio)}
                </text>
              </g>
            );
          })}
          {categories.map((cat, cIdx) => {
            const groupX = 44 + cIdx * slotW + (slotW - actualGroupW) / 2;
            const isActive = activeIdx === cIdx;
            return (
              <g
                key={cat} tabIndex={0} className={`stg-svg-group${isActive ? " is-active" : ""}`}
                onMouseEnter={() => onActiveChange(cIdx)} onMouseLeave={() => onActiveChange(null)}
                onFocus={() => onActiveChange(cIdx)} onBlur={() => onActiveChange(null)}
              >
                <rect x={44 + cIdx * slotW} y={18} width={slotW} height={164} fill="transparent" />
                {visibleSeries.map((s, sIdx) => {
                  const raw = s.values[cIdx];
                  if (raw === null || raw === undefined) return null;
                  const h = Math.max(2, (Math.max(0, raw) / numericMax) * 158);
                  return (
                    <rect
                      key={s.id} x={groupX + sIdx * (barW + gap)} y={182 - h} width={barW} height={h} rx={3}
                      fill={seriesColor(s, allSeries.indexOf(s))}
                      opacity={activeIdx === null || isActive ? 0.92 : 0.42}
                    />
                  );
                })}
                <text x={44 + cIdx * slotW + slotW / 2} y={202} textAnchor="middle" className="stg-svg-axis">
                  {trimLabel(cat, 8)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    );
  }

  if (spec.chartType === "bar" && horizontalBar) {
    return (
      <div className="stg-hbar-list">
        {categories.map((cat, cIdx) => (
          <div
            key={cat} tabIndex={0} className={`stg-hbar-row${activeIdx === cIdx ? " is-active" : ""}`}
            onMouseEnter={() => onActiveChange(cIdx)} onMouseLeave={() => onActiveChange(null)}
            onFocus={() => onActiveChange(cIdx)} onBlur={() => onActiveChange(null)}
          >
            <div className="stg-hbar-label" title={cat}>{cat}</div>
            <div className="stg-hbar-bars">
              {visibleSeries.map(s => {
                const raw = s.values[cIdx];
                const ratio = raw === null || raw === undefined ? 0 : Math.min(1, Math.max(0, raw) / numericMax);
                return (
                  <div key={s.id} className="stg-hbar-track-row">
                    <div className="stg-hbar-track">
                      <div
                        className="stg-hbar-fill"
                        style={{ transform: `scaleX(${ratio})`, background: seriesColor(s, allSeries.indexOf(s)) }}
                      />
                    </div>
                    <span className="stg-hbar-val tabular">
                      {raw === null || raw === undefined ? "—" : fmtChartNum(raw, s.unit ?? spec.unit)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (spec.chartType === "line") {
    const stepX = categories.length > 1 ? 484 / (categories.length - 1) : 0;
    const xAt = (idx: number) => (categories.length > 1 ? 52 + idx * stepX : 294);
    return (
      <div className="stg-svg-wrap">
        <svg viewBox="0 0 560 220" className="stg-svg" role="img" aria-label={card.title}>
          {[0, 0.25, 0.5, 0.75, 1].map(ratio => {
            const y = 182 - ratio * 156;
            return (
              <g key={ratio}>
                <line x1="44" y1={y} x2="544" y2={y} className="stg-svg-grid" />
                <text x="38" y={y + 4} textAnchor="end" className="stg-svg-axis tabular">
                  {fmtChartNum(numericMax * ratio)}
                </text>
              </g>
            );
          })}
          {visibleSeries.map(s => {
            const color = seriesColor(s, allSeries.indexOf(s));
            const segments: { x: number; y: number }[][] = [];
            let cur: { x: number; y: number }[] = [];
            categories.forEach((_, idx) => {
              const v = s.values[idx];
              if (v === null || v === undefined) {
                if (cur.length > 0) { segments.push(cur); cur = []; }
                return;
              }
              cur.push({ x: xAt(idx), y: 182 - (Math.max(0, v) / numericMax) * 156 });
            });
            if (cur.length > 0) segments.push(cur);
            return (
              <g key={s.id}>
                {segments.map((seg, i) => {
                  if (seg.length < 2) return null;
                  const d = seg.map((p, k) => `${k === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
                  const area = `${d} L${seg[seg.length - 1]!.x.toFixed(1)},182 L${seg[0]!.x.toFixed(1)},182 Z`;
                  return (
                    <g key={i}>
                      <path d={area} fill={color} fillOpacity={0.11} />
                      <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                    </g>
                  );
                })}
                {categories.map((_, idx) => {
                  const v = s.values[idx];
                  if (v === null || v === undefined) return null;
                  return (
                    <circle
                      key={idx} cx={xAt(idx)} cy={182 - (Math.max(0, v) / numericMax) * 156}
                      r={activeIdx === idx ? 4.8 : 3.2} fill={color} tabIndex={0}
                      onMouseEnter={() => onActiveChange(idx)} onMouseLeave={() => onActiveChange(null)}
                      onFocus={() => onActiveChange(idx)} onBlur={() => onActiveChange(null)}
                    />
                  );
                })}
              </g>
            );
          })}
          {categories.map((cat, idx) => {
            if (categories.length > 8 && idx % 2 !== 0 && idx !== categories.length - 1) return null;
            return (
              <text key={cat} x={xAt(idx)} y={202} textAnchor="middle" className="stg-svg-axis">
                {trimLabel(cat, 6)}
              </text>
            );
          })}
        </svg>
      </div>
    );
  }

  const primary = visibleSeries[0];
  const rawItems = primary
    ? categories.map((label, idx) => ({ label, idx, value: Math.max(0, primary.values[idx] ?? 0) })).filter(it => it.value > 0)
    : [];
  const total = rawItems.reduce((sum, it) => sum + it.value, 0);
  if (total <= 0) return null;
  const slices = rawItems.map((it, i) => ({
    ...it, pct: (it.value / total) * 100, color: CHART_PALETTE[i % CHART_PALETTE.length]!,
  }));
  const r = 64;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  return (
    <div className="stg-donut-layout">
      <svg viewBox="0 0 180 180" className="stg-donut-svg" role="img" aria-label={card.title}>
        {slices.map(sl => {
          const len = (sl.pct / 100) * circ;
          const dashOffset = -offset;
          offset += len;
          return (
            <circle
              key={sl.label} cx="90" cy="90" r={r} fill="none"
              stroke={sl.color} strokeWidth={activeIdx === sl.idx ? 22 : 18}
              strokeDasharray={`${Math.max(1, len - 1.5)} ${circ}`} strokeDashoffset={dashOffset}
              transform="rotate(-90 90 90)" tabIndex={0}
              onMouseEnter={() => onActiveChange(sl.idx)} onMouseLeave={() => onActiveChange(null)}
              onFocus={() => onActiveChange(sl.idx)} onBlur={() => onActiveChange(null)}
            />
          );
        })}
        <text x="90" y="86" textAnchor="middle" className="stg-donut-center-val tabular">
          {activeIdx !== null ? fmtChartNum(slices.find(s => s.idx === activeIdx)?.value ?? 0) : fmtChartNum(total)}
        </text>
        <text x="90" y="104" textAnchor="middle" className="stg-donut-center-sub">
          {activeIdx !== null
            ? trimLabel(slices.find(s => s.idx === activeIdx)?.label ?? "", 8)
            : (spec.unit ? `总计 (${spec.unit})` : "总计")}
        </text>
      </svg>
      <div className="stg-donut-legend">
        {slices.map(sl => (
          <button
            key={sl.label} type="button"
            className={`stg-donut-row${activeIdx === sl.idx ? " is-active" : ""}`}
            onMouseEnter={() => onActiveChange(sl.idx)} onMouseLeave={() => onActiveChange(null)}
            onFocus={() => onActiveChange(sl.idx)} onBlur={() => onActiveChange(null)}
          >
            <span className="stg-legend-dot" style={{ background: sl.color }} aria-hidden="true" />
            <span className="stg-donut-name">{sl.label}</span>
            <span className="stg-donut-num tabular">{fmtChartNum(sl.value, spec.unit)}</span>
            <span className="stg-donut-pct tabular">{sl.pct.toFixed(1)}%</span>
          </button>
        ))}
      </div>
    </div>
  );
}

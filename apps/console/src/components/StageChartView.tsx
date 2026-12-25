import { useMemo, useState } from "react";
import type { StageCard, StageCardTone } from "@pios/contracts";
import { fmtChartNum, seriesColor, StageChartSvg } from "./StageChartSvg.tsx";

interface StageChartViewProps {
  readonly card: Extract<StageCard, { kind: "chart" }>;
}

function toneClass(tone?: StageCardTone): string {
  if (!tone || tone === "neutral") return "";
  return ` is-tone-${tone}`;
}

function niceUpper(maxVal: number): number {
  if (maxVal <= 0) return 10;
  const pow = 10 ** Math.floor(Math.log10(maxVal));
  const norm = maxVal / pow;
  const step = norm <= 1.2 ? 1.2 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return step * pow;
}

export function StageChartView({ card }: StageChartViewProps) {
  const { spec } = card;
  const categories = spec.categories ?? [];
  const allSeries = spec.series ?? [];
  const metrics = spec.metrics ?? [];
  const [viewMode, setViewMode] = useState<"chart" | "table">("chart");
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(() => new Set());
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const visibleSeries = useMemo(
    () => allSeries.filter(s => !hiddenIds.has(s.id)),
    [allSeries, hiddenIds],
  );

  const toggleSeries = (id: string) => {
    setHiddenIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (allSeries.length - next.size > 1) next.add(id);
      return next;
    });
  };

  const maxLabelLen = useMemo(() => categories.reduce((m, c) => Math.max(m, c.length), 0), [categories]);
  const horizontalBar = spec.chartType === "bar" && (spec.orientation === "horizontal" || categories.length > 6 || maxLabelLen > 8);

  const numericMax = useMemo(() => {
    let hi = 0;
    for (const s of visibleSeries) for (const v of s.values) if (v !== null && v > hi) hi = v;
    return niceUpper(hi);
  }, [visibleSeries]);

  const hoveredCat = activeIdx !== null ? categories[activeIdx] : undefined;

  return (
    <div className="stg-body-stack" data-stage-chart={spec.chartType}>
      {metrics.length > 0 && (
        <div className="stg-metrics-grid" data-stage-chart-metrics="true">
          {metrics.map(item => (
            <div key={item.label} className="stg-metric-item">
              <div className="stg-metric-label">{item.label}</div>
              <div className={`stg-metric-val tabular${toneClass(item.tone)}`}>{item.value}</div>
              {(item.delta || item.note) && (
                <div className="stg-metric-sub tabular">
                  {item.delta && <span className={`stg-metric-delta${toneClass(item.tone)}`}>{item.delta}</span>}
                  {item.note && <span>{item.note}</span>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {spec.chartType !== "metric" && categories.length > 0 && allSeries.length > 0 && (
        <>
          <div className="stg-toolbar">
            <div className="seg-group" role="tablist" aria-label="图表视图切换">
              <button type="button" role="tab" className="seg-btn" aria-selected={viewMode === "chart"} onClick={() => setViewMode("chart")}>
                图表
              </button>
              <button
                type="button" role="tab" className="seg-btn"
                aria-selected={viewMode === "table"} data-stage-chart-table-tab="true"
                onClick={() => setViewMode("table")}
              >
                数据明细
              </button>
            </div>
            {spec.unit && <span className="stg-unit-hint">单位：{spec.unit}</span>}
          </div>

          {viewMode === "chart" && spec.chartType !== "donut" && allSeries.length > 1 && (
            <div className="stg-legend" role="group" aria-label="切换数据系列">
              {allSeries.map((s, idx) => {
                const hidden = hiddenIds.has(s.id);
                return (
                  <button
                    key={s.id} type="button"
                    className={`stg-legend-btn${hidden ? " is-off" : ""}`}
                    aria-pressed={!hidden}
                    onClick={() => toggleSeries(s.id)}
                  >
                    <span className="stg-legend-dot" style={{ background: seriesColor(s, idx) }} aria-hidden="true" />
                    <span>{s.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {viewMode === "chart" && hoveredCat && spec.chartType !== "donut" && (
            <div className="stg-chart-readout tabular" role="status">
              <strong>{hoveredCat}</strong>
              {visibleSeries.map((s, idx) => {
                const v = activeIdx !== null ? s.values[activeIdx] : null;
                return (
                  <span key={s.id} className="stg-readout-item">
                    <span className="stg-legend-dot" style={{ background: seriesColor(s, idx) }} aria-hidden="true" />
                    <span>{s.label}：{v === null || v === undefined ? "—" : fmtChartNum(v, s.unit ?? spec.unit)}</span>
                  </span>
                );
              })}
            </div>
          )}

          {viewMode === "chart" ? (
            <StageChartSvg
              card={card} categories={categories} allSeries={allSeries} visibleSeries={visibleSeries}
              horizontalBar={horizontalBar} numericMax={numericMax} activeIdx={activeIdx} onActiveChange={setActiveIdx}
            />
          ) : (
            <div className="stg-table-region scroller" role="region" tabIndex={0} aria-label={`${card.title}数据明细`}>
              <table className="stg-table" data-stage-chart-data-table="true">
                <thead>
                  <tr>
                    <th scope="col" className="stg-th-sticky">分类</th>
                    {visibleSeries.map(s => (
                      <th key={s.id} scope="col" className="stg-th is-right">{s.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {categories.map((cat, idx) => (
                    <tr key={cat}>
                      <th scope="row" className="stg-row-head">{cat}</th>
                      {visibleSeries.map(s => {
                        const v = s.values[idx];
                        return (
                          <td key={s.id} className="stg-td is-right tabular">
                            {v === null || v === undefined ? "—" : fmtChartNum(v, s.unit ?? spec.unit)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {spec.note && <p className="stg-footnote">{spec.note}</p>}
    </div>
  );
}

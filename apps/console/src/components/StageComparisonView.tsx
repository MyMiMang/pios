import { Fragment, useMemo, useState } from "react";
import type { StageCard, StageCardTone, StageComparisonCell, StageComparisonRow } from "@pios/contracts";

type SortDir = "ascending" | "descending";

interface StageComparisonViewProps {
  readonly card: Extract<StageCard, { kind: "comparison" }>;
  readonly captionId: string;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function readCell(cell: StageComparisonCell | string | undefined): {
  readonly text: string;
  readonly note?: string | undefined;
  readonly tone?: StageCardTone | undefined;
  readonly sortValue?: number | undefined;
} {
  if (!cell) return { text: "—" };
  if (typeof cell === "string") return { text: cell || "—" };
  return { text: cell.text || "—", note: cell.note, tone: cell.tone, sortValue: cell.sortValue };
}

function rowHasDiff(row: StageComparisonRow, colKeys: readonly string[]): boolean {
  if (colKeys.length < 2) return false;
  const first = readCell(row.cells[colKeys[0]!]).text.trim();
  return colKeys.slice(1).some(k => readCell(row.cells[k]).text.trim() !== first);
}

function groupRowsStably(rows: readonly StageComparisonRow[]): readonly StageComparisonRow[] {
  const buckets = new Map<string, StageComparisonRow[]>();
  const ungrouped: StageComparisonRow[] = [];
  for (const row of rows) {
    if (!row.group) { ungrouped.push(row); continue; }
    const list = buckets.get(row.group);
    if (list) list.push(row);
    else buckets.set(row.group, [row]);
  }
  const merged: StageComparisonRow[] = [];
  for (const list of buckets.values()) merged.push(...list);
  merged.push(...ungrouped);
  return merged;
}

function toneClass(tone?: StageCardTone): string {
  if (!tone || tone === "neutral") return "";
  return ` is-tone-${tone}`;
}

export function StageComparisonView({ card, captionId }: StageComparisonViewProps) {
  const { columns, rows, recommendedColumn, verdict } = card.spec;
  const [query, setQuery] = useState("");
  const [diffOnly, setDiffOnly] = useState(false);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("descending");

  const colKeys = useMemo(() => columns.map(c => c.key), [columns]);
  const showDiffToggle = useMemo(() => {
    if (colKeys.length < 2 || rows.length < 2) return false;
    let diffCount = 0;
    for (const r of rows) if (rowHasDiff(r, colKeys)) diffCount += 1;
    return diffCount > 0 && diffCount < rows.length;
  }, [rows, colKeys]);

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = rows.filter(r => {
      if (diffOnly && !rowHasDiff(r, colKeys)) return false;
      if (!q) return true;
      if (r.label.toLowerCase().includes(q) || (r.group && r.group.toLowerCase().includes(q))) return true;
      return colKeys.some(k => {
        const c = readCell(r.cells[k]);
        return c.text.toLowerCase().includes(q) || Boolean(c.note && c.note.toLowerCase().includes(q));
      });
    });
    if (!sortKey) {
      return filtered.some(r => Boolean(r.group)) ? groupRowsStably(filtered) : filtered;
    }
    const factor = sortDir === "ascending" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sortKey === "__label__") return collator.compare(a.label, b.label) * factor;
      const ca = readCell(a.cells[sortKey]);
      const cb = readCell(b.cells[sortKey]);
      if (ca.sortValue !== undefined && cb.sortValue !== undefined && ca.sortValue !== cb.sortValue) {
        return (ca.sortValue - cb.sortValue) * factor;
      }
      return collator.compare(ca.text, cb.text) * factor;
    });
  }, [rows, colKeys, query, diffOnly, sortKey, sortDir]);

  const toggleSort = (key: string) => {
    if (sortKey === key) {
      setSortDir(prev => (prev === "descending" ? "ascending" : "descending"));
    } else {
      setSortKey(key);
      setSortDir(key === "__label__" ? "ascending" : "descending");
    }
  };

  const activeSortLabel = sortKey === "__label__"
    ? "对比项"
    : columns.find(c => c.key === sortKey)?.label ?? "";
  const sortStatus = sortKey
    ? `已按「${activeSortLabel}」${sortDir === "ascending" ? "升序" : "降序"}排列，共 ${visibleRows.length} 项`
    : "";

  const useGroups = !sortKey && visibleRows.some(r => Boolean(r.group));

  return (
    <div className="stg-body-stack" data-stage-comparison="true">
      {(rows.length > 4 || showDiffToggle) && (
        <div className="stg-toolbar">
          <input
            type="search"
            className="text-input stg-search-input"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="筛选对比项或内容…"
            aria-label="筛选对比表"
          />
          {showDiffToggle && (
            <button
              type="button"
              className={`btn btn-sm${diffOnly ? " btn-soft" : " btn-ghost"}`}
              aria-pressed={diffOnly}
              data-stage-diff-toggle="true"
              onClick={() => setDiffOnly(v => !v)}
            >
              仅看差异项
            </button>
          )}
        </div>
      )}

      <div className="stg-table-region scroller" role="region" tabIndex={0} aria-labelledby={captionId}>
        <table className="stg-table" data-stage-comparison-table="true">
          <caption id={captionId} className="sr-only">{card.title}横向对比表</caption>
          <thead>
            <tr>
              <th
                scope="col"
                className="stg-th-sticky"
                aria-sort={sortKey === "__label__" ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="stg-sort-btn"
                  aria-description="可排序"
                  onClick={() => toggleSort("__label__")}
                >
                  <span>对比项</span>
                  <span className="stg-sort-ind" aria-hidden="true">
                    {sortKey === "__label__" ? (sortDir === "ascending" ? "↑" : "↓") : "⇅"}
                  </span>
                </button>
              </th>
              {columns.map(col => {
                const isRec = col.key === recommendedColumn;
                const isSorted = sortKey === col.key;
                const alignCls = col.align === "right" ? " is-right" : col.align === "center" ? " is-center" : "";
                return (
                  <th
                    key={col.key}
                    scope="col"
                    className={`stg-th${alignCls}${isRec ? " is-rec" : ""}${col.emphasis ? " is-emph" : ""}`}
                    aria-sort={isSorted ? sortDir : undefined}
                  >
                    <button
                      type="button"
                      className={`stg-sort-btn${alignCls}`}
                      aria-description="可排序"
                      onClick={() => toggleSort(col.key)}
                    >
                      <span className="stg-col-title">
                        <span>{col.label}</span>
                        {isRec && <span className="stg-rec-mark">推荐</span>}
                      </span>
                      <span className="stg-sort-ind" aria-hidden="true">
                        {isSorted ? (sortDir === "ascending" ? "↑" : "↓") : "⇅"}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={columns.length + 1} className="stg-table-empty">没有符合筛选条件的对比项。</td>
              </tr>
            ) : (
              visibleRows.map((row, idx) => {
                const prevGroup = idx > 0 ? visibleRows[idx - 1]?.group : undefined;
                const showGroupRow = useGroups && row.group && row.group !== prevGroup;
                return (
                  <Fragment key={row.id}>
                    {showGroupRow && (
                      <tr className="stg-group-row">
                        <th scope="colgroup" colSpan={columns.length + 1}>{row.group}</th>
                      </tr>
                    )}
                    <tr>
                      <th scope="row" className="stg-row-head">
                        <span>{row.label}</span>
                        {!useGroups && row.group && <span className="stg-row-group">{row.group}</span>}
                      </th>
                      {columns.map(col => {
                        const cell = readCell(row.cells[col.key]);
                        const isRec = col.key === recommendedColumn;
                        const alignCls = col.align === "right" ? " is-right" : col.align === "center" ? " is-center" : "";
                        return (
                          <td
                            key={col.key}
                            className={`stg-td tabular${alignCls}${isRec ? " is-rec" : ""}${toneClass(cell.tone)}`}
                          >
                            <div className="stg-cell-main">{cell.text}</div>
                            {cell.note && <div className="stg-cell-note">{cell.note}</div>}
                          </td>
                        );
                      })}
                    </tr>
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="sr-only" role="status" aria-live="polite">{sortStatus}</div>

      {verdict && (
        <div className="stg-verdict" data-stage-verdict="true">
          <span className="stg-verdict-label">结论</span>
          <p className="stg-verdict-text">{verdict}</p>
        </div>
      )}
    </div>
  );
}

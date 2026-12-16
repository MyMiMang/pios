import type { DiscoveredModel } from "@pios/contracts";
import { formatCapabilityBadges } from "../api/model-presets.ts";

interface DiscoveredModelsPickerProps {
  readonly models: readonly DiscoveredModel[];
  readonly searchText: string;
  readonly selectedIds: readonly string[];
  readonly totalChosenCount?: number;
  readonly searchInputId?: string;
  readonly onSearchChange: (next: string) => void;
  readonly onToggleId: (id: string) => void;
  readonly onSelectAllFiltered: (filteredIds: readonly string[]) => void;
  readonly onClearAll: () => void;
}

export function DiscoveredModelsPicker({
  models,
  searchText,
  selectedIds,
  totalChosenCount,
  searchInputId,
  onSearchChange,
  onToggleId,
  onSelectAllFiltered,
  onClearAll,
}: DiscoveredModelsPickerProps) {
  const q = searchText.trim().toLowerCase();
  const filtered = q
    ? models.filter(m => m.id.toLowerCase().includes(q) || (m.displayName ?? "").toLowerCase().includes(q))
    : models;
  const shownCount = totalChosenCount ?? selectedIds.length;

  return (
    <div className="discover-box" id={searchInputId ? "api-discovered-models-box" : undefined}>
      <div className="discover-head">
        <search className="discover-search-wrap">
          <input
            id={searchInputId}
            type="search"
            className="text-input discover-search"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={searchText}
            onChange={e => onSearchChange(e.target.value)}
            placeholder="按模型名称或型号筛选…"
          />
        </search>
        <div className="discover-quick-actions">
          <span className="tag tag-accent tabular" id={searchInputId ? "api-selected-count" : undefined}>
            已选 {shownCount} 个
          </span>
          <button
            type="button"
            id={searchInputId ? "btn-api-select-all" : undefined}
            className="btn btn-sm btn-ghost"
            onClick={() => onSelectAllFiltered(filtered.map(m => m.id))}
          >
            全选当前结果
          </button>
          <button
            type="button"
            id={searchInputId ? "btn-api-clear-all" : undefined}
            className="btn btn-sm btn-ghost"
            onClick={onClearAll}
          >
            清空已选
          </button>
        </div>
      </div>

      <div className="discover-list scroller" role="group" aria-label="拉取到的模型列表">
        {filtered.length === 0 ? (
          <div className="discover-empty">没有匹配「{searchText}」的模型，可以清空关键词或在下方手动补充。</div>
        ) : (
          filtered.map(m => {
            const checked = selectedIds.includes(m.id);
            const badges = formatCapabilityBadges(m);
            return (
              <button
                key={m.id}
                type="button"
                className={`discover-row${checked ? " is-selected" : ""}`}
                data-discovered-model={m.id}
                aria-pressed={checked}
                onClick={() => onToggleId(m.id)}
              >
                <span className={`check-box${checked ? " is-checked" : ""}`} aria-hidden="true">
                  {checked ? "✓" : ""}
                </span>
                <div className="discover-row-main">
                  <div className="discover-row-title">
                    <strong>{m.displayName ?? m.id}</strong>
                    {m.displayName && m.displayName !== m.id && (
                      <span className="discover-row-id">{m.id}</span>
                    )}
                  </div>
                  {badges.length > 0 && (
                    <div className="cap-badge-row">
                      {badges.map(b => (
                        <span key={b.label} className={`tag${b.tone === "ok" ? " tag-ok" : " tag-accent"}`}>
                          {b.label}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

import { useMemo, useState } from "react";
import type { ApiChannelKind, DiscoveredModel, ModelDefinition } from "@pios/contracts";
import { channelSupportsFast, formatThinkingLabel } from "../api/catalog.ts";
import { apiConfigurableThinkingLevels } from "../api/model-presets.ts";

interface ApiModelCapabilitiesPanelProps {
  readonly kind: ApiChannelKind;
  readonly selectedIds: readonly string[];
  readonly discoveredMap: ReadonlyMap<string, DiscoveredModel>;
  readonly existingModels?: readonly ModelDefinition[] | undefined;
  readonly existingFastOverrides?: Readonly<Record<string, boolean>> | undefined;
  readonly fastOverrides: Readonly<Record<string, boolean>>;
  readonly thinkingOverrides: Readonly<Record<string, readonly string[]>>;
  readonly disabled: boolean;
  readonly onToggleFast: (modelId: string, nextValue: boolean) => void;
  readonly onToggleThinking: (modelId: string, level: string) => void;
  readonly onResetThinking: (modelId: string) => void;
}

export function ApiModelCapabilitiesPanel({
  kind,
  selectedIds,
  discoveredMap,
  existingModels,
  existingFastOverrides,
  fastOverrides,
  thinkingOverrides,
  disabled,
  onToggleFast,
  onToggleThinking,
  onResetThinking,
}: ApiModelCapabilitiesPanelProps) {
  const [filterText, setFilterText] = useState("");
  const fastCapable = channelSupportsFast(kind);
  const protocolThinkingOptions = apiConfigurableThinkingLevels(kind);

  const existingById = useMemo(() => {
    const map = new Map<string, ModelDefinition>();
    for (const m of existingModels ?? []) map.set(m.id, m);
    return map;
  }, [existingModels]);

  if (selectedIds.length === 0) return null;

  const resolveThinking = (modelId: string): readonly string[] => {
    if (Object.prototype.hasOwnProperty.call(thinkingOverrides, modelId)) {
      return thinkingOverrides[modelId] ?? [];
    }
    return discoveredMap.get(modelId)?.exactThinkingLevels
      ?? existingById.get(modelId)?.capabilities.exactThinkingLevels
      ?? [];
  };

  const resolveFastState = (modelId: string): {
    readonly enabled: boolean;
    readonly sourceLabel: string;
    readonly tone: "ok" | "muted";
  } => {
    if (!fastCapable) return { enabled: false, sourceLabel: "未开启", tone: "muted" };
    const hasDraft = Object.prototype.hasOwnProperty.call(fastOverrides, modelId);
    const hasSaved = Boolean(existingFastOverrides && Object.prototype.hasOwnProperty.call(existingFastOverrides, modelId));
    const discFast = discoveredMap.get(modelId)?.supportsFast === true;
    const prevFast = existingById.get(modelId)?.capabilities.supportsFast === true;
    if (hasDraft) {
      const val = Boolean(fastOverrides[modelId]);
      return { enabled: val, sourceLabel: val ? "手动声明" : "未开启", tone: val ? "ok" : "muted" };
    }
    if (hasSaved) {
      const val = Boolean(existingFastOverrides?.[modelId]);
      return { enabled: val, sourceLabel: val ? "手动声明" : "未开启", tone: val ? "ok" : "muted" };
    }
    if (discFast) return { enabled: true, sourceLabel: "上游支持", tone: "ok" };
    if (prevFast) return { enabled: true, sourceLabel: "手动声明", tone: "ok" };
    return { enabled: false, sourceLabel: "未开启", tone: "muted" };
  };

  const fastCount = fastCapable ? selectedIds.filter(id => resolveFastState(id).enabled).length : 0;
  const customThinkingCount = selectedIds.filter(id => resolveThinking(id).length > 0).length;
  const q = filterText.trim().toLowerCase();
  const visibleIds = q ? selectedIds.filter(id => id.toLowerCase().includes(q)) : selectedIds;

  return (
    <details className="edit-thinking-box" data-edit-thinking-panel="true">
      <summary className="edit-thinking-summary">
        <span>{fastCapable ? "模型能力设置（响应加速与思考档位）" : "思考档位设置（可选）"}</span>
        <span className="edit-cap-summary-tags">
          {fastCapable && (
            <span className={`tag${fastCount > 0 ? " tag-ok" : ""}`} data-edit-fast-count={fastCount}>
              {fastCount > 0 ? `已开启加速 ${fastCount} 个` : "未开启加速"}
            </span>
          )}
          <span className="tag">
            {customThinkingCount > 0 ? `已自定义 ${customThinkingCount} 个` : "默认走标准档位"}
          </span>
        </span>
      </summary>
      <div className="edit-thinking-body">
        {fastCapable && (
          <div className="field-help" data-edit-fast-help="true">
            仅勾选确认支持加速的模型；开启后请求带 service_tier: priority，回执如实显示是否生效。
          </div>
        )}
        <div className="field-help">
          未单独指定时，中转与直连模型默认开放标准思考档位（默认不额外传参，可在聊天栏随时切换）。
        </div>
        {selectedIds.length > 8 && (
          <input
            type="search"
            className="text-input edit-cap-search"
            data-edit-cap-search="true"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={filterText}
            onChange={e => setFilterText(e.target.value)}
            placeholder={`筛选已选模型（共 ${selectedIds.length} 个，如 gpt-5.4）…`}
          />
        )}
        <div className="edit-thinking-list scroller">
          {visibleIds.length === 0 ? (
            <div className="field-help">没有匹配「{filterText.trim()}」的已选模型。</div>
          ) : (
            visibleIds.map(id => {
              const explicit = resolveThinking(id);
              const isCustom = explicit.length > 0;
              const fastState = resolveFastState(id);
              return (
                <div key={id} className="edit-thinking-row" data-edit-thinking-model={id}>
                  <div className="edit-thinking-head">
                    <span className="edit-thinking-id">{id}</span>
                    <div className="edit-thinking-meta">
                      {fastCapable && (
                        <>
                          <button
                            type="button"
                            className={`pill-choice${fastState.enabled ? " is-selected" : ""}`}
                            data-edit-fast-model={id}
                            aria-pressed={fastState.enabled}
                            disabled={disabled}
                            onClick={() => onToggleFast(id, !fastState.enabled)}
                          >
                            ⚡ 支持加速
                          </button>
                          <span
                            className={`tag${fastState.tone === "ok" ? " tag-ok" : ""}`}
                            data-edit-fast-source={id}
                          >
                            {fastState.sourceLabel}
                          </span>
                        </>
                      )}
                      <span className={`tag${isCustom ? " tag-accent" : ""}`}>
                        {isCustom ? "已指定档位" : "标准回退"}
                      </span>
                      {isCustom && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          data-edit-thinking-reset={id}
                          disabled={disabled}
                          onClick={() => onResetThinking(id)}
                        >
                          恢复默认
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="edit-thinking-pills" role="group" aria-label={`${id} 思考档位`}>
                    {protocolThinkingOptions.map(lvl => {
                      const active = explicit.includes(lvl);
                      return (
                        <button
                          key={lvl}
                          type="button"
                          className={`pill-choice${active ? " is-selected" : ""}`}
                          data-edit-thinking-level={`${id}:${lvl}`}
                          aria-pressed={active}
                          disabled={disabled}
                          onClick={() => onToggleThinking(id, lvl)}
                        >
                          {formatThinkingLabel(lvl)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </details>
  );
}

import { useState } from "react";
import type { ChannelDefinition, CliChannelKind, ModelDefinition, ModelRef, RuntimeView } from "@pios/contracts";
import { channelSupportsFast } from "../api/catalog.ts";
import { buildFastOverridesMap, formatCapabilityBadges } from "../api/model-presets.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";

interface CliModelsGridProps {
  readonly kind: CliChannelKind;
  readonly activeChannel: ChannelDefinition;
  readonly probedModels: readonly ModelDefinition[];
  readonly runtimeView: RuntimeView;
  readonly actions: ModelWorkbenchActions;
  readonly disabled: boolean;
  readonly allowedModelKeys?: ReadonlySet<string> | undefined;
  readonly execModelKey?: string | undefined;
  readonly onToggleCompanyModel?: ((provider: string, model: string) => Promise<void>) | undefined;
}

export function CliModelsGrid({
  kind,
  activeChannel,
  probedModels,
  runtimeView,
  actions,
  disabled,
  allowedModelKeys,
  execModelKey,
  onToggleCompanyModel,
}: CliModelsGridProps) {
  const [modelsExpanded, setModelsExpanded] = useState(true);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [fastBusyId, setFastBusyId] = useState<string | null>(null);

  if (probedModels.length === 0) return null;

  const isCodexFastCapable = kind === "codex" && channelSupportsFast(kind);

  const handleEnableAll = async () => {
    const refs: ModelRef[] = probedModels.map(m => ({ provider: activeChannel.id, model: m.id }));
    await actions.enableModelsForCompany(refs);
  };

  const handleToggleFast = async (model: ModelDefinition) => {
    if (!isCodexFastCapable) return;
    const nextFast = !model.capabilities.supportsFast;
    const baseModels = activeChannel.models.length > 0 ? activeChannel.models : probedModels;
    const nextModels = baseModels.map(item => (
      item.id === model.id
        ? { ...item, capabilities: { ...item.capabilities, supportsFast: nextFast } }
        : item
    ));
    const nextFastOverrides = buildFastOverridesMap(
      activeChannel.kind,
      nextModels.map(item => item.id),
      activeChannel.fastOverrides,
      { [model.id]: nextFast },
    );
    const { fastOverrides: _prevOverrides, ...channelRest } = activeChannel;
    const nextChannel: ChannelDefinition = nextFastOverrides
      ? { ...channelRest, models: nextModels, fastOverrides: nextFastOverrides }
      : { ...channelRest, models: nextModels };

    setFastBusyId(model.id);
    try {
      await actions.changeSettings(
        {
          kind: "channel.put",
          expectedRevision: runtimeView.revision,
          channel: nextChannel,
        },
        nextFast ? `已为「${model.id}」开启响应加速声明` : `已关闭「${model.id}」的响应加速声明`,
      );
    } finally {
      setFastBusyId(null);
    }
  };

  return (
    <div className="cli-models-section" data-cli-models={kind}>
      <div className="cli-models-head">
        <button
          type="button"
          className="cli-models-toggle"
          aria-expanded={modelsExpanded}
          onClick={() => setModelsExpanded(v => !v)}
        >
          <span>{modelsExpanded ? "▾" : "▸"} 已同步的真实模型（{probedModels.length}）</span>
        </button>
        {allowedModelKeys && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => void handleEnableAll()}
          >
            全部启用
          </button>
        )}
      </div>

      {modelsExpanded && (
        <>
          {isCodexFastCapable && (
            <div className="field-help" data-cli-fast-hint="codex">
              Codex 模型列表未返回加速标记时，可按模型手动声明「⚡ 支持加速」；实际是否生效以回执为准。
            </div>
          )}
          <div className="cli-model-grid">
            {probedModels.map(m => {
              const badges = formatCapabilityBadges(m.capabilities);
              const key = `${activeChannel.id}\0${m.id}`;
              const enabled = allowedModelKeys?.has(key) ?? false;
              const isExec = execModelKey === key;
              const familyCount = m.family ? Object.keys(m.family.variants).length : 0;

              return (
                <div key={m.id} className="cli-model-pill-card">
                  <div className="cli-model-pill-top">
                    <strong>{m.id}</strong>
                    <div className="cli-model-pill-actions">
                      {isCodexFastCapable && (
                        <button
                          type="button"
                          className={`pill-choice${m.capabilities.supportsFast ? " is-selected" : ""}`}
                          data-cli-model-fast={m.id}
                          aria-pressed={m.capabilities.supportsFast}
                          disabled={disabled || fastBusyId === m.id}
                          onClick={() => void handleToggleFast(m)}
                        >
                          ⚡ 支持加速
                        </button>
                      )}
                      {allowedModelKeys && onToggleCompanyModel && (
                        <button
                          type="button"
                          className={`btn btn-sm ${enabled ? "btn-soft" : "btn-ghost"}`}
                          style={{ height: 24, padding: "0 8px", fontSize: 11.5 }}
                          disabled={isExec || togglingKey === key}
                          onClick={async () => {
                            setTogglingKey(key);
                            try { await onToggleCompanyModel(activeChannel.id, m.id); }
                            finally { setTogglingKey(null); }
                          }}
                        >
                          {isExec ? "派司使用中" : (enabled ? "已启用" : "+ 启用")}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="cap-badge-row">
                    {badges.map(b => (
                      <span key={b.label} className={`tag${b.tone === "ok" ? " tag-ok" : " tag-accent"}`}>
                        {b.label}
                      </span>
                    ))}
                    {familyCount > 0 && <span className="tag">原生变体 {familyCount} 档</span>}
                    {badges.length === 0 && familyCount === 0 && <span className="tag">标准对话</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

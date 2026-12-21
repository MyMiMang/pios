import { useState } from "react";
import type { ModelPick } from "@pios/contracts";
import { findCatalogModel, formatThinkingLabel, type ChannelOption } from "../api/catalog.ts";

interface ModelPickerPopoverProps {
  readonly channels: readonly ChannelOption[];
  readonly current: ModelPick;
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly showSettingsLink?: boolean | undefined;
  readonly onSelect: (next: ModelPick) => void;
  readonly onClose: () => void;
  readonly onOpenSettings?: (() => void) | undefined;
}

export function ModelPickerPopover({
  channels,
  current,
  title = "派司模型与思考",
  subtitle,
  showSettingsLink = true,
  onSelect,
  onClose,
  onOpenSettings,
}: ModelPickerPopoverProps) {
  const [activeChannelId, setActiveChannelId] = useState(current.provider);
  const activeChannel = channels.find(c => c.id === activeChannelId) ?? channels[0] ?? null;
  const currentInfo = findCatalogModel(channels, current.provider, current.model);

  const handleModelClick = (provider: string, modelId: string) => {
    const info = findCatalogModel(channels, provider, modelId);
    const nextThinking = current.thinking && info.model.thinkingLevels.includes(current.thinking)
      ? current.thinking
      : info.model.defaultThinking;
    onSelect({
      provider: info.channel.id,
      model: info.model.id,
      thinking: nextThinking,
      fast: current.fast && info.model.supportsFast,
    });
    onClose();
  };

  const handleThinkingClick = (level: string | null) => {
    onSelect({
      ...current,
      thinking: level,
    });
  };

  const handleFastToggle = () => {
    if (!currentInfo.model.supportsFast) return;
    onSelect({
      ...current,
      fast: !current.fast,
    });
  };

  return (
    <div className="composer-popover" id="gm-model-popover" role="dialog" aria-label="切换派司模型与思考">
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
        <div>
          <strong style={{ fontSize: 14.5 }}>{title}</strong>
          <div style={{ fontSize: 12.5, color: "var(--text-tertiary)", marginTop: 2 }}>
            {subtitle ?? activeChannel?.note ?? "先在「设置 › 模型与连接」里登记渠道并启用模型。"}
          </div>
        </div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>完成</button>
      </div>

      {activeChannel ? (
        <>
          <div className="ch-tabs" role="tablist" aria-label="模型渠道">
            {channels.map(ch => (
              <button
                key={ch.id}
                type="button"
                className="ch-tab"
                role="tab"
                aria-selected={ch.id === activeChannel.id}
                data-ch={ch.id}
                onClick={() => setActiveChannelId(ch.id)}
              >
                {ch.name}
              </button>
            ))}
          </div>

          <div className="model-grid">
            {activeChannel.models.map(m => {
              const isSelected = current.provider === activeChannel.id && current.model === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  className={`model-card${isSelected ? " is-selected" : ""}`}
                  data-model={m.id}
                  onClick={() => handleModelClick(activeChannel.id, m.id)}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <strong style={{ fontSize: 13.5 }}>{m.name}</strong>
                    {isSelected && <span className="tag tag-accent">使用中</span>}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{m.desc}</div>
                </button>
              );
            })}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
              paddingTop: 10,
              borderTop: "1px solid var(--border-hairline)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--text-secondary)" }}>
              <span>思考深度</span>
              {currentInfo.model.thinkingLevels.length > 0 ? (
                <div className="seg-group">
                  {currentInfo.model.thinkingLevels.map(lvl => (
                    <button
                      key={lvl}
                      type="button"
                      className="seg-btn"
                      aria-pressed={current.thinking === lvl}
                      onClick={() => handleThinkingClick(lvl)}
                    >
                      {formatThinkingLabel(lvl)}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="tag">标准默认</span>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--text-secondary)" }}>
              <span>响应加速</span>
              <button
                type="button"
                className="switch-btn"
                role="switch"
                aria-checked={current.fast && currentInfo.model.supportsFast}
                disabled={!currentInfo.model.supportsFast}
                aria-label="切换响应加速"
                onClick={handleFastToggle}
              />
            </div>
          </div>
        </>
      ) : (
        <div className="notice-box">目前还没有已启用的模型，请点右下角「账号设置」添加并开启。</div>
      )}

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, color: "var(--text-tertiary)" }}>
        <span>只对后面的新对话生效，不会改写之前已经聊过的内容。</span>
        {showSettingsLink && onOpenSettings && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenSettings}>账号设置 →</button>
        )}
      </div>
    </div>
  );
}

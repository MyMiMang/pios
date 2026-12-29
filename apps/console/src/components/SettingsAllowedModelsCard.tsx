import { useMemo, useState } from "react";
import type { Company, ModelRef, RoleView, RuntimeView } from "@pios/contracts";
import { channelName, CHANNEL_KIND_LABELS } from "../api/catalog.ts";
import { formatCapabilityBadges } from "../api/model-presets.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

interface SettingsAllowedModelsCardProps {
  readonly runtimeView: RuntimeView;
  readonly company: Company;
  readonly executive: RoleView;
  readonly actions: ModelWorkbenchActions;
}

export function SettingsAllowedModelsCard({
  runtimeView,
  company,
  executive,
  actions,
}: SettingsAllowedModelsCardProps) {
  const [query, setQuery] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const allowedSet = useMemo(
    () => new Set(company.allowedModels.map(m => `${m.provider}\0${m.model}`)),
    [company.allowedModels],
  );
  const execKey = `${executive.profile.modelRoute.provider}\0${executive.profile.modelRoute.model}`;

  const allItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return runtimeView.channels.flatMap(ch =>
      ch.models
        .filter(m => !q || m.id.toLowerCase().includes(q) || ch.id.toLowerCase().includes(q) || ch.title?.toLowerCase().includes(q))
        .map(m => ({ channel: ch, model: m, key: `${ch.id}\0${m.id}` })),
    );
  }, [runtimeView.channels, query]);

  const toggleCompanyModel = async (provider: string, model: string) => {
    const key = `${provider}\0${model}`;
    if (key === execKey) return;
    const exists = allowedSet.has(key);
    const nextModels: ModelRef[] = exists
      ? company.allowedModels.filter(m => !(m.provider === provider && m.model === model))
      : [...company.allowedModels, { provider, model }];
    if (nextModels.length === 0) return;
    setBusyKey(key);
    try {
      await actions.updateAllowedModels(nextModels);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section className="set-card" id="settings-allowed-models-card">
      <div className="set-card-title">
        <span className="set-title-inline">
          <span>已启用的模型</span>
          <SettingHelpTip
            label="已启用模型说明"
            text="开启后，派司和各小组成员才能在聊天和工作中选用对应模型；派司当前正在使用的模型受保护，需先换模型才能停用。"
          />
        </span>
        <span className="tag tag-ok tabular">{company.allowedModels.length} 个已启用</span>
      </div>

      {runtimeView.channels.reduce((n, c) => n + c.models.length, 0) > 6 && (
        <search>
          <input
            type="search"
            className="text-input"
            style={{ width: "100%" }}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="按渠道或模型名快速筛选…"
          />
        </search>
      )}

      {allItems.length === 0 ? (
        <div className="notice-box">暂未找到符合条件的模型。</div>
      ) : (
        <div className="allowed-pool-list scroller">
          {allItems.map(({ channel: ch, model: m, key }) => {
            const enabled = allowedSet.has(key);
            const isExec = key === execKey;
            const badges = formatCapabilityBadges(m.capabilities);
            return (
              <div key={key} className="set-row" data-allowed-model={`${ch.id}:${m.id}`}>
                <div>
                  <div className="saved-channel-title-row">
                    <span className="set-row-name">{channelName(runtimeView, ch.id)} · {m.id}</span>
                    {isExec && <span className="tag tag-accent">派司使用中</span>}
                    {badges.map(b => (
                      <span key={b.label} className={`tag${b.tone === "ok" ? " tag-ok" : " tag-accent"}`}>
                        {b.label}
                      </span>
                    ))}
                  </div>
                  <div className="set-row-desc">{CHANNEL_KIND_LABELS[ch.kind]}</div>
                </div>
                <button
                  type="button"
                  className="switch-btn"
                  role="switch"
                  aria-checked={enabled}
                  disabled={isExec || busyKey !== null}
                  aria-label={`启用或停用 ${channelName(runtimeView, ch.id)} 的 ${m.id}`}
                  onClick={() => void toggleCompanyModel(ch.id, m.id)}
                />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

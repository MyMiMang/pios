import { useMemo, useState } from "react";
import {
  CLI_KINDS, type ChatRouteSettings, type ChatRoutesView, type CliStatus, type Company,
  type ModelRef, type RoleView, type RuntimeView,
} from "@pios/contracts";
import { deriveExecutiveModelCatalog, isCliChannelKind } from "../api/catalog.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { ApiChannelComposer } from "./ApiChannelComposer.tsx";
import { ApiChannelsManager } from "./ApiChannelsManager.tsx";
import { CliToolsSection } from "./CliToolsSection.tsx";
import { ExtChannelsSection } from "./ExtChannelsSection.tsx";
import { SettingsAllowedModelsCard } from "./SettingsAllowedModelsCard.tsx";
import { SettingsChatRoutesCard } from "./SettingsChatRoutesCard.tsx";
import { SettingsProxiesCard } from "./SettingsProxiesCard.tsx";

export type ModelsTopSegment = "models" | "proxies" | "channels";
type ModelsSubTab = "api" | "cli";

interface SettingsModelsPanelProps {
  readonly subTab: ModelsTopSegment;
  readonly onChangeSubTab: (tab: ModelsTopSegment) => void;
  readonly runtimeView: RuntimeView | null;
  readonly cliStatus: CliStatus | null;
  readonly company: Company;
  readonly executive: RoleView;
  readonly actions: ModelWorkbenchActions;
  readonly phase3: Phase3Actions;
  readonly chatRoutes?: ChatRoutesView | null | undefined;
  readonly routesBusy?: boolean | undefined;
  readonly onSaveChatRoutes?: ((next: Pick<ChatRouteSettings, "front" | "brain">) => Promise<boolean>) | undefined;
}

export function SettingsModelsPanel({
  subTab,
  onChangeSubTab,
  runtimeView,
  cliStatus,
  company,
  executive,
  actions,
  phase3,
  chatRoutes = null,
  routesBusy = false,
  onSaveChatRoutes,
}: SettingsModelsPanelProps) {
  const [activeTab, setActiveTab] = useState<ModelsSubTab>("api");
  const [showAddApi, setShowAddApi] = useState(false);

  const allowedModelKeys = useMemo(
    () => new Set(company.allowedModels.map(m => `${m.provider}\0${m.model}`)),
    [company.allowedModels],
  );
  const routeChannels = useMemo(
    () => (runtimeView ? deriveExecutiveModelCatalog(runtimeView, company.allowedModels) : []),
    [runtimeView, company.allowedModels],
  );
  const execModelKey = `${executive.profile.modelRoute.provider}\0${executive.profile.modelRoute.model}`;

  const topHeader = (
    <>
      <div className="models-header-row">
        <div>
          <h1>模型与连接</h1>
          <p className="settings-sub">
            一站管理 API 渠道、官方订阅工具、固定代理与外部通知渠道；所有密钥写入后均不回显。
          </p>
        </div>
      </div>

      <div className="seg-group settings-top-seg" role="tablist" aria-label="模型与连接分类">
        <button
          type="button"
          role="tab"
          className="seg-btn"
          aria-selected={subTab === "models"}
          aria-pressed={subTab === "models"}
          data-models-top-tab="models"
          onClick={() => onChangeSubTab("models")}
        >
          模型与账号
        </button>
        <button
          type="button"
          role="tab"
          className="seg-btn"
          aria-selected={subTab === "proxies"}
          aria-pressed={subTab === "proxies"}
          data-models-top-tab="proxies"
          onClick={() => onChangeSubTab("proxies")}
        >
          固定代理{runtimeView && runtimeView.proxies.length > 0 ? ` (${runtimeView.proxies.length})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          className="seg-btn"
          aria-selected={subTab === "channels"}
          aria-pressed={subTab === "channels"}
          data-models-top-tab="channels"
          onClick={() => onChangeSubTab("channels")}
        >
          外部渠道{phase3.extChannels.length > 0 ? ` (${phase3.extChannels.length})` : ""}
        </button>
      </div>
    </>
  );

  if (subTab === "channels") {
    return (
      <>
        {topHeader}
        <ExtChannelsSection phase3={phase3} proxies={runtimeView?.proxies ?? []} />
      </>
    );
  }

  if (!runtimeView) {
    return (
      <>
        {topHeader}
        <div className="notice-box">正在同步本机模型渠道与代理配置，请稍候片刻…</div>
      </>
    );
  }

  const apiCount = runtimeView.channels.filter(c => !isCliChannelKind(c.kind)).length;
  const readyCliCount = cliStatus ? CLI_KINDS.filter(k => cliStatus[k].installed).length : 0;

  const toggleCompanyModel = async (provider: string, model: string) => {
    const key = `${provider}\0${model}`;
    if (key === execModelKey) return;
    const exists = allowedModelKeys.has(key);
    const nextModels: ModelRef[] = exists
      ? company.allowedModels.filter(m => !(m.provider === provider && m.model === model))
      : [...company.allowedModels, { provider, model }];
    if (nextModels.length === 0) return;
    await actions.updateAllowedModels(nextModels);
  };

  return (
    <>
      {topHeader}

      {subTab === "proxies" ? (
        <SettingsProxiesCard runtimeView={runtimeView} actions={actions} />
      ) : (
        <>
          <div className="models-subtabs" role="tablist" aria-label="模型来源分类">
            <button
              type="button"
              role="tab"
              id="tab-models-api"
              className="models-subtab"
              aria-selected={activeTab === "api"}
              onClick={() => setActiveTab("api")}
            >
              <span>直连 / 自定义 API</span>
              <span className="tag tabular">{apiCount} 个渠道</span>
            </button>
            <button
              type="button"
              role="tab"
              id="tab-models-cli"
              className="models-subtab"
              aria-selected={activeTab === "cli"}
              onClick={() => setActiveTab("cli")}
            >
              <span>官方订阅工具</span>
              <span className={`tag tabular${readyCliCount > 0 ? " tag-ok" : ""}`}>
                {readyCliCount} / 4 已就绪
              </span>
            </button>
          </div>

          {onSaveChatRoutes && (
            <SettingsChatRoutesCard
              channels={routeChannels}
              mainModel={executive.profile.modelRoute}
              routes={chatRoutes}
              busy={routesBusy}
              onSave={onSaveChatRoutes}
            />
          )}

          {activeTab === "api" && (
            <div role="tabpanel" aria-labelledby="tab-models-api" className="models-tabpanel">
              <section className="set-card" id="settings-channels-card">
                <div className="set-card-title">
                  <span>已保存的 API 渠道</span>
                  <button
                    type="button"
                    id="btn-add-channel"
                    className={`btn btn-sm ${showAddApi ? "btn-ghost" : "btn-primary"}`}
                    onClick={() => setShowAddApi(v => !v)}
                  >
                    {showAddApi ? "收起新增面板" : "+ 新增 API 渠道"}
                  </button>
                </div>

                {showAddApi && (
                  <div className="inline-form-box" style={{ padding: 16 }}>
                    <ApiChannelComposer
                      runtimeView={runtimeView}
                      actions={actions}
                      showEnableToggle
                      onSaved={() => setShowAddApi(false)}
                      onCancel={() => setShowAddApi(false)}
                    />
                  </div>
                )}

                <ApiChannelsManager runtimeView={runtimeView} actions={actions} />
              </section>

              <SettingsAllowedModelsCard
                runtimeView={runtimeView}
                company={company}
                executive={executive}
                actions={actions}
              />
            </div>
          )}

          {activeTab === "cli" && (
            <div role="tabpanel" aria-labelledby="tab-models-cli" className="models-tabpanel">
              <CliToolsSection
                runtimeView={runtimeView}
                cliStatus={cliStatus}
                actions={actions}
                allowedModelKeys={allowedModelKeys}
                execModelKey={execModelKey}
                onToggleCompanyModel={toggleCompanyModel}
              />
            </div>
          )}
        </>
      )}
    </>
  );
}

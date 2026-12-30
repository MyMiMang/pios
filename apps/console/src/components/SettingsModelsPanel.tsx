import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  CLI_KINDS, type ChatRoutesView, type CliStatus, type Company,
  type ModelPick, type ModelRef, type RoleView, type RuntimeView,
} from "@pios/contracts";
import { deriveExecutiveModelCatalog, isCliChannelKind } from "../api/catalog.ts";
import type { RemotePeerTransport } from "../api/host-remote.ts";
import type { ChatRoutePatch } from "../state/useCoordinationState.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { ApiChannelComposer } from "./ApiChannelComposer.tsx";
import { ApiChannelsManager } from "./ApiChannelsManager.tsx";
import { CliToolsSection } from "./CliToolsSection.tsx";
import { ExtChannelsSection } from "./ExtChannelsSection.tsx";
import { SettingsAllowedModelsCard } from "./SettingsAllowedModelsCard.tsx";
import { SettingsChatRoutesCard } from "./SettingsChatRoutesCard.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";
import { SettingsProxiesCard } from "./SettingsProxiesCard.tsx";
import { UnifiedAccountQuotaList } from "./UnifiedAccountQuotaList.tsx";

const RemoteAndPeersSection = lazy(() =>
  import("./RemoteAndPeersSection.tsx").then(m => ({ default: m.RemoteAndPeersSection })),
);

export type ModelsTopSegment = "models" | "accounts" | "proxies" | "channels" | "remote";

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
  readonly onSelectMainModel?: ((pick: ModelPick) => void) | undefined;
  readonly onSaveChatRoutes?: ((next: ChatRoutePatch) => Promise<boolean>) | undefined;
  readonly remoteTransport?: RemotePeerTransport | null | undefined;
  readonly isRemoteSession?: boolean | undefined;
  readonly onShowToast?: ((msg: string) => void) | undefined;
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
  onSelectMainModel,
  onSaveChatRoutes,
  remoteTransport = null,
  isRemoteSession = false,
  onShowToast,
}: SettingsModelsPanelProps) {
  const [showAddApi, setShowAddApi] = useState(false);

  const { refreshVoiceConfig } = phase3;
  useEffect(() => {
    if (subTab === "models") void refreshVoiceConfig();
  }, [subTab, refreshVoiceConfig]);

  const handleSaveRoutes = useCallback(async (patch: ChatRoutePatch): Promise<boolean> => {
    if (!onSaveChatRoutes) return false;
    const ok = await onSaveChatRoutes(patch);
    if (ok) void refreshVoiceConfig();
    return ok;
  }, [onSaveChatRoutes, refreshVoiceConfig]);

  const allowedModelKeys = useMemo(
    () => new Set(company.allowedModels.map(m => `${m.provider}\0${m.model}`)),
    [company.allowedModels],
  );
  const routeChannels = useMemo(
    () => (runtimeView ? deriveExecutiveModelCatalog(runtimeView, company.allowedModels) : []),
    [runtimeView, company.allowedModels],
  );
  const execModelKey = `${executive.profile.modelRoute.provider}\0${executive.profile.modelRoute.model}`;
  const readyCliCount = cliStatus ? CLI_KINDS.filter(k => cliStatus[k].installed).length : 0;
  const apiCount = runtimeView ? runtimeView.channels.filter(c => !isCliChannelKind(c.kind)).length : 0;

  const topHeader = (
    <>
      <div className="models-header-row settings-page-head">
        <div>
          <div className="settings-head-row">
            <h1>模型与连接</h1>
            <SettingHelpTip
              label="模型与连接说明"
              text="一站管理主模型分流、API 渠道、官方订阅账号与额度、固定代理与外部通知渠道；所有密钥写入后永不回显。"
            />
          </div>
          <p className="settings-sub">管理模型分流、API 渠道、订阅额度与代理</p>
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
          模型与分流{apiCount > 0 ? ` (${apiCount})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          className="seg-btn"
          aria-selected={subTab === "accounts"}
          aria-pressed={subTab === "accounts"}
          data-models-top-tab="accounts"
          onClick={() => onChangeSubTab("accounts")}
        >
          账号与额度{readyCliCount > 0 ? ` (${readyCliCount}/${CLI_KINDS.length})` : ""}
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
        <button
          type="button"
          role="tab"
          className="seg-btn"
          aria-selected={subTab === "remote"}
          aria-pressed={subTab === "remote"}
          data-models-top-tab="remote"
          onClick={() => onChangeSubTab("remote")}
        >
          远程与互联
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

  if (subTab === "remote") {
    return (
      <>
        {topHeader}
        <Suspense fallback={<div className="notice-box" role="status">正在加载远程与互联设置…</div>}>
          <RemoteAndPeersSection
            remoteTransport={remoteTransport}
            proxies={runtimeView?.proxies ?? []}
            isRemoteSession={isRemoteSession}
            onShowToast={onShowToast}
          />
        </Suspense>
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

      {subTab === "proxies" && (
        <SettingsProxiesCard runtimeView={runtimeView} actions={actions} />
      )}

      {subTab === "accounts" && (
        <div role="tabpanel" className="models-tabpanel" data-models-panel="accounts">
          <UnifiedAccountQuotaList
            runtimeView={runtimeView}
            cliStatus={cliStatus}
            scope="api-only"
            refreshing={actions.quotaRefreshing}
            busyKey={actions.cliBusyKey}
            onRefresh={actions.refreshRuntimeQuota}
          />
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

      {subTab === "models" && (
        <div role="tabpanel" className="models-tabpanel" data-models-panel="models">
          {onSaveChatRoutes && (
            <SettingsChatRoutesCard
              channels={routeChannels}
              mainModel={executive.profile.modelRoute}
              routes={chatRoutes}
              voiceControlStatus={phase3.voiceConfig?.controlModelStatus ?? null}
              busy={routesBusy}
              onSelectMainModel={onSelectMainModel}
              onSave={handleSaveRoutes}
            />
          )}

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
    </>
  );
}

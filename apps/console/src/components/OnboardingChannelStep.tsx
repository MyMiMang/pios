import { useState } from "react";
import type { CliStatus, RuntimeView } from "@pios/contracts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import { ApiChannelComposer } from "./ApiChannelComposer.tsx";
import { CliToolsSection } from "./CliToolsSection.tsx";
import { channelName } from "../api/catalog.ts";
import { SettingsProxiesCard } from "./SettingsProxiesCard.tsx";

type OnboardingSourceTab = "api" | "cli";

interface OnboardingChannelStepProps {
  readonly runtimeView: RuntimeView;
  readonly cliStatus: CliStatus | null;
  readonly readyCount: number;
  readonly actions: ModelWorkbenchActions;
  readonly onFirstModelSaved: (key: string) => void;
}

export function OnboardingChannelStep({
  runtimeView,
  cliStatus,
  readyCount,
  actions,
  onFirstModelSaved,
}: OnboardingChannelStepProps) {
  const [sourceTab, setSourceTab] = useState<OnboardingSourceTab>("api");

  const channelsWithModels = runtimeView.channels.filter(c => c.models.length > 0);

  return (
    <section className="set-card" aria-label="第一步：接入第一个模型来源">
      <div className="set-card-title">
        <span>第一步 · 接入第一个模型来源</span>
        <span className={`tag${readyCount > 0 ? " tag-ok" : " tag-accent"}`}>
          {readyCount > 0 ? `已就绪 ${readyCount} 个模型` : "任选一种方式"}
        </span>
      </div>

      {channelsWithModels.length > 0 && (
        <div className="notice-box ok" data-onboard-ready-summary="true">
          已连通模型来源：
          {channelsWithModels.map(ch => ` ${channelName(runtimeView, ch.id)}（${ch.models.length} 个模型）`).join("；")}
          。你可以继续添加更多来源，或直接滑到第二步开始使用派司。
        </div>
      )}

      <div className="models-subtabs" role="tablist" aria-label="模型接入方式">
        <button
          type="button"
          role="tab"
          id="onboard-tab-api"
          className="models-subtab"
          aria-selected={sourceTab === "api"}
          onClick={() => setSourceTab("api")}
        >
          <span>直连 / 自定义 API</span>
          <span className="tag">预设 · 一键拉模型</span>
        </button>
        <button
          type="button"
          role="tab"
          id="onboard-tab-cli"
          className="models-subtab"
          aria-selected={sourceTab === "cli"}
          onClick={() => setSourceTab("cli")}
        >
          <span>官方订阅工具</span>
          <span className="tag">反重力 · Codex · Claude · OpenCode</span>
        </button>
      </div>

      <SettingsProxiesCard runtimeView={runtimeView} actions={actions} collapsible />

      {sourceTab === "api" && (
        <div role="tabpanel" aria-labelledby="onboard-tab-api">
          <ApiChannelComposer
            runtimeView={runtimeView}
            actions={actions}
            showEnableToggle={false}
            onSaved={info => {
              if (info.firstModelKey) onFirstModelSaved(info.firstModelKey);
            }}
          />
        </div>
      )}

      {sourceTab === "cli" && (
        <div role="tabpanel" aria-labelledby="onboard-tab-cli">
          <CliToolsSection
            runtimeView={runtimeView}
            cliStatus={cliStatus}
            actions={actions}
          />
        </div>
      )}
    </section>
  );
}

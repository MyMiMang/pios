import { useEffect, useMemo } from "react";
import type { CliChannelKind, CliStatus, RuntimeView } from "@pios/contracts";
import { CLI_TOOL_LIST } from "../api/model-presets.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import { CliToolCard } from "./CliToolCard.tsx";

interface CliToolsSectionProps {
  readonly runtimeView: RuntimeView;
  readonly cliStatus: CliStatus | null;
  readonly actions: ModelWorkbenchActions;
  readonly allowedModelKeys?: ReadonlySet<string>;
  readonly execModelKey?: string;
  readonly onToggleCompanyModel?: (provider: string, model: string) => Promise<void>;
}

export function CliToolsSection({
  runtimeView,
  cliStatus,
  actions,
  allowedModelKeys,
  execModelKey,
  onToggleCompanyModel,
}: CliToolsSectionProps) {
  const { refreshCliStatus } = actions;

  useEffect(() => {
    void refreshCliStatus(false);
  }, [refreshCliStatus]);

  const orderedTools = useMemo(() => {
    const rankOf = (kind: CliChannelKind): number => {
      const chIds = new Set(runtimeView.channels.filter(c => c.kind === kind).map(c => c.id));
      if (runtimeView.accounts.some(a => chIds.has(a.channel))) return 0;
      if (cliStatus?.[kind]?.installed) return 1;
      return 2;
    };
    return [...CLI_TOOL_LIST].sort((a, b) => rankOf(a.kind) - rankOf(b.kind));
  }, [runtimeView.channels, runtimeView.accounts, cliStatus]);

  return (
    <div className="cli-section-stack" id="cli-tools-section">
      <p className="cli-section-note">
        各官方订阅账号独立隔离运行，可分别绑定固定代理，互不影响本机其他程序。
      </p>

      {orderedTools.map(meta => (
        <CliToolCard
          key={meta.kind}
          meta={meta}
          status={cliStatus ? cliStatus[meta.kind] : null}
          cliStatus={cliStatus}
          runtimeView={runtimeView}
          actions={actions}
          allowedModelKeys={allowedModelKeys}
          execModelKey={execModelKey}
          onToggleCompanyModel={onToggleCompanyModel}
        />
      ))}
    </div>
  );
}

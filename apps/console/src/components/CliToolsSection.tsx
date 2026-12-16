import { useEffect } from "react";
import type { CliStatus, RuntimeView } from "@pios/contracts";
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

  return (
    <div className="cli-section-stack" id="cli-tools-section">
      <div className="notice-box">
        <strong>每套官方订阅工具都在独立安全目录中运行：</strong>
        安装一次即可按账号完全隔离登录，同一个工具可挂多个账号并分别绑定不同固定代理，绝不影响你电脑上单独打开的编辑器、终端或浏览器。
      </div>

      {CLI_TOOL_LIST.map(meta => (
        <CliToolCard
          key={meta.kind}
          meta={meta}
          status={cliStatus ? cliStatus[meta.kind] : null}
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

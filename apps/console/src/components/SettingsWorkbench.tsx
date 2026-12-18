import { useEffect } from "react";
import {
  PRODUCT_MANIFEST as product, type CliStatus, type Company, type HostDriverStatus,
  type McpExtensionView, type MemoryId, type MemoryPartition, type MemoryView, type PrivateScope,
  type RoleView, type RuntimeView, type SkillSummary, type ToolCapabilities, type ToolPolicy,
  type ToolSwitches,
} from "@pios/contracts";
import type { PrivateScopeOption } from "../api/learning-format.ts";
import type { ConsoleSettings, SettingsTab, ThemePref } from "../api/types.ts";
import { requestFullAccessFocus, subscribeFullAccessFocus } from "../state/full-access-focus.ts";
import { subscribeProxySetup } from "../state/proxy-shortcut.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { HindsightActions } from "../state/useHindsightActions.ts";
import type { ToolsAdminActions } from "../state/useToolsAdminActions.ts";
import { FullAccessBadge } from "./FullAccessBadge.tsx";
import { ArrowLeftIcon, CpuIcon, DbIcon, InfoIcon, MonitorIcon } from "./Icons.tsx";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import { SettingsDesktopPanel } from "./SettingsDesktopPanel.tsx";
import { SettingsMemoryPanel } from "./SettingsMemoryPanel.tsx";
import { SettingsModelsPanel } from "./SettingsModelsPanel.tsx";
import { SettingsToolsPanel } from "./SettingsToolsPanel.tsx";

interface SettingsWorkbenchProps {
  readonly isDemo: boolean;
  readonly activeTab: SettingsTab;
  readonly settings: ConsoleSettings;
  readonly runtimeView: RuntimeView | null;
  readonly cliStatus: CliStatus | null;
  readonly modelActions: ModelWorkbenchActions;
  readonly toolPolicy: ToolPolicy | null;
  readonly toolCapabilities: ToolCapabilities | null;
  readonly hostDriverStatus: HostDriverStatus | null;
  readonly skills: readonly SkillSummary[];
  readonly mcpExtensions: readonly McpExtensionView[];
  readonly policySavingKey: keyof ToolSwitches | null;
  readonly toolsAdmin: ToolsAdminActions;
  readonly hindsight: HindsightActions;
  readonly permissions: PermissionsActions;
  readonly desktop: DesktopActions;
  readonly privateScopes: readonly PrivateScopeOption[];
  readonly memorySyncSeq: number;
  readonly memoryBusyId: string | null;
  readonly company: Company;
  readonly executive: RoleView;
  readonly themePref: ThemePref;
  readonly onSelectTab: (tab: SettingsTab) => void;
  readonly onClose: () => void;
  readonly onToggleSetting: (
    key: keyof Pick<ConsoleSettings,
      "proxyOn" | "builtinBrowser" | "assistantDesktop" | "hostControl"
      | "askBeforeOutbound" | "askBeforeEditFile" | "deptMemoryOn" | "sharedExpOn"
    >
  ) => void;
  readonly onToggleToolSwitch: (key: keyof ToolSwitches) => void;
  readonly onSetTheme: (pref: ThemePref) => void;
  readonly onSearchMemory: (input: {
    readonly query: string;
    readonly layer?: MemoryPartition["layer"];
    readonly scope?: PrivateScope;
    readonly limit?: number;
  }) => Promise<readonly MemoryView[] | null>;
  readonly onPromoteMemory: (input: {
    readonly id: MemoryId;
    readonly expectedRev: number;
    readonly title: string;
    readonly content: string;
  }) => Promise<boolean>;
  readonly onRevokeMemory: (id: MemoryId, expectedRev: number, isPrivateSource?: boolean) => Promise<boolean>;
}

export function SettingsWorkbench({
  isDemo,
  activeTab,
  settings,
  runtimeView,
  cliStatus,
  modelActions,
  toolPolicy,
  toolCapabilities,
  hostDriverStatus,
  skills,
  mcpExtensions,
  policySavingKey,
  toolsAdmin,
  hindsight,
  permissions,
  desktop,
  privateScopes,
  memorySyncSeq,
  memoryBusyId,
  company,
  executive,
  themePref,
  onSelectTab,
  onClose,
  onToggleSetting,
  onToggleToolSwitch,
  onSetTheme,
  onSearchMemory,
  onPromoteMemory,
  onRevokeMemory,
}: SettingsWorkbenchProps) {
  // Download-failure shortcuts live on other tabs; bring the user to the fixed-proxy area.
  useEffect(() => subscribeProxySetup(() => {
    if (activeTab !== "models") onSelectTab("models");
  }), [activeTab, onSelectTab]);

  // A request from the strip below may arrive while another tab is showing.
  useEffect(() => subscribeFullAccessFocus(() => {
    if (activeTab !== "tools") onSelectTab("tools");
  }), [activeTab, onSelectTab]);

  const groups: readonly { readonly id: SettingsTab; readonly label: string; readonly icon: React.ReactNode }[] = [
    { id: "models", label: "模型与账号", icon: <CpuIcon /> },
    { id: "tools", label: "工具与电脑", icon: <MonitorIcon /> },
    { id: "computer", label: "电脑", icon: <MonitorIcon /> },
    { id: "memory", label: "记忆与数据", icon: <DbIcon /> },
    { id: "about", label: "关于 PiOS", icon: <InfoIcon /> },
  ];

  return (
    <section className="settings-shell" id="settings-shell" aria-label="PiOS 设置">
      <nav className="settings-nav scroller" aria-label="设置分组">
        <button type="button" id="btn-settings-back" className="settings-back" onClick={onClose}>
          <ArrowLeftIcon />
          <span>返回聊天</span>
        </button>
        {groups.map(g => (
          <button
            key={g.id}
            type="button"
            className="settings-nav-btn"
            aria-current={activeTab === g.id ? "true" : undefined}
            data-tab={g.id}
            onClick={() => onSelectTab(g.id)}
          >
            {g.icon}
            <span>{g.label}</span>
          </button>
        ))}
      </nav>

      <div className="settings-body scroller" key={activeTab}>
        <div className="settings-inner">
          {activeTab !== "tools" && (
            <div className="fa-strip">
              <FullAccessBadge
                actions={permissions}
                onJump={() => { onSelectTab("tools"); requestFullAccessFocus(); }}
              />
            </div>
          )}
          {activeTab === "models" && (
            <SettingsModelsPanel
              runtimeView={runtimeView}
              cliStatus={cliStatus}
              company={company}
              executive={executive}
              actions={modelActions}
            />
          )}

          {activeTab === "tools" && (
            <SettingsToolsPanel
              desktop={desktop}
              onComputer={() => onSelectTab("computer")}
              isDemo={isDemo}
              settings={settings}
              toolPolicy={toolPolicy}
              toolCapabilities={toolCapabilities}
              hostDriverStatus={hostDriverStatus}
              proxies={runtimeView?.proxies ?? []}
              skills={skills}
              mcpExtensions={mcpExtensions}
              policySavingKey={policySavingKey}
              toolsAdmin={toolsAdmin}
              permissions={permissions}
              onToggleToolSwitch={onToggleToolSwitch}
            />
          )}

          {activeTab === "computer" && (
            <SettingsDesktopPanel
              actions={desktop}
              proxies={runtimeView?.proxies ?? []}
              allowed={permissions.unconfirmed || (!isDemo && !toolPolicy) ? null
                : Boolean(permissions.full?.enabled || settings.assistantDesktop)}
              onTools={() => onSelectTab("tools")}
            />
          )}

          {activeTab === "memory" && (
            <SettingsMemoryPanel
              isDemo={isDemo}
              settings={settings}
              themePref={themePref}
              privateScopes={privateScopes}
              memorySyncSeq={memorySyncSeq}
              memoryBusyId={memoryBusyId}
              hindsight={hindsight}
              proxies={runtimeView?.proxies ?? []}
              allowedModels={company.allowedModels}
              onToggleSetting={k => onToggleSetting(k)}
              onSetTheme={onSetTheme}
              onSearchMemory={onSearchMemory}
              onPromoteMemory={onPromoteMemory}
              onRevokeMemory={onRevokeMemory}
            />
          )}

          {activeTab === "about" && (
            <>
              <div>
                <h1>关于 {product.productName} · {product.zhName}</h1>
                <p className="settings-sub">属于你个人的 AI 公司桌面软件。</p>
              </div>
              <section className="set-card">
                <div className="set-card-title"><span>完全独立，互不干扰</span><span className="tag tag-ok">独立安装</span></div>
                <div className="notice-box ok">
                  <strong>与电脑上原有的旧版桌面助理完全独立：</strong>PiOS（派司）拥有自己单独的安装包、单独的文件和数据目录、单独的账号空间。不管你怎么安装、升级、使用或卸载 PiOS，都绝不会碰到、覆盖或影响电脑上已有的其它助理软件。
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">当前版本</div><div className="set-row-desc">{product.productName}（{product.zhName}） · {product.buildId}</div></div>
                  <span className="tag">独立版</span>
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">独立存储边界</div><div className="set-row-desc">独享独立数据目录与本机私有通道，不导入旧软件聊天记录，也不共享端口。</div></div>
                  <span className="tag tag-ok">已隔离</span>
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">开源组件</div><div className="set-row-desc">语义记忆引擎基于开源 Hindsight 1.3.0。</div></div>
                  <span className="tag">开源</span>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

import { useEffect, useMemo, useState } from "react";
import {
  PRODUCT_MANIFEST as product, type CliStatus, type Company, type HostDriverStatus,
  type McpExtensionView, type MemoryId, type MemoryPartition, type MemoryView, type PiSkillCatalog,
  type PrivateScope, type RoleView, type RuntimeView, type SkillSummary, type ToolCapabilities,
  type ToolPolicy, type ToolSwitches,
} from "@pios/contracts";
import type { PrivateScopeOption } from "../api/learning-format.ts";
import type { JumpTarget } from "../api/permissions-format.ts";
import type { ConsoleSettings, SettingsTab, ThemePref } from "../api/types.ts";
import { requestFullAccessFocus, subscribeFullAccessFocus } from "../state/full-access-focus.ts";
import { subscribeProxySetup } from "../state/proxy-shortcut.ts";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import type { HindsightActions } from "../state/useHindsightActions.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { ToolsAdminActions } from "../state/useToolsAdminActions.ts";
import { FullAccessBadge } from "./FullAccessBadge.tsx";
import {
  ArrowLeftIcon, BookIcon, CpuIcon, DbIcon, GlobeIcon, InfoIcon,
  MonitorIcon, SearchIcon, SlidersIcon, WrenchIcon,
} from "./Icons.tsx";
import { SettingsDesktopPanel } from "./SettingsDesktopPanel.tsx";
import { SettingsGeneralPanel } from "./SettingsGeneralPanel.tsx";
import { SettingsMemoryPanel } from "./SettingsMemoryPanel.tsx";
import { SettingsModelsPanel } from "./SettingsModelsPanel.tsx";
import { SettingsProxiesCard } from "./SettingsProxiesCard.tsx";
import { SettingsSkillsSection } from "./SettingsSkillsSection.tsx";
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
  readonly skillCatalog: PiSkillCatalog | null;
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

interface NavItemDef {
  readonly id: SettingsTab;
  readonly label: string;
  readonly keywords: string;
  readonly icon: React.ReactNode;
}

interface NavGroupDef {
  readonly heading: string;
  readonly items: readonly NavItemDef[];
}

const NAV_GROUPS: readonly NavGroupDef[] = [
  {
    heading: "常规与能力",
    items: [
      { id: "general", label: "常规与权限", keywords: "外观 主题 浅色 深色 权限 完全权限 完整访问 确认 外发 文件 底线", icon: <SlidersIcon /> },
      { id: "tools", label: "工具与本机", keywords: "工具 浏览器 本机 操控 驱动 扩展 mcp 引擎", icon: <WrenchIcon /> },
      { id: "computer", label: "助理电脑", keywords: "电脑 桌面 虚拟 镜像 画面 开机 接管", icon: <MonitorIcon /> },
      { id: "skills", label: "技能库", keywords: "技能 skill.md 导入 /skill 目录 规范 清单 版本 模板", icon: <BookIcon /> },
    ],
  },
  {
    heading: "模型与连接",
    items: [
      { id: "models", label: "模型与账号", keywords: "模型 渠道 账号 api 反重力 antigravity codex claude opencode 额度 切号", icon: <CpuIcon /> },
      { id: "proxies", label: "固定代理", keywords: "代理 proxy 出口 节点 网络", icon: <GlobeIcon /> },
    ],
  },
  {
    heading: "数据与系统",
    items: [
      { id: "memory", label: "记忆与数据", keywords: "记忆 数据 hindsight 语义 检索 脱敏 经验 规矩", icon: <DbIcon /> },
      { id: "about", label: "关于 PiOS", keywords: "关于 版本 隔离 开源 更新", icon: <InfoIcon /> },
    ],
  },
];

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
  skillCatalog,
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
  const [navQuery, setNavQuery] = useState("");

  useEffect(() => subscribeProxySetup(() => {
    if (activeTab !== "proxies") onSelectTab("proxies");
  }), [activeTab, onSelectTab]);

  useEffect(() => subscribeFullAccessFocus(() => {
    if (activeTab !== "general") onSelectTab("general");
  }), [activeTab, onSelectTab]);

  const filteredGroups = useMemo(() => {
    const q = navQuery.trim().toLowerCase();
    if (!q) return NAV_GROUPS;
    return NAV_GROUPS
      .map(group => ({
        ...group,
        items: group.items.filter(
          item => item.label.toLowerCase().includes(q)
            || item.keywords.toLowerCase().includes(q)
            || group.heading.toLowerCase().includes(q),
        ),
      }))
      .filter(group => group.items.length > 0);
  }, [navQuery]);

  const handleNavigateTools = (target: JumpTarget) => {
    onSelectTab("tools");
    window.setTimeout(() => {
      const el = target === "driver"
        ? document.getElementById("host-driver-panel")
        : document.querySelector("[data-engine-capabilities]");
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" });
    }, 80);
  };

  return (
    <section className="settings-shell" id="settings-shell" aria-label="PiOS 设置">
      <nav className="settings-nav scroller" aria-label="设置分组">
        <div className="settings-nav-top-mobile">
          <button type="button" id="btn-settings-back" className="settings-back" onClick={onClose}>
            <ArrowLeftIcon />
            <span>返回应用</span>
          </button>
          <search className="settings-search-box">
            <SearchIcon />
            <input
              type="search"
              id="settings-nav-search"
              className="settings-search-input"
              value={navQuery}
              onChange={e => setNavQuery(e.target.value)}
              placeholder="搜索设置…"
              aria-label="搜索设置"
            />
            {navQuery && (
              <button
                type="button"
                className="settings-search-clear"
                aria-label="清空搜索"
                onClick={() => setNavQuery("")}
              >
                ×
              </button>
            )}
          </search>
        </div>

        <div className="settings-nav-scroll">
          {filteredGroups.length === 0 ? (
            <div className="settings-nav-empty">没有找到匹配的设置项</div>
          ) : (
            filteredGroups.map(group => (
              <div key={group.heading} className="settings-nav-group">
                <div className="settings-nav-group-label">{group.heading}</div>
                {group.items.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    className="settings-nav-btn"
                    aria-current={activeTab === item.id ? "true" : undefined}
                    data-tab={item.id}
                    onClick={() => onSelectTab(item.id)}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
      </nav>

      <div className="settings-body scroller" key={activeTab}>
        <div className="settings-inner">
          {activeTab !== "general" && (
            <div className="fa-strip">
              <FullAccessBadge
                actions={permissions}
                onJump={() => { onSelectTab("general"); requestFullAccessFocus(); }}
              />
            </div>
          )}

          {activeTab === "general" && (
            <SettingsGeneralPanel
              isDemo={isDemo}
              settings={settings}
              toolPolicy={toolPolicy}
              policySavingKey={policySavingKey}
              permissions={permissions}
              themePref={themePref}
              onSetTheme={onSetTheme}
              onToggleToolSwitch={onToggleToolSwitch}
              onNavigateTools={handleNavigateTools}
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
              mcpExtensions={mcpExtensions}
              policySavingKey={policySavingKey}
              toolsAdmin={toolsAdmin}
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

          {activeTab === "skills" && (
            <>
              <div>
                <h1>技能库</h1>
                <p className="settings-sub">支持标准 SKILL.md 技能与版本管理；派司和小组会自动识别按需调用，也可以在聊天里直接输入 /skill:技能名 触发。</p>
              </div>
              <SettingsSkillsSection
                skills={skills}
                skillCatalog={skillCatalog}
                busyKey={toolsAdmin.busyKey}
                onGetSkill={toolsAdmin.getSkillDetail}
                onPublishSkill={toolsAdmin.publishSkill}
                onImportSkill={toolsAdmin.importSkill}
                onRefreshCatalog={toolsAdmin.refreshSkillCatalog}
              />
            </>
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

          {activeTab === "proxies" && (
            <>
              <div>
                <h1>固定代理</h1>
                <p className="settings-sub">登记固定出口代理节点，可单独绑定到模型账号、组件下载或助理电脑镜像下载；代理离线时绝不偷偷直连。</p>
              </div>
              {runtimeView ? (
                <SettingsProxiesCard runtimeView={runtimeView} actions={modelActions} />
              ) : (
                <div className="notice-box">正在读取固定代理配置，请稍候片刻…</div>
              )}
            </>
          )}

          {activeTab === "memory" && (
            <SettingsMemoryPanel
              isDemo={isDemo}
              settings={settings}
              privateScopes={privateScopes}
              memorySyncSeq={memorySyncSeq}
              memoryBusyId={memoryBusyId}
              hindsight={hindsight}
              proxies={runtimeView?.proxies ?? []}
              allowedModels={company.allowedModels}
              onToggleSetting={k => onToggleSetting(k)}
              onSearchMemory={onSearchMemory}
              onPromoteMemory={onPromoteMemory}
              onRevokeMemory={onRevokeMemory}
            />
          )}

          {activeTab === "about" && (
            <>
              <div>
                <h1>关于 {product.productName} · {product.zhName}</h1>
                <p className="settings-sub">属于你个人的 AI 桌面协作空间，独立安装、互不干扰。</p>
              </div>
              <section className="set-card">
                <div className="set-card-title"><span>独立物理隔离与版本说明</span><span className="tag tag-ok">独立版</span></div>
                <div className="set-row">
                  <div>
                    <div className="set-row-name">当前版本</div>
                    <div className="set-row-desc">{product.productName}（{product.zhName}） · {product.buildId}</div>
                  </div>
                  <span className="tag">本地运行</span>
                </div>
                <div className="set-row">
                  <div>
                    <div className="set-row-name">独立存储边界</div>
                    <div className="set-row-desc">拥有独立安装包、数据目录、账号空间与私有通道，不触碰、不覆盖电脑上其它助理软件。</div>
                  </div>
                  <span className="tag tag-ok">已隔离</span>
                </div>
                <div className="set-row">
                  <div>
                    <div className="set-row-name">自动更新</div>
                    <div className="set-row-desc">默认不启用后台静默自动更新，版本变更完全由你本人决定。</div>
                  </div>
                  <span className="tag">已禁用</span>
                </div>
                <div className="set-row">
                  <div>
                    <div className="set-row-name">开源组件</div>
                    <div className="set-row-desc">Agent 底座基于开源 Pi SDK（@earendil-works/pi-coding-agent），语义记忆引擎基于开源 Hindsight 1.3.0。</div>
                  </div>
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

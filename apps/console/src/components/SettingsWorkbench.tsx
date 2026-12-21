import { useEffect, useMemo, useState } from "react";
import {
  PRODUCT_MANIFEST as product, type CliStatus, type Company, type DepartmentView,
  type HostDriverStatus, type McpExtensionView, type MemoryId, type MemoryPartition,
  type MemoryView, type PiSkillCatalog, type PrivateScope, type RoleView, type RuntimeView,
  type SkillSummary, type ToolCapabilities, type ToolPolicy, type ToolSwitches,
} from "@pios/contracts";
import type { PrivateScopeOption } from "../api/learning-format.ts";
import type { JumpTarget } from "../api/permissions-format.ts";
import type { ConsoleSettings, SettingsTab, ThemePref } from "../api/types.ts";
import { requestFullAccessFocus, subscribeFullAccessFocus } from "../state/full-access-focus.ts";
import { subscribeProxySetup } from "../state/proxy-shortcut.ts";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import type { CoordinationActions } from "../state/useCoordinationState.ts";
import type { HindsightActions } from "../state/useHindsightActions.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSettingsActions } from "../state/usePiSettingsActions.ts";
import type { ToolsAdminActions } from "../state/useToolsAdminActions.ts";
import { FullAccessBadge } from "./FullAccessBadge.tsx";
import {
  ArrowLeftIcon, BookIcon, CpuIcon, DbIcon, InfoIcon,
  SearchIcon, SlidersIcon, WrenchIcon,
} from "./Icons.tsx";
import { PromptTemplatesSection } from "./PromptTemplatesSection.tsx";
import { SettingsGeneralPanel } from "./SettingsGeneralPanel.tsx";
import { SettingsMemoryPanel } from "./SettingsMemoryPanel.tsx";
import { SettingsModelsPanel, type ModelsTopSegment } from "./SettingsModelsPanel.tsx";
import { SettingsSkillsSection } from "./SettingsSkillsSection.tsx";
import { SettingsToolsPanel, type ToolsSubTab } from "./SettingsToolsPanel.tsx";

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
  readonly piSettings: PiSettingsActions;
  readonly phase3: Phase3Actions;
  readonly coordination?: CoordinationActions | undefined;
  readonly departments: readonly DepartmentView[];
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

type PrimarySettingsTab = "general" | "models" | "tools" | "skills" | "memory" | "about";

interface NavItemDef {
  readonly id: PrimarySettingsTab;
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
    heading: "应用",
    items: [
      { id: "general", label: "常规", keywords: "外观 主题 浅色 深色 工作目录 workspace 权限 完全权限 完整访问 能力 浏览器 助理电脑 本机操控 确认 外发 文件 定时任务 定时 例行 routine 语音 朗读 识别 tts stt", icon: <SlidersIcon /> },
      { id: "models", label: "模型与连接", keywords: "模型 渠道 账号 api 反重力 antigravity codex claude opencode 额度 切号 固定代理 代理 proxy 出口 节点 外部渠道 飞书 telegram webhook 通知", icon: <CpuIcon /> },
      { id: "tools", label: "工具与电脑", keywords: "助理电脑 桌面 镜像 画面 开机 接管 文件互传 本机 操控 驱动 macos 辅助功能 屏幕录制 外部扩展 mcp stdio http 密码箱 保险箱 独立邮箱 邮箱 账号 vault mail", icon: <WrenchIcon /> },
      { id: "skills", label: "技能与模板", keywords: "技能 skill.md 文件夹 zip 导入 /skill 目录 提示词 模板 prompt 规范 清单", icon: <BookIcon /> },
      { id: "memory", label: "记忆与数据", keywords: "记忆 数据 hindsight 语义 检索 脱敏 经验 规矩 镜像 向量 模型", icon: <DbIcon /> },
    ],
  },
  {
    heading: "系统",
    items: [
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
  piSettings,
  phase3,
  coordination,
  departments,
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
  const [modelsSubTab, setModelsSubTab] = useState<ModelsTopSegment>(
    activeTab === "proxies" ? "proxies" : "models",
  );
  const [toolsSubTab, setToolsSubTab] = useState<ToolsSubTab>(
    activeTab === "computer" ? "computer" : "computer",
  );
  const [skillsSubTab, setSkillsSubTab] = useState<"skills" | "prompts">("skills");

  // Backward-compatible routing for internal jumps to "proxies" or "computer".
  const effectiveTab: PrimarySettingsTab = activeTab === "proxies"
    ? "models"
    : activeTab === "computer"
      ? "tools"
      : activeTab;
  const effectiveModelsSub: ModelsTopSegment = activeTab === "proxies" ? "proxies" : modelsSubTab;
  const effectiveToolsSub: ToolsSubTab = activeTab === "computer" ? "computer" : toolsSubTab;

  useEffect(() => {
    if (activeTab === "proxies") {
      setModelsSubTab("proxies");
      onSelectTab("models");
    } else if (activeTab === "computer") {
      setToolsSubTab("computer");
      onSelectTab("tools");
    }
  }, [activeTab, onSelectTab]);

  useEffect(() => subscribeProxySetup(() => {
    setModelsSubTab("proxies");
    if (activeTab !== "models") onSelectTab("models");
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

  const roleOptions = useMemo(
    () => departments
      .filter(d => d.lifecycle !== "archived")
      .flatMap(d => [d.head, ...d.specialists])
      .filter(r => r.status === "active")
      .map(r => {
        const dept = departments.find(d => d.id === r.departmentId);
        return {
          id: r.id,
          label: dept ? `${dept.name} · ${r.profile.title}` : r.profile.title,
        };
      }),
    [departments],
  );

  const handleNavigateTools = (target: JumpTarget) => {
    setToolsSubTab(target === "driver" ? "host" : "computer");
    onSelectTab("tools");
    window.setTimeout(() => {
      const el = target === "driver"
        ? document.getElementById("host-driver-panel")
        : document.querySelector("[data-engine-capabilities], [data-tools-panel]");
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
                    aria-current={effectiveTab === item.id ? "true" : undefined}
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

      <div className="settings-body scroller" key={effectiveTab}>
        <div className="settings-inner">
          {effectiveTab !== "general" && (
            <div className="fa-strip">
              <FullAccessBadge
                actions={permissions}
                onJump={() => { onSelectTab("general"); requestFullAccessFocus(); }}
              />
            </div>
          )}

          {effectiveTab === "general" && (
            <SettingsGeneralPanel
              isDemo={isDemo}
              settings={settings}
              toolPolicy={toolPolicy}
              policySavingKey={policySavingKey}
              permissions={permissions}
              piSettings={piSettings}
              phase3={phase3}
              roleOptions={roleOptions}
              proxies={runtimeView?.proxies ?? []}
              themePref={themePref}
              onSetTheme={onSetTheme}
              onToggleToolSwitch={onToggleToolSwitch}
              onNavigateTools={handleNavigateTools}
            />
          )}

          {effectiveTab === "models" && (
            <SettingsModelsPanel
              subTab={effectiveModelsSub}
              onChangeSubTab={setModelsSubTab}
              runtimeView={runtimeView}
              cliStatus={cliStatus}
              company={company}
              executive={executive}
              actions={modelActions}
              phase3={phase3}
              chatRoutes={coordination?.chatRoutes ?? null}
              routesBusy={Boolean(coordination?.routesBusy)}
              onSaveChatRoutes={coordination?.saveChatRoutes}
            />
          )}

          {effectiveTab === "tools" && (
            <SettingsToolsPanel
              subTab={effectiveToolsSub}
              onChangeSubTab={setToolsSubTab}
              isDemo={isDemo}
              desktop={desktop}
              toolPolicy={toolPolicy}
              toolCapabilities={toolCapabilities}
              hostDriverStatus={hostDriverStatus}
              proxies={runtimeView?.proxies ?? []}
              mcpExtensions={mcpExtensions}
              toolsAdmin={toolsAdmin}
              piSettings={piSettings}
              phase3={phase3}
            />
          )}

          {effectiveTab === "skills" && (
            <>
              <div>
                <h1>技能与模板</h1>
                <p className="settings-sub">导入标准 SKILL.md 技能包或整理常用 /快捷模板，派司与小组会自动按需选用。</p>
              </div>
              <div className="seg-group settings-top-seg" role="tablist" aria-label="技能与模板分类">
                <button
                  type="button"
                  role="tab"
                  className="seg-btn"
                  aria-selected={skillsSubTab === "skills"}
                  aria-pressed={skillsSubTab === "skills"}
                  data-skills-subtab="skills"
                  onClick={() => setSkillsSubTab("skills")}
                >
                  技能库
                </button>
                <button
                  type="button"
                  role="tab"
                  className="seg-btn"
                  aria-selected={skillsSubTab === "prompts"}
                  aria-pressed={skillsSubTab === "prompts"}
                  data-skills-subtab="prompts"
                  onClick={() => setSkillsSubTab("prompts")}
                >
                  提示词模板
                </button>
              </div>
              {skillsSubTab === "skills" ? (
                <SettingsSkillsSection
                  skills={skills}
                  skillCatalog={skillCatalog}
                  busyKey={piSettings.skillExtraBusyKey ?? toolsAdmin.busyKey}
                  onGetSkill={toolsAdmin.getSkillDetail}
                  onPublishSkill={toolsAdmin.publishSkill}
                  onImportSkill={toolsAdmin.importSkill}
                  onImportBundle={piSettings.importSkillBundle}
                  onImportZip={piSettings.importSkillZip}
                  onListSkillFiles={piSettings.listSkillFiles}
                  onReadSkillFile={piSettings.readSkillFile}
                  onRemoveDirectorySkill={piSettings.removeDirectorySkill}
                  onRefreshCatalog={toolsAdmin.refreshSkillCatalog}
                />
              ) : (
                <PromptTemplatesSection
                  prompts={piSettings.prompts}
                  busyKey={piSettings.promptBusyKey}
                  onRefresh={piSettings.refreshPrompts}
                  onSave={piSettings.savePrompt}
                  onRemove={piSettings.removePrompt}
                />
              )}
            </>
          )}

          {effectiveTab === "memory" && (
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

          {effectiveTab === "about" && (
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

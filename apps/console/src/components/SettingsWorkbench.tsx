import { useEffect, useMemo, useState } from "react";
import {
  PRODUCT_MANIFEST as product, type CliStatus, type Company, type DepartmentId,
  type DepartmentMemoryView, type DepartmentView, type HostDriverStatus, type McpExtensionView,
  type MemoryId, type MemoryPartition, type MemoryView, type ModelPick, type PiSkillCatalog,
  type PrivateScope, type RoleId, type RoleView, type RuntimeView, type SkillSummary, type ToolCapabilities,
  type ToolPolicy, type ToolSwitches,
} from "@pios/contracts";
import type { PrivateScopeOption } from "../api/learning-format.ts";
import type { RemotePeerTransport } from "../api/host-remote.ts";
import type { JumpTarget } from "../api/permissions-format.ts";
import { detectConsolePlatform } from "../api/platform.ts";
import type { RemoteWebSession } from "../api/remote-web-client.ts";
import type { ConsoleSettings, SettingsTab, ThemePref } from "../api/types.ts";
import { searchSettingsIndex, type SettingsSearchEntry } from "../api/settings-search.ts";
import { scrollToSettingsAnchor } from "../api/voice-control.ts";
import { requestFullAccessFocus, subscribeFullAccessFocus } from "../state/full-access-focus.ts";
import { subscribeProxySetup } from "../state/proxy-shortcut.ts";
import type { CoordinationActions } from "../state/useCoordinationState.ts";
import type { DesktopActions } from "../state/useDesktopActions.ts";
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
import { SettingHelpTip } from "./SettingHelpTip.tsx";
import { SettingsGeneralPanel, type GeneralSubTab } from "./SettingsGeneralPanel.tsx";
import { SettingsMemoryPanel } from "./SettingsMemoryPanel.tsx";
import { SettingsModelsPanel, type ModelsTopSegment } from "./SettingsModelsPanel.tsx";
import { SettingsSkillsSection } from "./SettingsSkillsSection.tsx";
import { SettingsToolsPanel, type ToolsSubTab } from "./SettingsToolsPanel.tsx";

interface SettingsWorkbenchProps {
  readonly isDemo: boolean;
  readonly activeTab: SettingsTab;
  readonly initialModelsSubTab?: ModelsTopSegment | undefined;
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
  readonly onSelectExecutiveModel?: ((pick: ModelPick) => void) | undefined;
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
  readonly onListDepartmentMemories?: ((input?: {
    readonly departmentId?: DepartmentId;
    readonly query?: string;
    readonly limit?: number;
    readonly includeDisabled?: boolean;
  }) => Promise<readonly DepartmentMemoryView[] | null>) | undefined;
  readonly onRevokeDepartmentMemory?: ((id: MemoryId, departmentId: DepartmentId) => Promise<boolean>) | undefined;
  readonly onOpenArchivedRole?: ((roleId: RoleId) => void) | undefined;
  readonly globalMemoryCount?: number | undefined;
  readonly onOpenMemoryHub?: (() => void) | undefined;
  readonly remoteSession?: RemoteWebSession | null | undefined;
  readonly remoteTransport?: RemotePeerTransport | null | undefined;
  readonly onShowToast?: ((msg: string) => void) | undefined;
}

type PrimarySettingsTab = "general" | "models" | "tools" | "skills" | "memory" | "about";

interface NavItemDef {
  readonly id: PrimarySettingsTab;
  readonly label: string;
  readonly icon: React.ReactNode;
}

interface NavGroupDef {
  readonly heading: string;
  readonly items: readonly NavItemDef[];
}

/* Strictly 6 top-level entries grouped under 4 light Orca-style headings */
const NAV_GROUPS: readonly NavGroupDef[] = [
  {
    heading: "基础",
    items: [{ id: "general", label: "常规", icon: <SlidersIcon /> }],
  },
  {
    heading: "模型与网络",
    items: [{ id: "models", label: "模型与连接", icon: <CpuIcon /> }],
  },
  {
    heading: "环境与能力",
    items: [
      { id: "tools", label: "工具与电脑", icon: <WrenchIcon /> },
      { id: "skills", label: "技能与模板", icon: <BookIcon /> },
    ],
  },
  {
    heading: "数据与系统",
    items: [
      { id: "memory", label: "记忆与数据", icon: <DbIcon /> },
      { id: "about", label: "关于 PiOS", icon: <InfoIcon /> },
    ],
  },
];

export function SettingsWorkbench({
  isDemo,
  activeTab,
  initialModelsSubTab,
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
  onSelectExecutiveModel,
  onToggleSetting,
  onToggleToolSwitch,
  onSetTheme,
  onSearchMemory,
  onPromoteMemory,
  onRevokeMemory,
  onListDepartmentMemories,
  onRevokeDepartmentMemory,
  onOpenArchivedRole,
  globalMemoryCount,
  onOpenMemoryHub,
  remoteSession = null,
  remoteTransport = null,
  onShowToast,
}: SettingsWorkbenchProps) {
  const [navQuery, setNavQuery] = useState("");
  const [generalSubTab, setGeneralSubTab] = useState<GeneralSubTab>("all");
  const [modelsSubTab, setModelsSubTab] = useState<ModelsTopSegment>(
    activeTab === "proxies" ? "proxies" : (initialModelsSubTab ?? "models"),
  );
  const [toolsSubTab, setToolsSubTab] = useState<ToolsSubTab>("computer");
  const [skillsSubTab, setSkillsSubTab] = useState<"skills" | "prompts">("skills");

  const effectiveTab: PrimarySettingsTab = activeTab === "proxies"
    ? "models"
    : activeTab === "computer"
      ? "tools"
      : activeTab;
  const effectiveModelsSub: ModelsTopSegment = activeTab === "proxies" ? "proxies" : modelsSubTab;
  const effectiveToolsSub: ToolsSubTab = activeTab === "computer" ? "computer" : toolsSubTab;

  useEffect(() => {
    if (initialModelsSubTab) setModelsSubTab(initialModelsSubTab);
  }, [initialModelsSubTab]);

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
    setGeneralSubTab("all");
    if (activeTab !== "general") onSelectTab("general");
  }), [activeTab, onSelectTab]);

  const searchHits = useMemo(() => searchSettingsIndex(navQuery), [navQuery]);

  const handleSelectSearchHit = (hit: SettingsSearchEntry) => {
    if (hit.tab === "general") setGeneralSubTab("all");
    if (hit.modelsSubTab) setModelsSubTab(hit.modelsSubTab);
    if (hit.toolsSubTab) setToolsSubTab(hit.toolsSubTab);
    if (hit.skillsSubTab) setSkillsSubTab(hit.skillsSubTab);
    onSelectTab(hit.tab);
    setNavQuery("");
    if (hit.focusFullAccess) requestFullAccessFocus();
    if (hit.anchorSelector) scrollToSettingsAnchor(hit.anchorSelector);
  };

  const handleOpenModelRoutes = () => {
    setModelsSubTab("models");
    onSelectTab("models");
    scrollToSettingsAnchor("#settings-chat-routes-card");
  };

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

  const trimmedQuery = navQuery.trim();
  const consolePlatform = detectConsolePlatform({
    driverEngineKind: (toolsAdmin.hostDriverStatus ?? hostDriverStatus)?.engineKind,
  });

  return (
    <section className="settings-shell" id="settings-shell" aria-label="PiOS 设置">
      <nav className="settings-nav scroller" aria-label="设置分组">
        <div className="settings-nav-top-mobile">
          <button type="button" id="btn-settings-back" className="settings-back" onClick={onClose}>
            <ArrowLeftIcon />
            <span>返回工作台</span>
          </button>
          <search className="settings-search-box">
            <SearchIcon />
            <input
              type="search"
              id="settings-nav-search"
              className="settings-search-input"
              value={navQuery}
              onChange={e => setNavQuery(e.target.value)}
              placeholder="搜索设置、模型、代理…"
              aria-label="搜索设置、模型、代理"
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
          {trimmedQuery ? (
            searchHits.length === 0 ? (
              <div className="settings-nav-empty">没有找到匹配的设置项</div>
            ) : (
              <div className="settings-search-hits" data-settings-search-hits="true">
                {searchHits.map(hit => (
                  <button
                    key={hit.id}
                    type="button"
                    className="settings-hit-btn"
                    data-settings-hit={hit.id}
                    onClick={() => handleSelectSearchHit(hit)}
                  >
                    <span className="settings-hit-title">{hit.title}</span>
                    <span className="settings-hit-path">{hit.pathLabel}</span>
                  </button>
                ))}
              </div>
            )
          ) : (
            NAV_GROUPS.map(group => (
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

        <div className="settings-nav-foot">
          {product.productName} · v{product.buildId} · 独立物理隔离
        </div>
      </nav>

      <div className="settings-body scroller" key={effectiveTab}>
        <div className="settings-inner">
          {remoteSession && (
            <div className="remote-settings-banner" role="status" data-remote-settings-banner="true">
              当前为手机/远程网页连接，完全权限、密码箱、远程配对与模型密钥仅限在电脑桌面端修改。
            </div>
          )}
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
              chatRoutes={coordination?.chatRoutes ?? null}
              allowedModels={company.allowedModels}
              frontModel={coordination?.chatRoutes?.effective.front ?? executive.profile.modelRoute}
              themePref={themePref}
              activeSubTab={generalSubTab}
              onChangeSubTab={setGeneralSubTab}
              onSetTheme={onSetTheme}
              onToggleToolSwitch={onToggleToolSwitch}
              onNavigateTools={handleNavigateTools}
              onOpenExtChannels={() => { setModelsSubTab("channels"); onSelectTab("models"); }}
              onOpenModelRoutes={handleOpenModelRoutes}
              platform={consolePlatform}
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
              onSelectMainModel={onSelectExecutiveModel}
              onSaveChatRoutes={coordination?.saveChatRoutes}
              remoteTransport={remoteTransport}
              isRemoteSession={Boolean(remoteSession)}
              onShowToast={onShowToast}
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
              <div className="settings-page-head">
                <div className="settings-head-row">
                  <h1>技能与模板</h1>
                  <SettingHelpTip
                    label="技能与模板说明"
                    text="导入标准 SKILL.md 技能包或整理常用 /快捷模板，派司与小组会自动按需选用。"
                  />
                </div>
                <p className="settings-sub">管理 SKILL.md 技能包与 / 快捷模板</p>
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
              globalMemoryCount={globalMemoryCount}
              onOpenMemoryHub={onOpenMemoryHub}
              onToggleSetting={k => onToggleSetting(k)}
              onSearchMemory={onSearchMemory}
              onPromoteMemory={onPromoteMemory}
              onRevokeMemory={onRevokeMemory}
              departments={departments}
              onListDepartmentMemories={onListDepartmentMemories}
              onRevokeDepartmentMemory={onRevokeDepartmentMemory}
              onOpenArchivedRole={onOpenArchivedRole}
            />
          )}

          {effectiveTab === "about" && (
            <>
              <div className="settings-page-head">
                <h1>关于 {product.productName} · {product.zhName}</h1>
                <p className="settings-sub">个人 AI 桌面协作空间，独立安装、互不干扰</p>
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
                    <div className="set-row-name">
                      <span>独立存储边界</span>
                      <SettingHelpTip
                        label="独立存储边界说明"
                        text="拥有独立安装包、数据目录、账号空间与私有通道，不触碰、不覆盖电脑上其它助理软件。"
                      />
                    </div>
                    <div className="set-row-desc">独立目录与账号空间，互不干扰</div>
                  </div>
                  <span className="tag tag-ok">已隔离</span>
                </div>
                <div className="set-row">
                  <div>
                    <div className="set-row-name">
                      <span>自动更新</span>
                      <SettingHelpTip
                        label="自动更新说明"
                        text="默认不启用后台静默自动更新，版本变更完全由你本人决定。"
                      />
                    </div>
                    <div className="set-row-desc">不静默升级，版本变更由你决定</div>
                  </div>
                  <span className="tag">已禁用</span>
                </div>
                <div className="set-row">
                  <div>
                    <div className="set-row-name">
                      <span>开源组件</span>
                      <SettingHelpTip
                        label="开源组件说明"
                        text="Agent 底座基于开源 Pi SDK（@earendil-works/pi-coding-agent），语义记忆引擎基于开源 Hindsight 1.3.0。"
                      />
                    </div>
                    <div className="set-row-desc">Pi SDK + Hindsight 1.3.0</div>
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

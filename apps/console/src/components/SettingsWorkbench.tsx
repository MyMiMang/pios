import {
  PRODUCT_MANIFEST as product, type Company, type ModelRef, type RoleView,
  type RuntimeView, type SettingsChange, type ToolPolicy, type ToolSwitches,
} from "@pios/contracts";
import type { ConsoleSettings, SettingsTab, ThemePref } from "../api/types.ts";
import { ArrowLeftIcon, CpuIcon, DbIcon, InfoIcon, MonitorIcon } from "./Icons.tsx";
import { SettingsModelsPanel } from "./SettingsModelsPanel.tsx";

const FALLBACK_CONFLICT_WARNING = "你这台电脑只有一套鼠标和键盘。如果同时开着其它桌面助理软件和 PiOS，建议默认关闭本机操控，避免两款软件争抢鼠标焦点。";

interface SettingsWorkbenchProps {
  readonly isDemo: boolean;
  readonly activeTab: SettingsTab;
  readonly settings: ConsoleSettings;
  readonly runtimeView: RuntimeView | null;
  readonly toolPolicy: ToolPolicy | null;
  readonly policySavingKey: keyof ToolSwitches | null;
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
  readonly onSwitchAgy: (id: string) => void;
  readonly onChangeRuntimeSettings: (change: SettingsChange, successMsg?: string) => Promise<RuntimeView | null>;
  readonly onUpdateAllowedModels: (models: readonly ModelRef[]) => Promise<boolean>;
  readonly onSetTheme: (pref: ThemePref) => void;
}

export function SettingsWorkbench({
  isDemo,
  activeTab,
  settings,
  runtimeView,
  toolPolicy,
  policySavingKey,
  company,
  executive,
  themePref,
  onSelectTab,
  onClose,
  onToggleSetting,
  onToggleToolSwitch,
  onSwitchAgy,
  onChangeRuntimeSettings,
  onUpdateAllowedModels,
  onSetTheme,
}: SettingsWorkbenchProps) {
  const toolSwitchDisabled = (!isDemo && !toolPolicy) || policySavingKey !== null;
  const conflictWarningText = (!isDemo && toolPolicy?.conflictWarning)
    ? toolPolicy.conflictWarning
    : FALLBACK_CONFLICT_WARNING;
  const groups: readonly { readonly id: SettingsTab; readonly label: string; readonly icon: React.ReactNode }[] = [
    { id: "models", label: "模型与账号", icon: <CpuIcon /> },
    { id: "tools", label: "工具与电脑", icon: <MonitorIcon /> },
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

      <div className="settings-body scroller">
        <div className="settings-inner">
          {activeTab === "models" && (
            <SettingsModelsPanel
              isDemo={isDemo}
              settings={settings}
              runtimeView={runtimeView}
              company={company}
              executive={executive}
              onToggleSetting={k => onToggleSetting(k)}
              onSwitchAgy={onSwitchAgy}
              onChangeRuntimeSettings={onChangeRuntimeSettings}
              onUpdateAllowedModels={onUpdateAllowedModels}
            />
          )}

          {activeTab === "tools" && (
            <>
              <div>
                <h1>工具与电脑</h1>
                <p className="settings-sub">决定员工能用哪些工具，以及哪些关键操作必须先问你。</p>
              </div>
              <div className="notice-box" data-tool-safety-note="true">
                即使关闭下方的询问偏好，涉及文件写入、对外发送和设备输入的关键动作仍受单次安全确认保护；打开开关不会自动安装外部驱动，也不会越权放行全部岗位。
              </div>
              <section className="set-card">
                <div className="set-card-title"><span>文件沙箱与技能扩展</span><span className="tag tag-ok">安全保护中</span></div>
                <div className="set-row">
                  <div><div className="set-row-name">文件沙箱</div><div className="set-row-desc">你传进来的文件一律只读副本，做好的成品另存新文件，绝不直接改坏你的原件。</div></div>
                  <span className="tag tag-ok">始终开启</span>
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">常用技能与扩展</div><div className="set-row-desc">员工只能使用获准登记的安全能力，不能自己乱装插件。</div></div>
                  <span className="tag tag-ok">{isDemo ? "已管好" : "受控启用"}</span>
                </div>
              </section>
              <section className="set-card">
                <div className="set-card-title">
                  <span>内置浏览器与助理电脑</span>
                  {policySavingKey && <span className="tag">保存中…</span>}
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">内置浏览器</div><div className="set-row-desc">员工查资料用的独立浏览器，不碰你平时浏览器的登录和记录；你可以随时接手自己点。</div></div>
                  <button
                    type="button"
                    className="switch-btn"
                    role="switch"
                    data-tool-switch="builtinBrowser"
                    aria-checked={settings.builtinBrowser}
                    disabled={toolSwitchDisabled}
                    aria-label="内置浏览器"
                    onClick={() => onToggleToolSwitch("builtinBrowser")}
                  />
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">助理电脑</div><div className="set-row-desc">PiOS 自己独立的虚拟电脑桌面，和其它软件完全分开，不用的时候自动休眠。</div></div>
                  <button
                    type="button"
                    className="switch-btn"
                    role="switch"
                    data-tool-switch="assistantDesktop"
                    aria-checked={settings.assistantDesktop}
                    disabled={toolSwitchDisabled}
                    aria-label="助理电脑"
                    onClick={() => onToggleToolSwitch("assistantDesktop")}
                  />
                </div>
              </section>
              <section className="set-card">
                <div className="set-card-title"><span>本机电脑操控与安全确认</span></div>
                <div className="notice-box warn" data-conflict-warning="true">
                  <strong>同机防冲突提醒：</strong>{conflictWarningText}
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">允许经我点头后操作这台电脑</div><div className="set-row-desc">就算打开，每次动手前也必须经过你单次确认，发现鼠标冲突会立刻停手。</div></div>
                  <button
                    type="button"
                    className="switch-btn"
                    role="switch"
                    data-tool-switch="hostControl"
                    aria-checked={settings.hostControl}
                    disabled={toolSwitchDisabled}
                    aria-label="本机电脑操控"
                    onClick={() => onToggleToolSwitch("hostControl")}
                  />
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">往外发邮件或消息前必须问我</div><div className="set-row-desc">防止任何部门自作主张替你对外发消息。</div></div>
                  <button
                    type="button"
                    className="switch-btn"
                    role="switch"
                    data-tool-switch="askBeforeOutbound"
                    aria-checked={settings.askBeforeOutbound}
                    disabled={toolSwitchDisabled}
                    aria-label="外发前先问我"
                    onClick={() => onToggleToolSwitch("askBeforeOutbound")}
                  />
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">修改原文件前必须问我</div><div className="set-row-desc">默认只输出新文件，真要动你电脑里的原件先征得你同意。</div></div>
                  <button
                    type="button"
                    className="switch-btn"
                    role="switch"
                    data-tool-switch="askBeforeEditFile"
                    aria-checked={settings.askBeforeEditFile}
                    disabled={toolSwitchDisabled}
                    aria-label="改原件前先问我"
                    onClick={() => onToggleToolSwitch("askBeforeEditFile")}
                  />
                </div>
              </section>
            </>
          )}

          {activeTab === "memory" && (
            <>
              <div>
                <h1>记忆与数据</h1>
                <p className="settings-sub">你的习惯、各个部门手头的项目资料和共享经验完全分开放，不会串味也不会乱翻。</p>
              </div>
              {!isDemo && (
                <div className="notice-box">
                  三层记忆分区与规矩持久库将在记忆与成长模块接入后启用；外观颜色切换已立即可用。
                </div>
              )}
              <section className="set-card">
                <div className="set-card-title"><span>三层分开记</span></div>
                <div className="set-row">
                  <div><div className="set-row-name">我的习惯与规矩</div><div className="set-row-desc">你在「成长」里写下的规矩立即生效，删除后彻底作废，不会莫名其妙又冒出来。</div></div>
                  <span className={`tag${isDemo ? " tag-ok" : ""}`}>{isDemo ? "始终生效" : "待成长模块接入"}</span>
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">各部门独立项目记忆</div><div className="set-row-desc">不同部门的资料各自独立存放，互相看不到对方项目的敏感原件。</div></div>
                  <button type="button" className="switch-btn" role="switch" aria-checked={settings.deptMemoryOn} disabled={!isDemo} aria-label="各部门独立记忆" onClick={() => onToggleSetting("deptMemoryOn")} />
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">共享经验库</div><div className="set-row-desc">把好用、去掉具体客户信息的做法整理成通用模板，方便别的部门复用。</div></div>
                  <button type="button" className="switch-btn" role="switch" aria-checked={settings.sharedExpOn} disabled={!isDemo} aria-label="共享经验库" onClick={() => onToggleSetting("sharedExpOn")} />
                </div>
              </section>
              <section className="set-card">
                <div className="set-card-title"><span>外观</span></div>
                <div className="set-row">
                  <div><div className="set-row-name">界面颜色</div><div className="set-row-desc">默认清爽浅色，随时可以切到深色或跟着电脑自动变。</div></div>
                  <div className="seg-group">
                    <button type="button" className="seg-btn" aria-pressed={themePref === "light"} onClick={() => onSetTheme("light")}>浅色</button>
                    <button type="button" className="seg-btn" aria-pressed={themePref === "dark"} onClick={() => onSetTheme("dark")}>深色</button>
                    <button type="button" className="seg-btn" aria-pressed={themePref === "system"} onClick={() => onSetTheme("system")}>跟随系统</button>
                  </div>
                </div>
              </section>
            </>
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
              </section>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

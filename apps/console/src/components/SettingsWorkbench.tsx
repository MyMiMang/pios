import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import type { ConsoleSettings, SettingsTab, ThemePref } from "../api/types.ts";
import { ArrowLeftIcon, CpuIcon, DbIcon, InfoIcon, MonitorIcon } from "./Icons.tsx";

interface SettingsWorkbenchProps {
  readonly activeTab: SettingsTab;
  readonly settings: ConsoleSettings;
  readonly themePref: ThemePref;
  readonly onSelectTab: (tab: SettingsTab) => void;
  readonly onClose: () => void;
  readonly onToggleSetting: (
    key: keyof Pick<ConsoleSettings,
      "proxyOn" | "builtinBrowser" | "assistantDesktop" | "hostControl"
      | "askBeforeOutbound" | "askBeforeEditFile" | "deptMemoryOn" | "sharedExpOn"
    >
  ) => void;
  readonly onSwitchAgy: (id: string) => void;
  readonly onSetTheme: (pref: ThemePref) => void;
}

export function SettingsWorkbench({
  activeTab,
  settings,
  themePref,
  onSelectTab,
  onClose,
  onToggleSetting,
  onSwitchAgy,
  onSetTheme,
}: SettingsWorkbenchProps) {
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
            <>
              <div>
                <h1>模型与账号</h1>
                <p className="settings-sub">管理总经理和各部门能用到的模型渠道，所有登录与账号都保存在 PiOS 自己的独立空间里。</p>
              </div>
              <section className="set-card">
                <div className="set-card-title"><span>直连 API</span><span className="tag tag-ok">已连通</span></div>
                <div className="set-row">
                  <div>
                    <div className="set-row-name">官方与自定义接口</div>
                    <div className="set-row-desc">已配置 Claude Opus 4.6、GPT-5.4、Gemini 2.5 Pro，随时可用。</div>
                  </div>
                  <span className="tag">已就绪</span>
                </div>
              </section>
              <section className="set-card">
                <div className="set-card-title"><span>反重力官方多账号隔离</span><span className="tag tag-accent">互不串联</span></div>
                <div className="notice-box">每个账号都在独立文件夹里登录运行，切换时不会碰你电脑上单独打开的编辑器、终端或其它软件。</div>
                {settings.agyAccounts.map(acc => {
                  const active = settings.agyActive === acc.id;
                  return (
                    <div key={acc.id} className="set-row">
                      <div>
                        <div className="set-row-name">
                          {acc.name}
                          {active && <span className="tag tag-ok" style={{ marginLeft: 6 }}>当前使用</span>}
                        </div>
                        <div className="set-row-desc">{acc.email} · {acc.note}</div>
                      </div>
                      {active ? (
                        <span className="tag">运行中</span>
                      ) : (
                        <button type="button" className="btn btn-sm btn-soft" onClick={() => onSwitchAgy(acc.id)}>
                          切到这个账号
                        </button>
                      )}
                    </div>
                  );
                })}
              </section>
              <section className="set-card">
                <div className="set-card-title"><span>Codex / Claude / OpenCode</span><span className="tag tag-ok">独立隔离</span></div>
                <div className="set-row">
                  <div><div className="set-row-name">Codex</div><div className="set-row-desc">独立环境运行，适合整理表格和复杂比对。</div></div>
                  <span className="tag tag-ok">可用</span>
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">Claude</div><div className="set-row-desc">独立私密配置，只读取当前项目获准的材料。</div></div>
                  <span className="tag tag-ok">可用</span>
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">OpenCode</div><div className="set-row-desc">已关掉自带高危命令，统一受安全规则保护。</div></div>
                  <span className="tag tag-ok">可用</span>
                </div>
              </section>
              <section className="set-card">
                <div className="set-card-title">
                  <span>出口代理</span>
                  <span className={`tag${settings.proxyOn ? " tag-ok" : ""}`}>{settings.proxyOn ? "已开启" : "未开启"}</span>
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">固定出口代理</div><div className="set-row-desc">{settings.proxyText}</div></div>
                  <button
                    type="button"
                    className="switch-btn"
                    role="switch"
                    aria-checked={settings.proxyOn}
                    aria-label="切换固定出口代理"
                    onClick={() => onToggleSetting("proxyOn")}
                  />
                </div>
              </section>
            </>
          )}

          {activeTab === "tools" && (
            <>
              <div>
                <h1>工具与电脑</h1>
                <p className="settings-sub">决定员工能用哪些工具，以及哪些关键操作必须先问你。</p>
              </div>
              <section className="set-card">
                <div className="set-card-title"><span>文件沙箱与技能扩展</span><span className="tag tag-ok">安全保护中</span></div>
                <div className="set-row">
                  <div><div className="set-row-name">文件沙箱</div><div className="set-row-desc">你传进来的文件一律只读副本，做好的成品另存新文件，绝不直接改坏你的原件。</div></div>
                  <span className="tag tag-ok">始终开启</span>
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">常用技能与扩展</div><div className="set-row-desc">已开启文档整理、表格核对等 6 项常用工具；员工不能自己乱装插件。</div></div>
                  <span className="tag">已管好</span>
                </div>
              </section>
              <section className="set-card">
                <div className="set-card-title"><span>内置浏览器与助理电脑</span></div>
                <div className="set-row">
                  <div><div className="set-row-name">内置浏览器</div><div className="set-row-desc">员工查资料用的独立浏览器，不碰你平时浏览器的登录和记录；你可以随时接手自己点。</div></div>
                  <button type="button" className="switch-btn" role="switch" aria-checked={settings.builtinBrowser} aria-label="内置浏览器" onClick={() => onToggleSetting("builtinBrowser")} />
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">助理电脑</div><div className="set-row-desc">PiOS 自己独立的虚拟电脑桌面，和其它软件完全分开，不用的时候自动休眠。</div></div>
                  <button type="button" className="switch-btn" role="switch" aria-checked={settings.assistantDesktop} aria-label="助理电脑" onClick={() => onToggleSetting("assistantDesktop")} />
                </div>
              </section>
              <section className="set-card">
                <div className="set-card-title"><span>本机电脑操控与安全确认</span></div>
                <div className="notice-box warn">
                  <strong>同机防冲突提醒：</strong>你这台电脑只有一套鼠标和键盘。如果同时开着其它桌面助理软件和 PiOS，建议默认关闭本机操控，避免两款软件争抢鼠标焦点，平时用上面的内置浏览器或助理电脑就够了。
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">允许经我点头后操作这台电脑</div><div className="set-row-desc">就算打开，每次动手前也必须经过你单次确认，发现鼠标冲突会立刻停手。</div></div>
                  <button type="button" className="switch-btn" role="switch" aria-checked={settings.hostControl} aria-label="本机电脑操控" onClick={() => onToggleSetting("hostControl")} />
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">往外发邮件或消息前必须问我</div><div className="set-row-desc">防止任何部门自作主张替你对外发消息。</div></div>
                  <button type="button" className="switch-btn" role="switch" aria-checked={settings.askBeforeOutbound} aria-label="外发前先问我" onClick={() => onToggleSetting("askBeforeOutbound")} />
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">修改原文件前必须问我</div><div className="set-row-desc">默认只输出新文件，真要动你电脑里的原件先征得你同意。</div></div>
                  <button type="button" className="switch-btn" role="switch" aria-checked={settings.askBeforeEditFile} aria-label="改原件前先问我" onClick={() => onToggleSetting("askBeforeEditFile")} />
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
              <section className="set-card">
                <div className="set-card-title"><span>三层分开记</span></div>
                <div className="set-row">
                  <div><div className="set-row-name">我的习惯与规矩</div><div className="set-row-desc">你在「成长」里写下的规矩立即生效，删除后彻底作废，不会莫名其妙又冒出来。</div></div>
                  <span className="tag tag-ok">始终生效</span>
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">各部门独立项目记忆</div><div className="set-row-desc">发布部和运营部的资料各自独立存放，互相看不到对方项目的敏感原件。</div></div>
                  <button type="button" className="switch-btn" role="switch" aria-checked={settings.deptMemoryOn} aria-label="各部门独立记忆" onClick={() => onToggleSetting("deptMemoryOn")} />
                </div>
                <div className="set-row">
                  <div><div className="set-row-name">共享经验库</div><div className="set-row-desc">把好用、去掉具体客户信息的做法整理成通用模板，方便别的部门复用。</div></div>
                  <button type="button" className="switch-btn" role="switch" aria-checked={settings.sharedExpOn} aria-label="共享经验库" onClick={() => onToggleSetting("sharedExpOn")} />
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

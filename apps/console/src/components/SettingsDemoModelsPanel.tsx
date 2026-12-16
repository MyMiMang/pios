import type { ConsoleSettings } from "../api/types.ts";

interface SettingsDemoModelsPanelProps {
  readonly settings: ConsoleSettings;
  readonly onToggleSetting: (key: "proxyOn") => void;
  readonly onSwitchAgy: (id: string) => void;
}

export function SettingsDemoModelsPanel({
  settings,
  onToggleSetting,
  onSwitchAgy,
}: SettingsDemoModelsPanelProps) {
  return (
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
  );
}

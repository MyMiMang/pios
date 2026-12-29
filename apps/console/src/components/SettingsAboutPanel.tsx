import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

export function SettingsAboutPanel() {
  return (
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
  );
}

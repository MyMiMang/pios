import { PRODUCT_MANIFEST as product, type SystemLifecycleState } from "@pios/contracts";
import {
  formatLifecyclePolicySummary,
  formatUpdateHistoryItem,
} from "../api/system-lifecycle-format.ts";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

export interface SettingsAboutPanelProps {
  readonly systemLifecycle?: SystemLifecycleState | null | undefined;
}

export function SettingsAboutPanel({ systemLifecycle = null }: SettingsAboutPanelProps) {
  const policyView = formatLifecyclePolicySummary(systemLifecycle?.policy);
  const recentUpdates = (systemLifecycle?.recentUpdates ?? []).map(formatUpdateHistoryItem);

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
        <div className="set-row" data-lifecycle-policy-row="true">
          <div>
            <div className="set-row-name">
              <span>安全无人升级</span>
              <SettingHelpTip
                label="安全无人升级说明"
                text="更新前先排空并保存所有在途任务检查点；新版本启动自检不通过时会自动退回上一版本并恢复任务续跑。"
              />
            </div>
            <div className="set-row-desc">
              {policyView.summaryText}
              {policyView.quarantineCount > 0 && `（已隔离 ${policyView.quarantineCount} 个异常版本，避免重复切换）`}
            </div>
          </div>
          <span
            className={policyView.badgeTone === "ok" ? "tag tag-ok" : "tag"}
            data-lifecycle-policy-badge="true"
          >
            {policyView.badgeText}
          </span>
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

      <section className="set-card" data-update-history-section="true">
        <div className="set-card-title">
          <span>最近更新与回退记录</span>
          <span className="tag">{recentUpdates.length > 0 ? `共 ${recentUpdates.length} 条` : "暂无记录"}</span>
        </div>
        {recentUpdates.length === 0 ? (
          <div className="sl-history-empty" data-update-history-empty="true">
            暂无升级或回退记录。后续完成安全更新、自动回退或顺延切换时，会在这里留存时间、版本与任务续跑摘要。
          </div>
        ) : (
          <ul className="sl-history-list" data-update-history-list="true">
            {recentUpdates.map(item => (
              <li
                key={item.txId}
                className="sl-history-row"
                data-update-record={item.txId}
                data-update-outcome={item.outcome}
              >
                <div className="sl-history-main">
                  <div className="sl-history-head">
                    <strong>{item.versionText}</strong>
                    <span className="sl-history-time">{item.timeText}</span>
                  </div>
                  <div className="sl-history-meta">
                    {item.reasonText} · {item.resumedText}
                    {item.quarantined && " · 异常版本已隔离"}
                  </div>
                </div>
                <span
                  className={
                    item.outcomeTone === "ok"
                      ? "tag tag-ok"
                      : item.outcomeTone === "warn"
                        ? "tag tag-warn"
                        : "tag"
                  }
                >
                  {item.outcomeLabel}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

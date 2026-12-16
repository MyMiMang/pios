import type { BrowserSessionView, PageSummary, RoleId, RunId, WorkerScene } from "@pios/contracts";
import {
  formatBrowserStateInfo, formatPageElementRole, formatTakeoverReason,
} from "../api/tools-format.ts";

interface HostBrowserPanelProps {
  readonly roleId: RoleId;
  readonly worker: WorkerScene | undefined;
  readonly browser: BrowserSessionView | null;
  readonly pageSummary: PageSummary | null;
  readonly screenshotIndex: number | null;
  readonly busyRunId: RunId | null;
  readonly releaseNotice: string | null;
  readonly onTakeover: (roleId: RoleId) => void;
  readonly onRelease: (roleId: RoleId) => void;
}

export function HostBrowserPanel({
  roleId,
  worker,
  browser,
  pageSummary,
  screenshotIndex,
  busyRunId,
  releaseNotice,
  onTakeover,
  onRelease,
}: HostBrowserPanelProps) {
  if (!browser && !pageSummary) return null;

  const isBusy = Boolean(worker && busyRunId === worker.runId);
  const state = browser?.state ?? null;
  const stateInfo = state ? formatBrowserStateInfo(state) : null;
  const isTakeoverRequested = state === "takeover_requested";
  const isHumanControl = state === "human_control";
  const isReturning = state === "returning";
  const isAgentActive = state === "agent_active";
  const isClosed = state === "closed";

  const canTakeover = Boolean(worker && (isTakeoverRequested || isAgentActive) && !isBusy);
  const canRelease = Boolean(worker && isHumanControl && !isBusy);
  const addrText = browser?.currentUrl || pageSummary?.url || "独立浏览器已隔离启动";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {browser && stateInfo && (
        <div
          className={`browser-box${isHumanControl ? " is-taken" : ""}${isTakeoverRequested ? " is-waiting" : ""}`}
          data-browser-state={browser.state}
          data-browser-run={browser.runId}
        >
          <div className="browser-top">
            <span
              className={`dot${isHumanControl || isAgentActive ? " accent" : (isTakeoverRequested || isReturning ? " warn" : " muted")}`}
            />
            <div className="browser-addr" title={addrText}>{addrText}</div>
            <span className={`tag${stateInfo.tone === "warn" ? " tag-warn" : (stateInfo.tone === "accent" ? " tag-accent" : "")}`}>
              {stateInfo.label}
            </span>
          </div>

          <div className="browser-content">
            {isTakeoverRequested && (
              <div className="takeover-banner" data-takeover-reason={browser.takeoverReason ?? "owner"}>
                <strong>等待你亲自处理：{formatTakeoverReason(browser.takeoverReason)}</strong>
                <span>
                  员工已自动停手并保持独立档案隔离，不会代你登录、填写密码或处理任何验证码。点下方「我来接手操作」后再亲自处理。
                </span>
              </div>
            )}

            {isHumanControl && (
              <div className="notice-box ok" data-human-control="true">
                <strong>当前正由你操作独立浏览器</strong>
                {browser.takeoverReason ? `（原因：${formatTakeoverReason(browser.takeoverReason)}）` : ""}
                ：员工的所有网页动作已完全封锁。完成登录或验证后，点击下方「交回给它继续」。
              </div>
            )}

            {isHumanControl && releaseNotice && (
              <div className="release-warn-box" role="alert" data-release-conflict="true">
                {releaseNotice}
              </div>
            )}

            {isReturning && (
              <div className="notice-box warn">
                正在把网页控制权交回给员工，并自动检查页面上是否还有未完成的验证步骤…
              </div>
            )}

            <div className="browser-meta-row">
              <div>
                <span className="browser-meta-label">当前页面标题</span>
                <strong>{browser.title || (isClosed ? "会话已安全关闭" : "等待页面内容")}</strong>
              </div>
              <div>
                <span className="browser-meta-label">实时画面</span>
                <strong>
                  {screenshotIndex === null ? "暂无实时画面预览" : `实时画面已同步（第 ${screenshotIndex} 帧）`}
                </strong>
              </div>
            </div>

            {screenshotIndex === null && !isClosed && (
              <div className="browser-empty-preview" data-no-screenshot="true">
                暂无实时画面预览 · 当前独立浏览器仅在受控范围内同步脱敏页面状态，不伪造预览图。
              </div>
            )}
          </div>

          <div className={`takeover-strip${isHumanControl ? " is-live" : ""}`}>
            <span
              style={{
                fontSize: 12.5,
                color: isHumanControl
                  ? "var(--accent)"
                  : (isTakeoverRequested ? "var(--warn)" : "var(--text-secondary)"),
                fontWeight: isHumanControl || isTakeoverRequested ? 600 : 400,
              }}
            >
              {isHumanControl
                ? "正在由你操作 · 完成验证后请交回"
                : isTakeoverRequested
                  ? `等你接手 · ${formatTakeoverReason(browser.takeoverReason)}`
                  : isReturning
                    ? "正在交回并校验页面状态…"
                    : isClosed
                      ? "本次独立浏览器会话已安全关闭并回收档案"
                      : "员工正在使用独立内置浏览器，不碰你的个人浏览器记录"}
            </span>

            {isHumanControl ? (
              <button
                key="host-release"
                type="button"
                id="btn-host-release"
                className="btn btn-sm btn-primary"
                disabled={!canRelease}
                onClick={() => onRelease(roleId)}
              >
                {isBusy ? "正在交回…" : "交回给它继续"}
              </button>
            ) : (isTakeoverRequested || isAgentActive) ? (
              <button
                key="host-takeover"
                type="button"
                id="btn-host-takeover"
                className={`btn btn-sm ${isTakeoverRequested ? "btn-primary" : "btn-soft"}`}
                disabled={!canTakeover}
                onClick={() => onTakeover(roleId)}
              >
                {isBusy ? "正在交给你…" : "我来接手操作"}
              </button>
            ) : isReturning ? (
              <button key="host-returning" type="button" className="btn btn-sm" disabled>
                正在交回…
              </button>
            ) : null}
          </div>
        </div>
      )}

      {pageSummary && !isTakeoverRequested && !isHumanControl && (
        <section className="page-summary-card" data-page-summary="true" aria-label="交回后的脱敏页面摘要">
          <div className="page-summary-head">
            <strong>交回后的页面摘要</strong>
            <span className="tag tag-ok">已交回给员工</span>
          </div>
          <div className="browser-meta-row">
            <div>
              <span className="browser-meta-label">页面标题</span>
              <strong data-summary-title="true">{pageSummary.title || "未命名页面"}</strong>
            </div>
            <div>
              <span className="browser-meta-label">来源域名</span>
              <strong data-summary-url="true">{pageSummary.url}</strong>
            </div>
          </div>
          <div>
            <div className="browser-meta-label" style={{ marginBottom: 6 }}>安全可交互元素（敏感字段已自动脱敏）</div>
            {pageSummary.elements.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--text-tertiary)" }}>当前页面没有可列出的公开元素。</div>
            ) : (
              <div className="page-elements-list">
                {pageSummary.elements.map(el => (
                  <span key={el.ref} className="page-el-chip" data-element-ref={el.ref}>
                    <span className="page-el-role">{formatPageElementRole(el.role)}</span>
                    <span>{el.label}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

import { useState } from "react";
import type { HostDriverStatus, ProxyProfile } from "@pios/contracts";
import { formatHostDriverInlineError, isNetworkFailureCode } from "../api/ipc-errors.ts";
import { formatDriverPhaseLabel, formatDriverProgressBytes } from "../api/tools-admin-format.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { GoToProxyButton, NetworkRetryHint } from "./NetworkRetryHint.tsx";

interface SettingsHostDriverCardProps {
  readonly status: HostDriverStatus | null;
  readonly proxies: readonly ProxyProfile[];
  readonly busyKey: string | null;
  readonly onInstall: (proxyId: string | null) => Promise<boolean>;
  readonly onCancel: () => Promise<boolean>;
  readonly onUninstall: () => Promise<boolean>;
}

const FALLBACK_PERMISSIONS_GUIDE = "安装完成后，请在本机「系统设置 › 隐私与安全性」里手动勾选允许 PiOS 独立的 CuaDriver 使用辅助功能与屏幕录制；PiOS 不会自动替你修改系统权限。";

export function SettingsHostDriverCard({
  status,
  proxies,
  busyKey,
  onInstall,
  onCancel,
  onUninstall,
}: SettingsHostDriverCardProps) {
  const [proxyId, setProxyId] = useState<string | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState(false);

  const isWorking = status?.operation === "install" || status?.operation === "uninstall";
  const isInstalling = status?.operation === "install";
  const isInstalled = Boolean(status?.installed);
  const availableVersion = status?.availableVersion ?? null;
  const actionBusy = busyKey === "driver-install" || busyKey === "driver-cancel" || busyKey === "driver-uninstall";
  const errorText = status?.error ? formatHostDriverInlineError(status.error) : null;
  const isCancelledError = status?.error === "cancelled";

  const progress = status?.progress ?? null;
  const hasKnownTotal = Boolean(progress && progress.totalBytes !== null && progress.totalBytes > 0);
  const phaseLabel = formatDriverPhaseLabel(status?.operation ?? null, progress?.phase ?? null);
  const bytesLabel = formatDriverProgressBytes(progress);
  const guideText = status?.permissionsGuide?.trim() || FALLBACK_PERMISSIONS_GUIDE;

  return (
    <div className="driver-panel" id="host-driver-panel" data-driver-state={isWorking ? status.operation : (isInstalled ? "installed" : "not_installed")}>
      <div className="driver-panel-head">
        <div className="driver-title-group">
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
            <strong>本机操控独立驱动（CuaDriver）</strong>
            {isWorking ? (
              <span className="tag tag-accent">{isInstalling ? "安装中" : "卸载中"}</span>
            ) : isInstalled ? (
              <>
                <span className="tag tag-ok">已安装 · v{status?.version ?? availableVersion ?? "已校验"}</span>
                <span className={`tag${status?.daemonRunning ? " tag-accent" : ""}`}>
                  {status?.daemonRunning ? "运行中" : "按需待命中"}
                </span>
              </>
            ) : availableVersion ? (
              <>
                <span className="tag">未安装独立驱动</span>
                <span className="tag">可安装官方版 v{availableVersion}</span>
              </>
            ) : (
              <span className="tag">当前系统平台暂不支持</span>
            )}
          </div>
          <div className="set-row-desc">
            {isInstalled
              ? "独立驱动仅保存在 PiOS 私有目录，平时不常驻后台；只在获准员工执行本机操作时按需启动，关闭总开关或退出软件立即停机。"
              : "仅下载到 PiOS 自己独立的私有目录并严格核对官方校验值，绝不改动或影响电脑上其它软件。"}
          </div>
        </div>

        {isInstalled && !isWorking && (
          <div className="admin-item-actions">
            {confirmUninstall ? (
              <>
                <button
                  type="button"
                  id="btn-driver-uninstall-confirm"
                  className="btn btn-sm btn-danger"
                  disabled={actionBusy}
                  onClick={() => {
                    void onUninstall().then(ok => {
                      if (ok) setConfirmUninstall(false);
                    });
                  }}
                >
                  {busyKey === "driver-uninstall" ? "卸载中…" : "确认卸载"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={actionBusy}
                  onClick={() => setConfirmUninstall(false)}
                >
                  取消
                </button>
              </>
            ) : (
              <button
                type="button"
                id="btn-driver-uninstall"
                className="btn btn-sm btn-danger-ghost"
                disabled={actionBusy}
                onClick={() => setConfirmUninstall(true)}
              >
                卸载独立驱动
              </button>
            )}
          </div>
        )}
      </div>

      {isWorking && (
        <div className="cli-progress-box" data-driver-progress="true">
          <div className="cli-progress-head">
            <strong style={{ color: "var(--accent)" }}>{phaseLabel}</strong>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              {bytesLabel && <span className="cli-progress-bytes tabular">{bytesLabel}</span>}
              {isInstalling && (
                <button
                  type="button"
                  id="btn-driver-cancel"
                  className="btn btn-sm"
                  disabled={actionBusy}
                  onClick={() => void onCancel()}
                >
                  {busyKey === "driver-cancel" ? "取消中…" : "取消安装"}
                </button>
              )}
            </div>
          </div>
          {hasKnownTotal && progress && progress.totalBytes !== null ? (
            <progress
              className="cli-progress-bar"
              value={progress.downloadedBytes}
              max={progress.totalBytes}
              aria-label={phaseLabel}
            />
          ) : (
            <progress className="cli-progress-bar" aria-label={phaseLabel} />
          )}
        </div>
      )}

      {!isInstalled && !isWorking && (
        <div className="driver-install-bar" data-driver-install-controls="true">
          <div className="driver-proxy-slot">
            {proxies.length > 0 ? (
              <CustomProxyPicker
                id="picker-driver-proxy"
                label="下载可选固定代理（默认直连）"
                proxies={proxies}
                value={proxyId}
                disabled={!availableVersion || actionBusy}
                placeholder="不设代理（直接下载）"
                compact
                onChange={setProxyId}
              />
            ) : (
              <GoToProxyButton scope="driver" />
            )}
          </div>
          <button
            type="button"
            id="btn-driver-install"
            className="btn btn-sm btn-primary"
            disabled={!availableVersion || actionBusy}
            onClick={() => void onInstall(proxyId)}
          >
            {busyKey === "driver-install"
              ? "正在受理…"
              : availableVersion
                ? `安装独立驱动（v${availableVersion}）`
                : "当前平台暂不支持"}
          </button>
        </div>
      )}

      {errorText && !isWorking && (
        isCancelledError ? (
          <div className="notice-box" data-driver-error="cancelled">{errorText}</div>
        ) : (
          <div className="release-warn-box" data-driver-error="true">{errorText}</div>
        )
      )}

      {errorText && !isWorking && !isInstalled && isNetworkFailureCode(status?.error ?? null) && (
        <NetworkRetryHint
          scope="driver"
          proxies={proxies}
          disabled={!availableVersion || actionBusy}
          onRetry={onInstall}
        />
      )}

      <div className="driver-guide-box" data-driver-permissions-guide="true">
        <div className="driver-guide-title">系统权限说明（与安装、总开关相互独立）</div>
        <div className="driver-guide-text">{guideText}</div>
        <div className="driver-guide-note">
          提醒：装好驱动 ≠ 已授权系统权限，也 ≠ 开启下方操控总开关；每次操控动作前仍会单独弹卡等你点头。
        </div>
      </div>
    </div>
  );
}

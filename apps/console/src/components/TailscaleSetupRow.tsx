import { useState } from "react";
import type { ProxyProfile, TailscaleSetupState, TailscaleStatusView } from "@pios/contracts";
import { openExternalUrl } from "../api/native-bridge.ts";
import { formatDriverProgressBytes } from "../api/tools-admin-format.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

export interface TailscaleSetupRowProps {
  readonly tailscale: TailscaleStatusView;
  readonly proxies?: readonly ProxyProfile[] | undefined;
  readonly busyKey?: string | null | undefined;
  readonly disabled?: boolean | undefined;
  readonly onRefresh: () => Promise<boolean>;
  readonly onInstall: (proxyId?: string | null) => Promise<boolean>;
  readonly onCancel?: (() => Promise<boolean>) | undefined;
  readonly onLogin: () => Promise<boolean>;
}

const STATE_BADGE: Readonly<Record<TailscaleSetupState, readonly [string, string]>> = {
  connected: ["已就绪", "tag-ok"],
  not_installed: ["未安装", ""],
  installing: ["安装中", "tag-accent"],
  needs_login: ["待登录", "tag-warn"],
  unsupported: ["需手动安装", ""],
};

const NOT_INSTALLED_DESC =
  "装好后可跨网加密直连手机和另一台电脑；点击后自动下载并打开官方安装向导，系统会弹出一次权限确认，装完登录后点「重新检测」即可。";

function resolveDescription(tailscale: TailscaleStatusView): string {
  switch (tailscale.state) {
    case "connected": {
      const ipText = tailscale.ipv4 ? `Tailscale 私网地址 ${tailscale.ipv4}` : "Tailscale 私网已连接";
      return tailscale.version ? `${ipText} · v${tailscale.version}` : ipText;
    }
    case "not_installed":
      return tailscale.installPhase === "launched" && tailscale.detail.trim()
        ? tailscale.detail
        : NOT_INSTALLED_DESC;
    case "installing":
      return tailscale.installPhase === "launching"
        ? "正在打开系统安装向导，请按系统提示完成安装与登录。"
        : "正在下载 Tailscale 官方安装包，完成后会自动打开系统安装向导。";
    case "needs_login":
      if (tailscale.detail.trim()) return tailscale.detail;
      return tailscale.installPhase === "launched"
        ? "已打开 Tailscale 官方安装向导，请按系统提示完成安装与账号登录，完成后点击「重新检测」。"
        : "请打开 Tailscale 客户端登录账号并连接，完成后点击「重新检测」。";
    case "unsupported":
      return tailscale.detail.trim() || "当前系统请前往官方下载页手动安装 Tailscale。";
  }
}

function formatTailscaleError(raw: string): string {
  const trimmed = raw.trim();
  if (/代理|下载页/.test(trimmed)) return trimmed;
  return `${trimmed} 请切换固定代理重试，或打开官方下载页手动安装。`;
}

export function TailscaleSetupRow({
  tailscale,
  proxies = [],
  busyKey = null,
  disabled = false,
  onRefresh,
  onInstall,
  onCancel,
  onLogin,
}: TailscaleSetupRowProps) {
  const [selectedProxyId, setSelectedProxyId] = useState<string | null>(null);
  const effectiveProxyId = selectedProxyId && proxies.some(p => p.id === selectedProxyId)
    ? selectedProxyId
    : null;

  const [badgeLabel, badgeCls] = STATE_BADGE[tailscale.state];
  const locked = disabled || busyKey !== null;
  const isDownloading = tailscale.state === "installing" && tailscale.installPhase !== "launching";
  const phaseLabel = tailscale.installPhase === "launching"
    ? "正在打开系统安装向导…"
    : "正在下载 Tailscale 官方安装包…";
  const knownTotal = isDownloading && tailscale.totalBytes !== null && tailscale.totalBytes > 0;
  const progressBytes = isDownloading
    ? formatDriverProgressBytes({
        phase: "downloading",
        downloadedBytes: tailscale.downloadedBytes,
        totalBytes: tailscale.totalBytes,
      })
    : "";

  return (
    <div className="tailscale-setup-block" data-tailscale-setup-row="true" data-tailscale-state={tailscale.state}>
      <div className="tailscale-setup-head">
        <div className="tailscale-setup-title">
          <span className="set-row-name">
            <span>Tailscale 加密私网</span>
            <SettingHelpTip
              label="Tailscale 加密私网说明"
              text="Tailscale 会在你的电脑与手机之间建立点对点加密私网，无需公网 IP 或路由器端口映射；安装包直接来自 Tailscale 官方源，安装与账号登录均由系统与官方客户端完成。"
            />
          </span>
          <span className={`tag${badgeCls ? ` ${badgeCls}` : ""}`} data-tailscale-badge={tailscale.state}>
            {badgeLabel}
          </span>
        </div>

        {tailscale.state === "connected" && (
          <button
            type="button"
            className="btn btn-sm btn-soft"
            data-tailscale-refresh="true"
            disabled={locked}
            onClick={() => void onRefresh()}
          >
            {busyKey === "tailscale-refresh" ? "检测中…" : "重新检测"}
          </button>
        )}
      </div>

      <div className="set-row-desc" data-tailscale-desc="true">{resolveDescription(tailscale)}</div>

      {tailscale.state === "installing" && (
        <div className="cli-progress-box" role="status" data-tailscale-progress="true">
          <div className="tailscale-progress-head">
            <strong>{phaseLabel}</strong>
            {progressBytes && <span data-tailscale-progress-bytes="true">{progressBytes}</span>}
          </div>
          <progress
            className="cli-progress-bar"
            aria-label={phaseLabel}
            max={knownTotal ? tailscale.totalBytes! : undefined}
            value={knownTotal ? tailscale.downloadedBytes : undefined}
          />
          {isDownloading && onCancel && (
            <div className="remote-action-row">
              <button
                type="button"
                className="btn btn-sm"
                data-tailscale-cancel="true"
                disabled={locked}
                onClick={() => void onCancel()}
              >
                {busyKey === "tailscale-cancel" ? "正在取消…" : "取消下载"}
              </button>
            </div>
          )}
        </div>
      )}

      {tailscale.state === "not_installed" && (
        <>
          <div className="remote-action-row">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-tailscale-install="true"
              disabled={locked}
              onClick={() => void onInstall(effectiveProxyId)}
            >
              {busyKey === "tailscale-install" ? "启动中…" : "一键安装 Tailscale"}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-soft"
              data-tailscale-download-page="true"
              disabled={disabled}
              onClick={() => void openExternalUrl(tailscale.downloadPageUrl)}
            >
              打开官方下载页
            </button>
            <button
              type="button"
              className="btn btn-sm"
              data-tailscale-refresh="true"
              disabled={locked}
              onClick={() => void onRefresh()}
            >
              {busyKey === "tailscale-refresh" ? "检测中…" : "重新检测"}
            </button>
          </div>
          {proxies.length > 0 && (
            <div className="tailscale-proxy-row" data-tailscale-proxy-row="true">
              <CustomProxyPicker
                id="tailscale-install-proxy"
                label="下载固定代理（可选）"
                proxies={proxies}
                value={effectiveProxyId}
                compact
                disabled={locked}
                placeholder="不设代理（直接下载）"
                onChange={setSelectedProxyId}
              />
            </div>
          )}
        </>
      )}

      {tailscale.state === "needs_login" && (
        <div className="remote-action-row">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-tailscale-login="true"
            disabled={locked}
            onClick={() => void onLogin()}
          >
            {busyKey === "tailscale-login" ? "打开中…" : "一键打开 Tailscale 登录"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            data-tailscale-refresh="true"
            disabled={locked}
            onClick={() => void onRefresh()}
          >
            {busyKey === "tailscale-refresh" ? "检测中…" : "重新检测"}
          </button>
        </div>
      )}

      {tailscale.state === "unsupported" && (
        <div className="remote-action-row">
          <button
            type="button"
            className="btn btn-sm btn-soft"
            data-tailscale-download-page="true"
            disabled={disabled}
            onClick={() => void openExternalUrl(tailscale.downloadPageUrl)}
          >
            打开官方下载页
          </button>
          <button
            type="button"
            className="btn btn-sm"
            data-tailscale-refresh="true"
            disabled={locked}
            onClick={() => void onRefresh()}
          >
            {busyKey === "tailscale-refresh" ? "检测中…" : "重新检测"}
          </button>
        </div>
      )}

      {tailscale.state !== "connected" && tailscale.lastError && (
        <div className="notice-box warn" role="alert" data-tailscale-error="true">
          {formatTailscaleError(tailscale.lastError)}
        </div>
      )}
    </div>
  );
}

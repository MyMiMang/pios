import { useState } from "react";
import type { DesktopRuntimeStatusView, DesktopState, ProxyProfile } from "@pios/contracts";
import { openExternalUrl } from "../api/native-bridge.ts";
import type { ConsolePlatform } from "../api/platform.ts";
import { formatDriverProgressBytes } from "../api/tools-admin-format.ts";
import type { DesktopRuntimeBusy } from "../state/useDesktopActions.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { GoToProxyButton } from "./NetworkRetryHint.tsx";

export interface DockerSetupRowProps {
  readonly desktopState: DesktopState;
  readonly runtimeSetup: DesktopRuntimeStatusView;
  readonly proxies: readonly ProxyProfile[];
  readonly platform: ConsolePlatform;
  readonly runtimeBusy?: DesktopRuntimeBusy | null | undefined;
  readonly desktopBusy?: boolean | undefined;
  readonly runtimeError?: string | undefined;
  readonly onInstall: (proxyId?: string | null) => Promise<boolean>;
  readonly onCancel: () => Promise<boolean>;
  readonly onOpenApp: () => Promise<boolean>;
  readonly onRecheck: () => Promise<void>;
}

const WIN_NOT_INSTALLED_DESC =
  "安装包约 590 MB，点击后自动下载并打开官方安装向导；安装时需点系统管理员授权，若首次启用 WSL2 需重启电脑，装好并打开 Docker Desktop 点同意协议后回来点「重新检查」即可。";
const MAC_NOT_INSTALLED_DESC =
  "点击后自动下载并打开 Docker Desktop 官方安装镜像，拖入「应用程序」并启动后回来点「重新检查」即可；也可自行安装 OrbStack。";
const WIN_LAUNCHED_FALLBACK =
  "已打开 Docker Desktop 官方安装向导，请按系统提示完成授权与安装（如首次启用 WSL2 需重启电脑）；装好并打开 Docker Desktop 同意协议后，点击「重新检查」即可。";
const MAC_LAUNCHED_FALLBACK =
  "已打开 Docker Desktop 安装镜像，请将其拖入应用程序并打开运行，完成后点击「重新检查」即可。";

export function DockerSetupRow({
  desktopState,
  runtimeSetup,
  proxies,
  platform,
  runtimeBusy = null,
  desktopBusy = false,
  runtimeError = "",
  onInstall,
  onCancel,
  onOpenApp,
  onRecheck,
}: DockerSetupRowProps) {
  const [selectedProxyId, setSelectedProxyId] = useState<string | null>(null);
  const effectiveProxyId = selectedProxyId && proxies.some(p => p.id === selectedProxyId)
    ? selectedProxyId
    : null;

  const isWindows = platform === "windows"
    || (platform === "other" && runtimeSetup.platform === "win32");
  const isInstalling = runtimeSetup.state === "installing";
  const isLaunching = isInstalling && runtimeSetup.installPhase === "launching";
  const isDownloading = isInstalling && !isLaunching;
  const isMissingNotInstalled = !isInstalling
    && desktopState === "runtime_missing"
    && runtimeSetup.state === "not_installed";
  const isLaunched = isMissingNotInstalled && runtimeSetup.installPhase === "launched";
  const isUnsupported = !isInstalling && runtimeSetup.state === "unsupported";
  const isInstalledOrStopped = !isInstalling
    && !isUnsupported
    && !isMissingNotInstalled
    && (desktopState === "daemon_unavailable" || runtimeSetup.state === "installed");

  const locked = runtimeBusy !== null || desktopBusy;
  const phaseLabel = isLaunching
    ? "正在打开系统安装向导…"
    : "正在下载 Docker Desktop 官方安装包…";
  const knownTotal = isDownloading && runtimeSetup.totalBytes !== null && runtimeSetup.totalBytes > 0;
  const progressBytes = isDownloading
    ? formatDriverProgressBytes({
        phase: "downloading",
        downloadedBytes: runtimeSetup.downloadedBytes,
        totalBytes: runtimeSetup.totalBytes,
      })
    : "";
  const appName = runtimeSetup.runtimeName ?? "Docker Desktop";
  const errorText = runtimeError.trim() || runtimeSetup.lastError?.trim() || "";
  const showError = !isInstalling && Boolean(errorText);

  if (
    !isInstalling
    && !isMissingNotInstalled
    && !isUnsupported
    && !(isInstalledOrStopped && (runtimeSetup.canOpenApp || runtimeSetup.detail.trim()))
    && !showError
  ) {
    return null;
  }

  return (
    <div
      className="docker-setup-block"
      data-docker-setup-row="true"
      data-docker-state={runtimeSetup.state}
    >
      {isInstalling && (
        <div className="cli-progress-box" role="status" data-docker-progress="true">
          <div className="ds-row docker-progress-head">
            <strong>{phaseLabel}</strong>
            {progressBytes && <span data-docker-progress-bytes="true">{progressBytes}</span>}
            {isDownloading && (
              <button
                type="button"
                className="btn btn-sm"
                data-docker-cancel="true"
                disabled={runtimeBusy === "cancel"}
                onClick={() => void onCancel()}
              >
                {runtimeBusy === "cancel" ? "取消中…" : "取消下载"}
              </button>
            )}
          </div>
          <progress
            className="cli-progress-bar"
            aria-label={phaseLabel}
            max={knownTotal ? runtimeSetup.totalBytes! : undefined}
            value={knownTotal ? runtimeSetup.downloadedBytes : undefined}
          />
        </div>
      )}

      {isMissingNotInstalled && (
        <>
          <div className="set-row-desc" data-docker-desc="true">
            {isLaunched
              ? (runtimeSetup.detail.trim() || (isWindows ? WIN_LAUNCHED_FALLBACK : MAC_LAUNCHED_FALLBACK))
              : (isWindows ? WIN_NOT_INSTALLED_DESC : MAC_NOT_INSTALLED_DESC)}
          </div>
          <div className="ds-row">
            {isLaunched ? (
              <>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  data-docker-recheck="true"
                  disabled={locked}
                  onClick={() => void onRecheck()}
                >
                  {desktopBusy || runtimeBusy === "refresh" ? "正在检查…" : "重新检查"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  data-docker-install="true"
                  disabled={locked}
                  onClick={() => void onInstall(effectiveProxyId)}
                >
                  {runtimeBusy === "install" ? "启动中…" : "重新下载安装"}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-docker-install="true"
                disabled={locked}
                onClick={() => void onInstall(effectiveProxyId)}
              >
                {runtimeBusy === "install" ? "启动中…" : "一键安装 Docker Desktop"}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-soft"
              data-docker-download-page="true"
              onClick={() => void openExternalUrl(runtimeSetup.downloadPageUrl)}
            >
              打开官方下载页
            </button>
          </div>
          {proxies.length > 0 ? (
            <div className="ds-row" data-docker-proxy-row="true">
              <CustomProxyPicker
                id="docker-install-proxy"
                label="下载固定代理（可选）"
                proxies={proxies}
                value={effectiveProxyId}
                compact
                disabled={locked}
                placeholder="不设代理（直接下载）"
                onChange={setSelectedProxyId}
              />
            </div>
          ) : (
            <div className="ds-row" data-docker-proxy-hint="true">
              <span className="field-help">下载较慢或网络受限时，可先配置固定代理。</span>
              <GoToProxyButton scope="desktop" />
            </div>
          )}
        </>
      )}

      {isInstalledOrStopped && (
        <>
          {runtimeSetup.detail.trim() && (
            <div className="set-row-desc" data-docker-desc="true">{runtimeSetup.detail}</div>
          )}
          {runtimeSetup.canOpenApp && (
            <div className="ds-row">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-docker-open="true"
                disabled={locked}
                onClick={() => void onOpenApp()}
              >
                {runtimeBusy === "open" ? "正在打开…" : `打开 ${appName}`}
              </button>
            </div>
          )}
        </>
      )}

      {isUnsupported && (
        <>
          <div className="set-row-desc" data-docker-desc="true">
            {runtimeSetup.detail.trim() || "当前平台或架构不支持自动安装，请前往官网下载 Docker Desktop。"}
          </div>
          <div className="ds-row">
            <button
              type="button"
              className="btn btn-sm btn-soft"
              data-docker-download-page="true"
              onClick={() => void openExternalUrl(runtimeSetup.downloadPageUrl)}
            >
              打开官方下载页
            </button>
          </div>
        </>
      )}

      {showError && (
        <div className="notice-box warn" role="alert" data-docker-error="true">
          {errorText}
        </div>
      )}
    </div>
  );
}

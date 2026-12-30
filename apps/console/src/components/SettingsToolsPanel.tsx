import { useEffect } from "react";
import type {
  HostDriverStatus, McpExtensionView, ProxyProfile, ToolCapabilities, ToolPolicy,
} from "@pios/contracts";
import { formatEngineCapabilityText } from "../api/tools-admin-format.ts";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSettingsActions } from "../state/usePiSettingsActions.ts";
import type { ToolsAdminActions } from "../state/useToolsAdminActions.ts";
import { AssistantVaultSection } from "./AssistantVaultSection.tsx";
import { DesktopExchangeCard } from "./DesktopExchangeCard.tsx";
import { MacosPermissionsCard } from "./MacosPermissionsCard.tsx";
import { SettingsDesktopPanel } from "./SettingsDesktopPanel.tsx";
import { SettingsHostDriverCard } from "./SettingsHostDriverCard.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";
import { SettingsMcpSection } from "./SettingsMcpSection.tsx";

export type ToolsSubTab = "computer" | "host" | "mcp" | "vault";

const FALLBACK_CONFLICT_WARNING = "你这台电脑只有一套鼠标和键盘。如果同时开着其它桌面助理软件和 PiOS，建议默认关闭本机操控，避免争抢鼠标焦点。";

interface SettingsToolsPanelProps {
  readonly subTab: ToolsSubTab;
  readonly onChangeSubTab: (tab: ToolsSubTab) => void;
  readonly isDemo: boolean;
  readonly desktop: DesktopActions;
  readonly toolPolicy: ToolPolicy | null;
  readonly toolCapabilities: ToolCapabilities | null;
  readonly hostDriverStatus: HostDriverStatus | null;
  readonly proxies: readonly ProxyProfile[];
  readonly mcpExtensions: readonly McpExtensionView[];
  readonly toolsAdmin: ToolsAdminActions;
  readonly piSettings: PiSettingsActions;
  readonly phase3?: Phase3Actions;
}

export function SettingsToolsPanel({
  subTab,
  onChangeSubTab,
  isDemo,
  desktop,
  toolPolicy,
  toolCapabilities,
  hostDriverStatus,
  proxies,
  mcpExtensions,
  toolsAdmin,
  piSettings,
  phase3,
}: SettingsToolsPanelProps) {
  const { refreshCapabilities, refreshHostDriverStatus } = toolsAdmin;

  useEffect(() => {
    if (subTab === "host") {
      void refreshCapabilities();
      void refreshHostDriverStatus(false);
    }
  }, [subTab, refreshCapabilities, refreshHostDriverStatus]);

  const caps = toolsAdmin.liveCapabilities ?? toolCapabilities;
  const driverStatus = toolsAdmin.hostDriverStatus ?? hostDriverStatus;
  const isNativeMacosHost = driverStatus?.engineKind === "native_macos" && driverStatus?.nativeReady === true;
  const isNativeWindowsHost = driverStatus?.engineKind === "native_windows" && driverStatus?.nativeReady === true;
  const hostCap = isNativeMacosHost
    ? {
        available: true,
        tone: "ok" as const,
        badge: "内置就绪",
        detail: "macOS 原生视觉操控引擎内置就绪，免下载外部驱动；授予辅助功能与屏幕录制权限即可使用。",
      }
    : isNativeWindowsHost
      ? {
          available: true,
          tone: "ok" as const,
          badge: "内置就绪",
          detail: "Windows 原生视觉操控引擎内置就绪，免下载外部驱动；开启本机操控总开关即可使用。",
        }
      : formatEngineCapabilityText("hostControl", caps?.hostControl ?? null);
  const browserCap = formatEngineCapabilityText("builtinBrowser", caps?.builtinBrowser ?? null);

  const capTagCls = (tone: "ok" | "warn" | "muted") =>
    tone === "ok" ? " tag-ok" : (tone === "warn" ? " tag-warn" : "");

  const conflictWarningText = (!isDemo && toolPolicy?.conflictWarning)
    ? toolPolicy.conflictWarning
    : FALLBACK_CONFLICT_WARNING;

  return (
    <>
      <div className="settings-page-head">
        <div className="settings-head-row">
          <h1>工具与电脑</h1>
          <SettingHelpTip
            label="工具与电脑安全说明"
            text="管理助理电脑、本机操控环境与外部扩展（MCP）；在「常规」开启完全权限后，派司可直接读写本机任意项目与目录、只读查看本机其他软件目录与数据库、复用本机 Git/SSH 登录态并操作本机应用，仍严守锁屏/密码框、明文密钥、软件自身核心数据与运行中数据库防写红线。"
          />
        </div>
        <p className="settings-sub">管理助理电脑、本机操控与外部扩展</p>
      </div>

      <div className="seg-group settings-top-seg" role="tablist" aria-label="工具与电脑分类">
        <button
          type="button"
          role="tab"
          className="seg-btn"
          aria-selected={subTab === "computer"}
          aria-pressed={subTab === "computer"}
          data-tools-subtab="computer"
          onClick={() => onChangeSubTab("computer")}
        >
          助理电脑
        </button>
        <button
          type="button"
          role="tab"
          className="seg-btn"
          aria-selected={subTab === "host"}
          aria-pressed={subTab === "host"}
          data-tools-subtab="host"
          onClick={() => onChangeSubTab("host")}
        >
          本机操控
        </button>
        <button
          type="button"
          role="tab"
          className="seg-btn"
          aria-selected={subTab === "mcp"}
          aria-pressed={subTab === "mcp"}
          data-tools-subtab="mcp"
          onClick={() => onChangeSubTab("mcp")}
        >
          外部扩展 (MCP)
        </button>
        {phase3 && (
          <button
            type="button"
            role="tab"
            className="seg-btn"
            aria-selected={subTab === "vault"}
            aria-pressed={subTab === "vault"}
            data-tools-subtab="vault"
            onClick={() => onChangeSubTab("vault")}
          >
            专属密码箱{phase3.vaultEntries.length > 0 ? ` (${phase3.vaultEntries.length})` : ""}
          </button>
        )}
      </div>

      {subTab === "computer" && (
        <div className="settings-subpanel" role="tabpanel" data-tools-panel="computer">
          <SettingsDesktopPanel
            actions={desktop}
            proxies={proxies}
            embedded
            platform={isNativeWindowsHost ? "windows" : isNativeMacosHost ? "macos" : undefined}
          />
          <DesktopExchangeCard actions={desktop} />
        </div>
      )}

      {subTab === "host" && (
        <div className="settings-subpanel" role="tabpanel" data-tools-panel="host">
          <MacosPermissionsCard isDemo={isDemo} platformOverride={isNativeWindowsHost ? "windows" : undefined} />

          <section className="set-card" data-engine-capabilities="true">
            <div className="set-card-title">
              <span>独立本机驱动与引擎状态</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  void refreshCapabilities();
                  void refreshHostDriverStatus(false);
                }}
              >
                重新检测
              </button>
            </div>
            <div className="engine-flat-list">
              <div className="engine-flat-row" data-cap-card="hostControl">
                <div className="engine-flat-main">
                  <div className="engine-flat-head">
                    <strong>
                      {isNativeMacosHost
                        ? "macOS 原生视觉操控引擎"
                        : isNativeWindowsHost
                          ? "Windows 原生视觉操控引擎"
                          : "本机操控驱动"}
                    </strong>
                    <span className={`tag${capTagCls(hostCap.tone)}`}>{hostCap.badge}</span>
                  </div>
                  <div className="set-row-desc">{hostCap.detail}</div>
                </div>
              </div>
              <div className="engine-flat-row" data-cap-card="builtinBrowser">
                <div className="engine-flat-main">
                  <div className="engine-flat-head">
                    <strong>内置浏览器</strong>
                    <span className={`tag${capTagCls(browserCap.tone)}`}>{browserCap.badge}</span>
                  </div>
                  <div className="set-row-desc">{browserCap.detail}</div>
                </div>
              </div>
            </div>
            <div className="notice-box warn" data-conflict-warning="true">
              <strong>同机防冲突提醒：</strong>{conflictWarningText}
            </div>
            <SettingsHostDriverCard
              status={driverStatus}
              proxies={proxies}
              busyKey={toolsAdmin.busyKey}
              onInstall={toolsAdmin.installHostDriver}
              onCancel={toolsAdmin.cancelHostDriver}
              onUninstall={toolsAdmin.uninstallHostDriver}
            />
          </section>
        </div>
      )}

      {subTab === "mcp" && (
        <div className="settings-subpanel" role="tabpanel" data-tools-panel="mcp">
          <SettingsMcpSection
            extensions={mcpExtensions}
            busyKey={toolsAdmin.busyKey}
            piSettings={piSettings}
            onRemoveLegacyMcp={toolsAdmin.removeMcpExtension}
          />
        </div>
      )}

      {subTab === "vault" && phase3 && (
        <div className="settings-subpanel" role="tabpanel" data-tools-panel="vault">
          <AssistantVaultSection phase3={phase3} />
        </div>
      )}
    </>
  );
}

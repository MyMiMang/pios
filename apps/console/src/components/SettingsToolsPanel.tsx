import { useEffect } from "react";
import type {
  HostDriverStatus, McpExtensionView, ProxyProfile, SkillSummary, ToolCapabilities, ToolPolicy,
  ToolSwitches,
} from "@pios/contracts";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import { desktopText } from "../api/desktop-format.ts";
import { formatEngineCapabilityText } from "../api/tools-admin-format.ts";
import type { ConsoleSettings } from "../api/types.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { ToolsAdminActions } from "../state/useToolsAdminActions.ts";
import { SettingsFullAccessCard } from "./SettingsFullAccessCard.tsx";
import { SettingsHostDriverCard } from "./SettingsHostDriverCard.tsx";
import { SettingsMcpSection } from "./SettingsMcpSection.tsx";
import { SettingsSkillsSection } from "./SettingsSkillsSection.tsx";

const FALLBACK_CONFLICT_WARNING = "你这台电脑只有一套鼠标和键盘。如果同时开着其它桌面助理软件和 PiOS，建议默认关闭本机操控，避免两款软件争抢鼠标焦点。";

interface SettingsToolsPanelProps {
  readonly isDemo: boolean;
  readonly desktop: DesktopActions;
  readonly onComputer: () => void;
  readonly settings: ConsoleSettings;
  readonly toolPolicy: ToolPolicy | null;
  readonly toolCapabilities: ToolCapabilities | null;
  readonly hostDriverStatus: HostDriverStatus | null;
  readonly proxies: readonly ProxyProfile[];
  readonly skills: readonly SkillSummary[];
  readonly mcpExtensions: readonly McpExtensionView[];
  readonly policySavingKey: keyof ToolSwitches | null;
  readonly toolsAdmin: ToolsAdminActions;
  readonly permissions: PermissionsActions;
  readonly onToggleToolSwitch: (key: keyof ToolSwitches) => void;
}

export function SettingsToolsPanel({
  isDemo,
  desktop,
  onComputer,
  settings,
  toolPolicy,
  toolCapabilities,
  hostDriverStatus,
  proxies,
  skills,
  mcpExtensions,
  policySavingKey,
  toolsAdmin,
  permissions,
  onToggleToolSwitch,
}: SettingsToolsPanelProps) {
  const { refreshCapabilities, refreshHostDriverStatus } = toolsAdmin;

  useEffect(() => {
    void refreshCapabilities();
    void refreshHostDriverStatus(false);
  }, [refreshCapabilities, refreshHostDriverStatus]);

  const caps = toolsAdmin.liveCapabilities ?? toolCapabilities;
  const driverStatus = toolsAdmin.hostDriverStatus ?? hostDriverStatus;
  const browserCap = formatEngineCapabilityText("builtinBrowser", caps?.builtinBrowser ?? null);
  const machine = desktop.uncertain ? null : desktop.status;
  const desktopCap = machine
    ? { badge: desktopText(machine).badge, detail: desktopText(machine).help,
        tone: machine.state === "running" || machine.state === "ready" ? "ok" as const : "muted" as const }
    : formatEngineCapabilityText("assistantDesktop", caps?.assistantDesktop ?? null);
  const hostCap = formatEngineCapabilityText("hostControl", caps?.hostControl ?? null);

  const capCardCls = (tone: "ok" | "warn" | "muted") =>
    tone === "ok" ? " is-ready" : (tone === "warn" ? " is-warn" : "");
  const capTagCls = (tone: "ok" | "warn" | "muted") =>
    tone === "ok" ? " tag-ok" : (tone === "warn" ? " tag-warn" : "");

  const toolSwitchDisabled = (!isDemo && !toolPolicy) || policySavingKey !== null;
  const conflictWarningText = (!isDemo && toolPolicy?.conflictWarning)
    ? toolPolicy.conflictWarning
    : FALLBACK_CONFLICT_WARNING;

  return (
    <>
      <div>
        <h1>工具与电脑</h1>
        <p className="settings-sub">查看本机三大引擎的真实就绪状态，管好权限开关、技能库与本机私有扩展。</p>
      </div>

      <SettingsFullAccessCard actions={permissions} />

      <section className="set-card" data-engine-capabilities="true">
        <div className="set-card-title">
          <span>本机引擎真实就绪状态</span>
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
        <div className="set-row-desc" style={{ marginTop: -4 }}>
          这里只检测电脑上实际安装了哪些引擎，不会自动启动或下载程序，也和下方的权限开关相互独立。
        </div>
        <div className="engine-cap-grid">
          <div className={`engine-cap-card${capCardCls(browserCap.tone)}`} data-cap-card="builtinBrowser">
            <div className="engine-cap-head">
              <strong>内置浏览器</strong>
              <span className={`tag${capTagCls(browserCap.tone)}`}>{browserCap.badge}</span>
            </div>
            <div className="engine-cap-desc">{browserCap.detail}</div>
          </div>
          <div className={`engine-cap-card${capCardCls(desktopCap.tone)}`} data-cap-card="assistantDesktop">
            <div className="engine-cap-head">
              <strong>助理电脑</strong>
              <span className={`tag${capTagCls(desktopCap.tone)}`}>{desktopCap.badge}</span>
            </div>
            <div className="engine-cap-desc">{desktopCap.detail}</div>
            <button type="button" className="btn btn-sm btn-soft" onClick={onComputer}>
              {machine?.state === "running" ? "查看实时画面" : "管理助理电脑"}
            </button>
          </div>
          <div className={`engine-cap-card${capCardCls(hostCap.tone)}`} data-cap-card="hostControl">
            <div className="engine-cap-head">
              <strong>本机操控</strong>
              <span className={`tag${capTagCls(hostCap.tone)}`}>{hostCap.badge}</span>
            </div>
            <div className="engine-cap-desc">{hostCap.detail}</div>
          </div>
        </div>
      </section>

      <div className="notice-box" data-tool-safety-note="true">
        文件沙箱始终开启：你传进来的资料只存只读副本，做好的成品另存新文件，绝不改坏原件。即使关闭下方询问偏好，关键写入、外发和设备操作仍受单次安全确认保护。
      </div>

      <section className="set-card">
        <div className="set-card-title">
          <span>内置浏览器与助理电脑开关</span>
          {policySavingKey && <span className="tag">保存中…</span>}
        </div>
        <div className="set-row">
          <div>
            <div className="set-row-name">内置浏览器</div>
            <div className="set-row-desc">员工查资料用的独立浏览器，不碰你平时浏览器的登录和记录；你可以随时接手自己点。</div>
          </div>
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
          <div>
            <div className="set-row-name">助理电脑</div>
            <div className="set-row-desc">PiOS 自己独立的虚拟电脑桌面，和其它软件完全分开，未配备时绝不借用你的本机代替。</div>
          </div>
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
        <SettingsHostDriverCard
          status={driverStatus}
          proxies={proxies}
          busyKey={toolsAdmin.busyKey}
          onInstall={toolsAdmin.installHostDriver}
          onCancel={toolsAdmin.cancelHostDriver}
          onUninstall={toolsAdmin.uninstallHostDriver}
        />
        <div className="set-row">
          <div>
            <div className="set-row-name">允许经我点头后操作这台电脑</div>
            <div className="set-row-desc">就算打开，每次动手前也必须经过你单次确认，发现鼠标冲突会立刻停手。</div>
          </div>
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
          <div>
            <div className="set-row-name">往外发邮件或消息前必须问我</div>
            <div className="set-row-desc">防止任何部门自作主张替你对外发消息。</div>
          </div>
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
          <div>
            <div className="set-row-name">修改原文件前必须问我</div>
            <div className="set-row-desc">默认只输出新文件，真要动你电脑里的原件先征得你同意。</div>
          </div>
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

      <SettingsSkillsSection
        skills={skills}
        busyKey={toolsAdmin.busyKey}
        onGetSkill={toolsAdmin.getSkillDetail}
        onPublishSkill={toolsAdmin.publishSkill}
      />

      <SettingsMcpSection
        extensions={mcpExtensions}
        busyKey={toolsAdmin.busyKey}
        onTestMcp={toolsAdmin.testMcpConnection}
        onSaveMcp={toolsAdmin.saveMcpExtension}
        onRemoveMcp={toolsAdmin.removeMcpExtension}
      />
    </>
  );
}

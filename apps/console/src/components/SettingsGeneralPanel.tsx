import type { ToolPolicy, ToolSwitches } from "@pios/contracts";
import type { ConsoleSettings, ThemePref } from "../api/types.ts";
import type { JumpTarget } from "../api/permissions-format.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { PiSettingsActions } from "../state/usePiSettingsActions.ts";
import { SettingsFullAccessCard } from "./SettingsFullAccessCard.tsx";
import { WorkspaceDirCard } from "./WorkspaceDirCard.tsx";

interface SettingsGeneralPanelProps {
  readonly isDemo: boolean;
  readonly settings: ConsoleSettings;
  readonly toolPolicy: ToolPolicy | null;
  readonly policySavingKey: keyof ToolSwitches | null;
  readonly permissions: PermissionsActions;
  readonly piSettings: PiSettingsActions;
  readonly themePref: ThemePref;
  readonly onSetTheme: (pref: ThemePref) => void;
  readonly onToggleToolSwitch: (key: keyof ToolSwitches) => void;
  readonly onNavigateTools: (target: JumpTarget) => void;
}

export function SettingsGeneralPanel({
  isDemo,
  settings,
  toolPolicy,
  policySavingKey,
  permissions,
  piSettings,
  themePref,
  onSetTheme,
  onToggleToolSwitch,
  onNavigateTools,
}: SettingsGeneralPanelProps) {
  const fullOn = permissions.full?.enabled === true;
  const toolSwitchDisabled = (!isDemo && !toolPolicy) || policySavingKey !== null;

  return (
    <>
      <div>
        <h1>常规与权限</h1>
        <p className="settings-sub">
          调整外观风格与授权范围；文件沙箱与四条不可绕过安全底线始终有效。
        </p>
      </div>

      <section className="set-card">
        <div className="set-card-title"><span>外观</span></div>
        <div className="set-row">
          <div>
            <div className="set-row-name">界面颜色</div>
            <div className="set-row-desc">默认清爽浅色，随时可以切到深色或跟随系统自动变化。</div>
          </div>
          <div className="seg-group" role="group" aria-label="界面颜色">
            <button type="button" className="seg-btn" aria-pressed={themePref === "light"} onClick={() => onSetTheme("light")}>浅色</button>
            <button type="button" className="seg-btn" aria-pressed={themePref === "dark"} onClick={() => onSetTheme("dark")}>深色</button>
            <button type="button" className="seg-btn" aria-pressed={themePref === "system"} onClick={() => onSetTheme("system")}>跟随系统</button>
          </div>
        </div>
      </section>

      <WorkspaceDirCard
        workspaceDir={piSettings.workspaceDir}
        busy={piSettings.workspaceBusy}
        onRefresh={piSettings.refreshWorkspaceDir}
        onSave={piSettings.saveWorkspaceDir}
      />

      <section className="set-card">
        <div className="set-card-title"><span>权限模式</span></div>
        <div className="set-row">
          <div>
            <div className="set-row-name">默认权限说明</div>
            <div className="set-row-desc">
              默认按需确认：文件沙箱始终开启，导入的资料只存只读副本，做好的成品另存新文件；工具与设备能力按「工具与本机」中的开关运行。
            </div>
          </div>
          <span className={`tag${fullOn ? " tag-warn" : " tag-ok"}`}>
            {fullOn ? "完整访问已开" : "按需确认"}
          </span>
        </div>
      </section>

      <SettingsFullAccessCard actions={permissions} onNavigateTools={onNavigateTools} />

      <section className="set-card">
        <div className="set-card-title">
          <span>操作前确认</span>
          {policySavingKey && <span className="tag">保存中…</span>}
        </div>
        <div className="set-row">
          <div>
            <div className="set-row-name">往外发邮件或消息前必须问我</div>
            <div className="set-row-desc">防止任何小组自作主张替你对外发消息，即使开启完整访问权限也会先等你点头。</div>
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
    </>
  );
}

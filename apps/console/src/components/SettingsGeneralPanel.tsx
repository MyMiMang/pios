import type { ChatRoutesView, ModelRef, ProxyProfile, ToolPolicy, ToolSwitches } from "@pios/contracts";
import type { ConsoleSettings, ThemePref } from "../api/types.ts";
import type { JumpTarget } from "../api/permissions-format.ts";
import type { ConsolePlatform } from "../api/platform.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSettingsActions } from "../state/usePiSettingsActions.ts";
import { ProactiveRemindersSection } from "./ProactiveRemindersSection.tsx";
import { RoutinesSection, type RoutineRoleOption } from "./RoutinesSection.tsx";
import { SettingsFullAccessCard } from "./SettingsFullAccessCard.tsx";
import { VoiceSettingsCard } from "./VoiceSettingsCard.tsx";
import { WorkspaceDirCard } from "./WorkspaceDirCard.tsx";

interface SettingsGeneralPanelProps {
  readonly isDemo: boolean;
  readonly settings: ConsoleSettings;
  readonly toolPolicy: ToolPolicy | null;
  readonly policySavingKey: keyof ToolSwitches | null;
  readonly permissions: PermissionsActions;
  readonly piSettings: PiSettingsActions;
  readonly phase3: Phase3Actions;
  readonly roleOptions: readonly RoutineRoleOption[];
  readonly proxies: readonly ProxyProfile[];
  readonly chatRoutes?: ChatRoutesView | null | undefined;
  readonly allowedModels?: readonly ModelRef[] | undefined;
  readonly frontModel?: ModelRef | null | undefined;
  readonly themePref: ThemePref;
  readonly onSetTheme: (pref: ThemePref) => void;
  readonly onToggleToolSwitch: (key: keyof ToolSwitches) => void;
  readonly onNavigateTools: (target: JumpTarget) => void;
  readonly onOpenExtChannels?: (() => void) | undefined;
  readonly onOpenModelRoutes?: (() => void) | undefined;
  readonly platform?: ConsolePlatform | undefined;
}

export function SettingsGeneralPanel({
  isDemo,
  settings,
  toolPolicy,
  policySavingKey,
  permissions,
  piSettings,
  phase3,
  roleOptions,
  proxies,
  chatRoutes,
  allowedModels,
  frontModel,
  themePref,
  onSetTheme,
  onToggleToolSwitch,
  onNavigateTools,
  onOpenExtChannels,
  onOpenModelRoutes,
  platform,
}: SettingsGeneralPanelProps) {
  const toolSwitchDisabled = (!isDemo && !toolPolicy) || policySavingKey !== null;

  return (
    <>
      <div>
        <h1>常规</h1>
        <p className="settings-sub">
          界面外观、默认工作目录、全局权限、主动提醒、定时任务与语音都在这里集中管理。
        </p>
      </div>

      <section className="set-card">
        <div className="set-card-title"><span>外观</span></div>
        <div className="set-row">
          <div>
            <div className="set-row-name">界面颜色</div>
            <div className="set-row-desc">默认深邃碳黑，随时可以切到苹果暖白或跟随系统自动变化。</div>
          </div>
          <div className="seg-group" role="group" aria-label="界面颜色">
            <button type="button" className="seg-btn" aria-pressed={themePref === "dark"} onClick={() => onSetTheme("dark")}>深邃碳黑</button>
            <button type="button" className="seg-btn" aria-pressed={themePref === "light"} onClick={() => onSetTheme("light")}>苹果暖白</button>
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

      <SettingsFullAccessCard actions={permissions} onNavigateTools={onNavigateTools} />

      <section className="set-card" data-permissions-unified="true">
        <div className="set-card-title">
          <span>能力与操作确认</span>
          {policySavingKey && <span className="tag">保存中…</span>}
        </div>
        <div className="set-row">
          <div>
            <div className="set-row-name">内置浏览器</div>
            <div className="set-row-desc">派司与成员查资料用的独立浏览器，不碰你的个人记录，随时可以接手自己点。</div>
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
            <div className="set-row-desc">PiOS 自己独立的虚拟电脑桌面，未就绪时绝不借用你的本机代替。</div>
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
        <div className="set-row">
          <div>
            <div className="set-row-name">本机操控</div>
            <div className="set-row-desc">标准模式下每次操作前需你确认，开启「完全权限」后可直接操作本机应用；发现鼠标冲突会自动停手。</div>
          </div>
          <button
            type="button"
            className="switch-btn"
            role="switch"
            data-tool-switch="hostControl"
            aria-checked={settings.hostControl}
            disabled={toolSwitchDisabled}
            aria-label="本机操控"
            onClick={() => onToggleToolSwitch("hostControl")}
          />
        </div>
        <div className="set-row" data-permissions-unified-hint="true">
          <div>
            <div className="set-row-name">全局执行权限说明</div>
            <div className="set-row-desc">
              文件修改、命令执行与外发确认统一由上方「全局执行权限（标准确认 / 完全权限）」控制：标准模式逐项征求同意；开启完全权限后常规本地操作自动放行，对外发邮件与项目硬约束仍会先等你确认。
            </div>
          </div>
          <span className="tag">统一管控</span>
        </div>
      </section>

      <ProactiveRemindersSection phase3={phase3} />

      <RoutinesSection phase3={phase3} roleOptions={roleOptions} onOpenExtChannels={onOpenExtChannels} />

      <VoiceSettingsCard
        phase3={phase3}
        proxies={proxies}
        chatRoutes={chatRoutes}
        allowedModels={allowedModels}
        frontModel={frontModel}
        onOpenModelRoutes={onOpenModelRoutes}
        platform={platform}
      />
    </>
  );
}

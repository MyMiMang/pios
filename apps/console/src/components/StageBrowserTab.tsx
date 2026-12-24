import type {
  BrowserLiveFrame, BrowserTarget, RoleId, RoleView, RunId,
} from "@pios/contracts";
import type { SpecialistScene } from "../api/types.ts";
import { HostBrowserPanel } from "./HostBrowserPanel.tsx";

export interface StageBrowserTakeoverItem {
  readonly roleId: RoleId;
  readonly roleName: string;
}

export interface StageBrowserTabProps {
  readonly isDemo: boolean;
  readonly browserRole: RoleView | null;
  readonly browserScene: SpecialistScene | null;
  readonly awaitingTakeoverItems: readonly StageBrowserTakeoverItem[];
  readonly browserBusyRunId: RunId | null;
  readonly browserReleaseNotice: { readonly roleId: RoleId; readonly text: string } | null;
  readonly onSelectBrowserRole: (roleId: RoleId) => void;
  readonly onHostTakeover: (roleId: RoleId) => void;
  readonly onHostRelease: (roleId: RoleId) => void;
  readonly onFetchBrowserFrame?: ((target: BrowserTarget) => Promise<BrowserLiveFrame | null>) | undefined;
}

export function StageBrowserTab({
  isDemo,
  browserRole,
  browserScene,
  awaitingTakeoverItems,
  browserBusyRunId,
  browserReleaseNotice,
  onSelectBrowserRole,
  onHostTakeover,
  onHostRelease,
  onFetchBrowserFrame,
}: StageBrowserTabProps) {
  const hasLiveSession = Boolean(
    !isDemo
    && browserRole
    && browserScene
    && (browserScene.awaitingTakeover || browserScene.liveBrowser || browserScene.lastPageSummary),
  );

  return (
    <section className="orca-stage-section" aria-label="实时浏览器" data-stage-browser-tab="true">
      {awaitingTakeoverItems.length > 1 && (
        <div className="orca-stage-browser-switch" role="group" aria-label="切换等待接管的成员">
          {awaitingTakeoverItems.map(item => {
            const active = browserRole?.id === item.roleId;
            return (
              <button
                key={item.roleId}
                type="button"
                className={`pill-choice${active ? " is-selected" : ""}`}
                aria-pressed={active}
                onClick={() => onSelectBrowserRole(item.roleId)}
              >
                {item.roleName} · 等接管
              </button>
            );
          })}
        </div>
      )}

      {hasLiveSession && browserRole && browserScene ? (
        <HostBrowserPanel
          roleId={browserRole.id}
          worker={browserScene.liveWorker}
          browser={browserScene.liveBrowser ?? null}
          pageSummary={browserScene.lastPageSummary ?? null}
          screenshotIndex={browserScene.screenshotIndex ?? null}
          busyRunId={browserBusyRunId}
          releaseNotice={browserReleaseNotice?.roleId === browserRole.id ? browserReleaseNotice.text : null}
          onTakeover={onHostTakeover}
          onRelease={onHostRelease}
          onFetchFrame={onFetchBrowserFrame}
        />
      ) : (
        <div className="orca-stage-empty" data-stage-browser-empty="true">
          <div className="orca-stage-empty-title">暂无活跃的内置浏览器</div>
          <p className="orca-stage-empty-desc">
            {isDemo
              ? "演示模式下未连接真实浏览器实例；正式运行中，派司或小组打开网页、需要你亲自登录或完成验证时，实时画面会出现在这里。"
              : "派司或小组访问网页、或需要你亲自登录和验证时，实时画面与一键接管会直接显示在这里。"}
          </p>
        </div>
      )}
    </section>
  );
}

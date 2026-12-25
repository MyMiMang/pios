import { lazy, Suspense } from "react";
import { desktopText } from "../api/desktop-format.ts";
import { classifyDesktopDot } from "../api/workbench-tabs.ts";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import { StagePanel } from "./StagePanel.tsx";

const DesktopExchangeCard = lazy(() =>
  import("./DesktopExchangeCard.tsx").then(m => ({ default: m.DesktopExchangeCard })),
);
const DesktopScreen = lazy(() =>
  import("./DesktopScreen.tsx").then(m => ({ default: m.DesktopScreen })),
);

export interface StageDesktopTabProps {
  readonly desktop: DesktopActions;
  readonly onOpenDesktopSettings: () => void;
}

export function StageDesktopTab({ desktop, onOpenDesktopSettings }: StageDesktopTabProps) {
  const desktopStatus = desktop.status;
  const desktopDot = classifyDesktopDot(desktopStatus, desktop.uncertain);
  const desktopRunning = !desktop.uncertain && desktopStatus?.state === "running" && !desktopStatus.operation;
  const desktopBusy = Boolean(desktop.pending || desktopStatus?.operation);
  const desktopCopy = desktopStatus ? desktopText(desktopStatus) : null;

  const statusTag = (
    <span className={`tag${desktopDot === "ok" ? " tag-ok" : desktopDot === "warn" ? " tag-warn" : ""}`}>
      {desktop.uncertain ? "状态待确认" : (desktopCopy?.badge ?? "自动检查中")}
    </span>
  );

  return (
    <StagePanel
      panelId="desktop"
      title="助理电脑"
      badge={statusTag}
      actions={
        <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenDesktopSettings}>
          详细管理
        </button>
      }
      dataAttrs={{ "data-stage-desktop-tab": "true" }}
    >
      <div className="stage-section-block">
        <p className="stage-section-desc">
          {desktopCopy?.help ?? "正在确认本机容器环境，就绪后派司按需自动开机。"}
        </p>
        <div className="orca-stage-card-actions">
          {desktopStatus?.state === "ready" && (
            <button
              type="button"
              className="btn btn-sm btn-soft"
              disabled={desktopBusy}
              onClick={() => void desktop.run({ kind: "desktop.start" })}
            >
              手动开机
            </button>
          )}
          {desktopRunning && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={desktopBusy}
              onClick={() => void desktop.run({ kind: "desktop.stop" })}
            >
              关机
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={desktopBusy}
            onClick={() => void desktop.run({ kind: "desktop.status", check: true })}
          >
            重新检查
          </button>
        </div>
      </div>

      {desktopRunning && (
        <>
          <Suspense fallback={<div className="notice-box">正在加载助理电脑画面…</div>}>
            <DesktopScreen key={desktop.screen} actions={desktop} compact />
          </Suspense>
          <details className="orca-desktop-exchange-fold" data-desktop-exchange-fold="true">
            <summary>虚拟桌面传/取文件…</summary>
            <div className="orca-desktop-exchange-body">
              <Suspense fallback={<div className="notice-box">正在加载文件互传…</div>}>
                <DesktopExchangeCard actions={desktop} />
              </Suspense>
            </div>
          </details>
        </>
      )}
    </StagePanel>
  );
}

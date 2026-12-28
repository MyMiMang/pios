import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { DynamicStageTab, StageTabId } from "../api/stage-tabs.ts";
import { useSlidingIndicator } from "../hooks/useSlidingIndicator.ts";

const STATIC_TABS: readonly {
  readonly id: "scene" | "files" | "browser" | "desktop" | "config";
  readonly label: string;
}[] = [
  { id: "scene", label: "现场" },
  { id: "files", label: "文件" },
  { id: "browser", label: "浏览器" },
  { id: "desktop", label: "助理电脑" },
  { id: "config", label: "配置" },
];

export interface OrcaStageBarProps {
  readonly activeTab: StageTabId;
  readonly dynamicTabs: readonly DynamicStageTab[];
  readonly totalPending: number;
  readonly awaitingTakeoverCount: number;
  readonly hasLiveBrowser: boolean;
  readonly desktopDot: "ok" | "warn" | "muted";
  readonly onChangeTab: (tab: StageTabId) => void;
  readonly onCloseStageTab?: ((id: StageTabId) => void) | undefined;
}

export function OrcaStageBar({
  activeTab,
  dynamicTabs,
  totalPending,
  awaitingTakeoverCount,
  hasLiveBrowser,
  desktopDot,
  onChangeTab,
  onCloseStageTab,
}: OrcaStageBarProps) {
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const fixedRowRef = useRef<HTMLDivElement | null>(null);
  const isFixedActive = STATIC_TABS.some(t => t.id === activeTab);
  const fixedInd = useSlidingIndicator(fixedRowRef, {
    activeSelector: '.orca-insp-tab[aria-selected="true"]',
    activeKey: isFixedActive ? activeTab : null,
    radius: "var(--r-xs)",
  });
  const allTabIds: readonly StageTabId[] = [
    ...STATIC_TABS.map(t => t.id),
    ...dynamicTabs.map(t => t.id),
  ];

  useEffect(() => {
    const list = tabListRef.current;
    if (!list) return;
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(activeTab)
      : activeTab.replace(/["\\]/g, "\\$&");
    const tabBtn = list.querySelector<HTMLElement>(`[data-inspector-tab="${escaped}"]`);
    const target = tabBtn?.closest<HTMLElement>(".orca-stage-dyn-tab");
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [activeTab, dynamicTabs.length]);

  const handleTabListKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    if (allTabIds.length === 0) return;
    e.preventDefault();
    const cur = allTabIds.indexOf(activeTab);
    const nextIdx = e.key === "Home"
      ? 0
      : e.key === "End"
        ? allTabIds.length - 1
        : e.key === "ArrowRight"
          ? (cur >= 0 ? (cur + 1) % allTabIds.length : 0)
          : (cur >= 0 ? (cur - 1 + allTabIds.length) % allTabIds.length : allTabIds.length - 1);
    const nextId = allTabIds[nextIdx];
    if (!nextId) return;
    onChangeTab(nextId);
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(nextId) : nextId;
    tabListRef.current?.querySelector<HTMLElement>(`[data-inspector-tab="${escaped}"]`)?.focus();
  };

  return (
    <div
      ref={tabListRef}
      className={`orca-stage-bar orca-insp-tabs${dynamicTabs.length > 0 ? " has-dynamic-tabs" : ""}`}
      role="tablist"
      aria-label="工作台标签分类"
      onKeyDown={handleTabListKeyDown}
    >
      <div
        ref={fixedRowRef}
        className="orca-stage-fixed-row pios-slide-host"
        data-stage-fixed-row="true"
        data-sliding-ready={fixedInd.ready ? "true" : undefined}
      >
        <span
          ref={fixedInd.indicatorRef}
          className="pios-seg-indicator"
          data-ready={fixedInd.ready ? "true" : "false"}
          aria-hidden="true"
        />
        {STATIC_TABS.map(tab => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              className={`orca-insp-tab${selected ? " is-active" : ""}`}
              data-inspector-tab={tab.id}
              onClick={() => onChangeTab(tab.id)}
            >
              {tab.id === "browser" && (awaitingTakeoverCount > 0 || hasLiveBrowser) && (
                <span className={`dot${awaitingTakeoverCount > 0 ? " warn" : ""}`} aria-hidden="true" />
              )}
              {tab.id === "desktop" && (
                <span className={`dot${desktopDot === "ok" ? "" : ` ${desktopDot}`}`} aria-hidden="true" />
              )}
              <span className="orca-insp-tab-label">{tab.label}</span>
              {tab.id === "scene" && totalPending > 0 && (
                <span className="orca-side-badge tabular">{totalPending}</span>
              )}
            </button>
          );
        })}
      </div>

      {dynamicTabs.length > 0 && (
        <div className="orca-stage-dyn-row" data-stage-dynamic-row="true">
          {dynamicTabs.map(tab => {
            const selected = activeTab === tab.id;
            return (
              <div
                key={tab.id}
                className={`orca-stage-dyn-tab${selected ? " is-active" : ""}`}
                data-stage-dynamic-tab={tab.kind}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`orca-insp-tab orca-insp-tab-dyn${selected ? " is-active" : ""}`}
                  data-inspector-tab={tab.id}
                  title={tab.title}
                  onClick={() => onChangeTab(tab.id)}
                >
                  <span className="orca-insp-tab-label">{tab.title}</span>
                </button>
                <button
                  type="button"
                  className="orca-stage-tab-close"
                  data-stage-tab-close={tab.id}
                  aria-label={`关闭标签 ${tab.title}`}
                  onClick={() => onCloseStageTab?.(tab.id)}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

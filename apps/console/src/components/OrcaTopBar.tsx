import { useEffect, useRef, useState } from "react";
import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import type { ContextMenuPoint } from "../api/context-menu.ts";
import { detectConsolePlatform, formatPlatformShortcut } from "../api/platform.ts";
import type { RemoteWebSession } from "../api/remote-web-client.ts";
import type { WorkbenchTab } from "../api/workbench-tabs.ts";
import {
  ArrowLeftIcon, ArrowRightIcon, BrandIcon, InspectorPanelIcon, SearchIcon, SidebarPanelIcon,
} from "./Icons.tsx";

interface OrcaTopBarProps {
  readonly isDemo: boolean;
  readonly tabs: readonly WorkbenchTab[];
  readonly activeTabId: WorkbenchTab["id"];
  readonly canBack: boolean;
  readonly canForward: boolean;
  readonly sidebarOpen: boolean;
  readonly inspectorOpen: boolean;
  readonly pendingCount: number;
  readonly awaitingTakeoverCount: number;
  readonly onToggleSidebar: () => void;
  readonly onBack: () => void;
  readonly onForward: () => void;
  readonly onSelectTab: (id: WorkbenchTab["id"]) => void;
  readonly onCloseTab: (id: WorkbenchTab["id"]) => void;
  readonly onTabContextMenu?: ((pos: ContextMenuPoint, tab: WorkbenchTab) => void) | undefined;
  readonly onOpenBrain: () => void;
  readonly onOpenBoard?: (() => void) | undefined;
  readonly onOpenCreateDept: () => void;
  readonly onOpenAutomation: () => void;
  readonly onOpenGrowth: () => void;
  readonly onOpenFiles: () => void;
  readonly onOpenCommandPalette?: (() => void) | undefined;
  readonly onToggleInspector: () => void;
  readonly remoteSession?: RemoteWebSession | null | undefined;
  readonly onRunDemoScenario?: ((scenario: "onboarding" | "empty" | "pause" | "dept" | "growth" | "reset") => void) | undefined;
}

export function OrcaTopBar({
  isDemo,
  tabs,
  activeTabId,
  canBack,
  canForward,
  sidebarOpen,
  inspectorOpen,
  pendingCount,
  awaitingTakeoverCount,
  onToggleSidebar,
  onBack,
  onForward,
  onSelectTab,
  onCloseTab,
  onTabContextMenu,
  onOpenBrain,
  onOpenBoard,
  onOpenCreateDept,
  onOpenAutomation,
  onOpenGrowth,
  onOpenFiles,
  onOpenCommandPalette,
  onToggleInspector,
  remoteSession = null,
  onRunDemoScenario,
}: OrcaTopBarProps) {
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!addMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (addRef.current && e.target instanceof Node && !addRef.current.contains(e.target)) {
        setAddMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAddMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [addMenuOpen]);

  const cmdShortcut = formatPlatformShortcut("⌘K", detectConsolePlatform());

  const tabDotClass = (tab: WorkbenchTab): string => {
    if (tab.kind === "main") return pendingCount > 0 ? "dot warn" : "dot";
    if (tab.kind === "brain") return "dot accent";
    if (tab.kind === "role") return awaitingTakeoverCount > 0 ? "dot warn" : "dot";
    return "dot muted";
  };

  return (
    <header className="orca-topbar" data-orca-topbar="true">
      <div className="orca-top-left">
        <span className="orca-brand-chip">
          <span className="orca-brand-mark"><BrandIcon size={16} /></span>
          <span className="orca-brand-text">{product.productName}</span>
        </span>
        <button
          type="button"
          id="btn-toggle-sidebar"
          className={`orca-icon-btn${sidebarOpen ? " is-active" : ""}`}
          aria-label={sidebarOpen ? "收起左侧栏" : "展开左侧栏"}
          aria-pressed={sidebarOpen}
          title={sidebarOpen ? "收起左侧栏" : "展开左侧栏"}
          onClick={onToggleSidebar}
        >
          <SidebarPanelIcon />
        </button>
        <div className="orca-nav-arrows" style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
          <button
            type="button"
            className="orca-icon-btn"
            aria-label="后退"
            title="后退"
            disabled={!canBack}
            onClick={onBack}
          >
            <ArrowLeftIcon />
          </button>
          <button
            type="button"
            className="orca-icon-btn"
            aria-label="前进"
            title="前进"
            disabled={!canForward}
            onClick={onForward}
          >
            <ArrowRightIcon />
          </button>
        </div>
      </div>

      <div className="orca-tabbar" role="tablist" aria-label="工作台标签页">
        {tabs.map(tab => {
          const active = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={active}
              className={`orca-tab${active ? " is-active" : ""}`}
              data-workbench-tab={tab.id}
              onContextMenu={e => {
                if (!onTabContextMenu) return;
                e.preventDefault();
                e.stopPropagation();
                onTabContextMenu({ x: e.clientX, y: e.clientY }, tab);
              }}
            >
              <button
                type="button"
                style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}
                onClick={() => onSelectTab(tab.id)}
              >
                <span className={tabDotClass(tab)} aria-hidden="true" />
                <span className="orca-tab-label">{tab.title}</span>
              </button>
              {tab.kind !== "main" && (
                <button
                  type="button"
                  className="orca-tab-close"
                  aria-label={`关闭标签 ${tab.title}`}
                  onClick={() => onCloseTab(tab.id)}
                >
                  ×
                </button>
              )}
            </div>
          );
        })}

        <div className="orca-tab-add-wrap" ref={addRef}>
          <button
            type="button"
            id="btn-topbar-add-tab"
            className="orca-icon-btn"
            aria-label="打开新标签或功能"
            aria-expanded={addMenuOpen}
            title="打开新标签"
            onClick={() => setAddMenuOpen(v => !v)}
          >
            +
          </button>
          {addMenuOpen && (
            <div className="orca-menu-pop" role="menu">
              <div className="orca-menu-title">快捷打开</div>
              <button type="button" className="orca-menu-item" role="menuitem" onClick={() => { setAddMenuOpen(false); onOpenBrain(); }}>
                <span>总控大脑 · 强模型直聊</span>
              </button>
              {onOpenBoard && (
                <button type="button" className="orca-menu-item" role="menuitem" data-topbar-open-board="true" onClick={() => { setAddMenuOpen(false); onOpenBoard(); }}>
                  <span>任务看板</span>
                </button>
              )}
              <button type="button" className="orca-menu-item" role="menuitem" onClick={() => { setAddMenuOpen(false); onOpenCreateDept(); }}>
                <span>+ 新建专长小组</span>
              </button>
              <button type="button" className="orca-menu-item" role="menuitem" onClick={() => { setAddMenuOpen(false); onOpenAutomation(); }}>
                <span>定时与自动化</span>
              </button>
              <button type="button" className="orca-menu-item" role="menuitem" onClick={() => { setAddMenuOpen(false); onOpenGrowth(); }}>
                <span>记忆与成长</span>
              </button>
              <button type="button" className="orca-menu-item" role="menuitem" onClick={() => { setAddMenuOpen(false); onOpenFiles(); }}>
                <span>文件面板</span>
              </button>
              {isDemo && onRunDemoScenario && (
                <>
                  <div style={{ height: 1, background: "var(--border-hairline)", margin: "4px 6px" }} />
                  <div className="orca-menu-title">体验演示场景</div>
                  <button type="button" className="orca-menu-item" role="menuitem" onClick={() => { setAddMenuOpen(false); onRunDemoScenario("onboarding"); }}>
                    <span>冷启动引导预览</span>
                  </button>
                  <button type="button" className="orca-menu-item" role="menuitem" onClick={() => { setAddMenuOpen(false); onRunDemoScenario("empty"); }}>
                    <span>空白工作区</span>
                  </button>
                  <button type="button" className="orca-menu-item" role="menuitem" onClick={() => { setAddMenuOpen(false); onRunDemoScenario("reset"); }}>
                    <span>恢复默认示例</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="orca-top-right">
        {onOpenCommandPalette && (
          <button
            type="button"
            className="orca-cmd-trigger"
            data-open-command-palette="true"
            aria-label={`打开命令面板 (${cmdShortcut})`}
            title={`命令面板 (${cmdShortcut})`}
            onClick={onOpenCommandPalette}
          >
            <SearchIcon />
            <kbd className="orca-cmd-kbd">{cmdShortcut}</kbd>
          </button>
        )}
        {remoteSession && (
          <>
            <span className="orca-remote-chip" data-remote-session-badge="true" title={`远程连接到 ${remoteSession.nodeName}`}>
              <span className="dot accent" aria-hidden="true" />
              <span className="orca-remote-chip-label">远程 · {remoteSession.nodeName}</span>
            </span>
            <button
              type="button"
              className="orca-remote-exit-btn"
              data-remote-session-logout="true"
              onClick={() => void remoteSession.logout()}
            >
              退出
            </button>
          </>
        )}
        <button
          type="button"
          id="btn-toggle-inspector"
          className={`orca-icon-btn${inspectorOpen ? " is-active" : ""}`}
          aria-pressed={inspectorOpen}
          aria-label={inspectorOpen ? "收起工作台" : "展开工作台"}
          title={inspectorOpen ? "收起右侧工作台" : "展开右侧工作台"}
          onClick={onToggleInspector}
        >
          <InspectorPanelIcon />
          {!inspectorOpen && (pendingCount > 0 || awaitingTakeoverCount > 0) && (
            <span className="orca-icon-corner-dot is-pulse" aria-hidden="true" />
          )}
        </button>
      </div>
    </header>
  );
}

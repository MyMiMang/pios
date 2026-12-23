import { useCallback, useEffect, useRef, useState } from "react";
import type { DepartmentView, RoleId } from "@pios/contracts";
import {
  canStepBack, canStepForward, closeOtherWorkbenchTabs, closeTabsForRoles, closeTabsToRight,
  closeWorkbenchTab, createInitialTabState, MAIN_CHAT_TAB, openOrFocusTab, pruneMissingRoleTabs,
  stepHistoryBack, stepHistoryForward, syncRoleTabTitles, type WorkbenchTab,
} from "../api/workbench-tabs.ts";
import type { InspectorTabId } from "../components/OrcaInspector.tsx";

function isNarrowViewport(): boolean {
  return typeof window !== "undefined" && window.innerWidth <= 900;
}

export function useOrcaWorkbenchLayout() {
  const [tabState, setTabState] = useState(createInitialTabState);
  const [isNarrow, setIsNarrow] = useState(isNarrowViewport);
  const [sidebarOpen, setSidebarOpen] = useState(() => !isNarrowViewport());
  const [inspectorOpen, setInspectorOpen] = useState(() => !isNarrowViewport());
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId>("scene");
  const [inspectorFocusSeq, setInspectorFocusSeq] = useState(0);
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitMode, setSplitMode] = useState<"artifact" | "import">("artifact");
  const prevNarrowRef = useRef(isNarrow);

  useEffect(() => {
    const onResize = () => {
      const narrow = window.innerWidth <= 900;
      setIsNarrow(narrow);
      if (narrow && !prevNarrowRef.current) {
        setSidebarOpen(false);
        setInspectorOpen(false);
      }
      prevNarrowRef.current = narrow;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const openTab = useCallback((tab: WorkbenchTab) => {
    setTabState(prev => openOrFocusTab(prev, tab));
    if (isNarrowViewport()) setSidebarOpen(false);
  }, []);

  const selectTab = useCallback((id: WorkbenchTab["id"]) => {
    setTabState(prev => {
      const target = prev.tabs.find(t => t.id === id);
      return target ? openOrFocusTab(prev, target) : prev;
    });
  }, []);

  const closeTab = useCallback((id: WorkbenchTab["id"]) => {
    setTabState(prev => closeWorkbenchTab(prev, id));
  }, []);

  const closeOtherTabs = useCallback((keepTabId: WorkbenchTab["id"]) => {
    setTabState(prev => closeOtherWorkbenchTabs(prev, keepTabId));
  }, []);

  const closeRightTabs = useCallback((tabId: WorkbenchTab["id"]) => {
    setTabState(prev => closeTabsToRight(prev, tabId));
  }, []);

  const closeRoleTabs = useCallback((roleIds: ReadonlySet<RoleId>) => {
    setTabState(prev => closeTabsForRoles(prev, roleIds));
  }, []);

  const syncRoleTitles = useCallback((departments: readonly DepartmentView[]) => {
    setTabState(prev => syncRoleTabTitles(prev, departments));
  }, []);

  const pruneRoleTabs = useCallback((validRoleIds: ReadonlySet<RoleId>) => {
    setTabState(prev => pruneMissingRoleTabs(prev, validRoleIds));
  }, []);

  const goBack = useCallback(() => setTabState(stepHistoryBack), []);
  const goForward = useCallback(() => setTabState(stepHistoryForward), []);

  const openSplitPane = useCallback((mode: "artifact" | "import") => {
    setSplitMode(mode);
    setSplitOpen(true);
    if (typeof window !== "undefined" && window.innerWidth <= 1600) {
      setInspectorOpen(false);
    }
    if (isNarrowViewport()) setSidebarOpen(false);
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarOpen(prev => {
      const next = !prev;
      if (next && isNarrowViewport()) setInspectorOpen(false);
      return next;
    });
  }, []);

  const toggleInspector = useCallback(() => {
    setInspectorOpen(prev => {
      const next = !prev;
      if (next && isNarrowViewport()) setSidebarOpen(false);
      return next;
    });
  }, []);

  const toggleSplit = useCallback(() => {
    setSplitOpen(prev => {
      const next = !prev;
      if (next && typeof window !== "undefined" && window.innerWidth <= 1600) {
        setInspectorOpen(false);
      }
      return next;
    });
  }, []);

  const openInspectorTab = useCallback((tab: InspectorTabId) => {
    setInspectorTab(tab);
    setInspectorOpen(true);
    setInspectorFocusSeq(seq => seq + 1);
    if (isNarrowViewport()) setSidebarOpen(false);
  }, []);

  const openPendingInbox = useCallback(() => {
    openInspectorTab("pending");
  }, [openInspectorTab]);

  const closeMobileDrawers = useCallback(() => {
    setSidebarOpen(false);
    setInspectorOpen(false);
  }, []);

  const activeTab = tabState.tabs.find(t => t.id === tabState.activeId) ?? MAIN_CHAT_TAB;

  return {
    tabs: tabState.tabs,
    activeTab,
    canBack: canStepBack(tabState),
    canForward: canStepForward(tabState),
    isNarrow,
    sidebarOpen,
    inspectorOpen,
    inspectorTab,
    inspectorFocusSeq,
    splitOpen,
    splitMode,
    setInspectorOpen,
    setInspectorTab,
    setSplitMode,
    setSplitOpen,
    openTab,
    selectTab,
    closeTab,
    closeOtherTabs,
    closeRightTabs,
    closeRoleTabs,
    syncRoleTitles,
    pruneRoleTabs,
    goBack,
    goForward,
    openSplitPane,
    toggleSidebar,
    toggleInspector,
    toggleSplit,
    openInspectorTab,
    openPendingInbox,
    closeMobileDrawers,
  };
}

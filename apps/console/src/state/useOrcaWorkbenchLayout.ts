import { useCallback, useEffect, useRef, useState } from "react";
import type { RoleId } from "@pios/contracts";
import {
  canStepBack, canStepForward, closeWorkbenchTab, createInitialTabState, MAIN_CHAT_TAB,
  openOrFocusTab, pruneMissingRoleTabs, stepHistoryBack, stepHistoryForward, type WorkbenchTab,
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
    if (isNarrowViewport()) setSidebarOpen(false);
  }, []);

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
    splitOpen,
    splitMode,
    setInspectorTab,
    setSplitMode,
    setSplitOpen,
    openTab,
    selectTab,
    closeTab,
    pruneRoleTabs,
    goBack,
    goForward,
    openSplitPane,
    toggleSidebar,
    toggleInspector,
    toggleSplit,
    openInspectorTab,
    closeMobileDrawers,
  };
}

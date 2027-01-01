import { useCallback, useEffect, useRef, useState } from "react";
import type { DepartmentView, RoleId } from "@pios/contracts";
import {
  clampStageWidth, closeStageTab as closeStageTabState, createInitialStageState,
  DEFAULT_STAGE_WIDTH, isWideWorkbenchTab, openOrFocusStageTab, pruneCustomStageTabs as pruneCustomStageTabsState,
  resolveEffectiveStageWidth, selectStageTab, syncCustomStageTabTitles as syncCustomStageTabTitlesState,
  updateGalleryStageIndex, writeSavedStageWidth,
  type DynamicStageTab, type StageTabId,
} from "../api/stage-tabs.ts";
import {
  canStepBack, canStepForward, closeOtherWorkbenchTabs, closeTabsForRoles, closeTabsToRight,
  closeWorkbenchTab, createInitialTabState, MAIN_CHAT_TAB, openOrFocusTab, pruneMissingRoleTabs,
  stepHistoryBack, stepHistoryForward, syncRoleTabTitles, type WorkbenchTab,
} from "../api/workbench-tab-state.ts";

function readViewportWidth(): number {
  return typeof window !== "undefined" ? window.innerWidth : 1440;
}

function isNarrowViewport(): boolean {
  return typeof window !== "undefined" && window.innerWidth <= 900;
}

export interface AutoCollapsedPanels {
  readonly sidebar: boolean;
  readonly inspector: boolean;
}

export interface ResponsivePanelState {
  readonly sidebarOpen: boolean;
  readonly inspectorPrefOpen: boolean;
  readonly inspectorWideOverride: boolean;
  readonly autoCollapsed: AutoCollapsedPanels;
}

export function resolveResponsivePanelTransition(
  prevNarrow: boolean,
  nextNarrow: boolean,
  current: ResponsivePanelState,
): ResponsivePanelState {
  if (!prevNarrow && nextNarrow) {
    return {
      sidebarOpen: false,
      inspectorPrefOpen: false,
      inspectorWideOverride: false,
      autoCollapsed: {
        sidebar: current.sidebarOpen,
        inspector: current.inspectorPrefOpen,
      },
    };
  }
  if (prevNarrow && !nextNarrow) {
    return {
      sidebarOpen: current.sidebarOpen || current.autoCollapsed.sidebar,
      inspectorPrefOpen: current.inspectorPrefOpen || current.autoCollapsed.inspector,
      inspectorWideOverride: current.inspectorWideOverride,
      autoCollapsed: { sidebar: false, inspector: false },
    };
  }
  return current;
}

export function useOrcaWorkbenchLayout() {
  const [tabState, setTabState] = useState(createInitialTabState);
  const [viewportWidth, setViewportWidth] = useState(readViewportWidth);
  const [isNarrow, setIsNarrow] = useState(isNarrowViewport);
  const [sidebarOpen, setSidebarOpen] = useState(() => !isNarrowViewport());
  const [inspectorPrefOpen, setInspectorPrefOpen] = useState(() => !isNarrowViewport());
  const [inspectorWideOverride, setInspectorWideOverride] = useState(false);
  const [stageState, setStageState] = useState(createInitialStageState);
  const [inspectorFocusSeq, setInspectorFocusSeq] = useState(0);
  const prevNarrowRef = useRef(isNarrow);
  const autoCollapsedRef = useRef<AutoCollapsedPanels>({ sidebar: false, inspector: false });
  const sidebarOpenRef = useRef(sidebarOpen);
  const inspectorPrefOpenRef = useRef(inspectorPrefOpen);
  const inspectorWideOverrideRef = useRef(inspectorWideOverride);

  const activeTab = tabState.tabs.find(t => t.id === tabState.activeId) ?? MAIN_CHAT_TAB;
  const isWideTab = isWideWorkbenchTab(activeTab.kind);
  const inspectorOpen = isWideTab ? inspectorWideOverride : inspectorPrefOpen;
  const effectiveStageWidthPx = resolveEffectiveStageWidth(stageState, viewportWidth, sidebarOpen);

  useEffect(() => {
    sidebarOpenRef.current = sidebarOpen;
    inspectorPrefOpenRef.current = inspectorPrefOpen;
    inspectorWideOverrideRef.current = inspectorWideOverride;
  }, [sidebarOpen, inspectorPrefOpen, inspectorWideOverride]);

  useEffect(() => {
    inspectorWideOverrideRef.current = false;
    setInspectorWideOverride(false);
  }, [activeTab.id]);

  useEffect(() => {
    const onResize = () => {
      const nextVp = window.innerWidth;
      const narrow = nextVp <= 900;
      setViewportWidth(nextVp);
      setIsNarrow(narrow);
      const prevNarrow = prevNarrowRef.current;
      if (prevNarrow !== narrow) {
        const next = resolveResponsivePanelTransition(prevNarrow, narrow, {
          sidebarOpen: sidebarOpenRef.current,
          inspectorPrefOpen: inspectorPrefOpenRef.current,
          inspectorWideOverride: inspectorWideOverrideRef.current,
          autoCollapsed: autoCollapsedRef.current,
        });
        sidebarOpenRef.current = next.sidebarOpen;
        inspectorPrefOpenRef.current = next.inspectorPrefOpen;
        inspectorWideOverrideRef.current = next.inspectorWideOverride;
        autoCollapsedRef.current = next.autoCollapsed;
        setSidebarOpen(next.sidebarOpen);
        setInspectorPrefOpen(next.inspectorPrefOpen);
        setInspectorWideOverride(next.inspectorWideOverride);
      }
      prevNarrowRef.current = narrow;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const openTab = useCallback((tab: WorkbenchTab) => {
    setTabState(prev => openOrFocusTab(prev, tab));
    if (isNarrowViewport()) sidebarOpenRef.current = false;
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

  const setInspectorOpen = useCallback((next: boolean) => {
    if (isWideTab) {
      inspectorWideOverrideRef.current = next;
      setInspectorWideOverride(next);
    } else {
      inspectorPrefOpenRef.current = next;
      setInspectorPrefOpen(next);
    }
  }, [isWideTab]);

  const toggleSidebar = useCallback(() => {
    const next = !sidebarOpenRef.current;
    sidebarOpenRef.current = next;
    setSidebarOpen(next);
    if (next && isNarrowViewport()) {
      inspectorPrefOpenRef.current = false;
      inspectorWideOverrideRef.current = false;
      setInspectorPrefOpen(false);
      setInspectorWideOverride(false);
    }
  }, []);

  const toggleInspector = useCallback(() => {
    if (isWideTab) {
      const next = !inspectorWideOverrideRef.current;
      inspectorWideOverrideRef.current = next;
      setInspectorWideOverride(next);
      if (next && isNarrowViewport()) {
        sidebarOpenRef.current = false;
        setSidebarOpen(false);
      }
      return;
    }
    const next = !inspectorPrefOpenRef.current;
    inspectorPrefOpenRef.current = next;
    setInspectorPrefOpen(next);
    if (next && isNarrowViewport()) {
      sidebarOpenRef.current = false;
      setSidebarOpen(false);
    }
  }, [isWideTab]);

  const setInspectorTab = useCallback((tab: StageTabId) => {
    setStageState(prev => selectStageTab(prev, tab));
  }, []);

  const revealStage = useCallback(() => {
    if (isWideTab) {
      inspectorWideOverrideRef.current = true;
      setInspectorWideOverride(true);
    } else {
      inspectorPrefOpenRef.current = true;
      setInspectorPrefOpen(true);
    }
    setInspectorFocusSeq(seq => seq + 1);
    if (isNarrowViewport()) {
      sidebarOpenRef.current = false;
      setSidebarOpen(false);
    }
  }, [isWideTab]);

  const openInspectorTab = useCallback((tab: StageTabId) => {
    setStageState(prev => selectStageTab(prev, tab));
    revealStage();
  }, [revealStage]);

  const openStageTab = useCallback((tab: DynamicStageTab) => {
    setStageState(prev => openOrFocusStageTab(prev, tab));
    revealStage();
  }, [revealStage]);

  const closeStageTab = useCallback((id: StageTabId) => {
    setStageState(prev => closeStageTabState(prev, id));
  }, []);

  const setGalleryIndex = useCallback((id: StageTabId, nextIndex: number) => {
    setStageState(prev => updateGalleryStageIndex(prev, id, nextIndex));
  }, []);

  const syncCustomStageTitles = useCallback((cards: readonly { readonly id: string; readonly title: string }[]) => {
    setStageState(prev => syncCustomStageTabTitlesState(prev, cards));
  }, []);

  const pruneCustomStageTabs = useCallback((validIds: ReadonlySet<string>) => {
    setStageState(prev => pruneCustomStageTabsState(prev, validIds));
  }, []);

  const setStageWidth = useCallback((px: number) => {
    const clamped = clampStageWidth(px, viewportWidth, sidebarOpen);
    writeSavedStageWidth(clamped);
    setStageState(prev => ({ ...prev, widthPx: clamped }));
  }, [viewportWidth, sidebarOpen]);

  const resetStageWidth = useCallback(() => {
    const clamped = clampStageWidth(DEFAULT_STAGE_WIDTH, viewportWidth, sidebarOpen);
    writeSavedStageWidth(clamped);
    setStageState(prev => ({ ...prev, widthPx: clamped }));
  }, [viewportWidth, sidebarOpen]);

  const openPendingInbox = useCallback(() => {
    openInspectorTab("pending");
  }, [openInspectorTab]);

  const closeMobileDrawers = useCallback(() => {
    sidebarOpenRef.current = false;
    inspectorPrefOpenRef.current = false;
    inspectorWideOverrideRef.current = false;
    setSidebarOpen(false);
    setInspectorPrefOpen(false);
    setInspectorWideOverride(false);
  }, []);

  return {
    tabs: tabState.tabs,
    activeTab,
    canBack: canStepBack(tabState),
    canForward: canStepForward(tabState),
    isNarrow,
    viewportWidth,
    isWideTab,
    sidebarOpen,
    inspectorOpen,
    inspectorTab: stageState.activeId,
    inspectorFocusSeq,
    stageState,
    effectiveStageWidthPx,
    setInspectorOpen,
    setInspectorTab,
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
    toggleSidebar,
    toggleInspector,
    openInspectorTab,
    openStageTab,
    closeStageTab,
    setGalleryIndex,
    syncCustomStageTitles,
    pruneCustomStageTabs,
    setStageWidth,
    resetStageWidth,
    openPendingInbox,
    closeMobileDrawers,
  };
}

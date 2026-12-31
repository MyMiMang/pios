import { useCallback, useMemo, useState } from "react";
import type { ChatApprovalCard, DepartmentView, RoleId, SegmentId, SegmentSummary, WorkProgress } from "@pios/contracts";
import { buildCommandPaletteItems, type CommandPaletteItem } from "../api/command-palette.ts";
import { hasNativeShell, pickNativeDirectory } from "../api/native-bridge.ts";
import type { ConsoleProjection, StreamDraft } from "../api/types.ts";
import { deriveWorkbenchMetrics } from "../api/workbench-metrics.ts";
import { useDesktopAlerts } from "./useDesktopAlerts.ts";
import { useGlobalShortcuts, type GlobalShortcutAction } from "./useGlobalShortcuts.ts";

export function useWorkbenchPaletteAndAlerts(params: {
  readonly enabled: boolean;
  readonly isDemo: boolean;
  readonly data: ConsoleProjection | null;
  readonly rawWorkProgress: readonly WorkProgress[];
  readonly pendingDesignCount: number;
  readonly chatApprovals: readonly ChatApprovalCard[];
  readonly activeStreams: readonly StreamDraft[];
  readonly trustGrantCount: number;
  readonly resolvedTheme: "dark" | "light";
  readonly settingsOpen: boolean;
  readonly sidebarOpen: boolean;
  readonly inspectorOpen: boolean;
  readonly segments: readonly SegmentSummary[];
  readonly departments: readonly DepartmentView[];
  readonly onOpenMain: () => void;
  readonly onOpenBoard: () => void;
  readonly onOpenPending: () => void;
  readonly onOpenGrowth: () => void;
  readonly onOpenFiles: () => void;
  readonly onOpenAutomation: () => void;
  readonly onOpenBrain: () => void;
  readonly onOpenSettings: () => void;
  readonly onToggleSettings: () => void;
  readonly onToggleTheme: () => void;
  readonly onToggleSidebar: () => void;
  readonly onToggleInspector: () => void;
  readonly onSelectSegment: (id: SegmentId) => void;
  readonly onOpenRole: (roleId: RoleId) => void;
  readonly onNewTopic: () => void;
  readonly onCreateDept: () => void;
  readonly onSetWorkspaceDir: (path: string) => Promise<unknown>;
  readonly onClearTrustGrants: () => void;
  readonly onShowToast: (msg: string) => void;
}): {
  readonly paletteOpen: boolean;
  readonly openPalette: () => void;
  readonly closePalette: () => void;
  readonly paletteItems: readonly CommandPaletteItem[];
} {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const totalPending = useMemo(() => (params.data ? deriveWorkbenchMetrics({
    data: params.data,
    isDemo: params.isDemo,
    rawWorkProgress: params.rawWorkProgress,
    chatApprovals: params.chatApprovals,
    pendingDesignCount: params.pendingDesignCount,
  }).totalPending : 0), [params.data, params.isDemo, params.rawWorkProgress, params.chatApprovals, params.pendingDesignCount]);

  useDesktopAlerts({
    enabled: params.enabled,
    data: params.data,
    chatApprovals: params.chatApprovals,
    activeStreams: params.activeStreams,
    totalPending,
  });

  const handleShortcut = useCallback((action: GlobalShortcutAction) => {
    if (action === "palette") { setPaletteOpen(v => !v); return; }
    setPaletteOpen(false);
    if (action === "new_topic") { params.onNewTopic(); return; }
    if (action === "board") { params.onOpenBoard(); return; }
    if (action === "toggle_sidebar") { if (!params.settingsOpen) params.onToggleSidebar(); return; }
    if (action === "toggle_settings") { params.onToggleSettings(); return; }
    if (action === "pending_or_inspector" && !params.settingsOpen) {
      if (totalPending > 0) params.onOpenPending();
      else params.onToggleInspector();
    }
  }, [params, totalPending]);

  useGlobalShortcuts({ enabled: params.enabled, onAction: handleShortcut });

  const handlePickWorkspaceDir = useCallback(() => {
    if (!hasNativeShell()) {
      params.onOpenSettings();
      params.onShowToast("可在设置中查看或配置默认工作目录");
      return;
    }
    void pickNativeDirectory().then(dir => {
      if (dir) void params.onSetWorkspaceDir(dir);
    });
  }, [params]);

  const paletteItems = useMemo(() => buildCommandPaletteItems({
    resolvedTheme: params.resolvedTheme,
    sidebarOpen: params.sidebarOpen,
    inspectorOpen: params.inspectorOpen,
    totalPending,
    trustGrantCount: params.trustGrantCount,
    segments: params.segments,
    departments: params.departments,
    onOpenMain: params.onOpenMain,
    onOpenBoard: params.onOpenBoard,
    onOpenPending: params.onOpenPending,
    onOpenGrowth: params.onOpenGrowth,
    onOpenFiles: params.onOpenFiles,
    onOpenAutomation: params.onOpenAutomation,
    onOpenBrain: params.onOpenBrain,
    onOpenSettings: params.onOpenSettings,
    onToggleTheme: params.onToggleTheme,
    onToggleSidebar: params.onToggleSidebar,
    onToggleInspector: params.onToggleInspector,
    onSelectSegment: params.onSelectSegment,
    onOpenRole: params.onOpenRole,
    onNewTopic: params.onNewTopic,
    onCreateDept: params.onCreateDept,
    onPickWorkspaceDir: handlePickWorkspaceDir,
    onClearTrustGrants: params.onClearTrustGrants,
  }), [params, totalPending, handlePickWorkspaceDir]);

  return {
    paletteOpen,
    openPalette: useCallback(() => setPaletteOpen(true), []),
    closePalette: useCallback(() => setPaletteOpen(false), []),
    paletteItems,
  };
}

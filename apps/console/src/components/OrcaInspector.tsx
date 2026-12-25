import { lazy, Suspense, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type {
  ApprovalId, ArtifactId, ArtifactSummary, BrowserLiveFrame, BrowserTarget, DepartmentId,
  DepartmentWorkspaceEntry, ImportedFileSummary, IncidentId, MissionId, ModelPick, ProxyProfile,
  RoleId, RunId, StageCard, StageCardSandboxView, TaskId, WorktreeDiffView, WorktreeMergeView,
  WorktreeRollbackView, WorktreeSummary,
} from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import { buildOrganizationCockpitSummary } from "../api/cockpit-format.ts";
import type { ContextMenuPoint } from "../api/context-menu.ts";
import { collectOwnerPendingSummary } from "../api/pending-inbox-format.ts";
import {
  clampStageWidth, DEFAULT_STAGE_WIDTH, MIN_STAGE_WIDTH,
  resolveExpandedStageWidth, resolveStageMaxWidth, type DynamicStageTab, type StageTabId,
} from "../api/stage-tabs.ts";
import { aggregateRoleSupervision, buildRoleNameMap, extractClosedApprovals } from "../api/supervision-format.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";
import {
  classifyDesktopDot, findRoleInDepartments, selectInspectorBrowserRole, type WorkbenchTab,
} from "../api/workbench-tabs.ts";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import type { ActionResult } from "../state/usePiSettingsActions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { OrcaInspectorConfigTab } from "./OrcaInspectorConfigTab.tsx";
import { OrcaStageBar } from "./OrcaStageBar.tsx";
import { OwnerPendingPanel } from "./OwnerPendingPanel.tsx";
import { StageBrowserTab } from "./StageBrowserTab.tsx";
import { StageDesktopTab } from "./StageDesktopTab.tsx";
import { StageDocumentTab, type StageDocumentActions } from "./StageDocumentTab.tsx";
import { StageFilesList } from "./StageFilesList.tsx";
import { StageMediaTab } from "./StageMediaTab.tsx";
import { StageSceneTab } from "./StageSceneTab.tsx";

const WorktreeGitPanel = lazy(() => import("./WorktreeGitPanel.tsx").then(m => ({ default: m.WorktreeGitPanel })));
const StageCustomCardTab = lazy(() => import("./StageCustomCardTab.tsx").then(m => ({ default: m.StageCustomCardTab })));
const NOOP_RETRY = async () => false;
const NOOP_RESOLVE = async () => false;
const NOOP_FEEDBACK = async () => false;

export type InspectorTabId = StageTabId;

export interface InspectorWorktreeActions {
  readonly worktrees: readonly WorktreeSummary[];
  readonly worktreeBusyId: TaskId | null;
  readonly refreshWorktrees: () => Promise<readonly WorktreeSummary[]>;
  readonly loadWorktreeDiff: (taskId: TaskId, maxDiffBytes?: number) => Promise<WorktreeDiffView | null>;
  readonly mergeWorktree: (taskId: TaskId) => Promise<WorktreeMergeView | null>;
  readonly rollbackWorktree: (taskId: TaskId) => Promise<WorktreeRollbackView | null>;
}

interface OrcaInspectorProps {
  readonly open: boolean;
  readonly isNarrow?: boolean | undefined;
  readonly sidebarOpen?: boolean | undefined;
  readonly viewportWidth?: number | undefined;
  readonly activeTab: InspectorTabId;
  readonly dynamicTabs?: readonly DynamicStageTab[] | undefined;
  readonly stageWidthPx?: number | undefined;
  readonly stageExpanded?: boolean | undefined;
  readonly focusSeq?: number | undefined;
  readonly approvalAuditPage?: ConsoleTransport["approvalAuditPage"];
  readonly onChangeTab: (tab: InspectorTabId) => void;
  readonly onCloseStageTab?: ((id: InspectorTabId) => void) | undefined;
  readonly onSelectGalleryIndex?: ((id: InspectorTabId, index: number) => void) | undefined;
  readonly onResizeStageWidth?: ((px: number) => void) | undefined;
  readonly onResetStageWidth?: (() => void) | undefined;
  readonly onToggleStageExpanded?: (() => void) | undefined;
  readonly onCloseInspector?: (() => void) | undefined;
  readonly docActions?: StageDocumentActions | undefined;
  readonly stageCards?: readonly StageCard[] | undefined;
  readonly resolvedTheme?: "dark" | "light" | undefined;
  readonly onOpenCustomCard?: ((cardId: string) => void) | undefined;
  readonly onRemoveStageCard?: ((cardId: string) => Promise<boolean>) | undefined;
  readonly onRequestStageSandbox?: ((cardId: string, theme: "dark" | "light", forceRefresh?: boolean) => Promise<StageCardSandboxView | null>) | undefined;
  readonly isDemo: boolean;
  readonly fullAccessEnabled: boolean;
  readonly data: ConsoleProjection;
  readonly channels: readonly ChannelOption[];
  readonly desktop: DesktopActions;
  readonly proxies: readonly ProxyProfile[];
  readonly piSession: PiSessionActions;
  readonly workbenchTab: WorkbenchTab;
  readonly selectedRoleId: RoleId | null;
  readonly focusBrowserRoleId?: RoleId | null | undefined;
  readonly frontModel?: ModelPick | undefined;
  readonly brainModel: ModelPick;
  readonly chatRoutesReady?: boolean | undefined;
  readonly chatRoutesBusy?: boolean | undefined;
  readonly workspaceDir: string | null;
  readonly departmentWorkspaces?: Readonly<Record<string, string>> | undefined;
  readonly deptWorkspaceBusyId?: DepartmentId | null | undefined;
  readonly escalationBusyId?: string | null | undefined;
  readonly browserBusyRunId: RunId | null;
  readonly browserReleaseNotice: { readonly roleId: RoleId; readonly text: string } | null;
  readonly onSelectRole: (roleId: RoleId) => void;
  readonly onOpenArtifactSplit: (id: ArtifactId) => void;
  readonly onOpenImportSplit: (id: string) => void;
  readonly onOpenAllFiles: () => void;
  readonly onRespondApproval: (id: ApprovalId, approve: boolean, answer?: string) => void;
  readonly onConfirmEffects: (missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onCancelMission?: ((id: MissionId) => void) | undefined;
  readonly onRestoreMission?: ((id: MissionId) => void) | undefined;
  readonly onGoFiles?: ((missionId: MissionId, artifactId?: ArtifactId | null) => void) | undefined;
  readonly onOpenDesktopSettings: () => void;
  readonly onSelectExecutiveModel: (pick: ModelPick) => void;
  readonly onSelectBrainModel: (pick: ModelPick) => void;
  readonly onSelectRoleModel: (roleId: RoleId, pick: ModelPick) => void;
  readonly onSetDepartmentWorkspace?: ((deptId: DepartmentId, path?: string | null) => Promise<ActionResult<DepartmentWorkspaceEntry>>) | undefined;
  readonly onOwnerRetryTask?: ((taskId: TaskId, opts?: { readonly incidentId?: IncidentId; readonly selection?: ModelPick; readonly note?: string }) => Promise<boolean>) | undefined;
  readonly onOwnerResolveIncident?: ((incidentId: IncidentId, note?: string) => Promise<boolean>) | undefined;
  readonly onOpenCreateDept: () => void;
  readonly onOpenEditDept?: ((deptId: DepartmentId) => void) | undefined;
  readonly onOpenHire: (deptId: DepartmentId) => void;
  readonly onOpenEditRole: (roleId: RoleId) => void;
  readonly onOpenRetireRole: (roleId: RoleId) => void;
  readonly onOpenArchiveDept: (deptId: DepartmentId) => void;
  readonly onArtifactContextMenu?: ((pos: ContextMenuPoint, artifact: ArtifactSummary) => void) | undefined;
  readonly onImportContextMenu?: ((pos: ContextMenuPoint, imp: ImportedFileSummary) => void) | undefined;
  readonly onHostTakeover: (roleId: RoleId) => void;
  readonly onHostRelease: (roleId: RoleId) => void;
  readonly onFetchBrowserFrame?: ((target: BrowserTarget) => Promise<BrowserLiveFrame | null>) | undefined;
  readonly worktrees?: InspectorWorktreeActions | undefined;
}

export function OrcaInspector({
  open, isNarrow = false, sidebarOpen = true, viewportWidth, activeTab, dynamicTabs = [], stageWidthPx = DEFAULT_STAGE_WIDTH,
  stageExpanded = false, focusSeq = 0, approvalAuditPage, onChangeTab, onCloseStageTab,
  onSelectGalleryIndex, onResizeStageWidth, onResetStageWidth, onToggleStageExpanded,
  onCloseInspector, docActions, stageCards = [], resolvedTheme = "dark", onOpenCustomCard,
  onRemoveStageCard, onRequestStageSandbox, isDemo, fullAccessEnabled, data, channels, desktop, piSession,
  workbenchTab, selectedRoleId, focusBrowserRoleId = null, frontModel, brainModel,
  chatRoutesReady = true, chatRoutesBusy = false, workspaceDir, departmentWorkspaces = {},
  deptWorkspaceBusyId = null, escalationBusyId = null, browserBusyRunId, browserReleaseNotice,
  onSelectRole, onOpenArtifactSplit, onOpenImportSplit, onOpenAllFiles, onRespondApproval,
  onConfirmEffects, onPauseMission, onResumeMission, onCancelMission, onRestoreMission, onGoFiles,
  onOpenDesktopSettings, onSelectExecutiveModel, onSelectBrainModel, onSelectRoleModel,
  onSetDepartmentWorkspace, onOwnerRetryTask, onOwnerResolveIncident, onOpenCreateDept,
  onOpenEditDept, onOpenHire, onOpenEditRole, onOpenRetireRole, onOpenArchiveDept,
  onArtifactContextMenu, onImportContextMenu, onHostTakeover, onHostRelease, onFetchBrowserFrame,
  worktrees,
}: OrcaInspectorProps) {
  const [preferredBrowserRoleId, setPreferredBrowserRoleId] = useState<RoleId | null>(null);
  const [resizing, setResizing] = useState(false);
  const inspBodyRef = useRef<HTMLDivElement | null>(null);
  const pendingPanelRef = useRef<HTMLElement | null>(null);
  const dragPointerIdRef = useRef<number | null>(null);
  const refreshWorktrees = worktrees?.refreshWorktrees;

  useEffect(() => { setPreferredBrowserRoleId(null); }, [workbenchTab.id]);

  useEffect(() => {
    if (!open || activeTab !== "pending" || focusSeq <= 0) return;
    if (inspBodyRef.current) inspBodyRef.current.scrollTop = 0;
    pendingPanelRef.current?.focus({ preventScroll: true });
  }, [open, activeTab, focusSeq]);

  useEffect(() => {
    if (open && activeTab === "files" && refreshWorktrees) void refreshWorktrees();
  }, [open, activeTab, refreshWorktrees]);

  const roleNames = useMemo(() => buildRoleNameMap(data.snapshot), [data.snapshot]);
  const supervision = useMemo(
    () => aggregateRoleSupervision(data.missionTrees, roleNames, data.completedMissionTrees),
    [data.missionTrees, data.completedMissionTrees, roleNames],
  );
  const closedApprovals = useMemo(
    () => extractClosedApprovals(data.missionTrees, data.completedMissionTrees, roleNames),
    [data.missionTrees, data.completedMissionTrees, roleNames],
  );
  const cockpitSummary = useMemo(
    () => buildOrganizationCockpitSummary({ snapshot: data.snapshot, supervision, fullAccessEnabled }),
    [data.snapshot, supervision, fullAccessEnabled],
  );
  const pendingSummary = useMemo(
    () => collectOwnerPendingSummary({
      snapshot: data.snapshot, approvals: data.approvals, chatApprovals: piSession.chatApprovals,
      scenes: data.scenes, ownerEscalatedIncidents: supervision.ownerEscalatedIncidents,
      unresolvedEffects: data.unresolvedEffects,
    }),
    [data.snapshot, data.approvals, piSession.chatApprovals, data.scenes, supervision.ownerEscalatedIncidents, data.unresolvedEffects],
  );
  const { awaitingTakeoverItems, totalPending } = pendingSummary;
  const desktopDot = classifyDesktopDot(desktop.status, desktop.uncertain);

  const activeRoleEntry = useMemo(() => {
    const targetId = workbenchTab.kind === "role" ? workbenchTab.roleId : selectedRoleId;
    return targetId ? findRoleInDepartments(data.snapshot.departments, targetId) : null;
  }, [workbenchTab, selectedRoleId, data.snapshot.departments]);
  const activeRoleSummary = activeRoleEntry ? (supervision.byRole[activeRoleEntry.role.id] ?? null) : null;
  const activeRoleMissionSummary = activeRoleEntry?.dept.missionId
    ? (supervision.byMission[activeRoleEntry.dept.missionId] ?? null)
    : null;
  const shouldShowRoleSupervision = useMemo(() => {
    if (!activeRoleEntry) return false;
    const hasInc = (activeRoleSummary?.activeIncidents.length ?? 0) > 0
      || (activeRoleEntry.role.kind === "head" && (activeRoleMissionSummary?.activeIncidents.length ?? 0) > 0);
    if (hasInc || (activeRoleSummary?.reassignedInCount ?? 0) > 0) return true;
    return workbenchTab.kind === "role" && (activeRoleSummary?.tasks.length ?? 0) > 0;
  }, [activeRoleEntry, activeRoleSummary, activeRoleMissionSummary, workbenchTab.kind]);

  const targetBrowserRoleId = preferredBrowserRoleId ?? focusBrowserRoleId;
  const execScene = data.scenes[data.snapshot.executive.id];
  const explicitExecBrowser = targetBrowserRoleId === data.snapshot.executive.id
    && Boolean(execScene && (execScene.awaitingTakeover || execScene.liveBrowser || execScene.lastPageSummary));
  const browserRole = explicitExecBrowser
    ? data.snapshot.executive
    : (selectInspectorBrowserRole(activeRoleEntry?.role ?? null, data.snapshot.departments, data.scenes, targetBrowserRoleId)
      ?? (execScene?.awaitingTakeover ? data.snapshot.executive : null));
  const browserScene = browserRole ? data.scenes[browserRole.id] ?? null : null;
  const hasLiveBrowser = Boolean(!isDemo && browserScene && (browserScene.awaitingTakeover || browserScene.liveBrowser));
  const activeDynamicTab = dynamicTabs.find(t => t.id === activeTab) ?? null;

  const maxStageWidth = resolveStageMaxWidth(viewportWidth, sidebarOpen);
  const effectiveWidth = stageExpanded
    ? resolveExpandedStageWidth(viewportWidth, sidebarOpen)
    : clampStageWidth(stageWidthPx, viewportWidth, sidebarOpen);
  const panelStyle = open && !isNarrow ? { width: effectiveWidth } : undefined;

  const handleResizerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (isNarrow || !onResizeStageWidth) return;
    e.preventDefault();
    dragPointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    setResizing(true);
  };
  const handleResizerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragPointerIdRef.current !== e.pointerId || !onResizeStageWidth || typeof window === "undefined") return;
    onResizeStageWidth(clampStageWidth(window.innerWidth - e.clientX, window.innerWidth, sidebarOpen));
  };
  const handleResizerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragPointerIdRef.current !== e.pointerId) return;
    dragPointerIdRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    setResizing(false);
  };

  return (
    <aside
      className={`orca-inspector${open ? "" : " is-hidden"}${stageExpanded ? " is-expanded" : ""}${resizing ? " is-resizing" : ""}`}
      style={panelStyle}
      aria-label="右侧多功能工作台"
      data-orca-inspector="true"
      data-stage-expanded={String(stageExpanded)}
    >
      {!isNarrow && (
        <div
          className={`orca-stage-resizer${resizing ? " is-dragging" : ""}`}
          role="separator" aria-orientation="vertical" aria-label="拖拽调整右侧工作台宽度"
          aria-valuemin={MIN_STAGE_WIDTH} aria-valuemax={maxStageWidth} aria-valuenow={effectiveWidth}
          tabIndex={0} data-stage-resizer="true" title="拖拽调整宽度（双击复位）"
          onPointerDown={handleResizerDown} onPointerMove={handleResizerMove}
          onPointerUp={handleResizerUp} onPointerCancel={handleResizerUp}
          onDoubleClick={() => onResetStageWidth?.()}
          onKeyDown={e => {
            if (!onResizeStageWidth) return;
            if (e.key === "ArrowLeft") { e.preventDefault(); onResizeStageWidth(clampStageWidth(effectiveWidth + 24, viewportWidth, sidebarOpen)); }
            else if (e.key === "ArrowRight") { e.preventDefault(); onResizeStageWidth(clampStageWidth(effectiveWidth - 24, viewportWidth, sidebarOpen)); }
            else if (e.key === "Enter") { e.preventDefault(); onResetStageWidth?.(); }
          }}
        />
      )}

      <OrcaStageBar
        activeTab={activeTab} dynamicTabs={dynamicTabs} totalPending={totalPending}
        awaitingTakeoverCount={awaitingTakeoverItems.length} hasLiveBrowser={hasLiveBrowser}
        desktopDot={desktopDot} stageExpanded={stageExpanded}
        onChangeTab={onChangeTab} onCloseStageTab={onCloseStageTab}
        onToggleStageExpanded={onToggleStageExpanded} onCloseInspector={onCloseInspector}
      />

      <div className={`orca-insp-body scroller${activeDynamicTab ? " is-stage-flush" : ""}`} ref={inspBodyRef}>
        {activeTab === "pending" && (
          <OwnerPendingPanel
            panelRef={pendingPanelRef} focusSeq={focusSeq} summary={pendingSummary} snapshot={data.snapshot}
            channels={channels} escalationBusyId={escalationBusyId} chatApprovalBusyId={piSession.approvalBusyId}
            onBackToScene={() => onChangeTab("scene")} onCloseInspector={onCloseInspector}
            onOpenTakeover={roleId => { setPreferredBrowserRoleId(roleId); onChangeTab("browser"); }}
            onRespondChatApproval={piSession.respondChatApproval} onRespondApproval={onRespondApproval}
            onConfirmEffects={onConfirmEffects} onOwnerRetryTask={onOwnerRetryTask ?? NOOP_RETRY}
            onOwnerResolveIncident={onOwnerResolveIncident ?? NOOP_RESOLVE}
          />
        )}

        {activeTab === "scene" && (
          <StageSceneTab
            isDemo={isDemo} data={data} channels={channels} piSession={piSession}
            cockpitSummary={cockpitSummary} pendingSummary={pendingSummary} supervision={supervision}
            closedApprovals={closedApprovals} approvalAuditPage={approvalAuditPage}
            activeRoleEntry={activeRoleEntry} activeRoleSummary={activeRoleSummary}
            activeRoleMissionSummary={activeRoleMissionSummary}
            shouldShowRoleSupervision={shouldShowRoleSupervision} escalationBusyId={escalationBusyId}
            onSelectRole={onSelectRole}
            onOpenBrowserTakeover={roleId => { setPreferredBrowserRoleId(roleId); onChangeTab("browser"); }}
            onRespondApproval={onRespondApproval} onConfirmEffects={onConfirmEffects}
            onPauseMission={onPauseMission} onResumeMission={onResumeMission}
            onCancelMission={onCancelMission} onRestoreMission={onRestoreMission} onGoFiles={onGoFiles}
            onOwnerRetryTask={onOwnerRetryTask} onOwnerResolveIncident={onOwnerResolveIncident}
          />
        )}

        {activeTab === "files" && (
          <>
            <StageFilesList
              stageCards={stageCards} artifacts={data.artifacts} importedFiles={data.importedFiles}
              onOpenCustomCard={onOpenCustomCard} onRemoveStageCard={onRemoveStageCard}
              onOpenArtifactSplit={onOpenArtifactSplit} onOpenImportSplit={onOpenImportSplit}
              onOpenAllFiles={onOpenAllFiles} onArtifactContextMenu={onArtifactContextMenu}
              onImportContextMenu={onImportContextMenu}
            />

            {worktrees && (
              <Suspense fallback={<div className="notice-box">正在加载代码分支…</div>}>
                <WorktreeGitPanel
                  worktrees={worktrees.worktrees} busyTaskId={worktrees.worktreeBusyId}
                  onRefresh={worktrees.refreshWorktrees} onLoadDiff={worktrees.loadWorktreeDiff}
                  onMerge={worktrees.mergeWorktree} onRollback={worktrees.rollbackWorktree}
                />
              </Suspense>
            )}
          </>
        )}

        {activeTab === "browser" && (
          <StageBrowserTab
            isDemo={isDemo} browserRole={browserRole} browserScene={browserScene}
            awaitingTakeoverItems={awaitingTakeoverItems.map(i => ({ roleId: i.roleId, roleName: i.roleName }))}
            browserBusyRunId={browserBusyRunId} browserReleaseNotice={browserReleaseNotice}
            onSelectBrowserRole={setPreferredBrowserRoleId}
            onHostTakeover={onHostTakeover} onHostRelease={onHostRelease} onFetchBrowserFrame={onFetchBrowserFrame}
          />
        )}

        {activeTab === "desktop" && (
          <StageDesktopTab desktop={desktop} onOpenDesktopSettings={onOpenDesktopSettings} />
        )}

        {activeTab === "config" && (
          <OrcaInspectorConfigTab
            workbenchTab={workbenchTab} activeRoleEntry={activeRoleEntry}
            activeDeptCount={data.snapshot.departments.filter(d => d.lifecycle !== "archived").length}
            channels={channels} frontModel={frontModel ?? data.snapshot.executive.profile.modelRoute}
            brainModel={brainModel} chatRoutesReady={chatRoutesReady} chatRoutesBusy={chatRoutesBusy}
            workspaceDir={workspaceDir} departmentWorkspaces={departmentWorkspaces}
            deptWorkspaceBusyId={deptWorkspaceBusyId}
            onSelectExecutiveModel={onSelectExecutiveModel} onSelectBrainModel={onSelectBrainModel}
            onSelectRoleModel={onSelectRoleModel} onSetDepartmentWorkspace={onSetDepartmentWorkspace}
            onOpenCreateDept={onOpenCreateDept} onOpenEditDept={onOpenEditDept} onOpenHire={onOpenHire}
            onOpenEditRole={onOpenEditRole} onOpenRetireRole={onOpenRetireRole}
            onOpenArchiveDept={onOpenArchiveDept}
          />
        )}

        {activeDynamicTab && (activeDynamicTab.kind === "artifact" || activeDynamicTab.kind === "import") && docActions && (
          <StageDocumentTab
            isDemo={isDemo} data={data} mode={activeDynamicTab.kind}
            artifactId={activeDynamicTab.kind === "artifact" ? activeDynamicTab.artifactId : null}
            importId={activeDynamicTab.kind === "import" ? activeDynamicTab.importId : null}
            actions={docActions} onClose={() => onCloseStageTab?.(activeDynamicTab.id)}
          />
        )}

        {activeDynamicTab && (activeDynamicTab.kind === "video" || activeDynamicTab.kind === "gallery") && (
          <StageMediaTab
            tab={activeDynamicTab}
            onSelectGalleryIndex={idx => onSelectGalleryIndex?.(activeDynamicTab.id, idx)}
          />
        )}

        {activeDynamicTab && activeDynamicTab.kind === "custom" && (
          <Suspense fallback={<div className="notice-box">正在加载工作台视图…</div>}>
            <StageCustomCardTab
              key={activeDynamicTab.cardId}
              card={stageCards.find(c => c.id === activeDynamicTab.cardId) ?? null}
              isDemo={isDemo}
              resolvedTheme={resolvedTheme}
              onSendFeedback={docActions?.onSendFeedback ?? NOOP_FEEDBACK}
              feedbackDisabled={docActions?.feedbackDisabled}
              feedbackDisabledReason={docActions?.feedbackDisabledReason}
              onRequestSandbox={onRequestStageSandbox}
              onRemoveCard={onRemoveStageCard}
            />
          </Suspense>
        )}
      </div>
    </aside>
  );
}

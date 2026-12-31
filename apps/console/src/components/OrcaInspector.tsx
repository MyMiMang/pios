import {
  lazy, Suspense, useEffect, useMemo, useRef, useState,
  type CSSProperties, type PointerEvent as ReactPointerEvent,
} from "react";
import type {
  ApprovalId, ArtifactId, ArtifactSummary, BrowserLiveFrame, BrowserTarget, DepartmentId,
  DepartmentWorkspaceEntry, ImportedFileSummary, IncidentId, MissionId, ModelPick, ProxyProfile,
  RoleId, RunId, StageCard, StageCardSandboxView, TaskId, WorktreeDiffView, WorktreeMergeView,
  WorktreeRollbackView, WorktreeSummary,
} from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import { buildOrganizationCockpitSummary } from "../api/cockpit-format.ts";
import type { ContextMenuPoint } from "../api/context-menu.ts";
import type { RespondHeadDecisionInput } from "../api/host-head-decisions.ts";
import { collectOwnerPendingSummary } from "../api/pending-inbox-format.ts";
import {
  clampStageWidth, DEFAULT_STAGE_WIDTH, MIN_STAGE_WIDTH,
  resolveStageMaxWidth, type DynamicStageTab, type StageTabId,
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
  readonly focusSeq?: number | undefined;
  readonly approvalAuditPage?: ConsoleTransport["approvalAuditPage"];
  readonly onChangeTab: (tab: InspectorTabId) => void;
  readonly onCloseStageTab?: ((id: InspectorTabId) => void) | undefined;
  readonly onSelectGalleryIndex?: ((id: InspectorTabId, index: number) => void) | undefined;
  readonly onResizeStageWidth?: ((px: number) => void) | undefined;
  readonly onResetStageWidth?: (() => void) | undefined;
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
  readonly onOpenAllFiles?: (() => void) | undefined;
  readonly onOpenBoard?: (() => void) | undefined;
  readonly onImportLocalFile?: ((file: File) => Promise<ImportedFileSummary | null>) | undefined;
  readonly importBusyKey?: string | null | undefined;
  readonly onRespondApproval: (
    id: ApprovalId,
    approve: boolean,
    answer?: string,
    trustScope?: "once" | "mission",
  ) => void;
  readonly headDecisionBusyId?: string | null | undefined;
  readonly onRespondHeadDecision?: ((input: RespondHeadDecisionInput) => Promise<boolean>) | undefined;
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
  focusSeq = 0, approvalAuditPage, onChangeTab, onCloseStageTab,
  onSelectGalleryIndex, onResizeStageWidth, onResetStageWidth,
  onCloseInspector, docActions, stageCards = [], resolvedTheme = "dark", onOpenCustomCard,
  onRemoveStageCard, onRequestStageSandbox, isDemo, fullAccessEnabled, data, channels, desktop, piSession,
  workbenchTab, selectedRoleId, focusBrowserRoleId = null, frontModel, brainModel,
  chatRoutesReady = true, chatRoutesBusy = false, workspaceDir, departmentWorkspaces = {},
  deptWorkspaceBusyId = null, escalationBusyId = null, browserBusyRunId, browserReleaseNotice,
  onSelectRole, onOpenArtifactSplit, onOpenImportSplit, onOpenAllFiles, onOpenBoard, onImportLocalFile, importBusyKey, onRespondApproval,
  headDecisionBusyId = null, onRespondHeadDecision,
  onConfirmEffects, onPauseMission, onResumeMission, onCancelMission, onRestoreMission, onGoFiles,
  onOpenDesktopSettings, onSelectExecutiveModel, onSelectBrainModel, onSelectRoleModel,
  onSetDepartmentWorkspace, onOwnerRetryTask, onOwnerResolveIncident, onOpenCreateDept,
  onOpenEditDept, onOpenHire, onOpenEditRole, onOpenRetireRole, onOpenArchiveDept,
  onArtifactContextMenu, onImportContextMenu, onHostTakeover, onHostRelease, onFetchBrowserFrame,
  worktrees,
}: OrcaInspectorProps) {
  const [preferredBrowserRoleId, setPreferredBrowserRoleId] = useState<RoleId | null>(null);
  const [resizing, setResizing] = useState(false);
  const asideRef = useRef<HTMLElement | null>(null);
  const resizerRef = useRef<HTMLDivElement | null>(null);
  const inspBodyRef = useRef<HTMLDivElement | null>(null);
  const pendingPanelRef = useRef<HTMLElement | null>(null);
  const dragPointerIdRef = useRef<number | null>(null);
  const dragStartWidthRef = useRef<number>(DEFAULT_STAGE_WIDTH);
  const dragWidthRef = useRef<number | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const refreshWorktrees = worktrees?.refreshWorktrees;

  useEffect(() => () => {
    dragPointerIdRef.current = null;
    if (dragRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
  }, []);

  useEffect(() => { setPreferredBrowserRoleId(null); }, [workbenchTab.id]);

  useEffect(() => {
    if (!open || activeTab !== "pending" || focusSeq <= 0) return;
    if (inspBodyRef.current) inspBodyRef.current.scrollTop = 0;
    const body = inspBodyRef.current?.querySelector<HTMLElement>(".stage-panel-body");
    if (body) body.scrollTop = 0;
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
  const effectiveWidth = clampStageWidth(stageWidthPx, viewportWidth, sidebarOpen);
  const panelStyle: (CSSProperties & { readonly "--stage-drag-w"?: string }) | undefined = open && !isNarrow
    ? { "--stage-drag-w": `${effectiveWidth}px` }
    : undefined;

  const flushDragWidthToDom = () => {
    dragRafRef.current = null;
    const next = dragWidthRef.current;
    if (next === null) return;
    asideRef.current?.style.setProperty("--stage-drag-w", `${next}px`);
    resizerRef.current?.setAttribute("aria-valuenow", String(next));
  };

  const handleResizerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (isNarrow || !onResizeStageWidth) return;
    e.preventDefault();
    dragPointerIdRef.current = e.pointerId;
    dragStartWidthRef.current = effectiveWidth;
    dragWidthRef.current = effectiveWidth;
    e.currentTarget.setPointerCapture(e.pointerId);
    setResizing(true);
  };
  const handleResizerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragPointerIdRef.current !== e.pointerId || !onResizeStageWidth || typeof window === "undefined") return;
    dragWidthRef.current = clampStageWidth(window.innerWidth - e.clientX, window.innerWidth, sidebarOpen);
    if (dragRafRef.current === null) {
      dragRafRef.current = window.requestAnimationFrame(flushDragWidthToDom);
    }
  };
  const handleResizerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragPointerIdRef.current !== e.pointerId) return;
    dragPointerIdRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (dragRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    const committed = dragWidthRef.current;
    dragWidthRef.current = null;
    setResizing(false);
    if (committed !== null && onResizeStageWidth) {
      asideRef.current?.style.setProperty("--stage-drag-w", `${committed}px`);
      resizerRef.current?.setAttribute("aria-valuenow", String(committed));
      onResizeStageWidth(committed);
    }
  };
  const handleResizerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragPointerIdRef.current !== e.pointerId) return;
    dragPointerIdRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (dragRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    dragWidthRef.current = null;
    const rollback = dragStartWidthRef.current;
    asideRef.current?.style.setProperty("--stage-drag-w", `${rollback}px`);
    resizerRef.current?.setAttribute("aria-valuenow", String(rollback));
    setResizing(false);
  };

  return (
    <aside
      ref={asideRef}
      className={`orca-inspector${open ? (isNarrow ? "" : " pios-pane-from-right") : " is-hidden"}${resizing ? " is-resizing" : ""}`}
      style={panelStyle}
      aria-label="右侧多功能工作台"
      data-orca-inspector="true"
    >
      {!isNarrow && (
        <div
          ref={resizerRef}
          className={`orca-stage-resizer${resizing ? " is-dragging" : ""}`}
          role="separator" aria-orientation="vertical" aria-label="拖拽调整右侧工作台宽度"
          aria-valuemin={MIN_STAGE_WIDTH} aria-valuemax={maxStageWidth} aria-valuenow={effectiveWidth}
          tabIndex={0} data-stage-resizer="true" title="拖拽调整宽度（双击复位）"
          onPointerDown={handleResizerDown} onPointerMove={handleResizerMove}
          onPointerUp={handleResizerUp} onPointerCancel={handleResizerCancel}
          onLostPointerCapture={handleResizerCancel}
          onDoubleClick={() => onResetStageWidth?.()}
          onKeyDown={e => {
            if (!onResizeStageWidth) return;
            if (e.key === "ArrowLeft") { e.preventDefault(); onResizeStageWidth(clampStageWidth(effectiveWidth + 24, viewportWidth, sidebarOpen)); }
            else if (e.key === "ArrowRight") { e.preventDefault(); onResizeStageWidth(clampStageWidth(effectiveWidth - 24, viewportWidth, sidebarOpen)); }
            else if (e.key === "Enter") { e.preventDefault(); onResetStageWidth?.(); }
          }}
        >
          <span className="orca-stage-resizer-grip" aria-hidden="true" />
        </div>
      )}

      <OrcaStageBar
        activeTab={activeTab} dynamicTabs={dynamicTabs} totalPending={totalPending}
        awaitingTakeoverCount={awaitingTakeoverItems.length} hasLiveBrowser={hasLiveBrowser}
        desktopDot={desktopDot}
        onChangeTab={onChangeTab} onCloseStageTab={onCloseStageTab}
      />

      <div className="orca-insp-viewport" ref={inspBodyRef} data-stage-viewport="true">
        {activeTab === "pending" && (
          <OwnerPendingPanel
            key={activeTab}
            panelRef={pendingPanelRef} focusSeq={focusSeq} summary={pendingSummary} snapshot={data.snapshot}
            channels={channels} escalationBusyId={escalationBusyId} chatApprovalBusyId={piSession.approvalBusyId}
            headDecisionBusyId={headDecisionBusyId} onRespondHeadDecision={onRespondHeadDecision}
            approvalTrust={piSession.approvalTrust} trustGrantBusy={piSession.trustGrantBusy}
            onClearApprovalGrants={piSession.clearApprovalGrants}
            onBackToScene={() => onChangeTab("scene")} onCloseInspector={onCloseInspector}
            onOpenTakeover={roleId => { setPreferredBrowserRoleId(roleId); onChangeTab("browser"); }}
            onRespondChatApproval={(id, dec, scope) => piSession.respondChatApproval(id, dec, undefined, scope)}
            onRespondApproval={onRespondApproval}
            onConfirmEffects={onConfirmEffects} onOwnerRetryTask={onOwnerRetryTask ?? NOOP_RETRY}
            onOwnerResolveIncident={onOwnerResolveIncident ?? NOOP_RESOLVE}
          />
        )}

        {activeTab === "scene" && (
          <StageSceneTab
            key={activeTab}
            isDemo={isDemo} data={data} channels={channels} piSession={piSession}
            cockpitSummary={cockpitSummary} pendingSummary={pendingSummary} supervision={supervision}
            closedApprovals={closedApprovals} approvalAuditPage={approvalAuditPage}
            activeRoleEntry={activeRoleEntry} activeRoleSummary={activeRoleSummary}
            activeRoleMissionSummary={activeRoleMissionSummary}
            shouldShowRoleSupervision={shouldShowRoleSupervision} escalationBusyId={escalationBusyId}
            headDecisionBusyId={headDecisionBusyId} onRespondHeadDecision={onRespondHeadDecision}
            onSelectRole={onSelectRole}
            onOpenBrowserTakeover={roleId => { setPreferredBrowserRoleId(roleId); onChangeTab("browser"); }}
            onRespondApproval={onRespondApproval} onConfirmEffects={onConfirmEffects}
            onPauseMission={onPauseMission} onResumeMission={onResumeMission}
            onCancelMission={onCancelMission} onRestoreMission={onRestoreMission} onGoFiles={onGoFiles}
            onOpenBoard={onOpenBoard}
            onOwnerRetryTask={onOwnerRetryTask} onOwnerResolveIncident={onOwnerResolveIncident}
          />
        )}

        {activeTab === "files" && (
          <StageFilesList
            key={activeTab}
            stageCards={stageCards} artifacts={data.artifacts} importedFiles={data.importedFiles}
            onOpenCustomCard={onOpenCustomCard} onRemoveStageCard={onRemoveStageCard}
            onOpenArtifactSplit={onOpenArtifactSplit} onOpenImportSplit={onOpenImportSplit}
            onOpenAllFiles={onOpenAllFiles} onArtifactContextMenu={onArtifactContextMenu}
            onImportContextMenu={onImportContextMenu}
            onImportLocalFile={onImportLocalFile} importBusyKey={importBusyKey} worktrees={worktrees}
          />
        )}

        {activeTab === "browser" && (
          <StageBrowserTab
            key={activeTab}
            isDemo={isDemo} browserRole={browserRole} browserScene={browserScene}
            awaitingTakeoverItems={awaitingTakeoverItems.map(i => ({ roleId: i.roleId, roleName: i.roleName }))}
            browserBusyRunId={browserBusyRunId} browserReleaseNotice={browserReleaseNotice}
            onSelectBrowserRole={setPreferredBrowserRoleId}
            onHostTakeover={onHostTakeover} onHostRelease={onHostRelease} onFetchBrowserFrame={onFetchBrowserFrame}
          />
        )}

        {activeTab === "desktop" && (
          <StageDesktopTab key={activeTab} desktop={desktop} onOpenDesktopSettings={onOpenDesktopSettings} />
        )}

        {activeTab === "config" && (
          <OrcaInspectorConfigTab
            key={activeTab}
            workbenchTab={workbenchTab} executiveId={data.snapshot.executive.id} activeRoleEntry={activeRoleEntry}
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
            key={activeTab}
            isDemo={isDemo} data={data} mode={activeDynamicTab.kind}
            artifactId={activeDynamicTab.kind === "artifact" ? activeDynamicTab.artifactId : null}
            importId={activeDynamicTab.kind === "import" ? activeDynamicTab.importId : null}
            actions={docActions} onClose={() => onCloseStageTab?.(activeDynamicTab.id)}
          />
        )}

        {activeDynamicTab && (activeDynamicTab.kind === "video" || activeDynamicTab.kind === "gallery") && (
          <StageMediaTab
            key={activeTab}
            tab={activeDynamicTab}
            onSelectGalleryIndex={idx => onSelectGalleryIndex?.(activeDynamicTab.id, idx)}
          />
        )}

        {activeDynamicTab && activeDynamicTab.kind === "custom" && (
          <Suspense fallback={<div className="notice-box">正在加载工作台视图…</div>}>
            <StageCustomCardTab
              key={activeTab}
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

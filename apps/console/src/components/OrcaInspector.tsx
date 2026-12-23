import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalId, ArtifactId, ArtifactSummary, BrowserLiveFrame, BrowserTarget, DepartmentId,
  DepartmentWorkspaceEntry, ImportedFileSummary, IncidentId, MissionId, ModelPick, ProxyProfile,
  RoleId, RunId, TaskId, WorktreeDiffView, WorktreeMergeView, WorktreeRollbackView, WorktreeSummary,
} from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import { buildOrganizationCockpitSummary } from "../api/cockpit-format.ts";
import type { ContextMenuPoint } from "../api/context-menu.ts";
import { desktopText } from "../api/desktop-format.ts";
import { collectOwnerPendingSummary } from "../api/pending-inbox-format.ts";
import {
  aggregateRoleSupervision, buildRoleNameMap, extractClosedApprovals,
} from "../api/supervision-format.ts";
import { formatFileSize } from "../api/tools-admin-format.ts";
import type { ConsoleProjection, ConsoleTransport } from "../api/types.ts";
import {
  classifyDesktopDot, findRoleInDepartments, selectInspectorBrowserRole, type WorkbenchTab,
} from "../api/workbench-tabs.ts";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import type { ActionResult } from "../state/usePiSettingsActions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { ChatApprovalInline } from "./ChatApprovalInline.tsx";
import { InlineConfirmCard, UnresolvedEffectCard } from "./ChatCards.tsx";
import { ClosedCardsHistoryDisclosure } from "./ClosedCardsHistoryDisclosure.tsx";
import { GlobalMissionsBoard } from "./GlobalMissionsBoard.tsx";
import { OrcaInspectorConfigTab } from "./OrcaInspectorConfigTab.tsx";
import { OrganizationCockpitStrip } from "./OrganizationCockpitStrip.tsx";
import { OwnerEscalationCardList } from "./OwnerEscalationCard.tsx";
import { OwnerPendingPanel } from "./OwnerPendingPanel.tsx";
import { RoleSupervisionPanel } from "./SupervisionStrip.tsx";

const DesktopExchangeCard = lazy(() => import("./DesktopExchangeCard.tsx").then(m => ({ default: m.DesktopExchangeCard })));
const DesktopScreen = lazy(() => import("./DesktopScreen.tsx").then(m => ({ default: m.DesktopScreen })));
const HostBrowserPanel = lazy(() => import("./HostBrowserPanel.tsx").then(m => ({ default: m.HostBrowserPanel })));
const WorktreeGitPanel = lazy(() => import("./WorktreeGitPanel.tsx").then(m => ({ default: m.WorktreeGitPanel })));

const NOOP_RETRY = async () => false;
const NOOP_RESOLVE = async () => false;

export type InspectorTabId = "pending" | "scene" | "files" | "desktop" | "config";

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
  readonly activeTab: InspectorTabId;
  readonly focusSeq?: number | undefined;
  readonly approvalAuditPage?: ConsoleTransport["approvalAuditPage"];
  readonly onChangeTab: (tab: InspectorTabId) => void;
  readonly onCloseInspector?: (() => void) | undefined;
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
  open,
  activeTab,
  focusSeq = 0,
  approvalAuditPage,
  onChangeTab,
  onCloseInspector,
  isDemo,
  fullAccessEnabled,
  data,
  channels,
  desktop,
  piSession,
  workbenchTab,
  selectedRoleId,
  focusBrowserRoleId = null,
  frontModel,
  brainModel,
  chatRoutesReady = true,
  chatRoutesBusy = false,
  workspaceDir,
  departmentWorkspaces = {},
  deptWorkspaceBusyId = null,
  escalationBusyId = null,
  browserBusyRunId,
  browserReleaseNotice,
  onSelectRole,
  onOpenArtifactSplit,
  onOpenImportSplit,
  onOpenAllFiles,
  onRespondApproval,
  onConfirmEffects,
  onPauseMission,
  onResumeMission,
  onCancelMission, onRestoreMission,
  onGoFiles,
  onOpenDesktopSettings,
  onSelectExecutiveModel,
  onSelectBrainModel,
  onSelectRoleModel,
  onSetDepartmentWorkspace,
  onOwnerRetryTask,
  onOwnerResolveIncident,
  onOpenCreateDept,
  onOpenEditDept,
  onOpenHire,
  onOpenEditRole,
  onOpenRetireRole,
  onOpenArchiveDept,
  onArtifactContextMenu,
  onImportContextMenu,
  onHostTakeover,
  onHostRelease,
  onFetchBrowserFrame,
  worktrees,
}: OrcaInspectorProps) {
  const [preferredBrowserRoleId, setPreferredBrowserRoleId] = useState<RoleId | null>(null);
  const inspBodyRef = useRef<HTMLDivElement | null>(null);
  const pendingPanelRef = useRef<HTMLElement | null>(null);
  const refreshWorktrees = worktrees?.refreshWorktrees;

  useEffect(() => {
    setPreferredBrowserRoleId(null);
  }, [workbenchTab.id]);

  useEffect(() => {
    if (!open || activeTab !== "pending" || focusSeq <= 0) return;
    if (inspBodyRef.current) inspBodyRef.current.scrollTop = 0;
    pendingPanelRef.current?.focus({ preventScroll: true });
  }, [open, activeTab, focusSeq]);

  useEffect(() => {
    if (open && activeTab === "files" && refreshWorktrees) {
      void refreshWorktrees();
    }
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
      snapshot: data.snapshot,
      approvals: data.approvals,
      chatApprovals: piSession.chatApprovals,
      scenes: data.scenes,
      ownerEscalatedIncidents: supervision.ownerEscalatedIncidents,
      unresolvedEffects: data.unresolvedEffects,
    }),
    [data.snapshot, data.approvals, piSession.chatApprovals, data.scenes, supervision.ownerEscalatedIncidents, data.unresolvedEffects],
  );
  const {
    pendingApprovals, pendingChatApprovals, awaitingTakeoverItems,
    ownerEscalatedIncidents: ownerEscalations, totalPending,
  } = pendingSummary;
  const desktopDot = classifyDesktopDot(desktop.status, desktop.uncertain);
  const desktopTabDot = awaitingTakeoverItems.length > 0 ? "warn" : desktopDot;

  const activeRoleEntry = useMemo(() => {
    const targetId = workbenchTab.kind === "role" ? workbenchTab.roleId : selectedRoleId;
    return targetId ? findRoleInDepartments(data.snapshot.departments, targetId) : null;
  }, [workbenchTab, selectedRoleId, data.snapshot.departments]);

  const activeRoleSummary = activeRoleEntry
    ? (supervision.byRole[activeRoleEntry.role.id] ?? null)
    : null;
  const activeRoleMissionSummary = activeRoleEntry?.dept.missionId
    ? (supervision.byMission[activeRoleEntry.dept.missionId] ?? null)
    : null;
  const shouldShowRoleSupervision = useMemo(() => {
    if (!activeRoleEntry) return false;
    const hasRoleIncidents = (activeRoleSummary?.activeIncidents.length ?? 0) > 0
      || (activeRoleEntry.role.kind === "head" && (activeRoleMissionSummary?.activeIncidents.length ?? 0) > 0);
    const hasReassignments = (activeRoleSummary?.reassignedInCount ?? 0) > 0;
    if (hasRoleIncidents || hasReassignments) return true;
    return workbenchTab.kind === "role" && (activeRoleSummary?.tasks.length ?? 0) > 0;
  }, [activeRoleEntry, activeRoleSummary, activeRoleMissionSummary, workbenchTab.kind]);

  const desktopStatus = desktop.status;
  const desktopRunning = !desktop.uncertain && desktopStatus?.state === "running" && !desktopStatus.operation;
  const desktopBusy = Boolean(desktop.pending || desktopStatus?.operation);
  const desktopCopy = desktopStatus ? desktopText(desktopStatus) : null;

  const targetBrowserRoleId = preferredBrowserRoleId ?? focusBrowserRoleId;
  const execScene = data.scenes[data.snapshot.executive.id];
  const explicitExecBrowser = targetBrowserRoleId === data.snapshot.executive.id
    && Boolean(execScene && (execScene.awaitingTakeover || execScene.liveBrowser || execScene.lastPageSummary));
  const browserRole = explicitExecBrowser
    ? data.snapshot.executive
    : (selectInspectorBrowserRole(
      activeRoleEntry?.role ?? null,
      data.snapshot.departments,
      data.scenes,
      targetBrowserRoleId,
    ) ?? (execScene?.awaitingTakeover ? data.snapshot.executive : null));
  const browserScene = browserRole ? data.scenes[browserRole.id] ?? null : null;

  return (
    <aside
      className={`orca-inspector${open ? "" : " is-hidden"}`}
      aria-label="右侧情境检视栏"
      data-orca-inspector="true"
    >
      <div className="orca-insp-tabs" role="tablist" aria-label="检视栏分类">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "scene"}
          className={`orca-insp-tab${activeTab === "scene" ? " is-active" : ""}`}
          data-inspector-tab="scene"
          onClick={() => onChangeTab("scene")}
        >
          <span>现场</span>
          {totalPending > 0 && <span className="orca-side-badge tabular">{totalPending}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "files"}
          className={`orca-insp-tab${activeTab === "files" ? " is-active" : ""}`}
          data-inspector-tab="files"
          onClick={() => onChangeTab("files")}
        >
          文件
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "desktop"}
          className={`orca-insp-tab${activeTab === "desktop" ? " is-active" : ""}`}
          data-inspector-tab="desktop"
          onClick={() => onChangeTab("desktop")}
        >
          <span className={`dot${desktopTabDot === "ok" ? "" : ` ${desktopTabDot}`}`} aria-hidden="true" />
          <span>助理电脑</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "config"}
          className={`orca-insp-tab${activeTab === "config" ? " is-active" : ""}`}
          data-inspector-tab="config"
          onClick={() => onChangeTab("config")}
        >
          配置
        </button>
      </div>

      <div className="orca-insp-body scroller" ref={inspBodyRef}>
        {activeTab === "pending" && (
          <OwnerPendingPanel
            panelRef={pendingPanelRef}
            focusSeq={focusSeq}
            summary={pendingSummary}
            snapshot={data.snapshot}
            channels={channels}
            escalationBusyId={escalationBusyId}
            chatApprovalBusyId={piSession.approvalBusyId}
            onBackToScene={() => onChangeTab("scene")}
            onCloseInspector={onCloseInspector}
            onOpenTakeover={roleId => { setPreferredBrowserRoleId(roleId); onChangeTab("desktop"); }}
            onRespondChatApproval={piSession.respondChatApproval}
            onRespondApproval={onRespondApproval}
            onConfirmEffects={onConfirmEffects}
            onOwnerRetryTask={onOwnerRetryTask ?? NOOP_RETRY}
            onOwnerResolveIncident={onOwnerResolveIncident ?? NOOP_RESOLVE}
          />
        )}

        {activeTab === "scene" && (
          <>
            <OrganizationCockpitStrip summary={cockpitSummary} onSelectRole={onSelectRole} />

            {ownerEscalations.length > 0 && (
              <OwnerEscalationCardList
                incidents={ownerEscalations}
                snapshot={data.snapshot}
                unresolvedEffects={data.unresolvedEffects}
                channels={channels}
                busyId={escalationBusyId}
                popoverPlacement="below-right"
                onRetryTask={onOwnerRetryTask ?? NOOP_RETRY}
                onResolveIncident={onOwnerResolveIncident ?? NOOP_RESOLVE}
              />
            )}

            {awaitingTakeoverItems.length > 0 && (
              <div className="orca-insp-card is-warn" data-inspector-takeover-alert="true">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span className="orca-insp-label" style={{ color: "var(--warn)" }}>需要人工接管内置浏览器</span>
                  <span className="orca-side-badge tabular">{awaitingTakeoverItems.length}</span>
                </div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 }}>
                  {awaitingTakeoverItems.map(item => item.roleName).join("、")} 正在等待你接手验证或登录页面。
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  data-inspector-open-takeover="true"
                  onClick={() => {
                    const first = awaitingTakeoverItems[0];
                    if (first) setPreferredBrowserRoleId(first.roleId);
                    onChangeTab("desktop");
                  }}
                >
                  立即前往接管 →
                </button>
              </div>
            )}

            {pendingChatApprovals.length > 0 && (
              <ChatApprovalInline
                approvals={pendingChatApprovals}
                busyId={piSession.approvalBusyId}
                onRespond={piSession.respondChatApproval}
              />
            )}

            {pendingApprovals.map(card => (
              <InlineConfirmCard key={card.id} approval={card} onRespond={onRespondApproval} />
            ))}

            {data.unresolvedEffects.map(u => (
              <UnresolvedEffectCard key={u.runId} item={u} onConfirm={onConfirmEffects} />
            ))}

            <GlobalMissionsBoard
              isDemo={isDemo}
              data={data}
              supervision={supervision}
              onSelectRole={onSelectRole}
              onPauseMission={onPauseMission}
              onResumeMission={onResumeMission}
              onCancelMission={onCancelMission} onRestoreMission={onRestoreMission}
              onGoFiles={onGoFiles}
            />

            {activeRoleEntry && shouldShowRoleSupervision && (
              <RoleSupervisionPanel
                compact
                roleLabel={activeRoleEntry.role.profile.title}
                roleKind={activeRoleEntry.role.kind}
                roleSummary={activeRoleSummary}
                missionSummary={activeRoleMissionSummary}
              />
            )}

            <ClosedCardsHistoryDisclosure
              resolvedIncidents={supervision.resolvedIncidents}
              closedApprovals={closedApprovals}
              approvalAuditPage={approvalAuditPage}
              auditCursor={data.snapshot.cursor}
            />
          </>
        )}

        {activeTab === "files" && (
          <>
            <div className="orca-insp-card">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span className="orca-insp-label">交付成品（{data.artifacts.length}）</span>
                <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenAllFiles}>
                  全部文件 →
                </button>
              </div>
              {data.artifacts.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>还没有交付成品。</div>
              ) : (
                data.artifacts.map(art => (
                  <button
                    key={art.id}
                    type="button"
                    className="orca-insp-file"
                    onClick={() => onOpenArtifactSplit(art.id)}
                    onContextMenu={e => {
                      if (!onArtifactContextMenu) return;
                      e.preventDefault();
                      e.stopPropagation();
                      onArtifactContextMenu({ x: e.clientX, y: e.clientY }, art);
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div className="orca-insp-file-name">{art.title}</div>
                      <div className="orca-insp-file-sub">
                        第 {art.version} 版 · {formatFileSize(art.sizeBytes)}
                      </div>
                    </div>
                    <span className="tag">对照</span>
                  </button>
                ))
              )}
            </div>

            <div className="orca-insp-card">
              <span className="orca-insp-label">参考资料（{data.importedFiles.length}）</span>
              {data.importedFiles.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>暂无导入的参考文件。</div>
              ) : (
                data.importedFiles.map(imp => (
                  <button
                    key={imp.id}
                    type="button"
                    className="orca-insp-file"
                    onClick={() => onOpenImportSplit(imp.id)}
                    onContextMenu={e => {
                      if (!onImportContextMenu) return;
                      e.preventDefault();
                      e.stopPropagation();
                      onImportContextMenu({ x: e.clientX, y: e.clientY }, imp);
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div className="orca-insp-file-name">{imp.name}</div>
                      <div className="orca-insp-file-sub">{formatFileSize(imp.sizeBytes)}</div>
                    </div>
                    <span className="tag">预览</span>
                  </button>
                ))
              )}
            </div>

            {worktrees && (
              <Suspense fallback={<div className="notice-box">正在加载代码分支…</div>}>
                <WorktreeGitPanel
                  worktrees={worktrees.worktrees}
                  busyTaskId={worktrees.worktreeBusyId}
                  onRefresh={worktrees.refreshWorktrees}
                  onLoadDiff={worktrees.loadWorktreeDiff}
                  onMerge={worktrees.mergeWorktree}
                  onRollback={worktrees.rollbackWorktree}
                />
              </Suspense>
            )}
          </>
        )}

        {activeTab === "desktop" && (
          <>
            <div className="orca-insp-card">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span className="orca-insp-label">独立虚拟桌面</span>
                <span className={`tag${desktopDot === "ok" ? " tag-ok" : desktopDot === "warn" ? " tag-warn" : ""}`}>
                  {desktop.uncertain ? "状态待确认" : (desktopCopy?.badge ?? "自动检查中")}
                </span>
              </div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 }}>
                {desktopCopy?.help ?? "正在确认本机容器环境，就绪后派司按需自动开机。"}
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {desktopStatus?.state === "ready" && (
                  <button type="button" className="btn btn-sm btn-soft" disabled={desktopBusy} onClick={() => void desktop.run({ kind: "desktop.start" })}>
                    手动开机
                  </button>
                )}
                {desktopRunning && (
                  <button type="button" className="btn btn-sm" disabled={desktopBusy} onClick={() => void desktop.run({ kind: "desktop.stop" })}>
                    关机
                  </button>
                )}
                <button type="button" className="btn btn-sm btn-ghost" disabled={desktopBusy} onClick={() => void desktop.run({ kind: "desktop.status", check: true })}>
                  重新检查
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenDesktopSettings}>
                  详细管理 →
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

            {!isDemo && browserRole && browserScene
              && (browserScene.awaitingTakeover || browserScene.liveBrowser || browserScene.lastPageSummary) && (
              <Suspense fallback={<div className="notice-box">正在加载独立网页…</div>}>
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
              </Suspense>
            )}
          </>
        )}

        {activeTab === "config" && (
          <OrcaInspectorConfigTab
            workbenchTab={workbenchTab}
            activeRoleEntry={activeRoleEntry}
            activeDeptCount={data.snapshot.departments.filter(d => d.lifecycle !== "archived").length}
            channels={channels}
            frontModel={frontModel ?? data.snapshot.executive.profile.modelRoute}
            brainModel={brainModel}
            chatRoutesReady={chatRoutesReady}
            chatRoutesBusy={chatRoutesBusy}
            workspaceDir={workspaceDir}
            departmentWorkspaces={departmentWorkspaces}
            deptWorkspaceBusyId={deptWorkspaceBusyId}
            onSelectExecutiveModel={onSelectExecutiveModel}
            onSelectBrainModel={onSelectBrainModel}
            onSelectRoleModel={onSelectRoleModel}
            onSetDepartmentWorkspace={onSetDepartmentWorkspace}
            onOpenCreateDept={onOpenCreateDept}
            onOpenEditDept={onOpenEditDept}
            onOpenHire={onOpenHire}
            onOpenEditRole={onOpenEditRole}
            onOpenRetireRole={onOpenRetireRole}
            onOpenArchiveDept={onOpenArchiveDept}
          />
        )}
      </div>
    </aside>
  );
}

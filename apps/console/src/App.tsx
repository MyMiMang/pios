import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactId, MissionId, ModelPick, RoleId } from "@pios/contracts";
import { formatFullModelDisplay } from "./api/catalog.ts";
import { resolveMissionArtifactId } from "./api/mission-artifacts.ts";
import { makeArtifactStageTab, makeCustomStageTab, makeGalleryStageTab, makeImportStageTab, makeVideoStageTab, type StageMediaOpenRequest } from "./api/stage-tabs.ts";
import { scrollToSettingsAnchor } from "./api/voice-control.ts";
import { collectActiveRoleOptions, deriveWorkbenchMetrics } from "./api/workbench-metrics.ts";
import { collectDepartmentRoleIds, findDefaultActiveDepartmentRole, findRoleInDepartments, MAIN_CHAT_TAB } from "./api/workbench-tab-state.ts";
import { ChannelDirectory } from "./components/ChannelDirectory.ts";
import { ChatMediaProvider } from "./components/ChatMediaContext.tsx";
import { RoleAvatarProvider } from "./components/RoleAvatarContext.tsx";
import type { ModelsTopSegment } from "./components/SettingsModelsPanel.tsx";
import { SystemLifecycleBanner } from "./components/SystemLifecycleBanner.tsx";
import { useConsoleApp } from "./state/useConsoleApp.ts";
import { useOrcaWorkbenchLayout } from "./state/useOrcaWorkbenchLayout.ts";
import { useWorkbenchContextMenu } from "./state/useWorkbenchContextMenu.ts";
import { useWorkbenchPaletteAndAlerts } from "./state/useWorkbenchPaletteAndAlerts.ts";
import { usePresence } from "./utils/motion-exit.ts";

const ActionDialogs = lazy(() => import("./components/ActionDialogs.tsx").then(m => ({ default: m.ActionDialogs })));
const AgentTabPane = lazy(() => import("./components/AgentTabPane.tsx").then(m => ({ default: m.AgentTabPane })));
const ChatView = lazy(() => import("./components/ChatView.tsx").then(m => ({ default: m.ChatView })));
const CommandPalette = lazy(() => import("./components/CommandPalette.tsx").then(m => ({ default: m.CommandPalette })));
const DesktopContextMenu = lazy(() => import("./components/DesktopContextMenu.tsx").then(m => ({ default: m.DesktopContextMenu })));
const OrcaInspector = lazy(() => import("./components/OrcaInspector.tsx").then(m => ({ default: m.OrcaInspector })));
const OrcaSidebar = lazy(() => import("./components/OrcaSidebar.tsx").then(m => ({ default: m.OrcaSidebar })));
const OrcaTopBar = lazy(() => import("./components/OrcaTopBar.tsx").then(m => ({ default: m.OrcaTopBar })));
const StartupGate = lazy(() => import("./components/StartupGate.tsx").then(m => ({ default: m.StartupGate })));
const SettingsWorkbench = lazy(() => import("./components/SettingsWorkbench.tsx").then(m => ({ default: m.SettingsWorkbench })));
const DepartmentManageDialogs = lazy(() => import("./components/DepartmentManageDialogs.tsx").then(m => ({ default: m.DepartmentManageDialogs })));
const FilesView = lazy(() => import("./components/FilesView.tsx").then(m => ({ default: m.FilesView })));
const GrowthView = lazy(() => import("./components/GrowthView.tsx").then(m => ({ default: m.GrowthView })));
const MissionKanbanView = lazy(() => import("./components/MissionKanbanView.tsx").then(m => ({ default: m.MissionKanbanView })));
const OnboardingView = lazy(() => import("./components/OnboardingView.tsx").then(m => ({ default: m.OnboardingView })));
const ProactiveRemindersSection = lazy(() => import("./components/ProactiveRemindersSection.tsx").then(m => ({ default: m.ProactiveRemindersSection })));
const RoutinesSection = lazy(() => import("./components/RoutinesSection.tsx").then(m => ({ default: m.RoutinesSection })));

const ORG_MODAL_KINDS = new Set(["createDept", "editDept", "hire", "editRole", "retireRole", "archiveDept"]);
const VIEW_FALLBACK = <div className="view-loading" role="status">正在加载界面…</div>;

export function App() {
  const app = useConsoleApp();
  const ws = useOrcaWorkbenchLayout();
  const [modelsSubTabPref, setModelsSubTabPref] = useState<ModelsTopSegment>("models");
  const [focusBrowserRoleId, setFocusBrowserRoleId] = useState<RoleId | null>(null);
  const departments = app.data?.snapshot.departments ?? [];
  const artifacts = app.data?.artifacts ?? [];
  const importedFiles = app.data?.importedFiles ?? [];
  const isDemoMode = app.gate.state === "ready" && app.gate.transport.mode === "demo";

  const roleOptions = useMemo(() => collectActiveRoleOptions(departments), [departments]);

  useEffect(() => {
    if (!app.data) return;
    ws.pruneRoleTabs(collectDepartmentRoleIds(app.data.snapshot.departments));
    ws.syncRoleTitles(app.data.snapshot.departments);
  }, [app.data, ws.pruneRoleTabs, ws.syncRoleTitles]);

  const openRoleTab = useCallback((roleId: RoleId) => {
    const entry = findRoleInDepartments(departments, roleId);
    app.setSelectedRoleId(roleId);
    ws.openTab({ id: `role:${roleId}`, kind: "role", roleId, title: entry ? `${entry.dept.name} · ${entry.role.profile.title}` : "小组成员" });
    if (!isDemoMode) void app.refreshScenes();
  }, [departments, isDemoMode, app.setSelectedRoleId, app.refreshScenes, ws.openTab]);

  const openBrainTab = useCallback(() => ws.openTab({ id: "chat:brain", kind: "brain", title: "总控大脑" }), [ws.openTab]);

  const handleOpenArtifactSplit = useCallback((id: ArtifactId) => {
    app.setSelectedArtifactId(id);
    const title = artifacts.find(a => a.id === id)?.title;
    ws.openStageTab(makeArtifactStageTab(id, title));
  }, [artifacts, app.setSelectedArtifactId, ws.openStageTab]);

  const handleOpenImportSplit = useCallback((id: string) => {
    app.setSelectedImportId(id);
    const title = importedFiles.find(f => f.id === id)?.name;
    ws.openStageTab(makeImportStageTab(id, title));
  }, [importedFiles, app.setSelectedImportId, ws.openStageTab]);

  const handleOpenMediaInStage = useCallback((req: StageMediaOpenRequest) => {
    if (req.kind === "video") ws.openStageTab(makeVideoStageTab(req.ref, req.url));
    else ws.openStageTab(makeGalleryStageTab(req));
  }, [ws.openStageTab]);

  const isWideTabRef = useRef(ws.isWideTab);
  isWideTabRef.current = ws.isWideTab;
  const lastHandledCardSeqRef = useRef(0);

  useEffect(() => {
    const pushed = app.stageCards.lastPushed;
    if (!pushed || pushed.seq === lastHandledCardSeqRef.current) return;
    lastHandledCardSeqRef.current = pushed.seq;
    const { card } = pushed;
    if (isWideTabRef.current) {
      app.showToast(`${card.roleTitle} 推送了工作台视图「${card.title}」`);
    } else if (card.focus !== false) {
      ws.openStageTab(makeCustomStageTab(card.id, card.title));
    }
  }, [app.stageCards.lastPushed, app.showToast, ws.openStageTab]);

  useEffect(() => {
    ws.syncCustomStageTitles(app.stageCards.cards);
    if (app.stageCards.hydrated) {
      ws.pruneCustomStageTabs(new Set(app.stageCards.cards.map(c => c.id)));
    }
  }, [app.stageCards.cards, app.stageCards.hydrated, ws.syncCustomStageTitles, ws.pruneCustomStageTabs]);

  const handleOpenCustomCard = useCallback((cardId: string) => {
    const title = app.stageCards.cards.find(c => c.id === cardId)?.title;
    ws.openStageTab(makeCustomStageTab(cardId, title));
  }, [app.stageCards.cards, ws.openStageTab]);

  const handleRemoveStageCard = useCallback(async (cardId: string): Promise<boolean> => {
    const ok = await app.stageCards.removeCard(cardId);
    if (ok) ws.closeStageTab(`card:${cardId}`);
    return ok;
  }, [app.stageCards.removeCard, ws.closeStageTab]);

  const handleOpenBrowserTakeover = useCallback((roleId: RoleId) => {
    app.setSelectedRoleId(roleId);
    setFocusBrowserRoleId(roleId);
    ws.openInspectorTab("browser");
    if (!isDemoMode) void app.refreshScenes();
  }, [app.setSelectedRoleId, app.refreshScenes, ws.openInspectorTab, isDemoMode]);

  const ctx = useWorkbenchContextMenu({
    departments, tabs: ws.tabs, onOpenTab: ws.openTab, onSelectTab: ws.selectTab,
    onCloseTab: ws.closeTab, onCloseOtherTabs: ws.closeOtherTabs, onCloseRightTabs: ws.closeRightTabs,
    onCloseRoleTabs: ws.closeRoleTabs, onOpenRoleTab: openRoleTab, onOpenBrainTab: openBrainTab,
    onOpenInspectorTab: ws.openInspectorTab, onOpenArtifactSplit: handleOpenArtifactSplit,
    onOpenImportSplit: handleOpenImportSplit,
    onExportArtifact: (id, title, mediaType) => void app.exportArtifact(id, title, mediaType),
    onRemoveImport: app.toolsAdmin.removeImportFile, onSelectSegment: app.piSession.selectSegment,
    onCreateSegment: app.piSession.createSegment,
    onSetDepartmentWorkspace: app.piSettings.setDepartmentWorkspace,
    onSetModal: app.setModal, onShowToast: app.showToast,
  });

  const palette = useWorkbenchPaletteAndAlerts({
    enabled: app.gate.state === "ready" && Boolean(app.data?.initialized), isDemo: isDemoMode,
    data: app.data, rawWorkProgress: app.coordination.workProgress, pendingDesignCount: app.coordination.pendingDesignCount,
    chatApprovals: app.piSession.chatApprovals, activeStreams: app.activeStreams,
    trustGrantCount: app.piSession.approvalTrust?.grants.length ?? 0,
    resolvedTheme: app.resolvedTheme, settingsOpen: app.settingsOpen, sidebarOpen: ws.sidebarOpen, inspectorOpen: ws.inspectorOpen,
    segments: app.piSession.segments, departments,
    onOpenMain: () => { app.setSettingsOpen(false); ws.openTab(MAIN_CHAT_TAB); },
    onOpenBoard: () => { app.setSettingsOpen(false); ws.openTab({ id: "view:board", kind: "board", title: "任务看板" }); if (!isDemoMode) void app.refreshProjection(); },
    onOpenPending: () => { app.setSettingsOpen(false); ws.openPendingInbox(); },
    onOpenGrowth: () => { app.setSettingsOpen(false); ws.openTab({ id: "view:growth", kind: "growth", title: "记忆与成长" }); if (!isDemoMode) void app.refreshProjection(); },
    onOpenFiles: () => { app.setSettingsOpen(false); ws.openInspectorTab("files"); if (!isDemoMode) void app.refreshProjection(); },
    onOpenAutomation: () => { app.setSettingsOpen(false); ws.openTab({ id: "view:automation", kind: "automation", title: "定时与自动化" }); },
    onOpenBrain: () => { app.setSettingsOpen(false); openBrainTab(); },
    onOpenSettings: () => { setModelsSubTabPref("models"); app.setSettingsTab("general"); app.setSettingsOpen(true); app.setDrawerOpen(false); if (!isDemoMode) void app.refreshProjection(); },
    onToggleSettings: () => app.setSettingsOpen(v => !v), onToggleTheme: app.toggleLightDark, onToggleSidebar: ws.toggleSidebar,
    onToggleInspector: ws.toggleInspector, onSelectSegment: id => { app.setSettingsOpen(false); ws.openTab(MAIN_CHAT_TAB); void app.piSession.selectSegment(id); },
    onOpenRole: roleId => { app.setSettingsOpen(false); openRoleTab(roleId); }, onNewTopic: () => { app.setSettingsOpen(false); ws.openTab(MAIN_CHAT_TAB); void app.piSession.createSegment(); },
    onCreateDept: () => { app.setSettingsOpen(false); app.setModal({ kind: "createDept" }); }, onSetWorkspaceDir: app.piSettings.saveWorkspaceDir,
    onClearTrustGrants: () => void app.piSession.clearApprovalGrants?.({ scope: "all" }), onShowToast: app.showToast,
  });

  const lastToastRef = useRef<string>("");
  if (app.toastMsg) lastToastRef.current = app.toastMsg;
  const toastPresence = usePresence(Boolean(app.toastMsg), 155);
  const isOrgModal = Boolean(app.modal && ORG_MODAL_KINDS.has(app.modal.kind));
  const actionDialogsPresence = usePresence(app.drawerOpen || Boolean(app.modal && !isOrgModal), 260);
  const orgDialogsPresence = usePresence(isOrgModal, 260);
  const toastNode = toastPresence.rendered && lastToastRef.current ? (
    <div className="toast-host" aria-live="polite" aria-atomic="true">
      <div className="toast-pill" data-state={toastPresence.state} onClick={app.dismissToast}>{lastToastRef.current}</div>
    </div>
  ) : null;

  if (app.gate.state !== "ready" || !app.data) {
    const gateState = app.gate.state === "ready" ? "checking" : app.gate.state;
    return (
      <>
        <SystemLifecycleBanner lifecycle={app.effectiveSystemLifecycle} dismissedKey={app.dismissedRollbackKey} onDismiss={app.dismissRollbackBanner} />
        <Suspense fallback={<section className="gate-shell" data-state={gateState === "remote_pair" ? "checking" : gateState} aria-busy="true" />}>
          <StartupGate state={gateState} errorCode={app.gate.state === "blocked" ? app.gate.errorCode : undefined} recoveringRestart={app.gate.state === "checking" && Boolean(app.gate.recoveringRestart)} remoteInfo={app.gate.state === "remote_pair" ? app.gate.remoteInfo : undefined} reason={app.gate.state === "remote_pair" ? app.gate.reason : undefined} onRetry={() => void app.verifyHost()} />
        </Suspense>
        {toastNode}
      </>
    );
  }

  const data = app.data;
  const isDemo = app.gate.transport.mode === "demo";
  const remoteSession = app.gate.remoteSession ?? null;
  if (!data.initialized && data.runtimeView) {
    return (
      <>
        <Suspense fallback={VIEW_FALLBACK}>
          <OnboardingView runtimeView={data.runtimeView} cliStatus={app.modelWorkbench.cliStatus} resolvedTheme={app.resolvedTheme} onToggleTheme={app.toggleLightDark} modelActions={app.modelWorkbench} onInitialize={setup => app.initializeCompany(setup)} />
        </Suspense>
        {toastNode}
      </>
    );
  }

  const { workProgress, awaitingTakeoverCount, totalPending, pendingLearnCount, globalMemoryCount } = deriveWorkbenchMetrics({
    data, isDemo, rawWorkProgress: app.coordination.workProgress,
    chatApprovals: app.piSession.chatApprovals, pendingDesignCount: app.coordination.pendingDesignCount,
  });
  const fullAccessEnabled = Boolean(!app.permissions.unconfirmed && app.permissions.full?.enabled);
  const activeTab = ws.activeTab;
  const effectiveFrontRoute = app.coordination.chatRoutes?.front ?? data.snapshot.executive.profile.modelRoute;
  const brainPick = app.coordination.chatRoutes?.brain ?? effectiveFrontRoute;
  const brainModelLabel = formatFullModelDisplay(brainPick, app.executiveChannels);
  const findRoleEntry = (roleId: RoleId) => findRoleInDepartments(data.snapshot.departments, roleId);
  const openBoardTab = () => { ws.openTab({ id: "view:board", kind: "board", title: "任务看板" }); if (!isDemo) void app.refreshProjection(); };
  const openAutomationTab = () => ws.openTab({ id: "view:automation", kind: "automation", title: "定时与自动化" });
  const openGrowthTab = () => { ws.openTab({ id: "view:growth", kind: "growth", title: "记忆与成长" }); if (!isDemo) void app.refreshProjection(); };
  const openFilesTab = () => { ws.openInspectorTab("files"); if (!isDemo) void app.refreshProjection(); };
  const openSettings = (tab: "general" | "models" | "tools" = "general", modelsSub: ModelsTopSegment = "models") => {
    setModelsSubTabPref(modelsSub); app.setSettingsTab(tab); app.setSettingsOpen(true); app.setDrawerOpen(false);
    if (!isDemo) void app.refreshProjection();
  };
  const openSettingsAnchor = (tab: "general" | "models" | "tools", selector: string) => { openSettings(tab, "models"); scrollToSettingsAnchor(selector); };

  const handleOpenMissionFiles = (missionId?: MissionId, artifactId?: ArtifactId | null) => {
    const targetArtifactId = resolveMissionArtifactId(data, missionId, artifactId);
    if (targetArtifactId) handleOpenArtifactSplit(targetArtifactId);
    else openFilesTab();
  };

  const handleSelectFrontModel = (pick: ModelPick) => {
    void (async () => {
      await app.configureExecutive(pick);
      const latest = app.coordination.chatRoutes ?? await app.coordination.refreshChatRoutes();
      if (latest?.front) await app.coordination.saveChatRoutes({ front: null });
      else if (app.coordination.chatRoutes) void app.coordination.refreshChatRoutes();
    })();
  };

  const handleRoleQuickModel = (roleId: RoleId, pick: ModelPick) => {
    const entry = findRoleEntry(roleId);
    if (!entry) return;
    if (isDemo) { void app.swapRoleModel(roleId, pick); return; }
    void app.toolsAdmin.updateRole(roleId, entry.role.rev, { ...entry.role.profile, modelRoute: pick });
  };

  const handleSplitFeedback = async (msg: string): Promise<boolean> => {
    if (activeTab.kind === "role") {
      const entry = findRoleEntry(activeTab.roleId);
      if (!entry || entry.role.status !== "active" || entry.dept.lifecycle === "archived") {
        app.showToast("该成员已停用或所属小组已归档，无法发送修改意见");
        return false;
      }
      return app.phase3.sendDirectRoleMessage(entry.role.id, entry.role.profile.title, msg);
    }
    if (activeTab.kind === "brain") {
      return app.phase3.sendDirectRoleMessage(data.snapshot.executive.id, "总控大脑", msg, { chatLane: "brain" });
    }
    return app.submitChat(msg, [], []);
  };

  const activeRoleEntry = activeTab.kind === "role" ? findRoleEntry(activeTab.roleId) : null;
  const splitFeedbackDisabled = activeTab.kind === "role"
    && (!activeRoleEntry || activeRoleEntry.role.status !== "active" || activeRoleEntry.dept.lifecycle === "archived");
  const showMobileBackdrop = ws.isNarrow && (ws.sidebarOpen || ws.inspectorOpen);

  return (
    <ChannelDirectory.Provider value={data.runtimeView ? { channels: data.runtimeView.channels, accounts: data.runtimeView.accounts } : null}>
      <ChatMediaProvider isDemo={isDemo} cacheScopeKey={data.snapshot.company.id} readImportChunk={app.toolsAdmin.readImportChunk} readImport={app.toolsAdmin.readImportPreview} normalizeImportBatch={app.toolsAdmin.normalizeImportBatch} onPreviewImport={handleOpenImportSplit} onOpenMediaInStage={handleOpenMediaInStage}>
        <RoleAvatarProvider departments={data.snapshot.departments} executiveId={data.snapshot.executive.id} overrides={app.piSettings.roleAvatars} busyRoleId={app.piSettings.avatarBusyRoleId} onSetRoleAvatar={app.piSettings.setRoleAvatar}>
        {app.settingsOpen ? (
          <Suspense fallback={VIEW_FALLBACK}>
            <SettingsWorkbench
              isDemo={isDemo} activeTab={app.settingsTab} initialModelsSubTab={modelsSubTabPref} systemLifecycle={app.systemLifecycle}
              remoteSession={remoteSession} remoteTransport={app.gate.transport.remote ?? null} onShowToast={app.showToast}
              settings={data.settings} runtimeView={data.runtimeView} cliStatus={app.modelWorkbench.cliStatus}
              modelActions={app.modelWorkbench} toolPolicy={data.toolPolicy} toolCapabilities={data.toolCapabilities}
              hostDriverStatus={data.hostDriverStatus} skills={data.skills} skillCatalog={data.skillCatalog}
              mcpExtensions={data.mcpExtensions} policySavingKey={app.policySavingKey} toolsAdmin={app.toolsAdmin}
              hindsight={app.hindsight} permissions={app.permissions} desktop={app.desktop}
              piSettings={app.piSettings} phase3={app.phase3} coordination={app.coordination}
              departments={data.snapshot.departments} privateScopes={data.privateScopes}
              memorySyncSeq={app.memorySyncSeq} memoryBusyId={app.learning.ruleBusyId}
              company={data.snapshot.company} executive={data.snapshot.executive} themePref={app.themePref}
              globalMemoryCount={globalMemoryCount}
              onOpenMemoryHub={() => { app.setSettingsOpen(false); openGrowthTab(); }}
              onSelectTab={app.setSettingsTab} onClose={() => app.setSettingsOpen(false)}
              onSelectExecutiveModel={handleSelectFrontModel} onToggleSetting={k => void app.toggleSetting(k)}
              onToggleToolSwitch={k => void app.toggleToolPolicySwitch(k)} onSetTheme={pref => app.setTheme(pref)}
              onSearchMemory={app.learning.searchHostMemory} onPromoteMemory={app.learning.promoteHostMemory}
              onRevokeMemory={app.learning.revokeHostMemory}
              onListDepartmentMemories={app.learning.listDepartmentMemories}
              onRevokeDepartmentMemory={app.learning.revokeDepartmentMemory}
              onOpenArchivedRole={roleId => { app.setSettingsOpen(false); openRoleTab(roleId); }}
            />
          </Suspense>
        ) : (
          <div className="orca-root" data-orca-workbench="true">
            <Suspense fallback={<header className="orca-topbar" aria-hidden="true" />}>
              <OrcaTopBar
                isDemo={isDemo} tabs={ws.tabs} activeTabId={activeTab.id}
                canBack={ws.canBack} canForward={ws.canForward}
                sidebarOpen={ws.sidebarOpen} inspectorOpen={ws.inspectorOpen}
                pendingCount={totalPending} awaitingTakeoverCount={awaitingTakeoverCount}
                onToggleSidebar={ws.toggleSidebar} onBack={ws.goBack} onForward={ws.goForward}
                onSelectTab={ws.selectTab} onCloseTab={ws.closeTab} onTabContextMenu={ctx.openTabMenu}
                onOpenBrain={openBrainTab} onOpenBoard={openBoardTab} onOpenCreateDept={() => app.setModal({ kind: "createDept" })}
                onOpenAutomation={openAutomationTab} onOpenGrowth={openGrowthTab} onOpenFiles={openFilesTab}
                onOpenCommandPalette={palette.openPalette} onToggleInspector={ws.toggleInspector} remoteSession={remoteSession}
                onRunDemoScenario={isDemo ? sc => {
                  void app.runDemoScenario(sc).then(() => {
                    if (sc === "growth") ws.openTab({ id: "view:growth", kind: "growth", title: "记忆与成长" });
                    else ws.openTab(MAIN_CHAT_TAB);
                  });
                } : undefined}
              />
            </Suspense>
            <SystemLifecycleBanner lifecycle={app.effectiveSystemLifecycle} dismissedKey={app.dismissedRollbackKey} onDismiss={app.dismissRollbackBanner} />
            <div className="orca-workbench">
              {ws.sidebarOpen && (
                <Suspense fallback={null}>
                  <OrcaSidebar
                    open={ws.sidebarOpen} data={data} cliStatus={app.modelWorkbench.cliStatus}
                    channels={app.executiveChannels} piSession={app.piSession}
                    workProgress={workProgress} dismissedWorkKeys={app.coordination.dismissedWorkKeys}
                    activeStreams={app.activeStreams}
                    departmentWorkspaces={app.piSettings.departmentWorkspaces}
                    activeTabId={activeTab.id} pendingActive={ws.inspectorOpen && ws.inspectorTab === "pending"}
                    filesActive={ws.inspectorOpen && ws.inspectorTab === "files"} resolvedTheme={app.resolvedTheme}
                    pendingCount={totalPending} routinesCount={app.phase3.routines.filter(r => r.enabled).length}
                    pendingLearnCount={pendingLearnCount} quotaRefreshing={app.modelWorkbench.quotaRefreshing}
                    onSelectMain={() => ws.openTab(MAIN_CHAT_TAB)} onSelectBrain={openBrainTab} onSelectRole={openRoleTab}
                    onOpenPending={ws.openPendingInbox} onOpenBoard={openBoardTab}
                    onOpenAutomation={openAutomationTab} onOpenGrowth={openGrowthTab} onOpenFiles={openFilesTab}
                    onOpenArtifactSplit={handleOpenArtifactSplit} onOpenImportSplit={handleOpenImportSplit}
                    onOpenCreateDept={() => app.setModal({ kind: "createDept" })}
                    onCancelAsyncTask={app.coordination.cancelAsyncTask} onToggleTheme={app.toggleLightDark}
                    onOpenSettings={(tab, sub) => openSettings(tab ?? "general", sub ?? "models")}
                    onRefreshQuota={() => void app.modelWorkbench.refreshRuntimeQuota()}
                    onContextMenuMain={ctx.openMainChatMenu} onContextMenuTopic={ctx.openTopicMenu}
                    onContextMenuBrain={ctx.openBrainMenu} onContextMenuDept={ctx.openDeptMenu}
                    onContextMenuRole={ctx.openRoleMenu}
                  />
                </Suspense>
              )}

              <main className="orca-center">
                <div className="orca-main-pane">
                  {(activeTab.kind === "main" || (activeTab.kind === "role" && !activeRoleEntry)) && (
                    <Suspense fallback={VIEW_FALLBACK}>
                      <ChatView
                        isDemo={isDemo} data={data} onOpenDesktop={() => ws.openInspectorTab("desktop")}
                        activeStreams={app.activeStreams} activeHostActions={app.activeHostActions} toolTraces={app.toolTraces}
                        workProgress={workProgress} dismissedWorkKeys={app.coordination.dismissedWorkKeys}
                        onCancelAsyncTask={app.coordination.cancelAsyncTask} onDismissWorkItem={app.coordination.dismissWorkItem}
                        onGoDepartments={() => {
                          const first = findDefaultActiveDepartmentRole(data.snapshot.departments);
                          if (first) openRoleTab(first.id);
                          else app.setModal({ kind: "createDept" });
                        }}
                        piSession={app.piSession} phase3={app.phase3} permissions={app.permissions}
                        workspaceDir={app.piSettings.workspaceDir?.path ?? null}
                        showWorkTray={!ws.sidebarOpen || ws.isNarrow} hideMobileDesktopBtn
                        escalationBusyId={app.coordination.escalationBusyId}
                        onOwnerRetryTask={app.coordination.ownerRetryTask}
                        onOwnerResolveIncident={app.coordination.ownerResolveIncident}
                        channels={app.executiveChannels} frontModel={effectiveFrontRoute} prompts={app.piSettings.prompts}
                        replyMissionId={app.replyMissionId} importBusyKey={app.toolsAdmin.busyKey}
                        optimisticEntries={app.optimisticChat.entries}
                        onRetryOptimistic={app.optimisticChat.retryMessage}
                        onRestoreOptimistic={app.optimisticChat.restoreMessage}
                        onDismissOptimistic={app.optimisticChat.dismissMessage}
                        onSelectExecutiveModel={handleSelectFrontModel}
                        onSend={app.submitChat}
                        onImportLocalFile={app.toolsAdmin.importLocalFile} onRemoveImport={app.toolsAdmin.removeImportFile}
                        onPreviewImport={handleOpenImportSplit} onTurnTopic={() => void app.turnTopic()}
                        onPauseMission={id => void app.pauseMission(id)} onResumeMission={id => void app.resumeMission(id)}
                        onCancelMission={app.requestCancelMission} onRestoreMission={id => void app.restoreMission(id)}
                        onConfirmEffects={(mId, rId, ep, note) => void app.confirmEffects(mId, rId, ep, note)}
                        onRespondApproval={(id, ok, ans, sc) => void app.respondApproval(id, ok, ans, sc)}
                        headDecisionBusyId={app.headDecisionBusyId} onRespondHeadDecision={app.respondHeadDecision}
                        onPeekSpecialist={openRoleTab} onGoFiles={handleOpenMissionFiles}
                        onSetReplyMission={app.setReplyMissionId} onOpenModelSettings={() => openSettings("models", "models")}
                        onOpenVoiceSettings={() => openSettingsAnchor("general", "#settings-voice-card")}
                        onOpenPermissionsSettings={() => openSettingsAnchor("general", "[data-permissions-unified]")}
                        onOpenBrain={openBrainTab} onOpenTeamPlan={draft => app.setModal({ kind: "createDept", initialDraft: draft })}
                        onOpenBrowserTakeover={handleOpenBrowserTakeover} onShowToast={app.showToast}
                        onMessageContextMenu={ctx.openMessageMenu}
                      />
                    </Suspense>
                  )}

                  {(activeTab.kind === "brain" || (activeTab.kind === "role" && activeRoleEntry)) && (
                    <Suspense fallback={VIEW_FALLBACK}>
                      <AgentTabPane
                        mode={activeTab.kind === "brain" ? "brain" : "role"} data={data} activeRoleEntry={activeRoleEntry}
                        brainPick={brainPick} brainModelLabel={brainModelLabel} channels={app.executiveChannels}
                        activeStreams={app.activeStreams} toolTraces={app.toolTraces} coordination={app.coordination}
                        piSession={app.piSession} permissions={app.permissions} phase3={app.phase3}
                        workspaceDir={app.piSettings.workspaceDir?.path ?? null}
                        departmentWorkspaces={app.piSettings.departmentWorkspaces}
                        onOpenModelSettings={() => openSettings("models", "models")}
                        onOpenRoleConfig={() => ws.openInspectorTab("config")}
                        onOpenTeamPlan={draft => app.setModal({ kind: "createDept", initialDraft: draft })}
                        onOpenBrowserTakeover={handleOpenBrowserTakeover} onSelectRole={openRoleTab}
                        onGoFiles={handleOpenMissionFiles} onImportLocalFile={app.toolsAdmin.importLocalFile}
                        onRemoveImport={app.toolsAdmin.removeImportFile} onShowToast={app.showToast}
                        onMessageContextMenu={ctx.openMessageMenu}
                      />
                    </Suspense>
                  )}

                  {activeTab.kind === "board" && (
                    <Suspense fallback={VIEW_FALLBACK}>
                      <MissionKanbanView isDemo={isDemo} data={data} onSelectRole={openRoleTab} onPauseMission={id => void app.pauseMission(id)} onResumeMission={id => void app.resumeMission(id)} onRestoreMission={id => void app.restoreMission(id)} onGoFiles={handleOpenMissionFiles} />
                    </Suspense>
                  )}

                  {activeTab.kind === "automation" && (
                    <Suspense fallback={VIEW_FALLBACK}>
                      <div className="orca-special-scroll scroller"><div className="orca-special-inner">
                        <ProactiveRemindersSection phase3={app.phase3} />
                        <RoutinesSection phase3={app.phase3} roleOptions={roleOptions} onOpenExtChannels={() => openSettings("models", "channels")} />
                      </div></div>
                    </Suspense>
                  )}

                  {activeTab.kind === "growth" && (
                    <Suspense fallback={VIEW_FALLBACK}>
                      <GrowthView
                        isDemo={isDemo} data={data} hostLearning={app.learning} phase3={app.phase3}
                        departments={data.snapshot.departments} memorySyncSeq={app.memorySyncSeq}
                        diagnoses={app.coordination.diagnoses} diagnosisBusyId={app.coordination.diagnosisBusyId}
                        onSearchMemory={app.learning.searchHostMemory} onPromoteMemory={app.learning.promoteHostMemory}
                        onListDepartmentMemories={app.learning.listDepartmentMemories}
                        onToggleDepartmentMemory={app.learning.toggleDepartmentMemory}
                        onRevokeDepartmentMemory={app.learning.revokeDepartmentMemory}
                        onReviewDiagnosis={app.coordination.reviewDiagnosis}
                        onRefreshDiagnoses={app.coordination.refreshDiagnoses}
                        onSetLearningStatus={(id, st) => void app.setLearningStatus(id, st)}
                        onTestLearning={id => void app.testLearning(id)}
                        onAddRule={txt => void app.addRule(txt)} onToggleRule={id => void app.toggleRule(id)}
                        onDeleteRule={id => void app.deleteRule(id)}
                      />
                    </Suspense>
                  )}

                  {activeTab.kind === "files" && (
                    <Suspense fallback={VIEW_FALLBACK}>
                      <FilesView
                        isDemo={isDemo} data={data} filesTab={app.filesTab}
                        selectedArtifactId={app.selectedArtifactId} selectedImportId={app.selectedImportId}
                        showDiff={app.fileShowDiff} mobileDetailOpen={app.mobileDetailOpen} busyKey={app.toolsAdmin.busyKey}
                        onChangeTab={app.setFilesTab}
                        onSelectArtifact={id => { app.setSelectedArtifactId(id); app.setMobileDetailOpen(true); }}
                        onSelectImport={id => { app.setSelectedImportId(id); app.setMobileDetailOpen(true); }}
                        onToggleDiff={() => app.setFileShowDiff(!app.fileShowDiff)}
                        onMobileBack={() => app.setMobileDetailOpen(false)}
                        onOpenRevise={id => app.setModal({ kind: "revise", artifactId: id })}
                        onAcceptArtifact={(id, note) => void app.acceptArtifact(id, note)}
                        onExport={(id, title, mediaType) => void app.exportArtifact(id, title, mediaType)}
                        onReadArtifact={app.toolsAdmin.readArtifactPreview} onDiffArtifact={app.piSession.diffArtifact}
                        onReadImport={app.toolsAdmin.readImportPreview} onImportLocalFile={app.toolsAdmin.importLocalFile}
                        onRemoveImport={app.toolsAdmin.removeImportFile}
                        onArtifactContextMenu={ctx.openArtifactMenu} onImportContextMenu={ctx.openImportMenu}
                      />
                    </Suspense>
                  )}
                </div>
              </main>

              {ws.inspectorOpen && (
                <Suspense fallback={null}>
                  <OrcaInspector
                    open={ws.inspectorOpen} isNarrow={ws.isNarrow} sidebarOpen={ws.sidebarOpen}
                    viewportWidth={ws.viewportWidth} activeTab={ws.inspectorTab}
                    dynamicTabs={ws.stageState.dynamicTabs} stageWidthPx={ws.effectiveStageWidthPx}
                    focusSeq={ws.inspectorFocusSeq}
                    approvalAuditPage={app.gate.transport.approvalAuditPage}
                    onChangeTab={ws.setInspectorTab} onCloseStageTab={ws.closeStageTab}
                    onSelectGalleryIndex={ws.setGalleryIndex} onResizeStageWidth={ws.setStageWidth}
                    onResetStageWidth={ws.resetStageWidth}
                    onCloseInspector={() => ws.setInspectorOpen(false)}
                    stageCards={app.stageCards.cards} resolvedTheme={app.resolvedTheme}
                    onOpenCustomCard={handleOpenCustomCard} onRemoveStageCard={handleRemoveStageCard}
                    onRequestStageSandbox={app.stageCards.loadSandboxUrl}
                    docActions={{
                      showDiff: app.fileShowDiff, busyKey: app.toolsAdmin.busyKey,
                      onSelectArtifact: handleOpenArtifactSplit,
                      onToggleDiff: () => app.setFileShowDiff(!app.fileShowDiff),
                      onOpenRevise: id => app.setModal({ kind: "revise", artifactId: id }),
                      onExport: (id, title, mediaType) => void app.exportArtifact(id, title, mediaType),
                      onReadArtifact: app.toolsAdmin.readArtifactPreview, onDiffArtifact: app.piSession.diffArtifact,
                      onReadImport: app.toolsAdmin.readImportPreview, onRemoveImport: app.toolsAdmin.removeImportFile,
                      onSendFeedback: handleSplitFeedback, feedbackDisabled: splitFeedbackDisabled,
                    }}
                    isDemo={isDemo} fullAccessEnabled={fullAccessEnabled} data={data}
                    channels={app.executiveChannels} desktop={app.desktop} proxies={data.runtimeView?.proxies ?? []}
                    piSession={app.piSession} workbenchTab={activeTab} selectedRoleId={app.selectedRoleId}
                    focusBrowserRoleId={focusBrowserRoleId} frontModel={effectiveFrontRoute} brainModel={brainPick}
                    chatRoutesReady={Boolean(app.coordination.chatRoutes)} chatRoutesBusy={app.coordination.routesBusy}
                    workspaceDir={app.piSettings.workspaceDir?.path ?? null}
                    departmentWorkspaces={app.piSettings.departmentWorkspaces}
                    deptWorkspaceBusyId={app.piSettings.deptWorkspaceBusyId}
                    escalationBusyId={app.coordination.escalationBusyId}
                    browserBusyRunId={app.browserBusyRunId} browserReleaseNotice={app.browserReleaseNotice}
                    onSelectRole={openRoleTab} onOpenArtifactSplit={handleOpenArtifactSplit}
                    onOpenImportSplit={handleOpenImportSplit} onOpenAllFiles={openFilesTab} onOpenBoard={openBoardTab}
                    onImportLocalFile={app.toolsAdmin.importLocalFile} importBusyKey={app.toolsAdmin.busyKey}
                    onRespondApproval={(id, ok, ans, sc) => void app.respondApproval(id, ok, ans, sc)}
                    headDecisionBusyId={app.headDecisionBusyId} onRespondHeadDecision={app.respondHeadDecision}
                    onConfirmEffects={(mId, rId, ep, note) => void app.confirmEffects(mId, rId, ep, note)}
                    onPauseMission={id => void app.pauseMission(id)} onResumeMission={id => void app.resumeMission(id)}
                    onCancelMission={app.requestCancelMission} onRestoreMission={id => void app.restoreMission(id)}
                    onGoFiles={handleOpenMissionFiles} onOpenDesktopSettings={() => openSettings("tools")}
                    onSelectExecutiveModel={handleSelectFrontModel}
                    onSelectBrainModel={pick => void app.coordination.saveChatRoutes({ brain: pick })}
                    onSelectRoleModel={handleRoleQuickModel}
                    onSetDepartmentWorkspace={app.piSettings.setDepartmentWorkspace}
                    onOwnerRetryTask={app.coordination.ownerRetryTask}
                    onOwnerResolveIncident={app.coordination.ownerResolveIncident}
                    onOpenCreateDept={() => app.setModal({ kind: "createDept" })}
                    onOpenEditDept={deptId => app.setModal({ kind: "editDept", departmentId: deptId })}
                    onOpenHire={deptId => app.setModal({ kind: "hire", departmentId: deptId })}
                    onOpenEditRole={roleId => app.setModal({ kind: "editRole", roleId })}
                    onOpenRetireRole={roleId => app.setModal({ kind: "retireRole", roleId })}
                    onOpenArchiveDept={deptId => app.setModal({ kind: "archiveDept", departmentId: deptId })}
                    onArtifactContextMenu={ctx.openArtifactMenu} onImportContextMenu={ctx.openImportMenu}
                    onHostTakeover={roleId => void app.takeoverHostBrowser(roleId)}
                    onHostRelease={roleId => void app.releaseHostBrowser(roleId)}
                    onFetchBrowserFrame={app.toolsAdmin.getBrowserFrame}
                    worktrees={app.coordination}
                  />
                </Suspense>
              )}
            </div>

            <div className={`orca-backdrop${showMobileBackdrop ? " is-open" : ""}`} aria-hidden="true" onClick={ws.closeMobileDrawers} />

            {actionDialogsPresence.rendered && (
              <Suspense fallback={null}>
                <ActionDialogs
                  isDemo={isDemo} data={data} modal={app.modal} drawerOpen={app.drawerOpen}
                  revisingBusy={app.revisingBusy} topicBusy={app.piSession.segmentBusy}
                  onCloseModal={() => app.setModal(null)} onCloseDrawer={() => app.setDrawerOpen(false)}
                  onRespondApproval={(id, ok, ans, sc) => void app.respondApproval(id, ok, ans, sc)}
                  onRevise={(id, txt) => {
                    void app.requestRevision(id, txt).then(ok => {
                      if (ok) ws.openTab(MAIN_CHAT_TAB);
                    });
                  }}
                  onPauseAll={() => void app.pauseAll()} onConfirmCancelMission={id => void app.cancelMission(id)}
                  onRenameTopic={app.piSession.renameSegment} onDeleteTopic={app.piSession.removeSegment}
                />
              </Suspense>
            )}

            {orgDialogsPresence.rendered && (
              <Suspense fallback={null}>
                <DepartmentManageDialogs
                  data={data} channels={app.executiveChannels} modal={app.modal}
                  toolsAdmin={app.toolsAdmin} fullAccessEnabled={fullAccessEnabled}
                  onSetDepartmentWorkspace={app.piSettings.setDepartmentWorkspace}
                  onAfterArchiveDept={ctx.handleAfterArchiveDept} onAfterRetireRole={ctx.handleAfterRetireRole}
                  onCloseModal={() => app.setModal(null)}
                />
              </Suspense>
            )}
          </div>
        )}

        {palette.paletteOpen && <Suspense fallback={null}><CommandPalette open={palette.paletteOpen} items={palette.paletteItems} onClose={palette.closePalette} /></Suspense>}
        {ctx.menu && (
          <Suspense fallback={null}>
            <DesktopContextMenu menu={ctx.menu} onClose={ctx.closeMenu} />
          </Suspense>
        )}
        {toastNode}
        </RoleAvatarProvider>
      </ChatMediaProvider>
    </ChannelDirectory.Provider>
  );
}

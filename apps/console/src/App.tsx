import { lazy, Suspense, useEffect, useRef } from "react";
import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import type { NavView } from "./api/types.ts";
import { ActionDialogs } from "./components/ActionDialogs.tsx";
import { DesktopSidebar } from "./components/DesktopSidebar.tsx";
import { ChannelDirectory } from "./components/ChannelDirectory.ts";
import { ChatTopicPicker } from "./components/ChatTopicPicker.tsx";
import { ChatView } from "./components/ChatView.tsx";
import {
  BrandIcon, ChatIcon, ChevronDownIcon, DeptIcon, FilesIcon,
  GrowthIcon, MoonIcon, SettingsIcon, SunIcon,
} from "./components/Icons.tsx";
import { FullAccessBadge } from "./components/FullAccessBadge.tsx";
import { requestFullAccessFocus } from "./state/full-access-focus.ts";
import { StartupGate } from "./components/StartupGate.tsx";
import { useConsoleApp } from "./state/useConsoleApp.ts";

const SettingsWorkbench = lazy(() => import("./components/SettingsWorkbench.tsx").then(m => ({ default: m.SettingsWorkbench })));
const DepartmentsView = lazy(() => import("./components/DepartmentsView.tsx").then(m => ({ default: m.DepartmentsView })));
const DepartmentManageDialogs = lazy(() => import("./components/DepartmentManageDialogs.tsx").then(m => ({ default: m.DepartmentManageDialogs })));
const FilesView = lazy(() => import("./components/FilesView.tsx").then(m => ({ default: m.FilesView })));
const GrowthView = lazy(() => import("./components/GrowthView.tsx").then(m => ({ default: m.GrowthView })));
const OnboardingView = lazy(() => import("./components/OnboardingView.tsx").then(m => ({ default: m.OnboardingView })));

const ORG_MODAL_KINDS = new Set(["createDept", "hire", "editRole", "retireRole", "archiveDept"]);
const VIEW_FALLBACK = <div className="view-loading" role="status">正在加载界面…</div>;

const NAV_ITEMS: readonly { readonly id: NavView; readonly label: string }[] = [
  { id: "chat", label: "聊天" },
  { id: "departments", label: "小组" },
  { id: "files", label: "文件" },
  { id: "growth", label: "成长" },
];

export function App() {
  const app = useConsoleApp();
  const exRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!app.exampleMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (exRef.current && e.target instanceof Node && !exRef.current.contains(e.target)) {
        app.setExampleMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") app.setExampleMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [app.exampleMenuOpen, app]);

  if (app.gate.state !== "ready" || !app.data) {
    const gateState = app.gate.state === "ready" ? "checking" : app.gate.state;
    return (
      <>
        <StartupGate state={gateState} onRetry={() => void app.verifyHost()} />
        {app.toastMsg && (
          <div className="toast-host" aria-live="polite" aria-atomic="true">
            <div className="toast-pill" onClick={app.dismissToast}>{app.toastMsg}</div>
          </div>
        )}
      </>
    );
  }

  const data = app.data;
  const isDemo = app.gate.transport.mode === "demo";

  if (!data.initialized && data.runtimeView) {
    return (
      <>
        <Suspense fallback={VIEW_FALLBACK}>
          <OnboardingView
            runtimeView={data.runtimeView}
            cliStatus={app.modelWorkbench.cliStatus}
            resolvedTheme={app.resolvedTheme}
            onToggleTheme={app.toggleLightDark}
            modelActions={app.modelWorkbench}
            onInitialize={setup => app.initializeCompany(setup)}
          />
        </Suspense>
        {app.toastMsg && (
          <div className="toast-host" aria-live="polite" aria-atomic="true">
            <div className="toast-pill" onClick={app.dismissToast}>{app.toastMsg}</div>
          </div>
        )}
      </>
    );
  }

  const pendingCount = data.approvals.filter(a => a.state === "pending").length;
  const activeMissionCount = data.snapshot.missions.filter(m => m.controlState === "active").length;
  const pendingLearnCount = (isDemo
    ? data.learnings.filter(l => l.status === "pending").length
    : (data.evolution?.proposals.filter(p => p.status === "proposed" || p.status === "verified").length ?? 0)
  ) + app.coordination.pendingDesignCount;
  const awaitingTakeoverRoles = Object.values(data.scenes).filter(s => s.awaitingTakeover);
  const awaitingTakeoverCount = awaitingTakeoverRoles.length;

  const openDesktop = () => {
    app.setSettingsTab("computer");
    app.setSettingsOpen(true);
    app.setDrawerOpen(false);
    app.setExampleMenuOpen(false);
  };

  const renderNavIcon = (id: NavView) => {
    if (id === "chat") return <ChatIcon />;
    if (id === "departments") return <DeptIcon />;
    if (id === "files") return <FilesIcon />;
    return <GrowthIcon />;
  };

  const viewTitle = NAV_ITEMS.find(n => n.id === app.view)?.label ?? "聊天";
  const isOrgModal = Boolean(app.modal && ORG_MODAL_KINDS.has(app.modal.kind));

  return (
    <ChannelDirectory.Provider value={data.runtimeView ? { channels: data.runtimeView.channels, accounts: data.runtimeView.accounts } : null}>
      {app.settingsOpen ? (
        <Suspense fallback={VIEW_FALLBACK}>
          <SettingsWorkbench
            isDemo={isDemo}
            activeTab={app.settingsTab}
            settings={data.settings}
            runtimeView={data.runtimeView}
            cliStatus={app.modelWorkbench.cliStatus}
            modelActions={app.modelWorkbench}
            toolPolicy={data.toolPolicy}
            toolCapabilities={data.toolCapabilities}
            hostDriverStatus={data.hostDriverStatus}
            skills={data.skills}
            skillCatalog={data.skillCatalog}
            mcpExtensions={data.mcpExtensions}
            policySavingKey={app.policySavingKey}
            toolsAdmin={app.toolsAdmin}
            hindsight={app.hindsight}
            permissions={app.permissions}
            desktop={app.desktop}
            piSettings={app.piSettings}
            phase3={app.phase3}
            coordination={app.coordination}
            departments={data.snapshot.departments}
            privateScopes={data.privateScopes}
            memorySyncSeq={app.memorySyncSeq}
            memoryBusyId={app.learning.ruleBusyId}
            company={data.snapshot.company}
            executive={data.snapshot.executive}
            themePref={app.themePref}
            onSelectTab={app.setSettingsTab}
            onClose={() => app.setSettingsOpen(false)}
            onToggleSetting={k => void app.toggleSetting(k)}
            onToggleToolSwitch={k => void app.toggleToolPolicySwitch(k)}
            onSetTheme={pref => app.setTheme(pref)}
            onSearchMemory={app.learning.searchHostMemory}
            onPromoteMemory={app.learning.promoteHostMemory}
            onRevokeMemory={app.learning.revokeHostMemory}
          />
        </Suspense>
      ) : (
        <div className="app-shell">
          <aside className="sidebar" aria-label="主导航">
            <div className="brand">
              <span className="brand-mark"><BrandIcon /></span>
              <span className="brand-name">{product.productName}</span>
            </div>

            <nav className="nav-list" aria-label="主要页面">
              {NAV_ITEMS.map(item => (
                <button
                  key={item.id}
                  type="button"
                  className="nav-item"
                  data-nav={item.id}
                  aria-current={app.view === item.id ? "page" : undefined}
                  onClick={() => {
                    app.setView(item.id);
                    app.setExampleMenuOpen(false);
                    app.setMobileDetailOpen(false);
                    if (!isDemo && (item.id === "files" || item.id === "departments" || item.id === "growth")) {
                      void app.refreshProjection();
                    }
                  }}
                >
                  {renderNavIcon(item.id)}
                  <span>{item.label}</span>
                  {item.id === "chat" && pendingCount > 0 && <span className="nav-dot warn" />}
                  {item.id === "departments" && awaitingTakeoverCount > 0 && (
                    <span className="nav-dot warn" title="有成员等你接手网页" />
                  )}
                  {item.id === "departments" && awaitingTakeoverCount === 0 && activeMissionCount > 0 && (
                    <span className="nav-dot" />
                  )}
                  {item.id === "growth" && pendingLearnCount > 0 && <span className="nav-dot warn" />}
                </button>
              ))}
            </nav>

            <DesktopSidebar actions={app.desktop} onOpen={openDesktop} />
            <div className="sidebar-spacer" />

            <div className="sidebar-bottom">
              <button
                type="button"
                id="btn-theme-toggle"
                className="nav-item"
                aria-label="切换浅色或深色外观"
                onClick={app.toggleLightDark}
              >
                {app.resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
                <span>{app.resolvedTheme === "dark" ? "浅色外观" : "深色外观"}</span>
              </button>
              <button
                type="button"
                id="btn-open-settings"
                className="nav-item"
                onClick={() => {
                  app.setSettingsOpen(true);
                  app.setDrawerOpen(false);
                  if (!isDemo) void app.refreshProjection();
                }}
              >
                <SettingsIcon />
                <span>设置</span>
              </button>
            </div>
          </aside>

          <div className="main-area">
            <header className="topbar">
              <div className="topbar-left">
                <span className="mobile-logo">
                  <span className="brand-mark" style={{ width: 22, height: 22, borderRadius: 6 }}>
                    <BrandIcon size={12} />
                  </span>
                  {product.productName}
                </span>
                <span className="topbar-heading">{viewTitle}</span>
                {app.view === "chat" && (
                  <ChatTopicPicker
                    segments={app.piSession.segments}
                    loading={app.piSession.segmentsLoading}
                    busy={app.piSession.segmentBusy}
                    onRefresh={app.piSession.refreshSegments}
                    onSelect={app.piSession.selectSegment}
                    onCreate={app.piSession.createSegment}
                    onRename={app.piSession.renameSegment}
                    onRemove={app.piSession.removeSegment}
                  />
                )}
              </div>

              <div className="topbar-right">
                <FullAccessBadge
                  actions={app.permissions}
                  onJump={() => {
                    app.setSettingsTab("general");
                    app.setSettingsOpen(true);
                    app.setDrawerOpen(false);
                    requestFullAccessFocus();
                  }}
                />
                {!isDemo && awaitingTakeoverCount > 0 && app.view !== "departments" && (
                  <button
                    type="button"
                    id="btn-top-takeover"
                    className="pending-pill tabular"
                    onClick={() => {
                      const firstWaiting = awaitingTakeoverRoles[0];
                      if (firstWaiting) app.setSelectedRoleId(firstWaiting.roleId);
                      app.setView("departments");
                      app.setMobileDetailOpen(true);
                      void app.refreshScenes();
                    }}
                  >
                    <span className="dot warn" />
                    <span>{awaitingTakeoverCount} 位等你接手网页</span>
                  </button>
                )}

                {pendingCount > 0 && (
                  <button
                    type="button"
                    id="btn-top-pending"
                    className="pending-pill tabular"
                    onClick={() => app.setDrawerOpen(!app.drawerOpen)}
                  >
                    <span className="dot warn" />
                    <span>{pendingCount} 件等你确认</span>
                  </button>
                )}

                {app.view === "departments" && data.snapshot.missions.length > 0 && (
                  data.allPaused ? (
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => void app.resumeAll()}>
                      恢复全部
                    </button>
                  ) : (
                    <button
                      type="button"
                      id="btn-pause-all"
                      className="btn btn-sm btn-danger-ghost hide-mobile"
                      onClick={() => app.setModal({ kind: "pauseAll" })}
                    >
                      全部暂停
                    </button>
                  )
                )}

                {isDemo && app.view === "chat" && (
                  <div ref={exRef} style={{ position: "relative" }}>
                    <button
                      type="button"
                      id="btn-examples"
                      className="subtle-btn hide-mobile"
                      aria-expanded={app.exampleMenuOpen}
                      onClick={() => app.setExampleMenuOpen(!app.exampleMenuOpen)}
                    >
                      体验示例 <ChevronDownIcon />
                    </button>
                    {app.exampleMenuOpen && (
                      <div className="example-popover" role="menu">
                        <button type="button" className="ex-item" onClick={() => void app.runDemoScenario("onboarding")}>
                          <strong>体验：首次冷启动引导</strong>
                          <span>预览服务商预设一键拉模型与四大官方工具安装登录</span>
                        </button>
                        <button type="button" className="ex-item" onClick={() => void app.runDemoScenario("empty")}>
                          <strong>从零开始体验（空白工作区）</strong>
                          <span>清空示例，直接跟派司说第一句话就能起步</span>
                        </button>
                        <button type="button" className="ex-item" onClick={() => void app.runDemoScenario("pause")}>
                          <strong>体验：暂停第一件事，第二件继续完成</strong>
                          <span>两件事同时跑互不串台，单独停掉一件</span>
                        </button>
                        <button type="button" className="ex-item" onClick={() => void app.runDemoScenario("dept")}>
                          <strong>去「小组」体验添加成员、换模型和接管</strong>
                          <span>点进排期员现场，亲手接管网页再交回</span>
                        </button>
                        <button type="button" className="ex-item" onClick={() => void app.runDemoScenario("growth")}>
                          <strong>去「成长」试用新改进再一键撤回</strong>
                          <span>亲眼看新规矩生效和撤回的效果</span>
                        </button>
                        <button type="button" className="ex-item" onClick={() => void app.runDemoScenario("reset")}>
                          <strong>恢复默认示例</strong>
                          <span>回到最初的两项进行中示例</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  id="btn-mobile-theme"
                  className="subtle-btn mobile-theme-btn"
                  aria-label="切换外观"
                  onClick={app.toggleLightDark}
                >
                  {app.resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
                </button>
              </div>
            </header>

            <main className="workspace">
              {app.view === "chat" && (
                <ChatView
                  onOpenDesktop={openDesktop}
                  isDemo={isDemo}
                  data={data}
                  activeStreams={app.activeStreams}
                  toolTraces={app.toolTraces}
                  workProgress={app.coordination.workProgress}
                  dismissedWorkKeys={app.coordination.dismissedWorkKeys}
                  onCancelAsyncTask={app.coordination.cancelAsyncTask}
                  onDismissWorkItem={app.coordination.dismissWorkItem}
                  onGoDepartments={() => {
                    app.setView("departments");
                    if (!isDemo) void app.refreshScenes();
                  }}
                  piSession={app.piSession}
                  phase3={app.phase3}
                  channels={app.executiveChannels}
                  prompts={app.piSettings.prompts}
                  replyMissionId={app.replyMissionId}
                  importBusyKey={app.toolsAdmin.busyKey}
                  onSelectExecutiveModel={pick => void app.configureExecutive(pick)}
                  onSend={(text, artifactIds, importedFiles) => app.submitChat(text, artifactIds, importedFiles)}
                  onImportLocalFile={app.toolsAdmin.importLocalFile}
                  onRemoveImport={app.toolsAdmin.removeImportFile}
                  onPreviewImport={app.openImportInFiles}
                  onTurnTopic={() => void app.turnTopic()}
                  onPauseMission={id => void app.pauseMission(id)}
                  onResumeMission={id => void app.resumeMission(id)}
                  onCancelMission={id => void app.cancelMission(id)}
                  onConfirmEffects={(mId, rId, ep, note) => void app.confirmEffects(mId, rId, ep, note)}
                  onRespondApproval={(id, ok, ans) => void app.respondApproval(id, ok, ans)}
                  onPeekSpecialist={roleId => {
                    app.setSelectedRoleId(roleId); app.setView("departments"); app.setMobileDetailOpen(true);
                    if (!isDemo) void app.refreshScenes();
                  }}
                  onGoFiles={() => {
                    app.setFilesTab("artifacts"); app.setView("files");
                    if (!isDemo) void app.refreshProjection();
                  }}
                  onSetReplyMission={app.setReplyMissionId}
                  onOpenModelSettings={() => {
                    app.setSettingsTab("models"); app.setSettingsOpen(true);
                    if (!isDemo) void app.refreshProjection();
                  }}
                  onOpenTeamPlan={draft => app.setModal({ kind: "createDept", initialDraft: draft })}
                  onShowToast={app.showToast}
                />
              )}

              {app.view === "departments" && (
                <Suspense fallback={VIEW_FALLBACK}>
                  <DepartmentsView
                    isDemo={isDemo}
                    fullAccessEnabled={Boolean(!app.permissions.unconfirmed && app.permissions.full?.enabled)}
                    data={data}
                    activeStreams={app.activeStreams}
                    toolTraces={app.toolTraces}
                    coordination={app.coordination}
                    piSession={app.piSession}
                    phase3={app.phase3}
                    channels={app.executiveChannels}
                    selectedRoleId={app.selectedRoleId}
                    mobileDetailOpen={app.mobileDetailOpen}
                    browserBusyRunId={app.browserBusyRunId}
                    browserReleaseNotice={app.browserReleaseNotice}
                    onSelectRole={roleId => { app.setSelectedRoleId(roleId); app.setMobileDetailOpen(true); }}
                    onOpenMobileDetail={() => app.setMobileDetailOpen(true)}
                    onMobileBack={() => app.setMobileDetailOpen(false)}
                    onOpenCreateDept={() => app.setModal({ kind: "createDept" })}
                    onOpenHire={deptId => app.setModal({ kind: "hire", departmentId: deptId })}
                    onOpenEditRole={roleId => app.setModal({ kind: "editRole", roleId })}
                    onOpenRetireRole={roleId => app.setModal({ kind: "retireRole", roleId })}
                    onOpenArchiveDept={deptId => app.setModal({ kind: "archiveDept", departmentId: deptId })}
                    onPauseMission={id => void app.pauseMission(id)}
                    onTakeover={roleId => void app.triggerTakeover(roleId)}
                    onHostTakeover={roleId => void app.takeoverHostBrowser(roleId)}
                    onHostRelease={roleId => void app.releaseHostBrowser(roleId)}
                    onFetchBrowserFrame={app.toolsAdmin.getBrowserFrame}
                    onUpdateBrowser={(roleId, patch) => void app.updateBrowserScene(roleId, patch)}
                    onImportLocalFile={app.toolsAdmin.importLocalFile}
                    onRemoveImport={app.toolsAdmin.removeImportFile}
                    onOpenModelSettings={() => { app.setSettingsTab("models"); app.setSettingsOpen(true); }}
                    onShowToast={app.showToast}
                  />
                </Suspense>
              )}

              {app.view === "files" && (
                <Suspense fallback={VIEW_FALLBACK}>
                  <FilesView
                    isDemo={isDemo}
                    data={data}
                    filesTab={app.filesTab}
                    selectedArtifactId={app.selectedArtifactId}
                    selectedImportId={app.selectedImportId}
                    showDiff={app.fileShowDiff}
                    mobileDetailOpen={app.mobileDetailOpen}
                    busyKey={app.toolsAdmin.busyKey}
                    onChangeTab={app.setFilesTab}
                    onSelectArtifact={id => {
                      app.setSelectedArtifactId(id);
                      app.setMobileDetailOpen(true);
                    }}
                    onSelectImport={id => {
                      app.setSelectedImportId(id);
                      app.setMobileDetailOpen(true);
                    }}
                    onToggleDiff={() => app.setFileShowDiff(!app.fileShowDiff)}
                    onMobileBack={() => app.setMobileDetailOpen(false)}
                    onOpenRevise={id => app.setModal({ kind: "revise", artifactId: id })}
                    onAcceptArtifact={(id, note) => void app.acceptArtifact(id, note)}
                    onExport={(id, title, mediaType) => void app.exportArtifact(id, title, mediaType)}
                    onReadArtifact={app.toolsAdmin.readArtifactPreview}
                    onDiffArtifact={app.piSession.diffArtifact}
                    onReadImport={app.toolsAdmin.readImportPreview}
                    onImportLocalFile={app.toolsAdmin.importLocalFile}
                    onRemoveImport={app.toolsAdmin.removeImportFile}
                  />
                </Suspense>
              )}

              {app.view === "growth" && (
                <Suspense fallback={VIEW_FALLBACK}>
                  <GrowthView
                    isDemo={isDemo}
                    data={data}
                    hostLearning={app.learning}
                    phase3={app.phase3}
                    diagnoses={app.coordination.diagnoses}
                    diagnosisBusyId={app.coordination.diagnosisBusyId}
                    onReviewDiagnosis={app.coordination.reviewDiagnosis}
                    onRefreshDiagnoses={app.coordination.refreshDiagnoses}
                    onSetLearningStatus={(id, st) => void app.setLearningStatus(id, st)}
                    onTestLearning={id => void app.testLearning(id)}
                    onAddRule={txt => void app.addRule(txt)}
                    onToggleRule={id => void app.toggleRule(id)}
                    onDeleteRule={id => void app.deleteRule(id)}
                  />
                </Suspense>
              )}
            </main>
          </div>

          <nav className="mobile-nav" aria-label="移动端导航">
            {NAV_ITEMS.map(item => (
              <button
                key={item.id}
                type="button"
                className="mobile-nav-btn"
                data-nav={item.id}
                aria-current={app.view === item.id ? "page" : undefined}
                onClick={() => {
                  app.setView(item.id);
                  app.setMobileDetailOpen(false);
                  if (!isDemo && (item.id === "files" || item.id === "departments" || item.id === "growth")) {
                    void app.refreshProjection();
                  }
                }}
              >
                {renderNavIcon(item.id)}
                <span>{item.label}</span>
              </button>
            ))}
            <button
              type="button"
              id="btn-mobile-settings"
              className="mobile-nav-btn"
              onClick={() => {
                app.setSettingsOpen(true);
                app.setDrawerOpen(false);
                if (!isDemo) void app.refreshProjection();
              }}
            >
              <SettingsIcon />
              <span>设置</span>
            </button>
          </nav>

          <ActionDialogs
            isDemo={isDemo}
            data={data}
            modal={app.modal}
            drawerOpen={app.drawerOpen}
            revisingBusy={app.revisingBusy}
            onCloseModal={() => app.setModal(null)}
            onCloseDrawer={() => app.setDrawerOpen(false)}
            onRespondApproval={(id, ok, ans) => void app.respondApproval(id, ok, ans)}
            onRevise={(id, txt) => void app.requestRevision(id, txt)}
            onPauseAll={() => void app.pauseAll()}
          />

          {isOrgModal && (
            <Suspense fallback={null}>
              <DepartmentManageDialogs
                data={data}
                channels={app.executiveChannels}
                modal={app.modal}
                toolsAdmin={app.toolsAdmin}
                fullAccessEnabled={Boolean(!app.permissions.unconfirmed && app.permissions.full?.enabled)}
                onCloseModal={() => app.setModal(null)}
              />
            </Suspense>
          )}
        </div>
      )}

      {app.toastMsg && (
        <div className="toast-host" aria-live="polite" aria-atomic="true">
          <div className="toast-pill" onClick={app.dismissToast}>{app.toastMsg}</div>
        </div>
      )}
    </ChannelDirectory.Provider>
  );
}

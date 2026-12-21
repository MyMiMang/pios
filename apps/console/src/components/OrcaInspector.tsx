import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApprovalId, ArtifactId, BrowserLiveFrame, BrowserTarget, DepartmentId, MissionId, ModelPick,
  ProxyProfile, RoleId, RunId,
} from "@pios/contracts";
import {
  findCatalogModel, formatChannelShortBadge, formatThinkingLabel, type ChannelOption,
} from "../api/catalog.ts";
import { buildOrganizationCockpitSummary } from "../api/cockpit-format.ts";
import { desktopText } from "../api/desktop-format.ts";
import {
  aggregateRoleSupervision, buildRoleNameMap,
} from "../api/supervision-format.ts";
import { formatFileSize, formatRoleToolCapLabel, formatSkillRefLabel } from "../api/tools-admin-format.ts";
import type { ConsoleProjection } from "../api/types.ts";
import {
  classifyDesktopDot, findRoleInDepartments, selectInspectorBrowserRole, type WorkbenchTab,
} from "../api/workbench-tabs.ts";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { ChatApprovalInline } from "./ChatApprovalInline.tsx";
import { InlineConfirmCard, UnresolvedEffectCard } from "./ChatCards.tsx";
import { ChevronDownIcon } from "./Icons.tsx";
import { ModelPickerPopover } from "./ModelPickerPopover.tsx";
import { OrganizationCockpitStrip } from "./OrganizationCockpitStrip.tsx";
import { RoleSupervisionPanel } from "./SupervisionStrip.tsx";

const DesktopExchangeCard = lazy(() => import("./DesktopExchangeCard.tsx").then(m => ({ default: m.DesktopExchangeCard })));
const DesktopScreen = lazy(() => import("./DesktopScreen.tsx").then(m => ({ default: m.DesktopScreen })));
const HostBrowserPanel = lazy(() => import("./HostBrowserPanel.tsx").then(m => ({ default: m.HostBrowserPanel })));

export type InspectorTabId = "scene" | "files" | "desktop" | "config";

interface OrcaInspectorProps {
  readonly open: boolean;
  readonly activeTab: InspectorTabId;
  readonly onChangeTab: (tab: InspectorTabId) => void;
  readonly isDemo: boolean;
  readonly fullAccessEnabled: boolean;
  readonly data: ConsoleProjection;
  readonly channels: readonly ChannelOption[];
  readonly desktop: DesktopActions;
  readonly proxies: readonly ProxyProfile[];
  readonly piSession: PiSessionActions;
  readonly workbenchTab: WorkbenchTab;
  readonly selectedRoleId: RoleId | null;
  readonly frontModel?: ModelPick | undefined;
  readonly brainModel: ModelPick;
  readonly chatRoutesReady?: boolean | undefined;
  readonly chatRoutesBusy?: boolean | undefined;
  readonly workspaceDir: string | null;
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
  readonly onOpenDesktopSettings: () => void;
  readonly onSelectExecutiveModel: (pick: ModelPick) => void;
  readonly onSelectBrainModel: (pick: ModelPick) => void;
  readonly onSelectRoleModel: (roleId: RoleId, pick: ModelPick) => void;
  readonly onOpenCreateDept: () => void;
  readonly onOpenHire: (deptId: DepartmentId) => void;
  readonly onOpenEditRole: (roleId: RoleId) => void;
  readonly onOpenRetireRole: (roleId: RoleId) => void;
  readonly onOpenArchiveDept: (deptId: DepartmentId) => void;
  readonly onHostTakeover: (roleId: RoleId) => void;
  readonly onHostRelease: (roleId: RoleId) => void;
  readonly onFetchBrowserFrame?: ((target: BrowserTarget) => Promise<BrowserLiveFrame | null>) | undefined;
}

export function OrcaInspector({
  open,
  activeTab,
  onChangeTab,
  isDemo,
  fullAccessEnabled,
  data,
  channels,
  desktop,
  piSession,
  workbenchTab,
  selectedRoleId,
  frontModel,
  brainModel,
  chatRoutesReady = true,
  chatRoutesBusy = false,
  workspaceDir,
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
  onOpenDesktopSettings,
  onSelectExecutiveModel,
  onSelectBrainModel,
  onSelectRoleModel,
  onOpenCreateDept,
  onOpenHire,
  onOpenEditRole,
  onOpenRetireRole,
  onOpenArchiveDept,
  onHostTakeover,
  onHostRelease,
  onFetchBrowserFrame,
}: OrcaInspectorProps) {
  const [modelPopOpen, setModelPopOpen] = useState(false);
  const [preferredBrowserRoleId, setPreferredBrowserRoleId] = useState<RoleId | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setPreferredBrowserRoleId(null);
  }, [workbenchTab.id]);

  useEffect(() => {
    if (!modelPopOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && e.target instanceof Node && !pickerRef.current.contains(e.target)) {
        setModelPopOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModelPopOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [modelPopOpen]);

  const roleNames = useMemo(() => buildRoleNameMap(data.snapshot), [data.snapshot]);
  const supervision = useMemo(
    () => aggregateRoleSupervision(data.missionTrees, roleNames),
    [data.missionTrees, roleNames],
  );
  const cockpitSummary = useMemo(
    () => buildOrganizationCockpitSummary({ snapshot: data.snapshot, supervision, fullAccessEnabled }),
    [data.snapshot, supervision, fullAccessEnabled],
  );

  const allDeptRoles = useMemo(
    () => data.snapshot.departments.flatMap(d => [d.head, ...d.specialists]),
    [data.snapshot.departments],
  );
  const awaitingTakeoverRoles = useMemo(
    () => allDeptRoles.filter(r => data.scenes[r.id]?.awaitingTakeover),
    [allDeptRoles, data.scenes],
  );
  const pendingApprovals = data.approvals.filter(a => a.state === "pending");
  const pendingChatApprovals = piSession.chatApprovals.filter(a => a.state === "pending");
  const totalPending = pendingApprovals.length + pendingChatApprovals.length + awaitingTakeoverRoles.length;
  const desktopDot = classifyDesktopDot(desktop.status, desktop.uncertain);
  const desktopTabDot = awaitingTakeoverRoles.length > 0 ? "warn" : desktopDot;

  const activeRoleEntry = useMemo(() => {
    const targetId = workbenchTab.kind === "role" ? workbenchTab.roleId : selectedRoleId;
    return targetId ? findRoleInDepartments(data.snapshot.departments, targetId) : null;
  }, [workbenchTab, selectedRoleId, data.snapshot.departments]);

  const activeMissions = data.snapshot.missions.filter(
    m => m.controlState === "active" || m.controlState === "pausing" || m.controlState === "paused",
  );
  const desktopStatus = desktop.status;
  const desktopRunning = !desktop.uncertain && desktopStatus?.state === "running" && !desktopStatus.operation;
  const desktopBusy = Boolean(desktop.pending || desktopStatus?.operation);
  const desktopCopy = desktopStatus ? desktopText(desktopStatus) : null;

  const browserRole = selectInspectorBrowserRole(
    activeRoleEntry?.role ?? null,
    data.snapshot.departments,
    data.scenes,
    preferredBrowserRoleId,
  );
  const browserScene = browserRole ? data.scenes[browserRole.id] ?? null : null;

  const configTarget: {
    readonly kind: "exec" | "brain" | "role";
    readonly title: string;
    readonly subtitle: string;
    readonly model: ModelPick;
  } = workbenchTab.kind === "brain"
    ? { kind: "brain", title: "总控大脑", subtitle: "负责深度方案推演与跨组统筹", model: brainModel }
    : workbenchTab.kind === "role" && activeRoleEntry
      ? {
        kind: "role",
        title: activeRoleEntry.role.profile.title,
        subtitle: `${activeRoleEntry.dept.name} · ${activeRoleEntry.role.kind === "head" ? "小组组长" : "小组成员"}`,
        model: activeRoleEntry.role.profile.modelRoute,
      }
      : { kind: "exec", title: "派司（主助理）", subtitle: "主对话与总协调入口", model: frontModel ?? data.snapshot.executive.profile.modelRoute };

  const roleReadOnly = configTarget.kind === "role"
    && (!activeRoleEntry || activeRoleEntry.role.status !== "active" || activeRoleEntry.dept.lifecycle === "archived");
  const brainRouteUnavailable = configTarget.kind === "brain" && (!chatRoutesReady || chatRoutesBusy);
  const configPickerDisabled = channels.length === 0 || roleReadOnly || brainRouteUnavailable;

  useEffect(() => {
    if (configPickerDisabled && modelPopOpen) setModelPopOpen(false);
  }, [configPickerDisabled, modelPopOpen]);

  const cfgModelInfo = findCatalogModel(channels, configTarget.model.provider, configTarget.model.model);
  const handleConfigModelSelect = (pick: ModelPick) => {
    if (configPickerDisabled) return;
    if (configTarget.kind === "brain") onSelectBrainModel(pick);
    else if (configTarget.kind === "role" && activeRoleEntry) onSelectRoleModel(activeRoleEntry.role.id, pick);
    else onSelectExecutiveModel(pick);
  };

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

      <div className="orca-insp-body scroller">
        {activeTab === "scene" && (
          <>
            <OrganizationCockpitStrip summary={cockpitSummary} onSelectRole={onSelectRole} />

            {awaitingTakeoverRoles.length > 0 && (
              <div className="orca-insp-card is-warn" data-inspector-takeover-alert="true">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span className="orca-insp-label" style={{ color: "var(--warn)" }}>需要人工接管内置浏览器</span>
                  <span className="orca-side-badge tabular">{awaitingTakeoverRoles.length}</span>
                </div>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 }}>
                  {awaitingTakeoverRoles.map(r => r.profile.title).join("、")} 正在等待你接手验证或登录页面。
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  data-inspector-open-takeover="true"
                  onClick={() => {
                    const first = awaitingTakeoverRoles[0];
                    if (first) setPreferredBrowserRoleId(first.id);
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

            {activeRoleEntry && (
              <RoleSupervisionPanel
                roleKind={activeRoleEntry.role.kind}
                roleSummary={supervision.byRole[activeRoleEntry.role.id] ?? null}
                missionSummary={activeRoleEntry.dept.missionId ? (supervision.byMission[activeRoleEntry.dept.missionId] ?? null) : null}
              />
            )}

            <div className="orca-insp-card">
              <div className="orca-insp-label">进行中项目（{activeMissions.length}）</div>
              {activeMissions.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  当前没有进行中的复杂项目；直接发消息给派司即可按需拉起专长小组。
                </div>
              ) : (
                activeMissions.map(m => (
                  <div key={m.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="orca-insp-file-name">{m.title}</div>
                      <div className="orca-insp-file-sub">
                        {m.controlState === "paused" ? "已暂停" : m.controlState === "pausing" ? "正在停下…" : "进行中"}
                      </div>
                    </div>
                    {m.controlState === "paused" ? (
                      <button type="button" className="btn btn-sm btn-soft" onClick={() => onResumeMission(m.id)}>恢复</button>
                    ) : m.controlState === "active" ? (
                      <button type="button" className="btn btn-sm" onClick={() => onPauseMission(m.id)}>暂停</button>
                    ) : null}
                  </div>
                ))
              )}
            </div>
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

            <Suspense fallback={<div className="notice-box">正在加载助理电脑组件…</div>}>
              {desktopRunning && <DesktopScreen key={desktop.screen} actions={desktop} compact />}

              <DesktopExchangeCard actions={desktop} />

              {!isDemo && browserRole && browserScene
                && (browserScene.awaitingTakeover || browserScene.liveBrowser || browserScene.lastPageSummary) && (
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
              )}
            </Suspense>
          </>
        )}

        {activeTab === "config" && (
          <>
            <div className="orca-insp-card" ref={pickerRef}>
              <span className="orca-insp-label">当前对象配置</span>
              <strong style={{ fontSize: 14 }}>{configTarget.title}</strong>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{configTarget.subtitle}</div>
              <div className="mp-trigger-wrap">
                <button
                  type="button"
                  className="mp-trigger"
                  style={{ width: "100%", justifyContent: "space-between" }}
                  data-inspector-model-picker="true"
                  aria-expanded={modelPopOpen}
                  aria-haspopup="dialog"
                  disabled={configPickerDisabled}
                  onClick={() => setModelPopOpen(v => !v)}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <span className="mp-ch-badge">{formatChannelShortBadge(cfgModelInfo.channel)}</span>
                    <span className="mp-trigger-label">{cfgModelInfo.model.shortName}</span>
                    {configTarget.model.thinking && (
                      <span className="mp-trigger-effort">· {formatThinkingLabel(configTarget.model.thinking)}</span>
                    )}
                  </span>
                  <ChevronDownIcon />
                </button>
                {modelPopOpen && (
                  <ModelPickerPopover
                    channels={channels}
                    current={configTarget.model}
                    placement="below-right"
                    showSettingsLink={false}
                    disabled={configPickerDisabled}
                    onSelect={handleConfigModelSelect}
                    onClose={() => setModelPopOpen(false)}
                  />
                )}
              </div>
              {roleReadOnly && (
                <div style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
                  该成员已停用或所属小组已归档，当前配置为只读。
                </div>
              )}
              {brainRouteUnavailable && (
                <div style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
                  {chatRoutesBusy ? "正在保存大脑分流配置…" : "正在读取大脑分流配置，请稍候…"}
                </div>
              )}
              <div style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
                默认工作目录：{workspaceDir || "派司独立工作区"}
              </div>
            </div>

            {workbenchTab.kind === "role" && activeRoleEntry ? (
              <div className="orca-insp-card" data-inspector-role-actions="true">
                <span className="orca-insp-label">成员职责与授权</span>
                <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.55 }}>
                  {activeRoleEntry.role.profile.responsibilities.join("；") || activeRoleEntry.dept.charter}
                </div>
                {activeRoleEntry.role.profile.skillRefs.length > 0 && (
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    {activeRoleEntry.role.profile.skillRefs.map(ref => (
                      <span key={ref} className="tag tag-ok">{formatSkillRefLabel(ref)}</span>
                    ))}
                  </div>
                )}
                {activeRoleEntry.role.profile.toolCaps.length > 0 && (
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    {activeRoleEntry.role.profile.toolCaps.slice(0, 6).map(cap => (
                      <span key={cap} className="tag">{formatRoleToolCapLabel(cap)}</span>
                    ))}
                  </div>
                )}
                {activeRoleEntry.dept.lifecycle !== "archived" && activeRoleEntry.role.status === "active" && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", paddingTop: 6, borderTop: "1px solid var(--border-hairline)" }}>
                    <button type="button" className="btn btn-sm btn-soft" onClick={() => onOpenEditRole(activeRoleEntry.role.id)}>
                      编辑成员
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => onOpenHire(activeRoleEntry.dept.id)}>
                      + 添成员
                    </button>
                    {activeRoleEntry.role.kind === "specialist" && (
                      <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => onOpenRetireRole(activeRoleEntry.role.id)}>
                        停用成员
                      </button>
                    )}
                    <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => onOpenArchiveDept(activeRoleEntry.dept.id)}>
                      归档小组
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="orca-insp-card">
                <span className="orca-insp-label">团队管理</span>
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  当前共有 {data.snapshot.departments.filter(d => d.lifecycle !== "archived").length} 个活跃专长小组。
                </div>
                <button type="button" className="btn btn-sm btn-primary" onClick={onOpenCreateDept}>
                  + 新建专长小组
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

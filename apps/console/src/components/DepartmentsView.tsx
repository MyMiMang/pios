import { useState } from "react";
import type {
  BrowserLiveFrame, BrowserTarget, DepartmentId, DepartmentView, ImportedFileSummary, MissionId,
  RoleId, RoleView, RunId,
} from "@pios/contracts";
import { findCatalogModel, formatFullModelDisplay, type ChannelOption } from "../api/catalog.ts";
import { buildOrganizationCockpitSummary } from "../api/cockpit-format.ts";
import { aggregateRoleSupervision, buildRoleNameMap, pickEffectiveTaskForRole } from "../api/supervision-format.ts";
import type { ConsoleProjection, SpecialistScene, StreamDraft, ToolTraceEntry } from "../api/types.ts";
import type { CoordinationActions } from "../state/useCoordinationState.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { DepartmentAgentChat } from "./DepartmentAgentChat.tsx";
import { DepartmentAgentDetail } from "./DepartmentAgentDetail.tsx";
import { DepartmentOrgCard } from "./DepartmentOrgCard.tsx";
import { OrganizationCockpitStrip } from "./OrganizationCockpitStrip.tsx";
import { RoleAvatar } from "./RoleAvatar.tsx";
import { HeartbeatPill, RoleSupervisionPanel } from "./SupervisionStrip.tsx";

interface DepartmentsViewProps {
  readonly isDemo: boolean;
  readonly fullAccessEnabled?: boolean;
  readonly data: ConsoleProjection;
  readonly activeStreams: readonly StreamDraft[];
  readonly toolTraces?: readonly ToolTraceEntry[] | undefined;
  readonly coordination?: CoordinationActions | undefined;
  readonly piSession?: PiSessionActions | undefined;
  readonly phase3: Phase3Actions;
  readonly channels: readonly ChannelOption[];
  readonly selectedRoleId: RoleId | null;
  readonly mobileDetailOpen: boolean;
  readonly browserBusyRunId: RunId | null;
  readonly browserReleaseNotice: { readonly roleId: RoleId; readonly text: string } | null;
  readonly initialTargetMode?: "brain" | "role" | undefined;
  readonly initialRightTab?: "chat" | "detail" | undefined;
  readonly onSelectRole: (id: RoleId) => void;
  readonly onOpenMobileDetail?: (() => void) | undefined;
  readonly onMobileBack: () => void;
  readonly onOpenCreateDept: () => void;
  readonly onOpenHire: (deptId: DepartmentId) => void;
  readonly onOpenEditRole: (roleId: RoleId) => void;
  readonly onOpenRetireRole: (roleId: RoleId) => void;
  readonly onOpenArchiveDept: (deptId: DepartmentId) => void;
  readonly onPauseMission: (missionId: MissionId) => void;
  readonly onTakeover: (roleId: RoleId) => void;
  readonly onHostTakeover: (roleId: RoleId) => void;
  readonly onHostRelease: (roleId: RoleId) => void;
  readonly onFetchBrowserFrame?: ((target: BrowserTarget) => Promise<BrowserLiveFrame | null>) | undefined;
  readonly onUpdateBrowser: (roleId: RoleId, patch: { selectedSlot?: string; rehearsalIncluded?: boolean }) => void;
  readonly onImportLocalFile?: ((file: File) => Promise<ImportedFileSummary | null>) | undefined;
  readonly onRemoveImport?: ((id: string, name?: string) => Promise<boolean>) | undefined;
  readonly onOpenModelSettings?: (() => void) | undefined;
  readonly onShowToast?: ((msg: string) => void) | undefined;
}

function buildFallbackScene(dept: DepartmentView, role: RoleView): SpecialistScene {
  const isArchived = dept.lifecycle === "archived" || role.status === "retired";
  return {
    roleId: role.id,
    status: isArchived ? "paused" : "done",
    statusLabel: isArchived ? (dept.lifecycle === "archived" ? "已归档" : "已停用") : (role.kind === "head" ? "负责统筹" : "待命中"),
    task: role.kind === "head"
      ? (dept.charter || role.profile.responsibilities.join("；"))
      : (role.profile.responsibilities.join("；") || role.profile.hireReason),
    hasBrowser: false,
    takeover: "idle",
    docPreview: [
      role.kind === "head" ? `小组职责：${dept.charter}` : `成员职责：${role.profile.responsibilities.join("；")}`,
      `工作风格：${role.profile.persona}`,
    ],
    steps: [
      role.kind === "head"
        ? `担任「${dept.name}」组长，组内现有 ${dept.specialists.length} 位成员`
        : `成员「${role.profile.title}」已加入「${dept.name}」`,
    ],
  };
}

export function DepartmentsView({
  isDemo,
  fullAccessEnabled = false,
  data,
  activeStreams,
  toolTraces = [],
  coordination,
  piSession,
  phase3,
  channels,
  selectedRoleId,
  mobileDetailOpen,
  browserBusyRunId,
  browserReleaseNotice,
  initialTargetMode,
  initialRightTab = "chat",
  onSelectRole,
  onOpenMobileDetail,
  onMobileBack,
  onOpenCreateDept,
  onOpenHire,
  onOpenEditRole,
  onOpenRetireRole,
  onOpenArchiveDept,
  onPauseMission,
  onTakeover,
  onHostTakeover,
  onHostRelease,
  onFetchBrowserFrame,
  onUpdateBrowser,
  onImportLocalFile,
  onRemoveImport,
  onOpenModelSettings,
  onShowToast,
}: DepartmentsViewProps) {
  const [targetMode, setTargetMode] = useState<"brain" | "role">(initialTargetMode ?? "role");
  const [rightTab, setRightTab] = useState<"chat" | "detail">(initialRightTab);

  const activeDepts = data.snapshot.departments.filter(d => d.lifecycle !== "archived");
  const archivedDepts = data.snapshot.departments.filter(d => d.lifecycle === "archived");
  const allEntries = data.snapshot.departments.flatMap(dept => [
    { dept, role: dept.head },
    ...dept.specialists.map(sp => ({ dept, role: sp })),
  ]);
  const defaultEntry = activeDepts.flatMap(d => d.specialists.filter(s => s.status === "active").map(s => ({ dept: d, role: s })))[0]
    ?? (activeDepts[0] ? { dept: activeDepts[0], role: activeDepts[0].head } : allEntries[0] ?? null);
  const selectedEntry = allEntries.find(e => e.role.id === selectedRoleId) ?? defaultEntry;
  const isBrainMode = targetMode === "brain" || (!selectedEntry && initialTargetMode === "brain");
  const selectedRole = isBrainMode ? null : (selectedEntry?.role ?? null);
  const selectedDept = isBrainMode ? null : (selectedEntry?.dept ?? null);
  const selectedScene = selectedRole && selectedDept
    ? (data.scenes[selectedRole.id] ?? buildFallbackScene(selectedDept, selectedRole))
    : null;

  const roleNames = buildRoleNameMap(data.snapshot);
  const supervision = aggregateRoleSupervision(data.missionTrees, roleNames);
  const cockpitSummary = buildOrganizationCockpitSummary({
    snapshot: data.snapshot,
    supervision,
    fullAccessEnabled,
  });

  const activeMissionId = selectedScene?.liveWorker?.missionId
    ?? (selectedRole ? supervision.byRole[selectedRole.id]?.activeTask?.missionId ?? null : null)
    ?? selectedDept?.missionId
    ?? (selectedRole ? pickEffectiveTaskForRole(data.snapshot.tasks, selectedRole.id)?.missionId ?? null : null);
  const selectedMission = activeMissionId
    ? data.snapshot.missions.find(m => m.id === activeMissionId) ?? null
    : null;
  const selectedRoleSup = selectedRole ? (supervision.byRole[selectedRole.id] ?? null) : null;
  const selectedMissionSup = activeMissionId ? (supervision.byMission[activeMissionId] ?? null) : null;
  const hasUrgentSupervision = Boolean(
    selectedRoleSup && (
      selectedRoleSup.activeIncidents.length > 0
      || selectedRoleSup.tasks.some(t => t.owner.reassigned)
    ),
  );

  const execRole = data.snapshot.executive;
  const gmModel = findCatalogModel(
    channels,
    execRole.profile.modelRoute.provider,
    execRole.profile.modelRoute.model,
  ).model.shortName;
  const brainPick = coordination?.chatRoutes?.effective.brain ?? execRole.profile.modelRoute;
  const brainModelLabel = formatFullModelDisplay(brainPick, channels);

  const isPendingOwnerAction = (roleId: RoleId) => {
    const sc = data.scenes[roleId];
    return Boolean(sc?.awaitingTakeover) && sc?.liveBrowser?.state !== "human_control";
  };
  const awaitingList = activeDepts.flatMap(d => d.specialists).filter(sp => isPendingOwnerAction(sp.id));

  const pickRole = (id: RoleId) => {
    setTargetMode("role");
    onSelectRole(id);
  };

  const renderDeptCard = (dept: DepartmentView, archived: boolean) => (
    <DepartmentOrgCard
      key={dept.id}
      dept={dept}
      archived={archived}
      isBrainMode={isBrainMode}
      selectedRoleId={selectedRole?.id ?? null}
      scenes={data.scenes}
      supervision={supervision}
      channels={channels}
      isPendingOwnerAction={isPendingOwnerAction}
      onPickRole={pickRole}
      onOpenHire={onOpenHire}
      onOpenArchiveDept={onOpenArchiveDept}
    />
  );

  const canEditSelectedRole = Boolean(selectedRole && selectedDept && selectedDept.lifecycle !== "archived" && selectedRole.status === "active");
  const canRetireSelectedRole = Boolean(canEditSelectedRole && selectedRole?.kind === "specialist");

  return (
    <div className="dept-cockpit-shell">
      <OrganizationCockpitStrip summary={cockpitSummary} onSelectRole={pickRole} />
      <div className={`split-view${mobileDetailOpen ? " mobile-detail" : ""}`}>
        <div className="split-left scroller">
          <div className="gm-strip-card">
            <div className="gm-strip-identity">
              <RoleAvatar roleId={execRole.id} roleKind="executive" size="md" />
              <div>
                <strong style={{ fontSize: 14 }}>派司 · {gmModel}</strong>
                <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                  现有 {activeDepts.length} 个活跃小组{archivedDepts.length > 0 ? ` · ${archivedDepts.length} 个已归档` : ""}
                </div>
              </div>
            </div>
            <button type="button" id="btn-create-dept" className="btn btn-sm btn-primary" onClick={onOpenCreateDept}>
              + 新建专长小组
            </button>
          </div>

          <button
            type="button"
            className={`agent-brain-card${isBrainMode ? " is-selected" : ""}`}
            data-agent-brain="true"
            onClick={() => {
              setTargetMode("brain");
              setRightTab("chat");
              onOpenMobileDetail?.();
            }}
          >
            <div className="emp-row-identity">
              <RoleAvatar roleId={execRole.id} roleKind="executive" size="sm" />
              <div className="emp-row-left">
                <span className="emp-role">总控大脑 · 直接对话</span>
                <span className="emp-model">{brainModelLabel}</span>
              </div>
            </div>
            <span className="tag tag-accent">强模型直连</span>
          </button>

          {!isDemo && awaitingList.length > 0 && (
            <div className="notice-box warn" data-dept-takeover-alert="true">
              <strong>有 {awaitingList.length} 位成员在等你接手网页：</strong>
              点击下方标有「待你接手」的成员即可亲手完成登录或验证，再交回继续处理。
            </div>
          )}

          {supervision.ownerEscalatedIncidents.length > 0 && (
            <div className="notice-box sup-owner-banner" data-dept-owner-incidents="true">
              <strong>有 {supervision.ownerEscalatedIncidents.length} 项异常已升级需老板关注：</strong>
              点击下方对应成员查看进展，如需调整方向直接在「聊天」告诉派司即可。
            </div>
          )}

          {activeDepts.length === 0 ? (
            <div className="notice-box" style={{ textAlign: "center", padding: "26px 18px", display: "flex", flexDirection: "column", gap: 10, alignItems: "center" }}>
              <div>现在还没有活跃小组。你可以直接跟上方「总控大脑」对话，或新建专长小组。</div>
              <button type="button" className="btn btn-sm btn-primary" onClick={onOpenCreateDept}>
                + 新建专长小组
              </button>
            </div>
          ) : (
            activeDepts.map(dept => renderDeptCard(dept, false))
          )}

          {archivedDepts.length > 0 && (
            <details className="archived-depts-fold" data-archived-depts="true">
              <summary>已归档小组（{archivedDepts.length}） · 超 60 天自动清理</summary>
              <div className="archived-depts-list">
                {archivedDepts.map(dept => renderDeptCard(dept, true))}
              </div>
            </details>
          )}
        </div>

        <section className="split-right agent-ws-right" aria-label="成员独立对话与现场工作台">
          {isBrainMode ? (
            <>
              <header className="agent-ws-header">
                <div className="agent-ws-head-left">
                  <button type="button" className="btn btn-sm btn-ghost mobile-back-btn" onClick={onMobileBack}>← 返回</button>
                  <RoleAvatar roleId={execRole.id} roleKind="executive" size="md" />
                  <div className="agent-ws-head-meta">
                    <div className="agent-ws-title-row">
                      <h2>总控大脑</h2>
                      <span className="tag tag-accent">强模型独立对话</span>
                    </div>
                    <div className="agent-ws-sub">{brainModelLabel} · 复杂方案与跨组统筹专用</div>
                  </div>
                </div>
                <div className="agent-ws-head-right">
                  {onOpenModelSettings && (
                    <button type="button" className="btn btn-sm btn-soft" onClick={onOpenModelSettings}>
                      调整大脑模型 →
                    </button>
                  )}
                </div>
              </header>
              <DepartmentAgentChat
                key="brain"
                mode="brain"
                role={execRole}
                displayName="总控大脑"
                modelLabel={brainModelLabel}
                departmentArchived={false}
                snapshot={data.snapshot}
                messageResults={data.messageResults}
                streams={activeStreams}
                toolTraces={toolTraces}
                channels={channels}
                coordination={coordination}
                piSession={piSession}
                phase3={phase3}
                onImportLocalFile={onImportLocalFile}
                onRemoveImport={onRemoveImport}
                onShowToast={onShowToast}
              />
            </>
          ) : !selectedRole || !selectedScene || !selectedDept ? (
            <div className="agent-chat-empty">
              <RoleAvatar roleId={execRole.id} roleKind="executive" size="lg" />
              <strong>选一位成员或总控大脑开始对话</strong>
              <span style={{ fontSize: 13 }}>点左侧任意成员即可直接对话，或切到「现场与设定」查看实时状态与配置。</span>
            </div>
          ) : (
            <>
              <header className="agent-ws-header">
                <div className="agent-ws-head-left">
                  <button type="button" className="btn btn-sm btn-ghost mobile-back-btn" onClick={onMobileBack}>← 返回</button>
                  <RoleAvatar roleId={selectedRole.id} roleKind={selectedRole.kind} departmentId={selectedDept.id} size="md" />
                  <div className="agent-ws-head-meta">
                    <div className="agent-ws-title-row">
                      <h2>{selectedRole.profile.title}</h2>
                      <span className="tag">{selectedRole.kind === "head" ? "小组组长" : "小组成员"}</span>
                      <span className={`tag ${selectedRole.status === "retired" || selectedDept.lifecycle === "archived" ? "" : isPendingOwnerAction(selectedRole.id) ? "tag-warn" : selectedScene.status === "done" ? "tag-ok" : (selectedScene.status === "paused" ? "" : "tag-accent")}`}>
                        {selectedRole.status === "retired" ? "已停用" : selectedScene.statusLabel}
                      </span>
                      {selectedRole.status !== "retired" && selectedDept.lifecycle !== "archived" && selectedRoleSup?.latestHeartbeat && (
                        <HeartbeatPill heartbeat={selectedRoleSup.latestHeartbeat} compact />
                      )}
                    </div>
                    <div className="agent-ws-sub">
                      {selectedDept.name} · {formatFullModelDisplay(selectedRole.profile.modelRoute, channels)}
                    </div>
                  </div>
                </div>

                <div className="agent-ws-head-right">
                  <div className="seg-group" role="tablist" aria-label="成员工作台视图">
                    <button
                      type="button"
                      role="tab"
                      className="seg-btn"
                      data-dept-right-tab="chat"
                      aria-selected={rightTab === "chat"}
                      aria-pressed={rightTab === "chat"}
                      onClick={() => setRightTab("chat")}
                    >
                      对话
                    </button>
                    <button
                      type="button"
                      role="tab"
                      className="seg-btn"
                      data-dept-right-tab="detail"
                      aria-selected={rightTab === "detail"}
                      aria-pressed={rightTab === "detail"}
                      onClick={() => setRightTab("detail")}
                    >
                      现场与设定
                    </button>
                  </div>
                  {selectedMission && selectedMission.controlState === "active" && (
                    <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => onPauseMission(selectedMission.id)}>
                      暂停这件事
                    </button>
                  )}
                  {selectedMission && selectedMission.controlState === "pausing" && (
                    <span className="tag tag-warn">正在安全停下…</span>
                  )}
                </div>
              </header>

              {rightTab === "chat" ? (
                <>
                  {hasUrgentSupervision && (
                    <div className="agent-ws-alert-slot">
                      <RoleSupervisionPanel
                        roleKind={selectedRole.kind}
                        roleSummary={selectedRoleSup}
                        missionSummary={selectedMissionSup}
                      />
                    </div>
                  )}
                  <DepartmentAgentChat
                    key={`role:${selectedRole.id}`}
                    mode="role"
                    role={selectedRole}
                    displayName={selectedRole.profile.title}
                    modelLabel={formatFullModelDisplay(selectedRole.profile.modelRoute, channels)}
                    departmentArchived={selectedDept.lifecycle === "archived"}
                    snapshot={data.snapshot}
                    messageResults={data.messageResults}
                    streams={activeStreams}
                    toolTraces={toolTraces}
                    channels={channels}
                    coordination={coordination}
                    piSession={piSession}
                    phase3={phase3}
                    onImportLocalFile={onImportLocalFile}
                    onRemoveImport={onRemoveImport}
                    onShowToast={onShowToast}
                  />
                </>
              ) : (
                <DepartmentAgentDetail
                  isDemo={isDemo}
                  role={selectedRole}
                  scene={selectedScene}
                  canEditRole={canEditSelectedRole}
                  canRetireRole={canRetireSelectedRole}
                  activeStreams={activeStreams}
                  toolTraces={toolTraces}
                  roleSupervision={selectedRoleSup}
                  missionSupervision={selectedMissionSup}
                  browserBusyRunId={browserBusyRunId}
                  browserReleaseNotice={browserReleaseNotice}
                  onEditRole={() => onOpenEditRole(selectedRole.id)}
                  onRetireRole={() => onOpenRetireRole(selectedRole.id)}
                  onTakeover={onTakeover}
                  onHostTakeover={onHostTakeover}
                  onHostRelease={onHostRelease}
                  onFetchBrowserFrame={onFetchBrowserFrame}
                  onUpdateBrowser={onUpdateBrowser}
                />
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

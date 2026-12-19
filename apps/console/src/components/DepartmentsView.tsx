import type {
  BrowserLiveFrame, BrowserTarget, DepartmentId, DepartmentView, MissionId, RoleId, RoleView, RunId,
} from "@pios/contracts";
import { findCatalogModel, formatFullModelDisplay, type ChannelOption } from "../api/catalog.ts";
import { buildOrganizationCockpitSummary } from "../api/cockpit-format.ts";
import { formatRoleToolCapLabel, formatSkillRefLabel } from "../api/tools-admin-format.ts";
import { aggregateRoleSupervision, buildRoleNameMap, pickEffectiveTaskForRole } from "../api/supervision-format.ts";
import { formatTakeoverReason } from "../api/tools-format.ts";
import type { ConsoleProjection, SpecialistScene, StreamDraft } from "../api/types.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { DepartmentDirectChat, DepartmentLiveStream } from "./DepartmentDirectChat.tsx";
import { HostBrowserPanel } from "./HostBrowserPanel.tsx";
import { OrganizationCockpitStrip } from "./OrganizationCockpitStrip.tsx";
import { PixelCatAvatar } from "./PixelCatAvatar.tsx";
import { HeartbeatPill, ReassignedBadge, RoleSupervisionPanel } from "./SupervisionStrip.tsx";

const BROWSER_SLOTS = [
  "4 月 18 日 · 下午场（含上午搭建）",
  "4 月 17 日晚进场 · 4 月 18 日全天",
] as const;

interface DepartmentsViewProps {
  readonly isDemo: boolean;
  readonly fullAccessEnabled?: boolean;
  readonly data: ConsoleProjection;
  readonly activeStreams: readonly StreamDraft[];
  readonly phase3: Phase3Actions;
  readonly channels: readonly ChannelOption[];
  readonly selectedRoleId: RoleId | null;
  readonly mobileDetailOpen: boolean;
  readonly browserBusyRunId: RunId | null;
  readonly browserReleaseNotice: { readonly roleId: RoleId; readonly text: string } | null;
  readonly onSelectRole: (id: RoleId) => void;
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
  readonly onFetchBrowserFrame?: (target: BrowserTarget) => Promise<BrowserLiveFrame | null>;
  readonly onUpdateBrowser: (roleId: RoleId, patch: { selectedSlot?: string; rehearsalIncluded?: boolean }) => void;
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
  phase3,
  channels,
  selectedRoleId,
  mobileDetailOpen,
  browserBusyRunId,
  browserReleaseNotice,
  onSelectRole,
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
}: DepartmentsViewProps) {
  const activeDepts = data.snapshot.departments.filter(d => d.lifecycle !== "archived");
  const archivedDepts = data.snapshot.departments.filter(d => d.lifecycle === "archived");

  const allEntries = data.snapshot.departments.flatMap(dept => [
    { dept, role: dept.head },
    ...dept.specialists.map(sp => ({ dept, role: sp })),
  ]);
  const defaultEntry = activeDepts.flatMap(d => d.specialists.filter(s => s.status === "active").map(s => ({ dept: d, role: s })))[0]
    ?? (activeDepts[0] ? { dept: activeDepts[0], role: activeDepts[0].head } : allEntries[0] ?? null);
  const selectedEntry = allEntries.find(e => e.role.id === selectedRoleId) ?? defaultEntry;
  const selectedRole = selectedEntry?.role ?? null;
  const selectedDept = selectedEntry?.dept ?? null;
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

  const gmModel = findCatalogModel(
    channels,
    data.snapshot.executive.profile.modelRoute.provider,
    data.snapshot.executive.profile.modelRoute.model,
  ).model.shortName;

  const isPendingOwnerAction = (roleId: RoleId) => {
    const sc = data.scenes[roleId];
    return Boolean(sc?.awaitingTakeover) && sc?.liveBrowser?.state !== "human_control";
  };
  const awaitingList = activeDepts.flatMap(d => d.specialists).filter(sp => isPendingOwnerAction(sp.id));

  const renderDeptCard = (dept: DepartmentView, archived: boolean) => {
    const headModel = formatFullModelDisplay(dept.head.profile.modelRoute, channels);
    const headSelected = selectedRole?.id === dept.head.id;
    const headSup = supervision.byRole[dept.head.id] ?? null;
    return (
      <section key={dept.id} className="dept-box" data-dept-id={dept.id}>
        <div className="dept-head">
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="dept-name">{dept.name}</span>
              <span className={`tag${archived ? "" : (dept.kind === "standing" ? " tag-ok" : " tag-accent")}`}>
                {archived ? "已归档" : (dept.kind === "standing" ? "常设小组" : "专项小组")}
              </span>
            </div>
            <div className="dept-lead">{dept.charter}</div>
          </div>
          {!archived && (
            <div className="dept-actions-bar">
              <button
                type="button"
                className="btn btn-sm btn-soft"
                data-dept-hire={dept.id}
                onClick={() => onOpenHire(dept.id)}
              >
                + 添加成员
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger-ghost"
                data-dept-archive={dept.id}
                onClick={() => onOpenArchiveDept(dept.id)}
              >
                归档小组
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className={`dept-head-row${headSelected ? " is-selected" : ""}`}
          data-role-id={dept.head.id}
          onClick={() => onSelectRole(dept.head.id)}
        >
          <div className="emp-row-identity">
            <PixelCatAvatar variant="lead" size="sm" />
            <div className="emp-row-left">
              <span className="emp-role">组长：{dept.head.profile.title}</span>
              <span className="emp-model">{headModel}</span>
            </div>
          </div>
          <div className="sup-emp-badges">
            {!archived && headSup?.latestHeartbeat && (
              <HeartbeatPill heartbeat={headSup.latestHeartbeat} compact />
            )}
            <span className={`tag${archived ? "" : " tag-ok"}`}>{archived ? "已归档" : "组长"}</span>
          </div>
        </button>

        <div className="emp-list">
          {dept.specialists.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--text-tertiary)", padding: "4px 2px" }}>
              {archived ? "该小组归档时无在岗成员。" : "还没有小组成员，点上方「+ 添加成员」可以直接安排人手加入。"}
            </div>
          ) : (
            dept.specialists.map(sp => {
              const sc = data.scenes[sp.id];
              const spSup = supervision.byRole[sp.id] ?? null;
              const spHasOwnerInc = Boolean(spSup?.activeIncidents.some(i => i.level === "owner"));
              const spHasActiveInc = Boolean(spSup && spSup.activeIncidents.length > 0);
              const spReassignedTask = spSup?.tasks.find(t => t.owner.reassigned) ?? null;
              const isSel = selectedRole?.id === sp.id;
              const isRetired = sp.status === "retired" || archived;
              const isWaitingOwner = !isRetired && isPendingOwnerAction(sp.id);
              const tagCls = isRetired
                ? ""
                : isWaitingOwner
                  ? "tag-warn"
                  : sc?.status === "done"
                    ? "tag-ok"
                    : (sc?.status === "paused" ? "" : "tag-accent");
              const reasonText = isWaitingOwner
                ? formatTakeoverReason(sc?.liveBrowser?.takeoverReason ?? null)
                : null;
              return (
                <button
                  key={sp.id}
                  type="button"
                  className={`emp-row${isSel ? " is-selected" : ""}${isWaitingOwner ? " is-awaiting" : ""}`}
                  style={isRetired ? { opacity: 0.68 } : undefined}
                  data-role-id={sp.id}
                  onClick={() => onSelectRole(sp.id)}
                >
                  <div className="emp-row-identity">
                    <PixelCatAvatar variant="member" size="sm" />
                    <div className="emp-row-left">
                      <span className="emp-role">{sp.profile.title}</span>
                      <span className="emp-model">
                        {reasonText
                          ? `${reasonText} · ${formatFullModelDisplay(sp.profile.modelRoute, channels)}`
                          : formatFullModelDisplay(sp.profile.modelRoute, channels)}
                      </span>
                    </div>
                  </div>
                  <div className="sup-emp-badges">
                    {!isRetired && spReassignedTask && <ReassignedBadge owner={spReassignedTask.owner} />}
                    {!isRetired && spSup?.latestHeartbeat && (
                      <HeartbeatPill heartbeat={spSup.latestHeartbeat} compact />
                    )}
                    {!isRetired && spHasActiveInc && (
                      <span className={`tag ${spHasOwnerInc ? "tag-danger" : "tag-warn"}`}>
                        {spHasOwnerInc ? "需老板关注" : "异常"}
                      </span>
                    )}
                    <span className={`tag ${tagCls}`}>
                      {isRetired ? "已停用" : (sc?.statusLabel ?? "待命中")}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </section>
    );
  };

  const canEditSelectedRole = Boolean(
    selectedRole && selectedDept && selectedDept.lifecycle !== "archived" && selectedRole.status === "active",
  );
  const canRetireSelectedRole = Boolean(canEditSelectedRole && selectedRole?.kind === "specialist");

  return (
    <div className="dept-cockpit-shell">
      <OrganizationCockpitStrip summary={cockpitSummary} onSelectRole={onSelectRole} />
      <div className={`split-view${mobileDetailOpen ? " mobile-detail" : ""}`}>
      <div className="split-left scroller">
        <div className="gm-strip-card">
          <div className="gm-strip-identity">
            <PixelCatAvatar variant="pios" size="md" />
            <div>
              <strong style={{ fontSize: 14 }}>派司 · {gmModel}</strong>
              <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                现有 {activeDepts.length} 个活跃小组{archivedDepts.length > 0 ? ` · ${archivedDepts.length} 个已归档` : ""}
              </div>
            </div>
          </div>
          <button
            type="button"
            id="btn-create-dept"
            className="btn btn-sm btn-primary"
            onClick={onOpenCreateDept}
          >
            + 新建专长小组
          </button>
        </div>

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
          <div className="notice-box" style={{ textAlign: "center", padding: "30px 18px", display: "flex", flexDirection: "column", gap: 10, alignItems: "center" }}>
            <div>现在还没有活跃小组。你可以直接新建专长小组，或回「聊天」让派司按需自动拉起。</div>
            <button type="button" className="btn btn-sm btn-primary" onClick={onOpenCreateDept}>
              + 新建专长小组
            </button>
          </div>
        ) : (
          activeDepts.map(dept => renderDeptCard(dept, false))
        )}

        {archivedDepts.length > 0 && (
          <details className="archived-depts-fold" data-archived-depts="true">
            <summary>已归档小组（{archivedDepts.length}）</summary>
            <div className="archived-depts-list">
              {archivedDepts.map(dept => renderDeptCard(dept, true))}
            </div>
          </details>
        )}
      </div>

      <section className="split-right scroller" aria-label="成员实时现场与配置">
        {!selectedRole || !selectedScene || !selectedDept ? (
          <div className="notice-box" style={{ textAlign: "center", marginTop: 40 }}>
            点左边任意一位组长或成员，即可查看现场进展、调整角色与模型。
          </div>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <button type="button" className="btn btn-sm btn-ghost mobile-back-btn" onClick={onMobileBack}>
                    ← 返回
                  </button>
                  <PixelCatAvatar variant={selectedRole.kind === "head" ? "lead" : "member"} size="md" />
                  <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>{selectedRole.profile.title}</h2>
                  <span className="tag">{selectedRole.kind === "head" ? "小组组长" : "小组成员"}</span>
                  <span
                    className={`tag ${
                      selectedRole.status === "retired" || selectedDept.lifecycle === "archived"
                        ? ""
                        : isPendingOwnerAction(selectedRole.id)
                          ? "tag-warn"
                          : selectedScene.status === "done"
                            ? "tag-ok"
                            : (selectedScene.status === "paused" ? "" : "tag-accent")
                    }`}
                  >
                    {selectedRole.status === "retired" ? "已停用" : selectedScene.statusLabel}
                  </span>
                  {selectedRole.status !== "retired" && selectedDept.lifecycle !== "archived" && selectedRoleSup?.latestHeartbeat && (
                    <HeartbeatPill heartbeat={selectedRoleSup.latestHeartbeat} compact />
                  )}
                </div>
                <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 4 }}>
                  {selectedDept.name} · {formatFullModelDisplay(selectedRole.profile.modelRoute, channels)}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {canEditSelectedRole && (
                  <button
                    type="button"
                    id="btn-edit-role"
                    className="btn btn-sm btn-soft"
                    onClick={() => onOpenEditRole(selectedRole.id)}
                  >
                    调整角色与模型
                  </button>
                )}
                {canRetireSelectedRole && (
                  <button
                    type="button"
                    id="btn-retire-role"
                    className="btn btn-sm btn-danger-ghost"
                    onClick={() => onOpenRetireRole(selectedRole.id)}
                  >
                    停用成员
                  </button>
                )}
                {selectedMission && selectedMission.controlState === "active" && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger-ghost"
                    onClick={() => onPauseMission(selectedMission.id)}
                  >
                    暂停这件事
                  </button>
                )}
                {selectedMission && selectedMission.controlState === "pausing" && (
                  <span className="tag tag-warn">正在安全停下…</span>
                )}
              </div>
            </div>

            <div style={{ fontSize: 14, color: "var(--text-primary)", lineHeight: 1.6 }}>{selectedScene.task}</div>

            <DepartmentLiveStream role={selectedRole} streams={activeStreams} />

            <RoleSupervisionPanel
              roleKind={selectedRole.kind}
              roleSummary={selectedRoleSup}
              missionSummary={selectedMissionSup}
            />

            {(selectedRole.profile.skillRefs.length > 0 || selectedRole.profile.toolCaps.length > 0) && (
              <div className="role-cap-box" data-role-grants="true">
                {selectedRole.profile.skillRefs.length > 0 && (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span className="role-cap-group-title">已分配技能：</span>
                    {selectedRole.profile.skillRefs.map(ref => (
                      <span key={ref} className="tag tag-ok">{formatSkillRefLabel(ref)}</span>
                    ))}
                  </div>
                )}
                {selectedRole.profile.toolCaps.length > 0 && (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span className="role-cap-group-title">已开放工具：</span>
                    {selectedRole.profile.toolCaps.map(cap => (
                      <span key={cap} className="tag">{formatRoleToolCapLabel(cap)}</span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {!isDemo ? (
              <>
                <HostBrowserPanel
                  roleId={selectedRole.id}
                  worker={selectedScene.liveWorker}
                  browser={selectedScene.liveBrowser ?? null}
                  pageSummary={selectedScene.lastPageSummary ?? null}
                  screenshotIndex={selectedScene.screenshotIndex ?? null}
                  busyRunId={browserBusyRunId}
                  releaseNotice={
                    browserReleaseNotice?.roleId === selectedRole.id ? browserReleaseNotice.text : null
                  }
                  onTakeover={onHostTakeover}
                  onRelease={onHostRelease}
                  onFetchFrame={onFetchBrowserFrame}
                />

                <div className="notice-box" style={{ display: "flex", flexDirection: "column", gap: 8, color: "var(--text-primary)" }}>
                  {(selectedScene.docPreview ?? []).map(line => <div key={line}>{line}</div>)}
                </div>
              </>
            ) : selectedScene.hasBrowser ? (
              <>
                <div className={`browser-box${selectedScene.takeover === "taken" ? " is-taken" : ""}`}>
                  <div className="browser-top">
                    <span className={`dot${selectedScene.takeover === "taken" ? " accent" : ""}`} />
                    <div className="browser-addr">{selectedScene.browserUrl}</div>
                    <span>{selectedScene.takeover === "taken" ? "你正在操作" : "正在看网页"}</span>
                  </div>
                  <div className="browser-content">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                      <strong style={{ fontSize: 14 }}>上海展馆 B 馆 · 春季可用档期</strong>
                      <span className={`tag ${selectedScene.rehearsalIncluded ? "tag-ok" : "tag-warn"}`}>
                        {selectedScene.rehearsalIncluded ? "已包含提前彩排时段" : "未含彩排时段"}
                      </span>
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {BROWSER_SLOTS.map(slot => {
                        const active = selectedScene.selectedSlot === slot;
                        return (
                          <button
                            key={slot}
                            type="button"
                            className={`btn btn-sm${active ? " btn-soft" : ""}`}
                            disabled={selectedScene.takeover !== "taken"}
                            onClick={() => onUpdateBrowser(selectedRole.id, { selectedSlot: slot })}
                          >
                            {active ? `✓ ${slot}` : slot}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={selectedScene.takeover !== "taken"}
                        onClick={() => onUpdateBrowser(selectedRole.id, { rehearsalIncluded: !selectedScene.rehearsalIncluded })}
                      >
                        切换是否含彩排
                      </button>
                    </div>
                    <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                      当前选中：<strong>{selectedScene.selectedSlot}</strong>
                    </div>
                  </div>
                  <div className={`takeover-strip${selectedScene.takeover === "taken" ? " is-live" : ""}`}>
                    <span
                      style={{
                        fontSize: 12.5,
                        color: selectedScene.takeover === "taken" ? "var(--accent)" : "var(--text-secondary)",
                        fontWeight: selectedScene.takeover === "taken" ? 600 : 400,
                      }}
                    >
                      {selectedScene.takeover === "taken"
                        ? "正在由你操作 · 成员已停手等你，直接点上面网页即可"
                        : selectedScene.takeover === "returned"
                          ? "已交回 · 成员正按你刚选的结果继续处理"
                          : "它在用内置浏览器看网页，你随时可以接手自己点"}
                    </span>
                    <button
                      type="button"
                      id="btn-takeover"
                      className={`btn btn-sm ${selectedScene.takeover === "taken" ? "btn-primary" : "btn-soft"}`}
                      disabled={selectedScene.takeover === "taking" || selectedScene.takeover === "returning" || selectedScene.status === "paused"}
                      onClick={() => onTakeover(selectedRole.id)}
                    >
                      {selectedScene.takeover === "taken"
                        ? "交回给它继续"
                        : selectedScene.takeover === "taking"
                          ? "正在交给你…"
                          : selectedScene.takeover === "returning"
                            ? "正在交回…"
                            : "我来接手操作"}
                    </button>
                  </div>
                </div>

                {selectedScene.tableRows && selectedScene.tableRows.length > 0 && (
                  <div style={{ border: "1px solid var(--border-hairline)", borderRadius: "var(--r-md)", overflow: "hidden" }}>
                    <table className="clean-table">
                      <thead>
                        <tr><th>环节</th><th>原来排的时间</th><th>调顺之后</th></tr>
                      </thead>
                      <tbody>
                        {selectedScene.tableRows.map(row => (
                          <tr key={row.cells[0]} className={row.tone === "warn" ? "warn-row" : (row.tone === "ok" ? "ok-row" : "")}>
                            <td style={{ fontWeight: 550 }}>{row.cells[0]}</td>
                            <td style={{ color: "var(--text-secondary)" }}>{row.cells[1]}</td>
                            <td style={{ fontWeight: 600 }}>{row.cells[2]}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            ) : (
              <div className="notice-box" style={{ display: "flex", flexDirection: "column", gap: 8, color: "var(--text-primary)" }}>
                {(selectedScene.docPreview ?? []).map(line => <div key={line}>{line}</div>)}
              </div>
            )}

            <details className="fold-steps">
              <summary>刚才做了哪几步（{selectedScene.steps.length} 步）</summary>
              <div className="fold-steps-list">
                {selectedScene.steps.map(step => <div key={step}>· {step}</div>)}
              </div>
            </details>

            <DepartmentDirectChat
              role={selectedRole}
              departmentArchived={selectedDept.lifecycle === "archived"}
              snapshot={data.snapshot}
              messageResults={data.messageResults}
              streams={activeStreams}
              phase3={phase3}
            />
          </>
        )}
      </section>
      </div>
    </div>
  );
}

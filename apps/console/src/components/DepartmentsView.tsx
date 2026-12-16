import type { DepartmentId, MissionId, RoleId, RunId } from "@pios/contracts";
import { findCatalogModel, formatFullModelDisplay, type ChannelOption } from "../api/catalog.ts";
import { formatTakeoverReason } from "../api/tools-format.ts";
import type { ConsoleProjection } from "../api/types.ts";
import { HostBrowserPanel } from "./HostBrowserPanel.tsx";

const BROWSER_SLOTS = [
  "4 月 18 日 · 下午场（含上午搭建）",
  "4 月 17 日晚进场 · 4 月 18 日全天",
] as const;

interface DepartmentsViewProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly channels: readonly ChannelOption[];
  readonly selectedRoleId: RoleId | null;
  readonly mobileDetailOpen: boolean;
  readonly browserBusyRunId: RunId | null;
  readonly browserReleaseNotice: { readonly roleId: RoleId; readonly text: string } | null;
  readonly onSelectRole: (id: RoleId) => void;
  readonly onMobileBack: () => void;
  readonly onOpenHire: (deptId: DepartmentId) => void;
  readonly onOpenSwap: (roleId: RoleId) => void;
  readonly onPauseMission: (missionId: MissionId) => void;
  readonly onTakeover: (roleId: RoleId) => void;
  readonly onHostTakeover: (roleId: RoleId) => void;
  readonly onHostRelease: (roleId: RoleId) => void;
  readonly onUpdateBrowser: (roleId: RoleId, patch: { selectedSlot?: string; rehearsalIncluded?: boolean }) => void;
}

export function DepartmentsView({
  isDemo,
  data,
  channels,
  selectedRoleId,
  mobileDetailOpen,
  browserBusyRunId,
  browserReleaseNotice,
  onSelectRole,
  onMobileBack,
  onOpenHire,
  onOpenSwap,
  onPauseMission,
  onTakeover,
  onHostTakeover,
  onHostRelease,
  onUpdateBrowser,
}: DepartmentsViewProps) {
  const allSpecs = data.snapshot.departments.flatMap(d => d.specialists);
  const selectedRole = allSpecs.find(sp => sp.id === selectedRoleId) ?? allSpecs[0] ?? null;
  const selectedScene = selectedRole ? data.scenes[selectedRole.id] ?? null : null;
  const selectedDept = selectedRole
    ? data.snapshot.departments.find(d => d.id === selectedRole.departmentId) ?? null
    : null;
  const activeMissionId = selectedScene?.liveWorker?.missionId
    ?? selectedDept?.missionId
    ?? (selectedRole ? data.snapshot.tasks.find(t => t.ownerRoleId === selectedRole.id)?.missionId ?? null : null);
  const selectedMission = activeMissionId
    ? data.snapshot.missions.find(m => m.id === activeMissionId) ?? null
    : null;

  const gmModel = findCatalogModel(
    channels,
    data.snapshot.executive.profile.modelRoute.provider,
    data.snapshot.executive.profile.modelRoute.model,
  ).model.shortName;

  const isPendingOwnerAction = (roleId: RoleId) => {
    const sc = data.scenes[roleId];
    return Boolean(sc?.awaitingTakeover) && sc?.liveBrowser?.state !== "human_control";
  };
  const awaitingList = allSpecs.filter(sp => isPendingOwnerAction(sp.id));

  return (
    <div className={`split-view${mobileDetailOpen ? " mobile-detail" : ""}`}>
      <div className="split-left scroller">
        <div className="gm-strip-card">
          <div>
            <strong style={{ fontSize: 14 }}>总经理 · {gmModel}</strong>
            <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>负责听你吩咐、建部门和最后把关</div>
          </div>
          <span className="tag">{data.snapshot.departments.length} 个部门</span>
        </div>

        {!isDemo && awaitingList.length > 0 && (
          <div className="notice-box warn" data-dept-takeover-alert="true">
            <strong>有 {awaitingList.length} 位员工在等你接手网页：</strong>
            点击下方标有「待你接手」的员工即可亲手完成登录或验证，再交回继续处理。
          </div>
        )}

        {data.snapshot.departments.length === 0 ? (
          <div className="notice-box" style={{ textAlign: "center", padding: "32px 18px" }}>
            现在还没有建任何部门。<br />回「聊天」给总经理安排一件事，就会自动拉起小组。
          </div>
        ) : (
          data.snapshot.departments.map(dept => {
            const headModel = findCatalogModel(
              channels,
              dept.head.profile.modelRoute.provider,
              dept.head.profile.modelRoute.model,
            ).model.shortName;

            return (
              <section key={dept.id} className="dept-box" data-dept-id={dept.id}>
                <div className="dept-head">
                  <div>
                    <div className="dept-name">{dept.name}</div>
                    <div className="dept-lead">负责人：{dept.head.profile.title}（{headModel}）</div>
                  </div>
                  {isDemo && (
                    <button type="button" className="btn btn-sm btn-soft" onClick={() => onOpenHire(dept.id)}>
                      + 招新员工
                    </button>
                  )}
                </div>

                <div className="emp-list">
                  {dept.specialists.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: "var(--text-tertiary)", padding: "6px 2px" }}>
                      负责人正在安排人手，有员工上岗后会实时列在这里。
                    </div>
                  ) : (
                    dept.specialists.map(sp => {
                      const sc = data.scenes[sp.id];
                      const isSel = selectedRole?.id === sp.id;
                      const isWaitingOwner = isPendingOwnerAction(sp.id);
                      const tagCls = isWaitingOwner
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
                          data-role-id={sp.id}
                          onClick={() => onSelectRole(sp.id)}
                        >
                          <div className="emp-row-left">
                            <span className="emp-role">{sp.profile.title}</span>
                            <span className="emp-model">
                              {reasonText
                                ? `${reasonText} · ${formatFullModelDisplay(sp.profile.modelRoute, channels)}`
                                : formatFullModelDisplay(sp.profile.modelRoute, channels)}
                            </span>
                          </div>
                          <span className={`tag ${tagCls}`}>{sc?.statusLabel ?? "待命中"}</span>
                        </button>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })
        )}
      </div>

      <section className="split-right scroller" aria-label="员工实时现场">
        {!selectedRole || !selectedScene ? (
          <div className="notice-box" style={{ textAlign: "center", marginTop: 40 }}>
            点左边任意一位员工，就能直接看到它现在在干什么。
          </div>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <button type="button" className="btn btn-sm btn-ghost mobile-back-btn" onClick={onMobileBack}>
                    ← 返回
                  </button>
                  <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>{selectedRole.profile.title}</h2>
                  <span
                    className={`tag ${
                      isPendingOwnerAction(selectedRole.id)
                        ? "tag-warn"
                        : selectedScene.status === "done"
                          ? "tag-ok"
                          : (selectedScene.status === "paused" ? "" : "tag-accent")
                    }`}
                  >
                    {selectedScene.statusLabel}
                  </span>
                </div>
                <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 4 }}>
                  {selectedDept ? `${selectedDept.name} · ` : ""}{formatFullModelDisplay(selectedRole.profile.modelRoute, channels)}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                {isDemo && (
                  <button type="button" className="btn btn-sm" onClick={() => onOpenSwap(selectedRole.id)}>换个模型</button>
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
                        ? "正在由你操作 · 员工已停手等你，直接点上面网页即可"
                        : selectedScene.takeover === "returned"
                          ? "已交回 · 员工正按你刚选的结果继续处理"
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
          </>
        )}
      </section>
    </div>
  );
}

import type { DepartmentId, MissionId, RoleId } from "@pios/contracts";
import { findCatalogModel, formatFullModelDisplay, type ChannelOption } from "../api/catalog.ts";
import type { ConsoleProjection } from "../api/types.ts";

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
  readonly onSelectRole: (id: RoleId) => void;
  readonly onMobileBack: () => void;
  readonly onOpenHire: (deptId: DepartmentId) => void;
  readonly onOpenSwap: (roleId: RoleId) => void;
  readonly onPauseMission: (missionId: MissionId) => void;
  readonly onTakeover: (roleId: RoleId) => void;
  readonly onUpdateBrowser: (roleId: RoleId, patch: { selectedSlot?: string; rehearsalIncluded?: boolean }) => void;
}

export function DepartmentsView({
  isDemo,
  data,
  channels,
  selectedRoleId,
  mobileDetailOpen,
  onSelectRole,
  onMobileBack,
  onOpenHire,
  onOpenSwap,
  onPauseMission,
  onTakeover,
  onUpdateBrowser,
}: DepartmentsViewProps) {
  const allSpecs = data.snapshot.departments.flatMap(d => d.specialists);
  const selectedRole = allSpecs.find(sp => sp.id === selectedRoleId) ?? allSpecs[0] ?? null;
  const selectedScene = selectedRole ? data.scenes[selectedRole.id] ?? null : null;
  const selectedDept = selectedRole
    ? data.snapshot.departments.find(d => d.id === selectedRole.departmentId) ?? null
    : null;
  const selectedMission = selectedDept?.missionId
    ? data.snapshot.missions.find(m => m.id === selectedDept.missionId) ?? null
    : null;

  const gmModel = findCatalogModel(
    channels,
    data.snapshot.executive.profile.modelRoute.provider,
    data.snapshot.executive.profile.modelRoute.model,
  ).model.shortName;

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

        {!isDemo && (
          <div className="notice-box">
            部门与员工由总经理和部门负责人按需动态拉起；手动作业接管与网页旁观将在下一阶段执行工具模块接入后启用。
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
                      const tagCls = sc?.status === "done" ? "tag-ok" : (sc?.status === "paused" ? "" : "tag-accent");
                      return (
                        <button
                          key={sp.id}
                          type="button"
                          className={`emp-row${isSel ? " is-selected" : ""}`}
                          onClick={() => onSelectRole(sp.id)}
                        >
                          <div className="emp-row-left">
                            <span className="emp-role">{sp.profile.title}</span>
                            <span className="emp-model">{formatFullModelDisplay(sp.profile.modelRoute, channels)}</span>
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
                  <span className={`tag ${selectedScene.status === "done" ? "tag-ok" : (selectedScene.status === "paused" ? "" : "tag-accent")}`}>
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

            {selectedScene.hasBrowser ? (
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

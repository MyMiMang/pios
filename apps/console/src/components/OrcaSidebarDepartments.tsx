import type { MouseEvent as ReactMouseEvent } from "react";
import type { DepartmentView, RoleId, RoleView } from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import type { ContextMenuPoint } from "../api/context-menu.ts";
import type { AggregatedSupervision } from "../api/supervision-format.ts";
import type { ConsoleProjection } from "../api/types.ts";
import type { WorkbenchTab } from "../api/workbench-tabs.ts";
import { PixelCatAvatar } from "./PixelCatAvatar.tsx";

const IDLE_STATUS_LABELS = new Set(["待命中", "空闲", "已就绪"]);

function activeMemberSubLabel(params: {
  readonly needsTakeover: boolean;
  readonly hasIncidents: boolean;
  readonly isWorking: boolean;
  readonly statusLabel: string | undefined;
}): string | null {
  if (params.needsTakeover) return "等你接手网页";
  const label = params.statusLabel?.trim() ?? "";
  if (params.hasIncidents) return label && !IDLE_STATUS_LABELS.has(label) ? label : "异常待处理";
  if (params.isWorking) return label && !IDLE_STATUS_LABELS.has(label) ? label : "处理中";
  return null;
}

function formatWorkspaceBasename(path: string): string {
  const parts = path.trim().replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path.trim();
}

function moreButtonPos(e: ReactMouseEvent<HTMLButtonElement>): ContextMenuPoint {
  const rect = e.currentTarget.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom + 4 };
}

interface OrcaSidebarDepartmentsProps {
  readonly filteredDepts: readonly DepartmentView[];
  readonly visibleArchivedDepts: readonly DepartmentView[];
  readonly queryText: string;
  readonly collapsedDepts: ReadonlySet<string>;
  readonly departmentWorkspaces: Readonly<Record<string, string>>;
  readonly scenes: ConsoleProjection["scenes"];
  readonly supervision: AggregatedSupervision;
  readonly channels: readonly ChannelOption[];
  readonly activeTabId: WorkbenchTab["id"];
  readonly onToggleDeptCollapsed: (deptId: string) => void;
  readonly onSelectRole: (roleId: RoleId) => void;
  readonly onContextMenuDept?: ((pos: ContextMenuPoint, dept: DepartmentView, collapsed: boolean, toggle: () => void) => void) | undefined;
  readonly onContextMenuArchivedDept?: ((pos: ContextMenuPoint, dept: DepartmentView) => void) | undefined;
  readonly onContextMenuRole?: ((pos: ContextMenuPoint, dept: DepartmentView, role: RoleView) => void) | undefined;
}

export function OrcaSidebarDepartments({
  filteredDepts,
  visibleArchivedDepts,
  queryText,
  collapsedDepts,
  departmentWorkspaces,
  scenes,
  supervision,
  activeTabId,
  onToggleDeptCollapsed,
  onSelectRole,
  onContextMenuDept,
  onContextMenuArchivedDept,
  onContextMenuRole,
}: OrcaSidebarDepartmentsProps) {
  return (
    <>
      {filteredDepts.map(dept => {
        const members = [dept.head, ...dept.specialists.filter(s => s.status === "active")];
        const collapsed = !queryText && collapsedDepts.has(dept.id);
        const deptWs = departmentWorkspaces[dept.id];
        const deptHasWarn = members.some(r => {
          const sc = scenes[r.id];
          const sup = supervision.byRole[r.id];
          const needsTakeover = Boolean(sc?.awaitingTakeover && sc.liveBrowser?.state !== "human_control");
          return needsTakeover || Boolean(sup && sup.activeIncidents.length > 0);
        });
        const deptWorking = members.some(r => scenes[r.id]?.status === "working");
        const toggleThisDept = () => onToggleDeptCollapsed(dept.id);
        return (
          <div key={dept.id} data-side-dept={dept.id}>
            <div
              className="orca-dept-header-row"
              onContextMenu={e => {
                if (!onContextMenuDept) return;
                e.preventDefault();
                e.stopPropagation();
                onContextMenuDept({ x: e.clientX, y: e.clientY }, dept, collapsed, toggleThisDept);
              }}
            >
              <button
                type="button"
                className="orca-dept-group-toggle"
                aria-expanded={!collapsed}
                data-dept-toggle={dept.id}
                onClick={toggleThisDept}
              >
                <span className="orca-dept-toggle-left">
                  <span className="orca-dept-chevron" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
                  <span className="orca-dept-name">{dept.name}</span>
                  {deptWs && (
                    <span className="orca-dept-ws-tag" title={deptWs} data-dept-workspace={dept.id}>
                      📁 {formatWorkspaceBasename(deptWs)}
                    </span>
                  )}
                </span>
                <span className="orca-dept-toggle-right">
                  {collapsed && (
                    deptHasWarn ? (
                      <span className="dot warn" aria-label="组内有待处理异常" />
                    ) : deptWorking ? (
                      <span className="orca-ring-spin" aria-hidden="true" />
                    ) : null
                  )}
                  <span className="tabular">{members.length} 位</span>
                </span>
              </button>
              {onContextMenuDept && (
                <button
                  type="button"
                  className="orca-side-more-btn"
                  data-dept-more={dept.id}
                  aria-label={`小组「${dept.name}」更多操作`}
                  title="小组操作"
                  onClick={e => {
                    e.stopPropagation();
                    onContextMenuDept(moreButtonPos(e), dept, collapsed, toggleThisDept);
                  }}
                >
                  ⋯
                </button>
              )}
            </div>
            {!collapsed && members.map(role => {
              const tabId = `role:${role.id}` as const;
              const sc = scenes[role.id];
              const sup = supervision.byRole[role.id];
              const needsTakeover = Boolean(sc?.awaitingTakeover && sc.liveBrowser?.state !== "human_control");
              const hasIncidents = Boolean(sup && sup.activeIncidents.length > 0);
              const isWorking = sc?.status === "working";
              const subLabel = activeMemberSubLabel({
                needsTakeover,
                hasIncidents,
                isWorking,
                statusLabel: sc?.statusLabel,
              });
              return (
                <div
                  key={role.id}
                  className="orca-side-item-wrap"
                  onContextMenu={e => {
                    if (!onContextMenuRole) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onContextMenuRole({ x: e.clientX, y: e.clientY }, dept, role);
                  }}
                >
                  <button
                    type="button"
                    className={`orca-side-row${activeTabId === tabId ? " is-active" : ""}`}
                    data-side-role={role.id}
                    onClick={() => onSelectRole(role.id)}
                  >
                    <span className="orca-side-row-left">
                      <PixelCatAvatar variant={role.kind === "head" ? "lead" : "member"} size="sm" />
                      <span className="orca-side-row-text">
                        <span className="orca-side-row-title">
                          {role.profile.title}{role.kind === "head" ? " · 组长" : ""}
                        </span>
                        {subLabel && (
                          <span className="orca-side-row-sub">{subLabel}</span>
                        )}
                      </span>
                    </span>
                    {(needsTakeover || hasIncidents) ? (
                      <span className="dot warn orca-dot-pulse" aria-label="需要关注" />
                    ) : isWorking ? (
                      <span className="orca-ring-spin" aria-hidden="true" />
                    ) : null}
                  </button>
                  {onContextMenuRole && (
                    <button
                      type="button"
                      className="orca-side-more-btn"
                      data-role-more={role.id}
                      aria-label={`成员「${role.profile.title}」更多操作`}
                      title="成员操作"
                      onClick={e => {
                        e.stopPropagation();
                        onContextMenuRole(moreButtonPos(e), dept, role);
                      }}
                    >
                      ⋯
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}

      {visibleArchivedDepts.length > 0 && !queryText && (
        <details style={{ padding: "4px 6px", fontSize: 11.5, color: "var(--text-tertiary)" }} data-archived-depts-section="true">
          <summary style={{ cursor: "pointer" }}>已归档小组（{visibleArchivedDepts.length}）</summary>
          <div style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 4 }}>
            {visibleArchivedDepts.map(d => (
              <div
                key={d.id}
                className="orca-side-item-wrap"
                onContextMenu={e => {
                  if (!onContextMenuArchivedDept) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onContextMenuArchivedDept({ x: e.clientX, y: e.clientY }, d);
                }}
              >
                <button
                  type="button"
                  className="orca-side-row"
                  data-archived-dept={d.id}
                  onClick={() => onSelectRole(d.head.id)}
                >
                  <span className="orca-side-row-title">{d.name}</span>
                </button>
                {onContextMenuArchivedDept && (
                  <button
                    type="button"
                    className="orca-side-more-btn"
                    data-archived-dept-more={d.id}
                    aria-label={`已归档小组「${d.name}」更多操作`}
                    title="更多操作"
                    onClick={e => {
                      e.stopPropagation();
                      onContextMenuArchivedDept(moreButtonPos(e), d);
                    }}
                  >
                    ⋯
                  </button>
                )}
              </div>
            ))}
          </div>
        </details>
      )}
    </>
  );
}

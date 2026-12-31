import type { DepartmentId, DepartmentView, RoleId } from "@pios/contracts";
import { formatFullModelDisplay, type ChannelOption } from "../api/catalog.ts";
import type { AggregatedSupervision } from "../api/supervision-format.ts";
import { formatTakeoverReason } from "../api/tools-format.ts";
import type { SpecialistScene } from "../api/types.ts";
import { RoleAvatar } from "./RoleAvatar.tsx";
import { HeartbeatPill, ReassignedBadge } from "./SupervisionStrip.tsx";

interface DepartmentOrgCardProps {
  readonly dept: DepartmentView;
  readonly archived: boolean;
  readonly isBrainMode: boolean;
  readonly selectedRoleId: RoleId | null;
  readonly scenes: Readonly<Record<string, SpecialistScene>>;
  readonly supervision: AggregatedSupervision;
  readonly channels: readonly ChannelOption[];
  readonly isPendingOwnerAction: (roleId: RoleId) => boolean;
  readonly onPickRole: (id: RoleId) => void;
  readonly onOpenHire: (deptId: DepartmentId) => void;
  readonly onOpenArchiveDept: (deptId: DepartmentId) => void;
}

export function DepartmentOrgCard({
  dept,
  archived,
  isBrainMode,
  selectedRoleId,
  scenes,
  supervision,
  channels,
  isPendingOwnerAction,
  onPickRole,
  onOpenHire,
  onOpenArchiveDept,
}: DepartmentOrgCardProps) {
  const headModel = formatFullModelDisplay(dept.head.profile.modelRoute, channels);
  const headSelected = !isBrainMode && selectedRoleId === dept.head.id;
  const headSup = supervision.byRole[dept.head.id] ?? null;

  return (
    <section className="dept-box" data-dept-id={dept.id}>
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
            <button type="button" className="btn btn-sm btn-soft" data-dept-hire={dept.id} onClick={() => onOpenHire(dept.id)}>
              + 添加成员
            </button>
            <button type="button" className="btn btn-sm btn-danger-ghost" data-dept-archive={dept.id} onClick={() => onOpenArchiveDept(dept.id)}>
              归档小组
            </button>
          </div>
        )}
      </div>

      <button
        type="button"
        className={`dept-head-row${headSelected ? " is-selected" : ""}`}
        data-role-id={dept.head.id}
        onClick={() => onPickRole(dept.head.id)}
      >
        <div className="emp-row-identity">
          <RoleAvatar roleId={dept.head.id} roleKind="head" departmentId={dept.id} indexInDept={0} size="sm" />
          <div className="emp-row-left">
            <span className="emp-role">组长：{dept.head.profile.title}</span>
            <span className="emp-model">{headModel}</span>
          </div>
        </div>
        <div className="sup-emp-badges">
          {!archived && headSup?.latestHeartbeat && <HeartbeatPill heartbeat={headSup.latestHeartbeat} compact />}
          <span className={`tag${archived ? "" : " tag-ok"}`}>{archived ? "已归档" : "组长"}</span>
        </div>
      </button>

      <div className="emp-list">
        {dept.specialists.length === 0 ? (
          <div style={{ fontSize: 12.5, color: "var(--text-tertiary)", padding: "4px 2px" }}>
            {archived ? "该小组归档时无在岗成员。" : "还没有小组成员，点上方「+ 添加成员」可以直接安排人手加入。"}
          </div>
        ) : (
          dept.specialists.map((sp, spIdx) => {
            const sc = scenes[sp.id];
            const spSup = supervision.byRole[sp.id] ?? null;
            const spHasOwnerInc = Boolean(spSup?.activeIncidents.some(i => i.level === "owner"));
            const spHasActiveInc = Boolean(spSup && spSup.activeIncidents.length > 0);
            const spReassignedTask = spSup?.tasks.find(t => t.owner.reassigned) ?? null;
            const isSel = !isBrainMode && selectedRoleId === sp.id;
            const isRetired = sp.status === "retired" || archived;
            const isWaitingOwner = !isRetired && isPendingOwnerAction(sp.id);
            const tagCls = isRetired ? "" : isWaitingOwner ? "tag-warn" : sc?.status === "done" ? "tag-ok" : (sc?.status === "paused" ? "" : "tag-accent");
            const reasonText = isWaitingOwner ? formatTakeoverReason(sc?.liveBrowser?.takeoverReason ?? null) : null;
            return (
              <button
                key={sp.id}
                type="button"
                className={`emp-row${isSel ? " is-selected" : ""}${isWaitingOwner ? " is-awaiting" : ""}`}
                style={isRetired ? { opacity: 0.68 } : undefined}
                data-role-id={sp.id}
                onClick={() => onPickRole(sp.id)}
              >
                <div className="emp-row-identity">
                  <RoleAvatar roleId={sp.id} roleKind="specialist" departmentId={dept.id} indexInDept={spIdx + 1} size="sm" />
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
                  {!isRetired && spSup?.latestHeartbeat && <HeartbeatPill heartbeat={spSup.latestHeartbeat} compact />}
                  {!isRetired && spHasActiveInc && (
                    <span className={`tag ${spHasOwnerInc ? "tag-danger" : "tag-warn"}`}>
                      {spHasOwnerInc ? "需老板关注" : "异常"}
                    </span>
                  )}
                  <span className={`tag ${tagCls}`}>{isRetired ? "已停用" : (sc?.statusLabel ?? "待命中")}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}

import { useEffect, useRef, useState } from "react";
import type {
  DepartmentId, DepartmentView, DepartmentWorkspaceEntry, ModelPick, RoleId, RoleView,
} from "@pios/contracts";
import {
  findCatalogModel, formatChannelShortBadge, formatThinkingLabel, type ChannelOption,
} from "../api/catalog.ts";
import { hasNativeShell, pickNativeDirectory } from "../api/native-bridge.ts";
import { formatRoleToolCapLabel, formatSkillRefLabel } from "../api/tools-admin-format.ts";
import type { WorkbenchTab } from "../api/workbench-tabs.ts";
import type { ActionResult } from "../state/usePiSettingsActions.ts";
import { ChevronDownIcon } from "./Icons.tsx";
import { ModelPickerPopover } from "./ModelPickerPopover.tsx";
import { RoleAvatarInlineField } from "./RoleAvatar.tsx";
import { StagePanel } from "./StagePanel.tsx";

interface OrcaInspectorConfigTabProps {
  readonly workbenchTab: WorkbenchTab;
  readonly executiveId?: RoleId | undefined;
  readonly activeRoleEntry: { readonly dept: DepartmentView; readonly role: RoleView } | null;
  readonly activeDeptCount: number;
  readonly channels: readonly ChannelOption[];
  readonly frontModel: ModelPick;
  readonly brainModel: ModelPick;
  readonly chatRoutesReady: boolean;
  readonly chatRoutesBusy: boolean;
  readonly workspaceDir: string | null;
  readonly departmentWorkspaces: Readonly<Record<string, string>>;
  readonly deptWorkspaceBusyId: DepartmentId | null;
  readonly onSelectExecutiveModel: (pick: ModelPick) => void;
  readonly onSelectBrainModel: (pick: ModelPick) => void;
  readonly onSelectRoleModel: (roleId: RoleId, pick: ModelPick) => void;
  readonly onSetDepartmentWorkspace?: ((deptId: DepartmentId, path?: string | null) => Promise<ActionResult<DepartmentWorkspaceEntry>>) | undefined;
  readonly onOpenCreateDept: () => void;
  readonly onOpenEditDept?: ((deptId: DepartmentId) => void) | undefined;
  readonly onOpenHire: (deptId: DepartmentId) => void;
  readonly onOpenEditRole: (roleId: RoleId) => void;
  readonly onOpenRetireRole: (roleId: RoleId) => void;
  readonly onOpenArchiveDept: (deptId: DepartmentId) => void;
}

export function OrcaInspectorConfigTab({
  workbenchTab,
  executiveId,
  activeRoleEntry,
  activeDeptCount,
  channels,
  frontModel,
  brainModel,
  chatRoutesReady,
  chatRoutesBusy,
  workspaceDir,
  departmentWorkspaces,
  deptWorkspaceBusyId,
  onSelectExecutiveModel,
  onSelectBrainModel,
  onSelectRoleModel,
  onSetDepartmentWorkspace,
  onOpenCreateDept,
  onOpenEditDept,
  onOpenHire,
  onOpenEditRole,
  onOpenRetireRole,
  onOpenArchiveDept,
}: OrcaInspectorConfigTabProps) {
  const [modelPopOpen, setModelPopOpen] = useState(false);
  const [manualWsOpen, setManualWsOpen] = useState(false);
  const [manualWsDraft, setManualWsDraft] = useState("");
  const pickerRef = useRef<HTMLDivElement | null>(null);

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
      : { kind: "exec", title: "派司（主助理）", subtitle: "主对话与总协调入口", model: frontModel };

  const roleReadOnly = configTarget.kind === "role"
    && (!activeRoleEntry || activeRoleEntry.role.status !== "active" || activeRoleEntry.dept.lifecycle === "archived");
  const brainRouteUnavailable = configTarget.kind === "brain" && (!chatRoutesReady || chatRoutesBusy);
  const configPickerDisabled = channels.length === 0 || roleReadOnly || brainRouteUnavailable;

  useEffect(() => {
    if (configPickerDisabled && modelPopOpen) setModelPopOpen(false);
  }, [configPickerDisabled, modelPopOpen]);

  useEffect(() => {
    setManualWsOpen(false);
    setManualWsDraft("");
  }, [activeRoleEntry?.dept.id]);

  const cfgModelInfo = findCatalogModel(channels, configTarget.model.provider, configTarget.model.model);
  const handleConfigModelSelect = (pick: ModelPick) => {
    if (configPickerDisabled) return;
    if (configTarget.kind === "brain") onSelectBrainModel(pick);
    else if (configTarget.kind === "role" && activeRoleEntry) onSelectRoleModel(activeRoleEntry.role.id, pick);
    else onSelectExecutiveModel(pick);
  };

  const deptId = workbenchTab.kind === "role" && activeRoleEntry ? activeRoleEntry.dept.id : null;
  const deptWorkspace = deptId ? (departmentWorkspaces[deptId] ?? null) : null;
  const deptWsBusy = Boolean(deptId && deptWorkspaceBusyId === deptId);
  const canEditDeptWs = Boolean(
    deptId && activeRoleEntry && activeRoleEntry.dept.lifecycle !== "archived" && onSetDepartmentWorkspace,
  );

  const handlePickDeptDir = async () => {
    if (!deptId || !onSetDepartmentWorkspace) return;
    if (hasNativeShell()) {
      const picked = await pickNativeDirectory();
      if (picked) await onSetDepartmentWorkspace(deptId, picked);
      return;
    }
    setManualWsDraft(deptWorkspace ?? "");
    setManualWsOpen(v => !v);
  };

  const handleSaveManualWs = async () => {
    if (!deptId || !onSetDepartmentWorkspace) return;
    const clean = manualWsDraft.trim();
    if (!clean) return;
    const res = await onSetDepartmentWorkspace(deptId, clean);
    if (res.ok) setManualWsOpen(false);
  };

  return (
    <StagePanel
      panelId="config"
      title="配置"
      meta={`${configTarget.title} · ${configTarget.subtitle}`}
      dataAttrs={{ "data-stage-config-tab": "true" }}
    >
      {((configTarget.kind === "role" && activeRoleEntry) || executiveId) && (
        <div className="stage-section-block" data-inspector-role-avatar="true">
          <span className="stage-section-label">角色头像</span>
          {configTarget.kind === "role" && activeRoleEntry ? (
            <RoleAvatarInlineField
              roleId={activeRoleEntry.role.id}
              roleKind={activeRoleEntry.role.kind}
              departmentId={activeRoleEntry.dept.id}
              disabled={roleReadOnly}
            />
          ) : executiveId ? (
            <RoleAvatarInlineField roleId={executiveId} roleKind="executive" />
          ) : null}
        </div>
      )}

      <div className="stage-section-block" ref={pickerRef}>
        <span className="stage-section-label">模型通道</span>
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
          <div className="stage-section-note">
            该成员已停用或所属小组已归档，当前配置为只读。
          </div>
        )}
        {brainRouteUnavailable && (
          <div className="stage-section-note">
            {chatRoutesBusy ? "正在保存大脑分流配置…" : "正在读取大脑分流配置，请稍候…"}
          </div>
        )}
      </div>

      <div className="stage-section-block" data-inspector-dept-workspace={deptId ?? undefined}>
        <span className="stage-section-label">{deptId && activeRoleEntry ? "小组专属目录" : "工作目录"}</span>
        {deptId && activeRoleEntry ? (
          <>
            <div className="orca-insp-ws-path" title={deptWorkspace ?? workspaceDir ?? undefined}>
              {deptWorkspace || "沿用全局默认目录"}
            </div>
            {canEditDeptWs && (
              <div className="orca-insp-ws-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  data-inspector-pick-dir="true"
                  disabled={deptWsBusy}
                  onClick={() => void handlePickDeptDir()}
                >
                  {deptWsBusy ? "保存中…" : "选择目录"}
                </button>
                {!deptWorkspace && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-inspector-auto-dir="true"
                    disabled={deptWsBusy}
                    onClick={() => void onSetDepartmentWorkspace?.(deptId, null)}
                  >
                    自动建独立目录
                  </button>
                )}
              </div>
            )}
            {manualWsOpen && (
              <div className="stage-manual-ws-row">
                <input
                  type="text"
                  className="text-input stage-manual-ws-input"
                  value={manualWsDraft}
                  placeholder="/Users/…/my-project"
                  disabled={deptWsBusy}
                  onChange={e => setManualWsDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={deptWsBusy || !manualWsDraft.trim()}
                  onClick={() => void handleSaveManualWs()}
                >
                  保存
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="stage-section-note">
            默认工作目录：{workspaceDir || "派司独立工作区"}
          </div>
        )}
      </div>

      {workbenchTab.kind === "role" && activeRoleEntry ? (
        <div className="stage-section-block" data-inspector-role-actions="true">
          <span className="stage-section-label">成员职责与授权</span>
          <p className="stage-section-desc">
            {activeRoleEntry.role.profile.responsibilities.join("；") || activeRoleEntry.dept.charter}
          </p>
          {activeRoleEntry.role.profile.skillRefs.length > 0 && (
            <div className="stage-section-tags">
              {activeRoleEntry.role.profile.skillRefs.map(ref => (
                <span key={ref} className="tag tag-ok">{formatSkillRefLabel(ref)}</span>
              ))}
            </div>
          )}
          {activeRoleEntry.role.profile.toolCaps.length > 0 && (
            <div className="stage-section-tags">
              {activeRoleEntry.role.profile.toolCaps.slice(0, 6).map(cap => (
                <span key={cap} className="tag">{formatRoleToolCapLabel(cap)}</span>
              ))}
            </div>
          )}
          {activeRoleEntry.dept.lifecycle !== "archived" && activeRoleEntry.role.status === "active" && (
            <div className="stage-section-actions">
              <button type="button" className="btn btn-sm btn-soft" onClick={() => onOpenEditRole(activeRoleEntry.role.id)}>
                编辑成员
              </button>
              {onOpenEditDept && (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-inspector-edit-dept={activeRoleEntry.dept.id}
                  onClick={() => onOpenEditDept(activeRoleEntry.dept.id)}
                >
                  编辑小组
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={() => onOpenHire(activeRoleEntry.dept.id)}>
                + 添成员
              </button>
              {activeRoleEntry.role.kind === "specialist" && (
                <button
                  type="button"
                  className="btn btn-sm btn-danger-ghost"
                  data-inspector-delete-role={activeRoleEntry.role.id}
                  onClick={() => onOpenRetireRole(activeRoleEntry.role.id)}
                >
                  删除成员
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-danger-ghost"
                data-inspector-delete-dept={activeRoleEntry.dept.id}
                onClick={() => onOpenArchiveDept(activeRoleEntry.dept.id)}
              >
                删除小组
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="stage-section-block">
          <span className="stage-section-label">团队管理</span>
          <p className="stage-section-desc">
            当前共有 {activeDeptCount} 个活跃专长小组。
          </p>
          <div>
            <button type="button" className="btn btn-sm btn-primary" onClick={onOpenCreateDept}>
              + 新建专长小组
            </button>
          </div>
        </div>
      )}
    </StagePanel>
  );
}

import { useEffect, useRef, useState } from "react";
import type { DepartmentId, DepartmentView, DepartmentWorkspaceEntry, ModelPick, RoleId, RoleProfile, RoleView } from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import {
  addMemberDraft, buildHeadProfileFromDraft, buildMemberProfilesFromDraft, createDraftFromTemplate,
  parseResponsibilityLines, removeMemberDraft, toggleMemberToolCap, updateMemberDraft,
  validateTeamProvisionDraft, type TeamProvisionDraft, type TeamTemplateId,
} from "../api/team-templates.ts";
import type { ConsoleProjection } from "../api/types.ts";
import { DEFAULT_FULL_ROLE_TOOL_CAPS } from "../api/tools-admin-format.ts";
import type { ActiveModal } from "../state/useConsoleApp.ts";
import type { ActionResult } from "../state/usePiSettingsActions.ts";
import type { ToolsAdminActions } from "../state/useToolsAdminActions.ts";
import { closeDialogSmoothly, isDialogClosing, openDialogSmoothly } from "../utils/motion-exit.ts";
import { CloseIcon } from "./Icons.tsx";
import { RoleAvatarInlineField } from "./RoleAvatar.tsx";
import { pickDefaultModelRoute, RoleProfileFormFields } from "./RoleProfileFormFields.tsx";
import { TeamProvisioningForm } from "./TeamProvisioningForm.tsx";

interface DepartmentManageDialogsProps {
  readonly data: ConsoleProjection;
  readonly channels: readonly ChannelOption[];
  readonly modal: ActiveModal;
  readonly toolsAdmin: ToolsAdminActions;
  readonly fullAccessEnabled: boolean;
  readonly onSetDepartmentWorkspace?: ((departmentId: DepartmentId, path?: string | null) => Promise<ActionResult<DepartmentWorkspaceEntry>>) | undefined;
  readonly onAfterArchiveDept?: ((dept: DepartmentView) => void) | undefined;
  readonly onAfterRetireRole?: ((roleId: RoleId) => void) | undefined;
  readonly onCloseModal: () => void;
}

const ORG_MODAL_KINDS = new Set(["createDept", "editDept", "hire", "editRole", "retireRole", "archiveDept"]);

export function DepartmentManageDialogs({
  data,
  channels,
  modal,
  toolsAdmin,
  fullAccessEnabled,
  onSetDepartmentWorkspace,
  onAfterArchiveDept,
  onAfterRetireRole,
  onCloseModal,
}: DepartmentManageDialogsProps) {
  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const isOrgModal = Boolean(modal && ORG_MODAL_KINDS.has(modal.kind));
  const [snapshotModal, setSnapshotModal] = useState<ActiveModal>(isOrgModal ? modal : null);
  const viewModal = isOrgModal && modal ? modal : snapshotModal;

  const fallbackModel = pickDefaultModelRoute(channels) ?? data.snapshot.executive.profile.modelRoute;
  const [provisionDraft, setProvisionDraft] = useState<TeamProvisionDraft>(() =>
    modal?.kind === "createDept" && modal.initialDraft
      ? modal.initialDraft
      : createDraftFromTemplate("engineering", channels, fallbackModel),
  );
  const initEditDept = modal?.kind === "editDept"
    ? data.snapshot.departments.find(d => d.id === modal.departmentId) ?? null
    : null;
  const [partialDept, setPartialDept] = useState<DepartmentView | null>(null);
  const [createdMemberCount, setCreatedMemberCount] = useState(0);
  const [editDeptName, setEditDeptName] = useState(initEditDept?.name ?? "");
  const [editDeptCharter, setEditDeptCharter] = useState(initEditDept?.charter ?? "");

  const [title, setTitle] = useState("");
  const [responsibilities, setResponsibilities] = useState("");
  const [persona, setPersona] = useState("");
  const [modelRoute, setModelRoute] = useState<ModelPick>(() => fallbackModel);
  const [skillRefs, setSkillRefs] = useState<readonly string[]>([]);
  const [toolCaps, setToolCaps] = useState<readonly string[]>(() =>
    modal?.kind === "hire" ? [...DEFAULT_FULL_ROLE_TOOL_CAPS] : [],
  );
  const [formErr, setFormErr] = useState<string | null>(null);

  const findRole = (roleId: string): { readonly dept: DepartmentView; readonly role: RoleView } | null => {
    for (const d of data.snapshot.departments) {
      if (d.head.id === roleId) return { dept: d, role: d.head };
      const sp = d.specialists.find(s => s.id === roleId);
      if (sp) return { dept: d, role: sp };
    }
    return null;
  };

  const targetDept = viewModal?.kind === "editDept" || viewModal?.kind === "hire" || viewModal?.kind === "archiveDept"
    ? data.snapshot.departments.find(d => d.id === viewModal.departmentId) ?? null
    : null;
  const targetRoleEntry = viewModal?.kind === "editRole" || viewModal?.kind === "retireRole"
    ? findRole(viewModal.roleId)
    : null;

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (isOrgModal && modal) {
      setSnapshotModal(modal);
      setFormErr(null);
      const fallbackModel = pickDefaultModelRoute(channels) ?? data.snapshot.executive.profile.modelRoute;
      if (modal.kind === "createDept") {
        setProvisionDraft(
          modal.initialDraft ?? createDraftFromTemplate("engineering", channels, fallbackModel),
        );
        setPartialDept(null);
        setCreatedMemberCount(0);
      } else if (modal.kind === "editDept") {
        const dept = data.snapshot.departments.find(d => d.id === modal.departmentId);
        if (dept) {
          setEditDeptName(dept.name);
          setEditDeptCharter(dept.charter);
        }
      } else if (modal.kind === "hire") {
        setTitle("内容校对员");
        setResponsibilities("逐段通读交付草稿，核对核心事实并改成自然顺口的中文大白话");
        setPersona("细心严谨、直奔重点，拿不准的数字绝不瞎猜");
        setModelRoute(fallbackModel);
        setSkillRefs(data.skills[0] ? [data.skills[0].ref] : []);
        setToolCaps([...DEFAULT_FULL_ROLE_TOOL_CAPS]);
      } else if (modal.kind === "editRole") {
        const entry = findRole(modal.roleId);
        if (entry) {
          setTitle(entry.role.profile.title);
          setResponsibilities(entry.role.profile.responsibilities.join("\n"));
          setPersona(entry.role.profile.persona);
          setModelRoute(entry.role.profile.modelRoute);
          setSkillRefs([...entry.role.profile.skillRefs]);
          setToolCaps([...entry.role.profile.toolCaps]);
        }
      }
      openDialogSmoothly(dlg);
    } else if (dlg.open) {
      void closeDialogSmoothly(dlg);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    modal?.kind,
    modal && "departmentId" in modal ? modal.departmentId : "",
    modal && "roleId" in modal ? modal.roleId : "",
    modal?.kind === "createDept" ? modal.initialDraft : null,
  ]);

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    const onClose = () => {
      dlg.removeAttribute("data-closing");
      dlg.inert = false;
      dlg.returnValue = "";
      setSnapshotModal(null);
      onCloseModal();
    };
    const onCancel = (e: Event) => {
      e.preventDefault();
      void closeDialogSmoothly(dlg);
    };
    let downOut = false;
    const isOutside = (e: PointerEvent) => {
      if (e.target !== dlg) return false;
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => { downOut = isOutside(e); };
    const onUp = (e: PointerEvent) => { if (downOut && isOutside(e)) void closeDialogSmoothly(dlg); };
    dlg.addEventListener("close", onClose);
    dlg.addEventListener("cancel", onCancel);
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("close", onClose);
      dlg.removeEventListener("cancel", onCancel);
      dlg.removeEventListener("pointerdown", onDown);
      dlg.removeEventListener("pointerup", onUp);
    };
  }, [onCloseModal]);

  const submitting = Boolean(
    toolsAdmin.busyKey && (toolsAdmin.busyKey.startsWith("dept-") || toolsAdmin.busyKey.startsWith("role-")),
  );
  const noAllowedModels = channels.every(c => c.models.length === 0);

  const buildExactProfile = (workspaceTemplate: string, hireReason: string, fallbackResp: string): RoleProfile => ({
    title: title.trim(),
    responsibilities: parseResponsibilityLines(responsibilities, fallbackResp),
    persona: persona.trim(),
    modelRoute: {
      provider: modelRoute.provider,
      model: modelRoute.model,
      thinking: modelRoute.thinking,
      fast: Boolean(modelRoute.fast),
    },
    skillRefs: [...skillRefs],
    toolCaps: [...toolCaps],
    workspaceTemplate,
    hireReason,
  });

  const handleSelectTemplate = (templateId: TeamTemplateId) => {
    setFormErr(null);
    setProvisionDraft(prev => ({
      ...createDraftFromTemplate(templateId, channels, fallbackModel),
      workspaceDir: prev.workspaceDir ?? null,
      fromPlan: false,
    }));
  };

  const handleSubmitCreateDept = async () => {
    if (isDialogClosing(dlgRef.current)) return;
    const err = validateTeamProvisionDraft(provisionDraft, !noAllowedModels);
    if (err) {
      setFormErr(err);
      return;
    }
    setFormErr(null);
    const result = await toolsAdmin.provisionDepartment({
      name: provisionDraft.deptName.trim(),
      charter: provisionDraft.deptCharter.trim(),
      head: buildHeadProfileFromDraft(provisionDraft),
      members: buildMemberProfilesFromDraft(provisionDraft),
      existingDepartment: partialDept,
      startMemberIndex: createdMemberCount,
    });
    let wsFailMsg: string | null = null;
    if (result.department && !partialDept && onSetDepartmentWorkspace) {
      const wsPath = provisionDraft.workspaceDir?.trim() || null;
      try {
        const wsRes = await onSetDepartmentWorkspace(result.department.id, wsPath);
        if (!wsRes.ok) {
          wsFailMsg = `小组已建好，但绑定专属目录未成功（${wsRes.message}），可去右侧配置栏重新绑定后关闭`;
        }
      } catch {
        wsFailMsg = "小组已建好，但绑定专属目录未成功，可去右侧配置栏重新绑定后关闭";
      }
    }
    if (wsFailMsg) {
      if (result.department) {
        if (!partialDept) setPartialDept(result.department);
        setCreatedMemberCount(result.createdMemberCount);
      }
      setFormErr(
        result.ok
          ? wsFailMsg
          : `${result.errorMessage ?? "部分成员创建未能完成"}；${wsFailMsg}`,
      );
      return;
    }
    if (result.ok) {
      setPartialDept(null);
      setCreatedMemberCount(0);
      onCloseModal();
      return;
    }
    if (result.department) {
      setPartialDept(result.department);
      setCreatedMemberCount(result.createdMemberCount);
    }
    setFormErr(result.errorMessage ?? "创建未能完成，请检查配置后重试。");
  };

  const handleSubmitHire = async () => {
    if (isDialogClosing(dlgRef.current) || !targetDept) return;
    if (!title.trim() || !responsibilities.trim() || !persona.trim()) {
      setFormErr("请把成员名称、职责和风格人设填写完整。");
      return;
    }
    if (noAllowedModels) {
      setFormErr("请先在「设置 › 模型与连接」勾选启用至少一个模型。");
      return;
    }
    setFormErr(null);
    const profile = buildExactProfile("specialist", `手动添加到「${targetDept.name}」`, responsibilities.trim());
    const ok = await toolsAdmin.hireRole(targetDept.id, targetDept.rev, profile);
    if (ok) onCloseModal();
  };

  const handleSubmitEditRole = async () => {
    if (isDialogClosing(dlgRef.current) || !targetRoleEntry) return;
    if (!title.trim() || !responsibilities.trim() || !persona.trim()) {
      setFormErr("请把成员名称、职责和风格人设填写完整。");
      return;
    }
    if (noAllowedModels) {
      setFormErr("请先在「设置 › 模型与连接」勾选启用至少一个模型。");
      return;
    }
    setFormErr(null);
    const { role } = targetRoleEntry;
    const profile = buildExactProfile(
      role.profile.workspaceTemplate || (role.kind === "head" ? "head" : "specialist"),
      role.profile.hireReason || "调整成员与模型配置",
      responsibilities.trim(),
    );
    const ok = await toolsAdmin.updateRole(role.id, role.rev, profile);
    if (ok) onCloseModal();
  };

  const handleSubmitEditDept = async () => {
    if (isDialogClosing(dlgRef.current) || !targetDept) return;
    if (!editDeptName.trim() || !editDeptCharter.trim()) {
      setFormErr("请把小组名称和核心职责填写完整。");
      return;
    }
    setFormErr(null);
    const ok = await toolsAdmin.updateDepartment(
      targetDept.id, targetDept.rev, editDeptName.trim(), editDeptCharter.trim(),
    );
    if (ok) onCloseModal();
  };

  const handleConfirmRetire = async () => {
    if (isDialogClosing(dlgRef.current) || !targetRoleEntry) return;
    const ok = await toolsAdmin.retireRole(targetRoleEntry.role.id, targetRoleEntry.role.rev);
    if (ok) {
      onAfterRetireRole?.(targetRoleEntry.role.id);
      onCloseModal();
    }
  };

  const handleConfirmArchive = async () => {
    if (isDialogClosing(dlgRef.current) || !targetDept) return;
    const ok = await toolsAdmin.archiveDepartment(targetDept.id, targetDept.rev);
    if (ok) {
      onAfterArchiveDept?.(targetDept);
      onCloseModal();
    }
  };

  const dialogTitle = viewModal?.kind === "createDept"
    ? "新建专长小组"
    : viewModal?.kind === "editDept"
      ? `编辑小组「${targetDept?.name ?? ""}」`
      : viewModal?.kind === "hire"
        ? `给「${targetDept?.name ?? "小组"}」添加一位成员`
        : viewModal?.kind === "editRole"
          ? `调整「${targetRoleEntry?.role.profile.title ?? "成员"}」配置与模型`
          : viewModal?.kind === "retireRole"
            ? `删除成员「${targetRoleEntry?.role.profile.title ?? ""}」？`
            : viewModal?.kind === "archiveDept"
              ? `删除小组「${targetDept?.name ?? ""}」？`
              : "";

  return (
    <dialog
      ref={dlgRef}
      id="dlg-org-manage"
      className={
        viewModal?.kind === "createDept"
          ? "dlg-wide dlg-provision"
          : (viewModal?.kind === "retireRole" || viewModal?.kind === "archiveDept" || viewModal?.kind === "editDept" ? "" : "dlg-wide")
      }
      aria-labelledby="dlg-org-title"
    >
      {viewModal && (
        <>
          <div className="dlg-head">
            <h1 id="dlg-org-title">{dialogTitle}</h1>
            <button type="button" className="pios-icon-close" aria-label="关闭" title="关闭" disabled={submitting} onClick={onCloseModal}>
              <CloseIcon />
            </button>
          </div>

          {viewModal.kind === "createDept" && (
            <>
              <div className="dlg-body scroller">
                <TeamProvisioningForm
                  draft={provisionDraft}
                  channels={channels}
                  skills={data.skills}
                  mcpExtensions={data.mcpExtensions}
                  fullAccessEnabled={fullAccessEnabled}
                  submitting={submitting}
                  lockedDepartment={partialDept}
                  createdMemberCount={createdMemberCount}
                  formErr={formErr}
                  onSelectTemplate={handleSelectTemplate}
                  onChangeDraft={patch => setProvisionDraft(prev => ({ ...prev, ...patch }))}
                  onAddMember={() => setProvisionDraft(prev => addMemberDraft(prev, channels, fallbackModel))}
                  onRemoveMember={id => setProvisionDraft(prev => removeMemberDraft(prev, id))}
                  onUpdateMember={(id, patch) => setProvisionDraft(prev => updateMemberDraft(prev, id, patch))}
                  onToggleMemberTool={(id, cap) => setProvisionDraft(prev => toggleMemberToolCap(prev, id, cap))}
                />
              </div>
              <div className="dlg-foot">
                <button type="button" className="btn" disabled={submitting} onClick={onCloseModal}>
                  {partialDept ? "去小组页补加" : "取消"}
                </button>
                <button
                  type="button"
                  id="btn-confirm-create-dept"
                  className="btn btn-primary"
                  disabled={submitting || noAllowedModels}
                  onClick={() => void handleSubmitCreateDept()}
                >
                  {submitting
                    ? "创建中…"
                    : partialDept
                      ? "仅重试剩余成员"
                      : provisionDraft.members.length > 0
                        ? `创建小组并预配 ${provisionDraft.members.length} 位成员`
                        : "创建专长小组"}
                </button>
              </div>
            </>
          )}

          {(viewModal.kind === "hire" || viewModal.kind === "editRole") && (
            <>
              <div className="dlg-body scroller">
                {viewModal.kind === "editRole" && targetRoleEntry && (
                  <>
                    <div className="notice-box">
                      修改成员职责、模型、技能或工具只影响后面的新步骤，之前已经做完和正在跑的步骤记录不会被篡改。
                    </div>
                    <RoleAvatarInlineField
                      roleId={targetRoleEntry.role.id}
                      roleKind={targetRoleEntry.role.kind}
                      departmentId={targetRoleEntry.dept.id}
                      disabled={submitting}
                    />
                  </>
                )}
                <label className="field-label">
                  <span>成员名称</span>
                  <input
                    type="text"
                    id="input-role-title"
                    className="text-input"
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  <span>主要职责（每行一项）</span>
                  <textarea
                    id="input-role-resp"
                    className="text-input text-area"
                    rows={2}
                    value={responsibilities}
                    onChange={e => setResponsibilities(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  <span>工作风格与要求</span>
                  <textarea
                    id="input-role-persona"
                    className="text-input text-area"
                    rows={2}
                    value={persona}
                    onChange={e => setPersona(e.target.value)}
                  />
                </label>
                <RoleProfileFormFields
                  channels={channels}
                  skills={data.skills}
                  mcpExtensions={data.mcpExtensions}
                  modelRoute={modelRoute}
                  skillRefs={skillRefs}
                  toolCaps={toolCaps}
                  onChangeModel={setModelRoute}
                  onChangeSkills={setSkillRefs}
                  onChangeTools={setToolCaps}
                />
                {formErr && <div className="release-warn-box">{formErr}</div>}
              </div>
              <div className="dlg-foot">
                <button type="button" className="btn" disabled={submitting} onClick={onCloseModal}>取消</button>
                <button
                  type="button"
                  id="btn-confirm-role-save"
                  className="btn btn-primary"
                  disabled={submitting || noAllowedModels}
                  onClick={() => void (viewModal.kind === "hire" ? handleSubmitHire() : handleSubmitEditRole())}
                >
                  {submitting ? "保存中…" : (viewModal.kind === "hire" ? "确认添加成员" : "保存成员配置")}
                </button>
              </div>
            </>
          )}

          {viewModal.kind === "editDept" && targetDept && (
            <>
              <div className="dlg-body scroller">
                <label className="field-label">
                  <span>小组名称</span>
                  <input
                    type="text"
                    id="input-edit-dept-name"
                    data-edit-dept-name="true"
                    className="text-input"
                    disabled={submitting}
                    value={editDeptName}
                    placeholder="例如：研发工程组、调研写作组"
                    onChange={e => setEditDeptName(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  <span>小组核心职责与说明</span>
                  <textarea
                    id="input-edit-dept-charter"
                    data-edit-dept-charter="true"
                    className="text-input text-area"
                    rows={3}
                    disabled={submitting}
                    value={editDeptCharter}
                    placeholder="用一两句大白话写清这个小组专门帮你处理什么事…"
                    onChange={e => setEditDeptCharter(e.target.value)}
                  />
                </label>
                {formErr && <div className="release-warn-box" role="alert">{formErr}</div>}
              </div>
              <div className="dlg-foot">
                <button type="button" className="btn" disabled={submitting} onClick={onCloseModal}>取消</button>
                <button
                  type="button"
                  id="btn-confirm-edit-dept"
                  className="btn btn-primary"
                  disabled={submitting || !editDeptName.trim() || !editDeptCharter.trim()}
                  onClick={() => void handleSubmitEditDept()}
                >
                  {submitting ? "保存中…" : "保存修改"}
                </button>
              </div>
            </>
          )}

          {viewModal.kind === "retireRole" && targetRoleEntry && (
            <>
              <div className="dlg-body">
                <p style={{ margin: 0, lineHeight: 1.65 }}>
                  删除「{targetRoleEntry.role.profile.title}」后，它会从小组移除并不再接新任务，但之前交付的所有文件和工作记录都会完整保留。如果它手头还有未完成的工作，系统会先拦下并提醒你等交活或取消后再操作。
                </p>
              </div>
              <div className="dlg-foot">
                <button type="button" className="btn" disabled={submitting} onClick={onCloseModal}>取消</button>
                <button
                  type="button"
                  id="btn-confirm-retire-role"
                  className="btn btn-danger"
                  disabled={submitting}
                  onClick={() => void handleConfirmRetire()}
                >
                  {submitting ? "删除中…" : "确认删除成员"}
                </button>
              </div>
            </>
          )}

          {viewModal.kind === "archiveDept" && targetDept && (
            <>
              <div className="dlg-body">
                <p style={{ margin: 0, lineHeight: 1.65 }}>
                  删除「{targetDept.name}」会停用组内所有成员并关闭对应标签页；该小组会移入「设置 › 记忆与数据」的已归档小组列表保留 60 天，超期后自动清理，期间随时可回看历史记录。如果小组还有进行中的任务或待确认卡片，系统会先拦下提醒你处理。
                </p>
              </div>
              <div className="dlg-foot">
                <button type="button" className="btn" disabled={submitting} onClick={onCloseModal}>取消</button>
                <button
                  type="button"
                  id="btn-confirm-archive-dept"
                  className="btn btn-danger"
                  disabled={submitting}
                  onClick={() => void handleConfirmArchive()}
                >
                  {submitting ? "删除中…" : "确认删除小组"}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </dialog>
  );
}

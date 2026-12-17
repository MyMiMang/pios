import { useEffect, useRef, useState } from "react";
import type { DepartmentView, ModelPick, RoleProfile, RoleView } from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import type { ConsoleProjection } from "../api/types.ts";
import type { ActiveModal } from "../state/useConsoleApp.ts";
import type { ToolsAdminActions } from "../state/useToolsAdminActions.ts";
import { pickDefaultModelRoute, RoleProfileFormFields } from "./RoleProfileFormFields.tsx";

interface DepartmentManageDialogsProps {
  readonly data: ConsoleProjection;
  readonly channels: readonly ChannelOption[];
  readonly modal: ActiveModal;
  readonly toolsAdmin: ToolsAdminActions;
  readonly onCloseModal: () => void;
}

const ORG_MODAL_KINDS = new Set(["createDept", "hire", "editRole", "retireRole", "archiveDept"]);

function parseResponsibilities(raw: string, fallback: string): readonly string[] {
  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return lines.length > 0 ? lines : [fallback.trim()].filter(Boolean);
}

export function DepartmentManageDialogs({
  data,
  channels,
  modal,
  toolsAdmin,
  onCloseModal,
}: DepartmentManageDialogsProps) {
  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const isOrgModal = Boolean(modal && ORG_MODAL_KINDS.has(modal.kind));

  const [deptName, setDeptName] = useState("");
  const [deptCharter, setDeptCharter] = useState("");
  const [title, setTitle] = useState("");
  const [responsibilities, setResponsibilities] = useState("");
  const [persona, setPersona] = useState("");
  const [modelRoute, setModelRoute] = useState<ModelPick>(
    () => pickDefaultModelRoute(channels) ?? data.snapshot.executive.profile.modelRoute,
  );
  const [skillRefs, setSkillRefs] = useState<readonly string[]>([]);
  const [toolCaps, setToolCaps] = useState<readonly string[]>([]);
  const [formErr, setFormErr] = useState<string | null>(null);

  const findRole = (roleId: string): { readonly dept: DepartmentView; readonly role: RoleView } | null => {
    for (const d of data.snapshot.departments) {
      if (d.head.id === roleId) return { dept: d, role: d.head };
      const sp = d.specialists.find(s => s.id === roleId);
      if (sp) return { dept: d, role: sp };
    }
    return null;
  };

  const targetDept = modal?.kind === "hire" || modal?.kind === "archiveDept"
    ? data.snapshot.departments.find(d => d.id === modal.departmentId) ?? null
    : null;
  const targetRoleEntry = modal?.kind === "editRole" || modal?.kind === "retireRole"
    ? findRole(modal.roleId)
    : null;

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (isOrgModal && modal) {
      setFormErr(null);
      const fallbackModel = pickDefaultModelRoute(channels) ?? data.snapshot.executive.profile.modelRoute;
      if (modal.kind === "createDept") {
        setDeptName("");
        setDeptCharter("");
        setTitle("部门负责人");
        setResponsibilities("");
        setPersona("务实稳重、先对齐目标再分工交付，发现风险及时提醒老板");
        setModelRoute(fallbackModel);
        setSkillRefs([]);
        setToolCaps(["workspace.list", "workspace.read"]);
      } else if (modal.kind === "hire") {
        setTitle("内容校对员");
        setResponsibilities("逐段通读交付草稿，核对核心事实并改成自然顺口的中文大白话");
        setPersona("细心严谨、直奔重点，拿不准的数字绝不瞎猜");
        setModelRoute(fallbackModel);
        setSkillRefs(data.skills[0] ? [data.skills[0].ref] : []);
        setToolCaps(["workspace.list", "workspace.read", "workspace.write"]);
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
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modal?.kind, modal && "departmentId" in modal ? modal.departmentId : "", modal && "roleId" in modal ? modal.roleId : ""]);

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    const onClose = () => {
      dlg.returnValue = "";
      onCloseModal();
    };
    let downOut = false;
    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => { downOut = isOutside(e); };
    const onUp = (e: PointerEvent) => { if (downOut && isOutside(e)) dlg.close(); };
    dlg.addEventListener("close", onClose);
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("close", onClose);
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
    responsibilities: parseResponsibilities(responsibilities, fallbackResp),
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

  const handleSubmitCreateDept = async () => {
    if (!deptName.trim() || !deptCharter.trim()) {
      setFormErr("请填写部门名称和部门职责。");
      return;
    }
    if (!title.trim() || !persona.trim()) {
      setFormErr("请填写负责人称呼和风格人设。");
      return;
    }
    if (noAllowedModels) {
      setFormErr("请先在「设置 › 模型与账号」勾选启用至少一个模型。");
      return;
    }
    setFormErr(null);
    const head = buildExactProfile("head", `老板亲自设立常设部门「${deptName.trim()}」`, deptCharter.trim());
    const ok = await toolsAdmin.createDepartment(deptName.trim(), deptCharter.trim(), head);
    if (ok) onCloseModal();
  };

  const handleSubmitHire = async () => {
    if (!targetDept) return;
    if (!title.trim() || !responsibilities.trim() || !persona.trim()) {
      setFormErr("请把岗位名称、职责和风格人设填写完整。");
      return;
    }
    if (noAllowedModels) {
      setFormErr("请先在「设置 › 模型与账号」勾选启用至少一个模型。");
      return;
    }
    setFormErr(null);
    const profile = buildExactProfile("specialist", `老板直接招入「${targetDept.name}」`, responsibilities.trim());
    const ok = await toolsAdmin.hireRole(targetDept.id, targetDept.rev, profile);
    if (ok) onCloseModal();
  };

  const handleSubmitEditRole = async () => {
    if (!targetRoleEntry) return;
    if (!title.trim() || !responsibilities.trim() || !persona.trim()) {
      setFormErr("请把岗位名称、职责和风格人设填写完整。");
      return;
    }
    if (noAllowedModels) {
      setFormErr("请先在「设置 › 模型与账号」勾选启用至少一个模型。");
      return;
    }
    setFormErr(null);
    const { role } = targetRoleEntry;
    const profile = buildExactProfile(
      role.profile.workspaceTemplate || (role.kind === "head" ? "head" : "specialist"),
      role.profile.hireReason || "老板调整岗位与模型配置",
      responsibilities.trim(),
    );
    const ok = await toolsAdmin.updateRole(role.id, role.rev, profile);
    if (ok) onCloseModal();
  };

  const handleConfirmRetire = async () => {
    if (!targetRoleEntry) return;
    const ok = await toolsAdmin.retireRole(targetRoleEntry.role.id, targetRoleEntry.role.rev);
    if (ok) onCloseModal();
  };

  const handleConfirmArchive = async () => {
    if (!targetDept) return;
    const ok = await toolsAdmin.archiveDepartment(targetDept.id, targetDept.rev);
    if (ok) onCloseModal();
  };

  const dialogTitle = modal?.kind === "createDept"
    ? "新建常设部门"
    : modal?.kind === "hire"
      ? `给「${targetDept?.name ?? "部门"}」招一位新员工`
      : modal?.kind === "editRole"
        ? `调整「${targetRoleEntry?.role.profile.title ?? "岗位"}」配置与模型`
        : modal?.kind === "retireRole"
          ? `停用岗位「${targetRoleEntry?.role.profile.title ?? ""}」？`
          : modal?.kind === "archiveDept"
            ? `归档部门「${targetDept?.name ?? ""}」？`
            : "";

  return (
    <dialog
      ref={dlgRef}
      id="dlg-org-manage"
      className={modal?.kind === "retireRole" || modal?.kind === "archiveDept" ? "" : "dlg-wide"}
      aria-labelledby="dlg-org-title"
    >
      {isOrgModal && modal && (
        <>
          <div className="dlg-head">
            <h1 id="dlg-org-title">{dialogTitle}</h1>
            <button type="button" className="btn btn-sm btn-ghost" disabled={submitting} onClick={onCloseModal}>关闭</button>
          </div>

          {modal.kind === "createDept" && (
            <>
              <div className="dlg-body scroller">
                <div className="notice-box">
                  常设部门成立后就会一直保留在公司里，随时可以招员工并承接后续项目，不会自动新建任务。
                </div>
                <div className="form-grid-2">
                  <label className="field-label">
                    <span>部门名称</span>
                    <input
                      type="text"
                      id="input-dept-name"
                      className="text-input"
                      value={deptName}
                      placeholder="例如：产品研究部、财务复核部"
                      onChange={e => setDeptName(e.target.value)}
                    />
                  </label>
                  <label className="field-label">
                    <span>部门负责人称呼</span>
                    <input
                      type="text"
                      id="input-dept-head-title"
                      className="text-input"
                      value={title}
                      placeholder="例如：研究总监、财务负责人"
                      onChange={e => setTitle(e.target.value)}
                    />
                  </label>
                </div>
                <label className="field-label">
                  <span>部门核心职责</span>
                  <textarea
                    id="input-dept-charter"
                    className="text-input text-area"
                    rows={2}
                    value={deptCharter}
                    placeholder="用一两句大白话写清这个部门专门帮你管什么事…"
                    onChange={e => setDeptCharter(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  <span>负责人风格人设</span>
                  <textarea
                    id="input-dept-head-persona"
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
                  id="btn-confirm-create-dept"
                  className="btn btn-primary"
                  disabled={submitting || noAllowedModels}
                  onClick={() => void handleSubmitCreateDept()}
                >
                  {submitting ? "成立中…" : "成立常设部门"}
                </button>
              </div>
            </>
          )}

          {(modal.kind === "hire" || modal.kind === "editRole") && (
            <>
              <div className="dlg-body scroller">
                {modal.kind === "editRole" && (
                  <div className="notice-box">
                    修改岗位职责、模型、技能或工具只影响后面的新步骤，之前已经做完和正在跑的步骤记录不会被篡改。
                  </div>
                )}
                <label className="field-label">
                  <span>岗位名称</span>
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
                  onClick={() => void (modal.kind === "hire" ? handleSubmitHire() : handleSubmitEditRole())}
                >
                  {submitting ? "保存中…" : (modal.kind === "hire" ? "确认招入上岗" : "保存岗位配置")}
                </button>
              </div>
            </>
          )}

          {modal.kind === "retireRole" && targetRoleEntry && (
            <>
              <div className="dlg-body">
                <p style={{ margin: 0, lineHeight: 1.65 }}>
                  停用「{targetRoleEntry.role.profile.title}」后，它不会再接新任务，但之前交付的所有文件和工作记录都会完整保留。如果它手头还有未完成的工作，系统会先拦下并提醒你等交活或取消后再停用。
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
                  {submitting ? "处理中…" : "确认停用岗位"}
                </button>
              </div>
            </>
          )}

          {modal.kind === "archiveDept" && targetDept && (
            <>
              <div className="dlg-body">
                <p style={{ margin: 0, lineHeight: 1.65 }}>
                  归档「{targetDept.name}」会同步停用部门里的活跃岗位，并把部门收纳到底部「已归档部门」区；所有历史成品、聊天记录和核验记录都会完整保留。如果这个部门还有没做完的工作或待你确认的卡片，系统会自动拦下提醒你先处理完。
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
                  {submitting ? "归档中…" : "确认归档部门"}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </dialog>
  );
}

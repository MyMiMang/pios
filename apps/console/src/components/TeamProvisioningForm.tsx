import { useState } from "react";
import type { DepartmentView, McpExtensionView, SkillSummary } from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import { hasNativeShell, pickNativeDirectory } from "../api/native-bridge.ts";
import {
  MAX_PROVISION_MEMBERS, TEAM_TEMPLATES,
  type ProvisionMemberDraft, type TeamProvisionDraft, type TeamTemplateId,
} from "../api/team-templates.ts";
import { DEFAULT_FULL_ROLE_TOOL_CAPS } from "../api/tools-admin-format.ts";
import { InlineModelPicker, RoleProfileFormFields } from "./RoleProfileFormFields.tsx";

interface TeamProvisioningFormProps {
  readonly draft: TeamProvisionDraft;
  readonly channels: readonly ChannelOption[];
  readonly skills: readonly SkillSummary[];
  readonly mcpExtensions: readonly McpExtensionView[];
  readonly fullAccessEnabled: boolean;
  readonly submitting: boolean;
  readonly lockedDepartment: DepartmentView | null;
  readonly createdMemberCount: number;
  readonly formErr: string | null;
  readonly onSelectTemplate: (templateId: TeamTemplateId) => void;
  readonly onChangeDraft: (patch: Partial<TeamProvisionDraft>) => void;
  readonly onAddMember: () => void;
  readonly onRemoveMember: (draftId: string) => void;
  readonly onUpdateMember: (draftId: string, patch: Partial<Omit<ProvisionMemberDraft, "draftId">>) => void;
  readonly onToggleMemberTool: (draftId: string, cap: string) => void;
}

function summarizeBrief(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .join(" · ");
}

export function TeamProvisioningForm({
  draft,
  channels,
  skills,
  mcpExtensions,
  fullAccessEnabled,
  submitting,
  lockedDepartment,
  createdMemberCount,
  formErr,
  onSelectTemplate,
  onChangeDraft,
  onAddMember,
  onRemoveMember,
  onUpdateMember,
}: TeamProvisioningFormProps) {
  const headLocked = Boolean(lockedDepartment) || submitting;
  const [manualDirOpen, setManualDirOpen] = useState(false);
  const [planTemplatesOpen, setPlanTemplatesOpen] = useState(false);

  const handleChooseWorkspaceDir = async () => {
    if (headLocked) return;
    if (hasNativeShell()) {
      const picked = await pickNativeDirectory();
      if (picked) onChangeDraft({ workspaceDir: picked });
      return;
    }
    setManualDirOpen(v => !v);
  };

  const headBrief = summarizeBrief(draft.headResponsibilities || draft.deptCharter);
  const showTemplatesStrip = !draft.fromPlan || planTemplatesOpen;
  const hasRemovableMember = draft.members.some((_, idx) => !(Boolean(lockedDepartment) && idx < createdMemberCount));

  return (
    <div className="team-provision-root" data-team-provision-form="true">
      <div
        className={`team-fa-bar${fullAccessEnabled ? " is-ok" : ""}`}
        data-team-full-access={fullAccessEnabled ? "enabled" : "standard"}
        role="status"
      >
        <span className={`tag ${fullAccessEnabled ? "tag-ok" : "tag-accent"}`}>
          {fullAccessEnabled ? "完全权限" : "标准确认"}
        </span>
        <span className="team-fa-bar-title">默认配齐全部常用工具</span>
        <span className="team-fa-bar-note">
          {fullAccessEnabled
            ? "常规操作顺畅执行，外发、提问与凭据锁屏底线仍受保护"
            : "敏感写入会先向你确认，可在「设置 › 常规」开启完全权限"}
        </span>
      </div>

      {lockedDepartment && (
        <div className="notice-box warn" data-team-partial-notice="true">
          <strong>小组「{lockedDepartment.name}」与组长已建好</strong>
          {createdMemberCount > 0 ? `（已加入前 ${createdMemberCount} 位初始成员）` : ""}
          ，你可以调整下方未加入成员后点击「仅重试剩余成员」，或关闭去小组页补加。
        </div>
      )}

      {draft.fromPlan && (
        <div className="team-plan-switch-row">
          <span className="team-section-hint">已按派司规划预填小组与成员，确认模型与思考强度即可创建</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-team-toggle-templates="true"
            disabled={headLocked}
            onClick={() => setPlanTemplatesOpen(v => !v)}
          >
            {planTemplatesOpen ? "收起预设模板" : "切换预设模板"}
          </button>
        </div>
      )}

      {showTemplatesStrip && (
        <div className="team-template-strip" data-team-templates="true" role="group" aria-label="快捷预设模板">
          {TEAM_TEMPLATES.map(tpl => {
            const active = !draft.fromPlan && draft.templateId === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                className={`team-template-pill${active ? " is-active" : ""}`}
                disabled={headLocked}
                aria-pressed={active}
                data-team-template={tpl.id}
                title={tpl.summary}
                onClick={() => {
                  setPlanTemplatesOpen(false);
                  onSelectTemplate(tpl.id);
                }}
              >
                <span className="team-template-pill-name">{tpl.label}</span>
                <span className="team-template-pill-badge">{tpl.badge}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="team-basics-box">
        <div className="team-basic-row">
          <label className="team-basic-label" htmlFor="input-dept-name">小组名称</label>
          <input
            type="text"
            id="input-dept-name"
            className="text-input team-basic-input"
            disabled={headLocked}
            value={draft.deptName}
            placeholder="例如：研发工程组、调研写作组"
            onChange={e => onChangeDraft({ deptName: e.target.value })}
          />
        </div>

        <div className="team-ws-compact" data-team-workspace-field="true">
          <div className="team-ws-row">
            <span className="team-basic-label">专属目录</span>
            <span className="team-ws-path" data-team-workspace-value="true" title={draft.workspaceDir?.trim() || undefined}>
              {draft.workspaceDir?.trim()
                ? draft.workspaceDir.trim()
                : "自动新建独立文件夹（各小组互不串台）"}
            </span>
            <div className="team-ws-actions">
              <button
                type="button"
                className="btn btn-sm btn-soft"
                data-team-pick-workspace="true"
                disabled={headLocked}
                onClick={() => void handleChooseWorkspaceDir()}
              >
                选择已有目录
              </button>
              {draft.workspaceDir?.trim() && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  data-team-reset-workspace="true"
                  disabled={headLocked}
                  onClick={() => {
                    onChangeDraft({ workspaceDir: null });
                    setManualDirOpen(false);
                  }}
                >
                  改回自动新建
                </button>
              )}
            </div>
          </div>
          {manualDirOpen && !headLocked && (
            <input
              type="text"
              className="text-input"
              data-team-workspace-input="true"
              value={draft.workspaceDir ?? ""}
              placeholder="输入已有项目绝对路径（例如 /Users/你/projects/my-app），留空则自动新建"
              onChange={e => onChangeDraft({ workspaceDir: e.target.value.trim() ? e.target.value : null })}
            />
          )}
          {!fullAccessEnabled && (
            <div className="team-ws-perm-hint" data-team-workspace-perm-hint="true">
              如需绑定电脑上其他已有项目目录，请先在「设置 › 常规」开启完全权限；留空自动新建独立目录无需开启。
            </div>
          )}
        </div>
      </div>

      <div className="team-section" data-team-members="true">
        <div className="team-section-head">
          <div className="team-section-head-text">
            <span className="team-section-title">
              成员模型与思考强度（{draft.members.length > 0 ? `组长 + ${draft.members.length} 位专员` : "仅组长"}）
            </span>
            <span className="team-section-hint" data-thinking-tier-hint="true">
              按岗位选思考档位更省额度：复杂统筹选高档，常规执行选低/中档
            </span>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-soft"
            data-team-add-member="true"
            disabled={submitting || draft.members.length >= MAX_PROVISION_MEMBERS}
            onClick={onAddMember}
          >
            + 添加成员
          </button>
        </div>

        <div className="team-roster-list">
          <div className={`team-roster-row${lockedDepartment ? " is-done" : ""}`} data-team-roster-row="head">
            <div className="team-roster-main">
              <div className="team-roster-title-row">
                <span className="tag tag-ok">组长</span>
                <input
                  type="text"
                  className="team-roster-title-input"
                  aria-label="小组组长称呼"
                  disabled={headLocked}
                  value={draft.headTitle}
                  placeholder="小组组长"
                  onChange={e => onChangeDraft({ headTitle: e.target.value })}
                />
              </div>
              {headBrief && (
                <div className="team-roster-desc" title={headBrief}>{headBrief}</div>
              )}
            </div>
            <div className="team-roster-right">
              {lockedDepartment ? (
                <span className="tag tag-ok">已建好</span>
              ) : (
                <>
                  <InlineModelPicker
                    channels={channels}
                    modelRoute={draft.headModelRoute}
                    disabled={headLocked}
                    compact
                    dataPickerId="head"
                    title="选择组长模型与思考等级"
                    onChange={next => onChangeDraft({ headModelRoute: next })}
                  />
                  {hasRemovableMember && <span className="team-roster-remove-spacer" aria-hidden="true" />}
                </>
              )}
            </div>
          </div>

          {draft.members.map((member, index) => {
            const alreadyCreated = Boolean(lockedDepartment) && index < createdMemberCount;
            const brief = summarizeBrief(member.responsibilities);
            return (
              <div
                key={member.draftId}
                className={`team-roster-row${alreadyCreated ? " is-done" : ""}`}
                data-team-member-card={member.draftId}
                data-team-roster-row={member.draftId}
              >
                <div className="team-roster-main">
                  <div className="team-roster-title-row">
                    <span className="tag">成员</span>
                    <input
                      type="text"
                      className="team-roster-title-input"
                      aria-label={`成员 ${index + 1} 岗位职称`}
                      disabled={submitting || alreadyCreated}
                      value={member.title}
                      placeholder="岗位职称"
                      onChange={e => onUpdateMember(member.draftId, { title: e.target.value })}
                    />
                  </div>
                  {brief && (
                    <div className="team-roster-desc" title={brief}>{brief}</div>
                  )}
                </div>
                <div className="team-roster-right">
                  {alreadyCreated ? (
                    <span className="tag tag-ok">已加入小组</span>
                  ) : (
                    <>
                      <InlineModelPicker
                        channels={channels}
                        modelRoute={member.modelRoute}
                        disabled={submitting}
                        compact
                        dataPickerId={member.draftId}
                        title={`选择「${member.title.trim() || "成员"}」模型与思考等级`}
                        onChange={next => onUpdateMember(member.draftId, { modelRoute: next })}
                      />
                      <button
                        type="button"
                        className="team-roster-remove"
                        aria-label={`移除成员 ${member.title.trim() || index + 1}`}
                        title="移除此成员"
                        disabled={submitting}
                        onClick={() => onRemoveMember(member.draftId)}
                      >
                        ×
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <details className="team-advanced-fold" data-team-advanced-fold="true">
        <summary>高级设置（小组职责、岗位说明、人设与工具权限微调 · 默认已配齐）</summary>
        <div className="team-advanced-body">
          <label className="field-label">
            <span>小组核心职责</span>
            <textarea
              id="input-dept-charter"
              className="text-input text-area"
              rows={2}
              disabled={headLocked}
              value={draft.deptCharter}
              placeholder="用一两句大白话写清这个小组专门帮你处理什么事…"
              onChange={e => onChangeDraft({ deptCharter: e.target.value })}
            />
          </label>

          <div className="team-advanced-card">
            <div className="team-advanced-card-head">
              <strong>组长明细 · {draft.headTitle.trim() || "小组组长"}</strong>
              {!lockedDepartment && DEFAULT_FULL_ROLE_TOOL_CAPS.some(id => !draft.headToolCaps.includes(id)) && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={headLocked}
                  onClick={() => onChangeDraft({ headToolCaps: [...DEFAULT_FULL_ROLE_TOOL_CAPS] })}
                >
                  恢复默认全工具
                </button>
              )}
            </div>
            <div className="form-grid-2">
              <label className="field-label">
                <span>组长称呼</span>
                <input
                  type="text"
                  id="input-dept-head-title"
                  className="text-input"
                  disabled={headLocked}
                  value={draft.headTitle}
                  onChange={e => onChangeDraft({ headTitle: e.target.value })}
                />
              </label>
              <label className="field-label">
                <span>组长风格人设</span>
                <input
                  type="text"
                  id="input-dept-head-persona"
                  className="text-input"
                  disabled={headLocked}
                  value={draft.headPersona}
                  onChange={e => onChangeDraft({ headPersona: e.target.value })}
                />
              </label>
            </div>
            <label className="field-label">
              <span>组长职责（每行一项，选填）</span>
              <textarea
                id="input-dept-head-resp"
                className="text-input text-area"
                rows={2}
                disabled={headLocked}
                value={draft.headResponsibilities}
                placeholder="留空则默认沿用小组核心职责"
                onChange={e => onChangeDraft({ headResponsibilities: e.target.value })}
              />
            </label>
            {!lockedDepartment && (
              <RoleProfileFormFields
                channels={channels}
                skills={skills}
                mcpExtensions={mcpExtensions}
                modelRoute={draft.headModelRoute}
                skillRefs={draft.headSkillRefs}
                toolCaps={draft.headToolCaps}
                hideModelPicker
                defaultCollapsedCapabilities
                disabled={headLocked}
                onChangeModel={next => onChangeDraft({ headModelRoute: next })}
                onChangeSkills={next => onChangeDraft({ headSkillRefs: next })}
                onChangeTools={next => onChangeDraft({ headToolCaps: next })}
              />
            )}
          </div>

          {draft.members.map((member, index) => {
            const alreadyCreated = Boolean(lockedDepartment) && index < createdMemberCount;
            if (alreadyCreated) return null;
            return (
              <div key={`adv-${member.draftId}`} className="team-advanced-card">
                <div className="team-advanced-card-head">
                  <strong>成员 #{index + 1} · {member.title.trim() || "未命名成员"}</strong>
                  {DEFAULT_FULL_ROLE_TOOL_CAPS.some(id => !member.toolCaps.includes(id)) && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={submitting}
                      onClick={() => onUpdateMember(member.draftId, { toolCaps: [...DEFAULT_FULL_ROLE_TOOL_CAPS] })}
                    >
                      恢复默认全工具
                    </button>
                  )}
                </div>
                <div className="form-grid-2">
                  <label className="field-label">
                    <span>职责描述（每行一项）</span>
                    <textarea
                      className="text-input text-area"
                      rows={2}
                      disabled={submitting}
                      value={member.responsibilities}
                      placeholder="写清这位成员负责的具体工作内容…"
                      onChange={e => onUpdateMember(member.draftId, { responsibilities: e.target.value })}
                    />
                  </label>
                  <label className="field-label">
                    <span>成员风格（选填）</span>
                    <textarea
                      className="text-input text-area"
                      rows={2}
                      disabled={submitting}
                      value={member.persona}
                      placeholder="例如：细心严谨、表达自然"
                      onChange={e => onUpdateMember(member.draftId, { persona: e.target.value })}
                    />
                  </label>
                </div>
                <RoleProfileFormFields
                  channels={channels}
                  skills={skills}
                  mcpExtensions={mcpExtensions}
                  modelRoute={member.modelRoute}
                  skillRefs={member.skillRefs}
                  toolCaps={member.toolCaps}
                  hideModelPicker
                  defaultCollapsedCapabilities
                  disabled={submitting}
                  onChangeModel={next => onUpdateMember(member.draftId, { modelRoute: next })}
                  onChangeSkills={next => onUpdateMember(member.draftId, { skillRefs: next })}
                  onChangeTools={next => onUpdateMember(member.draftId, { toolCaps: next })}
                />
              </div>
            );
          })}
        </div>
      </details>

      {formErr && <div className="release-warn-box" role="alert">{formErr}</div>}
    </div>
  );
}

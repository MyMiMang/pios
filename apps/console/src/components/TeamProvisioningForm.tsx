import { useState } from "react";
import type { DepartmentView, McpExtensionView, ModelPick, SkillSummary } from "@pios/contracts";
import { findCatalogModel, formatThinkingLabel, type ChannelOption } from "../api/catalog.ts";
import { hasNativeShell, pickNativeDirectory } from "../api/native-bridge.ts";
import {
  MAX_PROVISION_MEMBERS, MEMBER_BASIC_TOOL_IDS, TEAM_TEMPLATES,
  type ProvisionMemberDraft, type TeamProvisionDraft, type TeamTemplateId,
} from "../api/team-templates.ts";
import { BUILTIN_ROLE_TOOLS } from "../api/tools-admin-format.ts";
import { RoleProfileFormFields } from "./RoleProfileFormFields.tsx";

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

const BASIC_MEMBER_TOOLS = BUILTIN_ROLE_TOOLS.filter(t => MEMBER_BASIC_TOOL_IDS.includes(t.id));

function MemberModelPicker({
  draftId,
  channels,
  modelRoute,
  disabled,
  onChange,
}: {
  readonly draftId: string;
  readonly channels: readonly ChannelOption[];
  readonly modelRoute: ModelPick;
  readonly disabled: boolean;
  readonly onChange: (next: ModelPick) => void;
}) {
  const flatModels = channels.flatMap(ch => ch.models.map(m => ({ channel: ch, model: m })));
  const currentModel = findCatalogModel(channels, modelRoute.provider, modelRoute.model).model;

  const handlePick = (provider: string, modelId: string) => {
    const found = findCatalogModel(channels, provider, modelId).model;
    const nextThinking = found.thinkingLevels.length > 0
      ? (modelRoute.thinking && found.thinkingLevels.includes(modelRoute.thinking)
        ? modelRoute.thinking
        : (found.defaultThinking ?? found.thinkingLevels[0] ?? null))
      : null;
    onChange({
      provider,
      model: modelId,
      thinking: nextThinking,
      fast: found.supportsFast ? modelRoute.fast : false,
    });
  };

  if (flatModels.length === 0) {
    return (
      <div className="set-row-desc">请先去「设置 › 模型与连接」勾选启用至少一个模型。</div>
    );
  }

  return (
    <div className="team-member-model-box" data-member-model-picker={draftId}>
      <div className="team-member-model-grid">
        {flatModels.map(({ channel, model }) => {
          const selected = modelRoute.provider === channel.id && modelRoute.model === model.id;
          return (
            <button
              key={`${channel.id}:${model.id}`}
              type="button"
              disabled={disabled}
              className={`team-model-pill${selected ? " is-selected" : ""}`}
              aria-pressed={selected}
              onClick={() => handlePick(channel.id, model.id)}
            >
              <span className="team-model-pill-name">{channel.name} · {model.shortName}</span>
              {selected && <span className="tag tag-ok">已选</span>}
            </button>
          );
        })}
      </div>

      {(currentModel.thinkingLevels.length > 0 || currentModel.supportsFast) && (
        <div className="team-member-think-row">
          {currentModel.thinkingLevels.length > 0 && (
            <div className="team-member-think-group">
              <span className="role-cap-group-title">思考档位</span>
              <div className="seg-group" role="group" aria-label="成员思考档位">
                {currentModel.thinkingLevels.map(lvl => (
                  <button
                    key={lvl}
                    type="button"
                    disabled={disabled}
                    className="seg-btn"
                    aria-pressed={modelRoute.thinking === lvl}
                    onClick={() => onChange({ ...modelRoute, thinking: lvl })}
                  >
                    {formatThinkingLabel(lvl)}
                  </button>
                ))}
              </div>
              <span className="team-section-hint" data-thinking-tier-hint="true">
                按岗位选思考档位更省额度：复杂统筹选高档，常规执行选低/中档
              </span>
            </div>
          )}
          {currentModel.supportsFast && (
            <label className={`role-check-chip${modelRoute.fast ? " is-on" : ""}`}>
              <input
                type="checkbox"
                disabled={disabled}
                checked={modelRoute.fast}
                onChange={e => onChange({ ...modelRoute, fast: e.target.checked })}
              />
              <span>加速</span>
            </label>
          )}
        </div>
      )}
    </div>
  );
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
  onToggleMemberTool,
}: TeamProvisioningFormProps) {
  const headLocked = Boolean(lockedDepartment) || submitting;
  const [manualDirOpen, setManualDirOpen] = useState(false);

  const handleChooseWorkspaceDir = async () => {
    if (headLocked) return;
    if (hasNativeShell()) {
      const picked = await pickNativeDirectory();
      if (picked) onChangeDraft({ workspaceDir: picked });
      return;
    }
    setManualDirOpen(v => !v);
  };

  return (
    <div className="team-provision-root" data-team-provision-form="true">
      <div
        className={`notice-box team-fa-banner${fullAccessEnabled ? " ok" : ""}`}
        data-team-full-access={fullAccessEnabled ? "enabled" : "standard"}
        role="status"
      >
        <div className="team-fa-head">
          <span className={`tag ${fullAccessEnabled ? "tag-ok" : "tag-accent"}`}>
            {fullAccessEnabled ? "完全权限已开启" : "标准确认模式"}
          </span>
          <strong>
            {fullAccessEnabled ? "新建小组将自动继承顺畅执行策略" : "新建小组将按标准确认流程执行"}
          </strong>
        </div>
        <div className="team-fa-desc">
          {fullAccessEnabled
            ? "当前已开启全局完全权限：新建小组及成员将自动继承顺畅执行策略（常规文件与工具免逐项弹窗；外发、提问、凭据与锁屏底线依然受保护）。"
            : "当前为标准确认模式：新建小组成员涉及写入或敏感操作时会先请你确认，如需免打扰可在「设置 › 常规」统一开启完全权限。"}
        </div>
      </div>

      {lockedDepartment && (
        <div className="notice-box warn" data-team-partial-notice="true">
          <strong>小组「{lockedDepartment.name}」与组长已建好</strong>
          {createdMemberCount > 0 ? `（已加入前 ${createdMemberCount} 位初始成员）` : ""}
          ，你可以直接调整下方未加入的成员配置后点击「仅重试剩余成员」，或关闭去小组页补加。
        </div>
      )}

      <div className="team-section" data-team-templates="true">
        <div className="team-section-head">
          <span className="team-section-title">快捷预设模板</span>
          <span className="team-section-hint">点选模板一键预填，下面每一项都可以继续自由修改</span>
        </div>
        <div className="team-template-grid">
          {TEAM_TEMPLATES.map(tpl => {
            const active = draft.templateId === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                className={`team-template-card${active ? " is-active" : ""}`}
                disabled={headLocked}
                aria-pressed={active}
                data-team-template={tpl.id}
                onClick={() => onSelectTemplate(tpl.id)}
              >
                <div className="team-template-top">
                  <strong>{tpl.label}</strong>
                  <span className={`tag${active ? " tag-accent" : ""}`}>{tpl.badge}</span>
                </div>
                <span className="team-template-desc">{tpl.summary}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="team-section">
        <div className="team-section-head">
          <span className="team-section-title">小组与组长配置</span>
          <span className="team-section-hint">常设小组建好后会一直保留，不会自动新建任务</span>
        </div>

        <div className="form-grid-2">
          <label className="field-label">
            <span>小组名称</span>
            <input
              type="text"
              id="input-dept-name"
              className="text-input"
              disabled={headLocked}
              value={draft.deptName}
              placeholder="例如：研发工程组、调研写作组"
              onChange={e => onChangeDraft({ deptName: e.target.value })}
            />
          </label>
          <label className="field-label">
            <span>小组组长称呼</span>
            <input
              type="text"
              id="input-dept-head-title"
              className="text-input"
              disabled={headLocked}
              value={draft.headTitle}
              placeholder="例如：研发组长、调研组长"
              onChange={e => onChangeDraft({ headTitle: e.target.value })}
            />
          </label>
        </div>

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

        <div className="form-grid-2">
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
          <label className="field-label">
            <span>组长风格人设</span>
            <textarea
              id="input-dept-head-persona"
              className="text-input text-area"
              rows={2}
              disabled={headLocked}
              value={draft.headPersona}
              onChange={e => onChangeDraft({ headPersona: e.target.value })}
            />
          </label>
        </div>

        <div className="team-ws-box" data-team-workspace-field="true">
          <span className="role-cap-group-title">专属工作区目录</span>
          <div className="team-ws-row">
            <span className="team-ws-path" data-team-workspace-value="true">
              {draft.workspaceDir?.trim()
                ? draft.workspaceDir.trim()
                : "自动新建独立文件夹（在你的工作总目录下按小组名隔离，各项目互不串台）"}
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

        {!lockedDepartment && (
          <details className="team-head-fold" open>
            <summary>组长模型、技能与工具配置</summary>
            <div className="team-head-fold-body">
              <RoleProfileFormFields
                channels={channels}
                skills={skills}
                mcpExtensions={mcpExtensions}
                modelRoute={draft.headModelRoute}
                skillRefs={draft.headSkillRefs}
                toolCaps={draft.headToolCaps}
                onChangeModel={next => onChangeDraft({ headModelRoute: next })}
                onChangeSkills={next => onChangeDraft({ headSkillRefs: next })}
                onChangeTools={next => onChangeDraft({ headToolCaps: next })}
              />
            </div>
          </details>
        )}
      </div>

      <div className="team-section" data-team-members="true">
        <div className="team-section-head">
          <div>
            <span className="team-section-title">
              初始专职成员（{draft.members.length} / {MAX_PROVISION_MEMBERS} 位）
            </span>
            <span className="team-section-hint" style={{ marginLeft: 8 }}>
              每位成员可单独选模型与思考档位，按岗位灵活配强模型或轻量模型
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

        {draft.members.length === 0 ? (
          <div className="notice-box" style={{ fontSize: 12.5 }}>
            当前仅创建组长。如需开箱即用的专职团队，可点上方「+ 添加成员」或切换预设模板，也可建组后再随时补加。
          </div>
        ) : (
          <div className="team-member-list">
            {draft.members.map((member, index) => {
              const alreadyCreated = Boolean(lockedDepartment) && index < createdMemberCount;
              const modelInfo = findCatalogModel(channels, member.modelRoute.provider, member.modelRoute.model);
              return (
                <div
                  key={member.draftId}
                  className={`team-member-card${alreadyCreated ? " is-done" : ""}`}
                  data-team-member-card={member.draftId}
                >
                  <div className="team-member-head">
                    <div className="team-member-head-left">
                      <span className="tag">成员 #{index + 1}</span>
                      <strong>{member.title.trim() || "未命名成员"}</strong>
                      <span className="team-member-model-summary">
                        {modelInfo.channel.name} · {modelInfo.model.shortName}
                        {member.modelRoute.thinking ? `（${formatThinkingLabel(member.modelRoute.thinking)}思考）` : ""}
                      </span>
                    </div>
                    {alreadyCreated ? (
                      <span className="tag tag-ok">已加入小组</span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-ghost"
                        disabled={submitting}
                        onClick={() => onRemoveMember(member.draftId)}
                      >
                        移除
                      </button>
                    )}
                  </div>

                  {!alreadyCreated && (
                    <div className="team-member-body">
                      <div className="form-grid-2">
                        <label className="field-label">
                          <span>岗位职称</span>
                          <input
                            type="text"
                            className="text-input"
                            disabled={submitting}
                            value={member.title}
                            placeholder="例如：后端开发工程师、文案校对员"
                            onChange={e => onUpdateMember(member.draftId, { title: e.target.value })}
                          />
                        </label>
                        <label className="field-label">
                          <span>成员风格（选填）</span>
                          <input
                            type="text"
                            className="text-input"
                            disabled={submitting}
                            value={member.persona}
                            placeholder="例如：细心严谨、表达自然"
                            onChange={e => onUpdateMember(member.draftId, { persona: e.target.value })}
                          />
                        </label>
                      </div>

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

                      <div className="team-member-subblock">
                        <span className="role-cap-group-title">独立模型与思考档位</span>
                        <MemberModelPicker
                          draftId={member.draftId}
                          channels={channels}
                          modelRoute={member.modelRoute}
                          disabled={submitting}
                          onChange={next => onUpdateMember(member.draftId, { modelRoute: next })}
                        />
                      </div>

                      <div className="team-member-subblock">
                        <span className="role-cap-group-title">基础工具权限</span>
                        <div className="role-check-grid">
                          {BASIC_MEMBER_TOOLS.map(tool => {
                            const on = member.toolCaps.includes(tool.id);
                            return (
                              <label key={tool.id} className={`role-check-chip${on ? " is-on" : ""}`}>
                                <input
                                  type="checkbox"
                                  disabled={submitting}
                                  checked={on}
                                  onChange={() => onToggleMemberTool(member.draftId, tool.id)}
                                />
                                <span>{tool.label}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {formErr && <div className="release-warn-box" role="alert">{formErr}</div>}
    </div>
  );
}

import type { McpExtensionView, ModelPick, SkillSummary } from "@pios/contracts";
import { findCatalogModel, formatThinkingLabel, type ChannelOption } from "../api/catalog.ts";
import {
  BUILTIN_ROLE_TOOLS, formatMcpRiskBadge, formatSkillRefLabel,
} from "../api/tools-admin-format.ts";

interface RoleProfileFormFieldsProps {
  readonly channels: readonly ChannelOption[];
  readonly skills: readonly SkillSummary[];
  readonly mcpExtensions: readonly McpExtensionView[];
  readonly modelRoute: ModelPick;
  readonly skillRefs: readonly string[];
  readonly toolCaps: readonly string[];
  readonly onChangeModel: (next: ModelPick) => void;
  readonly onChangeSkills: (next: readonly string[]) => void;
  readonly onChangeTools: (next: readonly string[]) => void;
}

const TOOL_GROUPS = ["工作区文件", "独立网页", "运行与电脑"] as const;

export function pickDefaultModelRoute(channels: readonly ChannelOption[]): ModelPick | null {
  const firstCh = channels[0];
  const firstModel = firstCh?.models[0];
  if (!firstCh || !firstModel) return null;
  return {
    provider: firstCh.id,
    model: firstModel.id,
    thinking: firstModel.defaultThinking,
    fast: false,
  };
}

export function RoleProfileFormFields({
  channels,
  skills,
  mcpExtensions,
  modelRoute,
  skillRefs,
  toolCaps,
  onChangeModel,
  onChangeSkills,
  onChangeTools,
}: RoleProfileFormFieldsProps) {
  const currentCatalog = findCatalogModel(channels, modelRoute.provider, modelRoute.model);
  const currentModel = currentCatalog.model;

  const flatModels = channels.flatMap(ch => ch.models.map(m => ({ channel: ch, model: m })));

  const handleSelectModel = (provider: string, modelId: string) => {
    const found = findCatalogModel(channels, provider, modelId).model;
    const nextThinking = found.thinkingLevels.length > 0
      ? (modelRoute.thinking && found.thinkingLevels.includes(modelRoute.thinking)
        ? modelRoute.thinking
        : (found.defaultThinking ?? found.thinkingLevels[0] ?? null))
      : null;
    onChangeModel({
      provider,
      model: modelId,
      thinking: nextThinking,
      fast: found.supportsFast ? modelRoute.fast : false,
    });
  };

  const toggleSkillRef = (ref: string) => {
    if (skillRefs.includes(ref)) {
      onChangeSkills(skillRefs.filter(r => r !== ref));
    } else {
      const skillId = ref.split("@")[0] ?? "";
      const withoutSameId = skillRefs.filter(r => (r.split("@")[0] ?? "") !== skillId);
      onChangeSkills([...withoutSameId, ref]);
    }
  };

  const toggleToolCap = (cap: string) => {
    if (toolCaps.includes(cap)) {
      onChangeTools(toolCaps.filter(c => c !== cap));
    } else {
      onChangeTools([...toolCaps, cap]);
    }
  };

  const mcpTools = mcpExtensions.flatMap(ext =>
    ext.tools.map(t => ({
      cap: `mcp.${ext.id}.${t.alias}`,
      label: `${ext.id} · ${t.alias}`,
      risk: t.risk,
    })),
  );

  const pinnedExtraSkillRefs = skillRefs.filter(ref => !skills.some(s => s.ref === ref));

  return (
    <>
      <div className="role-cap-box" data-role-model-picker="true">
        <span className="field-label" style={{ gap: 2 }}>
          <span>选用模型（仅限公司已启用模型）</span>
        </span>
        {flatModels.length === 0 ? (
          <div className="notice-box warn">
            公司还没有启用的模型，请先去「设置 › 模型与账号」勾选启用至少一个模型后再创建或修改岗位。
          </div>
        ) : (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {flatModels.map(({ channel, model }) => {
                const selected = modelRoute.provider === channel.id && modelRoute.model === model.id;
                return (
                  <button
                    key={`${channel.id}:${model.id}`}
                    type="button"
                    className={`model-card${selected ? " is-selected" : ""}`}
                    onClick={() => handleSelectModel(channel.id, model.id)}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <strong>{channel.name} · {model.shortName}</strong>
                      {selected && <span className="tag tag-ok">当前已选</span>}
                    </div>
                    <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{model.desc}</span>
                  </button>
                );
              })}
            </div>

            {(currentModel.thinkingLevels.length > 0 || currentModel.supportsFast) && (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginTop: 4 }}>
                {currentModel.thinkingLevels.length > 0 && (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className="role-cap-group-title">思考深度</span>
                    <div className="seg-group" role="group" aria-label="思考深度">
                      {currentModel.thinkingLevels.map(lvl => (
                        <button
                          key={lvl}
                          type="button"
                          className="seg-btn"
                          aria-pressed={modelRoute.thinking === lvl}
                          onClick={() => onChangeModel({ ...modelRoute, thinking: lvl })}
                        >
                          {formatThinkingLabel(lvl)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {currentModel.supportsFast && (
                  <label className={`role-check-chip${modelRoute.fast ? " is-on" : ""}`}>
                    <input
                      type="checkbox"
                      checked={modelRoute.fast}
                      onChange={e => onChangeModel({ ...modelRoute, fast: e.target.checked })}
                    />
                    <span>开启响应加速</span>
                  </label>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <div className="role-cap-box" data-role-skills-picker="true">
        <span className="field-label" style={{ gap: 2 }}>
          <span>分配技能（锁定当前版本）</span>
        </span>
        {skills.length === 0 && pinnedExtraSkillRefs.length === 0 ? (
          <div className="set-row-desc">技能库暂无已发布技能，可先去「设置 › 工具与电脑」新建。</div>
        ) : (
          <div className="role-check-grid">
            {skills.map(sk => {
              const on = skillRefs.includes(sk.ref);
              return (
                <label key={sk.ref} className={`role-check-chip${on ? " is-on" : ""}`}>
                  <input type="checkbox" checked={on} onChange={() => toggleSkillRef(sk.ref)} />
                  <span>{sk.id}（v{sk.version}）</span>
                </label>
              );
            })}
            {pinnedExtraSkillRefs.map(ref => (
              <label key={ref} className="role-check-chip is-on">
                <input
                  type="checkbox"
                  checked
                  onChange={() => onChangeSkills(skillRefs.filter(r => r !== ref))}
                />
                <span>{formatSkillRefLabel(ref)} · 已锁旧版</span>
              </label>
            ))}
          </div>
        )}
      </div>

      <div className="role-cap-box" data-role-tools-picker="true">
        <span className="field-label" style={{ gap: 2 }}>
          <span>允许使用的工具</span>
        </span>
        {TOOL_GROUPS.map(groupName => {
          const items = BUILTIN_ROLE_TOOLS.filter(t => t.group === groupName);
          return (
            <div key={groupName} style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              <span className="role-cap-group-title">{groupName}</span>
              <div className="role-check-grid">
                {items.map(t => {
                  const on = toolCaps.includes(t.id);
                  return (
                    <label key={t.id} className={`role-check-chip${on ? " is-on" : ""}`}>
                      <input type="checkbox" checked={on} onChange={() => toggleToolCap(t.id)} />
                      <span>{t.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}

        {mcpTools.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <span className="role-cap-group-title">已登记的本机私有扩展（MCP）</span>
            <div className="role-check-grid">
              {mcpTools.map(mt => {
                const on = toolCaps.includes(mt.cap);
                const risk = formatMcpRiskBadge(mt.risk);
                return (
                  <label key={mt.cap} className={`role-check-chip${on ? " is-on" : ""}`}>
                    <input type="checkbox" checked={on} onChange={() => toggleToolCap(mt.cap)} />
                    <span>{mt.label} · {risk.label}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

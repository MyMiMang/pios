import { useEffect, useRef, useState } from "react";
import type { McpExtensionView, ModelPick, SkillSummary } from "@pios/contracts";
import {
  findCatalogModel, formatChannelShortBadge, formatThinkingLabel, type ChannelOption,
} from "../api/catalog.ts";
import {
  BUILTIN_ROLE_TOOLS, formatMcpRiskBadge, formatSkillRefLabel,
} from "../api/tools-admin-format.ts";
import { ChevronDownIcon } from "./Icons.tsx";
import { ModelPickerPopover } from "./ModelPickerPopover.tsx";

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
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerWrapRef.current && e.target instanceof Node && !pickerWrapRef.current.contains(e.target)) {
        setPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPickerOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [pickerOpen]);

  const currentCatalog = findCatalogModel(channels, modelRoute.provider, modelRoute.model);
  const flatModels = channels.flatMap(ch => ch.models.map(m => ({ channel: ch, model: m })));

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
  const thinkLabel = modelRoute.thinking ? `${formatThinkingLabel(modelRoute.thinking)}思考` : null;

  return (
    <>
      <div className="role-cap-box" data-role-model-picker="true" ref={pickerWrapRef}>
        <span className="field-label" style={{ gap: 2 }}>
          <span>选用模型与思考等级（仅限已启用模型）</span>
        </span>
        {flatModels.length === 0 ? (
          <div className="notice-box warn">
            还没有启用的模型，请先去「设置 › 模型与连接」勾选启用至少一个模型后再创建或修改成员。
          </div>
        ) : (
          <div className="mp-trigger-wrap">
            <button
              type="button"
              className="mp-trigger"
              style={{ width: "100%", justifyContent: "space-between", height: 34 }}
              aria-haspopup="dialog"
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen(v => !v)}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                <span className="mp-ch-badge">{formatChannelShortBadge(currentCatalog.channel)}</span>
                <span className="mp-trigger-label">{currentCatalog.model.shortName}</span>
                {thinkLabel && <span className="mp-trigger-effort">· {thinkLabel}</span>}
                {modelRoute.fast && currentCatalog.model.supportsFast && <span className="mp-fast-bolt">⚡</span>}
              </span>
              <ChevronDownIcon />
            </button>
            {pickerOpen && (
              <ModelPickerPopover
                channels={channels}
                current={modelRoute}
                title="选择成员模型与思考等级"
                placement="below-left"
                showSettingsLink={false}
                onSelect={onChangeModel}
                onClose={() => setPickerOpen(false)}
              />
            )}
          </div>
        )}
      </div>

      <div className="role-cap-box" data-role-skills-picker="true">
        <span className="field-label" style={{ gap: 2 }}>
          <span>分配技能（锁定当前版本）</span>
        </span>
        {skills.length === 0 && pinnedExtraSkillRefs.length === 0 ? (
          <div className="set-row-desc">技能库暂无已发布技能，可先去「设置 › 技能与模板」新建。</div>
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

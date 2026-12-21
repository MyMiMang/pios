import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { McpExtensionView, ModelPick, SkillSummary } from "@pios/contracts";
import {
  findCatalogModel, formatChannelShortBadge, formatThinkingLabel, type ChannelOption,
} from "../api/catalog.ts";
import {
  BUILTIN_ROLE_TOOLS, DEFAULT_FULL_ROLE_TOOL_CAPS, formatMcpRiskBadge, formatSkillRefLabel,
} from "../api/tools-admin-format.ts";
import { ChevronDownIcon } from "./Icons.tsx";
import { ModelPickerPopover, type PickerPlacement } from "./ModelPickerPopover.tsx";

export interface InlineModelPickerProps {
  readonly channels: readonly ChannelOption[];
  readonly modelRoute: ModelPick;
  readonly disabled?: boolean | undefined;
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly fullWidth?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly dataPickerId?: string | undefined;
  readonly onChange: (next: ModelPick) => void;
}

interface FixedAnchorState {
  readonly style: CSSProperties;
  readonly placement: PickerPlacement;
}

const POPOVER_MAX_WIDTH = 476;
const POPOVER_ESTIMATED_HEIGHT = 368;
const VIEWPORT_MARGIN = 12;

function computeFixedAnchor(rect: DOMRect): FixedAnchorState {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const popW = Math.min(POPOVER_MAX_WIDTH, Math.max(260, vw - VIEWPORT_MARGIN * 2));
  const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN;
  const spaceAbove = rect.top - VIEWPORT_MARGIN;
  const openBelow = spaceBelow >= POPOVER_ESTIMATED_HEIGHT || spaceBelow >= spaceAbove;
  const preferredLeft = rect.right - popW;
  const left = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(preferredLeft, vw - popW - VIEWPORT_MARGIN)));
  if (openBelow) {
    return {
      placement: "below-right",
      style: { top: Math.round(rect.bottom + 6), left, width: popW },
    };
  }
  return {
    placement: "above-right",
    style: { bottom: Math.round(vh - rect.top + 6), left, width: popW },
  };
}

export function InlineModelPicker({
  channels,
  modelRoute,
  disabled = false,
  title = "选择成员模型与思考等级",
  subtitle,
  fullWidth = false,
  compact = false,
  dataPickerId,
  onChange,
}: InlineModelPickerProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [anchor, setAnchor] = useState<FixedAnchorState | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const syncAnchor = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    setAnchor(computeFixedAnchor(btn.getBoundingClientRect()));
  }, []);

  useEffect(() => {
    if (!pickerOpen) return;
    syncAnchor();
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) {
        setPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setPickerOpen(false);
      }
    };
    const onScrollOrResize = (e: Event) => {
      if (e.type === "scroll" && wrapRef.current && e.target instanceof Node && wrapRef.current.contains(e.target)) {
        return;
      }
      syncAnchor();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [pickerOpen, syncAnchor]);

  const flatModels = channels.flatMap(ch => ch.models.map(m => ({ channel: ch, model: m })));
  const currentCatalog = findCatalogModel(channels, modelRoute.provider, modelRoute.model);
  const thinkLabel = modelRoute.thinking ? `${formatThinkingLabel(modelRoute.thinking)}思考` : null;

  if (flatModels.length === 0) {
    return (
      <div className="set-row-desc" data-member-model-picker={dataPickerId}>
        请先去「设置 › 模型与连接」勾选启用至少一个模型。
      </div>
    );
  }

  return (
    <div
      className={`mp-trigger-wrap${fullWidth ? " is-full" : ""}`}
      data-member-model-picker={dataPickerId}
      ref={wrapRef}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className={`mp-trigger${compact ? " is-compact" : ""}`}
        style={fullWidth ? { width: "100%", justifyContent: "space-between", height: 34 } : undefined}
        aria-haspopup="dialog"
        aria-expanded={pickerOpen}
        onClick={() => {
          if (disabled) return;
          if (!pickerOpen && triggerRef.current) {
            setAnchor(computeFixedAnchor(triggerRef.current.getBoundingClientRect()));
          }
          setPickerOpen(v => !v);
        }}
      >
        <span className="mp-trigger-main">
          <span className="mp-ch-badge">{formatChannelShortBadge(currentCatalog.channel)}</span>
          <span className="mp-trigger-label">{currentCatalog.model.shortName}</span>
          {thinkLabel && <span className="mp-trigger-effort">· {thinkLabel}</span>}
          {modelRoute.fast && currentCatalog.model.supportsFast && <span className="mp-fast-bolt">⚡</span>}
        </span>
        <ChevronDownIcon />
      </button>
      {pickerOpen && (
        <div className={anchor ? "mp-fixed-anchor" : undefined} style={anchor?.style}>
          <ModelPickerPopover
            channels={channels}
            current={modelRoute}
            title={title}
            subtitle={subtitle}
            placement={anchor?.placement ?? "below-right"}
            showSettingsLink={false}
            disabled={disabled}
            onSelect={onChange}
            onClose={() => setPickerOpen(false)}
          />
        </div>
      )}
    </div>
  );
}

interface RoleProfileFormFieldsProps {
  readonly channels: readonly ChannelOption[];
  readonly skills: readonly SkillSummary[];
  readonly mcpExtensions: readonly McpExtensionView[];
  readonly modelRoute: ModelPick;
  readonly skillRefs: readonly string[];
  readonly toolCaps: readonly string[];
  readonly defaultCollapsedCapabilities?: boolean | undefined;
  readonly hideModelPicker?: boolean | undefined;
  readonly disabled?: boolean | undefined;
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
  defaultCollapsedCapabilities = true,
  hideModelPicker = false,
  disabled = false,
  onChangeModel,
  onChangeSkills,
  onChangeTools,
}: RoleProfileFormFieldsProps) {
  const toggleSkillRef = (ref: string) => {
    if (disabled) return;
    if (skillRefs.includes(ref)) {
      onChangeSkills(skillRefs.filter(r => r !== ref));
    } else {
      const skillId = ref.split("@")[0] ?? "";
      const withoutSameId = skillRefs.filter(r => (r.split("@")[0] ?? "") !== skillId);
      onChangeSkills([...withoutSameId, ref]);
    }
  };

  const toggleToolCap = (cap: string) => {
    if (disabled) return;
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
  const missingDefaultTools = DEFAULT_FULL_ROLE_TOOL_CAPS.some(id => !toolCaps.includes(id));
  const summaryLabel = toolCaps.length >= BUILTIN_ROLE_TOOLS.length
    ? `技能与工具权限（已配齐 ${toolCaps.length} 项${skillRefs.length > 0 ? ` · ${skillRefs.length} 项技能` : ""} · 展开微调）`
    : `技能与工具权限（已选 ${toolCaps.length} 项${skillRefs.length > 0 ? ` · ${skillRefs.length} 项技能` : ""} · 展开微调）`;

  return (
    <>
      {!hideModelPicker && (
        <div className="role-cap-box" data-role-model-picker="true">
          <span className="field-label" style={{ gap: 2 }}>
            <span>选用模型与思考等级（仅限已启用模型）</span>
          </span>
          <InlineModelPicker
            channels={channels}
            modelRoute={modelRoute}
            disabled={disabled}
            fullWidth
            onChange={onChangeModel}
          />
        </div>
      )}

      <details
        className="role-caps-fold"
        data-role-caps-fold="true"
        {...(defaultCollapsedCapabilities ? {} : { open: true })}
      >
        <summary>{summaryLabel}</summary>
        <div className="role-caps-fold-body">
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
                      <input type="checkbox" disabled={disabled} checked={on} onChange={() => toggleSkillRef(sk.ref)} />
                      <span>{sk.id}（v{sk.version}）</span>
                    </label>
                  );
                })}
                {pinnedExtraSkillRefs.map(ref => (
                  <label key={ref} className="role-check-chip is-on">
                    <input
                      type="checkbox"
                      disabled={disabled}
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
            <div className="role-caps-tools-head">
              <span className="field-label" style={{ gap: 2 }}>
                <span>允许使用的工具</span>
              </span>
              {missingDefaultTools && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  data-role-reset-tools="true"
                  disabled={disabled}
                  onClick={() => onChangeTools([...DEFAULT_FULL_ROLE_TOOL_CAPS])}
                >
                  恢复默认全工具
                </button>
              )}
            </div>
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
                          <input type="checkbox" disabled={disabled} checked={on} onChange={() => toggleToolCap(t.id)} />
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
                        <input type="checkbox" disabled={disabled} checked={on} onChange={() => toggleToolCap(mt.cap)} />
                        <span>{mt.label} · {risk.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </details>
    </>
  );
}

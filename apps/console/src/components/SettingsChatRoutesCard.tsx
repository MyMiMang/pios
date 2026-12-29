import { useEffect, useRef, useState } from "react";
import type {
  ChatRouteSettings, ChatRouteSlot, ChatRoutesView, ModelPick, VoiceControlModelStatus,
  VoiceModelCandidateDiagnosis,
} from "@pios/contracts";
import {
  findCatalogModel, formatChannelShortBadge, formatThinkingLabel, type ChannelOption,
} from "../api/catalog.ts";
import { ChevronDownIcon } from "./Icons.tsx";
import { ModelPickerPopover } from "./ModelPickerPopover.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

type RoutePatch = Partial<Pick<ChatRouteSettings, ChatRouteSlot>>;

interface SettingsChatRoutesCardProps {
  readonly channels: readonly ChannelOption[];
  readonly mainModel: ModelPick;
  readonly routes: ChatRoutesView | null;
  readonly voiceControlStatus?: VoiceControlModelStatus | null | undefined;
  readonly busy: boolean;
  readonly onSelectMainModel?: ((next: ModelPick) => void) | undefined;
  readonly onSave: (next: RoutePatch) => Promise<boolean>;
}

interface RouteRowMeta {
  readonly key: ChatRouteSlot;
  readonly group: "chat" | "voice";
  readonly title: string;
  readonly desc: string;
  readonly help: string;
  readonly popoverTitle: string;
  readonly popoverSubtitle: string;
}

const ROUTE_ROWS: readonly RouteRowMeta[] = [
  {
    key: "front",
    group: "chat",
    title: "前台快模型",
    desc: "主对话日常聊天与快速判断",
    help: "负责主对话日常聊天、快速判断与默认兜底；与主对话底部的模型选择器实时同步。",
    popoverTitle: "选择前台快模型",
    popoverSubtitle: "选择后会立即保存，并与主对话底部的模型选择器保持同步。",
  },
  {
    key: "brain",
    group: "chat",
    title: "总控大脑强模型",
    desc: "复杂目标拆解与多小组统筹",
    help: "负责复杂目标拆解、深度推演与多小组统筹；建议配置更强模型。",
    popoverTitle: "选择总控大脑强模型",
    popoverSubtitle: "选择后会立即保存；总控大脑可随时单独指定或与前台保持一致。",
  },
  {
    key: "voiceFast",
    group: "voice",
    title: "电脑操控快模型（视觉执行）",
    desc: "实时看屏并执行键鼠操作",
    help: "负责实时看屏幕并快速执行键鼠操作；未手动指定时自动选择可用视觉模型。",
    popoverTitle: "选择电脑操控快模型（视觉执行）",
    popoverSubtitle: "仅可选择支持看图的就绪模型；清空后自动择优选择可用视觉模型。",
  },
  {
    key: "voiceSlow",
    group: "voice",
    title: "电脑操控慢模型（复核与规划）",
    desc: "复杂步骤规划与结果复核",
    help: "负责复杂步骤规划与关键结果复核；未手动指定时默认同快模型（单视觉兼任）。",
    popoverTitle: "选择电脑操控慢模型（复核与规划）",
    popoverSubtitle: "仅可选择支持看图的就绪模型；未单独指定时由快模型兼任复核。",
  },
];

function fallbackAutoVisionPick(
  channels: readonly ChannelOption[],
  candidates?: readonly VoiceModelCandidateDiagnosis[],
): ModelPick | null {
  const readyCandidate = candidates?.find(c => c.canUseAsVoiceFast);
  if (readyCandidate) {
    return {
      provider: readyCandidate.provider,
      model: readyCandidate.model,
      thinking: readyCandidate.effectiveFastThinking,
      fast: false,
    };
  }
  for (const ch of channels) {
    const m = ch.models.find(item => item.supportsImageInput);
    if (m) {
      return {
        provider: ch.id,
        model: m.id,
        thinking: m.defaultThinking,
        fast: false,
      };
    }
  }
  return null;
}

export function resolveChatRouteSelection(params: {
  readonly lane: ChatRouteSlot;
  readonly pick: ModelPick;
  readonly routes: ChatRoutesView | null;
  readonly busy: boolean;
  readonly onSelectFrontModel?: ((next: ModelPick) => void) | undefined;
  readonly onSave: (next: RoutePatch) => Promise<boolean>;
}): ChatRouteSlot | "noop" {
  if (params.busy) return "noop";
  if (params.lane === "front") {
    if (!params.onSelectFrontModel) return "noop";
    params.onSelectFrontModel(params.pick);
    return "front";
  }
  if (!params.routes) return "noop";
  void params.onSave({ [params.lane]: params.pick });
  return params.lane;
}

export function SettingsChatRoutesCard({
  channels,
  mainModel,
  routes,
  voiceControlStatus = null,
  busy,
  onSelectMainModel,
  onSave,
}: SettingsChatRoutesCardProps) {
  const [openKey, setOpenKey] = useState<ChatRouteSlot | null>(null);
  const [openUp, setOpenUp] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openKey) return;
    const onDown = (e: MouseEvent) => {
      if (hostRef.current && e.target instanceof Node && !hostRef.current.contains(e.target)) {
        setOpenKey(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenKey(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openKey]);

  const brainCustom = routes?.brain ?? null;
  const voiceFastCustom = routes?.voiceFast ?? null;
  const voiceSlowCustom = routes?.voiceSlow ?? null;
  const effectiveFront = routes?.front ?? mainModel;
  const effectiveBrain = brainCustom ?? effectiveFront;
  const autoVisionPick = voiceControlStatus?.effectiveFast
    ?? fallbackAutoVisionPick(channels, voiceControlStatus?.candidates);
  const effectiveVoiceFast = voiceFastCustom ?? routes?.effective.voiceFast ?? autoVisionPick;
  const effectiveVoiceSlow = voiceSlowCustom
    ?? routes?.effective.voiceSlow
    ?? voiceControlStatus?.effectiveSlow
    ?? effectiveVoiceFast;

  const handlePick = (lane: ChatRouteSlot, pick: ModelPick) => {
    resolveChatRouteSelection({
      lane,
      pick,
      routes,
      busy,
      onSelectFrontModel: onSelectMainModel,
      onSave,
    });
  };

  const handleResetSlot = (slot: "brain" | "voiceFast" | "voiceSlow") => {
    if (!routes || busy) return;
    setOpenKey(null);
    void onSave({ [slot]: null });
  };

  const toggleRow = (key: ChatRouteSlot, trigger: HTMLButtonElement) => {
    if (openKey === key) {
      setOpenKey(null);
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    setOpenUp(spaceBelow < 360 && spaceAbove > spaceBelow);
    setOpenKey(key);
  };

  const renderRow = (meta: RouteRowMeta) => {
    const isFront = meta.key === "front";
    const isVoice = meta.group === "voice";
    const effective: ModelPick | null = meta.key === "front"
      ? effectiveFront
      : meta.key === "brain"
        ? effectiveBrain
        : meta.key === "voiceFast"
          ? effectiveVoiceFast
          : effectiveVoiceSlow;
    const info = effective ? findCatalogModel(channels, effective.provider, effective.model) : null;
    const thinkLabel = effective?.thinking ? `${formatThinkingLabel(effective.thinking)}思考` : null;
    const isOpen = openKey === meta.key;
    const pickerDisabled = busy || channels.length === 0 || (isFront ? !onSelectMainModel : !routes);

    let badgeText: string;
    let badgeCls = "tag";
    if (meta.key === "front") {
      badgeText = "日常主力";
      badgeCls = "tag tag-ok";
    } else if (meta.key === "brain") {
      badgeText = !routes ? "加载中…" : brainCustom ? "独立强模型" : "当前同前台";
      badgeCls = brainCustom ? "tag tag-accent" : "tag";
    } else if (meta.key === "voiceFast") {
      if (!routes) {
        badgeText = "加载中…";
      } else if (voiceFastCustom) {
        badgeText = "已指定";
        badgeCls = "tag tag-accent";
      } else if (effectiveVoiceFast) {
        badgeText = "自动择优";
        badgeCls = "tag tag-ok";
      } else {
        badgeText = "需看图模型";
        badgeCls = "tag tag-warn";
      }
    } else if (!routes) {
      badgeText = "加载中…";
    } else if (voiceSlowCustom) {
      badgeText = "独立复核";
      badgeCls = "tag tag-accent";
    } else if (effectiveVoiceSlow) {
      badgeText = "同快模型";
    } else {
      badgeText = "待选快模型";
    }

    const resetAction = meta.key === "brain" && brainCustom
      ? { slot: "brain" as const, label: "同前台" }
      : meta.key === "voiceFast" && voiceFastCustom
        ? { slot: "voiceFast" as const, label: "恢复自动选择" }
        : meta.key === "voiceSlow" && voiceSlowCustom
          ? { slot: "voiceSlow" as const, label: "恢复同快模型" }
          : null;

    return (
      <div
        key={meta.key}
        className={`chat-route-row${isOpen ? " is-open" : ""}`}
        data-chat-route-row={meta.key}
      >
        <div className="chat-route-info">
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
            <strong style={{ fontSize: 13 }}>{meta.title}</strong>
            <SettingHelpTip label={`${meta.title}说明`} text={meta.help} />
            <span className={badgeCls} data-route-badge={meta.key}>{badgeText}</span>
          </div>
          <div className="set-row-desc">{meta.desc}</div>
        </div>

        <div className="chat-route-actions">
          {resetAction && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              data-route-reset={resetAction.slot}
              disabled={busy || !routes}
              onClick={() => handleResetSlot(resetAction.slot)}
            >
              {resetAction.label}
            </button>
          )}
          <div className={`chat-route-popover-host${isOpen && openUp ? " is-open-up" : ""}`}>
            <button
              type="button"
              className="mp-trigger"
              data-route-picker={meta.key}
              aria-haspopup="dialog"
              aria-expanded={isOpen}
              disabled={pickerDisabled}
              onClick={e => toggleRow(meta.key, e.currentTarget)}
            >
              {info && effective ? (
                <>
                  <span className="mp-ch-badge">{formatChannelShortBadge(info.channel)}</span>
                  <span className="mp-trigger-label">{info.model.shortName}</span>
                  {thinkLabel && <span className="mp-trigger-effort">· {thinkLabel}</span>}
                  {effective.fast && info.model.supportsFast && <span className="mp-fast-bolt">⚡</span>}
                </>
              ) : (
                <span className="mp-trigger-label">暂未选定视觉模型</span>
              )}
              <ChevronDownIcon />
            </button>

            {isOpen && (
              <ModelPickerPopover
                channels={channels}
                current={effective}
                title={meta.popoverTitle}
                subtitle={meta.popoverSubtitle}
                placement={openUp ? "above-right" : "below-right"}
                showSettingsLink={false}
                disabled={pickerDisabled}
                visionOnlyHint={isVoice}
                voiceSlot={meta.key === "voiceSlow" ? "voiceSlow" : "voiceFast"}
                candidates={isVoice ? voiceControlStatus?.candidates : undefined}
                onSelect={pick => handlePick(meta.key, pick)}
                onClose={() => setOpenKey(null)}
              />
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <section
      className={`set-card${openKey ? " has-open-popover" : ""}`}
      id="settings-chat-routes-card"
      data-settings-chat-routes="true"
      ref={hostRef}
    >
      <div className="set-card-title">
        <span className="set-title-inline">
          <span>对话模型与智能分流</span>
          <SettingHelpTip
            label="对话模型分流说明"
            text="统一配置主对话前台/总控大脑分流，以及语音通话操控电脑专用的快/慢视觉模型（主对话与小组打字操电脑仍使用各自配置的模型）。"
          />
        </span>
        <span className="tag">{busy ? "保存中…" : "自动智能分流"}</span>
      </div>

      <div className="chat-routes-list">
        {ROUTE_ROWS.filter(r => r.group === "chat").map(renderRow)}
        <div className="chat-routes-subhead" data-voice-routes-divider="true">
          语音通话操控视觉模型（连续语音操控专用）
        </div>
        {ROUTE_ROWS.filter(r => r.group === "voice").map(renderRow)}
      </div>
    </section>
  );
}

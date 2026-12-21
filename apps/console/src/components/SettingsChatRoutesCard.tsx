import { useEffect, useRef, useState } from "react";
import type { ChatLane, ChatRouteSettings, ChatRoutesView, ModelPick } from "@pios/contracts";
import {
  findCatalogModel, formatChannelShortBadge, formatThinkingLabel, type ChannelOption,
} from "../api/catalog.ts";
import { ChevronDownIcon } from "./Icons.tsx";
import { ModelPickerPopover } from "./ModelPickerPopover.tsx";

interface SettingsChatRoutesCardProps {
  readonly channels: readonly ChannelOption[];
  readonly mainModel: ModelPick;
  readonly routes: ChatRoutesView | null;
  readonly busy: boolean;
  readonly onSelectMainModel?: ((next: ModelPick) => void) | undefined;
  readonly onSave: (next: Partial<Pick<ChatRouteSettings, "front" | "brain">>) => Promise<boolean>;
}

const ROUTE_ROWS: readonly {
  readonly key: ChatLane;
  readonly title: string;
  readonly desc: string;
  readonly popoverTitle: string;
}[] = [
  {
    key: "front",
    title: "前台快模型",
    desc: "负责主对话日常聊天、快速判断与默认兜底；与主对话底部的模型选择器实时同步。",
    popoverTitle: "选择前台快模型",
  },
  {
    key: "brain",
    title: "总控大脑强模型",
    desc: "负责复杂目标拆解、深度推演与多小组统筹；建议配置更强模型。",
    popoverTitle: "选择总控大脑强模型",
  },
];

export function resolveChatRouteSelection(params: {
  readonly lane: ChatLane;
  readonly pick: ModelPick;
  readonly routes: ChatRoutesView | null;
  readonly busy: boolean;
  readonly onSelectFrontModel?: ((next: ModelPick) => void) | undefined;
  readonly onSave: (next: Partial<Pick<ChatRouteSettings, "front" | "brain">>) => Promise<boolean>;
}): "front" | "brain" | "noop" {
  if (params.busy) return "noop";
  if (params.lane === "front") {
    if (!params.onSelectFrontModel) return "noop";
    params.onSelectFrontModel(params.pick);
    return "front";
  }
  if (!params.routes) return "noop";
  void params.onSave({ brain: params.pick });
  return "brain";
}

export function SettingsChatRoutesCard({
  channels,
  mainModel,
  routes,
  busy,
  onSelectMainModel,
  onSave,
}: SettingsChatRoutesCardProps) {
  const [openKey, setOpenKey] = useState<ChatLane | null>(null);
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
  const effectiveFront = routes?.front ?? mainModel;
  const effectiveBrain = brainCustom ?? effectiveFront;

  const handlePick = (lane: ChatLane, pick: ModelPick) => {
    resolveChatRouteSelection({
      lane,
      pick,
      routes,
      busy,
      onSelectFrontModel: onSelectMainModel,
      onSave,
    });
  };

  const handleResetBrain = () => {
    if (!routes || busy) return;
    setOpenKey(null);
    void onSave({ brain: null });
  };

  const toggleRow = (key: ChatLane, trigger: HTMLButtonElement) => {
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

  return (
    <section
      className={`set-card${openKey ? " has-open-popover" : ""}`}
      id="settings-chat-routes-card"
      data-settings-chat-routes="true"
      ref={hostRef}
    >
      <div className="set-card-title">
        <span>对话模型与智能分流</span>
        <span className="tag">{busy ? "保存中…" : "自动智能分流"}</span>
      </div>
      <div className="set-row-desc" style={{ marginTop: -4 }}>
        系统会自动判断哪些对话由前台秒回、哪些深度任务交由总控大脑处理，无需在聊天页手动切换。
      </div>

      <div className="chat-routes-list">
        {ROUTE_ROWS.map(meta => {
          const isFront = meta.key === "front";
          const effective = isFront ? effectiveFront : effectiveBrain;
          const info = findCatalogModel(channels, effective.provider, effective.model);
          const thinkLabel = effective.thinking ? `${formatThinkingLabel(effective.thinking)}思考` : null;
          const isOpen = openKey === meta.key;
          const pickerDisabled = busy || channels.length === 0 || (isFront ? !onSelectMainModel : !routes);

          return (
            <div
              key={meta.key}
              className={`chat-route-row${isOpen ? " is-open" : ""}`}
              data-chat-route-row={meta.key}
            >
              <div className="chat-route-info">
                <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 13 }}>{meta.title}</strong>
                  {isFront ? (
                    <span className="tag tag-ok">日常主力</span>
                  ) : (
                    <span className={`tag${brainCustom ? " tag-accent" : ""}`}>
                      {!routes ? "加载中…" : brainCustom ? "独立强模型" : "当前同前台"}
                    </span>
                  )}
                </div>
                <div className="set-row-desc">{meta.desc}</div>
              </div>

              <div className="chat-route-actions">
                {!isFront && brainCustom && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-route-reset="brain"
                    disabled={busy || !routes}
                    onClick={handleResetBrain}
                  >
                    同前台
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
                    <span className="mp-ch-badge">{formatChannelShortBadge(info.channel)}</span>
                    <span className="mp-trigger-label">{info.model.shortName}</span>
                    {thinkLabel && <span className="mp-trigger-effort">· {thinkLabel}</span>}
                    {effective.fast && info.model.supportsFast && <span className="mp-fast-bolt">⚡</span>}
                    <ChevronDownIcon />
                  </button>

                  {isOpen && (
                    <ModelPickerPopover
                      channels={channels}
                      current={effective}
                      title={meta.popoverTitle}
                      subtitle="选择后会立即保存；总控大脑可随时单独指定或与前台保持一致。"
                      placement={openUp ? "above-right" : "below-right"}
                      showSettingsLink={false}
                      disabled={pickerDisabled}
                      onSelect={pick => handlePick(meta.key, pick)}
                      onClose={() => setOpenKey(null)}
                    />
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

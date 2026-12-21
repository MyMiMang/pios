import { useEffect, useRef, useState } from "react";
import type { ChatLane, ChatRouteSettings, ChatRoutesView, ModelPick } from "@pios/contracts";
import {
  findCatalogModel, formatChannelShortBadge, formatThinkingLabel, type ChannelOption,
} from "../api/catalog.ts";
import { ChevronDownIcon } from "./Icons.tsx";
import { ModelPickerPopover } from "./ModelPickerPopover.tsx";

type RouteKey = "main" | ChatLane;

interface SettingsChatRoutesCardProps {
  readonly channels: readonly ChannelOption[];
  readonly mainModel: ModelPick;
  readonly routes: ChatRoutesView | null;
  readonly busy: boolean;
  readonly onSelectMainModel?: ((next: ModelPick) => void) | undefined;
  readonly onSave: (next: Partial<Pick<ChatRouteSettings, "front" | "brain">>) => Promise<boolean>;
}

const ROUTE_ROWS: readonly {
  readonly key: RouteKey;
  readonly title: string;
  readonly desc: string;
  readonly popoverTitle: string;
}[] = [
  {
    key: "main",
    title: "派司主模型",
    desc: "主对话默认使用的模型与思考等级；未单独指定分流时，前台与大脑均自动沿用。",
    popoverTitle: "选择派司主模型与思考等级",
  },
  {
    key: "front",
    title: "前台快模型",
    desc: "负责日常聊天、快速判断与轻查询；不单独指定时自动沿用派司主模型。",
    popoverTitle: "选择前台快模型",
  },
  {
    key: "brain",
    title: "总控大脑强模型",
    desc: "负责复杂拆解、深度推演与多小组统筹；不单独指定时自动沿用派司主模型。",
    popoverTitle: "选择总控大脑强模型",
  },
];

export function SettingsChatRoutesCard({
  channels,
  mainModel,
  routes,
  busy,
  onSelectMainModel,
  onSave,
}: SettingsChatRoutesCardProps) {
  const [openKey, setOpenKey] = useState<RouteKey | null>(null);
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

  const frontCustom = routes?.front ?? null;
  const brainCustom = routes?.brain ?? null;
  const effectiveFront = routes?.effective.front ?? frontCustom ?? mainModel;
  const effectiveBrain = routes?.effective.brain ?? brainCustom ?? mainModel;

  const handlePick = (key: RouteKey, pick: ModelPick) => {
    if (key === "main") {
      onSelectMainModel?.(pick);
      return;
    }
    if (!routes || busy) return;
    void onSave(key === "front" ? { front: pick } : { brain: pick });
  };

  const handleReset = (lane: ChatLane) => {
    if (!routes || busy) return;
    setOpenKey(null);
    void onSave(lane === "front" ? { front: null } : { brain: null });
  };

  const toggleRow = (key: RouteKey, trigger: HTMLButtonElement) => {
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
        <span>主模型与智能分流</span>
        <span className="tag">{busy ? "保存中…" : "自动智能分流"}</span>
      </div>
      <div className="set-row-desc" style={{ marginTop: -4 }}>
        系统会自动判断哪些对话由前台秒回、哪些深度任务交由总控大脑处理，无需在聊天页手动切换。
      </div>

      <div className="chat-routes-list">
        {ROUTE_ROWS.map(meta => {
          const isMain = meta.key === "main";
          const isCustom = meta.key === "front" ? Boolean(frontCustom) : meta.key === "brain" ? Boolean(brainCustom) : false;
          const effective = isMain ? mainModel : meta.key === "front" ? effectiveFront : effectiveBrain;
          const info = findCatalogModel(channels, effective.provider, effective.model);
          const thinkLabel = effective.thinking ? `${formatThinkingLabel(effective.thinking)}思考` : null;
          const isOpen = openKey === meta.key;
          const pickerDisabled = busy || channels.length === 0 || (isMain ? !onSelectMainModel : !routes);

          return (
            <div
              key={meta.key}
              className={`chat-route-row${isOpen ? " is-open" : ""}`}
              data-chat-route-row={meta.key}
            >
              <div className="chat-route-info">
                <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 13 }}>{meta.title}</strong>
                  {isMain ? (
                    <span className="tag tag-ok">默认主力</span>
                  ) : (
                    <span className={`tag${isCustom ? " tag-accent" : ""}`}>
                      {!routes ? "加载中…" : isCustom ? "已独立指定" : "跟随主模型"}
                    </span>
                  )}
                </div>
                <div className="set-row-desc">{meta.desc}</div>
              </div>

              <div className="chat-route-actions">
                {!isMain && isCustom && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-route-reset={meta.key}
                    disabled={busy || !routes}
                    onClick={() => handleReset(meta.key as ChatLane)}
                  >
                    恢复默认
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
                      subtitle="选择后会立即保存，未配置时默认沿用派司主模型。"
                      placement={openUp ? "above-right" : "below-right"}
                      showSettingsLink={false}
                      disabled={busy || (!isMain && !routes)}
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

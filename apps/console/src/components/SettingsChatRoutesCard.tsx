import { useEffect, useRef, useState } from "react";
import type { ChatLane, ChatRouteSettings, ChatRoutesView, ModelPick } from "@pios/contracts";
import { formatFullModelDisplay, type ChannelOption } from "../api/catalog.ts";
import { ChevronDownIcon } from "./Icons.tsx";
import { ModelPickerPopover } from "./ModelPickerPopover.tsx";

interface SettingsChatRoutesCardProps {
  readonly channels: readonly ChannelOption[];
  readonly mainModel: ModelPick;
  readonly routes: ChatRoutesView | null;
  readonly busy: boolean;
  readonly onSave: (next: Pick<ChatRouteSettings, "front" | "brain">) => Promise<boolean>;
}

const LANE_META: readonly {
  readonly lane: ChatLane;
  readonly title: string;
  readonly desc: string;
  readonly popoverTitle: string;
}[] = [
  {
    lane: "front",
    title: "前台快模型",
    desc: "负责日常聊天、快速判断与轻查询；不单独指定时自动沿用派司主模型。",
    popoverTitle: "选择前台快模型",
  },
  {
    lane: "brain",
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
  onSave,
}: SettingsChatRoutesCardProps) {
  const [openLane, setOpenLane] = useState<ChatLane | null>(null);
  const [openUp, setOpenUp] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openLane) return;
    const onDown = (e: MouseEvent) => {
      if (hostRef.current && e.target instanceof Node && !hostRef.current.contains(e.target)) {
        setOpenLane(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenLane(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [openLane]);

  const frontCustom = routes?.front ?? null;
  const brainCustom = routes?.brain ?? null;
  const effectiveFront = routes?.effective.front ?? frontCustom ?? mainModel;
  const effectiveBrain = routes?.effective.brain ?? brainCustom ?? mainModel;

  const handlePick = (lane: ChatLane, pick: ModelPick) => {
    const next: Pick<ChatRouteSettings, "front" | "brain"> = {
      front: lane === "front" ? pick : frontCustom,
      brain: lane === "brain" ? pick : brainCustom,
    };
    void onSave(next);
  };

  const handleReset = (lane: ChatLane) => {
    const next: Pick<ChatRouteSettings, "front" | "brain"> = {
      front: lane === "front" ? null : frontCustom,
      brain: lane === "brain" ? null : brainCustom,
    };
    setOpenLane(null);
    void onSave(next);
  };

  const toggleLane = (lane: ChatLane, trigger: HTMLButtonElement) => {
    if (openLane === lane) {
      setOpenLane(null);
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    setOpenUp(spaceBelow < 360 && spaceAbove > spaceBelow);
    setOpenLane(lane);
  };

  return (
    <section
      className={`set-card${openLane ? " has-open-popover" : ""}`}
      id="settings-chat-routes-card"
      data-settings-chat-routes="true"
      ref={hostRef}
    >
      <div className="set-card-title">
        <span>前台与总控大脑分流模型</span>
        <span className="tag">{busy ? "保存中…" : "自动智能分流"}</span>
      </div>
      <div className="set-row-desc" style={{ marginTop: -4 }}>
        系统会自动判断哪些对话由前台秒回、哪些深度任务交由总控大脑处理，无需在聊天页手动切换。
      </div>

      <div className="chat-routes-list">
        {LANE_META.map(meta => {
          const isCustom = meta.lane === "front" ? Boolean(frontCustom) : Boolean(brainCustom);
          const effective = meta.lane === "front" ? effectiveFront : effectiveBrain;
          const displayLabel = formatFullModelDisplay(effective, channels);
          const isOpen = openLane === meta.lane;

          return (
            <div
              key={meta.lane}
              className={`chat-route-row${isOpen ? " is-open" : ""}`}
              data-chat-route-row={meta.lane}
            >
              <div className="chat-route-info">
                <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 13.5 }}>{meta.title}</strong>
                  <span className={`tag${isCustom ? " tag-accent" : ""}`}>
                    {isCustom ? "已独立指定" : "跟随主模型"}
                  </span>
                </div>
                <div className="set-row-desc">{meta.desc}</div>
              </div>

              <div className="chat-route-actions">
                {isCustom && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-route-reset={meta.lane}
                    disabled={busy}
                    onClick={() => handleReset(meta.lane)}
                  >
                    恢复默认
                  </button>
                )}
                <div className={`chat-route-popover-host${isOpen && openUp ? " is-open-up" : ""}`}>
                  <button
                    type="button"
                    className="composer-model-btn"
                    data-route-picker={meta.lane}
                    aria-haspopup="dialog"
                    aria-expanded={isOpen}
                    disabled={busy || channels.length === 0}
                    onClick={e => toggleLane(meta.lane, e.currentTarget)}
                  >
                    <span className="composer-model-label">{displayLabel}</span>
                    <ChevronDownIcon />
                  </button>

                  {isOpen && (
                    <ModelPickerPopover
                      channels={channels}
                      current={effective}
                      title={meta.popoverTitle}
                      subtitle="选择后会立即保存，未配置时默认沿用派司主模型。"
                      showSettingsLink={false}
                      onSelect={pick => handlePick(meta.lane, pick)}
                      onClose={() => setOpenLane(null)}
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

import { useEffect, useMemo, useRef, useState } from "react";
import type { ModelPick, VoiceModelCandidateDiagnosis } from "@pios/contracts";
import {
  channelSupportsFast, findCatalogModel, formatThinkingLabel, getThinkingMeta, resolveChannelFilterGroup,
  type ChannelOption,
} from "../api/catalog.ts";
import { useSlidingIndicator } from "../hooks/useSlidingIndicator.ts";
import { SearchIcon } from "./Icons.tsx";

export function sanitizeModelPick(
  channels: readonly ChannelOption[],
  pick: ModelPick,
): ModelPick {
  const info = findCatalogModel(channels, pick.provider, pick.model);
  const levels = info.model.thinkingLevels;
  let thinking: string | null;
  if (levels.length === 0) {
    thinking = null;
  } else if (info.model.allowDefaultThinking) {
    thinking = pick.thinking && levels.includes(pick.thinking) ? pick.thinking : null;
  } else {
    thinking = pick.thinking && levels.includes(pick.thinking)
      ? pick.thinking
      : (info.model.defaultThinking && levels.includes(info.model.defaultThinking)
        ? info.model.defaultThinking
        : (levels[0] ?? null));
  }
  const fast = Boolean(pick.fast && info.model.supportsFast);
  return {
    provider: info.channel.id,
    model: info.model.id,
    thinking,
    fast,
  };
}

type ChannelFilterId = "all" | "api" | "antigravity" | "claude-code" | "codex" | "opencode" | "muse";

const CHANNEL_FILTERS: readonly { readonly id: ChannelFilterId; readonly label: string }[] = [
  { id: "all", label: "全部" },
  { id: "api", label: "API 渠道" },
  { id: "antigravity", label: "Antigravity" },
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "opencode", label: "OpenCode" },
  { id: "muse", label: "Muse" },
];

const BAR_HEIGHTS = [3, 5, 7, 9, 10] as const;

export type PickerPlacement = "above-right" | "above-left" | "below-right" | "below-left";

interface ModelPickerPopoverProps {
  readonly channels: readonly ChannelOption[];
  readonly current: ModelPick | null;
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly showSettingsLink?: boolean | undefined;
  readonly placement?: PickerPlacement | undefined;
  readonly closeOnModelPick?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly visionOnlyHint?: boolean | undefined;
  readonly voiceSlot?: "voiceFast" | "voiceSlow" | undefined;
  readonly candidates?: readonly VoiceModelCandidateDiagnosis[] | undefined;
  readonly onSelect: (next: ModelPick) => void;
  readonly onClose: () => void;
  readonly onOpenSettings?: (() => void) | undefined;
}

export function ModelPickerPopover({
  channels,
  current,
  title = "模型与思考等级",
  subtitle,
  showSettingsLink = true,
  placement = "above-right",
  closeOnModelPick = false,
  disabled = false,
  visionOnlyHint = false,
  voiceSlot = "voiceFast",
  candidates,
  onSelect,
  onClose,
  onOpenSettings,
}: ModelPickerPopoverProps) {
  const [searchText, setSearchText] = useState("");
  const [channelFilter, setChannelFilter] = useState<ChannelFilterId>("all");
  const [draft, setDraft] = useState<ModelPick | null>(current);
  const filterHostRef = useRef<HTMLDivElement | null>(null);
  const filterInd = useSlidingIndicator(filterHostRef, {
    activeSelector: ".mp-fpill.is-active",
    activeKey: channelFilter,
    radius: "var(--r-pill)",
  });

  useEffect(() => {
    setDraft(current);
  }, [current?.provider, current?.model, current?.thinking, current?.fast]);

  const candidateMap = useMemo(() => {
    const map = new Map<string, VoiceModelCandidateDiagnosis>();
    for (const item of candidates ?? []) {
      map.set(`${item.provider}\0${item.model}`, item);
    }
    return map;
  }, [candidates]);

  const currentInfo = draft ? findCatalogModel(channels, draft.provider, draft.model) : null;
  const currentChannelKind = currentInfo?.channel.kind;
  const canConfigureFast = Boolean(currentChannelKind && channelSupportsFast(currentChannelKind));
  const fastDisabledReason = currentChannelKind === "codex"
    ? "Codex 未上报此模型加速标记；若账号支持，可在「渠道设置 → Codex」手动开启。"
    : canConfigureFast
      ? "未检测到此模型加速标记；若上游支持，可在渠道编辑中手动勾选。"
      : "当前通道协议不支持响应加速。";

  const flatModels = useMemo(
    () => channels.flatMap(ch => {
      const group = resolveChannelFilterGroup(ch);
      return ch.models.map(m => {
        const diag = candidateMap.get(`${ch.id}\0${m.id}`) ?? null;
        const supportsVision = diag ? diag.supportsImageInput : Boolean(m.supportsImageInput);
        const canUseVision = diag
          ? (voiceSlot === "voiceSlow" ? diag.canUseAsVoiceSlow : diag.canUseAsVoiceFast)
          : supportsVision;
        const blockedReason = !visionOnlyHint || canUseVision
          ? null
          : (!supportsVision ? "仅文本，不可用于看图操控" : (diag?.reason ?? "暂不可用于看图操控"));
        return { channel: ch, model: m, group, diag, supportsVision, canUseVision, blockedReason };
      });
    }),
    [channels, candidateMap, visionOnlyHint, voiceSlot],
  );

  const recommendedKey = useMemo(() => {
    if (!visionOnlyHint) return null;
    const hit = flatModels.find(entry => entry.canUseVision);
    return hit ? `${hit.channel.id}\0${hit.model.id}` : null;
  }, [flatModels, visionOnlyHint]);

  const visionReadyCount = useMemo(
    () => flatModels.filter(entry => entry.canUseVision).length,
    [flatModels],
  );

  const filteredModels = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const list = flatModels.filter(entry => {
      if (channelFilter !== "all" && entry.group !== channelFilter) return false;
      if (!q) return true;
      return entry.model.name.toLowerCase().includes(q)
        || entry.model.id.toLowerCase().includes(q)
        || entry.channel.name.toLowerCase().includes(q)
        || entry.model.desc.toLowerCase().includes(q);
    });
    if (!visionOnlyHint) return list;
    const rank = (entry: (typeof list)[number]) => (entry.canUseVision ? 0 : entry.supportsVision ? 1 : 2);
    return [...list].sort((a, b) => rank(a) - rank(b));
  }, [flatModels, channelFilter, searchText, visionOnlyHint]);

  const handleModelClick = (provider: string, modelId: string, blocked: boolean) => {
    if (disabled || blocked) return;
    const next = sanitizeModelPick(channels, {
      provider,
      model: modelId,
      thinking: draft?.thinking ?? null,
      fast: draft?.fast ?? false,
    });
    setDraft(next);
    onSelect(next);
    if (closeOnModelPick) onClose();
  };

  const handleThinkingClick = (level: string | null) => {
    if (disabled || !draft) return;
    const info = findCatalogModel(channels, draft.provider, draft.model);
    if (level === null) {
      if (!info.model.allowDefaultThinking) return;
    } else if (!info.model.thinkingLevels.includes(level)) {
      return;
    }
    const next = sanitizeModelPick(channels, { ...draft, thinking: level });
    setDraft(next);
    onSelect(next);
  };

  const handleFastToggle = () => {
    if (disabled || !draft) return;
    const info = findCatalogModel(channels, draft.provider, draft.model);
    if (!info.model.supportsFast) return;
    const next = sanitizeModelPick(channels, { ...draft, fast: !draft.fast });
    setDraft(next);
    onSelect(next);
  };

  return (
    <div
      className={`mp-popover is-${placement}`}
      id="gm-model-popover"
      role="dialog"
      aria-label={title}
      data-model-picker-dual="true"
    >
      <div className="mp-head">
        <div className="mp-head-row">
          <div className="mp-search">
            <SearchIcon />
            <input
              type="search"
              value={searchText}
              onChange={e => setSearchText(e.target.value)}
              placeholder="搜索模型名或渠道…"
              aria-label="搜索模型名或渠道"
              data-mp-search="true"
            />
          </div>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            完成
          </button>
        </div>

        <div
          ref={filterHostRef}
          className="mp-filter-pills pios-slide-host"
          role="tablist"
          aria-label="按渠道筛选模型"
          data-sliding-ready={filterInd.ready ? "true" : undefined}
        >
          <span
            ref={filterInd.indicatorRef}
            className="pios-seg-indicator"
            data-ready={filterInd.ready ? "true" : "false"}
            aria-hidden="true"
          />
          {CHANNEL_FILTERS.map(f => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={channelFilter === f.id}
              className={`mp-fpill${channelFilter === f.id ? " is-active" : ""}`}
              data-mp-filter={f.id}
              onClick={() => setChannelFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {flatModels.length === 0 ? (
        <div className="notice-box" style={{ margin: 12 }}>
          目前还没有已启用的模型，请先去「设置 › 模型与连接」添加渠道并勾选启用。
        </div>
      ) : (
        <div className="mp-body">
          <div className="mp-col-models scroller" role="listbox" aria-label="可选模型列表">
            {visionOnlyHint && visionReadyCount === 0 && (
              <div className="mp-vision-note" role="status" data-mp-vision-empty-hint="true">
                当前已启用的模型暂不支持看图或渠道未就绪，可在下方「已保存的 API 渠道」或「已启用模型」中开启支持看图的模型。
              </div>
            )}
            {filteredModels.length === 0 ? (
              <div className="mp-effort-empty">没有找到匹配的模型，试试清空筛选或搜索关键词。</div>
            ) : (
              filteredModels.map(({ channel, model, diag, supportsVision, canUseVision, blockedReason }) => {
                const key = `${channel.id}\0${model.id}`;
                const isSelected = Boolean(draft && draft.provider === channel.id && draft.model === model.id);
                const blocked = Boolean(visionOnlyHint && !canUseVision);
                const isRecommended = Boolean(visionOnlyHint && key === recommendedKey);
                const showReadyBadge = Boolean((visionOnlyHint || diag) && canUseVision);
                return (
                  <button
                    key={`${channel.id}:${model.id}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={blocked || undefined}
                    disabled={disabled || blocked}
                    className={`mp-model-row${isSelected ? " is-selected" : ""}${blocked ? " is-vision-blocked" : ""}`}
                    data-model={model.id}
                    data-provider={channel.id}
                    data-supports-vision={supportsVision ? "true" : "false"}
                    data-vision-usable={canUseVision ? "true" : "false"}
                    onClick={() => handleModelClick(channel.id, model.id, blocked)}
                  >
                    <span className="mp-model-info">
                      <span className="mp-model-name-row">
                        <span className="mp-model-name">{model.name}</span>
                        <span
                          className={`mp-cap-badge ${supportsVision ? "is-vision" : "is-text"}`}
                          data-mp-vision-badge={supportsVision ? "vision" : "text"}
                        >
                          {supportsVision ? "看图" : "仅文本"}
                        </span>
                        {showReadyBadge && (
                          <span
                            className={`mp-cap-badge ${isRecommended ? "is-recommended" : "is-ready"}`}
                            data-mp-ready-badge={isRecommended ? "recommended" : "ready"}
                          >
                            {isRecommended ? "推荐" : "就绪"}
                          </span>
                        )}
                      </span>
                      <span className="mp-model-src">
                        {blockedReason ? `${channel.name} · ${blockedReason}` : channel.name}
                      </span>
                    </span>
                    <span className="mp-check" aria-hidden="true">{isSelected ? "✓" : ""}</span>
                  </button>
                );
              })
            )}
          </div>

          <div className="mp-col-effort" data-mp-effort-col="true">
            <div>
              <div className="mp-col-title">思考等级</div>
              {!currentInfo || !draft ? (
                <div className="mp-effort-empty">
                  请在左侧选择一个支持看图的就绪模型。
                </div>
              ) : currentInfo.model.thinkingLevels.length > 0 ? (
                <div className="mp-effort-list" role="radiogroup" aria-label="思考等级">
                  {currentInfo.model.allowDefaultThinking && (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={draft.thinking === null}
                      disabled={disabled}
                      className={`mp-effort-row${draft.thinking === null ? " is-selected" : ""}`}
                      data-mp-effort="default"
                      onClick={() => handleThinkingClick(null)}
                    >
                      <span className="mp-effort-left">
                        <span className="mp-bars" aria-hidden="true">
                          {BAR_HEIGHTS.map((h, idx) => (
                            <span key={idx} className="mp-bar" style={{ height: h }} />
                          ))}
                        </span>
                        <span className="mp-effort-label">默认</span>
                        <span className="mp-effort-hint">不额外传参</span>
                      </span>
                      <span className="mp-check" aria-hidden="true">{draft.thinking === null ? "✓" : ""}</span>
                    </button>
                  )}
                  {currentInfo.model.thinkingLevels.map(lvl => {
                    const meta = getThinkingMeta(lvl);
                    const isPicked = draft.thinking === lvl;
                    return (
                      <button
                        key={lvl}
                        type="button"
                        role="radio"
                        aria-checked={isPicked}
                        disabled={disabled}
                        className={`mp-effort-row${isPicked ? " is-selected" : ""}`}
                        data-mp-effort={lvl}
                        onClick={() => handleThinkingClick(lvl)}
                      >
                        <span className="mp-effort-left">
                          <span className="mp-bars" aria-hidden="true">
                            {BAR_HEIGHTS.map((h, idx) => (
                              <span
                                key={idx}
                                className={`mp-bar${idx < meta.bars ? " is-on" : ""}`}
                                style={{ height: h }}
                              />
                            ))}
                          </span>
                          <span className="mp-effort-label">{formatThinkingLabel(lvl)}</span>
                          <span className="mp-effort-hint">{meta.hint}</span>
                        </span>
                        <span className="mp-check" aria-hidden="true">{isPicked ? "✓" : ""}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="mp-effort-empty">
                  该模型使用标准推理，无需调节思考等级。
                </div>
              )}
            </div>

            {currentInfo && draft && (
              <>
                <div className={`mp-fast-row${currentInfo.model.supportsFast ? "" : " is-disabled"}`}>
                  <span>⚡ 响应加速</span>
                  <button
                    type="button"
                    className="switch-btn"
                    role="switch"
                    data-mp-fast-switch="true"
                    aria-checked={Boolean(draft.fast && currentInfo.model.supportsFast)}
                    disabled={disabled || !currentInfo.model.supportsFast}
                    aria-label="切换响应加速"
                    onClick={handleFastToggle}
                  />
                </div>
                {!currentInfo.model.supportsFast && (
                  <div className="mp-fast-hint" data-mp-fast-hint="true">
                    <span>{fastDisabledReason}</span>
                    {canConfigureFast && onOpenSettings && (
                      <button
                        type="button"
                        className="mp-fast-hint-link"
                        data-mp-fast-settings="true"
                        onClick={onOpenSettings}
                      >
                        去设置 →
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <div className="mp-foot">
        <span>{subtitle ?? "仅对后续新消息生效，不改写历史记录"}</span>
        {showSettingsLink && onOpenSettings && (
          <button
            type="button"
            className="mp-foot-link"
            data-mp-settings-link="true"
            onClick={onOpenSettings}
          >
            去管理渠道与额度 →
          </button>
        )}
      </div>
    </div>
  );
}

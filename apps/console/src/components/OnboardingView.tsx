import { useMemo, useState } from "react";
import {
  PRODUCT_MANIFEST as product, type ChannelKind, type CliStatus, type CompanySetup, type ModelRef,
  type RuntimeView,
} from "@pios/contracts";
import { channelName, CHANNEL_KIND_LABELS, detectHostPlatform, formatThinkingLabel } from "../api/catalog.ts";
import { formatCapabilityBadges } from "../api/model-presets.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import { BrandIcon, MoonIcon, SunIcon } from "./Icons.tsx";
import { OnboardingChannelStep } from "./OnboardingChannelStep.tsx";

interface OnboardingViewProps {
  readonly runtimeView: RuntimeView;
  readonly cliStatus: CliStatus | null;
  readonly resolvedTheme: "light" | "dark";
  readonly onToggleTheme: () => void;
  readonly modelActions: ModelWorkbenchActions;
  readonly onInitialize: (setup: CompanySetup) => Promise<boolean>;
}

export function OnboardingView({
  runtimeView,
  cliStatus,
  resolvedTheme,
  onToggleTheme,
  modelActions,
  onInitialize,
}: OnboardingViewProps) {
  const [selectedGmKey, setSelectedGmKey] = useState<string>("");
  const [gmThinking, setGmThinking] = useState<string | null>(null);
  const [gmFast, setGmFast] = useState(false);
  const [excludedModels, setExcludedModels] = useState<readonly string[]>([]);
  const [starting, setStarting] = useState(false);

  const platform = detectHostPlatform();

  const readyModels = useMemo(() => {
    const activeChannels = new Set(runtimeView.accounts.filter(a => a.active).map(a => a.channel));
    const list: {
      readonly key: string;
      readonly provider: string;
      readonly model: string;
      readonly kind: ChannelKind;
      readonly thinkingLevels: readonly string[];
      readonly supportsFast: boolean;
      readonly supportsImageInput: boolean;
    }[] = [];
    for (const ch of runtimeView.channels) {
      if (!activeChannels.has(ch.id)) continue;
      const platModels = ch.models.filter(m => m.platform === platform);
      const pool = platModels.length > 0 ? platModels : ch.models;
      for (const m of pool) {
        list.push({
          key: `${ch.id}\0${m.id}`,
          provider: ch.id,
          model: m.id,
          kind: ch.kind,
          thinkingLevels: m.capabilities.exactThinkingLevels,
          supportsFast: m.capabilities.supportsFast,
          supportsImageInput: m.capabilities.supportsImageInput,
        });
      }
    }
    return list;
  }, [runtimeView, platform]);

  const activeGm = readyModels.find(m => m.key === selectedGmKey) ?? readyModels[0] ?? null;

  const handleStartCompany = async () => {
    if (!activeGm) return;
    setStarting(true);
    try {
      const allowedModels: ModelRef[] = readyModels
        .filter(m => m.key === activeGm.key || !excludedModels.includes(m.key))
        .map(m => ({ provider: m.provider, model: m.model }));
      const chosenThinking = gmThinking && activeGm.thinkingLevels.includes(gmThinking)
        ? gmThinking
        : (activeGm.thinkingLevels[0] ?? null);
      const setup: CompanySetup = {
        allowedModels,
        executive: {
          title: "派司",
          responsibilities: ["与你对话、拆解目标、按需拉起专长小组协作落地并把关最终交付"],
          persona: "直接、靠谱、清晰，用日常大白话汇报进展，不堆术语",
          modelRoute: {
            provider: activeGm.provider,
            model: activeGm.model,
            thinking: chosenThinking,
            fast: gmFast && activeGm.supportsFast,
          },
          skillRefs: [],
          toolCaps: [],
          workspaceTemplate: "executive",
          hireReason: "主助理派司",
        },
      };
      await onInitialize(setup);
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="onboard-shell scroller" id="onboarding-view">
      <header className="onboard-top">
        <div className="brand" style={{ padding: 0 }}>
          <span className="brand-mark"><BrandIcon /></span>
          <strong className="brand-name">{product.productName}</strong>
          <span style={{ color: "var(--text-tertiary)", fontSize: 13 }}>{product.zhName}</span>
        </div>
        <button type="button" className="subtle-btn" onClick={onToggleTheme}>
          {resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
          <span>{resolvedTheme === "dark" ? "浅色外观" : "深色外观"}</span>
        </button>
      </header>

      <main className="onboard-main">
        <div className="onboard-hero">
          <h1>欢迎使用 {product.productName} · {product.zhName}</h1>
          <p>
            不用预先建小组，也不用背接口地址。先选直连 API 一键拉取模型，或一键安装登录官方订阅工具，再挑一个默认模型给派司，马上就能聊天干活。
          </p>
        </div>

        <OnboardingChannelStep
          runtimeView={runtimeView}
          cliStatus={cliStatus}
          readyCount={readyModels.length}
          actions={modelActions}
          onFirstModelSaved={key => { if (!selectedGmKey) setSelectedGmKey(key); }}
        />

        <section className="set-card" aria-label="第二步：选择派司默认模型并开始使用">
          <div className="set-card-title">
            <span>第二步 · 为派司选好默认模型</span>
            <span className={`tag${readyModels.length > 0 ? " tag-ok" : ""}`}>
              {readyModels.length > 0 ? `可选 ${readyModels.length} 个模型` : "请先完成第一步"}
            </span>
          </div>

          {readyModels.length === 0 ? (
            <div className="notice-box">
              先在上面保存一个 API 渠道，或完成任一官方订阅工具的独立登录，这里就会自动列出可供派司挑选的真实模型。
            </div>
          ) : (
            <>
              <div className="model-grid">
                {readyModels.map(item => {
                  const isGm = activeGm?.key === item.key;
                  const isAllowed = isGm || !excludedModels.includes(item.key);
                  const badges = formatCapabilityBadges({
                    supportsImageInput: item.supportsImageInput,
                    exactThinkingLevels: item.thinkingLevels,
                    supportsFast: item.supportsFast,
                  });
                  return (
                    <div key={item.key} className={`model-card${isGm ? " is-selected" : ""}`}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <strong style={{ fontSize: 13.5, overflowWrap: "anywhere" }}>
                          {channelName(runtimeView, item.provider)} · {item.model}
                        </strong>
                        {isGm ? (
                          <span className="tag tag-accent">派司默认</span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ height: 22, padding: "0 6px", fontSize: 12 }}
                            onClick={() => {
                              setSelectedGmKey(item.key);
                              setGmThinking(item.thinkingLevels[0] ?? null);
                              setGmFast(false);
                            }}
                          >
                            设为默认
                          </button>
                        )}
                      </div>
                      {badges.length > 0 && (
                        <div className="cap-badge-row">
                          {badges.map(b => (
                            <span key={b.label} className={`tag${b.tone === "ok" ? " tag-ok" : " tag-accent"}`}>
                              {b.label}
                            </span>
                          ))}
                        </div>
                      )}
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, color: "var(--text-secondary)" }}>
                        <span>{CHANNEL_KIND_LABELS[item.kind]}</span>
                        {!isGm && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ height: 22, padding: "0 6px", fontSize: 12 }}
                            onClick={() =>
                              setExcludedModels(prev =>
                                prev.includes(item.key) ? prev.filter(k => k !== item.key) : [...prev, item.key],
                              )
                            }
                          >
                            {isAllowed ? "已启用" : "暂不启用"}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {activeGm && (activeGm.thinkingLevels.length > 0 || activeGm.supportsFast) && (
                <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", fontSize: 12.5, color: "var(--text-secondary)" }}>
                  {activeGm.thinkingLevels.length > 0 && (
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span>默认思考深度</span>
                      <div className="seg-group" style={{ flexWrap: "wrap" }}>
                        {activeGm.thinkingLevels.map(lvl => (
                          <button
                            key={lvl}
                            type="button"
                            className="seg-btn"
                            aria-pressed={(gmThinking ?? activeGm.thinkingLevels[0]) === lvl}
                            onClick={() => setGmThinking(lvl)}
                          >
                            {formatThinkingLabel(lvl)}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {activeGm.supportsFast && (
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span>默认响应加速</span>
                      <button
                        type="button"
                        className="switch-btn"
                        role="switch"
                        aria-checked={gmFast}
                        aria-label="默认响应加速"
                        onClick={() => setGmFast(prev => !prev)}
                      />
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: 4 }}>
                <button
                  type="button"
                  id="btn-onboard-start"
                  className="btn btn-primary"
                  disabled={starting}
                  onClick={() => void handleStartCompany()}
                >
                  {starting ? "正在准备…" : "开始使用派司"}
                </button>
              </div>
            </>
          )}
        </section>
      </main>
    </div>
  );
}

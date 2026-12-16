import { useMemo, useState } from "react";
import {
  PRODUCT_MANIFEST as product, type ChannelKind, type CompanySetup, type ModelRef,
  type RuntimeView, type SettingsChange,
} from "@pios/contracts";
import { CHANNEL_KIND_LABELS, detectHostPlatform, formatThinkingLabel } from "../api/catalog.ts";
import { BrandIcon, MoonIcon, SunIcon } from "./Icons.tsx";
import { OnboardingChannelStep } from "./OnboardingChannelStep.tsx";

interface OnboardingViewProps {
  readonly runtimeView: RuntimeView;
  readonly resolvedTheme: "light" | "dark";
  readonly onToggleTheme: () => void;
  readonly onChangeSettings: (change: SettingsChange, successMsg?: string) => Promise<RuntimeView | null>;
  readonly onInitialize: (setup: CompanySetup) => Promise<boolean>;
}

export function OnboardingView({
  runtimeView,
  resolvedTheme,
  onToggleTheme,
  onChangeSettings,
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
          title: "总经理",
          responsibilities: ["与老板对话、拆解目标、建部门协调落地并把关最终交付"],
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
          hireReason: "公司唯一总经理",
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
          <h1>开启你的 {product.productName} 公司</h1>
          <p>不用预先建部门，也不用填繁琐表格。只需两步：连上一个模型渠道和账号，再给总经理挑好默认模型，马上就能聊天干活。</p>
        </div>

        <OnboardingChannelStep
          runtimeView={runtimeView}
          readyCount={readyModels.length}
          onChangeSettings={onChangeSettings}
          onFirstModelSaved={key => { if (!selectedGmKey) setSelectedGmKey(key); }}
        />

        <section className="set-card" aria-label="第二步：选择总经理默认模型并开启公司">
          <div className="set-card-title">
            <span>第二步 · 为总经理选好默认模型</span>
            <span className="tag">{readyModels.length > 0 ? "就差这一步" : "请先完成第一步"}</span>
          </div>

          {readyModels.length === 0 ? (
            <div className="notice-box">先在上面保存至少一个渠道和账号，这里就会自动列出可供总经理挑选的模型。</div>
          ) : (
            <>
              <div className="model-grid">
                {readyModels.map(item => {
                  const isGm = activeGm?.key === item.key;
                  const isAllowed = isGm || !excludedModels.includes(item.key);
                  return (
                    <div key={item.key} className={`model-card${isGm ? " is-selected" : ""}`}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <strong style={{ fontSize: 13.5 }}>{item.provider} · {item.model}</strong>
                        {isGm ? (
                          <span className="tag tag-accent">总经理默认</span>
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
                            {isAllowed ? "已允许公司使用" : "暂不启用"}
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
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span>默认思考深度</span>
                      <div className="seg-group">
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
                  {starting ? "正在开启…" : "开启我的公司"}
                </button>
              </div>
            </>
          )}
        </section>
      </main>
    </div>
  );
}

import { useState } from "react";
import type { ChannelKind, RuntimeView, SettingsChange } from "@pios/contracts";
import {
  API_CHANNEL_KINDS, buildChannelDefinition, CHANNEL_KIND_LABELS, CHANNEL_KIND_NOTES,
  channelSupportsFast, detectHostPlatform, isCliChannelKind,
} from "../api/catalog.ts";

type ChannelCategory = "api" | "antigravity" | "codex" | "claude-code" | "opencode";

const CATEGORY_TABS: readonly { readonly id: ChannelCategory; readonly label: string }[] = [
  { id: "api", label: "直连 API" },
  { id: "antigravity", label: "反重力" },
  { id: "codex", label: "Codex" },
  { id: "claude-code", label: "Claude" },
  { id: "opencode", label: "OpenCode" },
];

const THINK_PRESETS: readonly { readonly id: string; readonly label: string }[] = [
  { id: "low", label: "低" },
  { id: "medium", label: "中" },
  { id: "high", label: "高" },
];

interface OnboardingChannelStepProps {
  readonly runtimeView: RuntimeView;
  readonly readyCount: number;
  readonly onChangeSettings: (change: SettingsChange, successMsg?: string) => Promise<RuntimeView | null>;
  readonly onFirstModelSaved: (key: string) => void;
}

export function OnboardingChannelStep({
  runtimeView,
  readyCount,
  onChangeSettings,
  onFirstModelSaved,
}: OnboardingChannelStepProps) {
  const [category, setCategory] = useState<ChannelCategory>("api");
  const [apiKind, setApiKind] = useState<ChannelKind>("openai");
  const [channelId, setChannelId] = useState("openai-main");
  const [endpoint, setEndpoint] = useState("");
  const [modelsText, setModelsText] = useState("gpt-5.4");
  const [thinkingLevels, setThinkingLevels] = useState<readonly string[]>([]);
  const [supportsFast, setSupportsFast] = useState(false);
  const [accountId, setAccountId] = useState("main");
  const [anonymousAuth, setAnonymousAuth] = useState(false);
  const [secret, setSecret] = useState("");
  const [proxyId, setProxyId] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const effectiveKind: ChannelKind = category === "api" ? apiKind : category;
  const isCli = isCliChannelKind(effectiveKind);
  const fastSupported = channelSupportsFast(effectiveKind);
  const platform = detectHostPlatform();

  const handleCategoryChange = (next: ChannelCategory) => {
    setCategory(next);
    setFormError(null);
    if (next === "api") {
      setChannelId("openai-main");
      setModelsText("gpt-5.4");
    } else if (next === "antigravity") {
      setChannelId("antigravity");
      setModelsText("gemini-4-neon");
      setSupportsFast(false);
    } else if (next === "codex") {
      setChannelId("codex");
      setModelsText("gpt-5.4-codex");
    } else if (next === "claude-code") {
      setChannelId("claude");
      setModelsText("claude-opus-4-6");
      setSupportsFast(false);
    } else {
      setChannelId("opencode");
      setModelsText("deepseek-r2");
      setSupportsFast(false);
    }
  };

  const toggleThinkPreset = (lvl: string) => {
    setThinkingLevels(prev => (prev.includes(lvl) ? prev.filter(x => x !== lvl) : [...prev, lvl]));
  };

  const handleSave = async () => {
    setFormError(null);
    const cleanId = channelId.trim();
    const cleanAccount = accountId.trim();
    const modelIds = modelsText.split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(cleanId)) {
      setFormError("渠道名称请用英文字母或数字开头，例如 openai-main 或 loop。");
      return;
    }
    if (!isCli && !endpoint.trim()) {
      setFormError("请填写完整的模型接口地址，例如 https://... 或本地地址 http://127.0.0.1:端口。");
      return;
    }
    if (modelIds.length === 0) {
      setFormError("请至少填写一个模型名称。");
      return;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(cleanAccount)) {
      setFormError("账号名称请用英文字母或数字开头，例如 main。");
      return;
    }
    const useAnon = !isCli && effectiveKind === "openai-compatible" && anonymousAuth;
    if (!isCli && !useAnon && !secret.trim()) {
      setFormError("请填写访问密钥（仅在保存时写入本机私密空间，界面不会回显）。");
      return;
    }

    setSaving(true);
    try {
      let currentView: RuntimeView = runtimeView;
      const cleanProxyId = proxyId.trim();
      const cleanProxyUrl = proxyUrl.trim();
      let boundProxyId: string | null = null;
      if (cleanProxyId && cleanProxyUrl) {
        const afterProxy = await onChangeSettings({
          kind: "proxy.put",
          expectedRevision: currentView.revision,
          proxy: { id: cleanProxyId, url: cleanProxyUrl },
        });
        if (!afterProxy) return;
        currentView = afterProxy;
        boundProxyId = cleanProxyId;
      }

      const def = buildChannelDefinition({
        id: cleanId,
        kind: effectiveKind,
        endpoint: isCli ? undefined : endpoint.trim(),
        modelIds,
        thinkingLevels,
        supportsFast: supportsFast && fastSupported,
        platform,
      });

      const afterChannel = await onChangeSettings({
        kind: "channel.put",
        expectedRevision: currentView.revision,
        channel: def,
      });
      if (!afterChannel) return;
      currentView = afterChannel;

      const auth = isCli
        ? (effectiveKind === "antigravity" ? "google_official" : "managed")
        : (useAnon ? "anonymous" : "api_key");
      const rawSecret = !isCli && auth === "api_key" ? secret.trim() : undefined;

      const afterAccount = await onChangeSettings(
        {
          kind: "account.put",
          expectedRevision: currentView.revision,
          account: { channel: cleanId, id: cleanAccount, auth, proxyId: boundProxyId },
          ...(rawSecret !== undefined ? { secret: rawSecret } : {}),
        },
        `已连上渠道「${cleanId}」和账号「${cleanAccount}」`,
      );
      if (afterAccount) {
        setSecret("");
        setProxyId("");
        setProxyUrl("");
        if (modelIds[0]) onFirstModelSaved(`${cleanId}\0${modelIds[0]}`);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="set-card" aria-label="第一步：连接模型渠道与账号">
      <div className="set-card-title">
        <span>第一步 · 连接模型渠道与账号</span>
        <span className={`tag${readyCount > 0 ? " tag-ok" : " tag-accent"}`}>
          {readyCount > 0 ? `已就绪 ${runtimeView.channels.length} 个渠道` : "必填"}
        </span>
      </div>

      {runtimeView.channels.length > 0 && (
        <div className="notice-box ok">
          已登记渠道：
          {runtimeView.channels.map(ch => {
            const accs = runtimeView.accounts.filter(a => a.channel === ch.id);
            return ` ${ch.id}（${ch.models.map(m => m.id).join("、")}，${accs.length} 个账号）`;
          }).join("；")}
        </div>
      )}

      <div className="ch-tabs" role="tablist" aria-label="渠道大类">
        {CATEGORY_TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            className="ch-tab"
            aria-selected={category === tab.id}
            onClick={() => handleCategoryChange(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {category === "api" && (
        <div className="seg-group" style={{ flexWrap: "wrap" }} role="radiogroup" aria-label="接口协议">
          {API_CHANNEL_KINDS.map(kind => (
            <button
              key={kind}
              type="button"
              className="seg-btn"
              aria-pressed={apiKind === kind}
              onClick={() => {
                setApiKind(kind);
                if (!channelSupportsFast(kind)) setSupportsFast(false);
              }}
            >
              {CHANNEL_KIND_LABELS[kind].replace("直连 API · ", "")}
            </button>
          ))}
        </div>
      )}

      <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
        {CHANNEL_KIND_NOTES[effectiveKind]}
      </div>

      <div className="form-grid-2">
        <label className="field-label">
          <span>渠道名称</span>
          <input
            id="onboard-channel-id"
            type="text"
            className="text-input"
            value={channelId}
            onChange={e => setChannelId(e.target.value)}
            placeholder="例如 openai-main 或 loop"
          />
        </label>
        <label className="field-label">
          <span>可用模型（多个用逗号隔开）</span>
          <input
            id="onboard-models"
            type="text"
            className="text-input"
            value={modelsText}
            onChange={e => setModelsText(e.target.value)}
            placeholder="例如 gpt-5.4, claude-opus-4-6"
          />
        </label>
      </div>

      {!isCli && (
        <label className="field-label">
          <span>接口地址（完整请求地址）</span>
          <input
            id="onboard-endpoint"
            type="url"
            className="text-input"
            value={endpoint}
            onChange={e => setEndpoint(e.target.value)}
            placeholder={
              effectiveKind === "gemini"
                ? "https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent"
                : "https://api.openai.com/v1/chat/completions 或 http://127.0.0.1:端口"
            }
          />
        </label>
      )}

      <div className="form-grid-2">
        <label className="field-label">
          <span>账号名称</span>
          <input
            id="onboard-account-id"
            type="text"
            className="text-input"
            value={accountId}
            onChange={e => setAccountId(e.target.value)}
            placeholder="例如 main"
          />
        </label>

        {!isCli ? (
          <div className="field-label">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span>访问密钥（不回显）</span>
              {effectiveKind === "openai-compatible" && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ height: 22, fontSize: 12 }}
                  onClick={() => setAnonymousAuth(prev => !prev)}
                >
                  {anonymousAuth ? "改为密钥认证" : "切换为匿名访问"}
                </button>
              )}
            </div>
            {effectiveKind === "openai-compatible" && anonymousAuth ? (
              <div className="notice-box" style={{ padding: "8px 12px" }}>当前兼容接口使用匿名访问，无需密钥。</div>
            ) : (
              <input
                id="onboard-secret"
                type="password"
                autoComplete="off"
                className="text-input"
                value={secret}
                onChange={e => setSecret(e.target.value)}
                placeholder="输入 API 密钥，保存后仅存在本机私密区"
              />
            )}
          </div>
        ) : (
          <div className="notice-box" style={{ alignSelf: "end" }}>
            {effectiveKind === "antigravity"
              ? "使用独立官方账号空间运行，绝不改动你电脑上其它软件的登录。"
              : "使用本实例独立受管目录运行，不读取电脑全局个人账号。"}
          </div>
        )}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", fontSize: 12.5, color: "var(--text-secondary)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span>可选思考档位</span>
          <div className="seg-group">
            {THINK_PRESETS.map(p => (
              <button
                key={p.id}
                type="button"
                className="seg-btn"
                aria-pressed={thinkingLevels.includes(p.id)}
                onClick={() => toggleThinkPreset(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
        {fastSupported && (
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span>支持响应加速</span>
            <button
              type="button"
              className="switch-btn"
              role="switch"
              aria-checked={supportsFast}
              aria-label="支持响应加速"
              onClick={() => setSupportsFast(prev => !prev)}
            />
          </div>
        )}
      </div>

      <details className="fold-steps">
        <summary>可选：为这个账号绑定固定出口代理</summary>
        <div className="form-grid-2" style={{ marginTop: 10 }}>
          <label className="field-label">
            <span>代理名称</span>
            <input
              id="onboard-proxy-id"
              type="text"
              className="text-input"
              value={proxyId}
              onChange={e => setProxyId(e.target.value)}
              placeholder="例如 sg-proxy"
            />
          </label>
          <label className="field-label">
            <span>HTTP 代理地址</span>
            <input
              id="onboard-proxy-url"
              type="url"
              className="text-input"
              value={proxyUrl}
              onChange={e => setProxyUrl(e.target.value)}
              placeholder="http://127.0.0.1:7890"
            />
          </label>
        </div>
      </details>

      {formError && <div className="notice-box warn" role="alert">{formError}</div>}

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button
          type="button"
          id="btn-onboard-save-channel"
          className="btn btn-soft"
          disabled={saving}
          onClick={() => void handleSave()}
        >
          {saving ? "保存中…" : "保存渠道与账号"}
        </button>
      </div>
    </section>
  );
}

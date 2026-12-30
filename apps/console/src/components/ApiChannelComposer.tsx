import { isImeEvent } from "../utils/ime.ts";
import { useMemo, useState } from "react";
import type {
  ApiChannelKind, DiscoveredModel, DiscoveryResult, ModelRef, PromptCacheKeyMode, RuntimeView,
} from "@pios/contracts";
import { ChannelTitleField } from "./ChannelTitleField.tsx";
import { channelName, channelSupportsFast, channelTitleProblem, detectHostPlatform } from "../api/catalog.ts";
import { stripEndpointSuffix } from "../api/channel-edit.ts";
import {
  API_PROTOCOL_OPTIONS, API_PROVIDER_PRESETS, apiConfigurableThinkingLevels, buildFastOverridesMap,
  buildModelsFromSelection, channelSupportsPromptCacheKey, normalizeEndpointPreview, suggestUniqueChannelId,
  type ApiProviderPreset,
} from "../api/model-presets.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import { ApiProtocolSelector, OPENAI_PROTOCOL_OPTIONS, PromptCacheKeyField } from "./ApiChannelEditParts.tsx";
import { ApiModelCapabilitiesPanel } from "./ApiModelCapabilitiesPanel.tsx";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { DiscoveredModelsPicker } from "./DiscoveredModelsPicker.tsx";

interface ApiChannelComposerProps {
  readonly runtimeView: RuntimeView;
  readonly actions: ModelWorkbenchActions;
  readonly showEnableToggle: boolean;
  readonly onSaved?: (info: { readonly channelId: string; readonly firstModelKey: string | null }) => void;
  readonly onCancel?: () => void;
}

export function ApiChannelComposer({
  runtimeView,
  actions,
  showEnableToggle,
  onSaved,
  onCancel,
}: ApiChannelComposerProps) {
  const existingIds = useMemo(() => runtimeView.channels.map(c => c.id), [runtimeView.channels]);
  const initialPreset = API_PROVIDER_PRESETS[0]!;

  const [presetId, setPresetId] = useState(initialPreset.id);
  const [apiKind, setApiKind] = useState<ApiChannelKind>(initialPreset.kind);
  const [title, setTitle] = useState<string | null>(null);
  const [channelId, setChannelId] = useState(() => suggestUniqueChannelId(initialPreset.defaultChannelId, existingIds));
  const [accountId, setAccountId] = useState("main");
  const [endpoint, setEndpoint] = useState(initialPreset.defaultEndpoint);
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [anonymous, setAnonymous] = useState(initialPreset.anonymousDefault);
  const [proxyId, setProxyId] = useState<string | null>(null);
  const [promptCacheKeyMode, setPromptCacheKeyMode] = useState<PromptCacheKeyMode>("auto");
  const [enableAfterSave, setEnableAfterSave] = useState(showEnableToggle);

  const [testing, setTesting] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testBanner, setTestBanner] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);
  const preview = normalizeEndpointPreview(apiKind, endpoint);
  const [discovery, setDiscovery] = useState<DiscoveryResult | null>(null);
  const [searchText, setSearchText] = useState("");
  const [selectedIds, setSelectedIds] = useState<readonly string[]>(() => [...(initialPreset.defaultModels ?? [])]);
  const [manualInput, setManualInput] = useState("");
  const [manualIds, setManualIds] = useState<readonly string[]>(() => [...(initialPreset.defaultModels ?? [])]);
  const [thinkingOverrides, setThinkingOverrides] = useState<Readonly<Record<string, readonly string[]>>>({});
  const [fastOverrides, setFastOverrides] = useState<Readonly<Record<string, boolean>>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const activePreset = API_PROVIDER_PRESETS.find(p => p.id === presetId) ?? initialPreset;
  const allowAnon = apiKind === "openai-compatible";
  const effectiveAnon = allowAnon && anonymous;

  const discoveredMap = useMemo(() => {
    const map = new Map<string, DiscoveredModel>();
    for (const m of discovery?.models ?? []) map.set(m.id, m);
    return map;
  }, [discovery]);

  const applyPreset = (preset: ApiProviderPreset) => {
    setPresetId(preset.id);
    setTitle(null);
    setApiKind(preset.kind);
    setChannelId(suggestUniqueChannelId(preset.defaultChannelId, existingIds));
    setEndpoint(preset.defaultEndpoint);
    setAnonymous(preset.anonymousDefault);
    setPromptCacheKeyMode("auto");
    setTestBanner(null);
    setDiscovery(null);
    const initialModels = preset.defaultModels?.length ? [...preset.defaultModels] : [];
    setSelectedIds(initialModels);
    setManualIds(initialModels);
    setThinkingOverrides({});
    setFastOverrides({});
    setSearchText("");
    setFormError(null);
  };

  const protocolThinkingOptions = apiConfigurableThinkingLevels(apiKind);

  const changeApiKind = (nextKind: ApiChannelKind) => {
    setApiKind(nextKind);
    setEndpoint(prev => stripEndpointSuffix(prev));
    if (nextKind !== "openai-compatible") setAnonymous(false);
    if (!channelSupportsFast(nextKind)) setFastOverrides({});
    if (!channelSupportsPromptCacheKey(nextKind)) setPromptCacheKeyMode("auto");
    const allowed = new Set(apiConfigurableThinkingLevels(nextKind));
    setThinkingOverrides(prev => {
      const pruned: Record<string, readonly string[]> = {};
      for (const [id, levels] of Object.entries(prev)) pruned[id] = levels.filter(l => allowed.has(l));
      return pruned;
    });
    setDiscovery(null);
    setTestBanner(null);
  };

  const toggleModelThinking = (modelId: string, level: string) => {
    const cur = Object.prototype.hasOwnProperty.call(thinkingOverrides, modelId)
      ? (thinkingOverrides[modelId] ?? [])
      : (discoveredMap.get(modelId)?.exactThinkingLevels ?? []);
    const nextSet = new Set(cur);
    if (nextSet.has(level)) nextSet.delete(level);
    else nextSet.add(level);
    const ordered = protocolThinkingOptions.filter(opt => nextSet.has(opt));
    setThinkingOverrides(prev => ({ ...prev, [modelId]: ordered }));
  };

  const resetModelThinking = (modelId: string) => {
    setThinkingOverrides(prev => ({ ...prev, [modelId]: [] }));
  };

  const toggleModelFast = (modelId: string, nextValue: boolean) => {
    setFastOverrides(prev => ({ ...prev, [modelId]: nextValue }));
  };

  const buildProbeInput = () => {
    const cleanUrl = preview;
    if (!cleanUrl) {
      setFormError("请先填写服务商基础地址，例如 https://api.openai.com/v1。");
      return null;
    }
    if (!effectiveAnon && !secret.trim()) {
      setFormError("请先填写访问密钥，或针对本地兼容服务勾选「本地服务免密钥」。");
      return null;
    }
    return {
      channelKind: apiKind,
      endpoint: cleanUrl,
      proxyId,
      ...(effectiveAnon ? { anonymous: true } : { secret: secret.trim() }),
    };
  };

  const handleTest = async () => {
    setFormError(null);
    setTestBanner(null);
    const input = buildProbeInput();
    if (!input) return;
    setTesting(true);
    try {
      const res = await actions.testChannel(input);
      if (res.ok) {
        setTestBanner({
          ok: true,
          text: `连接正常 · 延迟 ${res.value.latencyMs} 毫秒 · 发现 ${res.value.modelCount} 个可用模型`,
        });
      } else {
        setTestBanner({ ok: false, text: res.message });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleDiscover = async () => {
    setFormError(null);
    const input = buildProbeInput();
    if (!input) return;
    setDiscovering(true);
    try {
      const res = await actions.discoverModels(input);
      if (res.ok) {
        setDiscovery(res.value);
        setSearchText("");
        const prevSet = new Set(selectedIds);
        const kept = res.value.models.filter(m => prevSet.has(m.id)).map(m => m.id);
        const discIds = new Set(res.value.models.map(m => m.id));
        const defaults = kept.length > 0
          ? kept
          : res.value.models.slice(0, Math.min(3, res.value.models.length)).map(m => m.id);
        setSelectedIds(defaults);
        setManualIds(prev => (prev.some(id => discIds.has(id)) ? prev.filter(id => !discIds.has(id)) : prev));
        if (res.value.models.length === 0) {
          setTestBanner({ ok: false, text: "已连通服务，但对方未返回公开模型列表，你可以在下方手动补充模型型号。" });
        } else {
          setTestBanner({
            ok: true,
            text: `已拉取 ${res.value.models.length} 个模型，勾好想用的模型后点「保存渠道」即可。`,
          });
        }
      } else {
        setTestBanner({ ok: false, text: res.message });
      }
    } finally {
      setDiscovering(false);
    }
  };

  const toggleModelId = (id: string) => {
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const selectAllFiltered = (ids: readonly string[]) => {
    setSelectedIds(prev => [...new Set([...prev, ...ids])]);
  };

  const addManualModels = () => {
    const parts = manualInput.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
    if (parts.length === 0) return;
    setManualIds(prev => [...new Set([...prev, ...parts])]);
    setSelectedIds(prev => [...new Set([...prev, ...parts])]);
    setManualInput("");
    setFormError(null);
  };

  const removeManualModel = (id: string) => {
    setManualIds(prev => prev.filter(x => x !== id));
    setSelectedIds(prev => prev.filter(x => x !== id));
  };

  const handleSave = async () => {
    setFormError(null);
    const cleanCh = channelId.trim();
    const cleanAcc = accountId.trim();
    const name = title ?? cleanCh;
    const problem = channelTitleProblem(name);
    if (problem || existingIds.includes(cleanCh)) {
      setFormError(problem ?? "这个固定代号已经用过，请换一个，或到原渠道添加账号。");
      return;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(cleanCh)) {
      setFormError("固定代号请用英文字母或数字开头，例如 openai、deepseek 或 my-relay。");
      return;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(cleanAcc)) {
      setFormError("账号备注请用英文字母或数字开头，例如 main。");
      return;
    }
    const cleanEndpoint = endpoint.trim();
    if (!cleanEndpoint) {
      setFormError("请填写服务商基础地址。");
      return;
    }
    if (!effectiveAnon && !secret.trim()) {
      setFormError("请填写访问密钥，或针对本地兼容服务勾选「本地服务免密钥」。");
      return;
    }
    const pendingManual = manualInput.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
    const allChosen = [...new Set([...selectedIds, ...manualIds, ...pendingManual])];
    if (allChosen.length === 0) {
      setFormError("请先点「拉取模型列表」勾选模型，或在下方手动补充至少一个模型型号。");
      return;
    }

    const finalEndpoint = preview;
    if (!finalEndpoint) {
      setFormError("服务地址格式无效：请使用安全网址（https://）或本机地址（http://127.0.0.1:端口），不要附带账号密码或参数。");
      return;
    }

    setSaving(true);
    try {
      const nextFastOverrides = buildFastOverridesMap(apiKind, allChosen, undefined, fastOverrides);
      const models = buildModelsFromSelection({
        kind: apiKind,
        discoveredMap,
        selectedIds: allChosen,
        thinkingOverrides,
        fastOverrides: nextFastOverrides,
        platform: detectHostPlatform(),
      });
      const explicitCacheKeyMode = channelSupportsPromptCacheKey(apiKind) && promptCacheKeyMode !== "auto"
        ? promptCacheKeyMode
        : undefined;
      const afterCh = await actions.changeSettings({
        kind: "channel.put",
        expectedRevision: runtimeView.revision,
        channel: {
          id: cleanCh,
          title: name.trim(),
          kind: apiKind,
          endpoint: finalEndpoint,
          models,
          ...(nextFastOverrides ? { fastOverrides: nextFastOverrides } : {}),
          ...(explicitCacheKeyMode ? { promptCacheKeyMode: explicitCacheKeyMode } : {}),
        },
      });
      if (!afterCh) return;

      const rawSecret = effectiveAnon ? undefined : secret.trim();
      const afterAcc = await actions.changeSettings(
        {
          kind: "account.put",
          expectedRevision: afterCh.revision,
          account: { channel: cleanCh, id: cleanAcc, auth: effectiveAnon ? "anonymous" : "api_key", proxyId },
          ...(rawSecret !== undefined ? { secret: rawSecret } : {}),
        },
        `已保存渠道「${channelName(afterCh, cleanCh)}」（${models.length} 个模型）`,
      );
      if (!afterAcc) return;

      setSecret("");
      setManualInput("");
      if (showEnableToggle && enableAfterSave) {
        const refs: ModelRef[] = models.map(m => ({ provider: cleanCh, model: m.id }));
        await actions.enableModelsForCompany(refs);
      }
      onSaved?.({ channelId: cleanCh, firstModelKey: models[0] ? `${cleanCh}\0${models[0].id}` : null });
    } finally {
      setSaving(false);
    }
  };

  const chosenPreviewIds = useMemo(
    () => [...new Set([...selectedIds, ...manualIds])],
    [selectedIds, manualIds],
  );
  const totalChosen = chosenPreviewIds.length;
  const protocolOptions = presetId === "custom"
    ? API_PROTOCOL_OPTIONS
    : presetId === "openai"
      ? OPENAI_PROTOCOL_OPTIONS
      : null;

  return (
    <div className="api-composer" id="api-channel-composer">
      <div className="api-preset-section">
        <div className="api-section-label">选择常用服务商（一键带入默认地址）</div>
        <div className="preset-grid" role="radiogroup" aria-label="常用模型服务商预设">
          {API_PROVIDER_PRESETS.map(p => (
            <button
              key={p.id}
              type="button"
              className={`preset-chip${presetId === p.id ? " is-selected" : ""}`}
              data-preset={p.id}
              aria-pressed={presetId === p.id}
              onClick={() => applyPreset(p)}
            >
              <span className="preset-chip-name">{p.name}</span>
              <span className="preset-chip-badge">{p.badge}</span>
            </button>
          ))}
        </div>
        <div className="api-helper-note">{activePreset.note}</div>
      </div>

      {protocolOptions && (
        <ApiProtocolSelector value={apiKind} options={protocolOptions} disabled={saving} onChange={changeApiKind} />
      )}

      <ChannelTitleField value={title ?? channelId} disabled={saving} onChange={setTitle} />
      <div className="form-grid-2">
        <label className="field-label">
          <span>固定代号（已自动填写）</span>
          <input
            id="api-input-channel-id"
            type="text"
            className="text-input"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={channelId}
            onChange={e => setChannelId(e.target.value)}
            placeholder="例如 openai 或 deepseek"
          />
        </label>
        <label className="field-label">
          <span>账号备注</span>
          <input
            id="api-input-account-id"
            type="text"
            className="text-input"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={accountId}
            onChange={e => setAccountId(e.target.value)}
            placeholder="例如 main"
          />
        </label>
      </div>

      <label className="field-label">
        <span>服务商地址</span>
        <input
          id="api-input-endpoint"
          type="url"
          className="text-input"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          value={endpoint}
          onChange={e => {
            setEndpoint(e.target.value);
            setDiscovery(null);
          }}
          placeholder="https://api.openai.com/v1"
        />
        <span className="field-help">
          填服务商基础地址即可，例如 https://api.openai.com/v1 或中转站地址，系统会自动补齐接口路径。
        </span>
      </label>

      <div className="form-grid-2">
        <div className="field-label">
          <div className="field-label-row">
            <span>访问密钥（写入后永不回显）</span>
            {allowAnon && (
              <label className="inline-check">
                <input
                  id="api-check-anonymous"
                  type="checkbox"
                  checked={anonymous}
                  onChange={e => setAnonymous(e.target.checked)}
                />
                <span>本地服务免密钥</span>
              </label>
            )}
          </div>
          {effectiveAnon ? (
            <div className="notice-box" style={{ padding: "8px 12px" }}>已启用本地免密钥连接，无需填写访问密钥。</div>
          ) : (
            <div className="secret-input-wrap">
              <input
                id="api-input-secret"
                type={showSecret ? "text" : "password"}
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className="text-input"
                style={{ flex: 1, minWidth: 0 }}
                value={secret}
                onChange={e => setSecret(e.target.value)}
                placeholder="粘贴你的访问密钥"
              />
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-pressed={showSecret}
                onClick={() => setShowSecret(v => !v)}
              >
                {showSecret ? "隐藏" : "显示"}
              </button>
            </div>
          )}
        </div>

        <div className="field-label">
          <span>固定出口代理（可选）</span>
          <CustomProxyPicker
            id="api-proxy-picker"
            proxies={runtimeView.proxies}
            value={proxyId}
            onChange={setProxyId}
          />
        </div>
      </div>

      <PromptCacheKeyField kind={apiKind} value={promptCacheKeyMode} disabled={saving} onChange={setPromptCacheKeyMode} />

      <div className="api-probe-bar">
        <button
          type="button"
          id="btn-api-test"
          className="btn btn-sm"
          disabled={testing || discovering || saving}
          onClick={() => void handleTest()}
        >
          {testing ? "正在测试…" : "测试连通"}
        </button>
        <button
          type="button"
          id="btn-api-discover"
          className="btn btn-sm btn-soft"
          disabled={testing || discovering || saving}
          onClick={() => void handleDiscover()}
        >
          {discovering ? "正在拉取模型…" : "拉取模型列表"}
        </button>
        {preview && (
          <span className="resolved-addr-note">
            将保存的完整地址：{preview}
          </span>
        )}
      </div>

      {testBanner && (
        <div className={`notice-box ${testBanner.ok ? "ok" : "warn"}`} role="status" aria-live="polite">
          {testBanner.text}
        </div>
      )}

      {discovery && discovery.models.length > 0 && (
        <DiscoveredModelsPicker
          models={discovery.models}
          searchText={searchText}
          selectedIds={selectedIds}
          totalChosenCount={totalChosen}
          searchInputId="api-model-search"
          onSearchChange={setSearchText}
          onToggleId={toggleModelId}
          onSelectAllFiltered={selectAllFiltered}
          onClearAll={() => setSelectedIds([])}
        />
      )}

      <div className="manual-model-box">
        <label className="field-label" style={{ flex: 1 }}>
          <span>手动补充模型型号（兜底不支持自动拉取的中转站）</span>
          <div className="manual-model-row">
            <input
              id="api-manual-model-input"
              type="text"
              className="text-input"
              style={{ flex: 1, minWidth: 0 }}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={manualInput}
              onChange={e => setManualInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !isImeEvent(e)) {
                  e.preventDefault();
                  addManualModels();
                }
              }}
              placeholder="输入型号名（多个可用逗号隔开），按回车或点添加"
            />
            <button type="button" id="btn-api-add-manual" className="btn btn-sm" onClick={addManualModels}>
              添加
            </button>
          </div>
        </label>
        {manualIds.length > 0 && (
          <div className="chip-group">
            {manualIds.map(id => (
              <button key={id} type="button" className="pill-choice is-selected" onClick={() => removeManualModel(id)}>
                {id} ×
              </button>
            ))}
          </div>
        )}
      </div>

      <ApiModelCapabilitiesPanel
        kind={apiKind}
        selectedIds={chosenPreviewIds}
        discoveredMap={discoveredMap}
        fastOverrides={fastOverrides}
        thinkingOverrides={thinkingOverrides}
        disabled={saving || testing || discovering}
        onToggleFast={toggleModelFast}
        onToggleThinking={toggleModelThinking}
        onResetThinking={resetModelThinking}
      />

      {formError && <div className="notice-box warn" role="alert">{formError}</div>}

      <div className="api-save-foot">
        {showEnableToggle ? (
          <label className="inline-check">
            <input
              type="checkbox"
              checked={enableAfterSave}
              onChange={e => setEnableAfterSave(e.target.checked)}
            />
            <span>保存后同时启用所选模型</span>
          </label>
        ) : <span className="field-help">保存后立刻进入第二步，挑选派司默认模型。</span>}
        <div className="learning-inline-actions">
          {onCancel && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
              取消
            </button>
          )}
          <button
            type="button"
            id="btn-api-save-channel"
            className="btn btn-primary"
            disabled={saving || testing || discovering}
            onClick={() => void handleSave()}
          >
            {saving ? "保存中…" : `保存渠道${totalChosen > 0 ? `（${totalChosen} 个模型）` : ""}`}
          </button>
        </div>
      </div>
    </div>
  );
}

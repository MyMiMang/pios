import { isImeEvent } from "../utils/ime.ts";
import { useMemo, useState } from "react";
import type { ApiChannelKind, ChannelDefinition, DiscoveredModel, DiscoveryResult, RuntimeView } from "@pios/contracts";
import { ChannelTitleField } from "./ChannelTitleField.tsx";
import { channelName, channelTitleProblem, detectHostPlatform, formatThinkingLabel } from "../api/catalog.ts";
import {
  analyzeEndpointChange, buildEditProbe, buildUpdateChange, resolveEditEndpoint, splitModelIds,
  stripEndpointSuffix, syncDrafts, validateDrafts, type EditAccountDraft,
} from "../api/channel-edit.ts";
import {
  API_PROTOCOL_OPTIONS, apiConfigurableThinkingLevels, buildModelsFromSelection,
} from "../api/model-presets.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import { DiscoveredModelsPicker } from "./DiscoveredModelsPicker.tsx";
import { EditAccountRows, EndpointChangeConfirm } from "./ApiChannelEditParts.tsx";

interface ApiChannelEditorProps {
  readonly channel: ChannelDefinition;
  readonly runtimeView: RuntimeView;
  readonly actions: ModelWorkbenchActions;
  readonly onClose: () => void;
}

type Busy = "discover" | "test" | "save" | null;
type Banner = { readonly ok: boolean; readonly text: string } | null;

/**
 * In-place editor for one saved API channel (protocol, address, model catalog, accounts).
 * It is mounted fresh every time it opens, so the safety confirmation always starts unticked.
 */
export function ApiChannelEditor({ channel, runtimeView, actions, onClose }: ApiChannelEditorProps) {
  const [kind, setKind] = useState<ApiChannelKind>(channel.kind as ApiChannelKind);
  const [rawEndpoint, setRawEndpoint] = useState(channel.endpoint ?? "");
  const [draftEdits, setDraftEdits] = useState<readonly EditAccountDraft[]>([]);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>(() => channel.models.map(m => m.id));
  const [thinkingOverrides, setThinkingOverrides] = useState<Readonly<Record<string, readonly string[]>>>({});
  const [discovery, setDiscovery] = useState<DiscoveryResult | null>(null);
  const [title, setTitle] = useState(channel.title ?? channel.id);
  const [searchText, setSearchText] = useState("");
  const [manualInput, setManualInput] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [banner, setBanner] = useState<Banner>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null);

  const drafts = useMemo(
    () => syncDrafts(draftEdits, runtimeView, channel.id),
    [draftEdits, runtimeView, channel.id],
  );
  const endpoint = resolveEditEndpoint(channel, kind, rawEndpoint);
  const info = analyzeEndpointChange(channel, kind, endpoint, drafts);

  // The confirmation is only valid for exactly this destination, protocol, credentials and config version.
  const confirmKey = JSON.stringify([
    runtimeView.revision, kind, endpoint,
    drafts.map(d => [d.id, d.auth, d.proxyId, d.secret.trim() !== ""]),
  ]);
  const confirmed = confirmedKey === confirmKey;
  const working = busy !== null;
  const protocolLabel = API_PROTOCOL_OPTIONS.find(o => o.kind === kind)?.label ?? kind;

  const discoveredMap = useMemo(() => {
    const map = new Map<string, DiscoveredModel>();
    for (const m of discovery?.models ?? []) map.set(m.id, m);
    return map;
  }, [discovery]);

  const existingById = useMemo(() => {
    const map = new Map<string, readonly string[]>();
    for (const m of channel.models) map.set(m.id, m.capabilities.exactThinkingLevels);
    return map;
  }, [channel.models]);

  const protocolThinkingOptions = apiConfigurableThinkingLevels(kind);

  const resolveExplicitThinking = (modelId: string): readonly string[] => {
    if (Object.prototype.hasOwnProperty.call(thinkingOverrides, modelId)) {
      return thinkingOverrides[modelId] ?? [];
    }
    return discoveredMap.get(modelId)?.exactThinkingLevels ?? existingById.get(modelId) ?? [];
  };

  const toggleModelThinking = (modelId: string, level: string) => {
    const cur = resolveExplicitThinking(modelId);
    const nextSet = new Set(cur);
    if (nextSet.has(level)) nextSet.delete(level);
    else nextSet.add(level);
    const ordered = protocolThinkingOptions.filter(opt => nextSet.has(opt));
    setThinkingOverrides(prev => ({ ...prev, [modelId]: ordered }));
  };

  const resetModelThinking = (modelId: string) => {
    setThinkingOverrides(prev => ({ ...prev, [modelId]: [] }));
  };

  const patchDraft = (id: string, patch: Partial<Pick<EditAccountDraft, "auth" | "proxyId" | "secret">>) => {
    setFormError(null);
    setConfirmedKey(null);
    setDraftEdits(prev => syncDrafts(prev, runtimeView, channel.id).map(d => (d.id === id ? { ...d, ...patch } : d)));
  };

  const changeKind = (next: ApiChannelKind) => {
    if (next === kind) return;
    setConfirmedKey(null);
    setKind(next);
    setRawEndpoint(prev => stripEndpointSuffix(prev));
    setDiscovery(null);
    const allowed = new Set(apiConfigurableThinkingLevels(next));
    setThinkingOverrides(prev => {
      const pruned: Record<string, readonly string[]> = {};
      for (const [id, levels] of Object.entries(prev)) {
        pruned[id] = levels.filter(l => allowed.has(l));
      }
      return pruned;
    });
    setBanner(null);
    setFormError(null);
  };

  const probe = async (mode: "discover" | "test") => {
    setFormError(null);
    setBanner(null);
    if (!endpoint) { setFormError("请先检查服务地址。"); return; }
    const built = buildEditProbe({ original: channel, kind, rawEndpoint: endpoint, info, drafts, confirmed });
    if (!built.ok) {
      setBanner({ ok: false, text: built.message });
      return;
    }
    setConfirmedKey(null);
    setBusy(mode);
    try {
      if (mode === "test") {
        const res = await actions.testChannel(built.input);
        if (res.ok) {
          setBanner({ ok: true, text: `连接正常 · 延迟 ${res.value.latencyMs} 毫秒 · 发现 ${res.value.modelCount} 个可用模型` });
        } else {
          setBanner({ ok: false, text: res.message });
        }
        return;
      }
      const res = await actions.discoverModels(built.input);
      if (res.ok) {
        setDiscovery(res.value);
        setSearchText("");
        setBanner({
          ok: res.value.models.length > 0,
          text: res.value.models.length > 0
            ? `已拉取 ${res.value.models.length} 个模型，勾选想保留或新增的型号后点「保存修改」。`
            : "已连通服务，但对方没有返回公开模型列表，你可以在下方手动补充型号。",
        });
      } else {
        setBanner({ ok: false, text: res.message });
      }
    } finally {
      setBusy(null);
    }
  };

  const toggleModel = (id: string) => setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  const addManual = () => {
    const parts = splitModelIds(manualInput);
    if (parts.length === 0) return;
    setSelectedIds(prev => [...new Set([...prev, ...parts])]);
    setManualInput("");
    setFormError(null);
  };

  const save = async () => {
    setFormError(null);
    if (!endpoint) {
      setFormError("服务地址格式无效：请使用安全网址（https://）或本机地址（http://127.0.0.1:端口），不要附带账号密码或参数。");
      return;
    }
    const draftProblem = channelTitleProblem(title) ?? validateDrafts(kind, drafts);
    if (draftProblem) {
      setFormError(draftProblem);
      return;
    }
    const chosen = [...new Set([...selectedIds, ...splitModelIds(manualInput)])];
    if (chosen.length === 0) {
      setFormError("至少保留一个模型型号，可以先拉取列表勾选，或手动补充。");
      return;
    }
    if (info.needsConfirm && !confirmed) {
      setFormError("你改了地址或协议，请先勾选上方的安全确认，或为沿用旧密钥的账号填写新密钥。");
      return;
    }
    const hasThinkingChanges = chosen.some(id => {
      if (!Object.prototype.hasOwnProperty.call(thinkingOverrides, id)) return false;
      const nextLevels = thinkingOverrides[id] ?? [];
      const prevLevels = existingById.get(id) ?? [];
      return nextLevels.length !== prevLevels.length || nextLevels.some((l, idx) => prevLevels[idx] !== l);
    });
    const keepModels = kind === channel.kind && !discovery && !hasThinkingChanges
      && chosen.length === channel.models.length
      && chosen.every((id, i) => channel.models[i]?.id === id);
    const models = keepModels ? channel.models : buildModelsFromSelection({
      kind,
      discoveredMap,
      selectedIds: chosen,
      existingModels: channel.models,
      thinkingOverrides,
      platform: detectHostPlatform(),
    });
    setConfirmedKey(null);
    setBusy("save");
    try {
      const res = await actions.updateChannel(buildUpdateChange({
        revision: runtimeView.revision,
        original: channel,
        title: title.trim(),
        kind,
        endpoint,
        models,
        drafts,
        sendConfirm: info.needsConfirm && confirmed,
      }));
      if (res.ok) onClose();
      else setFormError(res.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="channel-subpanel channel-editor" data-edit-panel={channel.id}>
      <div className="edit-head">
        <strong>编辑渠道「{channelName(runtimeView, channel.id)}」</strong>
        <span className="field-help">固定代号：{channel.id}。修改只影响之后发起的对话。</span>
      </div>
      <ChannelTitleField value={title} disabled={working} onChange={setTitle} />

      <div className="field-label">
        <span>接口协议类型</span>
        <div className="seg-group" role="group" aria-label="接口协议类型" style={{ flexWrap: "wrap" }}>
          {API_PROTOCOL_OPTIONS.map(opt => (
            <button
              key={opt.kind}
              type="button"
              className="seg-btn"
              data-edit-protocol={opt.kind}
              aria-pressed={kind === opt.kind}
              disabled={working}
              onClick={() => changeKind(opt.kind)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <span className="field-help">换协议后，系统会按「{protocolLabel}」重新核对模型能力，并重新规范化地址。</span>
      </div>

      <label className="field-label">
        <span>服务地址（基础地址或完整接口地址均可）</span>
        <input
          type="url"
          className="text-input"
          data-edit-endpoint="true"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={working}
          value={rawEndpoint}
          onChange={e => {
            setConfirmedKey(null);
            setRawEndpoint(e.target.value);
            setDiscovery(null);
            setFormError(null);
          }}
          placeholder="https://api.example.com/v1"
        />
        {endpoint ? (
          <span className="resolved-addr-note" data-edit-resolved="true">将保存的完整地址：{endpoint}</span>
        ) : (
          <span className="field-help" role="alert">
            地址格式暂不可用：请使用安全网址（https://）或本机地址（http://127.0.0.1:端口），不要附带账号密码或参数。
          </span>
        )}
      </label>

      <div className="api-section-label">已登记账号（{drafts.length}）</div>
      <EditAccountRows
        kind={kind}
        drafts={drafts}
        proxies={runtimeView.proxies}
        disabled={working}
        onPatch={patchDraft}
      />

      {info.changed && info.needsConfirm && endpoint && channel.endpoint && (
        <EndpointChangeConfirm
          originalKind={channel.kind as ApiChannelKind}
          originalEndpoint={channel.endpoint}
          kind={kind}
          endpoint={endpoint}
          info={info}
          confirmed={confirmed}
          disabled={working}
          onChange={next => setConfirmedKey(next ? confirmKey : null)}
        />
      )}

      <div className="api-probe-bar">
        <button type="button" className="btn btn-sm" data-edit-test="true" disabled={working} onClick={() => void probe("test")}>
          {busy === "test" ? "正在测试…" : "测试连接"}
        </button>
        <button type="button" className="btn btn-sm btn-soft" data-edit-discover="true" disabled={working} onClick={() => void probe("discover")}>
          {busy === "discover" ? "正在拉取模型…" : "拉取模型列表"}
        </button>
        <span className="field-help">用上面第一个账号（优先当前首选）去试；只读取模型目录，不会改动任何设置。</span>
      </div>
      {banner && (
        <div className={`notice-box ${banner.ok ? "ok" : "warn"}`} role="status" aria-live="polite">{banner.text}</div>
      )}

      <div className="api-section-label">模型目录（已选 {new Set([...selectedIds, ...splitModelIds(manualInput)]).size} 个）</div>
      {discovery && discovery.models.length > 0 && (
        <DiscoveredModelsPicker
          models={discovery.models}
          searchText={searchText}
          selectedIds={selectedIds}
          onSearchChange={setSearchText}
          onToggleId={toggleModel}
          onSelectAllFiltered={ids => setSelectedIds(prev => [...new Set([...prev, ...ids])])}
          onClearAll={() => setSelectedIds([])}
        />
      )}
      <div className="selected-model-chips scroller" data-edit-selected-models="true">
        {selectedIds.length === 0 ? (
          <span className="field-help">还没有保留任何型号。</span>
        ) : (
          selectedIds.map(id => (
            <button
              key={id}
              type="button"
              className="pill-choice is-selected"
              disabled={working}
              title="点一下移除这个型号"
              onClick={() => toggleModel(id)}
            >
              {id} ×
            </button>
          ))
        )}
      </div>
      <div className="manual-model-row">
        <input
          type="text"
          className="text-input"
          style={{ flex: 1, minWidth: 0 }}
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={working}
          value={manualInput}
          onChange={e => setManualInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !isImeEvent(e)) {
              e.preventDefault();
              addManual();
            }
          }}
          placeholder="手动补充型号（多个用逗号隔开），回车或点添加"
        />
        <button type="button" className="btn btn-sm" disabled={working} onClick={addManual}>添加</button>
      </div>
      <span className="field-help">
        正被已启用清单、派司或成员使用的型号不能直接移除；请先给相关成员换个模型、并取消启用，再回来移除。
      </span>

      {selectedIds.length > 0 && (
        <details className="edit-thinking-box" data-edit-thinking-panel="true">
          <summary className="edit-thinking-summary">
            <span>思考档位设置（可选）</span>
            <span className="tag">
              {selectedIds.filter(id => resolveExplicitThinking(id).length > 0).length > 0
                ? `已自定义 ${selectedIds.filter(id => resolveExplicitThinking(id).length > 0).length} 个`
                : "默认走标准档位"}
            </span>
          </summary>
          <div className="edit-thinking-body">
            <div className="field-help">
              未单独指定时，中转与直连模型默认开放标准思考档位（默认不额外传参，可在聊天栏随时切换）。
            </div>
            <div className="edit-thinking-list scroller">
              {selectedIds.map(id => {
                const explicit = resolveExplicitThinking(id);
                const isCustom = explicit.length > 0;
                return (
                  <div key={id} className="edit-thinking-row" data-edit-thinking-model={id}>
                    <div className="edit-thinking-head">
                      <span className="edit-thinking-id">{id}</span>
                      <div className="edit-thinking-meta">
                        <span className={`tag${isCustom ? " tag-accent" : ""}`}>
                          {isCustom ? "已指定档位" : "标准回退"}
                        </span>
                        {isCustom && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            data-edit-thinking-reset={id}
                            disabled={working}
                            onClick={() => resetModelThinking(id)}
                          >
                            恢复默认
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="edit-thinking-pills" role="group" aria-label={`${id} 思考档位`}>
                      {protocolThinkingOptions.map(lvl => {
                        const active = explicit.includes(lvl);
                        return (
                          <button
                            key={lvl}
                            type="button"
                            className={`pill-choice${active ? " is-selected" : ""}`}
                            data-edit-thinking-level={`${id}:${lvl}`}
                            aria-pressed={active}
                            disabled={working}
                            onClick={() => toggleModelThinking(id, lvl)}
                          >
                            {formatThinkingLabel(lvl)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </details>
      )}

      {formError && <div className="notice-box warn" role="alert" data-edit-error="true">{formError}</div>}

      <div className="api-save-foot">
        <span className="field-help">保存后会自动刷新设置并关闭这里。</span>
        <div className="learning-inline-actions">
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy === "save"} onClick={onClose}>取消</button>
          <button type="button" className="btn btn-primary" data-edit-save="true" disabled={working} onClick={() => void save()}>
            {busy === "save" ? "保存中…" : "保存修改"}
          </button>
        </div>
      </div>
    </div>
  );
}

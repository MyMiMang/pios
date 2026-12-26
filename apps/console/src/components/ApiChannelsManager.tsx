import { useState } from "react";
import type {
  ApiChannelKind, ChannelDefinition, DiscoveredModel, DiscoveryResult, RuntimeView,
} from "@pios/contracts";
import { channelName, CHANNEL_KIND_LABELS, detectHostPlatform, isCliChannelKind } from "../api/catalog.ts";
import { buildFastOverridesMap, buildModelsFromSelection } from "../api/model-presets.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import { ApiChannelEditor } from "./ApiChannelEditor.tsx";
import { ChannelFailoverPanel, describeAccountCooldown } from "./ChannelFailoverPanel.tsx";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { DiscoveredModelsPicker } from "./DiscoveredModelsPicker.tsx";
import { UnifiedAccountQuotaList } from "./UnifiedAccountQuotaList.tsx";

interface ApiChannelsManagerProps {
  readonly runtimeView: RuntimeView;
  readonly actions: ModelWorkbenchActions;
}

type ExpandedMode = "edit" | "rediscover" | "accounts" | "delete" | null;

export function ApiChannelsManager({ runtimeView, actions }: ApiChannelsManagerProps) {
  const apiChannels = runtimeView.channels.filter(c => !isCliChannelKind(c.kind));
  const [expanded, setExpanded] = useState<{ readonly channelId: string; readonly mode: ExpandedMode } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testMessages, setTestMessages] = useState<Readonly<Record<string, { readonly ok: boolean; readonly text: string }>>>({});
  const [deleteError, setDeleteError] = useState<Readonly<Record<string, string>>>({});

  // Rediscover state
  const [rediscoverData, setRediscoverData] = useState<DiscoveryResult | null>(null);
  const [rediscoverSearch, setRediscoverSearch] = useState("");
  const [rediscoverSelected, setRediscoverSelected] = useState<readonly string[]>([]);
  const [rediscoverManual, setRediscoverManual] = useState("");
  const [rediscoverError, setRediscoverError] = useState<string | null>(null);

  // Add backup account state
  const [newAccId, setNewAccId] = useState("");
  const [newAccSecret, setNewAccSecret] = useState("");
  const [newAccAnon, setNewAccAnon] = useState(false);
  const [newAccProxy, setNewAccProxy] = useState<string | null>(null);
  const [accFormError, setAccFormError] = useState<string | null>(null);

  const runChannelTest = async (ch: ChannelDefinition) => {
    if (!ch.endpoint) return;
    setBusyId(`test:${ch.id}`);
    try {
      const res = await actions.testChannel({
        channelKind: ch.kind as ApiChannelKind,
        endpoint: ch.endpoint,
        channelId: ch.id,
      });
      setTestMessages(prev => ({
        ...prev,
        [ch.id]: res.ok
          ? { ok: true, text: `连接正常 · 延迟 ${res.value.latencyMs} 毫秒 · 发现 ${res.value.modelCount} 个可用模型` }
          : { ok: false, text: res.message },
      }));
    } finally {
      setBusyId(null);
    }
  };

  const openRediscover = async (ch: ChannelDefinition) => {
    if (!ch.endpoint) return;
    setExpanded({ channelId: ch.id, mode: "rediscover" });
    setRediscoverError(null);
    setRediscoverSearch("");
    setRediscoverManual("");
    setRediscoverSelected(ch.models.map(m => m.id));
    setRediscoverData(null);
    setBusyId(`discover:${ch.id}`);
    try {
      const res = await actions.discoverModels({
        channelKind: ch.kind as ApiChannelKind,
        endpoint: ch.endpoint,
        channelId: ch.id,
      });
      if (res.ok) {
        setRediscoverData(res.value);
      } else {
        setRediscoverError(res.message);
      }
    } finally {
      setBusyId(null);
    }
  };

  const saveRediscoveredModels = async (ch: ChannelDefinition) => {
    const manualParts = rediscoverManual.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
    const chosen = [...new Set([...rediscoverSelected, ...manualParts])];
    if (chosen.length === 0) {
      setRediscoverError("至少保留或勾选一个模型。");
      return;
    }
    const map = new Map<string, DiscoveredModel>();
    for (const m of rediscoverData?.models ?? []) map.set(m.id, m);
    const nextFastOverrides = buildFastOverridesMap(ch.kind, chosen, ch.fastOverrides);
    const nextModels = buildModelsFromSelection({
      kind: ch.kind as ApiChannelKind,
      discoveredMap: map,
      selectedIds: chosen,
      existingModels: ch.models,
      fastOverrides: nextFastOverrides,
      platform: detectHostPlatform(),
    });
    const { fastOverrides: _prevFastOverrides, ...channelRest } = ch;
    const nextChannel: ChannelDefinition = nextFastOverrides
      ? { ...channelRest, models: nextModels, fastOverrides: nextFastOverrides }
      : { ...channelRest, models: nextModels };
    setBusyId(`save-models:${ch.id}`);
    try {
      const res = await actions.changeSettings(
        {
          kind: "channel.put",
          expectedRevision: runtimeView.revision,
          channel: nextChannel,
        },
        `已更新渠道「${channelName(runtimeView, ch.id)}」的模型清单（共 ${nextModels.length} 个）`,
      );
      if (res) {
        setExpanded(null);
        setRediscoverData(null);
      }
    } finally {
      setBusyId(null);
    }
  };

  const submitAddBackupAccount = async (ch: ChannelDefinition) => {
    setAccFormError(null);
    const cleanId = newAccId.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(cleanId)) {
      setAccFormError("账号备注请用英文字母或数字开头，例如 backup-key。");
      return;
    }
    const useAnon = ch.kind === "openai-compatible" && newAccAnon;
    if (!useAnon && !newAccSecret.trim()) {
      setAccFormError("请填写访问密钥，或勾选本地免密钥。");
      return;
    }
    setBusyId(`add-acc:${ch.id}`);
    try {
      const rawSecret = useAnon ? undefined : newAccSecret.trim();
      const res = await actions.changeSettings(
        {
          kind: "account.put",
          expectedRevision: runtimeView.revision,
          account: { channel: ch.id, id: cleanId, auth: useAnon ? "anonymous" : "api_key", proxyId: newAccProxy },
          ...(rawSecret !== undefined ? { secret: rawSecret } : {}),
        },
        `已为「${channelName(runtimeView, ch.id)}」添加账号「${cleanId}」`,
      );
      if (res) {
        setNewAccId("");
        setNewAccSecret("");
        setNewAccAnon(false);
        setNewAccProxy(null);
      }
    } finally {
      setBusyId(null);
    }
  };

  const confirmRemoveChannel = async (chId: string) => {
    setBusyId(`del:${chId}`);
    setDeleteError(prev => {
      const next = { ...prev };
      delete next[chId];
      return next;
    });
    try {
      const res = await actions.removeChannel(chId);
      if (res.ok) {
        setExpanded(null);
      } else if (res.message) {
        setDeleteError(prev => ({ ...prev, [chId]: res.message! }));
      }
    } finally {
      setBusyId(null);
    }
  };

  if (apiChannels.length === 0) {
    return (
      <div className="notice-box">
        还没有已保存的直连或自定义 API 渠道。点右上角「+ 新增 API 渠道」，选一个服务商就能一键拉取模型。
      </div>
    );
  }

  return (
    <div className="channel-card-stack">
      {apiChannels.map(ch => {
        const accounts = runtimeView.accounts.filter(a => a.channel === ch.id);
        const activeAcc = accounts.find(a => a.active) ?? accounts[0] ?? null;
        const isMode = (m: ExpandedMode) => expanded?.channelId === ch.id && expanded.mode === m;
        const testMsg = testMessages[ch.id];
        const delErr = deleteError[ch.id];
        const hasCoolingAcc = accounts.some(a => a.cooldownUntil !== null && a.cooldownUntil > Date.now());
        const failoverOn = runtimeView.failover[ch.id] !== false;

        return (
          <article key={ch.id} className="saved-channel-card" data-saved-api-channel={ch.id}>
            <div className="saved-channel-head">
              <div className="saved-channel-meta">
                <div className="saved-channel-title-row">
                  <strong>{channelName(runtimeView, ch.id)}</strong>
                  <span className="tag">{CHANNEL_KIND_LABELS[ch.kind].replace("直连 API · ", "")}</span>
                  <span className="tag tag-ok">{ch.models.length} 个模型</span>
                  {activeAcc && <span className="tag tag-accent">首选账号：{activeAcc.id}</span>}
                  {accounts.length >= 2 && (
                    <span className={`tag${failoverOn ? " tag-ok" : ""}`}>
                      {failoverOn ? "自动切号已开" : "仅用首选"}
                    </span>
                  )}
                  {hasCoolingAcc && <span className="tag tag-warn">有账号冷却中</span>}
                  {activeAcc?.proxyId && <span className="tag">代理：{activeAcc.proxyId}</span>}
                </div>
                <div className="saved-channel-addr">{ch.endpoint ?? "未设置地址"}</div>
                <div className="saved-channel-models-preview">
                  已存模型：{ch.models.map(m => m.id).join("、") || "无"}
                </div>
              </div>

              <div className="saved-channel-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  data-edit-channel={ch.id}
                  disabled={busyId !== null}
                  onClick={() => setExpanded(isMode("edit") ? null : { channelId: ch.id, mode: "edit" })}
                >
                  {isMode("edit") ? "收起编辑" : "编辑渠道"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-test-channel={ch.id}
                  disabled={busyId !== null}
                  onClick={() => void runChannelTest(ch)}
                >
                  {busyId === `test:${ch.id}` ? "测试中…" : "测试连通"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  data-rediscover-channel={ch.id}
                  disabled={busyId !== null}
                  onClick={() => (isMode("rediscover") ? setExpanded(null) : void openRediscover(ch))}
                >
                  {isMode("rediscover") ? "收起拉取" : "重新拉取模型"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-manage-accounts={ch.id}
                  onClick={() => setExpanded(isMode("accounts") ? null : { channelId: ch.id, mode: "accounts" })}
                >
                  {isMode("accounts") ? "收起账号" : `管理账号（${accounts.length}）`}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger-ghost"
                  data-delete-channel={ch.id}
                  onClick={() => setExpanded(isMode("delete") ? null : { channelId: ch.id, mode: "delete" })}
                >
                  删除渠道
                </button>
              </div>
            </div>

            {testMsg && (
              <div className={`notice-box ${testMsg.ok ? "ok" : "warn"}`} role="status">
                {testMsg.text}
              </div>
            )}

            <UnifiedAccountQuotaList
              runtimeView={runtimeView}
              cliStatus={null}
              channelId={ch.id}
              compact
              refreshing={actions.quotaRefreshing}
              busyKey={actions.cliBusyKey}
              onRefresh={actions.refreshRuntimeQuota}
            />

            {isMode("edit") && (
              <ApiChannelEditor
                channel={ch}
                runtimeView={runtimeView}
                actions={actions}
                onClose={() => setExpanded(null)}
              />
            )}

            {isMode("rediscover") && (
              <div className="channel-subpanel" data-rediscover-panel={ch.id}>
                <div className="api-helper-note">
                  直接复用本渠道已存密钥拉取最新模型清单，无需重输密钥。想换接口地址或协议？点「编辑渠道」，系统会先请你确认，才会把旧密钥发往新地址。
                </div>
                {busyId === `discover:${ch.id}` && <div className="notice-box">正在从服务商拉取最新模型清单…</div>}
                {rediscoverError && <div className="notice-box warn" role="alert">{rediscoverError}</div>}
                {rediscoverData && (
                  <DiscoveredModelsPicker
                    models={rediscoverData.models}
                    searchText={rediscoverSearch}
                    selectedIds={rediscoverSelected}
                    onSearchChange={setRediscoverSearch}
                    onToggleId={id => setRediscoverSelected(prev => (
                      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
                    ))}
                    onSelectAllFiltered={ids => setRediscoverSelected(prev => [...new Set([...prev, ...ids])])}
                    onClearAll={() => setRediscoverSelected([])}
                  />
                )}
                <div className="manual-model-row">
                  <input
                    type="text"
                    className="text-input"
                    style={{ flex: 1, minWidth: 0 }}
                    value={rediscoverManual}
                    onChange={e => setRediscoverManual(e.target.value)}
                    placeholder="需要手动补充型号可填这里（逗号分隔）"
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={busyId !== null}
                    onClick={() => void saveRediscoveredModels(ch)}
                  >
                    保存模型清单
                  </button>
                </div>
              </div>
            )}

            {isMode("accounts") && (
              <div className="channel-subpanel" data-accounts-panel={ch.id}>
                {accounts.length > 0 && (
                  <ChannelFailoverPanel
                    channelId={ch.id}
                    runtimeView={runtimeView}
                    actions={actions}
                    disabled={busyId !== null}
                  />
                )}
                <div className="api-section-label">已绑定账号</div>
                {accounts.length === 0 ? (
                  <div className="notice-box">暂未绑定账号，请在下方添加一个访问账号。</div>
                ) : (
                  accounts.map(acc => {
                    const cool = acc.cooldownUntil !== null && acc.cooldownUntil > Date.now()
                      ? describeAccountCooldown(acc.cooldownReason)
                      : null;
                    return (
                    <div key={acc.id} className="cli-account-row">
                      <div className="cli-account-info">
                        <div className="saved-channel-title-row">
                          <strong>{acc.id}</strong>
                          {acc.active && <span className="tag tag-ok">当前首选</span>}
                          {cool && (
                            <span className={`tag ${cool.tagClass}`}>
                              {cool.badgeLabel}
                            </span>
                          )}
                          <span className="tag">{acc.auth === "anonymous" ? "本地免密钥" : "密钥已安全保存"}</span>
                          {acc.proxyId && <span className="tag">代理：{acc.proxyId}</span>}
                        </div>
                      </div>
                      <div className="learning-inline-actions">
                        {!acc.active && (
                          <>
                            <button
                              type="button"
                              className="btn btn-sm btn-soft"
                              disabled={busyId !== null}
                              onClick={() => void actions.changeSettings(
                                { kind: "account.select", expectedRevision: runtimeView.revision, channel: ch.id, accountId: acc.id, drain: "wait" },
                                `已切换到账号「${acc.id}」`,
                              )}
                            >
                              等干完再切
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busyId !== null}
                              onClick={() => void actions.changeSettings(
                                { kind: "account.select", expectedRevision: runtimeView.revision, channel: ch.id, accountId: acc.id, drain: "cancel" },
                                `已立刻切换到账号「${acc.id}」`,
                              )}
                            >
                              立刻切换
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          disabled={busyId !== null}
                          onClick={() => void actions.changeSettings(
                            { kind: "account.remove", expectedRevision: runtimeView.revision, channel: ch.id, accountId: acc.id },
                            `已移除账号「${acc.id}」`,
                          )}
                        >
                          移除
                        </button>
                      </div>
                    </div>
                    );
                  })
                )}

                <div className="inline-form-box" style={{ marginTop: 4 }}>
                  <div className="api-section-label">新增备用密钥账号</div>
                  <div className="form-grid-2">
                    <label className="field-label">
                      <span>账号备注</span>
                      <input
                        type="text"
                        className="text-input"
                        value={newAccId}
                        onChange={e => setNewAccId(e.target.value)}
                        placeholder="例如 backup-key"
                      />
                    </label>
                    <div className="field-label">
                      <div className="field-label-row">
                        <span>访问密钥</span>
                        {ch.kind === "openai-compatible" && (
                          <label className="inline-check">
                            <input type="checkbox" checked={newAccAnon} onChange={e => setNewAccAnon(e.target.checked)} />
                            <span>免密钥</span>
                          </label>
                        )}
                      </div>
                      {ch.kind === "openai-compatible" && newAccAnon ? (
                        <div className="notice-box" style={{ padding: "8px 10px" }}>本地免密钥访问</div>
                      ) : (
                        <input
                          type="password"
                          autoComplete="new-password"
                          className="text-input"
                          value={newAccSecret}
                          onChange={e => setNewAccSecret(e.target.value)}
                          placeholder="输入备用访问密钥"
                        />
                      )}
                    </div>
                  </div>
                  <div className="api-save-foot">
                    <CustomProxyPicker
                      compact
                      proxies={runtimeView.proxies}
                      value={newAccProxy}
                      onChange={setNewAccProxy}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busyId !== null}
                      onClick={() => void submitAddBackupAccount(ch)}
                    >
                      保存备用账号
                    </button>
                  </div>
                  {accFormError && <div className="notice-box warn" role="alert">{accFormError}</div>}
                </div>
              </div>
            )}

            {isMode("delete") && (
              <div className="revoke-confirm-bar" data-delete-confirm={ch.id}>
                <span>确认删除渠道「{channelName(runtimeView, ch.id)}」及其已存密钥绑定？此操作不可撤销。</span>
                <div className="learning-inline-actions">
                  <button type="button" className="btn btn-sm" onClick={() => setExpanded(null)}>再想想</button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    data-confirm-delete-channel={ch.id}
                    disabled={busyId !== null}
                    onClick={() => void confirmRemoveChannel(ch.id)}
                  >
                    {busyId === `del:${ch.id}` ? "删除中…" : "确认删除"}
                  </button>
                </div>
              </div>
            )}

            {delErr && <div className="notice-box warn" role="alert">{delErr}</div>}
          </article>
        );
      })}
    </div>
  );
}

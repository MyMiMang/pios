import { useState } from "react";
import type {
  ChannelKind, Company, ModelRef, RoleView, RuntimeView, SettingsChange,
} from "@pios/contracts";
import {
  API_CHANNEL_KINDS, buildChannelDefinition, CHANNEL_KIND_LABELS, CHANNEL_KIND_NOTES,
  channelSupportsFast, detectHostPlatform, isCliChannelKind,
} from "../api/catalog.ts";
import type { ConsoleSettings } from "../api/types.ts";
import { SettingsDemoModelsPanel } from "./SettingsDemoModelsPanel.tsx";

interface SettingsModelsPanelProps {
  readonly isDemo: boolean;
  readonly settings: ConsoleSettings;
  readonly runtimeView: RuntimeView | null;
  readonly company: Company;
  readonly executive: RoleView;
  readonly onToggleSetting: (key: "proxyOn") => void;
  readonly onSwitchAgy: (id: string) => void;
  readonly onChangeRuntimeSettings: (change: SettingsChange, successMsg?: string) => Promise<RuntimeView | null>;
  readonly onUpdateAllowedModels: (models: readonly ModelRef[]) => Promise<boolean>;
}

const ALL_KINDS: readonly ChannelKind[] = [
  ...API_CHANNEL_KINDS,
  "antigravity",
  "codex",
  "claude-code",
  "opencode",
];

function authLabel(auth: "google_official" | "managed" | "api_key" | "anonymous", configured: boolean): string {
  if (auth === "google_official") return "官方独立隔离账号";
  if (auth === "managed") return "独立受管环境账号";
  if (auth === "anonymous") return "匿名兼容访问";
  return configured ? "密钥已安全保存（不回显）" : "未填写密钥";
}

export function SettingsModelsPanel({
  isDemo,
  settings,
  runtimeView,
  company,
  executive,
  onToggleSetting,
  onSwitchAgy,
  onChangeRuntimeSettings,
  onUpdateAllowedModels,
}: SettingsModelsPanelProps) {
  const [showAddChannel, setShowAddChannel] = useState(false);
  const [chKind, setChKind] = useState<ChannelKind>("openai");
  const [chId, setChId] = useState("");
  const [chEndpoint, setChEndpoint] = useState("");
  const [chModels, setChModels] = useState("");
  const [chFast, setChFast] = useState(false);

  const [showAddAccount, setShowAddAccount] = useState(false);
  const [accChannel, setAccChannel] = useState("");
  const [accId, setAccId] = useState("");
  const [accSecret, setAccSecret] = useState("");
  const [accAnon, setAccAnon] = useState(false);
  const [accProxyId, setAccProxyId] = useState<string | null>(null);

  const [showAddProxy, setShowAddProxy] = useState(false);
  const [proxyId, setProxyId] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);

  if (isDemo || !runtimeView) {
    return (
      <SettingsDemoModelsPanel
        settings={settings}
        onToggleSetting={onToggleSetting}
        onSwitchAgy={onSwitchAgy}
      />
    );
  }

  const platform = detectHostPlatform();
  const allowedSet = new Set(company.allowedModels.map(m => `${m.provider}\0${m.model}`));
  const execKey = `${executive.profile.modelRoute.provider}\0${executive.profile.modelRoute.model}`;
  const selectedAccChannelObj = runtimeView.channels.find(c => c.id === (accChannel || runtimeView.channels[0]?.id));
  const selectedAccIsCli = selectedAccChannelObj ? isCliChannelKind(selectedAccChannelObj.kind) : false;

  const submitAddChannel = async () => {
    setPanelError(null);
    const id = chId.trim();
    const models = chModels.split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
    if (!id || models.length === 0) {
      setPanelError("请填写渠道名称和至少一个模型名称。");
      return;
    }
    const cli = isCliChannelKind(chKind);
    if (!cli && !chEndpoint.trim()) {
      setPanelError("直连 API 渠道需要填写完整的接口地址。");
      return;
    }
    setBusyKey("add-ch");
    try {
      const def = buildChannelDefinition({
        id,
        kind: chKind,
        endpoint: cli ? undefined : chEndpoint.trim(),
        modelIds: models,
        thinkingLevels: [],
        supportsFast: chFast && channelSupportsFast(chKind),
        platform,
      });
      const res = await onChangeRuntimeSettings(
        { kind: "channel.put", expectedRevision: runtimeView.revision, channel: def },
        `已保存渠道「${id}」`,
      );
      if (res) {
        setShowAddChannel(false);
        setChId("");
        setChEndpoint("");
        setChModels("");
      }
    } finally {
      setBusyKey(null);
    }
  };

  const submitAddAccount = async () => {
    setPanelError(null);
    const targetCh = selectedAccChannelObj;
    const cleanId = accId.trim();
    if (!targetCh || !cleanId) {
      setPanelError("请选择所属渠道并填写账号名称。");
      return;
    }
    const cli = isCliChannelKind(targetCh.kind);
    const useAnon = !cli && targetCh.kind === "openai-compatible" && accAnon;
    if (!cli && !useAnon && !accSecret.trim()) {
      setPanelError("请填写访问密钥。");
      return;
    }
    const auth = cli
      ? (targetCh.kind === "antigravity" ? "google_official" : "managed")
      : (useAnon ? "anonymous" : "api_key");
    setBusyKey("add-acc");
    try {
      const rawSecret = !cli && auth === "api_key" ? accSecret.trim() : undefined;
      const res = await onChangeRuntimeSettings(
        {
          kind: "account.put",
          expectedRevision: runtimeView.revision,
          account: { channel: targetCh.id, id: cleanId, auth, proxyId: accProxyId },
          ...(rawSecret !== undefined ? { secret: rawSecret } : {}),
        },
        `已添加账号「${cleanId}」`,
      );
      if (res) {
        setAccSecret("");
        setAccId("");
        setAccProxyId(null);
        setShowAddAccount(false);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const submitSelectAccount = async (channel: string, accountId: string, drain: "wait" | "cancel") => {
    setPanelError(null);
    setBusyKey(`sel-${channel}-${accountId}`);
    try {
      await onChangeRuntimeSettings(
        { kind: "account.select", expectedRevision: runtimeView.revision, channel, accountId, drain },
        `已切换到账号「${accountId}」`,
      );
    } finally {
      setBusyKey(null);
    }
  };

  const submitRemoveAccount = async (channel: string, accountId: string) => {
    setPanelError(null);
    setBusyKey(`rm-${channel}-${accountId}`);
    try {
      await onChangeRuntimeSettings(
        { kind: "account.remove", expectedRevision: runtimeView.revision, channel, accountId },
        `已移除账号「${accountId}」的绑定`,
      );
    } finally {
      setBusyKey(null);
    }
  };

  const submitAddProxy = async () => {
    setPanelError(null);
    const cleanId = proxyId.trim();
    const cleanUrl = proxyUrl.trim();
    if (!cleanId || !cleanUrl) {
      setPanelError("请填写代理名称与 HTTP 代理地址。");
      return;
    }
    setBusyKey("add-proxy");
    try {
      const res = await onChangeRuntimeSettings(
        { kind: "proxy.put", expectedRevision: runtimeView.revision, proxy: { id: cleanId, url: cleanUrl } },
        `已添加固定代理「${cleanId}」`,
      );
      if (res) {
        setProxyId("");
        setProxyUrl("");
        setShowAddProxy(false);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const submitRemoveProxy = async (id: string) => {
    setPanelError(null);
    setBusyKey(`rm-proxy-${id}`);
    try {
      await onChangeRuntimeSettings(
        { kind: "proxy.remove", expectedRevision: runtimeView.revision, proxyId: id },
        `已移除固定代理「${id}」`,
      );
    } finally {
      setBusyKey(null);
    }
  };

  const toggleCompanyModel = async (provider: string, model: string) => {
    const key = `${provider}\0${model}`;
    if (key === execKey) return;
    const exists = allowedSet.has(key);
    const nextModels: ModelRef[] = exists
      ? company.allowedModels.filter(m => !(m.provider === provider && m.model === model))
      : [...company.allowedModels, { provider, model }];
    if (nextModels.length === 0) return;
    setBusyKey(`cm-${key}`);
    try {
      await onUpdateAllowedModels(nextModels);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <>
      <div>
        <h1>模型与账号</h1>
        <p className="settings-sub">管理总经理和各部门可用的模型渠道、隔离账号与固定出口代理；所有密钥写入后均不回显。</p>
      </div>

      {panelError && <div className="notice-box warn" role="alert">{panelError}</div>}

      <section className="set-card" id="settings-channels-card">
        <div className="set-card-title">
          <span>已登记的模型渠道</span>
          <button type="button" id="btn-add-channel" className="btn btn-sm btn-soft" onClick={() => setShowAddChannel(v => !v)}>
            {showAddChannel ? "收起" : "+ 新增渠道"}
          </button>
        </div>

        {runtimeView.channels.length === 0 ? (
          <div className="notice-box">暂未登记渠道。</div>
        ) : (
          runtimeView.channels.map(ch => (
            <div key={ch.id} className="set-row">
              <div>
                <div className="set-row-name">
                  {ch.id} <span className="tag" style={{ marginLeft: 6 }}>{CHANNEL_KIND_LABELS[ch.kind]}</span>
                </div>
                <div className="set-row-desc">
                  模型：{ch.models.map(m => m.id).join("、")}
                  {ch.endpoint ? ` · 地址：${ch.endpoint}` : " · 独立隔离环境"}
                </div>
              </div>
              <span className="tag tag-ok">{ch.models.length} 个模型</span>
            </div>
          ))
        )}

        {showAddChannel && (
          <div className="inline-form-box">
            <div className="seg-group" style={{ flexWrap: "wrap" }}>
              {ALL_KINDS.map(kind => (
                <button
                  key={kind}
                  type="button"
                  className="seg-btn"
                  aria-pressed={chKind === kind}
                  onClick={() => setChKind(kind)}
                >
                  {CHANNEL_KIND_LABELS[kind].replace("直连 API · ", "")}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>{CHANNEL_KIND_NOTES[chKind]}</div>
            <div className="form-grid-2">
              <label className="field-label">
                <span>渠道名称</span>
                <input id="input-channel-id" type="text" className="text-input" value={chId} onChange={e => setChId(e.target.value)} placeholder="例如 backup-api" />
              </label>
              <label className="field-label">
                <span>模型名称（逗号分隔）</span>
                <input id="input-channel-models" type="text" className="text-input" value={chModels} onChange={e => setChModels(e.target.value)} placeholder="例如 gpt-5.4, chat" />
              </label>
            </div>
            {!isCliChannelKind(chKind) && (
              <label className="field-label">
                <span>接口地址</span>
                <input id="input-channel-endpoint" type="url" className="text-input" value={chEndpoint} onChange={e => setChEndpoint(e.target.value)} placeholder="https://... 或 http://127.0.0.1:端口" />
              </label>
            )}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              {channelSupportsFast(chKind) ? (
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--text-secondary)" }}>
                  <span>支持响应加速</span>
                  <button type="button" className="switch-btn" role="switch" aria-checked={chFast} aria-label="支持响应加速" onClick={() => setChFast(v => !v)} />
                </div>
              ) : <span />}
              <button type="button" id="btn-save-channel" className="btn btn-sm btn-primary" disabled={busyKey !== null} onClick={() => void submitAddChannel()}>
                保存渠道
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="set-card" id="settings-accounts-card">
        <div className="set-card-title">
          <span>账号与切换</span>
          <button
            type="button"
            id="btn-add-account"
            className="btn btn-sm btn-soft"
            disabled={runtimeView.channels.length === 0}
            onClick={() => {
              if (!accChannel && runtimeView.channels[0]) setAccChannel(runtimeView.channels[0].id);
              setShowAddAccount(v => !v);
            }}
          >
            {showAddAccount ? "收起" : "+ 新增账号"}
          </button>
        </div>

        <div className="notice-box">
          每个渠道的账号都在独立目录运行，互不串味；切换账号时可选择等手头任务完成再切，或立刻停下切换。
        </div>

        {runtimeView.accounts.length === 0 ? (
          <div className="notice-box">暂未绑定账号。</div>
        ) : (
          runtimeView.accounts.map(acc => (
            <div key={`${acc.channel}:${acc.id}`} className="set-row" data-account-row={`${acc.channel}:${acc.id}`}>
              <div>
                <div className="set-row-name">
                  {acc.channel} · {acc.id}
                  {acc.active && <span className="tag tag-ok" style={{ marginLeft: 6 }}>当前使用</span>}
                </div>
                <div className="set-row-desc">
                  {authLabel(acc.auth, acc.configured)} · 出口：{acc.proxyId ? `固定代理「${acc.proxyId}」` : "不设代理"}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                {!acc.active && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-soft"
                      data-select-account-wait={`${acc.channel}:${acc.id}`}
                      disabled={busyKey !== null}
                      onClick={() => void submitSelectAccount(acc.channel, acc.id, "wait")}
                    >
                      等当前干完再切
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-select-account-cancel={`${acc.channel}:${acc.id}`}
                      disabled={busyKey !== null}
                      onClick={() => void submitSelectAccount(acc.channel, acc.id, "cancel")}
                    >
                      立刻停下切换
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  data-remove-account={`${acc.channel}:${acc.id}`}
                  disabled={busyKey !== null}
                  onClick={() => void submitRemoveAccount(acc.channel, acc.id)}
                >
                  移除
                </button>
              </div>
            </div>
          ))
        )}

        {showAddAccount && (
          <div className="inline-form-box">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>所属渠道</span>
              <div className="seg-group" style={{ flexWrap: "wrap" }}>
                {runtimeView.channels.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    className="seg-btn"
                    aria-pressed={(selectedAccChannelObj?.id ?? "") === c.id}
                    onClick={() => setAccChannel(c.id)}
                  >
                    {c.id}
                  </button>
                ))}
              </div>
            </div>
            <div className="form-grid-2">
              <label className="field-label">
                <span>账号名称</span>
                <input id="input-account-id" type="text" className="text-input" value={accId} onChange={e => setAccId(e.target.value)} placeholder="例如 backup-acc" />
              </label>
              {!selectedAccIsCli ? (
                <label className="field-label">
                  <span>访问密钥（写入后不回显）</span>
                  {selectedAccChannelObj?.kind === "openai-compatible" && accAnon ? (
                    <button type="button" className="btn btn-sm" onClick={() => setAccAnon(false)}>当前匿名 · 点此改填密钥</button>
                  ) : (
                    <input id="input-account-secret" type="password" autoComplete="off" className="text-input" value={accSecret} onChange={e => setAccSecret(e.target.value)} placeholder="输入 API 密钥" />
                  )}
                </label>
              ) : (
                <div className="notice-box" style={{ alignSelf: "end" }}>独立隔离环境，不填写外部密钥。</div>
              )}
            </div>
            {runtimeView.proxies.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>绑定固定代理（可选）</span>
                <div className="seg-group" style={{ flexWrap: "wrap" }}>
                  <button type="button" className="seg-btn" aria-pressed={accProxyId === null} onClick={() => setAccProxyId(null)}>不设代理</button>
                  {runtimeView.proxies.map(px => (
                    <button key={px.id} type="button" className="seg-btn" aria-pressed={accProxyId === px.id} onClick={() => setAccProxyId(px.id)}>
                      {px.id}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="button" id="btn-save-account" className="btn btn-sm btn-primary" disabled={busyKey !== null} onClick={() => void submitAddAccount()}>
                保存账号
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="set-card" id="settings-proxies-card">
        <div className="set-card-title">
          <span>固定出口代理</span>
          <button type="button" id="btn-add-proxy" className="btn btn-sm btn-soft" onClick={() => setShowAddProxy(v => !v)}>
            {showAddProxy ? "收起" : "+ 新增固定代理"}
          </button>
        </div>

        {runtimeView.proxies.length === 0 ? (
          <div className="notice-box">当前未配置固定代理。如需让某个账号固定从指定出口访问，可点右上角新增。</div>
        ) : (
          runtimeView.proxies.map(px => {
            const bound = runtimeView.accounts.some(a => a.proxyId === px.id);
            return (
              <div key={px.id} className="set-row" data-proxy-row={px.id}>
                <div>
                  <div className="set-row-name">
                    {px.id}
                    {bound && <span className="tag tag-accent" style={{ marginLeft: 6 }}>已绑定账号</span>}
                  </div>
                  <div className="set-row-desc">{px.url}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-danger-ghost"
                  data-remove-proxy={px.id}
                  disabled={bound || busyKey !== null}
                  title={bound ? "请先解绑使用此代理的账号后再移除" : undefined}
                  onClick={() => void submitRemoveProxy(px.id)}
                >
                  {bound ? "先解绑再移除" : "移除"}
                </button>
              </div>
            );
          })
        )}

        {showAddProxy && (
          <div className="inline-form-box">
            <div className="form-grid-2">
              <label className="field-label">
                <span>代理名称</span>
                <input id="input-proxy-id" type="text" className="text-input" value={proxyId} onChange={e => setProxyId(e.target.value)} placeholder="例如 sg-proxy" />
              </label>
              <label className="field-label">
                <span>HTTP 代理地址</span>
                <input id="input-proxy-url" type="url" className="text-input" value={proxyUrl} onChange={e => setProxyUrl(e.target.value)} placeholder="http://127.0.0.1:7890" />
              </label>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="button" id="btn-save-proxy" className="btn btn-sm btn-primary" disabled={busyKey !== null} onClick={() => void submitAddProxy()}>
                保存固定代理
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="set-card" id="settings-allowed-models-card">
        <div className="set-card-title">
          <span>公司允许使用的模型</span>
          <span className="tag">{company.allowedModels.length} 个已启用</span>
        </div>
        <div className="notice-box">勾选后总经理和各部门才能选用对应模型；总经理当前正在使用的模型不能取消勾选。</div>
        {runtimeView.channels.flatMap(ch =>
          ch.models.map(m => {
            const key = `${ch.id}\0${m.id}`;
            const enabled = allowedSet.has(key);
            const isExec = key === execKey;
            return (
              <div key={key} className="set-row">
                <div>
                  <div className="set-row-name">
                    {ch.id} · {m.id}
                    {isExec && <span className="tag tag-accent" style={{ marginLeft: 6 }}>总经理使用中</span>}
                  </div>
                  <div className="set-row-desc">{CHANNEL_KIND_LABELS[ch.kind]}</div>
                </div>
                <button
                  type="button"
                  className="switch-btn"
                  role="switch"
                  aria-checked={enabled}
                  disabled={isExec || busyKey !== null}
                  aria-label={`启用或停用 ${ch.id} 的 ${m.id}`}
                  onClick={() => void toggleCompanyModel(ch.id, m.id)}
                />
              </div>
            );
          }),
        )}
      </section>
    </>
  );
}

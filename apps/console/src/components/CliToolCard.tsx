import { useState } from "react";
import type {
  CliChannelStatus, CliStatus, ModelDefinition, ModelRef, RuntimeView,
} from "@pios/contracts";
import { accountDisplayName } from "../api/catalog.ts";
import { formatCliInlineError, isNetworkFailureCode } from "../api/ipc-errors.ts";
import {
  formatBytesMB, formatCapabilityBadges, formatCheckedTime, formatCliAccountBadge,
  formatInstallPhaseLabel, suggestUniqueChannelId, type CliToolMeta,
} from "../api/model-presets.ts";
import { QUOTA_SOURCE_LABELS, resolveAccountUnifiedQuota } from "../api/quota-format.ts";
import type { ModelWorkbenchActions } from "../state/useModelWorkbenchActions.ts";
import { ChannelFailoverPanel, describeAccountCooldown } from "./ChannelFailoverPanel.tsx";
import { CliAccountQuotaBar, formatCooldownLine, formatQuotaTime } from "./CliAccountQuotaBar.tsx";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { GoToProxyButton, NetworkRetryHint } from "./NetworkRetryHint.tsx";

interface CliToolCardProps {
  readonly meta: CliToolMeta;
  readonly status: CliChannelStatus | null;
  readonly cliStatus?: CliStatus | null | undefined;
  readonly runtimeView: RuntimeView;
  readonly actions: ModelWorkbenchActions;
  readonly allowedModelKeys?: ReadonlySet<string> | undefined;
  readonly execModelKey?: string | undefined;
  readonly onToggleCompanyModel?: ((provider: string, model: string) => Promise<void>) | undefined;
}

function isDefaultSlotId(id: string): boolean {
  const lower = id.toLowerCase();
  return lower === "main" || lower === "account" || lower.startsWith("account-") || lower.startsWith("work");
}

export function CliToolCard({
  meta,
  status,
  cliStatus = null,
  runtimeView,
  actions,
  allowedModelKeys,
  execModelKey,
  onToggleCompanyModel,
}: CliToolCardProps) {
  const [installProxyId, setInstallProxyId] = useState<string | null>(null);
  const [quickProxyId, setQuickProxyId] = useState<string | null>(null);
  const [showAddAcc, setShowAddAcc] = useState(false);
  const [newAccId, setNewAccId] = useState("");
  const [newAccProxyId, setNewAccProxyId] = useState<string | null>(null);
  const [modelsExpanded, setModelsExpanded] = useState(true);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);

  const now = Date.now();
  const channels = runtimeView.channels.filter(c => c.kind === meta.kind);
  const channelIds = new Set(channels.map(c => c.id));
  const orderedAccounts = runtimeView.accounts
    .filter(a => channelIds.has(a.channel))
    .map((acc, idx) => ({ acc, order: acc.priority ?? idx + 1, idx }))
    .sort((a, b) => a.order - b.order || a.idx - b.idx);
  const accounts = orderedAccounts.map(x => x.acc);
  const activeAccount = accounts.find(a => a.active) ?? accounts[0] ?? null;
  const activeChannel = activeAccount
    ? channels.find(c => c.id === activeAccount.channel) ?? channels[0] ?? null
    : channels[0] ?? null;

  const installed = status?.installed ?? false;
  const op = status?.operation ?? null;
  const progress = status?.progress ?? null;
  const isInstalling = op === "install";
  const isLoggingIn = op === "login";
  const isProbing = op === "probe";
  const hasBusyOp = op !== null;
  const cardBusy = Boolean(actions.cliBusyKey);

  const activeAccKey = activeAccount ? `${activeAccount.channel}:${activeAccount.id}` : null;
  const activeAccStatus = activeAccKey ? status?.accounts[activeAccKey] : undefined;
  const probedModels: readonly ModelDefinition[] = (activeAccStatus?.models?.length
    ? activeAccStatus.models
    : activeChannel?.models) ?? [];

  const handleOpenAddAcc = () => {
    if (!showAddAcc) {
      setNewAccId("");
      setNewAccProxyId(null);
    }
    setShowAddAcc(v => !v);
  };

  const handleCreateAccount = async (startLogin: boolean) => {
    const slotId = newAccId.trim() || suggestUniqueChannelId("account", accounts.map(a => a.id));
    const ok = await actions.quickAddCliAccount(meta.kind, slotId, newAccProxyId, startLogin);
    if (ok) {
      setShowAddAcc(false);
      setNewAccId("");
      setNewAccProxyId(null);
    }
  };

  const handleEnableAll = async () => {
    if (!activeChannel || probedModels.length === 0) return;
    const refs: ModelRef[] = probedModels.map(m => ({ provider: activeChannel.id, model: m.id }));
    await actions.enableModelsForCompany(refs);
  };

  const renderInstallStatusBadge = () => {
    if (isInstalling) return <span className="tag tag-accent">安装中…</span>;
    if (installed) {
      return (
        <span className="tag tag-ok">
          已就绪{status?.version ? ` · v${status.version}` : ""}
        </span>
      );
    }
    if (status && !status.availableVersion) {
      return <span className="tag tag-warn">暂不支持当前系统</span>;
    }
    return (
      <span className="tag">
        未安装{status?.availableVersion ? `（官方版本 v${status.availableVersion}）` : ""}
      </span>
    );
  };

  const renderProgress = () => {
    if (!isInstalling || !progress) return null;
    const knownTotal = progress.totalBytes !== null && progress.totalBytes > 0;
    const pct = knownTotal
      ? Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes!) * 100))
      : null;

    return (
      <div className="cli-progress-box" data-cli-progress={meta.kind} role="status" aria-live="polite">
        <div className="cli-progress-head">
          <strong>{formatInstallPhaseLabel(progress.phase)}</strong>
          <span className="tabular cli-progress-bytes">
            {knownTotal
              ? `已下载 ${formatBytesMB(progress.downloadedBytes)} / ${formatBytesMB(progress.totalBytes!)}（${pct}%）`
              : `已下载 ${formatBytesMB(progress.downloadedBytes)}`}
          </span>
        </div>
        {knownTotal ? (
          <progress
            className="cli-progress-bar"
            value={progress.downloadedBytes}
            max={progress.totalBytes!}
            aria-label={`${meta.name} 安装进度`}
          />
        ) : (
          <progress className="cli-progress-bar" aria-label={`${meta.name} 正在安装`} />
        )}
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="btn btn-sm btn-danger-ghost"
            data-cli-cancel-install={meta.kind}
            disabled={cardBusy}
            onClick={() => void actions.cancelCliInstall(meta.kind)}
          >
            取消安装
          </button>
        </div>
      </div>
    );
  };

  const componentError = !hasBusyOp ? formatCliInlineError(status?.error ?? null) : null;
  const supportsIdentity = meta.kind === "antigravity" || meta.kind === "codex" || meta.kind === "claude-code";
  const loggingInAcc = isLoggingIn && status?.channel && status.accountId
    ? accounts.find(a => a.channel === status.channel && a.id === status.accountId)
    : undefined;
  const loggingInIdentity = loggingInAcc?.identity?.trim()
    || (status?.channel && status.accountId ? status.accounts[`${status.channel}:${status.accountId}`]?.identity?.trim() : "")
    || null;

  return (
    <article className="cli-tool-card" data-cli-card={meta.kind}>
      <div className="cli-tool-head">
        <div className="cli-tool-title-block">
          <div className="saved-channel-title-row">
            <h3>{meta.name}</h3>
            {renderInstallStatusBadge()}
          </div>
          <p className="cli-tool-desc">{meta.desc}</p>
        </div>

        {!installed && !isInstalling && (
          <div className="cli-install-controls">
            {runtimeView.proxies.length > 0 ? (
              <CustomProxyPicker
                compact
                id={`cli-install-proxy-${meta.kind}`}
                proxies={runtimeView.proxies}
                value={installProxyId}
                placeholder="通过固定代理下载（可选）"
                onChange={setInstallProxyId}
              />
            ) : (
              <GoToProxyButton scope={`cli-${meta.kind}`} />
            )}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-cli-install={meta.kind}
              disabled={cardBusy || (status !== null && !status.availableVersion)}
              onClick={() => void actions.installCli(meta.kind, installProxyId)}
            >
              一键安装
            </button>
          </div>
        )}
      </div>

      {renderProgress()}

      {componentError && (
        <div className="notice-box warn" role="alert" data-cli-error={meta.kind}>
          {componentError}
        </div>
      )}

      {componentError && isNetworkFailureCode(status?.error ?? null) && (
        installed ? (
          <div className="net-retry-actions"><GoToProxyButton scope={`cli-${meta.kind}`} /></div>
        ) : (
          <NetworkRetryHint
            scope={`cli-${meta.kind}`}
            proxies={runtimeView.proxies}
            disabled={cardBusy || hasBusyOp}
            onRetry={proxyId => actions.installCli(meta.kind, proxyId)}
          />
        )
      )}

      {isLoggingIn && status?.channel && status.accountId && (
        <div className="cli-login-banner" data-cli-login-banner={meta.kind} role="status" aria-live="polite">
          <div className="cli-login-banner-body">
            <span className="dot accent stream-dot" />
            <div>
              <strong>{loggingInIdentity ? `正在登录账号「${loggingInIdentity}」` : "正在登录独立隔离账号"}</strong>
              <div>{meta.loginGuide}</div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-danger-ghost"
            data-cli-cancel-login={`${status.channel}:${status.accountId}`}
            disabled={cardBusy}
            onClick={() => void actions.cancelCliLogin(status.channel!, status.accountId!)}
          >
            取消登录
          </button>
        </div>
      )}

      <div className="cli-accounts-section">
        <div className="cli-accounts-head">
          <span className="api-section-label">
            独立隔离账号（{accounts.length}）
          </span>
          {accounts.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              data-cli-add-more={meta.kind}
              onClick={handleOpenAddAcc}
            >
              {showAddAcc ? "收起" : "+ 添加更多隔离账号"}
            </button>
          )}
        </div>

        {accounts.length === 0 ? (
          <div className="cli-empty-acc-bar">
            <div className="cli-empty-acc-copy">
              {installed
                ? "组件已就绪。点右侧按钮立即创建一个独立隔离账号并开始登录，完成后自动同步全部真实模型。"
                : "安装后即可一键创建独立账号登录；也可以先建好账号并绑定固定代理。"}
            </div>
            <div className="cli-empty-acc-actions">
              {runtimeView.proxies.length > 0 && (
                <CustomProxyPicker
                  compact
                  proxies={runtimeView.proxies}
                  value={quickProxyId}
                  placeholder="绑定固定代理（可选）"
                  onChange={setQuickProxyId}
                />
              )}
              <button
                type="button"
                className={`btn btn-sm ${installed ? "btn-primary" : "btn-soft"}`}
                data-cli-quick-login={meta.kind}
                disabled={cardBusy || hasBusyOp}
                onClick={() => void actions.quickAddCliAccount(meta.kind, "main", quickProxyId, installed)}
              >
                {installed ? "添加独立账号并登录" : "先添加独立账号"}
              </button>
            </div>
          </div>
        ) : (
          <div className="cli-account-list">
            {orderedAccounts.map(({ acc, order }) => {
              const accKey = `${acc.channel}:${acc.id}`;
              const accSt = status?.accounts[accKey];
              const resolvedQuota = resolveAccountUnifiedQuota(acc, meta.kind, cliStatus);
              const badge = formatCliAccountBadge(meta.kind, accSt);
              const isThisLoggingIn = isLoggingIn && status?.channel === acc.channel && status.accountId === acc.id;
              const isThisProbing = isProbing && status?.channel === acc.channel && status.accountId === acc.id;
              const accErr = !isThisLoggingIn && !isThisProbing ? formatCliInlineError(accSt?.error ?? null) : null;
              const hasLocalAuth = Boolean(accSt?.loggedIn || acc.configured || accSt?.credentialsPresent);
              const realIdentity = acc.identity?.trim() || accSt?.identity?.trim() || null;
              const displayName = accountDisplayName(acc, accSt?.identity);
              const tier = resolvedQuota.tier ?? accSt?.quota?.tier ?? null;
              const showNoteTag = Boolean(realIdentity && acc.id !== realIdentity && !isDefaultSlotId(acc.id));
              const identityHint = !realIdentity && supportsIdentity
                ? (hasLocalAuth ? "点「刷新模型」或「检测状态」即可自动读取真实账号 ID" : "登录完成后自动显示真实账号 ID")
                : null;
              const isCooling = acc.cooldownUntil !== null && acc.cooldownUntil > now;
              const cool = isCooling ? describeAccountCooldown(acc.cooldownReason) : null;
              const cooldownLine = isCooling && acc.cooldownUntil !== null
                ? formatCooldownLine(acc.cooldownUntil, acc.cooldownReason, now)
                : null;
              const badgeToneCls = badge.tone === "muted" ? "" : ` tag-${badge.tone}`;
              const checkedLabel = resolvedQuota.fetchedAt
                ? `${QUOTA_SOURCE_LABELS[resolvedQuota.source]} · ${formatQuotaTime(resolvedQuota.fetchedAt)}`
                : `上次检测：${formatCheckedTime(accSt?.lastCheckedAt ?? null)}`;

              return (
                <div key={accKey} className="cli-account-row" data-cli-account={accKey}>
                  <div className="cli-account-info">
                    <div className="saved-channel-title-row">
                      <span className="cli-account-order tabular" data-cli-order={accKey} title={`同渠道顺位 #${order}`}>
                        #{order}
                      </span>
                      <strong className="cli-account-name">{displayName}</strong>
                      {acc.active && <span className="tag tag-ok">当前首选</span>}
                      {cool ? (
                        <span className={`tag ${cool.tagClass}`}>{cool.badgeLabel}</span>
                      ) : (
                        <span className={`tag${badgeToneCls}`}>{badge.label}</span>
                      )}
                    </div>
                    <div className="cli-account-meta">
                      {cool && <span>{badge.label} ·</span>}
                      {tier && <span>{tier} ·</span>}
                      {showNoteTag && <span>备注：{acc.id} ·</span>}
                      <span>{acc.proxyId ? `代理：${acc.proxyId}` : "直连"} ·</span>
                      <span className="tabular">{checkedLabel}</span>
                      {identityHint && <span>· {identityHint}</span>}
                      {accErr && <span className="cli-account-err">· {accErr}</span>}
                      {accErr && isNetworkFailureCode(accSt?.error ?? null) && (
                        <GoToProxyButton scope={`cli-${accKey}`} ghost label="配置固定代理" />
                      )}
                    </div>
                  </div>

                  <div className="cli-account-actions">
                    {isThisLoggingIn ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger-ghost"
                        disabled={cardBusy}
                        onClick={() => void actions.cancelCliLogin(acc.channel, acc.id)}
                      >
                        取消登录
                      </button>
                    ) : (
                      <>
                        {!acc.active && (
                          <button
                            type="button"
                            className={`btn btn-sm ${accSt?.loggedIn ? "btn-primary" : ""}`}
                            data-cli-select-btn={accKey}
                            disabled={cardBusy || hasBusyOp}
                            onClick={() => void actions.changeSettings(
                              {
                                kind: "account.select",
                                expectedRevision: runtimeView.revision,
                                channel: acc.channel,
                                accountId: acc.id,
                                drain: "wait",
                              },
                              `已将「${displayName}」设为当前使用账号`,
                            )}
                          >
                            设为当前使用
                          </button>
                        )}
                        {installed && (
                          <button
                            type="button"
                            className={`btn btn-sm ${accSt?.loggedIn ? "btn-ghost" : "btn-primary"}`}
                            data-cli-login-btn={accKey}
                            disabled={cardBusy || hasBusyOp}
                            onClick={() => void actions.startCliLogin(acc.channel, acc.id)}
                          >
                            {accSt?.loggedIn ? "重新登录" : "登录"}
                          </button>
                        )}
                        {installed && (
                          <button
                            type="button"
                            className="btn btn-sm btn-soft"
                            data-cli-probe-btn={accKey}
                            disabled={cardBusy || hasBusyOp}
                            onClick={() => void actions.probeCli(acc.channel, acc.id, true)}
                          >
                            {isThisProbing ? "刷新中…" : (accSt?.loggedIn ? "刷新模型与额度" : "检测状态")}
                          </button>
                        )}
                        {hasLocalAuth && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            data-cli-logout-btn={accKey}
                            disabled={cardBusy || hasBusyOp}
                            onClick={() => void actions.logoutCli(acc.channel, acc.id)}
                          >
                            退出登录
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm btn-danger-ghost"
                          data-cli-remove-acc={accKey}
                          disabled={cardBusy || hasBusyOp}
                          onClick={() => void actions.changeSettings(
                            {
                              kind: "account.remove",
                              expectedRevision: runtimeView.revision,
                              channel: acc.channel,
                              accountId: acc.id,
                            },
                            `已移除独立账号「${displayName}」`,
                          )}
                        >
                          移除账号
                        </button>
                      </>
                    )}
                  </div>
                  <CliAccountQuotaBar
                    accKey={accKey}
                    quota={accSt?.quota}
                    unifiedQuota={resolvedQuota}
                    cooldownLine={cooldownLine}
                  />
                </div>
              );
            })}
          </div>
        )}

        {activeChannel && accounts.length > 0 && (
          <ChannelFailoverPanel
            channelId={activeChannel.id}
            runtimeView={runtimeView}
            actions={actions}
            disabled={hasBusyOp}
          />
        )}

        {showAddAcc && (
          <div className="inline-form-box" data-cli-add-form={meta.kind}>
            <div className="api-section-label">添加新的独立隔离账号（不同账号可绑定不同代理，互不串号）</div>
            <div className="form-grid-2">
              <label className="field-label">
                <span>账号备注（可选，登录后自动显示真实账号 ID）</span>
                <input
                  type="text"
                  className="text-input"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={newAccId}
                  onChange={e => setNewAccId(e.target.value)}
                  placeholder="可留空，或填简短备注如 work-2"
                />
              </label>
              <div className="field-label">
                <span>绑定固定代理（可选）</span>
                <CustomProxyPicker
                  proxies={runtimeView.proxies}
                  value={newAccProxyId}
                  onChange={setNewAccProxyId}
                />
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowAddAcc(false)}>取消</button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={cardBusy || hasBusyOp}
                onClick={() => void handleCreateAccount(false)}
              >
                仅保存账号
              </button>
              {installed && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={cardBusy || hasBusyOp}
                  onClick={() => void handleCreateAccount(true)}
                >
                  保存并立即登录
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {probedModels.length > 0 && activeChannel && (
        <div className="cli-models-section" data-cli-models={meta.kind}>
          <div className="cli-models-head">
            <button
              type="button"
              className="cli-models-toggle"
              aria-expanded={modelsExpanded}
              onClick={() => setModelsExpanded(v => !v)}
            >
              <span>{modelsExpanded ? "▾" : "▸"} 已同步的真实模型（{probedModels.length}）</span>
            </button>
            {allowedModelKeys && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => void handleEnableAll()}
              >
                全部启用
              </button>
            )}
          </div>

          {modelsExpanded && (
            <div className="cli-model-grid">
              {probedModels.map(m => {
                const badges = formatCapabilityBadges(m.capabilities);
                const key = `${activeChannel.id}\0${m.id}`;
                const enabled = allowedModelKeys?.has(key) ?? false;
                const isExec = execModelKey === key;
                const familyCount = m.family ? Object.keys(m.family.variants).length : 0;

                return (
                  <div key={m.id} className="cli-model-pill-card">
                    <div className="cli-model-pill-top">
                      <strong>{m.id}</strong>
                      {allowedModelKeys && onToggleCompanyModel && (
                        <button
                          type="button"
                          className={`btn btn-sm ${enabled ? "btn-soft" : "btn-ghost"}`}
                          style={{ height: 24, padding: "0 8px", fontSize: 11.5 }}
                          disabled={isExec || togglingKey === key}
                          onClick={async () => {
                            setTogglingKey(key);
                            try { await onToggleCompanyModel(activeChannel.id, m.id); }
                            finally { setTogglingKey(null); }
                          }}
                        >
                          {isExec ? "派司使用中" : (enabled ? "已启用" : "+ 启用")}
                        </button>
                      )}
                    </div>
                    <div className="cap-badge-row">
                      {badges.map(b => (
                        <span key={b.label} className={`tag${b.tone === "ok" ? " tag-ok" : " tag-accent"}`}>
                          {b.label}
                        </span>
                      ))}
                      {familyCount > 0 && <span className="tag">原生变体 {familyCount} 档</span>}
                      {badges.length === 0 && familyCount === 0 && <span className="tag">标准对话</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

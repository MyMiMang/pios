import { useEffect, useState } from "react";
import type { HindsightStatus, ModelRef, ProxyProfile } from "@pios/contracts";
import {
  FALLBACK_NOTICE, formatSyncCounts, hindsightErrorIsNetwork, hindsightErrorText, hindsightOperationLabel,
  hindsightStateInfo,
} from "../api/hindsight-format.ts";
import { formatBytesMB, formatInstallPhaseLabel } from "../api/model-presets.ts";
import type { ConsolePlatform } from "../api/platform.ts";
import type { HindsightActions } from "../state/useHindsightActions.ts";
import { HindsightConfigFields } from "./HindsightConfigFields.tsx";
import { HindsightInstallPanel } from "./HindsightInstallPanel.tsx";
import { GoToProxyButton } from "./NetworkRetryHint.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

interface SettingsHindsightCardProps {
  readonly status: HindsightStatus | null;
  readonly actions: HindsightActions;
  readonly proxies: readonly ProxyProfile[];
  readonly allowedModels: readonly ModelRef[];
  readonly platform?: ConsolePlatform | undefined;
}

const TONE_CLASS: Readonly<Record<string, string>> = {
  ok: " tag-ok", accent: " tag-accent", warn: " tag-warn", danger: " tag-danger", muted: "",
};

const HINDSIGHT_DESC_TEXT = "让派司和各小组按「意思」联想找回记忆，而不只是碰关键词；现已支持全局与各小组记忆的语义联想、自动整理最新结论和综合反思。各层记忆依然互相隔离，删除或停用后立即生效，不会再次复活。";

function Description() {
  return (
    <div className="set-row-desc hs-desc">按意思联想找回记忆，各层仍互相隔离</div>
  );
}

export function SettingsHindsightCard({ status, actions, proxies, allowedModels, platform }: SettingsHindsightCardProps) {
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const { refresh } = actions;

  useEffect(() => { void refresh(); }, [refresh]);

  if (!status) {
    return (
      <section className="set-card hs-card" id="settings-hindsight-card" data-hs-state="loading">
        <div className="set-card-title">
          <span className="set-title-inline">
            <span>语义记忆引擎</span>
            <SettingHelpTip label="语义记忆引擎说明" text={HINDSIGHT_DESC_TEXT} />
          </span>
        </div>
        <Description />
        <div className="notice-box">
          {actions.loadFailed ? "暂时读不到引擎状态，记忆照常用本机检索。" : "正在读取引擎状态…"}
        </div>
        {actions.loadFailed && (
          <div><button type="button" className="btn btn-sm" onClick={() => void refresh()}>重新读取</button></div>
        )}
      </section>
    );
  }

  const cfg = status.config;
  const info = hindsightStateInfo(status.state);
  const isLocal = cfg.mode === "local";
  const localProxyUnsupported = isLocal && platform === "windows";
  const installing = status.operation === "install" || status.state === "installing";
  const otherOp = status.operation !== null && !installing ? status.operation : null;
  const idle = status.operation === null && !installing && status.state !== "starting";
  const showEngineControl = isLocal ? status.installed : status.state === "ready";
  const errorText = status.state === "error" || (status.state === "down" && status.lastError)
    ? hindsightErrorText(status, platform) : null;
  const wasCancelled = status.lastError === "cancelled" && status.state !== "error" && !installing;
  const needsInstall = cfg.enabled && isLocal && !status.installed && !installing;
  const busy = actions.busyKey !== null;
  const showRebuild = status.state === "ready" && idle;
  const progress = status.progress;
  const knownTotal = progress !== null && progress.totalBytes !== null && progress.totalBytes > 0;
  const pct = knownTotal && progress && progress.totalBytes !== null
    ? Math.max(0, Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100)))
    : null;
  const detailText = status.detail.trim();
  const installTitle = detailText || (progress ? formatInstallPhaseLabel(progress.phase) : hindsightOperationLabel("install"));
  const progressBytesLabel = progress === null
    ? null
    : knownTotal && progress.totalBytes !== null
      ? `已下载 ${formatBytesMB(progress.downloadedBytes)} / ${formatBytesMB(progress.totalBytes)}（${pct}%）`
      : progress.downloadedBytes > 0
        ? `已写入 ${formatBytesMB(progress.downloadedBytes)}`
        : "处理中…";

  return (
    <section className="set-card hs-card" id="settings-hindsight-card" data-hs-state={status.state}>
      <div className="set-card-title">
        <span className="set-title-inline">
          <span>语义记忆引擎</span>
          <SettingHelpTip label="语义记忆引擎说明" text={HINDSIGHT_DESC_TEXT} />
        </span>
        <span className={`tag${TONE_CLASS[info.tone] ?? ""}`} data-hs-badge="true">{info.label}</span>
      </div>
      <Description />

      <div className="set-row">
        <div>
          <div className="set-row-name">启用语义记忆引擎</div>
          <div className="set-row-desc" id="hs-disclosure">
            整理记忆可能调用收费模型，即使选本机，内容也可能发给模型服务。
            {!isLocal && "当前选了远程服务，连接后会发送记忆内容和检索词。"}
          </div>
        </div>
        <button
          type="button"
          id="switch-hs-enabled"
          className="switch-btn"
          role="switch"
          aria-checked={cfg.enabled}
          aria-label="启用语义记忆引擎" aria-describedby="hs-disclosure"
          disabled={busy || status.operation !== null}
          onClick={() => void actions.configure({ enabled: !cfg.enabled })}
        />
      </div>

      {!cfg.enabled && <div className="notice-box" data-hs-fallback="true">未开启。{FALLBACK_NOTICE}</div>}
      {actions.actionError && (
        <div className="notice-box warn hs-message" data-hs-action-error="true">
          <span role="alert">{actions.actionError}</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void refresh()}>重新读取</button>
        </div>
      )}

      {cfg.enabled && (
        <>
          {status.state !== "ready" && (
            <div className="notice-box" data-hs-fallback="true">{FALLBACK_NOTICE}</div>
          )}

          <div className="hs-status-row">
            {!installing && detailText !== "" && <span className="field-help" data-hs-detail="true">{detailText}</span>}
            <span className="tag tabular" data-hs-counts="true">{formatSyncCounts(status)}</span>
          </div>

          {installing && (
            <div className="cli-progress-box" data-hs-progress="install" role="status" aria-live="polite">
              <div className="cli-progress-head">
                <strong>{installTitle}</strong>
                {progressBytesLabel && (
                  <span className="tabular cli-progress-bytes">{progressBytesLabel}</span>
                )}
              </div>
              {knownTotal && progress && progress.totalBytes !== null ? (
                <progress className="cli-progress-bar" value={progress.downloadedBytes} max={progress.totalBytes} aria-label="安装进度" />
              ) : (
                <progress className="cli-progress-bar" aria-label="正在安装" />
              )}
              <div className="hs-progress-foot">
                <button
                  type="button"
                  className="btn btn-sm btn-danger-ghost"
                  id="btn-hs-cancel"
                  disabled={busy}
                  onClick={() => void actions.cancel()}
                >
                  取消安装
                </button>
              </div>
            </div>
          )}

          {(otherOp !== null || status.state === "starting") && !installing && (
            <div className="cli-progress-box" data-hs-progress="op" role="status" aria-live="polite">
              <div className="cli-progress-head">
                <strong>{hindsightOperationLabel(otherOp ?? "start")}</strong>
              </div>
              <progress className="cli-progress-bar" aria-label="处理中" />
            </div>
          )}

          {errorText && (
            <div className="release-warn-box" role="alert" data-hs-error="true">{errorText}</div>
          )}
          {wasCancelled && <div className="notice-box" data-hs-cancelled="true">已取消安装，没有改动任何东西。</div>}

          {needsInstall && (
            <div className="set-row" data-hs-install={errorText ? "retry" : "first"}>
              <div>
                <div className="set-row-name">
                  {errorText ? "重新安装语义记忆引擎" : "一键安装语义记忆引擎"}
                </div>
                <div className="set-row-desc">
                  {localProxyUnsupported
                    ? errorText
                      ? "下载失败时可在下方「高级设置」切换「国内镜像」或「自动选择」后重试。"
                      : "首次使用需下载运行环境与本地语义模型；默认自动选择源，也可在下方高级设置切换国内镜像。"
                    : errorText
                      ? "下载失败时可在下方「高级设置」切换国内镜像或固定代理后重试。"
                      : "首次使用需下载运行环境与本地语义模型；默认走官方源，也可在下方高级设置调整镜像或代理。"}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                id="btn-hs-install"
                disabled={busy}
                onClick={() => void actions.install()}
              >
                {actions.busyKey === "install" ? "正在受理…" : errorText ? "重新安装" : "一键安装"}
              </button>
            </div>
          )}

          {idle && (showRebuild || showEngineControl) && (
            <div className="hs-actions" data-hs-actions="true">
              {showEngineControl && (
                status.state === "ready" ? (
                  <button type="button" className="btn btn-sm" id="btn-hs-stop" disabled={busy} onClick={() => void actions.stop()}>
                    {isLocal ? "停止引擎" : "断开远程服务"}
                  </button>
                ) : (
                  <button type="button" className="btn btn-sm btn-primary" id="btn-hs-start" disabled={busy} onClick={() => void actions.start()}>
                    {status.state === "error" ? "重新启动" : "启动引擎"}
                  </button>
                )
              )}
              {showRebuild && (
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  id="btn-hs-consolidate"
                  disabled={busy}
                  onClick={() => {
                    setConfirmRebuild(false);
                    void actions.consolidate();
                  }}
                >
                  {actions.busyKey === "consolidate" ? "整理中…" : "立即整理记忆"}
                </button>
              )}
              {showRebuild && !confirmRebuild && (
                <button type="button" className="btn btn-sm btn-soft" id="btn-hs-rebuild" disabled={busy} onClick={() => setConfirmRebuild(true)}>
                  重建索引
                </button>
              )}
              {errorText && hindsightErrorIsNetwork(status.lastError) && proxies.length === 0 && !localProxyUnsupported && (
                <GoToProxyButton scope="hindsight" />
              )}
            </div>
          )}

          {showRebuild && confirmRebuild && (
            <div className="revoke-confirm-bar" data-hs-rebuild-confirm="true">
              <span>
                {isLocal ? "会在本机重建索引。" : "会把允许同步的记忆重新发给已保存的远程服务。"}
                本机记忆不会丢，记忆越多，耗时越长。
              </span>
              <div className="learning-inline-actions">
                <button type="button" className="btn btn-sm" onClick={() => setConfirmRebuild(false)}>再想想</button>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  id="btn-hs-rebuild-confirm"
                  disabled={busy}
                  onClick={() => { void actions.rebuild().then(() => setConfirmRebuild(false)); }}
                >
                  确认重建
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {(cfg.enabled || cfg.hasRemoteKey || !isLocal) && (
        <details className="fold-steps hs-fold" data-hs-advanced="true">
          <summary>高级设置（镜像源、本地模型与远程引擎）</summary>
          <div className="hs-fold-body">
            {isLocal && (
              <HindsightInstallPanel
                status={status}
                actions={actions}
                proxies={proxies}
                variant={errorText ? "retry" : "first"}
                showInstallButton={false}
                platform={platform}
              />
            )}
            <HindsightConfigFields
              status={status}
              actions={actions}
              allowedModels={allowedModels}
              flatPrecision
            />
          </div>
        </details>
      )}
    </section>
  );
}

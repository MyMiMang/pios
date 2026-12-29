import { useEffect, useState } from "react";
import type { LocalKwsStatusView, ProxyProfile, WakeWordPhrase } from "@pios/contracts";
import { formatBytesMB } from "../api/model-presets.ts";
import type { ConsolePlatform } from "../api/platform.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";
import { formatLocalAsrError, formatLocalAsrPhaseLabel } from "./VoiceLocalAsrSection.tsx";

const WAKE_PHRASES: readonly (readonly [WakeWordPhrase, string])[] = [
  ["nihao_paisi", "你好派司"],
  ["hai_paisi", "嗨派司"],
];

export interface VoiceWakeSectionProps {
  readonly platform: ConsolePlatform;
  readonly voiceEnabled: boolean;
  readonly hotkeyEnabled: boolean;
  readonly wakeWordEnabled: boolean;
  readonly wakeWordPhrase: WakeWordPhrase;
  readonly status: LocalKwsStatusView | null;
  readonly busyKey: string | null;
  readonly configBusy: boolean;
  readonly defaultProxyId: string | null;
  readonly proxies: readonly ProxyProfile[];
  readonly onToggleHotkey: (next: boolean) => void;
  readonly onToggleWakeWord: (next: boolean) => void;
  readonly onSelectPhrase: (phrase: WakeWordPhrase) => void;
  readonly onInstallKws?: ((opts?: { readonly proxyId?: string | null }) => Promise<unknown>) | undefined;
  readonly onCancelKws?: (() => Promise<unknown>) | undefined;
  readonly onUninstallKws?: (() => Promise<unknown>) | undefined;
}

export function VoiceWakeSection({
  platform,
  voiceEnabled,
  hotkeyEnabled,
  wakeWordEnabled,
  wakeWordPhrase,
  status,
  busyKey,
  configBusy,
  defaultProxyId,
  proxies,
  onToggleHotkey,
  onToggleWakeWord,
  onSelectPhrase,
  onInstallKws,
  onCancelKws,
  onUninstallKws,
}: VoiceWakeSectionProps) {
  const [proxyId, setProxyId] = useState<string | null>(defaultProxyId);
  useEffect(() => { setProxyId(defaultProxyId); }, [defaultProxyId]);

  const shortcutLabel = platform === "macos" ? "Option + Space" : "Ctrl + Shift + Space";
  const supported = status?.supported ?? true;
  const isInstalling = status?.state === "installing";
  const isReady = Boolean(status?.state === "ready" && status.installed && status.runtimeInstalled);
  const progress = status?.progress ?? null;
  const sizeMb = status?.sizeMb ?? 31;
  const isBusy = busyKey !== null;

  const knownTotal = Boolean(progress && progress.totalBytes !== null && progress.totalBytes > 0);
  const progressRatio = !progress
    ? 0
    : progress.phase === "verifying" || progress.phase === "extracting" || progress.phase === "ready"
      ? 1
      : knownTotal && progress.totalBytes !== null
        ? Math.max(0.04, Math.min(1, progress.downloadedBytes / progress.totalBytes))
        : 0.25;
  const progressPct = knownTotal && progress && progress.totalBytes !== null
    ? Math.max(0, Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100)))
    : null;
  const progressBytesText = !progress
    ? null
    : knownTotal && progress.totalBytes !== null
      ? `已下载 ${formatBytesMB(progress.downloadedBytes)} / ${formatBytesMB(progress.totalBytes)}（${progressPct}%）`
      : progress.downloadedBytes > 0
        ? `已下载 ${formatBytesMB(progress.downloadedBytes)}`
        : null;

  const badge = !supported
    ? { label: "暂不支持", cls: "tag tag-warn" }
    : isInstalling
      ? { label: "下载中", cls: "tag tag-accent" }
      : status?.state === "failed"
        ? { label: "下载异常", cls: "tag tag-warn" }
        : isReady
          ? { label: "已就绪", cls: "tag tag-ok" }
          : { label: "待下载", cls: "tag" };

  return (
    <div className="voice-asr-section" data-voice-wake-section="true">
      <div className="set-row" data-voice-hotkey-row="true">
        <div>
          <div className="voice-asr-title-row">
            <span className="set-row-name">全局快捷键一键唤麦</span>
            <SettingHelpTip
              label="全局快捷键说明"
              text={`在任意窗口按下 ${shortcutLabel} 即可快速开启或结束连续语音操控（桌面应用生效）。`}
            />
            <span className="tag" data-voice-hotkey-label="true">{shortcutLabel}</span>
          </div>
          <div className="set-row-desc">桌面端全局快速开关连续语音</div>
        </div>
        <button
          type="button"
          id="switch-voice-hotkey"
          className="switch-btn"
          role="switch"
          data-voice-hotkey-switch="true"
          aria-checked={hotkeyEnabled}
          aria-label="全局快捷键一键唤麦"
          disabled={configBusy}
          onClick={() => onToggleHotkey(!hotkeyEnabled)}
        />
      </div>

      <div className="set-row" data-voice-wake-row="true">
        <div>
          <div className="voice-asr-title-row">
            <span className="set-row-name">离线语音唤醒词</span>
            <SettingHelpTip
              label="离线语音唤醒词隐私说明"
              text="默认关闭；仅在你主动下载离线唤醒模型并开启本开关后，才在空闲待命时于本机内存实时监听唤醒词，绝不录音落盘、绝不上传云端，进入通话或关闭开关立即释放麦克风。"
            />
            <span className={badge.cls} data-local-kws-badge="true">{badge.label}</span>
          </div>
          <div className="set-row-desc" data-voice-wake-privacy="true">
            默认关闭 · 纯本机内存待命，不录音不上传
          </div>
        </div>
        <button
          type="button"
          id="switch-voice-wake-enabled"
          className="switch-btn"
          role="switch"
          data-voice-wake-switch="true"
          aria-checked={wakeWordEnabled}
          aria-label="离线语音唤醒词"
          disabled={configBusy || (!wakeWordEnabled && (!voiceEnabled || !isReady))}
          onClick={() => onToggleWakeWord(!wakeWordEnabled)}
        />
      </div>

      {!supported && (
        <div className="notice-box warn" role="status" data-local-kws-unsupported="true">
          当前系统架构暂不支持离线唤醒词引擎，仍可使用全局快捷键或点击麦克风开启通话。
        </div>
      )}

      {status?.state === "failed" && status.error && (
        <div className="notice-box warn" role="alert" data-local-kws-error="true">
          {formatLocalAsrError(status.error)}
        </div>
      )}

      <div className="voice-asr-row" data-local-kws-model="kws-zh-en-3m">
        <div className="voice-asr-info">
          <div className="voice-asr-title-row">
            <span className="voice-asr-model-name">离线唤醒词模型</span>
            <span className="tag">约 {sizeMb} MB</span>
          </div>
          <div className="set-row-desc">本地触发「你好派司 / 嗨派司」</div>
          {isInstalling && progress && (
            <div className="voice-asr-progress" data-local-kws-progress="true">
              <div className="vc-progress-track" aria-hidden="true">
                <div className="vc-progress-fill" style={{ transform: `scaleX(${progressRatio})` }} />
              </div>
              <div className="voice-asr-progress-meta tabular">
                <span>{formatLocalAsrPhaseLabel(progress.phase)}</span>
                {progressBytesText && <span>{progressBytesText}</span>}
              </div>
            </div>
          )}
        </div>

        <div className="voice-asr-actions">
          {proxies.length > 0 && !isReady && (
            <div className="voice-asr-proxy">
              <CustomProxyPicker
                compact
                id="voice-kws-proxy-picker"
                proxies={proxies}
                value={proxyId}
                disabled={isInstalling || isBusy}
                placeholder="下载代理：直连"
                onChange={setProxyId}
              />
            </div>
          )}
          {isInstalling ? (
            <button
              type="button" className="btn btn-sm btn-soft" data-local-kws-cancel="true"
              disabled={isBusy || !onCancelKws} onClick={() => void onCancelKws?.()}
            >取消下载</button>
          ) : isReady ? (
            <button
              type="button" className="btn btn-sm btn-danger-ghost" data-local-kws-uninstall="true"
              disabled={isBusy || !onUninstallKws} onClick={() => void onUninstallKws?.()}
            >卸载</button>
          ) : (
            <button
              type="button" className="btn btn-sm btn-primary" data-local-kws-install="true"
              disabled={!supported || isInstalling || isBusy || !onInstallKws}
              onClick={() => void onInstallKws?.({ proxyId })}
            >下载唤醒模型</button>
          )}
        </div>
      </div>

      <div className="voice-tts-option-row" data-voice-wake-phrases="true">
        <span className="set-row-name">唤醒词短语</span>
        <div className="seg-group" role="group" aria-label="唤醒词短语">
          {WAKE_PHRASES.map(([id, label]) => (
            <button
              key={id} type="button" className="seg-btn" data-voice-wake-phrase={id}
              aria-pressed={wakeWordPhrase === id} disabled={configBusy}
              onClick={() => onSelectPhrase(id)}
            >{label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}

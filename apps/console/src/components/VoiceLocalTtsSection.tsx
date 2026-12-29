import { useEffect, useState } from "react";
import type {
  LocalTtsModelId, LocalTtsSpeakerId, LocalTtsStatusView, ProxyProfile, VoiceTtsMode,
} from "@pios/contracts";
import { formatBytesMB } from "../api/model-presets.ts";
import { KOKORO_ZH_SPEAKERS, LOCAL_TTS_SPEED_OPTIONS } from "../api/voice-tts-presets.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";
import { formatLocalAsrError, formatLocalAsrPhaseLabel } from "./VoiceLocalAsrSection.tsx";

interface LocalTtsModelDisplay {
  readonly id: LocalTtsModelId;
  readonly name: string;
  readonly description: string;
  readonly sizeMb: number;
}

const DEFAULT_LOCAL_TTS_CATALOG: readonly LocalTtsModelDisplay[] = [
  { id: "melo-zh-en", name: "MeloTTS 中英", description: "极速推荐 · 离线中英自然合成", sizeMb: 159 },
  { id: "kokoro-zh-v1_1", name: "Kokoro v1.1 多音色", description: "多款男女中文精品音色", sizeMb: 140 },
];

export interface VoiceLocalTtsSectionProps {
  readonly ttsMode: VoiceTtsMode;
  readonly selectedModel: LocalTtsModelId;
  readonly selectedSpeaker: LocalTtsSpeakerId;
  readonly speed: number;
  readonly status: LocalTtsStatusView | null;
  readonly busyKey: string | null;
  readonly configBusy: boolean;
  readonly defaultProxyId: string | null;
  readonly proxies: readonly ProxyProfile[];
  readonly onInstall?: ((
    model: LocalTtsModelId,
    opts?: { readonly proxyId?: string | null; readonly autoEnable?: boolean },
  ) => Promise<unknown>) | undefined;
  readonly onCancel?: (() => Promise<unknown>) | undefined;
  readonly onUninstall?: ((model?: LocalTtsModelId) => Promise<unknown>) | undefined;
  readonly onSelectModel?: ((model: LocalTtsModelId) => Promise<unknown>) | undefined;
  readonly onSelectSpeaker?: ((speaker: LocalTtsSpeakerId) => void) | undefined;
  readonly onSelectSpeed?: ((speed: number) => void) | undefined;
}

export function VoiceLocalTtsSection({
  ttsMode,
  selectedModel,
  selectedSpeaker,
  speed,
  status,
  busyKey,
  configBusy,
  defaultProxyId,
  proxies,
  onInstall,
  onCancel,
  onUninstall,
  onSelectModel,
  onSelectSpeaker,
  onSelectSpeed,
}: VoiceLocalTtsSectionProps) {
  const [proxyId, setProxyId] = useState<string | null>(defaultProxyId);
  useEffect(() => { setProxyId(defaultProxyId); }, [defaultProxyId]);

  const supported = status?.supported ?? true;
  const runtimeInstalled = status?.runtimeInstalled ?? false;
  const isInstalling = status?.state === "installing";
  const installingModel = status?.installingModel ?? null;
  const progress = status?.progress ?? null;
  const isBusy = busyKey !== null;

  const modelRows = DEFAULT_LOCAL_TTS_CATALOG.map(spec => {
    const live = status?.models.find(m => m.id === spec.id);
    return {
      ...spec,
      sizeMb: live?.sizeMb ?? spec.sizeMb,
      installed: Boolean(live?.installed),
    };
  });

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

  const summaryBadge = !supported
    ? { label: "暂不支持", cls: "tag tag-warn" }
    : isInstalling
      ? { label: "下载中", cls: "tag tag-accent" }
      : status?.state === "failed"
        ? { label: "下载异常", cls: "tag tag-warn" }
        : status?.state === "ready"
          ? { label: "已就绪", cls: "tag tag-ok" }
          : { label: "待下载", cls: "tag" };

  return (
    <div className="voice-asr-section" data-voice-local-tts="true" data-local-tts-state={status?.state ?? "not_installed"}>
      <div className="voice-asr-head">
        <div className="voice-asr-title-row">
          <span className="set-row-name">本地离线神经语音模型</span>
          <SettingHelpTip
            label="本地神经语音隐私说明"
            text="模型从官方发布页下载并核验完整校验值，合成全程在本机离线运行，朗读内容不上传第三方。"
          />
          <span className={summaryBadge.cls} data-local-tts-badge="true">{summaryBadge.label}</span>
        </div>
        {proxies.length > 0 && (
          <div className="voice-asr-proxy">
            <CustomProxyPicker
              compact
              id="voice-tts-proxy-picker"
              proxies={proxies}
              value={proxyId}
              disabled={isInstalling || isBusy}
              placeholder="下载代理：直连"
              onChange={setProxyId}
            />
          </div>
        )}
      </div>

      {!supported && (
        <div className="notice-box warn" role="status" data-local-tts-unsupported="true">
          当前系统架构暂不支持内置本地神经语音合成，可改用系统语音或云端接口。
        </div>
      )}

      {status?.state === "failed" && status.error && (
        <div className="notice-box warn" role="alert" data-local-tts-error="true">
          {formatLocalAsrError(status.error)}
        </div>
      )}

      {status?.error === "cancelled" && !isInstalling && (
        <div className="notice-box" role="status" data-local-tts-cancelled="true">
          上次下载已取消，需要时可随时重新下载。
        </div>
      )}

      <div className="voice-asr-list">
        {modelRows.map(m => {
          const isModelInstalling = isInstalling && installingModel === m.id;
          const isModelReady = runtimeInstalled && m.installed;
          const isActive = ttsMode === "local_onnx" && selectedModel === m.id && isModelReady;
          const rowBadge = isModelInstalling
            ? { label: "下载中", cls: "tag tag-accent" }
            : isActive
              ? { label: "使用中", cls: "tag tag-ok" }
              : isModelReady
                ? { label: "已安装", cls: "tag" }
                : { label: "未安装", cls: "tag" };

          return (
            <div key={m.id} className="voice-asr-row" data-local-tts-model={m.id}>
              <div className="voice-asr-info">
                <div className="voice-asr-title-row">
                  <span className="voice-asr-model-name">{m.name}</span>
                  <span className={rowBadge.cls} data-local-tts-model-badge={m.id}>{rowBadge.label}</span>
                </div>
                <div className="set-row-desc">
                  约 {m.sizeMb} MB · {m.description}
                </div>
                {isModelInstalling && progress && (
                  <div className="voice-asr-progress" data-local-tts-progress="true">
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
                {isModelInstalling ? (
                  <button
                    type="button" className="btn btn-sm btn-soft" data-local-tts-cancel="true"
                    disabled={isBusy || !onCancel} onClick={() => void onCancel?.()}
                  >取消下载</button>
                ) : isModelReady ? (
                  <>
                    {!isActive && (
                      <button
                        type="button" className="btn btn-sm btn-soft" data-local-tts-select={m.id}
                        disabled={isInstalling || isBusy || !onSelectModel} onClick={() => void onSelectModel?.(m.id)}
                      >设为当前</button>
                    )}
                    <button
                      type="button" className="btn btn-sm btn-danger-ghost" data-local-tts-uninstall={m.id}
                      disabled={isInstalling || isBusy || !onUninstall} onClick={() => void onUninstall?.(m.id)}
                    >卸载</button>
                  </>
                ) : (
                  <button
                    type="button" className="btn btn-sm btn-primary" data-local-tts-install={m.id}
                    disabled={!supported || isInstalling || isBusy || !onInstall}
                    onClick={() => void onInstall?.(m.id, { proxyId, autoEnable: true })}
                  >下载并启用</button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {selectedModel === "kokoro-zh-v1_1" && (
        <div className="voice-tts-option-row" data-local-tts-speakers="true">
          <span className="set-row-name">Kokoro 中文音色</span>
          <div className="seg-group" role="group" aria-label="Kokoro 中文音色" style={{ flexWrap: "wrap" }}>
            {KOKORO_ZH_SPEAKERS.map(sp => (
              <button
                key={sp.id} type="button" className="seg-btn" data-local-tts-speaker={sp.id}
                aria-pressed={selectedSpeaker === sp.id} disabled={configBusy || !onSelectSpeaker}
                onClick={() => onSelectSpeaker?.(sp.id)}
              >{sp.label}</button>
            ))}
          </div>
        </div>
      )}

      <div className="voice-tts-option-row" data-local-tts-speeds="true">
        <span className="set-row-name">离线朗读语速</span>
        <div className="seg-group" role="group" aria-label="离线朗读语速">
          {LOCAL_TTS_SPEED_OPTIONS.map(rate => (
            <button
              key={rate} type="button" className="seg-btn" data-local-tts-speed={String(rate)}
              aria-pressed={Math.abs(speed - rate) < 0.01} disabled={configBusy || !onSelectSpeed}
              onClick={() => onSelectSpeed?.(rate)}
            >{rate.toFixed(rate === 1 ? 1 : 2).replace(/\.00$/, ".0")}x</button>
          ))}
        </div>
      </div>
    </div>
  );
}

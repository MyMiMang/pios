import { useEffect, useState } from "react";
import type {
  ErrorCode, InstallProgress, LocalAsrModelId, LocalAsrStatusView, ProxyProfile, VoiceSttMode,
} from "@pios/contracts";
import { formatBytesMB } from "../api/model-presets.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

interface LocalAsrModelDisplay {
  readonly id: LocalAsrModelId;
  readonly name: string;
  readonly description: string;
  readonly sizeMb: number;
}

const DEFAULT_LOCAL_ASR_CATALOG: readonly LocalAsrModelDisplay[] = [
  { id: "sensevoice-small", name: "SenseVoice Small", description: "中英粤多语 · 快准 · 推荐", sizeMb: 158 },
  { id: "paraformer-zh", name: "Paraformer 中文高精度", description: "专注中文普通话与专有名词", sizeMb: 218 },
];

export function formatLocalAsrPhaseLabel(phase: InstallProgress["phase"]): string {
  switch (phase) {
    case "downloading": return "正在下载…";
    case "verifying": return "正在校验指纹…";
    case "extracting": return "正在解压…";
    case "ready": return "校验完成";
    case "error": return "下载未完成";
  }
}

export function formatLocalAsrError(code: ErrorCode | null | undefined): string {
  switch (code) {
    case "proxy_unavailable":
      return "所选固定代理暂时连不上，请检查代理服务或改选「不设代理」后重试。";
    case "transport_failed":
    case "request_timeout":
      return "连接官方发布页失败或超时，请检查网络或选择固定代理后重试。";
    case "integrity_mismatch":
    case "integrity_error":
    case "unsafe_archive":
      return "安装包校验未通过，为保障安全已自动清理临时文件，请重新下载。";
    case "unsupported_platform":
      return "当前系统架构暂不支持内置本地高精度离线识别，可改用其他可用识别方式或自定义接口。";
    case "denied":
      return "没有写入本地模型目录的权限，请检查系统权限设置后重试。";
    case "busy":
      return "语音引擎当前正在处理中，请稍后再试。";
    case "cancelled":
      return "已取消下载。";
    default:
      return "本地离线语音模型下载未完成，请稍后重试或检查网络代理。";
  }
}

export interface VoiceLocalAsrSectionProps {
  readonly sttMode: VoiceSttMode;
  readonly selectedModel: LocalAsrModelId;
  readonly status: LocalAsrStatusView | null;
  readonly busyKey: string | null;
  readonly defaultProxyId: string | null;
  readonly proxies: readonly ProxyProfile[];
  readonly onInstall?: ((
    model: LocalAsrModelId,
    opts?: { readonly proxyId?: string | null; readonly autoEnable?: boolean },
  ) => Promise<unknown>) | undefined;
  readonly onCancel?: (() => Promise<unknown>) | undefined;
  readonly onUninstall?: ((model?: LocalAsrModelId) => Promise<unknown>) | undefined;
  readonly onSelectModel?: ((model: LocalAsrModelId) => Promise<unknown>) | undefined;
}

export function VoiceLocalAsrSection({
  sttMode,
  selectedModel,
  status,
  busyKey,
  defaultProxyId,
  proxies,
  onInstall,
  onCancel,
  onUninstall,
  onSelectModel,
}: VoiceLocalAsrSectionProps) {
  const [proxyId, setProxyId] = useState<string | null>(defaultProxyId);
  useEffect(() => { setProxyId(defaultProxyId); }, [defaultProxyId]);

  const supported = status?.supported ?? true;
  const runtimeInstalled = status?.runtimeInstalled ?? false;
  const isInstalling = status?.state === "installing";
  const installingModel = status?.installingModel ?? null;
  const progress = status?.progress ?? null;
  const isBusy = busyKey !== null;

  const modelRows = DEFAULT_LOCAL_ASR_CATALOG.map(spec => {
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
    <div className="voice-asr-section" data-voice-local-asr="true" data-local-asr-state={status?.state ?? "not_installed"}>
      <div className="voice-asr-head">
        <div className="voice-asr-title-row">
          <span className="set-row-name">本地高精度离线模型</span>
          <SettingHelpTip
            label="本地高精度离线模型隐私说明"
            text="模型从官方发布页下载并核验完整校验值，识别全程在本机离线运行，录音绝不上传云端。"
          />
          <span className={summaryBadge.cls} data-local-asr-badge="true">{summaryBadge.label}</span>
        </div>
        {proxies.length > 0 && (
          <div className="voice-asr-proxy">
            <CustomProxyPicker
              compact
              id="voice-asr-proxy-picker"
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
        <div className="notice-box warn" role="status" data-local-asr-unsupported="true">
          {formatLocalAsrError("unsupported_platform")}
        </div>
      )}

      {status?.state === "failed" && status.error && (
        <div className="notice-box warn" role="alert" data-local-asr-error="true">
          {formatLocalAsrError(status.error)}
        </div>
      )}

      {status?.error === "cancelled" && !isInstalling && (
        <div className="notice-box" role="status" data-local-asr-cancelled="true">
          上次下载已取消，需要时可随时重新下载。
        </div>
      )}

      <div className="voice-asr-list">
        {modelRows.map(m => {
          const isModelInstalling = isInstalling && installingModel === m.id;
          const isModelReady = runtimeInstalled && m.installed;
          const isActive = sttMode === "local_onnx" && selectedModel === m.id && isModelReady;
          const rowBadge = isModelInstalling
            ? { label: "下载中", cls: "tag tag-accent" }
            : isActive
              ? { label: "使用中", cls: "tag tag-ok" }
              : isModelReady
                ? { label: "已安装", cls: "tag" }
                : { label: "未安装", cls: "tag" };

          return (
            <div key={m.id} className="voice-asr-row" data-local-asr-model={m.id}>
              <div className="voice-asr-info">
                <div className="voice-asr-title-row">
                  <span className="voice-asr-model-name">{m.name}</span>
                  <span className={rowBadge.cls} data-local-asr-model-badge={m.id}>{rowBadge.label}</span>
                </div>
                <div className="set-row-desc">
                  约 {m.sizeMb} MB · {m.description}
                </div>
                {isModelInstalling && progress && (
                  <div className="voice-asr-progress" data-local-asr-progress="true">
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
                    type="button"
                    className="btn btn-sm btn-soft"
                    data-local-asr-cancel="true"
                    disabled={isBusy || !onCancel}
                    onClick={() => void onCancel?.()}
                  >
                    取消下载
                  </button>
                ) : isModelReady ? (
                  <>
                    {!isActive && (
                      <button
                        type="button"
                        className="btn btn-sm btn-soft"
                        data-local-asr-select={m.id}
                        disabled={isInstalling || isBusy || !onSelectModel}
                        onClick={() => void onSelectModel?.(m.id)}
                      >
                        设为当前
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-ghost"
                      data-local-asr-uninstall={m.id}
                      disabled={isInstalling || isBusy || !onUninstall}
                      onClick={() => void onUninstall?.(m.id)}
                    >
                      卸载
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-local-asr-install={m.id}
                    disabled={!supported || isInstalling || isBusy || !onInstall}
                    onClick={() => void onInstall?.(m.id, { proxyId, autoEnable: true })}
                  >
                    下载并启用
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

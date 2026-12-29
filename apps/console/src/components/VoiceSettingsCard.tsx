import { useContext, useEffect, useState } from "react";
import type {
  ChatRoutesView, LocalAsrModelId, ModelPick, ModelRef, ProxyProfile, VoiceLocalLocale, VoiceModeSend,
  VoiceSttMode, VoiceTtsMode,
} from "@pios/contracts";
import { channelName } from "../api/catalog.ts";
import { detectConsolePlatform, type ConsolePlatform } from "../api/platform.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { useVoiceModePrefs } from "../state/voice-mode-prefs.ts";
import { ChannelDirectory } from "./ChannelDirectory.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { VoiceLocalAsrSection } from "./VoiceLocalAsrSection.tsx";

interface VoiceSettingsCardProps {
  readonly phase3: Phase3Actions;
  readonly proxies: readonly ProxyProfile[];
  readonly chatRoutes?: ChatRoutesView | null | undefined;
  readonly allowedModels?: readonly ModelRef[] | undefined;
  readonly frontModel?: ModelRef | null | undefined;
  readonly onOpenModelRoutes?: (() => void) | undefined;
  readonly platform?: ConsolePlatform | undefined;
}

const PREVIEW_TEXT = "你好，我是派司，语音朗读已经准备好了。";

export function VoiceSettingsCard({
  phase3,
  proxies,
  chatRoutes = null,
  onOpenModelRoutes,
  platform,
}: VoiceSettingsCardProps) {
  const resolvedPlatform = platform ?? detectConsolePlatform();
  const isWindows = resolvedPlatform === "windows";
  const systemTtsMode: VoiceTtsMode = isWindows ? "win_sapi" : "macos_say";
  const systemTtsLabel = isWindows ? "Windows 系统语音" : "macOS 系统语音";
  const directory = useContext(ChannelDirectory);
  const { voiceConfig, refreshVoiceConfig } = phase3;
  const refreshLocalAsrStatus = phase3.refreshLocalAsrStatus;
  const [voiceModePrefs, updateVoiceModePrefs] = useVoiceModePrefs();
  const [ttsVoice, setTtsVoice] = useState(() => voiceConfig?.ttsVoice ?? (isWindows ? "Huihui" : "Ting-Ting"));
  const [localLocale, setLocalLocale] = useState<VoiceLocalLocale>(() =>
    voiceConfig?.localLocale === "en-US" ? "en-US" : "zh-CN",
  );
  const [endpoint, setEndpoint] = useState(() => voiceConfig?.endpoint ?? "https://api.openai.com/v1");
  const [ttsModel, setTtsModel] = useState(() => voiceConfig?.ttsModel ?? "tts-1");
  const [sttModel, setSttModel] = useState(() => voiceConfig?.sttModel ?? "whisper-1");
  const [proxyId, setProxyId] = useState<string | null>(() => voiceConfig?.proxyId ?? null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [formErr, setFormErr] = useState<string | null>(null);

  useEffect(() => {
    void refreshVoiceConfig();
    if (typeof refreshLocalAsrStatus === "function") void refreshLocalAsrStatus();
  }, [refreshVoiceConfig, refreshLocalAsrStatus]);

  useEffect(() => {
    if (!voiceConfig) return;
    setTtsVoice(voiceConfig.ttsVoice);
    setLocalLocale(voiceConfig.localLocale === "en-US" ? "en-US" : "zh-CN");
    setEndpoint(voiceConfig.endpoint);
    setTtsModel(voiceConfig.ttsModel);
    setSttModel(voiceConfig.sttModel);
    setProxyId(voiceConfig.proxyId);
  }, [voiceConfig]);

  const busy = phase3.voiceBusyKey !== null;
  const isPreviewSpeaking = phase3.speakingId === "settings-preview";
  const enabled = voiceConfig?.enabled === true;
  const ttsMode: VoiceTtsMode = voiceConfig?.ttsMode ?? systemTtsMode;
  const sttMode: VoiceSttMode = voiceConfig?.sttMode ?? "off";
  const localAsrStatus = phase3.localAsrStatus ?? voiceConfig?.localAsrStatus ?? null;
  const selectedAsrModel: LocalAsrModelId = voiceConfig?.localAsrModel ?? localAsrStatus?.activeModel ?? "sensevoice-small";
  const hasInstalledAsrModel = Boolean(localAsrStatus?.runtimeInstalled && localAsrStatus.models.some(m => m.installed));
  const showLocalAsrSection = sttMode === "local_onnx" || hasInstalledAsrModel || localAsrStatus?.state === "installing";
  const canPreview = isPreviewSpeaking || (enabled && ttsMode !== "off" && !busy);
  const controlStatus = voiceConfig?.controlModelStatus ?? null;
  const effectiveFast: ModelPick | null = controlStatus?.effectiveFast
    ?? chatRoutes?.effective.voiceFast
    ?? chatRoutes?.voiceFast
    ?? (controlStatus?.effective ? { ...controlStatus.effective, thinking: null, fast: false } : null);
  const effectiveSlow: ModelPick | null = controlStatus?.effectiveSlow
    ?? chatRoutes?.effective.voiceSlow
    ?? chatRoutes?.voiceSlow
    ?? effectiveFast;
  const routeAssigned = Boolean(chatRoutes?.voiceFast || chatRoutes?.voiceSlow);
  const sourceKind = controlStatus?.source
    ?? (routeAssigned ? "chat_routes" : effectiveFast ? "auto" : "auto");
  const sourceMeta = sourceKind === "chat_routes" || routeAssigned
    ? { label: "已指定", cls: "tag tag-accent" }
    : sourceKind === "override"
      ? { label: "兼容旧配置", cls: "tag" }
      : sourceKind === "front"
        ? { label: "跟随前台", cls: "tag" }
        : { label: "自动择优", cls: "tag tag-ok" };
  const formatRef = (ref: ModelRef) => `${channelName(directory, ref.provider)} · ${ref.model}`;
  const sameFastSlow = Boolean(
    effectiveFast && effectiveSlow
    && effectiveFast.provider === effectiveSlow.provider
    && effectiveFast.model === effectiveSlow.model,
  );
  const modelSummaryText = effectiveFast
    ? (sameFastSlow || !effectiveSlow
      ? `快/慢共用：${formatRef(effectiveFast)}（单视觉兼任）`
      : `快模型：${formatRef(effectiveFast)} ｜ 慢模型：${formatRef(effectiveSlow)}`)
    : "暂未选定可用的看图模型，请前往「模型与连接」启用或指定支持看图的模型。";

  const handleToggleEnabled = () => {
    if (!voiceConfig || busy) return;
    const next = !voiceConfig.enabled;
    void phase3.saveVoiceConfig(
      { enabled: next },
      next ? "已开启语音功能，可直接点聊天框「语音操控」说话" : "已关闭语音功能，点击聊天框「语音操控」会引导重新开启",
    );
  };

  const handleSetTtsMode = (nextMode: VoiceTtsMode) => {
    if (!voiceConfig || busy || voiceConfig.ttsMode === nextMode) return;
    const label = nextMode === "win_sapi"
      ? "Windows 系统语音"
      : nextMode === "macos_say"
        ? "macOS 系统语音"
        : nextMode === "openai_compat"
          ? "自定义语音接口"
          : "关闭朗读";
    void phase3.saveVoiceConfig({ ttsMode: nextMode }, `朗读方式已切换为「${label}」`);
  };

  const handleSetSttMode = (nextMode: VoiceSttMode) => {
    if (!voiceConfig || busy || voiceConfig.sttMode === nextMode) return;
    const toastText = nextMode === "local_onnx"
      ? (hasInstalledAsrModel ? "语音识别已切换为「本地高精度」" : "已切到本地高精度，请在下方一键下载离线模型")
      : nextMode === "local_streaming"
        ? "语音识别已切换为「系统离线」"
        : nextMode === "openai_compat"
          ? "语音识别已切换为「自定义接口」"
          : "已关闭语音识别";
    void phase3.saveVoiceConfig({ sttMode: nextMode }, toastText);
  };

  const sttModeDesc = sttMode === "local_onnx"
    ? "内置高精度离线语音识别，全程本机运行、录音不上传云端；中英混合与中文口令更准确。"
    : sttMode === "local_streaming"
      ? (isWindows
        ? "当前配置为仅支持 macOS 的系统离线识别，Windows 请改用「本地高精度（推荐）」离线模型或自定义接口。"
        : "系统离线（本地流式）仅使用 macOS 本机离线识别，音频不上传云端；单句发送与连续操控均支持，不可用时不会自动回退上传。")
      : sttMode === "openai_compat"
        ? "使用下方高级配置里的 OpenAI 兼容语音转写接口，音频仅在内存转写不落盘。"
        : (isWindows
          ? "关闭语音输入识别；开启本地高精度或自定义接口即可直接语音通话。"
          : "关闭语音输入识别；开启本地高精度或系统离线即可直接语音通话。");
  const sttOptions: readonly (readonly [VoiceSttMode, string])[] = isWindows
    ? [
        ["local_onnx", "本地高精度（推荐）"],
        ["openai_compat", "自定义接口"],
        ["off", "关闭"],
      ]
    : [
        ["local_onnx", "本地高精度（推荐）"],
        ["local_streaming", "系统离线"],
        ["openai_compat", "自定义接口"],
        ["off", "关闭"],
      ];

  const handleSaveAdvanced = async () => {
    setFormErr(null);
    const cleanVoice = ttsVoice.trim();
    const cleanEndpoint = endpoint.trim();
    if (!cleanVoice || !/^[A-Za-z0-9 _()-]{1,48}$/.test(cleanVoice)) {
      setFormErr(
        isWindows
          ? "音色名仅支持英文字母、数字、空格或短横线（如 Huihui、alloy）。"
          : "音色名仅支持英文字母、数字、空格或短横线（如 Ting-Ting、alloy）。",
      );
      return;
    }
    if ((ttsMode === "openai_compat" || sttMode === "openai_compat") && !/^https?:\/\//i.test(cleanEndpoint)) {
      setFormErr("自定义语音接口地址须以 https:// 或 http:// 开头。");
      return;
    }
    const res = await phase3.saveVoiceConfig(
      {
        ttsVoice: cleanVoice,
        sttMode,
        localLocale,
        endpoint: cleanEndpoint,
        ttsModel: ttsModel.trim() || "tts-1",
        sttModel: sttModel.trim() || "whisper-1",
        proxyId,
        ...(apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {}),
      },
      "语音接口高级配置已保存",
    );
    if (res.ok) {
      setApiKeyDraft("");
    } else {
      setFormErr(res.message);
    }
  };

  const handleClearKey = async () => {
    setFormErr(null);
    const res = await phase3.saveVoiceConfig({ clearApiKey: true }, "已清除已保存的语音接口密钥");
    if (!res.ok) setFormErr(res.message);
  };

  return (
    <section className="set-card" id="settings-voice-card" data-settings-voice="true">
      <div className="set-card-title">
        <span>语音</span>
        <span className={`tag ${enabled ? "tag-ok" : ""}`}>{enabled ? "已开启" : "未开启"}</span>
      </div>

      <div className="set-row">
        <div>
          <div className="set-row-name">启用语音朗读与识别</div>
          <div className="set-row-desc">聊天框始终保留「语音操控」入口；关闭后点击会引导回到这里开启，开启后按需提供朗读与语音识别。</div>
        </div>
        <button
          type="button"
          id="switch-voice-enabled"
          className="switch-btn"
          role="switch"
          aria-checked={enabled}
          aria-label="启用语音朗读与识别"
          disabled={!voiceConfig || busy}
          onClick={handleToggleEnabled}
        />
      </div>

      <div className="set-row">
        <div>
          <div className="set-row-name">朗读方式</div>
          <div className="set-row-desc">
            {isWindows
              ? "默认使用本机 Windows 系统语音，免费无延迟；也可切换到兼容接口。"
              : "默认使用本机 macOS 系统语音，免费无延迟；也可切换到兼容接口。"}
          </div>
        </div>
        <div className="p3-voice-controls">
          <div className="seg-group" role="group" aria-label="朗读方式">
            <button
              type="button"
              className="seg-btn"
              data-voice-tts-mode={systemTtsMode}
              aria-pressed={ttsMode === systemTtsMode}
              disabled={!voiceConfig || busy}
              onClick={() => handleSetTtsMode(systemTtsMode)}
            >
              {systemTtsLabel}
            </button>
            <button
              type="button"
              className="seg-btn"
              data-voice-tts-mode="openai_compat"
              aria-pressed={ttsMode === "openai_compat"}
              disabled={!voiceConfig || busy}
              onClick={() => handleSetTtsMode("openai_compat")}
            >
              自定义语音接口
            </button>
            <button
              type="button"
              className="seg-btn"
              data-voice-tts-mode="off"
              aria-pressed={ttsMode === "off"}
              disabled={!voiceConfig || busy}
              onClick={() => handleSetTtsMode("off")}
            >
              关闭
            </button>
          </div>
          <button
            type="button"
            id="btn-voice-preview"
            className="btn btn-sm btn-soft"
            disabled={!canPreview}
            onClick={() => void phase3.speakText(PREVIEW_TEXT, "settings-preview")}
          >
            {phase3.speakingId === "settings-preview" ? "停止试听" : "试听一句"}
          </button>
        </div>
      </div>

      <div className="set-row" data-voice-stt-row="true">
        <div>
          <div className="set-row-name">语音识别方式（STT）</div>
          <div className="set-row-desc">{sttModeDesc}</div>
        </div>
        <div className="seg-group" role="group" aria-label="语音识别方式" style={{ flexWrap: "wrap" }}>
          {sttOptions.map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className="seg-btn"
              data-voice-stt-mode={mode}
              aria-pressed={sttMode === mode}
              disabled={!voiceConfig || busy}
              onClick={() => handleSetSttMode(mode)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {isWindows && sttMode === "local_streaming" && (
        <div className="notice-box" role="status" data-voice-win-legacy-stt="true">
          当前配置为仅支持 macOS 的系统离线识别，Windows 请切换到「本地高精度（推荐）」离线模型或自定义接口。
        </div>
      )}

      {showLocalAsrSection && (
        <VoiceLocalAsrSection
          sttMode={sttMode}
          selectedModel={selectedAsrModel}
          status={localAsrStatus}
          busyKey={phase3.localAsrBusy ?? null}
          defaultProxyId={voiceConfig?.proxyId ?? null}
          proxies={proxies}
          onInstall={phase3.installLocalAsr}
          onCancel={phase3.cancelLocalAsr}
          onUninstall={phase3.uninstallLocalAsr}
          onSelectModel={phase3.selectLocalAsrModel}
        />
      )}

      <div className="set-row">
        <div>
          <div className="set-row-name">语音操控方式</div>
          <div className="set-row-desc">默认连续语音通话，点一次即可持续对话并自动播报回复，退出即释放麦克风；也可切回单句发送。</div>
        </div>
        <div className="seg-group" role="group" aria-label="语音操控入口模式">
          <button
            type="button"
            className="seg-btn"
            aria-pressed={voiceModePrefs.entryMode === "single"}
            onClick={() => updateVoiceModePrefs({ entryMode: "single" })}
          >
            单句发送
          </button>
          <button
            type="button"
            className="seg-btn"
            aria-pressed={voiceModePrefs.entryMode === "continuous"}
            onClick={() => updateVoiceModePrefs({ entryMode: "continuous" })}
          >
            连续操控
          </button>
        </div>
      </div>

      <div className="set-row">
        <div>
          <div className="set-row-name">连续模式发句策略</div>
          <div className="set-row-desc">
            {voiceModePrefs.sendPolicy === "direct"
              ? "识别后直接发送；支付、发信、删除、终端等高危操作仍需你手动确认。"
              : "只改变识别后发句方式，不影响常规连贯执行与高危操作手动确认的安全边界。"}
          </div>
        </div>
        <div className="seg-group" role="group" aria-label="连续模式发句策略">
          {([
            ["preview_2s", "2 秒可撤回"],
            ["manual", "先确认再发"],
            ["direct", "连续直达"],
          ] as readonly (readonly [VoiceModeSend, string])[]).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="seg-btn"
              aria-pressed={voiceModePrefs.sendPolicy === key}
              onClick={() => updateVoiceModePrefs({ sendPolicy: key })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="set-row" data-voice-control-model-row="true" data-voice-control-model-summary="true">
        <div>
          <div className="vc-summary-title-row">
            <span className="set-row-name">电脑操控模型</span>
            <span className={sourceMeta.cls} data-voice-model-source={sourceKind}>{sourceMeta.label}</span>
            {controlStatus && (
              <span
                className={`tag ${controlStatus.usable ? "tag-ok" : "tag-warn"}`}
                data-voice-model-ready={controlStatus.usable ? "true" : "false"}
              >
                {controlStatus.usable ? "已就绪" : "待配置"}
              </span>
            )}
          </div>
          <div className="set-row-desc" data-voice-model-summary-text="true">
            {modelSummaryText}
          </div>
          {controlStatus?.usable === false && controlStatus.message && (
            <div className="set-row-desc vc-model-summary-hint" role="status" data-voice-model-summary-hint="true">
              {controlStatus.message}
            </div>
          )}
        </div>
        <div className="p3-voice-controls">
          <button
            type="button"
            id="btn-voice-goto-model-routes"
            className="btn btn-sm btn-soft"
            data-voice-goto-model-routes="true"
            disabled={!onOpenModelRoutes}
            onClick={() => onOpenModelRoutes?.()}
          >
            前往模型与连接配置
          </button>
        </div>
      </div>

      <details className="fold-steps" data-voice-advanced="true">
        <summary>语音接口高级配置</summary>
        <div className="p3-fold-form">
          <label className="field-label">
            <span>朗读音色名</span>
            <input
              type="text"
              className="text-input"
              value={ttsVoice}
              placeholder={isWindows ? "例如：Huihui 或 alloy" : "例如：Ting-Ting 或 alloy"}
              onChange={e => setTtsVoice(e.target.value)}
            />
          </label>

          {!isWindows && sttMode === "local_streaming" && (
            <div className="field-label">
              <span>系统离线识别语言</span>
              <div className="seg-group" role="group" aria-label="系统离线识别语言">
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={localLocale === "zh-CN"}
                  onClick={() => setLocalLocale("zh-CN")}
                >
                  中文（zh-CN）
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={localLocale === "en-US"}
                  onClick={() => setLocalLocale("en-US")}
                >
                  English（en-US）
                </button>
              </div>
            </div>
          )}

          <label className="field-label">
            <span>自定义语音接口地址（OpenAI 兼容 `/v1`）</span>
            <input
              type="url"
              className="text-input"
              value={endpoint}
              placeholder="https://api.openai.com/v1"
              onChange={e => setEndpoint(e.target.value)}
            />
            <span className="set-row-desc">
              录音仅在内存转写并发送至上方你开启的接口，PiOS 不落盘留存；该接口服务商的数据保留政策由对应服务方控制。
            </span>
          </label>

          <div className="p3-form-row">
            <label className="field-label" style={{ flex: 1 }}>
              <span>朗读模型</span>
              <input
                type="text"
                className="text-input"
                value={ttsModel}
                placeholder="tts-1"
                onChange={e => setTtsModel(e.target.value)}
              />
            </label>
            <label className="field-label" style={{ flex: 1 }}>
              <span>识别模型</span>
              <input
                type="text"
                className="text-input"
                value={sttModel}
                placeholder="whisper-1"
                onChange={e => setSttModel(e.target.value)}
              />
            </label>
          </div>

          <div className="field-label">
            <div className="p3-key-label-row">
              <span>API 密钥（写入后绝不回显）</span>
              {voiceConfig?.hasApiKey && (
                <div className="p3-key-badge-row">
                  <span className="tag tag-ok">已保存密钥</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger-ghost"
                    disabled={busy}
                    onClick={() => void handleClearKey()}
                  >
                    清除密钥
                  </button>
                </div>
              )}
            </div>
            <input
              type="password"
              className="text-input"
              autoComplete="new-password"
              value={apiKeyDraft}
              placeholder={voiceConfig?.hasApiKey ? "留空保持现有密钥；填写新密钥将替换" : "填写自定义语音接口的 API 密钥"}
              onChange={e => setApiKeyDraft(e.target.value)}
            />
          </div>

          {proxies.length > 0 && (
            <div className="field-label">
              <span>固定代理（可选）</span>
              <CustomProxyPicker
                compact
                id="voice-proxy-picker"
                proxies={proxies}
                value={proxyId}
                disabled={busy}
                placeholder="不设代理（直接连接）"
                onChange={setProxyId}
              />
            </div>
          )}

          {formErr && <div className="release-warn-box" role="alert">{formErr}</div>}

          <div className="skill-form-foot">
            <button
              type="button"
              id="btn-voice-save-adv"
              className="btn btn-sm btn-primary"
              disabled={!voiceConfig || busy}
              onClick={() => void handleSaveAdvanced()}
            >
              {phase3.voiceBusyKey === "save" ? "保存中…" : "保存接口配置"}
            </button>
          </div>
        </div>
      </details>
    </section>
  );
}

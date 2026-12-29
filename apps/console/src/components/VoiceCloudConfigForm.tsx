import type {
  ProxyProfile, VoiceCloudSttProvider, VoiceCloudTtsProvider, VoiceLocalLocale,
  VoiceSttMode, VoiceTtsMode,
} from "@pios/contracts";
import {
  VOICE_CLOUD_TTS_PROVIDERS, VOICE_TTS_PRESETS, type VoiceSttPreset, type VoiceTtsPreset,
} from "../api/voice-tts-presets.ts";
import { CustomProxyPicker } from "./CustomProxyPicker.tsx";
import { SettingHelpTip } from "./SettingHelpTip.tsx";
import { VoiceCloudSttSection } from "./VoiceCloudSttSection.tsx";

export interface VoiceCloudConfigFormProps {
  readonly isWindows: boolean;
  readonly open: boolean;
  readonly onToggleOpen: (open: boolean) => void;
  readonly ttsMode: VoiceTtsMode;
  readonly sttMode: VoiceSttMode;
  readonly ttsProvider: VoiceCloudTtsProvider;
  readonly ttsPresetId: string | null;
  readonly ttsVoice: string;
  readonly ttsAppId: string;
  readonly ttsRegion: string;
  readonly sttProvider: VoiceCloudSttProvider;
  readonly sttPresetId: string | null;
  readonly sttEndpoint: string;
  readonly sttAppId: string;
  readonly sttRegion: string;
  readonly localLocale: VoiceLocalLocale;
  readonly endpoint: string;
  readonly ttsModel: string;
  readonly sttModel: string;
  readonly proxyId: string | null;
  readonly apiKeyDraft: string;
  readonly hasApiKey: boolean;
  readonly sttApiKeyDraft: string;
  readonly hasSttApiKey: boolean;
  readonly formErr: string | null;
  readonly busy: boolean;
  readonly saving: boolean;
  readonly disabled: boolean;
  readonly proxies: readonly ProxyProfile[];
  readonly onApplyPreset: (preset: VoiceTtsPreset) => void;
  readonly onApplySttPreset: (preset: VoiceSttPreset) => void;
  readonly onChangeTtsProvider: (provider: VoiceCloudTtsProvider) => void;
  readonly onChangeTtsVoice: (v: string) => void;
  readonly onChangeTtsAppId: (v: string) => void;
  readonly onChangeTtsRegion: (v: string) => void;
  readonly onChangeSttProvider: (provider: VoiceCloudSttProvider) => void;
  readonly onChangeSttEndpoint: (v: string) => void;
  readonly onChangeSttAppId: (v: string) => void;
  readonly onChangeSttRegion: (v: string) => void;
  readonly onChangeLocalLocale: (v: VoiceLocalLocale) => void;
  readonly onChangeEndpoint: (v: string) => void;
  readonly onChangeTtsModel: (v: string) => void;
  readonly onChangeSttModel: (v: string) => void;
  readonly onChangeProxyId: (v: string | null) => void;
  readonly onChangeApiKeyDraft: (v: string) => void;
  readonly onChangeSttApiKeyDraft: (v: string) => void;
  readonly onClearKey: () => void;
  readonly onClearSttKey: () => void;
  readonly onSave: () => void;
}

export function VoiceCloudPresetStrip({
  activePresetId,
  disabled,
  onApplyPreset,
}: {
  readonly activePresetId: string | null;
  readonly disabled: boolean;
  readonly onApplyPreset: (preset: VoiceTtsPreset) => void;
}) {
  return (
    <div className="voice-preset-strip" data-voice-tts-presets="true">
      <div className="voice-asr-title-row">
        <span className="set-row-name">云端朗读（TTS）一键预设</span>
        <SettingHelpTip
          label="云端朗读预设说明"
          text="点选自动填入协议、官方接口地址、模型与默认音色，仍可自由修改。"
        />
      </div>
      <div className="voice-preset-list" role="group" aria-label="云端语音一键预设">
        {VOICE_TTS_PRESETS.map(preset => (
          <button
            key={preset.id}
            type="button"
            className={`voice-preset-btn${activePresetId === preset.id ? " is-active" : ""}`}
            data-voice-tts-preset={preset.id}
            aria-pressed={activePresetId === preset.id}
            disabled={disabled}
            title={preset.note}
            onClick={() => onApplyPreset(preset)}
          >
            {preset.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function ttsMetaByProvider(provider: VoiceCloudTtsProvider, isWindows: boolean, ttsMode: VoiceTtsMode) {
  if (ttsMode !== "openai_compat") {
    return {
      voiceLabel: "朗读音色名",
      voicePlaceholder: isWindows ? "例如：Huihui 或 alloy" : "例如：Ting-Ting 或 alloy",
      voiceHint: null as string | null,
      modelLabel: "朗读模型",
      modelPlaceholder: "tts-1",
      providerTip: null as string | null,
    };
  }
  switch (provider) {
    case "volcengine":
      return {
        voiceLabel: "火山音色 ID（speaker）",
        voicePlaceholder: "zh_female_vv_uranus_bigtts",
        voiceHint: "火山 2.0 音色 ID（如 zh_female_vv_uranus_bigtts）；1.0 用 _mars_bigtts。",
        modelLabel: "火山 Resource ID（如 seed-tts-2.0 / seed-tts-1.0）",
        modelPlaceholder: "seed-tts-2.0",
        providerTip: null,
      };
    case "minimax":
      return {
        voiceLabel: "MiniMax 音色 ID",
        voicePlaceholder: "male-qn-qingse",
        voiceHint: null,
        modelLabel: "朗读模型（如 speech-2.6-hd）",
        modelPlaceholder: "speech-2.6-hd",
        providerTip: null,
      };
    case "dashscope":
      return {
        voiceLabel: "朗读音色名",
        voicePlaceholder: "Cherry",
        voiceHint: null,
        modelLabel: "朗读模型（如 qwen3-tts-flash）",
        modelPlaceholder: "qwen3-tts-flash",
        providerTip: "使用百炼原生 Qwen3-TTS Flash 接口。",
      };
    case "fish_audio":
      return {
        voiceLabel: "Reference ID（填 default 使用默认音色）",
        voicePlaceholder: "default",
        voiceHint: "填 default 使用默认音色，或填写 Fish Audio 音色 Reference ID。",
        modelLabel: "朗读模型（如 s1）",
        modelPlaceholder: "s1",
        providerTip: null,
      };
    case "elevenlabs":
      return {
        voiceLabel: "Voice ID（如 JBFqnCBsd6RMkjVDRZzb）",
        voicePlaceholder: "JBFqnCBsd6RMkjVDRZzb",
        voiceHint: "填写 ElevenLabs Voice ID。",
        modelLabel: "朗读模型（如 eleven_multilingual_v2）",
        modelPlaceholder: "eleven_multilingual_v2",
        providerTip: null,
      };
    case "azure":
      return {
        voiceLabel: "Azure 神经语音名（如 zh-CN-XiaoxiaoNeural）",
        voicePlaceholder: "zh-CN-XiaoxiaoNeural",
        voiceHint: null,
        modelLabel: "朗读模式",
        modelPlaceholder: "azure-neural",
        providerTip: null,
      };
    default:
      return {
        voiceLabel: "朗读音色名",
        voicePlaceholder: "例如：alloy 或 FunAudioLLM/CosyVoice2-0.5B:alex",
        voiceHint: null,
        modelLabel: "朗读模型",
        modelPlaceholder: "gpt-4o-mini-tts",
        providerTip: null,
      };
  }
}

export function VoiceCloudConfigForm({
  isWindows, open, onToggleOpen, ttsMode, sttMode, ttsProvider, ttsPresetId, ttsVoice, ttsAppId, ttsRegion,
  sttProvider, sttPresetId, sttEndpoint, sttAppId, sttRegion, localLocale, endpoint, ttsModel, sttModel,
  proxyId, apiKeyDraft, hasApiKey, sttApiKeyDraft, hasSttApiKey, formErr, busy, saving, disabled, proxies,
  onApplyPreset, onApplySttPreset, onChangeTtsProvider, onChangeTtsVoice, onChangeTtsAppId, onChangeTtsRegion,
  onChangeSttProvider, onChangeSttEndpoint, onChangeSttAppId, onChangeSttRegion, onChangeLocalLocale,
  onChangeEndpoint, onChangeTtsModel, onChangeSttModel, onChangeProxyId, onChangeApiKeyDraft,
  onChangeSttApiKeyDraft, onClearKey, onClearSttKey, onSave,
}: VoiceCloudConfigFormProps) {
  const meta = ttsMetaByProvider(ttsProvider, isWindows, ttsMode);
  const showCloudTts = ttsMode === "openai_compat";
  const showSystemVoiceInput = ttsMode === "macos_say" || ttsMode === "win_sapi"
    || (ttsMode === "off" && sttMode !== "openai_compat");

  return (
    <details
      className="fold-steps"
      data-voice-advanced="true"
      open={open}
      onToggle={e => onToggleOpen(e.currentTarget.open)}
    >
      <summary>语音接口高级配置</summary>
      <div className="p3-fold-form">
        {(showCloudTts || showSystemVoiceInput) && (
          <div className="voice-cloud-section" data-voice-tts-cloud-section="true">
            {showCloudTts && (
              <>
                <VoiceCloudPresetStrip
                  activePresetId={ttsPresetId}
                  disabled={disabled || busy}
                  onApplyPreset={onApplyPreset}
                />
                <div className="field-label">
                  <span>朗读服务协议</span>
                  <div className="seg-group" role="group" aria-label="云端朗读协议" style={{ flexWrap: "wrap" }}>
                    {VOICE_CLOUD_TTS_PROVIDERS.map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className="seg-btn"
                        data-voice-tts-provider={id}
                        aria-pressed={ttsProvider === id}
                        disabled={disabled || busy}
                        onClick={() => onChangeTtsProvider(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {meta.providerTip && <span className="set-row-desc">{meta.providerTip}</span>}
                </div>
              </>
            )}

            <label className="field-label">
              <span>{meta.voiceLabel}</span>
              <input
                type="text"
                className="text-input"
                data-voice-tts-voice="true"
                value={ttsVoice}
                placeholder={meta.voicePlaceholder}
                onChange={e => onChangeTtsVoice(e.target.value)}
              />
              {meta.voiceHint && <span className="set-row-desc">{meta.voiceHint}</span>}
            </label>

            {showCloudTts && (ttsProvider === "volcengine" || ttsProvider === "minimax") && (
              <label className="field-label">
                <span className="set-title-inline">
                  <span>{ttsProvider === "volcengine" ? "旧版 APP ID（仅旧版填写，新版单密钥请留空）" : "GroupId（可选）"}</span>
                  {ttsProvider === "volcengine" && (
                    <SettingHelpTip
                      label="火山 App ID 说明"
                      text="请使用「豆包语音控制台」密钥（非火山方舟大模型 Key），且与已开通服务在同一项目下；新版单密钥此框必须留空，填写后将走旧版 APP ID + Access Token 鉴权。"
                    />
                  )}
                </span>
                <input
                  type="text"
                  className="text-input"
                  data-voice-tts-appid="true"
                  value={ttsAppId}
                  placeholder={ttsProvider === "volcengine"
                    ? "新版单密钥请留空；仅旧版纯数字 APP ID 填写"
                    : "可选 MiniMax GroupId"}
                  onChange={e => onChangeTtsAppId(e.target.value)}
                />
              </label>
            )}

            {showCloudTts && ttsProvider === "azure" && (
              <label className="field-label">
                <span className="set-title-inline">
                  <span>区域 Region（如 eastasia）</span>
                  <SettingHelpTip
                    label="Azure 区域说明"
                    text="填写有效区域后将自动同步为 https://区域.tts.speech.microsoft.com。"
                  />
                </span>
                <input
                  type="text"
                  className="text-input"
                  data-voice-tts-region="true"
                  value={ttsRegion}
                  placeholder="例如：eastasia"
                  onChange={e => onChangeTtsRegion(e.target.value)}
                />
              </label>
            )}

            {showCloudTts && (
              <>
                <label className="field-label">
                  <span className="set-title-inline">
                    <span>自定义语音接口地址</span>
                    <SettingHelpTip
                      label="语音接口地址与隐私说明"
                      text="填写 OpenAI 兼容或所选服务商官方地址。音频仅在内存转写/合成并发送至你开启的服务接口，PiOS 不落盘留存；该服务商的数据保留政策由对应服务方控制。"
                    />
                  </span>
                  <input
                    type="url"
                    className="text-input"
                    data-voice-tts-endpoint="true"
                    value={endpoint}
                    placeholder="https://api.openai.com/v1"
                    onChange={e => onChangeEndpoint(e.target.value)}
                  />
                </label>

                <label className="field-label">
                  <span>{meta.modelLabel}</span>
                  <input
                    type="text"
                    className="text-input"
                    data-voice-tts-model="true"
                    value={ttsModel}
                    placeholder={meta.modelPlaceholder}
                    onChange={e => onChangeTtsModel(e.target.value)}
                  />
                </label>

                <div className="field-label">
                  <div className="p3-key-label-row">
                    <span>API 密钥（写入后绝不回显）</span>
                    {hasApiKey && (
                      <div className="p3-key-badge-row">
                        <span className="tag tag-ok">已保存密钥</span>
                        <button
                          type="button" className="btn btn-sm btn-danger-ghost" disabled={busy}
                          onClick={onClearKey}
                        >清除密钥</button>
                      </div>
                    )}
                  </div>
                  <input
                    type="password"
                    className="text-input"
                    data-voice-tts-apikey="true"
                    autoComplete="new-password"
                    value={apiKeyDraft}
                    placeholder={hasApiKey ? "留空保持现有密钥；填写新密钥将替换" : "填写自定义语音接口的 API 密钥"}
                    onChange={e => onChangeApiKeyDraft(e.target.value)}
                  />
                </div>
              </>
            )}
          </div>
        )}

        {!isWindows && sttMode === "local_streaming" && (
          <div className="field-label">
            <span>系统离线识别语言</span>
            <div className="seg-group" role="group" aria-label="系统离线识别语言">
              <button
                type="button" className="seg-btn" aria-pressed={localLocale === "zh-CN"}
                onClick={() => onChangeLocalLocale("zh-CN")}
              >中文（zh-CN）</button>
              <button
                type="button" className="seg-btn" aria-pressed={localLocale === "en-US"}
                onClick={() => onChangeLocalLocale("en-US")}
              >English（en-US）</button>
            </div>
          </div>
        )}

        <VoiceCloudSttSection
          sttMode={sttMode}
          sttProvider={sttProvider}
          sttPresetId={sttPresetId}
          sttEndpoint={sttEndpoint}
          sttModel={sttModel}
          sttAppId={sttAppId}
          sttRegion={sttRegion}
          localLocale={localLocale}
          sttApiKeyDraft={sttApiKeyDraft}
          hasSttApiKey={hasSttApiKey}
          busy={busy}
          disabled={disabled}
          onApplySttPreset={onApplySttPreset}
          onChangeSttProvider={onChangeSttProvider}
          onChangeSttEndpoint={onChangeSttEndpoint}
          onChangeSttModel={onChangeSttModel}
          onChangeSttAppId={onChangeSttAppId}
          onChangeSttRegion={onChangeSttRegion}
          onChangeLocalLocale={onChangeLocalLocale}
          onChangeSttApiKeyDraft={onChangeSttApiKeyDraft}
          onClearSttKey={onClearSttKey}
        />

        {!showCloudTts && sttMode === "openai_compat" && (
          <div className="set-row-desc" data-voice-cloud-privacy="true">
            音频仅在内存转写并发送至所选云端识别接口，PiOS 不落盘留存。
          </div>
        )}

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
              onChange={onChangeProxyId}
            />
          </div>
        )}

        {formErr && <div className="release-warn-box" role="alert">{formErr}</div>}

        <div className="skill-form-foot">
          <button
            type="button"
            id="btn-voice-save-adv"
            className="btn btn-sm btn-primary"
            disabled={disabled || busy}
            onClick={onSave}
          >
            {saving ? "保存中…" : "保存接口配置"}
          </button>
        </div>
      </div>
    </details>
  );
}

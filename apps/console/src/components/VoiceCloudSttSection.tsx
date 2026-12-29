import type { VoiceCloudSttProvider, VoiceLocalLocale, VoiceSttMode } from "@pios/contracts";
import {
  VOICE_CLOUD_STT_PROVIDERS, VOICE_STT_PRESETS, type VoiceSttPreset,
} from "../api/voice-tts-presets.ts";
import { SettingHelpTip } from "./SettingHelpTip.tsx";

export interface VoiceCloudSttSectionProps {
  readonly sttMode: VoiceSttMode;
  readonly sttProvider: VoiceCloudSttProvider;
  readonly sttPresetId: string | null;
  readonly sttEndpoint: string;
  readonly sttModel: string;
  readonly sttAppId: string;
  readonly sttRegion: string;
  readonly localLocale: VoiceLocalLocale;
  readonly sttApiKeyDraft: string;
  readonly hasSttApiKey: boolean;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onApplySttPreset: (preset: VoiceSttPreset) => void;
  readonly onChangeSttProvider: (provider: VoiceCloudSttProvider) => void;
  readonly onChangeSttEndpoint: (value: string) => void;
  readonly onChangeSttModel: (value: string) => void;
  readonly onChangeSttAppId: (value: string) => void;
  readonly onChangeSttRegion: (value: string) => void;
  readonly onChangeLocalLocale: (locale: VoiceLocalLocale) => void;
  readonly onChangeSttApiKeyDraft: (value: string) => void;
  readonly onClearSttKey: () => void;
}

function sttModelLabel(provider: VoiceCloudSttProvider): string {
  switch (provider) {
    case "volcengine": return "火山 ASR Resource ID（如 volc.bigasr.auc_turbo）";
    case "dashscope": return "百炼识别模型（如 qwen3-asr-flash）";
    case "deepgram": return "Deepgram 模型（如 nova-3）";
    case "azure": return "Azure 识别模式（azure-short-audio）";
    case "elevenlabs": return "ElevenLabs 模型（如 scribe_v1）";
    default: return "识别模型";
  }
}

function sttModelPlaceholder(provider: VoiceCloudSttProvider): string {
  switch (provider) {
    case "volcengine": return "volc.bigasr.auc_turbo";
    case "dashscope": return "qwen3-asr-flash";
    case "deepgram": return "nova-3";
    case "azure": return "azure-short-audio";
    case "elevenlabs": return "scribe_v1";
    default: return "whisper-1";
  }
}

export function VoiceCloudSttSection({
  sttMode,
  sttProvider,
  sttPresetId,
  sttEndpoint,
  sttModel,
  sttAppId,
  sttRegion,
  localLocale,
  sttApiKeyDraft,
  hasSttApiKey,
  busy,
  disabled,
  onApplySttPreset,
  onChangeSttProvider,
  onChangeSttEndpoint,
  onChangeSttModel,
  onChangeSttAppId,
  onChangeSttRegion,
  onChangeLocalLocale,
  onChangeSttApiKeyDraft,
  onClearSttKey,
}: VoiceCloudSttSectionProps) {
  if (sttMode !== "openai_compat") {
    return (
      <label className="field-label">
        <span>识别模型</span>
        <input
          type="text"
          className="text-input"
          value={sttModel}
          placeholder="whisper-1"
          onChange={e => onChangeSttModel(e.target.value)}
        />
      </label>
    );
  }

  return (
    <div className="voice-cloud-section" data-voice-stt-cloud-section="true">
      <div className="voice-preset-strip" data-voice-stt-presets="true">
        <div className="voice-asr-title-row">
          <span className="set-row-name">云端语音识别（ASR）一键预设</span>
          <SettingHelpTip
            label="云端识别预设说明"
            text="支持与朗读独立混搭，例如本地神经语音 + 火山/Groq 云端识别。"
          />
        </div>
        <div className="voice-preset-list" role="group" aria-label="云端语音识别一键预设">
          {VOICE_STT_PRESETS.map(preset => (
            <button
              key={preset.id}
              type="button"
              className={`voice-preset-btn${sttPresetId === preset.id ? " is-active" : ""}`}
              data-voice-stt-preset={preset.id}
              aria-pressed={sttPresetId === preset.id}
              disabled={disabled || busy}
              title={preset.note}
              onClick={() => onApplySttPreset(preset)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="field-label">
        <span>识别服务协议</span>
        <div className="seg-group" role="group" aria-label="云端识别协议" style={{ flexWrap: "wrap" }}>
          {VOICE_CLOUD_STT_PROVIDERS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="seg-btn"
              data-voice-stt-provider={id}
              aria-pressed={sttProvider === id}
              disabled={disabled || busy}
              onClick={() => onChangeSttProvider(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <label className="field-label">
        <span className="set-title-inline">
          <span>独立识别接口地址</span>
          <SettingHelpTip
            label="独立识别接口地址说明"
            text="留空则自动复用上方 TTS 接口地址；跨服务商混搭时单独填写。"
          />
        </span>
        <input
          type="url"
          className="text-input"
          data-voice-stt-endpoint="true"
          value={sttEndpoint}
          placeholder="留空复用上方地址，例如 https://api.groq.com/openai/v1"
          onChange={e => onChangeSttEndpoint(e.target.value)}
        />
      </label>

      <label className="field-label">
        <span>{sttModelLabel(sttProvider)}</span>
        <input
          type="text"
          className="text-input"
          data-voice-stt-model="true"
          value={sttModel}
          placeholder={sttModelPlaceholder(sttProvider)}
          onChange={e => onChangeSttModel(e.target.value)}
        />
      </label>

      {sttProvider === "volcengine" && (
        <label className="field-label">
          <span className="set-title-inline">
            <span>旧版 APP ID（仅旧版填写，新版单密钥请留空）</span>
            <SettingHelpTip
              label="火山识别 APP ID 说明"
              text="请使用「豆包语音控制台」密钥（非火山方舟大模型 Key），且与已开通服务在同一项目下；新版单密钥此框必须留空。"
            />
          </span>
          <input
            type="text"
            className="text-input"
            data-voice-stt-appid="true"
            value={sttAppId}
            placeholder="新版单密钥请留空；仅旧版纯数字 APP ID 填写"
            onChange={e => onChangeSttAppId(e.target.value)}
          />
        </label>
      )}

      {sttProvider === "azure" && (
        <label className="field-label">
          <span className="set-title-inline">
            <span>识别区域 Region（如 eastasia）</span>
            <SettingHelpTip
              label="Azure 识别区域说明"
              text="填写有效区域后将自动同步为 https://区域.stt.speech.microsoft.com。"
            />
          </span>
          <input
            type="text"
            className="text-input"
            data-voice-stt-region="true"
            value={sttRegion}
            placeholder="例如：eastasia"
            onChange={e => onChangeSttRegion(e.target.value)}
          />
        </label>
      )}

      {(sttProvider === "deepgram" || sttProvider === "azure") && (
        <div className="field-label">
          <span>识别语言</span>
          <div className="seg-group" role="group" aria-label="云端识别语言">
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

      <div className="field-label">
        <div className="p3-key-label-row">
          <span className="set-title-inline">
            <span>独立识别 API 密钥（写入后不回显）</span>
            <SettingHelpTip
              label="独立识别 API 密钥复用规则"
              text="与上方同域名时留空可自动复用主密钥；跨不同域名时请单独填写，绝不跨站转发密钥。"
            />
          </span>
          {hasSttApiKey && (
            <div className="p3-key-badge-row">
              <span className="tag tag-ok">已保存识别密钥</span>
              <button
                type="button"
                className="btn btn-sm btn-danger-ghost"
                data-voice-clear-stt-key="true"
                disabled={busy}
                onClick={onClearSttKey}
              >
                清除识别密钥
              </button>
            </div>
          )}
        </div>
        <input
          type="password"
          className="text-input"
          data-voice-stt-apikey="true"
          autoComplete="new-password"
          value={sttApiKeyDraft}
          placeholder={hasSttApiKey ? "留空保持现有识别密钥；填写新密钥将替换" : "填写云端识别接口 API 密钥（同域名留空可复用主密钥）"}
          onChange={e => onChangeSttApiKeyDraft(e.target.value)}
        />
      </div>
    </div>
  );
}

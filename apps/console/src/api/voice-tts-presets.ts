import type {
  LocalTtsModelId, LocalTtsSpeakerId, VoiceCloudSttProvider, VoiceCloudTtsProvider,
  VoiceConfigView, VoiceTtsMode,
} from "@pios/contracts";

export interface VoiceTtsPreset {
  readonly id: string;
  readonly label: string;
  readonly provider: VoiceCloudTtsProvider;
  readonly endpoint: string;
  readonly ttsModel: string;
  readonly ttsVoice: string;
  readonly note: string;
  readonly defaultRegion?: string | null;
  readonly appIdHint?: string;
  readonly keyHint?: string;
  readonly modelLabel?: string;
  readonly voiceHint?: string;
}

export interface VoiceSttPreset {
  readonly id: string;
  readonly label: string;
  readonly provider: VoiceCloudSttProvider;
  readonly sttEndpoint: string;
  readonly sttModel: string;
  readonly note: string;
  readonly defaultRegion?: string | null;
  readonly appIdHint?: string;
  readonly keyHint?: string;
  readonly modelLabel?: string;
}

export interface KokoroSpeakerOption {
  readonly id: LocalTtsSpeakerId;
  readonly label: string;
  readonly desc: string;
}

export const VOICE_SYSTEM_NAME_RE = /^[A-Za-z0-9 _()-]{1,48}$/;
export const VOICE_CLOUD_NAME_RE = /^[A-Za-z0-9 _()./:@-]{1,128}$/;

export function isValidTtsVoiceName(voice: string, mode: VoiceTtsMode): boolean {
  const clean = voice.trim();
  return mode === "openai_compat" ? VOICE_CLOUD_NAME_RE.test(clean) : VOICE_SYSTEM_NAME_RE.test(clean);
}

export const VOICE_CLOUD_TTS_PROVIDERS: readonly (readonly [VoiceCloudTtsProvider, string])[] = [
  ["volcengine", "火山引擎"],
  ["minimax", "MiniMax"],
  ["dashscope", "阿里云百炼"],
  ["fish_audio", "Fish Audio"],
  ["elevenlabs", "ElevenLabs"],
  ["azure", "Azure"],
  ["openai_compat", "OpenAI 兼容"],
];

export const VOICE_CLOUD_STT_PROVIDERS: readonly (readonly [VoiceCloudSttProvider, string])[] = [
  ["volcengine", "火山引擎"],
  ["dashscope", "阿里云百炼"],
  ["deepgram", "Deepgram"],
  ["azure", "Azure"],
  ["elevenlabs", "ElevenLabs"],
  ["openai_compat", "OpenAI 兼容"],
];

export const VOICE_TTS_PRESETS: readonly VoiceTtsPreset[] = [
  {
    id: "volcengine_v2", label: "火山引擎·豆包 2.0（推荐）", provider: "volcengine",
    endpoint: "https://openspeech.bytedance.com", ttsModel: "seed-tts-2.0", ttsVoice: "zh_female_cancan_mars_bigtts",
    note: "火山豆包语音合成 2.0，自然度与情感表达强",
    modelLabel: "火山 Resource ID（如 seed-tts-2.0 / seed-tts-1.0）",
    voiceHint: "火山音色 ID（speaker），如 zh_female_cancan_mars_bigtts",
    appIdHint: "留空走新版单密钥 X-Api-Key；填写后走 X-Api-App-Id + Access Key",
  },
  {
    id: "volcengine_v1", label: "火山引擎·豆包 1.0", provider: "volcengine",
    endpoint: "https://openspeech.bytedance.com", ttsModel: "seed-tts-1.0", ttsVoice: "zh_female_cancan_mars_bigtts",
    note: "火山豆包语音合成 1.0 经典音色",
    modelLabel: "火山 Resource ID（如 seed-tts-2.0 / seed-tts-1.0）",
    voiceHint: "火山音色 ID（speaker），如 zh_female_cancan_mars_bigtts",
  },
  {
    id: "minimax_cn", label: "MiniMax 海螺（国内）", provider: "minimax",
    endpoint: "https://api.minimaxi.com/v1", ttsModel: "speech-2.6-hd", ttsVoice: "male-qn-qingse",
    note: "MiniMax 国内官方语音接口",
    appIdHint: "可选 GroupId（部分旧版账号需要）",
  },
  {
    id: "minimax_global", label: "MiniMax（国际）", provider: "minimax",
    endpoint: "https://api.minimax.io/v1", ttsModel: "speech-2.6-hd", ttsVoice: "male-qn-qingse",
    note: "MiniMax 国际版语音接口",
    appIdHint: "可选 GroupId",
  },
  {
    id: "dashscope", label: "阿里云百炼 Qwen3-TTS", provider: "dashscope",
    endpoint: "https://dashscope.aliyuncs.com", ttsModel: "qwen3-tts-flash", ttsVoice: "Cherry",
    note: "使用百炼原生 Qwen3-TTS Flash 接口",
  },
  {
    id: "fish_audio", label: "Fish Audio", provider: "fish_audio",
    endpoint: "https://api.fish.audio/v1", ttsModel: "s1", ttsVoice: "default",
    note: "Fish Audio 神经语音合成，支持自定义 Reference ID",
    voiceHint: "Reference ID（填 default 使用默认音色）",
  },
  {
    id: "elevenlabs", label: "ElevenLabs", provider: "elevenlabs",
    endpoint: "https://api.elevenlabs.io/v1", ttsModel: "eleven_multilingual_v2", ttsVoice: "JBFqnCBsd6RMkjVDRZzb",
    note: "ElevenLabs 多语种高拟真语音",
    voiceHint: "Voice ID（如 JBFqnCBsd6RMkjVDRZzb）",
  },
  {
    id: "azure_tts", label: "Microsoft Azure 神经语音", provider: "azure",
    endpoint: "https://eastasia.tts.speech.microsoft.com", ttsModel: "azure-neural", ttsVoice: "zh-CN-XiaoxiaoNeural",
    defaultRegion: "eastasia", note: "微软 Azure 神经语音服务，按区域自动拼接接口地址",
  },
  {
    id: "siliconflow", label: "硅基流动 CosyVoice2", provider: "openai_compat",
    endpoint: "https://api.siliconflow.cn/v1", ttsModel: "FunAudioLLM/CosyVoice2-0.5B", ttsVoice: "FunAudioLLM/CosyVoice2-0.5B:alex",
    note: "中文自然度高，支持含冒号与斜杠音色名",
  },
  {
    id: "openai", label: "OpenAI / 兼容中转 / Colab", provider: "openai_compat",
    endpoint: "https://api.openai.com/v1", ttsModel: "gpt-4o-mini-tts", ttsVoice: "alloy",
    note: "标准 OpenAI 语音接口、兼容中转或自建隧道服务",
  },
];

export const VOICE_STT_PRESETS: readonly VoiceSttPreset[] = [
  {
    id: "volc_asr_flash", label: "火山引擎·豆包极速版", provider: "volcengine",
    sttEndpoint: "https://openspeech.bytedance.com", sttModel: "volc.bigasr.auc_turbo",
    note: "火山豆包大模型一句话极速识别",
    modelLabel: "火山 ASR Resource ID（如 volc.bigasr.auc_turbo）",
    appIdHint: "可选；留空走新版 X-Api-Key 或同服务商复用上方 App ID",
  },
  {
    id: "dashscope_asr", label: "阿里云百炼 Qwen3-ASR", provider: "dashscope",
    sttEndpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1", sttModel: "qwen3-asr-flash",
    note: "百炼 Qwen3-ASR 极速语音识别",
  },
  {
    id: "groq_whisper", label: "Groq Whisper Turbo", provider: "openai_compat",
    sttEndpoint: "https://api.groq.com/openai/v1", sttModel: "whisper-large-v3-turbo",
    note: "Groq 超快 Whisper Large v3 Turbo",
  },
  {
    id: "siliconflow_asr", label: "硅基流动 SenseVoice", provider: "openai_compat",
    sttEndpoint: "https://api.siliconflow.cn/v1", sttModel: "FunAudioLLM/SenseVoiceSmall",
    note: "硅基流动托管 SenseVoiceSmall 中英多语识别",
  },
  {
    id: "siliconflow_tele", label: "硅基流动 TeleSpeech", provider: "openai_compat",
    sttEndpoint: "https://api.siliconflow.cn/v1", sttModel: "TeleAI/TeleSpeechASR",
    note: "硅基流动托管 TeleSpeechASR 中文识别",
  },
  {
    id: "deepgram_nova3", label: "Deepgram Nova-3", provider: "deepgram",
    sttEndpoint: "https://api.deepgram.com/v1", sttModel: "nova-3",
    note: "Deepgram Nova-3 高精度低延迟识别",
  },
  {
    id: "azure_stt", label: "Microsoft Azure 短语音", provider: "azure",
    sttEndpoint: "https://eastasia.stt.speech.microsoft.com", sttModel: "azure-short-audio",
    defaultRegion: "eastasia", note: "微软 Azure 短语音识别，按区域自动拼接接口地址",
  },
  {
    id: "elevenlabs_scribe", label: "ElevenLabs Scribe", provider: "elevenlabs",
    sttEndpoint: "https://api.elevenlabs.io/v1", sttModel: "scribe_v1",
    note: "ElevenLabs Scribe 多语种语音转写",
  },
  {
    id: "openai_whisper", label: "OpenAI / 兼容中转 / Colab", provider: "openai_compat",
    sttEndpoint: "https://api.openai.com/v1", sttModel: "whisper-1",
    note: "标准 OpenAI Whisper、兼容中转或自建隧道服务",
  },
];

export const AZURE_REGION_RE = /^[a-z0-9-]{2,32}$/;

export function buildAzureSpeechEndpoint(region: string, kind: "tts" | "stt"): string | null {
  const clean = region.trim().toLowerCase();
  if (!AZURE_REGION_RE.test(clean)) return null;
  return `https://${clean}.${kind}.speech.microsoft.com`;
}

export function needsWavCloudStt(cfg: VoiceConfigView | null | undefined): boolean {
  return cfg?.sttMode === "openai_compat" && Boolean(cfg.sttProvider && cfg.sttProvider !== "openai_compat");
}

export const KOKORO_ZH_SPEAKERS: readonly KokoroSpeakerOption[] = [
  { id: "zf_001", label: "清亮女声", desc: "zf_001" },
  { id: "zf_002", label: "温柔女声", desc: "zf_002" },
  { id: "zf_078", label: "自然女声", desc: "zf_078" },
  { id: "zm_009", label: "沉稳男声", desc: "zm_009" },
  { id: "zm_052", label: "清爽男声", desc: "zm_052" },
];

export const LOCAL_TTS_SPEED_OPTIONS: readonly number[] = [0.85, 1.0, 1.15, 1.3];

export function isLocalTtsModelReady(voiceConfig: VoiceConfigView | null | undefined): boolean {
  if (!voiceConfig) return false;
  const st = voiceConfig.localTtsStatus;
  if (!st || !st.runtimeInstalled) return false;
  const target: LocalTtsModelId = voiceConfig.localTtsModel ?? st.activeModel ?? "melo-zh-en";
  return st.models.some(m => m.id === target && m.installed);
}

export function resolveTtsReadiness(voiceConfig: VoiceConfigView | null | undefined): {
  readonly available: boolean;
  readonly detail: string | null;
} {
  if (!voiceConfig || !voiceConfig.enabled || voiceConfig.ttsMode === "off") return { available: false, detail: null };
  if (voiceConfig.ttsMode === "local_onnx") {
    if (voiceConfig.localTtsStatus?.state === "installing") {
      return { available: false, detail: "本地离线神经语音模型正在下载，请稍候完成后试听。" };
    }
    if (!isLocalTtsModelReady(voiceConfig)) {
      return { available: false, detail: "本地离线神经语音模型尚未下载，请先在下方一键下载并启用。" };
    }
  }
  return { available: true, detail: null };
}

export function isTtsAvailable(voiceConfig: VoiceConfigView | null | undefined): boolean {
  return resolveTtsReadiness(voiceConfig).available;
}

const HAS_SPEAKABLE_RE = /[\p{L}\p{N}]/u;
const CLAUSE_SHORT_LIMIT = 45;
const CLAUSE_MIN_LEN = 25;
const CLAUSE_MAX_LEN = 75;

function splitWithPunct(text: string, re: RegExp): string[] {
  const out: string[] = [];
  let cursor = 0;
  for (const m of text.matchAll(re)) {
    const end = (m.index ?? 0) + m[0].length;
    const part = text.slice(cursor, end).trim();
    if (part) out.push(part);
    cursor = end;
  }
  const tail = text.slice(cursor).trim();
  if (tail) out.push(tail);
  return out;
}

function hardWrapClause(part: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < part.length; i += CLAUSE_MAX_LEN) {
    const slice = part.slice(i, i + CLAUSE_MAX_LEN).trim();
    if (slice) out.push(slice);
  }
  return out;
}

export function splitTtsClauses(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed || !HAS_SPEAKABLE_RE.test(trimmed)) return [];
  if (trimmed.length <= CLAUSE_SHORT_LIMIT) return [trimmed];

  const units: string[] = [];
  for (const sentence of splitWithPunct(trimmed, /[。！？!?\n]+/g)) {
    if (sentence.length <= CLAUSE_MAX_LEN) {
      units.push(sentence);
    } else {
      for (const sub of splitWithPunct(sentence, /[，；,;]+/g)) {
        if (sub.length <= CLAUSE_MAX_LEN) units.push(sub);
        else units.push(...hardWrapClause(sub));
      }
    }
  }

  const merged: string[] = [];
  let buf = "";
  for (const unit of units) {
    if (!buf) { buf = unit; continue; }
    if (buf.length < CLAUSE_MIN_LEN && buf.length + unit.length <= CLAUSE_MAX_LEN) {
      buf += unit;
    } else {
      merged.push(buf);
      buf = unit;
    }
  }
  if (buf) merged.push(buf);
  return merged.filter(seg => HAS_SPEAKABLE_RE.test(seg));
}

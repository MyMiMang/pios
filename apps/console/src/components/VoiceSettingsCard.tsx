import { useContext, useEffect, useState } from "react";
import type {
  ChatRoutesView, LocalAsrModelId, LocalTtsModelId, LocalTtsSpeakerId, ModelPick, ModelRef,
  ProxyProfile, VoiceCloudSttProvider, VoiceCloudTtsProvider, VoiceLocalLocale, VoiceModeSend,
  VoiceSttMode, VoiceTtsMode, WakeWordPhrase,
} from "@pios/contracts";
import { channelName } from "../api/catalog.ts";
import { hasNativeShell, voiceHotkeySet } from "../api/native-bridge.ts";
import { detectConsolePlatform, type ConsolePlatform } from "../api/platform.ts";
import {
  AZURE_REGION_RE, buildAzureSpeechEndpoint, isValidTtsVoiceName, resolveTtsReadiness,
  type VoiceSttPreset, type VoiceTtsPreset,
} from "../api/voice-tts-presets.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { applyVoiceHotkeyChange, formatVoiceHotkeyBridgeError } from "../state/useVoiceWakeAndHotkey.ts";
import { useVoiceModePrefs } from "../state/voice-mode-prefs.ts";
import { ChannelDirectory } from "./ChannelDirectory.ts";
import { SettingHelpTip } from "./SettingHelpTip.tsx";
import { VoiceCloudConfigForm } from "./VoiceCloudConfigForm.tsx";
import { VoiceLocalAsrSection } from "./VoiceLocalAsrSection.tsx";
import { VoiceLocalTtsSection } from "./VoiceLocalTtsSection.tsx";
import { VoiceWakeSection } from "./VoiceWakeSection.tsx";

export { applyVoiceHotkeyChange, formatVoiceHotkeyBridgeError };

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
const AZURE_TTS_HOST_RE = /^https:\/\/[a-z0-9-]+\.tts\.speech\.microsoft\.com\/?$/i;
const AZURE_STT_HOST_RE = /^https:\/\/[a-z0-9-]+\.stt\.speech\.microsoft\.com\/?$/i;
const VOLC_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  const { voiceConfig, refreshVoiceConfig, refreshLocalAsrStatus, refreshLocalTtsStatus, refreshLocalKwsStatus } = phase3;
  const [voiceModePrefs, updateVoiceModePrefs] = useVoiceModePrefs();

  const [ttsProvider, setTtsProvider] = useState<VoiceCloudTtsProvider>(() => voiceConfig?.ttsProvider ?? "openai_compat");
  const [ttsVoice, setTtsVoice] = useState(() => voiceConfig?.ttsVoice ?? (isWindows ? "Huihui" : "Ting-Ting"));
  const [ttsPresetId, setTtsPresetId] = useState<string | null>(() => voiceConfig?.ttsPresetId ?? null);
  const [ttsAppId, setTtsAppId] = useState(() => voiceConfig?.ttsAppId ?? "");
  const [ttsRegion, setTtsRegion] = useState(() => voiceConfig?.ttsRegion ?? "");
  const [sttProvider, setSttProvider] = useState<VoiceCloudSttProvider>(() => voiceConfig?.sttProvider ?? "openai_compat");
  const [sttPresetId, setSttPresetId] = useState<string | null>(() => voiceConfig?.sttPresetId ?? null);
  const [sttEndpoint, setSttEndpoint] = useState(() => voiceConfig?.sttEndpoint ?? "");
  const [sttAppId, setSttAppId] = useState(() => voiceConfig?.sttAppId ?? "");
  const [sttRegion, setSttRegion] = useState(() => voiceConfig?.sttRegion ?? "");
  const [localLocale, setLocalLocale] = useState<VoiceLocalLocale>(() =>
    voiceConfig?.localLocale === "en-US" ? "en-US" : "zh-CN",
  );
  const [endpoint, setEndpoint] = useState(() => voiceConfig?.endpoint ?? "https://api.openai.com/v1");
  const [ttsModel, setTtsModel] = useState(() => voiceConfig?.ttsModel ?? "tts-1");
  const [sttModel, setSttModel] = useState(() => voiceConfig?.sttModel ?? "whisper-1");
  const [proxyId, setProxyId] = useState<string | null>(() => voiceConfig?.proxyId ?? null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [sttApiKeyDraft, setSttApiKeyDraft] = useState("");
  const [formErr, setFormErr] = useState<string | null>(null);
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  const [hotkeySaving, setHotkeySaving] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(
    () => voiceConfig?.ttsMode === "openai_compat" || voiceConfig?.sttMode === "openai_compat",
  );

  useEffect(() => {
    void refreshVoiceConfig();
    if (typeof refreshLocalAsrStatus === "function") void refreshLocalAsrStatus();
    if (typeof refreshLocalTtsStatus === "function") void refreshLocalTtsStatus();
    if (typeof refreshLocalKwsStatus === "function") void refreshLocalKwsStatus();
  }, [refreshVoiceConfig, refreshLocalAsrStatus, refreshLocalTtsStatus, refreshLocalKwsStatus]);

  useEffect(() => {
    if (!voiceConfig) return;
    setTtsProvider(voiceConfig.ttsProvider ?? "openai_compat");
    setTtsVoice(voiceConfig.ttsVoice);
    setTtsPresetId(voiceConfig.ttsPresetId ?? null);
    setTtsAppId(voiceConfig.ttsAppId ?? "");
    setTtsRegion(voiceConfig.ttsRegion ?? "");
    setSttProvider(voiceConfig.sttProvider ?? "openai_compat");
    setSttPresetId(voiceConfig.sttPresetId ?? null);
    setSttEndpoint(voiceConfig.sttEndpoint ?? "");
    setSttAppId(voiceConfig.sttAppId ?? "");
    setSttRegion(voiceConfig.sttRegion ?? "");
    setLocalLocale(voiceConfig.localLocale === "en-US" ? "en-US" : "zh-CN");
    setEndpoint(voiceConfig.endpoint);
    setTtsModel(voiceConfig.ttsModel);
    setSttModel(voiceConfig.sttModel);
    setProxyId(voiceConfig.proxyId);
    if (voiceConfig.ttsMode === "openai_compat" || voiceConfig.sttMode === "openai_compat") setAdvancedOpen(true);
  }, [voiceConfig]);

  const busy = phase3.voiceBusyKey !== null;
  const isPreviewSpeaking = phase3.speakingId === "settings-preview";
  const enabled = voiceConfig?.enabled === true;
  const ttsMode: VoiceTtsMode = voiceConfig?.ttsMode ?? systemTtsMode;
  const sttMode: VoiceSttMode = voiceConfig?.sttMode ?? "off";
  const localAsrStatus = phase3.localAsrStatus ?? voiceConfig?.localAsrStatus ?? null;
  const localTtsStatus = phase3.localTtsStatus ?? voiceConfig?.localTtsStatus ?? null;
  const localKwsStatus = phase3.localKwsStatus ?? voiceConfig?.localKwsStatus ?? null;
  const selectedAsrModel: LocalAsrModelId = voiceConfig?.localAsrModel ?? localAsrStatus?.activeModel ?? "sensevoice-small";
  const selectedTtsModel: LocalTtsModelId = voiceConfig?.localTtsModel ?? localTtsStatus?.activeModel ?? "melo-zh-en";
  const selectedTtsSpeaker: LocalTtsSpeakerId = voiceConfig?.localTtsSpeaker ?? "zf_078";
  const localTtsSpeed = voiceConfig?.localTtsSpeed ?? 1;
  const hotkeyEnabled = voiceConfig?.hotkeyEnabled ?? true;
  const hotkeyShortcut = voiceConfig?.hotkeyShortcut ?? null;
  const wakeWordEnabled = voiceConfig?.wakeWordEnabled ?? false;
  const wakeWordPhrase: WakeWordPhrase = voiceConfig?.wakeWordPhrase ?? "nihao_paisi";

  const hasInstalledAsrModel = Boolean(localAsrStatus?.runtimeInstalled && localAsrStatus.models.some(m => m.installed));
  const showLocalAsrSection = sttMode === "local_onnx" || hasInstalledAsrModel || localAsrStatus?.state === "installing";
  const hasInstalledTtsModel = Boolean(localTtsStatus?.runtimeInstalled && localTtsStatus.models.some(m => m.installed));
  const showLocalTtsSection = ttsMode === "local_onnx" || hasInstalledTtsModel || localTtsStatus?.state === "installing";

  const effectiveVoiceForReadiness = voiceConfig ? { ...voiceConfig, ...(localTtsStatus ? { localTtsStatus } : {}) } : null;
  const ttsReadiness = resolveTtsReadiness(effectiveVoiceForReadiness);
  const canPreview = isPreviewSpeaking || (ttsReadiness.available && !busy);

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
  const sourceKind = controlStatus?.source ?? (routeAssigned ? "chat_routes" : "auto");
  const sourceMeta = sourceKind === "chat_routes" || routeAssigned
    ? { label: "已指定", cls: "tag tag-accent" }
    : sourceKind === "override"
      ? { label: "兼容旧配置", cls: "tag" }
      : sourceKind === "front"
        ? { label: "跟随前台", cls: "tag" }
        : { label: "自动择优", cls: "tag tag-ok" };
  const formatRef = (ref: ModelRef) => `${channelName(directory, ref.provider)} · ${ref.model}`;
  const sameFastSlow = Boolean(
    effectiveFast && effectiveSlow && effectiveFast.provider === effectiveSlow.provider && effectiveFast.model === effectiveSlow.model,
  );
  const modelSummaryText = effectiveFast
    ? (sameFastSlow || !effectiveSlow
      ? `快/慢共用：${formatRef(effectiveFast)}（单视觉兼任）`
      : `快模型：${formatRef(effectiveFast)} ｜ 慢模型：${formatRef(effectiveSlow)}`)
    : "暂未选定可用的看图模型，请前往「模型与连接」启用或指定支持看图的模型。";

  const handleSaveHotkeyShortcut = async (nextShortcut: string | null) => {
    if (!voiceConfig || busy || hotkeySaving) return;
    setHotkeyError(null);
    setHotkeySaving(true);
    try {
      const outcome = await applyVoiceHotkeyChange({
        nextShortcut,
        prevShortcut: hotkeyShortcut,
        hotkeyEnabled,
        platform: resolvedPlatform,
        nativeShell: hasNativeShell(),
        setNativeHotkey: voiceHotkeySet,
        saveConfig: phase3.saveVoiceConfig,
      });
      setHotkeyError(outcome.error);
    } finally {
      setHotkeySaving(false);
    }
  };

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
    if (nextMode === "openai_compat") setAdvancedOpen(true);
    const label = nextMode === "win_sapi"
      ? "Windows 系统语音"
      : nextMode === "macos_say"
        ? "macOS 系统语音"
        : nextMode === "local_onnx"
          ? "本地离线神经语音"
          : nextMode === "openai_compat"
            ? "云端 / 自定义接口"
            : "关闭朗读";
    void phase3.saveVoiceConfig({ ttsMode: nextMode }, `朗读方式已切换为「${label}」`);
  };

  const handleSetSttMode = (nextMode: VoiceSttMode) => {
    if (!voiceConfig || busy || voiceConfig.sttMode === nextMode) return;
    if (nextMode === "openai_compat") setAdvancedOpen(true);
    const toastText = nextMode === "local_onnx"
      ? (hasInstalledAsrModel ? "语音识别已切换为「本地高精度」" : "已切到本地高精度，请在下方一键下载离线模型")
      : nextMode === "local_streaming"
        ? "语音识别已切换为「系统离线」"
        : nextMode === "openai_compat"
          ? "语音识别已切换为「云端 / 自定义接口」"
          : "已关闭语音识别";
    void phase3.saveVoiceConfig({ sttMode: nextMode }, toastText);
  };

  const handleApplyPreset = (preset: VoiceTtsPreset) => {
    setFormErr(null);
    setTtsProvider(preset.provider);
    setTtsPresetId(preset.id);
    setEndpoint(preset.endpoint);
    setTtsModel(preset.ttsModel);
    setTtsVoice(preset.ttsVoice);
    setTtsRegion(preset.defaultRegion ?? "");
    setAdvancedOpen(true);
  };

  const handleApplySttPreset = (preset: VoiceSttPreset) => {
    setFormErr(null);
    setSttProvider(preset.provider);
    setSttPresetId(preset.id);
    setSttEndpoint(preset.sttEndpoint);
    setSttModel(preset.sttModel);
    setSttRegion(preset.defaultRegion ?? "");
    setAdvancedOpen(true);
  };

  const handleChangeTtsRegion = (nextRegion: string) => {
    setTtsRegion(nextRegion);
    if (ttsProvider !== "azure") return;
    const built = buildAzureSpeechEndpoint(nextRegion, "tts");
    const cur = endpoint.trim();
    if (built && (!cur || AZURE_TTS_HOST_RE.test(cur))) setEndpoint(built);
  };

  const handleChangeSttRegion = (nextRegion: string) => {
    setSttRegion(nextRegion);
    if (sttProvider !== "azure") return;
    const built = buildAzureSpeechEndpoint(nextRegion, "stt");
    const cur = sttEndpoint.trim();
    if (built && (!cur || AZURE_STT_HOST_RE.test(cur))) setSttEndpoint(built);
  };

  const handleSaveAdvanced = async () => {
    setFormErr(null);
    const cleanVoice = ttsVoice.trim();
    const cleanEndpoint = endpoint.trim();
    const cleanSttEndpoint = sttEndpoint.trim();
    const cleanTtsRegion = ttsRegion.trim().toLowerCase();
    const cleanSttRegion = sttRegion.trim().toLowerCase();
    const needsVoiceField = ttsMode === "openai_compat" || ttsMode === "macos_say" || ttsMode === "win_sapi";
    if (needsVoiceField && (!cleanVoice || !isValidTtsVoiceName(cleanVoice, ttsMode))) {
      setFormErr(
        ttsMode === "openai_compat"
          ? "云端音色名支持字母、数字、空格与 : / . @ - _ ()，长度不超过 128 字。"
          : isWindows
            ? "音色名仅支持英文字母、数字、空格或短横线（如 Huihui、alloy）。"
            : "音色名仅支持英文字母、数字、空格或短横线（如 Ting-Ting、alloy）。",
      );
      return;
    }
    if (ttsMode === "openai_compat" && !/^https?:\/\//i.test(cleanEndpoint)) {
      setFormErr("云端朗读接口地址须以 https:// 或 http:// 开头。");
      return;
    }
    if (cleanEndpoint && !/^https?:\/\//i.test(cleanEndpoint)) {
      setFormErr("自定义语音接口地址须以 https:// 或 http:// 开头。");
      return;
    }
    const effectiveSttEndpoint = cleanSttEndpoint || cleanEndpoint;
    if (sttMode === "openai_compat" && !/^https?:\/\//i.test(effectiveSttEndpoint)) {
      setFormErr("云端语音识别接口地址须以 https:// 或 http:// 开头。");
      return;
    }
    if (cleanSttEndpoint && !/^https?:\/\//i.test(cleanSttEndpoint)) {
      setFormErr("独立识别接口地址须以 https:// 或 http:// 开头。");
      return;
    }
    if (ttsMode === "openai_compat" && ttsProvider === "azure" && cleanTtsRegion && !AZURE_REGION_RE.test(cleanTtsRegion)) {
      setFormErr("Azure 朗读区域仅支持小写字母、数字和短横线（如 eastasia）。");
      return;
    }
    if (sttMode === "openai_compat" && sttProvider === "azure" && cleanSttRegion && !AZURE_REGION_RE.test(cleanSttRegion)) {
      setFormErr("Azure 识别区域仅支持小写字母、数字和短横线（如 eastasia）。");
      return;
    }
    if (
      (ttsMode === "openai_compat" && ttsProvider === "volcengine" && VOLC_UUID_RE.test(ttsAppId.trim()))
      || (sttMode === "openai_compat" && sttProvider === "volcengine" && VOLC_UUID_RE.test(sttAppId.trim()))
    ) {
      setFormErr("检测到你在火山「旧版 APP ID」框填入了 UUID 格式密钥；新版单密钥请填进「API 密钥」框，并将 APP ID 框留空。");
      return;
    }
    const res = await phase3.saveVoiceConfig(
      {
        ttsProvider,
        ttsPresetId,
        ...(needsVoiceField ? { ttsVoice: cleanVoice } : {}),
        ttsAppId: ttsAppId.trim() || null,
        ttsRegion: cleanTtsRegion || null,
        sttMode,
        sttProvider,
        sttPresetId,
        sttEndpoint: cleanSttEndpoint || null,
        sttAppId: sttAppId.trim() || null,
        sttRegion: cleanSttRegion || null,
        localLocale,
        ...(cleanEndpoint ? { endpoint: cleanEndpoint } : {}),
        ttsModel: ttsModel.trim() || "tts-1",
        sttModel: sttModel.trim() || "whisper-1",
        proxyId,
        ...(apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {}),
        ...(sttApiKeyDraft.trim() ? { sttApiKey: sttApiKeyDraft.trim() } : {}),
      },
      "语音接口高级配置已保存",
    );
    if (res.ok) {
      setApiKeyDraft("");
      setSttApiKeyDraft("");
    } else {
      setFormErr(res.message);
    }
  };

  const handleClearKey = async () => {
    setFormErr(null);
    const res = await phase3.saveVoiceConfig({ clearApiKey: true }, "已清除已保存的语音接口密钥");
    if (!res.ok) setFormErr(res.message);
  };

  const handleClearSttKey = async () => {
    setFormErr(null);
    const res = await phase3.saveVoiceConfig({ clearSttApiKey: true }, "已清除已保存的识别接口密钥");
    if (!res.ok) setFormErr(res.message);
  };

  const sttModeHelp = sttMode === "local_onnx"
    ? "内置高精度离线语音识别，全程本机运行、录音不上传云端；中英混合与中文口令更准确。"
    : sttMode === "local_streaming"
      ? (isWindows
        ? "当前配置为仅支持 macOS 的系统离线识别，Windows 请改用「本地高精度（推荐）」离线模型或云端接口。"
        : "系统离线（本地流式）仅使用 macOS 本机离线识别，音频不上传云端；单句发送与连续操控均支持，不可用时不会自动回退上传。")
      : sttMode === "openai_compat"
        ? "支持火山引擎、百炼、Groq、Deepgram、Azure、ElevenLabs 与 OpenAI 兼容识别接口，可与本地/云端朗读自由混搭。"
        : (isWindows
          ? "关闭语音输入识别；开启本地高精度或云端接口即可直接语音通话。"
          : "关闭语音输入识别；开启本地高精度或系统离线即可直接语音通话。");
  const sttModeShort = sttMode === "local_onnx"
    ? "本机离线识别，录音不上传云端"
    : sttMode === "local_streaming"
      ? (isWindows ? "仅支持 macOS，请切至其他模式" : "macOS 本机流式离线识别")
      : sttMode === "openai_compat"
        ? "支持多协议云端识别，可独立混搭"
        : "已关闭语音输入识别";
  const sttOptions: readonly (readonly [VoiceSttMode, string])[] = isWindows
    ? [["local_onnx", "本地高精度（推荐）"], ["openai_compat", "云端 / 自定义接口"], ["off", "关闭"]]
    : [["local_onnx", "本地高精度（推荐）"], ["local_streaming", "系统离线"], ["openai_compat", "云端 / 自定义接口"], ["off", "关闭"]];

  const ttsModeHelp = ttsMode === "local_onnx"
    ? "本机离线神经网络合成，免费自然不上传云端；支持边算边播与多音色语速调节。"
    : ttsMode === "openai_compat"
      ? "支持火山豆包、MiniMax、百炼 Qwen3-TTS、Fish Audio、ElevenLabs、Azure 与 OpenAI 兼容接口，支持一键预设与分句流式播放。"
      : isWindows
        ? "默认使用本机 Windows 系统语音，免费无延迟；也可切换到兼容接口。"
        : "默认使用本机 macOS 系统语音，免费无延迟；也可切换到兼容接口。";
  const ttsModeShort = ttsMode === "local_onnx"
    ? "本机离线神经合成，免费不上传"
    : ttsMode === "openai_compat"
      ? "多协议云端朗读，支持分句流式"
      : ttsMode === "off"
        ? "已关闭语音朗读"
        : isWindows
          ? "本机 Windows 系统语音，零延迟"
          : "本机 macOS 系统语音，零延迟";
  const sendPolicyHelp = voiceModePrefs.sendPolicy === "direct"
    ? "识别后直接发送；支付、发信、删除、终端等高危操作仍需你手动确认。"
    : "只改变识别后发句方式，不影响常规连贯执行与高危操作手动确认的安全边界。";
  const sendPolicyShort = voiceModePrefs.sendPolicy === "direct"
    ? "识别即发，高危操作仍需确认"
    : voiceModePrefs.sendPolicy === "manual"
      ? "识别后等你手动确认再发"
      : "识别后留 2 秒可随时撤回";

  return (
    <section className="set-card" id="settings-voice-card" data-settings-voice="true">
      <div className="set-card-title">
        <span>语音</span>
        <span className={`tag ${enabled ? "tag-ok" : ""}`}>{enabled ? "已开启" : "未开启"}</span>
      </div>

      <div className="set-row">
        <div>
          <div className="set-row-name">
            <span>启用语音朗读与识别</span>
            <SettingHelpTip
              label="语音总开关说明"
              text="聊天框始终保留「语音操控」入口；关闭后点击会引导回到这里开启，开启后按需提供朗读与语音识别。"
            />
          </div>
          <div className="set-row-desc">开启后按需提供朗读与语音识别</div>
        </div>
        <button
          type="button" id="switch-voice-enabled" className="switch-btn" role="switch"
          aria-checked={enabled} aria-label="启用语音朗读与识别"
          disabled={!voiceConfig || busy} onClick={handleToggleEnabled}
        />
      </div>

      <div className="set-row" data-voice-tts-row="true">
        <div>
          <div className="set-row-name">
            <span>朗读方式</span>
            <SettingHelpTip label="朗读方式说明" text={ttsModeHelp} />
          </div>
          <div className="set-row-desc">{ttsModeShort}</div>
          {ttsReadiness.detail && (
            <div className="set-row-desc vc-model-summary-hint" role="status" data-voice-tts-hint="true">{ttsReadiness.detail}</div>
          )}
        </div>
        <div className="p3-voice-controls">
          <div className="seg-group" role="group" aria-label="朗读方式" style={{ flexWrap: "wrap" }}>
            <button type="button" className="seg-btn" data-voice-tts-mode={systemTtsMode} aria-pressed={ttsMode === systemTtsMode} disabled={!voiceConfig || busy} onClick={() => handleSetTtsMode(systemTtsMode)}>{systemTtsLabel}</button>
            <button type="button" className="seg-btn" data-voice-tts-mode="local_onnx" aria-pressed={ttsMode === "local_onnx"} disabled={!voiceConfig || busy} onClick={() => handleSetTtsMode("local_onnx")}>本地离线神经语音</button>
            <button type="button" className="seg-btn" data-voice-tts-mode="openai_compat" aria-pressed={ttsMode === "openai_compat"} disabled={!voiceConfig || busy} onClick={() => handleSetTtsMode("openai_compat")}>云端 / 自定义接口</button>
            <button type="button" className="seg-btn" data-voice-tts-mode="off" aria-pressed={ttsMode === "off"} disabled={!voiceConfig || busy} onClick={() => handleSetTtsMode("off")}>关闭</button>
          </div>
          <button type="button" id="btn-voice-preview" className="btn btn-sm btn-soft" disabled={!canPreview} onClick={() => void phase3.speakText(PREVIEW_TEXT, "settings-preview")}>
            {phase3.speakingId === "settings-preview" ? "停止试听" : "试听一句"}
          </button>
        </div>
      </div>

      {showLocalTtsSection && (
        <VoiceLocalTtsSection
          ttsMode={ttsMode} selectedModel={selectedTtsModel} selectedSpeaker={selectedTtsSpeaker}
          speed={localTtsSpeed} status={localTtsStatus} busyKey={phase3.localTtsBusy ?? null}
          configBusy={!voiceConfig || busy} defaultProxyId={voiceConfig?.proxyId ?? null} proxies={proxies}
          onInstall={phase3.installLocalTts} onCancel={phase3.cancelLocalTts} onUninstall={phase3.uninstallLocalTts}
          onSelectModel={phase3.selectLocalTtsModel}
          onSelectSpeaker={speaker => void phase3.saveVoiceConfig({ localTtsSpeaker: speaker }, "已切换离线朗读音色")}
          onSelectSpeed={rate => void phase3.saveVoiceConfig({ localTtsSpeed: rate }, `离线朗读语速已设为 ${rate}x`)}
        />
      )}

      <div className="set-row" data-voice-stt-row="true">
        <div>
          <div className="set-row-name">
            <span>语音识别方式（STT）</span>
            <SettingHelpTip label="语音识别方式说明" text={sttModeHelp} />
          </div>
          <div className="set-row-desc">{sttModeShort}</div>
        </div>
        <div className="seg-group" role="group" aria-label="语音识别方式" style={{ flexWrap: "wrap" }}>
          {sttOptions.map(([mode, label]) => (
            <button key={mode} type="button" className="seg-btn" data-voice-stt-mode={mode} aria-pressed={sttMode === mode} disabled={!voiceConfig || busy} onClick={() => handleSetSttMode(mode)}>{label}</button>
          ))}
        </div>
      </div>

      {isWindows && sttMode === "local_streaming" && (
        <div className="notice-box" role="status" data-voice-win-legacy-stt="true">
          当前配置为仅支持 macOS 的系统离线识别，Windows 请切换到「本地高精度（推荐）」离线模型或云端接口。
        </div>
      )}

      {showLocalAsrSection && (
        <VoiceLocalAsrSection
          sttMode={sttMode} selectedModel={selectedAsrModel} status={localAsrStatus}
          busyKey={phase3.localAsrBusy ?? null} defaultProxyId={voiceConfig?.proxyId ?? null} proxies={proxies}
          onInstall={phase3.installLocalAsr} onCancel={phase3.cancelLocalAsr}
          onUninstall={phase3.uninstallLocalAsr} onSelectModel={phase3.selectLocalAsrModel}
        />
      )}

      <div className="set-row">
        <div>
          <div className="set-row-name">
            <span>语音操控方式</span>
            <SettingHelpTip
              label="语音操控方式说明"
              text="默认连续语音通话，点一次即可持续对话并自动播报回复，退出即释放麦克风；也可切回单句发送。"
            />
          </div>
          <div className="set-row-desc">默认连续通话，退出即释放麦克风</div>
        </div>
        <div className="seg-group" role="group" aria-label="语音操控入口模式">
          <button type="button" className="seg-btn" aria-pressed={voiceModePrefs.entryMode === "single"} onClick={() => updateVoiceModePrefs({ entryMode: "single" })}>单句发送</button>
          <button type="button" className="seg-btn" aria-pressed={voiceModePrefs.entryMode === "continuous"} onClick={() => updateVoiceModePrefs({ entryMode: "continuous" })}>连续操控</button>
        </div>
      </div>

      <div className="set-row">
        <div>
          <div className="set-row-name">
            <span>连续模式发句策略</span>
            <SettingHelpTip label="发句策略说明" text={sendPolicyHelp} />
          </div>
          <div className="set-row-desc">{sendPolicyShort}</div>
        </div>
        <div className="seg-group" role="group" aria-label="连续模式发句策略">
          {([["preview_2s", "2 秒可撤回"], ["manual", "先确认再发"], ["direct", "连续直达"]] as readonly (readonly [VoiceModeSend, string])[]).map(([key, label]) => (
            <button key={key} type="button" className="seg-btn" aria-pressed={voiceModePrefs.sendPolicy === key} onClick={() => updateVoiceModePrefs({ sendPolicy: key })}>{label}</button>
          ))}
        </div>
      </div>

      <VoiceWakeSection
        platform={resolvedPlatform} voiceEnabled={enabled} hotkeyEnabled={hotkeyEnabled}
        hotkeyShortcut={hotkeyShortcut} hotkeyError={hotkeyError}
        wakeWordEnabled={wakeWordEnabled} wakeWordPhrase={wakeWordPhrase} status={localKwsStatus}
        busyKey={phase3.localKwsBusy ?? null} configBusy={!voiceConfig || busy || hotkeySaving}
        defaultProxyId={voiceConfig?.proxyId ?? null} proxies={proxies}
        onToggleHotkey={next => {
          setHotkeyError(null);
          void phase3.saveVoiceConfig({ hotkeyEnabled: next }, next ? "已开启全局快捷键一键唤麦" : "已关闭全局快捷键一键唤麦");
        }}
        onSaveHotkeyShortcut={handleSaveHotkeyShortcut}
        onToggleWakeWord={next => void phase3.saveVoiceConfig({ wakeWordEnabled: next }, next ? "已开启离线语音唤醒待命" : "已关闭离线语音唤醒并释放麦克风")}
        onSelectPhrase={phrase => void phase3.saveVoiceConfig({ wakeWordPhrase: phrase }, phrase === "hai_paisi" ? "唤醒词已切换为「嗨派司」" : "唤醒词已切换为「你好派司」")}
        onInstallKws={phase3.installLocalKws} onCancelKws={phase3.cancelLocalKws} onUninstallKws={phase3.uninstallLocalKws}
      />

      <div className="set-row" data-voice-control-model-row="true" data-voice-control-model-summary="true">
        <div>
          <div className="vc-summary-title-row">
            <span className="set-row-name">电脑操控模型</span>
            <span className={sourceMeta.cls} data-voice-model-source={sourceKind}>{sourceMeta.label}</span>
            {controlStatus && (
              <span className={`tag ${controlStatus.usable ? "tag-ok" : "tag-warn"}`} data-voice-model-ready={controlStatus.usable ? "true" : "false"}>
                {controlStatus.usable ? "已就绪" : "待配置"}
              </span>
            )}
          </div>
          <div className="set-row-desc" data-voice-model-summary-text="true">{modelSummaryText}</div>
          {controlStatus?.usable === false && controlStatus.message && (
            <div className="set-row-desc vc-model-summary-hint" role="status" data-voice-model-summary-hint="true">{controlStatus.message}</div>
          )}
        </div>
        <div className="p3-voice-controls">
          <button type="button" id="btn-voice-goto-model-routes" className="btn btn-sm btn-soft" data-voice-goto-model-routes="true" disabled={!onOpenModelRoutes} onClick={() => onOpenModelRoutes?.()}>前往模型与连接配置</button>
        </div>
      </div>

      <VoiceCloudConfigForm
        isWindows={isWindows} open={advancedOpen} onToggleOpen={setAdvancedOpen}
        ttsMode={ttsMode} sttMode={sttMode}
        ttsProvider={ttsProvider} ttsPresetId={ttsPresetId} ttsVoice={ttsVoice} ttsAppId={ttsAppId} ttsRegion={ttsRegion}
        sttProvider={sttProvider} sttPresetId={sttPresetId} sttEndpoint={sttEndpoint} sttAppId={sttAppId} sttRegion={sttRegion}
        localLocale={localLocale} endpoint={endpoint} ttsModel={ttsModel} sttModel={sttModel} proxyId={proxyId}
        apiKeyDraft={apiKeyDraft} hasApiKey={Boolean(voiceConfig?.hasApiKey)}
        sttApiKeyDraft={sttApiKeyDraft} hasSttApiKey={Boolean(voiceConfig?.hasSttApiKey)}
        formErr={formErr} busy={busy} saving={phase3.voiceBusyKey === "save"} disabled={!voiceConfig} proxies={proxies}
        onApplyPreset={handleApplyPreset} onApplySttPreset={handleApplySttPreset}
        onChangeTtsProvider={p => { setTtsProvider(p); setTtsPresetId(null); }}
        onChangeTtsVoice={setTtsVoice} onChangeTtsAppId={setTtsAppId} onChangeTtsRegion={handleChangeTtsRegion}
        onChangeSttProvider={p => { setSttProvider(p); setSttPresetId(null); }}
        onChangeSttEndpoint={setSttEndpoint} onChangeSttAppId={setSttAppId} onChangeSttRegion={handleChangeSttRegion}
        onChangeLocalLocale={setLocalLocale} onChangeEndpoint={setEndpoint} onChangeTtsModel={setTtsModel}
        onChangeSttModel={setSttModel} onChangeProxyId={setProxyId}
        onChangeApiKeyDraft={setApiKeyDraft} onChangeSttApiKeyDraft={setSttApiKeyDraft}
        onClearKey={() => void handleClearKey()} onClearSttKey={() => void handleClearSttKey()}
        onSave={() => void handleSaveAdvanced()}
      />
    </section>
  );
}

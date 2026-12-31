import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { ChatRoutesView } from "../../packages/contracts/src/coordination.ts";
import type { ModelPick, ModelRef } from "../../packages/contracts/src/organization.ts";
import type {
  VoiceCloudTtsProvider, VoiceCloudSttProvider, LocalAsrModelId, LocalTtsModelId, LocalTtsSpeakerId, VoiceConfigPatch, VoiceConfigView, VoiceSttMode, VoiceTtsMode, WakeWordPhrase,
} from "../../packages/contracts/src/phase3.ts";
import { normalizeVoiceHotkeyShortcut } from "../../packages/contracts/src/voice-hotkey.ts";
import { assertWriter, createSecretBox, verifyChain, type Writer } from "../../packages/platform/src/index.ts";
import { endpoint, type Runtime } from "../../packages/runtime/src/index.ts";

import { modelId, name } from "../../packages/runtime/src/guard.ts";
import { sttDefaults, ttsDefaults } from "./voice-cloud-providers.ts";
import { diagnoseVoiceControlModel } from "./voice-mode-runner.ts";

import type { LocalTtsService } from "./local-tts.ts";
import type { LocalKwsService } from "./local-kws.ts";

export const VOICE_NAME_RE = /^[A-Za-z0-9 _()-]{1,48}$/;
const validPreset = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9_-]{1,64}$/.test(id);
const CLOUD_VOICE_RE = /^[A-Za-z0-9 _()./:@-]{1,128}$/;

function voicePattern(mode: VoiceTtsMode) {
  return mode === "openai_compat" ? CLOUD_VOICE_RE : VOICE_NAME_RE;
}

function validMode(value: unknown): value is VoiceTtsMode {
  return value === "off" || value === "macos_say" || value === "win_sapi" || value === "openai_compat" || value === "local_onnx";
}

function validModel(value: unknown): value is LocalTtsModelId {
  return value === "melo-zh-en" || value === "kokoro-zh-v1_1";
}

function validSpeaker(value: unknown): value is LocalTtsSpeakerId {
  return value === "zf_001" || value === "zf_002" || value === "zf_078" || value === "zm_009" || value === "zm_052";
}

function validSpeed(value: unknown): value is number {
  return typeof value === "number" && value >= 0.5 && value <= 2;
}

function validPhrase(value: unknown): value is WakeWordPhrase {
  return value === "nihao_paisi" || value === "hai_paisi";
}

const ttsProviders: readonly VoiceCloudTtsProvider[] = ["openai_compat", "volcengine", "minimax", "dashscope", "fish_audio", "elevenlabs", "azure"];
const sttProviders: readonly VoiceCloudSttProvider[] = ["openai_compat", "volcengine", "dashscope", "deepgram", "azure", "elevenlabs"];
export type StoredVoiceConfig = {
  ttsProvider: VoiceCloudTtsProvider;
  sttProvider: VoiceCloudSttProvider;
  ttsAppId: string | null;
  sttAppId: string | null;
  ttsRegion: string | null;
  sttRegion: string | null;
  sttPresetId: string | null;
  sttEndpoint: string | null;
  enabled: boolean;
  ttsMode: VoiceTtsMode;
  ttsVoice: string;
  localTtsModel: LocalTtsModelId;
  localTtsSpeaker: LocalTtsSpeakerId;
  localTtsSpeed: number;
  ttsPresetId: string | null;
  wakeWordEnabled: boolean;
  wakeWordPhrase: WakeWordPhrase;
  hotkeyEnabled: boolean;
  hotkeyShortcut: string | null;
  sttMode: VoiceSttMode;
  localAsrModel: LocalAsrModelId;
  localLocale: "zh-CN" | "en-US";
  endpoint: string;
  ttsModel: string;
  sttModel: string;
  proxyId: string | null;
  controlModel: ModelRef | null;
};

function defaultConfig(platform: NodeJS.Platform): StoredVoiceConfig {
  return {
    enabled: false,
    ttsProvider: "openai_compat", ttsAppId: null, ttsRegion: null,
    sttProvider: "openai_compat", sttAppId: null, sttRegion: null, sttPresetId: null, sttEndpoint: null,
    ttsMode: platform === "win32" ? "win_sapi" : platform === "darwin" ? "macos_say" : "off",
    ttsVoice: platform === "win32" ? "Huihui" : "Tingting",
    localTtsModel: "melo-zh-en",
    localTtsSpeaker: "zf_078",
    localTtsSpeed: 1,
    ttsPresetId: null,
    wakeWordEnabled: false,
    wakeWordPhrase: "nihao_paisi",
    hotkeyEnabled: true,
    hotkeyShortcut: null,
    sttMode: "off",
    localAsrModel: "sensevoice-small",
    localLocale: "zh-CN",
    endpoint: "https://api.openai.com/v1",
    ttsModel: "tts-1",
    sttModel: "whisper-1",
    proxyId: null,
    controlModel: null,
  };
}

export function cloudSttRoute(cfg: Pick<VoiceConfigView, "sttEndpoint" | "endpoint" | "ttsMode" | "sttProvider">) {
  const url = endpoint(cfg.sttEndpoint ?? cfg.endpoint);
  const shared = cfg.sttEndpoint === null || url.origin === endpoint(cfg.endpoint).origin ||
    (cfg.ttsMode !== "openai_compat" && cfg.sttProvider === "openai_compat");
  return { url, shared };
}

export function hasCloudSttCredential(cfg: VoiceConfigView): boolean {
  const { url, shared } = cloudSttRoute(cfg);
  return !!cfg.hasSttApiKey || (shared && cfg.hasApiKey) || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

function cloudFields(next: StoredVoiceConfig, patch: VoiceConfigPatch) {
  if (patch.ttsProvider !== undefined) {
    if (!ttsProviders.includes(patch.ttsProvider)) throw new CompanyError("bad_request", "Invalid ttsProvider");
    next.ttsProvider = patch.ttsProvider;
  }
  if (patch.sttProvider !== undefined) {
    if (!sttProviders.includes(patch.sttProvider)) throw new CompanyError("bad_request", "Invalid sttProvider");
    next.sttProvider = patch.sttProvider;
  }
  for (const key of ["ttsAppId", "sttAppId", "ttsRegion", "sttRegion", "sttPresetId", "sttEndpoint"] as const) {
    const raw = patch[key];
    if (raw === undefined) continue;
    if (raw === null || raw === "") { next[key] = null; continue; }
    if (typeof raw !== "string") throw new CompanyError("bad_request", `Invalid ${key}`);
    if (key === "sttEndpoint") { next[key] = endpoint(raw.trim()).href.replace(/\/+$/, ""); continue; }
    const region = key.endsWith("Region");
    const value = region ? raw.trim().toLowerCase() : raw;
    if (!(region ? /^[a-z0-9-]{2,32}$/.test(value) : key === "sttPresetId" ? validPreset(value) : /^[A-Za-z0-9._-]{1,128}$/.test(value))) {
      throw new CompanyError("bad_request", `Invalid ${key}`);
    }
    next[key] = value;
  }
  return next;
}

function parseControlModel(value: unknown): ModelRef | null {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== 2 || !Object.hasOwn(value, "provider") || !Object.hasOwn(value, "model") ||
      !("provider" in value) || !("model" in value)) return null;
  try { return Object.freeze({ provider: name(value.provider), model: modelId(value.model) }); }
  catch { return null; }
}

function validateModelName(value: unknown): string {
  if (typeof value !== "string") throw new CompanyError("bad_request", "Invalid model name");
  const clean = value.trim();
  if (!clean || clean.length > 128 || /[\s\u0000-\u001f\u007f]/.test(clean)) {
    throw new CompanyError("bad_request", "Invalid model name");
  }
  return clean;
}

export type VoiceConfigDeps = Readonly<{
  platform?: NodeJS.Platform;
  localTts?: LocalTtsService;
  localKws?: LocalKwsService;
  localAsr?: import("./local-asr.ts").LocalAsrService;
  allowedModels?: () => readonly ModelRef[];
  frontPick?: () => ModelPick;
  chatRoutes?: () => ChatRoutesView;
}>;

export function createVoiceConfig(writer: Writer, runtime: Runtime, deps: VoiceConfigDeps) {
  const secrets = createSecretBox(writer, "voice");
  const platform = deps.platform ?? process.platform;
  function configPath(): string {
    assertWriter(writer);
    return join(writer.root, "voice-config.json");
  }

  function loadConfig(): StoredVoiceConfig {
    const path = configPath();
    const base = defaultConfig(platform);
    if (!existsSync(path)) return base;
    verifyChain(path);
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 65_536) {
      throw new CompanyError("integrity_error", "Invalid voice config");
    }
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return base;
    const raw = parsed as Partial<StoredVoiceConfig>;
    const ttsMode = validMode(raw.ttsMode) ? raw.ttsMode : base.ttsMode;
    // Validate persisted fields independently: one unknown value must not discard valid neighbours.
    for (const field of ["ttsProvider", "sttProvider", "ttsAppId", "sttAppId", "ttsRegion", "sttRegion", "sttPresetId", "sttEndpoint"] as const) {
      try { cloudFields(base, { [field]: raw[field] }); }
      catch { /* Keep the default for this field only. Writes still validate the entire patch. */ }
    }
    return {
      ...base,
      enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
      ttsMode,
      ttsVoice: typeof raw.ttsVoice === "string" && voicePattern(ttsMode).test(raw.ttsVoice) ? raw.ttsVoice : base.ttsVoice,
      localTtsModel: validModel(raw.localTtsModel) ? raw.localTtsModel : base.localTtsModel,
      localTtsSpeaker: validSpeaker(raw.localTtsSpeaker) ? raw.localTtsSpeaker : base.localTtsSpeaker,
      localTtsSpeed: validSpeed(raw.localTtsSpeed) ? raw.localTtsSpeed : base.localTtsSpeed,
      ttsPresetId: validPreset(raw.ttsPresetId) ? raw.ttsPresetId : null,
      wakeWordEnabled: typeof raw.wakeWordEnabled === "boolean" ? raw.wakeWordEnabled : base.wakeWordEnabled,
      wakeWordPhrase: validPhrase(raw.wakeWordPhrase) ? raw.wakeWordPhrase : base.wakeWordPhrase,
      hotkeyEnabled: typeof raw.hotkeyEnabled === "boolean" ? raw.hotkeyEnabled : base.hotkeyEnabled,
      hotkeyShortcut: typeof raw.hotkeyShortcut === "string" ? normalizeVoiceHotkeyShortcut(raw.hotkeyShortcut, platform) : null,
      sttMode: raw.sttMode === "off" || raw.sttMode === "openai_compat" || raw.sttMode === "local_streaming" || raw.sttMode === "local_onnx" ? raw.sttMode : base.sttMode,
      localAsrModel: raw.localAsrModel === "paraformer-zh" || raw.localAsrModel === "sensevoice-small" ? raw.localAsrModel : base.localAsrModel,
      localLocale: raw.localLocale === "en-US" ? "en-US" : base.localLocale,
      endpoint: typeof raw.endpoint === "string" && raw.endpoint.trim() ? raw.endpoint.trim() : base.endpoint,
      ttsModel: typeof raw.ttsModel === "string" && raw.ttsModel.trim() ? raw.ttsModel.trim() : base.ttsModel,
      sttModel: typeof raw.sttModel === "string" && raw.sttModel.trim() ? raw.sttModel.trim() : base.sttModel,
      controlModel: parseControlModel(raw.controlModel),
      proxyId: typeof raw.proxyId === "string" && raw.proxyId.trim() ? raw.proxyId.trim() : null,
    };
  }

  function saveConfig(cfg: StoredVoiceConfig): void {
    const path = configPath();
    verifyChain(path);
    if (existsSync(path)) {
      const st = lstatSync(path);
      if (st.isSymbolicLink() || !st.isFile()) throw new CompanyError("integrity_error", "Invalid voice config path");
    }
    const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    verifyChain(tmp);
    const json = JSON.stringify(cfg, null, 2);
    if (Buffer.byteLength(json) > 65_536) throw new CompanyError("bad_request", "Voice config too large");
    writeFileSync(tmp, json, { mode: 0o600 });
    try { renameSync(tmp, path); }
    catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  async function getConfig(signal?: AbortSignal): Promise<VoiceConfigView> {
    const cfg = loadConfig();
    const hasSttApiKey = Boolean(await secrets.get("sttApiKey", signal));
    const hasApiKey = Boolean(await secrets.get("apiKey", signal));
    let routes: ChatRoutesView | undefined, frontPick: ModelPick | null = null, allowed: readonly ModelRef[] | undefined;
    try {
      routes = deps.chatRoutes?.();
      allowed = deps.allowedModels?.();
      frontPick = routes?.effective.front ?? deps.frontPick?.() ?? null;
    } catch (error) {
      // The voice settings remain readable before a company is initialized.
      if (!(error instanceof CompanyError) || error.code !== "not_found") throw error;
      allowed = [];
    }
    const normalized = deps.chatRoutes ? { voiceFast: routes?.voiceFast ?? null, voiceSlow: routes?.voiceSlow ?? null } : undefined;
    const { status } = diagnoseVoiceControlModel(runtime, frontPick, cfg.controlModel, allowed, normalized);
    return Object.freeze({ ...cfg, hasApiKey, hasSttApiKey, controlModelStatus: Object.freeze(status),
      ...(deps.localAsr ? { localAsrStatus: deps.localAsr.status() } : {}),
      ...(deps.localTts ? { localTtsStatus: deps.localTts.status() } : {}),
      ...(deps.localKws ? { localKwsStatus: deps.localKws.status() } : {}) });
  }

  async function setConfig(patch: VoiceConfigPatch, signal?: AbortSignal): Promise<VoiceConfigView> {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new CompanyError("bad_request", "Invalid voice patch");
    }
    const current = loadConfig();
    const next = cloudFields({ ...current }, patch);
    // Replace inherited defaults on a route change, never an explicit selection in the patch.
    if (next.ttsProvider !== current.ttsProvider) {
      const [model, voice] = ttsDefaults[next.ttsProvider];
      const [oldModel, oldVoice] = ttsDefaults[current.ttsProvider];
      if (model && current.ttsModel === oldModel) next.ttsModel = model;
      if (voice && (patch.ttsMode ?? current.ttsMode) === "openai_compat" &&
          (current.ttsVoice === oldVoice || current.ttsVoice === defaultConfig(platform).ttsVoice)) next.ttsVoice = voice;
    }
    if (next.sttProvider !== current.sttProvider && current.sttModel === sttDefaults[current.sttProvider]) {
      next.sttModel = sttDefaults[next.sttProvider] || current.sttModel;
    }
    if (patch.controlModel !== undefined) {
      const model = parseControlModel(patch.controlModel);
      if (patch.controlModel !== null && model === null) {
        const detail = "语音操控模型的格式不正确，请重新选择。";
        throw new CompanyError("bad_request", detail, { userDetail: detail });
      }
      let allowed: readonly ModelRef[] | undefined;
      try { if (model) allowed = deps.allowedModels?.(); }
      catch (error) {
        if (!(error instanceof CompanyError) || error.code !== "not_found") throw error;
        allowed = [];
      }
      if (model && allowed && !allowed.some(m => m.provider === model.provider && m.model === model.model)) {
        const detail = "所选模型不在当前可用模型列表中，请先在「设置 → 模型与连接」启用。";
        throw new CompanyError("bad_request", detail, { userDetail: detail });
      }
      next.controlModel = model;
    }
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== "boolean") throw new CompanyError("bad_request", "Invalid enabled flag");
      next.enabled = patch.enabled;
    }
    if (patch.ttsMode !== undefined) {
      if (!validMode(patch.ttsMode)) {
        throw new CompanyError("bad_request", "Invalid ttsMode");
      }
      next.ttsMode = patch.ttsMode;
      if (!voicePattern(next.ttsMode).test(next.ttsVoice)) next.ttsVoice = defaultConfig(platform).ttsVoice;
    }
    if (patch.ttsVoice !== undefined) {
      if (typeof patch.ttsVoice !== "string" || !voicePattern(next.ttsMode).test(patch.ttsVoice.trim())) {
        throw new CompanyError("bad_request", "Invalid ttsVoice");
      }
      next.ttsVoice = patch.ttsVoice.trim();
    }
    if (patch.localTtsModel !== undefined) {
      if (!validModel(patch.localTtsModel)) throw new CompanyError("bad_request", "Invalid localTtsModel");
      next.localTtsModel = patch.localTtsModel;
    }
    if (patch.localTtsSpeaker !== undefined) {
      if (!validSpeaker(patch.localTtsSpeaker)) throw new CompanyError("bad_request", "Invalid localTtsSpeaker");
      next.localTtsSpeaker = patch.localTtsSpeaker;
    }
    if (patch.localTtsSpeed !== undefined) {
      if (!validSpeed(patch.localTtsSpeed)) throw new CompanyError("bad_request", "Invalid localTtsSpeed");
      next.localTtsSpeed = patch.localTtsSpeed;
    }
    if (patch.ttsPresetId !== undefined) {
      if (patch.ttsPresetId !== null && !validPreset(patch.ttsPresetId)) throw new CompanyError("bad_request", "Invalid ttsPresetId");
      next.ttsPresetId = patch.ttsPresetId;
    }
    if (patch.wakeWordEnabled !== undefined) {
      if (typeof patch.wakeWordEnabled !== "boolean") throw new CompanyError("bad_request", "Invalid wakeWordEnabled");
      next.wakeWordEnabled = patch.wakeWordEnabled;
    }
    if (patch.wakeWordPhrase !== undefined) {
      if (!validPhrase(patch.wakeWordPhrase)) throw new CompanyError("bad_request", "Invalid wakeWordPhrase");
      next.wakeWordPhrase = patch.wakeWordPhrase;
    }
    if (patch.hotkeyEnabled !== undefined) {
      if (typeof patch.hotkeyEnabled !== "boolean") throw new CompanyError("bad_request", "Invalid hotkeyEnabled");
      next.hotkeyEnabled = patch.hotkeyEnabled;
    }
    const { hotkeyShortcut } = patch;
    if (hotkeyShortcut === null || hotkeyShortcut === "") next.hotkeyShortcut = null;
    else if (hotkeyShortcut !== undefined) {
      const shortcut = typeof hotkeyShortcut === "string" ? normalizeVoiceHotkeyShortcut(hotkeyShortcut, platform) : null;
      if (shortcut === null) throw new CompanyError("bad_request", "Invalid hotkeyShortcut", {
        userDetail: "该快捷键不可用或与系统常用键冲突，请换一个组合键（需含修饰键，如 Option+Space 或 Cmd+Shift+V）。",
      });
      next.hotkeyShortcut = shortcut;
    }
    if (patch.localAsrModel !== undefined) {
      if (patch.localAsrModel !== "sensevoice-small" && patch.localAsrModel !== "paraformer-zh") throw new CompanyError("bad_request", "Invalid localAsrModel");
      next.localAsrModel = patch.localAsrModel;
    }
    if (patch.sttMode !== undefined) {
      if (patch.sttMode !== "off" && patch.sttMode !== "openai_compat" && patch.sttMode !== "local_streaming" && patch.sttMode !== "local_onnx") {
        throw new CompanyError("bad_request", "Invalid sttMode");
      }
      next.sttMode = patch.sttMode;
    }
    if (patch.localLocale !== undefined) {
      if (patch.localLocale !== "zh-CN" && patch.localLocale !== "en-US") throw new CompanyError("bad_request", "Invalid localLocale");
      next.localLocale = patch.localLocale;
    }
    if (patch.endpoint !== undefined) {
      if (typeof patch.endpoint !== "string" || !patch.endpoint.trim()) {
        throw new CompanyError("bad_request", "Invalid voice endpoint");
      }
      next.endpoint = endpoint(patch.endpoint.trim()).href.replace(/\/+$/, "");
    }
    if (patch.ttsModel !== undefined) next.ttsModel = validateModelName(patch.ttsModel);
    if (patch.sttModel !== undefined) next.sttModel = validateModelName(patch.sttModel);
    if (patch.proxyId !== undefined) {
      if (patch.proxyId === null || patch.proxyId === "") next.proxyId = null;
      else if (typeof patch.proxyId === "string") {
        runtime.proxyUrl(patch.proxyId);
        next.proxyId = patch.proxyId;
      } else throw new CompanyError("bad_request", "Invalid proxyId");
    }
    for (const key of ["apiKey", "sttApiKey"] as const) {
      const value = patch[key];
      if (value !== undefined && (typeof value !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(value))) {
        throw new CompanyError("bad_request", `Invalid ${key}`);
      }
    }
    if (patch.clearApiKey === true) await secrets.remove("apiKey", signal);
    else if (patch.apiKey !== undefined) await secrets.set("apiKey", patch.apiKey, signal);
    if (patch.clearSttApiKey === true) await secrets.remove("sttApiKey", signal);
    else if (patch.sttApiKey !== undefined) await secrets.set("sttApiKey", patch.sttApiKey, signal);
    saveConfig(next);
    return getConfig(signal);
  }

  return { loadConfig, getConfig, setConfig, secrets };
}

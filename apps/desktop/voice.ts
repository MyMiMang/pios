import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { CompanyError } from "../../packages/company/src/index.ts";
import type {
  VoiceConfigPatch, VoiceConfigView, VoiceSpeakResult, VoiceSttMode, VoiceTranscribeResult, VoiceTtsMode,
} from "../../packages/contracts/src/phase3.ts";
import { assertWriter, createSecretBox, verifyChain, type Writer } from "../../packages/platform/src/index.ts";
import { endpoint, resourceRequest, RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";

const VOICE_NAME_RE = /^[A-Za-z0-9 _()-]{1,48}$/;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const MAX_SPEAK_CHARS = 2000;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_AUDIO_B64 = Math.ceil(MAX_AUDIO_BYTES / 3) * 4 + 1024;
const MAX_JSON_BYTES = 1_048_576;

const AUDIO_EXT_BY_MIME: Readonly<Record<string, string>> = {
  "audio/webm": "webm",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
};

type StoredVoiceConfig = {
  enabled: boolean;
  ttsMode: VoiceTtsMode;
  ttsVoice: string;
  sttMode: VoiceSttMode;
  endpoint: string;
  ttsModel: string;
  sttModel: string;
  proxyId: string | null;
};

function defaultConfig(): StoredVoiceConfig {
  return {
    enabled: false,
    ttsMode: process.platform === "darwin" ? "macos_say" : "off",
    ttsVoice: "Ting-Ting",
    sttMode: "off",
    endpoint: "https://api.openai.com/v1",
    ttsModel: "tts-1",
    sttModel: "whisper-1",
    proxyId: null,
  };
}

async function readBounded(res: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of res) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      res.destroy();
      throw new RuntimeError("response_too_large", "provider_rejected");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

function buildMultipart(boundary: string, audio: Buffer, ext: string, mime: string, model: string): Buffer {
  const head = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="model"\r\n\r\n${model}\r\n` +
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="audio.${ext}"\r\n` +
    `Content-Type: ${mime}\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return Buffer.concat([head, audio, tail]);
}

function validateModelName(value: unknown): string {
  if (typeof value !== "string") throw new CompanyError("bad_request", "Invalid model name");
  const clean = value.trim();
  if (!clean || clean.length > 128 || /[\s\u0000-\u001f\u007f]/.test(clean)) {
    throw new CompanyError("bad_request", "Invalid model name");
  }
  return clean;
}

export function createVoiceService(writer: Writer, runtime: Runtime) {
  const secrets = createSecretBox(writer, "voice");

  function configPath(): string {
    assertWriter(writer);
    return join(writer.root, "voice-config.json");
  }

  function loadConfig(): StoredVoiceConfig {
    const path = configPath();
    if (!existsSync(path)) return defaultConfig();
    verifyChain(path);
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 65_536) {
      throw new CompanyError("integrity_error", "Invalid voice config");
    }
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaultConfig();
    const raw = parsed as Partial<StoredVoiceConfig>;
    const base = defaultConfig();
    return {
      enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
      ttsMode: raw.ttsMode === "off" || raw.ttsMode === "macos_say" || raw.ttsMode === "openai_compat" ? raw.ttsMode : base.ttsMode,
      ttsVoice: typeof raw.ttsVoice === "string" && VOICE_NAME_RE.test(raw.ttsVoice) ? raw.ttsVoice : base.ttsVoice,
      sttMode: raw.sttMode === "off" || raw.sttMode === "openai_compat" ? raw.sttMode : base.sttMode,
      endpoint: typeof raw.endpoint === "string" && raw.endpoint.trim() ? raw.endpoint.trim() : base.endpoint,
      ttsModel: typeof raw.ttsModel === "string" && raw.ttsModel.trim() ? raw.ttsModel.trim() : base.ttsModel,
      sttModel: typeof raw.sttModel === "string" && raw.sttModel.trim() ? raw.sttModel.trim() : base.sttModel,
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
    writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    try { renameSync(tmp, path); }
    catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  async function getConfig(signal?: AbortSignal): Promise<VoiceConfigView> {
    const cfg = loadConfig();
    const hasApiKey = Boolean(await secrets.get("apiKey", signal));
    return Object.freeze({ ...cfg, hasApiKey });
  }

  async function setConfig(patch: VoiceConfigPatch, signal?: AbortSignal): Promise<VoiceConfigView> {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new CompanyError("bad_request", "Invalid voice patch");
    }
    const next = loadConfig();
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== "boolean") throw new CompanyError("bad_request", "Invalid enabled flag");
      next.enabled = patch.enabled;
    }
    if (patch.ttsMode !== undefined) {
      if (patch.ttsMode !== "off" && patch.ttsMode !== "macos_say" && patch.ttsMode !== "openai_compat") {
        throw new CompanyError("bad_request", "Invalid ttsMode");
      }
      next.ttsMode = patch.ttsMode;
    }
    if (patch.ttsVoice !== undefined) {
      if (typeof patch.ttsVoice !== "string" || !VOICE_NAME_RE.test(patch.ttsVoice.trim())) {
        throw new CompanyError("bad_request", "Invalid ttsVoice");
      }
      next.ttsVoice = patch.ttsVoice.trim();
    }
    if (patch.sttMode !== undefined) {
      if (patch.sttMode !== "off" && patch.sttMode !== "openai_compat") {
        throw new CompanyError("bad_request", "Invalid sttMode");
      }
      next.sttMode = patch.sttMode;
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
    if (patch.clearApiKey === true) {
      await secrets.remove("apiKey", signal);
    } else if (patch.apiKey !== undefined) {
      if (typeof patch.apiKey !== "string" || !patch.apiKey.trim() || patch.apiKey.length > 4096 ||
        !/^[\x21-\x7e]+$/.test(patch.apiKey.trim())) {
        throw new CompanyError("bad_request", "Invalid apiKey");
      }
      await secrets.set("apiKey", patch.apiKey.trim(), signal);
    }
    saveConfig(next);
    return getConfig(signal);
  }

  function resolveProxy(proxyId: string | null): URL | null {
    const raw = runtime.proxyUrl(proxyId);
    return raw ? endpoint(raw, true) : null;
  }

  async function speak(rawText: string, parentSignal?: AbortSignal): Promise<VoiceSpeakResult> {
    if (typeof rawText !== "string") throw new CompanyError("bad_request", "Invalid text");
    const text = rawText.replace(CONTROL_RE, " ").trim();
    if (!text || text.length > MAX_SPEAK_CHARS) throw new CompanyError("bad_request", "Text length out of range");
    const cfg = loadConfig();
    if (!cfg.enabled || cfg.ttsMode === "off") throw new CompanyError("conflict", "Voice TTS is disabled");

    const stop = parentSignal
      ? AbortSignal.any([parentSignal, AbortSignal.timeout(25_000)])
      : AbortSignal.timeout(25_000);

    if (cfg.ttsMode === "macos_say") {
      if (process.platform !== "darwin") throw new CompanyError("unsupported_platform", "macos_say requires macOS");
      if (!VOICE_NAME_RE.test(cfg.ttsVoice)) throw new CompanyError("bad_request", "Invalid ttsVoice");
      await new Promise<void>((resolve, reject) => {
        execFile("/usr/bin/say", ["-v", cfg.ttsVoice, "--", text], {
          shell: false, windowsHide: true, timeout: 24_000, signal: stop, maxBuffer: 4096,
        }, err => {
          if (err) reject(stop.aborted ? new RuntimeError("cancelled", "cancelled") : new RuntimeError("voice_failed", "unavailable"));
          else resolve();
        });
      });
      return Object.freeze({ mode: "macos_say", ok: true });
    }

    const url = endpoint(cfg.endpoint.replace(/\/+$/, "") + "/audio/speech");
    const proxy = resolveProxy(cfg.proxyId);
    const apiKey = await secrets.get("apiKey", stop);
    const payload = Buffer.from(JSON.stringify({ model: cfg.ttsModel, input: text, voice: cfg.ttsVoice || "alloy" }), "utf8");
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "audio/mpeg, audio/*, application/octet-stream",
      ...(apiKey ? { Authorization: "Bearer " + apiKey } : {}),
    };
    const res = await resourceRequest(url, proxy, headers, payload, stop, "POST");
    try {
      const code = res.statusCode ?? 0;
      if (code === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
      if (code === 401 || code === 403) throw new RuntimeError("unauthorized", "unauthorized");
      if (code < 200 || code >= 300) throw new RuntimeError("provider_rejected", "provider_rejected");
      const audio = await readBounded(res, MAX_AUDIO_BYTES);
      const rawType = typeof res.headers["content-type"] === "string"
        ? res.headers["content-type"].split(";", 1)[0]!.trim().toLowerCase()
        : "audio/mpeg";
      return Object.freeze({
        mode: "openai_compat",
        ok: true,
        audioBase64: audio.toString("base64"),
        mediaType: rawType || "audio/mpeg",
      });
    } finally {
      res.destroy();
    }
  }

  async function transcribe(audioBase64: string, mediaType: string, parentSignal?: AbortSignal): Promise<VoiceTranscribeResult> {
    if (typeof audioBase64 !== "string" || typeof mediaType !== "string") {
      throw new CompanyError("bad_request", "Invalid transcribe arguments");
    }
    const baseMime = mediaType.split(";", 1)[0]!.trim().toLowerCase();
    const ext = AUDIO_EXT_BY_MIME[baseMime];
    if (!ext) throw new CompanyError("bad_request", "Unsupported audio mediaType");
    const clean = audioBase64.replace(/\s+/g, "");
    if (!clean || clean.length > MAX_AUDIO_B64) throw new CompanyError("bad_request", "Audio payload too large");
    const bytes = Buffer.from(clean, "base64");
    if (!bytes.byteLength || bytes.byteLength > MAX_AUDIO_BYTES || bytes.toString("base64") !== clean) {
      throw new CompanyError("bad_request", "Invalid audio base64");
    }
    const cfg = loadConfig();
    if (!cfg.enabled || cfg.sttMode !== "openai_compat") throw new CompanyError("conflict", "Voice STT is disabled");

    const stop = parentSignal
      ? AbortSignal.any([parentSignal, AbortSignal.timeout(25_000)])
      : AbortSignal.timeout(25_000);
    const url = endpoint(cfg.endpoint.replace(/\/+$/, "") + "/audio/transcriptions");
    const proxy = resolveProxy(cfg.proxyId);
    const apiKey = await secrets.get("apiKey", stop);
    const boundary = "----PiOSVoice" + randomBytes(12).toString("hex");
    const body = buildMultipart(boundary, bytes, ext, baseMime, cfg.sttModel);
    const headers: Record<string, string> = {
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
      Accept: "application/json",
      ...(apiKey ? { Authorization: "Bearer " + apiKey } : {}),
    };
    const res = await resourceRequest(url, proxy, headers, body, stop, "POST");
    try {
      const code = res.statusCode ?? 0;
      if (code === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
      if (code === 401 || code === 403) throw new RuntimeError("unauthorized", "unauthorized");
      if (code < 200 || code >= 300) throw new RuntimeError("provider_rejected", "provider_rejected");
      const raw = await readBounded(res, MAX_JSON_BYTES);
      const parsed: unknown = JSON.parse(raw.toString("utf8"));
      if (!parsed || typeof parsed !== "object" || !("text" in parsed) || typeof parsed.text !== "string") {
        throw new RuntimeError("invalid_transcription", "provider_rejected");
      }
      return Object.freeze({ text: parsed.text.trim(), model: cfg.sttModel });
    } finally {
      res.destroy();
    }
  }

  return Object.freeze({ getConfig, setConfig, speak, transcribe });
}
export type VoiceService = ReturnType<typeof createVoiceService>;

import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { ChatRoutesView } from "../../packages/contracts/src/coordination.ts";
import type { ModelPick, ModelRef } from "../../packages/contracts/src/organization.ts";
import type {
  LocalAsrModelId, VoiceConfigPatch, VoiceConfigView, VoiceSpeakResult, VoiceSttMode, VoiceTranscribeResult, VoiceTtsMode,
} from "../../packages/contracts/src/phase3.ts";
import { assertWriter, createSecretBox, verifyChain, type Writer } from "../../packages/platform/src/index.ts";
import { endpoint, resourceRequest, RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";

import { modelId, name } from "../../packages/runtime/src/guard.ts";
import { diagnoseVoiceControlModel } from "./voice-mode-runner.ts";
import { sayProcess, sayTimeoutMs, spawnWinSapi, type SayProcess } from "./voice-win32-tts.ts";
export { sayTimeoutMs as macosSayTimeoutMs, type SayProcess };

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
    ttsMode: platform === "win32" ? "win_sapi" : platform === "darwin" ? "macos_say" : "off",
    ttsVoice: platform === "win32" ? "Huihui" : "Tingting",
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

function parseControlModel(value: unknown): ModelRef | null {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== 2 || !Object.hasOwn(value, "provider") || !Object.hasOwn(value, "model") ||
      !("provider" in value) || !("model" in value)) return null;
  try { return Object.freeze({ provider: name(value.provider), model: modelId(value.model) }); }
  catch { return null; }
}

export type MacosVoice = Readonly<{ name: string; locale: string }>;

export function parseMacosVoices(stdout: string): readonly MacosVoice[] {
  const result: MacosVoice[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^(.+?)\s+([a-z]{2,3}_[A-Z]{2})\s+#/.exec(line);
    if (!match) continue;
    const name = match[1]!.trim();
    const locale = match[2]!.trim();
    if (name && VOICE_NAME_RE.test(name)) result.push(Object.freeze({ name, locale }));
  }
  return Object.freeze(result);
}

function normalizeVoiceKey(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, "");
}

export function pickMacosVoice(requested: string, voices: readonly MacosVoice[]): string | null {
  if (!voices.length) return null;
  const exact = voices.find(v => v.name === requested);
  if (exact) return exact.name;
  const reqNorm = normalizeVoiceKey(requested);
  const folded = voices.find(v => normalizeVoiceKey(v.name) === reqNorm);
  if (folded) return folded.name;
  const tingting = voices.find(v => normalizeVoiceKey(v.name) === "tingting");
  if (tingting) return tingting.name;
  const zhSimple = voices.find(v => v.locale === "zh_CN" && !v.name.includes("("));
  if (zhSimple) return zhSimple.name;
  const zhAny = voices.find(v => v.locale === "zh_CN");
  if (zhAny) return zhAny.name;
  return null;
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

export type VoiceMacosDeps = Readonly<{
  platform?: NodeJS.Platform;
  loadVoices?: () => Promise<readonly MacosVoice[]>;
  spawnSay?: (args: readonly string[]) => SayProcess;
  spawnWinSapi?: (text: string, voice: string) => SayProcess;
}>;

type VoiceServiceOptions = VoiceMacosDeps & Readonly<{
  localAsr?: import("./local-asr.ts").LocalAsrService;
  allowedModels?: () => readonly ModelRef[];
  frontPick?: () => ModelPick;
  chatRoutes?: () => ChatRoutesView;
}>;

export function createVoiceService(writer: Writer, runtime: Runtime, deps: VoiceServiceOptions = {}) {
  const secrets = createSecretBox(writer, "voice");
  const platform = deps.platform ?? process.platform;
  let cachedVoices: readonly MacosVoice[] | null = null;
  let inflightVoices: Promise<readonly MacosVoice[]> | null = null;
  let speakGen = 0;
  let pendingMacosSpeaks = 0;
  const pendingCancels = new Set<() => void>();
  let activeSay: { child: SayProcess; stop: () => void } | null = null;

  function loadMacosVoices(): Promise<readonly MacosVoice[]> {
    if (cachedVoices) return Promise.resolve(cachedVoices);
    if (inflightVoices) return inflightVoices;
    const loader = deps.loadVoices ?? (() => new Promise<readonly MacosVoice[]>(resolve => {
      execFile("/usr/bin/say", ["-v", "?"], {
        shell: false, windowsHide: true, timeout: 5_000, maxBuffer: 256 * 1024,
      }, (err, stdout) => {
        if (err || typeof stdout !== "string") resolve([]);
        else resolve(parseMacosVoices(stdout));
      });
    }));
    inflightVoices = loader().then(
      list => {
        inflightVoices = null;
        if (list.length > 0) cachedVoices = list;
        return list;
      },
      () => {
        inflightVoices = null;
        return [];
      },
    );
    return inflightVoices;
  }

  function stop(): Readonly<{ stopped: boolean }> {
    speakGen += 1;
    const had = Boolean(activeSay) || pendingMacosSpeaks > 0;
    const cancels = [...pendingCancels];
    pendingCancels.clear();
    for (const cancel of cancels) cancel();
    if (activeSay) {
      const current = activeSay;
      activeSay = null;
      current.stop();
    }
    return Object.freeze({ stopped: had });
  }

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
    return {
      enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
      ttsMode: raw.ttsMode === "off" || raw.ttsMode === "macos_say" || raw.ttsMode === "win_sapi" || raw.ttsMode === "openai_compat" ? raw.ttsMode : base.ttsMode,
      ttsVoice: typeof raw.ttsVoice === "string" && VOICE_NAME_RE.test(raw.ttsVoice) ? raw.ttsVoice : base.ttsVoice,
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
    return Object.freeze({ ...cfg, hasApiKey, controlModelStatus: Object.freeze(status),
      ...(deps.localAsr ? { localAsrStatus: deps.localAsr.status() } : {}) });
  }

  async function setConfig(patch: VoiceConfigPatch, signal?: AbortSignal): Promise<VoiceConfigView> {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new CompanyError("bad_request", "Invalid voice patch");
    }
    const next = loadConfig();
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
      if (patch.ttsMode !== "off" && patch.ttsMode !== "macos_say" && patch.ttsMode !== "win_sapi" && patch.ttsMode !== "openai_compat") {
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

  async function speak(rawText: string, parentSignal?: AbortSignal, localNotice = false): Promise<VoiceSpeakResult> {
    if (typeof rawText !== "string") throw new CompanyError("bad_request", "Invalid text");
    const text = rawText.replace(CONTROL_RE, " ").trim();
    if (!text || text.length > MAX_SPEAK_CHARS) throw new CompanyError("bad_request", "Text length out of range");
    const cfg = loadConfig();
    if (!cfg.enabled || cfg.ttsMode === "off") throw new CompanyError("conflict", "Voice TTS is disabled");

    const windows = cfg.ttsMode === "win_sapi" || (localNotice && platform === "win32");
    if (windows || cfg.ttsMode === "macos_say" || localNotice) {
      if (windows && platform !== "win32") throw new CompanyError("unsupported_platform", "win_sapi requires Windows");
      if (!windows && platform !== "darwin") throw new CompanyError("unsupported_platform", "macos_say requires macOS");
      if (!VOICE_NAME_RE.test(cfg.ttsVoice)) throw new CompanyError("bad_request", "Invalid ttsVoice");
      if (parentSignal?.aborted) throw new RuntimeError("cancelled", "cancelled");
      stop();
      if (windows) {
        await play(() => (deps.spawnWinSapi ?? spawnWinSapi)(text, localNotice ? "Huihui" : cfg.ttsVoice));
        return Object.freeze({ mode: "win_sapi", ok: true });
      }
      const myGen = speakGen;
      const voices = await pendingVoices(myGen);
      if (parentSignal?.aborted || myGen !== speakGen) throw new RuntimeError("cancelled", "cancelled");
      const chosen = pickMacosVoice(localNotice ? "Tingting" : cfg.ttsVoice, voices);
      const args = chosen ? ["-v", chosen, "--", text] : ["--", text];
      const spawnSay = deps.spawnSay ?? ((argv: readonly string[]) =>
        sayProcess(spawn("/usr/bin/say", argv, { shell: false, windowsHide: true, stdio: "ignore" })));
      await play(() => spawnSay(args));
      return Object.freeze({ mode: "macos_say", ok: true });
    }

    async function pendingVoices(myGen: number) {
      let counted = true;
      pendingMacosSpeaks += 1;
      const releasePending = () => {
        if (!counted) return;
        counted = false;
        pendingMacosSpeaks -= 1;
      };
      try {
        return await new Promise<readonly MacosVoice[]>((resolve, reject) => {
          let done = false;
          const cancel = () => {
            if (done) return;
            done = true;
            pendingCancels.delete(cancel);
            parentSignal?.removeEventListener("abort", cancel);
            releasePending();
            reject(new RuntimeError("cancelled", "cancelled"));
          };
          pendingCancels.add(cancel);
          parentSignal?.addEventListener("abort", cancel, { once: true });
          if (parentSignal?.aborted || myGen !== speakGen) {
            cancel();
            return;
          }
          void loadMacosVoices().then(
            list => {
              if (done) return;
              done = true;
              pendingCancels.delete(cancel);
              parentSignal?.removeEventListener("abort", cancel);
              resolve(list);
            },
            () => {
              if (done) return;
              done = true;
              pendingCancels.delete(cancel);
              parentSignal?.removeEventListener("abort", cancel);
              resolve([]);
            },
          );
        });
      } finally {
        releasePending();
      }
    }

    function play(start: () => SayProcess) {
      const timeoutMs = sayTimeoutMs(text.length);
      return new Promise<void>((resolve, reject) => {
        let settled = false;
        let stoppedByUser = false;
        let timedOut = false;
        let killTimer: ReturnType<typeof setTimeout> | null = null;
        const child = start();
        const terminate = () => {
          try { if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM"); } catch { /* ignore */ }
          if (!killTimer) {
            killTimer = setTimeout(() => {
              try { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); } catch { /* ignore */ }
            }, 300);
            killTimer.unref();
          }
        };
        const onParentAbort = () => terminate();
        const timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
        timer.unref();
        parentSignal?.addEventListener("abort", onParentAbort, { once: true });
        const entry = { child, stop: () => { stoppedByUser = true; terminate(); } };
        activeSay = entry;
        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (killTimer) clearTimeout(killTimer);
          parentSignal?.removeEventListener("abort", onParentAbort);
          if (activeSay === entry) activeSay = null;
          if (err) reject(err);
          else resolve();
        };
        child.onError(() => finish(new RuntimeError("voice_failed", "unavailable")));
        child.onClose(code => {
          if (stoppedByUser || parentSignal?.aborted) finish(new RuntimeError("cancelled", "cancelled"));
          else if (timedOut) finish(new RuntimeError("voice_timeout", "unavailable"));
          else if (code !== 0) finish(new RuntimeError("voice_failed", "unavailable"));
          else finish();
        });
      });
    }

    const reqStop = parentSignal
      ? AbortSignal.any([parentSignal, AbortSignal.timeout(30_000)])
      : AbortSignal.timeout(30_000);
    const url = endpoint(cfg.endpoint.replace(/\/+$/, "") + "/audio/speech");
    const proxy = resolveProxy(cfg.proxyId);
    stop();
    const apiKey = await secrets.get("apiKey", reqStop);
    const payload = Buffer.from(JSON.stringify({ model: cfg.ttsModel, input: text, voice: cfg.ttsVoice || "alloy" }), "utf8");
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "audio/mpeg, audio/*, application/octet-stream",
      ...(apiKey ? { Authorization: "Bearer " + apiKey } : {}),
    };
    const res = await resourceRequest(url, proxy, headers, payload, reqStop, "POST");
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

  async function transcribe(audioBase64: string, mediaType: string, parentSignal?: AbortSignal, expectedStt?: string): Promise<VoiceTranscribeResult> {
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
    if (!cfg.enabled) {
      const detail = "语音总开关未开启，请先在语音设置中开启。";
      throw new CompanyError("conflict", detail, { userDetail: detail });
    }
    if (expectedStt && cfg.sttMode !== expectedStt) throw new CompanyError("conflict", "识别方式已改变，请重新开始通话。");
    if (cfg.sttMode === "local_streaming") {
      const detail = "当前已设为本地流式识别，不走云端转写接口；请直接使用本机流式语音或在语音设置中改回自定义接口。";
      throw new CompanyError("conflict", detail, { userDetail: detail });
    }
    if (cfg.sttMode !== "openai_compat" && cfg.sttMode !== "local_onnx") {
      const detail = "语音识别未开启，请在语音设置中开启并配置识别服务。";
      throw new CompanyError("conflict", detail, { userDetail: detail });
    }

    const stop = parentSignal
      ? AbortSignal.any([parentSignal, AbortSignal.timeout(25_000)])
      : AbortSignal.timeout(25_000);
    if (cfg.sttMode === "local_onnx") {
      if (!deps.localAsr) throw new CompanyError("not_installed", "本地高精度语音模型尚未下载，请先在语音设置中一键下载。");
      return deps.localAsr.transcribeWav(bytes, baseMime, cfg.localAsrModel, stop);
    }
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

  return Object.freeze({ getConfig, setConfig, getControlModel: () => loadConfig().controlModel, speak, stop, transcribe });
}
export type VoiceService = ReturnType<typeof createVoiceService>;

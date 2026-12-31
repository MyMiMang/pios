import { execFile, spawn } from "node:child_process";
import { MAX_AUDIO_BYTES, speakCloudTts, transcribeCloudStt } from "./voice-cloud-providers.ts";
import { CompanyError } from "../../packages/company/src/index.ts";
import type { VoiceSpeakResult, VoiceTranscribeResult } from "../../packages/contracts/src/phase3.ts";
import type { Writer } from "../../packages/platform/src/index.ts";
import { endpoint, RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";

import { cloudSttRoute, createVoiceConfig, VOICE_NAME_RE, type VoiceConfigDeps } from "./voice-config.ts";
import { cleanAsrText } from "./voice-asr-clean.ts";
import { sayProcess, sayTimeoutMs, spawnWinSapi, type SayProcess } from "./voice-win32-tts.ts";
export { sayTimeoutMs as macosSayTimeoutMs, type SayProcess };

const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const MAX_SPEAK_CHARS = 2000;
const MAX_AUDIO_B64 = Math.ceil(MAX_AUDIO_BYTES / 3) * 4 + 1024;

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

export type VoiceMacosDeps = Readonly<{
  platform?: NodeJS.Platform;
  loadVoices?: () => Promise<readonly MacosVoice[]>;
  spawnSay?: (args: readonly string[]) => SayProcess;
  spawnWinSapi?: (text: string, voice: string) => SayProcess;
}>;

type VoiceServiceOptions = VoiceMacosDeps & VoiceConfigDeps;

export function createVoiceService(writer: Writer, runtime: Runtime, deps: VoiceServiceOptions = {}) {
  const { loadConfig, getConfig, setConfig, secrets } = createVoiceConfig(writer, runtime, deps);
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
    const had = Boolean(activeSay) || pendingMacosSpeaks > 0 || pendingCancels.size > 0;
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
      if (!localNotice && !VOICE_NAME_RE.test(cfg.ttsVoice)) throw new CompanyError("bad_request", "Invalid ttsVoice");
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

    if (cfg.ttsMode === "local_onnx") {
      stop();
      if (parentSignal?.aborted) throw new RuntimeError("cancelled", "cancelled");
      const service = deps.localTts;
      if (!service) throw new CompanyError("not_installed", "本地离线神经语音模型尚未下载，请先在语音设置中一键下载。");
      const controller = new AbortController();
      const cancel = () => controller.abort();
      pendingCancels.add(cancel);
      parentSignal?.addEventListener("abort", cancel, { once: true });
      try {
        const cancelled = new Promise<never>((_, reject) => {
          controller.signal.addEventListener("abort", () => reject(new RuntimeError("cancelled", "cancelled")), { once: true });
        });
        const audio = await Promise.race([cancelled, service.synthesizeWav(text, {
          model: cfg.localTtsModel, speaker: cfg.localTtsSpeaker, speed: cfg.localTtsSpeed,
        }, controller.signal)]);
        if (controller.signal.aborted) throw new RuntimeError("cancelled", "cancelled");
        return Object.freeze({ mode: "local_onnx", ok: true, audioBase64: audio.toString("base64"), mediaType: "audio/wav" });
      } finally {
        pendingCancels.delete(cancel);
        parentSignal?.removeEventListener("abort", cancel);
      }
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
    const proxy = resolveProxy(cfg.proxyId);
    stop();
    return speakCloudTts(cfg, text, await secrets.get("apiKey", reqStop), proxy, reqStop);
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
      const result = await deps.localAsr.transcribeWav(bytes, baseMime, cfg.localAsrModel, stop);
      return { ...result, text: cleanAsrText(result.text) };
    }
    const { url, shared } = cloudSttRoute(cfg);
    const key = await secrets.get("sttApiKey", stop) || (shared ? await secrets.get("apiKey", stop) : null);
    const same = cfg.sttProvider === cfg.ttsProvider;
    const result = await transcribeCloudStt({ ...cfg, sttAppId: cfg.sttAppId ?? (same ? cfg.ttsAppId : null),
      sttRegion: cfg.sttRegion ?? (same ? cfg.ttsRegion : null) }, url, { bytes, baseMime, ext }, key, resolveProxy(cfg.proxyId), stop);
    return { ...result, text: cleanAsrText(result.text) };
  }

  return Object.freeze({ getConfig, setConfig, getControlModel: () => loadConfig().controlModel, speak, stop, transcribe });
}
export type VoiceService = ReturnType<typeof createVoiceService>;

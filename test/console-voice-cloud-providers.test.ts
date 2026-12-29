import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  VoiceCloudSttProvider, VoiceCloudTtsProvider, VoiceConfigPatch, VoiceConfigView,
} from "@pios/contracts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { createDemoPhase3 } from "../apps/console/src/api/demo-phase3.ts";
import { createHostPhase3 } from "../apps/console/src/api/host-phase3.ts";
import { ConsoleApiError, type CommandErrorContext } from "../apps/console/src/api/ipc-errors.ts";
import type { ConsolePlatform } from "../apps/console/src/api/platform.ts";
import { formatVoiceModeReason, hasConfiguredCloudStt, resolveVoiceReadiness } from "../apps/console/src/api/voice-control.ts";
import { createContinuousMicController } from "../apps/console/src/api/voice-mode-capture.ts";
import type { VoiceLocalBridge } from "../apps/console/src/api/voice-mode-client.ts";
import {
  buildAzureSpeechEndpoint, needsWavCloudStt, VOICE_CLOUD_STT_PROVIDERS,
  VOICE_CLOUD_TTS_PROVIDERS, VOICE_STT_PRESETS, VOICE_TTS_PRESETS,
} from "../apps/console/src/api/voice-tts-presets.ts";
import { classifyTranscribeStopOpts, classifyVoiceStartError } from "../apps/console/src/state/voice-mode-engine-types.ts";

interface MountedSettings {
  readonly html: string;
  readonly hasAttr: (attr: string, val?: string) => boolean;
  readonly alertText: () => string;
  readonly click: (attr: string, val: string) => Promise<boolean>;
  readonly change: (attr: string, value: string) => boolean;
  readonly saveCalls: readonly { readonly patch: VoiceConfigPatch; readonly toast?: string }[];
}
interface CloudHarness {
  readonly mountSettings: (cfg: VoiceConfigView, platform?: ConsolePlatform) => MountedSettings;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const statefulReactId = "\0stateful-react";
const virtualId = "\0console-voice-cloud-harness.tsx";

const statefulReactSource = `
import * as RealReact from "react";
export * from "react";
export default RealReact;
let ctx = null;
export function __setHookCtx(next) { ctx = next; }
function slot() { return ctx.path + "#" + (ctx.cursor++); }
export function useState(init) {
  if (!ctx) return RealReact.useState(init);
  const { states } = ctx;
  const key = slot();
  if (!states.has(key)) states.set(key, typeof init === "function" ? init() : init);
  const set = (next) => {
    const prev = states.get(key);
    states.set(key, typeof next === "function" ? next(prev) : next);
  };
  return [states.get(key), set];
}
export function useRef(init) {
  if (!ctx) return RealReact.useRef(init);
  const key = slot();
  if (!ctx.states.has(key)) ctx.states.set(key, { current: init });
  return ctx.states.get(key);
}
export function useEffect() { if (!ctx) return RealReact.useEffect(...arguments); }
export function useId() { return ctx ? "id-" + slot() : RealReact.useId(); }
export function useCallback(fn) { return ctx ? fn : RealReact.useCallback(fn, arguments[1]); }
export function useMemo(fn) { return ctx ? fn() : RealReact.useMemo(fn, arguments[1]); }
export function useContext(c) { return ctx ? c._currentValue : RealReact.useContext(c); }
`;

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { __setHookCtx } from "${statefulReactId}";
import { VoiceSettingsCard } from "/src/components/VoiceSettingsCard.tsx";

const noop = () => {}, noopAsync = async () => null, FRAG = Symbol.for("react.fragment");
function expand(node, states, path) {
  if (node == null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((c, i) => expand(c, states, path + "[" + i + "]"));
  if (typeof node.type === "function") {
    const prev = { states, path: path + "/" + (node.type.name || "Fn"), cursor: 0 };
    __setHookCtx(prev);
    let rendered;
    try { rendered = node.type(node.props); } finally { __setHookCtx(null); }
    return expand(rendered, states, prev.path);
  }
  if (node.type === FRAG) return expand(node.props?.children, states, path + "/F");
  if (node.props && node.props.children !== undefined) {
    return { ...node, props: { ...node.props, children: expand(node.props.children, states, path + "/" + String(node.type)) } };
  }
  return node;
}
function findNode(node, pred) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const x of node) { const h = findNode(x, pred); if (h) return h; } return null; }
  if (pred(node)) return node;
  return node.props && node.props.children !== undefined ? findNode(node.props.children, pred) : null;
}

export const mountSettings = (cfg, platform = "macos") => {
  const saveCalls = [];
  const phase3 = {
    voiceConfig: cfg, voiceBusyKey: null, speakingId: null,
    localAsrStatus: cfg.localAsrStatus ?? null, localAsrBusy: null,
    localTtsStatus: cfg.localTtsStatus ?? null, localTtsBusy: null,
    localKwsStatus: cfg.localKwsStatus ?? null, localKwsBusy: null,
    refreshVoiceConfig: noopAsync,
    saveVoiceConfig: async (patch, toast) => { saveCalls.push({ patch, toast }); return { ok: true, value: { ...cfg, ...patch } }; },
    speakText: async () => true, stopAudio: noop, transcribeAudio: noopAsync,
    refreshLocalAsrStatus: noopAsync, installLocalAsr: noopAsync, cancelLocalAsr: noopAsync, uninstallLocalAsr: noopAsync, selectLocalAsrModel: async () => true,
    refreshLocalTtsStatus: noopAsync, installLocalTts: noopAsync, cancelLocalTts: noopAsync, uninstallLocalTts: noopAsync, selectLocalTtsModel: async () => true,
    refreshLocalKwsStatus: noopAsync, installLocalKws: noopAsync, cancelLocalKws: noopAsync, uninstallLocalKws: noopAsync,
  };
  const html = renderToStaticMarkup(createElement(VoiceSettingsCard, { phase3, proxies: [], platform }));
  const states = new Map();
  let tree = null;
  const rerender = () => { tree = expand(createElement(VoiceSettingsCard, { phase3, proxies: [], platform }), states, "root"); };
  rerender();
  const matchAttr = (attr, val) => (el) =>
    Boolean(el.props && (val === undefined ? el.props[attr] !== undefined : el.props[attr] === val));
  return {
    html, saveCalls,
    hasAttr: (attr, val) => Boolean(findNode(tree, matchAttr(attr, val))),
    alertText: () => {
      const el = findNode(tree, matchAttr("role", "alert"));
      return typeof el?.props?.children === "string" ? el.props.children : "";
    },
    click: async (attr, val) => {
      const el = findNode(tree, matchAttr(attr, val));
      if (!el || typeof el.props.onClick !== "function") return false;
      await el.props.onClick();
      rerender();
      return true;
    },
    change: (attr, value) => {
      const el = findNode(tree, matchAttr(attr));
      if (!el || typeof el.props.onChange !== "function") return false;
      el.props.onChange({ target: { value } });
      rerender();
      return true;
    },
  };
};
`;

let server: ViteDevServer;
let ui: CloudHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-voice-cloud-harness",
      resolveId(id) {
        if (id === virtualId || id === statefulReactId) return id;
        return null;
      },
      load(id) {
        if (id === statefulReactId) return statefulReactSource;
        if (id === virtualId) return harnessSource;
        return null;
      },
      transform(code, id) {
        if (!id.includes("/src/") || !code.includes(`from "react"`)) return null;
        return code.replaceAll(`from "react"`, `from "${statefulReactId}"`);
      },
    }],
  });
  ui = (await server.ssrLoadModule(virtualId)) as CloudHarness;
});
after(async () => { await server?.close(); });

function makeCfg(patch: Partial<VoiceConfigView> = {}): VoiceConfigView {
  return {
    enabled: true, ttsMode: "openai_compat", ttsProvider: "openai_compat", ttsVoice: "alloy",
    ttsAppId: null, ttsRegion: null, ttsPresetId: null, sttMode: "openai_compat", sttProvider: "openai_compat",
    sttPresetId: null, sttEndpoint: null, sttAppId: null, sttRegion: null, hasSttApiKey: false,
    localAsrModel: "sensevoice-small", localTtsModel: "melo-zh-en", localTtsSpeaker: "zf_078", localTtsSpeed: 1,
    wakeWordEnabled: false, wakeWordPhrase: "nihao_paisi", hotkeyEnabled: true, localLocale: "zh-CN",
    endpoint: "https://api.openai.com/v1", ttsModel: "gpt-4o-mini-tts", sttModel: "whisper-1",
    proxyId: null, hasApiKey: false, ...patch,
  };
}

test("1. 10 个 TTS 预设覆盖 7 种协议、9 个 STT 预设覆盖 6 种协议及百炼/Azure 地址校验", () => {
  assert.equal(VOICE_TTS_PRESETS.length, 10);
  assert.equal(new Set(VOICE_TTS_PRESETS.map(p => p.id)).size, 10);
  const allTts: readonly VoiceCloudTtsProvider[] = [
    "openai_compat", "volcengine", "minimax", "dashscope", "fish_audio", "elevenlabs", "azure",
  ];
  assert.deepEqual(new Set(VOICE_CLOUD_TTS_PROVIDERS.map(([id]) => id)), new Set(allTts));
  assert.deepEqual(new Set(VOICE_TTS_PRESETS.map(p => p.provider)), new Set(allTts));

  const ttsById = new Map(VOICE_TTS_PRESETS.map(p => [p.id, p]));
  assert.equal(ttsById.get("volcengine_v2")?.ttsModel, "seed-tts-2.0");
  assert.equal(ttsById.get("volcengine_v2")?.ttsVoice, "zh_female_vv_uranus_bigtts");
  assert.equal(ttsById.get("volcengine_v1")?.ttsModel, "seed-tts-1.0");
  assert.equal(ttsById.get("volcengine_v1")?.ttsVoice, "zh_female_cancan_mars_bigtts");
  assert.equal(ttsById.get("minimax_cn")?.endpoint, "https://api.minimaxi.com/v1");
  assert.equal(ttsById.get("minimax_global")?.endpoint, "https://api.minimax.io/v1");
  assert.equal(ttsById.get("dashscope")?.provider, "dashscope");
  assert.equal(ttsById.get("dashscope")?.endpoint, "https://dashscope.aliyuncs.com");
  assert.doesNotMatch(ttsById.get("dashscope")?.endpoint ?? "", /compatible-mode/);
  assert.equal(ttsById.get("dashscope")?.ttsModel, "qwen3-tts-flash");
  assert.equal(ttsById.get("dashscope")?.ttsVoice, "Cherry");
  assert.equal(ttsById.get("fish_audio")?.provider, "fish_audio");
  assert.equal(ttsById.get("elevenlabs")?.provider, "elevenlabs");
  assert.equal(ttsById.get("azure_tts")?.defaultRegion, "eastasia");
  assert.equal(ttsById.get("siliconflow")?.provider, "openai_compat");
  assert.equal(ttsById.get("openai")?.provider, "openai_compat");

  assert.equal(VOICE_STT_PRESETS.length, 9);
  assert.equal(new Set(VOICE_STT_PRESETS.map(p => p.id)).size, 9);
  const allStt: readonly VoiceCloudSttProvider[] = [
    "openai_compat", "volcengine", "dashscope", "deepgram", "azure", "elevenlabs",
  ];
  assert.deepEqual(new Set(VOICE_CLOUD_STT_PROVIDERS.map(([id]) => id)), new Set(allStt));
  assert.deepEqual(new Set(VOICE_STT_PRESETS.map(p => p.provider)), new Set(allStt));

  const sttById = new Map(VOICE_STT_PRESETS.map(p => [p.id, p]));
  assert.equal(sttById.get("volc_asr_flash")?.sttModel, "volc.bigasr.auc_turbo");
  assert.equal(sttById.get("dashscope_asr")?.sttModel, "qwen3-asr-flash");
  assert.equal(sttById.get("groq_whisper")?.sttEndpoint, "https://api.groq.com/openai/v1");
  assert.equal(sttById.get("deepgram_nova3")?.provider, "deepgram");
  assert.equal(sttById.get("azure_stt")?.defaultRegion, "eastasia");
  assert.equal(sttById.get("elevenlabs_scribe")?.sttModel, "scribe_v1");

  assert.equal(buildAzureSpeechEndpoint("EastAsia", "tts"), "https://eastasia.tts.speech.microsoft.com");
  assert.equal(buildAzureSpeechEndpoint("westus2", "stt"), "https://westus2.stt.speech.microsoft.com");
  assert.equal(buildAzureSpeechEndpoint("bad region!", "tts"), null);
});

test("2. VoiceSettingsCard 多协议预设点选、Region 联动、独立 STT 密钥保存/清除与零 <select>/any 守卫", async () => {
  const view = ui.mountSettings(makeCfg({ hasSttApiKey: true }), "macos");
  assert.match(view.html, /<details[^>]*data-voice-advanced="true"[^>]*open=""/);
  assert.match(view.html, /data-voice-stt-cloud-section="true"/);
  assert.doesNotMatch(view.html, /<select[\s>]/i);
  for (const p of VOICE_TTS_PRESETS) assert.match(view.html, new RegExp(`data-voice-tts-preset="${p.id}"`));
  for (const p of VOICE_STT_PRESETS) assert.match(view.html, new RegExp(`data-voice-stt-preset="${p.id}"`));

  assert.equal(view.hasAttr("data-voice-tts-appid"), false);
  assert.equal(await view.click("data-voice-tts-preset", "volcengine_v2"), true);
  assert.equal(view.hasAttr("data-voice-tts-appid"), true);
  assert.equal(view.change("data-voice-tts-appid", "volc-app-01"), true);

  assert.equal(await view.click("data-voice-stt-preset", "volc_asr_flash"), true);
  assert.equal(view.hasAttr("data-voice-stt-appid"), true);
  assert.equal(view.change("data-voice-stt-appid", "volc-stt-02"), true);
  assert.equal(view.change("data-voice-stt-apikey", "stt-key-1"), true);
  assert.equal(await view.click("id", "btn-voice-save-adv"), true);
  const p0 = view.saveCalls[0]?.patch;
  assert.equal(p0?.ttsProvider, "volcengine");
  assert.equal(p0?.ttsPresetId, "volcengine_v2");
  assert.equal(p0?.ttsAppId, "volc-app-01");
  assert.equal(p0?.endpoint, "https://openspeech.bytedance.com");
  assert.equal(p0?.ttsModel, "seed-tts-2.0");
  assert.equal(p0?.ttsVoice, "zh_female_vv_uranus_bigtts");
  assert.equal(p0?.sttProvider, "volcengine");
  assert.equal(p0?.sttPresetId, "volc_asr_flash");
  assert.equal(p0?.sttEndpoint, "https://openspeech.bytedance.com");
  assert.equal(p0?.sttModel, "volc.bigasr.auc_turbo");
  assert.equal(p0?.sttAppId, "volc-stt-02");
  assert.equal(p0?.sttApiKey, "stt-key-1");

  assert.equal(await view.click("data-voice-tts-preset", "azure_tts"), true);
  assert.equal(view.hasAttr("data-voice-tts-region"), true);
  assert.equal(view.change("data-voice-tts-region", "westus2"), true);
  assert.equal(await view.click("data-voice-stt-preset", "groq_whisper"), true);
  assert.equal(await view.click("id", "btn-voice-save-adv"), true);
  const p1 = view.saveCalls[1]?.patch;
  assert.equal(p1?.ttsProvider, "azure");
  assert.equal(p1?.ttsRegion, "westus2");
  assert.equal(p1?.endpoint, "https://westus2.tts.speech.microsoft.com");
  assert.equal(p1?.sttProvider, "openai_compat");
  assert.equal(p1?.sttEndpoint, "https://api.groq.com/openai/v1");
  assert.equal(p1?.sttModel, "whisper-large-v3-turbo");
  assert.equal(p1?.sttApiKey, undefined);

  assert.equal(await view.click("data-voice-stt-preset", "deepgram_nova3"), true);
  assert.equal(view.hasAttr("aria-label", "云端识别语言"), true);
  assert.equal(await view.click("id", "btn-voice-save-adv"), true);
  assert.equal(view.saveCalls[2]?.patch.sttProvider, "deepgram");
  assert.equal(view.saveCalls[2]?.patch.sttEndpoint, "https://api.deepgram.com/v1");

  assert.equal(await view.click("data-voice-stt-preset", "azure_stt"), true);
  assert.equal(view.hasAttr("data-voice-stt-region"), true);
  assert.equal(view.change("data-voice-stt-region", "southeastasia"), true);
  assert.equal(await view.click("id", "btn-voice-save-adv"), true);
  assert.equal(view.saveCalls[3]?.patch.sttProvider, "azure");
  assert.equal(view.saveCalls[3]?.patch.sttRegion, "southeastasia");
  assert.equal(view.saveCalls[3]?.patch.sttEndpoint, "https://southeastasia.stt.speech.microsoft.com");

  assert.equal(await view.click("data-voice-clear-stt-key", "true"), true);
  assert.deepEqual(view.saveCalls[4]?.patch, { clearSttApiKey: true });

  // 仅开云端识别（系统语音 / 本地神经语音朗读）隐藏未用云端 TTS 地址与主密钥框，防止把识别密钥填错框
  const sysSttOnly = ui.mountSettings(makeCfg({ ttsMode: "macos_say", ttsVoice: "Ting-Ting", sttMode: "openai_compat", endpoint: "" }), "macos");
  assert.equal(sysSttOnly.hasAttr("data-voice-tts-voice"), true);
  assert.equal(sysSttOnly.hasAttr("data-voice-tts-endpoint"), false);
  assert.equal(sysSttOnly.hasAttr("data-voice-tts-model"), false);
  assert.equal(sysSttOnly.hasAttr("data-voice-tts-apikey"), false);
  assert.equal(sysSttOnly.hasAttr("data-voice-stt-endpoint"), true);
  assert.equal(sysSttOnly.hasAttr("data-voice-stt-apikey"), true);

  const localSttOnly = ui.mountSettings(makeCfg({
    ttsMode: "local_onnx", ttsVoice: "FunAudioLLM/CosyVoice2-0.5B:alex", sttMode: "openai_compat", endpoint: "",
  }), "macos");
  assert.equal(localSttOnly.hasAttr("data-voice-tts-cloud-section"), false);
  assert.equal(localSttOnly.hasAttr("data-voice-tts-endpoint"), false);
  assert.equal(localSttOnly.hasAttr("data-voice-tts-apikey"), false);
  assert.equal(localSttOnly.hasAttr("data-voice-stt-endpoint"), true);
  assert.equal(localSttOnly.hasAttr("data-voice-stt-apikey"), true);
  assert.equal(await localSttOnly.click("data-voice-stt-preset", "groq_whisper"), true);
  assert.equal(localSttOnly.change("data-voice-stt-apikey", "stt-only-1"), true);
  assert.equal(await localSttOnly.click("id", "btn-voice-save-adv"), true);
  assert.equal(localSttOnly.saveCalls[0]?.patch.sttEndpoint, "https://api.groq.com/openai/v1");
  assert.equal(localSttOnly.saveCalls[0]?.patch.sttApiKey, "stt-only-1");
  assert.equal(localSttOnly.saveCalls[0]?.patch.ttsVoice, undefined);

  for (const rel of [
    "src/api/voice-tts-presets.ts", "src/components/VoiceCloudConfigForm.tsx",
    "src/components/VoiceCloudSttSection.tsx", "src/components/VoiceSettingsCard.tsx",
  ]) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    assert.doesNotMatch(src, /<select[\s>]/i, `${rel} 含原生 <select>`);
    assert.doesNotMatch(src, /:\s*any\b|\bas\s+any\b/, `${rel} 含显式 any`);
  }
});

test("3. resolveVoiceReadiness 混搭就绪 + stt_failed 与 classifyVoiceStartError 透出真实中文报错", () => {
  const mixCfg = makeCfg({
    enabled: true, ttsMode: "local_onnx", endpoint: "",
    sttMode: "openai_compat", sttProvider: "volcengine", sttEndpoint: "https://openspeech.bytedance.com",
  });
  assert.equal(hasConfiguredCloudStt(mixCfg), true);
  assert.equal(resolveVoiceReadiness(mixCfg).state, "ready");

  const emptySttCfg = makeCfg({ enabled: true, ttsMode: "local_onnx", endpoint: "", sttMode: "openai_compat", sttEndpoint: null });
  assert.equal(hasConfiguredCloudStt(emptySttCfg), false);
  assert.equal(resolveVoiceReadiness(emptySttCfg).state, "stt_off");

  assert.match(formatVoiceModeReason("stt_failed", "unauthorized").summary, /认证未通过.*API 密钥/);
  assert.match(formatVoiceModeReason("stt_failed", "provider_rejected").summary, /拒绝了本次请求/);
  assert.equal(formatVoiceModeReason("stt_failed", "请先填写云端识别 API 密钥").summary, "请先填写云端识别 API 密钥");
  assert.equal(formatVoiceModeReason("stt_failed").summary, "语音识别暂时失败，请稍后重试");

  const startMissingKey = classifyVoiceStartError(
    "openai_compat",
    new ConsoleApiError("conflict", "general", undefined, "尚未配置云端语音识别 API 密钥"),
    mixCfg,
  );
  assert.deepEqual(startMissingKey, { reason: "stt_failed", extraDetail: "尚未配置云端语音识别 API 密钥", canSwitchToCloud: false });
  assert.equal(formatVoiceModeReason(startMissingKey.reason, startMissingKey.extraDetail).summary, "尚未配置云端语音识别 API 密钥");

  const startConflict = classifyVoiceStartError("openai_compat", new ConsoleApiError("conflict"), mixCfg);
  assert.deepEqual(startConflict, { reason: "stt_failed", extraDetail: "conflict", canSwitchToCloud: false });
  assert.match(formatVoiceModeReason(startConflict.reason, startConflict.extraDetail).summary, /未开启或接口配置已变化/);

  const startUserDetail = classifyVoiceStartError("openai_compat", { code: "bad_request", userDetail: "火山识别参数缺失" }, mixCfg);
  assert.deepEqual(startUserDetail, { reason: "stt_failed", extraDetail: "火山识别参数缺失", canSwitchToCloud: false });

  const startTransport = classifyVoiceStartError("openai_compat", new ConsoleApiError("unavailable"), mixCfg);
  assert.equal(startTransport.reason, "stream_lost");

  const transUnauth = classifyTranscribeStopOpts("openai_compat", new ConsoleApiError("unauthorized"), mixCfg);
  assert.equal(transUnauth.reasonOverride, "stt_failed");
  assert.equal(transUnauth.extraDetail, "unauthorized");
});

test("4. needsWavCloudStt 全云端 6 协议统一 16kHz WAV 采集且不依赖 MediaRecorder", async () => {
  for (const provider of ["openai_compat", "volcengine", "dashscope", "deepgram", "azure", "elevenlabs"] as const) {
    assert.equal(needsWavCloudStt(makeCfg({ sttMode: "openai_compat", sttProvider: provider })), true);
  }
  assert.equal(needsWavCloudStt(makeCfg({ sttMode: "local_onnx", sttProvider: "volcengine" })), false);
  assert.equal(needsWavCloudStt(makeCfg({ sttMode: "off", sttProvider: "openai_compat" })), false);

  const g = globalThis as Record<string, unknown>;
  const origWin = Object.getOwnPropertyDescriptor(g, "window");
  const origNav = Object.getOwnPropertyDescriptor(g, "navigator");
  const origMr = Object.getOwnPropertyDescriptor(g, "MediaRecorder");
  const origPerf = Object.getOwnPropertyDescriptor(g, "performance");

  let audioProcessCb: ((ev: { readonly inputBuffer: { getChannelData(ch: number): Float32Array } }) => void) | null = null;
  let vadTick: (() => void) | null = null;
  let monoNow = 1000;
  const loud = new Float32Array(2048).fill(0.25);

  class FakeAudioContext {
    sampleRate = 16_000;
    destination = {};
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData(buf: Float32Array) { buf.fill(0.25); } }; }
    createScriptProcessor() {
      return {
        connect() {}, disconnect() {},
        set onaudioprocess(fn: typeof audioProcessCb) { audioProcessCb = fn; },
        get onaudioprocess() { return audioProcessCb; },
      };
    }
    createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} }; }
    close() { return Promise.resolve(); }
  }

  try {
    Object.defineProperty(g, "MediaRecorder", { value: undefined, configurable: true, writable: true });
    Object.defineProperty(g, "performance", { value: { now: () => monoNow }, configurable: true, writable: true });
    Object.defineProperty(g, "navigator", {
      value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ addEventListener() {}, stop() {} }] }) } },
      configurable: true, writable: true,
    });
    Object.defineProperty(g, "window", {
      value: {
        AudioContext: FakeAudioContext,
        setInterval: (fn: () => void) => { vadTick = fn; return 1; },
        clearInterval: () => { vadTick = null; },
      },
      configurable: true, writable: true,
    });

    const scope = { modeId: "vm-cloud", generation: 1 } as const;
    const bridge: VoiceLocalBridge = {
      probe: async () => ({ available: false, reason: "unsupported" }),
      begin: async () => ({ captureId: "unused" }),
      push: async () => ({ ackedSeq: 1, partial: "", final: null, done: true }),
      end: async () => ({ ok: true }),
    };

    const emitted: { readonly mediaType: string; readonly audioBase64: string }[] = [];
    const errors: unknown[] = [];
    const wavMic = createContinuousMicController({
      stt: "openai_compat", preferWavCapture: true, scope, locale: "zh-CN", localBridge: bridge,
      callbacks: {
        onReady() {}, onSpeechStart() {}, onUtteranceTooLong() {}, onIdleTimeout() {}, onSessionTimeout() {},
        onLocalFinal() {},
        onCloudUtterance(u) { emitted.push({ mediaType: u.mediaType, audioBase64: u.audioBase64 }); },
        onError(err) { errors.push(err); },
      },
    });
    assert.equal(await wavMic.start(), true);
    assert.equal(errors.length, 0);
    assert.ok(vadTick && audioProcessCb);
    for (let i = 0; i < 4; i += 1) { monoNow += 50; (vadTick as () => void)(); }
    (audioProcessCb as (ev: { readonly inputBuffer: { getChannelData(ch: number): Float32Array } }) => void)({
      inputBuffer: { getChannelData: () => loud },
    });
    wavMic.finishCurrentUtterance();
    wavMic.stop();

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0]?.mediaType, "audio/wav");
    const wavBytes = Buffer.from(emitted[0]?.audioBase64 ?? "", "base64");
    assert.equal(wavBytes.subarray(0, 4).toString("ascii"), "RIFF");
    assert.equal(wavBytes.subarray(8, 12).toString("ascii"), "WAVE");

    const mrErrors: unknown[] = [];
    const defaultMic = createContinuousMicController({
      stt: "openai_compat", preferWavCapture: false, scope, locale: "zh-CN", localBridge: bridge,
      callbacks: {
        onReady() {}, onSpeechStart() {}, onUtteranceTooLong() {}, onIdleTimeout() {}, onSessionTimeout() {},
        onLocalFinal() {}, onCloudUtterance() {}, onError(err) { mrErrors.push(err); },
      },
    });
    assert.equal(await defaultMic.start(), false);
    assert.deepEqual(mrErrors[0], { name: "NotSupportedError" });
  } finally {
    if (origWin) Object.defineProperty(g, "window", origWin); else delete g.window;
    if (origNav) Object.defineProperty(g, "navigator", origNav); else delete g.navigator;
    if (origMr) Object.defineProperty(g, "MediaRecorder", origMr); else delete g.MediaRecorder;
    if (origPerf) Object.defineProperty(g, "performance", origPerf); else delete g.performance;
  }
});

test("5. demo-phase3 setVoiceConfig 持久化云端多协议字段与独立识别密钥增删", async () => {
  let proj = createDefaultDemoProjection();
  let seq = 1;
  const demo = createDemoPhase3({
    get: () => proj,
    set: next => { proj = next; },
    nextId: p => `${p}-${seq++}`,
  });
  const initial = await demo.getVoiceConfig();
  assert.equal(initial.ttsProvider, "openai_compat");
  assert.equal(initial.sttProvider, "openai_compat");
  assert.equal(initial.hasSttApiKey, false);

  const saved = await demo.setVoiceConfig({
    ttsMode: "openai_compat", ttsProvider: "volcengine", ttsPresetId: "volcengine_v2", ttsAppId: "demo-app", ttsRegion: null,
    sttMode: "openai_compat", sttProvider: "azure", sttPresetId: "azure_stt",
    sttEndpoint: "https://eastasia.stt.speech.microsoft.com", sttAppId: null, sttRegion: "eastasia",
    sttApiKey: "demo-key-1",
  });
  assert.equal(saved.ttsProvider, "volcengine");
  assert.equal(saved.ttsAppId, "demo-app");
  assert.equal(saved.sttProvider, "azure");
  assert.equal(saved.sttPresetId, "azure_stt");
  assert.equal(saved.sttEndpoint, "https://eastasia.stt.speech.microsoft.com");
  assert.equal(saved.sttRegion, "eastasia");
  assert.equal(saved.hasSttApiKey, true);

  const cleared = await demo.setVoiceConfig({ clearSttApiKey: true });
  assert.equal(cleared.hasSttApiKey, false);
});

test("6. 语音错误上下文（voice）中文映射优先级、host-phase3 透传与火山 APP ID 防填错 UUID 拦截", async () => {
  const unauthMsg = new ConsoleApiError("unauthorized", "voice").userMessage;
  assert.equal(unauthMsg, "云端语音认证未通过，请核对对应语音控制台的 API 密钥、APP ID 及服务开通状态。");
  assert.doesNotMatch(unauthMsg, /本机安全连接需要重新核验/);
  assert.equal(
    new ConsoleApiError("unauthorized", "voice", undefined, "豆包语音返回 401：密钥与当前项目不匹配").userMessage,
    "豆包语音返回 401：密钥与当前项目不匹配",
  );
  assert.equal(new ConsoleApiError("unauthorized", "voice", undefined, "HTTP 401 Unauthorized").userMessage, unauthMsg);
  assert.match(new ConsoleApiError("provider_rejected", "voice").userMessage, /云端语音服务拒绝了本次请求/);
  assert.match(new ConsoleApiError("proxy_unavailable", "voice").userMessage, /指定的固定代理暂时连不上/);
  assert.match(new ConsoleApiError("request_timeout", "voice").userMessage, /云端语音请求超时/);
  assert.match(new ConsoleApiError("transport_failed", "voice").userMessage, /暂时连不上云端语音服务/);
  assert.match(new ConsoleApiError("rate_limited", "voice").userMessage, /请求受限或额度不足/);
  assert.match(new ConsoleApiError("quota_exhausted", "voice").userMessage, /请求受限或额度不足/);
  assert.match(new ConsoleApiError("stale_version", "voice").userMessage, /配置或模型选项刚刚更新过/);

  const capturedContexts: CommandErrorContext[] = [];
  const hostPhase3 = createHostPhase3({
    callBusiness: (async (_cmd: unknown, ctx?: CommandErrorContext) => {
      if (ctx) capturedContexts.push(ctx);
      return { ok: true };
    }) as Parameters<typeof createHostPhase3>[0]["callBusiness"],
    syncAll: async () => createDefaultDemoProjection(),
    isInitialized: () => false,
  });
  await hostPhase3.speakVoice("试听");
  await hostPhase3.transcribeVoice("YQ==", "audio/wav");
  assert.deepEqual(capturedContexts, ["voice", "voice"]);

  const volcView = ui.mountSettings(makeCfg({
    ttsMode: "openai_compat", ttsProvider: "volcengine", endpoint: "https://openspeech.bytedance.com",
    sttMode: "openai_compat", sttProvider: "volcengine", sttEndpoint: "https://openspeech.bytedance.com",
  }), "macos");
  assert.match(volcView.html, /旧版 APP ID（仅旧版填写，新版单密钥请留空）/);
  assert.doesNotMatch(volcView.html, /识别 App Key（可选）/);

  const uuidVal = "11111111-2222-4333-8444-555555555555";
  assert.equal(volcView.change("data-voice-tts-appid", uuidVal), true);
  assert.equal(await volcView.click("id", "btn-voice-save-adv"), true);
  assert.equal(volcView.saveCalls.length, 0);
  assert.match(volcView.alertText(), /UUID 格式密钥/);

  assert.equal(volcView.change("data-voice-tts-appid", ""), true);
  assert.equal(volcView.change("data-voice-stt-appid", uuidVal), true);
  assert.equal(await volcView.click("id", "btn-voice-save-adv"), true);
  assert.equal(volcView.saveCalls.length, 0);
  assert.match(volcView.alertText(), /UUID 格式密钥/);

  assert.equal(volcView.change("data-voice-stt-appid", ""), true);
  assert.equal(await volcView.click("id", "btn-voice-save-adv"), true);
  assert.equal(volcView.saveCalls.length, 1);
  assert.equal(volcView.saveCalls[0]?.patch.ttsAppId, null);
  assert.equal(volcView.saveCalls[0]?.patch.sttAppId, null);
  assert.equal(volcView.alertText(), "");
});

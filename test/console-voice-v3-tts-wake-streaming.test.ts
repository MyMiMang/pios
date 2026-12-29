import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  LocalAsrStatusView, LocalKwsStatusView, LocalTtsStatusView, ProxyProfile, RunId,
  SegmentId, StreamFrame, VoiceConfigPatch, VoiceConfigView,
} from "@pios/contracts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { createDemoLocalKwsHandlers, createDemoLocalTtsHandlers } from "../apps/console/src/api/demo-local-asr.ts";
import { createDemoPhase3 } from "../apps/console/src/api/demo-phase3.ts";
import { ConsoleApiError } from "../apps/console/src/api/ipc-errors.ts";
import { listenVoiceHotkey } from "../apps/console/src/api/native-bridge.ts";
import type { ConsolePlatform } from "../apps/console/src/api/platform.ts";
import { createContinuousMicController } from "../apps/console/src/api/voice-mode-capture.ts";
import type { VoiceLocalBridge, VoiceModeClient } from "../apps/console/src/api/voice-mode-client.ts";
import {
  isTtsAvailable, isValidTtsVoiceName, KOKORO_ZH_SPEAKERS, LOCAL_TTS_SPEED_OPTIONS,
  resolveTtsReadiness, splitTtsClauses, VOICE_TTS_PRESETS, type VoiceTtsPreset,
} from "../apps/console/src/api/voice-tts-presets.ts";
import { createAudioPlaybackSrc, runSpeakVoiceRequest } from "../apps/console/src/api/voice-tts-queue.ts";
import { applyDraftStreamFrame, applyHostActionFrame } from "../apps/console/src/state/useHostLiveSync.ts";
import { shouldAutoEnableLocalTts } from "../apps/console/src/state/useLocalAsrActions.ts";
import {
  createWakeWordStandbyController, handleVoiceHotkeyTrigger, shouldRunWakeWordStandby,
} from "../apps/console/src/state/useVoiceWakeAndHotkey.ts";
import { createContinuousVoiceEngine } from "../apps/console/src/state/voice-mode-engine.ts";

interface VoiceV3Harness {
  readonly renderSettings: (cfg: VoiceConfigView, platform?: ConsolePlatform, proxies?: readonly ProxyProfile[]) => {
    readonly html: string;
    readonly clickPreset: (presetId: string) => boolean;
    readonly clickTtsMode: (mode: string) => boolean;
    readonly saveCalls: readonly { readonly patch: VoiceConfigPatch; readonly toast?: string }[];
  };
  readonly renderCloudPresets: (activeId: string | null) => {
    readonly html: string;
    readonly applied: readonly VoiceTtsPreset[];
    readonly clickPreset: (presetId: string) => boolean;
  };
  readonly renderLocalTts: (props: {
    readonly ttsMode: VoiceConfigView["ttsMode"];
    readonly selectedModel: "melo-zh-en" | "kokoro-zh-v1_1";
    readonly selectedSpeaker: "zf_001" | "zf_002" | "zf_078" | "zm_009" | "zm_052";
    readonly speed: number;
    readonly status: LocalTtsStatusView | null;
  }) => string;
  readonly renderWakeSection: (props: {
    readonly platform: ConsolePlatform;
    readonly voiceEnabled: boolean;
    readonly hotkeyEnabled: boolean;
    readonly wakeWordEnabled: boolean;
    readonly wakeWordPhrase: "nihao_paisi" | "hai_paisi";
    readonly status: LocalKwsStatusView | null;
  }) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-voice-v3-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceCloudPresetStrip } from "/src/components/VoiceCloudConfigForm.tsx";
import { VoiceLocalTtsSection } from "/src/components/VoiceLocalTtsSection.tsx";
import { VoiceSettingsCard } from "/src/components/VoiceSettingsCard.tsx";
import { VoiceWakeSection } from "/src/components/VoiceWakeSection.tsx";

const noop = () => {}, noopAsync = async () => null;
function findElement(node, pred) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const x of node) { const h = findElement(x, pred); if (h) return h; } return null; }
  if (pred(node)) return node;
  return node.props && node.props.children !== undefined ? findElement(node.props.children, pred) : null;
}

export const renderSettings = (cfg, platform = "macos", proxies = []) => {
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
  let tree = null;
  function Capture() { tree = VoiceSettingsCard({ phase3, proxies, platform }); return tree; }
  const html = renderToStaticMarkup(createElement(Capture));
  const clickAttr = (attr, val) => {
    const btn = findElement(tree, el => el.type === "button" && el.props?.[attr] === val);
    if (!btn || typeof btn.props.onClick !== "function") return false;
    btn.props.onClick();
    return true;
  };
  return { html, clickPreset: id => clickAttr("data-voice-tts-preset", id), clickTtsMode: m => clickAttr("data-voice-tts-mode", m), saveCalls };
};

export const renderCloudPresets = (activeId) => {
  const applied = [];
  let tree = null;
  function Capture() {
    tree = VoiceCloudPresetStrip({ activePresetId: activeId, disabled: false, onApplyPreset: p => applied.push(p) });
    return tree;
  }
  const html = renderToStaticMarkup(createElement(Capture));
  const clickPreset = (id) => {
    const btn = findElement(tree, el => el.type === "button" && el.props?.["data-voice-tts-preset"] === id);
    if (!btn || typeof btn.props.onClick !== "function") return false;
    btn.props.onClick();
    return true;
  };
  return { html, applied, clickPreset };
};

export const renderLocalTts = (props) =>
  renderToStaticMarkup(createElement(VoiceLocalTtsSection, {
    ...props, busyKey: null, configBusy: false, defaultProxyId: null, proxies: [{ id: "p1", url: "http://127.0.0.1:7890" }],
    onInstall: noopAsync, onCancel: noopAsync, onUninstall: noopAsync, onSelectModel: noopAsync, onSelectSpeaker: noop, onSelectSpeed: noop,
  }));

export const renderWakeSection = (props) =>
  renderToStaticMarkup(createElement(VoiceWakeSection, {
    ...props, busyKey: null, configBusy: false, defaultProxyId: null, proxies: [{ id: "p1", url: "http://127.0.0.1:7890" }],
    onToggleHotkey: noop, onToggleWakeWord: noop, onSelectPhrase: noop, onInstallKws: noopAsync, onCancelKws: noopAsync, onUninstallKws: noopAsync,
  }));
`;

let server: ViteDevServer;
let ui: VoiceV3Harness;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{ name: "console-voice-v3-harness", resolveId: id => (id === virtualId ? virtualId : null), load: id => (id === virtualId ? harnessSource : null) }],
  });
  ui = (await server.ssrLoadModule(virtualId)) as VoiceV3Harness;
});
after(async () => { await server?.close(); });

function makeAsrReady(): LocalAsrStatusView {
  return {
    supported: true, state: "ready", runtimeInstalled: true, activeModel: "sensevoice-small", installingModel: null, progress: null, error: null,
    models: [
      { id: "sensevoice-small", name: "SenseVoice Small", description: "多语", sizeMb: 158, installed: true },
      { id: "paraformer-zh", name: "Paraformer 中文高精度", description: "中文", sizeMb: 218, installed: false },
    ],
  };
}
function makeTtsStatus(patch: Partial<LocalTtsStatusView> = {}): LocalTtsStatusView {
  return {
    supported: true, state: "not_installed", runtimeInstalled: false, activeModel: null, installingModel: null, progress: null, error: null,
    models: [
      { id: "melo-zh-en", name: "MeloTTS 中英", description: "极速推荐", sizeMb: 159, installed: false },
      { id: "kokoro-zh-v1_1", name: "Kokoro v1.1 多音色", description: "中文多音色", sizeMb: 140, installed: false },
    ],
    ...patch,
  };
}
function makeKwsStatus(patch: Partial<LocalKwsStatusView> = {}): LocalKwsStatusView {
  return { supported: true, state: "not_installed", runtimeInstalled: false, installed: false, sizeMb: 31, progress: null, error: null, ...patch };
}
function makeVoiceCfg(patch: Partial<VoiceConfigView> = {}): VoiceConfigView {
  return {
    enabled: true, ttsMode: "macos_say", ttsVoice: "Ting-Ting", sttMode: "local_onnx",
    localAsrModel: "sensevoice-small", localAsrStatus: makeAsrReady(),
    localTtsModel: "melo-zh-en", localTtsSpeaker: "zf_078", localTtsSpeed: 1, localTtsStatus: makeTtsStatus(),
    ttsPresetId: null, wakeWordEnabled: false, wakeWordPhrase: "nihao_paisi", hotkeyEnabled: true, localKwsStatus: makeKwsStatus(),
    localLocale: "zh-CN", endpoint: "https://api.openai.com/v1", ttsModel: "tts-1", sttModel: "whisper-1",
    proxyId: null, hasApiKey: false, ...patch,
  };
}

test("1. 三档 TTS 界面渲染（macOS & Windows）、5 组云端预设点击填入与云端/系统音色校验", () => {
  const macRes = ui.renderSettings(makeVoiceCfg({ ttsMode: "macos_say" }), "macos");
  for (const pat of [/macOS 系统语音/, /本地离线神经语音/, /云端 \/ 自定义接口/, /关闭/]) assert.match(macRes.html, pat);
  assert.equal(macRes.clickTtsMode("local_onnx"), true);
  assert.deepEqual(macRes.saveCalls[0], { patch: { ttsMode: "local_onnx" }, toast: "朗读方式已切换为「本地离线神经语音」" });

  const winRes = ui.renderSettings(makeVoiceCfg({ ttsMode: "openai_compat", ttsVoice: "FunAudioLLM/CosyVoice2-0.5B:alex" }), "windows");
  assert.match(winRes.html, /Windows 系统语音/);
  assert.match(winRes.html, /本地离线神经语音/);
  assert.match(winRes.html, /云端 \/ 自定义接口/);
  assert.match(winRes.html, /<details[^>]*data-voice-advanced="true"[^>]*open=""/);
  assert.match(winRes.html, /data-voice-tts-presets="true"/);
  for (const preset of VOICE_TTS_PRESETS) assert.match(winRes.html, new RegExp(`data-voice-tts-preset="${preset.id}"`));

  const strip = ui.renderCloudPresets(null);
  assert.equal(VOICE_TTS_PRESETS.length, 10);
  assert.equal(strip.clickPreset("siliconflow"), true);
  assert.equal(strip.clickPreset("dashscope"), true);
  assert.equal(strip.applied[0]?.endpoint, "https://api.siliconflow.cn/v1");
  assert.equal(strip.applied[0]?.ttsModel, "FunAudioLLM/CosyVoice2-0.5B");
  assert.equal(strip.applied[0]?.ttsVoice, "FunAudioLLM/CosyVoice2-0.5B:alex");
  assert.equal(strip.applied[1]?.ttsVoice, "Cherry");

  // 云端模式允许 : / . @，系统语音保持严格正则
  assert.equal(isValidTtsVoiceName("FunAudioLLM/CosyVoice2-0.5B:alex", "openai_compat"), true);
  assert.equal(isValidTtsVoiceName("voice.v2@provider/zh-cn", "openai_compat"), true);
  assert.equal(isValidTtsVoiceName("FunAudioLLM/CosyVoice2-0.5B:alex", "macos_say"), false);
  assert.equal(isValidTtsVoiceName("Ting-Ting", "macos_say"), true);
  assert.equal(isValidTtsVoiceName("Huihui", "win_sapi"), true);

  // local_onnx TTS 就绪态判定
  const notReadyTtsCfg = makeVoiceCfg({ ttsMode: "local_onnx", localTtsStatus: makeTtsStatus() });
  assert.equal(isTtsAvailable(notReadyTtsCfg), false);
  assert.match(resolveTtsReadiness(notReadyTtsCfg).detail ?? "", /尚未下载/);
  const readyTtsCfg = makeVoiceCfg({
    ttsMode: "local_onnx",
    localTtsStatus: makeTtsStatus({
      state: "ready", runtimeInstalled: true, activeModel: "melo-zh-en",
      models: makeTtsStatus().models.map(m => (m.id === "melo-zh-en" ? { ...m, installed: true } : m)),
    }),
  });
  assert.equal(isTtsAvailable(readyTtsCfg), true);
  assert.equal(resolveTtsReadiness(readyTtsCfg).detail, null);
});

test("2. VoiceLocalTtsSection 与 VoiceWakeSection SSR 渲染、默认关闭隐私提示及零 <select>/any 守卫", () => {
  const ttsInstalling = makeTtsStatus({
    state: "installing", installingModel: "kokoro-zh-v1_1",
    progress: { phase: "downloading", downloadedBytes: 70 * 1024 * 1024, totalBytes: 140 * 1024 * 1024 },
  });
  const ttsHtml = ui.renderLocalTts({
    ttsMode: "local_onnx", selectedModel: "kokoro-zh-v1_1", selectedSpeaker: "zf_002", speed: 1.15, status: ttsInstalling,
  });
  for (const pat of [/MeloTTS 中英/, /约 159 MB/, /Kokoro v1\.1 多音色/, /约 140 MB/, /scaleX\(/, /取消下载/, /Kokoro 中文音色/, /离线朗读语速/]) {
    assert.match(ttsHtml, pat);
  }
  for (const sp of KOKORO_ZH_SPEAKERS) assert.match(ttsHtml, new RegExp(`data-local-tts-speaker="${sp.id}"`));
  for (const rate of LOCAL_TTS_SPEED_OPTIONS) assert.match(ttsHtml, new RegExp(`data-local-tts-speed="${rate}"`));
  assert.doesNotMatch(ttsHtml, /<select[\s>]/i);

  const wakeMacHtml = ui.renderWakeSection({
    platform: "macos", voiceEnabled: true, hotkeyEnabled: true, wakeWordEnabled: false,
    wakeWordPhrase: "nihao_paisi", status: makeKwsStatus(),
  });
  for (const pat of [/Option \+ Space/, /离线语音唤醒词/, /默认关闭/, /绝不录音落盘/, /绝不上传云端/, /约 31 MB/, /下载唤醒模型/, /你好派司/, /嗨派司/]) {
    assert.match(wakeMacHtml, pat);
  }
  assert.match(wakeMacHtml, /data-voice-wake-switch="true"[^>]*aria-checked="false"[^>]*disabled=""/);
  assert.doesNotMatch(wakeMacHtml, /<select[\s>]/i);

  const wakeWinHtml = ui.renderWakeSection({
    platform: "windows", voiceEnabled: true, hotkeyEnabled: true, wakeWordEnabled: false,
    wakeWordPhrase: "hai_paisi", status: makeKwsStatus({ state: "ready", runtimeInstalled: true, installed: true }),
  });
  assert.match(wakeWinHtml, /Ctrl \+ Shift \+ Space/);
  assert.match(wakeWinHtml, /data-local-kws-uninstall="true"/);

  for (const rel of [
    "src/api/voice-tts-presets.ts", "src/api/voice-tts-queue.ts", "src/state/useVoiceWakeAndHotkey.ts",
    "src/components/VoiceLocalTtsSection.tsx", "src/components/VoiceWakeSection.tsx",
    "src/components/VoiceCloudConfigForm.tsx", "src/components/VoiceSettingsCard.tsx",
  ]) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    assert.equal(/<select[\s>]/i.test(src), false, `${rel} 禁止原生 <select>`);
    assert.equal(/\bany\b/.test(src.replace(/\/\/.*$/gm, "")), false, `${rel} 禁止显式 any`);
  }
});

test("3. splitTtsClauses 精准分句与分句流式预合成播放队列的中断清理和 Blob URL 释放", async () => {
  assert.deepEqual(splitTtsClauses("   。。。！？  "), []);
  assert.deepEqual(splitTtsClauses("你好，派司已经准备好了。"), ["你好，派司已经准备好了。"]);

  const longText = "第一句话介绍今天的任务进展，包含前端界面与语音体验全面升级；第二句话说明本地离线语音合成已经支持边算边播，能够显著缩短首字开口的等待时间。第三句补充说明：如果中途点击打断或静音，队列会立刻停止后续分段并释放内存对象！";
  const clauses = splitTtsClauses(longText);
  assert.ok(clauses.length >= 2, "长文本应拆为多段");
  for (const c of clauses) {
    assert.ok(c.length <= 75, `单段不应超长: ${c.length}`);
    assert.match(c, /[\p{L}\p{N}]/u);
  }
  assert.equal(clauses.join(""), longText, "分句不得丢字或丢标点");

  // 流式预合成：播放第 0 段期间，第 1 段已在后台触发合成；中途打断立即停止后续段并释放全部 Blob URL
  const fetchedClauses: string[] = [];
  const playedOrder: number[] = [];
  let token = 1;
  const playGate: { resume: (() => void) | null } = { resume: null };
  const revokedUrls: string[] = [];
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  let blobSeq = 0;
  URL.createObjectURL = () => `blob:mock-${++blobSeq}`;
  URL.revokeObjectURL = (url: string) => { revokedUrls.push(url); };

  try {
    const trackedReleases = new Map<string, () => void>();
    const releaseAll = () => {
      for (const fn of trackedReleases.values()) fn();
      trackedReleases.clear();
    };
    const playTask = runSpeakVoiceRequest({
      cleanText: longText,
      isSameItemSpeaking: false,
      stopAudio: () => {
        token += 1;
        releaseAll();
        playGate.resume?.();
      },
      getToken: () => token,
      streamClauses: true,
      speakVoice: async clause => {
        fetchedClauses.push(clause);
        return { audioBase64: "UklGRg==", mediaType: "audio/wav" };
      },
      onStartSpeaking: () => {},
      onClearSpeaking: () => {},
      onPlayAudio: async (b64, mime) => {
        const handle = createAudioPlaybackSrc(b64, mime);
        trackedReleases.set(handle.src, handle.release);
        const idx = playedOrder.length;
        playedOrder.push(idx);
        await new Promise<void>(resolve => { playGate.resume = resolve; });
        trackedReleases.delete(handle.src);
        handle.release();
      },
      onError: async () => { throw new Error("unexpected error"); },
    });

    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(playedOrder.length, 1, "正在播放第 0 段");
    assert.equal(fetchedClauses.length, 2, "播第 0 段时应已预合成第 1 段");
    // 模拟打断：递增 token 并通过幂等 release 释放当前播放与全部 Blob URL
    token += 1;
    releaseAll();
    playGate.resume?.();
    await playTask;
    assert.equal(playedOrder.length, 1, "打断后不得继续播放后续分段");
    assert.deepEqual(revokedUrls, ["blob:mock-1"], "已创建的 Blob URL 必须幂等且全部释放");
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

test("4. local_onnx 实时流式 partial 出字、不抢跑执行与异常无感回退 WAV 路径", async t => {
  const prevNav = globalThis.navigator;
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevPerf = globalThis.performance;
  let now = 2000;
  let level = 0;
  let vadCb: (() => void) | null = null;
  let procCb: ((ev: { inputBuffer: { getChannelData: (ch: number) => Float32Array } }) => void) | null = null;

  class FakeAudioContext {
    sampleRate = 16_000;
    destination = {};
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData(a: Float32Array) { a.fill(level); } }; }
    createScriptProcessor() { return { set onaudioprocess(fn: typeof procCb) { procCb = fn; }, connect() {}, disconnect() {} }; }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
    close() { return Promise.resolve(); }
  }
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ addEventListener() {}, stop() {} }] }) } },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { AudioContext: FakeAudioContext, setInterval: (fn: () => void) => { vadCb = fn; return 9; }, clearInterval: () => { vadCb = null; } },
  });
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => now } });
  t.after(() => {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
    Object.defineProperty(globalThis, "window", { configurable: true, value: prevWin });
    Object.defineProperty(globalThis, "performance", { configurable: true, value: prevPerf });
  });

  // 4A. 流式通道可用：边说边产生 partial，停顿后 finalize 走 onLocalFinal，不走 WAV 整句提交
  const beginArgs: readonly (readonly [string | undefined, string | undefined])[] = [];
  const partials: string[] = [];
  const submitted: string[] = [];
  const cloudTranscribed: string[] = [];
  let failFinalize = false;

  const bridge: VoiceLocalBridge = {
    probe: async (_s, _l, engine, model) => ({ available: engine === "local_onnx" && model === "sensevoice-small", reason: null }),
    begin: async (_s, _l, engine, model) => {
      (beginArgs as (readonly [string | undefined, string | undefined])[]).push([engine, model]);
      return { captureId: "cap-onnx-1" };
    },
    push: async ({ seq, finalize }) => {
      if (finalize) {
        if (failFinalize) throw new Error("onnx_stream_crashed");
        return { ackedSeq: seq, partial: "帮我打开备忘录", final: "帮我打开备忘录", done: true };
      }
      return { ackedSeq: seq, partial: "帮我打开", final: null, done: false };
    },
    end: async () => ({ ok: true }),
  };

  const client: VoiceModeClient = {
    hasBackend: true,
    start: async () => ({ modeId: "vm-v3", generation: 1, bootId: "b-1", leaseMs: 3000 }),
    keepalive: async () => ({ ok: true }),
    capture: async () => ({ ok: true }),
    transcribe: async input => { cloudTranscribed.push(input.mediaType); return { text: "回退整句识别" }; },
    submit: async input => { submitted.push(input.text); return { messageId: "m-1" as never, runId: "r-1" as RunId, attempt: 1 }; },
    stop: async () => ({ ok: true, state: "ended" }),
    status: async () => null,
    local: bridge,
  };

  const engine = createContinuousVoiceEngine({
    getClient: () => client,
    getEnv: () => ({
      voiceConfig: makeVoiceCfg({ sttMode: "local_onnx" }),
      currentSegmentId: "seg-1" as SegmentId, activeChatRunId: null, hasUnsentDraft: false, hasAttachments: false,
      hasPendingApproval: false, pageInactive: false, sendPolicy: "direct", autoSpeak: false, ttsAvailable: false, latestAssistantReply: null,
    }),
    subscribeStream: () => () => {}, speakText: async () => true, stopAudio: () => {},
    onAppendDraft: () => {}, onShowToast: () => {}, onSwitchToCloudStt: async () => true,
    onStateChange: st => { if (st.partialText) partials.push(st.partialText); },
  });

  t.after(() => engine.dispose());
  assert.equal(await engine.start(), true);
  const pushAudio = () => procCb!({ inputBuffer: { getChannelData: () => new Float32Array(160).fill(0.15) } });
  const tick = (dt: number) => { now += dt; vadCb!(); };
  pushAudio();
  level = 0.15; tick(60); tick(70); pushAudio();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(beginArgs, [["local_onnx", "sensevoice-small"]]);
  assert.ok(partials.includes("帮我打开"), "流式推帧应实时渲染 partial 字幕");
  assert.equal(submitted.length, 0, "说话未停顿前不得抢跑提交执行");

  level = 0; tick(550); tick(550);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(submitted, ["帮我打开备忘录"]);
  assert.equal(cloudTranscribed.length, 0);
  engine.stop("button");

  // 4B. 流式 finalize 异常时，无感降级 WAV 上报 onCloudUtterance
  failFinalize = true;
  const fallbackWaves: string[] = [];
  const mic = createContinuousMicController({
    stt: "local_onnx", scope: { modeId: "vm-fb", generation: 1 }, locale: "zh-CN",
    localAsrModel: "sensevoice-small", useOnnxStreaming: true, localBridge: bridge,
    callbacks: {
      onReady() {}, onSpeechStart() {}, onLocalFinal() {}, onUtteranceTooLong() {}, onIdleTimeout() {}, onSessionTimeout() {},
      onCloudUtterance(p) { fallbackWaves.push(p.mediaType); },
      onError(err) { throw new Error(`should fallback instead of error: ${String(err)}`); },
    },
  });
  assert.equal(await mic.start(), true);
  pushAudio();
  level = 0.15; tick(60); tick(70); pushAudio();
  level = 0; tick(550); tick(550);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(fallbackWaves, ["audio/wav"]);
  mic.stop();
});

test("5. 流帧隔离、Demo TTS/KWS 状态机、全局快捷键与离线唤醒词待命触发和轨道释放", async () => {
  // voice.tts.changed / voice.kws.changed 绝不进入聊天气泡草稿或本机动作
  const drafts = new Map();
  const hostActions = new Map();
  for (const kind of ["voice.tts.changed", "voice.kws.changed"] as const) {
    const frame: StreamFrame = { seq: 10, kind, runId: null, attempt: 0, missionId: null, messageId: null, text: "" };
    assert.equal(applyDraftStreamFrame(drafts, frame), null);
    assert.equal(applyHostActionFrame(hostActions, frame), false);
  }
  assert.equal(drafts.size, 0);

  // Demo 本地 TTS 与 KWS 状态机 + shouldAutoEnableLocalTts
  const demoTts = createDemoLocalTtsHandlers({ stepMs: 10 });
  await demoTts.installLocalTts("melo-zh-en");
  assert.equal(shouldAutoEnableLocalTts("melo-zh-en", demoTts.getStatus()), "wait");
  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(shouldAutoEnableLocalTts("melo-zh-en", demoTts.getStatus()), "enable");

  const demoKws = createDemoLocalKwsHandlers({ stepMs: 10 });
  await demoKws.installLocalKws();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(demoKws.getStatus().state, "ready");
  await demoKws.uninstallLocalKws();
  assert.equal(demoKws.getStatus().state, "not_installed");

  let proj = createDefaultDemoProjection(), seq = 0;
  const p3 = createDemoPhase3({ get: () => proj, set: n => { proj = n; }, nextId: p => `${p}-${++seq}` });
  await p3.setVoiceConfig({ enabled: true, ttsMode: "local_onnx", localTtsModel: "melo-zh-en" });
  await assert.rejects(p3.speakVoice("测试"), (e: unknown) => e instanceof ConsoleApiError && e.code === "not_installed");

  // 全局快捷键：总开关关闭时温和引导设置；开启时触发 toggle
  const toasts: string[] = [];
  let openedSettings = 0;
  const triggers: string[] = [];
  handleVoiceHotkeyTrigger({ voiceConfig: makeVoiceCfg({ enabled: false }), onOpenVoiceSettings: () => { openedSettings += 1; }, onShowToast: msg => toasts.push(msg), onTriggerVoice: action => triggers.push(action) });
  assert.equal(openedSettings, 1);
  assert.equal(triggers.length, 0);
  assert.match(toasts[0] ?? "", /开启语音功能/);
  handleVoiceHotkeyTrigger({ voiceConfig: makeVoiceCfg({ enabled: true }), onOpenVoiceSettings: () => { openedSettings += 1; }, onShowToast: msg => toasts.push(msg), onTriggerVoice: action => triggers.push(action) });
  assert.deepEqual(triggers, ["toggle"]);

  // 唤醒词待命条件与 PCM 推送命中后立即释放轨道 + voiceWakeStop
  const readyKws = makeKwsStatus({ state: "ready", runtimeInstalled: true, installed: true });
  assert.equal(shouldRunWakeWordStandby({ voiceConfig: makeVoiceCfg({ wakeWordEnabled: false }), localKwsStatus: readyKws, voiceModeActive: false, isSpeaking: false }), false);
  assert.equal(shouldRunWakeWordStandby({ voiceConfig: makeVoiceCfg({ wakeWordEnabled: true }), localKwsStatus: readyKws, voiceModeActive: true, isSpeaking: false }), false);
  assert.equal(shouldRunWakeWordStandby({ voiceConfig: makeVoiceCfg({ wakeWordEnabled: true }), localKwsStatus: readyKws, voiceModeActive: false, isSpeaking: true }), false);
  assert.equal(shouldRunWakeWordStandby({ voiceConfig: makeVoiceCfg({ wakeWordEnabled: true }), localKwsStatus: readyKws, voiceModeActive: false, isSpeaking: false }), true);

  let tracksStopped = 0, wakeStopCount = 0, pushedFrames = 0;
  let detectedPhrase: string | null = null;
  let standbyProcCb: ((ev: { inputBuffer: { getChannelData: (ch: number) => Float32Array } }) => void) | null = null;
  const ctrl = createWakeWordStandbyController({
    onDetected: phrase => { detectedPhrase = phrase; },
    deps: {
      wakeProbe: async () => ({ available: true, reason: null }),
      wakeStart: async () => ({ ok: true }),
      wakePush: async () => { pushedFrames += 1; return { detected: pushedFrames >= 2, phrase: pushedFrames >= 2 ? "nihao_paisi" : null }; },
      wakeStop: async () => { wakeStopCount += 1; return { ok: true }; },
      getUserMedia: async () => ({ getTracks: () => [{ stop() { tracksStopped += 1; } }] }) as unknown as MediaStream,
      createAudioContext: () => ({
        sampleRate: 16_000, destination: {},
        createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
        createScriptProcessor: () => ({ set onaudioprocess(fn: typeof standbyProcCb) { standbyProcCb = fn; }, connect() {}, disconnect() {} }),
        createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
        close: () => Promise.resolve(),
      }) as unknown as AudioContext,
    },
  });
  assert.equal(await ctrl.start("nihao_paisi"), true);
  assert.equal(ctrl.isRunning(), true);
  standbyProcCb!({ inputBuffer: { getChannelData: () => new Float32Array(160).fill(0.05) } });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(detectedPhrase, null);
  assert.equal(tracksStopped, 0);
  standbyProcCb!({ inputBuffer: { getChannelData: () => new Float32Array(160).fill(0.1) } });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(detectedPhrase, "nihao_paisi");
  assert.equal(ctrl.isRunning(), false);
  assert.equal(tracksStopped, 1, "命中唤醒词后必须立即释放麦克风轨道");
  assert.equal(wakeStopCount, 1, "命中唤醒词后必须调用 voiceWakeStop()");
  pushedFrames = 0;
  assert.equal(await ctrl.start("hai_paisi"), true);
  ctrl.stop();
  assert.equal(ctrl.isRunning(), false);
  assert.equal(tracksStopped, 2);
  assert.equal(wakeStopCount, 2);
});

test("6. listenVoiceHotkey 走 voice_hotkey_wait 长等待、序贯推进、closed/cleanup/unsupported 安全退出", async t => {
  const prevWin = (globalThis as { window?: unknown }).window;
  t.after(() => { Object.defineProperty(globalThis, "window", { configurable: true, value: prevWin }); });
  const setMockInvoke = (fn: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>) => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI__: { core: { invoke: fn } } } });
  };

  // 6A. 首次不传 afterSeq -> fired=true 触发 handler -> 下一轮传 { afterSeq: 1 } -> closed=true 自动退出
  const callsA: { cmd: string; args?: Record<string, unknown> }[] = [];
  let firedA = 0;
  setMockInvoke(async (cmd, args) => {
    callsA.push({ cmd, ...(args ? { args } : {}) });
    if (callsA.length === 1) return { seq: 1, fired: true, closed: false };
    return { seq: 1, fired: false, closed: true };
  });
  const stopA = listenVoiceHotkey(() => { firedA += 1; });
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(firedA, 1);
  assert.equal(callsA.length, 2);
  assert.equal(callsA[0]?.cmd, "voice_hotkey_wait");
  assert.deepEqual(callsA[0]?.args, {});
  assert.deepEqual(callsA[1]?.args, { afterSeq: 1 });
  stopA();

  // 6B. cleanup 后不再触发 handler 也不继续下一轮轮询
  let callsB = 0, firedB = 0;
  const gateB: { resolve: ((v: unknown) => void) | null } = { resolve: null };
  setMockInvoke(async () => { callsB += 1; return await new Promise(resolve => { gateB.resolve = resolve; }); });
  const stopB = listenVoiceHotkey(() => { firedB += 1; });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(callsB, 1);
  stopB();
  gateB.resolve?.({ seq: 2, fired: true, closed: false });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(firedB, 0);
  assert.equal(callsB, 1);

  // 6C. 抛 unsupported 时立刻退出不空转
  let callsC = 0;
  setMockInvoke(async () => { callsC += 1; throw "unsupported"; });
  const stopC = listenVoiceHotkey(() => {});
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(callsC, 1);
  stopC();
});

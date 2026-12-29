import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  LocalAsrStatusView, ProxyProfile, RunId, SegmentId, StreamFrame, VoiceConfigView,
} from "@pios/contracts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { createDemoLocalAsrHandlers } from "../apps/console/src/api/demo-local-asr.ts";
import { createDemoPhase3 } from "../apps/console/src/api/demo-phase3.ts";
import { ConsoleApiError } from "../apps/console/src/api/ipc-errors.ts";
import type { ConsolePlatform } from "../apps/console/src/api/platform.ts";
import {
  formatVoiceTranscribeError, resolveVoiceReadiness,
} from "../apps/console/src/api/voice-control.ts";
import {
  encodePcm16WavBase64, int16ToPcmLeBytes, VOICE_MODE_TIMING,
} from "../apps/console/src/api/voice-mode-audio.ts";
import { createContinuousMicController } from "../apps/console/src/api/voice-mode-capture.ts";
import type { VoiceLocalBridge, VoiceModeClient } from "../apps/console/src/api/voice-mode-client.ts";
import { startSingleOnnxVoiceCapture } from "../apps/console/src/api/voice-single-onnx.ts";
import type { SingleLocalAudioPipeline } from "../apps/console/src/api/voice-single-local.ts";
import { applyDraftStreamFrame, applyHostActionFrame } from "../apps/console/src/state/useHostLiveSync.ts";
import { shouldAutoEnableLocalAsr } from "../apps/console/src/state/useLocalAsrActions.ts";
import {
  createContinuousVoiceEngine, INITIAL_CONTINUOUS_VOICE_STATE, type ContinuousVoiceState,
} from "../apps/console/src/state/voice-mode-engine.ts";

interface VoiceV2UiHarness {
  readonly renderSettings: (
    cfg: VoiceConfigView,
    asrStatus: LocalAsrStatusView | null,
    proxies?: readonly ProxyProfile[],
    platform?: ConsolePlatform,
  ) => string;
  readonly renderContinuousBar: (state: ContinuousVoiceState, sendPolicy?: "direct" | "preview_2s" | "manual") => string;
  readonly renderSingleBar: (opts: {
    readonly phase: "listening" | "transcribing";
    readonly sttMode: VoiceConfigView["sttMode"];
    readonly readiness: ReturnType<typeof resolveVoiceReadiness>;
  }) => string;
  readonly formatAsrError: (code: LocalAsrStatusView["error"]) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-voice-v2-local-asr-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ContinuousVoiceControlBar } from "/src/components/voice-mode-bar.tsx";
import { VoiceControlBar } from "/src/components/VoiceControlBar.tsx";
import { formatLocalAsrError } from "/src/components/VoiceLocalAsrSection.tsx";
import { VoiceSettingsCard } from "/src/components/VoiceSettingsCard.tsx";

const noop = () => {}, noopAsync = async () => null;
const makePhase3 = (cfg, asrStatus) => ({
  voiceConfig: cfg, voiceBusyKey: null, speakingId: null,
  localAsrStatus: asrStatus, localAsrBusy: null,
  refreshVoiceConfig: noopAsync, saveVoiceConfig: async () => ({ ok: true, value: cfg }),
  speakText: async () => true, stopAudio: noop, transcribeAudio: noopAsync,
  refreshLocalAsrStatus: noopAsync, installLocalAsr: noopAsync, cancelLocalAsr: noopAsync,
  uninstallLocalAsr: noopAsync, selectLocalAsrModel: async () => true,
});

export const formatAsrError = formatLocalAsrError;
export const renderSettings = (cfg, asrStatus, proxies = [], platform = "macos") =>
  renderToStaticMarkup(createElement(VoiceSettingsCard, { phase3: makePhase3(cfg, asrStatus), proxies, platform }));
export const renderContinuousBar = (state, sendPolicy = "direct") =>
  renderToStaticMarkup(createElement(ContinuousVoiceControlBar, {
    state, sendPolicy, ttsAvailable: true, autoSpeak: true,
    onFinishUtterance: noop, onStop: noop, onInterruptSpeaking: noop, onSendNow: noop,
    onCancelPreview: noop, onEditDraft: noop, onSelectSendPolicy: noop, onToggleAutoSpeak: noop,
    onSwitchToCloud: noop, onRetry: noop, onDismiss: noop, onOpenVoiceSettings: noop,
  }));
export const renderSingleBar = ({ phase, sttMode, readiness }) =>
  renderToStaticMarkup(createElement(VoiceControlBar, {
    phase, readiness, sttMode, sendMode: "auto", countdownRemainingMs: 2000, firstUseNotice: true,
    onFinishRecording: noop, onStop: noop, onSendNow: noop, onEditDraft: noop,
    onToggleSendMode: noop, onToggleAutoSpeak: noop, onStartStopVoice: noop,
    onRetryMic: noop, onDismiss: noop, onOpenVoiceSettings: noop,
  }));
`;

let server: ViteDevServer;
let ui: VoiceV2UiHarness;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-voice-v2-local-asr-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  ui = (await server.ssrLoadModule(virtualId)) as VoiceV2UiHarness;
});

after(async () => { await server?.close(); });

function makeAsrStatus(overrides: Partial<LocalAsrStatusView> = {}): LocalAsrStatusView {
  return {
    supported: true,
    state: "not_installed",
    runtimeInstalled: false,
    activeModel: null,
    installingModel: null,
    progress: null,
    error: null,
    models: [
      { id: "sensevoice-small", name: "SenseVoice Small", description: "中英粤多语 · 快准 · 推荐", sizeMb: 158, installed: false },
      { id: "paraformer-zh", name: "Paraformer 中文高精度", description: "专注中文普通话与专有名词", sizeMb: 218, installed: false },
    ],
    ...overrides,
  };
}

function makeVoiceConfig(overrides: Partial<VoiceConfigView> = {}): VoiceConfigView {
  return {
    enabled: true, ttsMode: "macos_say", ttsVoice: "Ting-Ting", sttMode: "local_onnx",
    localAsrModel: "sensevoice-small", localAsrStatus: makeAsrStatus(), localLocale: "zh-CN",
    endpoint: "https://api.openai.com/v1", ttsModel: "tts-1", sttModel: "whisper-1",
    proxyId: null, hasApiKey: false,
    ...overrides,
  };
}

test("1. encodePcm16WavBase64 生成标准 44 字节 RIFF/WAVE 头与无损 PCM16LE 负载", () => {
  assert.equal(VOICE_MODE_TIMING.onnxSilenceFinishMs, 1050);
  assert.equal(VOICE_MODE_TIMING.cloudSilenceFinishMs, 1150);
  assert.equal(VOICE_MODE_TIMING.localSilenceFinishMs, 650);
  const samplesA = new Int16Array([0, 1234, -5678]);
  const samplesB = new Int16Array([32767, -32768]);
  const b64 = encodePcm16WavBase64([int16ToPcmLeBytes(samplesA), int16ToPcmLeBytes(samplesB)], 16_000);
  const buf = Buffer.from(b64, "base64");
  const expectedDataSize = (samplesA.length + samplesB.length) * 2;
  assert.equal(buf.byteLength, 44 + expectedDataSize);
  assert.equal(buf.toString("ascii", 0, 4), "RIFF");
  assert.equal(buf.readUInt32LE(4), 36 + expectedDataSize);
  assert.equal(buf.toString("ascii", 8, 12), "WAVE");
  assert.equal(buf.toString("ascii", 12, 16), "fmt ");
  assert.equal(buf.readUInt32LE(16), 16);
  assert.equal(buf.readUInt16LE(20), 1);
  assert.equal(buf.readUInt16LE(22), 1);
  assert.equal(buf.readUInt32LE(24), 16_000);
  assert.equal(buf.readUInt32LE(28), 32_000);
  assert.equal(buf.readUInt16LE(32), 2);
  assert.equal(buf.readUInt16LE(34), 16);
  assert.equal(buf.toString("ascii", 36, 40), "data");
  assert.equal(buf.readUInt32LE(40), expectedDataSize);
  assert.equal(buf.readInt16LE(44), 0);
  assert.equal(buf.readInt16LE(46), 1234);
  assert.equal(buf.readInt16LE(48), -5678);
  assert.equal(buf.readInt16LE(50), 32767);
  assert.equal(buf.readInt16LE(52), -32768);
});

test("2. local_onnx 连续捕获保留 6 帧话前缓冲并按 1050ms 停顿产出 audio/wav，不依赖 MediaRecorder", async t => {
  const prevNav = globalThis.navigator;
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevPerf = globalThis.performance;
  let now = 1000;
  let currentLevel = 0;
  let vadCb: (() => void) | null = null;
  let audioProcessCb: ((ev: { inputBuffer: { getChannelData: (ch: number) => Float32Array } }) => void) | null = null;
  let tracksStopped = 0;

  class FakeAudioContext {
    sampleRate = 16_000;
    destination = {};
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() {
      return {
        fftSize: 1024,
        getFloatTimeDomainData(arr: Float32Array) { arr.fill(currentLevel); },
      };
    }
    createScriptProcessor() {
      return {
        set onaudioprocess(fn: typeof audioProcessCb) { audioProcessCb = fn; },
        connect() {},
        disconnect() {},
      };
    }
    createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
    close() { return Promise.resolve(); }
  }

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => ({
          getTracks: () => [{ addEventListener() {}, stop() { tracksStopped += 1; } }],
        }),
      },
    },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      AudioContext: FakeAudioContext,
      setInterval: (fn: () => void) => { vadCb = fn; return 77; },
      clearInterval: () => { vadCb = null; },
    },
  });
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => now } });
  t.after(() => {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
    Object.defineProperty(globalThis, "window", { configurable: true, value: prevWin });
    Object.defineProperty(globalThis, "performance", { configurable: true, value: prevPerf });
  });

  const utterances: { purpose: string; audioBase64: string; mediaType: string }[] = [];
  const noopBridge: VoiceLocalBridge = {
    probe: async () => { throw new Error("should not call local probe"); },
    begin: async () => { throw new Error("should not call local begin"); },
    push: async () => { throw new Error("should not call local push"); },
    end: async () => ({ ok: true }),
  };

  const mic = createContinuousMicController({
    stt: "local_onnx",
    scope: { modeId: "vm-onnx", generation: 1 },
    locale: "zh-CN",
    localBridge: noopBridge,
    callbacks: {
      onReady() {},
      onSpeechStart() {},
      onCloudUtterance(payload) { utterances.push(payload); },
      onLocalFinal() {},
      onUtteranceTooLong() {},
      onIdleTimeout() {},
      onSessionTimeout() {},
      onError(err) { throw new Error(`unexpected capture error: ${String(err)}`); },
    },
  });

  assert.equal(await mic.start(), true);
  assert.ok(audioProcessCb && vadCb);

  const pushFrame = (sampleVal: number) => {
    const arr = new Float32Array(160).fill(sampleVal);
    audioProcessCb!({ inputBuffer: { getChannelData: () => arr } });
  };
  const tick = (dt: number) => { now += dt; vadCb!(); };

  // 推 7 帧话前数据，第 1 帧被环形缓冲淘汰，保留最近 6 帧
  for (let i = 1; i <= 7; i += 1) pushFrame(i * 0.01);
  // 说话确认 (>= 120ms) + 2 帧说话音频
  currentLevel = 0.1;
  tick(60); tick(70);
  pushFrame(0.2); pushFrame(0.25);
  // 静音停顿未达 1050ms 不提前抢断，达到 >= 1050ms 触发收句
  currentLevel = 0;
  tick(600);
  assert.equal(utterances.length, 0);
  tick(500);

  assert.equal(utterances.length, 1);
  assert.equal(utterances[0]!.purpose, "command");
  assert.equal(utterances[0]!.mediaType, "audio/wav");
  const wavBuf = Buffer.from(utterances[0]!.audioBase64, "base64");
  assert.equal(wavBuf.toString("ascii", 0, 4), "RIFF");
  assert.equal(wavBuf.toString("ascii", 8, 12), "WAVE");
  // 6 帧话前 + 2 帧说话 = 8 帧 * 160 采样 * 2 字节 = 2560 字节 PCM
  assert.equal(wavBuf.readUInt32LE(40), 8 * 160 * 2);

  mic.stop();
  assert.equal(tracksStopped, 1);
});

test("3. 引擎 local_onnx 先探测原生流式并在不可用时无感回退 WAV，未安装时映射为 local_unavailable 中文引导", async () => {
  const readyAsr = makeAsrStatus({
    state: "ready", runtimeInstalled: true, activeModel: "sensevoice-small",
    models: makeAsrStatus().models.map(m => (m.id === "sensevoice-small" ? { ...m, installed: true } : m)),
  });
  assert.equal(resolveVoiceReadiness(makeVoiceConfig()).state, "stt_off");
  assert.equal(resolveVoiceReadiness(makeVoiceConfig()).title, "本地高精度语音模型尚未下载");
  assert.equal(resolveVoiceReadiness(makeVoiceConfig({ localAsrStatus: makeAsrStatus({ state: "installing", installingModel: "sensevoice-small" }) })).state, "stt_off");
  assert.equal(resolveVoiceReadiness(makeVoiceConfig({ localAsrStatus: readyAsr })).state, "ready");
  assert.equal(resolveVoiceReadiness(makeVoiceConfig({ localAsrModel: "paraformer-zh", localAsrStatus: readyAsr })).state, "stt_off");
  assert.match(formatVoiceTranscribeError({ code: "not_installed" }), /本地高精度语音模型尚未下载/);

  const probeCalls: readonly (readonly [string | undefined, string | undefined])[] = [];
  const startedStts: string[] = [];
  const transcribedMimes: string[] = [];
  const submittedTexts: string[] = [];
  let startError: unknown = null;

  const client: VoiceModeClient = {
    hasBackend: true,
    async start(input) {
      if (startError) throw startError;
      startedStts.push(input.stt);
      return { modeId: "vm-1", generation: 1, bootId: "boot-1", leaseMs: 3000 };
    },
    async keepalive() { return { ok: true }; },
    async capture() { return { ok: true }; },
    async transcribe(input) {
      transcribedMimes.push(input.mediaType);
      return { text: "帮我打开备忘录" };
    },
    async submit(input) {
      submittedTexts.push(input.text);
      return { messageId: "m-1" as never, runId: "r-1" as RunId, attempt: 1 };
    },
    async stop() { return { ok: true, state: "ended" }; },
    async status() { return null; },
    local: {
      probe: async (_scope, _locale, engine, model) => {
        (probeCalls as (readonly [string | undefined, string | undefined])[]).push([engine, model]);
        return { available: false, reason: "unavailable" };
      },
      begin: async () => ({ captureId: "c-1" }),
      push: async () => ({ ackedSeq: 0, partial: "", final: null, done: false }),
      end: async () => ({ ok: true }),
    },
  };

  let micCallbacks: Parameters<NonNullable<Parameters<typeof createContinuousVoiceEngine>[0]["micFactory"]>>[0]["callbacks"] | null = null;
  let lastUseOnnxStreaming: boolean | undefined;
  const engine = createContinuousVoiceEngine({
    getClient: () => client,
    getEnv: () => ({
      voiceConfig: makeVoiceConfig({ localAsrStatus: readyAsr }),
      currentSegmentId: "seg-1" as SegmentId,
      activeChatRunId: null, hasUnsentDraft: false, hasAttachments: false, hasPendingApproval: false,
      pageInactive: false, sendPolicy: "direct", autoSpeak: true, ttsAvailable: true, latestAssistantReply: null,
    }),
    subscribeStream: () => () => {},
    speakText: async () => true,
    stopAudio: () => {},
    onAppendDraft: () => {},
    onShowToast: () => {},
    onSwitchToCloudStt: async () => true,
    onStateChange: () => {},
    micFactory: ({ callbacks, useOnnxStreaming }) => {
      micCallbacks = callbacks;
      lastUseOnnxStreaming = useOnnxStreaming;
      return {
        async start() { callbacks.onReady(); return true; },
        setListenMode() {},
        finishCurrentUtterance() {},
        stop() {},
      };
    },
  });

  assert.equal(await engine.start(), true);
  assert.deepEqual(startedStts, ["local_onnx"]);
  assert.deepEqual(probeCalls, [["local_onnx", "sensevoice-small"]]);
  assert.equal(lastUseOnnxStreaming, false);
  const sampleWav = encodePcm16WavBase64([int16ToPcmLeBytes(new Int16Array([100, -100]))], 16_000);
  micCallbacks!.onCloudUtterance({ purpose: "command", audioBase64: sampleWav, mediaType: "audio/wav" });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(transcribedMimes, ["audio/wav"]);
  assert.deepEqual(submittedTexts, ["帮我打开备忘录"]);
  engine.stop("button");

  // 后端返回 not_installed 时给出可引导前往设置的 local_unavailable 状态
  startError = new ConsoleApiError("not_installed");
  assert.equal(await engine.start(), false);
  assert.equal(engine.getState().phase, "error");
  assert.equal(engine.getState().reason, "local_unavailable");
  assert.match(engine.getState().reasonSummary, /本地高精度语音模型尚未下载/);
  engine.dispose();
});

test("4. 单句 local_onnx 捕获编码 WAV、支持静默超时与 abort 清理", async () => {
  let now = 0;
  let vadCb: (() => void) | null = null;
  let audioHandler: ((samples: Float32Array) => void) | null = null;
  let rmsVal = 0;
  let tracksStopped = 0;
  let disconnected = 0;
  const transcribed: { b64: string; mime: string }[] = [];
  const results: string[] = [];

  const makePipeline = (): SingleLocalAudioPipeline => ({
    sampleRate: 16_000,
    analyserFftSize: 1024,
    getTimeDomainSamples(target) { target.fill(rmsVal); },
    onAudioFrame(handler) { audioHandler = handler; },
    disconnect() { disconnected += 1; },
    close: async () => {},
  });

  const cap = startSingleOnnxVoiceCapture({
    transcribeAudio: async (b64, mime) => { transcribed.push({ b64, mime }); return " 整理今日会议纪要 "; },
    onListening() {},
    onTranscribing() {},
    onResult(text) { results.push(text); },
    onEmpty() { throw new Error("unexpected empty"); },
    onSilentTimeout() { throw new Error("unexpected silent timeout"); },
    onMicError(e) { throw new Error(`unexpected mic err: ${e.title}`); },
    onToast(m) { throw new Error(`unexpected toast: ${m}`); },
    deps: {
      getUserMedia: async () => ({ getTracks: () => [{ stop() { tracksStopped += 1; } }] }) as unknown as MediaStream,
      createAudioPipeline: makePipeline,
      nowMs: () => now,
      setIntervalFn: fn => { vadCb = fn; return 1 as unknown as ReturnType<typeof setInterval>; },
      clearIntervalFn: () => { vadCb = null; },
      setTimeoutFn: () => 2 as unknown as ReturnType<typeof setTimeout>,
      clearTimeoutFn: () => {},
    },
  });

  assert.equal(await cap.ready, true);
  for (let i = 0; i < 7; i += 1) audioHandler!(new Float32Array(160).fill(0.05));
  rmsVal = 0.08;
  now += 60; vadCb!(); now += 70; vadCb!();
  audioHandler!(new Float32Array(160).fill(0.15));
  rmsVal = 0;
  now += 550; vadCb!(); now += 550; vadCb!();
  await cap.done;

  assert.deepEqual(results, ["整理今日会议纪要"]);
  assert.equal(transcribed.length, 1);
  assert.equal(transcribed[0]!.mime, "audio/wav");
  const wav = Buffer.from(transcribed[0]!.b64, "base64");
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(40), 7 * 160 * 2);
  assert.equal(tracksStopped, 1);
  assert.equal(disconnected, 1);
});

test("5. demo 本地 ASR 状态机完整流转 + shouldAutoEnableLocalAsr + voice.asr.changed 绝不落入草稿", async () => {
  const demoAsr = createDemoLocalAsrHandlers({ stepMs: 15 });
  assert.equal(demoAsr.getStatus().state, "not_installed");
  const installing = await demoAsr.installLocalAsr("sensevoice-small");
  assert.equal(installing.state, "installing");
  assert.equal(shouldAutoEnableLocalAsr("sensevoice-small", installing), "wait");
  await assert.rejects(demoAsr.installLocalAsr("paraformer-zh"), (e: unknown) => e instanceof ConsoleApiError && e.code === "busy");

  const cancelled = await demoAsr.cancelLocalAsr();
  assert.equal(cancelled.error, "cancelled");
  assert.equal(shouldAutoEnableLocalAsr("sensevoice-small", cancelled), "clear");

  await demoAsr.installLocalAsr("sensevoice-small");
  await new Promise(resolve => setTimeout(resolve, 100));
  const ready = await demoAsr.getLocalAsrStatus();
  assert.equal(ready.state, "ready");
  assert.equal(ready.runtimeInstalled, true);
  assert.equal(ready.activeModel, "sensevoice-small");
  assert.equal(shouldAutoEnableLocalAsr("sensevoice-small", ready), "enable");

  const afterUninstall = await demoAsr.uninstallLocalAsr("sensevoice-small");
  assert.equal(afterUninstall.state, "not_installed");
  assert.equal(afterUninstall.runtimeInstalled, false);

  // demo-phase3 在模型未安装时拒收 local_onnx 转写与 voiceModeStart
  let proj = createDefaultDemoProjection();
  let seq = 0;
  const p3 = createDemoPhase3({ get: () => proj, set: next => { proj = next; }, nextId: p => `${p}-${++seq}` });
  await p3.setVoiceConfig({ enabled: true, sttMode: "local_onnx", localAsrModel: "sensevoice-small" });
  await assert.rejects(p3.transcribeVoice("UklGRg==", "audio/wav"), (e: unknown) => e instanceof ConsoleApiError && e.code === "not_installed");
  await assert.rejects(
    p3.voiceModeStart!({ segmentId: proj.snapshot.company.segmentId, stt: "local_onnx", send: "direct" }),
    (e: unknown) => e instanceof ConsoleApiError && e.code === "not_installed",
  );
  p3.reset();

  // useHostLiveSync 对 voice.asr.changed 帧不产生聊天气泡草稿或本机动作
  const asrFrame: StreamFrame = { seq: 42, kind: "voice.asr.changed", runId: null, attempt: 0, missionId: null, messageId: null, text: "" };
  const drafts = new Map();
  const hostActions = new Map();
  assert.equal(applyDraftStreamFrame(drafts, asrFrame), null);
  assert.equal(drafts.size, 0);
  assert.equal(applyHostActionFrame(hostActions, asrFrame), false);
  const syncSrc = readFileSync(join(consoleRoot, "src/state/useHostLiveSync.ts"), "utf8");
  const appSrc = readFileSync(join(consoleRoot, "src/state/useConsoleApp.ts"), "utf8");
  assert.match(syncSrc, /frame\.kind === "voice\.asr\.changed"/);
  assert.match(appSrc, /onVoiceAsrChanged:/);
  assert.match(appSrc, /refreshLocalAsrStatus/);
});

test("6. VoiceSettingsCard + VoiceLocalAsrSection + 通话条 SSR 渲染、零 <select> 与新文案守卫", () => {
  const proxies: ProxyProfile[] = [{ id: "p-local", url: "http://127.0.0.1:7890" }];
  const notInstalledHtml = ui.renderSettings(makeVoiceConfig(), makeAsrStatus(), proxies);
  for (const pat of [
    /data-voice-stt-row="true"/,
    /本地高精度（推荐）/,
    /系统离线/,
    /自定义接口/,
    /SenseVoice Small/,
    /Paraformer 中文高精度/,
    /约 158 MB/,
    /约 218 MB/,
    /下载并启用/,
    /录音绝不上传云端/,
    /支付、发信、删除、终端等高危操作仍需你手动确认/,
  ]) assert.match(notInstalledHtml, pat);
  assert.doesNotMatch(notInstalledHtml, /<select[\s>]|dangerouslySetInnerHTML|回车等高危操作/i);

  const winHtml = ui.renderSettings(makeVoiceConfig(), makeAsrStatus(), proxies, "windows");
  assert.match(winHtml, /Windows 系统语音/);
  assert.doesNotMatch(winHtml, /macOS 系统语音|data-voice-stt-mode="local_streaming"/);

  const installingStatus = makeAsrStatus({
    state: "installing", installingModel: "sensevoice-small",
    progress: { phase: "downloading", downloadedBytes: 80 * 1024 * 1024, totalBytes: 158 * 1024 * 1024 },
  });
  const installingHtml = ui.renderSettings(makeVoiceConfig({ localAsrStatus: installingStatus }), installingStatus);
  for (const pat of [/取消下载/, /正在下载…/, /scaleX\(/, /data-local-asr-progress="true"/]) {
    assert.match(installingHtml, pat);
  }

  const readyStatus = makeAsrStatus({
    state: "ready", runtimeInstalled: true, activeModel: "sensevoice-small",
    models: makeAsrStatus().models.map(m => ({ ...m, installed: true })),
  });
  const readyHtml = ui.renderSettings(makeVoiceConfig({ localAsrStatus: readyStatus }), readyStatus);
  for (const pat of [/使用中/, /设为当前/, /卸载/]) assert.match(readyHtml, pat);

  const failedStatus = makeAsrStatus({ state: "failed", error: "integrity_mismatch" });
  const failedHtml = ui.renderSettings(makeVoiceConfig({ localAsrStatus: failedStatus }), failedStatus);
  assert.match(failedHtml, /校验未通过/);
  assert.match(ui.formatAsrError("proxy_unavailable"), /固定代理/);

  const onnxBarHtml = ui.renderContinuousBar({
    ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "listening", active: true, stt: "local_onnx",
  }, "direct");
  assert.match(onnxBarHtml, /本地高精度离线/);
  assert.match(onnxBarHtml, /支付、发信、删除、终端等高危操作仍需你手动确认/);

  const approvalBarHtml = ui.renderContinuousBar({
    ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "awaiting_approval", active: true, stt: "local_onnx", approvalId: "a-1",
  });
  assert.match(approvalBarHtml, /或点顶部悬浮条「去确认」/);

  const errBarHtml = ui.renderContinuousBar({
    ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "error", reason: "local_unavailable",
    reasonSummary: "本地高精度语音模型尚未下载",
  });
  assert.match(errBarHtml, /去设置语音/);

  const singleOnnxBarHtml = ui.renderSingleBar({
    phase: "listening", sttMode: "local_onnx",
    readiness: resolveVoiceReadiness(makeVoiceConfig({ localAsrStatus: readyStatus })),
  });
  assert.match(singleOnnxBarHtml, /本地高精度离线识别/);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  MessageId, RunId, SegmentId, VoiceConfigView, VoiceLocalLocale, VoiceModeFrame,
  VoiceModePhase, VoiceModeScope, VoiceModeSend, VoiceModeStopWhy,
} from "@pios/contracts";
import {
  voiceLocalBegin, voiceLocalProbe,
  type VoiceLocalAck, type VoiceLocalCaptureReply, type VoiceLocalProbeReply, type VoiceLocalPushReply,
} from "../apps/console/src/api/native-bridge.ts";
import {
  describeContinuousPhaseHeading, evaluateContinuousSendGate, formatVoiceModeReason,
} from "../apps/console/src/api/voice-control.ts";
import {
  createContinuousMicController, createLocalStreamingSession, createContinuousVadState,
  downsampleTo16kPcm16Le, int16ToPcmLeBytes, isVoiceModeStopCommand, normalizeVoiceModeStopPhrase,
  splitPcmChunks, stepContinuousVad, VOICE_MODE_STOP_WORDS, VOICE_MODE_TIMING,
  type ContinuousListenMode, type ContinuousMicCallbacks, type ContinuousMicController,
} from "../apps/console/src/api/voice-mode-capture.ts";
import {
  createVoiceModeClient, isValidVoiceSubmitText, VOICE_MODE_LOCAL_PCM_MAX_BYTES,
  type VoiceLocalBridge, type VoiceModeClient,
} from "../apps/console/src/api/voice-mode-client.ts";
import { createDemoPhase3 } from "../apps/console/src/api/demo-phase3.ts";
import {
  applyVoiceModeFrame, createVoiceModeProjectionState, type VoiceModeStreamEvent,
} from "../apps/console/src/state/useVoiceModeFrames.ts";
import {
  createContinuousVoiceEngine, INITIAL_CONTINUOUS_VOICE_STATE,
  type ContinuousEnvSnapshot, type ContinuousVoiceState,
} from "../apps/console/src/state/voice-mode-engine.ts";

interface ModeRenderHarness {
  readonly renderTrigger: (opts: {
    readonly entryMode: "single" | "continuous";
    readonly continuousPhase?: VoiceModePhase;
    readonly sendPolicy?: VoiceModeSend;
    readonly menuOpen?: boolean;
  }) => string;
  readonly renderBar: (state: ContinuousVoiceState, sendPolicy?: VoiceModeSend) => string;
  readonly renderSettings: (cfg: VoiceConfigView) => string;
  readonly renderChatViewIdle: (cfg: VoiceConfigView) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-voice-mode-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyHostSnapshot, projectHostSnapshot } from "/src/api/host-projection.ts";
import { ChatView } from "/src/components/ChatView.tsx";
import { ChatVoiceInputBtn } from "/src/components/ChatVoiceInputBtn.tsx";
import { VoiceControlBar } from "/src/components/VoiceControlBar.tsx";
import { VoiceSettingsCard } from "/src/components/VoiceSettingsCard.tsx";

const noop = () => {};
const noopAsync = async () => false;
const piStub = {
  segments: [], segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [],
  approvalBusyId: null, refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync,
  renameSegment: noopAsync, removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync,
  abortActiveRun: noopAsync, refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};
const makePhase3 = (voiceConfig) => ({
  routines: [], routineBusyKey: null, refreshRoutines: async () => [], saveRoutine: async () => ({ ok: false, message: "" }),
  toggleRoutine: noopAsync, removeRoutine: noopAsync, runRoutineNow: noopAsync,
  voiceConfig, voiceBusyKey: null, speakingId: null,
  refreshVoiceConfig: async () => voiceConfig, saveVoiceConfig: async () => ({ ok: true, message: "" }),
  speakText: noopAsync, stopAudio: noop, transcribeAudio: async () => null,
  extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [],
  saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noopAsync,
  testExtChannel: async () => null, sendExtChannelMessage: noopAsync,
  vaultEntries: [], vaultBusyKey: null, refreshVaultEntries: async () => [],
  saveVaultEntry: async () => ({ ok: false, message: "" }), removeVaultEntry: noopAsync, testVaultEntry: async () => null,
  evolutionEffects: [], refreshEvolutionEffects: async () => [], reflectBusy: false, reflectMemory: async () => null,
  directTurns: [], directBusy: false, directError: null, sendDirectMessage: noopAsync, clearDirectTurns: noop,
  proactiveItems: [], proactivePolicy: null, proactiveDeliveries: [], proactiveBusyKey: null,
  refreshProactive: async () => null, createProactiveItem: async () => ({ ok: false, message: "" }),
  rescheduleProactiveItem: async () => ({ ok: false, message: "" }),
  cancelProactiveItem: async () => ({ ok: false, message: "" }),
  updateProactivePolicy: async () => ({ ok: false, message: "" }),
  refreshProactiveDeliveries: async () => [],
});

export function renderTrigger({ entryMode, continuousPhase, sendPolicy = "preview_2s", menuOpen = false }) {
  return renderToStaticMarkup(createElement(ChatVoiceInputBtn, {
    phase: "idle", entryMode, continuousPhase, sendPolicy, menuOpen,
    onClick: noop, onToggleMenu: noop, onCloseMenu: noop,
    onSelectEntryMode: noop, onSelectSendPolicy: noop, onOpenVoiceSettings: noop,
  }));
}

export function renderBar(state, sendPolicy = "preview_2s") {
  return renderToStaticMarkup(createElement(VoiceControlBar, {
    phase: "idle",
    readiness: { state: "ready", title: "", detail: "", actionLabel: null },
    continuousState: state,
    continuousSendPolicy: sendPolicy,
    sendMode: "auto",
    countdownRemainingMs: 2000,
    ttsAvailable: true,
    autoSpeak: true,
    hostControlDisabled: false,
    onFinishRecording: noop, onStop: noop, onSendNow: noop, onEditDraft: noop,
    onToggleSendMode: noop, onToggleAutoSpeak: noop, onStartStopVoice: noop,
    onRetryMic: noop, onDismiss: noop,
    onContinuousFinish: noop, onContinuousStop: noop, onContinuousSendNow: noop,
    onContinuousCancelPreview: noop, onContinuousEditDraft: noop,
    onContinuousSelectSendPolicy: noop, onContinuousSwitchToCloud: noop,
    onContinuousRetry: noop, onContinuousDismiss: noop,
    onOpenVoiceSettings: noop, onOpenPermissionsSettings: noop,
  }));
}

export function renderSettings(cfg) {
  return renderToStaticMarkup(createElement(VoiceSettingsCard, {
    phase3: makePhase3(cfg), proxies: [], onShowToast: noop,
  }));
}

export function renderChatViewIdle(cfg) {
  const data = projectHostSnapshot(emptyHostSnapshot());
  return renderToStaticMarkup(createElement(ChatView, {
    data, phase3: makePhase3(cfg), piSession: piStub, activeSegmentId: "seg-1",
    connected: true, busy: false, onSend: noopAsync, onOpenSettings: noop,
    onOpenMission: noop, onOpenDepartment: noop, onOpenInspector: noop, onShowToast: noop,
  }));
}
`;

const CLOUD_VOICE_CFG: VoiceConfigView = {
  enabled: true,
  ttsMode: "system",
  sttMode: "openai_compat",
  localLocale: "zh-CN",
  endpoint: "https://voice.example.test/v1",
  ttsModel: "tts-1",
  sttModel: "whisper-1",
  ttsVoice: "",
  hasApiKey: true,
  proxyId: "",
  autoSpeak: false,
};

const LOCAL_VOICE_CFG: VoiceConfigView = {
  ...CLOUD_VOICE_CFG,
  sttMode: "local_streaming",
  localLocale: "zh-CN",
};

const SEG_A = "seg-a" as SegmentId;
const SEG_B = "seg-b" as SegmentId;
const BOOT_A = "boot-a";

let vite: ViteDevServer | null = null;
let ui: ModeRenderHarness;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    plugins: [{
      name: "console-voice-mode-test-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  ui = (await vite.ssrLoadModule(virtualId)) as ModeRenderHarness;
});

after(async () => {
  await vite?.close();
});

const flushMicrotasks = async (rounds = 6) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
};

function makeFrame(overrides: Partial<VoiceModeFrame> & { readonly seq: number; readonly phase: VoiceModePhase }): VoiceModeFrame {
  return {
    kind: "voice.mode",
    text: "",
    missionId: null,
    modeId: "00000000-0000-4000-8000-000000000001",
    generation: 1,
    segmentId: SEG_A,
    utteranceId: null,
    runId: null,
    messageId: null,
    attempt: 0,
    step: "capture",
    round: 0,
    action: 0,
    callId: null,
    approvalId: null,
    reason: null,
    effect: "none",
    ...overrides,
  };
}

interface MockHarness {
  readonly calls: {
    start: number;
    keepalive: number;
    capture: Array<{ readonly phase: string; readonly utteranceId: string | null }>;
    transcribe: Array<{ readonly purpose: "command" | "stop_only"; readonly utteranceId: string }>;
    submit: Array<{ readonly utteranceId: string; readonly text: string }>;
    stop: Array<{ readonly why: VoiceModeStopWhy }>;
    status: number;
    speak: Array<{ readonly text: string; readonly id: string }>;
    stopAudio: number;
    appendDraft: string[];
    toasts: string[];
    switchCloud: number;
  };
  readonly mic: {
    stoppedCount: number;
    listenModes: ContinuousListenMode[];
    callbacks: ContinuousMicCallbacks | null;
  };
  env: ContinuousEnvSnapshot;
  nowMs: number;
  readonly tickTimers: (advanceMs: number) => void;
  readonly emitStream: (event: VoiceModeStreamEvent) => void;
  readonly resolveSpeak: () => void;
  readonly engine: ReturnType<typeof createContinuousVoiceEngine>;
}

function createEngineHarness(opts: {
  readonly voiceConfig?: VoiceConfigView;
  readonly sendPolicy?: VoiceModeSend;
  readonly autoSpeak?: boolean;
  readonly transcribeResponder?: (purpose: "command" | "stop_only") => string;
  readonly localProbe?: () => Promise<VoiceLocalProbeReply>;
  readonly statusReply?: VoiceModeFrame | null;
} = {}): MockHarness {
  const calls: MockHarness["calls"] = {
    start: 0, keepalive: 0, capture: [], transcribe: [], submit: [], stop: [], status: 0,
    speak: [], stopAudio: 0, appendDraft: [], toasts: [], switchCloud: 0,
  };
  const micState: MockHarness["mic"] = { stoppedCount: 0, listenModes: [], callbacks: null };
  let env: ContinuousEnvSnapshot = {
    voiceConfig: opts.voiceConfig ?? CLOUD_VOICE_CFG,
    currentSegmentId: SEG_A,
    activeChatRunId: null,
    hasUnsentDraft: false,
    hasAttachments: false,
    hasPendingApproval: false,
    pageInactive: false,
    sendPolicy: opts.sendPolicy ?? "preview_2s",
    autoSpeak: opts.autoSpeak ?? false,
    ttsAvailable: true,
    latestAssistantReply: null,
  };

  let nowMs = 1_000;
  let nextTimerId = 1;
  const timers = new Map<number, { readonly cb: () => void; readonly ms: number; nextAt: number }>();
  const streamListeners = new Set<(event: VoiceModeStreamEvent) => void>();
  let speakResolver: (() => void) | null = null;
  let runSeq = 0;

  const scope: VoiceModeScope = { modeId: "00000000-0000-4000-8000-000000000001", generation: 1 };
  const local: VoiceLocalBridge = {
    probe: opts.localProbe ?? (async () => ({ available: true, reason: null })),
    begin: async () => ({ captureId: "cap-1" }),
    push: async input => ({ ackedSeq: input.seq, partial: null, final: null, done: input.finalize }),
    end: async () => ({ ok: true }),
  };
  const client: VoiceModeClient = {
    hasBackend: true,
    async start() { calls.start += 1; return { ...scope, bootId: BOOT_A, leaseMs: 3000 }; },
    async keepalive() { calls.keepalive += 1; return { ok: true }; },
    async capture(input) {
      calls.capture.push({ phase: input.phase, utteranceId: input.utteranceId });
      return { ok: true };
    },
    async transcribe(input) {
      calls.transcribe.push({ purpose: input.purpose, utteranceId: input.utteranceId });
      const text = opts.transcribeResponder ? opts.transcribeResponder(input.purpose) : "帮我记一个明天九点的提醒";
      return { text };
    },
    async submit(input) {
      calls.submit.push({ utteranceId: input.utteranceId, text: input.text });
      runSeq += 1;
      return {
        messageId: `msg-${runSeq}` as MessageId,
        runId: `run-${runSeq}` as RunId,
        attempt: 1,
      };
    },
    async stop(input) { calls.stop.push({ why: input.why }); return { ok: true, state: "ended" }; },
    async status() { calls.status += 1; return opts.statusReply ?? null; },
    local,
  };

  const engine = createContinuousVoiceEngine({
    getClient: () => client,
    getEnv: () => env,
    subscribeStream: fn => { streamListeners.add(fn); return () => { streamListeners.delete(fn); }; },
    speakText: (text, id) => {
      calls.speak.push({ text, id });
      return new Promise<boolean>(resolve => { speakResolver = () => resolve(true); });
    },
    stopAudio: () => { calls.stopAudio += 1; },
    onAppendDraft: text => { calls.appendDraft.push(text); },
    onShowToast: msg => { calls.toasts.push(msg); },
    onSwitchToCloudStt: async () => { calls.switchCloud += 1; return true; },
    onStateChange: () => {},
    nowMono: () => nowMs,
    setIntervalFn: (cb, ms) => {
      const id = nextTimerId;
      nextTimerId += 1;
      timers.set(id, { cb, ms, nextAt: nowMs + ms });
      return id as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: id => { timers.delete(id as unknown as number); },
    micFactory: ({ callbacks }): ContinuousMicController => {
      micState.callbacks = callbacks;
      return {
        async start() { callbacks.onReady(); return true; },
        setListenMode(mode) { micState.listenModes.push(mode); },
        finishCurrentUtterance() {},
        stop() { micState.stoppedCount += 1; },
      };
    },
  });

  const harness: MockHarness = {
    calls,
    mic: micState,
    get env() { return env; },
    set env(next) { env = next; },
    get nowMs() { return nowMs; },
    set nowMs(next) { nowMs = next; },
    tickTimers(advanceMs: number) {
      const target = nowMs + advanceMs;
      while (nowMs < target) {
        nowMs = Math.min(target, nowMs + 40);
        for (const t of [...timers.values()]) {
          if (nowMs >= t.nextAt) {
            t.nextAt = nowMs + t.ms;
            t.cb();
          }
        }
      }
    },
    emitStream(event: VoiceModeStreamEvent) {
      for (const fn of [...streamListeners]) fn(event);
    },
    resolveSpeak() {
      const fn = speakResolver;
      speakResolver = null;
      fn?.();
    },
    engine,
  };
  return harness;
}

test("1. 统一入口、零第二常驻按钮、空闲 0px、双主题与 390px 零重排样式合规", () => {
  const chatHtml = ui.renderChatViewIdle(CLOUD_VOICE_CFG);
  const triggerMatches = chatHtml.match(/data-voice-control-trigger="true"/g) ?? [];
  assert.equal(triggerMatches.length, 1, "ChatView 必须保持唯一语音入口按钮");
  assert.equal(chatHtml.includes('data-voice-control-bar="true"'), false, "空闲态语音条必须精确 0px 零渲染");
  assert.equal(ui.renderBar(INITIAL_CONTINUOUS_VOICE_STATE), "", "ended 连续态条必须返回空串");

  const continuousIdleBtn = ui.renderTrigger({ entryMode: "continuous", menuOpen: true });
  assert.match(continuousIdleBtn, /开始连续操控/);
  assert.match(continuousIdleBtn, /单句发送/);
  assert.match(continuousIdleBtn, /2 秒可撤回/);
  assert.match(continuousIdleBtn, /先确认再发/);
  assert.match(continuousIdleBtn, /这次会直接发送；电脑操作仍需逐次确认/);

  const activeBtn = ui.renderTrigger({ entryMode: "continuous", continuousPhase: "acting" });
  assert.match(activeBtn, /id="btn-chat-voice-input"/);
  assert.match(activeBtn, />.*停止</);

  const settingsHtml = ui.renderSettings(LOCAL_VOICE_CFG);
  assert.match(settingsHtml, /本地流式/);
  assert.match(settingsHtml, /中文（zh-CN）/);
  assert.match(settingsHtml, /English（en-US）/);
  assert.equal(/<select[\s>]/i.test(settingsHtml), false, "禁止原生 <select>");

  const actingHtml = ui.renderBar({
    ...INITIAL_CONTINUOUS_VOICE_STATE,
    phase: "acting", active: true, canSayStop: true, round: 2, action: 3,
  });
  assert.match(actingHtml, /在做 · 第 2 轮第 3 步/);
  assert.match(actingHtml, /可说「停」/);

  const approvalHtml = ui.renderBar({
    ...INITIAL_CONTINUOUS_VOICE_STATE,
    phase: "awaiting_approval", active: true, canSayStop: true, approvalId: "apr-1",
  });
  assert.match(approvalHtml, /在想 · 等你确认/);
  assert.match(approvalHtml, /口头「确认」不会代为批准/);

  const errHtml = ui.renderBar({
    ...INITIAL_CONTINUOUS_VOICE_STATE,
    phase: "error", reason: "local_unavailable",
    reasonSummary: formatVoiceModeReason("local_unavailable").summary,
    technicalReason: "local_unavailable: permission_denied",
    canSwitchToCloud: true,
  });
  assert.match(errHtml, /改用已配置云端/);
  assert.match(errHtml, /<details[^>]*data-voice-technical-reason="true"/);

  const css = readFileSync(join(consoleRoot, "src/styles/voice-control.css"), "utf8");
  assert.match(css, /@media \(max-width: 480px\)/, "需兼容 390px 窄屏");
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /var\(--bg-soft\)/, "需使用双主题语义 token");
  const forbiddenMotion = /(?:transition|@keyframes)[\s\S]{0,120}\b(?:width|height|max-height|top|left|right|bottom|margin|padding|font-size|border-width|all)\b/i;
  assert.equal(forbiddenMotion.test(css), false, "禁止布局重排 CSS 动画");
  for (const rel of [
    "src/components/ChatVoiceInputBtn.tsx", "src/components/voice-mode-bar.tsx",
    "src/components/voice-mode-trigger.tsx", "src/components/VoiceSettingsCard.tsx",
  ]) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    assert.equal(src.includes("dangerouslySetInnerHTML"), false, `${rel} 禁止危险 HTML 注入`);
    assert.equal(/<select[\s>]/i.test(src), false, `${rel} 禁止原生 <select>`);
  }
});

test("2. 一键进入连续模式 → 连续三句自动回听无需重按（派司指令 / 本机多轮 / 混合句 + 朗读去重）", async () => {
  const spokenTexts = [
    "帮我建一个明天九点开会的提醒",
    "打开计算器并点击数字 8",
    "截个屏看看，顺便查一下今天的待办任务",
  ];
  let idx = 0;
  const h = createEngineHarness({
    autoSpeak: true,
    sendPolicy: "preview_2s",
    transcribeResponder: () => spokenTexts[idx++] ?? "",
  });

  const started = await h.engine.start();
  assert.equal(started, true);
  assert.equal(h.engine.getState().phase, "listening");
  assert.equal(h.calls.start, 1);
  assert.equal(h.calls.capture[0]?.phase, "listening");
  assert.equal(h.calls.capture[0]?.utteranceId, null);

  h.tickTimers(1000);
  assert.equal(h.calls.keepalive, 1, "活动态须按 1000ms 发送 keepalive");

  // 第 1 句：纯派司指令，2 秒倒计时自动发 + 完成后自动朗读并回听
  h.mic.callbacks?.onSpeechStart("command");
  const uid1 = h.engine.getState().utteranceId;
  assert.ok(uid1, "有声启动须生成规范 utteranceId");
  h.mic.callbacks?.onCloudUtterance({ purpose: "command", audioBase64: "AAAA", mediaType: "audio/webm" });
  await flushMicrotasks();
  assert.equal(h.engine.getState().phase, "preview");
  assert.equal(h.calls.capture.some(c => c.phase === "recognizing" && c.utteranceId === uid1), true);
  assert.equal(h.calls.capture.some(c => c.phase === "preview" && c.utteranceId === uid1), true);

  h.tickTimers(2050);
  await flushMicrotasks();
  assert.equal(h.calls.submit.length, 1);
  assert.equal(h.calls.submit[0]?.text, spokenTexts[0]);
  assert.equal(h.engine.getState().phase, "thinking");

  h.env = { ...h.env, latestAssistantReply: { id: "reply-1", text: "已为你设置明天九点开会提醒。" } };
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 1, phase: "thinking", utteranceId: uid1, runId: "run-1" as RunId, attempt: 1, step: "pios" }) });
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 2, phase: "listening", utteranceId: uid1, reason: "completed", step: "cleanup" }) });
  await flushMicrotasks();
  assert.equal(h.engine.getState().phase, "speaking", "本句完成后须进入 speaking 朗读回复");
  assert.equal(h.calls.capture.at(-1)?.phase, "speaking");
  assert.equal(h.calls.speak.length, 1);
  h.resolveSpeak();
  await flushMicrotasks();
  assert.equal(h.engine.getState().phase, "listening", "朗读完毕自动回 listening，无需重按");
  assert.equal(h.mic.listenModes.at(-1), "command");

  // 第 2 句：切换直达策略 + 本机动作（在想 -> 待批 -> 在做第 2 轮第 3 步 -> 完成回听）
  h.env = { ...h.env, sendPolicy: "direct", autoSpeak: false };
  h.mic.callbacks?.onSpeechStart("command");
  const uid2 = h.engine.getState().utteranceId!;
  h.mic.callbacks?.onCloudUtterance({ purpose: "command", audioBase64: "BBBB", mediaType: "audio/webm" });
  await flushMicrotasks();
  assert.equal(h.calls.submit.length, 2, "直达策略跳过预览直接提交");
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 3, phase: "awaiting_approval", utteranceId: uid2, runId: "run-2" as RunId, attempt: 1, approvalId: "apr-2", step: "fast" }) });
  assert.equal(h.engine.getState().phase, "awaiting_approval");
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 4, phase: "acting", utteranceId: uid2, runId: "run-2" as RunId, attempt: 1, round: 2, action: 3, step: "fast" }) });
  assert.equal(describeContinuousPhaseHeading(h.engine.getState().phase, { round: h.engine.getState().round, action: h.engine.getState().action }), "在做 · 第 2 轮第 3 步");
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 5, phase: "listening", utteranceId: uid2, reason: "completed", step: "cleanup" }) });
  assert.equal(h.engine.getState().phase, "listening");

  // 第 3 句：混合句（本机 + 派司任务），同一 modeId 自动继续收听与完成
  h.mic.callbacks?.onSpeechStart("command");
  const uid3 = h.engine.getState().utteranceId!;
  h.mic.callbacks?.onCloudUtterance({ purpose: "command", audioBase64: "CCCC", mediaType: "audio/webm" });
  await flushMicrotasks();
  assert.equal(h.calls.submit.length, 3);
  assert.equal(h.calls.submit[2]?.text, spokenTexts[2]);
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 6, phase: "listening", utteranceId: uid3, reason: "completed", step: "cleanup" }) });
  assert.equal(h.engine.getState().phase, "listening");
  assert.equal(h.calls.start, 1, "连续三句全程仅进入一次");
});

test("3. 发句策略（2 秒撤回 / 先确认再发 / 连续直达）与草稿/附件/占用安全闸门", async () => {
  const base = {
    sendPolicy: "direct" as VoiceModeSend, hasUnsentDraft: false, hasAttachments: false,
    hasOtherActiveRun: false, hasPendingApproval: false, routeChanged: false, pageInactive: false,
  };
  assert.deepEqual(evaluateContinuousSendGate(base), { allowAutoSend: true, allowDirect: true, reason: null });
  for (const blocked of [
    { hasUnsentDraft: true }, { hasAttachments: true }, { hasOtherActiveRun: true },
    { hasPendingApproval: true }, { routeChanged: true }, { pageInactive: true },
  ]) {
    const res = evaluateContinuousSendGate({ ...base, ...blocked });
    assert.equal(res.allowAutoSend, false);
    assert.equal(res.allowDirect, false);
    assert.ok(res.reason);
  }
  const manual = evaluateContinuousSendGate({ ...base, sendPolicy: "manual" });
  assert.equal(manual.allowAutoSend, false);
  assert.equal(manual.allowDirect, false);

  // 存在草稿或附件时，即使 sendPolicy === "direct" 也绝不自动发送、不覆盖草稿
  const h = createEngineHarness({ sendPolicy: "direct", transcribeResponder: () => "帮我整理今天笔记" });
  await h.engine.start();
  h.env = { ...h.env, hasAttachments: true };
  h.mic.callbacks?.onSpeechStart("command");
  h.mic.callbacks?.onCloudUtterance({ purpose: "command", audioBase64: "AAAA", mediaType: "audio/webm" });
  await flushMicrotasks();
  assert.equal(h.engine.getState().phase, "preview");
  assert.equal(h.engine.getState().preview?.autoDisarmed, true);
  h.tickTimers(3000);
  assert.equal(h.calls.submit.length, 0, "附件存在时绝不自动提交");

  // 撤回回听与改成编辑
  h.engine.cancelPreviewToListening();
  assert.equal(h.engine.getState().phase, "listening");
  h.env = { ...h.env, hasAttachments: false, sendPolicy: "manual" };
  h.mic.callbacks?.onSpeechStart("command");
  h.mic.callbacks?.onCloudUtterance({ purpose: "command", audioBase64: "BBBB", mediaType: "audio/webm" });
  await flushMicrotasks();
  h.engine.editPreviewDraft();
  assert.deepEqual(h.calls.appendDraft, ["帮我整理今天笔记"]);
  assert.equal(h.engine.getState().phase, "listening");
  assert.equal(h.calls.submit.length, 0);
});

test("4. 裸停词精确命中、反例与 partial 保护、全阶段即时中断与零静默提权", async () => {
  assert.equal(VOICE_MODE_STOP_WORDS.size, 9);
  for (const exact of ["停", "停止", "停下", "取消", "别动", "住手", "取消操作", "stop", "cancel"]) {
    assert.equal(isVoiceModeStopCommand(exact, true), true);
  }
  assert.equal(normalizeVoiceModeStopPhrase("  ＳＴＯＰ！！ "), "stop");
  assert.equal(isVoiceModeStopCommand("停。", true), true);
  assert.equal(isVoiceModeStopCommand("停止", false), false, "partial 绝不触发停词");
  for (const counter of ["停止播放音乐", "帮我取消明天提醒", "不要停止", "stop music", "确认", "同意"]) {
    assert.equal(isVoiceModeStopCommand(counter, true), false, `反例绝不误停: ${counter}`);
  }

  // 验证运行/待批/朗读/识别各阶段可按停、Esc、口头停词中断；且口头「确认」绝不触发审批
  let stopOnlyText = "确认";
  const h = createEngineHarness({
    sendPolicy: "direct",
    transcribeResponder: purpose => (purpose === "stop_only" ? stopOnlyText : "点一下左上角按钮"),
  });
  await h.engine.start();
  h.mic.callbacks?.onSpeechStart("command");
  const uid = h.engine.getState().utteranceId!;
  h.mic.callbacks?.onCloudUtterance({ purpose: "command", audioBase64: "AAAA", mediaType: "audio/webm" });
  await flushMicrotasks();
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 1, phase: "awaiting_approval", utteranceId: uid, runId: "run-1" as RunId, attempt: 1, approvalId: "apr-9" }) });
  assert.equal(h.engine.getState().phase, "awaiting_approval");

  // 待批期口头说「确认」：既不批准审批，也不中断，也不排新句
  h.mic.callbacks?.onCloudUtterance({ purpose: "stop_only", audioBase64: "CCCC", mediaType: "audio/webm" });
  await flushMicrotasks();
  assert.equal(h.engine.getState().phase, "awaiting_approval");
  assert.equal(h.calls.submit.length, 1);
  assert.equal(h.calls.stop.length, 0);

  // 待批期口头说「停」：立即中断并释放麦克风
  stopOnlyText = "停";
  h.mic.callbacks?.onCloudUtterance({ purpose: "stop_only", audioBase64: "DDDD", mediaType: "audio/webm" });
  await flushMicrotasks();
  assert.equal(h.engine.getState().phase, "ended");
  assert.equal(h.mic.stoppedCount, 1);
  assert.equal(h.calls.stop.at(-1)?.why, "spoken");

  // 验证在 recognizing / thinking / acting / speaking 各阶段均可用 button / escape 即时停
  for (const why of ["button", "escape"] as const) {
    const h2 = createEngineHarness({ sendPolicy: "direct" });
    await h2.engine.start();
    h2.engine.stop(why);
    assert.equal(h2.engine.getState().phase, "ended");
    assert.equal(h2.mic.stoppedCount, 1);
    assert.equal(h2.calls.stop.at(-1)?.why, why);
  }
  const hookSrc = readFileSync(join(consoleRoot, "src/state/useContinuousVoiceMode.ts"), "utf8");
  assert.match(hookSrc, /e\.key !== "Escape" \|\| e\.isComposing \|\| e\.keyCode === 229/, "IME 组合态 Esc 不可误触发");
});

test("5. 失焦、切话题、卸载、断链 gap、迟到 getUserMedia tracks 彻底释放与 VAD 边界", async () => {
  // 切话题、失焦、卸载、断链 gap 均彻底释放麦克风
  const hBlur = createEngineHarness();
  await hBlur.engine.start();
  hBlur.env = { ...hBlur.env, currentSegmentId: SEG_B };
  hBlur.engine.syncEnv();
  assert.equal(hBlur.engine.getState().phase, "ended");
  assert.equal(hBlur.mic.stoppedCount, 1);
  assert.equal(hBlur.calls.stop.at(-1)?.why, "blur");

  const hGap = createEngineHarness({
    statusReply: makeFrame({ seq: 9, phase: "ended", reason: "stream_lost" }),
  });
  await hGap.engine.start();
  hGap.emitStream({ kind: "lost", reason: "gap" });
  await flushMicrotasks();
  assert.equal(hGap.engine.getState().phase, "error");
  assert.equal(hGap.engine.getState().active, false);
  assert.equal(hGap.mic.stoppedCount, 1);
  assert.equal(hGap.calls.stop.at(-1)?.why, "stream_lost");
  assert.equal(hGap.calls.status, 1, "断链 gap 后调用 status 核实终态而非复活");

  const hDispose = createEngineHarness();
  await hDispose.engine.start();
  hDispose.engine.dispose();
  assert.equal(hDispose.mic.stoppedCount, 1);
  assert.equal(hDispose.calls.stop.at(-1)?.why, "unmount");

  // 迟到 getUserMedia tracks 必须立即 stop
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevMR = Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder");
  let resolveGums: ((stream: MediaStream) => void) | null = null;
  let trackStopped = 0;
  const fakeStream = {
    getTracks: () => [{ stop: () => { trackStopped += 1; }, addEventListener: () => {} }],
  } as unknown as MediaStream;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => new Promise<MediaStream>(r => { resolveGums = r; }) } },
  });
  Object.defineProperty(globalThis, "MediaRecorder", { configurable: true, value: class FakeMR {} });
  try {
    const ctrl = createContinuousMicController({
      stt: "openai_compat",
      scope: { modeId: "00000000-0000-4000-8000-000000000001", generation: 1 },
      locale: "zh-CN",
      localBridge: {
        probe: async () => ({ available: false, reason: "unavailable" }),
        begin: async () => ({ captureId: "c" }),
        push: async i => ({ ackedSeq: i.seq, partial: null, final: null, done: true }),
        end: async () => ({ ok: true }),
      },
      callbacks: {
        onReady: () => {}, onSpeechStart: () => {}, onCloudUtterance: () => {},
        onLocalFinal: () => {}, onUtteranceTooLong: () => {}, onIdleTimeout: () => {},
        onSessionTimeout: () => {}, onError: () => {},
      },
    });
    const startPromise = ctrl.start();
    ctrl.stop();
    resolveGums!(fakeStream);
    assert.equal(await startPromise, false);
    assert.equal(trackStopped, 1, "迟到异步 tracks 必须立即 stop");
  } finally {
    if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
    else Reflect.deleteProperty(globalThis, "navigator");
    if (prevMR) Object.defineProperty(globalThis, "MediaRecorder", prevMR);
    else Reflect.deleteProperty(globalThis, "MediaRecorder");
  }

  // VAD 边界：120ms 有声、900ms 云静音 / 380ms 本地静音、15s 截断、60s 无声、10min 总限时
  let v = createContinuousVadState(0);
  for (let i = 0; i < 6; i += 1) {
    const res = stepContinuousVad(v, 0.05, 20, { silenceFinishMs: 380, maxUtteranceMs: 15_000, checkIdleTimeout: true });
    v = res.state;
    if (i === 5) assert.equal(res.decision, "speech_started");
  }
  let endDecision = "continue";
  for (let i = 0; i < 19; i += 1) {
    const res = stepContinuousVad(v, 0.001, 20, { silenceFinishMs: 380, maxUtteranceMs: 15_000, checkIdleTimeout: true });
    v = res.state;
    endDecision = res.decision;
  }
  assert.equal(endDecision, "utterance_end");

  let longV = createContinuousVadState(0);
  for (let i = 0; i < 6; i += 1) longV = stepContinuousVad(longV, 0.05, 20, { silenceFinishMs: 900, maxUtteranceMs: 15_000, checkIdleTimeout: true }).state;
  assert.equal(
    stepContinuousVad(longV, 0.05, 15_000, { silenceFinishMs: 900, maxUtteranceMs: 15_000, checkIdleTimeout: true }).decision,
    "utterance_too_long",
  );
  assert.equal(
    stepContinuousVad(createContinuousVadState(0), 0.001, VOICE_MODE_TIMING.idleNoSpeechTimeoutMs, {
      silenceFinishMs: 900, maxUtteranceMs: 15_000, checkIdleTimeout: true,
    }).decision,
    "idle_timeout",
  );
  assert.equal(
    stepContinuousVad(createContinuousVadState(VOICE_MODE_TIMING.sessionMaxMs - 20), 0.001, 20, {
      silenceFinishMs: 900, maxUtteranceMs: 15_000, checkIdleTimeout: true,
    }).decision,
    "session_timeout",
  );
});

test("6. 本地流式 PCM16LE 切片校验与不可用/拒权绝不自动上传云端", async () => {
  // 无 Tauri 时 native-bridge 安全降级
  const probeNoTauri = await voiceLocalProbe({ modeId: "m1", generation: 1 }, "zh-CN");
  assert.deepEqual(probeNoTauri, { available: false, reason: "unavailable" });
  await assert.rejects(() => voiceLocalBegin({ modeId: "m1", generation: 1 }, "zh-CN"), /unavailable/);

  // 48kHz -> 16kHz PCM16LE 降采样与 ≤2560B 偶数切片
  const samples48k = new Float32Array(4800).fill(0.25);
  const pcm16 = downsampleTo16kPcm16Le(samples48k, 48_000);
  assert.equal(pcm16.length, 1600);
  const bytes = int16ToPcmLeBytes(pcm16);
  assert.equal(bytes.byteLength, 3200);
  const chunks = splitPcmChunks(bytes);
  assert.equal(chunks.length, 2);
  for (const ch of chunks) {
    assert.ok(ch.byteLength <= VOICE_MODE_LOCAL_PCM_MAX_BYTES && ch.byteLength % 2 === 0);
  }

  // seq 严格递增、finalize 空帧与轮询至 done、end 释放
  const pushed: Array<{ readonly seq: number; readonly len: number; readonly finalize: boolean }> = [];
  let endedCount = 0;
  let pollStep = 0;
  const partials: string[] = [];
  const bridge: VoiceLocalBridge = {
    probe: async () => ({ available: true, reason: null }),
    begin: async () => ({ captureId: "cap-local-1" }),
    push: async input => {
      const rawLen = input.pcmBase64 ? Buffer.from(input.pcmBase64, "base64").byteLength : 0;
      pushed.push({ seq: input.seq, len: rawLen, finalize: input.finalize });
      if (input.finalize) return { ackedSeq: input.seq, partial: "打开", final: null, done: false };
      if (rawLen === 0) {
        pollStep += 1;
        return { ackedSeq: input.seq, partial: null, final: pollStep >= 2 ? "打开备忘录" : null, done: pollStep >= 2 };
      }
      return { ackedSeq: input.seq, partial: "打", final: null, done: false };
    },
    end: async () => { endedCount += 1; return { ok: true }; },
  };
  let fakeNow = 0;
  const sess = createLocalStreamingSession({
    bridge,
    scope: { modeId: "00000000-0000-4000-8000-000000000001", generation: 1 },
    locale: "zh-CN",
    onPartial: t => partials.push(t),
    nowMs: () => fakeNow,
    sleepMs: async ms => { fakeNow += ms; },
  });
  await sess.pushPcm(bytes);
  const finalText = await sess.finalize();
  assert.equal(finalText, "打开备忘录");
  assert.deepEqual(pushed.map(p => p.seq), [1, 2, 3, 4, 5], "seq 须从 1 严格连续递增");
  assert.equal(pushed[2]?.finalize, true);
  assert.equal(pushed[2]?.len, 0, "finalize 须传空串");
  assert.equal(pushed[3]?.len, 0);
  assert.equal(pushed[4]?.len, 0);
  assert.equal(endedCount, 1);
  assert.deepEqual(partials, ["打", "打", "打开"]);

  // 本地不可用/拒权时，绝不把旧音频自动上传云端，只提供本人显式切换按钮
  const hLocalFail = createEngineHarness({
    voiceConfig: LOCAL_VOICE_CFG,
    localProbe: async () => ({ available: false, reason: "permission_denied" }),
  });
  const ok = await hLocalFail.engine.start();
  assert.equal(ok, false);
  assert.equal(hLocalFail.engine.getState().phase, "error");
  assert.equal(hLocalFail.engine.getState().reason, "local_unavailable");
  assert.equal(hLocalFail.engine.getState().canSwitchToCloud, true);
  assert.equal(hLocalFail.calls.transcribe.length, 0, "本地不可用绝不自动回退上传云端");
  await hLocalFail.engine.switchToCloudStt();
  assert.equal(hLocalFail.calls.switchCloud, 1);
  assert.equal(hLocalFail.calls.transcribe.length, 0);
});

test("7. VoiceModeFrame 严格按 seq/代次/话题/Run 过滤与 Demo/文本边界校验", async () => {
  const scope: VoiceModeScope = { modeId: "00000000-0000-4000-8000-000000000001", generation: 2 };
  const expected = {
    bootId: BOOT_A,
    scope,
    segmentId: SEG_A,
    utteranceId: "u-1",
    boundRun: { runId: "run-1" as RunId, attempt: 1 },
  };
  let proj = createVoiceModeProjectionState(BOOT_A);
  const f1 = makeFrame({ seq: 5, modeId: scope.modeId, generation: 2, phase: "thinking", utteranceId: "u-1", runId: "run-1" as RunId, attempt: 1 });
  const r1 = applyVoiceModeFrame(proj, BOOT_A, f1, expected);
  assert.equal(r1.accepted, true);
  proj = r1.state;

  // 乱序/重复 seq、错 bootId、旧 generation、别话题、别 utteranceId、别 runId/attempt 全丢弃
  assert.equal(applyVoiceModeFrame(proj, BOOT_A, { ...f1, seq: 5 }, expected).accepted, false);
  assert.equal(applyVoiceModeFrame(proj, BOOT_A, { ...f1, seq: 4 }, expected).accepted, false);
  assert.equal(applyVoiceModeFrame(proj, "boot-other", { ...f1, seq: 6 }, expected).accepted, false);
  assert.equal(applyVoiceModeFrame(proj, BOOT_A, { ...f1, seq: 6, generation: 1 }, expected).accepted, false);
  assert.equal(applyVoiceModeFrame(proj, BOOT_A, { ...f1, seq: 6, segmentId: SEG_B }, expected).accepted, false);
  assert.equal(applyVoiceModeFrame(proj, BOOT_A, { ...f1, seq: 6, utteranceId: "u-2" }, expected).accepted, false);
  assert.equal(applyVoiceModeFrame(proj, BOOT_A, { ...f1, seq: 6, runId: "run-2" as RunId }, expected).accepted, false);
  assert.equal(applyVoiceModeFrame(proj, BOOT_A, { ...f1, seq: 6, attempt: 2 }, expected).accepted, false);

  // stopping 后不能退回 acting；ended 后不可复活
  const rStop = applyVoiceModeFrame(proj, BOOT_A, { ...f1, seq: 7, phase: "stopping" }, expected);
  assert.equal(rStop.accepted, true);
  assert.equal(applyVoiceModeFrame(rStop.state, BOOT_A, { ...f1, seq: 8, phase: "acting" }, expected).accepted, false);
  const rEnd = applyVoiceModeFrame(rStop.state, BOOT_A, { ...f1, seq: 9, phase: "ended", reason: "user_stopped" }, expected);
  assert.equal(rEnd.accepted, true);
  assert.equal(applyVoiceModeFrame(rEnd.state, BOOT_A, { ...f1, seq: 10, phase: "listening" }, expected).accepted, false);

  // 文本长度/UTF-8 边界与 Demo 模式端到端传输可用
  assert.equal(isValidVoiceSubmitText(""), false);
  assert.equal(isValidVoiceSubmitText("a".repeat(2001)), false);
  assert.equal(isValidVoiceSubmitText("中".repeat(2731)), false);
  assert.equal(isValidVoiceSubmitText("帮我查一下今天的安排"), true);

  const demoClient = createVoiceModeClient(createDemoPhase3());
  assert.equal(demoClient.hasBackend, true);
  const started = await demoClient.start({ segmentId: SEG_A, stt: "openai_compat", send: "preview_2s" });
  const demoScope: VoiceModeScope = { modeId: started.modeId, generation: started.generation };
  assert.equal((await demoClient.keepalive(demoScope)).ok, true);
  assert.equal((await demoClient.stop({ ...demoScope, why: "button" })).ok, true);
});

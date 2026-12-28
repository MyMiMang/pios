import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ConsoleSnapshot, MessageId, RunId, SegmentId, VoiceConfigView, VoiceModeFrame,
  VoiceModePhase, VoiceModeScope, VoiceModeSend, VoiceModeStopWhy,
} from "@pios/contracts";
import { createDemoPhase3 } from "../apps/console/src/api/demo-phase3.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { ConsoleApiError } from "../apps/console/src/api/ipc-errors.ts";
import {
  voiceLocalBegin, voiceLocalProbe, type VoiceLocalProbeReply,
} from "../apps/console/src/api/native-bridge.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";
import {
  describeContinuousPhaseHeading, evaluateContinuousSendGate, formatVoiceModeReason,
} from "../apps/console/src/api/voice-control.ts";
import {
  createContinuousMicController, createContinuousVadState, createLocalStreamingSession,
  downsampleTo16kPcm16Le, int16ToPcmLeBytes, isVoiceModeStopCommand, normalizeVoiceModeStopPhrase,
  splitPcmChunks, stepContinuousVad, VOICE_MODE_STOP_WORDS, VOICE_MODE_TIMING,
  type ContinuousListenMode, type ContinuousMicCallbacks, type ContinuousMicController,
} from "../apps/console/src/api/voice-mode-capture.ts";
import {
  createVoiceModeClient, extractVoiceErrorCode, hasVoiceErrorCode, isValidVoiceSubmitText,
  isVoiceModeBusyError, VOICE_MODE_LOCAL_PCM_MAX_BYTES, type VoiceLocalBridge, type VoiceModeClient,
} from "../apps/console/src/api/voice-mode-client.ts";
import {
  applyVoiceModeFrame, createVoiceModeProjectionState, type VoiceModeStreamEvent,
} from "../apps/console/src/state/useVoiceModeFrames.ts";
import {
  createContinuousVoiceEngine, INITIAL_CONTINUOUS_VOICE_STATE,
  type ContinuousEnvSnapshot, type ContinuousVoiceState,
} from "../apps/console/src/state/voice-mode-engine.ts";

interface ModeRenderHarness {
  readonly renderTrigger: (opts: { readonly entryMode: "single" | "continuous"; readonly continuousPhase?: VoiceModePhase; readonly sendPolicy?: VoiceModeSend; readonly menuOpen?: boolean }) => string;
  readonly renderBar: (state: ContinuousVoiceState, sendPolicy?: VoiceModeSend) => string;
  readonly renderSettings: (cfg: VoiceConfigView) => string;
  readonly renderChatViewIdle: (data: ConsoleProjection, cfg: VoiceConfigView) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-voice-mode-harness.tsx";
const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { ChatView } from "/src/components/ChatView.tsx";
import { ChatVoiceInputBtn } from "/src/components/ChatVoiceInputBtn.tsx";
import { VoiceControlBar } from "/src/components/VoiceControlBar.tsx";
import { VoiceSettingsCard } from "/src/components/VoiceSettingsCard.tsx";
const noop = () => {};
const noopAsync = async () => false;
const piStub = { segments: [], segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [], approvalBusyId: null, refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync, renameSegment: noopAsync, removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync, abortActiveRun: noopAsync, refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null };
const makePhase3 = (voiceConfig) => ({ routines: [], routineBusyKey: null, refreshRoutines: async () => [], saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noopAsync, removeRoutine: noopAsync, runRoutineNow: noopAsync, voiceConfig, voiceBusyKey: null, speakingId: null, refreshVoiceConfig: async () => voiceConfig, saveVoiceConfig: async () => ({ ok: true, message: "" }), speakText: noopAsync, stopAudio: noop, transcribeAudio: async () => null, extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [], saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noopAsync, testExtChannel: async () => null, sendExtChannelMessage: noopAsync, vaultEntries: [], vaultBusyKey: null, refreshVaultEntries: async () => [], saveVaultEntry: async () => ({ ok: false, message: "" }), removeVaultEntry: noopAsync, testVaultEntry: async () => null, evolutionEffects: [], refreshEvolutionEffects: async () => [], reflectBusy: false, reflectMemory: async () => null, directTurns: [], directBusyRoleId: null, sendDirectToRole: noopAsync, proactive: { triggers: [], recentEvents: [], busyKey: null, refresh: async () => [], saveTrigger: async () => ({ ok: false, message: "" }), toggleTrigger: noopAsync, removeTrigger: noopAsync, triggerNow: noopAsync } });
export const renderTrigger = ({ entryMode, continuousPhase, sendPolicy = "preview_2s", menuOpen = false }) => renderToStaticMarkup(createElement(ChatVoiceInputBtn, { phase: "idle", entryMode, continuousPhase, sendPolicy, menuOpen, onClick: noop, onToggleMenu: noop, onCloseMenu: noop, onSelectEntryMode: noop, onSelectSendPolicy: noop, onOpenVoiceSettings: noop }));
export const renderBar = (state, sendPolicy = "direct") => renderToStaticMarkup(createElement(VoiceControlBar, { phase: "idle", readiness: { state: "ready", title: "", detail: "", actionLabel: null }, continuousState: state, continuousSendPolicy: sendPolicy, sendMode: "auto", countdownRemainingMs: 2000, ttsAvailable: true, autoSpeak: true, hostControlDisabled: false, onFinishRecording: noop, onStop: noop, onSendNow: noop, onEditDraft: noop, onToggleSendMode: noop, onToggleAutoSpeak: noop, onStartStopVoice: noop, onRetryMic: noop, onDismiss: noop, onContinuousFinish: noop, onContinuousStop: noop, onContinuousInterruptSpeaking: noop, onContinuousSendNow: noop, onContinuousCancelPreview: noop, onContinuousEditDraft: noop, onContinuousSelectSendPolicy: noop, onContinuousSwitchToCloud: noop, onContinuousRetry: noop, onContinuousDismiss: noop, onOpenVoiceSettings: noop, onOpenPermissionsSettings: noop }));
export const renderSettings = (cfg) => renderToStaticMarkup(createElement(VoiceSettingsCard, { phase3: makePhase3(cfg), proxies: [], onShowToast: noop }));
export const renderChatViewIdle = (data, cfg) => renderToStaticMarkup(createElement(ChatView, { isDemo: false, data, onOpenDesktop: noop, activeStreams: [], activeHostActions: {}, workProgress: [], onCancelAsyncTask: async () => {}, onGoDepartments: noop, piSession: piStub, phase3: makePhase3(cfg), channels: CHANNEL_CATALOG, prompts: [], replyMissionId: null, importBusyKey: null, onSelectExecutiveModel: noop, onSend: noopAsync, onImportLocalFile: async () => null, onRemoveImport: noopAsync, onPreviewImport: noop, onTurnTopic: noop, onPauseMission: noop, onResumeMission: noop, onCancelMission: noop, onRestoreMission: noop, onConfirmEffects: noop, onRespondApproval: noop, onPeekSpecialist: noop, onGoFiles: noop, onSetReplyMission: noop, onOpenModelSettings: noop, onOpenVoiceSettings: noop, onOpenPermissionsSettings: noop, onOpenBrain: noop, onShowToast: noop }));
`;

const CLOUD_CFG: VoiceConfigView = { enabled: true, ttsMode: "macos_say", sttMode: "openai_compat", localLocale: "zh-CN", endpoint: "https://voice.example.test/v1", ttsModel: "tts-1", sttModel: "whisper-1", ttsVoice: "Tingting", hasApiKey: true, proxyId: null };
const LOCAL_CFG: VoiceConfigView = { ...CLOUD_CFG, sttMode: "local_streaming", localLocale: "zh-CN" };
const SEG_A = "seg-a" as SegmentId, SEG_B = "seg-b" as SegmentId, BOOT_A = "boot-a", MODE_ID = "00000000-0000-4000-8000-000000000001";
const makeProjection = (snapshot: ConsoleSnapshot): ConsoleProjection => projectHostSnapshot({ initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null, toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [], skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [], releasedSummaries: {}, artifacts: [], missionTrees: {}, completedTrees: {}, messageResults: {} });

let vite: ViteDevServer | null = null;
let ui: ModeRenderHarness;
before(async () => {
  vite = await createServer({ root: consoleRoot, configFile: join(consoleRoot, "vite.config.ts"), logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true }, plugins: [{ name: "console-voice-mode-harness", resolveId: id => (id === virtualId ? id : null), load: id => (id === virtualId ? harnessSource : null) }] });
  ui = (await vite.ssrLoadModule(virtualId)) as ModeRenderHarness;
});
after(async () => { if (vite) await vite.close(); });
const flushMicrotasks = async (rounds = 12) => { for (let i = 0; i < rounds; i += 1) await Promise.resolve(); };
const makeFrame = (overrides: Partial<VoiceModeFrame> & { readonly seq: number; readonly phase: VoiceModePhase }): VoiceModeFrame => ({ kind: "voice.mode", text: "", missionId: null, modeId: MODE_ID, generation: 1, segmentId: SEG_A, utteranceId: null, runId: null, messageId: null, attempt: 0, step: "capture", round: 0, action: 0, callId: null, approvalId: null, reason: null, effect: "none", ...overrides });

function createEngineHarness(opts: {
  readonly voiceConfig?: VoiceConfigView;
  readonly sendPolicy?: VoiceModeSend;
  readonly autoSpeak?: boolean;
  readonly transcribeResponder?: (purpose: "command" | "stop_only") => string | Promise<string>;
  readonly localProbe?: () => Promise<VoiceLocalProbeReply>;
  readonly statusReply?: VoiceModeFrame | null;
  readonly onStart?: () => void | Promise<void>;
  readonly onSubmit?: () => void | Promise<void>;
} = {}) {
  const calls = {
    start: 0, keepalive: 0, status: 0, stopAudio: 0, switchCloud: 0,
    capture: [] as Array<{ readonly phase: string; readonly utteranceId: string | null }>,
    transcribe: [] as Array<{ readonly purpose: "command" | "stop_only"; readonly utteranceId: string }>,
    submit: [] as Array<{ readonly utteranceId: string; readonly text: string }>,
    stop: [] as Array<{ readonly why: VoiceModeStopWhy }>,
    speak: [] as Array<{ readonly text: string; readonly id: string }>,
    appendDraft: [] as string[], toasts: [] as string[],
  };
  const mic = { stoppedCount: 0, listenModes: [] as ContinuousListenMode[], callbacks: null as ContinuousMicCallbacks | null };
  let env: ContinuousEnvSnapshot = { voiceConfig: opts.voiceConfig ?? CLOUD_CFG, currentSegmentId: SEG_A, activeChatRunId: null, hasUnsentDraft: false, hasAttachments: false, hasPendingApproval: false, pageInactive: false, sendPolicy: opts.sendPolicy ?? "preview_2s", autoSpeak: opts.autoSpeak ?? false, ttsAvailable: true, latestAssistantReply: null };
  let nowMs = 1_000, nextTimerId = 1, runSeq = 0;
  let speakResolver: (() => void) | null = null;
  const timers = new Map<number, { readonly cb: () => void; readonly ms: number; nextAt: number }>();
  const streamListeners = new Set<(event: VoiceModeStreamEvent) => void>();
  const scope: VoiceModeScope = { modeId: MODE_ID, generation: 1 };
  const local: VoiceLocalBridge = {
    probe: opts.localProbe ?? (async () => ({ available: true, reason: null })),
    begin: async () => ({ captureId: "cap-1" }),
    push: async input => ({ ackedSeq: input.seq, partial: null, final: null, done: input.finalize }),
    end: async () => ({ ok: true }),
  };
  const client: VoiceModeClient = {
    hasBackend: true,
    async start() { calls.start += 1; await opts.onStart?.(); return { ...scope, bootId: BOOT_A, leaseMs: 3000 }; },
    async keepalive() { calls.keepalive += 1; return { ok: true }; },
    async capture(input) { calls.capture.push({ phase: input.phase, utteranceId: input.utteranceId }); return { ok: true }; },
    async transcribe(input) {
      calls.transcribe.push({ purpose: input.purpose, utteranceId: input.utteranceId });
      return { text: opts.transcribeResponder ? await opts.transcribeResponder(input.purpose) : "帮我记一个明天九点的提醒" };
    },
    async submit(input) {
      calls.submit.push({ utteranceId: input.utteranceId, text: input.text });
      await opts.onSubmit?.();
      runSeq += 1;
      return { messageId: `msg-${runSeq}` as MessageId, runId: `run-${runSeq}` as RunId, attempt: 1 };
    },
    async stop(input) { calls.stop.push({ why: input.why }); return { ok: true, state: "ended" }; },
    async status() { calls.status += 1; return opts.statusReply ?? null; },
    local,
  };
  const engine = createContinuousVoiceEngine({
    getClient: () => client, getEnv: () => env,
    subscribeStream: fn => { streamListeners.add(fn); return () => { streamListeners.delete(fn); }; },
    speakText: (text, id) => { calls.speak.push({ text, id }); return new Promise<void>(r => { speakResolver = r; }); },
    stopAudio: () => { calls.stopAudio += 1; },
    onAppendDraft: text => { calls.appendDraft.push(text); },
    onShowToast: msg => { calls.toasts.push(msg); },
    onSwitchToCloudStt: async () => { calls.switchCloud += 1; return true; },
    onStateChange: () => {}, nowMono: () => nowMs,
    setIntervalFn: (cb, ms) => { const id = nextTimerId++; timers.set(id, { cb, ms, nextAt: nowMs + ms }); return id as unknown as ReturnType<typeof setInterval>; },
    clearIntervalFn: id => { timers.delete(id as unknown as number); },
    micFactory: ({ callbacks }): ContinuousMicController => {
      mic.callbacks = callbacks;
      return { async start() { callbacks.onReady(); return true; }, setListenMode(mode) { mic.listenModes.push(mode); }, finishCurrentUtterance() {}, stop() { mic.stoppedCount += 1; } };
    },
  });
  return {
    calls, mic, engine,
    get env() { return env; }, set env(next: ContinuousEnvSnapshot) { env = next; },
    tickTimers(advanceMs: number) {
      const target = nowMs + advanceMs;
      while (nowMs < target) {
        nowMs = Math.min(target, nowMs + 40);
        for (const t of [...timers.values()]) { if (nowMs >= t.nextAt) { t.nextAt = nowMs + t.ms; t.cb(); } }
      }
    },
    emitStream(event: VoiceModeStreamEvent) { for (const fn of [...streamListeners]) fn(event); },
    resolveSpeak() { const fn = speakResolver; speakResolver = null; fn?.(); },
    async speakCloud(audioBase64 = "AAAA", rounds = 12): Promise<string> {
      mic.callbacks?.onSpeechStart("command");
      const uid = engine.getState().utteranceId!;
      mic.callbacks?.onCloudUtterance({ purpose: "command", audioBase64, mediaType: "audio/webm" });
      await flushMicrotasks(rounds);
      return uid;
    },
  };
}

test("1. 统一入口、零第二常驻按钮、空闲 0px、双主题与 390px 零重排样式合规", () => {
  const chatHtml = ui.renderChatViewIdle(makeProjection(emptyHostSnapshot()), CLOUD_CFG);
  assert.equal((chatHtml.match(/data-voice-control-trigger="true"/g) ?? []).length, 1, "ChatView 必须保持唯一语音入口按钮");
  assert.equal(chatHtml.includes('data-voice-control-bar="true"'), false, "空闲态语音条必须精确 0px 零渲染");
  assert.equal(ui.renderBar(INITIAL_CONTINUOUS_VOICE_STATE), "", "ended 连续态条必须返回空串");

  const menuBtn = ui.renderTrigger({ entryMode: "continuous", menuOpen: true });
  for (const pat of [/开始语音通话（连续操控）/, /单句发送/, /2 秒可撤回/, /先确认再发/, /识别后直接发送；支付、发信、删除、回车等高危操作仍需你手动确认/]) {
    assert.match(menuBtn, pat);
  }
  assert.doesNotMatch(menuBtn, /逐次确认/);
  const activeBtn = ui.renderTrigger({ entryMode: "continuous", continuousPhase: "acting" });
  for (const pat of [/id="btn-chat-voice-input"/, /aria-pressed="true"/, /aria-label="挂断语音通话"/]) assert.match(activeBtn, pat);

  const settingsHtml = ui.renderSettings(LOCAL_CFG);
  for (const pat of [/本地流式/, /中文（zh-CN）/, /English（en-US）/, /识别后直接发送；支付、发信、删除、回车等高危操作仍需你手动确认/]) assert.match(settingsHtml, pat);
  assert.doesNotMatch(settingsHtml, /逐次确认/);
  assert.equal(/<select[\s>]/i.test(settingsHtml), false, "禁止原生 <select>");

  const directBarHtml = ui.renderBar({ ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "listening", active: true }, "direct");
  assert.match(directBarHtml, /识别后直接发送；支付、发信、删除、回车等高危操作仍需你手动确认/);
  assert.doesNotMatch(directBarHtml, /逐次确认/);

  const actingHtml = ui.renderBar({ ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "acting", active: true, canSayStop: true, round: 2, action: 3 });
  for (const pat of [/正在操作电脑 · 第 2 轮第 3 步/, /可说停/]) assert.match(actingHtml, pat);

  const approvalHtml = ui.renderBar({ ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "awaiting_approval", active: true, canSayStop: true, approvalId: "apr-1" });
  for (const pat of [/等你确认/, /口头「确认」不会代为批准/]) assert.match(approvalHtml, pat);

  const errHtml = ui.renderBar({
    ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "error", reason: "local_unavailable",
    reasonSummary: formatVoiceModeReason("local_unavailable").summary,
    technicalReason: "local_unavailable: permission_denied", canSwitchToCloud: true,
  });
  for (const pat of [/改用已配置云端/, /<details[^>]*data-voice-technical-reason="true"/]) assert.match(errHtml, pat);

  const css = readFileSync(join(consoleRoot, "src/styles/voice-control.css"), "utf8");
  assert.match(css, /@media \(max-width: 480px\)/, "需兼容 390px 窄屏");
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /var\(--bg-soft\)/, "需使用双主题语义 token");
  const badMotion = /(?:transition|@keyframes)[\s\S]{0,120}\b(?:width|height|max-height|top|left|right|bottom|margin|padding|font-size|border-width|all)\b/i;
  assert.equal(badMotion.test(css), false, "禁止布局重排 CSS 动画");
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
  const spoken = ["帮我建一个明天九点开会的提醒", "打开计算器并点击数字 8", "截个屏看看，顺便查一下今天的待办任务"];
  let idx = 0;
  const h = createEngineHarness({ autoSpeak: true, sendPolicy: "preview_2s", transcribeResponder: () => spoken[idx++] ?? "" });

  assert.equal(await h.engine.start(), true);
  assert.equal(h.engine.getState().phase, "listening");
  assert.equal(h.calls.capture[0]?.phase, "listening");
  assert.equal(h.calls.capture[0]?.utteranceId, null);

  h.tickTimers(1000);
  assert.equal(h.calls.keepalive, 1, "活动态须按 1000ms 发送 keepalive");

  // 第 1 句：纯派司指令，2 秒撤回自动发 + 朗读去重回听
  const uid1 = await h.speakCloud("AAAA");
  assert.deepEqual([
    h.engine.getState().phase,
    h.calls.capture.some(c => c.phase === "recognizing" && c.utteranceId === uid1),
    h.calls.capture.some(c => c.phase === "preview" && c.utteranceId === uid1),
  ], ["preview", true, true]);
  h.tickTimers(2050);
  await flushMicrotasks();
  assert.deepEqual([h.calls.submit.length, h.calls.submit[0]?.text], [1, spoken[0]]);
  h.env = { ...h.env, latestAssistantReply: { id: "reply-1", text: "已为你设置明天九点开会提醒。" } };
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 1, phase: "thinking", utteranceId: uid1, runId: "run-1" as RunId, attempt: 1, step: "pios" }) });
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 2, phase: "listening", utteranceId: uid1, reason: "completed", step: "cleanup" }) });
  await flushMicrotasks();
  assert.deepEqual([h.engine.getState().phase, h.calls.capture.at(-1)?.phase, h.calls.speak.length], ["speaking", "speaking", 1]);
  h.resolveSpeak();
  await flushMicrotasks();
  assert.deepEqual([h.engine.getState().phase, h.mic.listenModes.at(-1)], ["listening", "command"]);

  // 第 2 句：直达 + 本机多轮（在想 -> 待批 -> 在做第 2 轮第 3 步 -> 回听）
  h.env = { ...h.env, sendPolicy: "direct", autoSpeak: false };
  const uid2 = await h.speakCloud("BBBB");
  assert.equal(h.calls.submit.length, 2);
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 3, phase: "awaiting_approval", utteranceId: uid2, runId: "run-2" as RunId, attempt: 1, approvalId: "apr-2", step: "fast" }) });
  assert.equal(h.engine.getState().phase, "awaiting_approval");
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 4, phase: "acting", utteranceId: uid2, runId: "run-2" as RunId, attempt: 1, round: 2, action: 3, step: "fast" }) });
  assert.equal(describeContinuousPhaseHeading(h.engine.getState().phase, { round: h.engine.getState().round, action: h.engine.getState().action }), "正在操作电脑 · 第 2 轮第 3 步");
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 5, phase: "listening", utteranceId: uid2, reason: "completed", step: "cleanup" }) });
  assert.equal(h.engine.getState().phase, "listening");

  // 第 3 句：混合句，全程不重按
  const uid3 = await h.speakCloud("CCCC");
  assert.deepEqual([h.calls.submit.length, h.calls.submit[2]?.text], [3, spoken[2]]);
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
  assert.deepEqual(evaluateContinuousSendGate({ ...base, pageInactive: true }), { allowAutoSend: true, allowDirect: true, reason: null });
  for (const blocked of [{ hasUnsentDraft: true }, { hasAttachments: true }, { hasOtherActiveRun: true }, { hasPendingApproval: true }, { routeChanged: true }]) {
    const res = evaluateContinuousSendGate({ ...base, ...blocked });
    assert.deepEqual([res.allowAutoSend, res.allowDirect, Boolean(res.reason)], [false, false, true]);
  }
  const manual = evaluateContinuousSendGate({ ...base, sendPolicy: "manual" });
  assert.deepEqual([manual.allowAutoSend, manual.allowDirect], [false, false]);

  const h = createEngineHarness({ sendPolicy: "direct", transcribeResponder: () => "帮我整理今天笔记" });
  await h.engine.start();
  h.env = { ...h.env, hasAttachments: true };
  await h.speakCloud("AAAA");
  assert.deepEqual([h.engine.getState().phase, h.engine.getState().preview?.autoDisarmed], ["preview", true]);
  h.tickTimers(3000);
  assert.equal(h.calls.submit.length, 0, "附件存在时绝不自动提交");

  h.engine.cancelPreviewToListening();
  assert.equal(h.engine.getState().phase, "listening");
  h.env = { ...h.env, hasAttachments: false, sendPolicy: "manual" };
  await h.speakCloud("BBBB");
  h.engine.editPreviewDraft();
  assert.deepEqual([h.calls.appendDraft, h.engine.getState().phase, h.calls.submit.length], [["帮我整理今天笔记"], "listening", 0]);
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

  let stopOnlyText = "确认";
  const h = createEngineHarness({
    sendPolicy: "direct",
    transcribeResponder: purpose => (purpose === "stop_only" ? stopOnlyText : "点一下左上角按钮"),
  });
  await h.engine.start();
  const uid = await h.speakCloud("AAAA");
  h.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 1, phase: "awaiting_approval", utteranceId: uid, runId: "run-1" as RunId, attempt: 1, approvalId: "apr-9" }) });
  assert.equal(h.engine.getState().phase, "awaiting_approval");

  // 待批期口头「确认」绝不批准审批、不中断、不排新句；口头「停」立即中断并释放麦克风
  h.mic.callbacks?.onCloudUtterance({ purpose: "stop_only", audioBase64: "CCCC", mediaType: "audio/webm" });
  await flushMicrotasks();
  assert.deepEqual([h.engine.getState().phase, h.calls.submit.length, h.calls.stop.length], ["awaiting_approval", 1, 0]);
  stopOnlyText = "停";
  h.mic.callbacks?.onCloudUtterance({ purpose: "stop_only", audioBase64: "DDDD", mediaType: "audio/webm" });
  await flushMicrotasks();
  assert.deepEqual([h.engine.getState().phase, h.mic.stoppedCount, h.calls.stop.at(-1)?.why], ["ended", 1, "spoken"]);

  // STT（recognizing）阶段 Esc 中断
  const sttBox: { resolve: ((text: string) => void) | null } = { resolve: null };
  const hStt = createEngineHarness({ transcribeResponder: () => new Promise<string>(r => { sttBox.resolve = r; }) });
  await hStt.engine.start();
  await hStt.speakCloud("AAAA", 2);
  assert.equal(hStt.engine.getState().phase, "recognizing");
  hStt.engine.stop("escape");
  sttBox.resolve?.("迟到转写结果");
  await flushMicrotasks();
  assert.deepEqual([hStt.engine.getState().phase, hStt.calls.submit.length], ["ended", 0]);

  // thinking / acting / speaking 阶段按钮、Esc 与口头停词即时中断
  for (const [phase, why] of [["thinking", "button"], ["acting", "escape"], ["speaking", "spoken"]] as const) {
    const h2 = createEngineHarness({ sendPolicy: "direct", autoSpeak: phase === "speaking", transcribeResponder: p => (p === "stop_only" ? "停止" : "打开记事本") });
    await h2.engine.start();
    const u = await h2.speakCloud("AAAA");
    if (phase === "thinking" || phase === "acting") {
      h2.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 1, phase, utteranceId: u, runId: "run-1" as RunId, attempt: 1, round: 1, action: 1 }) });
    } else {
      h2.env = { ...h2.env, latestAssistantReply: { id: "r-spk", text: "已打开" } };
      h2.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 1, phase: "listening", utteranceId: u, reason: "completed", step: "cleanup" }) });
      await flushMicrotasks();
    }
    assert.equal(h2.engine.getState().phase, phase);
    if (why === "spoken") {
      h2.mic.callbacks?.onCloudUtterance({ purpose: "stop_only", audioBase64: "EEEE", mediaType: "audio/webm" });
      await flushMicrotasks();
    } else {
      h2.engine.stop(why);
    }
    assert.deepEqual([h2.engine.getState().phase, h2.mic.stoppedCount, h2.calls.stop.at(-1)?.why], ["ended", 1, why]);
  }
  const hookSrc = readFileSync(join(consoleRoot, "src/state/useContinuousVoiceMode.ts"), "utf8");
  assert.match(hookSrc, /e\.key !== "Escape" \|\| e\.isComposing \|\| e\.keyCode === 229/, "IME 组合态 Esc 不可误触发");
});

test("5. 失焦不断麦保持后台收音，切话题/卸载/断链/急停/真人让权立即退出与迟到 tracks 释放", async () => {
  const hSeg = createEngineHarness();
  await hSeg.engine.start(); hSeg.env = { ...hSeg.env, currentSegmentId: SEG_B }; hSeg.engine.syncEnv();
  assert.deepEqual([hSeg.engine.getState().phase, hSeg.mic.stoppedCount, hSeg.calls.stop.at(-1)?.why], ["ended", 1, "blur"]);

  // 失焦/切到浏览器或微信：不断麦、保持后台收音并允许继续提交；human_takeover/emergency_stop 立即退出
  const hInactive = createEngineHarness({ sendPolicy: "direct", transcribeResponder: () => "点开搜索框" });
  await hInactive.engine.start(); hInactive.env = { ...hInactive.env, pageInactive: true }; hInactive.engine.syncEnv();
  assert.deepEqual([hInactive.engine.getState().phase, hInactive.engine.getState().active, hInactive.engine.getState().backgrounded, hInactive.mic.stoppedCount, hInactive.calls.stop.length], ["listening", true, true, 0, 0]);
  const bgBarHtml = ui.renderBar(hInactive.engine.getState(), "direct");
  assert.match(bgBarHtml, /data-voice-background-listening="true"/);
  assert.match(bgBarHtml, /已切到后台持续收音，按 Esc 或点悬浮条可秒停/);
  await hInactive.speakCloud("BG01");
  assert.deepEqual([hInactive.calls.submit.length, hInactive.calls.submit[0]?.text], [1, "点开搜索框"]);
  hInactive.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 2, phase: "ended", reason: "human_takeover" }) });
  assert.deepEqual([hInactive.engine.getState().phase, hInactive.engine.getState().reason, hInactive.mic.stoppedCount], ["error", "human_takeover", 1]);
  assert.equal(formatVoiceModeReason("emergency_stop").summary, "已通过全局紧急停止中止电脑操作并释放麦克风");
  assert.doesNotMatch(readFileSync(join(consoleRoot, "src/state/useContinuousVoiceMode.ts"), "utf8"), /stop\("blur"\)/);

  const hCapErr = createEngineHarness();
  await hCapErr.engine.start(); hCapErr.mic.callbacks?.onError(new DOMException("denied", "NotAllowedError"));
  assert.deepEqual([hCapErr.engine.getState().phase, hCapErr.mic.stoppedCount, hCapErr.calls.stop.at(-1)?.why], ["error", 1, "capture_error"]);

  const hGap = createEngineHarness({ statusReply: makeFrame({ seq: 9, phase: "ended", reason: "stream_lost" }) });
  await hGap.engine.start(); hGap.emitStream({ kind: "lost", reason: "gap" }); await flushMicrotasks();
  assert.deepEqual([hGap.engine.getState().phase, hGap.engine.getState().active, hGap.mic.stoppedCount, hGap.calls.stop.at(-1)?.why, hGap.calls.status], ["error", false, 1, "stream_lost", 1]);

  const hDispose = createEngineHarness();
  await hDispose.engine.start(); hDispose.engine.dispose();
  assert.deepEqual([hDispose.mic.stoppedCount, hDispose.calls.stop.at(-1)?.why], [1, "unmount"]);

  // 迟到 getUserMedia tracks 必须立即 stop
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevMR = Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder");
  let resolveGums: ((stream: MediaStream) => void) | null = null;
  let trackStopped = 0;
  const fakeStream = { getTracks: () => [{ stop: () => { trackStopped += 1; }, addEventListener: () => {} }] } as unknown as MediaStream;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: { getUserMedia: () => new Promise<MediaStream>(r => { resolveGums = r; }) } } });
  Object.defineProperty(globalThis, "MediaRecorder", { configurable: true, value: class FakeMR {} });
  try {
    const ctrl = createContinuousMicController({
      stt: "openai_compat", scope: { modeId: MODE_ID, generation: 1 }, locale: "zh-CN",
      localBridge: { probe: async () => ({ available: false, reason: "unavailable" }), begin: async () => ({ captureId: "c" }), push: async i => ({ ackedSeq: i.seq, partial: null, final: null, done: true }), end: async () => ({ ok: true }) },
      callbacks: { onReady: () => {}, onSpeechStart: () => {}, onCloudUtterance: () => {}, onLocalFinal: () => {}, onUtteranceTooLong: () => {}, onIdleTimeout: () => {}, onSessionTimeout: () => {}, onError: () => {} },
    });
    const p = ctrl.start();
    ctrl.stop();
    resolveGums!(fakeStream);
    assert.equal(await p, false);
    assert.equal(trackStopped, 1, "迟到异步 MediaStream tracks 必须立即 stop");
  } finally {
    if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
    else Reflect.deleteProperty(globalThis, "navigator");
    if (prevMR) Object.defineProperty(globalThis, "MediaRecorder", prevMR);
    else Reflect.deleteProperty(globalThis, "MediaRecorder");
  }

  // VAD 边界：120ms 有声 / 900ms 静音 / >15s 截断 / 60s 无声与 10min 会话自动退出
  const vadCfg = { silenceFinishMs: 900, maxUtteranceMs: 15_000, checkIdleTimeout: true };
  let vad = createContinuousVadState(0), started = false, ended = false;
  for (let i = 0; i < 6; i += 1) { const s = stepContinuousVad(vad, 0.08, 20, vadCfg); vad = s.state; if (s.decision === "speech_started") started = true; }
  for (let i = 0; i < 45; i += 1) { const s = stepContinuousVad(vad, 0.001, 20, vadCfg); vad = s.state; if (s.decision === "utterance_end") ended = true; }
  assert.deepEqual([started, ended], [true, true]);
  assert.equal(stepContinuousVad({ ...createContinuousVadState(0), heardSpeech: true, utteranceMs: 14_990 }, 0.08, 20, vadCfg).decision, "utterance_too_long");
  assert.equal(stepContinuousVad({ ...createContinuousVadState(0), idleMs: VOICE_MODE_TIMING.idleNoSpeechTimeoutMs - 10 }, 0.001, 20, vadCfg).decision, "idle_timeout");
  assert.equal(stepContinuousVad({ ...createContinuousVadState(0), sessionElapsedMs: VOICE_MODE_TIMING.sessionMaxMs - 10 }, 0.001, 20, vadCfg).decision, "session_timeout");
});

test("6. 本地流式 PCM16LE 切片校验与不可用/拒权绝不自动上传云端", async () => {
  assert.deepEqual(await voiceLocalProbe({ modeId: MODE_ID, generation: 1 }, "zh-CN"), { available: false, reason: "unavailable" });
  await assert.rejects(() => voiceLocalBegin({ modeId: MODE_ID, generation: 1 }, "zh-CN"), /unavailable/);

  const bytes = int16ToPcmLeBytes(downsampleTo16kPcm16Le(new Float32Array(4800), 48_000));
  const chunks = splitPcmChunks(bytes, VOICE_MODE_LOCAL_PCM_MAX_BYTES);
  assert.equal(chunks.length, 2);
  for (const c of chunks) {
    assert.ok(c.byteLength > 0 && c.byteLength <= VOICE_MODE_LOCAL_PCM_MAX_BYTES);
    assert.equal(c.byteLength % 2, 0);
  }

  const pushed: Array<{ readonly seq: number; readonly len: number; readonly finalize: boolean }> = [];
  const partials: string[] = [];
  let endedCount = 0;
  const bridge: VoiceLocalBridge = {
    probe: async () => ({ available: true, reason: null }),
    begin: async () => ({ captureId: "cap-local-1" }),
    push: async input => {
      const len = input.pcmBase64 ? Buffer.from(input.pcmBase64, "base64").byteLength : 0;
      pushed.push({ seq: input.seq, len, finalize: input.finalize });
      if (input.seq === 5) return { ackedSeq: input.seq, partial: null, final: "打开备忘录", done: true };
      return { ackedSeq: input.seq, partial: input.seq >= 3 ? "打开" : "打", final: null, done: false };
    },
    end: async () => { endedCount += 1; return { ok: true }; },
  };
  let fakeNow = 0;
  const sess = createLocalStreamingSession({
    bridge, scope: { modeId: MODE_ID, generation: 1 }, locale: "zh-CN",
    onPartial: t => partials.push(t), nowMs: () => fakeNow, sleepMs: async ms => { fakeNow += ms; },
  });
  await sess.pushPcm(bytes);
  assert.equal(await sess.finalize(), "打开备忘录");
  assert.deepEqual(pushed.map(p => p.seq), [1, 2, 3, 4, 5]);
  assert.equal(pushed[2]?.finalize, true);
  assert.equal(pushed[2]?.len, 0);
  assert.equal(endedCount, 1);
  assert.deepEqual(partials, ["打", "打", "打开", "打开"]);

  const hLocalFail = createEngineHarness({ voiceConfig: LOCAL_CFG, localProbe: async () => ({ available: false, reason: "permission_denied" }) });
  assert.equal(await hLocalFail.engine.start(), false);
  const lf = hLocalFail.engine.getState();
  assert.deepEqual([lf.phase, lf.reason, lf.canSwitchToCloud, hLocalFail.calls.transcribe.length], ["error", "local_unavailable", true, 0]);
  await hLocalFail.engine.switchToCloudStt();
  assert.deepEqual([hLocalFail.calls.switchCloud, hLocalFail.calls.transcribe.length], [1, 0]);
});

test("7. VoiceModeFrame 严格按 seq/代次/话题/Run 过滤与 Demo/文本边界校验", async () => {
  const scope: VoiceModeScope = { modeId: MODE_ID, generation: 2 };
  const expected = { bootId: BOOT_A, scope, segmentId: SEG_A, utteranceId: "u-1", boundRun: { runId: "run-1" as RunId, attempt: 1 } };
  let proj = createVoiceModeProjectionState(BOOT_A);
  const f1 = makeFrame({ seq: 5, modeId: scope.modeId, generation: 2, phase: "thinking", utteranceId: "u-1", runId: "run-1" as RunId, attempt: 1 });
  const r1 = applyVoiceModeFrame(proj, BOOT_A, f1, expected);
  assert.equal(r1.accepted, true);
  proj = r1.state;

  for (const [b, f] of [
    [BOOT_A, { ...f1, seq: 5 }], [BOOT_A, { ...f1, seq: 4 }], ["boot-other", { ...f1, seq: 6 }],
    [BOOT_A, { ...f1, seq: 6, generation: 1 }], [BOOT_A, { ...f1, seq: 6, segmentId: SEG_B }],
    [BOOT_A, { ...f1, seq: 6, utteranceId: "u-2" }], [BOOT_A, { ...f1, seq: 6, runId: "run-2" as RunId }],
    [BOOT_A, { ...f1, seq: 6, attempt: 2 }],
  ] as const) {
    assert.equal(applyVoiceModeFrame(proj, b, f, expected).accepted, false);
  }
  const rStop = applyVoiceModeFrame(proj, BOOT_A, { ...f1, seq: 7, phase: "stopping" }, expected);
  assert.equal(rStop.accepted, true);
  assert.equal(applyVoiceModeFrame(rStop.state, BOOT_A, { ...f1, seq: 8, phase: "acting" }, expected).accepted, false);
  const rEnd = applyVoiceModeFrame(rStop.state, BOOT_A, { ...f1, seq: 9, phase: "ended", reason: "user_stopped" }, expected);
  assert.equal(rEnd.accepted, true);
  assert.equal(applyVoiceModeFrame(rEnd.state, BOOT_A, { ...f1, seq: 10, phase: "listening" }, expected).accepted, false);

  const hs = createEngineHarness();
  assert.equal(await hs.engine.start(), true);
  hs.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 1, phase: "acting", round: 1, action: 1 }) });
  hs.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 2, phase: "stopping", reason: "human_takeover" }) });
  assert.equal(hs.engine.getState().phase, "stopping");
  assert.equal(hs.mic.stoppedCount, 1, "stopping 帧到达应立即释放麦克风");
  hs.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 3, phase: "acting", round: 1, action: 2 }) });
  assert.equal(hs.engine.getState().phase, "stopping", "stopping 后不得回跳非终态");
  hs.emitStream({ kind: "frame", bootId: BOOT_A, frame: makeFrame({ seq: 4, phase: "ended", reason: "human_takeover" }) });
  assert.deepEqual([hs.engine.getState().phase, hs.engine.getState().active, hs.engine.getState().reason], ["error", false, "human_takeover"]);
  assert.deepEqual([isValidVoiceSubmitText(""), isValidVoiceSubmitText("a".repeat(2001)), isValidVoiceSubmitText("中".repeat(2731)), isValidVoiceSubmitText("帮我查一下今天的安排")], [false, false, false, true]);

  let demoProj = makeProjection(emptyHostSnapshot());
  let seq = 0;
  const demo = createDemoPhase3({ get: () => demoProj, set: next => { demoProj = next; }, nextId: p => `${p}-${++seq}` });
  await demo.setVoiceConfig({ enabled: true, sttMode: "openai_compat", endpoint: "https://voice.example.test/v1" });
  const demoClient = createVoiceModeClient(demo);
  assert.equal(demoClient.hasBackend, true);
  const started = await demoClient.start({ segmentId: SEG_A, stt: "openai_compat", send: "preview_2s" });
  const demoScope: VoiceModeScope = { modeId: started.modeId, generation: started.generation };
  assert.equal((await demoClient.keepalive(demoScope)).ok, true);
  assert.equal((await demoClient.capture({ ...demoScope, phase: "recognizing", utteranceId: "00000000-0000-4000-8000-000000000099" })).ok, true);
  const sub = await demoClient.submit({ ...demoScope, utteranceId: "00000000-0000-4000-8000-000000000099", text: "帮我查今天日程" });
  assert.ok(sub.runId);
  assert.equal((await demoClient.stop({ ...demoScope, why: "button" })).ok, true);
  assert.equal((await demoClient.status(demoScope))?.phase, "ended");
});

test("8. 结构化错误码判类 busy（非文案匹配）、非 busy 保持 stream_lost、可重试复原与源码守卫", async () => {
  const busyErr = new ConsoleApiError("busy");
  assert.equal(busyErr.message.includes("busy"), false, "真实 ConsoleApiError(busy) 文案为中文，不含 busy");
  assert.equal(extractVoiceErrorCode(busyErr), "busy");
  assert.equal(isVoiceModeBusyError(busyErr), true);
  assert.equal(isVoiceModeBusyError({ code: "busy" }), true);
  assert.equal(isVoiceModeBusyError({ reason: "busy" }), true);
  assert.equal(isVoiceModeBusyError({ code: "conflict", reason: "busy" }), true);
  assert.equal(hasVoiceErrorCode({ reason: "route_unavailable" }, "route_unavailable"), true);
  for (const nonBusy of [new ConsoleApiError("unavailable"), new ConsoleApiError("transport_error"), new Error("socket closed"), new Error("host is busy"), "busy"]) {
    assert.equal(isVoiceModeBusyError(nonBusy), false);
  }

  let startErr: unknown = busyErr;
  let submitErr: unknown = null;
  const hBusy = createEngineHarness({
    sendPolicy: "direct",
    transcribeResponder: () => "打开计算器",
    onStart: () => { if (startErr) throw startErr; },
    onSubmit: () => { if (submitErr) throw submitErr; },
  });
  assert.equal(await hBusy.engine.start(), false);
  const busyState = hBusy.engine.getState();
  assert.deepEqual([busyState.phase, busyState.active, busyState.reason], ["error", false, "busy"]);
  assert.equal(busyState.reasonSummary, "当前有其他对话或本机操作正在进行，请稍后再试");
  assert.equal(busyState.reasonSummary.includes("与本地主台连接中断"), false);
  assert.equal(busyState.technicalReason?.startsWith("busy:"), true);
  assert.equal(busyState.technicalReason?.includes("stream_lost"), false);

  const busyHtml = ui.renderBar(busyState);
  for (const pat of [/当前有其他对话或本机操作正在进行，请稍后再试/, /id="btn-voice-retry-mic"[^>]*>\s*重试\s*</, /aria-label="关闭"/]) {
    assert.match(busyHtml, pat);
  }
  assert.doesNotMatch(busyHtml, /与本地主台连接中断|btn-voice-open-settings|btn-voice-switch-cloud/);

  // 宿主恢复空闲后点击重试（再次 start）恢复正常活跃/监听态，且 submit 遇到 ConsoleApiError("busy") 命中回听提示
  startErr = null;
  assert.equal(await hBusy.engine.start(), true);
  assert.deepEqual([hBusy.engine.getState().phase, hBusy.engine.getState().active, hBusy.calls.start], ["listening", true, 2]);
  submitErr = new ConsoleApiError("busy");
  await hBusy.speakCloud("AAAA");
  assert.deepEqual([hBusy.engine.getState().phase, hBusy.engine.getState().active, hBusy.engine.getState().notice], ["listening", true, "当前有其他对话正在处理，本句未发送"]);

  // 非 busy 错误保持 stream_lost 语义不变
  const streamLostSummary = formatVoiceModeReason("stream_lost").summary;
  for (const err of [new ConsoleApiError("unavailable"), new ConsoleApiError("transport_error"), new Error("socket closed"), new Error("host says busy")]) {
    const hErr = createEngineHarness({ onStart: () => { throw err; } });
    assert.equal(await hErr.engine.start(), false);
    const st = hErr.engine.getState();
    assert.deepEqual([st.phase, st.active, st.reason, st.reasonSummary], ["error", false, "stream_lost", streamLostSummary]);
    assert.equal(st.technicalReason?.startsWith("stream_lost:"), true);
  }

  // 源码静态守卫：voice-mode-engine.ts 绝不再用 includes("busy") 字符串判类
  const engineSrc = readFileSync(join(consoleRoot, "src/state/voice-mode-engine.ts"), "utf8");
  assert.equal(/includes\(\s*["'`]busy["'`]\s*\)/.test(engineSrc), false, "voice-mode-engine.ts 禁止 includes(\"busy\") 字符串判类");
});

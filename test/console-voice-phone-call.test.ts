import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import {
  PROACTIVE_ACK_PREFIX, type ConsoleSnapshot, type InboxMessage, type MessageId,
  type ModelPick, type RunId, type SegmentId, type VoiceConfigView, type VoiceModeFrame,
  type VoiceModePhase, type VoiceModeScope, type VoiceModeSend, type VoiceModeStopWhy,
} from "@pios/contracts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import type { ContinuousListenMode, ContinuousMicCallbacks, ContinuousMicController } from "../apps/console/src/api/voice-mode-capture.ts";
import type { VoiceModeClient } from "../apps/console/src/api/voice-mode-client.ts";
import { playAudioElementUntilDone, type PlayableAudioLike } from "../apps/console/src/state/usePhase3Actions.ts";
import type { VoiceModeStreamEvent } from "../apps/console/src/state/useVoiceModeFrames.ts";
import {
  createContinuousVoiceEngine, INITIAL_CONTINUOUS_VOICE_STATE,
  type ContinuousEnvSnapshot, type ContinuousVoiceState,
} from "../apps/console/src/state/voice-mode-engine.ts";
import {
  getVoiceModePrefs, readStoredPrefs, resetVoiceModePrefsForTests, setVoiceModePrefs,
  VOICE_MODE_PREFS_STORAGE_KEY,
} from "../apps/console/src/state/voice-mode-prefs.ts";

interface PhoneUiHarness {
  readonly pickLatestAssistantReply: (chat: ReturnType<typeof projectHostSnapshot>["chat"]) => { readonly id: string; readonly text: string } | null;
  readonly renderCallBar: (state: ContinuousVoiceState, opts?: { readonly sendPolicy?: VoiceModeSend; readonly autoSpeak?: boolean }) => string;
  readonly renderRoutesCard: () => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-voice-phone-call-harness.tsx";
const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { pickLatestAssistantReply } from "/src/components/ChatView.tsx";
import { SettingsChatRoutesCard } from "/src/components/SettingsChatRoutesCard.tsx";
import { ContinuousVoiceControlBar } from "/src/components/voice-mode-bar.tsx";
const noop = () => {};
export { pickLatestAssistantReply };
export const renderCallBar = (state, opts = {}) => renderToStaticMarkup(createElement(ContinuousVoiceControlBar, {
  state,
  sendPolicy: opts.sendPolicy ?? "direct",
  ttsAvailable: true,
  autoSpeak: opts.autoSpeak ?? true,
  onFinishUtterance: noop,
  onStop: noop,
  onInterruptSpeaking: noop,
  onSendNow: noop,
  onCancelPreview: noop,
  onEditDraft: noop,
  onSelectSendPolicy: noop,
  onToggleAutoSpeak: noop,
  onSwitchToCloud: noop,
  onRetry: noop,
  onDismiss: noop,
}));
export const renderRoutesCard = () => renderToStaticMarkup(createElement(SettingsChatRoutesCard, {
  channels: CHANNEL_CATALOG,
  mainModel: { provider: "api", model: "claude-opus-4-6", thinking: "high", fast: false },
  routes: null,
  voiceControlStatus: null,
  busy: false,
  onSave: async () => true,
}));
`;

let vite: ViteDevServer | null = null;
let ui!: PhoneUiHarness;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    configFile: join(consoleRoot, "vite.config.ts"),
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-voice-phone-call-harness",
      resolveId: id => (id === virtualId ? id : null),
      load: id => (id === virtualId ? harnessSource : null),
    }],
  });
  ui = (await vite.ssrLoadModule(virtualId)) as PhoneUiHarness;
});

after(async () => { await vite?.close(); });

const flushMicrotasks = async (rounds = 12) => { for (let i = 0; i < rounds; i += 1) await Promise.resolve(); };
const CLOUD_CFG: VoiceConfigView = {
  enabled: true, ttsMode: "macos_say", sttMode: "openai_compat", localLocale: "zh-CN",
  endpoint: "https://voice.example.test/v1", ttsModel: "tts-1", sttModel: "whisper-1",
  ttsVoice: "Tingting", hasApiKey: true, proxyId: null,
};
const SEG = "seg-call" as SegmentId;
const MODE_ID = "00000000-0000-4000-8000-000000000088";
const PICK: ModelPick = { provider: "api", model: "claude-opus-4-6", thinking: "high", fast: false };

const makeMsg = (overrides: Omit<Partial<InboxMessage>, "id"> & { readonly id: string; readonly clientId: string; readonly content: string }): InboxMessage => ({
  id: overrides.id as MessageId,
  clientId: overrides.clientId,
  requestHash: `h-${overrides.id}`,
  segmentId: SEG,
  ephemeral: false,
  replyToId: overrides.replyToId ?? null,
  targetMissionId: null,
  targetEpoch: null,
  executiveRoleVersionId: "rv-1" as never,
  executiveModelSnapshot: PICK,
  content: overrides.content,
  attachments: [],
  createdAt: overrides.createdAt ?? 1_760_000_000_000,
});

function createCallHarness(opts: { readonly sendPolicy?: VoiceModeSend; readonly autoSpeak?: boolean; readonly spokenText?: string } = {}) {
  const calls = {
    stopAudio: 0,
    stop: [] as VoiceModeStopWhy[],
    speak: [] as Array<{ readonly text: string; readonly id: string }>,
  };
  const mic = { stoppedCount: 0, listenModes: [] as ContinuousListenMode[], callbacks: null as ContinuousMicCallbacks | null };
  let env: ContinuousEnvSnapshot = {
    voiceConfig: CLOUD_CFG, currentSegmentId: SEG, activeChatRunId: null,
    hasUnsentDraft: false, hasAttachments: false, hasPendingApproval: false, pageInactive: false,
    sendPolicy: opts.sendPolicy ?? "direct", autoSpeak: opts.autoSpeak ?? true, ttsAvailable: true,
    latestAssistantReply: null,
  };
  let speakResolver: (() => void) | null = null;
  let runSeq = 0;
  const listeners = new Set<(ev: VoiceModeStreamEvent) => void>();
  const scope: VoiceModeScope = { modeId: MODE_ID, generation: 1 };
  const client: VoiceModeClient = {
    hasBackend: true,
    async start() { return { ...scope, bootId: "boot-call", leaseMs: 3000 }; },
    async keepalive() { return { ok: true }; },
    async capture() { return { ok: true }; },
    async transcribe() { return { text: opts.spokenText ?? "帮我打开日历" }; },
    async submit() { runSeq += 1; return { messageId: `m-${runSeq}` as MessageId, runId: `r-${runSeq}` as RunId, attempt: 1 }; },
    async stop(input) { calls.stop.push(input.why); return { ok: true, state: "ended" }; },
    async status() { return null; },
    local: {
      probe: async () => ({ available: true, reason: null }),
      begin: async () => ({ captureId: "c1" }),
      push: async i => ({ ackedSeq: i.seq, partial: null, final: null, done: i.finalize }),
      end: async () => ({ ok: true }),
    },
  };
  const engine = createContinuousVoiceEngine({
    getClient: () => client,
    getEnv: () => env,
    subscribeStream: fn => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    speakText: (text, id) => { calls.speak.push({ text, id }); return new Promise<void>(r => { speakResolver = r; }); },
    stopAudio: () => { calls.stopAudio += 1; const fn = speakResolver; speakResolver = null; fn?.(); },
    onAppendDraft: () => {},
    onShowToast: () => {},
    onSwitchToCloudStt: async () => true,
    onStateChange: () => {},
    setIntervalFn: () => 1 as unknown as ReturnType<typeof setInterval>,
    clearIntervalFn: () => {},
    micFactory: ({ callbacks }): ContinuousMicController => {
      mic.callbacks = callbacks;
      return {
        async start() { callbacks.onReady(); return true; },
        setListenMode(mode) { mic.listenModes.push(mode); },
        finishCurrentUtterance() {},
        stop() { mic.stoppedCount += 1; },
      };
    },
  });
  const emitFrame = (seq: number, phase: VoiceModePhase, extra: Partial<VoiceModeFrame> = {}) => {
    const frame: VoiceModeFrame = {
      kind: "voice.mode", seq, text: "", missionId: null, modeId: MODE_ID, generation: 1,
      segmentId: SEG, utteranceId: null, runId: null, messageId: null, attempt: 0,
      step: "cleanup", round: 0, action: 0, callId: null, approvalId: null, reason: null, effect: "none",
      phase, ...extra,
    };
    for (const fn of [...listeners]) fn({ kind: "frame", bootId: "boot-call", frame });
  };
  return {
    calls, mic, engine, emitFrame,
    get env() { return env; },
    set env(next: ContinuousEnvSnapshot) { env = next; },
    resolveSpeak() { const fn = speakResolver; speakResolver = null; fn?.(); },
    async speakCloud(): Promise<string> {
      mic.callbacks?.onSpeechStart("command");
      const uid = engine.getState().utteranceId!;
      mic.callbacks?.onCloudUtterance({ purpose: "command", audioBase64: "AAAA", mediaType: "audio/webm" });
      await flushMicrotasks();
      return uid;
    },
  };
}

test("1. 默认偏好即真·打电话模式（continuous + direct + autoSpeak: true）且可持久化切回", () => {
  const store = new Map<string, string>();
  store.set("pios.voiceModePrefs.v1", JSON.stringify({ entryMode: "single", sendPolicy: "preview_2s" }));
  const prevWin = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    },
  };
  try {
    resetVoiceModePrefsForTests();
    assert.deepEqual(getVoiceModePrefs(), { entryMode: "continuous", sendPolicy: "direct", autoSpeak: true });
    assert.equal(VOICE_MODE_PREFS_STORAGE_KEY, "pios.voiceModePrefs.v2");

    setVoiceModePrefs({ entryMode: "single", sendPolicy: "manual", autoSpeak: false });
    assert.deepEqual(getVoiceModePrefs(), { entryMode: "single", sendPolicy: "manual", autoSpeak: false });
    assert.deepEqual(readStoredPrefs(), { entryMode: "single", sendPolicy: "manual", autoSpeak: false });

    setVoiceModePrefs({ entryMode: "continuous", sendPolicy: "preview_2s", autoSpeak: true });
    assert.deepEqual(readStoredPrefs(), { entryMode: "continuous", sendPolicy: "preview_2s", autoSpeak: true });
  } finally {
    (globalThis as { window?: unknown }).window = prevWin;
    resetVoiceModePrefsForTests();
  }
});

test("2. voice-mode 对应的 proactive-ack 与 -voice-result 投射为正常助理气泡并触发播报，普通提醒回执保持原状", async () => {
  const base = emptyHostSnapshot();
  const snapshot: ConsoleSnapshot = {
    ...base,
    company: { ...base.company, segmentId: SEG },
    messages: [
      makeMsg({ id: "m-text-u1", clientId: "chat-1", content: "明天九点提醒我开会", createdAt: 1000 }),
      makeMsg({ id: "m-text-ack", clientId: `${PROACTIVE_ACK_PREFIX}m-text-u1`, replyToId: "m-text-u1" as MessageId, content: "记下了，明天 09:00 提醒你开会。", createdAt: 1100 }),
      makeMsg({ id: "m-text-warn", clientId: `${PROACTIVE_ACK_PREFIX}m-other`, replyToId: null, content: "剩余步骤未继续。无法监听真人键鼠让权信号。", createdAt: 1200 }),
      makeMsg({ id: "m-voice-u1", clientId: "voice-mode:utt-1", content: "帮我打开日历", createdAt: 2000 }),
      makeMsg({ id: "m-voice-r1", clientId: `${PROACTIVE_ACK_PREFIX}m-voice-u1`, replyToId: "m-voice-u1" as MessageId, content: "已经帮你把日历打开了。", createdAt: 2100 }),
      makeMsg({ id: "m-voice-r2", clientId: `${PROACTIVE_ACK_PREFIX}m-old-voice-result`, replyToId: null, content: "当前窗口需要你点一下确认。", createdAt: 2200 }),
    ],
  };
  const proj = projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null, toolCapabilities: null,
    hostDriverStatus: null, importedFiles: [], skills: [], skillCatalog: null, mcpExtensions: [], ruleBook: null,
    evolution: null, workerScenes: [], releasedSummaries: {}, artifacts: [], missionTrees: {}, completedTrees: {}, messageResults: {},
  });

  const textAck = proj.chat.find(c => c.id === "m-text-ack");
  const textWarn = proj.chat.find(c => c.id === "m-text-warn");
  const voiceR1 = proj.chat.find(c => c.id === "m-voice-r1");
  const voiceR2 = proj.chat.find(c => c.id === "m-voice-r2");

  assert.deepEqual([textAck?.isSystemNotice, textAck?.proactiveKind, textAck?.proactiveTone], [true, "ack", "ok"]);
  assert.deepEqual([textWarn?.isSystemNotice, textWarn?.proactiveKind, textWarn?.proactiveTone], [true, "ack", "warn"]);
  assert.deepEqual([voiceR1?.role, voiceR1?.isSystemNotice, voiceR1?.isVoiceReply], ["gm", undefined, true]);
  assert.deepEqual([voiceR2?.role, voiceR2?.isSystemNotice, voiceR2?.isVoiceReply], ["gm", undefined, true]);

  const latest = ui.pickLatestAssistantReply(proj.chat);
  assert.deepEqual(latest, { id: "m-voice-r2", text: "当前窗口需要你点一下确认。" });

  // Verify non-voice ack is skipped by pickLatestAssistantReply
  assert.equal(ui.pickLatestAssistantReply(proj.chat.filter(c => !c.isVoiceReply)), null);

  // End-to-end: engine picks up projected voice reply via syncEnv() and speaks it
  const h = createCallHarness();
  assert.equal(await h.engine.start(), true);
  const uid = await h.speakCloud();
  h.emitFrame(1, "listening", { utteranceId: uid, reason: "completed" });
  assert.equal(h.calls.speak.length, 0, "回复尚未到达前先回听等待");
  h.env = { ...h.env, latestAssistantReply: ui.pickLatestAssistantReply(proj.chat.filter(c => c.id !== "m-voice-r2")) };
  h.engine.syncEnv();
  await flushMicrotasks();
  assert.equal(h.engine.getState().phase, "speaking");
  assert.deepEqual(h.calls.speak, [{ text: "已经帮你把日历打开了。", id: "vm-reply:m-voice-r1" }]);
  assert.equal(h.mic.listenModes.at(-1), "paused", "播报期间必须暂停收音防回声");
  h.engine.dispose();
});

test("3. 播报期间 interruptSpeaking 一键打断不挂断 + 非 user_stopped 引导回复正常播报", async () => {
  const h = createCallHarness();
  await h.engine.start();
  const uid1 = await h.speakCloud();
  h.env = { ...h.env, latestAssistantReply: { id: "r-guide", text: "这个页面需要你先输入验证码，我等你输完。" } };
  // need_user (non-completed, non-user_stopped) should ALSO speak the helpful guidance reply
  h.emitFrame(1, "listening", { utteranceId: uid1, reason: "need_user" });
  await flushMicrotasks();
  assert.equal(h.engine.getState().phase, "speaking");
  assert.equal(h.calls.speak.length, 1);
  assert.equal(h.mic.listenModes.at(-1), "paused");

  // User taps 「打断」: immediately stops audio, resumes listening, does NOT hang up
  h.engine.interruptSpeaking();
  await flushMicrotasks();
  assert.equal(h.calls.stopAudio, 1);
  assert.equal(h.calls.stop.length, 0, "打断绝不能挂断通话");
  assert.equal(h.engine.getState().phase, "listening");
  assert.equal(h.engine.getState().active, true);
  assert.equal(h.mic.listenModes.at(-1), "command");

  // user_stopped must NOT speak
  const uid2 = await h.speakCloud();
  h.env = { ...h.env, latestAssistantReply: { id: "r-stopped", text: "已停止。" } };
  h.emitFrame(2, "listening", { utteranceId: uid2, reason: "user_stopped" });
  await flushMicrotasks();
  assert.equal(h.engine.getState().phase, "listening");
  assert.equal(h.calls.speak.length, 1);
  h.engine.dispose();
});

test("4. 云端 audioBase64 播报必须等待 onended 或 stopAudio 中止才 resolve（绝不提前开麦录回声）", async () => {
  const makeMockAudio = (): PlayableAudioLike & { paused: boolean } => ({
    onended: null,
    onerror: null,
    paused: false,
    play() { return Promise.resolve(); },
    pause() { this.paused = true; },
  });

  // Case A: waits until onended
  const a1 = makeMockAudio();
  let done1 = false;
  let cancel1: (() => void) | null = null;
  const p1 = playAudioElementUntilDone(a1, c => { cancel1 = c; }).then(() => { done1 = true; });
  await flushMicrotasks();
  assert.equal(done1, false, "audio.play() resolve 时音频仍在播放，Promise 不可提前结束");
  assert.ok(cancel1);
  (a1.onended as (() => void) | null)?.();
  await p1;
  assert.equal(done1, true);
  assert.equal(cancel1, null);

  // Case B: stopAudio cancel resolves immediately without hanging
  const a2 = makeMockAudio();
  let done2 = false;
  let cancel2: (() => void) | null = null;
  const p2 = playAudioElementUntilDone(a2, c => { cancel2 = c; }).then(() => { done2 = true; });
  await flushMicrotasks();
  assert.equal(done2, false);
  (cancel2 as (() => void) | null)?.();
  await p2;
  assert.equal(done2, true);
});

test("5. 通话条 UI（「通话中·请说话」「打断」「开声/静音」「挂断」）、设置页修正文案与 Hook 源码守卫", () => {
  const listenIdle = ui.renderCallBar({ ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "listening", active: true });
  assert.match(listenIdle, /通话中 · 请说话/);
  assert.match(listenIdle, /开声/);
  assert.match(listenIdle, /挂断/);

  const listenTalking = ui.renderCallBar({ ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "listening", active: true, utteranceId: "u-1" });
  assert.match(listenTalking, /正在听…/);

  const speakingHtml = ui.renderCallBar({ ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "speaking", active: true });
  assert.match(speakingHtml, /正在说话…/);
  assert.match(speakingHtml, /id="btn-voice-interrupt"[^>]*data-voice-interrupt="true"[^>]*>打断</);

  const mutedHtml = ui.renderCallBar({ ...INITIAL_CONTINUOUS_VOICE_STATE, phase: "thinking", active: true }, { autoSpeak: false });
  assert.match(mutedHtml, /思考中…/);
  assert.match(mutedHtml, /静音/);

  const routesHtml = ui.renderRoutesCard();
  assert.match(routesHtml, /语音通话操控视觉模型（连续语音操控专用）/);
  assert.match(routesHtml, /主对话与小组打字操电脑仍使用各自配置的模型/);
  assert.doesNotMatch(routesHtml, /语音与视觉操控共用/);

  const hookSrc = readFileSync(join(consoleRoot, "src/state/useContinuousVoiceMode.ts"), "utf8");
  assert.match(hookSrc, /phase3\.stopAudio\(true\)/);
  assert.match(hookSrc, /latestAssistantReply\?\.text/);
});

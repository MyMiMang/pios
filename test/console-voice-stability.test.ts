import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  PROACTIVE_ACK_PREFIX, PROACTIVE_REMINDER_PREFIX, type InboxMessage, type MessageId,
  type MessageResult, type ModelPick, type RunId, type SegmentId, type VoiceConfigView,
  type VoiceModeFrame, type VoiceModePhase, type VoiceModeScope, type VoiceModeSend,
  type VoiceModeStopWhy,
} from "@pios/contracts";
import {
  isTerminalMessageResult, selectMessagesNeedingResult,
} from "../apps/console/src/api/host-sync-coalescer.ts";
import { ConsoleApiError } from "../apps/console/src/api/ipc-errors.ts";
import type {
  ContinuousListenMode, ContinuousMicCallbacks, ContinuousMicController,
} from "../apps/console/src/api/voice-mode-capture.ts";
import type { VoiceModeClient } from "../apps/console/src/api/voice-mode-client.ts";
import { runSpeakVoiceRequest } from "../apps/console/src/state/usePhase3Actions.ts";
import type { VoiceModeStreamEvent } from "../apps/console/src/state/useVoiceModeFrames.ts";
import {
  createContinuousVoiceEngine, type ContinuousEnvSnapshot,
} from "../apps/console/src/state/voice-mode-engine.ts";
import { VOICE_MODE_PENDING_SPEAK_TIMEOUT_MS } from "../apps/console/src/state/voice-mode-engine-types.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const SEG = "seg-stab" as SegmentId;
const MODE_ID = "00000000-0000-4000-8000-000000000099";
const PICK: ModelPick = { provider: "api", model: "claude-opus-4-6", thinking: "high", fast: false };
const CLOUD_CFG: VoiceConfigView = {
  enabled: true, ttsMode: "macos_say", sttMode: "openai_compat", localLocale: "zh-CN",
  endpoint: "https://voice.example.test/v1", ttsModel: "tts-1", sttModel: "whisper-1",
  ttsVoice: "Tingting", hasApiKey: true, proxyId: null,
};

const flushMicrotasks = async (rounds = 12) => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
};

const makeMsg = (overrides: {
  readonly id: string;
  readonly clientId: string;
  readonly content: string;
  readonly replyToId?: MessageId | null;
}): InboxMessage => ({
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
  createdAt: 1_760_000_000_000,
});

function createStabilityHarness(opts: {
  readonly autoSpeak?: boolean;
  readonly ttsAvailable?: boolean;
  readonly sendPolicy?: VoiceModeSend;
  readonly holdMicStart?: boolean;
  readonly onKeepalive?: () => Promise<{ readonly ok: true }>;
} = {}) {
  const calls = {
    keepalive: 0,
    stopAudio: 0,
    stop: [] as VoiceModeStopWhy[],
    speak: [] as Array<{ readonly text: string; readonly id: string }>,
  };
  let nowMs = 1_000;
  let nextTimerId = 1;
  let runSeq = 0;
  let micStartResolver: ((ok: boolean) => void) | null = null;
  let speakResolver: (() => void) | null = null;
  const timers = new Map<number, { readonly cb: () => void; readonly ms: number; nextAt: number }>();
  const listeners = new Set<(ev: VoiceModeStreamEvent) => void>();
  const mic = {
    stoppedCount: 0,
    listenModes: [] as ContinuousListenMode[],
    callbacks: null as ContinuousMicCallbacks | null,
  };
  let env: ContinuousEnvSnapshot = {
    voiceConfig: CLOUD_CFG,
    currentSegmentId: SEG,
    activeChatRunId: null,
    hasUnsentDraft: false,
    hasAttachments: false,
    hasPendingApproval: false,
    pageInactive: false,
    sendPolicy: opts.sendPolicy ?? "direct",
    autoSpeak: opts.autoSpeak ?? true,
    ttsAvailable: opts.ttsAvailable ?? true,
    latestAssistantReply: null,
  };
  const scope: VoiceModeScope = { modeId: MODE_ID, generation: 1 };
  const client: VoiceModeClient = {
    hasBackend: true,
    async start() { return { ...scope, bootId: "boot-stab", leaseMs: 3000 }; },
    async keepalive() {
      calls.keepalive += 1;
      return opts.onKeepalive ? opts.onKeepalive() : { ok: true };
    },
    async capture() { return { ok: true }; },
    async transcribe() { return { text: "帮我看下日程" }; },
    async submit() {
      runSeq += 1;
      return { messageId: `m-${runSeq}` as MessageId, runId: `r-${runSeq}` as RunId, attempt: 1 };
    },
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
    speakText: (text, id) => {
      calls.speak.push({ text, id });
      return new Promise<void>(r => { speakResolver = r; });
    },
    stopAudio: () => { calls.stopAudio += 1; const fn = speakResolver; speakResolver = null; fn?.(); },
    onAppendDraft: () => {},
    onShowToast: () => {},
    onSwitchToCloudStt: async () => true,
    onStateChange: () => {},
    nowMono: () => nowMs,
    setIntervalFn: (cb, ms) => {
      const id = nextTimerId++;
      timers.set(id, { cb, ms, nextAt: nowMs + ms });
      return id as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: id => { timers.delete(id as unknown as number); },
    micFactory: ({ callbacks }): ContinuousMicController => {
      mic.callbacks = callbacks;
      return {
        start() {
          if (opts.holdMicStart) {
            return new Promise<boolean>(resolve => {
              micStartResolver = ok => {
                if (ok) callbacks.onReady();
                resolve(ok);
              };
            });
          }
          callbacks.onReady();
          return Promise.resolve(true);
        },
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
    for (const fn of [...listeners]) fn({ kind: "frame", bootId: "boot-stab", frame });
  };
  return {
    calls, mic, engine, emitFrame,
    get env() { return env; },
    set env(next: ContinuousEnvSnapshot) { env = next; },
    finishMicStart(ok = true) { const fn = micStartResolver; micStartResolver = null; fn?.(ok); },
    resolveSpeak() { const fn = speakResolver; speakResolver = null; fn?.(); },
    async tickTimers(advanceMs: number) {
      const target = nowMs + advanceMs;
      while (nowMs < target) {
        nowMs = Math.min(target, nowMs + 100);
        for (const t of [...timers.values()]) {
          if (nowMs >= t.nextAt) {
            t.nextAt = nowMs + t.ms;
            t.cb();
          }
        }
        await flushMicrotasks(4);
      }
    },
    async speakCloud(): Promise<string> {
      mic.callbacks?.onSpeechStart("command");
      const uid = engine.getState().utteranceId!;
      mic.callbacks?.onCloudUtterance({ purpose: "command", audioBase64: "AAAA", mediaType: "audio/webm" });
      await flushMicrotasks();
      return uid;
    },
  };
}

test("1. selectMessagesNeedingResult 跳过 proactive-ack/reminder 与已回复语音消息，保留真实未回复消息", () => {
  assert.equal(isTerminalMessageResult({ runs: [], outputs: [] }), false, "isTerminalMessageResult 原语义不可改变");

  const msgs: readonly InboxMessage[] = [
    makeMsg({ id: "m-voice-1", clientId: "voice-mode:u1", content: "打开日历" }),
    makeMsg({ id: "m-ack-1", clientId: `${PROACTIVE_ACK_PREFIX}m-voice-1`, replyToId: "m-voice-1" as MessageId, content: "已打开日历。" }),
    makeMsg({ id: "m-voice-2", clientId: "voice-mode:u2", content: "看看天气" }),
    makeMsg({ id: "m-ack-2", clientId: `${PROACTIVE_ACK_PREFIX}m-voice-2-voice-result`, replyToId: null, content: "今天晴。" }),
    makeMsg({ id: "m-rem-1", clientId: `${PROACTIVE_REMINDER_PREFIX}rem-1`, content: "到点开会啦" }),
    makeMsg({ id: "m-voice-pending", clientId: "voice-mode:u3", content: "刚说完尚未落盘回执" }),
    makeMsg({ id: "m-user-pending", clientId: "chat-1", content: "普通未回复消息" }),
    makeMsg({ id: "m-user-done", clientId: "chat-2", content: "已有终态结果的普通消息" }),
  ];
  const results: Record<string, MessageResult> = {
    "m-user-done": {
      runs: [{ id: "r1" as RunId, state: "succeeded", createdAt: 1 } as MessageResult["runs"][number]],
      outputs: [],
    },
  };

  const incremental = selectMessagesNeedingResult(msgs, new Set(), new Set(), results, false);
  assert.deepEqual(incremental.map(m => m.id), ["m-voice-pending", "m-user-pending"]);

  const full = selectMessagesNeedingResult(msgs, new Set(), new Set(), results, true);
  assert.deepEqual(full.map(m => m.id), ["m-voice-pending", "m-user-pending", "m-user-done"]);
});

test("2. speakText 新播报不并发发 stopVoice，同条停播正常 notifyHost，cancelled 不弹错误 toast", async () => {
  const stopAudioArgs: boolean[] = [];
  const spoken: string[] = [];
  const errors: unknown[] = [];
  let token = 0;

  // (a) New speech: stopAudio(false) — NEVER fires concurrent host voice.stop
  const okNew = await runSpeakVoiceRequest({
    cleanText: "已经帮你把日历打开了。",
    isSameItemSpeaking: false,
    stopAudio: (notifyHost = true) => { token += 1; stopAudioArgs.push(notifyHost); },
    getToken: () => token,
    speakVoice: async t => { spoken.push(t); return {}; },
    onStartSpeaking: () => {},
    onClearSpeaking: () => {},
    onPlayAudio: async () => {},
    onError: async err => { errors.push(err); },
  });
  assert.equal(okNew, true);
  assert.deepEqual(stopAudioArgs, [false], "新播报绝不能向宿主并发发送 stopVoice");
  assert.deepEqual(spoken, ["已经帮你把日历打开了。"]);
  assert.equal(errors.length, 0);

  // (b) Clicking same active item again: stopAudio(true) notifies host and does not call speakVoice
  stopAudioArgs.length = 0;
  const okToggle = await runSpeakVoiceRequest({
    cleanText: "同一条",
    isSameItemSpeaking: true,
    stopAudio: (notifyHost = true) => { token += 1; stopAudioArgs.push(notifyHost); },
    getToken: () => token,
    speakVoice: async () => { throw new Error("should not call speakVoice"); },
    onStartSpeaking: () => {},
    onClearSpeaking: () => {},
    onPlayAudio: async () => {},
    onError: async err => { errors.push(err); },
  });
  assert.equal(okToggle, true);
  assert.deepEqual(stopAudioArgs, [true]);

  // (c) cancelled error: stopAudio(false), return false, NO error toast
  stopAudioArgs.length = 0;
  const okCancelled = await runSpeakVoiceRequest({
    cleanText: "被打断的播报",
    isSameItemSpeaking: false,
    stopAudio: (notifyHost = true) => { token += 1; stopAudioArgs.push(notifyHost); },
    getToken: () => token,
    speakVoice: async () => { throw new ConsoleApiError("cancelled"); },
    onStartSpeaking: () => {},
    onClearSpeaking: () => {},
    onPlayAudio: async () => {},
    onError: async err => { errors.push(err); },
  });
  assert.equal(okCancelled, false);
  assert.deepEqual(stopAudioArgs, [false, false]);
  assert.equal(errors.length, 0, "cancelled 错误绝不能弹误导错误 toast");

  // (d) real failure still calls onError
  const okErr = await runSpeakVoiceRequest({
    cleanText: "失败的播报",
    isSameItemSpeaking: false,
    stopAudio: () => { token += 1; },
    getToken: () => token,
    speakVoice: async () => { throw new ConsoleApiError("unavailable"); },
    onStartSpeaking: () => {},
    onClearSpeaking: () => {},
    onPlayAudio: async () => {},
    onError: async err => { errors.push(err); },
  });
  assert.equal(okErr, false);
  assert.equal(errors.length, 1);

  const p3Src = readFileSync(join(consoleRoot, "src/state/usePhase3Actions.ts"), "utf8");
  assert.match(p3Src, /return runSpeakVoiceRequest\(/);
});

test("3. 保活在 mic.start() 就绪前即启动，防并发重叠，单次瞬态容错且连续两次或终态错即 fail-closed", async () => {
  // (a) Early keepalive while mic.start() is still initializing (before onReady)
  let holdFirstKeepalive = true;
  let releaseKeepalive: (() => void) | null = null;
  let nextErr: unknown = null;
  const h = createStabilityHarness({
    holdMicStart: true,
    onKeepalive: () => {
      if (nextErr) {
        const e = nextErr;
        nextErr = null;
        return Promise.reject(e);
      }
      if (!holdFirstKeepalive) return Promise.resolve({ ok: true });
      holdFirstKeepalive = false;
      return new Promise<{ readonly ok: true }>(resolve => {
        releaseKeepalive = () => resolve({ ok: true });
      });
    },
  });
  const startPromise = h.engine.start();
  await flushMicrotasks();
  assert.equal(h.engine.getState().phase, "arming", "mic.start() 尚未返回，应处于 arming");

  // Tick 1000ms: first keepalive fires while still arming; leave it in-flight
  await h.tickTimers(1000);
  assert.equal(h.calls.keepalive, 1, "拿到 scope 后未等 onReady 就应开始保活");
  // Tick another 1000ms while first keepalive is still in flight: must NOT overlap
  await h.tickTimers(1000);
  assert.equal(h.calls.keepalive, 1, "前一次 keepalive 未返回前不得重叠发起");
  // Resolve first keepalive, next tick sends #2
  (releaseKeepalive as (() => void) | null)?.();
  releaseKeepalive = null;
  await flushMicrotasks();
  await h.tickTimers(1000);
  assert.equal(h.calls.keepalive, 2);

  h.finishMicStart(true);
  assert.equal(await startPromise, true);
  assert.equal(h.engine.getState().phase, "listening");

  // (b) Single transient error tolerated, next success resets failure count
  nextErr = new ConsoleApiError("unavailable");
  await h.tickTimers(1000);
  assert.equal(h.engine.getState().active, true, "单次瞬态保活抖动不得立即掐断通话");
  await h.tickTimers(1000); // succeeds -> resets failure count to 0
  assert.equal(h.engine.getState().active, true);
  nextErr = new Error("transport_error");
  await h.tickTimers(1000); // 1st failure again -> still tolerated
  assert.equal(h.engine.getState().active, true);

  // (c) 2 consecutive transient failures -> fail-closed stream_lost: keepalive_failed
  nextErr = new ConsoleApiError("unavailable");
  await h.tickTimers(1000);
  assert.equal(h.engine.getState().phase, "error");
  assert.equal(h.engine.getState().reason, "stream_lost");
  assert.match(h.engine.getState().technicalReason ?? "", /keepalive_failed/);

  // (d) Terminal error (conflict / invalid_scope) fails closed immediately on 1st failure
  for (const code of ["conflict", "invalid_scope", "identity_mismatch", "origin_denied", "bad_request"] as const) {
    let fail = true;
    const ht = createStabilityHarness({
      onKeepalive: () => (fail ? (fail = false, Promise.reject({ code })) : Promise.resolve({ ok: true })),
    });
    assert.equal(await ht.engine.start(), true);
    await ht.tickTimers(1000);
    assert.equal(ht.engine.getState().phase, "error", `终态错误 ${code} 必须首次即 fail-closed`);
    assert.equal(ht.engine.getState().reason, "stream_lost");
    assert.match(ht.engine.getState().technicalReason ?? "", /keepalive_failed/);
    ht.engine.dispose();
  }
});

test("4. 等待回复落盘期间先暂停收音防空杂音吞播报，拿到回复即开讲，超时无回复自动恢复 command", async () => {
  // (a) Reply arrives before timeout even if stray empty onLocalFinal("") fires
  const h1 = createStabilityHarness({ autoSpeak: true, ttsAvailable: true });
  await h1.engine.start();
  const uid1 = await h1.speakCloud();
  h1.emitFrame(1, "listening", { utteranceId: uid1, reason: "completed" });
  await flushMicrotasks();
  assert.equal(h1.engine.getState().phase, "listening");
  assert.equal(h1.mic.listenModes.at(-1), "paused", "等回复落盘期间应暂停收音防杂音");

  // Simulate stray empty local final noise
  h1.mic.callbacks?.onLocalFinal({ purpose: "command", text: "" });
  await flushMicrotasks();

  // Reply arrives via syncEnv() within timeout -> must still enter speaking!
  h1.env = { ...h1.env, latestAssistantReply: { id: "rep-1", text: "明天上午九点有产品评审会。" } };
  h1.engine.syncEnv();
  await flushMicrotasks();
  assert.equal(h1.engine.getState().phase, "speaking");
  assert.deepEqual(h1.calls.speak, [{ text: "明天上午九点有产品评审会。", id: "vm-reply:rep-1" }]);
  h1.resolveSpeak();
  await flushMicrotasks();
  assert.equal(h1.engine.getState().phase, "listening");
  assert.equal(h1.mic.listenModes.at(-1), "command");
  h1.engine.dispose();

  // (b) Timeout fallback when no reply arrives within 1500ms restores command listening
  const h2 = createStabilityHarness({ autoSpeak: true, ttsAvailable: true });
  await h2.engine.start();
  const uid2 = await h2.speakCloud();
  h2.emitFrame(1, "listening", { utteranceId: uid2, reason: "completed" });
  await flushMicrotasks();
  assert.equal(h2.mic.listenModes.at(-1), "paused");

  await h2.tickTimers(VOICE_MODE_PENDING_SPEAK_TIMEOUT_MS);
  assert.equal(h2.engine.getState().phase, "listening");
  assert.equal(h2.mic.listenModes.at(-1), "command", "兜底超时后必须自动恢复 command 监听");
  h2.engine.dispose();

  // (c) autoSpeak=false resumes command immediately without pausing
  const h3 = createStabilityHarness({ autoSpeak: false, ttsAvailable: true });
  await h3.engine.start();
  const uid3 = await h3.speakCloud();
  h3.emitFrame(1, "listening", { utteranceId: uid3, reason: "completed" });
  await flushMicrotasks();
  assert.equal(h3.mic.listenModes.at(-1), "command");
  h3.engine.dispose();
});

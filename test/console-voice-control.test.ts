import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ApprovalCard, ApprovalId, ConsoleSnapshot, DepartmentId, InboxMessage, MessageId, MissionId, ModelPick,
  RoleId, RunId, SegmentId, StreamFrame, TaskId, VersionId, VoiceConfigView, VoiceModeScope, VoiceSttMode,
} from "@pios/contracts";
import { createDemoPhase3 } from "../apps/console/src/api/demo-phase3.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { ConsoleApiError } from "../apps/console/src/api/ipc-errors.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";
import {
  computePcmRms, createVoicePauseDetectorState, deriveVoiceControlPhase, describeVoicePhaseHeading,
  evaluateVoiceAutoSendGate, formatMicError, formatVoiceCountdownLabel, formatVoiceTranscribeError,
  hasActiveHostActionForRun, isVoiceCancelCommand, normalizeVoiceCancelPhrase, resolveVoiceReadiness,
  shouldAcceptVoiceTransaction, stepVoicePauseDetector, VOICE_CANCEL_COMMANDS, VOICE_VAD_CONFIG,
  type VoiceControlPhase, type VoiceMicErrorInfo, type VoiceReadinessInfo, type VoiceSendMode,
} from "../apps/console/src/api/voice-control.ts";
import type { VoiceModeClient } from "../apps/console/src/api/voice-mode-client.ts";
import {
  startSingleLocalVoiceCapture, type SingleLocalAudioPipeline,
} from "../apps/console/src/api/voice-single-local.ts";
import {
  applyHostActionFrame, classifyStreamRecovery, snapshotHostActions,
} from "../apps/console/src/state/useHostLiveSync.ts";

interface VoiceRenderHarness {
  readonly renderChatView: (opts: {
    readonly data: ConsoleProjection;
    readonly voiceConfig: VoiceConfigView | null;
    readonly activeHostActions?: Readonly<Record<string, readonly string[]>>;
  }) => string;
  readonly renderVoiceBar: (opts: {
    readonly phase: VoiceControlPhase; readonly readiness: VoiceReadinessInfo;
    readonly micError?: VoiceMicErrorInfo | null; readonly sttMode?: VoiceSttMode;
    readonly partialText?: string; readonly previewText?: string;
    readonly sendMode?: VoiceSendMode; readonly countdownRemainingMs?: number;
    readonly autoSendPaused?: boolean; readonly autoSendPauseReason?: string | null;
    readonly stopSubRound?: boolean; readonly stopping?: boolean; readonly submitting?: boolean;
    readonly hasPendingApproval?: boolean; readonly hostControlDisabled?: boolean;
    readonly ttsAvailable?: boolean; readonly autoSpeak?: boolean;
    readonly firstUseNotice?: boolean; readonly canSayStop?: boolean;
  }) => string;
  readonly renderVoiceButton: (phase: VoiceControlPhase, disabled?: boolean) => string;
  readonly renderVoiceSettingsCard: (cfg: VoiceConfigView) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-voice-control-harness.tsx";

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
const piSessionStub = {
  segments: [], segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [],
  approvalBusyId: null, refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync,
  renameSegment: noopAsync, removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync,
  abortActiveRun: noopAsync, refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};
const makePhase3 = (voiceConfig) => ({
  routines: [], routineBusyKey: null, refreshRoutines: async () => [],
  saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noopAsync,
  removeRoutine: noopAsync, runRoutineNow: noopAsync,
  voiceConfig, voiceBusyKey: null, speakingId: null,
  refreshVoiceConfig: async () => voiceConfig, saveVoiceConfig: async () => ({ ok: false, message: "" }),
  speakText: noopAsync, stopAudio: noop, transcribeAudio: async () => null,
  extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [],
  saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noopAsync,
  testExtChannel: async () => null, sendExtChannelMessage: noopAsync,
  vaultEntries: [], vaultBusyKey: null, refreshVaultEntries: async () => [],
  saveVaultEntry: async () => ({ ok: false, message: "" }), removeVaultEntry: noopAsync,
  testVaultEntry: async () => ({ ok: false, message: "" }),
  evolutionEffects: [], refreshEvolutionEffects: async () => [], reflectBusy: false, reflectMemory: async () => null,
  directTurns: [], directBusyRoleId: null, sendDirectToRole: noopAsync,
  proactive: {
    triggers: [], recentEvents: [], busyKey: null, refresh: async () => [],
    saveTrigger: async () => ({ ok: false, message: "" }), toggleTrigger: noopAsync,
    removeTrigger: noopAsync, triggerNow: noopAsync,
  },
});

export const renderChatView = ({ data, voiceConfig, activeHostActions = {} }) =>
  renderToStaticMarkup(createElement(ChatView, {
    isDemo: false, data, onOpenDesktop: noop, activeStreams: [], activeHostActions, workProgress: [],
    onCancelAsyncTask: async () => {}, onGoDepartments: noop,
    piSession: piSessionStub, phase3: makePhase3(voiceConfig), channels: CHANNEL_CATALOG, prompts: [],
    replyMissionId: null, importBusyKey: null, onSelectExecutiveModel: noop, onSend: noopAsync,
    onImportLocalFile: async () => null, onRemoveImport: noopAsync, onPreviewImport: noop,
    onTurnTopic: noop, onPauseMission: noop, onResumeMission: noop, onCancelMission: noop,
    onRestoreMission: noop, onConfirmEffects: noop, onRespondApproval: noop,
    onPeekSpecialist: noop, onGoFiles: noop, onSetReplyMission: noop,
    onOpenModelSettings: noop, onOpenVoiceSettings: noop, onOpenPermissionsSettings: noop,
    onOpenBrain: noop, onShowToast: noop,
  }));

export const renderVoiceBar = (opts) =>
  renderToStaticMarkup(createElement(VoiceControlBar, {
    phase: opts.phase, readiness: opts.readiness, micError: opts.micError ?? null,
    sttMode: opts.sttMode ?? "off", partialText: opts.partialText ?? "",
    previewText: opts.previewText ?? "", sendMode: opts.sendMode ?? "auto",
    countdownRemainingMs: opts.countdownRemainingMs ?? 2000,
    autoSendPaused: opts.autoSendPaused ?? false, autoSendPauseReason: opts.autoSendPauseReason ?? null,
    stopSubRound: opts.stopSubRound ?? false, stopping: opts.stopping ?? false,
    submitting: opts.submitting ?? false, hasPendingApproval: opts.hasPendingApproval ?? false,
    hostControlDisabled: opts.hostControlDisabled ?? false, ttsAvailable: opts.ttsAvailable ?? false,
    autoSpeak: opts.autoSpeak ?? false, firstUseNotice: opts.firstUseNotice ?? false,
    canSayStop: opts.canSayStop ?? false,
    onFinishRecording: noop, onStop: noop, onSendNow: noop, onEditDraft: noop,
    onToggleSendMode: noop, onToggleAutoSpeak: noop, onStartStopVoice: noop,
    onRetryMic: noop, onDismiss: noop, onOpenVoiceSettings: noop, onOpenPermissionsSettings: noop,
  }));

export const renderVoiceButton = (phase, disabled = false) =>
  renderToStaticMarkup(createElement(ChatVoiceInputBtn, { phase, disabled, onClick: noop }));

export const renderVoiceSettingsCard = (cfg) =>
  renderToStaticMarkup(createElement(VoiceSettingsCard, { phase3: makePhase3(cfg), proxies: [] }));
`;

function makeVoiceConfig(patch: Partial<VoiceConfigView> = {}): VoiceConfigView {
  return {
    enabled: false, ttsMode: "macos_say", ttsVoice: "Tingting", sttMode: "off", endpoint: "",
    ttsModel: "gpt-4o-mini-tts", sttModel: "whisper-1", proxyId: null, hasApiKey: false, ...patch,
  };
}

function makeProjection(snapshot: ConsoleSnapshot): ConsoleProjection {
  return projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [], skillCatalog: null,
    mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [], releasedSummaries: {},
    artifacts: [], missionTrees: {}, completedTrees: {}, messageResults: {},
  });
}

let viteServer: ViteDevServer | null = null;
let harness: VoiceRenderHarness | null = null;

before(async () => {
  viteServer = await createServer({
    root: consoleRoot, configFile: join(consoleRoot, "vite.config.ts"), logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-voice-control-harness",
      resolveId(id) { return id === virtualId ? id : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  harness = (await viteServer.ssrLoadModule(virtualId)) as VoiceRenderHarness;
});

after(async () => { if (viteServer) await viteServer.close(); });

test("1. resolveVoiceReadiness 全分支与 demo-phase3 默认未配置引导", async () => {
  assert.equal(resolveVoiceReadiness(null).state, "loading");
  assert.equal(resolveVoiceReadiness(undefined).state, "loading");
  assert.equal(resolveVoiceReadiness(makeVoiceConfig({ enabled: true, sttMode: "openai_compat", endpoint: "https://a.test/v1" }), true).state, "loading");
  assert.equal(resolveVoiceReadiness(null).actionLabel, null);

  const disabled = resolveVoiceReadiness(makeVoiceConfig({ enabled: false }));
  assert.equal(disabled.state, "voice_disabled");
  assert.equal(disabled.actionLabel, "去设置语音");

  const sttOff = resolveVoiceReadiness(makeVoiceConfig({ enabled: true, sttMode: "off", endpoint: "https://a.test/v1" }));
  assert.equal(sttOff.state, "stt_off");
  assert.equal(sttOff.actionLabel, "去设置语音");
  assert.equal(resolveVoiceReadiness(makeVoiceConfig({ enabled: true, sttMode: "openai_compat", endpoint: "ftp://bad" })).state, "stt_off");

  const ready = resolveVoiceReadiness(makeVoiceConfig({
    enabled: true, sttMode: "openai_compat", endpoint: "https://api.example.com/v1",
  }));
  assert.equal(ready.state, "ready");
  assert.equal(ready.actionLabel, null);

  let demoProj = makeProjection(emptyHostSnapshot());
  let demoSeq = 0;
  const demo = createDemoPhase3({
    get: () => demoProj,
    set: next => { demoProj = next; },
    nextId: prefix => `${prefix}-${++demoSeq}`,
  });
  const initCfg = await demo.getVoiceConfig();
  assert.equal(initCfg.enabled, false);
  assert.equal(initCfg.sttMode, "off");
  await assert.rejects(() => demo.transcribeVoice("AAAA", "audio/webm"));

  await demo.setVoiceConfig({ enabled: true, sttMode: "openai_compat", endpoint: "https://api.example.com/v1" });
  const tr = await demo.transcribeVoice("AAAA", "audio/webm");
  assert.ok(tr.text.length > 0);
  assert.doesNotMatch(tr.text, /演示转写/);
});

test("2. formatMicError 拒权、窗口不支持、无设备与未知错误提示", () => {
  const denied = formatMicError({ name: "NotAllowedError", message: "Permission denied" });
  assert.equal(denied.kind, "denied");
  assert.match(denied.detail, /系统设置 › 隐私与安全性 › 麦克风允许 PiOS/);

  const unsupported = formatMicError({ name: "NotSupportedError" });
  assert.equal(unsupported.kind, "unsupported");
  assert.match(unsupported.detail, /这个窗口不能录音，请使用 PiOS 桌面版/);

  const noDevice = formatMicError({ name: "NotFoundError", message: "Requested device not found" });
  assert.equal(noDevice.kind, "no_device");
  assert.match(noDevice.detail, /麦克风/);

  const unknown = formatMicError(new Error("unexpected-internal-code-500"));
  assert.equal(unknown.kind, "unknown");
  assert.doesNotMatch(unknown.detail, /500|unexpected-internal-code/);
});

test("3. 裸停止词精确命中与带宾语句反例", () => {
  assert.equal(VOICE_CANCEL_COMMANDS.size, 10);
  for (const exact of ["停止", "停下", "停一下", "取消", "算了", "别做了", "不要做了", "终止", "stop", "cancel"]) {
    assert.equal(isVoiceCancelCommand(exact), true, `expected match: ${exact}`);
  }
  for (const variant of ["  停止。 ", "停一下！？", "STOP!!!", "ＣＡＮＣＥＬ. ", "别做了？！", "Cancel  ?!"]) {
    assert.equal(isVoiceCancelCommand(variant), true, `expected normalized match: ${variant}`);
  }
  assert.equal(normalizeVoiceCancelPhrase("  ＳＴＯＰ！？ "), "stop");

  for (const counter of [
    "停止播放音乐", "取消明天的提醒", "帮我停止", "请取消", "stop music",
    "cancel meeting", "停，止", "不要做了吗", "算了吧", "", "  。！？",
  ]) {
    assert.equal(isVoiceCancelCommand(counter), false, `must not match: ${counter}`);
  }
});

test("4. 本地纯内存停顿检测（120ms 有声 / 900ms 停顿收尾 / 8s 无声丢弃）", () => {
  assert.deepEqual(VOICE_VAD_CONFIG, {
    sampleIntervalMs: 20, rmsThreshold: 0.02, speechConfirmMs: 120,
    silenceFinishMs: 900, noSpeechTimeoutMs: 8000, maxRecordMs: 60000, countdownMs: 2000,
  });
  assert.equal(computePcmRms([]), 0);
  assert.ok(Math.abs(computePcmRms([0.05, -0.05, 0.05, -0.05]) - 0.05) < 1e-9);

  let st = createVoicePauseDetectorState();
  for (let i = 0; i < 5; i += 1) st = stepVoicePauseDetector(st, 0.05, 20).state;
  assert.equal(st.heardSpeech, false);
  st = stepVoicePauseDetector(st, 0.001, 20).state;
  assert.equal(st.speechRunMs, 0);
  let silentDecision = "continue";
  for (let ms = st.elapsedMs; ms < 8000; ms += 20) {
    const res = stepVoicePauseDetector(st, 0.001, 20);
    st = res.state;
    silentDecision = res.decision;
  }
  assert.equal(silentDecision, "discard_silent");

  let voiced = createVoicePauseDetectorState();
  for (let i = 0; i < 6; i += 1) voiced = stepVoicePauseDetector(voiced, 0.03, 20).state;
  assert.equal(voiced.heardSpeech, true);
  let finishDecision = "continue";
  for (let i = 0; i < 44; i += 1) {
    const res = stepVoicePauseDetector(voiced, 0.005, 20);
    voiced = res.state;
    finishDecision = res.decision;
  }
  assert.equal(finishDecision, "continue");
  assert.equal(stepVoicePauseDetector(voiced, 0.005, 20).decision, "finish");
});

test("5. 自动发送闸门、草稿保护、切题/失焦阻断与 2 秒边界", () => {
  const baseGate = {
    sendMode: "auto" as VoiceSendMode, hasUnsentDraft: false, hasOtherActiveRun: false,
    hasPendingApproval: false, routeChanged: false, pageInactive: false,
  };
  assert.deepEqual(evaluateVoiceAutoSendGate(baseGate), { allowAutoSend: true, reason: null });

  const confirmGate = evaluateVoiceAutoSendGate({ ...baseGate, sendMode: "confirm" });
  assert.equal(confirmGate.allowAutoSend, false);
  assert.match(confirmGate.reason ?? "", /先确认再发/);

  const draftGate = evaluateVoiceAutoSendGate({ ...baseGate, hasUnsentDraft: true });
  assert.equal(draftGate.allowAutoSend, false);
  assert.match(draftGate.reason ?? "", /改成编辑/);

  for (const blocked of [
    { hasOtherActiveRun: true }, { hasPendingApproval: true }, { routeChanged: true }, { pageInactive: true },
  ] as const) {
    assert.equal(evaluateVoiceAutoSendGate({ ...baseGate, ...blocked }).allowAutoSend, false);
  }

  const segA = "seg-a" as SegmentId;
  const segB = "seg-b" as SegmentId;
  const baseTx = {
    expectedGeneration: 3, currentGeneration: 3, expectedSegmentId: segA, currentSegmentId: segA,
    cancelled: false, pageInactive: false,
  };
  assert.equal(shouldAcceptVoiceTransaction(baseTx), true);
  assert.equal(shouldAcceptVoiceTransaction({ ...baseTx, currentGeneration: 4 }), false);
  assert.equal(shouldAcceptVoiceTransaction({ ...baseTx, currentSegmentId: segB }), false);
  assert.equal(shouldAcceptVoiceTransaction({ ...baseTx, cancelled: true }), false);
  assert.equal(shouldAcceptVoiceTransaction({ ...baseTx, pageInactive: true }), false);

  assert.equal(formatVoiceCountdownLabel(2000), "2 秒后发送");
  assert.equal(formatVoiceCountdownLabel(1001), "2 秒后发送");
  assert.equal(formatVoiceCountdownLabel(1000), "1 秒后发送");
  assert.equal(formatVoiceCountdownLabel(0), "1 秒后发送");
});

test("6. host.action 实时投影驱动 acting，待审批与他轮运行绝不冒充 acting", () => {
  const runA = "run-a" as RunId;
  const runB = "run-b" as RunId;
  const map = new Map<RunId, Set<string>>();

  const start1: StreamFrame = {
    seq: 1, kind: "host.action", runId: runA, attempt: 1, missionId: null, messageId: null,
    callId: "call-1", phase: "started", text: "",
  };
  const start2: StreamFrame = { ...start1, seq: 2, callId: "call-2" };
  const end1: StreamFrame = { ...start1, seq: 3, phase: "ended" };
  const startB: StreamFrame = { ...start1, seq: 4, runId: runB, callId: "call-b" };
  const settledA: StreamFrame = {
    seq: 5, kind: "settled", runId: runA, attempt: 1, missionId: null, messageId: null, text: "",
  };

  assert.equal(applyHostActionFrame(map, start1), true);
  assert.equal(applyHostActionFrame(map, start1), false);
  assert.equal(applyHostActionFrame(map, start2), true);
  assert.equal(applyHostActionFrame(map, startB), true);
  assert.deepEqual(snapshotHostActions(map)[runA], ["call-1", "call-2"]);
  assert.equal(hasActiveHostActionForRun(snapshotHostActions(map), runA), true);

  assert.equal(applyHostActionFrame(map, end1), true);
  assert.deepEqual(snapshotHostActions(map)[runA], ["call-2"]);

  const basePhase = {
    setupNeeded: false, micError: false, capturePhase: "idle" as const, hasCountdownPreview: false,
    submitting: false, boundRunId: runA, hasPendingApproval: false, speaking: false,
  };
  const snapActive = snapshotHostActions(map);
  assert.equal(deriveVoiceControlPhase({ ...basePhase, activeHostActions: snapActive }), "acting");
  assert.equal(deriveVoiceControlPhase({ ...basePhase, hasPendingApproval: true, activeHostActions: snapActive }), "thinking");
  assert.equal(describeVoicePhaseHeading("thinking", { hasPendingApproval: true }), "等你确认");

  assert.equal(applyHostActionFrame(map, settledA), true);
  const snapAfter = snapshotHostActions(map);
  assert.equal(hasActiveHostActionForRun(snapAfter, runA), false);
  assert.equal(hasActiveHostActionForRun(snapAfter, runB), true);
  assert.equal(deriveVoiceControlPhase({ ...basePhase, activeHostActions: snapAfter }), "thinking");
  assert.equal(classifyStreamRecovery({ bootChanged: false, reconnected: false, gap: true }), "gap");
});

test("7. SSR 渲染：唯一入口、空闲 0px、原审批卡保留、状态条全阶段与纯文本防注入", () => {
  assert(harness);
  const snap = emptyHostSnapshot();
  const pendingApproval: ApprovalCard = {
    id: "appr-voice-1" as ApprovalId, kind: "tool", missionId: "m-voice-1" as MissionId,
    taskId: "t-voice-1" as TaskId, runId: "run-voice-1" as RunId, requester: snap.executive.id as RoleId,
    roleVersionId: "ver-gm" as VersionId, departmentId: "dept-1" as DepartmentId, originPath: ["总控"],
    model: { provider: "anthropic", model: "claude-sonnet-4-6" } as ModelPick,
    action: "确认点击目标窗口按钮", actionDigest: "digest-1", missionEpoch: 1, targetRev: 1,
    rulesEpoch: 1, expiresAt: 9_999_999_999_000, state: "pending", decisionNote: null, consumedAt: null,
  };
  const msg: InboxMessage = {
    id: "msg-voice-1" as MessageId, segmentId: snap.company.segmentId, clientId: "cid-voice-1",
    requestHash: "hash-voice-1", content: "点一下确认按钮", attachments: [], replyToId: null,
    targetMissionId: null, targetEpoch: null, ephemeral: false,
    executiveRoleVersionId: snap.executive.profileHead,
    executiveModelSnapshot: { provider: "anthropic", model: "claude-sonnet-4-6" } as ModelPick,
    createdAt: 1_700_000_000_000,
  };
  const disabledChatHtml = harness.renderChatView({
    data: makeProjection({ ...snap, messages: [msg], waiting: [pendingApproval] }),
    voiceConfig: makeVoiceConfig({ enabled: false, sttMode: "off" }),
  });
  assert.equal((disabledChatHtml.match(/id="btn-chat-voice-input"/g) ?? []).length, 1);
  assert.match(disabledChatHtml, /data-voice-control-trigger="true"/);
  assert.match(disabledChatHtml, /aria-label="语音操控"/);
  assert.doesNotMatch(disabledChatHtml, /data-voice-control-bar="true"/);
  assert.match(disabledChatHtml, /确认点击目标窗口按钮/);

  const ready = resolveVoiceReadiness(makeVoiceConfig({
    enabled: true, sttMode: "openai_compat", endpoint: "https://api.example.com/v1",
  }));
  assert.equal(harness.renderVoiceBar({ phase: "idle", readiness: ready }), "");

  const setupHtml = harness.renderVoiceBar({
    phase: "setup_needed", readiness: resolveVoiceReadiness(makeVoiceConfig({ enabled: false })),
  });
  assert.match(setupHtml, /id="btn-voice-open-settings"/);
  assert.match(setupHtml, /去设置语音/);
  assert.match(setupHtml, /不会落盘留存/);

  const deniedHtml = harness.renderVoiceBar({
    phase: "mic_error", readiness: ready, micError: formatMicError({ name: "NotAllowedError" }),
  });
  assert.match(deniedHtml, /id="btn-voice-retry-mic"/);
  assert.match(deniedHtml, /系统设置 › 隐私与安全性 › 麦克风允许 PiOS/);

  const unsupHtml = harness.renderVoiceBar({
    phase: "mic_error", readiness: ready, micError: formatMicError({ name: "NotSupportedError" }),
  });
  assert.doesNotMatch(unsupHtml, /id="btn-voice-retry-mic"/);
  assert.match(unsupHtml, /这个窗口不能录音，请使用 PiOS 桌面版/);

  const countdownHtml = harness.renderVoiceBar({
    phase: "countdown", readiness: ready, previewText: "<img src=x onerror=alert(1)>打开日历",
    sendMode: "auto", countdownRemainingMs: 1400, ttsAvailable: true, hostControlDisabled: true,
  });
  assert.match(countdownHtml, /&lt;img src=x onerror=alert\(1\)&gt;打开日历/);
  assert.doesNotMatch(countdownHtml, /<img src=x/);
  assert.match(countdownHtml, /id="btn-voice-send-now"/);
  assert.match(countdownHtml, /id="btn-voice-edit-draft"/);
  assert.match(countdownHtml, /id="btn-voice-control-stop"/);
  assert.match(countdownHtml, /id="btn-voice-send-mode"/);
  assert.match(countdownHtml, /id="btn-voice-auto-speak"/);
  assert.match(countdownHtml, /本机操控未开启，仍可对派司说话/);
  assert.match(countdownHtml, /id="btn-voice-open-permissions"/);
  assert.match(countdownHtml, /transform:scaleX\(0\.7\)/);
  assert.match(countdownHtml, /aria-live="polite"[^>]*>语音已识别，两秒后自动发送/);

  const approvalWaitHtml = harness.renderVoiceBar({
    phase: "thinking", readiness: ready, hasPendingApproval: true, canSayStop: true,
  });
  assert.match(approvalWaitHtml, /等你确认/);
  assert.doesNotMatch(approvalWaitHtml, /正在操作电脑/);
  assert.match(approvalWaitHtml, /id="btn-voice-say-stop"/);
  assert.match(approvalWaitHtml, /id="btn-voice-control-stop"/);

  const settingsHtml = harness.renderVoiceSettingsCard(makeVoiceConfig({ enabled: true, sttMode: "openai_compat" }));
  assert.match(settingsHtml, /id="settings-voice-card"/);
  assert.match(settingsHtml, /聊天框始终保留「语音操控」入口/);
  assert.match(settingsHtml, /不落盘留存/);
  assert.doesNotMatch(settingsHtml, /关闭后界面不出现朗读或语音输入/);
  assert.match(harness.renderVoiceButton("acting"), /aria-label="停止语音操控"/);
});

test("8. 深链、幂等防重发、晚回执范围、资源释放与零布局重排 CSS 守卫", () => {
  const appSrc = readFileSync(join(consoleRoot, "src/App.tsx"), "utf8");
  const mainSrc = readFileSync(join(consoleRoot, "src/main.tsx"), "utf8");
  const chatViewSrc = readFileSync(join(consoleRoot, "src/components/ChatView.tsx"), "utf8");
  const ctrlSrc = readFileSync(join(consoleRoot, "src/components/ChatVoiceInputBtn.tsx"), "utf8");
  const consoleAppSrc = readFileSync(join(consoleRoot, "src/state/useConsoleApp.ts"), "utf8");
  const cssSrc = readFileSync(join(consoleRoot, "src/styles/voice-control.css"), "utf8");

  assert.match(appSrc, /openSettingsAnchor\("general",\s*"#settings-voice-card"\)/);
  assert.match(appSrc, /openSettingsAnchor\("general",\s*"\[data-permissions-unified\]"\)/);
  assert.match(mainSrc, /import "\.\/styles\/voice-control\.css";/);
  assert.match(chatViewSrc, /return onSend\(clean,\s*\[\],\s*\[\]\);/);
  assert.match(consoleAppSrc, /setActiveHostActions\(prev => \(Object\.keys\(prev\)\.length === 0 \? prev : \{\}\)\)/);

  assert.match(ctrlSrc, /MAX_AUDIO_BYTES\s*=\s*12 \* 1024 \* 1024/);
  assert.match(ctrlSrc, /performance\.now/);
  assert.match(ctrlSrc, /r\.current\.committedGen === draft\.generation/);
  assert.match(ctrlSrc, /e\.key !== "Escape" \|\| e\.isComposing/);
  assert.match(ctrlSrc, /s\.boundRunId === capturedRunId \|\| s\.activeRunId === capturedRunId/);
  assert.match(ctrlSrc, /track\.stop\(\)/);
  assert.match(ctrlSrc, /ctx\.close\(\)/);
  assert.match(ctrlSrc, /if \(opts\.stopSubRound\) stopAudioSafely\(true\)/);

  const forbiddenPropRe = /\b(?:width|height|max-height|top|left|right|bottom|margin|padding|font-size|border-width|all)\b/i;
  for (const match of cssSrc.matchAll(/transition\s*:([^;]+);/gi)) {
    assert.doesNotMatch(match[1] ?? "", forbiddenPropRe, `forbidden transition property: ${match[0]}`);
  }
  for (const match of cssSrc.matchAll(/@keyframes[^{]+\{([\s\S]*?\})\s*\}/gi)) {
    assert.doesNotMatch(match[1] ?? "", forbiddenPropRe, `forbidden keyframe property: ${match[0]}`);
  }
  assert.match(cssSrc, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

function makeLocalSingleHarness(opts?: {
  readonly hasBackend?: boolean;
  readonly startErr?: unknown;
  readonly probeRes?: { readonly available: boolean; readonly reason?: string };
  readonly finalizeText?: string;
  readonly finalizeErr?: unknown;
}) {
  const events: string[] = [];
  const scope: VoiceModeScope = { modeId: "vm-single-1", generation: 1, segmentId: "seg-1" as SegmentId };
  let now = 0;
  let nextTimerId = 1;
  const intervals = new Map<number, { fn: () => void; ms: number; nextAt: number }>();
  const timeouts = new Map<number, { fn: () => void; at: number }>();
  let rmsLevel = 0;
  let frameHandler: ((samples: Float32Array) => void) | null = null;
  let pushCount = 0;
  const localListeners = new Set<(ev: { kind: string; sessionId: string; text?: string }) => void>();
  const client: VoiceModeClient = {
    hasBackend: opts?.hasBackend ?? true,
    start: async input => {
      events.push(`start:${input.stt}:${input.send}`);
      if (opts?.startErr) throw opts.startErr;
      return { scope, phase: "listening", active: true, stt: input.stt, send: input.send };
    },
    keepalive: async () => ({ active: true }),
    submit: async () => ({ accepted: true, utteranceId: "u-1" }),
    transcribe: async () => ({ text: "" }),
    interrupt: async () => ({ accepted: true }),
    stop: async req => { events.push(`scope_stop:${req.why}`); return { stopped: true }; },
    local: {
      probe: async () => { events.push("probe"); return opts?.probeRes ?? { available: true, locale: "zh-CN" }; },
      begin: async () => { events.push("local_begin"); return { sessionId: "ls-1" }; },
      pushPcm: async () => { pushCount += 1; },
      end: async () => {
        events.push("local_end");
        if (opts?.finalizeErr) throw opts.finalizeErr;
        return { text: opts?.finalizeText ?? "帮我打开日历" };
      },
      abort: async () => { events.push("local_abort"); },
      onEvent: handler => { localListeners.add(handler); return () => { localListeners.delete(handler); }; },
    },
  };
  const pipeline: SingleLocalAudioPipeline = {
    sampleRate: 16000, analyserFftSize: 16,
    getTimeDomainSamples: target => { target.fill(rmsLevel); },
    onAudioFrame: handler => { frameHandler = handler; },
    disconnect: () => { events.push("audio_disconnect"); frameHandler = null; },
    close: async () => { events.push("audio_close"); },
  };
  const fakeStream = { getTracks: () => [{ stop: () => { events.push("track_stop"); } }] } as unknown as MediaStream;
  const deps = {
    getUserMedia: async () => fakeStream,
    createAudioPipeline: () => pipeline,
    nowMs: () => now,
    setIntervalFn: (fn: () => void, ms: number) => {
      const id = nextTimerId++; intervals.set(id, { fn, ms, nextAt: now + ms });
      return id as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: (id: ReturnType<typeof setInterval>) => { intervals.delete(id as unknown as number); },
    setTimeoutFn: (fn: () => void, ms: number) => {
      const id = nextTimerId++; timeouts.set(id, { fn, at: now + ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (id: ReturnType<typeof setTimeout>) => { timeouts.delete(id as unknown as number); },
  };
  const tick = (ms: number) => {
    now += ms;
    for (const entry of [...intervals.values()]) {
      while (entry.nextAt <= now) { entry.nextAt += entry.ms; entry.fn(); }
    }
    for (const [id, entry] of [...timeouts.entries()]) {
      if (entry.at <= now) { timeouts.delete(id); entry.fn(); }
    }
  };
  const emitPartial = (text: string) => { for (const fn of localListeners) fn({ kind: "partial", sessionId: "ls-1", text }); };
  const feedFrame = () => { frameHandler?.(new Float32Array(320).fill(0.1)); };
  const setRms = (v: number) => { rmsLevel = v; };
  return { events, client, deps, tick, emitPartial, feedFrame, setRms, getPushCount: () => pushCount };
}

test("9. 单句本地流式（a1）：出字与锁释放顺序、探针不可用不回退云端、busy/finalize 异常与 abort 清理", async () => {
  // (a) 正常流式收音 -> partial -> VAD 停顿收尾 -> 先停麦/断流 -> transcribing -> finalize -> scope_stop -> onResult
  const ok = makeLocalSingleHarness({ finalizeText: "帮我打开日历" });
  const partials: string[] = [];
  const results: string[] = [];
  const cap = startSingleLocalVoiceCapture({
    client: ok.client, segmentId: "seg-1" as SegmentId, locale: "zh-CN", deps: ok.deps,
    onListening: () => ok.events.push("listening"),
    onPartial: t => { partials.push(t); ok.events.push(`partial:${t}`); },
    onTranscribing: () => ok.events.push("transcribing"),
    onResult: t => { results.push(t); ok.events.push(`result:${t}`); },
    onEmpty: () => ok.events.push("empty"),
    onSilentTimeout: () => ok.events.push("silent_timeout"),
    onMicError: e => ok.events.push(`mic_error:${e.kind}`),
    onToast: m => ok.events.push(`toast:${m}`),
  });
  assert.equal(await cap.ready, true);
  ok.feedFrame();
  ok.setRms(0.08); ok.tick(140);
  await Promise.resolve();
  ok.emitPartial("帮我打开");
  ok.setRms(0.001); ok.tick(1200);
  await cap.done;
  assert.deepEqual(partials, ["帮我打开"]);
  assert.deepEqual(results, ["帮我打开日历"]);
  assert.ok(ok.getPushCount() >= 1);
  assert.ok(ok.events.indexOf("audio_disconnect") < ok.events.indexOf("transcribing"));
  assert.ok(ok.events.indexOf("track_stop") < ok.events.indexOf("transcribing"));
  assert.ok(ok.events.indexOf("local_end") < ok.events.indexOf("scope_stop:button"));
  assert.ok(ok.events.indexOf("scope_stop:button") < ok.events.indexOf("result:帮我打开日历"));

  // (b) 探针不可用：立刻释放 scope，不回退云端，回调 local_unavailable
  const unavail = makeLocalSingleHarness({ probeRes: { available: false, reason: "Speech permission denied" } });
  let unavailErr: VoiceMicErrorInfo | null = null;
  const cap2 = startSingleLocalVoiceCapture({
    client: unavail.client, segmentId: "seg-1" as SegmentId, locale: "zh-CN", deps: unavail.deps,
    onListening: () => unavail.events.push("listening"), onPartial: () => {}, onTranscribing: () => {},
    onResult: () => {}, onEmpty: () => {}, onSilentTimeout: () => {},
    onMicError: e => { unavailErr = e; }, onToast: () => {},
  });
  assert.equal(await cap2.ready, false);
  await cap2.done;
  assert.ok(unavail.events.includes("scope_stop:capture_error"));
  assert.equal((unavailErr as VoiceMicErrorInfo | null)?.kind, "local_unavailable");
  assert.match((unavailErr as VoiceMicErrorInfo | null)?.detail ?? "", /语音识别/);

  // (c) start 返回 busy：给可读中文提示，绝不静默回 idle
  const busy = makeLocalSingleHarness({ startErr: { code: "busy", message: "busy" } });
  let busyToast = "";
  const cap3 = startSingleLocalVoiceCapture({
    client: busy.client, segmentId: "seg-1" as SegmentId, locale: "zh-CN", deps: busy.deps,
    onListening: () => {}, onPartial: () => {}, onTranscribing: () => {}, onResult: () => {},
    onEmpty: () => {}, onSilentTimeout: () => {}, onMicError: () => {}, onToast: m => { busyToast = m; },
  });
  assert.equal(await cap3.ready, false);
  await cap3.done;
  assert.match(busyToast, /请先停止当前操作或处理审批后再试/);

  // (d) finalize 报错与空结果：均释放租约并给出明确反馈
  const fail = makeLocalSingleHarness({ finalizeErr: new Error("stt_failed") });
  let failToast = "";
  const cap4 = startSingleLocalVoiceCapture({
    client: fail.client, segmentId: "seg-1" as SegmentId, locale: "zh-CN", deps: fail.deps,
    onListening: () => {}, onPartial: () => {}, onTranscribing: () => {}, onResult: () => {},
    onEmpty: () => {}, onSilentTimeout: () => {}, onMicError: () => {}, onToast: m => { failToast = m; },
  });
  assert.equal(await cap4.ready, true);
  fail.feedFrame(); cap4.finish(); await cap4.done;
  assert.ok(fail.events.includes("scope_stop:button"));
  assert.match(failToast, /语音识别暂时失败/);
  assert.doesNotMatch(failToast, /stt_failed/);

  const empty = makeLocalSingleHarness({ finalizeText: "   " });
  let emptyCalled = false;
  const cap5 = startSingleLocalVoiceCapture({
    client: empty.client, segmentId: "seg-1" as SegmentId, locale: "zh-CN", deps: empty.deps,
    onListening: () => {}, onPartial: () => {}, onTranscribing: () => {}, onResult: () => {},
    onEmpty: () => { emptyCalled = true; }, onSilentTimeout: () => {}, onMicError: () => {}, onToast: () => {},
  });
  assert.equal(await cap5.ready, true);
  empty.feedFrame(); cap5.finish(); await cap5.done;
  assert.equal(emptyCalled, true);
  assert.ok(empty.events.includes("scope_stop:button"));

  // (e) abort("escape") 幂等清理 + 非桌面端提示不上传云端
  const ab = makeLocalSingleHarness();
  const cap6 = startSingleLocalVoiceCapture({
    client: ab.client, segmentId: "seg-1" as SegmentId, locale: "zh-CN", deps: ab.deps,
    onListening: () => {}, onPartial: () => {}, onTranscribing: () => {}, onResult: () => {},
    onEmpty: () => {}, onSilentTimeout: () => {}, onMicError: () => {}, onToast: () => {},
  });
  assert.equal(await cap6.ready, true);
  ab.setRms(0.08); ab.tick(140);
  await Promise.all([cap6.abort("escape"), cap6.abort("escape")]);
  assert.equal(ab.events.filter(e => e.startsWith("scope_stop:")).length, 1);
  assert.ok(ab.events.includes("scope_stop:escape"));
  assert.ok(ab.events.includes("track_stop"));

  const noBackend = makeLocalSingleHarness({ hasBackend: false });
  let noBackendErr: VoiceMicErrorInfo | null = null;
  const cap7 = startSingleLocalVoiceCapture({
    client: noBackend.client, segmentId: "seg-1" as SegmentId, locale: "zh-CN", deps: noBackend.deps,
    onListening: () => {}, onPartial: () => {}, onTranscribing: () => {}, onResult: () => {},
    onEmpty: () => {}, onSilentTimeout: () => {}, onMicError: e => { noBackendErr = e; }, onToast: () => {},
  });
  assert.equal(await cap7.ready, false); await cap7.done;
  assert.equal((noBackendErr as VoiceMicErrorInfo | null)?.kind, "local_unavailable");
  assert.match((noBackendErr as VoiceMicErrorInfo | null)?.detail ?? "", /仅支持 PiOS 桌面端/);
});

test("10. 错误反吞没（a2）与本地流式文案/实时出字同步（a3）", () => {
  assert(harness);
  const conflictErr = new ConsoleApiError("conflict", "general", undefined, "语音识别未开启，请在语音设置中开启并配置识别服务。");
  assert.equal(conflictErr.userMessage, "语音识别未开启，请在语音设置中开启并配置识别服务。");
  assert.equal(formatVoiceTranscribeError(conflictErr), "语音识别未开启，请在语音设置中开启并配置识别服务。");
  for (const code of ["conflict", "busy", "unauthorized", "proxy_unavailable", "provider_rejected", "local_unavailable", "stt_failed"]) {
    const text = formatVoiceTranscribeError({ code, message: code });
    assert.match(text, /[\u4e00-\u9fff]/);
    assert.doesNotMatch(text, new RegExp(code, "i"));
  }

  const ctrlSrc = readFileSync(join(consoleRoot, "src/components/ChatVoiceInputBtn.tsx"), "utf8");
  const p3Src = readFileSync(join(consoleRoot, "src/state/usePhase3Actions.ts"), "utf8");
  assert.match(ctrlSrc, /startSingleLocalVoiceCapture/);
  assert.match(ctrlSrc, /\.catch\(err\s*=>[\s\S]*formatVoiceTranscribeError\(err\)/);
  assert.match(p3Src, /当前环境暂不支持语音转写/);

  const localCfg = makeVoiceConfig({ enabled: true, sttMode: "local_streaming", localLocale: "zh-CN" });
  const localReady = resolveVoiceReadiness(localCfg);
  assert.equal(localReady.state, "ready");
  assert.match(localReady.detail, /单句发送与连续操控/);
  assert.match(localReady.detail, /不上传云端/);

  const localSettingsHtml = harness.renderVoiceSettingsCard(localCfg);
  assert.match(localSettingsHtml, /单句发送与连续操控均支持/);
  assert.match(localSettingsHtml, /不会自动回退上传/);

  const listenHtml = harness.renderVoiceBar({
    phase: "listening", readiness: localReady, sttMode: "local_streaming",
    firstUseNotice: true, partialText: "<b>打开</b>备忘录",
  });
  assert.match(listenHtml, /本机离线识别/);
  assert.match(listenHtml, /不上传云端/);
  assert.doesNotMatch(listenHtml, /音频将发往/);
  assert.match(listenHtml, /data-voice-partial-text="true"[^>]*>&lt;b&gt;打开&lt;\/b&gt;备忘录/);

  const transHtml = harness.renderVoiceBar({
    phase: "transcribing", readiness: localReady, sttMode: "local_streaming", partialText: "正在说",
  });
  assert.match(transHtml, /本机离线/);
  assert.match(transHtml, /data-voice-partial-text="true"/);

  const localUnavailHtml = harness.renderVoiceBar({
    phase: "mic_error", readiness: localReady, sttMode: "local_streaming",
    micError: { kind: "local_unavailable", title: "本地流式识别暂不可用", detail: "音频未上传云端" },
  });
  assert.match(localUnavailHtml, /id="btn-voice-open-settings"/);
  assert.match(localUnavailHtml, /去设置语音/);
  assert.match(localUnavailHtml, /id="btn-voice-control-stop"/);
});

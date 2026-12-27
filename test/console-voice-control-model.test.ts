import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ChatRouteSettings, ChatRouteSlot, ChatRoutesView, CompanyId, ConsoleSnapshot, ModelPick,
  ModelRef, RunId, SegmentId, VoiceConfigView, VoiceControlModelStatus, VoiceModeFrame,
  VoiceModeSend, VoiceModelCandidateDiagnosis,
} from "@pios/contracts";
import type { ChannelOption } from "../apps/console/src/api/catalog.ts";
import { createDemoCoordination } from "../apps/console/src/api/coordination-demo.ts";
import { createDemoPhase3 } from "../apps/console/src/api/demo-phase3.ts";
import { ConsoleApiError, mapErrorCodeToChinese, parseIpcEnvelope } from "../apps/console/src/api/ipc-errors.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";
import { formatVoiceModeReason } from "../apps/console/src/api/voice-control.ts";
import type { ContinuousMicCallbacks } from "../apps/console/src/api/voice-mode-capture.ts";
import type { VoiceModeClient } from "../apps/console/src/api/voice-mode-client.ts";
import type { VoiceModeStreamEvent } from "../apps/console/src/state/useVoiceModeFrames.ts";
import {
  createContinuousVoiceEngine,
  type ContinuousEnvSnapshot, type ContinuousVoiceState,
} from "../apps/console/src/state/voice-mode-engine.ts";

interface ControlModelHarness {
  readonly renderSettingsCard: (opts: {
    readonly voiceConfig: VoiceConfigView;
    readonly chatRoutes?: ChatRoutesView | null;
    readonly hasJump?: boolean;
  }) => string;
  readonly clickJumpInVoiceCard: (voiceConfig: VoiceConfigView) => number;
  readonly renderChatRoutesCard: (opts: {
    readonly channels: readonly ChannelOption[];
    readonly mainModel: ModelPick;
    readonly routes: ChatRoutesView | null;
    readonly voiceControlStatus?: VoiceControlModelStatus | null;
  }) => string;
  readonly renderVisionPopover: (opts: {
    readonly channels: readonly ChannelOption[];
    readonly current: ModelPick | null;
    readonly voiceSlot?: "voiceFast" | "voiceSlow";
    readonly candidates?: readonly VoiceModelCandidateDiagnosis[];
  }) => string;
  readonly interactVisionPopover: (opts: {
    readonly channels: readonly ChannelOption[];
    readonly current: ModelPick | null;
    readonly candidates?: readonly VoiceModelCandidateDiagnosis[];
    readonly targetModelId: string;
  }) => { readonly picks: readonly ModelPick[]; readonly orderedModels: readonly string[] };
  readonly renderBar: (state: ContinuousVoiceState, sendPolicy?: VoiceModeSend) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-voice-control-model-harness.tsx";

const harnessSource = `
import { createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChannelDirectory } from "/src/components/ChannelDirectory.ts";
import { ModelPickerPopover } from "/src/components/ModelPickerPopover.tsx";
import { SettingsChatRoutesCard } from "/src/components/SettingsChatRoutesCard.tsx";
import { VoiceSettingsCard } from "/src/components/VoiceSettingsCard.tsx";
import { ContinuousVoiceControlBar } from "/src/components/voice-mode-bar.tsx";

const noop = () => {};
const noopAsync = async () => false;
const DIRECTORY = {
  channels: [
    { id: "dengdengyun", title: "中转站" },
    { id: "antigravity", title: "反重力" },
    { id: "deepseek", title: "DeepSeek" },
  ],
};

const makePhase3 = (voiceConfig) => ({
  routines: [], routineBusyKey: null, refreshRoutines: async () => [],
  saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noopAsync,
  removeRoutine: noopAsync, runRoutineNow: noopAsync,
  voiceConfig, voiceBusyKey: null, speakingId: null,
  refreshVoiceConfig: async () => voiceConfig,
  saveVoiceConfig: async (_patch, toast) => ({ ok: true, message: toast }),
  speakText: noopAsync, stopAudio: noop, transcribeAudio: async () => null,
  extChannels: [], channelBusyKey: null, refreshExtChannels: async () => [],
  saveExtChannel: async () => ({ ok: false, message: "" }), removeExtChannel: noopAsync,
  testExtChannel: async () => null, sendExtChannelMessage: noopAsync,
  vaultEntries: [], vaultBusyKey: null, refreshVaultEntries: async () => [],
  saveVaultEntry: async () => ({ ok: false, message: "" }), removeVaultEntry: noopAsync,
  testVaultEntry: async () => null, evolutionEffects: [], refreshEvolutionEffects: async () => [],
  reflectBusy: false, reflectMemory: async () => null,
  directTurns: [], directBusyRoleId: null, sendDirectToRole: noopAsync,
});

function walkElements(node, visit) {
  if (!node) return;
  if (Array.isArray(node)) { for (const child of node) walkElements(child, visit); return; }
  if (!isValidElement(node)) return;
  visit(node);
  if (node.props && "children" in node.props) walkElements(node.props.children, visit);
}

function captureTree(fn) {
  let tree = null;
  function Probe() { tree = fn(); return null; }
  renderToStaticMarkup(createElement(ChannelDirectory.Provider, { value: DIRECTORY }, createElement(Probe)));
  return tree;
}

export const renderSettingsCard = ({ voiceConfig, chatRoutes = null, hasJump = true }) =>
  renderToStaticMarkup(createElement(ChannelDirectory.Provider, { value: DIRECTORY },
    createElement(VoiceSettingsCard, {
      phase3: makePhase3(voiceConfig),
      proxies: [],
      chatRoutes,
      onOpenModelRoutes: hasJump ? noop : undefined,
    }),
  ));

export const clickJumpInVoiceCard = (voiceConfig) => {
  let jumps = 0;
  const tree = captureTree(() => VoiceSettingsCard({
    phase3: makePhase3(voiceConfig),
    proxies: [],
    onOpenModelRoutes: () => { jumps += 1; },
  }));
  let btn = null;
  walkElements(tree, el => {
    if (el.type === "button" && el.props?.id === "btn-voice-goto-model-routes") btn = el;
  });
  if (!btn || typeof btn.props.onClick !== "function") throw new Error("jump button missing");
  btn.props.onClick();
  return jumps;
};

export const renderChatRoutesCard = ({ channels, mainModel, routes, voiceControlStatus = null }) =>
  renderToStaticMarkup(createElement(SettingsChatRoutesCard, {
    channels, mainModel, routes, voiceControlStatus, busy: false,
    onSelectMainModel: noop, onSave: async () => true,
  }));

export const renderVisionPopover = ({ channels, current, voiceSlot = "voiceFast", candidates }) =>
  renderToStaticMarkup(createElement(ModelPickerPopover, {
    channels, current, visionOnlyHint: true, voiceSlot, candidates,
    showSettingsLink: false, onSelect: noop, onClose: noop,
  }));

export const interactVisionPopover = ({ channels, current, candidates, targetModelId }) => {
  const picks = [];
  const orderedModels = [];
  const tree = captureTree(() => ModelPickerPopover({
    channels, current, visionOnlyHint: true, voiceSlot: "voiceFast", candidates,
    showSettingsLink: false, onSelect: next => picks.push(next), onClose: noop,
  }));
  let targetBtn = null;
  walkElements(tree, el => {
    if (el.type === "button" && el.props?.role === "option") {
      orderedModels.push(String(el.props["data-model"]));
      if (el.props["data-model"] === targetModelId) targetBtn = el;
    }
  });
  if (targetBtn && typeof targetBtn.props.onClick === "function") targetBtn.props.onClick();
  return { picks, orderedModels };
};

export const renderBar = (state, sendPolicy = "preview_2s") =>
  renderToStaticMarkup(createElement(ContinuousVoiceControlBar, {
    state, sendPolicy,
    onFinishUtterance: noop, onStop: noop, onSendNow: noop, onCancelPreview: noop,
    onEditDraft: noop, onSelectSendPolicy: noop, onToggleAutoSpeak: noop,
    onSwitchToCloud: noop, onRetry: noop, onDismiss: noop,
    onOpenVoiceSettings: noop, onOpenPermissionsSettings: noop,
  }));
`;

let vite!: ViteDevServer;
let ui!: ControlModelHarness;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    plugins: [{
      name: "console-voice-control-model-harness",
      resolveId: id => (id === virtualId ? id : undefined),
      load: id => (id === virtualId ? harnessSource : undefined),
    }],
  });
  ui = (await vite.ssrLoadModule(virtualId)) as unknown as ControlModelHarness;
});

after(async () => { await vite?.close(); });

const SAMPLE_CHANNELS: readonly ChannelOption[] = [
  {
    id: "deepseek",
    name: "DeepSeek",
    note: "",
    kind: "openai-compatible",
    models: [
      { id: "deepseek-chat", name: "deepseek-chat", shortName: "deepseek-chat", desc: "", thinkingLevels: [], defaultThinking: null, allowDefaultThinking: true, supportsFast: false, supportsImageInput: false },
    ],
  },
  {
    id: "dengdengyun",
    name: "中转站",
    note: "",
    kind: "openai-compatible",
    models: [
      { id: "gpt-6.1-terra", name: "gpt-6.1-terra", shortName: "gpt-6.1-terra", desc: "", thinkingLevels: ["low", "medium", "high"], defaultThinking: null, allowDefaultThinking: true, supportsFast: true, supportsImageInput: true },
    ],
  },
  {
    id: "antigravity",
    name: "反重力",
    note: "",
    kind: "antigravity",
    models: [
      { id: "gemini-4-neon", name: "gemini-4-neon", shortName: "gemini-4-neon", desc: "", thinkingLevels: ["low", "medium", "high"], defaultThinking: "low", allowDefaultThinking: false, supportsFast: false, supportsImageInput: true },
    ],
  },
];

const SAMPLE_CANDIDATES: readonly VoiceModelCandidateDiagnosis[] = [
  {
    provider: "deepseek", model: "deepseek-chat", supportsImageInput: false, ready: false,
    canUseAsVoiceFast: false, canUseAsVoiceSlow: false, effectiveFastThinking: null, effectiveSlowThinking: null,
    issue: "no_image_input", reason: "仅文本，不可用于看图操控",
  },
  {
    provider: "dengdengyun", model: "gpt-6.1-terra", supportsImageInput: true, ready: true,
    canUseAsVoiceFast: true, canUseAsVoiceSlow: true, effectiveFastThinking: "low", effectiveSlowThinking: "medium",
    issue: null, reason: null,
  },
  {
    provider: "antigravity", model: "gemini-4-neon", supportsImageInput: true, ready: true,
    canUseAsVoiceFast: true, canUseAsVoiceSlow: true, effectiveFastThinking: "low", effectiveSlowThinking: "medium",
    issue: null, reason: null,
  },
];

const BASE_VOICE_CFG: VoiceConfigView = {
  enabled: true,
  ttsMode: "macos_say",
  ttsVoice: "Ting-Ting",
  sttMode: "local_streaming",
  localLocale: "zh-CN",
  endpoint: "https://api.openai.com/v1",
  ttsModel: "tts-1",
  sttModel: "whisper-1",
  proxyId: null,
  hasApiKey: false,
  controlModel: null,
  controlModelStatus: {
    usable: true,
    source: "auto",
    effective: { provider: "dengdengyun", model: "gpt-6.1-terra" },
    effectiveFast: { provider: "dengdengyun", model: "gpt-6.1-terra", thinking: "low", fast: false },
    effectiveSlow: { provider: "dengdengyun", model: "gpt-6.1-terra", thinking: "medium", fast: false },
    candidates: SAMPLE_CANDIDATES,
    issue: null,
    message: null,
  },
};

test("1. A5: 常规语音页摘除重复选择器，仅保留生效状态摘要、来源标签与「前往模型与连接配置」跳转", () => {
  const autoHtml = ui.renderSettingsCard({ voiceConfig: BASE_VOICE_CFG });
  assert.doesNotMatch(autoHtml, /id="voice-control-model-picker"/, "常规语音页绝不再渲染第二套选择器");
  assert.doesNotMatch(autoHtml, /<select\b/i);
  assert.match(autoHtml, /data-voice-control-model-summary="true"/);
  assert.match(autoHtml, /data-voice-model-source="auto">自动择优/);
  assert.match(autoHtml, /data-voice-model-ready="true">已就绪/);
  assert.match(autoHtml, /快\/慢共用：中转站 · gpt-6\.1-terra（单视觉兼任）/);
  assert.match(autoHtml, /id="btn-voice-goto-model-routes"[^>]*>前往模型与连接配置/);

  // 独立指定快/慢双视觉模型时，展示「已指定」与各自模型名
  const splitCfg: VoiceConfigView = {
    ...BASE_VOICE_CFG,
    controlModelStatus: {
      ...BASE_VOICE_CFG.controlModelStatus!,
      source: "chat_routes",
      effectiveFast: { provider: "dengdengyun", model: "gpt-6.1-terra", thinking: "low", fast: false },
      effectiveSlow: { provider: "antigravity", model: "gemini-4-neon", thinking: "medium", fast: false },
    },
  };
  const splitHtml = ui.renderSettingsCard({ voiceConfig: splitCfg });
  assert.match(splitHtml, /data-voice-model-source="chat_routes">已指定/);
  assert.match(splitHtml, /快模型：中转站 · gpt-6\.1-terra ｜ 慢模型：反重力 · gemini-4-neon/);

  // 兼容旧配置 source=override 清晰标注「兼容旧配置」
  const legacyCfg: VoiceConfigView = {
    ...BASE_VOICE_CFG,
    controlModel: { provider: "dengdengyun", model: "gpt-6.1-terra" },
    controlModelStatus: { ...BASE_VOICE_CFG.controlModelStatus!, source: "override" },
  };
  assert.match(ui.renderSettingsCard({ voiceConfig: legacyCfg }), /data-voice-model-source="override">兼容旧配置/);

  // 一键跳转按钮回调正常触发
  assert.equal(ui.clickJumpInVoiceCard(BASE_VOICE_CFG), 1);
});

test("2. A5: ModelPickerPopover 展示「看图 / 仅文本 / 推荐 / 就绪」徽标，优先排列视觉模型并温和禁用仅文本模型（消除自指红框）", () => {
  const popHtml = ui.renderVisionPopover({
    channels: SAMPLE_CHANNELS,
    current: { provider: "dengdengyun", model: "gpt-6.1-terra", thinking: "low", fast: false },
    candidates: SAMPLE_CANDIDATES,
  });
  assert.match(popHtml, /data-mp-vision-badge="vision">看图/);
  assert.match(popHtml, /data-mp-vision-badge="text">仅文本/);
  assert.match(popHtml, /data-mp-ready-badge="recommended">推荐/);
  assert.match(popHtml, /data-mp-ready-badge="ready">就绪/);
  assert.match(popHtml, /仅文本，不可用于看图操控/);
  assert.doesNotMatch(popHtml, /release-warn-box|常规 → 语音/);
  assert.doesNotMatch(popHtml, /<select\b/i);

  // 排序：就绪视觉模型在前，仅文本模型排在后面；点击仅文本模型被温和拦截，点击反重力视觉模型立即生效
  const blockedTry = ui.interactVisionPopover({
    channels: SAMPLE_CHANNELS,
    current: null,
    candidates: SAMPLE_CANDIDATES,
    targetModelId: "deepseek-chat",
  });
  assert.deepEqual(blockedTry.orderedModels, ["gpt-6.1-terra", "gemini-4-neon", "deepseek-chat"]);
  assert.equal(blockedTry.picks.length, 0, "仅文本模型不可被选为视觉操控模型");

  const visionPick = ui.interactVisionPopover({
    channels: SAMPLE_CHANNELS,
    current: null,
    candidates: SAMPLE_CANDIDATES,
    targetModelId: "gemini-4-neon",
  });
  assert.equal(visionPick.picks.length, 1);
  assert.deepEqual(visionPick.picks[0], { provider: "antigravity", model: "gemini-4-neon", thinking: "low", fast: false });

  // 全部启用模型皆为仅文本时，温和提示且零自指红框
  const textOnlyChannels: readonly ChannelOption[] = [SAMPLE_CHANNELS[0]!];
  const emptyVisionHtml = ui.renderVisionPopover({
    channels: textOnlyChannels,
    current: null,
    candidates: [SAMPLE_CANDIDATES[0]!],
  });
  assert.match(emptyVisionHtml, /data-mp-vision-empty-hint="true"/);
  assert.doesNotMatch(emptyVisionHtml, /release-warn-box|常规 → 语音/);

  // SettingsChatRoutesCard 在无可用视觉模型时也温和显示「暂未选定视觉模型」，零红框
  const cardNoVisionHtml = ui.renderChatRoutesCard({
    channels: textOnlyChannels,
    mainModel: { provider: "deepseek", model: "deepseek-chat", thinking: null, fast: false },
    routes: {
      rev: 1, front: null, brain: null, voiceFast: null, voiceSlow: null,
      effective: {
        front: { provider: "deepseek", model: "deepseek-chat", thinking: null, fast: false },
        brain: { provider: "deepseek", model: "deepseek-chat", thinking: null, fast: false },
        voiceFast: null, voiceSlow: null,
      },
    },
    voiceControlStatus: {
      usable: false, source: "auto", effective: null, effectiveFast: null, effectiveSlow: null,
      candidates: [SAMPLE_CANDIDATES[0]!], issue: "no_image_input", message: "暂无可用视觉模型",
    },
  });
  assert.match(cardNoVisionHtml, /暂未选定视觉模型/);
  assert.doesNotMatch(cardNoVisionHtml, /release-warn-box/);
});

test("3. formatVoiceModeReason / ipc-errors / voice-mode-engine / VoiceModeBar 透传 route_unavailable 中文提示", async () => {
  const detail = "这个模型不支持视觉输入，无法用于语音操控看图。请前往「设置 → 模型与连接」选择已就绪且支持看图的语音操控模型。";
  assert.equal(formatVoiceModeReason("route_unavailable", detail).summary, detail);
  const fallback = formatVoiceModeReason("route_unavailable", "no_image_input");
  assert.match(fallback.summary, /设置 → 模型与连接/);
  assert.doesNotMatch(fallback.summary, /no_image_input|route_unavailable/);

  assert.deepEqual(parseIpcEnvelope({ ok: false, code: "route_unavailable", detail }), { ok: false, code: "route_unavailable", detail });
  assert.match(mapErrorCodeToChinese("route_unavailable"), /语音操控模型/);

  const MODE_ID = "00000000-0000-4000-8000-000000000001";
  const makeClient = (startErr?: unknown): VoiceModeClient => ({
    hasBackend: true,
    start: async () => { if (startErr) throw startErr; return { modeId: MODE_ID, generation: 1, bootId: "boot-1", leaseMs: 3000 }; },
    keepalive: async () => ({ ok: true }),
    capture: async () => ({ ok: true }),
    transcribe: async () => ({ text: "打开记事本" }),
    submit: async () => ({ messageId: "m1" as never, runId: "r1" as RunId, attempt: 1 }),
    stop: async () => ({ ok: true, state: "ended" }),
    status: async () => null,
    local: {
      probe: async () => ({ available: false, reason: "unavailable" }),
      begin: async () => ({ captureId: "c1" }),
      push: async i => ({ ackedSeq: i.seq, partial: null, final: null, done: true }),
      end: async () => ({ ok: true }),
    },
  });

  const states: ContinuousVoiceState[] = [];
  const listeners = new Set<(ev: VoiceModeStreamEvent) => void>();
  const env: ContinuousEnvSnapshot = {
    voiceConfig: { ...BASE_VOICE_CFG, sttMode: "openai_compat" },
    currentSegmentId: "seg-1" as SegmentId,
    activeChatRunId: null, hasUnsentDraft: false, hasAttachments: false, hasPendingApproval: false,
    pageInactive: false, sendPolicy: "direct", autoSpeak: false, ttsAvailable: false, latestAssistantReply: null,
  };
  const engine = createContinuousVoiceEngine({
    getClient: () => makeClient(new ConsoleApiError("route_unavailable", "general", undefined, detail)),
    getEnv: () => env,
    subscribeStream: fn => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    speakText: async () => {}, stopAudio: () => {}, onAppendDraft: () => {}, onShowToast: () => {},
    onSwitchToCloudStt: async () => false, onStateChange: s => states.push(s),
    micFactory: ({ callbacks }) => {
      const cb: ContinuousMicCallbacks = callbacks;
      return { start: async () => { cb.onReady(); return true; }, stop: () => {}, setListenMode: () => {}, finishCurrentUtterance: () => {} };
    },
  });

  assert.equal(await engine.start(), false);
  const st = states.at(-1)!;
  assert.equal(st.phase, "error");
  assert.equal(st.reason, "route_unavailable");
  assert.equal(st.reasonSummary, detail);
  const barHtml = ui.renderBar(st, "direct");
  assert.match(barHtml, /id="btn-voice-open-settings"/);
  assert.match(barHtml, /去配置操控模型/);
  engine.dispose();

  // 服务端推送 ended(route_unavailable) 帧回退到「设置 → 模型与连接」指引
  const states2: ContinuousVoiceState[] = [];
  const listeners2 = new Set<(ev: VoiceModeStreamEvent) => void>();
  const engine2 = createContinuousVoiceEngine({
    getClient: () => makeClient(),
    getEnv: () => env,
    subscribeStream: fn => { listeners2.add(fn); return () => { listeners2.delete(fn); }; },
    speakText: async () => {}, stopAudio: () => {}, onAppendDraft: () => {}, onShowToast: () => {},
    onSwitchToCloudStt: async () => false, onStateChange: s => states2.push(s),
    micFactory: ({ callbacks }) => ({
      start: async () => { callbacks.onReady(); return true; },
      stop: () => {}, setListenMode: () => {}, finishCurrentUtterance: () => {},
    }),
  });
  assert.equal(await engine2.start(), true);
  const endedFrame: VoiceModeFrame = {
    seq: 2, kind: "voice.mode", text: "", missionId: null, modeId: MODE_ID, generation: 1,
    segmentId: "seg-1" as SegmentId, utteranceId: "u-1", runId: null, messageId: null, attempt: 1,
    phase: "ended", step: "route", round: 0, action: 0, callId: null, approvalId: null,
    reason: "route_unavailable", effect: "none",
  };
  for (const fn of listeners2) fn({ kind: "frame", bootId: "boot-1", frame: endedFrame });
  assert.match(states2.at(-1)?.reasonSummary ?? "", /设置 → 模型与连接/);
  engine2.dispose();
});

test("4. coordination-demo 与 demo-phase3 联动：4 槽位保存、自动择优视觉模型、放行 Antigravity 视觉模型、拦截仅文本模型", async () => {
  const allowed: readonly ModelRef[] = [
    { provider: "deepseek", model: "deepseek-chat" },
    { provider: "dengdengyun", model: "gpt-6.1-terra" },
    { provider: "antigravity", model: "gemini-4-neon" },
  ];
  const snapshot = {
    company: { id: "co-voice-w3" as CompanyId, segmentId: "seg-w3" as SegmentId, allowedModels: allowed },
    executive: { id: "role-gm", profileHead: "v1", profile: { modelRoute: { provider: "deepseek", model: "deepseek-chat", thinking: null, fast: false } } },
    departments: [], missions: [],
  } as unknown as ConsoleSnapshot;
  const proj = {
    snapshot,
    chat: [],
    runtimeView: {
      revision: 1,
      channels: [
        {
          id: "deepseek", kind: "openai-compatible",
          models: [{ id: "deepseek-chat", platform: "darwin", capabilities: { supportsTools: true, supportsStreaming: true, exactThinkingLevels: [], supportsFast: false, nativeExecution: false, requiresIsolatedHome: false, supportsAbort: true, supportsImageInput: false, history: "ephemeral" } }],
        },
        {
          id: "dengdengyun", kind: "openai-compatible",
          models: [{ id: "gpt-6.1-terra", platform: "darwin", capabilities: { supportsTools: true, supportsStreaming: true, exactThinkingLevels: ["low", "medium", "high"], supportsFast: true, nativeExecution: false, requiresIsolatedHome: false, supportsAbort: true, supportsImageInput: true, history: "ephemeral" } }],
        },
        {
          id: "antigravity", kind: "antigravity",
          models: [{ id: "gemini-4-neon", platform: "darwin", capabilities: { supportsTools: false, supportsStreaming: true, exactThinkingLevels: ["low", "medium", "high"], supportsFast: false, nativeExecution: true, requiresIsolatedHome: true, supportsAbort: true, supportsImageInput: true, history: "ephemeral" } }],
        },
      ],
      failover: {},
      accounts: [
        { id: "a1", channel: "deepseek", auth: "api_key", proxyId: null, active: true, generation: 1, configured: true, cooldownUntil: null, cooldownReason: null },
        { id: "a2", channel: "dengdengyun", auth: "api_key", proxyId: null, active: true, generation: 1, configured: true, cooldownUntil: null, cooldownReason: null },
        { id: "a3", channel: "antigravity", auth: "google_official", proxyId: null, active: true, generation: 1, configured: true, cooldownUntil: null, cooldownReason: null },
      ],
      proxies: [],
    },
  } as unknown as ConsoleProjection;

  let seq = 1;
  const coord = createDemoCoordination({ get: () => proj });
  const phase3 = createDemoPhase3({ get: () => proj, set: () => {}, nextId: p => `${p}_${seq++}` });
  coord.reset();
  phase3.reset();

  // 默认自动择优：跳过仅文本 deepseek-chat，自动命中支持看图的 gpt-6.1-terra，无需 off 思考档也可用
  const autoCfg = await phase3.getVoiceConfig();
  assert.equal(autoCfg.controlModelStatus?.usable, true);
  assert.equal(autoCfg.controlModelStatus?.source, "auto");
  assert.deepEqual(autoCfg.controlModelStatus?.effective, { provider: "dengdengyun", model: "gpt-6.1-terra" });
  assert.equal(autoCfg.controlModelStatus?.effectiveFast?.thinking, "low");
  assert.equal(autoCfg.controlModelStatus?.candidates?.length, 3);
  assert.equal(autoCfg.controlModelStatus?.candidates?.[0]?.issue, "no_image_input");
  assert.equal(autoCfg.controlModelStatus?.candidates?.[2]?.canUseAsVoiceFast, true, "Antigravity 视觉模型同样可用");

  // 在模型与连接指定 voiceFast = antigravity/gemini-4-neon, voiceSlow = dengdengyun/gpt-6.1-terra
  const r0 = await coord.getChatRoutes();
  const routesPatch: Pick<ChatRouteSettings, ChatRouteSlot> = {
    front: r0.front,
    brain: r0.brain,
    voiceFast: { provider: "antigravity", model: "gemini-4-neon", thinking: "low", fast: false },
    voiceSlow: { provider: "dengdengyun", model: "gpt-6.1-terra", thinking: "high", fast: false },
  };
  const r1 = await coord.setChatRoutes(r0.rev, routesPatch);
  assert.equal(r1.voiceFast?.provider, "antigravity");
  assert.equal(r1.voiceSlow?.provider, "dengdengyun");

  // 刷新 voiceConfig 同步反映 chat_routes 指定值
  const synced = await phase3.getVoiceConfig();
  assert.equal(synced.controlModelStatus?.usable, true);
  assert.equal(synced.controlModelStatus?.source, "chat_routes");
  assert.equal(synced.controlModelStatus?.effectiveFast?.model, "gemini-4-neon");
  assert.equal(synced.controlModelStatus?.effectiveSlow?.model, "gpt-6.1-terra");

  // 强行写入仅文本模型时返回 no_image_input 并指向模型与连接
  await coord.setChatRoutes(r1.rev, { ...routesPatch, voiceFast: { provider: "deepseek", model: "deepseek-chat", thinking: null, fast: false } });
  const textBlocked = await phase3.getVoiceConfig();
  assert.equal(textBlocked.controlModelStatus?.usable, false);
  assert.equal(textBlocked.controlModelStatus?.issue, "no_image_input");
  assert.match(textBlocked.controlModelStatus?.message ?? "", /设置 → 模型与连接/);

  // 恢复清空 voiceFast/voiceSlow 回退到自动择优
  await coord.setChatRoutes(r1.rev + 1, { front: null, brain: null, voiceFast: null, voiceSlow: null });
  const restored = await phase3.getVoiceConfig();
  assert.equal(restored.controlModelStatus?.usable, true);
  assert.equal(restored.controlModelStatus?.source, "auto");
  coord.reset();
});

test("5. 设计语言红线与去重守卫：VoiceControlModelPicker 已清理、零原生 <select>、零危险注入、零布局重排动画", () => {
  assert.equal(
    existsSync(join(consoleRoot, "src/components/VoiceControlModelPicker.tsx")),
    false,
    "已废弃的 VoiceControlModelPicker.tsx 应清理，避免保留两套选择器",
  );
  for (const rel of [
    "src/components/SettingsChatRoutesCard.tsx",
    "src/components/ModelPickerPopover.tsx",
    "src/components/VoiceSettingsCard.tsx",
    "src/components/SettingsGeneralPanel.tsx",
    "src/components/SettingsHostDriverCard.tsx",
  ]) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    assert.equal(/<select[\s>]/i.test(src), false, `${rel} 禁止原生 <select>`);
    assert.equal(src.includes("dangerouslySetInnerHTML"), false, `${rel} 禁止危险 HTML 注入`);
  }
  const badMotion = /(?:transition|@keyframes)[\s\S]{0,120}\b(?:width|height|max-height|top|left|right|bottom|margin|padding|font-size|border-width|all)\b/i;
  for (const rel of ["src/styles/voice-control.css", "src/styles/models.css"]) {
    const css = readFileSync(join(consoleRoot, rel), "utf8");
    assert.equal(badMotion.test(css), false, `${rel} 禁止布局重排动画`);
  }
});

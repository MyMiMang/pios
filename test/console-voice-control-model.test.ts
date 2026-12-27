import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ConsoleSnapshot, MessageId, ModelRef, RunId, SegmentId, VoiceConfigPatch, VoiceConfigView,
  VoiceControlModelStatus, VoiceModeFrame, VoiceModeSend,
} from "@pios/contracts";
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

interface SaveCall {
  readonly patch: VoiceConfigPatch;
  readonly toast: string;
}

interface ControlModelHarness {
  readonly renderSettingsCard: (opts: {
    readonly voiceConfig: VoiceConfigView;
    readonly allowedModels: readonly ModelRef[];
    readonly frontModel?: ModelRef | null;
  }) => string;
  readonly renderPicker: (opts: {
    readonly models: readonly ModelRef[];
    readonly value: ModelRef | null;
    readonly frontModel?: ModelRef | null;
    readonly menuOpen?: boolean;
  }) => string;
  readonly interactSettingsCard: (opts: {
    readonly voiceConfig: VoiceConfigView;
    readonly allowedModels: readonly ModelRef[];
    readonly frontModel?: ModelRef | null;
    readonly action: "pick_model" | "pick_default" | "click_reset";
    readonly targetModelText?: string;
  }) => { readonly calls: readonly SaveCall[]; readonly options: readonly string[] };
  readonly renderBar: (state: ContinuousVoiceState, sendPolicy?: VoiceModeSend) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-voice-control-model-harness.tsx";

const harnessSource = `
import { createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChannelDirectory } from "/src/components/ChannelDirectory.ts";
import { VoiceControlModelPicker } from "/src/components/VoiceControlModelPicker.tsx";
import { VoiceSettingsCard } from "/src/components/VoiceSettingsCard.tsx";
import { ContinuousVoiceControlBar } from "/src/components/voice-mode-bar.tsx";

const noop = () => {};
const noopAsync = async () => false;
const DIRECTORY = {
  channels: [
    { id: "deepseek", title: "DeepSeek" },
    { id: "openai", title: "OpenAI" },
    { id: "anthropic", title: "Anthropic" },
  ],
};

const makePhase3 = (voiceConfig, onSave) => ({
  routines: [], routineBusyKey: null, refreshRoutines: async () => [],
  saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noopAsync,
  removeRoutine: noopAsync, runRoutineNow: noopAsync,
  voiceConfig, voiceBusyKey: null, speakingId: null,
  refreshVoiceConfig: async () => voiceConfig,
  saveVoiceConfig: async (patch, toast) => { onSave?.(patch, toast); return { ok: true, message: toast }; },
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

function textOf(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node) && node.props && "children" in node.props) return textOf(node.props.children);
  return "";
}

function captureTree(fn) {
  let tree = null;
  function Probe() { tree = fn(); return null; }
  renderToStaticMarkup(createElement(ChannelDirectory.Provider, { value: DIRECTORY }, createElement(Probe)));
  return tree;
}

export const renderSettingsCard = ({ voiceConfig, allowedModels, frontModel = null }) =>
  renderToStaticMarkup(createElement(ChannelDirectory.Provider, { value: DIRECTORY },
    createElement(VoiceSettingsCard, {
      phase3: makePhase3(voiceConfig), proxies: [], allowedModels, frontModel,
    }),
  ));

export const renderPicker = ({ models, value, frontModel = null, menuOpen = true }) =>
  renderToStaticMarkup(createElement(ChannelDirectory.Provider, { value: DIRECTORY },
    createElement(VoiceControlModelPicker, {
      id: "voice-control-model-picker", models, value, frontModel, menuOpen, onChange: noop,
    }),
  ));

export const interactSettingsCard = ({ voiceConfig, allowedModels, frontModel = null, action, targetModelText }) => {
  const calls = [];
  const cardTree = captureTree(() => VoiceSettingsCard({
    phase3: makePhase3(voiceConfig, (patch, toast) => calls.push({ patch, toast })),
    proxies: [], allowedModels, frontModel,
  }));
  let pickerProps = null;
  let resetBtn = null;
  walkElements(cardTree, el => {
    if (el.type === VoiceControlModelPicker) pickerProps = el.props;
    if (el.type === "button" && el.props?.id === "btn-voice-control-model-reset") resetBtn = el;
  });
  const options = [];
  if (action === "click_reset") {
    if (!resetBtn || typeof resetBtn.props.onClick !== "function") throw new Error("reset button missing");
    resetBtn.props.onClick();
    return { calls, options };
  }
  if (!pickerProps) throw new Error("VoiceControlModelPicker not rendered");
  const pickerTree = captureTree(() => VoiceControlModelPicker({ ...pickerProps, menuOpen: true }));
  const optionButtons = [];
  walkElements(pickerTree, el => {
    if (el.type === "button" && el.props?.role === "option") {
      optionButtons.push(el);
      options.push(textOf(el));
    }
  });
  const targetBtn = action === "pick_default"
    ? optionButtons[0]
    : optionButtons.find(btn => textOf(btn).includes(targetModelText ?? ""));
  if (!targetBtn || typeof targetBtn.props.onClick !== "function") {
    throw new Error("option not found: " + String(targetModelText));
  }
  targetBtn.props.onClick();
  return { calls, options };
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

const ALLOWED_MODELS: readonly ModelRef[] = [
  { provider: "deepseek", model: "deepseek-flash" },
  { provider: "openai", model: "gpt-4o-mini" },
  { provider: "deepseek", model: "deepseek-reasoner" },
  { provider: "openai", model: "gpt-4o-mini" }, // duplicate should be deduped
];

const FRONT_MODEL: ModelRef = { provider: "deepseek", model: "deepseek-flash" };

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
  controlModelStatus: { usable: true, source: "front", effective: FRONT_MODEL, issue: null, message: null },
};

test("1. A1: VoiceSettingsCard 渲染非原生语音操控模型选择器、去重 allowedModels、切换即时保存与重载回显", () => {
  const defaultHtml = ui.renderSettingsCard({
    voiceConfig: BASE_VOICE_CFG,
    allowedModels: ALLOWED_MODELS,
    frontModel: FRONT_MODEL,
  });
  assert.match(defaultHtml, /data-voice-control-model-row="true"/);
  assert.match(defaultHtml, /语音操控模型/);
  assert.match(defaultHtml, /id="voice-control-model-picker"/);
  assert.match(defaultHtml, /跟随前台对话模型（默认）/);
  assert.equal(/<select[\s>]/i.test(defaultHtml), false, "严禁原生 <select>");
  // 主卡片内渲染（在 <details data-voice-advanced> 之前）
  assert.ok(
    defaultHtml.indexOf('data-voice-control-model-row="true"') < defaultHtml.indexOf('data-voice-advanced="true"'),
    "语音操控模型行应位于主卡片内，而非藏进折叠的高级配置",
  );

  // 展开弹层仅列出默认项 + 去重后的 allowedModels，不含未授权硬编码模型
  const openMenuHtml = ui.renderPicker({ models: ALLOWED_MODELS, value: null, frontModel: FRONT_MODEL, menuOpen: true });
  assert.match(openMenuHtml, /role="listbox"/);
  assert.match(openMenuHtml, /跟随前台对话模型（默认）/);
  assert.match(openMenuHtml, /当前前台模型：DeepSeek · deepseek-flash/);
  assert.match(openMenuHtml, /OpenAI · gpt-4o-mini/);
  assert.match(openMenuHtml, /DeepSeek · deepseek-reasoner/);
  assert.equal((openMenuHtml.match(/OpenAI · gpt-4o-mini/g) ?? []).length, 1, "重复模型必须去重");
  assert.equal(/<select[\s>]/i.test(openMenuHtml), false);

  // 点击切换到 OpenAI · gpt-4o-mini 立即触发 saveVoiceConfig({ controlModel })
  const picked = ui.interactSettingsCard({
    voiceConfig: BASE_VOICE_CFG,
    allowedModels: ALLOWED_MODELS,
    frontModel: FRONT_MODEL,
    action: "pick_model",
    targetModelText: "gpt-4o-mini",
  });
  assert.equal(picked.options.length, 4, "应仅含 1 默认项 + 3 去重候选");
  assert.equal(picked.calls.length, 1);
  assert.deepEqual(picked.calls[0]?.patch, { controlModel: { provider: "openai", model: "gpt-4o-mini" } });

  // 模拟重启/刷新重载 voiceConfig 后正确回显已选模型
  const reloadedCfg: VoiceConfigView = {
    ...BASE_VOICE_CFG,
    controlModel: { provider: "openai", model: "gpt-4o-mini" },
    controlModelStatus: {
      usable: true, source: "override", effective: { provider: "openai", model: "gpt-4o-mini" },
      issue: null, message: null,
    },
  };
  const reloadedHtml = ui.renderSettingsCard({
    voiceConfig: reloadedCfg,
    allowedModels: ALLOWED_MODELS,
    frontModel: FRONT_MODEL,
  });
  assert.match(reloadedHtml, /OpenAI · gpt-4o-mini/);
  assert.doesNotMatch(reloadedHtml, /data-voice-control-model-warning="true"/);

  // 若保存的模型已不在 allowedModels 中，仍清晰展示已保存项名称并带提示，便于改选或恢复默认
  const missingHtml = ui.renderSettingsCard({
    voiceConfig: { ...BASE_VOICE_CFG, controlModel: { provider: "anthropic", model: "claude-retired" } },
    allowedModels: ALLOWED_MODELS,
    frontModel: FRONT_MODEL,
  });
  assert.match(missingHtml, /Anthropic · claude-retired（已不在可用列表）/);
});

test("2. A3: 不可用独立模型展示中文告警与一键恢复；默认跟随不可用时给出温和中文提示", () => {
  const unusableStatus: VoiceControlModelStatus = {
    usable: false,
    source: "override",
    effective: null,
    issue: "no_thinking_off",
    message: "所选语音操控模型不支持显式关闭思考，无法用于快通道，请改选兼容模型或恢复默认。",
  };
  const warnCfg: VoiceConfigView = {
    ...BASE_VOICE_CFG,
    controlModel: { provider: "deepseek", model: "deepseek-reasoner" },
    controlModelStatus: unusableStatus,
  };
  const warnHtml = ui.renderSettingsCard({
    voiceConfig: warnCfg,
    allowedModels: ALLOWED_MODELS,
    frontModel: FRONT_MODEL,
  });
  assert.match(warnHtml, /data-voice-control-model-warning="true"/);
  assert.match(warnHtml, /role="alert"/);
  assert.match(warnHtml, /所选语音操控模型不支持显式关闭思考/);
  assert.match(warnHtml, /id="btn-voice-control-model-reset"/);
  assert.match(warnHtml, /恢复跟随前台对话模型/);
  assert.doesNotMatch(warnHtml, /no_thinking_off/, "面向用户告警不应泄漏内部英文错误码");

  // 点击「恢复跟随前台对话模型」立即触发 saveVoiceConfig({ controlModel: null })
  const reset = ui.interactSettingsCard({
    voiceConfig: warnCfg,
    allowedModels: ALLOWED_MODELS,
    frontModel: FRONT_MODEL,
    action: "click_reset",
  });
  assert.equal(reset.calls.length, 1);
  assert.deepEqual(reset.calls[0]?.patch, { controlModel: null });

  // 默认跟随前台模型本身不可用时，给出温和中文提示（不显示重置按钮）
  const frontWarnCfg: VoiceConfigView = {
    ...BASE_VOICE_CFG,
    controlModel: null,
    controlModelStatus: {
      usable: false,
      source: "front",
      effective: null,
      issue: "no_thinking_off",
      message: "当前前台对话模型暂不支持语音快慢回路，建议在上方单独选择一个兼容模型。",
    },
  };
  const frontWarnHtml = ui.renderSettingsCard({
    voiceConfig: frontWarnCfg,
    allowedModels: ALLOWED_MODELS,
    frontModel: FRONT_MODEL,
  });
  assert.match(frontWarnHtml, /data-voice-control-model-front-hint="true"/);
  assert.match(frontWarnHtml, /建议在上方单独选择一个兼容模型/);
  assert.doesNotMatch(frontWarnHtml, /id="btn-voice-control-model-reset"/);
});

test("3. A3: formatVoiceModeReason / ipc-errors / voice-mode-engine / VoiceModeBar 透传中文提示且绝不静默或误判 stream_lost", async () => {
  const detail = "所选语音操控模型不支持显式关闭思考，无法用于快慢回路，请在语音设置中更换模型。";
  const formatted = formatVoiceModeReason("route_unavailable", detail);
  assert.equal(formatted.summary, detail);
  assert.equal(formatted.isLocalFallbackCandidate, false);

  // 无中文 detail 时回退清晰中文提示，不透出裸英文码
  const fallback = formatVoiceModeReason("route_unavailable", "no_thinking_off");
  assert.match(fallback.summary, /当前语音操控模型暂不可用于快慢回路/);
  assert.doesNotMatch(fallback.summary, /no_thinking_off|route_unavailable/);

  // IPC 信封必须识别后端 code="route_unavailable" 并保留 detail
  const parsed = parseIpcEnvelope({ ok: false, code: "route_unavailable", detail });
  assert.deepEqual(parsed, { ok: false, code: "route_unavailable", detail });
  assert.match(mapErrorCodeToChinese("route_unavailable"), /语音操控模型/);

  // 连续模式引擎：start / submit / ended 帧遇到 route_unavailable 必须透传中文提示，绝不误归类为 stream_lost
  const MODE_ID = "00000000-0000-4000-8000-000000000001";
  const makeClient = (startErr?: unknown, submitErr?: unknown): VoiceModeClient => ({
    hasBackend: true,
    start: async () => {
      if (startErr) throw startErr;
      return { modeId: MODE_ID, generation: 1, bootId: "boot-1", leaseMs: 3000 };
    },
    keepalive: async () => ({ ok: true }),
    capture: async () => ({ ok: true }),
    transcribe: async () => ({ text: "打开计算器" }),
    submit: async () => {
      if (submitErr) throw submitErr;
      return { messageId: "msg-1" as MessageId, runId: "run-1" as RunId, attempt: 1 };
    },
    stop: async () => ({ ok: true, state: "ended" }),
    status: async () => null,
    local: {
      probe: async () => ({ available: false, reason: "unsupported" }),
      begin: async () => ({ captureId: "cap-1" }),
      push: async input => ({ ackedSeq: input.seq, partial: null, final: null, done: input.finalize }),
      end: async () => ({ ok: true }),
    },
  });
  const baseEnv: ContinuousEnvSnapshot = {
    currentSegmentId: "seg-1" as SegmentId,
    voiceConfig: { ...BASE_VOICE_CFG, sttMode: "openai_compat" },
    activeChatRunId: null,
    sendPolicy: "direct",
    autoSpeak: false,
    ttsAvailable: true,
    hasUnsentDraft: false,
    hasAttachments: false,
    hasPendingApproval: false,
    pageInactive: false,
    latestAssistantReply: null,
  };
  const makeEngine = (startErr?: unknown, submitErr?: unknown) => {
    const states: ContinuousVoiceState[] = [];
    const listeners = new Set<(event: VoiceModeStreamEvent) => void>();
    let micCallbacks: ContinuousMicCallbacks | null = null;
    const client = makeClient(startErr, submitErr);
    const engine = createContinuousVoiceEngine({
      getClient: () => client,
      getEnv: () => baseEnv,
      subscribeStream: fn => { listeners.add(fn); return () => { listeners.delete(fn); }; },
      speakText: async () => true,
      stopAudio: () => {},
      onAppendDraft: () => {},
      onShowToast: () => {},
      onSwitchToCloudStt: async () => true,
      onStateChange: s => states.push(s),
      micFactory: ({ callbacks }) => {
        micCallbacks = callbacks;
        return {
          start: async () => { callbacks.onReady(); return true; },
          setListenMode: () => {},
          finishCurrentUtterance: () => {},
          stop: () => {},
        };
      },
    });
    return {
      engine,
      states,
      getMicCallbacks: () => micCallbacks,
      emitStream: (ev: VoiceModeStreamEvent) => { for (const fn of [...listeners]) fn(ev); },
    };
  };

  // 场景 A: start() 抛出 ConsoleApiError("route_unavailable", ..., detail)
  const runA = makeEngine(new ConsoleApiError("route_unavailable", "general", undefined, detail));
  assert.equal(await runA.engine.start(), false);
  const stA = runA.states.at(-1)!;
  assert.equal(stA.phase, "error");
  assert.equal(stA.reason, "route_unavailable");
  assert.equal(stA.reasonSummary, detail);

  // VoiceModeBar 必须清晰展示该中文提示并提供「去设置语音」入口
  const barHtml = ui.renderBar(stA, "direct");
  assert.match(barHtml, /所选语音操控模型不支持显式关闭思考/);
  assert.match(barHtml, /id="btn-voice-open-settings"/);
  assert.match(barHtml, /去设置语音/);
  runA.engine.dispose();

  // 场景 B: start() 抛出带 userDetail 的结构化对象，同样无损透传
  const runB = makeEngine({ code: "route_unavailable", userDetail: detail });
  assert.equal(await runB.engine.start(), false);
  assert.equal(runB.states.at(-1)?.reason, "route_unavailable");
  assert.equal(runB.states.at(-1)?.reasonSummary, detail);
  runB.engine.dispose();

  // 场景 C: 运行中 submit() 抛出 route_unavailable（真实后端 checkVoiceRoute 路径）
  const runC = makeEngine(undefined, new ConsoleApiError("route_unavailable", "general", undefined, detail));
  assert.equal(await runC.engine.start(), true);
  runC.getMicCallbacks()?.onSpeechStart("command");
  runC.getMicCallbacks()?.onCloudUtterance({ purpose: "command", audioBase64: "AAAA", mediaType: "audio/webm" });
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
  const stC = runC.states.at(-1)!;
  assert.equal(stC.phase, "error");
  assert.equal(stC.reason, "route_unavailable");
  assert.equal(stC.reasonSummary, detail);
  runC.engine.dispose();

  // 场景 D: 运行中服务端推来 ended(route_unavailable) 帧，回退清晰中文提示
  const runD = makeEngine();
  assert.equal(await runD.engine.start(), true);
  const endedFrame: VoiceModeFrame = {
    seq: 2, kind: "voice.mode", text: "", missionId: null,
    modeId: MODE_ID, generation: 1, segmentId: "seg-1" as SegmentId,
    utteranceId: "u-1", runId: null, messageId: null, attempt: 1,
    phase: "ended", step: "route", round: 0, action: 0,
    callId: null, approvalId: null, reason: "route_unavailable", effect: "none",
  };
  runD.emitStream({ kind: "frame", bootId: "boot-1", frame: endedFrame });
  const stD = runD.states.at(-1)!;
  assert.equal(stD.phase, "error");
  assert.equal(stD.reason, "route_unavailable");
  assert.match(stD.reasonSummary, /当前语音操控模型暂不可用于快慢回路/);
  runD.engine.dispose();
});

test("4. demo-phase3.ts 保存/读取 controlModel 持久化与兼容/不兼容模型判定回归", async () => {
  const snapshot = {
    company: { allowedModels: ALLOWED_MODELS },
    executive: { profile: { modelRoute: { provider: "deepseek", model: "deepseek-flash", thinking: "off" } } },
  } as unknown as ConsoleSnapshot;
  const proj = {
    snapshot,
    runtimeView: {
      revision: 1,
      channels: [
        {
          id: "deepseek", kind: "openai-compatible",
          models: [
            { id: "deepseek-flash", platform: "darwin", capabilities: { supportsTools: true, supportsStreaming: true, exactThinkingLevels: ["off", "medium"], supportsFast: true, nativeExecution: false, requiresIsolatedHome: false, supportsAbort: true, supportsImageInput: false, history: "ephemeral" } },
            { id: "deepseek-reasoner", platform: "darwin", capabilities: { supportsTools: true, supportsStreaming: true, exactThinkingLevels: ["high"], supportsFast: false, nativeExecution: false, requiresIsolatedHome: false, supportsAbort: true, supportsImageInput: false, history: "ephemeral" } },
          ],
        },
        {
          id: "openai", kind: "openai",
          models: [
            { id: "gpt-4o-mini", platform: "darwin", capabilities: { supportsTools: true, supportsStreaming: true, exactThinkingLevels: ["off", "medium"], supportsFast: true, nativeExecution: false, requiresIsolatedHome: false, supportsAbort: true, supportsImageInput: false, history: "ephemeral" } },
          ],
        },
      ],
      failover: {},
      accounts: [
        { id: "a1", channel: "deepseek", auth: "api_key", proxyId: null, active: true, generation: 1, configured: true, cooldownUntil: null, cooldownReason: null },
        { id: "a2", channel: "openai", auth: "api_key", proxyId: null, active: true, generation: 1, configured: true, cooldownUntil: null, cooldownReason: null },
      ],
      proxies: [],
    },
  } as unknown as ConsoleProjection;

  let seq = 1;
  const demo = createDemoPhase3({ get: () => proj, set: () => {}, nextId: p => `${p}_${seq++}` });
  demo.reset();

  // 默认跟随前台模型
  const initCfg = await demo.getVoiceConfig();
  assert.equal(initCfg.controlModel, null);
  assert.equal(initCfg.controlModelStatus?.usable, true);
  assert.equal(initCfg.controlModelStatus?.source, "front");
  assert.deepEqual(initCfg.controlModelStatus?.effective, { provider: "deepseek", model: "deepseek-flash" });

  // 切换至兼容模型并重读验证持久化
  const savedOk = await demo.setVoiceConfig({ controlModel: { provider: "openai", model: "gpt-4o-mini" } });
  assert.deepEqual(savedOk.controlModel, { provider: "openai", model: "gpt-4o-mini" });
  assert.equal(savedOk.controlModelStatus?.usable, true);
  assert.equal(savedOk.controlModelStatus?.source, "override");
  const rereadOk = await demo.getVoiceConfig();
  assert.deepEqual(rereadOk.controlModel, { provider: "openai", model: "gpt-4o-mini" });

  // 切换至不可关思考的 reasoner 模型 -> usable=false + 中文说明
  const savedBad = await demo.setVoiceConfig({ controlModel: { provider: "deepseek", model: "deepseek-reasoner" } });
  assert.equal(savedBad.controlModelStatus?.usable, false);
  assert.equal(savedBad.controlModelStatus?.issue, "no_thinking_off");
  assert.match(savedBad.controlModelStatus?.message ?? "", /不能显式关闭思考/);

  // 一键恢复跟随前台模型
  const resetCfg = await demo.setVoiceConfig({ controlModel: null });
  assert.equal(resetCfg.controlModel, null);
  assert.equal(resetCfg.controlModelStatus?.usable, true);
  assert.equal(resetCfg.controlModelStatus?.source, "front");
});

test("5. 设计语言红线静态守卫：零原生 <select>、零 dangerouslySetInnerHTML、零布局重排动画", () => {
  for (const rel of [
    "src/components/VoiceControlModelPicker.tsx",
    "src/components/VoiceSettingsCard.tsx",
    "src/components/SettingsGeneralPanel.tsx",
  ]) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    assert.equal(/<select[\s>]/i.test(src), false, `${rel} 禁止原生 <select>`);
    assert.equal(src.includes("dangerouslySetInnerHTML"), false, `${rel} 禁止危险 HTML 注入`);
  }
  const css = readFileSync(join(consoleRoot, "src/styles/voice-control.css"), "utf8");
  const badMotion = /(?:transition|@keyframes)[\s\S]{0,120}\b(?:width|height|max-height|top|left|right|bottom|margin|padding|font-size|border-width|all)\b/i;
  assert.equal(badMotion.test(css), false, "voice-control.css 禁止布局重排动画");
});

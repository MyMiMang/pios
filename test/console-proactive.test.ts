import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import { PROACTIVE_ACK_PREFIX, PROACTIVE_REMINDER_PREFIX } from "@pios/contracts";
import type {
  ConsoleSnapshot, InboxMessage, MessageId, ProactiveDeliveryView, ProactiveItemView,
  ProactivePolicyView,
} from "@pios/contracts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { createDemoPhase3 } from "../apps/console/src/api/demo-phase3.ts";
import { buildHostChatTimeline } from "../apps/console/src/api/host-projection-chat.ts";
import { isConsoleApiError } from "../apps/console/src/api/ipc-errors.ts";
import type { ChatItem, ConsoleProjection } from "../apps/console/src/api/types.ts";

interface CssMotionViolation {
  readonly file: string;
  readonly line: number;
  readonly context: string;
  readonly property: string;
  readonly snippet: string;
}

interface ProactiveRenderApi {
  readonly renderChatList: (chat: readonly ChatItem[]) => string;
  readonly renderProactiveSection: (params: {
    readonly items?: readonly ProactiveItemView[];
    readonly deliveries?: readonly ProactiveDeliveryView[];
    readonly policy?: ProactivePolicyView | null;
    readonly filter?: "active" | "all";
    readonly defaultFormOpen?: boolean;
    readonly defaultPolicyExpanded?: boolean;
    readonly defaultDeliveriesExpanded?: boolean;
    readonly legacyStub?: boolean;
  }) => string;
  readonly renderSettingsGeneral: (params: {
    readonly items: readonly ProactiveItemView[];
    readonly policy: ProactivePolicyView;
  }) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-proactive-harness.tsx";

const guardModuleUrl = new URL("../scripts/css-motion-guard.mjs", import.meta.url).href;
const { scanCssMotionViolations } = (await import(guardModuleUrl)) as {
  readonly scanCssMotionViolations: (cssText: string, file?: string) => readonly CssMotionViolation[];
};

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createDefaultDemoProjection } from "/src/api/demo-data.ts";
import { ChatMessageList } from "/src/components/ChatMessageList.tsx";
import { ProactiveRemindersSection } from "/src/components/ProactiveRemindersSection.tsx";
import { SettingsGeneralPanel } from "/src/components/SettingsGeneralPanel.tsx";

const noop = () => {};
const noopAsync = async () => false;

function makePhase3Stub({ items = [], deliveries = [], policy = null, filter = "active", legacyStub = false } = {}) {
  const base = {
    routines: [], routineBusyKey: null, refreshRoutines: async () => [],
    saveRoutine: async () => ({ ok: false, message: "" }), toggleRoutine: noopAsync,
    removeRoutine: noopAsync, runRoutineNow: noopAsync,
    voiceConfig: null, voiceBusyKey: null, speakingId: null, refreshVoiceConfig: async () => null,
    saveVoiceConfig: async () => ({ ok: false, message: "" }), speakText: noopAsync, stopAudio: noop,
    transcribeAudio: async () => null, extChannels: [], channelBusyKey: null,
    refreshExtChannels: async () => [], saveExtChannel: async () => ({ ok: false, message: "" }),
    removeExtChannel: noopAsync, testExtChannel: async () => null, sendExtChannelMessage: noopAsync,
    vaultEntries: [], vaultBusyKey: null, refreshVaultEntries: async () => [],
    saveVaultEntry: async () => ({ ok: false, message: "" }), removeVaultEntry: noopAsync,
    testVaultEntry: async () => null, evolutionEffects: [], reflectBusy: false,
    refreshEvolutionEffects: async () => [], runEvolutionReflect: async () => {},
    directTurns: [], directSendingKeys: new Set(), sendDirectRoleMessage: noopAsync,
  };
  if (legacyStub) return base;
  return {
    ...base,
    proactiveItems: items, proactiveFilter: filter, proactivePolicy: policy,
    proactiveDeliveries: deliveries, proactiveBusyKey: null,
    refreshProactive: async () => {}, refreshProactiveItems: async () => items,
    refreshProactivePolicy: async () => policy, refreshProactiveDeliveries: async () => deliveries,
    changeProactiveFilter: async () => {}, createProactiveItem: async () => ({ ok: false, message: "" }),
    rescheduleProactiveItem: async () => ({ ok: false, message: "" }),
    cancelProactiveItem: noopAsync, saveProactivePolicy: async () => ({ ok: false, message: "" }),
  };
}

export function renderChatList(chat) {
  const demo = createDefaultDemoProjection();
  return renderToStaticMarkup(createElement(ChatMessageList, {
    items: chat,
    streamedMessageIds: new Set(),
    isDemo: true,
    data: { ...demo, chat },
    channels: [],
    gmRoute: demo.snapshot.executive.profile.modelRoute,
    execRoleId: demo.snapshot.executive.id,
    roleNames: new Map(),
    toolTraces: [],
    voiceTtsEnabled: false,
    speakingId: null,
    voiceBusyKey: null,
    onSpeakText: noop,
    onCopyText: noopAsync,
    onQuoteText: noop,
    onContextMenuText: noop,
    onPeekSpecialist: noop,
    onGoFiles: noop,
    onPauseMission: noop,
    onResumeMission: noop,
    onCancelMission: noop,
    onSetReplyMission: noop,
    onConfirmEffects: noop,
    onRespondApproval: noop,
  }));
}

export function renderProactiveSection(params) {
  return renderToStaticMarkup(createElement(ProactiveRemindersSection, {
    phase3: makePhase3Stub(params),
    defaultFormOpen: params.defaultFormOpen,
    defaultPolicyExpanded: params.defaultPolicyExpanded,
    defaultDeliveriesExpanded: params.defaultDeliveriesExpanded,
  }));
}

export function renderSettingsGeneral({ items, policy }) {
  const demo = createDefaultDemoProjection();
  return renderToStaticMarkup(createElement(SettingsGeneralPanel, {
    isDemo: true,
    settings: demo.settings,
    toolPolicy: demo.toolPolicy,
    policySavingKey: null,
    permissions: {
      full: null,
      busy: false,
      unconfirmed: false,
      feedback: null,
      refresh: noopAsync,
      setFull: noopAsync,
      clearFeedback: noop,
    },
    piSettings: {
      workspaceDir: null,
      workspaceBusy: false,
      refreshWorkspaceDir: async () => null,
      saveWorkspaceDir: async () => ({ ok: false, message: "" }),
    },
    phase3: makePhase3Stub({ items, policy }),
    roleOptions: [],
    proxies: [],
    themePref: "dark",
    onSetTheme: noop,
    onToggleToolSwitch: noop,
    onNavigateTools: noop,
    onOpenExtChannels: noop,
  }));
}
`;

let vite: ViteDevServer | null = null;
let renderApi: ProactiveRenderApi | null = null;
let viteCacheDir: string | null = null;

before(async () => {
  viteCacheDir = mkdtempSync(join(tmpdir(), "pios-console-proactive-vite-"));
  vite = await createServer({
    root: consoleRoot,
    cacheDir: viteCacheDir,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-proactive-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  renderApi = (await vite.ssrLoadModule(virtualId)) as ProactiveRenderApi;
});

after(async () => {
  if (vite) {
    await vite.close();
    vite = null;
  }
  if (viteCacheDir) {
    rmSync(viteCacheDir, { recursive: true, force: true });
    viteCacheDir = null;
  }
});

function makeDemoPhase3Harness() {
  let state: ConsoleProjection = createDefaultDemoProjection();
  let seq = 1;
  const phase3 = createDemoPhase3({
    get: () => state,
    set: next => { state = next; },
    nextId: prefix => `${prefix}_${seq++}`,
  });
  return { phase3, getState: () => state };
}

test("1. buildHostChatTimeline projects proactive-ack and proactive-reminder messages with proactiveKind in chronological order", () => {
  const demo = createDefaultDemoProjection();
  const baseSnapshot = demo.snapshot;
  const segmentId = baseSnapshot.company.segmentId;
  const execVerId = baseSnapshot.executive.profileHead;
  const modelSnap = baseSnapshot.executive.profile.modelRoute;

  const userMsg: InboxMessage = {
    id: "msg-user-1" as MessageId,
    clientId: "cli-user-1",
    requestHash: "hash-user-1",
    segmentId,
    ephemeral: false,
    replyToId: null,
    targetMissionId: null,
    targetEpoch: null,
    executiveRoleVersionId: execVerId,
    executiveModelSnapshot: modelSnap,
    content: "记得明天下午3点提醒我交房租",
    attachments: [],
    createdAt: 1_760_000_000_000,
  };
  const ackMsg: InboxMessage = {
    id: "msg-ack-1" as MessageId,
    clientId: `${PROACTIVE_ACK_PREFIX}pro-1`,
    requestHash: "hash-ack-1",
    segmentId,
    ephemeral: false,
    replyToId: userMsg.id,
    targetMissionId: null,
    targetEpoch: null,
    executiveRoleVersionId: execVerId,
    executiveModelSnapshot: modelSnap,
    content: "记下了，明天 15:00 提醒你交房租。",
    attachments: [],
    createdAt: 1_760_000_001_000,
  };
  const reminderMsg: InboxMessage = {
    id: "msg-rem-1" as MessageId,
    clientId: `${PROACTIVE_REMINDER_PREFIX}pro-1`,
    requestHash: "hash-rem-1",
    segmentId,
    ephemeral: false,
    replyToId: null,
    targetMissionId: null,
    targetEpoch: null,
    executiveRoleVersionId: execVerId,
    executiveModelSnapshot: modelSnap,
    content: "到点啦，提醒你交下月房租，顺便核对水电费。",
    attachments: [],
    createdAt: 1_760_086_400_000,
  };

  const snapshot: ConsoleSnapshot = {
    ...baseSnapshot,
    messages: [userMsg, ackMsg, reminderMsg],
    running: [],
    missions: [],
  };

  const { chat } = buildHostChatTimeline({
    snapshot,
    catalog: [],
    artifactById: new Map(),
    approvals: [],
    unresolvedEffects: [],
    missionTrees: {},
    completedTrees: {},
    messageResults: {},
  });

  assert.equal(chat.length, 3);
  assert.equal(chat[0]?.role, "user");
  assert.equal(chat[0]?.proactiveKind, undefined);

  assert.equal(chat[1]?.role, "gm");
  assert.equal(chat[1]?.messageId, ackMsg.id);
  assert.equal(chat[1]?.proactiveKind, "ack");
  assert.equal(chat[1]?.isSystemNotice, true);
  assert.equal(chat[1]?.text, ackMsg.content);
  assert.equal(chat[1]?.createdAt, ackMsg.createdAt);

  assert.equal(chat[2]?.role, "gm");
  assert.equal(chat[2]?.messageId, reminderMsg.id);
  assert.equal(chat[2]?.proactiveKind, "reminder");
  assert.equal(chat[2]?.isSystemNotice, true);
  assert.equal(chat[2]?.text, reminderMsg.content);
  assert.equal(chat[2]?.createdAt, reminderMsg.createdAt);
  assert.ok((chat[1]?.createdAt ?? 0) < (chat[2]?.createdAt ?? 0));
});

test("2. createDemoPhase3 supports proactive CRUD, natural-language parsing, filters, rev conflict checks, policy & deliveries", async () => {
  const { phase3 } = makeDemoPhase3Harness();

  // Seeded defaults: 2 active demo reminders + default policy + 2 deliveries
  const initial = await phase3.listProactiveItems();
  assert.equal(initial.length, 2);
  assert.ok(initial.some(it => it.trigger.kind === "once"));
  assert.ok(initial.some(it => it.trigger.kind === "event" && it.trigger.eventKind === "mission.completed"));

  const initialDeliveries = await phase3.listProactiveDeliveries();
  assert.equal(initialDeliveries.length, 2);

  // Create via natural language ("30分钟后" and "明天下午3点")
  const beforeCreate = Date.now();
  const createdRel = await phase3.createProactiveItem({
    title: "回电话给设计师",
    body: "确认首页配色终稿",
    whenText: "30分钟后",
  });
  assert.equal(createdRel.status, "pending");
  assert.equal(createdRel.trigger.kind, "once");
  assert.ok(createdRel.nextFireAt !== null);
  assert.ok(createdRel.nextFireAt >= beforeCreate + 29 * 60_000 && createdRel.nextFireAt <= beforeCreate + 31 * 60_000);

  const createdAbs = await phase3.createProactiveItem({
    title: "交房租",
    body: "交房租",
    whenText: "明天下午3点",
  });
  assert.equal(createdAbs.trigger.kind, "once");
  assert.ok(createdAbs.nextFireAt !== null && createdAbs.nextFireAt > beforeCreate);
  const absDate = new Date(createdAbs.nextFireAt);
  assert.equal(absDate.getHours(), 15);
  assert.equal(absDate.getMinutes(), 0);

  // Create via project condition trigger (mission_idle)
  const createdCond = await phase3.createProactiveItem({
    title: "项目超时没动静提醒我",
    body: "超过90分钟没进展时主动问一下",
    trigger: { kind: "condition", conditionKind: "mission_idle", missionId: null, idleMinutes: 90 },
  });
  assert.equal(createdCond.trigger.kind, "condition");
  assert.equal(createdCond.nextFireAt, null);

  // Invalid natural language rejects with bad_request
  await assert.rejects(
    () => phase3.createProactiveItem({ title: "无效时间", body: "测试", whenText: "随便什么时候吧" }),
    (err: unknown) => isConsoleApiError(err) && err.code === "bad_request",
  );

  // Reschedule: updates nextFireAt, sets status="snoozed", increments rev, appends delivery
  const prevFireAt = createdRel.nextFireAt;
  const snoozed = await phase3.rescheduleProactiveItem({
    id: createdRel.id,
    expectedRev: createdRel.rev,
    whenText: "2小时后",
    reason: "改期至 2小时后",
  });
  assert.equal(snoozed.status, "snoozed");
  assert.equal(snoozed.rev, createdRel.rev + 1);
  assert.equal(snoozed.lastDecision, "reschedule");
  assert.ok(snoozed.nextFireAt !== null && prevFireAt !== null && snoozed.nextFireAt > prevFireAt);

  // Stale rev on reschedule throws conflict
  await assert.rejects(
    () => phase3.rescheduleProactiveItem({ id: createdRel.id, expectedRev: 1, whenText: "3小时后" }),
    (err: unknown) => isConsoleApiError(err) && err.code === "conflict",
  );

  // Deliveries filter by itemId & limit
  const itemDeliveries = await phase3.listProactiveDeliveries({ itemId: createdRel.id, limit: 5 });
  assert.equal(itemDeliveries.length, 1);
  assert.equal(itemDeliveries[0]?.action, "reschedule");

  // Cancel: stale rev throws conflict, correct rev sets status="cancelled" & nextFireAt=null
  await assert.rejects(
    () => phase3.cancelProactiveItem(createdRel.id, 1, "过期版本号"),
    (err: unknown) => isConsoleApiError(err) && err.code === "conflict",
  );
  const cancelled = await phase3.cancelProactiveItem(createdRel.id, snoozed.rev, "手动取消");
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.nextFireAt, null);
  assert.equal(cancelled.rev, snoozed.rev + 1);

  // Default list excludes cancelled; includeFinished includes cancelled
  const activeOnly = await phase3.listProactiveItems();
  assert.ok(!activeOnly.some(it => it.id === createdRel.id));
  const withHistory = await phase3.listProactiveItems({ includeFinished: true });
  assert.ok(withHistory.some(it => it.id === createdRel.id && it.status === "cancelled"));

  // Policy get/set with rev conflict & validation
  const policy0 = await phase3.getProactivePolicy();
  assert.equal(policy0.rev, 1);
  assert.equal(policy0.quietHoursEnabled, true);

  const policy1 = await phase3.setProactivePolicy(policy0.rev, {
    quietHoursEnabled: false,
    maxPerHour: 5,
    maxPerDay: 20,
    cooldownMinutes: 15,
  });
  assert.equal(policy1.rev, 2);
  assert.equal(policy1.quietHoursEnabled, false);
  assert.equal(policy1.maxPerHour, 5);
  assert.equal(policy1.cooldownMinutes, 15);

  await assert.rejects(
    () => phase3.setProactivePolicy(1, { maxPerHour: 2 }),
    (err: unknown) => isConsoleApiError(err) && err.code === "conflict",
  );
  await assert.rejects(
    () => phase3.setProactivePolicy(policy1.rev, { maxPerHour: 999 }),
    (err: unknown) => isConsoleApiError(err) && err.code === "bad_request",
  );
});

test("3. ChatMessageList and ProactiveRemindersSection render proactive badges, controls, disclosure panels and preserve RoutinesSection", async () => {
  assert.ok(renderApi, "SSR harness must be ready");

  // Chat stream presentation: reminder badge + ok ack + warn abort ack (and false-positive guard)
  const chatHtml = renderApi.renderChatList([
    {
      id: "ack-1",
      messageId: "msg-ack-1" as MessageId,
      role: "gm",
      time: "14:00",
      createdAt: 1_760_000_000_000,
      text: "记下了，明天 15:00 提醒你交房租。",
      isSystemNotice: true,
      proactiveKind: "ack",
    },
    {
      id: "ack-ok-with-keyword",
      messageId: "msg-ack-2" as MessageId,
      role: "gm",
      time: "14:05",
      createdAt: 1_760_000_300_000,
      text: "已设提醒：明天 09:00 提醒你排查登录失败问题",
      isSystemNotice: true,
      proactiveKind: "ack",
    },
    {
      id: "ack-ok-with-exec-fail-text",
      messageId: "msg-ack-2b" as MessageId,
      role: "gm",
      time: "14:06",
      createdAt: 1_760_000_360_000,
      text: "记下了，明天 09:00 提醒你：复盘昨晚执行失败。",
      isSystemNotice: true,
      proactiveKind: "ack",
    },
    {
      id: "ack-voice-abort",
      messageId: "msg-ack-3" as MessageId,
      role: "gm",
      time: "14:10",
      createdAt: 1_760_000_600_000,
      text: "剩余步骤未继续。无法监听真人键鼠让权信号，请检查辅助功能权限后重试。",
      isSystemNotice: true,
      proactiveKind: "ack",
    },
    {
      id: "ack-mixed-not-executed",
      messageId: "msg-ack-4" as MessageId,
      role: "gm",
      time: "14:11",
      createdAt: 1_760_000_660_000,
      text: "记下了，明天 09:00 提醒你：复盘。；本机动作未执行。",
      isSystemNotice: true,
      proactiveKind: "ack",
    },
    {
      id: "rem-1",
      messageId: "msg-rem-1" as MessageId,
      role: "gm",
      time: "15:00",
      createdAt: 1_760_086_400_000,
      text: "到点啦，提醒你交下月房租。",
      isSystemNotice: true,
      proactiveKind: "reminder",
    },
  ]);
  assert.match(chatHtml, /data-proactive-kind="ack"/);
  assert.match(chatHtml, /记下了，明天 15:00 提醒你交房租/);
  assert.match(
    chatHtml,
    /class="proactive-ack-row"[^>]*data-proactive-kind="ack"[^>]*data-proactive-tone="ok"[^>]*data-proactive-msg="msg-ack-2"[^>]*>.*?✓.*?排查登录失败问题/,
  );
  assert.match(
    chatHtml,
    /class="proactive-ack-row"[^>]*data-proactive-kind="ack"[^>]*data-proactive-tone="ok"[^>]*data-proactive-msg="msg-ack-2b"[^>]*>.*?✓.*?复盘昨晚执行失败/,
  );
  assert.match(
    chatHtml,
    /class="proactive-ack-row is-warn"[^>]*data-proactive-kind="ack"[^>]*data-proactive-tone="warn"[^>]*data-proactive-msg="msg-ack-3"/,
  );
  assert.match(
    chatHtml,
    /class="proactive-ack-row is-warn"[^>]*data-proactive-kind="ack"[^>]*data-proactive-tone="warn"[^>]*data-proactive-msg="msg-ack-4"/,
  );
  const abortSlice = chatHtml.slice(chatHtml.indexOf('data-proactive-msg="msg-ack-3"'), chatHtml.indexOf("剩余步骤未继续"));
  assert.ok(!abortSlice.includes("✓"), "语音中止回执绝不能渲染绿色对勾");
  assert.match(chatHtml, /data-proactive-kind="reminder"/);
  assert.match(chatHtml, /data-proactive-badge="reminder"/);
  assert.match(chatHtml, /主动提醒/);
  assert.match(chatHtml, /is-proactive-reminder-prose/);

  // ProactiveRemindersSection with demo items, form, policy & deliveries expanded
  const { phase3 } = makeDemoPhase3Harness();
  const items = await phase3.listProactiveItems();
  const policy = await phase3.getProactivePolicy();
  const deliveries = await phase3.listProactiveDeliveries();

  const sectionHtml = renderApi.renderProactiveSection({
    items,
    deliveries,
    policy,
    defaultFormOpen: true,
    defaultPolicyExpanded: true,
    defaultDeliveriesExpanded: true,
  });
  assert.match(sectionHtml, /data-settings-proactive="true"/);
  assert.match(sectionHtml, /待提醒/);
  assert.match(sectionHtml, /全部记录/);
  assert.match(sectionHtml, /交下月房租/);
  assert.match(sectionHtml, /项目结项后提醒我验收/);
  assert.match(sectionHtml, /按时间提醒/);
  assert.match(sectionHtml, /按项目事件提醒/);
  assert.match(sectionHtml, /防打扰与静默时段/);
  assert.match(sectionHtml, /开启静默时段/);
  assert.match(sectionHtml, /最近触发与判断记录/);
  assert.doesNotMatch(sectionHtml, /<select[\s>]/i);

  // Legacy stub compatibility (tests passing partial phase3 without proactive fields)
  const legacyHtml = renderApi.renderProactiveSection({ legacyStub: true });
  assert.match(legacyHtml, /data-settings-proactive="true"/);
  assert.match(legacyHtml, /data-proactive-empty="true"/);

  // SettingsGeneralPanel mounts ProactiveRemindersSection alongside existing RoutinesSection
  const generalHtml = renderApi.renderSettingsGeneral({ items, policy });
  assert.match(generalHtml, /data-settings-proactive="true"/);
  assert.match(generalHtml, /data-settings-routines="true"/);
  const proactivePos = generalHtml.indexOf("data-settings-proactive=\"true\"");
  const routinesPos = generalHtml.indexOf("data-settings-routines=\"true\"");
  assert.ok(proactivePos > 0 && routinesPos > proactivePos);
});

test("4. static guards: zero native <select>, zero dangerouslySetInnerHTML, zero layout-reflow CSS motion, and <= 600 lines", () => {
  const sectionPath = join(repoRoot, "apps/console/src/components/ProactiveRemindersSection.tsx");
  const cssPath = join(repoRoot, "apps/console/src/styles/proactive.css");
  const actionsPath = join(repoRoot, "apps/console/src/state/useProactiveActions.ts");
  const clientPath = join(repoRoot, "apps/console/src/api/client.ts");

  const sectionSrc = readFileSync(sectionPath, "utf8");
  const cssSrc = readFileSync(cssPath, "utf8");
  const actionsSrc = readFileSync(actionsPath, "utf8");
  const clientSrc = readFileSync(clientPath, "utf8");

  const lineCount = (s: string) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  assert.ok(lineCount(sectionSrc) <= 600, `ProactiveRemindersSection.tsx exceeds 600 lines: ${lineCount(sectionSrc)}`);
  assert.ok(lineCount(cssSrc) <= 600, `proactive.css exceeds 600 lines: ${lineCount(cssSrc)}`);
  assert.ok(lineCount(actionsSrc) <= 600, `useProactiveActions.ts exceeds 600 lines: ${lineCount(actionsSrc)}`);
  assert.ok(lineCount(clientSrc) <= 600, `client.ts exceeds 600 lines: ${lineCount(clientSrc)}`);

  assert.doesNotMatch(sectionSrc, /<select[\s>]/i, "native <select> is forbidden");
  assert.doesNotMatch(sectionSrc, /dangerouslySetInnerHTML/, "dangerouslySetInnerHTML is forbidden");
  assert.doesNotMatch(sectionSrc, /\bany\b/, "explicit any is forbidden");

  const violations = scanCssMotionViolations(cssSrc, "apps/console/src/styles/proactive.css");
  assert.deepEqual(violations, [], `CSS layout-reflow motion violations: ${JSON.stringify(violations)}`);

  // Ensure token-driven dual theme (no raw hex/rgb colors hardcoded in proactive.css)
  assert.doesNotMatch(cssSrc, /#[0-9a-fA-F]{3,8}\b/, "proactive.css must use design tokens instead of raw hex colors");
  assert.doesNotMatch(cssSrc, /\brgba?\(/i, "proactive.css must use design tokens instead of raw rgb/rgba colors");
});

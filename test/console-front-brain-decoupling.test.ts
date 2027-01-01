import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ConsoleSnapshot, Id, InboxMessage, MessageId, MissionId, ModelPick, ModelReceipt, Run, RunId,
  SegmentId,
} from "@pios/contracts";
import {
  isInternalHandoffClientId, mergeAgentChatTurns,
} from "../apps/console/src/api/agent-chat-merge.ts";
import { CHANNEL_CATALOG } from "../apps/console/src/api/catalog.ts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { emptyHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import {
  buildHostChatTimeline, isInternalHandoffMessage, resolveExecutiveChatLaneState,
  stripLegacySupplementContext,
} from "../apps/console/src/api/host-projection-chat.ts";
import type { ConsoleProjection, StreamDraft } from "../apps/console/src/api/types.ts";

interface DecouplingHarnessApi {
  readonly renderChatView: (opts: {
    readonly data: ConsoleProjection;
    readonly activeStreams?: readonly StreamDraft[];
  }) => string;
  readonly clickBrainPill: () => number;
  readonly renderSidebar: (opts: {
    readonly data: ConsoleProjection;
    readonly activeStreams?: readonly StreamDraft[];
    readonly brainRunning?: boolean;
  }) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-front-brain-decoupling-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { BrainBackgroundPill, ChatView } from "/src/components/ChatView.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";

const noop = () => {};
const noopAsync = async () => false;

const piSessionStub = {
  segments: [],
  segmentsLoading: false,
  segmentBusy: false,
  runControlBusy: false,
  chatApprovals: [],
  approvalBusyId: null,
  refreshSegments: async () => [],
  selectSegment: noopAsync,
  createSegment: noopAsync,
  renameSegment: noopAsync,
  removeSegment: noopAsync,
  steerActiveRun: noopAsync,
  followUpActiveRun: noopAsync,
  abortActiveRun: noopAsync,
  refreshChatApprovals: async () => [],
  respondChatApproval: noopAsync,
  diffArtifact: async () => null,
};

const phase3Stub = {
  routines: [],
  routinesLoading: false,
  routineBusyKey: null,
  voiceConfig: null,
  voiceBusyKey: null,
  speakingId: null,
  directTurns: [],
  directBusyRoleId: null,
  lastError: null,
  refreshRoutines: async () => [],
  createRoutine: noopAsync,
  updateRoutine: noopAsync,
  deleteRoutine: noopAsync,
  runRoutineNow: noopAsync,
  refreshVoice: async () => null,
  saveVoice: noopAsync,
  transcribeAudio: async () => null,
  speakText: async () => {},
  stopSpeaking: noop,
  sendDirectToRole: noopAsync,
  clearDirectError: noop,
};

export const renderChatView = ({ data, activeStreams = [] }) =>
  renderToStaticMarkup(createElement(ChatView, {
    isDemo: false,
    data,
    onOpenDesktop: noop,
    activeStreams,
    piSession: piSessionStub,
    phase3: phase3Stub,
    channels: CHANNEL_CATALOG,
    prompts: [],
    replyMissionId: null,
    importBusyKey: null,
    onSelectExecutiveModel: noop,
    onSend: noopAsync,
    onImportLocalFile: async () => null,
    onRemoveImport: noopAsync,
    onPreviewImport: noop,
    onTurnTopic: noop,
    onPauseMission: noop,
    onResumeMission: noop,
    onCancelMission: noop,
    onConfirmEffects: noop,
    onRespondApproval: noop,
    onPeekSpecialist: noop,
    onGoFiles: noop,
    onSetReplyMission: noop,
    onOpenModelSettings: noop,
    onOpenBrain: noop,
    onShowToast: noop,
  }));

export const clickBrainPill = () => {
  let hits = 0;
  const tree = BrainBackgroundPill({ onOpenBrain: () => { hits += 1; } });
  const btn = tree.props.children;
  btn.props.onClick();
  return hits;
};

export const renderSidebar = ({ data, activeStreams = [], brainRunning }) =>
  renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true,
    data,
    cliStatus: null,
    channels: CHANNEL_CATALOG,
    piSession: piSessionStub,
    workProgress: [],
    dismissedWorkKeys: new Set(),
    activeStreams,
    brainRunning,
    activeTabId: "chat:main",
    resolvedTheme: "dark",
    pendingCount: 0,
    routinesCount: 0,
    pendingLearnCount: 0,
    onSelectMain: noop,
    onSelectBrain: noop,
    onSelectRole: noop,
    onOpenPending: noop,
    onOpenAutomation: noop,
    onOpenGrowth: noop,
    onOpenFiles: noop,
    onOpenCreateDept: noop,
    onCancelAsyncTask: async () => {},
    onToggleTheme: noop,
    onOpenSettings: noop,
    onRefreshQuota: noop,
  }));
`;

let server: ViteDevServer;
let harness: DecouplingHarnessApi;

const DEFAULT_MODEL: ModelPick = {
  provider: "antigravity",
  model: "gemini-3-flash",
  thinking: "medium",
  fast: false,
};

const BASE_SNAP = emptyHostSnapshot();

function makeReceipt(): ModelReceipt {
  return {
    route: {
      selected: DEFAULT_MODEL,
      sent: DEFAULT_MODEL,
      transport: "demo",
      providerReportedModel: DEFAULT_MODEL.model,
      fast: { requested: false, dispatched: false, observed: "standard" },
      accountScope: "acct-demo" as Id<"profile">,
      accountGeneration: 1,
      endpointRef: "ep-demo" as Id<"endpoint">,
    },
    usage: { inputTokens: 120, outputTokens: 80 },
    calls: 1,
    observations: [],
  };
}

function makeMessage(overrides: Partial<InboxMessage> & { readonly id: MessageId; readonly content: string }): InboxMessage {
  return {
    id: overrides.id,
    clientId: overrides.clientId ?? `client-${overrides.id}`,
    requestHash: overrides.requestHash ?? `hash-${overrides.id}`,
    segmentId: overrides.segmentId ?? ("seg-main" as SegmentId),
    ephemeral: overrides.ephemeral ?? false,
    replyToId: overrides.replyToId ?? null,
    targetMissionId: overrides.targetMissionId ?? null,
    targetEpoch: overrides.targetEpoch ?? null,
    executiveRoleVersionId: overrides.executiveRoleVersionId ?? BASE_SNAP.executive.profileHead,
    executiveModelSnapshot: overrides.executiveModelSnapshot ?? DEFAULT_MODEL,
    content: overrides.content,
    attachments: overrides.attachments ?? [],
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
    ...(overrides.chatLane ? { chatLane: overrides.chatLane } : {}),
  };
}

function makeRun(overrides: Partial<Run> & { readonly id: RunId; readonly roleId: ConsoleSnapshot["executive"]["id"] }): Run {
  return {
    id: overrides.id,
    target: overrides.target ?? { kind: "chat", messageId: "msg-1" as MessageId },
    targetRev: overrides.targetRev ?? 1,
    missionId: overrides.missionId ?? null,
    missionEpoch: overrides.missionEpoch ?? null,
    roleId: overrides.roleId,
    roleVersionId: overrides.roleVersionId ?? BASE_SNAP.executive.profileHead,
    attempt: overrides.attempt ?? 1,
    execSessionId: overrides.execSessionId ?? ("sess-1" as Id<"session">),
    workspace: overrides.workspace ?? ("ws-1" as Id<"workspace">),
    modelSnapshot: overrides.modelSnapshot ?? DEFAULT_MODEL,
    state: overrides.state ?? "running",
    checkpoint: overrides.checkpoint ?? null,
    pendingUnknownEffects: overrides.pendingUnknownEffects ?? [],
    reconciliation: overrides.reconciliation ?? null,
    failureKey: overrides.failureKey ?? null,
    consecutiveFailures: overrides.consecutiveFailures ?? 0,
    createdAt: overrides.createdAt ?? 1_700_000_001_000,
  };
}

function makeProjectionWithSnapshot(patch: Partial<ConsoleSnapshot>): ConsoleProjection {
  const base = createDefaultDemoProjection();
  const baseSnap = emptyHostSnapshot();
  const snapshot: ConsoleSnapshot = {
    ...baseSnap,
    company: { ...baseSnap.company, segmentId: "seg-main" as SegmentId },
    ...patch,
  };
  return { ...base, snapshot, chat: [] };
}

before(async () => {
  server = await createServer({
    root: consoleRoot,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-front-brain-decoupling-harness",
      resolveId(id) {
        return id === virtualId ? virtualId : null;
      },
      load(id) {
        return id === virtualId ? harnessSource : null;
      },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as DecouplingHarnessApi;
});

after(async () => {
  await server?.close();
});

test("A1: brain background stream & brain chat run never lock main ChatView composer and show clickable pill", () => {
  const execId = emptyHostSnapshot().executive.id;
  const brainMsgId = "msg-brain-1" as MessageId;
  const brainRunId = "run-brain-1" as RunId;
  const brainMsg = makeMessage({
    id: brainMsgId,
    clientId: "brain-escalate-001",
    content: "深度梳理全局多账号架构方案",
    chatLane: "brain",
  });
  const brainRun = makeRun({
    id: brainRunId,
    roleId: execId,
    target: { kind: "chat", messageId: brainMsgId },
    state: "running",
  });
  const brainStream: StreamDraft = {
    key: `${brainRunId}:1`,
    runId: brainRunId,
    attempt: 1,
    messageId: brainMsgId,
    missionId: null,
    roleId: execId,
    segmentId: "seg-main" as SegmentId,
    chatLane: "brain",
    text: "正在推演方案一与方案二…",
  };

  const proj = makeProjectionWithSnapshot({
    messages: [brainMsg],
    running: [brainRun],
  });

  const laneState = resolveExecutiveChatLaneState({
    snapshot: proj.snapshot,
    activeStreams: [brainStream],
  });
  assert.equal(laneState.activeChatRunId, null);
  assert.equal(laneState.brainRunning, true);
  assert.equal(laneState.frontStreams.length, 0);
  assert.equal(laneState.brainStreams.length, 1);

  const html = harness.renderChatView({ data: proj, activeStreams: [brainStream] });
  assert.doesNotMatch(html, /id="btn-run-abort"/);
  assert.doesNotMatch(html, /composer-run-hint/);
  assert.match(html, /id="btn-send"/);
  assert.match(html, /data-brain-background-pill="true"/);
  assert.match(html, /orca-dot-pulse/);
  assert.match(html, /正在深度思考中 · 可切直聊查看/);

  // Clicking the pill triggers onOpenBrain
  assert.equal(harness.clickBrainPill(), 1);

  // Mission run on executive also keeps front composer unlocked and shows background brain pill
  const missionProj = makeProjectionWithSnapshot({
    running: [makeRun({
      id: "run-mission-1" as RunId,
      missionId: "mission-1" as MissionId,
      roleId: execId,
      target: { kind: "mission", missionId: "mission-1" as MissionId },
      state: "running",
    })],
  });
  const missionLane = resolveExecutiveChatLaneState({ snapshot: missionProj.snapshot, activeStreams: [] });
  assert.equal(missionLane.activeChatRunId, null);
  assert.equal(missionLane.brainRunning, true);
  const missionHtml = harness.renderChatView({ data: missionProj });
  assert.doesNotMatch(missionHtml, /id="btn-run-abort"/);
  assert.match(missionHtml, /data-brain-background-pill="true"/);

  // Verify App.tsx wires onOpenBrain and activeStreams into ChatView and OrcaSidebar
  const appSource = readFileSync(join(repoRoot, "apps/console/src/App.tsx"), "utf8");
  assert.match(appSource, /onOpenBrain=\{openBrainTab\}/);
  assert.match(appSource, /activeStreams=\{app\.activeStreams\}/);
});

test("A1: activeChatRunId binds only to front lane runs and stays independent during concurrent brain work", () => {
  const execId = emptyHostSnapshot().executive.id;
  const frontMsgId = "msg-front-1" as MessageId;
  const frontRunId = "run-front-1" as RunId;
  const brainMsgId = "msg-brain-2" as MessageId;
  const brainRunId = "run-brain-2" as RunId;

  const frontOnlyProj = makeProjectionWithSnapshot({
    messages: [makeMessage({ id: frontMsgId, content: "帮我看下今天排期", chatLane: "front" })],
    running: [makeRun({ id: frontRunId, roleId: execId, target: { kind: "chat", messageId: frontMsgId } })],
  });

  const frontState = resolveExecutiveChatLaneState({ snapshot: frontOnlyProj.snapshot, activeStreams: [] });
  assert.equal(frontState.activeChatRunId, frontRunId);
  assert.equal(frontState.brainRunning, false);

  const frontHtml = harness.renderChatView({ data: frontOnlyProj });
  assert.match(frontHtml, /id="btn-run-abort"/);
  assert.match(frontHtml, /composer-run-hint/);
  assert.doesNotMatch(frontHtml, /id="btn-send"/);
  assert.doesNotMatch(frontHtml, /data-brain-background-pill="true"/);

  // Legacy front message without explicit chatLane also binds activeChatRunId
  const legacyFrontProj = makeProjectionWithSnapshot({
    messages: [makeMessage({ id: frontMsgId, content: "普通前台消息" })],
    running: [makeRun({ id: frontRunId, roleId: execId, target: { kind: "chat", messageId: frontMsgId } })],
  });
  assert.equal(
    resolveExecutiveChatLaneState({ snapshot: legacyFrontProj.snapshot, activeStreams: [] }).activeChatRunId,
    frontRunId,
  );

  // Concurrent front + brain: activeChatRunId points to frontRunId, brain pill also shown
  const bothProj = makeProjectionWithSnapshot({
    messages: [
      makeMessage({ id: brainMsgId, clientId: "brain-supplement-9", content: "追加要求", chatLane: "brain" }),
      makeMessage({ id: frontMsgId, content: "再问前台一个问题", chatLane: "front" }),
    ],
    running: [
      makeRun({ id: brainRunId, roleId: execId, target: { kind: "chat", messageId: brainMsgId } }),
      makeRun({ id: frontRunId, roleId: execId, target: { kind: "chat", messageId: frontMsgId } }),
    ],
  });
  const bothState = resolveExecutiveChatLaneState({ snapshot: bothProj.snapshot, activeStreams: [] });
  assert.equal(bothState.activeChatRunId, frontRunId);
  assert.equal(bothState.brainRunning, true);
  const bothHtml = harness.renderChatView({ data: bothProj });
  assert.match(bothHtml, /id="btn-run-abort"/);
  assert.match(bothHtml, /data-brain-background-pill="true"/);
});

test("A1: OrcaSidebar shows breathing pulse dot only when brain is running in background", () => {
  const execId = emptyHostSnapshot().executive.id;
  const idleProj = makeProjectionWithSnapshot({});
  const idleHtml = harness.renderSidebar({ data: idleProj });
  assert.doesNotMatch(idleHtml, /data-brain-sidebar-active="true"/);

  // Front running only should not light up brain sidebar dot
  const frontOnlyProj = makeProjectionWithSnapshot({
    messages: [makeMessage({ id: "msg-f" as MessageId, content: "前台提问", chatLane: "front" })],
    running: [makeRun({ id: "run-f" as RunId, roleId: execId, target: { kind: "chat", messageId: "msg-f" as MessageId } })],
  });
  const frontOnlyHtml = harness.renderSidebar({ data: frontOnlyProj });
  assert.doesNotMatch(frontOnlyHtml, /data-brain-sidebar-active="true"/);

  // Brain stream active lights up sidebar pulse dot
  const brainStream: StreamDraft = {
    key: "run-b:1",
    runId: "run-b" as RunId,
    attempt: 1,
    messageId: "msg-b" as MessageId,
    missionId: null,
    roleId: execId,
    chatLane: "brain",
    text: "深度分析中…",
  };
  const activeStreamHtml = harness.renderSidebar({ data: idleProj, activeStreams: [brainStream] });
  assert.match(activeStreamHtml, /data-brain-sidebar-active="true"/);
  assert.match(activeStreamHtml, /orca-dot-pulse/);

  // Brain run in snapshot.running lights up sidebar pulse dot even without streams
  const runningBrainProj = makeProjectionWithSnapshot({
    messages: [makeMessage({ id: "msg-b2" as MessageId, content: "规划方案", chatLane: "brain" })],
    running: [makeRun({ id: "run-b2" as RunId, roleId: execId, target: { kind: "chat", messageId: "msg-b2" as MessageId } })],
  });
  const runningBrainHtml = harness.renderSidebar({ data: runningBrainProj });
  assert.match(runningBrainHtml, /data-brain-sidebar-active="true"/);
});

test("A2: stripLegacySupplementContext & internal brain-supplement-* filtering purify chat timelines", () => {
  const polluted = "把图标也顺手微调一下\n\n补充上下文（上一条尚未回答）：老板先问了配色方案，随后补充此条。";
  assert.equal(stripLegacySupplementContext(polluted), "把图标也顺手微调一下");

  const pollutedCrlf = "先别动后端\r\n补充上下文（上一条尚未回答）：上一条正在查额度";
  assert.equal(stripLegacySupplementContext(pollutedCrlf), "先别动后端");

  const clean = "正常消息不受影响";
  assert.equal(stripLegacySupplementContext(clean), clean);

  const emptyAfterStrip = "\n\n补充上下文（上一条尚未回答）：仅有拼接段落";
  assert.equal(stripLegacySupplementContext(emptyAfterStrip), emptyAfterStrip);

  assert.equal(isInternalHandoffMessage("brain-supplement-abc"), true);
  assert.equal(isInternalHandoffClientId("brain-supplement-abc"), true);
  assert.equal(isInternalHandoffMessage("brain-escalate-1"), true);
  assert.equal(isInternalHandoffMessage("user-msg-1"), false);

  const baseSnap = emptyHostSnapshot();
  const userMsgId = "msg-legacy-1" as MessageId;
  const suppMsgId = "msg-brain-supp-1" as MessageId;
  const snapshot: ConsoleSnapshot = {
    ...baseSnap,
    messages: [
      makeMessage({
        id: userMsgId,
        clientId: "user-1",
        content: polluted,
        chatLane: "front",
        createdAt: 1_700_000_010_000,
      }),
      makeMessage({
        id: suppMsgId,
        clientId: "brain-supplement-001",
        content: "[静默转交补充] 记得附带深色模式核验",
        chatLane: "brain",
        createdAt: 1_700_000_020_000,
      }),
    ],
    replies: [
      {
        runId: "run-supp-reply" as RunId,
        messageId: suppMsgId,
        missionId: null,
        text: "收到补充，已纳入深色模式核验。",
        receipt: makeReceipt(),
        createdAt: 1_700_000_025_000,
      },
    ],
  };

  const { chat } = buildHostChatTimeline({
    snapshot,
    catalog: CHANNEL_CATALOG,
    artifactById: new Map(),
    approvals: [],
    unresolvedEffects: [],
    missionTrees: {},
    completedTrees: {},
    messageResults: {},
  });

  const userBubbles = chat.filter(c => c.role === "user");
  assert.equal(userBubbles.length, 1);
  assert.equal(userBubbles[0]?.text, "把图标也顺手微调一下");
  assert.ok(!userBubbles[0]?.text.includes("补充上下文（上一条尚未回答）"));

  // Brain reply for brain-supplement-* is preserved without rendering a fake user bubble
  const gmReplies = chat.filter(c => c.role === "gm");
  assert.equal(gmReplies.length, 1);
  assert.equal(gmReplies[0]?.text, "收到补充，已纳入深色模式核验。");

  // mergeAgentChatTurns hides user bubble for brain-supplement-* and strips legacy context in brain/role views
  const brainTurns = mergeAgentChatTurns({
    mode: "brain",
    role: snapshot.executive,
    snapshot,
    history: [
      {
        message: makeMessage({
          id: "msg-brain-hist" as MessageId,
          clientId: "user-brain-1",
          content: "帮我拆解里程碑\n\n补充上下文（上一条尚未回答）：旧版硬拼内容",
          chatLane: "brain",
          createdAt: 1_700_000_005_000,
        }),
        result: { runs: [], outputs: [] },
      },
    ],
    streams: [],
    directTurns: [
      {
        id: "direct-1",
        roleId: snapshot.executive.id,
        chatLane: "brain",
        messageId: null,
        prompt: "直发指令\n补充上下文（上一条尚未回答）：旧拼接",
        reply: "已收到",
        createdAt: 1_700_000_030_000,
        pending: false,
      },
    ],
  });

  const histTurn = brainTurns.find(t => t.messageId === "msg-brain-hist");
  assert.equal(histTurn?.prompt, "帮我拆解里程碑");
  assert.equal(histTurn?.hideUserBubble, undefined);

  const suppTurn = brainTurns.find(t => t.messageId === suppMsgId);
  assert.equal(suppTurn?.hideUserBubble, true);
  assert.equal(suppTurn?.reply, "收到补充，已纳入深色模式核验。");

  const directTurn = brainTurns.find(t => t.key === "direct-1");
  assert.equal(directTurn?.prompt, "直发指令");
});

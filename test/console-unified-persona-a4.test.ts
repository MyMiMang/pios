import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ChatApprovalCard, ConsoleSnapshot, DepartmentId, DepartmentView, Id, InboxMessage, MessageId,
  ModelPick, ModelReceipt, RoleId, RoleView, Run, RunId, VersionId,
} from "@pios/contracts";
import { mergeAgentChatTurns } from "../apps/console/src/api/agent-chat-merge.ts";
import { CHANNEL_CATALOG } from "../apps/console/src/api/catalog.ts";
import {
  filterDirectChatApprovals, filterMainChatApprovals, resolveChatApprovalOwner,
} from "../apps/console/src/api/chat-approvals-filter.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import {
  buildHostChatTimeline, resolveExecutiveChatLaneState,
} from "../apps/console/src/api/host-projection-chat.ts";
import type { ChatItem, ConsoleProjection, StreamDraft, ToolTraceEntry } from "../apps/console/src/api/types.ts";
import {
  DIRECT_BRAIN_AUTHOR, isEscalatedMainBrainClientId, MAIN_CHAT_UNIFIED_AUTHOR,
  resolveMainChatPersona, sanitizePublicAssistantText,
} from "../apps/console/src/api/unified-persona.ts";
import {
  createInitialAlertTracker, evaluateDesktopAlerts, resolveLatestReply,
} from "../apps/console/src/state/useDesktopAlerts.ts";

interface UnifiedPersonaHarnessApi {
  readonly renderChatView: (opts: {
    readonly data: ConsoleProjection;
    readonly activeStreams?: readonly StreamDraft[];
    readonly toolTraces?: readonly ToolTraceEntry[];
    readonly chatApprovals?: readonly ChatApprovalCard[];
    readonly theme?: "light" | "dark";
  }) => string;
  readonly clickBrainPill: () => number;
  readonly renderStreamingCard: (draft: StreamDraft, unifiedPersona?: boolean) => string;
  readonly inspectMessageRowCallbacks: (item: ChatItem, proj: ConsoleProjection) => {
    readonly copied: string[];
    readonly quoted: Array<{ readonly author: string; readonly text: string }>;
    readonly spoken: Array<{ readonly text: string; readonly id: string }>;
    readonly contextMenus: Array<{ readonly author: string; readonly text: string }>;
  };
  readonly renderSidebar: (opts: { readonly data: ConsoleProjection; readonly activeStreams?: readonly StreamDraft[] }) => string;
  readonly renderAgentTab: (opts: {
    readonly mode: "brain" | "role";
    readonly data: ConsoleProjection;
    readonly dept?: DepartmentView;
    readonly chatApprovals?: readonly ChatApprovalCard[];
  }) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-unified-persona-a4-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { AgentTabPane } from "/src/components/AgentTabPane.tsx";
import { StreamingReplyCard } from "/src/components/ChatCards.tsx";
import { ChatMessageList } from "/src/components/ChatMessageList.tsx";
import { BrainBackgroundPill, ChatView } from "/src/components/ChatView.tsx";
import { OrcaSidebar } from "/src/components/OrcaSidebar.tsx";

const noop = () => {};
const noopAsync = async () => false;
const makePiSession = (chatApprovals = []) => ({
  segments: [], segmentsLoading: false, segmentBusy: false, runControlBusy: false,
  chatApprovals, approvalBusyId: null, refreshSegments: async () => [], selectSegment: noopAsync,
  createSegment: noopAsync, renameSegment: noopAsync, removeSegment: noopAsync,
  steerActiveRun: noopAsync, followUpActiveRun: noopAsync, abortActiveRun: noopAsync,
  refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
});
const phase3Stub = {
  routines: [], routinesLoading: false, routineBusyKey: null, voiceConfig: null,
  voiceBusyKey: null, speakingId: null, directTurns: [], directBusyRoleId: null, lastError: null,
  refreshRoutines: async () => [], createRoutine: noopAsync, toggleRoutine: noopAsync,
  removeRoutine: noopAsync, runRoutineNow: noopAsync, refreshVoice: async () => null,
  saveVoiceConfig: noopAsync, speakText: async () => {}, stopSpeaking: noop,
  sendDirectRoleMessage: noopAsync, retryDirectMessage: noopAsync,
  restoreDirectMessage: noop, dismissDirectMessage: noop,
};
const coordinationStub = {
  chatRoutes: null, toolTraces: [], workProgress: [], diagnoses: [],
  refreshChatRoutes: async () => null, saveChatRoutes: noopAsync, loadAgentHistory: async () => [],
  refreshToolTraces: async () => [], refreshWorkProgress: async () => [],
  cancelAsyncTask: async () => {}, refreshDiagnoses: async () => [], reviewDiagnosis: noopAsync,
};
const permissionsStub = {
  fullAccess: { enabled: false, active: false, state: "off" },
  busy: false, toggleFullAccess: noopAsync, refresh: async () => null,
};

export function renderChatView({ data, activeStreams = [], toolTraces = [], chatApprovals = [], theme = "dark" }) {
  const el = createElement(ChatView, {
    isDemo: false, onOpenDesktop: noop, data, activeStreams, toolTraces,
    piSession: makePiSession(chatApprovals), phase3: phase3Stub, channels: CHANNEL_CATALOG,
    prompts: [], replyMissionId: null, importBusyKey: null,
    onSelectExecutiveModel: noop, onSend: noopAsync, onImportLocalFile: async () => null,
    onRemoveImport: noopAsync, onPreviewImport: noop, onTurnTopic: noop,
    onPauseMission: noop, onResumeMission: noop, onCancelMission: noop,
    onConfirmEffects: noop, onRespondApproval: noop, onPeekSpecialist: noop,
    onGoFiles: noop, onSetReplyMission: noop, onOpenModelSettings: noop,
    onOpenBrain: noop, onShowToast: noop,
  });
  return renderToStaticMarkup(createElement("div", { "data-theme": theme }, el));
}

export function clickBrainPill() {
  let clicks = 0;
  const el = BrainBackgroundPill({ onOpenBrain: () => { clicks += 1; } });
  el.props.children.props.onClick();
  return clicks;
}

export function renderStreamingCard(draft, unifiedPersona) {
  return renderToStaticMarkup(createElement(StreamingReplyCard, {
    draft, ...(unifiedPersona === undefined ? {} : { unifiedPersona }),
  }));
}

function walkJsx(node, visit) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const c of node) walkJsx(c, visit); return; }
  if ("props" in node) {
    visit(node);
    walkJsx(node.props?.children, visit);
    walkJsx(node.props?.extra, visit);
    walkJsx(node.props?.trailing, visit);
  }
}

export function inspectMessageRowCallbacks(item, proj) {
  const copied = [], quoted = [], spoken = [], contextMenus = [];
  let gmRowEl = null;
  let renderedRow = null;
  renderToStaticMarkup(createElement(() => {
    const tree = ChatMessageList.type({
      items: [item], streamedMessageIds: new Set(), isDemo: false, data: proj,
      channels: CHANNEL_CATALOG, gmRoute: proj.snapshot.executive.profile.modelRoute,
      execRoleId: proj.snapshot.executive.id, roleNames: new Map(), toolTraces: [],
      voiceTtsEnabled: true, speakingId: null, voiceBusyKey: null,
      onSpeakText: (text, id) => { spoken.push({ text, id }); },
      onCopyText: async (text) => { copied.push(text); return true; },
      onQuoteText: (author, text) => { quoted.push({ author, text }); },
      onContextMenuText: (_e, author, text) => { contextMenus.push({ author, text }); },
      onPeekSpecialist: noop, onGoFiles: noop, onPauseMission: noop,
      onResumeMission: noop, onCancelMission: noop, onSetReplyMission: noop,
      onConfirmEffects: noop, onRespondApproval: noop,
    });
    gmRowEl = tree.props.children[0];
    return null;
  }));
  renderToStaticMarkup(createElement(() => {
    renderedRow = gmRowEl.type.type(gmRowEl.props);
    return null;
  }));
  walkJsx(renderedRow, node => {
    if (node.props?.onContextMenu && String(node.props?.className ?? "").includes("msg-gm-prose")) {
      node.props.onContextMenu({ preventDefault: noop, stopPropagation: noop });
    }
    if (node.props?.onCopy && node.props?.onQuote) { node.props.onCopy(); node.props.onQuote(); }
    if (node.props?.["data-speak-msg"] && node.props?.onClick) node.props.onClick();
  });
  return { copied, quoted, spoken, contextMenus };
}

export function renderSidebar({ data, activeStreams = [] }) {
  return renderToStaticMarkup(createElement(OrcaSidebar, {
    open: true, data, cliStatus: null, channels: CHANNEL_CATALOG, piSession: makePiSession(),
    workProgress: [], dismissedWorkKeys: new Set(), activeStreams, activeTabId: "chat:main",
    resolvedTheme: "dark", pendingCount: 0, routinesCount: 0, pendingLearnCount: 0,
    onSelectMain: noop, onSelectBrain: noop, onSelectRole: noop, onOpenPending: noop,
    onOpenAutomation: noop, onOpenGrowth: noop, onOpenFiles: noop, onOpenCreateDept: noop,
    onCancelAsyncTask: async () => {}, onToggleTheme: noop, onOpenSettings: noop,
  }));
}

export function renderAgentTab({ mode, data, dept, chatApprovals = [] }) {
  return renderToStaticMarkup(createElement(AgentTabPane, {
    mode, data, activeRoleEntry: dept ? { dept, role: dept.head } : null,
    brainPick: { provider: "api", model: "claude-opus-4-6", thinking: "high", fast: false },
    brainModelLabel: "Opus 4.6",
    channels: CHANNEL_CATALOG, activeStreams: [], toolTraces: [],
    coordination: coordinationStub, piSession: makePiSession(chatApprovals),
    permissions: permissionsStub, phase3: phase3Stub,
    workspaceDir: null, departmentWorkspaces: {},
    onOpenModelSettings: noop, onOpenRoleConfig: noop, onOpenTeamPlan: noop,
    onSelectRole: noop, onGoFiles: noop, onImportLocalFile: async () => null,
    onRemoveImport: noopAsync, onShowToast: noop, onMessageContextMenu: noop,
  }));
}
`;

const SAMPLE_MODEL: ModelPick = { provider: "api", model: "claude-opus-4-6", thinking: "high", fast: false };

function makeReceipt(): ModelReceipt {
  return {
    route: {
      selected: SAMPLE_MODEL, sent: SAMPLE_MODEL, transport: "host",
      providerReportedModel: "claude-opus-4-6",
      fast: { requested: false, dispatched: false, observed: "standard" },
      accountScope: "acc-1" as Id<"profile">, accountGeneration: 1, endpointRef: "ep-1" as Id<"endpoint">,
    },
    usage: { inputTokens: 600, outputTokens: 200 }, calls: 1, observations: [],
  };
}

function makeMessage(overrides: Partial<InboxMessage> & { readonly id: MessageId; readonly content: string }): InboxMessage {
  const base = emptyHostSnapshot();
  return {
    clientId: `client-${overrides.id}`, requestHash: `hash-${overrides.id}`,
    segmentId: base.company.segmentId, ephemeral: false, replyToId: null,
    targetMissionId: null, targetEpoch: null, executiveRoleVersionId: base.executive.profileHead,
    executiveModelSnapshot: SAMPLE_MODEL, attachments: [], createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeRun(overrides: Partial<Run> & { readonly id: RunId; readonly roleId: RoleId; readonly target: Run["target"] }): Run {
  const base = emptyHostSnapshot();
  return {
    targetRev: 1, missionId: null, missionEpoch: null, attempt: 1,
    roleVersionId: base.executive.profileHead, execSessionId: `sess-${overrides.id}` as Id<"session">,
    workspace: `ws-${overrides.id}` as Id<"workspace">, modelSnapshot: SAMPLE_MODEL, state: "running",
    checkpoint: null, pendingUnknownEffects: [], reconciliation: null,
    failureKey: null, consecutiveFailures: 0, createdAt: 1_700_000_000_000, ...overrides,
  };
}

function makeProjection(patch: Partial<ConsoleSnapshot>): ConsoleProjection {
  const base = emptyHostSnapshot();
  return projectHostSnapshot({
    initialized: true, snapshot: { ...base, ...patch },
    runtimeView: null, cliStatus: null, toolPolicy: null, toolCapabilities: null,
    hostDriverStatus: null, importedFiles: [], skills: [], skillCatalog: null,
    mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [], missionTrees: {}, completedTrees: {}, messageResults: {},
  });
}

let server: ViteDevServer | null = null;
let harness: UnifiedPersonaHarnessApi;

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom",
    plugins: [{
      name: "console-unified-persona-a4-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as UnifiedPersonaHarnessApi;
});

after(async () => { await server?.close(); });

test("1. sanitizePublicAssistantText strips internal relay directives & streaming prefixes while preserving code blocks and normal quotes", () => {
  assert.equal(sanitizePublicAssistantText([
    "> 给前台的执行提示：请将下方正文原样转给老板，不要摘要改写；",
    "> 老板答复确认后，请用一条全新的大脑会话把老板原话回传给我。",
    "", "老板，你两段原话我都一字不落地看完了。",
  ].join("\n")), "老板，你两段原话我都一字不落地看完了。");

  assert.equal(sanitizePublicAssistantText([
    "> 给前台的执行提示：请原样转给老板。", ">", "> 补充：附件原样保留。", "", "---", "", "正式结论在这里。",
  ].join("\n")), "正式结论在这里。");

  const variants: readonly [string, string][] = [
    ["给前台的执行提示：请将下方正文原样转给老板。\n\n老板，方案已就绪。", "老板，方案已就绪。"],
    ["【给前台的执行提示】请将下方正文原样转给老板，勿删减。\n\n老板，方案已就绪。", "老板，方案已就绪。"],
    ["【给前台的执行提示】\n请将下方正文原样转给老板。\n\n老板，方案已就绪。", "老板，方案已就绪。"],
    ["给前台的转达提示：请一字不改转给老板。\n\n老板，已完成核查。", "老板，已完成核查。"],
    ["请将下方正文原样转给老板，不要摘要改写。\n\n老板，正文如下。", "老板，正文如下。"],
    ["请前台原样转达给老板。\n\n老板，正文如下。", "老板，正文如下。"],
    ["**给前台的执行提示**：请原样转给老板。\n\n老板，正文如下。", "老板，正文如下。"],
    ["### 给前台的执行提示\n请原样转给老板。\n\n老板，正文如下。", "老板，正文如下。"],
    ["给前台的执行提示：请将下方正文原样转给老板。\n老板，紧跟下一行的正文。", "老板，紧跟下一行的正文。"],
    ["> 给前台的执行提示：不要改写。\r\n\r\n老板，正文。\r\n\r\n> 请前台原样转达。", "老板，正文。"],
  ];
  for (const [raw, expected] of variants) assert.equal(sanitizePublicAssistantText(raw), expected);

  // Streaming partial prefix sweep: zero directive leakage at every char step
  const streamCases: readonly { readonly text: string; readonly minStrictLen: number }[] = [
    { text: "> 给前台的执行提示：请将下方正文原样转给老板\n> 不要改写\n\n老板，方案已完成。", minStrictLen: 1 },
    { text: "【给前台的执行提示】请原样转给老板\n\n老板，方案已完成。", minStrictLen: 1 },
    { text: "请将下方正文原样转给老板。\n\n老板，方案已完成。", minStrictLen: 3 },
  ];
  for (const { text: full, minStrictLen } of streamCases) {
    const bodyIdx = full.indexOf("老板，方案已完成。");
    for (let len = 1; len <= full.length; len += 1) {
      const sanitized = sanitizePublicAssistantText(full.slice(0, len));
      assert.doesNotMatch(sanitized, /给前台|执行提示|转达提示|原样转给老板|不要改写/, `leaked at len=${len}: ${sanitized}`);
      if (len >= minStrictLen && len < bodyIdx) assert.equal(sanitized, "", `expected empty stream prefix at len=${len}`);
    }
    assert.equal(sanitizePublicAssistantText(full), "老板，方案已完成。");
  }

  // Fenced code blocks (``` and ~~~) and normal user-facing blockquotes remain verbatim
  const preserved = [
    "老板，这是回归样例和说明：", "",
    "> 普通引用：保持对外统一派司人格，不泄露内部提示。",
    "> 第二行普通引用。", "",
    "```markdown",
    "> 给前台的执行提示：请将下方正文原样转给老板。",
    "请前台原样转达这段文档示例代码。",
    "```", "",
    "~~~text",
    "【给前台的执行提示】这是 tilde 围栏里的测试样本。",
    "~~~", "",
    "给前台增加了快捷入口，请将下方代码复制到终端即可。",
  ].join("\n");
  assert.equal(sanitizePublicAssistantText(preserved), preserved);
});

test("2. Main chat unifies fast + auto-escalated brain replies and streams under 派司 without leaking direct chat:brain streams", () => {
  assert.deepEqual(resolveMainChatPersona({ chatLane: "front" }), { authorLabel: MAIN_CHAT_UNIFIED_AUTHOR, showLaneBadge: false });
  assert.deepEqual(resolveMainChatPersona({ chatLane: "brain", clientId: "brain-escalate-1" }), { authorLabel: MAIN_CHAT_UNIFIED_AUTHOR, showLaneBadge: false });
  assert.equal(isEscalatedMainBrainClientId("brain-escalate-1"), true);
  assert.equal(isEscalatedMainBrainClientId("brain-supplement-1"), true);
  assert.equal(isEscalatedMainBrainClientId("brain-direct-1"), false);

  const base = emptyHostSnapshot();
  const execId = base.executive.id;
  const frontMsgId = "msg-front-1" as MessageId;
  const escMsgId = "msg-esc-1" as MessageId;
  const escStreamMsgId = "msg-esc-stream-1" as MessageId;
  const directBrainMsgId = "msg-direct-brain-1" as MessageId;
  const escRunId = "run-esc-stream-1" as RunId;
  const directBrainRunId = "run-direct-brain-1" as RunId;

  const escBody = [
    "> 给前台的执行提示：请将下方正文原样转给老板，不要摘要改写；",
    "> 答复后请用新会话回传。", "",
    "深度分析结论如下：", "",
    "> 关键约束：原有直聊入口必须保持完好。", "",
    "```md", "> 给前台的执行提示：代码块内示例必须完整保留。", "```",
  ].join("\n");

  const snap: ConsoleSnapshot = {
    ...base,
    messages: [
      makeMessage({ id: frontMsgId, clientId: "u-1", content: "帮我深度梳理底座架构", chatLane: "front", createdAt: 1000 }),
      makeMessage({ id: escMsgId, clientId: "brain-escalate-001", content: "内部升级原话", chatLane: "brain", createdAt: 1200 }),
      makeMessage({ id: escStreamMsgId, clientId: "brain-supplement-002", content: "内部补充", chatLane: "brain", createdAt: 2200 }),
    ],
    replies: [
      { runId: "run-f-1" as RunId, messageId: frontMsgId, missionId: null, text: "收到，我先快速确认现状并深入推演。", receipt: makeReceipt(), createdAt: 1100 },
      { runId: "run-b-1" as RunId, messageId: escMsgId, missionId: null, text: escBody, receipt: makeReceipt(), createdAt: 2000 },
      { runId: "run-orphan-1" as RunId, messageId: null, missionId: null, text: "请前台原样转达。\n\n独立补充结论。", receipt: makeReceipt(), createdAt: 2100 },
    ],
    running: [
      makeRun({ id: escRunId, roleId: execId, target: { kind: "chat", messageId: escStreamMsgId } }),
      makeRun({ id: directBrainRunId, roleId: execId, target: { kind: "chat", messageId: directBrainMsgId } }),
    ],
  };

  const escalatedStream: StreamDraft = {
    key: `${escRunId}:1`, runId: escRunId, attempt: 1, messageId: escStreamMsgId, missionId: null,
    roleId: execId, segmentId: base.company.segmentId, chatLane: "brain",
    text: "> 给前台的执行提示：原样转给老板。\n\n正在流式输出深度补充结论…",
  };
  const directBrainStream: StreamDraft = {
    key: `${directBrainRunId}:1`, runId: directBrainRunId, attempt: 1, messageId: directBrainMsgId, missionId: null,
    roleId: execId, segmentId: base.company.segmentId, chatLane: "brain",
    text: "这是直聊总控大脑页签的私有流，不应混入主对话。",
  };

  const laneState = resolveExecutiveChatLaneState({ snapshot: snap, activeStreams: [escalatedStream, directBrainStream] });
  assert.equal(laneState.frontStreams.length, 0);
  assert.equal(laneState.brainStreams.length, 2);
  assert.deepEqual(laneState.escalatedBrainStreams.map(s => s.runId), [escRunId]);
  assert.equal(laneState.activeChatRunId, null);
  assert.equal(laneState.brainRunning, true);

  const { chat } = buildHostChatTimeline({
    snapshot: snap, catalog: CHANNEL_CATALOG, artifactById: new Map(), approvals: [],
    unresolvedEffects: [], missionTrees: {}, completedTrees: {}, messageResults: {},
  });
  const escItem = chat.find(c => c.messageId === escMsgId && c.role === "gm");
  assert.ok(escItem);
  assert.doesNotMatch(escItem.text, /请将下方正文原样转给老板|答复后请用新会话回传/);
  assert.match(escItem.text, /深度分析结论如下/);
  assert.match(escItem.text, /关键约束：原有直聊入口必须保持完好/);
  assert.match(escItem.text, /代码块内示例必须完整保留/);
  assert.equal(chat.find(c => c.id === "reply-run-orphan-1")?.text, "独立补充结论。");

  const proj = makeProjection(snap);
  const html = harness.renderChatView({ data: proj, activeStreams: [escalatedStream, directBrainStream] });
  assert.doesNotMatch(html, /data-lane-badge="brain"|总控大脑|请将下方正文原样转给老板|原样转给老板/);
  assert.match(html, /深度分析结论如下/);
  assert.match(html, /正在流式输出深度补充结论…/);
  assert.doesNotMatch(html, /这是直聊总控大脑页签的私有流/);
  assert.match(html, /data-brain-background-pill="true"/);
  assert.match(html, /正在深度思考中 · 可切直聊查看/);
  assert.equal(harness.clickBrainPill(), 1);

  // StreamingReplyCard hides internal partial directive prefix and shows ThinkingIndicator
  const partialHtml = harness.renderStreamingCard({
    key: "s-partial", runId: "run-p" as RunId, attempt: 1, messageId: null, missionId: null,
    roleId: execId, chatLane: "brain", text: "> 给前台的执行提",
  });
  assert.doesNotMatch(partialHtml, /data-lane-badge="brain"|总控大脑|给前台/);
  assert.match(partialHtml, /thinking-row/);

  // Copy, quote, speak, and context menu on an escalated brain item all use 派司 + sanitized text
  const rawBrainChatItem: ChatItem = {
    id: "gm-esc-raw", messageId: escMsgId, role: "gm", time: "10:02", chatLane: "brain",
    text: "> 给前台的执行提示：请原样转给老板。\n\n主对话最终正文。",
  };
  const cb = harness.inspectMessageRowCallbacks(rawBrainChatItem, proj);
  assert.deepEqual(cb.copied, ["主对话最终正文。"]);
  assert.deepEqual(cb.quoted, [{ author: MAIN_CHAT_UNIFIED_AUTHOR, text: "主对话最终正文。" }]);
  assert.deepEqual(cb.spoken, [{ text: "主对话最终正文。", id: "gm-esc-raw" }]);
  assert.deepEqual(cb.contextMenus, [{ author: MAIN_CHAT_UNIFIED_AUTHOR, text: "主对话最终正文。" }]);
});

test("3. Approval owner labels & desktop alerts unify escalated brain work and prevent duplicate notifications", () => {
  const base = emptyHostSnapshot();
  const execId = base.executive.id;
  const escMsgId = "msg-apr-esc" as MessageId;
  const suppMsgId = "msg-apr-supp" as MessageId;
  const directMsgId = "msg-apr-direct" as MessageId;
  const escRunId = "run-apr-esc" as RunId;
  const suppRunId = "run-apr-supp" as RunId;
  const directRunId = "run-apr-direct" as RunId;

  const snap: ConsoleSnapshot = {
    ...base,
    messages: [
      makeMessage({ id: escMsgId, clientId: "brain-escalate-100", content: "升级事项", chatLane: "brain" }),
      makeMessage({ id: suppMsgId, clientId: "brain-supplement-101", content: "补充事项", chatLane: "brain" }),
      makeMessage({ id: directMsgId, clientId: "brain-direct-102", content: "直聊事项", chatLane: "brain" }),
    ],
    running: [
      makeRun({ id: escRunId, roleId: execId, target: { kind: "chat", messageId: escMsgId } }),
      makeRun({ id: suppRunId, roleId: execId, target: { kind: "chat", messageId: suppMsgId } }),
      makeRun({ id: directRunId, roleId: execId, target: { kind: "chat", messageId: directMsgId } }),
    ],
  };

  const approvals: ChatApprovalCard[] = [
    { id: "apr-esc", runId: escRunId, tool: "pi.bash", summary: "升级后需执行命令", parameters: {}, createdAt: 1000, expiresAt: 999999, state: "pending" },
    { id: "apr-supp", runId: suppRunId, tool: "pi.bash", summary: "补充后需执行命令", parameters: {}, createdAt: 1010, expiresAt: 999999, state: "pending" },
    { id: "apr-direct", runId: directRunId, tool: "pi.mcp.call", summary: "直聊调用外部工具", parameters: {}, createdAt: 1020, expiresAt: 999999, state: "pending" },
  ];

  const ctx = { snapshot: snap, streams: [] as readonly StreamDraft[], toolTraces: [] as readonly ToolTraceEntry[] };
  assert.deepEqual(resolveChatApprovalOwner(approvals[0]!, ctx), { scope: "brain", escalatedFromMain: true, label: MAIN_CHAT_UNIFIED_AUTHOR });
  assert.deepEqual(resolveChatApprovalOwner(approvals[1]!, ctx), { scope: "brain", escalatedFromMain: true, label: MAIN_CHAT_UNIFIED_AUTHOR });
  assert.deepEqual(resolveChatApprovalOwner(approvals[2]!, ctx), { scope: "brain", escalatedFromMain: false, label: DIRECT_BRAIN_AUTHOR });
  assert.deepEqual(filterMainChatApprovals(approvals, ctx).map(a => a.id), ["apr-esc", "apr-supp"]);
  assert.deepEqual(filterDirectChatApprovals(approvals, { mode: "brain" }, ctx).map(a => a.id), ["apr-esc", "apr-supp", "apr-direct"]);

  const timeline: readonly ChatItem[] = [
    { id: "u1", messageId: "m-u1" as MessageId, role: "user", time: "10:00", createdAt: 10_000, text: "深度分析底座" },
    { id: "reply-f1", messageId: "m-u1" as MessageId, role: "gm", time: "10:00", createdAt: 11_000, text: "收到，正在展开分析。", chatLane: "front" },
    {
      id: "reply-b1", messageId: "m-b1" as MessageId, role: "gm", time: "10:00", createdAt: 22_000, chatLane: "brain",
      text: "> 给前台的执行提示：请原样转给老板。\n\n已完成架构审计与 6 项重构建议。",
    },
  ];
  const latest = resolveLatestReply(timeline, new Map(), 22_000);
  assert.deepEqual(latest, { id: "m-b1", text: "已完成架构审计与 6 项重构建议。", elapsedMs: 12_000 });

  const baseAlertSnap = {
    totalPending: 0, pendingIds: [] as string[], pendingSummary: "",
    completedMissions: [] as Array<{ id: string; title: string }>,
    latestReply: { id: "m-u1", text: "收到，正在展开分析。", elapsedMs: 1000 },
  };
  const init = evaluateDesktopAlerts(createInitialAlertTracker(), baseAlertSnap, { now: 12_000, windowInactive: true });
  const fired = evaluateDesktopAlerts(init.next, { ...baseAlertSnap, latestReply: latest }, { now: 22_000, windowInactive: true });
  assert.equal(fired.alerts.length, 1);
  assert.equal(fired.alerts[0]?.title, "派司已回复");
  assert.equal(fired.alerts[0]?.body, "已完成架构审计与 6 项重构建议。");
  assert.doesNotMatch(fired.alerts[0]?.body ?? "", /给前台的执行提示/);

  const repeated = evaluateDesktopAlerts(fired.next, { ...baseAlertSnap, latestReply: latest }, { now: 30_000, windowInactive: true });
  assert.equal(repeated.alerts.length, 0);
});

test("4. Direct chat entries for 总控大脑 (mode=brain) and standing department head (mode=role) remain intact", () => {
  const base = emptyHostSnapshot();
  const headId = "role-head-pios" as RoleId;
  const headVer = "rv-head-pios" as VersionId;
  const deptId = "dept-pios" as DepartmentId;
  const headRole: RoleView = {
    companyId: base.company.id, id: headId, kind: "head", departmentId: deptId,
    status: "active", rev: 1, profileHead: headVer,
    profile: {
      id: headVer, roleId: headId, kind: "head", parentId: null, version: 1,
      authoredBy: base.executive.id, createdAt: 1_700_000_000_000,
      title: "PiOS 架构总管", persona: "直奔重点", responsibilities: ["架构把关与验收"],
      modelRoute: SAMPLE_MODEL, skillRefs: [], toolCaps: [], workspaceTemplate: "default", hireReason: "常设研发维护",
    },
  };
  const dept: DepartmentView = {
    id: deptId, companyId: base.company.id, name: "PiOS 研发维护组",
    charter: "负责 PiOS 自身研发维护", headRoleId: headId, kind: "standing", missionId: null,
    lifecycle: "active", rev: 1, head: headRole, specialists: [], activeTasks: 0, liveRuns: 0, waiting: 0,
  };
  const brainMsgId = "msg-brain-direct" as MessageId;
  const roleMsgId = "msg-head-direct" as MessageId;
  const brainRunId = "run-brain-direct" as RunId;
  const roleRunId = "run-head-direct" as RunId;

  const snap: ConsoleSnapshot = {
    ...base, departments: [dept],
    roleVersionOwners: { [base.executive.profileHead]: base.executive.id, [headVer]: headId },
    messages: [
      makeMessage({ id: brainMsgId, clientId: "direct-brain-1", content: "直接跟总控大脑讨论路线", chatLane: "brain", createdAt: 1000 }),
      makeMessage({ id: roleMsgId, clientId: "direct-role-1", content: "直接跟组长对齐验收", executiveRoleVersionId: headVer, createdAt: 1500 }),
    ],
    replies: [
      { runId: brainRunId, messageId: brainMsgId, missionId: null, text: "总控大脑直聊回复：已梳理三套路线。", receipt: makeReceipt(), createdAt: 1100 },
      { runId: roleRunId, messageId: roleMsgId, missionId: null, text: "架构总管直聊回复：已按波次排期。", receipt: makeReceipt(), createdAt: 1600 },
    ],
    running: [
      makeRun({ id: brainRunId, roleId: base.executive.id, target: { kind: "chat", messageId: brainMsgId } }),
      makeRun({ id: roleRunId, roleId: headId, roleVersionId: headVer, target: { kind: "chat", messageId: roleMsgId } }),
    ],
  };
  const approvals: ChatApprovalCard[] = [
    { id: "apr-brain-direct", runId: brainRunId, tool: "pi.mcp.call", summary: "大脑直聊工具确认", parameters: {}, createdAt: 1050, expiresAt: 999999, state: "pending" },
    { id: "apr-role-direct", runId: roleRunId, tool: "pi.bash", summary: "组长直聊命令确认", parameters: {}, createdAt: 1550, expiresAt: 999999, state: "pending" },
  ];
  const proj = makeProjection(snap);

  const sidebarHtml = harness.renderSidebar({ data: proj });
  assert.match(sidebarHtml, /data-side-brain="true"/);
  assert.match(sidebarHtml, /总控大脑/);
  assert.match(sidebarHtml, /PiOS 研发维护组/);
  assert.match(sidebarHtml, /PiOS 架构总管/);

  const brainTurns = mergeAgentChatTurns({ mode: "brain", role: snap.executive, snapshot: snap, history: [], streams: [], directTurns: [] });
  assert.deepEqual(brainTurns.map(t => t.messageId), [brainMsgId]);
  const brainTabHtml = harness.renderAgentTab({ mode: "brain", data: proj, chatApprovals: approvals });
  assert.match(brainTabHtml, /class="orca-subbar-title">总控大脑</);
  assert.match(brainTabHtml, /总控大脑直聊回复：已梳理三套路线/);
  assert.match(brainTabHtml, /总控大脑请求你确认/);
  assert.doesNotMatch(brainTabHtml, /组长直聊命令确认/);

  const roleTurns = mergeAgentChatTurns({ mode: "role", role: headRole, snapshot: snap, history: [], streams: [], directTurns: [] });
  assert.deepEqual(roleTurns.map(t => t.messageId), [roleMsgId]);
  const roleTabHtml = harness.renderAgentTab({ mode: "role", data: proj, dept, chatApprovals: approvals });
  assert.match(roleTabHtml, /class="orca-subbar-title">PiOS 架构总管</);
  assert.match(roleTabHtml, /架构总管直聊回复：已按波次排期/);
  assert.match(roleTabHtml, /PiOS 架构总管请求你确认/);
  assert.doesNotMatch(roleTabHtml, /大脑直聊工具确认/);
});

test("5. Light & dark dual-theme consistency, DOM hygiene, and pure TS module boundary", () => {
  const personaSrc = readFileSync(join(consoleRoot, "src/api/unified-persona.ts"), "utf8");
  assert.doesNotMatch(personaSrc, /from\s+["']react["']/);
  assert.ok(personaSrc.trimEnd().split("\n").length <= 220, "unified-persona.ts must stay <= 220 lines");

  const tokensCss = readFileSync(join(consoleRoot, "src/styles/tokens.css"), "utf8");
  assert.match(tokensCss, /:root\[data-theme="dark"\]/);
  assert.match(tokensCss, /:root\[data-theme="light"\]/);
  for (const token of ["--bg-canvas", "--bg-surface", "--text-primary", "--accent", "--accent-soft", "--accent-border", "--border-hairline"]) {
    assert.ok(tokensCss.includes(token), `missing dual-theme token ${token}`);
  }

  const base = emptyHostSnapshot();
  const escMsgId = "msg-theme-esc" as MessageId;
  const proj = makeProjection({
    messages: [makeMessage({ id: escMsgId, clientId: "brain-escalate-theme", content: "主题校验", chatLane: "brain" })],
    replies: [{
      runId: "run-theme-1" as RunId, messageId: escMsgId, missionId: null,
      text: "> 给前台的执行提示：请原样转给老板。\n\n双主题统一派司渲染校验通过。",
      receipt: makeReceipt(), createdAt: 2000,
    }],
    running: [makeRun({ id: "run-theme-live" as RunId, roleId: base.executive.id, target: { kind: "chat", messageId: escMsgId } })],
  });

  const lightHtml = harness.renderChatView({ data: proj, theme: "light" });
  const darkHtml = harness.renderChatView({ data: proj, theme: "dark" });
  assert.equal(lightHtml.replace('data-theme="light"', 'data-theme="THEME"'), darkHtml.replace('data-theme="dark"', 'data-theme="THEME"'));
  for (const html of [lightHtml, darkHtml]) {
    assert.match(html, /双主题统一派司渲染校验通过/);
    assert.match(html, /正在深度思考中 · 可切直聊查看/);
    assert.doesNotMatch(html, /data-lane-badge="brain"|总控大脑|给前台的执行提示|<select\b/i);
  }
});

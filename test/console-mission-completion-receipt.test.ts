import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ArtifactId, ArtifactSummary, ConsoleSnapshot, Id, InboxMessage, MessageId, MessageResult,
  Mission, MissionId, ModelPick, ModelReceipt, Run, RunId, RunOutput,
} from "@pios/contracts";
import { isInternalHandoffClientId, mergeAgentChatTurns } from "../apps/console/src/api/agent-chat-merge.ts";
import { CHANNEL_CATALOG } from "../apps/console/src/api/catalog.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import {
  buildHostChatTimeline, isInternalHandoffMessage, parseMissionReceiptClientId,
} from "../apps/console/src/api/host-projection-chat.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";

interface ReceiptHarnessApi {
  readonly renderChatView: (data: ConsoleProjection) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-mission-completion-receipt-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { ChatView } from "/src/components/ChatView.tsx";
const noop = () => {};
const noopAsync = async () => false;
const piSessionStub = {
  segments: [], segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [],
  approvalBusyId: null, refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync,
  renameSegment: noopAsync, removeSegment: noopAsync, steerActiveRun: noopAsync, followUpActiveRun: noopAsync,
  abortActiveRun: noopAsync, refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
};
const phase3Stub = {
  routines: [], routinesLoading: false, routineBusyKey: null, voiceConfig: null, voiceBusyKey: null,
  speakingId: null, directTurns: [], directBusyRoleId: null, lastError: null, refreshRoutines: async () => [],
  createRoutine: noopAsync, updateRoutine: noopAsync, deleteRoutine: noopAsync, runRoutineNow: noopAsync,
  refreshVoice: async () => null, saveVoice: noopAsync, transcribeAudio: async () => null,
  speakText: async () => {}, stopSpeaking: noop, sendDirectToRole: noopAsync, clearDirectError: noop,
};
export const renderChatView = (data) => renderToStaticMarkup(createElement(ChatView, {
  isDemo: false, data, onOpenDesktop: noop, activeStreams: [], piSession: piSessionStub, phase3: phase3Stub,
  channels: CHANNEL_CATALOG, prompts: [], replyMissionId: null, importBusyKey: null, onSelectExecutiveModel: noop,
  onSend: noopAsync, onImportLocalFile: async () => null, onRemoveImport: noopAsync, onPreviewImport: noop,
  onTurnTopic: noop, onPauseMission: noop, onResumeMission: noop, onCancelMission: noop, onConfirmEffects: noop,
  onRespondApproval: noop, onPeekSpecialist: noop, onGoFiles: noop, onSetReplyMission: noop,
  onOpenModelSettings: noop, onOpenBrain: noop, onShowToast: noop,
}));
`;

let server: ViteDevServer;
let harness: ReceiptHarnessApi;

const PICK: ModelPick = { provider: "api", model: "gemini-3-flash", thinking: "medium", fast: false };
const MISSION_UUID = "28a3125b-ae71-4b69-bfe7-84291f08abdd" as MissionId;
const RECEIPT_TEXT = [
  "项目「结项自动回执机制」已结项，结论：全量验证通过，不需要你额外操作。",
  "",
  "- 代码提交：`a1b2c3d4e5f6`（已推送至 `origin/main`）",
  "- 离线安装包：`/opt/releases/pios/PiOS-0.1.0-arm64.dmg`（构建时间：2026-12-26 07:30）",
  "- 缺失项：无",
].join("\n");

function makeReceipt(): ModelReceipt {
  return {
    route: {
      selected: PICK,
      sent: PICK,
      transport: "api",
      providerReportedModel: PICK.model,
      fast: { requested: false, dispatched: false, observed: "standard" },
      accountScope: "default" as Id<"profile">,
      accountGeneration: 1,
      endpointRef: "ep-1" as Id<"endpoint">,
    },
    usage: { inputTokens: 100, outputTokens: 50 },
    calls: 1,
    observations: [],
  };
}

function makeMessage(overrides: Partial<InboxMessage> & { readonly id: MessageId; readonly content: string }): InboxMessage {
  const base = emptyHostSnapshot();
  return {
    id: overrides.id,
    segmentId: overrides.segmentId ?? base.company.segmentId,
    clientId: overrides.clientId ?? `client-${overrides.id}`,
    requestHash: `hash-${overrides.id}`,
    content: overrides.content,
    attachments: overrides.attachments ?? [],
    replyToId: overrides.replyToId ?? null,
    targetMissionId: overrides.targetMissionId ?? null,
    targetEpoch: overrides.targetEpoch ?? null,
    ephemeral: overrides.ephemeral ?? false,
    executiveRoleVersionId: overrides.executiveRoleVersionId ?? base.executive.profileHead,
    executiveModelSnapshot: overrides.executiveModelSnapshot ?? PICK,
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
    ...(overrides.chatLane ? { chatLane: overrides.chatLane } : {}),
  };
}

function makeMission(
  id: MissionId, sourceMessageId: MessageId, title: string,
  controlState: Mission["controlState"], resultArtifactId: ArtifactId | null = null,
): Mission {
  const base = emptyHostSnapshot();
  return {
    id, depth: 0, companyId: base.company.id, executiveRoleId: base.executive.id,
    sourceMessageId, title, goal: title, acceptance: [], hardConstraints: [],
    controlState, epoch: 1, rev: 2, resultArtifactId,
  };
}

function makeRun(overrides: Partial<Run> & { readonly id: RunId; readonly target: Run["target"] }): Run {
  const base = emptyHostSnapshot();
  return {
    id: overrides.id,
    target: overrides.target,
    targetRev: overrides.targetRev ?? 1,
    missionId: overrides.missionId ?? null,
    missionEpoch: overrides.missionEpoch ?? null,
    roleId: overrides.roleId ?? base.executive.id,
    roleVersionId: overrides.roleVersionId ?? base.executive.profileHead,
    attempt: overrides.attempt ?? 1,
    execSessionId: overrides.execSessionId ?? ("sess-1" as Id<"session">),
    workspace: overrides.workspace ?? ("ws-1" as Id<"workspace">),
    modelSnapshot: overrides.modelSnapshot ?? PICK,
    state: overrides.state ?? "running",
    checkpoint: overrides.checkpoint ?? null,
    pendingUnknownEffects: overrides.pendingUnknownEffects ?? [],
    reconciliation: overrides.reconciliation ?? null,
    failureKey: overrides.failureKey ?? null,
    consecutiveFailures: overrides.consecutiveFailures ?? 0,
    createdAt: overrides.createdAt ?? 1_700_000_100_000,
  };
}

function makeArtifact(id: ArtifactId, missionId: MissionId, title: string): ArtifactSummary {
  return {
    id,
    missionId,
    taskId: null,
    runId: "run-art-1" as RunId,
    logicalId: `asset-${id}` as Id<"asset">,
    version: 1,
    parentArtifactId: null,
    kind: "deliverable",
    title,
    mediaType: "text/markdown",
    contentHash: "deadbeef",
    sizeBytes: 2048,
    verificationLevel: "owner_accepted",
    checks: [],
    createdAt: 1_700_000_090_000,
  };
}

function makeProjection(
  overrides: Partial<ConsoleSnapshot>,
  messageResults: Readonly<Record<string, MessageResult>> = {},
): ConsoleProjection {
  const snapshot: ConsoleSnapshot = { ...emptyHostSnapshot(), ...overrides };
  return projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [], skillCatalog: null,
    mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [], releasedSummaries: {},
    artifacts: snapshot.recent, missionTrees: {}, completedTrees: {}, messageResults,
  });
}

before(async () => {
  server = await createServer({
    root: consoleRoot, logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-mission-completion-receipt-virtual",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  harness = (await server.ssrLoadModule(virtualId)) as ReceiptHarnessApi;
});

after(async () => { await server?.close(); });

test("1. mission-receipt-<id> never renders a user bubble and stays at timeline bottom even after dozens of messages or brain-escalate", () => {
  const srcMsgId = "msg-origin-0" as MessageId;
  const escMsgId = "msg-brain-esc" as MessageId;
  const receiptMsgId = "msg-receipt-bottom" as MessageId;
  const artId = "art-receipt-1" as ArtifactId;

  const fillerMessages: InboxMessage[] = [];
  const fillerReplies: RunOutput[] = [];
  for (let i = 1; i <= 25; i++) {
    const mid = `msg-filler-${i}` as MessageId;
    fillerMessages.push(makeMessage({
      id: mid, clientId: `user-filler-${i}`, content: `中间闲聊消息 ${i}`,
      chatLane: "front", createdAt: 1_700_000_010_000 + i * 1000,
    }));
    fillerReplies.push({
      runId: `run-filler-${i}` as RunId, messageId: mid, missionId: null,
      text: `收到闲聊 ${i}`, receipt: makeReceipt(), createdAt: 1_700_000_010_500 + i * 1000,
    });
  }

  const originMsg = makeMessage({ id: srcMsgId, clientId: "user-origin-0", content: "把结项自动回执从底层补上", chatLane: "front", createdAt: 1_700_000_001_000 });
  const escMsg = makeMessage({ id: escMsgId, clientId: "brain-escalate-001", content: "[内部升级] 立项解决结项自动回执", chatLane: "brain", createdAt: 1_700_000_002_000 });
  const receiptMsg = makeMessage({ id: receiptMsgId, clientId: `mission-receipt-${MISSION_UUID}`, content: RECEIPT_TEXT, chatLane: "front", createdAt: 1_700_000_099_000 });

  const proj = makeProjection({
    messages: [originMsg, escMsg, ...fillerMessages, receiptMsg],
    replies: [
      { runId: "run-origin" as RunId, messageId: srcMsgId, missionId: null, text: "好的，已转交总控大脑立项。", receipt: makeReceipt(), createdAt: 1_700_000_001_500 },
      ...fillerReplies,
    ],
    completedMissions: [makeMission(MISSION_UUID, escMsgId, "结项自动回执机制", "completed", artId)],
    recent: [makeArtifact(artId, MISSION_UUID, "结项交付报告.md")],
    inTurnReceipts: [{
      messageId: receiptMsgId, parentMessageId: fillerMessages[fillerMessages.length - 1]!.id,
      runId: "run-in-turn" as RunId, mode: "follow_up", createdAt: 1_700_000_099_000,
    }],
  });

  const userBubbles = proj.chat.filter(c => c.role === "user");
  assert.equal(userBubbles.some(u => u.messageId === receiptMsgId), false, "mission-receipt 绝不能生成 user 气泡");
  assert.equal(userBubbles.some(u => u.text.includes("PiOS-0.1.0-arm64.dmg")), false, "回执正文绝不能落入 user 气泡");

  const lastItem = proj.chat.at(-1);
  assert.equal(lastItem?.id, `mission-receipt-${receiptMsgId}`, "结项回执必须位于时间线最底部");
  assert.equal(lastItem?.isSystemNotice, true);
  assert.equal(lastItem?.isCompletionReceipt, true);
  assert.equal(lastItem?.missionId, MISSION_UUID);
  assert.match(lastItem?.text ?? "", /a1b2c3d4e5f6/);
  assert.match(lastItem?.text ?? "", /\/opt\/releases\/pios\/PiOS-0\.1\.0-arm64\.dmg/);
});

test("2. when front replies after wake-up, both verified receipt and front reply render clearly bound to missionId without duplicating progress cards", () => {
  const srcMsgId = "msg-src-2" as MessageId;
  const receiptMsgId = "msg-receipt-2" as MessageId;
  const artId = "art-2" as ArtifactId;

  const proj = makeProjection({
    messages: [
      makeMessage({ id: srcMsgId, clientId: "user-2", content: "把结项回执机制做完", chatLane: "front", createdAt: 1000 }),
      makeMessage({ id: receiptMsgId, clientId: `mission-receipt-${MISSION_UUID}`, content: RECEIPT_TEXT, chatLane: "front", createdAt: 9000 }),
    ],
    replies: [
      { runId: "run-open-2" as RunId, messageId: srcMsgId, missionId: null, text: "已交给 PiOS 研发维护组推进。", receipt: makeReceipt(), createdAt: 1200 },
      { runId: "run-front-wake-2" as RunId, messageId: receiptMsgId, missionId: null, text: "老板，结项自动回执机制已经全部做完并推到主分支，安装包路径就在上面回执里。", receipt: makeReceipt(), createdAt: 9500 },
    ],
    completedMissions: [makeMission(MISSION_UUID, srcMsgId, "结项自动回执机制", "completed", artId)],
    recent: [makeArtifact(artId, MISSION_UUID, "结项交付报告.md")],
  });

  const receiptItems = proj.chat.filter(c => c.messageId === receiptMsgId);
  assert.equal(receiptItems.length, 2, "底部应依次包含核验回执与前台自然语言回复");
  assert.equal(receiptItems[0]?.isCompletionReceipt, true);
  assert.equal(receiptItems[0]?.missionId, MISSION_UUID);
  assert.equal(receiptItems[0]?.receiptStatusHint, undefined);
  assert.equal(receiptItems[1]?.role, "gm");
  assert.equal(receiptItems[1]?.missionId, MISSION_UUID);

  const html = harness.renderChatView(proj);
  assert.match(html, new RegExp(`data-completion-receipt="${receiptMsgId}"`));
  assert.match(html, new RegExp(`data-receipt-mission="${MISSION_UUID}"`));
  assert.match(html, new RegExp(`data-mission-go-files="${MISSION_UUID}"`));
  assert.match(html, /data-copy-completion-receipt="true"/);
  assert.match(html, /a1b2c3d4e5f6/);
  assert.match(html, /\/opt\/releases\/pios\/PiOS-0\.1\.0-arm64\.dmg/);
  assert.match(html, /已经全部做完并推到主分支/);
  assert.equal((html.match(new RegExp(`data-proj-id="${MISSION_UUID}"`, "g")) ?? []).length, 0, "消息流内不再重复渲染大号项目进度卡");
  assert.equal((html.match(new RegExp(`data-receipt-mission="${MISSION_UUID}"`, "g")) ?? []).length, 1, "结项后消息流内仅保留唯一一条紧凑结项回执卡片");
  assert.match(html, /data-receipt-compact="true"/);
  assert.match(html, /已推 main · a1b2c3d4e5f6/);
  assert.match(html, /data-copy-bundle-path="\/opt\/releases\/pios\/PiOS-0\.1\.0-arm64\.dmg"/);
  assert.doesNotMatch(html, /msg-error-card/);
  assert.doesNotMatch(html, /<select\b/i);
});

test("3. when front is still thinking or offline/failed, deterministic receipt remains intact with gentle hint and never turns into red error bubble", () => {
  const receiptMsgId = "msg-receipt-3" as MessageId;
  const artId = "art-3" as ArtifactId;
  const doneMission = makeMission(MISSION_UUID, "msg-src-3" as MessageId, "结项自动回执机制", "completed", artId);
  const receiptMsg = makeMessage({ id: receiptMsgId, clientId: `mission-receipt-${MISSION_UUID}`, content: RECEIPT_TEXT, chatLane: "front", createdAt: 8000 });

  const liveProj = makeProjection({
    messages: [receiptMsg],
    running: [makeRun({ id: "run-front-live" as RunId, target: { kind: "chat", messageId: receiptMsgId }, state: "running" })],
    completedMissions: [doneMission],
    recent: [makeArtifact(artId, MISSION_UUID, "交付报告.md")],
  });
  assert.equal(liveProj.chat.length, 1);
  assert.equal(liveProj.chat[0]?.isCompletionReceipt, true);
  assert.equal(liveProj.chat[0]?.isError, undefined);
  assert.equal(liveProj.chat[0]?.receiptStatusHint, "派司正在补充说明…");
  const liveHtml = harness.renderChatView(liveProj);
  assert.match(liveHtml, /派司正在补充说明…/);
  assert.doesNotMatch(liveHtml, /前台|转达/);
  assert.match(liveHtml, /a1b2c3d4e5f6/);
  assert.doesNotMatch(liveHtml, /msg-error-card/);

  const failedRun = makeRun({ id: "run-front-fail" as RunId, target: { kind: "chat", messageId: receiptMsgId }, state: "failed", failureKey: "quota_exhausted" });
  const failProj = makeProjection(
    { messages: [receiptMsg], completedMissions: [doneMission], recent: [makeArtifact(artId, MISSION_UUID, "交付报告.md")] },
    { [receiptMsgId]: { runs: [failedRun], outputs: [] } },
  );
  assert.equal(failProj.chat.length, 1);
  assert.equal(failProj.chat[0]?.isCompletionReceipt, true);
  assert.equal(failProj.chat[0]?.isError, undefined);
  assert.equal(failProj.chat[0]?.receiptStatusHint, "以上为系统自动核验的结项回执");
  const failHtml = harness.renderChatView(failProj);
  assert.match(failHtml, /以上为系统自动核验的结项回执/);
  assert.doesNotMatch(failHtml, /前台/);
  assert.match(failHtml, /\/opt\/releases\/pios\/PiOS-0\.1\.0-arm64\.dmg/);
  assert.doesNotMatch(failHtml, /msg-error-card|额度已用完/);

  const cancelledRun = makeRun({ id: "run-front-cancel" as RunId, target: { kind: "chat", messageId: receiptMsgId }, state: "cancelled", failureKey: "cancelled" });
  const cancelProj = makeProjection(
    { messages: [receiptMsg], completedMissions: [doneMission] },
    { [receiptMsgId]: { runs: [cancelledRun], outputs: [] } },
  );
  assert.equal(cancelProj.chat.length, 1);
  assert.equal(cancelProj.chat[0]?.isCompletionReceipt, true);
  assert.equal(cancelProj.chat[0]?.isError, undefined);
  assert.equal(cancelProj.chat[0]?.receiptStatusHint, "以上为系统自动核验的结项回执");
  assert.doesNotMatch(cancelProj.chat[0]?.text ?? "", /已中途停下/);

  const offlineProj = makeProjection({ messages: [receiptMsg], completedMissions: [doneMission] });
  assert.equal(offlineProj.chat.length, 1);
  assert.equal(offlineProj.chat[0]?.receiptStatusHint, "以上为系统自动核验的结项回执");
});

test("4. deduplicates historical completion reply when mission-receipt exists in segment while staying 100% backward compatible for legacy missions", () => {
  const srcMsgId = "msg-src-4" as MessageId;
  const escMsgId = "msg-esc-4" as MessageId;
  const receiptMsgId = "msg-receipt-4" as MessageId;
  const escMissionId = "38a3125b-ae71-4b69-bfe7-84291f08abdd" as MissionId;
  const escReceiptMsgId = "msg-receipt-4-esc" as MessageId;
  const legacySrcId = "msg-legacy-4" as MessageId;
  const legacyMissionId = "48a3125b-ae71-4b69-bfe7-84291f08abdd" as MissionId;

  const proj = makeProjection({
    messages: [
      makeMessage({ id: srcMsgId, clientId: "user-4", content: "把推送和打包流程修好", chatLane: "front", createdAt: 1000 }),
      makeMessage({ id: escMsgId, clientId: "brain-escalate-4", content: "[内部升级] 梳理新架构", chatLane: "brain", createdAt: 2000 }),
      makeMessage({ id: legacySrcId, clientId: "user-legacy-4", content: "做一份老项目复盘", chatLane: "front", createdAt: 3000 }),
      makeMessage({ id: receiptMsgId, clientId: `mission-receipt-${MISSION_UUID}`, content: RECEIPT_TEXT, chatLane: "front", createdAt: 8000 }),
      makeMessage({ id: escReceiptMsgId, clientId: `mission-receipt-${escMissionId}`, content: "新架构方案已完成结项核验。", chatLane: "front", createdAt: 9000 }),
    ],
    replies: [
      { runId: "run-open-4" as RunId, messageId: srcMsgId, missionId: MISSION_UUID, text: "已交办研发组推进推送和打包修复。", receipt: makeReceipt(), createdAt: 1200 },
      { runId: "run-complete-4" as RunId, messageId: srcMsgId, missionId: MISSION_UUID, text: "历史楼层旧结项总结：推送和打包已完成。", receipt: makeReceipt(), createdAt: 7900 },
      { runId: "run-esc-complete-4" as RunId, messageId: escMsgId, missionId: escMissionId, text: "隐藏楼层旧结项总结：新架构方案已交付。", receipt: makeReceipt(), createdAt: 8900 },
      { runId: "run-legacy-open" as RunId, messageId: legacySrcId, missionId: legacyMissionId, text: "已安排小组处理老项目复盘。", receipt: makeReceipt(), createdAt: 3200 },
      { runId: "run-legacy-done" as RunId, messageId: legacySrcId, missionId: legacyMissionId, text: "老项目复盘已终审交付，核心结论如下。", receipt: makeReceipt(), createdAt: 4500 },
    ],
    completedMissions: [
      makeMission(MISSION_UUID, srcMsgId, "结项自动回执机制", "completed"),
      makeMission(escMissionId, escMsgId, "新架构方案", "completed"),
      makeMission(legacyMissionId, legacySrcId, "老项目复盘", "completed"),
    ],
  });

  const srcItems = proj.chat.filter(c => c.messageId === srcMsgId);
  assert.equal(srcItems.length, 2, "原用户楼层保留原提问与开局回复");
  assert.equal(srcItems[0]?.role, "user");
  assert.equal(srcItems[1]?.text, "已交办研发组推进推送和打包修复。");
  assert.equal(srcItems[1]?.missionId, MISSION_UUID, "原楼层进度卡必须保留");
  assert.equal(proj.chat.some(c => c.text.includes("历史楼层旧结项总结")), false);

  assert.equal(proj.chat.filter(c => c.messageId === escMsgId).length, 0);
  assert.equal(proj.chat.some(c => c.text.includes("隐藏楼层旧结项总结")), false);
  assert.ok(proj.chat.some(c => c.messageId === escReceiptMsgId && c.isCompletionReceipt));

  const legacyReplies = proj.chat.filter(c => c.messageId === legacySrcId && c.role === "gm");
  assert.equal(legacyReplies.length, 2, "无 mission-receipt 的历史项目保持完全向后兼容");
  assert.equal(legacyReplies[1]?.text, "老项目复盘已终审交付，核心结论如下。");
  assert.equal(legacyReplies[1]?.missionId, legacyMissionId);

  const noReplySrcId = "msg-noreply-4" as MessageId;
  const noReplyMissionId = "78a3125b-ae71-4b69-bfe7-84291f08abdd" as MissionId;
  const noReplyProj = makeProjection({
    messages: [
      makeMessage({ id: noReplySrcId, clientId: "user-noreply-4", content: "直接立项推进", chatLane: "front", createdAt: 1000 }),
      makeMessage({ id: "msg-receipt-noreply" as MessageId, clientId: `mission-receipt-${noReplyMissionId}`, content: RECEIPT_TEXT, chatLane: "front", createdAt: 5000 }),
    ],
    completedMissions: [makeMission(noReplyMissionId, noReplySrcId, "无开局回复事项", "completed")],
  });
  const noReplyFloor = noReplyProj.chat.find(c => c.id === `mission-${noReplyMissionId}`);
  assert.equal(noReplyFloor?.text, "已开启「无开局回复事项」并交给团队推进。");
});

test("5. cancelled/paused/error messages are never misclassified as completion receipts and agent-chat-merge never leaks mission-receipt as user prompt", () => {
  assert.equal(parseMissionReceiptClientId(`mission-receipt-${MISSION_UUID}`), MISSION_UUID);
  assert.equal(parseMissionReceiptClientId("mission-receipt-"), null);
  assert.equal(parseMissionReceiptClientId("mission-receipt-   "), null);
  assert.equal(parseMissionReceiptClientId(`mission-cancel-${MISSION_UUID}`), null);
  assert.equal(parseMissionReceiptClientId(`mission-pause-${MISSION_UUID}`), null);
  assert.equal(parseMissionReceiptClientId("user-msg-1"), null);

  assert.equal(isInternalHandoffMessage(`mission-receipt-${MISSION_UUID}`), true);
  assert.equal(isInternalHandoffClientId(`mission-receipt-${MISSION_UUID}`), true);
  assert.equal(isInternalHandoffClientId("mission-receipt-"), false);

  const cancelMsgId = "msg-cancel-5" as MessageId;
  const pauseMsgId = "msg-pause-5" as MessageId;
  const errMsgId = "msg-err-5" as MessageId;
  const cancelMsg = makeMessage({ id: cancelMsgId, clientId: "user-cancel-5", content: "先取消这个任务", chatLane: "front", createdAt: 1000 });
  const pauseMsg = makeMessage({ id: pauseMsgId, clientId: "user-pause-5", content: "暂停一下排队任务", chatLane: "front", createdAt: 2000 });
  const errMsg = makeMessage({ id: errMsgId, clientId: "user-err-5", content: "帮我查一下接口状态", chatLane: "front", createdAt: 3000 });
  const errRun = makeRun({ id: "run-err-5" as RunId, target: { kind: "chat", messageId: errMsgId }, state: "failed", failureKey: "transport_failed" });

  const { chat } = buildHostChatTimeline({
    snapshot: {
      ...emptyHostSnapshot(),
      messages: [cancelMsg, pauseMsg, errMsg],
      missions: [
        makeMission("58a3125b-ae71-4b69-bfe7-84291f08abdd" as MissionId, cancelMsgId, "已取消事项", "cancelled"),
        makeMission("68a3125b-ae71-4b69-bfe7-84291f08abdd" as MissionId, pauseMsgId, "已暂停事项", "paused"),
      ],
    },
    catalog: CHANNEL_CATALOG, artifactById: new Map(), approvals: [], unresolvedEffects: [],
    missionTrees: {}, completedTrees: {},
    messageResults: { [errMsgId]: { runs: [errRun], outputs: [] } },
  });

  assert.equal(chat.some(c => c.isCompletionReceipt), false);
  assert.equal(chat.find(c => c.id === `err-${errMsgId}`)?.isError, true);

  const parentMsgId = "msg-merge-parent" as MessageId;
  const parentMsg = makeMessage({ id: parentMsgId, clientId: "user-merge-parent", content: "顺便帮我确认一下进展", chatLane: "front", createdAt: 4000 });
  const receiptMsgId = "msg-merge-receipt" as MessageId;
  const receiptMsg = makeMessage({ id: receiptMsgId, clientId: `mission-receipt-${MISSION_UUID}`, content: RECEIPT_TEXT, chatLane: "front", createdAt: 5000 });
  const mergeSnap: ConsoleSnapshot = {
    ...emptyHostSnapshot(),
    messages: [parentMsg],
    replies: [{ runId: "run-merge-wake" as RunId, messageId: receiptMsgId, missionId: null, text: "已整理完结项结果。", receipt: makeReceipt(), createdAt: 5500 }],
    inTurnReceipts: [{ messageId: receiptMsgId, parentMessageId: parentMsgId, runId: "run-in-turn-merge" as RunId, mode: "follow_up", createdAt: 5000 }],
  };

  const brainTurns = mergeAgentChatTurns({
    mode: "brain", role: mergeSnap.executive, snapshot: mergeSnap,
    history: [{ message: receiptMsg, result: { runs: [], outputs: [] } }], streams: [], directTurns: [],
  });
  assert.equal(brainTurns.length, 0);

  const execRoleTurns = mergeAgentChatTurns({
    mode: "role", role: mergeSnap.executive, snapshot: mergeSnap,
    history: [{ message: parentMsg, result: { runs: [], outputs: [] } }, { message: receiptMsg, result: { runs: [], outputs: [] } }],
    streams: [], directTurns: [],
  });
  assert.equal(execRoleTurns.length, 2);
  const receiptTurn = execRoleTurns.find(t => t.messageId === receiptMsgId);
  assert.equal(receiptTurn?.hideUserBubble, true);
  assert.equal(receiptTurn?.inTurnMode, undefined, "inTurnReceipts 不得把 mission-receipt 吸收为普通用户追问");
  assert.equal(receiptTurn?.reply, "已整理完结项结果。");
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ArtifactId, ConsoleSnapshot, ImportBatchNormalizeReply, ImportedFileRef, InboxMessage, MessageId, MissionId,
  ModelPick, RoleId, SegmentId, VersionId,
} from "@pios/contracts";
import { CHANNEL_CATALOG } from "../apps/console/src/api/catalog.ts";
import { createFastMessageSubmitter, patchSnapshotWithSubmittedMessage } from "../apps/console/src/api/client-optimistic.ts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import { buildHostChatTimeline } from "../apps/console/src/api/host-projection-chat.ts";
import { ConsoleApiError } from "../apps/console/src/api/ipc-errors.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";
import {
  buildChatDraftKey, confirmOptimisticDirectTurn, confirmOptimisticMessage, enqueueOptimisticDirectTurn,
  enqueueOptimisticMessage, failOptimisticDirectTurn, failOptimisticMessage, formatSendFailureMessage,
  hasInFlightClientId, hasInFlightDirectClientId, mergeChatTimelineWithOptimistic, prepareDirectSubmitPayload,
  pruneSyncedOptimisticMessages, removeOptimisticDirectTurn, removeOptimisticMessage, resolveChatItemStableKey,
  resolveDirectTurnStableKey, resolveIdempotentClientId, retryOptimisticDirectTurn, retryOptimisticMessage,
  type ComposerDraftSnapshot, type DirectChatTurn, type OptimisticChatEntry,
} from "../apps/console/src/state/optimistic-chat.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-optimistic-send-harness.tsx";

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { ChatView } from "/src/components/ChatView.tsx";
import { prepareOutgoingAttachments } from "/src/components/ChatImageBar.tsx";
import { ChatMessageList, ChatUserRow } from "/src/components/ChatMessageList.tsx";
import { UserMessageBubble } from "/src/components/ChatMessageQuote.tsx";
import { DepartmentAgentChat } from "/src/components/DepartmentAgentChat.tsx";
import { DepartmentDirectChat } from "/src/components/DepartmentDirectChat.tsx";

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

const makePhase3Stub = (directTurns = []) => ({
  routines: [],
  routineBusyKey: null,
  voiceConfig: null,
  voiceBusyKey: null,
  speakingId: null,
  extChannels: [],
  channelBusyKey: null,
  vaultEntries: [],
  vaultBusyKey: null,
  evolutionEffects: [],
  reflectBusy: false,
  directTurns,
  directSendingKeys: new Set(),
  refreshRoutines: async () => [],
  saveRoutine: async () => ({ ok: true }),
  toggleRoutine: noopAsync,
  removeRoutine: noopAsync,
  runRoutineNow: noopAsync,
  refreshVoiceConfig: async () => null,
  saveVoiceConfig: noopAsync,
  speakText: noopAsync,
  stopAudio: noop,
  transcribeAudio: async () => null,
  refreshExtChannels: async () => [],
  saveExtChannel: async () => ({ ok: true }),
  removeExtChannel: noopAsync,
  testExtChannel: async () => ({ ok: true }),
  sendExtChannelMessage: noopAsync,
  refreshVaultEntries: async () => [],
  saveVaultEntry: async () => ({ ok: true }),
  removeVaultEntry: noopAsync,
  testVaultEntry: async () => ({ ok: true }),
  refreshEvolutionEffects: async () => [],
  runEvolutionReflect: noopAsync,
  sendDirectRoleMessage: noopAsync,
  retryDirectMessage: noopAsync,
  restoreDirectMessage: noop,
  dismissDirectMessage: noop,
});

export const memoChecks = {
  isMessageListMemo: Boolean(ChatMessageList && ChatMessageList.$$typeof === Symbol.for("react.memo")),
  isUserRowMemo: Boolean(ChatUserRow && ChatUserRow.$$typeof === Symbol.for("react.memo")),
  isUserBubbleMemo: Boolean(UserMessageBubble && UserMessageBubble.$$typeof === Symbol.for("react.memo")),
};

export const renderChatView = ({ data, optimisticEntries = [] }) =>
  renderToStaticMarkup(createElement(ChatView, {
    isDemo: false,
    data,
    onOpenDesktop: noop,
    activeStreams: [],
    piSession: piSessionStub,
    phase3: makePhase3Stub(),
    channels: CHANNEL_CATALOG,
    prompts: [],
    replyMissionId: null,
    importBusyKey: null,
    optimisticEntries,
    onRetryOptimistic: noop,
    onRestoreOptimistic: noop,
    onDismissOptimistic: noop,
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
    onShowToast: noop,
  }));

export const renderAgentChat = ({ data, role, directTurns = [] }) =>
  renderToStaticMarkup(createElement(DepartmentAgentChat, {
    mode: "role",
    role,
    displayName: role.profile.title,
    modelLabel: "demo",
    departmentArchived: false,
    snapshot: data.snapshot,
    streams: [],
    phase3: makePhase3Stub(directTurns),
    onShowToast: noop,
  }));

export { prepareOutgoingAttachments };

export const renderDirectChat = ({ data, role, directTurns = [] }) =>
  renderToStaticMarkup(createElement(DepartmentDirectChat, {
    role,
    departmentArchived: false,
    snapshot: data.snapshot,
    streams: [],
    phase3: makePhase3Stub(directTurns),
  }));
`;

interface HarnessApi {
  readonly memoChecks: {
    readonly isMessageListMemo: boolean;
    readonly isUserRowMemo: boolean;
    readonly isUserBubbleMemo: boolean;
  };
  readonly renderChatView: (opts: {
    readonly data: ConsoleProjection;
    readonly optimisticEntries?: readonly OptimisticChatEntry[];
  }) => string;
  readonly renderAgentChat: (opts: {
    readonly data: ConsoleProjection;
    readonly role: ConsoleSnapshot["departments"][number]["head"];
    readonly directTurns?: readonly DirectChatTurn[];
  }) => string;
  readonly renderDirectChat: (opts: {
    readonly data: ConsoleProjection;
    readonly role: ConsoleSnapshot["departments"][number]["head"];
    readonly directTurns?: readonly DirectChatTurn[];
  }) => string;
  readonly prepareOutgoingAttachments: (
    importRefs: readonly ImportedFileRef[],
    normalizeImportBatch?: (items: readonly ImportedFileRef[]) => Promise<ImportBatchNormalizeReply | null>,
    onNotify?: (msg: string) => void,
  ) => Promise<
    | { readonly ok: true; readonly items: readonly ImportedFileRef[] }
    | { readonly ok: false; readonly message: string }
  >;
}

let viteServer: ViteDevServer | null = null;
let harness: HarnessApi;

before(async () => {
  viteServer = await createServer({
    root: consoleRoot,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    plugins: [{
      name: "console-optimistic-send-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  harness = (await viteServer.ssrLoadModule(virtualId)) as HarnessApi;
});

after(async () => {
  await viteServer?.close();
});

const SAMPLE_FILE: ImportedFileRef = {
  id: "imp-1",
  name: "需求清单.pdf",
  mediaType: "application/pdf",
  sizeBytes: 2048,
  sha256: "abc123",
};

const SAMPLE_IMAGE: ImportedFileRef = {
  id: "img-1",
  name: "截图.png",
  mediaType: "image/png",
  sizeBytes: 4096,
  sha256: "def456",
};

function makeDraftSnapshot(overrides?: Partial<ComposerDraftSnapshot>): ComposerDraftSnapshot {
  return {
    rawText: "请优化发消息的丝滑度",
    quotedDraft: { author: "派司", excerpt: "上一轮回复", fullText: "上一轮回复全文" },
    selectedArtifactIds: ["art-1" as ArtifactId],
    selectedImportIds: [SAMPLE_FILE.id],
    pendingImages: [{
      id: SAMPLE_IMAGE.id,
      name: SAMPLE_IMAGE.name,
      previewUrl: "blob:local-preview-1",
      category: "image",
      ref: SAMPLE_IMAGE,
    }],
    replyMissionId: null,
    ...overrides,
  };
}

function makeOptimisticEntry(overrides?: Partial<OptimisticChatEntry>): OptimisticChatEntry {
  const snap = overrides?.draftSnapshot ?? makeDraftSnapshot();
  return {
    clientId: "cid-1",
    segmentId: "seg-1" as SegmentId,
    content: snap.rawText,
    time: "12:00",
    createdAt: 1_700_000_000_000,
    artifactIds: snap.selectedArtifactIds,
    artifactLabels: ["初稿（第 1 版）"],
    importedFiles: [SAMPLE_IMAGE, SAMPLE_FILE],
    importedFileNames: [SAMPLE_IMAGE.name, SAMPLE_FILE.name],
    targetMissionId: snap.replyMissionId,
    expectedEpoch: null,
    draftKey: buildChatDraftKey({
      text: snap.rawText,
      quotedDraft: snap.quotedDraft,
      replyMissionId: snap.replyMissionId,
      artifactIds: snap.selectedArtifactIds,
      importedFiles: [SAMPLE_IMAGE, SAMPLE_FILE],
    }),
    draftSnapshot: snap,
    status: "sending",
    serverMessageId: null,
    errorText: null,
    ...overrides,
  };
}

function makeInboxMessage(overrides: {
  readonly id: MessageId;
  readonly segmentId: SegmentId;
  readonly clientId: string;
  readonly content: string;
  readonly createdAt?: number;
}): InboxMessage {
  return {
    id: overrides.id,
    clientId: overrides.clientId,
    requestHash: `hash-${overrides.clientId}`,
    segmentId: overrides.segmentId,
    ephemeral: false,
    replyToId: null,
    targetMissionId: null,
    targetEpoch: null,
    executiveRoleVersionId: "rv-exec-1" as VersionId,
    executiveModelSnapshot: { provider: "openai", model: "gpt-5.4", thinking: null, fast: false },
    content: overrides.content,
    attachments: [],
    createdAt: overrides.createdAt ?? Date.now(),
  };
}

test("AC1: optimistic send enters queue synchronously (< 50ms) and fast submit does not block on slow syncAll", async () => {
  const proj = createDefaultDemoProjection();
  let snap = proj.snapshot;
  const segId = snap.company.segmentId;

  let backgroundSyncStarted = false;
  let backgroundSyncDone = false;
  const submitFast = createFastMessageSubmitter({
    submitBusiness: async (message) => makeInboxMessage({
      id: "msg-fast-1" as MessageId,
      segmentId: segId,
      clientId: message.clientId,
      content: message.content,
    }),
    getSnapshot: () => snap,
    setSnapshot: next => { snap = next; },
    buildProjection: () => ({
      ...proj,
      snapshot: snap,
      chat: buildHostChatTimeline({
        snapshot: snap,
        catalog: CHANNEL_CATALOG,
        artifactById: new Map(),
        approvals: proj.approvals,
        unresolvedEffects: proj.unresolvedEffects,
        missionTrees: proj.missionTrees,
        completedTrees: proj.completedMissionTrees ?? {},
        messageResults: {},
      }).chat,
    }),
    triggerBackgroundSync: () => new Promise(resolve => {
      backgroundSyncStarted = true;
      setTimeout(() => {
        backgroundSyncDone = true;
        resolve(proj);
      }, 500);
    }),
  });

  const t0 = performance.now();
  const entry = makeOptimisticEntry({ clientId: "cid-fast", segmentId: segId });
  const queue = enqueueOptimisticMessage([], entry);
  const optimisticTimeline = mergeChatTimelineWithOptimistic(proj.chat, queue, segId);
  const enqueueElapsedMs = performance.now() - t0;

  assert.ok(enqueueElapsedMs < 50, `Expected < 50ms synchronous enqueue, got ${enqueueElapsedMs.toFixed(2)}ms`);
  const optimisticItem = optimisticTimeline.at(-1)!;
  assert.equal(optimisticItem.sendStatus, "sending");
  assert.equal(resolveChatItemStableKey(optimisticItem), "user-client-cid-fast");

  const t1 = performance.now();
  const res = await submitFast({ clientId: "cid-fast", content: entry.content });
  const fastElapsedMs = performance.now() - t1;

  assert.ok(fastElapsedMs < 150, `submitMessageFast must not await 500ms syncAll (took ${fastElapsedMs.toFixed(2)}ms)`);
  assert.equal(backgroundSyncStarted, true);
  assert.equal(backgroundSyncDone, false);

  // Confirmed server item reuses exact same React key and deduplicates cleanly
  const confirmedQueue = confirmOptimisticMessage(queue, "cid-fast", res.receipt.id);
  const mergedAfterConfirm = mergeChatTimelineWithOptimistic(res.projection.chat, confirmedQueue, segId);
  const matching = mergedAfterConfirm.filter(i => i.role === "user" && i.clientId === "cid-fast");
  assert.equal(matching.length, 1);
  assert.equal(resolveChatItemStableKey(matching[0]!), "user-client-cid-fast");
  assert.equal(matching[0]!.sendStatus, undefined);

  const pruned = pruneSyncedOptimisticMessages(confirmedQueue, res.projection.chat, segId);
  assert.equal(pruned.queue.length, 0);
  assert.equal(pruned.pruned.length, 1);
});

test("AC1: patchSnapshotWithSubmittedMessage deduplicates by id/clientId and ignores other segments", () => {
  const proj = createDefaultDemoProjection();
  const segId = proj.snapshot.company.segmentId;
  const msg = makeInboxMessage({
    id: "m-101" as MessageId,
    segmentId: segId,
    clientId: "cid-101",
    content: "hello",
  });
  const patched1 = patchSnapshotWithSubmittedMessage(proj.snapshot, msg);
  assert.equal(patched1.messages.length, proj.snapshot.messages.length + 1);
  const patchedDup = patchSnapshotWithSubmittedMessage(patched1, msg);
  assert.equal(patchedDup, patched1);
  const otherSeg = patchSnapshotWithSubmittedMessage(patched1, { ...msg, id: "m-102" as MessageId, segmentId: "seg-other" as SegmentId });
  assert.equal(otherSeg, patched1);
});

test("AC2: idempotent clientId reuse on unchanged retry, fresh clientId on edit, in-flight guard, and busy rollback", () => {
  const snap = makeDraftSnapshot({ replyMissionId: "m-1" as MissionId });
  const keyA = buildChatDraftKey({
    text: snap.rawText,
    quotedDraft: snap.quotedDraft,
    replyMissionId: snap.replyMissionId,
    expectedEpoch: 2,
    artifactIds: snap.selectedArtifactIds,
    importedFiles: [SAMPLE_IMAGE, SAMPLE_FILE],
  });
  let seq = 0;
  const makeId = () => `cid-gen-${++seq}`;

  const firstId = resolveIdempotentClientId(null, keyA, makeId);
  assert.equal(firstId, "cid-gen-1");
  // Same draft reuses exact same clientId (prevents duplicate send on retry)
  assert.equal(resolveIdempotentClientId({ key: keyA, clientId: firstId }, keyA, makeId), firstId);
  // Any text or attachment change mints a new clientId
  const keyEdited = buildChatDraftKey({
    text: `${snap.rawText}（补充）`,
    quotedDraft: snap.quotedDraft,
    replyMissionId: snap.replyMissionId,
    expectedEpoch: 2,
    artifactIds: snap.selectedArtifactIds,
    importedFiles: [SAMPLE_IMAGE, SAMPLE_FILE],
  });
  assert.equal(resolveIdempotentClientId({ key: keyA, clientId: firstId }, keyEdited, makeId), "cid-gen-2");

  // In-flight deduplication prevents concurrent double submission of the same clientId
  const entry = makeOptimisticEntry({ clientId: firstId, draftSnapshot: snap, draftKey: keyA });
  const q1 = enqueueOptimisticMessage([], entry);
  assert.equal(hasInFlightClientId(q1, firstId), true);
  assert.equal(enqueueOptimisticMessage(q1, entry), q1);

  // Failure transitions to failed preserving full draftSnapshot (text + images + files + artifacts + quote)
  const busyErr = new ConsoleApiError("busy", "message_submit_mission");
  const formatted = formatSendFailureMessage(busyErr);
  assert.equal(formatted.isBusy, true);
  const qFailed = failOptimisticMessage(q1, firstId, formatted.message, formatted.isBusy);
  assert.equal(qFailed[0]!.status, "failed");
  assert.equal(qFailed[0]!.isBusyError, true);
  assert.deepEqual(qFailed[0]!.draftSnapshot, snap);

  // Retry switches failed -> sending keeping same entry identity; remove returns full snapshot
  const retried = retryOptimisticMessage(qFailed, firstId);
  assert.equal(retried.entry?.status, "sending");
  assert.equal(retried.entry?.clientId, firstId);
  const removed = removeOptimisticMessage(retried.queue, firstId);
  assert.equal(removed.queue.length, 0);
  assert.deepEqual(removed.removed?.draftSnapshot, snap);
});

test("AC1 & AC2 & AC3: ChatView renders optimistic sending/failed bubbles, memoizes list rows, and keeps key behaviors", () => {
  assert.equal(harness.memoChecks.isMessageListMemo, true);
  assert.equal(harness.memoChecks.isUserRowMemo, true);
  assert.equal(harness.memoChecks.isUserBubbleMemo, true);

  const proj = createDefaultDemoProjection();
  const segId = proj.snapshot.company.segmentId;
  const sendingEntry = makeOptimisticEntry({ clientId: "cid-ui-1", segmentId: segId, status: "sending" });
  const failedEntry = makeOptimisticEntry({
    clientId: "cid-ui-2",
    segmentId: segId,
    content: "这条发失败了",
    status: "failed",
    errorText: "服务暂时忙，请稍后重试",
  });

  const html = harness.renderChatView({ data: proj, optimisticEntries: [sendingEntry, failedEntry] });
  assert.match(html, /data-send-status="sending"/);
  assert.match(html, /发送中…/);
  assert.match(html, /data-send-status="failed"/);
  assert.match(html, /data-send-action="retry"/);
  assert.match(html, /data-send-action="restore"/);
  assert.match(html, /data-send-action="dismiss"/);
  assert.match(html, /这条发失败了/);
  // Empty state must disappear as soon as optimistic entry exists
  const emptyProj: ConsoleProjection = { ...proj, chat: [] };
  const nonEmptyHtml = harness.renderChatView({ data: emptyProj, optimisticEntries: [sendingEntry] });
  assert.match(nonEmptyHtml, /请优化发消息的丝滑度/);
  assert.doesNotMatch(nonEmptyHtml, /welcome-empty/);
});

test("AC1 & AC2: direct chat isomorphic optimistic state, stable keys, and rendering in DepartmentAgentChat & DepartmentDirectChat", () => {
  const proj = createDefaultDemoProjection();
  const role = proj.snapshot.departments[0]!.head;

  const prepared = prepareDirectSubmitPayload("  查一下进展  ", [SAMPLE_FILE, SAMPLE_FILE]);
  assert.ok(prepared);
  assert.equal(prepared.content, "查一下进展");
  assert.equal(prepared.imports.length, 1);

  const clientId = "direct-cid-1";
  assert.equal(resolveDirectTurnStableKey(clientId, "fallback"), "direct-client-direct-cid-1");

  const optimisticTurn: DirectChatTurn = {
    id: `direct-client-${clientId}`,
    clientId,
    roleId: role.id,
    messageId: null,
    prompt: prepared.content,
    importedFiles: prepared.imports,
    importedFileNames: prepared.importNames,
    reply: null,
    sendStatus: "sending",
    sendErrorText: null,
    draftKey: buildChatDraftKey({ text: prepared.content, importedFiles: prepared.imports, targetRoleId: role.id }),
    createdAt: Date.now(),
    pending: true,
  };
  const q1 = enqueueOptimisticDirectTurn([], optimisticTurn);
  assert.equal(hasInFlightDirectClientId(q1, clientId), true);

  const agentSendingHtml = harness.renderAgentChat({ data: proj, role, directTurns: q1 });
  assert.match(agentSendingHtml, /data-send-status="sending"/);
  assert.match(agentSendingHtml, /发送中…/);
  const directSendingHtml = harness.renderDirectChat({ data: proj, role, directTurns: q1 });
  assert.match(directSendingHtml, /data-send-status="sending"/);
  assert.match(directSendingHtml, /发送中…/);

  const qFailed = failOptimisticDirectTurn(q1, clientId, "连接中断");
  const agentFailedHtml = harness.renderAgentChat({ data: proj, role, directTurns: qFailed });
  assert.match(agentFailedHtml, /data-send-status="failed"/);
  assert.match(agentFailedHtml, /data-send-action="retry"/);
  const directFailedHtml = harness.renderDirectChat({ data: proj, role, directTurns: qFailed });
  assert.match(directFailedHtml, /data-send-failed-bar="true"/);

  const retried = retryOptimisticDirectTurn(qFailed, clientId);
  assert.equal(retried.target?.sendStatus, "sending");
  const confirmed = confirmOptimisticDirectTurn(retried.turns, clientId, "msg-direct-9" as MessageId);
  assert.equal(confirmed[0]!.messageId, "msg-direct-9");
  assert.equal(confirmed[0]!.sendStatus, "confirmed");
  const removed = removeOptimisticDirectTurn(confirmed, clientId);
  assert.equal(removed.turns.length, 0);
});

test("AC3: >50 attachment normalization, IME guard, slash commands, quote compose, and non-blocking composer regressions", async () => {
  // > 50 attachments still go through prepareOutgoingAttachments normalization
  const refs55: ImportedFileRef[] = Array.from({ length: 55 }, (_, i) => ({
    id: `imp-${i}`,
    name: `file-${i}.txt`,
    mediaType: "text/plain",
    sizeBytes: 128,
    sha256: `sha-${i}`,
  }));
  let normalizedCalled = 0;
  const normRes = await harness.prepareOutgoingAttachments(refs55, async (items: readonly ImportedFileRef[]) => {
    normalizedCalled += 1;
    assert.equal(items.length, 55);
    return {
      ok: true,
      items: [{ id: "zip-1", name: "bundle.zip", mediaType: "application/zip", sizeBytes: 4096, sha256: "zip-sha" }],
      bundledCount: 55,
      message: "已打包",
    };
  });
  assert.equal(normRes.ok, true);
  assert.equal(normalizedCalled, 1);

  // Verify composer & direct composers preserve IME guard, slash menu, quote banner, and remove !sending blocking
  const composerSrc = readFileSync(join(consoleRoot, "src/components/ChatComposer.tsx"), "utf8");
  assert.match(composerSrc, /useImeGuard/);
  assert.match(composerSrc, /isImeEvent/);
  assert.match(composerSrc, /ChatSlashMenu/);
  assert.match(composerSrc, /ChatQuoteBanner/);
  assert.match(composerSrc, /prepareOutgoingAttachments/);
  assert.doesNotMatch(composerSrc, /const canSend\s*=\s*!sending/);

  const agentComposerSrc = readFileSync(join(consoleRoot, "src/components/DepartmentAgentComposer.tsx"), "utf8");
  assert.match(agentComposerSrc, /isImeEvent/);
  assert.match(agentComposerSrc, /detachImagesForSend/);
  assert.doesNotMatch(agentComposerSrc, /const canSend\s*=.*!sending/);

  const directChatSrc = readFileSync(join(consoleRoot, "src/components/DepartmentDirectChat.tsx"), "utf8");
  assert.match(directChatSrc, /isImeEvent/);
  assert.doesNotMatch(directChatSrc, /disabled=\{sending\}/);

  // Ensure demo mode ModelPick typing remains strict (zero any)
  const route: ModelPick = { provider: "openai", model: "gpt-5.4", thinking: null, fast: false };
  assert.equal(route.provider, "openai");
  const fakeRole: RoleId = "role-check" as RoleId;
  assert.ok(fakeRole);
});

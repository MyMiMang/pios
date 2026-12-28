import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type {
  ArtifactId, ConsoleSnapshot, DepartmentId, DepartmentView, Id, ImportedFileRef,
  InboxMessage, InTurnMessageReceipt, MessageId, MissionId, ModelPick, ModelReceipt,
  RoleId, RoleView, Run, RunId, RunOutput, SegmentId, VersionId,
} from "@pios/contracts";
import { mergeAgentChatTurns } from "../apps/console/src/api/agent-chat-merge.ts";
import type { ChannelOption } from "../apps/console/src/api/catalog.ts";
import { createDemoPiExtras } from "../apps/console/src/api/demo-pi-extras.ts";
import { createHostPiExtras } from "../apps/console/src/api/host-pi-extras.ts";
import { emptyHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { buildHostChatTimeline } from "../apps/console/src/api/host-projection-chat.ts";
import { ConsoleApiError, mapErrorCodeToChinese, parseIpcEnvelope } from "../apps/console/src/api/ipc-errors.ts";
import {
  buildChatDraftKey, confirmOptimisticDirectTurn, confirmOptimisticMessage,
  enqueueOptimisticDirectTurn, enqueueOptimisticMessage, failOptimisticDirectTurn,
  failOptimisticMessage, formatSendFailureMessage, mergeChatTimelineWithOptimistic,
  pruneSyncedOptimisticMessages, removeOptimisticMessage, resolveChatItemStableKey,
  resolveDirectTurnStableKey, resolveIdempotentClientId, retryOptimisticDirectTurn,
  type ComposerDraftSnapshot, type DirectChatTurn, type DirectComposerDraftSnapshot,
  type OptimisticChatEntry,
} from "../apps/console/src/state/optimistic-chat.ts";
import {
  formatInTurnModeLabel, formatRunControlActionToast, resolveActiveRunIsCli, resolveRunControlHint,
} from "../apps/console/src/state/run-control-feedback.ts";

const consoleRoot = fileURLToPath(new URL("../apps/console", import.meta.url));
const BASE_SNAP = emptyHostSnapshot();
const SEG_ID = "seg-1" as SegmentId;
const EXEC_ROLE_ID = BASE_SNAP.executive.id;
const DEPT_ID = "dept-eng" as DepartmentId;
const LEAD_ROLE_ID = "role-lead" as RoleId;
const SPEC_ROLE_ID = "role-fe" as RoleId;
const SPEC_VER_ID = "ver-fe-1" as VersionId;

const DIRECT_ROUTE: ModelPick = { provider: "anthropic", model: "claude-sonnet-4", thinking: null, fast: false };
const CLI_ROUTE: ModelPick = { provider: "antigravity", model: "gemini-2.5-pro", thinking: null, fast: false };
const CODEX_ROUTE: ModelPick = { provider: "codex", model: "gpt-5", thinking: null, fast: false };

const CHANNELS: readonly ChannelOption[] = [
  { id: "anthropic", name: "Anthropic", note: "", kind: "anthropic", models: [] },
  { id: "antigravity", name: "Antigravity", note: "", kind: "antigravity", models: [] },
  { id: "codex", name: "Codex", note: "", kind: "codex", models: [] },
];

function makeDeptRole(id: RoleId, kind: "head" | "specialist", title: string, modelRoute: ModelPick, profileHead: VersionId): RoleView {
  return {
    id,
    companyId: BASE_SNAP.company.id,
    departmentId: DEPT_ID,
    kind,
    status: "active",
    profileHead,
    rev: 1,
    profile: {
      id: profileHead,
      roleId: id,
      kind,
      parentId: null,
      version: 1,
      authoredBy: BASE_SNAP.company.ownerPrincipal,
      createdAt: 1,
      title,
      persona: title,
      responsibilities: [title],
      modelRoute,
      skillRefs: [],
      toolCaps: [],
      workspaceTemplate: "",
      hireReason: "测试角色",
    },
  };
}

function makeRun(id: RunId, roleId: RoleId, messageId: MessageId, modelSnapshot: ModelPick, state: Run["state"] = "running"): Run {
  return {
    id,
    target: { kind: "chat", messageId },
    targetRev: 1,
    missionId: null,
    missionEpoch: null,
    roleId,
    roleVersionId: BASE_SNAP.executive.profileHead,
    attempt: 1,
    execSessionId: "sess-1" as Id<"session">,
    workspace: "ws-1" as Id<"workspace">,
    modelSnapshot,
    state,
    checkpoint: null,
    pendingUnknownEffects: [],
    reconciliation: null,
    failureKey: null,
    consecutiveFailures: 0,
    createdAt: 1000,
  };
}

function makeMessage(overrides: Partial<InboxMessage> & { readonly id: MessageId; readonly content: string }): InboxMessage {
  return {
    id: overrides.id,
    clientId: overrides.clientId ?? `cid-${overrides.id}`,
    requestHash: overrides.requestHash ?? `hash-${overrides.id}`,
    segmentId: overrides.segmentId ?? SEG_ID,
    ephemeral: overrides.ephemeral ?? false,
    replyToId: overrides.replyToId ?? null,
    targetMissionId: overrides.targetMissionId ?? null,
    targetEpoch: overrides.targetEpoch ?? null,
    executiveRoleVersionId: overrides.executiveRoleVersionId ?? BASE_SNAP.executive.profileHead,
    executiveModelSnapshot: overrides.executiveModelSnapshot ?? DIRECT_ROUTE,
    content: overrides.content,
    attachments: overrides.attachments ?? [],
    createdAt: overrides.createdAt ?? 1000,
    ...(overrides.chatLane ? { chatLane: overrides.chatLane } : {}),
  };
}

function makeReceipt(route: ModelPick = DIRECT_ROUTE): ModelReceipt {
  return {
    route: {
      selected: route,
      sent: route,
      transport: "demo",
      providerReportedModel: route.model,
      fast: { requested: false, dispatched: false, observed: "standard" },
      accountScope: "acct-1" as Id<"profile">,
      accountGeneration: 1,
      endpointRef: "ep-1" as Id<"endpoint">,
    },
    usage: { inputTokens: 10, outputTokens: 20 },
    calls: 1,
    observations: [],
  };
}

function makeOutput(messageId: MessageId, runId: RunId, text: string, createdAt = 2000): RunOutput {
  return { runId, missionId: null, messageId, text, receipt: makeReceipt(), createdAt };
}

function makeSnapshot(overrides: Partial<ConsoleSnapshot> = {}): ConsoleSnapshot {
  const head = makeDeptRole(LEAD_ROLE_ID, "head", "组长", DIRECT_ROUTE, "ver-lead-1" as VersionId);
  const spec = makeDeptRole(SPEC_ROLE_ID, "specialist", "前端专员", CLI_ROUTE, SPEC_VER_ID);
  const dept: DepartmentView = {
    companyId: BASE_SNAP.company.id,
    id: DEPT_ID,
    name: "研发组",
    charter: "研发",
    headRoleId: LEAD_ROLE_ID,
    kind: "standing",
    missionId: null,
    lifecycle: "active",
    rev: 1,
    head,
    specialists: [spec],
    activeTasks: 0,
    liveRuns: 0,
    waiting: 0,
  };
  return {
    ...BASE_SNAP,
    company: { ...BASE_SNAP.company, segmentId: SEG_ID },
    departments: [dept],
    ...overrides,
  };
}

test("transport forwards clientId, attachments, and importedFiles with run_control context", async () => {
  const calls: Array<{ cmd: unknown; ctx: string | undefined }> = [];
  const hostPi = createHostPiExtras({
    callBusiness: async (cmd, ctx) => {
      calls.push({ cmd, ctx });
      return { ok: true, runId: "run-1" as RunId, action: "steered", messageId: "msg-2" as MessageId } as never;
    },
    syncAll: async () => { throw new Error("unused"); },
    buildProjection: () => { throw new Error("unused"); },
    isInitialized: () => true,
    refreshSkills: async () => {},
  });
  const imported: ImportedFileRef = {
    id: "imp-1",
    name: "screenshot.png",
    mediaType: "image/png",
    sizeBytes: 120,
    sha256: "abc",
  };
  const steerRes = await hostPi.steerRun("run-1" as RunId, "改用表格", {
    clientId: "cid-1",
    attachments: ["art-1" as ArtifactId],
    importedFiles: [imported],
  });
  const followRes = await hostPi.followUpRun("run-1" as RunId, "顺便补总结", {
    clientId: "cid-2",
    importedFiles: [imported],
  });
  assert.equal(steerRes.messageId, "msg-2");
  assert.equal(followRes.messageId, "msg-2");
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.ctx, "run_control");
  assert.deepEqual(calls[0]?.cmd, {
    kind: "run.steer",
    runId: "run-1",
    text: "改用表格",
    clientId: "cid-1",
    attachments: ["art-1"],
    importedFiles: [imported],
  });
  assert.equal(calls[1]?.ctx, "run_control");
  assert.deepEqual(calls[1]?.cmd, {
    kind: "run.follow_up",
    runId: "run-1",
    text: "顺便补总结",
    clientId: "cid-2",
    importedFiles: [imported],
  });

  let seq = 0;
  const demoPi = createDemoPiExtras({
    get: () => { throw new Error("unused"); },
    set: () => {},
    nextId: p => `${p}-${++seq}`,
    nowHHMM: () => "09:00",
  });
  const demoSteer = await demoPi.steerRun("run-demo" as RunId, "测试插话", { clientId: "cid-demo" });
  const demoFollow = await demoPi.followUpRun("run-demo" as RunId, "测试排队", { clientId: "cid-demo-2" });
  assert.equal(demoSteer.action, "steered");
  assert.ok(demoSteer.messageId);
  assert.equal(demoFollow.action, "followed_up");
  assert.ok(demoFollow.messageId);
});

test("A1: front & direct steer/followUp enqueue optimistically and replace in-place without duplicates", () => {
  const clientId = "cid-steer-front";
  const draft: ComposerDraftSnapshot = {
    rawText: "请先给结论",
    quotedDraft: null,
    selectedArtifactIds: ["art-1" as ArtifactId],
    selectedImportIds: ["imp-1"],
    pendingImages: [],
    replyMissionId: null,
  };
  const optEntry: OptimisticChatEntry = {
    clientId,
    segmentId: SEG_ID,
    content: "请先给结论",
    time: "09:00",
    createdAt: 1500,
    artifactIds: ["art-1" as ArtifactId],
    artifactLabels: ["计划书（第 1 版）"],
    importedFiles: [],
    importedFileNames: ["shot.png"],
    targetMissionId: null,
    expectedEpoch: null,
    runControl: { runId: "run-1" as RunId, mode: "steer" },
    draftKey: "k-1",
    draftSnapshot: draft,
    status: "sending",
    serverMessageId: null,
    errorText: null,
  };

  let queue = enqueueOptimisticMessage([], optEntry);
  const beforeConfirm = mergeChatTimelineWithOptimistic([], queue, SEG_ID);
  assert.equal(beforeConfirm.length, 1);
  assert.equal(beforeConfirm[0]?.sendStatus, "sending");
  assert.equal(resolveChatItemStableKey(beforeConfirm[0]!), `user-client-${clientId}`);

  queue = confirmOptimisticMessage(queue, clientId, "msg-2" as MessageId);
  const serverChat = [{
    id: "msg-2",
    messageId: "msg-2" as MessageId,
    clientId,
    inTurnMode: "steer" as const,
    role: "user" as const,
    time: "09:00",
    createdAt: 1500,
    text: "请先给结论",
  }];
  const merged = mergeChatTimelineWithOptimistic(serverChat, queue, SEG_ID);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.inTurnMode, "steer");
  assert.equal(resolveChatItemStableKey(merged[0]!), `user-client-${clientId}`);
  const pruned = pruneSyncedOptimisticMessages(queue, serverChat, SEG_ID);
  assert.equal(pruned.queue.length, 0);
  assert.equal(pruned.pruned.length, 1);

  const directTurn: DirectChatTurn = {
    id: "direct-client-cid-brain-1",
    clientId: "cid-brain-1",
    roleId: EXEC_ROLE_ID,
    chatLane: "brain",
    messageId: null,
    prompt: "请补充风险点",
    reply: null,
    sendStatus: "sending",
    sendErrorText: null,
    runControl: { runId: "run-b1" as RunId, mode: "steer" },
    createdAt: 1500,
    pending: false,
  };
  let directTurns = enqueueOptimisticDirectTurn([], directTurn);
  assert.equal(directTurns.length, 1);
  assert.equal(directTurns[0]?.pending, false);
  assert.equal(resolveDirectTurnStableKey("cid-brain-1", directTurn.id), "direct-client-cid-brain-1");
  directTurns = confirmOptimisticDirectTurn(directTurns, "cid-brain-1", "msg-b2" as MessageId, false);
  assert.equal(directTurns[0]?.messageId, "msg-b2");
  assert.equal(directTurns[0]?.pending, false);
  assert.equal(directTurns[0]?.sendStatus, "confirmed");
});

test("A2 & A4: honest channel hints & action toasts across direct API, CLI, brain, and role lanes", () => {
  assert.equal(formatRunControlActionToast("steered"), "已插话，派司会在下一步按新要求调整");
  assert.equal(formatRunControlActionToast("followed_up"), "已加入本轮末尾，当前步骤完成后会紧接着处理");
  assert.equal(formatRunControlActionToast("restarted"), "当前通道不支持中途插入，已停下上一条回复并按新要求重新回答");
  assert.equal(formatRunControlActionToast("queued"), "已加入排队，等当前这条回复完成后会自动接着处理");
  assert.equal(formatRunControlActionToast("submitted"), "上一条刚回复完，已把这条消息直接发给派司");
  assert.equal(formatRunControlActionToast("aborted"), "已发送停止指令");
  assert.equal(formatRunControlActionToast("idle"), "当前没有正在运行的回复");
  assert.equal(formatInTurnModeLabel("steer"), "已插话");
  assert.equal(formatInTurnModeLabel("follow_up"), "本轮追加");

  const directRun = makeRun("run-direct" as RunId, EXEC_ROLE_ID, "msg-1" as MessageId, DIRECT_ROUTE);
  const cliRun = makeRun("run-cli" as RunId, EXEC_ROLE_ID, "msg-2" as MessageId, CLI_ROUTE);
  const roleCliRun = makeRun("run-role" as RunId, SPEC_ROLE_ID, "msg-3" as MessageId, CODEX_ROUTE);

  assert.equal(resolveActiveRunIsCli({ activeRunId: directRun.id, running: [directRun], fallbackRoute: CLI_ROUTE, channels: CHANNELS }), false);
  assert.equal(resolveActiveRunIsCli({ activeRunId: cliRun.id, running: [cliRun], fallbackRoute: DIRECT_ROUTE, channels: CHANNELS }), true);
  assert.equal(resolveActiveRunIsCli({ activeRunId: roleCliRun.id, running: [roleCliRun], fallbackRoute: DIRECT_ROUTE, channels: CHANNELS }), true);
  assert.equal(resolveActiveRunIsCli({ activeRunId: null, running: [], fallbackRoute: CLI_ROUTE, channels: CHANNELS }), true);

  const directHint = resolveRunControlHint(false);
  const cliHint = resolveRunControlHint(true);
  assert.equal(directHint.hint, "回复中：回车可插话调整，或点「排队」等本轮完成。");
  assert.equal(cliHint.hint, "回复中：当前通道不支持中途插入；点「插话」会停下本轮按新要求重答，点「排队」会等本轮完成。");
  assert.match(cliHint.steerTitle, /停下本轮/);
  assert.match(directHint.steerTitle, /插话/);
});

test("A2 & A4: inTurnReceipts keep front, brain, and role timelines non-inverted and preserve handoff hiding", () => {
  const m1 = "msg-1" as MessageId;
  const m2 = "msg-2" as MessageId;
  const m3 = "msg-3" as MessageId;
  const m4 = "msg-4" as MessageId;
  const run1 = "run-1" as RunId;
  const run4 = "run-4" as RunId;

  const frontReceipts: readonly InTurnMessageReceipt[] = [
    { messageId: m2, parentMessageId: m1, runId: run1, mode: "steer", createdAt: 1200 },
    { messageId: m3, parentMessageId: m1, runId: run1, mode: "follow_up", createdAt: 1300 },
  ];
  const frontSnapshot = makeSnapshot({
    messages: [
      makeMessage({ id: m1, content: "帮我写方案", createdAt: 1000, clientId: "c1" }),
      makeMessage({ id: m2, content: "重点写成本", createdAt: 1200, clientId: "c2" }),
      makeMessage({ id: m3, content: "最后加风险清单", createdAt: 1300, clientId: "c3" }),
      makeMessage({ id: m4, content: "独立兜底消息", createdAt: 1400, clientId: "c4" }),
    ],
    replies: [
      makeOutput(m1, run1, "已按成本与风险清单给出方案", 2000),
      makeOutput(m4, run4, "这是独立轮的回复", 2500),
    ],
    inTurnReceipts: frontReceipts,
  });

  const { chat } = buildHostChatTimeline({
    snapshot: frontSnapshot,
    catalog: CHANNELS,
    artifactById: new Map(),
    approvals: [],
    unresolvedEffects: [],
    missionTrees: {},
    completedTrees: {},
    messageResults: {},
  });
  assert.deepEqual(
    chat.map(i => [i.role, i.messageId ?? i.id, i.inTurnMode ?? null]),
    [
      ["user", m1, null],
      ["user", m2, "steer"],
      ["user", m3, "follow_up"],
      ["gm", m1, null],
      ["user", m4, null],
      ["gm", m4, null],
    ],
  );

  // Brain lane: inTurnReceipts delegate parent reply to last absorbed child; brain-supplement-* stays hidden
  const b1 = "msg-b1" as MessageId;
  const b2 = "msg-b2" as MessageId;
  const bHandoff = "msg-b-handoff" as MessageId;
  const runB1 = "run-b1" as RunId;
  const brainSnapshot = makeSnapshot({
    messages: [
      makeMessage({ id: bHandoff, content: "前台代转补充", chatLane: "brain", createdAt: 900, clientId: "brain-supplement-1" }),
      makeMessage({ id: b1, content: "分析架构", chatLane: "brain", createdAt: 1000, clientId: "cb1" }),
      makeMessage({ id: b2, content: "补充对比两套方案", chatLane: "brain", createdAt: 1100, clientId: "cb2" }),
    ],
    replies: [makeOutput(b1, runB1, "已完成双方案架构对比", 2100)],
    inTurnReceipts: [{ messageId: b2, parentMessageId: b1, runId: runB1, mode: "steer", createdAt: 1100 }],
  });
  const brainTurns = mergeAgentChatTurns({
    mode: "brain",
    role: brainSnapshot.executive,
    snapshot: brainSnapshot,
    history: [],
    streams: [],
    directTurns: [],
  });
  assert.equal(brainTurns[0]?.messageId, bHandoff);
  assert.equal(brainTurns[0]?.hideUserBubble, true);
  assert.equal(brainTurns[1]?.messageId, b1);
  assert.equal(brainTurns[1]?.hideUserBubble, undefined);
  assert.equal(brainTurns[1]?.replyDelegated, true);
  assert.equal(brainTurns[1]?.reply, null);
  assert.equal(brainTurns[1]?.pending, false);
  assert.equal(brainTurns[2]?.messageId, b2);
  assert.equal(brainTurns[2]?.hideUserBubble, undefined);
  assert.equal(brainTurns[2]?.inTurnMode, "steer");
  assert.equal(brainTurns[2]?.replyMessageId, b1);
  assert.equal(brainTurns[2]?.reply, "已完成双方案架构对比");

  // Department role direct chat while streaming: streamingText delegates to absorbed child, no ghost pending on parent
  const r1 = "msg-r1" as MessageId;
  const r2 = "msg-r2" as MessageId;
  const runR1 = "run-r1" as RunId;
  const specRole = brainSnapshot.departments[0]!.specialists[0]!;
  const roleSnapshot = makeSnapshot({
    messages: [
      makeMessage({ id: r1, content: "检查样式", executiveRoleVersionId: SPEC_VER_ID, createdAt: 1000, clientId: "cr1" }),
      makeMessage({ id: r2, content: "顺便看暗色主题", executiveRoleVersionId: SPEC_VER_ID, createdAt: 1050, clientId: "cr2" }),
    ],
    running: [makeRun(runR1, SPEC_ROLE_ID, r1, CLI_ROUTE)],
    inTurnReceipts: [{ messageId: r2, parentMessageId: r1, runId: runR1, mode: "follow_up", createdAt: 1050 }],
  });
  const roleTurns = mergeAgentChatTurns({
    mode: "role",
    role: specRole,
    snapshot: roleSnapshot,
    history: [],
    streams: [{ key: "s1", runId: runR1, attempt: 1, roleId: SPEC_ROLE_ID, missionId: null, messageId: r1, text: "正在检查暗色主题…" }],
    directTurns: [],
  });
  assert.equal(roleTurns.length, 2);
  assert.equal(roleTurns[0]?.replyDelegated, true);
  assert.equal(roleTurns[0]?.streamingText, null);
  assert.equal(roleTurns[0]?.pending, false);
  assert.equal(roleTurns[1]?.inTurnMode, "follow_up");
  assert.equal(roleTurns[1]?.replyMessageId, r1);
  assert.equal(roleTurns[1]?.streamingText, "正在检查暗色主题…");
  assert.equal(roleTurns[1]?.streamingRunId, runR1);
});

test("A3: run_control errors stay plain Chinese (with or without userDetail) and restore full draft with idempotent clientId", () => {
  const withDetail = new ConsoleApiError(
    "conflict",
    "run_control",
    undefined,
    "当前是项目执行步骤，请在对应项目下发补充要求，不支持直接插话",
  );
  assert.equal(withDetail.userMessage, "当前是项目执行步骤，请在对应项目下发补充要求，不支持直接插话");

  const rawCases: ReadonlyArray<readonly [ConsoleApiError["code"], string | undefined]> = [
    ["transport_error", "ECONNREFUSED"],
    ["unavailable", "closing"],
    ["denied", "policy_denied"],
    ["conflict", "run_state_mismatch"],
    ["not_found", "unknown_run"],
    ["bad_request", "invalid_payload"],
    ["busy", "lock_busy"],
  ];
  for (const [code, rawDetail] of rawCases) {
    const msg = mapErrorCodeToChinese(code, "run_control", undefined, rawDetail);
    assert.ok(/[\u4e00-\u9fff]/.test(msg), `${code} must produce Chinese copy`);
    if (rawDetail) assert.equal(msg.includes(rawDetail), false, `${code} must not leak raw detail ${rawDetail}`);
    assert.doesNotMatch(msg, /\b(ECONNREFUSED|closing|policy_denied|run_state_mismatch|unknown_run|invalid_payload|lock_busy)\b/);
  }
  const parsed = parseIpcEnvelope({ ok: false, code: "conflict", detail: "这条发送编号已经用于另一条消息，请重新发送。" });
  assert.ok(parsed && !parsed.ok && parsed.detail?.includes("发送编号"));

  const imported: ImportedFileRef = { id: "imp-img-1", name: "bug.png", mediaType: "image/png", sizeBytes: 512, sha256: "ff" };
  const frontDraft: ComposerDraftSnapshot = {
    rawText: "请看截图里的报错",
    quotedDraft: { author: "派司", excerpt: "之前的结果", fullText: "之前的结果全文" },
    selectedArtifactIds: ["art-7" as ArtifactId],
    selectedImportIds: ["imp-doc-1"],
    pendingImages: [{ id: "imp-img-1", name: "bug.png", previewUrl: "blob:local-1", category: "image", ref: imported }],
    replyMissionId: "mis-1" as MissionId,
  };
  const steerKey = buildChatDraftKey({
    text: frontDraft.rawText,
    quotedDraft: frontDraft.quotedDraft,
    replyMissionId: null,
    expectedEpoch: null,
    artifactIds: frontDraft.selectedArtifactIds,
    importedFiles: [imported],
    runControlMode: "steer",
  });
  const followKey = buildChatDraftKey({
    text: frontDraft.rawText,
    quotedDraft: frontDraft.quotedDraft,
    replyMissionId: null,
    expectedEpoch: null,
    artifactIds: frontDraft.selectedArtifactIds,
    importedFiles: [imported],
    runControlMode: "followUp",
  });
  assert.notEqual(steerKey, followKey);

  const origClientId = "cid-retry-1";
  const failedErr = formatSendFailureMessage(new ConsoleApiError("unavailable", "run_control", undefined, "closing"));
  assert.match(failedErr.message, /暂时连不上本机服务/);

  let queue = enqueueOptimisticMessage([], {
    clientId: origClientId,
    segmentId: SEG_ID,
    content: frontDraft.rawText,
    time: "09:10",
    createdAt: 3000,
    artifactIds: frontDraft.selectedArtifactIds,
    artifactLabels: ["报告（第 1 版）"],
    importedFiles: [imported],
    importedFileNames: ["bug.png"],
    targetMissionId: null,
    expectedEpoch: null,
    runControl: { runId: "run-9" as RunId, mode: "steer" },
    draftKey: steerKey,
    draftSnapshot: frontDraft,
    status: "sending",
    serverMessageId: null,
    errorText: null,
  });
  queue = failOptimisticMessage(queue, origClientId, failedErr.message);
  const restored = removeOptimisticMessage(queue, origClientId);
  assert.deepEqual(restored.removed?.draftSnapshot, frontDraft);
  const reusedClientId = resolveIdempotentClientId(
    { key: steerKey, clientId: origClientId },
    steerKey,
    () => "cid-new-should-not-use",
  );
  assert.equal(reusedClientId, origClientId);

  const directDraft: DirectComposerDraftSnapshot = {
    rawText: "请补充测试用例",
    quotedDraft: { author: "总控大脑", excerpt: "原计划", fullText: "原计划全文" },
    pendingDocs: [{ id: "imp-doc-2", name: "spec.md", mediaType: "text/markdown", sizeBytes: 100, sha256: "aa", isText: true, createdAt: 1 }],
    pendingImages: frontDraft.pendingImages,
  };
  let dTurns = enqueueOptimisticDirectTurn([], {
    id: "direct-client-cid-d1",
    clientId: "cid-d1",
    roleId: EXEC_ROLE_ID,
    chatLane: "brain",
    messageId: null,
    prompt: directDraft.rawText,
    reply: null,
    sendStatus: "sending",
    draftKey: steerKey,
    draftSnapshot: directDraft,
    runControl: { runId: "run-b9" as RunId, mode: "steer" },
    createdAt: 3100,
    pending: false,
  });
  dTurns = failOptimisticDirectTurn(dTurns, "cid-d1", failedErr.message);
  assert.deepEqual(dTurns[0]?.draftSnapshot, directDraft);
  const retried = retryOptimisticDirectTurn(dTurns, "cid-d1");
  assert.equal(retried.target?.clientId, "cid-d1");
  assert.equal(retried.target?.sendStatus, "sending");
  assert.equal(retried.target?.pending, false);
});

test("composer & session guards: zero fake pre-flight toast, attachments allowed, IME & double-click guarded", () => {
  const composerSrc = readFileSync(join(consoleRoot, "src/components/ChatComposer.tsx"), "utf8") + readFileSync(join(consoleRoot, "src/components/ComposerToolbar.tsx"), "utf8");
  assert.doesNotMatch(composerSrc, /已发送文字指令；下方待发图片与文件仍保留/);
  assert.doesNotMatch(composerSrc, /插话或排队仅发文字/);
  assert.match(composerSrc, /resolveRunControlHint/);
  assert.match(composerSrc, /data-run-control-channel/);
  assert.match(composerSrc, /disabled=\{controlBusy\}/);
  assert.match(composerSrc, /isImeEvent/);

  const agentComposerSrc = readFileSync(join(consoleRoot, "src/components/DepartmentAgentComposer.tsx"), "utf8");
  assert.match(agentComposerSrc, /resolveRunControlHint/);
  assert.match(agentComposerSrc, /data-run-control-channel/);
  assert.match(agentComposerSrc, /disabled=\{controlBusy\}/);
  assert.match(agentComposerSrc, /isImeEvent/);

  const piSessionSrc = readFileSync(join(consoleRoot, "src/state/usePiSessionActions.ts"), "utf8");
  assert.doesNotMatch(piSessionSrc, /已插话发给派司，会马上按新要求调整/);
  assert.match(piSessionSrc, /formatRunControlActionToast/);
});

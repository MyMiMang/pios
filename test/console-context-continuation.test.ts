import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  CompanyId, ConsoleSnapshot, DepartmentId, DepartmentView, Id, IncidentId, IncidentRecord,
  MessageId, Mission, MissionId, MissionTree, ModelPick, RoleId, RoleView, Run, RunId,
  Task, TaskId, VersionId,
} from "@pios/contracts";
import {
  buildRunDiagnosticSummary, formatRunFailureText, type RunFailureScope,
} from "../apps/console/src/api/chat-format.ts";
import {
  classifyContextContinuationEvent,
  formatContextFailureByScope,
  resolveRunContinuationNotice,
  type ContextContinuationEventLike,
} from "../apps/console/src/api/context-continuation-format.ts";
import { emptyHostSnapshot, projectHostSnapshot } from "../apps/console/src/api/host-projection.ts";
import { buildRoleWorklog, type RoleWorklogModel } from "../apps/console/src/api/role-worklog.ts";
import {
  classifySelfHealEvent,
  collectMissionLifecycleUpdates,
  collectMissionSelfHealSignals,
  formatSelfHealEventSummary,
  resolveExecutionHealthBadge,
} from "../apps/console/src/api/self-heal-format.ts";
import { formatIncident } from "../apps/console/src/api/supervision-format.ts";

interface ContinuationRenderHarness {
  readonly renderWorklogPanel: (worklog: RoleWorklogModel, displayName: string) => string;
  readonly renderChatErrorBubble: (props: {
    readonly text: string;
    readonly failureKey?: string;
    readonly scope?: RunFailureScope;
    readonly gmModelLabel?: string;
    readonly time?: string;
  }) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const virtualId = "\0console-context-continuation-harness.tsx";
const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatErrorBubble } from "/src/components/ChatCards.tsx";
import { RoleWorklogPanel } from "/src/components/RoleWorklogPanel.tsx";

export const renderWorklogPanel = (worklog, displayName) =>
  renderToStaticMarkup(createElement(RoleWorklogPanel, { worklog, displayName }));

export const renderChatErrorBubble = (props) =>
  renderToStaticMarkup(createElement(ChatErrorBubble, props));
`;

let vite: ViteDevServer | null = null;
let harness: ContinuationRenderHarness;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-context-continuation-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  harness = (await vite.ssrLoadModule(virtualId)) as ContinuationRenderHarness;
});

after(async () => {
  await vite?.close();
});

const CONTEXT_SCOPED_CODES = [
  "context_budget_exceeded",
  "context_too_long",
  "request_too_large",
  "turn_failed",
  "adapter_failed",
  "inactive_session",
  "session_already_used",
] as const;

const FORBIDDEN_CHAT_COPY_IN_TASK_RE = /翻篇|新话题|输入框下方/;
const MODEL_PICK: ModelPick = { provider: "api", model: "gemini-3-flash", thinking: "medium", fast: false };

function makeRoleFixture() {
  const base = emptyHostSnapshot();
  const coId = base.company.id as CompanyId;
  const deptId = "dept-eng" as DepartmentId;
  const headId = "role-head" as RoleId;
  const spId = "role-fe" as RoleId;
  const missionId = "mis-ctx-1" as MissionId;
  const taskId = "task-ctx-1" as TaskId;
  const makeRole = (id: RoleId, kind: "head" | "specialist", title: string): RoleView => ({
    id, companyId: coId, departmentId: deptId, kind, status: "active", rev: 1, profileHead: (`ver-${id}`) as VersionId,
    profile: {
      id: (`ver-${id}`) as VersionId, roleId: id, kind, parentId: null, version: 1, authoredBy: "owner" as Id<"owner">,
      createdAt: 1000, title, responsibilities: ["前端研发"], persona: "克制清晰", modelRoute: MODEL_PICK,
      skillRefs: [], toolCaps: [], workspaceTemplate: "default", hireReason: "测试",
    },
  });
  const head = makeRole(headId, "head", "研发组长");
  const fe = makeRole(spId, "specialist", "前端专员");
  const dept: DepartmentView = {
    id: deptId, companyId: coId, name: "研发部", kind: "standing", charter: "研发", headRoleId: headId,
    missionId: null, lifecycle: "active", rev: 1, head, specialists: [fe], activeTasks: 1, liveRuns: 1, waiting: 0,
  };
  const mission: Mission = {
    id: missionId, depth: 0, companyId: coId, executiveRoleId: base.executive.id,
    sourceMessageId: "msg-ctx-1" as MessageId, title: "上下文交棒投影验证", goal: "完成任务级上下文续接与报错作用域分流",
    acceptance: [], hardConstraints: [], controlState: "active", epoch: 1, rev: 1, resultArtifactId: null,
  };
  const task: Task = {
    id: taskId, missionId, departmentId: deptId, depth: 2, parentTaskId: "task-head" as TaskId,
    ownerRoleId: spId, effectiveOwnerRoleId: spId, assignedByRunId: "run-head" as RunId,
    spec: { title: "上下文续接与报错分流", instructions: "完成续接状态投影", hardConstraints: [] },
    criteriaIds: [], rev: 1, resultArtifactId: null, reviewNote: null, state: "running",
  };
  const snapshot: ConsoleSnapshot = {
    ...base,
    departments: [dept],
    missions: [mission],
    tasks: [task],
    messages: [{
      id: "msg-ctx-1" as MessageId, clientId: "cid-1", requestHash: "hash-1",
      segmentId: base.company.segmentId, ephemeral: false, replyToId: null,
      targetMissionId: null, targetEpoch: null, content: "推进上下文续接改造", attachments: [],
      createdAt: 1000, executiveRoleVersionId: base.executive.profileHead, executiveModelSnapshot: MODEL_PICK,
    }],
  };
  return { snapshot, dept, fe, head, mission, task, missionId, taskId };
}

function makeTaskRun(overrides: Partial<Run> & { readonly id: RunId; readonly taskId: TaskId; readonly missionId: MissionId; readonly roleId: RoleId }): Run {
  const { taskId, ...rest } = overrides;
  return {
    target: { kind: "task", taskId },
    targetRev: 1,
    missionEpoch: 1,
    roleVersionId: `ver-${overrides.roleId}` as VersionId,
    attempt: 1,
    execSessionId: `sess-${overrides.id}` as Id<"session">,
    workspace: `ws-${overrides.id}` as Id<"workspace">,
    modelSnapshot: MODEL_PICK,
    state: "succeeded",
    checkpoint: null,
    pendingUnknownEffects: [],
    reconciliation: null,
    failureKey: null,
    consecutiveFailures: 0,
    createdAt: 10_000,
    ...rest,
  };
}

test("1. task scope context/session failures give plain Chinese without chat-only 翻篇/新话题/输入框下方 copy", () => {
  const taskFallback = formatRunFailureText("unmapped_ctx_xyz", "task");
  const seen = new Set<string>();

  for (const code of CONTEXT_SCOPED_CODES) {
    const direct = formatContextFailureByScope(code, "task");
    const taskText = formatRunFailureText(code, "task");
    const defaultText = formatRunFailureText(code);
    assert.ok(direct, `${code} must be handled by formatContextFailureByScope`);
    assert.equal(taskText, direct);
    assert.equal(defaultText, taskText, `${code} default scope must stay task`);
    assert.notEqual(taskText, taskFallback);
    assert.doesNotMatch(taskText, FORBIDDEN_CHAT_COPY_IN_TASK_RE, `${code} task copy leaked chat wording`);
    assert.equal(taskText.includes(code), false, `${code} task copy leaked raw English code`);
    assert.ok(taskText.length >= 20, `${code} task copy should be informative plain Chinese`);
    assert.equal(seen.has(taskText), false, `${code} task copy should be distinct`);
    seen.add(taskText);

    const diag = buildRunDiagnosticSummary({
      failureKey: code,
      modelLabel: "Gemini 3 Flash",
      time: "09:30",
      runId: "run-ctx-task-1",
      scope: "task",
    });
    assert.equal(diag.code, code);
    assert.equal(diag.headline, taskText);
    assert.doesNotMatch(diag.headline, FORBIDDEN_CHAT_COPY_IN_TASK_RE);
    assert.doesNotMatch(diag.copyText, FORBIDDEN_CHAT_COPY_IN_TASK_RE);
    assert.match(diag.copyText, new RegExp(`说明：${taskText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  }

  assert.equal(formatContextFailureByScope("quota_exhausted", "task"), null);
  assert.equal(formatContextFailureByScope("", "task"), null);
  assert.equal(formatContextFailureByScope(null, "chat"), null);
});

test("2. chat scope preserves accurate conversational guidance including 翻篇/新话题 where appropriate", () => {
  for (const code of CONTEXT_SCOPED_CODES) {
    const chatText = formatRunFailureText(code, "chat");
    assert.equal(chatText, formatContextFailureByScope(code, "chat"));
    assert.match(chatText, /翻篇/);
    assert.match(chatText, /新话题/);
    assert.equal(chatText.includes(code), false, `${code} chat copy must not leak raw code`);

    const diag = buildRunDiagnosticSummary({ failureKey: code, scope: "chat", runId: "run-ctx-chat-1" });
    assert.equal(diag.headline, chatText);
    assert.match(diag.copyText, /翻篇/);
  }
  assert.match(formatRunFailureText("context_budget_exceeded", "chat"), /对话历史与附件超出该渠道的最大容量限制/);
  assert.match(formatRunFailureText("context_too_long", "chat"), /对话和附件内容超过了模型上下文上限/);
  assert.match(formatRunFailureText("request_too_large", "chat"), /体积超出了模型渠道允许的上限/);
  assert.match(formatRunFailureText("turn_failed", "chat"), /模型会话未能正常完成.*输入框下方切换其他模型/);
});

test("3. supervision-format incidents use task scope and never emit chat 翻篇 copy", () => {
  for (const code of CONTEXT_SCOPED_CODES) {
    const incident: IncidentRecord = {
      id: `inc-${code}` as IncidentId,
      missionId: "mis-sup-1" as MissionId,
      taskId: "task-sup-1" as TaskId,
      runId: "run-sup-1" as RunId,
      ownerRoleId: "role-fe" as RoleId,
      supervisorRoleId: "role-head" as RoleId,
      kind: "run_failed",
      severity: "error",
      failureKey: code,
      detail: { reason: code, occurrences: 2 },
      state: "open",
      resolutionNote: null,
      escalatedTo: null,
      createdAt: 1000,
      updatedAt: 2000,
      resolvedAt: null,
    };
    const formatted = formatIncident(incident, { "role-fe": "前端专员", "role-head": "研发组长" });
    assert.doesNotMatch(formatted.summaryText, FORBIDDEN_CHAT_COPY_IN_TASK_RE, `${code} incident leaked chat copy`);
    assert.equal(formatted.summaryText.includes(code), false, `${code} incident leaked raw failureKey`);
    assert.match(formatted.summaryText, /累计发生 2 次/);
  }
});

test("4. self-heal-format classifies task.handoff, context.continuation and context_too_long self-heal as non-error progress", () => {
  const { snapshot, missionId } = makeRoleFixture();
  const cases: readonly { readonly event: ContextContinuationEventLike; readonly expectedPhase: string; readonly match: RegExp }[] = [
    { event: { kind: "task.handoff", missionId, payload: { phase: "checkpoint", trigger: "model" } }, expectedPhase: "checkpoint", match: /阶段检查点.*干净交棒/ },
    { event: { kind: "task.handoff", missionId, payload: { phase: "rotating", trigger: "host_rotate" } }, expectedPhase: "rotating", match: /自动交棒续接/ },
    { event: { kind: "task.handoff", missionId, payload: { phase: "resumed" } }, expectedPhase: "resumed", match: /自动整理上下文.*干净会话.*续接/ },
    { event: { kind: "task.handoff", missionId, payload: { phase: "compacted" } }, expectedPhase: "compacted", match: /压缩上下文/ },
    { event: { kind: "task.handoff", missionId, payload: { trigger: "host_rotate" } }, expectedPhase: "handoff", match: /自动整理上下文.*交棒续接/ },
    { event: { kind: "context.continuation", missionId, payload: { phase: "checkpoint" } }, expectedPhase: "checkpoint", match: /阶段检查点.*干净交棒/ },
    { event: { kind: "context.continuation", missionId, payload: { phase: "rotating", trigger: "host_rotate" } }, expectedPhase: "rotating", match: /自动整理.*干净会话/ },
    { event: { kind: "context.continuation", missionId, payload: { phase: "resumed", epoch: 2 } }, expectedPhase: "resumed", match: /自动整理上下文.*续接推进/ },
    { event: { kind: "run.self_heal_scheduled", missionId, payload: { failureKey: "context_too_long", attempt: 2 } }, expectedPhase: "scheduled", match: /上下文触顶.*干净会话续接.*第 2 轮/ },
    { event: { kind: "run.self_heal_scheduled", missionId, payload: { failureKey: "context_budget_exceeded" } }, expectedPhase: "scheduled", match: /上下文触顶.*干净会话/ },
  ];

  for (const item of cases) {
    const direct = classifyContextContinuationEvent(item.event);
    assert.ok(direct, `${item.event.kind} must classify as context continuation`);
    assert.equal(direct.phase, item.expectedPhase);
    assert.equal(direct.kind, "self_healing");
    assert.match(direct.summary, item.match);
    assert.doesNotMatch(direct.summary, /翻篇|context_too_long|context_budget_exceeded|host_rotate|需老板拍板/i);

    const signal = classifySelfHealEvent(item.event);
    assert.ok(signal);
    assert.equal(signal.kind, "self_healing");
    assert.equal(signal.summary, direct.summary);
    assert.equal(formatSelfHealEventSummary(item.event), direct.summary);

    const badge = resolveExecutionHealthBadge({ missionState: "active", latestSignal: signal });
    assert.ok(badge);
    assert.equal(badge.kind, "self_healing");
    assert.equal(badge.tone, "accent");
    assert.notEqual(badge.tone, "danger");
    assert.equal(badge.detail, direct.summary);
  }

  // Generic run.self_heal_scheduled without context failureKey stays handled by standard self-heal copy.
  assert.equal(classifyContextContinuationEvent({ kind: "run.self_heal_scheduled", payload: { attempt: 2 } }), null);
  assert.match(classifySelfHealEvent({ kind: "run.self_heal_scheduled", payload: { attempt: 2 } })?.summary ?? "", /自动自愈.*第 2 次/);

  // Mission lifecycle & host projection surface non-error continuation progress and clear after completion.
  const handoffEvt: ContextContinuationEventLike = {
    kind: "context.continuation",
    missionId,
    createdAt: 5000,
    payload: { phase: "resumed", trigger: "host_rotate", runId: "run-1", epoch: 1 },
  };
  const signals = collectMissionSelfHealSignals([handoffEvt]);
  assert.equal(signals[missionId]?.kind, "self_healing");
  assert.equal(signals[missionId]?.at, 5000);
  const updates = collectMissionLifecycleUpdates([handoffEvt]);
  assert.match(updates[missionId] ?? "", /自动整理上下文.*续接推进/);
  assert.equal(collectMissionLifecycleUpdates([handoffEvt, { kind: "task.passed", missionId }])[missionId], undefined);

  const proj = projectHostSnapshot({
    initialized: true, snapshot, runtimeView: null, cliStatus: null, toolPolicy: null,
    toolCapabilities: null, hostDriverStatus: null, importedFiles: [], skills: [],
    skillCatalog: null, mcpExtensions: [], ruleBook: null, evolution: null, workerScenes: [],
    releasedSummaries: {}, artifacts: [], missionTrees: {}, completedTrees: {}, messageResults: {},
    recentEvents: [handoffEvt],
  });
  const note = proj.missionNotes[missionId];
  assert.match(note?.latestUpdate ?? "", /自动整理上下文.*干净会话.*续接推进/);
  assert.equal(note?.executionHealth?.kind, "self_healing");
  assert.equal(note?.executionHealth?.tone, "accent");
});

test("5. role-worklog suppresses transient continuation errors and preserves genuine terminal task failures", () => {
  const { snapshot, dept, fe, mission, task, missionId, taskId } = makeRoleFixture();

  // (a) Host proactive handoff (succeeded + checkpoint.kind=host_handoff) + legacy superseded context_too_long + active attempt 3
  const r1 = makeTaskRun({
    id: "run-handoff-1" as RunId, taskId, missionId, roleId: fe.id, attempt: 1, state: "succeeded",
    checkpoint: { kind: "host_handoff", trigger: "host_rotate", summary: "已改完上半段", nextStep: "补齐回归测试并提交" },
    createdAt: 10_000,
  });
  const syntheticSecret = ["sk", "synthetic", "1234567890abcd"].join("-");
  const r2 = makeTaskRun({
    id: "run-legacy-2" as RunId, taskId, missionId, roleId: fe.id, attempt: 2, state: "failed",
    failureKey: "context_too_long", checkpoint: { kind: "context_overflow", nextStep: syntheticSecret },
    createdAt: 20_000,
  });
  const r3 = makeTaskRun({
    id: "run-next-3" as RunId, taskId, missionId, roleId: fe.id, attempt: 3, state: "running",
    createdAt: 30_000,
  });

  const tree: MissionTree = {
    root: mission, tasks: [task], dependencies: [], runs: [r1, r2, r3], outputs: [],
    approvals: [], artifacts: [], cursor: 10, incidents: [], heartbeats: [], unresolvedEffects: [], reviews: [],
  };
  const worklog = buildRoleWorklog({
    role: fe, department: dept, snapshot: { ...snapshot, running: [r3] },
    missionTrees: { [missionId]: tree }, streams: [], toolTraces: [],
  });
  const summaries = worklog.activeTasks[0]?.runSummaries ?? [];
  const s1 = summaries.find(s => s.runId === r1.id);
  const s2 = summaries.find(s => s.runId === r2.id);
  assert.ok(s1 && s2, "both handoff and superseded legacy attempts should appear in worklog");
  assert.equal(s1.failureText, null);
  assert.equal(s1.stateLabel, "已交棒续接");
  assert.match(s1.continuationText ?? "", /已保存阶段检查点并干净交棒.*第 3 轮.*补齐回归测试并提交/);
  assert.equal(s2.failureText, null);
  assert.equal(s2.stateLabel, "已交棒续接");
  assert.match(s2.continuationText ?? "", /本轮上下文已自动整理.*第 3 轮.*接力续接/);
  assert.doesNotMatch(s2.continuationText ?? "", /synthetic|翻篇/);

  // (b) Handoff gap before successor run exists: recentEvents continuation suppresses red failure flash
  const gapRun = makeTaskRun({
    id: "run-gap-1" as RunId, taskId, missionId, roleId: fe.id, attempt: 1, state: "failed",
    failureKey: "context_too_long", createdAt: 40_000,
  });
  const gapEvent: ContextContinuationEventLike = {
    kind: "run.self_heal_scheduled", missionId, at: 41_000,
    payload: { runId: gapRun.id, failureKey: "context_too_long", attempt: 2 },
  };
  const gapWorklog = buildRoleWorklog({
    role: fe, department: dept, snapshot,
    missionTrees: { [missionId]: { ...tree, runs: [gapRun] } },
    streams: [], toolTraces: [], recentEvents: [gapEvent],
  });
  const gapSummary = gapWorklog.activeTasks[0]?.runSummaries[0];
  assert.equal(gapSummary?.failureText, null);
  assert.match(gapSummary?.continuationText ?? "", /上下文触顶.*干净会话续接.*第 2 轮/);

  // Unrelated task handoff event must NOT suppress a genuinely failed run of another task
  const otherTaskEvt: ContextContinuationEventLike = {
    kind: "task.handoff", missionId, at: 42_000,
    payload: { taskId: "task-other", runId: "run-other", phase: "rotating" },
  };
  assert.equal(resolveRunContinuationNotice(gapRun, [gapRun], [otherTaskEvt]), null);

  // (c) Genuine terminal failure (no handoff checkpoint, no active/succeeded successor, no matching event)
  const term1 = makeTaskRun({
    id: "run-term-1" as RunId, taskId, missionId, roleId: fe.id, attempt: 1, state: "failed",
    failureKey: "context_too_long", createdAt: 50_000,
  });
  const term2 = makeTaskRun({
    id: "run-term-2" as RunId, taskId, missionId, roleId: fe.id, attempt: 2, state: "failed",
    failureKey: "context_budget_exceeded", createdAt: 60_000,
  });
  const termWorklog = buildRoleWorklog({
    role: fe, department: dept, snapshot,
    missionTrees: { [missionId]: { ...tree, runs: [term1, term2] } },
    streams: [], toolTraces: [],
  });
  const termSummary2 = termWorklog.activeTasks[0]?.runSummaries.find(s => s.runId === term2.id);
  assert.equal(termSummary2?.continuationText, null);
  assert.equal(termSummary2?.stateLabel, "执行失败");
  assert.ok(termSummary2?.failureText);
  assert.doesNotMatch(termSummary2.failureText, FORBIDDEN_CHAT_COPY_IN_TASK_RE);
  assert.match(termSummary2.failureText, /超出当前渠道容量上限/);

  // (d) Non-context failure with succeeded successor stays a normal failure; final succeeded attempt is not tagged handoff
  const quotaRun = makeTaskRun({
    id: "run-quota-1" as RunId, taskId, missionId, roleId: fe.id, attempt: 1, state: "failed",
    failureKey: "quota_exhausted", createdAt: 70_000,
  });
  const finalOk = makeTaskRun({
    id: "run-ok-2" as RunId, taskId, missionId, roleId: fe.id, attempt: 2, state: "succeeded",
    createdAt: 80_000,
  });
  assert.equal(resolveRunContinuationNotice(quotaRun, [quotaRun, finalOk]), null);
  assert.equal(resolveRunContinuationNotice(finalOk, [r1, finalOk], [
    { kind: "task.handoff", missionId, payload: { runId: r1.id, phase: "checkpoint" } },
  ]), null);
});

test("6. SSR rendering of RoleWorklogPanel & ChatErrorBubble and CSS design redlines", () => {
  const { snapshot, dept, fe, mission, task, missionId, taskId } = makeRoleFixture();
  const handoffRun = makeTaskRun({
    id: "run-ssr-handoff" as RunId, taskId, missionId, roleId: fe.id, attempt: 1, state: "succeeded",
    checkpoint: { kind: "handoff", trigger: "model", nextStep: "继续完成样式检查" },
    createdAt: 10_000,
  });
  const legacySuperseded = makeTaskRun({
    id: "run-ssr-superseded" as RunId, taskId, missionId, roleId: fe.id, attempt: 2, state: "failed",
    failureKey: "context_too_long", createdAt: 20_000,
  });
  const liveSuccessor = makeTaskRun({
    id: "run-ssr-live" as RunId, taskId, missionId, roleId: fe.id, attempt: 3, state: "running",
    createdAt: 30_000,
  });
  const tree: MissionTree = {
    root: mission, tasks: [task], dependencies: [], runs: [handoffRun, legacySuperseded, liveSuccessor],
    outputs: [], approvals: [], artifacts: [], cursor: 12, incidents: [], heartbeats: [],
    unresolvedEffects: [], reviews: [],
  };
  const worklog = buildRoleWorklog({
    role: fe, department: dept, snapshot: { ...snapshot, running: [liveSuccessor] },
    missionTrees: { [missionId]: tree }, streams: [], toolTraces: [],
  });
  const continuationHtml = harness.renderWorklogPanel(worklog, fe.profile.title);
  assert.match(continuationHtml, /data-worklog-continuation="true"/);
  assert.match(continuationHtml, /class="rw-record-continuation"/);
  assert.match(continuationHtml, /已交棒续接/);
  assert.doesNotMatch(continuationHtml, /rw-record-error/);
  assert.doesNotMatch(continuationHtml, /rw-inline-status is-danger/);
  assert.doesNotMatch(continuationHtml, FORBIDDEN_CHAT_COPY_IN_TASK_RE);

  // Genuine terminal failure SSR renders red error text with task-scoped copy (zero 翻篇)
  const terminalRun = makeTaskRun({
    id: "run-ssr-terminal" as RunId, taskId, missionId, roleId: fe.id, attempt: 1, state: "failed",
    failureKey: "context_budget_exceeded", createdAt: 40_000,
  });
  const termWorklog = buildRoleWorklog({
    role: fe, department: dept, snapshot,
    missionTrees: { [missionId]: { ...tree, runs: [terminalRun] } },
    streams: [], toolTraces: [],
  });
  const terminalHtml = harness.renderWorklogPanel(termWorklog, fe.profile.title);
  assert.match(terminalHtml, /class="rw-record-error"/);
  assert.match(terminalHtml, /rw-inline-status is-danger/);
  assert.doesNotMatch(terminalHtml, /data-worklog-continuation="true"/);
  assert.doesNotMatch(terminalHtml, FORBIDDEN_CHAT_COPY_IN_TASK_RE);

  // ChatErrorBubble supports explicit scope="task" vs default scope="chat"
  const taskBubbleHtml = harness.renderChatErrorBubble({
    text: formatRunFailureText("context_budget_exceeded", "task"),
    failureKey: "context_budget_exceeded",
    scope: "task",
  });
  assert.match(taskBubbleHtml, /data-error-scope="task"/);
  assert.match(taskBubbleHtml, /data-error-code="context_budget_exceeded"/);
  assert.match(taskBubbleHtml, /上下文容量检查/);
  assert.doesNotMatch(taskBubbleHtml, FORBIDDEN_CHAT_COPY_IN_TASK_RE);

  const chatBubbleHtml = harness.renderChatErrorBubble({
    text: formatRunFailureText("context_budget_exceeded", "chat"),
    failureKey: "context_budget_exceeded",
  });
  assert.match(chatBubbleHtml, /data-error-scope="chat"/);
  assert.match(chatBubbleHtml, /翻篇/);

  // CSS redline check: .rw-record-continuation uses theme tokens and zero layout-reflow animation
  const css = readFileSync(join(consoleRoot, "src/styles/role-worklog.css"), "utf8");
  const contRule = /\.rw-record-continuation\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.ok(contRule.length > 0, ".rw-record-continuation rule must exist");
  assert.match(contRule, /var\(--text-secondary\)/);
  assert.match(contRule, /var\(--border-default\)/);
  assert.doesNotMatch(contRule, /#[0-9a-fA-F]{3,8}|rgba?\(/, "must use theme tokens instead of hardcoded colors");
  assert.doesNotMatch(contRule, /transition|animation/, "must keep zero layout-reflow animations");
});

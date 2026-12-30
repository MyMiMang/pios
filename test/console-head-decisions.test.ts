import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type {
  ArtifactId, DepartmentId, HeadDecisionKind, HeadDecisionRecord, MessageId, MissionId,
  RoleId, RunId, StreamFrame, TaskId,
} from "@pios/contracts";
import { createDefaultDemoProjection } from "../apps/console/src/api/demo-data.ts";
import {
  createDemoHeadDecisions, createHostHeadDecisions, selectTopicHeadDecisions,
  type RespondHeadDecisionInput,
} from "../apps/console/src/api/host-head-decisions.ts";
import { ConsoleApiError, isConsoleApiError } from "../apps/console/src/api/ipc-errors.ts";
import { collectOwnerPendingSummary } from "../apps/console/src/api/pending-inbox-format.ts";
import { formatToolDisplayName } from "../apps/console/src/api/tool-trace-format.ts";
import type { ConsoleProjection } from "../apps/console/src/api/types.ts";
import { deriveWorkbenchMetrics } from "../apps/console/src/api/workbench-metrics.ts";
import {
  applyDraftStreamFrame, applyHostActionFrame, isHeadDecisionFrame,
} from "../apps/console/src/state/useHostLiveSync.ts";

interface CssMotionViolation { readonly file: string; readonly line: number; readonly context: string; readonly property: string; readonly snippet: string; }
interface MountedCard {
  readonly html: () => string; readonly isProceedDisabled: () => boolean;
  readonly isOptionSelected: (optId: string) => boolean; readonly hasCancelConfirm: () => boolean;
  readonly hasDeferredNotice: () => boolean; readonly clickOption: (optId: string) => void;
  readonly setInput: (val: string) => void;
  readonly keyDownInput: (opts: { readonly key: string; readonly shiftKey?: boolean; readonly isComposing?: boolean; readonly keyCode?: number }) => void;
  readonly clickProceed: () => Promise<void>; readonly clickCancelTrigger: () => void;
  readonly clickCancelNo: () => void; readonly clickCancelYes: () => Promise<void>;
  readonly clickDefer: () => Promise<void>; readonly fireProceedWithoutWait: () => Promise<void> | undefined;
  readonly rerender: () => void;
}
interface HeadDecisionHarness {
  readonly formatKindLabel: (kind: HeadDecisionKind) => string;
  readonly canSubmitProceed: (selectedOptionId: string | null, answer: string) => boolean;
  readonly mountCard: (opts: {
    readonly decision: HeadDecisionRecord; readonly busy?: boolean; readonly variant?: "panel" | "chat";
    readonly onRespond: (input: RespondHeadDecisionInput) => Promise<boolean>;
  }) => MountedCard;
  readonly renderPendingPanel: (data: ConsoleProjection) => string;
  readonly renderChatView: (data: ConsoleProjection) => string;
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const consoleRoot = join(repoRoot, "apps/console");
const statefulReactId = "\0head-dec-stateful-react";
const virtualId = "\0console-head-decisions-harness.tsx";

const { scanCssMotionViolations } = (await import(new URL("../scripts/css-motion-guard.mjs", import.meta.url).href)) as {
  readonly scanCssMotionViolations: (cssText: string, file?: string) => readonly CssMotionViolation[];
};

const statefulReactSource = `
import * as RealReact from "react";
export * from "react";
export default RealReact;
let ctx = null;
export function __setHookCtx(next) { ctx = next; }
function slot() { return ctx.path + "#" + (ctx.cursor++); }
export function useState(init) {
  if (!ctx) return RealReact.useState(init);
  const { states } = ctx, key = slot();
  if (!states.has(key)) states.set(key, typeof init === "function" ? init() : init);
  const set = (next) => { const prev = states.get(key); states.set(key, typeof next === "function" ? next(prev) : next); };
  return [states.get(key), set];
}
export function useRef(init) {
  if (!ctx) return RealReact.useRef(init);
  const key = slot();
  if (!ctx.states.has(key)) ctx.states.set(key, { current: init });
  return ctx.states.get(key);
}
export function useCallback(fn) { return ctx ? fn : RealReact.useCallback(fn, arguments[1]); }
export function useMemo(fn) { return ctx ? fn : RealReact.useMemo(fn, arguments[1]); }
export function useEffect() { if (!ctx) return RealReact.useEffect(...arguments); }
export function useLayoutEffect() { if (!ctx) return RealReact.useLayoutEffect(...arguments); }
export function useContext(c) { return ctx ? c._currentValue : RealReact.useContext(c); }
`;

const harnessSource = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { __setHookCtx } from "${statefulReactId}";
import { CHANNEL_CATALOG } from "/src/api/catalog.ts";
import { collectOwnerPendingSummary } from "/src/api/pending-inbox-format.ts";
import { ChatView } from "/src/components/ChatView.tsx";
import {
  canSubmitHeadDecisionProceed, formatHeadDecisionKindLabel, HeadDecisionCard,
} from "/src/components/HeadDecisionCard.tsx";
import { OwnerPendingPanel } from "/src/components/OwnerPendingPanel.tsx";

const noop = () => {};
const noopAsync = async () => false;
const FRAG = Symbol.for("react.fragment");

function expand(node, bag, path) {
  if (node == null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((c, i) => expand(c, bag, path + "[" + i + "]"));
  if (typeof node.type === "function") {
    const prev = { states: bag.states, path: path + "/" + (node.type.name || "Fn"), cursor: 0 };
    __setHookCtx(prev);
    let rendered;
    try { rendered = node.type(node.props); } finally { __setHookCtx(null); }
    return expand(rendered, bag, prev.path);
  }
  if (node.type === FRAG) return expand(node.props?.children, bag, path + "/F");
  if (node.props && node.props.children !== undefined) {
    return { ...node, props: { ...node.props, children: expand(node.props.children, bag, path + "/" + String(node.type)) } };
  }
  return node;
}

function findNode(node, pred) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const x of node) { const h = findNode(x, pred); if (h) return h; } return null; }
  if (pred(node)) return node;
  return node.props && node.props.children !== undefined ? findNode(node.props.children, pred) : null;
}

export const formatKindLabel = formatHeadDecisionKindLabel;
export const canSubmitProceed = canSubmitHeadDecisionProceed;

export const mountCard = (opts) => {
  const bag = { states: new Map() };
  let tree = null;
  const rerender = () => {
    tree = expand(createElement(HeadDecisionCard, opts), bag, "card");
  };
  rerender();
  const id = opts.decision.id;
  const proceedBtn = () => findNode(tree, el => el.props?.["data-head-decision-proceed"] === id);
  const optBtn = (optId) => findNode(tree, el => el.props?.["data-head-decision-option"] === optId);
  const inputEl = () => findNode(tree, el => el.props?.["data-head-decision-input"] === id);
  const cancelBtn = () => findNode(tree, el => el.props?.["data-head-decision-cancel"] === id);
  const cancelYesBtn = () => findNode(tree, el => el.props?.["data-head-decision-cancel-yes"] === id);
  const cancelNoBtn = () => findNode(tree, el => el.props?.["data-head-decision-cancel-no"] === id);
  const deferBtn = () => findNode(tree, el => el.props?.["data-head-decision-defer"] === id);

  return {
    html: () => renderToStaticMarkup(createElement(HeadDecisionCard, opts)),
    isProceedDisabled: () => Boolean(proceedBtn()?.props?.disabled),
    isOptionSelected: (optId) => optBtn(optId)?.props?.["aria-pressed"] === true,
    hasCancelConfirm: () => Boolean(findNode(tree, el => el.props?.["data-head-decision-cancel-confirm"] === id)),
    hasDeferredNotice: () => Boolean(findNode(tree, el => el.props?.["data-head-decision-deferred"] === "true")),
    clickOption: (optId) => { optBtn(optId)?.props?.onClick?.(); rerender(); },
    setInput: (val) => { inputEl()?.props?.onChange?.({ target: { value: val } }); rerender(); },
    keyDownInput: (ev) => {
      inputEl()?.props?.onKeyDown?.({
        key: ev.key,
        shiftKey: Boolean(ev.shiftKey),
        preventDefault: noop,
        nativeEvent: { isComposing: Boolean(ev.isComposing), keyCode: ev.keyCode ?? 0 },
      });
      rerender();
    },
    clickProceed: async () => { await proceedBtn()?.props?.onClick?.(); rerender(); },
    fireProceedWithoutWait: () => {
      const p = proceedBtn()?.props?.onClick?.();
      rerender();
      return p;
    },
    clickCancelTrigger: () => { cancelBtn()?.props?.onClick?.(); rerender(); },
    clickCancelNo: () => { cancelNoBtn()?.props?.onClick?.(); rerender(); },
    clickCancelYes: async () => { await cancelYesBtn()?.props?.onClick?.(); rerender(); },
    clickDefer: async () => { await deferBtn()?.props?.onClick?.(); rerender(); },
    rerender,
  };
};

export const renderPendingPanel = (data) => {
  const summary = collectOwnerPendingSummary({
    snapshot: data.snapshot, approvals: data.approvals, chatApprovals: [],
    scenes: data.scenes, ownerEscalatedIncidents: [], unresolvedEffects: data.unresolvedEffects,
  });
  return renderToStaticMarkup(createElement(OwnerPendingPanel, {
    focusSeq: 0, summary, snapshot: data.snapshot, channels: CHANNEL_CATALOG, chatApprovalBusyId: null,
    onBackToScene: noop, onOpenTakeover: noop, onRespondChatApproval: noopAsync, onRespondApproval: noop,
    onConfirmEffects: noop, onOwnerRetryTask: noopAsync, onOwnerResolveIncident: noopAsync,
  }));
};

export const renderChatView = (data) => {
  const piSession = {
    segments: [], segmentsLoading: false, segmentBusy: false, runControlBusy: false, chatApprovals: [], approvalBusyId: null,
    refreshSegments: async () => [], selectSegment: noopAsync, createSegment: noopAsync, renameSegment: noopAsync,
    removeSegment: noopAsync, cancelActiveRun: noopAsync, interruptActiveRun: noopAsync,
    refreshChatApprovals: async () => [], respondChatApproval: noopAsync, diffArtifact: async () => null,
  };
  const phase3 = {
    routines: [], routineBusyKey: null, extChannels: [], extBusyKey: null, voiceConfig: null, voiceBusyKey: null,
    speakingId: null, localAsrStatus: null, localAsrBusyKey: null, localTtsStatus: null, localTtsBusyKey: null,
    localKwsStatus: null, localKwsBusyKey: null, directTurns: {}, directSendingKeys: new Set(),
    vaultEntries: [], vaultBusyKey: null, mailboxes: [], mailboxBusyKey: null,
    proactiveItems: [], proactiveDeliveries: [], proactivePolicy: null, proactiveFilter: "active", proactiveBusyKey: null,
    speakText: noopAsync, stopAudio: noop, transcribeAudio: async () => null, sendDirectRoleMessage: noopAsync,
  };
  return renderToStaticMarkup(createElement(ChatView, {
    isDemo: true, data, onOpenDesktop: noop, activeStreams: [], piSession, phase3,
    channels: CHANNEL_CATALOG, prompts: [], replyMissionId: null, importBusyKey: null,
    onSelectExecutiveModel: noop, onSend: noopAsync, onImportLocalFile: async () => null,
    onRemoveImport: noopAsync, onPreviewImport: noop, onTurnTopic: noop,
    onPauseMission: noop, onResumeMission: noop, onCancelMission: noop,
    onConfirmEffects: noop, onRespondApproval: noop, onPeekSpecialist: noop,
    onGoFiles: noop, onSetReplyMission: noop, onOpenModelSettings: noop, onShowToast: noop,
  }));
};
`;

function makeDecision(overrides: Partial<HeadDecisionRecord> = {}): HeadDecisionRecord {
  return {
    id: "hdec-1", missionId: "mission-current" as MissionId, missionTitle: "登录体系重构",
    missionEpoch: 2, taskId: "task-head-1" as TaskId, targetRev: 5,
    departmentId: "dept-dev" as DepartmentId, departmentName: "研发组",
    headRoleId: "role-head-1" as RoleId, headTitle: "研发组长",
    runId: "run-head-1" as RunId, artifactId: "art-dec-1" as ArtifactId, kind: "plan_challenge",
    summary: "第一行：现有会话表不支持多端独立吊销。\n第二行：直接强改会导致老版本客户端掉线。",
    question: "是否同意先做双轨兼容方案，再逐步切流量？",
    options: [
      { id: "opt-dual", label: "采用双轨兼容（推荐）", description: "多 0.5 天工期\n零停机切换", recommended: true },
      { id: "opt-cut", label: "直接切换新表", description: "需停机 10 分钟" },
    ],
    proposedPlan: "1. 新增 session_v2 表\n2. 双写并校验一周", nextStep: "等待老板拍板后派发后端成员开工",
    state: "pending", outcome: null, selectedOptionId: null, ownerAnswer: null,
    createdAt: 1700000000000, resolvedAt: null, ...overrides,
  };
}

let vite: ViteDevServer | null = null;
let harness: HeadDecisionHarness;

before(async () => {
  vite = await createServer({
    root: consoleRoot,
    logLevel: "error",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false },
    plugins: [{
      name: "head-decisions-test-harness",
      resolveId(id) { return id === virtualId || id === statefulReactId ? id : null; },
      load(id) { return id === statefulReactId ? statefulReactSource : id === virtualId ? harnessSource : null; },
      transform(code, id) {
        return id.includes("/src/") && code.includes(`from "react"`)
          ? code.replaceAll(`from "react"`, `from "${statefulReactId}"`)
          : null;
      },
    }],
  });
  harness = (await vite.ssrLoadModule(virtualId)) as HeadDecisionHarness;
});

after(async () => {
  if (vite) await vite.close();
});

test("1. deriveWorkbenchMetrics、collectOwnerPendingSummary 与 selectTopicHeadDecisions 准确统计与筛选待拍板决策", () => {
  const base = createDefaultDemoProjection();
  const activeMission = base.snapshot.missions[0]!;
  assert.ok(activeMission);

  const decCurrent = makeDecision({ id: "hdec-cur", missionId: activeMission.id, missionTitle: activeMission.title });
  const decOtherTopic = makeDecision({ id: "hdec-other", missionId: "mission-other-topic" as MissionId, missionTitle: "跨话题巡检" });
  const decAnswered = makeDecision({ id: "hdec-done", missionId: activeMission.id, state: "answered", outcome: "proceed" });

  const proj: ConsoleProjection = {
    ...base,
    approvals: [],
    scenes: {},
    unresolvedEffects: [],
    missionTrees: {},
    snapshot: {
      ...base.snapshot,
      pendingHeadDecisions: [decCurrent, decOtherTopic, decAnswered],
    },
  };

  const metrics = deriveWorkbenchMetrics({
    data: proj, isDemo: true, rawWorkProgress: [], chatApprovals: [], pendingDesignCount: 0,
  });
  assert.equal(metrics.pendingHeadDecisionsCount, 2);
  assert.equal(metrics.totalPending, 2);

  const pendingSummary = collectOwnerPendingSummary({
    snapshot: proj.snapshot, approvals: [], chatApprovals: [], scenes: {},
    ownerEscalatedIncidents: [], unresolvedEffects: [],
  });
  assert.equal(pendingSummary.pendingHeadDecisions.length, 2);
  assert.equal(pendingSummary.totalPending, 2);

  const topicOnly = selectTopicHeadDecisions(proj);
  assert.deepEqual(topicOnly.map(d => d.id), ["hdec-cur"]);

  // Also works when mission is linked only via snapshot.messages (sourceMessageId) even without chat item
  const sourceMsgId = "msg-linked-seg" as MessageId;
  const projBySourceMsg: ConsoleProjection = {
    ...proj,
    chat: [],
    snapshot: {
      ...proj.snapshot,
      messages: [
        {
          id: sourceMsgId, clientId: "cli-1", requestHash: "hash-1", segmentId: base.snapshot.company.segmentId,
          ephemeral: false, replyToId: null, targetMissionId: null, targetEpoch: null,
          executiveRoleVersionId: base.snapshot.executive.profileHead,
          executiveModelSnapshot: base.snapshot.executive.profile.modelRoute,
          content: "重构登录", attachments: [], createdAt: 1700000000000,
        },
      ],
      missions: [{ ...activeMission, sourceMessageId: sourceMsgId }],
    },
  };
  assert.deepEqual(selectTopicHeadDecisions(projBySourceMsg).map(d => d.id), ["hdec-cur"]);
});

test("2. HeadDecisionCard 交互逻辑：3 种徽标、单选反选、IME 防误发、取消二次确认、防连点、先放着与面板/主聊渲染", async () => {
  assert.equal(harness.formatKindLabel("plan_challenge"), "方案反驳 · 待你拍板");
  assert.equal(harness.formatKindLabel("direction_choice"), "方向取舍 · 待你拍板");
  assert.equal(harness.formatKindLabel("clarification"), "关键确认 · 待你拍板");
  assert.equal(harness.canSubmitProceed(null, "   "), false);
  assert.equal(harness.canSubmitProceed("opt-1", ""), true);
  assert.equal(harness.canSubmitProceed(null, "按方案A微调"), true);

  const calls: RespondHeadDecisionInput[] = [];
  const dec = makeDecision();
  const card = harness.mountCard({
    decision: dec,
    variant: "chat",
    onRespond: async input => {
      calls.push(input);
      return true;
    },
  });

  // SSR content checks (multi-line summary, proposedPlan, question, recommended tag)
  const html = card.html();
  assert.match(html, /方案反驳 · 待你拍板/);
  assert.match(html, /研发组 · 研发组长/);
  assert.match(html, /登录体系重构/);
  assert.match(html, /data-head-decision-summary="true"/);
  assert.match(html, /data-head-decision-plan="true"/);
  assert.match(html, /data-head-decision-question="true"/);
  assert.match(html, /data-head-decision-recommended="true"[^>]*>推荐</);

  // Without proposedPlan -> proposedPlan section omitted
  const noPlanHtml = harness.mountCard({
    decision: makeDecision({ kind: "clarification", proposedPlan: null, options: [] }),
    onRespond: async () => true,
  }).html();
  assert.match(noPlanHtml, /关键确认 · 待你拍板/);
  assert.doesNotMatch(noPlanHtml, /data-head-decision-plan="true"/);

  // Proceed button disabled initially; select & click again to deselect
  assert.equal(card.isProceedDisabled(), true);
  card.clickOption("opt-dual");
  assert.equal(card.isOptionSelected("opt-dual"), true);
  assert.equal(card.isProceedDisabled(), false);
  card.clickOption("opt-dual");
  assert.equal(card.isOptionSelected("opt-dual"), false);
  assert.equal(card.isProceedDisabled(), true);

  // IME composing Enter must NOT trigger submit; regular Enter with answer submits
  card.setInput("   ");
  assert.equal(card.isProceedDisabled(), true);
  card.setInput("先按双轨做，保留回滚脚本");
  assert.equal(card.isProceedDisabled(), false);
  card.keyDownInput({ key: "Enter", isComposing: true, keyCode: 229 });
  assert.equal(calls.length, 0);
  card.clickOption("opt-dual");
  await card.clickProceed();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    id: dec.id,
    expectedEpoch: dec.missionEpoch,
    targetRev: dec.targetRev,
    action: "proceed",
    optionId: "opt-dual",
    answer: "先按双轨做，保留回滚脚本",
  });

  // Cancel inline secondary confirmation
  assert.equal(card.hasCancelConfirm(), false);
  card.clickCancelTrigger();
  assert.equal(card.hasCancelConfirm(), true);
  assert.equal(calls.length, 1);
  card.clickCancelNo();
  assert.equal(card.hasCancelConfirm(), false);
  card.clickCancelTrigger();
  await card.clickCancelYes();
  assert.equal(calls.length, 2);
  assert.equal(calls[1]?.action, "cancel_mission");

  // Defer shows lightweight inline notice
  assert.equal(card.hasDeferredNotice(), false);
  await card.clickDefer();
  assert.equal(calls.length, 3);
  assert.equal(calls[2]?.action, "defer");
  assert.equal(card.hasDeferredNotice(), true);

  // Double-click lock while request is in-flight
  let resolveSlow!: (v: boolean) => void;
  let slowCalls = 0;
  const slowCard = harness.mountCard({
    decision: makeDecision({ id: "hdec-slow" }),
    onRespond: () => {
      slowCalls += 1;
      return new Promise<boolean>(r => { resolveSlow = r; });
    },
  });
  slowCard.clickOption("opt-dual");
  const p1 = slowCard.fireProceedWithoutWait();
  assert.equal(slowCard.isProceedDisabled(), true);
  const p2 = slowCard.fireProceedWithoutWait();
  assert.equal(slowCalls, 1);
  resolveSlow(true);
  await Promise.all([p1, p2]);
  slowCard.rerender();
  assert.equal(slowCard.isProceedDisabled(), false);

  // OwnerPendingPanel shows all pending decisions; ChatView shows only current-topic decisions
  const base = createDefaultDemoProjection();
  const activeMission = base.snapshot.missions[0]!;
  const projWithTwo: ConsoleProjection = {
    ...base,
    snapshot: {
      ...base.snapshot,
      pendingHeadDecisions: [
        makeDecision({ id: "hdec-topic", missionId: activeMission.id, missionTitle: activeMission.title }),
        makeDecision({ id: "hdec-other", missionId: "mission-elsewhere" as MissionId, missionTitle: "别的话题任务" }),
      ],
    },
  };
  const pendingHtml = harness.renderPendingPanel(projWithTwo);
  assert.match(pendingHtml, /data-pending-group="head-decision"/);
  assert.match(pendingHtml, /data-head-decision-card="hdec-topic"/);
  assert.match(pendingHtml, /data-head-decision-card="hdec-other"/);

  const chatHtml = harness.renderChatView(projWithTwo);
  assert.match(chatHtml, /data-chat-head-decisions="true"/);
  assert.match(chatHtml, /data-head-decision-card="hdec-topic"/);
  assert.doesNotMatch(chatHtml, /data-head-decision-card="hdec-other"/);
});

test("3. head.decision 传输/冲突错误提示、head.decision.changed 实时帧与 task.request_decision 中文轨迹标签", async () => {
  // Tool trace label
  assert.equal(formatToolDisplayName("task.request_decision"), "请老板拍板方案");
  assert.equal(formatToolDisplayName("task__request_decision"), "请老板拍板方案");

  // Error mapping for head_decision conflict -> friendly Chinese & needsRefresh
  const conflictFallback = new ConsoleApiError("conflict", "head_decision");
  assert.equal(conflictFallback.needsRefresh, true);
  assert.match(conflictFallback.userMessage, /决策卡已处理或项目状态已变更/);

  const conflictWithDetail = new ConsoleApiError("conflict", "head_decision", undefined, "项目仍有排队中的执行，请先停止");
  assert.equal(conflictWithDetail.needsRefresh, true);
  assert.equal(conflictWithDetail.userMessage, "项目仍有排队中的执行，请先停止");

  // Host transport command delegation & defer vs proceed syncAll behavior
  const base = createDefaultDemoProjection();
  const dec = makeDecision({ id: "hdec-host", missionId: base.snapshot.missions[0]!.id });
  let syncCalls = 0;
  const recordedCommands: unknown[] = [];
  const hostApi = createHostHeadDecisions({
    callBusiness: (async (command: unknown) => {
      recordedCommands.push(command);
      const kind = (command as { readonly kind: string }).kind;
      if (kind === "head.decision.list") return { decisions: [dec] };
      return { decision: { ...dec, state: "answered", outcome: "proceed" } };
    }) as Parameters<typeof createHostHeadDecisions>[0]["callBusiness"],
    syncAll: async () => { syncCalls += 1; return base; },
    buildProjection: () => base,
  });

  assert.equal((await hostApi.list()).length, 1);
  await hostApi.respond({ id: dec.id, expectedEpoch: dec.missionEpoch, targetRev: dec.targetRev, action: "defer" });
  assert.equal(syncCalls, 0);
  await hostApi.respond({
    id: dec.id, expectedEpoch: dec.missionEpoch, targetRev: dec.targetRev, action: "proceed", optionId: "opt-dual",
  });
  assert.equal(syncCalls, 1);
  assert.equal((recordedCommands[0] as { readonly kind: string }).kind, "head.decision.list");
  assert.equal((recordedCommands[2] as { readonly kind: string }).kind, "head.decision.respond");

  // Demo transport proceed / defer / conflict / cancel_mission
  let demoState: ConsoleProjection = {
    ...base,
    snapshot: { ...base.snapshot, pendingHeadDecisions: [dec] },
  };
  const demoApi = createDemoHeadDecisions({ get: () => demoState, set: next => { demoState = next; } });
  const deferRes = await demoApi.respond({ id: dec.id, expectedEpoch: dec.missionEpoch, targetRev: dec.targetRev, action: "defer" });
  assert.equal(deferRes.decision.state, "pending");
  assert.equal((await demoApi.list()).length, 1);
  await assert.rejects(
    () => demoApi.respond({ id: dec.id, expectedEpoch: 999, targetRev: dec.targetRev, action: "proceed", optionId: "opt-dual" }),
    err => isConsoleApiError(err) && err.code === "conflict" && err.needsRefresh,
  );
  const cancelRes = await demoApi.respond({ id: dec.id, expectedEpoch: dec.missionEpoch, targetRev: dec.targetRev, action: "cancel_mission" });
  assert.equal(cancelRes.missionCancelled, true);
  assert.equal(demoState.snapshot.pendingHeadDecisions?.length, 0);

  // Live sync frame handling: head.decision.changed never creates draft or host action, triggers snapshot reconcile
  const frame: StreamFrame = {
    seq: 42, kind: "head.decision.changed", id: dec.id, missionId: dec.missionId,
    state: "pending", runId: null, attempt: 0, messageId: null, text: "",
  };
  assert.equal(isHeadDecisionFrame(frame), true);
  const drafts = new Map();
  assert.equal(applyDraftStreamFrame(drafts, frame), null);
  assert.equal(drafts.size, 0);
  const activeHostActions = new Map();
  assert.equal(applyHostActionFrame(activeHostActions, frame), false);

  const liveSyncSrc = readFileSync(join(consoleRoot, "src/state/useHostLiveSync.ts"), "utf8");
  assert.match(liveSyncSrc, /if \(frame\.kind === "head\.decision\.changed"\)\s*\{\s*sawHeadDecisionChanged = true;\s*continue;\s*\}/);
  assert.match(liveSyncSrc, /sawSettled \|\| sawHeadDecisionChanged/);
});

test("4. 静态守卫：行数上限、零违禁模式、pre-wrap 多行可读性与移动端 390px/480px 适配", () => {
  const forbiddenHtmlAttr = new RegExp("dangerously" + "SetInner" + "HTML");
  const strict580 = [
    "src/App.tsx",
    "src/components/SettingsWorkbench.tsx",
    "src/components/OwnerPendingPanel.tsx",
    "src/components/OrcaInspector.tsx",
    "src/components/StageSceneTab.tsx",
  ];
  for (const rel of strict580) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    const lines = (src.endsWith("\n") ? src.slice(0, -1) : src).split("\n").length;
    assert.ok(lines <= 580, `${rel} exceeds 580 lines (${lines})`);
  }

  const cardSrc = readFileSync(join(consoleRoot, "src/components/HeadDecisionCard.tsx"), "utf8");
  const cardLines = (cardSrc.endsWith("\n") ? cardSrc.slice(0, -1) : cardSrc).split("\n").length;
  assert.ok(cardLines <= 260, `HeadDecisionCard.tsx exceeds 260 lines (${cardLines})`);
  assert.ok(cardSrc.includes("isImeEvent(e, ime)"), "HeadDecisionCard must guard IME Enter");

  const allTouchedTs = [
    "src/components/HeadDecisionCard.tsx",
    "src/api/host-head-decisions.ts",
    "src/state/useHeadDecisionActions.ts",
    "src/state/useConsoleApp.ts",
    "src/state/useHostLiveSync.ts",
    "src/api/client.ts",
    "src/api/demo-transport.ts",
    "src/api/workbench-metrics.ts",
    "src/api/pending-inbox-format.ts",
    "src/api/tool-trace-format.ts",
    "src/components/ChatView.tsx",
    ...strict580,
  ];
  for (const rel of allTouchedTs) {
    const src = readFileSync(join(consoleRoot, rel), "utf8");
    const lines = (src.endsWith("\n") ? src.slice(0, -1) : src).split("\n").length;
    assert.ok(lines <= 600, `${rel} exceeds 600 lines (${lines})`);
    assert.ok(!src.includes("<select"), `${rel} must not use native <select>`);
    assert.ok(!forbiddenHtmlAttr.test(src), `${rel} must not use forbidden raw HTML injection`);
    assert.ok(!/(?::\s*any\b|\bas\s+any\b)/.test(src), `${rel} must not use explicit any`);
    assert.ok(!/[ \t]+$/m.test(src), `${rel} must not have trailing whitespace`);
  }

  const viewsCss = readFileSync(join(consoleRoot, "src/styles/views.css"), "utf8");
  assert.match(viewsCss, /\.ci-what\s*\{[^}]*white-space:\s*pre-wrap/);

  const pendingCss = readFileSync(join(consoleRoot, "src/styles/orca-pending.css"), "utf8");
  assert.match(pendingCss, /\.owner-pending-item-what\s*\{[^}]*white-space:\s*pre-wrap/);
  assert.match(pendingCss, /@media \(max-width:\s*480px\)/);
  assert.deepEqual(scanCssMotionViolations(pendingCss, "src/styles/orca-pending.css"), []);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(pendingCss), "orca-pending.css must use CSS variables, not hex colors");
  assert.ok(!/\brgba?\(/i.test(pendingCss), "orca-pending.css must use CSS variables, not rgb/rgba");

  const mobileCss = readFileSync(join(consoleRoot, "src/styles/mobile-remote.css"), "utf8");
  assert.match(mobileCss, /\.head-dec-actions\s+\.btn\s*\{[^}]*min-height:\s*38px/);
  assert.deepEqual(scanCssMotionViolations(mobileCss, "src/styles/mobile-remote.css"), []);
});

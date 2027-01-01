import { listHeadDecisions, respondHeadDecision } from "./head-decisions.ts";
import { PROACTIVE_ACK_PREFIX } from "../../contracts/src/index.ts";
import {
  cancelProactiveItem, claimProactiveItem, countProactiveSpeaksSince, createProactiveItem, deliverProactiveMessage,
  getProactiveItem, getProactivePolicy, listActiveConditionProactiveItems, listDueProactiveItems, listIdleActiveMissions,
  listMatchingEventProactiveItems, listProactiveDeliveries, listProactiveItems, rescheduleProactiveItem, setProactivePolicy,
  settleProactiveDeferred, settleProactiveMerged, settleProactiveReschedule, settleProactiveSilent, settleProactiveSpeak,
} from "./proactive.ts";
import { acceptMissionCompletionReceipt, missionCompletionReceiptContext, pendingMissionCompletionReceipts } from "./completion-receipt.ts";
import {
  countSelfHealEvents, escalateSelfHealExhausted, getHeadMissionOverview, headPauseMission, headReopenReviewTask,
  headRequestClosureRetry, headRescheduleDepartment, headResolveIncident, headResumeMission, headRetryTask, listAutoApprovedScopes,
  patrolEscalateToExecutive, patrolWakeHead, recordAutoScopeApproval, recordSelfHealEvent, systemSelfHealClosureRetry, systemSelfHealRequeueTask,
} from "./head-control.ts";
import { listPurgedDepartmentIds, nextArchivedDepartmentPurgeDelay, purgeExpiredArchivedDepartments } from "./department-purge.ts";
import { findSupersededTaskIds, reconcileSupersededTasks } from "./superseded.ts";
import { chatRoutes, setChatRoutes } from "./chat-routes.ts";
import { chatTargets, chatHistory } from "./chat-directory.ts";
import { listDiagnoses, reviewDiagnosis, submitDiagnosis } from "./diagnoses.ts";
import { consolidateDepartmentMemories, departmentMemoryScope, getDepartmentMemory, listDepartmentMemories, rememberDepartmentMemory,
  revokeDepartmentMemory, searchDepartmentMemories, toggleDepartmentMemory } from "./department-memory.ts";
import { ownerCancelTask, ownerResolveIncident, ownerRetryTask, ownerSwitchModelAndRetry } from "./owner-supervision.ts";
import { routeStanding } from "./route-standing.ts";
import type { RunControlResult, ApprovalRequest, DepartmentId, InTurnMessageReceipt, LearningPolicy, MessageId, MessageInput, MissionId, RunId, RunInput, SegmentId, TaskId } from "../../contracts/src/index.ts";
import { consumeApproval, createApproval, expireDue, hasStaleApprovals, reconcileStaleApprovals, respondApproval } from "./approvals.ts";
import { canReadArtifact, exportArtifact, metadata, readArtifactSegment, reviseDeliverable, submitArtifact, verifyArtifact } from "./artifacts.ts";
import { missionOriginReadCursors, readMissionOriginSegment } from "./origin-read.ts";
import {
  assertRecoveryReplaySafe, beginRecoveryEffect, cancelMission, confirmEffects, finishRecoveryEffect, interruptForShutdown,
  markRecoveryTracking, markRunDrained, pauseMission, restoreMission, resumeMission,
} from "./control.ts";
import { clearHeartbeat, escalateIncident, listActiveHeartbeats, listIncidents, notifyIncidents, openIncident,
  hasStaleIncidents, pendingIncidentIds, reconcileStaleIncidents, recordHeartbeat, resolveIncident } from "./incidents.ts";
import { releaseContinuity } from "./release-continuity.ts";
import { inheritOriginLinks, progressLedger } from "./progress-ledger.ts";
import { learningLedger } from "./learning-ledger.ts";
import { expireTrials } from "./trials.ts";
import { hasRunningInSegment, hasSegment, isVoiceClient, needsModelReply, receive, resolveOwnerSourceMessage, voiceClientPrefix, selectSegment, submitMessage, turnPage } from "./inbox.ts";
import { CompanyError, all, decode, emit, find, input, read, requireThat, str, write, type Ledger } from "./ledger.ts";
import { consolidateCompanyMemories, rememberCompanyMemory } from "./memory.ts";
import {
  archiveDepartment, configureExecutive, initializeCompany, publishRoleVersion, retireRole, setAllowedModels,
  ownerCreateDepartment, ownerUpdateDepartment, ownerHireRole, ownerUpdateRole, ownerRetireRole, ownerArchiveDepartment,
} from "./organization.ts";
import { getMessageResult, recordInTurnMessageEvent, missionSupplementsForRun, recordMissionSupplement, settleModelRun } from "./outputs.ts";
import { fullAccessState, setFullAccess } from "./permissions.ts";
import { company, department, message, mission, role, task, run, runRow, version } from "./records.ts";
import { hasQaRequirement, recordQaVerificationForRun, recordQaVerification, verifyQaGate } from "./qa-gate.ts";
import { completeMission, preflightHeadDirectCompletion, preflightMissionCompletion, reviewTask } from "./reviews.ts";
import { requestRevision, revisionSource } from "./revisions.ts";
import { askTool, beginTool, browserView, endTool, recordBrowser, scenes, setToolsPolicy, toolsPolicy } from "./tools.ts";
import { cancelQueuedBrainRun, cancelQueuedChatRun, dispatchRun, failRun, finishRun, getTargetFailureCount, isRunCircuitOpen, preflightTaskReport, queueRun, saveCheckpoint } from "./runs.ts";
import { cancelSubtask, reassignTask, retryTask, switchRoleModelAndRetry } from "./supervision.ts";
import { addDependency, assignDepartment, dispatchTeam, openMission, staffAndAssign } from "./tasks.ts";
import {
  getConsoleSnapshot, getDepartmentViews, getEventsAfter, getMissionEvents, getMissionGhostTiming,
  getMissionPatrolActivity, getMissionTree, listArtifacts, listSegmentMessages, watermark,
} from "./views.ts";

type RunControlAcceptance = RunControlResult & { messageId: NonNullable<RunControlResult["messageId"]>; requestHash: string };
function recordRunControlAcceptance(l: Ledger, receipt: RunControlAcceptance) {
  emit(l, "message", receipt.messageId, 1, "message.run_control", "已保留对话补充", null, receipt);
}

function startRun(l: Ledger, request: RunInput) {
  return dispatchRun(l, queueRun(l, request).id);
}

/** Repair historical cards in a separate commit so a rejected late click cannot undo the repair. */
function reconcileStaleCards(l: Ledger) {
  const incidents = hasStaleIncidents(l);
  const approvals = hasStaleApprovals(l);
  if (incidents || approvals) write(l, () => {
    if (incidents) reconcileStaleIncidents(l);
    if (approvals) reconcileStaleApprovals(l);
  });
}

/** Local host surface, not a remote method dispatcher. Identity and owner-only commands stay at the host. */
export function services(base: Ledger) {
  const listeners = new Set<() => void>();
  const l: Ledger = { ...base, committed() {
    // Wake readers after COMMIT, never inside a transaction or on rollback.
    for (const ready of listeners) queueMicrotask(ready);
  } };
  const sealed = () => !!find(l, "SELECT 1 FROM release_attempt WHERE phase='sealed' LIMIT 1");
  if (!sealed()) expireTrials(l);
  function bind<A extends unknown[], R>(op: (ledger: Ledger, ...args: A) => R, mode: "query" | "command" | "file" | "inbox") {
    return (...args: A): R => {
      requireThat(l.db.isOpen && !l.db.isTransaction, "Store closed or reentrant");
      // Freeze approval/mission mutations until recovery; keep durable inbox admission live.
      if (sealed()) requireThat(mode === "query" || mode === "inbox", "release_already_sealed");
      else {
        expireDue(l);
        reconcileStaleCards(l);
      }
      const work = () => op(l, ...args);
      if (mode === "file") return work(); // owns rollback for the file AND the SQLite commit
      return mode === "query" ? read(l, work) : write(l, work);
    };
  }
  const command = <A extends unknown[], R>(op: (l: Ledger, ...args: A) => R) => bind(op, "command");
  const query = <A extends unknown[], R>(op: (l: Ledger, ...args: A) => R) => bind(op, "query");
  return {
    ...progressLedger(l),
    hasQaRequirement: query(hasQaRequirement), recordQaVerificationForRun: command(recordQaVerificationForRun),
    recordQaVerification: command(recordQaVerification), verifyQaGate: query(verifyQaGate),
    ...releaseContinuity(l),
    chatRoutes: query(chatRoutes), setChatRoutes: command(setChatRoutes),
    chatTargets: query(chatTargets), chatHistory: query(chatHistory), routeStanding: command(routeStanding),
    dispatchTeam: command(dispatchTeam),
    teamMissionIds: query((ledger, dept: DepartmentId, includeCompleted = false) => all(ledger, `
      SELECT id FROM missions m WHERE EXISTS (SELECT 1 FROM tasks t WHERE t.mission_id=m.id AND t.depth=1 AND t.department_id=?)
      AND (m.control_state NOT IN ('completed','cancelled') OR (?=1 AND m.id IN (
        SELECT r.id FROM missions r WHERE r.control_state='completed' AND EXISTS (
          SELECT 1 FROM tasks t WHERE t.mission_id=r.id AND t.depth=1 AND t.department_id=?)
        ORDER BY r.rowid DESC LIMIT 20))) ORDER BY m.rowid DESC`, dept, Number(includeCompleted), dept).map(row => str<MissionId>(row, "id"))),
    listDiagnoses: query(listDiagnoses), reviewDiagnosis: command(reviewDiagnosis), submitDiagnosis: command(submitDiagnosis),
    ownerCancelTask: command(ownerCancelTask), ownerRetryTask: command(ownerRetryTask), ownerSwitchModelAndRetry: command(ownerSwitchModelAndRetry),
    ownerResolveIncident: command(ownerResolveIncident),
    learning: (policy: LearningPolicy) => learningLedger(l, policy),
    departmentMemoryScope: query(departmentMemoryScope), rememberDepartmentMemory: command(rememberDepartmentMemory),
    searchDepartmentMemories: query(searchDepartmentMemories), listDepartmentMemories: query(listDepartmentMemories),
    getDepartmentMemory: query(getDepartmentMemory), toggleDepartmentMemory: command(toggleDepartmentMemory),
    revokeDepartmentMemory: command(revokeDepartmentMemory),
    listActiveDepartmentIds: query(ledger => all(ledger, `SELECT id FROM departments WHERE company_id=? AND lifecycle!='archived'
      ORDER BY rowid`, company(ledger).id).map(row => str<DepartmentId>(row, "id"))),
    rememberCompanyMemory: command(rememberCompanyMemory),
    consolidateCompanyMemories: command(consolidateCompanyMemories),
    consolidateDepartmentMemories: command(consolidateDepartmentMemories),
    purgeExpiredArchivedDepartments: command(purgeExpiredArchivedDepartments),
    nextArchivedDepartmentPurgeDelay: query(nextArchivedDepartmentPurgeDelay),
    listPurgedDepartmentIds: query(listPurgedDepartmentIds),
    onCommit(ready: () => void) {
      listeners.add(ready);
      return () => { listeners.delete(ready); };
    },
    createProactiveItem: command(createProactiveItem), getProactiveItem: query(getProactiveItem),
    listProactiveItems: query(listProactiveItems), listDueProactiveItems: query(listDueProactiveItems),
    listMatchingEventProactiveItems: query(listMatchingEventProactiveItems), listActiveConditionProactiveItems: query(listActiveConditionProactiveItems),
    claimProactiveItem: command(claimProactiveItem), settleProactiveSpeak: command(settleProactiveSpeak),
    settleProactiveSilent: command(settleProactiveSilent), settleProactiveReschedule: command(settleProactiveReschedule),
    settleProactiveDeferred: command(settleProactiveDeferred), settleProactiveMerged: command(settleProactiveMerged),
    rescheduleProactiveItem: command(rescheduleProactiveItem), cancelProactiveItem: command(cancelProactiveItem),
    getProactivePolicy: query(getProactivePolicy), setProactivePolicy: command(setProactivePolicy),
    countProactiveSpeaksSince: query(countProactiveSpeaksSince), listProactiveDeliveries: query(listProactiveDeliveries),
    listIdleActiveMissions: query(listIdleActiveMissions), deliverProactiveMessage: command(deliverProactiveMessage),
    // The host parses first; the source message, mutation and acknowledgement then commit together, without a run.
    acceptProactiveChat: command((ledger, data: MessageInput, action: Readonly<
      | { kind: "create"; title: string; body: string; trigger: Parameters<typeof createProactiveItem>[1]["trigger"] }
      | { kind: "reschedule"; id: string; expectedRev?: number; fireAt: number }
      | { kind: "cancel"; id: string; expectedRev?: number }
    >, confirmText: string) => {
      input(!data.ephemeral && !data.targetMissionId && !data.targetRoleId && data.chatLane !== "brain" &&
        !data.attachments?.length && !data.importedFiles?.length, "这句话不适合走快捷提醒");
      const accepted = receive(ledger, data);
      const clientId = PROACTIVE_ACK_PREFIX + accepted.message.id;
      if (!accepted.created) {
        const prior = find(ledger, "SELECT id FROM inbox_messages WHERE client_id=?", clientId);
        requireThat(prior, "这句话已经走普通对话处理");
        return { message: accepted.message, acknowledgement: message(ledger, str<MessageId>(prior, "id")) };
      }
      if (action.kind === "create") createProactiveItem(ledger, { title: action.title, body: action.body,
        trigger: action.trigger, sourceMessageId: accepted.message.id });
      else if (action.kind === "reschedule") {
        const { kind: _kind, ...changeTime } = action;
        rescheduleProactiveItem(ledger, changeTime);
      } else if (action.kind === "cancel") cancelProactiveItem(ledger, action.id, action.expectedRev);
      else input(false, "不支持这种提醒操作");
      const acknowledgement = deliverProactiveMessage(ledger, { clientId, intent: "proactive_ack",
        content: confirmText, segmentId: accepted.message.segmentId, replyToId: accepted.message.id });
      return { message: accepted.message, acknowledgement };
    }),
    acceptMessage: bind((ledger, data: MessageInput) => {
      const { message, created } = receive(ledger, data);
      // Idempotent replays neither schedule work nor append a second receipt.
      const supplement = created && message.targetMissionId ? recordMissionSupplement(ledger, message) : null;
      const queued = created && !message.targetMissionId ? queueRun(ledger, { kind: "chat", messageId: message.id }) : null;
      return { message, queued, supplement };
    }, "inbox"),
    acceptVoiceMessage: command((ledger, segmentId: SegmentId, utteranceId: string, content: string) => {
      const { message: accepted, created } = receive(ledger, {
        clientId: voiceClientPrefix + utteranceId, segmentId, content, chatLane: "front",
      }, "voice_mode");
      input(created, "这句语音已提交");
      return queueRun(ledger, { kind: "chat", messageId: accepted.id });
    }),
    acceptVoiceReminder: command((ledger, id: RunId, attempt: number, messageId: MessageId,
      reminder: { title: string; body: string; fireAt: number }, confirmText: string) => {
      const r = run(ledger, id), source = message(ledger, messageId);
      requireThat(r.state === "running" && r.attempt === attempt && r.target.kind === "chat" && r.target.messageId === messageId &&
        isVoiceClient(source.clientId) && source.segmentId === company(ledger).segmentId, "语音执行已过期");
      const clientId = PROACTIVE_ACK_PREFIX + messageId;
      const previous = find(ledger, "SELECT id FROM inbox_messages WHERE client_id=?", clientId);
      if (previous) return message(ledger, str<MessageId>(previous, "id"));
      createProactiveItem(ledger, { title: reminder.title, body: reminder.body,
        trigger: { kind: "once", fireAt: reminder.fireAt }, sourceMessageId: messageId });
      return deliverProactiveMessage(ledger, { clientId, intent: "proactive_ack", segmentId: source.segmentId,
        content: confirmText, replyToId: messageId });
    }),
    finishVoiceRun: command((ledger, id: RunId, attempt: number, messageId: MessageId, content: string) => {
      const r = run(ledger, id), source = message(ledger, messageId);
      requireThat(r.state === "running" && r.attempt === attempt && r.target.kind === "chat" && r.target.messageId === messageId &&
        isVoiceClient(source.clientId), "语音执行已过期");
      const clientId = PROACTIVE_ACK_PREFIX + messageId;
      const previous = find(ledger, "SELECT id FROM inbox_messages WHERE client_id=?", clientId);
      if (!previous) deliverProactiveMessage(ledger, { clientId, intent: "proactive_ack",
        segmentId: source.segmentId, content, replyToId: messageId });
      else if (message(ledger, str<MessageId>(previous, "id")).content !== content)
        receive(ledger, { clientId: `${clientId}-voice-result`, chatLane: "front",
          segmentId: source.segmentId, content, replyToId: messageId }, "proactive_ack");
      return finishRun(ledger, id);
    }),
    cancelQueuedVoice: command((ledger, id: RunId, attempt: number, messageId: MessageId) => {
      const r = run(ledger, id);
      if (r.state !== "queued" || r.attempt !== attempt || r.target.kind !== "chat" || r.target.messageId !== messageId ||
          !isVoiceClient(message(ledger, messageId).clientId)) return false;
      cancelQueuedChatRun(ledger, id, "未启动的语音指令已取消");
      return true;
    }),
    findRun: query((ledger, id: RunId) => {
      const row = find(ledger, "SELECT * FROM runs WHERE id=?", id);
      return row ? runRow(row) : null;
    }),
    markInTurnMessagesConsumed: command((ledger, messages: readonly MessageId[]) => {
      for (const id of messages) emit(ledger, "message", id, 1, "message.in_turn_consumed", "对话已处理补充");
    }),
    promoteRunControlMessage: command((ledger, messageId: MessageId) => {
      if (!find(ledger, `SELECT 1 FROM inbox_messages m WHERE m.id=? AND ${needsModelReply}`, messageId)) return null;
      const existing = getMessageResult(ledger, messageId);
      if (existing.outputs.length) return null;
      const prior = existing.runs.at(-1);
      if (prior && prior.state !== "cancelled") return prior;
      return queueRun(ledger, { kind: "chat", messageId });
    }),
    // A never-started acceptance is safe to restore. An interrupted standalone run may have effects; do not replay it.
    recoverRunControlMessages: query(ledger => all(ledger, `SELECT m.id FROM inbox_messages m
      JOIN events e ON e.entity_id=m.id AND e.entity_type='message' AND e.kind='message.run_control'
      WHERE ${needsModelReply}
        AND NOT EXISTS (SELECT 1 FROM events c WHERE c.entity_id=m.id AND c.kind='message.in_turn_consumed')
        AND NOT EXISTS (SELECT 1 FROM run_outputs o WHERE o.message_id=m.id)
        AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.message_id=m.id AND (r.state!='cancelled'
          OR EXISTS (SELECT 1 FROM events c WHERE c.entity_id=r.id AND c.kind IN ('run.cancelled','run.started'))))
        AND (m.target_mission_id IS NULL OR EXISTS (SELECT 1 FROM missions root WHERE root.id=m.target_mission_id
          AND root.control_state='active' AND root.epoch=m.target_epoch)) ORDER BY m.rowid`).map(row => str<MessageId>(row, "id"))),
    getRunControlAcceptance: query((ledger, clientId: string, requestHash: string) => {
      const row = find(ledger, `SELECT e.entity_id, e.payload_json FROM inbox_messages m JOIN events e ON e.entity_id=m.id
        WHERE m.client_id=? AND e.entity_type='message' AND e.kind='message.run_control'`, clientId);
      if (!row) return null;
      const prior = decode<RunControlAcceptance>(row, "payload_json");
      if (prior.requestHash !== requestHash) throw new CompanyError("conflict", "Client id already used for another message",
        { userDetail: "这条发送编号已经用过，请重新发送。" });
      return prior;
    }),
    acceptRunControlMessage: command((ledger, data: MessageInput, options?: {
      cancelQueuedRunId?: RunId; acceptance?: Omit<RunControlAcceptance, "messageId">;
    }) => {
      const { message, created } = receive(ledger, data, "run_control");
      const queued = created ? queueRun(ledger, { kind: "chat", messageId: message.id }) : null;
      if (queued && options?.cancelQueuedRunId && run(ledger, options.cancelQueuedRunId).state === "queued")
        cancelQueuedChatRun(ledger, options.cancelQueuedRunId);
      if (queued && options?.acceptance) recordRunControlAcceptance(ledger, { ...options.acceptance,
        messageId: message.id, runId: options.acceptance.runId ?? queued.id });
      return { message, created, queued };
    }),
    recordInTurnMessage: command((ledger, data: MessageInput, info: Pick<InTurnMessageReceipt, "runId" | "parentMessageId" | "mode">,
      acceptance?: Omit<RunControlAcceptance, "messageId">) => {
      const { message, created } = receive(ledger, data, "run_control");
      if (created) {
        recordInTurnMessageEvent(ledger, message, info);
        if (acceptance) recordRunControlAcceptance(ledger, { ...acceptance, messageId: message.id });
      }
      return { message, created };
    }),
    acceptMissionCompletionReceipt: command(acceptMissionCompletionReceipt),
    missionCompletionReceiptContext: query(missionCompletionReceiptContext),
    pendingMissionCompletionReceipts: query(pendingMissionCompletionReceipts),
    acceptAsyncFollowup: command((ledger, data: MessageInput) => {
      const { message, created } = receive(ledger, data, "async_followup");
      const queued = created ? queueRun(ledger, { kind: "chat", messageId: message.id }) : null;
      return { message, queued };
    }),
    acceptBrainEscalation: bind((ledger, data: MessageInput, autoSnapshot?: string) => {
      // Persist both messages and the single brain run atomically. A replay must not hash a changed scene.
      const front = autoSnapshot === undefined ? null : receive(ledger, data);
      if (front && !front.created) {
        const previous = find(ledger, "SELECT id FROM inbox_messages WHERE client_id=?", `brain-escalate-auto-${front.message.id}`);
        return { source: front.message, message: previous ? message(ledger, str<MessageId>(previous, "id")) : front.message,
          queued: null, created: false };
      }
      const source = front?.message;
      const { message: escalated, created } = receive(ledger, source ? {
        clientId: `brain-escalate-auto-${source.id}`, chatLane: "brain", replyToId: source.id, segmentId: source.segmentId,
        content: `${source.content}\n\n${autoSnapshot}`, attachments: source.attachments,
        ...(source.importedFiles ? { importedFiles: source.importedFiles } : {}),
      } : data, "brain_escalation");
      const queued = created ? queueRun(ledger, { kind: "chat", messageId: escalated.id }) : null;
      if (escalated.replyToId) {
        inheritOriginLinks(ledger, "chat_message", escalated.replyToId, "chat_message", escalated.id);
      }
      return { source, message: escalated, queued, created };
    }, "inbox"),
    acceptBrainSupplement: command((ledger, data: MessageInput, redirectQueued?: RunId) => {
      const { message, created } = receive(ledger, data, "brain_supplement");
      const queued = created ? queueRun(ledger, { kind: "chat", messageId: message.id }) : null;
      if (queued && redirectQueued) cancelQueuedBrainRun(ledger, redirectQueued, message.segmentId);
      if (message.replyToId) {
        inheritOriginLinks(ledger, "chat_message", message.replyToId, "chat_message", message.id);
      }
      return { message, queued };
    }),
    resolveOwnerSourceMessage: query(resolveOwnerSourceMessage),
    requestRevision: command(requestRevision), revisionSource: query(revisionSource),
    toolsPolicy: query(toolsPolicy), setToolsPolicy: command(setToolsPolicy), scenes: query(scenes),
    fullAccessState: query(fullAccessState), setFullAccess: command(setFullAccess),
    askTool: command((ledger, ...args: Parameters<typeof askTool> extends [Ledger, ...infer A] ? A : never) => {
      assertRecoveryReplaySafe(ledger, args[0], args[1]);
      return askTool(ledger, ...args);
    }),
    beginTool: command((ledger, ...args: Parameters<typeof beginTool> extends [Ledger, ...infer A] ? A : never) => {
      assertRecoveryReplaySafe(ledger, args[0], args[1]);
      return beginTool(ledger, ...args);
    }),
    endTool: command(endTool),
    browserView: query(browserView), recordBrowser: command(recordBrowser),
    initializeCompany: command(initializeCompany), configureExecutive: command(configureExecutive),
    ownerCreateDepartment: command(ownerCreateDepartment), ownerUpdateDepartment: command(ownerUpdateDepartment),
    ownerHireRole: command(ownerHireRole),
    ownerUpdateRole: command(ownerUpdateRole), ownerRetireRole: command(ownerRetireRole),
    ownerArchiveDepartment: command(ownerArchiveDepartment),
    setAllowedModels: command(setAllowedModels), submitMessage: command(submitMessage),
    turnPage: command(turnPage), selectSegment: command(selectSegment),
    hasSegment: query(hasSegment), hasRunningInSegment: query(hasRunningInSegment),
    openMission: command(openMission), assignDepartment: command(assignDepartment), staffAndAssign: command(staffAndAssign),
    addDependency: command(addDependency), publishRoleVersion: command(publishRoleVersion), retireRole: command(retireRole),
    archiveDepartment: command(archiveDepartment), reviewTask: command(reviewTask), completeMission: command(completeMission),
    preflightMissionCompletion: query(preflightMissionCompletion), preflightTaskReport: query(preflightTaskReport),
    preflightHeadDirectCompletion: query(preflightHeadDirectCompletion),
    queueRun: command(queueRun), dispatchRun: command(dispatchRun), startRun: command(startRun),
    finishRun: command(finishRun), failRun: command(failRun), saveCheckpoint: command(saveCheckpoint),
    isRunCircuitOpen: query(isRunCircuitOpen),
    getTargetFailureCount: query((ledger, runId: RunId) => getTargetFailureCount(ledger, run(ledger, runId))),
    hasTask: query((ledger, taskId: TaskId) => !!find(ledger, "SELECT 1 FROM tasks WHERE id=?", taskId)),
    restoreMission: command(restoreMission), findSupersededTaskIds: query(findSupersededTaskIds),
    reconcileSupersededTasks: command(reconcileSupersededTasks),
    schedulingWork: query(ledger => ({
      queued: all(ledger, "SELECT id FROM runs WHERE state='queued' ORDER BY rowid").map(row => str<RunId>(row, "id")),
      // mission.open may still be returning its acknowledgement; never infer handoff during its source chat.
      missions: all(ledger, `SELECT m.id FROM missions m WHERE m.control_state='active' AND
        (EXISTS (SELECT 1 FROM events e WHERE e.mission_id=m.id AND e.kind='mission.workspace_ready') OR
         EXISTS (SELECT 1 FROM run_outputs o WHERE o.mission_id=m.id AND
          (o.message_id=m.source_message_id OR o.message_id IS NULL)) OR
         EXISTS (SELECT 1 FROM runs r WHERE r.mission_id=m.id AND r.target_kind!='chat') OR
         EXISTS (SELECT 1 FROM events e WHERE e.mission_id=m.id AND e.kind='mission.restored') OR
         EXISTS (SELECT 1 FROM tasks t WHERE t.mission_id=m.id AND t.state IN ('queued','returned')))
        AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.target_kind='chat' AND r.message_id=m.source_message_id
          AND r.state IN ('queued','running','waiting_approval','draining'))
        ORDER BY m.rowid`).map(row => str<MissionId>(row, "id")),
    })),
    openIncident: command(openIncident), listIncidents: query(listIncidents), resolveIncident: command(resolveIncident),
    escalateIncident: command(escalateIncident), pendingIncidentIds: query(pendingIncidentIds),
    notifyIncidents: command(notifyIncidents), recordHeartbeat: command(recordHeartbeat),
    listActiveHeartbeats: query(listActiveHeartbeats), clearHeartbeat: command(clearHeartbeat),
    getHeadMissionOverview: query(getHeadMissionOverview), headResolveIncident: command(headResolveIncident),
    headRetryTask: command(headRetryTask), headReopenReviewTask: command(headReopenReviewTask),
    headPauseMission: command(headPauseMission), headResumeMission: command(headResumeMission),
    headRescheduleDepartment: command(headRescheduleDepartment), headRequestClosureRetry: command(headRequestClosureRetry),
    recordAutoScopeApproval: command(recordAutoScopeApproval), listAutoApprovedScopes: query(listAutoApprovedScopes),
    countSelfHealEvents: query(countSelfHealEvents), systemSelfHealRequeueTask: command(systemSelfHealRequeueTask),
    systemSelfHealClosureRetry: command(systemSelfHealClosureRetry), recordSelfHealEvent: command(recordSelfHealEvent),
    escalateSelfHealExhausted: command(escalateSelfHealExhausted), patrolWakeHead: command(patrolWakeHead),
    patrolEscalateToExecutive: command(patrolEscalateToExecutive),
    retryTask: command(retryTask), switchRoleModelAndRetry: command(switchRoleModelAndRetry),
    reassignTask: command(reassignTask), cancelSubtask: command(cancelSubtask),
    pauseMission: command(pauseMission), markRunDrained: command(markRunDrained), confirmEffects: command(confirmEffects),
    resumeMission: command(resumeMission), cancelMission: command(cancelMission),
    markRecoveryTracking: command(markRecoveryTracking), beginRecoveryEffect: command(beginRecoveryEffect),
    finishRecoveryEffect: command(finishRecoveryEffect), interruptForShutdown: command(interruptForShutdown),
    createApproval: command((ledger, request: ApprovalRequest) => createApproval(ledger, request)),
    respondApproval: command(respondApproval), consumeApproval: command(consumeApproval),
    submitArtifact: bind(submitArtifact, "file"), reviseDeliverable: bind(reviseDeliverable, "file"),
    verifyArtifact: command(verifyArtifact), canReadArtifact: query(canReadArtifact), readArtifactSegment: query(readArtifactSegment),
    readMissionOriginSegment: command(readMissionOriginSegment), missionOriginReadCursors: query(missionOriginReadCursors),
    exportArtifact: query(exportArtifact), getArtifact: query(metadata),
    listArtifacts: query(listArtifacts),
    settleModelRun: command(settleModelRun), getMessageResult: query(getMessageResult),
    missionSupplementsForRun: query(missionSupplementsForRun),
    getCompany: query(company), getDepartment: query(department), getMission: query(mission), getTask: query(task),
    getRole: query(role), getRoleVersion: query(version), getMessage: query(message), getRun: query(run),
    decisionCursor: query(watermark), listHeadDecisions: query(listHeadDecisions), respondHeadDecision: command(respondHeadDecision),
    getConsoleSnapshot: query(getConsoleSnapshot), getDepartmentViews: query(getDepartmentViews),
    getMissionEvents: query(getMissionEvents), getMissionGhostTiming: query(getMissionGhostTiming),
    getMissionTree: query(getMissionTree), getEventsAfter: query(getEventsAfter), getMissionPatrolActivity: query(getMissionPatrolActivity),
    listSegmentMessages: query(listSegmentMessages),
  };
}

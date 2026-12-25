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
import type { ApprovalRequest, DepartmentId, LearningPolicy, MessageInput, MissionId, RunId, RunInput, TaskId } from "../../contracts/src/index.ts";
import { consumeApproval, createApproval, expireDue, hasStaleApprovals, reconcileStaleApprovals, respondApproval } from "./approvals.ts";
import { exportArtifact, metadata, readArtifactSegment, reviseDeliverable, submitArtifact, verifyArtifact } from "./artifacts.ts";
import {
  assertRecoveryReplaySafe, beginRecoveryEffect, cancelMission, confirmEffects, finishRecoveryEffect, interruptForShutdown,
  markRecoveryTracking, markRunDrained, pauseMission, restoreMission, resumeMission,
} from "./control.ts";
import { clearHeartbeat, escalateIncident, listActiveHeartbeats, listIncidents, notifyIncidents, openIncident,
  hasStaleIncidents, pendingIncidentIds, reconcileStaleIncidents, recordHeartbeat, resolveIncident } from "./incidents.ts";
import { learningLedger } from "./learning-ledger.ts";
import { expireTrials } from "./trials.ts";
import { hasRunningInSegment, hasSegment, receive, selectSegment, submitMessage, turnPage } from "./inbox.ts";
import { all, find, read, requireThat, str, write, type Ledger } from "./ledger.ts";
import { consolidateCompanyMemories, rememberCompanyMemory } from "./memory.ts";
import {
  archiveDepartment, configureExecutive, initializeCompany, publishRoleVersion, retireRole, setAllowedModels,
  ownerCreateDepartment, ownerUpdateDepartment, ownerHireRole, ownerUpdateRole, ownerRetireRole, ownerArchiveDepartment,
} from "./organization.ts";
import { getMessageResult, missionSupplementsForRun, recordMissionSupplement, settleModelRun } from "./outputs.ts";
import { fullAccessState, setFullAccess } from "./permissions.ts";
import { company, department, message, mission, role, task, run, version } from "./records.ts";
import { completeMission, preflightHeadDirectCompletion, preflightMissionCompletion, reviewTask } from "./reviews.ts";
import { requestRevision, revisionSource } from "./revisions.ts";
import { askTool, beginTool, browserView, endTool, recordBrowser, scenes, setToolsPolicy, toolsPolicy } from "./tools.ts";
import { cancelQueuedBrainRun, dispatchRun, failRun, finishRun, getTargetFailureCount, isRunCircuitOpen, preflightTaskReport, queueRun, saveCheckpoint } from "./runs.ts";
import { cancelSubtask, reassignTask, retryTask, switchRoleModelAndRetry } from "./supervision.ts";
import { addDependency, assignDepartment, dispatchTeam, openMission, staffAndAssign } from "./tasks.ts";
import {
  getConsoleSnapshot, getDepartmentViews, getEventsAfter, getMissionPatrolActivity, getMissionTree, listArtifacts, listSegmentMessages,
} from "./views.ts";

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
  expireTrials(l);
  function bind<A extends unknown[], R>(op: (ledger: Ledger, ...args: A) => R, mode: "query" | "command" | "file") {
    return (...args: A): R => {
      requireThat(l.db.isOpen && !l.db.isTransaction, "Store closed or reentrant");
      expireDue(l);
      reconcileStaleCards(l);
      const work = () => op(l, ...args);
      if (mode === "file") return work(); // owns rollback for the file AND the SQLite commit
      return mode === "query" ? read(l, work) : write(l, work);
    };
  }
  const command = <A extends unknown[], R>(op: (l: Ledger, ...args: A) => R) => bind(op, "command");
  const query = <A extends unknown[], R>(op: (l: Ledger, ...args: A) => R) => bind(op, "query");
  return {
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
    acceptMessage: command((ledger, data: MessageInput) => {
      const { message, created } = receive(ledger, data);
      // Idempotent replays neither schedule work nor append a second receipt.
      const supplement = created && message.targetMissionId ? recordMissionSupplement(ledger, message) : null;
      const queued = created && !message.targetMissionId ? queueRun(ledger, { kind: "chat", messageId: message.id }) : null;
      return { message, queued, supplement };
    }),
    acceptAsyncFollowup: command((ledger, data: MessageInput) => {
      const { message, created } = receive(ledger, data, "async_followup");
      const queued = created ? queueRun(ledger, { kind: "chat", messageId: message.id }) : null;
      return { message, queued };
    }),
    acceptBrainSupplement: command((ledger, data: MessageInput, redirectQueued?: RunId) => {
      const { message, created } = receive(ledger, data, "brain_supplement");
      const queued = created ? queueRun(ledger, { kind: "chat", messageId: message.id }) : null;
      if (queued && redirectQueued) cancelQueuedBrainRun(ledger, redirectQueued, message.segmentId);
      return { message, queued };
    }),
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
    verifyArtifact: command(verifyArtifact), readArtifactSegment: query(readArtifactSegment),
    exportArtifact: query(exportArtifact), getArtifact: query(metadata),
    listArtifacts: query(listArtifacts),
    settleModelRun: command(settleModelRun), getMessageResult: query(getMessageResult),
    missionSupplementsForRun: query(missionSupplementsForRun),
    getCompany: query(company), getDepartment: query(department), getMission: query(mission), getTask: query(task),
    getRole: query(role), getRoleVersion: query(version), getMessage: query(message), getRun: query(run),
    getConsoleSnapshot: query(getConsoleSnapshot), getDepartmentViews: query(getDepartmentViews),
    getMissionTree: query(getMissionTree), getEventsAfter: query(getEventsAfter), getMissionPatrolActivity: query(getMissionPatrolActivity),
    listSegmentMessages: query(listSegmentMessages),
  };
}

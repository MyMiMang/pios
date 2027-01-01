import { cancelRootCards, cancelTaskCards } from "./approvals.ts";
import { closeStaleMissionIncidents, closeStaleTaskIncidents, isOwnerBlockedIncident, listIncidents } from "./incidents.ts";
import { recordDiagnosis } from "./diagnoses.ts";
import type { ArtifactId, Mission, RunId, TaskId } from "../../contracts/src/index.ts";
import { currentRun, executiveMission, headTask } from "./access.ts";
import { checkedResult, inspectDeliveryResult, requireDeliveryResult } from "./artifacts.ts";
import { all, change, CompanyError, denyUnless, emit, find, input, now, requireThat, type Ledger } from "./ledger.ts";
import { captureReview } from "./memory.ts";
import { inspectQaCompletion } from "./qa-gate.ts";
import { mission, run, task } from "./records.ts";
import { inspectPassedChildren, requirePassedChildren, succeed } from "./runs.ts";
import { reconcileSupersededTasks } from "./superseded.ts";
import { text } from "./validate.ts";

/** Only the immediate superior can accept or send work back. A return closes this version permanently. */
export function reviewTask(
  l: Ledger, reviewerId: RunId, taskId: TaskId, expectedRev: number, decision: "pass" | "return", note: string,
  unmergedTaskIds?: readonly TaskId[],
) {
  input(decision === "pass" || decision === "return");
  const actor = currentRun(l, reviewerId);
  const target = task(l, taskId);
  denyUnless(actor.root?.id === target.missionId && (target.depth === 1
    ? actor.run.target.kind === "mission" : actor.task?.id === target.parentTaskId), "Immediate superior required");
  requireThat(target.state === "review" && target.rev === expectedRev, "Task is not awaiting this review");
  if (decision === "pass") {
    requirePassedChildren(l, target);
    if (target.resultArtifactId) checkedResult(l, target.missionId, target.resultArtifactId);
  }
  const passed = decision === "pass";
  change(l, `INSERT INTO task_reviews(mission_id,task_id,target_rev,reviewer_run_id,decision,note,artifact_id,created_at)
    VALUES(?,?,?,?,?,?,?,?)`, target.missionId, taskId, target.rev, reviewerId, decision, text(note), target.resultArtifactId, now(l));
  if (target.depth === 2) captureReview(l, reviewerId, taskId, expectedRev);
  if (!passed) {
    const prior = find(l, "SELECT id FROM runs WHERE task_id=? ORDER BY attempt DESC LIMIT 1", target.id);
    if (prior && typeof prior.id === "string") recordDiagnosis(l, prior.id as RunId, "friction", "task_returned");
  }
  const nextRev = passed ? expectedRev : expectedRev + 1;
  change(l, `UPDATE tasks SET state=?,review_note=?,result_artifact_id=?,rev=? WHERE id=? AND rev=? AND state='review'`,
    passed ? "passed" : "returned", note, passed ? target.resultArtifactId : null, nextRev, taskId, expectedRev);
  emit(l, "task", target.id, nextRev, passed ? "task.passed" : "task.returned",
    passed ? "验收通过" : "已退回返工", target.missionId, { reviewerId, reviewedRev: expectedRev });
  if (passed) {
    closeStaleTaskIncidents(l, target.id, "task_already_passed");
    cancelTaskCards(l, target.id, "approval_task_passed");
    if (target.depth === 2) reconcileSupersededTasks(l, target.missionId, unmergedTaskIds);
  }
  return task(l, taskId);
}

const completionBlocked = (error: string) => ({ ok: false as const, reason: "mission_not_ready" as const, error });

function completionBlock(l: Ledger, root: Mission, runId: RunId, requiredQaBuildHash?: string | import("../../contracts/src/index.ts").QaCompletionRequirement) {
  if (find(l, `SELECT 1 FROM runs WHERE mission_id=? AND (pending_unknown_effects_json!='[]' OR
    (id!=? AND state IN ('queued','running','waiting_approval','draining')))`, root.id, runId))
    return completionBlocked("Unsettled attempts");
  if (find(l, "SELECT 1 FROM approvals WHERE mission_id=? AND state='pending'", root.id)) return completionBlocked("Pending decision");
  return inspectQaCompletion(l, root, requiredQaBuildHash);
}

function inspectMissionCompletion(l: Ledger, root: Mission, gmId: RunId, requiredQaBuildHash?: string | import("../../contracts/src/index.ts").QaCompletionRequirement) {
  const children = inspectPassedChildren(l, root);
  if (!children.ok) return children;
  return completionBlock(l, root, gmId, requiredQaBuildHash) ?? { ok: true as const, scope: { missionId: root.id, runId: gmId,
    passedResults: children.passedResults, ownerAcceptanceRequired: !children.hasChildren } };
}

export function preflightMissionCompletion(l: Ledger, gmId: RunId, result: unknown, requiredQaBuildHash?: string | import("../../contracts/src/index.ts").QaCompletionRequirement) {
  const ready = inspectMissionCompletion(l, executiveMission(l, gmId), gmId, requiredQaBuildHash);
  return ready.ok ? inspectDeliveryResult(l, ready.scope, result) : ready;
}

export function completeMission(l: Ledger, gmId: RunId, resultId: ArtifactId, requiredQaBuildHash?: string | import("../../contracts/src/index.ts").QaCompletionRequirement) {
  const root = executiveMission(l, gmId);
  const ready = inspectMissionCompletion(l, root, gmId, requiredQaBuildHash);
  if (!ready.ok) throw new CompanyError("conflict", ready.error);
  requireDeliveryResult(l, ready.scope, resultId);
  closeStaleMissionIncidents(l, root.id, "mission_completed");
  cancelRootCards(l, root.id, "approval_mission_ended");
  succeed(l, run(l, gmId));
  change(l, `UPDATE missions SET control_state='completed',result_artifact_id=?,rev=rev+1
    WHERE id=? AND epoch=? AND rev=? AND control_state='active'`, resultId, root.id, root.epoch, root.rev);
  emit(l, "mission", root.id, root.rev + 1, "mission.completed", "项目已交付", root.id, { resultId, receiptPending: true, runId: gmId });
  return mission(l, root.id);
}

function inspectHeadDirectCompletion(l: Ledger, headRunId: RunId, requiredQaBuildHash?: string | import("../../contracts/src/index.ts").QaCompletionRequirement) {
  const { root, parent } = headTask(l, headRunId);
  const departments = all(l, "SELECT id FROM tasks WHERE mission_id=? AND depth=1 AND state!='cancelled'", root.id);
  if (departments.length !== 1 || departments[0]?.id !== parent.id ||
      !root.acceptance.every(c => parent.criteriaIds.includes(c.id))) return {
    ok: false as const, reason: "multi_department_requires_executive" as const,
    error: "本项目涉及多个小组，须由总控大脑汇总终审；请去掉 completeMission 调用 task.report 上报。",
  };
  const children = inspectPassedChildren(l, parent);
  if (!children.ok) return children;
  const blocked = completionBlock(l, root, headRunId, requiredQaBuildHash);
  if (blocked) return blocked;
  if (listIncidents(l, { missionId: root.id, activeOnly: true }).some(i => i.escalatedTo === "owner" || isOwnerBlockedIncident(l, i)))
    return completionBlocked("Owner reconciliation required");
  return { ok: true as const, root, parent,
    scope: { missionId: root.id, runId: headRunId, passedResults: children.passedResults } };
}

export function preflightHeadDirectCompletion(l: Ledger, headRunId: RunId, result: unknown, requiredQaBuildHash?: string | import("../../contracts/src/index.ts").QaCompletionRequirement) {
  const ready = inspectHeadDirectCompletion(l, headRunId, requiredQaBuildHash);
  return ready.ok ? inspectDeliveryResult(l, ready.scope, result) : ready;
}

/** Runs inside settleModelRun's transaction, so the disposition and user-visible output commit together. */
export function completeMissionDirectlyByHead(l: Ledger, headRunId: RunId, resultId: ArtifactId, requiredQaBuildHash?: string | import("../../contracts/src/index.ts").QaCompletionRequirement) {
  const ready = inspectHeadDirectCompletion(l, headRunId, requiredQaBuildHash);
  if (!ready.ok) throw new CompanyError("conflict", ready.error);
  const { root, parent, scope } = ready;
  requireDeliveryResult(l, scope, resultId);
  change(l, "UPDATE tasks SET state='passed',result_artifact_id=? WHERE id=? AND rev=? AND state='running'", resultId, parent.id, parent.rev);
  const payload = { resultId, by: "head", headTaskId: parent.id };
  emit(l, "task", parent.id, parent.rev, "task.passed", "小组已验真交付", root.id, { ...payload, runId: headRunId });
  closeStaleMissionIncidents(l, root.id, "mission_completed");
  cancelRootCards(l, root.id, "approval_mission_ended");
  succeed(l, run(l, headRunId));
  change(l, `UPDATE missions SET control_state='completed',result_artifact_id=?,rev=rev+1
    WHERE id=? AND epoch=? AND rev=? AND control_state='active'`, resultId, root.id, root.epoch, root.rev);
  emit(l, "mission", root.id, root.rev + 1, "mission.head_completed", "小组已直接交付", root.id, payload);
  emit(l, "mission", root.id, root.rev + 1, "mission.completed", "项目已交付", root.id, { ...payload, receiptPending: true, runId: headRunId });
  return mission(l, root.id);
}

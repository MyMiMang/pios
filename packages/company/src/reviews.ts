import { cancelRootCards, cancelTaskCards } from "./approvals.ts";
import { closeStaleMissionIncidents, closeStaleTaskIncidents } from "./incidents.ts";
import { recordDiagnosis } from "./diagnoses.ts";
import type { ArtifactId, Mission, RunId, TaskId } from "../../contracts/src/index.ts";
import { currentRun, executiveMission } from "./access.ts";
import { checkedResult, inspectDeliveryResult, requireDeliveryResult } from "./artifacts.ts";
import { change, CompanyError, denyUnless, emit, find, input, now, requireThat, type Ledger } from "./ledger.ts";
import { captureReview } from "./memory.ts";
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

function inspectMissionCompletion(l: Ledger, root: Mission, gmId: RunId) {
  const children = inspectPassedChildren(l, root);
  if (!children.ok) return children;
  const blocked = (error: string) => ({ ok: false as const, reason: "mission_not_ready" as const, error });
  if (find(l, `SELECT 1 FROM runs WHERE mission_id=? AND id!=?
    AND (state IN ('queued','running','waiting_approval','draining') OR pending_unknown_effects_json!='[]')`, root.id, gmId))
    return blocked("Unsettled attempts");
  if (find(l, "SELECT 1 FROM approvals WHERE mission_id=? AND state='pending'", root.id)) return blocked("Pending decision");
  return { ok: true as const, scope: { missionId: root.id, runId: gmId,
    passedResults: children.passedResults, ownerAcceptanceRequired: !children.hasChildren } };
}

export function preflightMissionCompletion(l: Ledger, gmId: RunId, result: unknown) {
  const ready = inspectMissionCompletion(l, executiveMission(l, gmId), gmId);
  return ready.ok ? inspectDeliveryResult(l, ready.scope, result) : ready;
}

export function completeMission(l: Ledger, gmId: RunId, resultId: ArtifactId) {
  const root = executiveMission(l, gmId);
  const ready = inspectMissionCompletion(l, root, gmId);
  if (!ready.ok) throw new CompanyError("conflict", ready.error);
  requireDeliveryResult(l, ready.scope, resultId);
  closeStaleMissionIncidents(l, root.id, "mission_completed");
  cancelRootCards(l, root.id, "approval_mission_ended");
  succeed(l, run(l, gmId));
  change(l, `UPDATE missions SET control_state='completed',result_artifact_id=?,rev=rev+1
    WHERE id=? AND epoch=? AND rev=? AND control_state='active'`, resultId, root.id, root.epoch, root.rev);
  emit(l, "mission", root.id, root.rev + 1, "mission.completed", "项目已交付", root.id, { resultId });
  return mission(l, root.id);
}

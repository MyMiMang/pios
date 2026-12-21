import { recordDiagnosis } from "./diagnoses.ts";
import type { ArtifactId, RunId, TaskId } from "../../contracts/src/index.ts";
import { currentRun, executiveMission } from "./access.ts";
import { checkedResult } from "./artifacts.ts";
import { all, change, denyUnless, emit, find, input, now, requireThat, type Ledger } from "./ledger.ts";
import { captureReview } from "./memory.ts";
import { mission, run, task } from "./records.ts";
import { requirePassedChildren, succeed } from "./runs.ts";
import { text } from "./validate.ts";

/** Only the immediate superior can accept or send work back. A return closes this version permanently. */
export function reviewTask(
  l: Ledger, reviewerId: RunId, taskId: TaskId, expectedRev: number, decision: "pass" | "return", note: string,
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
  return task(l, taskId);
}

export function completeMission(l: Ledger, gmId: RunId, resultId: ArtifactId) {
  const root = executiveMission(l, gmId);
  requirePassedChildren(l, root);
  requireThat(!find(l, `SELECT 1 FROM runs WHERE mission_id=? AND id!=?
    AND (state IN ('queued','running','waiting_approval','draining') OR pending_unknown_effects_json!='[]')`, root.id, gmId),
  "Unsettled attempts");
  requireThat(!find(l, "SELECT 1 FROM approvals WHERE mission_id=? AND state='pending'", root.id), "Pending decision");
  const result = checkedResult(l, root.id, resultId);
  requireThat(result.kind === "deliverable", "A draft is not a final result");
  const departments = all(l, "SELECT result_artifact_id,state FROM tasks WHERE mission_id=? AND depth=1", root.id);
  if (departments.length) {
    requireThat(departments.some(r => r.state === "passed" && r.result_artifact_id === resultId) || result.runId === gmId,
      "Use an accepted department result or the executive's synthesis");
  } else {
    requireThat(result.runId === gmId && result.verificationLevel === "owner_accepted",
      "Direct delivery needs owner acceptance");
  }
  succeed(l, run(l, gmId));
  change(l, `UPDATE missions SET control_state='completed',result_artifact_id=?,rev=rev+1
    WHERE id=? AND epoch=? AND rev=? AND control_state='active'`, resultId, root.id, root.epoch, root.rev);
  emit(l, "mission", root.id, root.rev + 1, "mission.completed", "项目已交付", root.id, { resultId });
  return mission(l, root.id);
}

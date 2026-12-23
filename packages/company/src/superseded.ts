import type { MissionId, Task, TaskId } from "../../contracts/src/index.ts";
import { closeIncident, isSoftIncident, listIncidents } from "./incidents.ts";
import { all, change, emit, num, str, type Ledger } from "./ledger.ts";
import { mission, taskRow } from "./records.ts";
import { cancelTaskQueue } from "./supervision.ts";

const note = "已被已通过的替代子任务取代，自动标记过期取消";

function supersededTasks(l: Ledger, missionId: MissionId, unmergedTaskIds: readonly TaskId[] = []) {
  if (mission(l, missionId).controlState !== "active") return [];
  const unmerged = new Set(unmergedTaskIds);
  const rows = all(l, `SELECT t.*, t.rowid AS seq,
    EXISTS (SELECT 1 FROM runs r WHERE r.task_id=t.id AND (r.pending_unknown_effects_json!='[]'
      OR r.state IN ('running','waiting_approval','draining') OR (r.state='queued' AND r.target_rev=t.rev
        AND r.mission_epoch=(SELECT epoch FROM missions WHERE id=t.mission_id)))) AS occupied,
    (t.state IN ('returned','failed') OR EXISTS (SELECT 1 FROM runs r WHERE r.task_id=t.id AND r.state IN ('failed','cancelled'))
      OR EXISTS (SELECT 1 FROM task_deps d JOIN tasks p ON p.id=d.prerequisite WHERE d.dependent=t.id AND p.state='cancelled')) AS stalled, NULL AS reassigned_role_id
    FROM tasks t WHERE t.mission_id=? AND t.depth=2 ORDER BY t.rowid`, missionId);
  const siblings = new Map<TaskId | null, { task: Task; seq: number }[]>();
  for (const row of rows) {
    if (row.state !== "passed") continue;
    const child = taskRow(row);
    if (unmerged.has(child.id)) continue;
    const group = siblings.get(child.parentTaskId) ?? [];
    group.push({ task: child, seq: num(row, "seq") });
    siblings.set(child.parentTaskId, group);
  }
  return rows.flatMap(row => {
    if (row.occupied || !["queued", "returned", "failed"].includes(String(row.state))) return [];
    const child = taskRow(row);
    if (!child.criteriaIds.length) return [];
    const covering = (siblings.get(child.parentTaskId) ?? []).filter(b => row.stalled ||
      (b.seq > num(row, "seq") && b.task.assignedByRunId !== child.assignedByRunId));
    const related = covering.filter(b => b.task.criteriaIds.some(id => child.criteriaIds.includes(id)));
    const coverage = new Set(related.flatMap(b => b.task.criteriaIds));
    return child.criteriaIds.every(id => coverage.has(id)) ? [{ task: child, by: related.map(b => b.task.id) }] : [];
  });
}

export function recordedSupersededTaskIds(l: Ledger, missionId: MissionId) {
  return all(l, `SELECT e.entity_id FROM events e JOIN tasks t ON t.id=e.entity_id AND t.rev=e.entity_rev
    WHERE e.mission_id=? AND e.entity_type='task' AND e.kind='task.cancelled' AND t.state='cancelled'
      AND json_extract(e.payload_json,'$.reason')='superseded' ORDER BY e.seq`, missionId).map(row => str<TaskId>(row, "entity_id"));
}

export function findSupersededTaskIds(l: Ledger, missionId: MissionId, unmergedTaskIds?: readonly TaskId[]) {
  return [...recordedSupersededTaskIds(l, missionId), ...supersededTasks(l, missionId, unmergedTaskIds).map(item => item.task.id)];
}

export function reconcileSupersededTasks(l: Ledger, missionId: MissionId, unmergedTaskIds?: readonly TaskId[]) {
  const cancelled: TaskId[] = [];
  // Re-evaluate prerequisites after each batch; every iteration removes at least one task.
  for (let batch = supersededTasks(l, missionId, unmergedTaskIds); batch.length; batch = supersededTasks(l, missionId, unmergedTaskIds)) {
    for (const { task, by } of batch) {
      cancelTaskQueue(l, task.id);
      change(l, "UPDATE tasks SET state='cancelled',rev=rev+1,review_note=? WHERE id=? AND rev=?", note, task.id, task.rev);
      for (const incident of listIncidents(l, { taskId: task.id, activeOnly: true })) {
        if (isSoftIncident(l, incident)) closeIncident(l, incident, note);
      }
      emit(l, "task", task.id, task.rev + 1, "task.cancelled", "系统已收敛过期任务", missionId,
        { reason: "superseded", supersededBy: by, previousState: task.state, by: "system" });
      cancelled.push(task.id);
    }
  }
  return cancelled;
}

/** Both restore code and the seal use the last cancellation batch, never a task's state alone. */
export const cascadeEvidence = `e.entity_type='task' AND e.kind='task.cancelled' AND e.seq<c.seq AND (
  (json_extract(e.payload_json,'$.cascade')=1 AND json_extract(e.payload_json,'$.missionEpoch')=json_extract(c.payload_json,'$.epoch')
    AND EXISTS (SELECT 1 FROM json_each(c.payload_json,'$.cancelledTaskIds') WHERE value=e.entity_id))
  OR (e.payload_json='{}' AND e.safe_summary='任务已取消' AND json_type(c.payload_json,'$.cancelledTaskIds') IS NULL
    AND NOT EXISTS (SELECT 1 FROM events x WHERE x.seq>e.seq AND x.seq<c.seq
      AND NOT (x.mission_id IS c.mission_id AND x.entity_type='task' AND x.kind='task.cancelled'
        AND x.payload_json='{}' AND x.safe_summary='任务已取消'))))`;

export const restoreBlockers = `SELECT 1 FROM runs r WHERE r.mission_id=m.id AND
  (r.state IN ('queued','running','waiting_approval','draining') OR r.pending_unknown_effects_json!='[]')`;

export const sealedMissionsV12 = `CREATE TRIGGER sealed_missions BEFORE UPDATE ON missions
  WHEN OLD.control_state='completed' OR (OLD.control_state='cancelled' AND NOT (
    NEW.control_state='active' AND NEW.epoch=OLD.epoch+1 AND NEW.rev=OLD.rev+1
    AND NEW.id IS OLD.id AND NEW.company_id IS OLD.company_id AND NEW.executive_role_id IS OLD.executive_role_id
    AND NEW.source_message_id IS OLD.source_message_id AND NEW.depth IS OLD.depth AND NEW.title IS OLD.title
    AND NEW.goal IS OLD.goal AND NEW.hard_constraints_json IS OLD.hard_constraints_json
    AND NEW.acceptance_json IS OLD.acceptance_json AND NEW.result_artifact_id IS OLD.result_artifact_id
    AND EXISTS (SELECT 1 FROM missions m JOIN events c ON c.mission_id=m.id WHERE m.id=OLD.id
      AND c.entity_type='mission' AND c.entity_id=m.id AND c.kind='mission.cancelled' AND c.entity_rev=OLD.rev
      AND json_extract(c.payload_json,'$.epoch')=OLD.epoch AND NOT EXISTS (${restoreBlockers}))
  )) BEGIN SELECT RAISE(ABORT,'sealed history'); END`;

export const sealedTasksV12 = `CREATE TRIGGER sealed_tasks BEFORE UPDATE ON tasks
  WHEN OLD.state='passed' OR (OLD.state='cancelled' AND NOT (
    NEW.state IN ('queued','returned','failed','review') AND (NEW.state!='review' OR NEW.result_artifact_id IS NOT NULL)
    AND NEW.rev=OLD.rev+1 AND NEW.id IS OLD.id AND NEW.mission_id IS OLD.mission_id
    AND NEW.parent_task_id IS OLD.parent_task_id AND NEW.depth IS OLD.depth AND NEW.department_id IS OLD.department_id
    AND NEW.owner_role_id IS OLD.owner_role_id AND NEW.assigned_by_run_id IS OLD.assigned_by_run_id
    AND NEW.spec_json IS OLD.spec_json AND NEW.criteria_ids_json IS OLD.criteria_ids_json
    AND NEW.result_artifact_id IS OLD.result_artifact_id AND NEW.review_note IS OLD.review_note
    AND EXISTS (SELECT 1 FROM missions m JOIN events c ON c.mission_id=m.id JOIN events e ON e.mission_id=m.id
      WHERE m.id=OLD.mission_id AND m.control_state='active' AND c.entity_type='mission' AND c.entity_id=m.id
        AND c.kind='mission.cancelled' AND c.entity_rev+1=m.rev AND json_extract(c.payload_json,'$.epoch')+1=m.epoch
        AND e.entity_id=OLD.id AND e.entity_rev=OLD.rev AND (${cascadeEvidence})
        AND NOT EXISTS (${restoreBlockers}))
  )) BEGIN SELECT RAISE(ABORT,'sealed history'); END`;

export const v12Statements = ["DROP TRIGGER sealed_missions", "DROP TRIGGER sealed_tasks", sealedMissionsV12, sealedTasksV12];

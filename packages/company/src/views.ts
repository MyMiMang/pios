import { listHeadDecisions } from "./head-decisions.ts";
import type {
  ArtifactSummary, CompanyEventEnvelope, ConsoleSnapshot, Cursor, DepartmentId, DepartmentView, EventPage,
  InboxMessage, MissionId, MissionTree, RoleId, RoleView, RunId, SegmentId, TaskId,
} from "../../contracts/src/index.ts";
import { departmentArchivedAtSql } from "./department-purge.ts";
import { listActiveHeartbeats, listIncidents } from "./incidents.ts";
import { inTurnReceiptsInSegment, missionSupplementState, outputRow, supplementReceiptsInSegment } from "./outputs.ts";
import { all, decode, input, num, one, optional, requireThat, str, type Ledger, type Row } from "./ledger.ts";
import {
  approvalQuery, artifactRow, cardRow, company, departmentRow, messageRow, mission, missionRow,
  role, roleRow, runRow, taskQuery, taskRow, versionRow,
} from "./records.ts";

export function watermark(l: Ledger) { return num(one(l, "SELECT COALESCE(MAX(seq),0) AS seq FROM events"), "seq"); }
function eventRow(row: Row): CompanyEventEnvelope {
  return {
    seq: num(row, "seq"), eventId: str(row, "event_id"), companyId: str(row, "company_id"),
    missionId: optional(row, "mission_id"), entityId: str(row, "entity_id"), entityType: str(row, "entity_type"),
    entityRev: num(row, "entity_rev"), kind: str(row, "kind"), safeSummary: str(row, "safe_summary"),
    payload: row.kind === "task.decision_resolved" ? { decisionId: decode<{ decisionId: string }>(row, "payload_json").decisionId }
      : decode(row, "payload_json"), createdAt: num(row, "created_at"),
  };
}

/** Advance to the last item actually returned; never advance a partial page to its high-water mark. */
export function getEventsAfter(l: Ledger, cursor: Cursor, limit = 100): EventPage {
  input(Number.isSafeInteger(cursor) && cursor >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 500,
    "Invalid event page");
  const end = watermark(l);
  requireThat(cursor <= end, "Cursor is ahead of this store", "cursor_expired");
  const rows = all(l, "SELECT * FROM events WHERE seq>? AND seq<=? ORDER BY seq LIMIT ?", cursor, end, limit + 1);
  const events = rows.slice(0, limit).map(eventRow);
  return { events, nextCursor: events.at(-1)?.seq ?? cursor, hasMore: rows.length > limit, watermark: end };
}

function missionEventLimit(l: Ledger, missionId: MissionId, through?: Cursor) {
  input(typeof missionId === "string" && missionId.trim().length > 0, "Invalid mission ID");
  if (through === undefined) return watermark(l);
  input(Number.isSafeInteger(through) && through >= 0, "Invalid event cursor");
  return through;
}

export function getMissionEvents(l: Ledger, missionId: MissionId,
  options?: Readonly<{ through?: Cursor; kinds?: readonly string[] }>): CompanyEventEnvelope[] {
  const end = missionEventLimit(l, missionId, options?.through);
  const kinds = options?.kinds;
  if (kinds !== undefined) {
    input(Array.isArray(kinds) && kinds.length >= 1 && kinds.length <= 32, "Invalid event kinds");
    for (const kind of kinds) input(typeof kind === "string" && kind.trim().length > 0, "Invalid event kind");
  }
  const filter = kinds ? ` AND kind IN (${kinds.map(() => "?").join(",")})` : "";
  return all(l, `SELECT * FROM events WHERE mission_id=? AND seq<=?${filter} ORDER BY seq`, missionId, end, ...(kinds ?? [])).map(eventRow);
}

export function getMissionGhostTiming(l: Ledger, missionId: MissionId, through?: Cursor):
  Readonly<{ lastNonGhostAt: number | null; lastGhostAt: number | null }> {
  const end = missionEventLimit(l, missionId, through);
  const row = one(l, `SELECT MAX(CASE WHEN kind!='mission.ghost_wakeup' THEN created_at END) AS last_non_ghost_at,
    MAX(CASE WHEN kind='mission.ghost_wakeup' THEN created_at END) AS last_ghost_at
    FROM events WHERE mission_id=? AND seq<=?`, missionId, end);
  return {
    lastNonGhostAt: row.last_non_ghost_at === null ? null : num(row, "last_non_ghost_at"),
    lastGhostAt: row.last_ghost_at === null ? null : num(row, "last_ghost_at"),
  };
}

/** Patrol reads a single project's durable activity index; retries and notices are not business progress. */
export function getMissionPatrolActivity(l: Ledger, missionId: MissionId, epoch: number) {
  const counts = one(l, `SELECT COALESCE(MAX(CASE WHEN kind NOT IN
      ('mission.ghost_wakeup','mission.head_takeover','mission.brain_escalation','incident.updated','incident.escalated')
      THEN created_at END),0) AS activity,
    COALESCE(MAX(CASE WHEN kind IN ('mission.opened','mission.resumed','mission.restored','task.assigned','task.passed',
      'task.returned','task.submitted','task.cancelled','artifact.submitted','artifact.revised','artifact.verified')
      THEN created_at END),0) AS progress
    FROM events WHERE mission_id=?`, missionId);
  const headTakeovers = new Map<TaskId, number>();
  const brainEscalations: number[] = [];
  const exhaustedRunIds = new Set<RunId>();
  for (const row of all(l, `SELECT kind,entity_id,created_at,json_extract(payload_json,'$.headTaskId') AS head_id
    FROM events WHERE mission_id=? AND kind IN ('mission.head_takeover','mission.brain_escalation','run.self_heal_exhausted')
    AND json_extract(payload_json,'$.epoch')=? ORDER BY seq`, missionId, epoch)) {
    if (row.kind === "mission.head_takeover" && typeof row.head_id === "string")
      headTakeovers.set(str<TaskId>(row, "head_id"), num(row, "created_at"));
    if (row.kind === "mission.brain_escalation") brainEscalations.push(num(row, "created_at"));
    if (row.kind === "run.self_heal_exhausted") exhaustedRunIds.add(str<RunId>(row, "entity_id"));
  }
  return { lastActivityAt: num(counts, "activity"), lastProgressAt: num(counts, "progress"), headTakeovers, brainEscalations, exhaustedRunIds };
}

export function getDepartmentViews(l: Ledger, selected?: DepartmentId): DepartmentView[] {
  const teams = new Map<DepartmentId, RoleView[]>();
  for (const row of all(l, `SELECT r.company_id,r.department_id,r.status,r.rev,r.profile_head,v.*
    FROM roles r JOIN role_versions v ON v.id=r.profile_head WHERE r.department_id IS NOT NULL
      ${selected === undefined ? "AND NOT EXISTS (SELECT 1 FROM department_purges p WHERE p.department_id=r.department_id)"
      : "AND r.department_id=?"} ORDER BY r.rowid`, ...(selected === undefined ? [] : [selected]))) {
    const person = roleRow({ ...row, id: str(row, "role_id") });
    requireThat(person.departmentId, "Invalid department member", "integrity_error");
    const members = teams.get(person.departmentId) ?? [];
    members.push({ ...person, profile: versionRow(row) });
    teams.set(person.departmentId, members);
  }
  return all(l, `SELECT d.*, ${departmentArchivedAtSql} AS archived_at,
    (SELECT COUNT(*) FROM tasks t JOIN missions m ON m.id=t.mission_id WHERE t.department_id=d.id AND m.control_state='active' AND (
      (t.state IN ('queued','returned') AND NOT EXISTS (SELECT 1 FROM task_deps dep JOIN tasks p ON p.id=dep.prerequisite
        WHERE dep.dependent=t.id AND p.state!='passed') AND NOT EXISTS (SELECT 1 FROM runs r
          WHERE r.task_id=t.id AND r.pending_unknown_effects_json!='[]')) OR t.state='review' OR
      (t.state='running' AND EXISTS (SELECT 1 FROM runs r WHERE r.task_id=t.id AND r.target_rev=t.rev AND r.mission_epoch=m.epoch
        AND r.state IN ('running','waiting_approval','draining'))))) active_tasks,
    (SELECT COUNT(*) FROM runs r JOIN roles p ON p.id=r.role_id WHERE p.department_id=d.id
      AND r.state IN ('running','waiting_approval','draining')) live_runs,
    (SELECT COUNT(*) FROM approvals a WHERE a.department_id=d.id AND a.state='pending') waiting
    FROM departments d WHERE ${selected === undefined ? "NOT EXISTS (SELECT 1 FROM department_purges p WHERE p.department_id=d.id)"
    : "d.id=?"} ORDER BY d.rowid`, ...(selected === undefined ? [] : [selected])).map(row => {
    const dept = departmentRow(row);
    const members = teams.get(dept.id) ?? [];
    const head = members.find(person => person.id === dept.headRoleId && person.kind === "head");
    requireThat(head, "Head missing", "integrity_error");
    return {
      ...dept, archivedAt: row.archived_at === null ? null : num(row, "archived_at"),
      head, specialists: members.filter(p => p.kind === "specialist"),
      activeTasks: num(row, "active_tasks"), liveRuns: num(row, "live_runs"), waiting: num(row, "waiting"),
    };
  });
}

export function listArtifacts(l: Ledger, missionId?: MissionId): ArtifactSummary[] {
  if (missionId === undefined) return all(l, "SELECT * FROM artifacts ORDER BY rowid DESC").map(artifactRow);
  mission(l, missionId);
  return all(l, "SELECT * FROM artifacts WHERE mission_id=? ORDER BY rowid DESC", missionId).map(artifactRow);
}

export function listSegmentMessages(l: Ledger, segmentId: SegmentId, limit = 100): InboxMessage[] {
  input(typeof segmentId === "string" && segmentId.length > 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 200,
    "Invalid segment message page");
  return all(l, "SELECT m.*,c.lane FROM inbox_messages m LEFT JOIN chat_lanes c ON c.message_id=m.id WHERE m.segment_id=? ORDER BY m.rowid DESC LIMIT ?",
    segmentId, limit).reverse().map(messageRow);
}

export function getMissionTree(l: Ledger, missionId: MissionId): MissionTree {
  const root = mission(l, missionId);
  const supplements = missionSupplementState(l, root);
  const decisions = listHeadDecisions(l, missionId);
  const runs = all(l, "SELECT * FROM runs WHERE mission_id=? OR message_id=? ORDER BY rowid",
    root.id, root.sourceMessageId).map(runRow);
  return {
    ...(decisions.length ? { ownerDecisions: decisions.filter(d => d.state === "answered"),
      pendingHeadDecisions: decisions.filter(d => d.state === "pending") } : {}),
    root, runs, cursor: watermark(l),
    ...(supplements ? { supplements } : {}),
    outputs: all(l, "SELECT * FROM run_outputs WHERE mission_id=? ORDER BY rowid", root.id).map(outputRow),
    tasks: all(l, taskQuery + " WHERE t.mission_id=? ORDER BY t.rowid", root.id).map(taskRow),
    incidents: listIncidents(l, { missionId }), heartbeats: listActiveHeartbeats(l, missionId),
    dependencies: all(l, "SELECT * FROM task_deps WHERE mission_id=? ORDER BY rowid", root.id).map(row => ({
      missionId, prerequisite: str(row, "prerequisite"), dependent: str(row, "dependent"),
    })),
    approvals: all(l, approvalQuery + " WHERE a.mission_id=? ORDER BY a.rowid", root.id).map(cardRow),
    artifacts: listArtifacts(l, root.id),
    unresolvedEffects: runs.filter(r => r.pendingUnknownEffects.length).map(r => ({ runId: r.id, effects: r.pendingUnknownEffects })),
    reviews: all(l, "SELECT * FROM task_reviews WHERE mission_id=? ORDER BY rowid", root.id).map(row => ({
      taskId: str(row, "task_id"), targetRev: num(row, "target_rev"), reviewer: str(row, "reviewer_run_id"),
      decision: str(row, "decision"), note: str(row, "note"),
      artifactId: optional(row, "artifact_id"), createdAt: num(row, "created_at"),
    })),
  };
}

export function getConsoleSnapshot(l: Ledger): ConsoleSnapshot {
  const org = company(l);
  const cursor = watermark(l);
  const roleVersionOwners: Record<string, RoleId> = {};
  for (const row of all(l, `SELECT v.id, v.role_id FROM role_versions v
    JOIN roles r ON r.id=v.role_id WHERE r.company_id=?`, org.id)) {
    roleVersionOwners[str(row, "id")] = str<RoleId>(row, "role_id");
  }
  return {
    pendingHeadDecisions: listHeadDecisions(l).filter(d => d.state === "pending"),
    snapshotSeq: cursor, cursor, company: org, executive: role(l, org.executiveRoleId),
    departments: getDepartmentViews(l),
    roleVersionOwners,
    inTurnReceipts: inTurnReceiptsInSegment(l, org.segmentId),
    supplementReceipts: supplementReceiptsInSegment(l, org.segmentId),
    replies: all(l, `SELECT * FROM run_outputs WHERE message_id IN
      (SELECT id FROM inbox_messages WHERE segment_id=? ORDER BY rowid DESC LIMIT 100) ORDER BY rowid`,
    org.segmentId).map(outputRow),
    messages: all(l, `SELECT m.*,c.lane FROM inbox_messages m LEFT JOIN chat_lanes c ON c.message_id=m.id
      WHERE m.segment_id=? ORDER BY m.rowid DESC LIMIT 100`,
      org.segmentId).reverse().map(messageRow),
    missions: all(l, "SELECT * FROM missions WHERE control_state NOT IN ('completed','cancelled') ORDER BY rowid DESC").map(missionRow),
    completedMissions: all(l, `WITH recent_completed AS (
      SELECT e.mission_id FROM events e JOIN missions r ON r.id=e.mission_id
      WHERE e.kind='mission.completed' AND r.control_state='completed'
      GROUP BY e.mission_id ORDER BY MAX(e.seq) DESC LIMIT 20
    ) SELECT m.* FROM missions m WHERE m.control_state IN ('completed','cancelled') AND (
      m.id IN (SELECT mission_id FROM recent_completed) OR EXISTS (
        SELECT 1 FROM inbox_messages i WHERE i.segment_id=? AND (i.id=m.source_message_id OR i.target_mission_id=m.id)
      )) ORDER BY m.rowid DESC`, org.segmentId).map(missionRow),
    tasks: all(l, taskQuery + ` JOIN missions m ON m.id=t.mission_id
      WHERE m.control_state NOT IN ('completed','cancelled') ORDER BY t.rowid`).map(taskRow),
    running: all(l, "SELECT * FROM runs WHERE state IN ('running','waiting_approval','draining','queued') ORDER BY rowid").map(runRow),
    waiting: all(l, approvalQuery + " WHERE a.state='pending' ORDER BY a.rowid").map(cardRow),
    // Work in progress and rejected versions belong in the project library, not in recent deliveries.
    recent: all(l, `SELECT a.* FROM events e JOIN missions m ON m.id=e.mission_id
      JOIN artifacts a ON a.id=m.result_artifact_id WHERE e.kind='mission.completed' AND m.control_state='completed'
      ORDER BY e.seq DESC LIMIT 20`).map(artifactRow),
  };
}

import {
  ARCHIVED_DEPARTMENT_RETENTION_DAYS, ARCHIVED_DEPARTMENT_RETENTION_MS, type ArchivedDepartmentPurgeResult, type DepartmentId,
} from "../../contracts/src/index.ts";
import { all, change, emit, execute, now, one, type Ledger } from "./ledger.ts";
import { departmentRow } from "./records.ts";

// Shared by the list projection and the retention job. Preserve MAX over all matching events,
// even if the latest event is invalid; falling back to an older date could purge prematurely.
export const departmentArchivedAtSql = `CASE WHEN d.lifecycle='archived' THEN (
  SELECT CASE WHEN MAX(e.created_at) BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER} THEN MAX(e.created_at) END
  FROM events e WHERE e.company_id=d.company_id AND e.entity_type='department'
    AND e.entity_id=d.id AND e.kind='department.archived') END`;

const unpurged = `NOT EXISTS (SELECT 1 FROM department_purges p WHERE p.department_id=d.id)`;
const datedArchives = `SELECT d.*, ${departmentArchivedAtSql} AS archived_at FROM departments d
  JOIN company c ON c.id=d.company_id WHERE d.lifecycle='archived' AND ${unpurged}`;
const safeToPurge = `NOT EXISTS (SELECT 1 FROM missions m WHERE m.id=d.mission_id
    AND m.control_state NOT IN ('completed','cancelled'))
  AND NOT EXISTS (SELECT 1 FROM tasks t JOIN missions m ON m.id=t.mission_id WHERE t.department_id=d.id
    AND (t.state NOT IN ('passed','cancelled') OR m.control_state NOT IN ('completed','cancelled')))
  AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.department_id=d.id
    AND (a.state='pending' OR (a.state='approved' AND a.kind!='question' AND a.consumed_at IS NULL)))
  AND NOT EXISTS (SELECT 1 FROM roles p JOIN runs r ON r.role_id=p.id WHERE p.department_id=d.id
    AND (r.state IN ('queued','running','waiting_approval','draining') OR r.pending_unknown_effects_json!='[]'))`;

export function nextArchivedDepartmentPurgeDelay(l: Ledger): number | null {
  const earliest = one(l, `SELECT MIN(archived_at) AS earliest FROM (${datedArchives})`).earliest;
  // Subtract first for clock rollbacks and avoid rounding near MAX_SAFE_INTEGER.
  return typeof earliest === "number" ? Math.max(1, earliest - now(l) + ARCHIVED_DEPARTMENT_RETENTION_MS + 1) : null;
}

/** Called within the service's write transaction; readers see the tombstone, deletion and audit together. */
export function purgeExpiredArchivedDepartments(l: Ledger): ArchivedDepartmentPurgeResult {
  const at = now(l);
  const purgedDepartmentIds: DepartmentId[] = [];
  for (const row of all(l, `SELECT d.* FROM (${datedArchives}) d WHERE d.archived_at<? AND ${safeToPurge}
    ORDER BY d.archived_at,d.id`, at - ARCHIVED_DEPARTMENT_RETENTION_MS)) {
    const dept = departmentRow(row), archivedAt = row.archived_at;
    if (dept.lifecycle !== "archived" || typeof archivedAt !== "number" || !Number.isSafeInteger(archivedAt) ||
        archivedAt < 0 || at - archivedAt <= ARCHIVED_DEPARTMENT_RETENTION_MS) continue;
    // Reassert the guards in SQL while holding the write lock. Do not change the archived department or its history.
    change(l, `INSERT INTO department_purges(department_id,company_id,archived_at,purged_at,reason)
      SELECT d.id,d.company_id,?,?,'retention_expired' FROM departments d
      WHERE d.id=? AND d.company_id=? AND d.lifecycle='archived' AND ${unpurged} AND ${safeToPurge}`,
    archivedAt, at, dept.id, dept.companyId);
    execute(l, "DELETE FROM department_memories WHERE company_id=? AND department_id=? AND status='verified'", dept.companyId, dept.id);
    change(l, "UPDATE company SET org_rev=org_rev+1 WHERE id=?", dept.companyId);
    emit(l, "department", dept.id, dept.rev, "department.purged", "已归档超期小组已自动清理", dept.missionId,
      { archivedAt, purgedAt: at, retentionDays: ARCHIVED_DEPARTMENT_RETENTION_DAYS });
    purgedDepartmentIds.push(dept.id);
  }
  return { purgedDepartmentIds, nextDueInMs: nextArchivedDepartmentPurgeDelay(l) };
}

/** Restart recovery for side effects that cannot share the SQLite transaction. */
export function listPurgedDepartmentIds(l: Ledger): DepartmentId[] {
  return all(l, "SELECT p.department_id FROM department_purges p JOIN company c ON c.id=p.company_id")
    .map(row => row.department_id as DepartmentId);
}

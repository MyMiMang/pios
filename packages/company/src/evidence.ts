import type { EvidenceId, EvidenceSummary, LearningCheck, PrivateScope } from "../../contracts/src/index.ts";
import { all, denyUnless, input, num, optional, str, type Ledger, type Row } from "./ledger.ts";
import { key, list } from "./validate.ts";
import { liveSource } from "./memory-query.ts";

// The selector comes from an immutable review, never the proposal's own account of what happened.
export function reviewChecks(note: string): LearningCheck[] {
  const source = note.normalize("NFKC").toLowerCase();
  const result: LearningCheck[] = [];
  if (/依据|来源|出处|引用|引文|证据|文献|source|citation|reference/.test(source)) result.push("sources");
  if (/格式|排版|结构|样式|版式|表格|format|layout/.test(source)) result.push("format");
  if (/缺项|漏项|完整|覆盖|验收|清单|遗漏|criteria|missing/.test(source)) result.push("criteria");
  if (/数字|计算|单位|合计|统计|数值|number|total/.test(source)) result.push("numbers");
  return result.length ? result : ["review"];
}

// M4 returns have no private summary and remain valid evidence. Where one does exist, withdrawing
// it must also gate the original review and the before/after pair; a new provider ID cannot revive it.
const unavailable = `(src.enabled!=1 OR NOT (${liveSource("src")}))`;

// Facts are selected from their original records. No shadow evidence table or user-provided error labels.
function facts(filtered: boolean) {
  // Narrow each branch by its indexed physical key, before computing opaque public references.
  const only = (column: string) => filtered ? " AND " + column + " IN (SELECT value FROM requested)" : "";
  return `WITH ${filtered ? "requested AS (SELECT value FROM json_each(?))," : ""}
  facts(id,kind,department_id,mission_id,note,at_ms) AS (
  SELECT 'return:'||v.task_id||':'||v.target_rev,'task_return',t.department_id,t.mission_id,v.note,v.created_at
    FROM task_reviews v JOIN tasks t ON t.id=v.task_id JOIN runs r ON r.id=v.reviewer_run_id
    WHERE v.decision='return' AND r.target_kind!='chat' AND r.mission_id=t.mission_id ${only("v.task_id")}
      AND NOT EXISTS(SELECT 1 FROM memory_entries src
        WHERE src.origin_task_id=v.task_id AND src.origin_rev=v.target_rev AND ${unavailable})
  UNION ALL
  SELECT 'failure:'||r.id,'run_failure',t.department_id,r.mission_id,NULL,r.created_at FROM runs r
    LEFT JOIN tasks t ON t.id=r.task_id LEFT JOIN inbox_messages i ON i.id=r.message_id
    WHERE r.state='failed' AND length(r.failure_key)>0 AND (r.message_id IS NULL OR i.ephemeral=0) ${only("r.id")}
  UNION ALL
  SELECT 'effects:'||r.id,'confirmed_effect',t.department_id,r.mission_id,NULL,json_extract(r.reconciliation_json,'$.at')
    FROM runs r LEFT JOIN tasks t ON t.id=r.task_id
    WHERE r.state='paused' AND r.target_kind!='chat' AND json_array_length(r.reconciliation_json,'$.effects')>0
      AND json_extract(r.reconciliation_json,'$.by')=(SELECT owner_principal FROM company) ${only("r.id")}
  UNION ALL
  SELECT 'revision:'||a.id,'artifact_revision',t.department_id,a.mission_id,NULL,a.created_at
    FROM artifacts a JOIN artifacts p ON p.id=a.parent_artifact_id JOIN runs r ON r.id=a.run_id
    LEFT JOIN tasks t ON t.id=a.task_id WHERE a.content_hash!=p.content_hash AND a.verification_level!='unverified'
      AND p.kind='deliverable' AND a.kind='deliverable' AND p.verification_level!='unverified'
      AND r.state='succeeded' AND r.target_kind!='chat' AND a.logical_id=p.logical_id AND a.version=p.version+1 ${only("a.id")}
      AND NOT EXISTS(SELECT 1 FROM task_reviews v JOIN memory_entries src ON
        src.origin_task_id=v.task_id AND src.origin_rev=v.target_rev
        WHERE v.task_id IN (a.task_id,p.task_id) AND v.artifact_id IN (a.id,p.id) AND ${unavailable})
) SELECT f.* FROM facts f LEFT JOIN missions m ON m.id=f.mission_id
  LEFT JOIN inbox_messages original ON original.id=m.source_message_id
  WHERE (f.mission_id IS NULL OR original.ephemeral=0)`;
}

function fact(row: Row): EvidenceSummary {
  const kind = str<EvidenceSummary["kind"]>(row, "kind");
  return { id: str(row, "id"), kind, departmentId: optional(row, "department_id"),
    missionId: optional(row, "mission_id"), createdAt: num(row, "at_ms"),
    checks: kind === "task_return" ? reviewChecks(str(row, "note")) :
      [kind === "run_failure" ? "execution" : kind === "confirmed_effect" ? "reconcile" : "revision"] };
}
export function latestFacts(l: Ledger) {
  return all(l, facts(false) + " ORDER BY f.at_ms DESC,f.id LIMIT 100").map(fact);
}
function matching(l: Ledger, ids: readonly EvidenceId[], scope?: PrivateScope) {
  return all(l, facts(true) + " AND f.id IN (" + ids.map(() => "?").join(",") + ")" +
    (scope ? " AND f.department_id=? AND f.mission_id=?" : ""),
  JSON.stringify(ids.map(id => id.split(":")[1])), ...ids, ...(scope ? [scope.departmentId, scope.missionId] : []));
}

export function currentEvidence(l: Ledger, ids: readonly EvidenceId[], scope?: PrivateScope) {
  return ids.length > 0 && ids.length <= 32 && matching(l, ids, scope).length === ids.length;
}
export function evidenceFor(l: Ledger, inputIds: readonly EvidenceId[], scope?: PrivateScope) {
  const ids = list(inputIds, 1, 32);
  input(ids.every(value => !!key(value)) && new Set(ids).size === ids.length, "Invalid or duplicate evidence");
  const byId = new Map(matching(l, ids, scope).map(fact).map(f => [f.id, f]));
  return ids.map(id => {
    const entry = byId.get(id);
    denyUnless(entry, "Missing, temporary or unrelated evidence");
    return entry;
  });
}

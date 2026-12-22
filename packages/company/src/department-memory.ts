import type { DepartmentId, DepartmentMemorySource, DepartmentMemoryView, LearningPolicy, MemoryId, RunId } from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { change, denyUnless, find, id, input, now, num, one, optional, str, type Ledger, type Row } from "./ledger.ts";
import { blocked, memoryRelevance, normalizedDigest, runScope } from "./memory-query.ts";
import { company, department } from "./records.ts";
import { key, shape, text } from "./validate.ts";

export type DepartmentMemoryInput = Readonly<{
  title: string; content: string; sourceKind: DepartmentMemorySource; sourceId?: string | null;
}>;

export function departmentMemoryScope(l: Ledger, runId: RunId) {
  const scope = runScope(l, runId); // Recheck the live attempt and deny temporary chat/project context.
  return scope?.departmentId ?? currentRun(l, runId).owner.departmentId;
}

function partition(l: Ledger, departmentId: DepartmentId) {
  const group = department(l, key(departmentId) as DepartmentId);
  denyUnless(group.companyId === company(l).id, "Foreign department memory");
  return group;
}

function project(row: Row): DepartmentMemoryView {
  return { id: str(row, "id"), scope: { layer: "department", companyId: str(row, "company_id"), departmentId: str(row, "department_id") },
    title: str(row, "title"), content: str(row, "content"), sourceKind: str(row, "source_kind"), sourceId: optional(row, "source_id"),
    enabled: row.enabled === 1, createdAt: num(row, "created_at"), updatedAt: num(row, "updated_at") };
}

export function rememberDepartmentMemory(l: Ledger, departmentId: DepartmentId, data: DepartmentMemoryInput, policy: LearningPolicy) {
  shape(data, ["title", "content", "sourceKind", "sourceId"]);
  const title = text(data.title, 120).trim(), content = text(data.content, 2048).trim();
  input(["agent", "auto_chat", "auto_mission"].includes(data.sourceKind));
  const source = data.sourceId == null ? null : key(data.sourceId);
  const d = partition(l, departmentId);
  denyUnless(d.lifecycle === "active" && policy.publishable(title, content, []), "Unsafe or inactive department memory");
  const hash = normalizedDigest(content);
  denyUnless(!blocked(l, hash), "Withdrawn source");
  const existing = find(l, `SELECT * FROM department_memories WHERE company_id=? AND department_id=? AND normalized_digest=?
    ORDER BY rowid LIMIT 1`, d.companyId, d.id, hash);
  if (existing) {
    denyUnless(existing.status === "verified" && existing.enabled === 1 && normalizedDigest(str(existing, "content")) === hash &&
      policy.publishable(str(existing, "title"), str(existing, "content"), []), "Withdrawn or unsafe department memory");
    return project(existing);
  }
  const ref = id<"memory">(), at = now(l);
  change(l, `INSERT INTO department_memories VALUES(?,?,?,?,?,?,?,?,'verified',1,?,?)`,
    ref, d.companyId, d.id, title, content, hash, data.sourceKind, source, at, at);
  // Do not emit a company-wide memory event for department-only content.
  return { id: ref, scope: { layer: "department", companyId: d.companyId, departmentId: d.id }, title, content,
    sourceKind: data.sourceKind, sourceId: source, enabled: true, createdAt: at, updatedAt: at } satisfies DepartmentMemoryView;
}

export function revokeDepartmentMemory(l: Ledger, departmentId: DepartmentId, id: MemoryId) {
  const d = partition(l, departmentId);
  const ref = key(id) as MemoryId;
  one(l, `SELECT id FROM department_memories WHERE id=? AND company_id=? AND department_id=? AND status='verified'`,
    ref, d.companyId, d.id);
  change(l, `UPDATE department_memories SET status='revoked',enabled=0,updated_at=?
    WHERE id=? AND company_id=? AND department_id=? AND status='verified'`, now(l), ref, d.companyId, d.id);
  return { id: ref, departmentId: d.id, revoked: true } as const;
}

function* visible(l: Ledger, departmentId: DepartmentId) {
  const d = partition(l, departmentId);
  const rows = l.db.prepare(`SELECT m.* FROM department_memories m WHERE m.company_id=? AND m.department_id=?
    AND m.status='verified' AND m.enabled=1 AND NOT EXISTS (
      SELECT 1 FROM memory_tombstones t WHERE t.company_id=m.company_id AND t.layer!='private'
      AND t.normalized_digest=m.normalized_digest)
    ORDER BY m.updated_at DESC,m.rowid DESC`).iterate(d.companyId, d.id);
  for (const row of rows) if (normalizedDigest(str(row, "content")) === row.normalized_digest) yield project(row);
}

function checkLimit(limit: number) { input(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100); }

export function listDepartmentMemories(l: Ledger, departmentId: DepartmentId, limit: number) {
  checkLimit(limit);
  const results: DepartmentMemoryView[] = [];
  for (const entry of visible(l, departmentId)) {
    results.push(entry);
    if (results.length === limit) break;
  }
  return results;
}

export function searchDepartmentMemories(l: Ledger, departmentId: DepartmentId, query: string, limit: number, policy: LearningPolicy) {
  checkLimit(limit);
  input(typeof query === "string" && query.length <= 256 && !query.includes("\0"));
  const score = memoryRelevance(query);
  const ranked: { entry: DepartmentMemoryView; score: number }[] = [];
  for (const entry of visible(l, departmentId)) {
    const rank = score(entry);
    if (!rank || rank <= (ranked.length >= limit ? ranked.at(-1)!.score : 0) ||
      !policy.publishable(entry.title, entry.content, [])) continue;
    const index = ranked.findIndex(item => item.score < rank);
    ranked.splice(index < 0 ? ranked.length : index, 0, { entry, score: rank });
    if (ranked.length > limit) ranked.pop();
  }
  return ranked.map(item => item.entry);
}

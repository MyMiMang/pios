import type { DepartmentId, DepartmentMemorySource, DepartmentMemoryView, LearningPolicy, MemoryId, RunId } from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { all, change, denyUnless, find, id, input, now, num, one, optional, str, type Ledger, type Row } from "./ledger.ts";
import { consolidationPairs, findMergeCandidate, mergeMemoryContent, sameMemorySource } from "./memory-merge.ts";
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

function departmentDigest(l: Ledger, d: ReturnType<typeof partition>, hash: string) {
  return find(l, `SELECT * FROM department_memories WHERE company_id=? AND department_id=? AND normalized_digest=?
    ORDER BY (status='revoked') DESC, rowid LIMIT 1`, d.companyId, d.id, hash);
}

function withdrawnDepartmentSource(l: Ledger, d: ReturnType<typeof partition>, content: string) {
  return all(l, `SELECT content FROM department_memories WHERE company_id=? AND department_id=? AND status='revoked'`,
    d.companyId, d.id).some(row => sameMemorySource(content, str(row, "content")));
}

function updateDepartmentMemory(l: Ledger, entry: DepartmentMemoryView, title: string, content: string, hash: string) {
  const at = now(l);
  change(l, `UPDATE department_memories SET title=?,content=?,normalized_digest=?,updated_at=?
    WHERE id=? AND company_id=? AND department_id=? AND status='verified' AND enabled=1`,
  title, content, hash, at, entry.id, entry.scope.companyId, entry.scope.departmentId);
  return { ...entry, title, content, updatedAt: at };
}

export function rememberDepartmentMemory(l: Ledger, departmentId: DepartmentId, data: DepartmentMemoryInput, policy: LearningPolicy) {
  shape(data, ["title", "content", "sourceKind", "sourceId"]);
  const title = text(data.title, 120).trim(), content = text(data.content, 2048).trim();
  input(["agent", "auto_chat", "auto_mission"].includes(data.sourceKind));
  const source = data.sourceId == null ? null : key(data.sourceId);
  const d = partition(l, departmentId);
  denyUnless(d.lifecycle === "active" && policy.publishable(title, content, []), "Unsafe or inactive department memory");
  const hash = normalizedDigest(content), exact = departmentDigest(l, d, hash);
  denyUnless(exact?.status !== "revoked" && !blocked(l, hash), "Withdrawn source");
  if (exact) {
    denyUnless(exact.status === "verified" && exact.enabled === 1 && normalizedDigest(str(exact, "content")) === hash &&
      policy.publishable(str(exact, "title"), str(exact, "content"), []), "Withdrawn or unsafe department memory");
    return project(exact);
  }
  denyUnless(!withdrawnDepartmentSource(l, d, content), "Withdrawn source");
  const match = findMergeCandidate({ title, content }, [...visible(l, departmentId)]
    .filter(entry => policy.publishable(entry.title, entry.content, [])));
  if (match) {
    const merged = mergeMemoryContent(match, { title, content });
    if (merged.action === "unchanged") return match;
    const digest = normalizedDigest(merged.content), duplicate = departmentDigest(l, d, digest);
    denyUnless(!blocked(l, digest) && duplicate?.status !== "revoked" && policy.publishable(merged.title, merged.content, []) &&
      (digest === hash || !withdrawnDepartmentSource(l, d, merged.content)),
      "Unsafe or withdrawn department memory");
    if (duplicate && duplicate.enabled === 1) return project(duplicate);
    return updateDepartmentMemory(l, match, merged.title, merged.content, digest);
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

/** Only live redundant rows are removed. Explicit revocations stay as same-group tombstones. */
export function consolidateDepartmentMemories(l: Ledger, departmentId: DepartmentId, policy: LearningPolicy, maxMerges = 10) {
  input(Number.isSafeInteger(maxMerges) && maxMerges >= 0);
  const d = partition(l, departmentId);
  if (!maxMerges || d.lifecycle !== "active") return { merged: 0 };
  const active = [...visible(l, departmentId)].filter(entry => policy.publishable(entry.title, entry.content, []) &&
    !withdrawnDepartmentSource(l, d, entry.content));
  const consumed = new Set<DepartmentMemoryView>();
  let merged = 0;
  for (const { incoming, prior } of consolidationPairs(active, entry => !consumed.has(entry))) {
    const fold = mergeMemoryContent(prior, incoming), digest = normalizedDigest(fold.content);
    const duplicate = departmentDigest(l, d, digest);
    if (blocked(l, digest) || withdrawnDepartmentSource(l, d, fold.content) || !policy.publishable(fold.title, fold.content, []) ||
      (duplicate && (duplicate.status === "revoked" || (duplicate.id !== incoming.id && duplicate.id !== prior.id)))) continue;
    if (fold.action !== "unchanged") updateDepartmentMemory(l, prior, fold.title, fold.content, digest);
    change(l, `DELETE FROM department_memories WHERE id=? AND company_id=? AND department_id=? AND status='verified' AND enabled=1`,
      incoming.id, d.companyId, d.id);
    consumed.add(incoming); consumed.add(prior);
    if (++merged >= maxMerges) break;
  }
  return { merged };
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
  const score = memoryRelevance(query, now(l));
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

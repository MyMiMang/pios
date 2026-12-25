import type { DepartmentId, DepartmentMemorySource, DepartmentMemoryView, LearningPolicy, MemoryId, RunId } from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { all, change, denyUnless, digest, find, id, input, now, num, one, optional, requireThat, str, type Ledger, type Row } from "./ledger.ts";
import { consolidationPairs, findMergeCandidate, mergeMemoryContent, sameMemorySource } from "./memory-merge.ts";
import { blocked, matchesDisabledMemory, memoryRelevance, normalizedDigest, runScope } from "./memory-query.ts";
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
    ORDER BY (status='revoked') DESC, enabled, rowid LIMIT 1`, d.companyId, d.id, hash);
}

function withdrawnDepartmentSource(l: Ledger, d: ReturnType<typeof partition>, content: string) {
  return all(l, `SELECT content FROM department_memories WHERE company_id=? AND department_id=? AND status='revoked'`,
    d.companyId, d.id).some(row => sameMemorySource(content, str(row, "content")));
}

function disabledDepartmentMemories(l: Ledger, d: ReturnType<typeof partition>) {
  return all(l, `SELECT title,content,updated_at FROM department_memories
    WHERE company_id=? AND department_id=? AND status='verified' AND enabled=0`, d.companyId, d.id)
    .map(row => ({ title: str(row, "title"), content: str(row, "content"), updatedAt: num(row, "updated_at") }));
}

function nextUpdate(l: Ledger, previous: number) {
  const at = Math.max(now(l), previous + 1);
  requireThat(Number.isSafeInteger(at), "Invalid memory timestamp", "integrity_error");
  return at;
}

function updateDepartmentMemory(l: Ledger, entry: DepartmentMemoryView, title: string, content: string, hash: string) {
  const at = nextUpdate(l, entry.updatedAt);
  change(l, `UPDATE department_memories SET title=?,content=?,normalized_digest=?,updated_at=?
    WHERE id=? AND company_id=? AND department_id=? AND status='verified' AND enabled=1`,
  title, content, hash, at, entry.id, entry.scope.companyId, entry.scope.departmentId);
  return { ...entry, title, content, updatedAt: at };
}

export function rememberDepartmentMemory(l: Ledger, departmentId: DepartmentId, data: DepartmentMemoryInput, policy: LearningPolicy) {
  shape(data, ["title", "content", "sourceKind", "sourceId"]);
  const rawTitle = text(data.title, 120), rawContent = text(data.content, 2048);
  const title = rawTitle.trim(), content = rawContent.trim();
  input(["agent", "auto_chat", "auto_mission"].includes(data.sourceKind));
  const source = data.sourceId == null ? null : key(data.sourceId);
  const d = partition(l, departmentId);
  denyUnless(d.lifecycle === "active" && policy.safeMemory(rawTitle, rawContent), "Unsafe or inactive department memory");
  const hash = normalizedDigest(content), exact = departmentDigest(l, d, hash);
  denyUnless(exact?.status !== "revoked" && !blocked(l, hash), "Withdrawn source");
  if (exact) {
    const entry = checkedView(exact, policy);
    denyUnless(exact.status === "verified" && entry?.enabled && !blocked(l, hash, null, entry.id),
      "Withdrawn or unsafe department memory");
    return entry;
  }
  const disabled = disabledDepartmentMemories(l, d);
  denyUnless(!withdrawnDepartmentSource(l, d, content) && !matchesDisabledMemory({ title, content }, disabled),
    "Paused or withdrawn department memory");
  const match = findMergeCandidate({ title, content }, [...visible(l, d, false, policy)]);
  if (match) {
    const merged = mergeMemoryContent(match, { title, content });
    if (merged.action === "unchanged") return match;
    const digest = normalizedDigest(merged.content), duplicate = departmentDigest(l, d, digest);
    denyUnless(!blocked(l, digest) && duplicate?.status !== "revoked" && duplicate?.enabled !== 0 &&
      policy.safeMemory(merged.title, merged.content) && (digest === hash ||
      (!withdrawnDepartmentSource(l, d, merged.content) && !matchesDisabledMemory(merged, disabled))),
    "Unsafe, paused or withdrawn department memory");
    if (duplicate) {
      const entry = checkedView(duplicate, policy);
      denyUnless(duplicate.status === "verified" && entry?.enabled && !blocked(l, digest, null, entry.id),
        "Withdrawn or unsafe department memory");
      return entry;
    }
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
  const row = one(l, `SELECT updated_at FROM department_memories WHERE id=? AND company_id=? AND department_id=? AND status='verified'`,
    ref, d.companyId, d.id);
  change(l, `UPDATE department_memories SET status='revoked',enabled=0,updated_at=?
    WHERE id=? AND company_id=? AND department_id=? AND status='verified'`,
  nextUpdate(l, num(row, "updated_at")), ref, d.companyId, d.id);
  return { id: ref, departmentId: d.id, revoked: true } as const;
}

const liveDepartmentMemory = `m.status='verified' AND NOT EXISTS (
  SELECT 1 FROM memory_tombstones t WHERE t.company_id=m.company_id
    AND (t.source_memory_id=m.id OR (t.layer!='private' AND t.normalized_digest=m.normalized_digest))) AND NOT EXISTS (
  SELECT 1 FROM department_memories t WHERE t.company_id=m.company_id AND t.department_id=m.department_id
    AND t.status='revoked' AND t.normalized_digest=m.normalized_digest)`;

const emptyDigest = normalizedDigest("");

function checkedView(row: Row, policy?: LearningPolicy): DepartmentMemoryView | null {
  const entry = project(row);
  if (entry.createdAt < 0 || entry.updatedAt < entry.createdAt || row.normalized_digest === emptyDigest ||
    normalizedDigest(entry.content) !== row.normalized_digest ||
    (policy && !policy.safeMemory(entry.title, entry.content))) return null;
  return entry;
}

function departmentMemoryRow(l: Ledger, d: ReturnType<typeof partition>, id: MemoryId) {
  return find(l, `SELECT m.* FROM department_memories m WHERE m.id=? AND m.company_id=? AND m.department_id=?
    AND ${liveDepartmentMemory}`, key(id), d.companyId, d.id);
}

/** Exact owner lookup for a pending decision; never confuses a nonmatching search result for the source. */
export function getDepartmentMemory(l: Ledger, departmentId: DepartmentId, id: MemoryId, policy: LearningPolicy): DepartmentMemoryView | null {
  const row = departmentMemoryRow(l, partition(l, departmentId), id);
  return row ? checkedView(row, policy) : null;
}

export function toggleDepartmentMemory(l: Ledger, departmentId: DepartmentId, id: MemoryId, enabled: boolean,
  policy: LearningPolicy): DepartmentMemoryView {
  input(typeof enabled === "boolean");
  const d = partition(l, departmentId), row = departmentMemoryRow(l, d, id);
  requireThat(row, "Department memory not found", "not_found");
  const entry = checkedView(row, policy);
  denyUnless(d.lifecycle === "active" && entry && (!enabled || !withdrawnDepartmentSource(l, d, entry.content)),
    "Unsafe, withdrawn or inactive department memory");
  if (entry.enabled === enabled) return entry;
  const at = nextUpdate(l, entry.updatedAt);
  change(l, `UPDATE department_memories SET enabled=?,updated_at=? WHERE id=? AND company_id=? AND department_id=?
    AND status='verified' AND enabled=?`, Number(enabled), at, entry.id, d.companyId, d.id, Number(entry.enabled));
  return { ...entry, enabled, updatedAt: at };
}

function* checkedViews(rows: Iterable<Row>, policy?: LearningPolicy) {
  for (const row of rows) {
    const entry = checkedView(row, policy);
    if (entry) yield entry;
  }
}

function visible(l: Ledger, d: ReturnType<typeof partition>, includeDisabled = false, policy?: LearningPolicy) {
  return checkedViews(l.db.prepare(`SELECT m.* FROM department_memories m WHERE m.company_id=? AND m.department_id=?
    AND ${liveDepartmentMemory} ${includeDisabled ? "" : "AND m.enabled=1"}
    ORDER BY m.updated_at DESC,m.rowid DESC`).iterate(d.companyId, d.id), policy);
}

/** Semantic projection is narrower than owner management and lexical task recall. */
export function indexDepartmentEntries(l: Ledger, policy: LearningPolicy): DepartmentMemoryView[] {
  const rows = l.db.prepare(`SELECT m.* FROM department_memories m JOIN departments d ON d.id=m.department_id
    AND d.company_id=m.company_id JOIN company c ON c.id=m.company_id
    WHERE d.kind='standing' AND d.lifecycle='active' AND m.enabled=1 AND ${liveDepartmentMemory}
    ORDER BY m.updated_at DESC,m.rowid DESC`).iterate();
  return [...checkedViews(rows, policy)];
}

/** Fence derived text from both standing and project groups using metadata, without loading their bodies. */
export function departmentIndexStamp(l: Ledger): string {
  return digest(JSON.stringify(all(l, `SELECT m.id,m.department_id,d.kind,m.status,m.enabled,m.updated_at,m.normalized_digest
    FROM department_memories m JOIN departments d ON d.id=m.department_id AND d.company_id=m.company_id
    JOIN company c ON c.id=m.company_id WHERE d.lifecycle='active' ORDER BY m.id`)));
}

/** Only live redundant rows are removed. Explicit revocations stay as same-group tombstones. */
export function consolidateDepartmentMemories(l: Ledger, departmentId: DepartmentId, policy: LearningPolicy, maxMerges = 10) {
  input(Number.isSafeInteger(maxMerges) && maxMerges >= 0);
  const d = partition(l, departmentId);
  if (!maxMerges || d.lifecycle !== "active") return { merged: 0 };
  const active = [...visible(l, d, false, policy)].filter(entry => !withdrawnDepartmentSource(l, d, entry.content));
  const disabled = disabledDepartmentMemories(l, d);
  const consumed = new Set<DepartmentMemoryView>();
  let merged = 0;
  for (const { incoming, prior } of consolidationPairs(active, entry => !consumed.has(entry))) {
    const fold = mergeMemoryContent(prior, incoming), digest = normalizedDigest(fold.content);
    const duplicate = departmentDigest(l, d, digest);
    if (blocked(l, digest) || withdrawnDepartmentSource(l, d, fold.content) || !policy.safeMemory(fold.title, fold.content) ||
      (duplicate && (duplicate.status === "revoked" || (duplicate.id !== incoming.id && duplicate.id !== prior.id))) ||
      (fold.action !== "unchanged" && matchesDisabledMemory(fold, disabled))) continue;
    if (fold.action !== "unchanged") updateDepartmentMemory(l, prior, fold.title, fold.content, digest);
    change(l, `DELETE FROM department_memories WHERE id=? AND company_id=? AND department_id=? AND status='verified' AND enabled=1`,
      incoming.id, d.companyId, d.id);
    consumed.add(incoming); consumed.add(prior);
    if (++merged >= maxMerges) break;
  }
  return { merged };
}

function checkLimit(limit: number) { input(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100); }

export function listDepartmentMemories(l: Ledger, departmentId: DepartmentId, limit: number, includeDisabled = false) {
  checkLimit(limit);
  input(typeof includeDisabled === "boolean");
  const results: DepartmentMemoryView[] = [];
  for (const entry of visible(l, partition(l, departmentId), includeDisabled)) {
    results.push(entry);
    if (results.length === limit) break;
  }
  return results;
}

export function searchDepartmentMemories(l: Ledger, departmentId: DepartmentId, query: string, limit: number,
  policy: LearningPolicy, includeDisabled = false) {
  checkLimit(limit);
  input(typeof includeDisabled === "boolean" && typeof query === "string" && query.length <= 256 && !query.includes("\0"));
  const score = memoryRelevance(query, now(l));
  const ranked: { entry: DepartmentMemoryView; score: number }[] = [];
  for (const entry of visible(l, partition(l, departmentId), includeDisabled, policy)) {
    const rank = score(entry);
    if (!rank || rank <= (ranked.length >= limit ? ranked.at(-1)!.score : 0)) continue;
    const index = ranked.findIndex(item => item.score < rank);
    ranked.splice(index < 0 ? ranked.length : index, 0, { entry, score: rank });
    if (ranked.length > limit) ranked.pop();
  }
  return ranked.map(item => item.entry);
}

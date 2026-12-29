import {
  normalizeMemoryText, type CompanyKind, type DepartmentId, type LearningPolicy, type MemoryId, type MemorySearch,
  type MemoryView, type PrivateScope, type RecallHit, type RecallPlan, type RuleBook, type RuleView, type RunId,
} from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { all, denyUnless, digest, find, input, now, num, one, requireThat, str, type Ledger, type Row } from "./ledger.ts";
import { findMergeCandidate, hasPolarityConflict } from "./memory-merge.ts";
import { company, department, message, mission } from "./records.ts";
import { key, shape } from "./validate.ts";

export const normalizedDigest = (value: string) => digest(normalizeMemoryText(value));
export const memoryRecallKey = ({ title, content }: { title: string; content: string }) =>
  normalizeMemoryText(title) + "\0" + normalizeMemoryText(content);

/** A paused item still fences writes that would have matched it while live. A contrary rule is not a revival. */
export function matchesDisabledMemory(incoming: Pick<MemoryView, "title" | "content">,
  disabled: readonly Pick<MemoryView, "title" | "content" | "updatedAt">[]) {
  const normalized = normalizeMemoryText(incoming.content);
  return disabled.some(entry => normalizeMemoryText(entry.content) === normalized) ||
    !!findMergeCandidate(incoming, disabled.filter(entry => !hasPolarityConflict(incoming.content, entry.content)));
}

export function blocked(l: Ledger, hash: string, scope?: PrivateScope | null, source?: MemoryId) {
  return !!find(l, `SELECT 1 FROM memory_tombstones WHERE company_id=? AND
    (source_memory_id=? OR (normalized_digest=? AND (layer!='private' OR (department_id=? AND mission_id=?)))) LIMIT 1`,
  company(l).id, source ?? null, hash, scope?.departmentId ?? null, scope?.missionId ?? null);
}
export function privateScope(l: Ledger, scope: PrivateScope, writing: boolean) {
  shape(scope, ["departmentId", "missionId"]);
  key(scope.departmentId); key(scope.missionId);
  const d = department(l, scope.departmentId), m = mission(l, scope.missionId);
  denyUnless(m.companyId === d.companyId && (!writing || d.lifecycle === "active") &&
    !message(l, m.sourceMessageId).ephemeral && find(l, "SELECT 1 FROM tasks WHERE department_id=? AND mission_id=?",
      d.id, m.id), "Not a writable or visible partition");
  return { departmentId: d.id, missionId: m.id };
}
export function runScope(l: Ledger, runId: RunId) {
  key(runId);
  const actor = currentRun(l, runId);
  if (actor.run.target.kind === "chat") denyUnless(!message(l, actor.run.target.messageId).ephemeral, "Temporary turn");
  if (actor.root) denyUnless(!message(l, actor.root.sourceMessageId).ephemeral, "Temporary project");
  return actor.task ? { departmentId: actor.task.departmentId, missionId: actor.task.missionId } : null;
}

export function recallPlan(l: Ledger, request: MemorySearch): RecallPlan {
  shape(request, ["kind", "scope", "layer", "query", "runId", "limit"]);
  input(request.kind === "memory.search" && typeof request.query === "string" && request.query.length <= 256 &&
    !request.query.includes("\0") && !(request.scope !== undefined && request.runId !== undefined));
  const limit = request.limit === undefined ? 40 : request.limit;
  input(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100);
  const scope = request.runId !== undefined ? runScope(l, request.runId) :
    request.scope !== undefined ? privateScope(l, request.scope, false) : null;
  const layers: RecallHit["layer"][] = request.scope ? ["private"] :
    (scope ? ["company", "published", "private"] : ["company", "published"]);
  input(request.layer === undefined || ["company", "published", "private"].includes(request.layer));
  return { companyId: company(l).id, scope, query: request.query.trim(), limit,
    layers: layers.filter(value => request.layer === undefined || request.layer === value) };
}

/** Only a projection veto; retired text and even the matching partition never leave the ledger. */
export function withdrawnText(l: Ledger, plan: RecallPlan, departmentId: DepartmentId | null, text: string): boolean {
  // Projection fields are short. An oversized candidate or incomplete scan is not safe to project.
  if (text.length > 16_384) return true;
  const candidate = normalizeMemoryText(text);
  if (!candidate) return false;
  const org = company(l).id, hash = digest(candidate);
  denyUnless(plan.companyId === org, "Foreign memory plan");
  const group = departmentId === null ? null : department(l, key(departmentId) as DepartmentId);
  denyUnless(!group || (group.companyId === org && (!plan.scope || group.id === plan.scope.departmentId)), "Foreign memory scope");
  const privatePart = plan.scope && plan.layers.includes("private") ? privateScope(l, plan.scope, false) : null;
  let remaining = 512;
  function withdrawn(rows: Iterable<Row>) {
    for (const row of rows) {
      if (remaining-- === 0 || row.normalized_digest === hash) return true;
      const source = normalizeMemoryText(str(row, "content"));
      if (source && (source.includes(candidate) || candidate.includes(source))) return true;
    }
    return false;
  }
  for (const layer of new Set(plan.layers)) {
    if (layer === "private" && !privatePart) continue;
    const scope = layer === "private" ? privatePart : null;
    const partition = [org, layer, scope?.departmentId ?? null, scope?.missionId ?? null] as const;
    if (find(l, `SELECT 1 FROM memory_tombstones WHERE company_id=? AND layer=? AND department_id IS ? AND mission_id IS ?
      AND normalized_digest=? LIMIT 1`, ...partition, hash)) return true;
    if (withdrawn(l.db.prepare(`SELECT content,normalized_digest FROM memory_entries WHERE company_id=? AND layer=?
      AND department_id IS ? AND mission_id IS ? AND status IN ('verified','revoked') AND enabled=0 LIMIT ?`)
      .iterate(...partition, remaining + 1))) return true;
  }
  return !!group && withdrawn(l.db.prepare(`SELECT content,normalized_digest FROM department_memories WHERE company_id=?
    AND department_id=? AND status IN ('verified','revoked') AND enabled=0 LIMIT ?`).iterate(org, group.id, remaining + 1));
}

export function memoryRow(l: Ledger, id: MemoryId) {
  return one(l, "SELECT * FROM memory_entries WHERE company_id=? AND id=?", company(l).id, key(id));
}
export function projectMemory(row: Row): MemoryView {
  const companyId = str<MemoryView["scope"]["companyId"]>(row, "company_id");
  const scope: MemoryView["scope"] = row.layer === "company" ?
    { layer: "company", companyId, kind: str<CompanyKind>(row, "company_kind") } : row.layer === "published" ?
      { layer: "published", companyId, promotion: str(row, "promotion_version_id") } :
      { layer: "private", companyId, departmentId: str(row, "department_id"), missionId: str(row, "mission_id") };
  return { id: str(row, "id"), scope, version: str(row, "version"), title: str(row, "title"), content: str(row, "content"),
    rev: num(row, "rev"), enabled: !!num(row, "enabled"), createdAt: num(row, "created_at"), updatedAt: num(row, "updated_at") };
}

/** Literal SQL aliases only. Apply the same source and partition-aware digest check to derived records. */
export function liveSource(alias: "m" | "src") {
  return `${alias}.status='verified' AND NOT EXISTS (
    SELECT 1 FROM memory_tombstones tomb WHERE tomb.company_id=${alias}.company_id AND
      (tomb.source_memory_id=${alias}.id OR (tomb.normalized_digest=${alias}.normalized_digest AND
        (tomb.layer!='private' OR (tomb.department_id=${alias}.department_id AND tomb.mission_id=${alias}.mission_id)))))`;
}

// Partition first; stop scanning when the caller has enough safe rows. Remote text never enters this query.
export function* visible(l: Ledger, layer: RecallHit["layer"], scope: PrivateScope | null, disabled = false) {
  if (layer === "private" && !scope) return;
  const partition = layer === "private" ? scope : null;
  const rows = l.db.prepare(`SELECT m.* FROM memory_entries m WHERE company_id=? AND layer=? AND
    department_id IS ? AND mission_id IS ? AND ${liveSource("m")} ${disabled ? "" : "AND m.enabled=1"}
    AND (m.layer!='published' OR EXISTS(
      SELECT 1 FROM memory_entries src JOIN version_heads h ON h.version_id=m.promotion_version_id
      WHERE src.id=m.source_memory_id AND src.company_id=m.company_id AND src.enabled=1 AND ${liveSource("src")}))
    ORDER BY m.updated_at DESC,m.rowid DESC`).iterate(company(l).id, layer,
      partition?.departmentId ?? null, partition?.missionId ?? null);
  for (const row of rows) if (normalizedDigest(str(row, "content")) === row.normalized_digest) yield row;
}
/** Host-only snapshot. Reuse the same partition, promotion lineage, digest and tombstone filters as search. */
export function indexEntries(l: Ledger, policy: LearningPolicy) {
  if (!find(l, "SELECT id FROM company LIMIT 1")) return [];
  const rows = [...visible(l, "company", null), ...visible(l, "published", null)];
  const scopes = all(l, `SELECT DISTINCT department_id,mission_id FROM memory_entries
    WHERE company_id=? AND layer='private' AND status='verified' AND enabled=1`, company(l).id);
  for (const row of scopes) {
    const scope = privateScope(l, { departmentId: str(row, "department_id"), missionId: str(row, "mission_id") }, false);
    for (const item of visible(l, "private", scope)) rows.push(item);
  }
  return rows.map(projectMemory).filter(item => item.scope.layer === "company" ?
    policy.safeMemory(item.title, item.content) : policy.publishable(item.title, item.content, []));
}

export function ruleBook(l: Ledger): RuleBook {
  const rules = [...visible(l, "company", null, true)].map(projectMemory)
    .filter((r): r is RuleView => r.scope.layer === "company");
  return { rulesEpoch: company(l).rulesEpoch, rules };
}

const stopWords = new Set(("怎么 如何 什么 为什么 可以 能否 一下 帮我 给我 请问 现在 目前 这个 那个 这些 那些 关于 问题 有没有 " +
  "是不是 还是 或者 以及 已经 应该 就是 其实 the and for with how what why can please this that").split(" "));
/** Rank distinct words, but keep literal matches even for stop-word-only searches. */
export function memoryRelevance(query: string, at = Date.now()) {
  const phrase = normalizeMemoryText(query);
  const segments = new Intl.Segmenter("zh", { granularity: "word" }).segment(query);
  const words = [...new Set([...segments].filter(part => part.isWordLike).map(part => normalizeMemoryText(part.segment))
    .filter(word => word.length >= 2))];
  const meaningful = words.filter(word => !stopWords.has(word));
  const terms = (meaningful.length ? meaningful : words).slice(0, 48);
  return (entry: { title: string; content: string; updatedAt?: number }): number => {
    if (!query.trim()) return 1;
    const title = normalizeMemoryText(entry.title), content = normalizeMemoryText(entry.content);
    const score = phrase && title.includes(phrase) ? 200 : phrase && content.includes(phrase) ? 150 :
      terms.reduce((value, word) => value + (title.includes(word) ? 2 : content.includes(word) ? 1 : 0), 0);
    if (score < (terms.length >= 3 ? 2 : 1)) return 0;
    // A weak tie breaker, never enough to outrank one additional lexical match or recall an irrelevant item.
    const age = Math.max(0, at - (entry.updatedAt ?? 0));
    return score && score + 0.2 / (1 + age / (30 * 24 * 60 * 60 * 1000));
  };
}

export function localSearch(l: Ledger, request: MemorySearch, hits: readonly RecallHit[], policy: LearningPolicy) {
  const plan = recallPlan(l, request);
  const query = normalizeMemoryText(plan.query);
  input(!plan.query || query.length > 0);
  const results: MemoryView[] = [];
  const relevance = plan.query ? memoryRelevance(plan.query, now(l)) : null;
  for (const layer of plan.layers) {
    // Only the position of a fully verified hit matters. Never rank a different layer above this one.
    const candidates = query ? hits.filter(hit => hit.layer === layer) : [];
    const ranked: MemoryView[] = [], lexical: { entry: MemoryView; score: number }[] = [];
    const remaining = plan.limit - results.length;
    for (const row of visible(l, layer, plan.scope)) {
      const entry = projectMemory(row);
      if (!policy.safeMemory(entry.title, entry.content)) continue;
      const rank = candidates.findIndex(hit => hit.sourceMemoryId === entry.id && hit.version === entry.version &&
        hit.normalizedDigest === row.normalized_digest);
      if (rank >= 0) ranked[rank] = entry;
      else {
        const score = relevance ? relevance(entry) : 1;
        if (score && (lexical.length < remaining || score > lexical.at(-1)!.score)) {
          const index = lexical.findIndex(item => item.score < score);
          lexical.splice(index < 0 ? lexical.length : index, 0, { entry, score });
          if (lexical.length > remaining) lexical.pop();
        }
      }
      if (!relevance && !candidates.length && lexical.length === remaining) break;
    }
    results.push(...ranked.filter(Boolean).concat(lexical.map(item => item.entry)).slice(0, remaining));
    if (results.length === plan.limit) break;
  }
  return results;
}

export function permittedSource(l: Ledger, id: MemoryId, expectedRev: number) {
  const src = memoryRow(l, id);
  requireThat(src.rev === expectedRev && src.enabled === 1 && src.status === "verified", "Stale source");
  const source = projectMemory(src);
  denyUnless(source.scope.layer === "private", "Only a verified private fact may be promoted");
  const scope = privateScope(l, { departmentId: source.scope.departmentId, missionId: source.scope.missionId }, true);
  requireThat(normalizedDigest(source.content) === src.normalized_digest &&
    !blocked(l, str(src, "normalized_digest"), scope, source.id), "Withdrawn source");
  return src;
}

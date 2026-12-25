import type {
  ApprovalCard, CompanyKind, DepartmentId, LearningCheck, LearningPolicy, MissionId, PrivateScope, PromotionInput,
  PromotionView, RuleBook, RuleChange, RuleView, RunId, TaskId,
} from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { invalidatePolicyCards } from "./approvals.ts";
import { originals } from "./learning-sources.ts";
import { reviewChecks } from "./evidence.ts";
import {
  all, change, denyUnless, emit, find, id, input, json, now, num, one, optional, requireThat, str, type Ledger, type Row,
} from "./ledger.ts";
import { consolidationPairs, findMergeCandidate, mergeMemoryContent, sameMemorySource } from "./memory-merge.ts";
import { blocked, matchesDisabledMemory, memoryRow, normalizedDigest, permittedSource, privateScope, projectMemory, ruleBook } from "./memory-query.ts";
import { company, task } from "./records.ts";
import { shape, text } from "./validate.ts";
import { advance, head, initial, subjectKey } from "./version-heads.ts";

function writableScope(l: Ledger, row: Row) {
  return privateScope(l, { departmentId: str<DepartmentId>(row, "department_id"), missionId: str<MissionId>(row, "mission_id") }, true);
}
function retire(l: Ledger, row: Row) {
  const old = projectMemory(row);
  requireThat(row.status === "verified", "Source is no longer current");
  if (old.scope.layer === "private") {
    writableScope(l, row);
    const child = find(l, "SELECT * FROM memory_entries WHERE source_memory_id=? AND status='verified'", old.id);
    if (child) retire(l, child);
  } else if (old.scope.layer === "published") {
    const pointer = head(l, subjectKey(["promotion", str(row, "source_memory_id")]));
    requireThat(pointer.version === old.scope.promotion, "Stale promotion");
    advance(l, pointer, { operation: "revoke", value: { state: "revoked" } });
  }
  // The after-update trigger seals the exact version and normalized digest in this transaction.
  change(l, "UPDATE memory_entries SET status='revoked',enabled=0,rev=rev+1,updated_at=? WHERE id=? AND rev=?",
    now(l), old.id, old.rev);
  emit(l, "memory", old.id, old.rev + 1, "memory.revoked", "已撤销这条记录", optional<MissionId>(row, "mission_id"));
}

function putRule(l: Ledger, c: Extract<RuleChange, { kind: "rule.put" }>, policy: LearningPolicy, prior?: Row) {
  shape(c, ["kind", "id", "expectedRev", "expectedRulesEpoch", "companyKind", "title", "content"]);
  const rawTitle = text(c.title, 120), rawContent = text(c.content, 2048);
  const title = rawTitle.trim(), content = rawContent.trim();
  input(["rule", "preference", "verified"].includes(c.companyKind));
  denyUnless(policy.safeMemory(rawTitle, rawContent), "Unsafe record");
  const hash = normalizedDigest(content), at = now(l);
  if (prior) {
    denyUnless(prior.layer === "company" && prior.company_kind === c.companyKind);
    if (prior.normalized_digest === hash) {
      requireThat(content === prior.content && title !== prior.title, "Unchanged or ambiguous rule");
      change(l, "UPDATE memory_entries SET title=?,rev=rev+1,updated_at=? WHERE id=? AND rev=?",
        title, at, str(prior, "id"), num(prior, "rev"));
      emit(l, "memory", str(prior, "id"), num(prior, "rev") + 1, "rule.renamed", "规矩标题已更新");
      return;
    }
  }
  requireThat(!blocked(l, hash) && !hasCompanyDigest(l, hash), "Duplicate or withdrawn source");
  if (prior?.enabled !== 0) denyUnless(!matchesDisabledMemory({ title, content },
    disabledCompanyMemories(l, c.companyKind)), "Paused company memory");
  if (prior) retire(l, prior);
  const ref = id<"memory">(), rev = prior ? num(prior, "rev") + 1 : 1;
  change(l, `INSERT INTO memory_entries(id,company_id,layer,company_kind,version,title,content,normalized_digest,
      provenance_json,status,enabled,rev,created_at,updated_at)
    VALUES(?,?,'company',?,?,?,?,?,'[]','verified',?,?,?,?)`, ref, company(l).id, c.companyKind, id(), title, content,
  hash, prior ? num(prior, "enabled") : 1, rev, at, at);
  emit(l, "memory", ref, rev, "rule.put", "公司规矩已保存", null, { rulesEpoch: c.expectedRulesEpoch + 1 });
}
export function changeRule(l: Ledger, c: RuleChange, policy: LearningPolicy) {
  input(["rule.put", "rule.toggle", "rule.revoke"].includes(c.kind));
  const org = company(l);
  requireThat(org.rulesEpoch === c.expectedRulesEpoch, "Rules changed");
  const previous = c.id === undefined ? undefined : memoryRow(l, c.id);
  if (previous) requireThat(previous.rev === c.expectedRev && previous.status === "verified", "Stale record");
  else input(c.kind === "rule.put" && c.expectedRev === undefined);
  change(l, "UPDATE company SET rules_epoch=rules_epoch+1 WHERE id=? AND rules_epoch=?", org.id, org.rulesEpoch);
  if (c.kind === "rule.put") putRule(l, c, policy, previous);
  else if (c.kind === "rule.toggle") {
    shape(c, ["kind", "id", "expectedRulesEpoch", "expectedRev", "enabled"]);
    input(typeof c.enabled === "boolean");
    denyUnless(previous?.layer === "company");
    requireThat(previous.enabled !== Number(c.enabled) && !blocked(l, str(previous, "normalized_digest"), null, c.id),
      "Setting unchanged or withdrawn");
    change(l, "UPDATE memory_entries SET enabled=?,rev=rev+1,updated_at=? WHERE id=? AND rev=?",
      Number(c.enabled), now(l), c.id, c.expectedRev);
    emit(l, "memory", c.id, c.expectedRev + 1, "rule.toggled", "规矩状态已更新", null, { enabled: c.enabled });
  } else {
    shape(c, ["kind", "id", "expectedRulesEpoch", "expectedRev"]);
    input(previous);
    retire(l, previous);
  }
  return { book: ruleBook(l), invalidated: invalidatePolicyCards(l, "rules") };
}

function hasCompanyDigest(l: Ledger, hash: string) {
  return !!find(l, `SELECT 1 FROM memory_entries WHERE layer='company' AND status='verified' AND normalized_digest=?`, hash);
}

function disabledCompanyMemories(l: Ledger, kind: CompanyKind) {
  const rows = all(l, `SELECT title,content,updated_at FROM memory_entries WHERE company_id=? AND layer='company'
    AND department_id IS NULL AND mission_id IS NULL AND status='verified' AND enabled=0 AND company_kind=?`, company(l).id, kind);
  return rows.map(row => ({ title: str(row, "title"), content: str(row, "content"), updatedAt: num(row, "updated_at") }));
}

function writeCompanyMemory(l: Ledger, book: RuleBook, kind: CompanyKind, data: Pick<RuleView, "title" | "content">,
  policy: LearningPolicy, prior?: RuleView) {
  return changeRule(l, { kind: "rule.put", expectedRulesEpoch: book.rulesEpoch, companyKind: kind,
    title: data.title, content: data.content, ...(prior ? { id: prior.id, expectedRev: prior.rev } : {}) }, policy);
}

function manuallyWithdrawn(l: Ledger, kind: CompanyKind, content: string) {
  // rule.put already seals the previous digest. A seal from replacement or housekeeping is not a user revocation.
  const rows = all(l, `SELECT m.content FROM memory_tombstones t
    JOIN memory_entries m ON m.id=t.source_memory_id AND m.company_id=t.company_id
    WHERE t.company_id=? AND t.layer='company' AND m.company_kind=? AND NOT EXISTS (
      SELECT 1 FROM events e WHERE e.company_id=t.company_id AND e.entity_type='memory' AND
      ((e.kind='rule.put' AND json_extract(e.payload_json,'$.rulesEpoch')=t.epoch) OR
        (e.kind='memory.consolidated' AND e.entity_id=t.source_memory_id)))`, company(l).id, kind);
  return rows.some(row => sameMemorySource(content, str(row, "content")));
}

/** Host-only persistence. Reuse the rules journal and epoch fence without changing state on an idempotent repeat. */
export function rememberCompanyMemory(l: Ledger, data: { title: string; content: string; kind: CompanyKind }, policy: LearningPolicy) {
  const rawTitle = text(data.title, 120), rawContent = text(data.content, 2048);
  const title = rawTitle.trim(), content = rawContent.trim();
  input(["rule", "preference", "verified"].includes(data.kind));
  const book = ruleBook(l), hash = normalizedDigest(content);
  denyUnless(policy.safeMemory(rawTitle, rawContent), "Unsafe or withdrawn company memory");
  const sameKind = book.rules.filter(entry => entry.scope.kind === data.kind);
  const active = sameKind.filter(entry => entry.enabled && policy.safeMemory(entry.title, entry.content));
  const unchanged = (entry: RuleView) => ({ entry, rulesEpoch: book.rulesEpoch, invalidated: [] });
  const exact = active.find(entry => normalizedDigest(entry.content) === hash);
  if (exact) return unchanged(exact);
  denyUnless(!manuallyWithdrawn(l, data.kind, content), "Unsafe or withdrawn company memory");
  const match = findMergeCandidate({ title, content }, active);
  const folded = match ? mergeMemoryContent(match, { title, content }) : null;
  // A superseded digest may still be covered by a live version. Reading that version does not revive the old one.
  if (match && folded?.action === "unchanged") return unchanged(match);
  const merged = folded ?? { title, content }, mergedHash = normalizedDigest(merged.content);
  denyUnless(!blocked(l, hash) && !blocked(l, mergedHash) && policy.safeMemory(merged.title, merged.content) &&
    (mergedHash === hash || !manuallyWithdrawn(l, data.kind, merged.content)) &&
    (mergedHash === hash || !matchesDisabledMemory({ title, content }, disabledCompanyMemories(l, data.kind))),
    "Unsafe, paused or withdrawn company memory");
  const result = writeCompanyMemory(l, book, data.kind, merged, policy, match ?? undefined);
  const entry = result.book.rules.find(entry => entry.scope.kind === data.kind && entry.content === merged.content);
  requireThat(entry, "Missing saved company memory", "integrity_error");
  return { entry, rulesEpoch: result.book.rulesEpoch, invalidated: result.invalidated };
}

/** Keep manual revocation/version history and approval invalidation in the same transaction as the fold. */
export function consolidateCompanyMemories(l: Ledger, policy: LearningPolicy, maxMerges = 10) {
  input(Number.isSafeInteger(maxMerges) && maxMerges >= 0);
  const invalidated: ApprovalCard[] = [];
  let merged = 0;
  if (!maxMerges) return { merged, invalidated };
  let book = ruleBook(l);
  const active = book.rules.filter(entry => entry.enabled && policy.safeMemory(entry.title, entry.content) &&
    !manuallyWithdrawn(l, entry.scope.kind, entry.content));
  const consumed = new Set<RuleView>();
  for (const { incoming, prior } of consolidationPairs(active, entry => !consumed.has(entry),
    (a, b) => a.scope.kind === b.scope.kind)) {
    const kind = incoming.scope.kind, fold = mergeMemoryContent(prior, incoming), hash = normalizedDigest(fold.content);
    const oldHash = normalizedDigest(prior.content), newHash = normalizedDigest(incoming.content);
    if (blocked(l, hash) || manuallyWithdrawn(l, kind, fold.content) || !policy.safeMemory(fold.title, fold.content)) continue;
    if (hash !== oldHash && hash !== newHash) {
      if (hasCompanyDigest(l, hash) || matchesDisabledMemory(fold, disabledCompanyMemories(l, kind))) continue;
      const result = writeCompanyMemory(l, book, kind, fold, policy, prior);
      book = result.book;
      invalidated.push(...result.invalidated);
    }
    // Sealing an identical digest would also hide the keeper; disable only that legacy duplicate instead.
    const redundant = hash === newHash ? prior : incoming;
    const target = { id: redundant.id, expectedRev: redundant.rev, expectedRulesEpoch: book.rulesEpoch };
    const result = changeRule(l, oldHash === newHash ? { ...target, kind: "rule.toggle", enabled: false }
      : { ...target, kind: "rule.revoke" }, policy);
    if (oldHash !== newHash) emit(l, "memory", redundant.id, redundant.rev + 1, "memory.consolidated", "已合并相似公司记忆");
    book = result.book;
    invalidated.push(...result.invalidated);
    consumed.add(incoming); consumed.add(prior);
    if (++merged >= maxMerges) break;
  }
  return { merged, invalidated };
}

const labels: Record<LearningCheck, string> = {
  sources: "事实依据", format: "结构格式", criteria: "验收项", numbers: "数字单位",
  review: "逐项复核", execution: "执行前提", reconcile: "结果核实", revision: "版本差异",
};

/** Trusted ingress only: summarize a real decision, never a conversation, artifact body, or model instruction. */
export function captureReview(l: Ledger, reviewer: RunId, taskId: TaskId, rev: number) {
  const actor = currentRun(l, reviewer);
  denyUnless(actor.owner.kind === "head" && actor.root && actor.task?.depth === 1);
  const record = task(l, taskId);
  denyUnless(record.depth === 2 && record.parentTaskId === actor.task.id && record.missionId === actor.root.id &&
    record.departmentId === actor.owner.departmentId);
  const scope: PrivateScope = privateScope(l, { departmentId: record.departmentId, missionId: record.missionId }, true);
  const review = one(l, "SELECT * FROM task_reviews WHERE task_id=? AND target_rev=? AND reviewer_run_id=?", taskId, rev, reviewer);
  if (!review.artifact_id || find(l, "SELECT 1 FROM memory_entries WHERE origin_task_id=? AND origin_rev=?", taskId, rev)) return;
  const doc = one(l, "SELECT * FROM artifacts WHERE id=? AND task_id=? AND mission_id=?", str(review, "artifact_id"), taskId, scope.missionId);
  if (doc.verification_level === "unverified" || doc.kind !== "deliverable") return;
  const returned = review.decision === "return";
  const checks = reviewChecks(str(review, "note")).map(c => labels[c]).join("、");
  const content = "第 " + num(doc, "version") + " 版，" + record.criteriaIds.length + " 项验收，" +
    (returned ? "已退回，需补查：" : "已通过，已核对：") + checks + "。";
  const ref = id<"memory">(), hash = normalizedDigest(content), at = now(l);
  if (blocked(l, hash, scope)) return;
  change(l, `INSERT INTO memory_entries(id,company_id,layer,department_id,mission_id,origin_task_id,origin_rev,version,
    title,content,normalized_digest,provenance_json,status,enabled,rev,created_at,updated_at)
    VALUES(?,?,'private',?,?,?,?,?,?,?,?,?,'verified',1,1,?,?)`, ref, actor.root.companyId, scope.departmentId, scope.missionId,
  taskId, rev, id(), returned ? "返工核对" : "验收摘要", content, hash, json(["review:" + taskId + ":" + rev]), at, at);
  emit(l, "memory", ref, 1, "memory.recorded", "已记录本项目核对要点", scope.missionId);
}

export function promote(l: Ledger, c: PromotionInput, policy: LearningPolicy): PromotionView {
  shape(c, ["kind", "id", "expectedRev", "title", "content"]);
  input(c.kind === "memory.promote");
  const src = permittedSource(l, c.id, c.expectedRev);
  const title = text(c.title, 120).trim(), content = text(c.content, 1024).trim();
  const hash = normalizedDigest(content);
  denyUnless(policy.publishable(title, content, originals(l, src)) && !blocked(l, hash, writableScope(l, src)),
    "Private, unsafe or previously withdrawn content");
  requireThat(!find(l, "SELECT 1 FROM memory_entries WHERE source_memory_id=?", c.id), "Already promoted");
  const ref = id<"memory">(), at = now(l);
  const subject = subjectKey(["promotion", c.id]);
  const pointer = advance(l, initial(l, subject), { operation: "promote", value: { state: "published", memoryId: ref } });
  change(l, "UPDATE memory_entries SET rev=rev+1,updated_at=? WHERE id=? AND rev=?", at, c.id, c.expectedRev);
  change(l, `INSERT INTO memory_entries(id,company_id,layer,source_memory_id,promotion_version_id,version,
    title,content,normalized_digest,provenance_json,status,enabled,rev,created_at,updated_at)
    VALUES(?,?,'published',?,?,?,?,?,?,?,'verified',1,1,?,?)`, ref, company(l).id, c.id,
  pointer.version, id<"version">(), title, content, hash, json([c.id]), at, at);
  emit(l, "memory", ref, 1, "memory.promoted", "已发布脱敏经验");
  return { entry: projectMemory(memoryRow(l, ref)), head: pointer };
}

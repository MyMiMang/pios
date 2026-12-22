import type {
  CompanyKind, DepartmentId, LearningCheck, LearningPolicy, MissionId, PrivateScope, PromotionInput,
  PromotionView, RuleChange, RunId, TaskId,
} from "../../contracts/src/index.ts";
import { currentRun } from "./access.ts";
import { invalidatePolicyCards } from "./approvals.ts";
import { originals } from "./learning-sources.ts";
import { reviewChecks } from "./evidence.ts";
import {
  change, denyUnless, emit, find, id, input, json, now, num, one, optional, requireThat, str, type Ledger, type Row,
} from "./ledger.ts";
import { blocked, memoryRow, normalizedDigest, permittedSource, privateScope, projectMemory, ruleBook } from "./memory-query.ts";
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
  const title = text(c.title, 120).trim(), content = text(c.content, 2048).trim();
  input(["rule", "preference", "verified"].includes(c.companyKind));
  denyUnless(policy.safeText(title) && policy.safeText(content), "Unsafe record");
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
    retire(l, prior);
  }
  requireThat(!blocked(l, hash) && !find(l, `SELECT 1 FROM memory_entries
    WHERE layer='company' AND status='verified' AND normalized_digest=?`, hash), "Duplicate or withdrawn source");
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

/** Host-only persistence. Reuse the rules journal and epoch fence without changing state on an idempotent repeat. */
export function rememberCompanyMemory(l: Ledger, data: { title: string; content: string; kind: CompanyKind }, policy: LearningPolicy) {
  const title = text(data.title, 120).trim(), content = text(data.content, 2048).trim();
  input(["rule", "preference", "verified"].includes(data.kind));
  const hash = normalizedDigest(content);
  denyUnless(policy.publishable(title, content, []) && !blocked(l, hash), "Unsafe or withdrawn company memory");
  const book = ruleBook(l);
  const existing = book.rules.find(entry => normalizedDigest(entry.content) === hash);
  if (existing) return { entry: existing, rulesEpoch: book.rulesEpoch, invalidated: [] };
  const result = changeRule(l, { kind: "rule.put", expectedRulesEpoch: book.rulesEpoch, companyKind: data.kind, title, content }, policy);
  return { entry: result.book.rules.find(entry => entry.title === title && entry.content === content)!,
    rulesEpoch: result.book.rulesEpoch, invalidated: result.invalidated };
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

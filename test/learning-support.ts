import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import type { EvidenceSummary, MemoryView, ProposalInput, ProposalView, RuleChange } from "@pios/contracts";
import { learningPolicy } from "@pios/learning";
import { first, project, worker, file, start, type Store } from "./company-support.ts";

/** Only for existing v2/v3 downgrade fixtures. The real v4 fixture is built directly from released DDL. */
export function omitFifth(db: DatabaseSync) {
  db.exec("DROP TABLE diagnoses; DROP TABLE chat_lanes; DROP TABLE chat_routes; DELETE FROM schema_migrations WHERE version=9;" +
    "DROP TABLE incidents; DROP TABLE run_heartbeats; DROP TABLE task_reassignments; DELETE FROM schema_migrations WHERE version=8;" +
    "DROP TABLE full_access_state; DELETE FROM schema_migrations WHERE version=7;" +
    "ALTER TABLE inbox_messages DROP COLUMN imported_files_json; DELETE FROM schema_migrations WHERE version=6;" +
    "DROP TABLE evolution_events; DROP TABLE evolution_proposals; DROP TABLE memory_tombstones;" +
    "DROP TABLE memory_entries; DROP TABLE version_heads; DROP TABLE version_history;" +
    "DELETE FROM schema_migrations WHERE version=5");
}
export const ledger = (s: Store) => s.learning(learningPolicy);
export function put(s: Store, content = "先写结论，再列依据", previous?: MemoryView) {
  const c: RuleChange = { kind: "rule.put", expectedRulesEpoch: s.getCompany().rulesEpoch, companyKind: "rule",
    title: "交付格式", content, ...(previous ? { id: previous.id, expectedRev: previous.rev } : {}) };
  return first(ledger(s).changeRule(c).book.rules);
}
export function revoke(s: Store, entry: MemoryView) {
  return ledger(s).changeRule({ kind: "rule.revoke", expectedRulesEpoch: s.getCompany().rulesEpoch, id: entry.id,
    expectedRev: entry.rev });
}
export function returned(s: Store, title = "本次交付", note = "需补充可核对的来源") {
  const p = project(s, title), w = worker(s, p);
  const doc = s.submitArtifact(w.employee.id, file("来自原始成品的私有样本文字，不能带进公共经验。"));
  s.verifyArtifact(doc.id, { level: "checked" });
  s.finishRun(w.employee.id, doc.id);
  const task = s.reviewTask(p.head.id, w.child.id, w.child.rev, "return", note);
  const scope = { departmentId: task.departmentId, missionId: p.root.id };
  const evidence = first(ledger(s).proposals().evidence.filter(item => item.missionId === p.root.id));
  assert.equal(evidence.kind, "task_return");
  const memory = first(ledger(s).search({ kind: "memory.search", query: "", scope }));
  const again = () => start(s, p.root, task);
  return { ...p, ...w, doc, scope, memory, evidence, again };
}
export function proposal(evidence: EvidenceSummary, override: Partial<ProposalInput> = {}): ProposalInput {
  return { kind: "sop", subject: "delivery", title: "交稿前核对",
    problemSummary: "材料缺少可核对的依据", proposedChange: "先列来源清单，再核对每个结论",
    patch: { checks: ["sources"] }, evidence: [evidence.id], ...override };
}
export function next(s: Store, record: ProposalView, kind: "verify" | "adopt" | "revert" | "dismiss") {
  return ledger(s).transition({ kind: ("evolution." + kind) as `evolution.${typeof kind}`,
    id: record.id, expectedRev: record.rev });
}
export function trial(s: Store, record: ProposalView, limit: number, expiresAt: number) {
  return ledger(s).transition({ kind: "evolution.trial", id: record.id, expectedRev: record.rev, limit, expiresAt });
}

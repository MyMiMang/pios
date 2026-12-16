import type {
  ArtifactId, EvidenceSummary, LearningPolicy, MissionId, ProposalInput, RunId, TaskId,
} from "../../contracts/src/index.ts";
import { exportArtifact } from "./artifacts.ts";
import { CompanyError, denyUnless, find, num, one, optional, str, type Ledger, type Row } from "./ledger.ts";
import { department, message, mission, run, task } from "./records.ts";

/** Local comparison only. These strings must never be stored on a published entry or passed to a semantic provider. */
function references(l: Ledger) {
  const texts = new Set<string>(), files = new Set<ArtifactId>(), projects = new Set<MissionId>();
  function project(id: MissionId) {
    if (projects.has(id)) return;
    projects.add(id);
    const root = mission(l, id);
    texts.add(root.title).add(root.goal).add(message(l, root.sourceMessageId).content);
    for (const criterion of root.acceptance) texts.add(criterion.requirement).add(criterion.check);
    for (const constraint of root.hardConstraints) texts.add(constraint);
  }
  function job(id: TaskId) {
    const t = task(l, id);
    project(t.missionId);
    texts.add(t.spec.title).add(t.spec.instructions).add(department(l, t.departmentId).name);
  }
  function document(id: ArtifactId) {
    if (files.has(id)) return;
    files.add(id);
    const row = one(l, "SELECT * FROM artifacts WHERE id=?", id);
    denyUnless(num(row, "size_bytes") <= 1_048_576 && /^(text\/|application\/json(?:$|;))/i.test(str(row, "media_type")),
      "Cannot compare a binary or oversized original");
    const bytes = exportArtifact(l, id);
    let original: string;
    try { original = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw new CompanyError("denied", "Cannot compare an invalid text original"); }
    texts.add(str(row, "title")).add(original);
  }
  function review(id: TaskId, rev: number) {
    job(id);
    const record = one(l, "SELECT * FROM task_reviews WHERE task_id=? AND target_rev=?", id, rev);
    texts.add(str(record, "note"));
    const source = find(l, "SELECT * FROM memory_entries WHERE origin_task_id=? AND origin_rev=?", id, rev);
    if (source) texts.add(str(source, "title")).add(str(source, "content"));
    if (record.artifact_id) document(str(record, "artifact_id"));
  }
  function add(fact: EvidenceSummary) {
    // Only trusted references produced by evidenceFor, never identifiers supplied directly by a caller.
    const [, id, rev] = fact.id.split(":");
    if (fact.missionId) project(fact.missionId);
    if (fact.kind === "task_return") return review(id as TaskId, Number(rev));
    if (fact.kind === "artifact_revision") {
      const record = one(l, "SELECT * FROM artifacts WHERE id=?", id!);
      const owner = optional<TaskId>(record, "task_id");
      if (owner) job(owner);
      document(str(record, "id"));
      document(str(record, "parent_artifact_id"));
      return;
    }
    const attempt = run(l, id as RunId);
    if (attempt.target.kind === "chat") texts.add(message(l, attempt.target.messageId).content);
    if (attempt.target.kind === "task") job(attempt.target.taskId);
    if (attempt.reconciliation) texts.add(attempt.reconciliation.note);
  }
  return { review, add, values: () => [...texts] };
}

export function originals(l: Ledger, row: Row) {
  const local = references(l);
  local.review(str(row, "origin_task_id"), num(row, "origin_rev"));
  return local.values();
}

/** Cross-department recommendations must not be a second, unguarded publication channel. */
export function checkDisclosure(l: Ledger, policy: LearningPolicy, data: ProposalInput, facts: readonly EvidenceSummary[]) {
  if (data.scope) return; // A private proposal never changes partitions.
  const local = references(l);
  for (const fact of facts) local.add(fact);
  const values = local.values();
  denyUnless(policy.publishable(data.title, data.proposedChange, values) &&
    policy.publishable(data.subject, data.problemSummary, values), "Private source excerpt");
}

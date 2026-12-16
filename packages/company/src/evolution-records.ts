import type {
  CompanyId, MissionId, EvidenceSummary, EvolutionProposal, LearningPatch, LearningPolicy, PrivateScope,
  ProposalId, ProposalInput, ProposalView, ReplayResult, RunId, TrialView, VersionHead,
} from "../../contracts/src/index.ts";
import { currentEvidence, evidenceFor } from "./evidence.ts";
import { checkDisclosure } from "./learning-sources.ts";
import {
  change, decode, denyUnless, digest, emit, input, json, now, num, one, optional, requireThat, str,
  type Ledger, type Row,
} from "./ledger.ts";
import { blocked, normalizedDigest, privateScope } from "./memory-query.ts";
import { company } from "./records.ts";
import { key, shape, text } from "./validate.ts";
import { head, payload, subjectKey } from "./version-heads.ts";

export function proposalRow(l: Ledger, id: ProposalId) {
  return one(l, "SELECT * FROM evolution_proposals WHERE company_id=? AND id=?", company(l).id, key(id));
}
export function proposalScope(row: Row): PrivateScope | undefined {
  if (row.layer === "private") return { departmentId: str(row, "department_id"), missionId: str(row, "mission_id") };
}
export function draft(row: Row): ProposalInput {
  const scope = proposalScope(row);
  return {
    kind: str(row, "kind"), subject: str(row, "subject"), ...(scope ? { scope } : {}),
    title: str(row, "title"), problemSummary: str(row, "problem_summary"), proposedChange: str(row, "proposed_change"),
    patch: decode<LearningPatch>(row, "patch_json"), evidence: decode(row, "evidence_json"),
  };
}
export function subjectOf(org: CompanyId, data: ProposalInput) {
  return subjectKey(["evolution", org, data.scope?.departmentId ?? "", data.scope?.missionId ?? "", data.kind, data.subject]);
}
export function fingerprint(data: ProposalInput) {
  return digest(json([data.kind, data.subject, data.scope?.departmentId ?? null, data.scope?.missionId ?? null,
    data.title.trim(), data.problemSummary.trim(), data.proposedChange.trim(), data.patch.checks, data.evidence]));
}
export function inspect(l: Ledger, data: ProposalInput, policy: LearningPolicy): readonly EvidenceSummary[] {
  shape(data, ["kind", "subject", "scope", "title", "problemSummary", "proposedChange", "patch", "evidence"]);
  input(["rule", "skill", "sop", "role", "model", "organization", "software_proposal"].includes(data.kind));
  input(typeof data.subject === "string" && /^[a-z][a-z0-9-]{0,47}$/.test(data.subject), "Invalid subject");
  text(data.title, 120); text(data.problemSummary, 512); text(data.proposedChange, 512);
  denyUnless(policy.permits(data), "Protected controls or invalid patch");
  if (data.scope !== undefined) privateScope(l, data.scope, true);
  denyUnless(!blocked(l, normalizedDigest(data.proposedChange), data.scope), "Withdrawn content");
  const facts = evidenceFor(l, data.evidence, data.scope);
  checkDisclosure(l, policy, data, facts);
  return facts;
}
export function recheck(l: Ledger, row: Row, policy: LearningPolicy) {
  const data = draft(row);
  const facts = inspect(l, data, policy);
  requireThat(fingerprint(data) === row.request_hash && row.subject_id === subjectOf(str(row, "company_id"), data),
    "Proposal fingerprint changed", "integrity_error");
  return { data, facts };
}
export function evaluate(l: Ledger, row: Row, policy: LearningPolicy) {
  const { data, facts } = recheck(l, row, policy);
  const pointer = head(l, str(row, "subject_id"));
  const before = payload(l, optional(row, "rollback_version_id") ?? pointer.version);
  const baseline = "checks" in before ? before.checks : [];
  return policy.replay(data.patch.checks, baseline, facts);
}

export function trialInfo(r: Row) {
  return r.trial_json === null ? null : decode<TrialView>(r, "trial_json");
}
/** Revalidate local lineage on every use. Do not reopen files or call external services on the prompt path. */
export function eligible(l: Ledger, r: Row, data: ProposalInput, policy: LearningPolicy) {
  return policy.permits(data) && fingerprint(data) === r.request_hash &&
    r.subject_id === subjectOf(str(r, "company_id"), data) &&
    !blocked(l, normalizedDigest(data.proposedChange), data.scope) &&
    (!data.scope || one(l, "SELECT lifecycle FROM departments WHERE id=?", data.scope.departmentId).lifecycle === "active") &&
    currentEvidence(l, data.evidence, data.scope);
}
export function proposalView(l: Ledger, r: Row, policy: LearningPolicy): ProposalView {
  const companyId = str<CompanyId>(r, "company_id");
  const data = draft(r);
  const target = head(l, str(r, "subject_id"));
  const scope: EvolutionProposal["scope"] = data.scope ? { companyId, layer: "private", ...data.scope } :
    { companyId, layer: "company", kind: "rule" };
  const active = target.version === r.applied_version_id && (r.status === "adopted" || r.status === "trial") &&
    eligible(l, r, data, policy);
  return { id: str(r, "id"), proposer: str(r, "proposer_role_id"), scope, target,
    kind: data.kind, subject: data.subject, title: data.title, problemSummary: data.problemSummary,
    proposedChange: data.proposedChange, checks: data.patch.checks, patch: str(r, "patch_id"),
    evidence: decode(r, "evidence_json"), evaluation: r.evaluation_json === null ? null : decode(r, "evaluation_json"),
    trial: trialInfo(r), status: str(r, "status"), applied: optional(r, "applied_version_id"),
    rollbackRef: optional(r, "rollback_version_id"), rev: num(r, "rev"), active,
    createdAt: num(r, "created_at"), updatedAt: num(r, "updated_at") };
}

const summaries = {
  proposed: "已记录有依据的改进", verified: "对照核验已通过", counterexamples: "仍有反例未覆盖",
  trial: "已开始试用", used: "本次已使用改进", exhausted: "试用次数已用完", expired: "试用已到期",
  adopted: "已正式采纳", reverted: "已恢复原做法", dismissed: "已忽略改进",
} as const;
export function audit(l: Ledger, row: Row, kind: keyof typeof summaries, pointer: VersionHead, runId?: RunId) {
  const rev = num(row, "rev"), id = str(row, "id"), trial = trialInfo(row);
  const result = row.evaluation_json === null ? null : decode<ReplayResult>(row, "evaluation_json");
  const metrics = {
    ...(result ? { baseline: result.baseline, passed: result.passed, passRate: result.passRate, total: result.total,
      counterexamples: result.counterexamples } : {}),
    ...(trial ? { used: trial.used, limit: trial.limit, expiresAt: trial.expiresAt, closed: trial.closed } : {}),
    headRev: pointer.rev, rollbackRef: optional(row, "rollback_version_id"),
  };
  change(l, `INSERT INTO evolution_events(company_id,proposal_id,proposal_rev,kind,run_id,version_id,metrics_json,created_at)
    VALUES(?,?,?,?,?,?,?,?)`, str(row, "company_id"), id, rev, kind, runId ?? null, pointer.version, json(metrics), now(l));
  emit(l, "proposal", id, rev, "evolution." + kind, summaries[kind], optional<MissionId>(row, "mission_id"), { headRev: pointer.rev });
}

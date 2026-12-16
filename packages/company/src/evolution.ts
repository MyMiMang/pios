import type {
  EvolutionView, LearningPolicy, ProposalId, ProposalInput, ProposalStep, ProposalView, TrialView,
} from "../../contracts/src/index.ts";
import { latestFacts } from "./evidence.ts";
import {
  audit, evaluate, fingerprint, inspect, proposalRow, proposalView, subjectOf, trialInfo,
} from "./evolution-records.ts";
import {
  all, change, denyUnless, find, id, input, json, now, num, optional, requireThat, str, type Ledger, type Row,
} from "./ledger.ts";
import { company, department } from "./records.ts";
import { key, shape } from "./validate.ts";
import { advance, head, initial, payload } from "./version-heads.ts";

export function listProposals(l: Ledger, policy: LearningPolicy): EvolutionView {
  const proposals = all(l, "SELECT * FROM evolution_proposals WHERE company_id=? ORDER BY updated_at DESC,rowid DESC",
    company(l).id).map(r => proposalView(l, r, policy));
  return { proposals, evidence: latestFacts(l) };
}
export function propose(l: Ledger, clientId: string, data: ProposalInput, policy: LearningPolicy) {
  key(clientId);
  inspect(l, data, policy);
  const hash = fingerprint(data);
  const previous = find(l, "SELECT * FROM evolution_proposals WHERE client_id=?", clientId);
  if (previous) {
    requireThat(previous.request_hash === hash, "Different proposal under the same key");
    return proposalView(l, previous, policy);
  }
  const org = company(l), proposal = id<"proposal">(), at = now(l);
  const pointer = initial(l, subjectOf(org.id, data));
  requireThat(payload(l, pointer.version).state !== "trial", "Subject already on trial");
  const proposer = data.scope ? department(l, data.scope.departmentId).headRoleId : org.executiveRoleId;
  change(l, `INSERT INTO evolution_proposals(id,company_id,proposer_role_id,layer,department_id,mission_id,client_id,
    request_hash,kind,subject_id,subject,title,problem_summary,proposed_change,patch_id,patch_json,evidence_json,
    status,bound_rev,rev,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'proposed',?,1,?,?)`,
  proposal, org.id, proposer, data.scope ? "private" : "company", data.scope?.departmentId ?? null,
  data.scope?.missionId ?? null, clientId, hash, data.kind, pointer.subject, data.subject, data.title.trim(),
  data.problemSummary.trim(), data.proposedChange.trim(), id(), json(data.patch), json(data.evidence), pointer.rev, at, at);
  const row = proposalRow(l, proposal);
  audit(l, row, "proposed", pointer);
  return proposalView(l, row, policy);
}

function record(l: Ledger, proposal: ProposalId, kind: Parameters<typeof audit>[2], policy: LearningPolicy) {
  const row = proposalRow(l, proposal);
  const result = proposalView(l, row, policy);
  audit(l, row, kind, result.target);
  return result;
}
function rollback(l: Ledger, row: Row, id: ProposalId, policy: LearningPolicy) {
  requireThat(row.status === "trial" || row.status === "adopted", "Not in effect");
  const current = head(l, str(row, "subject_id"));
  const trial = trialInfo(row);
  const origin = str<NonNullable<ProposalView["rollbackRef"]>>(row, "rollback_version_id");
  let restored = current;
  if (row.status === "trial" && trial?.closed) {
    requireThat(current.rev === row.bound_rev && current.version === origin, "Trial has been superseded");
  } else {
    requireThat(current.version === row.applied_version_id, "A newer version is in effect");
    restored = advance(l, current, { operation: "revert", restore: origin });
  }
  change(l, `UPDATE evolution_proposals SET status='reverted',bound_rev=?,trial_json=?,rev=rev+1,updated_at=?
    WHERE id=? AND rev=?`, restored.rev, trial ? json({ ...trial, closed: trial.closed ?? "reverted" }) : null,
  now(l), id, num(row, "rev"));
  return record(l, id, "reverted", policy);
}

export function transition(l: Ledger, step: ProposalStep, policy: LearningPolicy) {
  const starting = step.kind === "evolution.trial";
  shape(step, ["kind", "id", "expectedRev", ...(starting ? ["limit", "expiresAt"] : [])]);
  const row = proposalRow(l, step.id);
  requireThat(row.rev === step.expectedRev, "Proposal changed");
  const at = now(l);
  if (step.kind === "evolution.dismiss") {
    requireThat(row.status === "proposed" || row.status === "verified", "Cannot dismiss active changes");
    change(l, "UPDATE evolution_proposals SET status='dismissed',rev=rev+1,updated_at=? WHERE id=? AND rev=?",
      at, step.id, step.expectedRev);
    return record(l, step.id, "dismissed", policy);
  }
  // Even if the current policy has become stricter, a user can always remove the matching head.
  if (step.kind === "evolution.revert") return rollback(l, row, step.id, policy);
  const current = head(l, str(row, "subject_id"));
  requireThat(current.rev === row.bound_rev, "Stale subject; review against the current version");
  if (step.kind === "evolution.verify") {
    requireThat(row.status === "proposed", "Already reviewed");
    const result = evaluate(l, row, policy);
    const ok = result.passed === result.total && !result.counterexamples.length;
    change(l, "UPDATE evolution_proposals SET evaluation_json=?,status=?,rev=rev+1,updated_at=? WHERE id=? AND rev=?",
      json(result), ok ? "verified" : "proposed", at, step.id, step.expectedRev);
    return record(l, step.id, ok ? "verified" : "counterexamples", policy);
  }
  input(starting || step.kind === "evolution.adopt");
  denyUnless(row.kind !== "software_proposal", "Human review only");
  requireThat(row.status === "verified" || (!starting && row.status === "trial"), "Verification required");
  const result = evaluate(l, row, policy);
  requireThat(result.passed === result.total && json(result) === row.evaluation_json, "Replay facts changed");
  const previous = trialInfo(row);
  let trial: TrialView | null = null;
  if (step.kind === "evolution.trial") {
    input(Number.isSafeInteger(step.limit) && step.limit > 0 && step.limit <= 100 &&
      Number.isSafeInteger(step.expiresAt) && step.expiresAt > at && step.expiresAt - at <= 30 * 86400_000,
    "Invalid trial window");
    trial = { limit: step.limit, used: 0, expiresAt: step.expiresAt, closed: null };
  } else if (previous) trial = { ...previous, closed: previous.closed ?? "adopted" };
  const status = starting ? "trial" : "adopted";
  const view = proposalView(l, row, policy);
  const dest = advance(l, current, { operation: starting ? "trial" : "adopt",
    value: { state: status, proposalId: step.id, kind: view.kind, checks: view.checks } });
  const origin = optional(row, "rollback_version_id") ?? current.version;
  change(l, `UPDATE evolution_proposals SET status=?,trial_json=?,applied_version_id=?,rollback_version_id=?,
    bound_rev=?,rev=rev+1,updated_at=? WHERE id=? AND rev=?`,
  status, trial ? json(trial) : null, dest.version, origin, dest.rev, at, step.id, step.expectedRev);
  return record(l, step.id, status, policy);
}

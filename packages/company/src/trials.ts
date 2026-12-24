import type { LearningBrief, LearningPolicy, PrivateScope, ProposalId, RunId, VersionId } from "../../contracts/src/index.ts";
import { audit, draft, eligible, proposalRow, trialInfo } from "./evolution-records.ts";
import {
  all, change, find, json, now, num, requireThat, str, write, type Ledger, type Row,
} from "./ledger.ts";
import { memoryRecallKey, runScope, visible } from "./memory-query.ts";
import { company } from "./records.ts";
import { advance, head } from "./version-heads.ts";

function stop(l: Ledger, r: Row, reason: "exhausted" | "expired") {
  const current = head(l, str(r, "subject_id")), trial = trialInfo(r), id = str<ProposalId>(r, "id");
  requireThat(trial && !trial.closed && current.version === r.applied_version_id &&
    current.rev === r.bound_rev, "Invalid trial head", "integrity_error");
  const restored = advance(l, current, { operation: reason, restore: str<VersionId>(r, "rollback_version_id") });
  change(l, `UPDATE evolution_proposals SET trial_json=?,bound_rev=?,rev=rev+1,updated_at=?
    WHERE id=? AND rev=? AND status='trial'`, json({ ...trial, closed: reason }), restored.rev, now(l), id, num(r, "rev"));
  audit(l, proposalRow(l, id), reason, restored);
}

/** Expiration is independent of an attempted stale write, and survives its rollback. */
export function expireTrials(l: Ledger) {
  const due = `SELECT * FROM evolution_proposals WHERE status='trial' AND
    json_extract(trial_json,'$.expiresAt')<=? AND json_extract(trial_json,'$.closed') IS NULL`;
  const at = now(l);
  if (find(l, due + " LIMIT 1", at)) write(l, () => {
    for (const row of all(l, due, at)) stop(l, row, "expired");
  });
}

/** Explicit host timer and startup both use the same transactional close path as a synchronous briefing. */
export function nextExpiry(l: Ledger) {
  requireThat(l.db.isOpen && !l.db.isTransaction, "Closed or reentrant ledger");
  expireTrials(l);
  const row = find(l, `SELECT json_extract(trial_json,'$.expiresAt') AS due FROM evolution_proposals
    WHERE status='trial' AND json_extract(trial_json,'$.closed') IS NULL ORDER BY due LIMIT 1`);
  return row ? Math.max(1, num(row, "due") - now(l)) : null;
}

function claim(l: Ledger, row: Row, runId: RunId) {
  const trial = trialInfo(row), id = str<ProposalId>(row, "id");
  requireThat(trial && !trial.closed && trial.used < trial.limit, "Invalid trial counter", "integrity_error");
  if (trial.expiresAt <= now(l)) { stop(l, row, "expired"); return false; }
  if (find(l, "SELECT 1 FROM evolution_events WHERE proposal_id=? AND run_id=?", id, runId)) return true;
  const used = trial.used + 1;
  change(l, `UPDATE evolution_proposals SET trial_json=?,rev=rev+1,updated_at=? WHERE id=? AND rev=? AND status='trial'`,
    json({ ...trial, used }), now(l), id, num(row, "rev"));
  const counted = proposalRow(l, id);
  audit(l, counted, "used", head(l, str(row, "subject_id")), runId);
  if (used === trial.limit) stop(l, counted, "exhausted");
  return true;
}

function improvements(l: Ledger, runId: RunId, scope: PrivateScope | null, policy: LearningPolicy) {
  const rows = all(l, `SELECT p.* FROM evolution_proposals p JOIN version_heads h ON
    h.subject_id=p.subject_id AND h.version_id=p.applied_version_id
    WHERE p.company_id=? AND p.kind!='software_proposal' AND p.status IN ('trial','adopted')
      AND (p.layer='company' OR (p.department_id=? AND p.mission_id=?))
    ORDER BY p.updated_at DESC,p.id`, company(l).id, scope?.departmentId ?? null, scope?.missionId ?? null);
  const out: LearningBrief["improvements"][number][] = [];
  for (const row of rows) {
    const data = draft(row);
    if (!eligible(l, row, data, policy)) continue;
    if (row.status === "trial" && !claim(l, row, runId)) continue;
    out.push({ kind: data.kind, action: data.proposedChange, checks: data.patch.checks.map(policy.describe) });
  }
  return out;
}

// Keep full-content keys host-side. They are not prompt fields or part of the manual learning API.
const recallKeys = new WeakMap<LearningBrief, ReadonlySet<string>>();
export const companyBriefRecallKeys = (brief: LearningBrief) => recallKeys.get(brief) ?? new Set(brief.company.map(memoryRecallKey));

export function learningBrief(l: Ledger, runId: RunId, policy: LearningPolicy): LearningBrief {
  const scope = runScope(l, runId);
  const safe = (r: Row) => policy.safeText(str(r, "title")) && policy.safeText(str(r, "content"));
  function summaries(layer: "private" | "published") {
    const out: string[] = [];
    for (const entry of visible(l, layer, scope)) {
      if (safe(entry)) out.push(str(entry, "content"));
      if (out.length === 12) break;
    }
    return out;
  }
  const keys = new Set<string>(), companyNotes: LearningBrief["company"][number][] = [];
  let conventions = 0, verified = 0;
  for (const row of visible(l, "company", null)) {
    const kind = str<LearningBrief["company"][number]["kind"]>(row, "company_kind");
    if ((kind === "verified" ? verified >= 6 : conventions >= 24) || !safe(row)) continue;
    if (kind === "verified") verified++;
    else conventions++;
    const note = { kind, title: str(row, "title"), content: str(row, "content") };
    keys.add(memoryRecallKey(note));
    companyNotes.push({ ...note, content: note.content.slice(0, 600).replace(/[\uD800-\uDBFF]$/u, "") });
    if (verified === 6 && conventions === 24) break;
  }
  const result = { company: companyNotes, private: summaries("private"), published: summaries("published"),
    improvements: improvements(l, runId, scope, policy) };
  recallKeys.set(result, keys);
  return result;
}

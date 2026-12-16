import type { EvolutionProposal, LearningCheck, MemoryId, ProposalId, VersionHead, VersionId } from "../../contracts/src/index.ts";
import { change, decode, digest, find, id, json, now, num, one, optional, requireThat, str, type Ledger, type Row } from "./ledger.ts";
import { company } from "./records.ts";

type Subject = VersionHead["subject"];
export type VersionPayload = Readonly<
  | { state: "native" | "revoked" }
  | { state: "published"; memoryId: MemoryId }
  | { state: "trial" | "adopted"; proposalId: ProposalId; kind: EvolutionProposal["kind"]; checks: readonly LearningCheck[] }
>;
export function subjectKey(parts: readonly string[]) { return digest(json(parts)) as Subject; }
function project(row: Row): VersionHead {
  return { subject: str(row, "subject_id"), version: str(row, "version_id"),
    previous: optional(row, "previous_version_id"), rev: num(row, "rev") };
}
export function head(l: Ledger, subject: Subject) {
  return project(one(l, "SELECT * FROM version_heads WHERE subject_id=?", subject));
}
export function payload(l: Ledger, version: VersionId) {
  return decode<VersionPayload>(one(l, "SELECT payload_json FROM version_history WHERE id=? AND version_id=id", version), "payload_json");
}
export function initial(l: Ledger, subject: Subject) {
  if (find(l, "SELECT 1 FROM version_heads WHERE subject_id=?", subject)) return head(l, subject);
  const org = company(l).id, version = id<"version">(), value = json({ state: "native" }), at = now(l);
  change(l, "INSERT INTO version_history VALUES(?,?,?,1,?,NULL,'native',?,?)", version, org, subject, version, value, at);
  change(l, "INSERT INTO version_heads VALUES(?,?,?,NULL,1,?,?)", subject, org, version, value, at);
  return head(l, subject);
}

type Next = Readonly<
  | { operation: "trial" | "adopt" | "promote" | "revoke"; value: VersionPayload }
  | { operation: "revert" | "exhausted" | "expired"; restore: VersionId }
>;

/** Restore the exact pointer and its original previous pointer. The ledger revision never goes backwards. */
export function advance(l: Ledger, current: VersionHead, next: Next): VersionHead {
  const eventId = id<"version">(), org = company(l).id, at = now(l);
  let destination: VersionId, previous: VersionId | null, value: string;
  if ("restore" in next) {
    const record = one(l, "SELECT * FROM version_history WHERE id=? AND id=version_id AND subject_id=?",
      next.restore, current.subject);
    destination = next.restore;
    previous = optional(record, "previous_version_id");
    value = str(record, "payload_json");
  } else {
    destination = eventId;
    previous = current.version;
    value = json(next.value);
  }
  requireThat(head(l, current.subject).rev === current.rev, "Subject changed");
  change(l, "INSERT INTO version_history VALUES(?,?,?,?,?,?,?,?,?)", eventId, org, current.subject,
    current.rev + 1, destination, current.version, next.operation, value, at);
  change(l, `UPDATE version_heads SET version_id=?,previous_version_id=?,rev=rev+1,payload_json=?,updated_at=?
    WHERE subject_id=? AND rev=? AND version_id=?`, destination, previous, value, at, current.subject, current.rev, current.version);
  return head(l, current.subject);
}

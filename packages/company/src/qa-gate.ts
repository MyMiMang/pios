import type { Mission, MissionId, QaReceiptRecord, QaReceiptState } from "../../contracts/src/index.ts";
import { change, CompanyError, denyUnless, emit, find, input, json, num, requireThat, str, type Ledger } from "./ledger.ts";
import { effectiveOwnerSql, mission, taskAssignmentJoin } from "./records.ts";

type Evidence = Readonly<Record<string, unknown>>;
export type QaVerificationInput = Readonly<{
  missionId: MissionId; rev: number; buildHash: string; round: number; departmentId: string;
  actorId: string; state: QaReceiptState; evidence: Evidence; failureCauseKey?: string;
}>;
export type QaGateOptions = Readonly<{ expectedBuildHash: string; isQaTask?: boolean }>;

const hash = (x: unknown) => typeof x === "string" && /^[a-f0-9._-]{8,128}$/i.test(x);
const text = (x: unknown): x is string => typeof x === "string" && !!x.trim();
const object = (x: unknown): x is Evidence => !!x && typeof x === "object" && !Array.isArray(x);
const strings = (x: unknown): x is string[] => Array.isArray(x) && x.length > 0 && x.every(text);
const detail = (x: unknown) => text(x) || strings(x);
const cause = (x: unknown) => text(x) ? x.normalize("NFKC").trim().toLowerCase().replace(/[\s_-]+/g, "-") : "";

function sanitized(ref: string) {
  let value: string;
  try { value = decodeURIComponent(ref).replaceAll("\\", "/"); } catch { return false; }
  return !/(?:^|[/:\s])(?:users|home|~|\.\.)\/|[a-z]:\/|:\/\/[^/\s]*@|[?#]|[\x00-\x1f]/i.test(value) &&
    !/(?:bearer\s|authorization|cookie|password|passwd|secret|token|api[_-]?key|credential|sk-[\w-]{6,}|eyJ[\w-]+\.)/i.test(value);
}

function validPass(e: Evidence, round: number) {
  return e.version === 1 && text(e.device) && strings(e.themes) && e.themes.includes("light") && e.themes.includes("dark") &&
    detail(e.steps) && detail(e.expectedActual) && strings(e.evidenceRefs) && e.evidenceRefs.every(sanitized) &&
    e.counterexampleChecked === true && (round === 1 || e.retestVerified === true);
}

function parse(raw: string): Evidence {
  try { const value: unknown = JSON.parse(raw); return object(value) ? value : {}; } catch { return {}; }
}

function encode(x: QaVerificationInput) {
  input(object(x.evidence), "QA evidence must be an object");
  const key = cause(x.failureCauseKey);
  if (x.state === "rejected") input(key && key !== "-", "QA failure cause required");
  const raw = json({ ...x.evidence, version: 1, failureCauseKey: x.state === "rejected" ? key : undefined });
  const e = parse(raw);
  input(e.version === 1 && (e.evidenceRefs === undefined || (Array.isArray(e.evidenceRefs) &&
    e.evidenceRefs.every(ref => text(ref) && sanitized(ref)))), "Unsafe QA evidence");
  if (x.state === "passed") input(validPass(e, x.round), "Incomplete QA evidence");
  return raw;
}

function independent(l: Ledger, id: MissionId, departmentId: string, actorId: string) {
  denyUnless(find(l, `SELECT 1 FROM roles r JOIN departments d ON d.id=r.department_id
    WHERE r.id=? AND d.id=? AND r.status='active' AND d.lifecycle='active'`, actorId, departmentId),
  "Active QA role and department required");
  // There is no trusted QA discriminator on tasks. Even cancelled work and previous attempts count.
  denyUnless(!find(l, `SELECT 1 FROM tasks t ${taskAssignmentJoin}
    WHERE t.mission_id=? AND (t.owner_role_id=? OR ${effectiveOwnerSql}=?)
    UNION ALL SELECT 1 FROM runs WHERE mission_id=? AND role_id=?
    UNION ALL SELECT 1 FROM artifacts a JOIN runs r ON r.id=a.run_id
      WHERE a.mission_id=? AND a.kind='deliverable' AND r.role_id=? LIMIT 1`,
  id, actorId, actorId, id, actorId, id, actorId), "Author cannot self-verify delivery");
}

function latest(l: Ledger, root: Mission, build: string): QaReceiptRecord | undefined {
  const row = find(l, `SELECT * FROM qa_receipt WHERE mission_id=? AND rev=? AND build_hash=?
    ORDER BY round DESC LIMIT 1`, root.id, root.rev, build);
  if (row) return { missionId: root.id, rev: root.rev, buildHash: build, round: num(row, "round"),
    departmentId: str(row, "department_id"), actorId: str(row, "actor_id"), state: str(row, "state"),
    evidenceJson: str(row, "evidence_json") };
}

// A legacy insert can supply arbitrary JSON, including version:1. Only the transactional path emits this marker.
function recorded(l: Ledger, root: Mission, receipt: QaReceiptRecord) {
  return find(l, `SELECT 1 FROM events WHERE mission_id=? AND entity_rev=? AND kind='mission.qa_verification'
    AND payload_json->>'buildHash'=? AND payload_json->>'round'=? AND payload_json->>'state'=?
    AND payload_json->>'actorId'=? AND payload_json->>'departmentId'=? LIMIT 1`, root.id, root.rev,
  receipt.buildHash, receipt.round, receipt.state, receipt.actorId, receipt.departmentId);
}

function streak(l: Ledger, root: Mission, receipt: QaReceiptRecord) {
  if (receipt.state !== "rejected") return 0;
  const key = parse(receipt.evidenceJson).failureCauseKey;
  let count = 1;
  for (let round = receipt.round - 1; round > 0; round--) {
    const row = find(l, `SELECT evidence_json FROM qa_receipt WHERE mission_id=? AND rev=? AND build_hash=?
      AND round=? AND state='rejected'`, root.id, root.rev, receipt.buildHash, round);
    if (!row || parse(str(row, "evidence_json")).failureCauseKey !== key) break;
    count++;
  }
  return count;
}

export function recordQaVerification(l: Ledger, x: QaVerificationInput) {
  input(hash(x.buildHash) && Number.isSafeInteger(x.round) && x.round > 0 && text(x.actorId) && text(x.departmentId) &&
    ["pending", "testing", "passed", "rejected"].includes(x.state), "Invalid QA verification");
  const root = mission(l, x.missionId);
  requireThat(root.rev === x.rev && root.controlState === "active", "Mission changed or inactive");
  independent(l, root.id, x.departmentId, x.actorId);
  const previous = latest(l, root, x.buildHash);
  const { missionId, rev, buildHash, round, departmentId, actorId, state } = x;
  const evidenceJson = encode(x);
  const receipt: QaReceiptRecord = { missionId, rev, buildHash, round, departmentId, actorId, state, evidenceJson };
  if (state === "pending") {
    requireThat(round === (previous?.round ?? 0) + 1 && (!previous || previous.state === "passed" ||
      previous.state === "rejected"), "Invalid QA round");
    change(l, `INSERT INTO qa_receipt VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      missionId, rev, buildHash, round, departmentId, actorId, state, evidenceJson);
  } else {
    const from = state === "testing" ? "pending" : "testing";
    requireThat(previous?.round === round && previous.state === from && recorded(l, root, previous), "Invalid QA transition");
    change(l, `UPDATE qa_receipt SET state=?,evidence_json=? WHERE mission_id=? AND rev=? AND build_hash=?
      AND round=? AND department_id=? AND actor_id=? AND state=?`,
    state, evidenceJson, missionId, rev, buildHash, round, departmentId, actorId, from);
  }
  const sameCauseStreak = streak(l, root, receipt);
  const redesignRequired = sameCauseStreak >= 2;
  emit(l, "mission", missionId, rev, "mission.qa_verification", "已更新验收状态", missionId,
    { buildHash, round, departmentId, actorId, state });
  if (redesignRequired) emit(l, "mission", missionId, rev, "mission.qa_redesign_required", "连续同因退回，须重新设计",
    missionId, { buildHash, round, sameCauseStreak });
  return { receipt, redesignRequired, sameCauseStreak };
}

const blocked = (error: string) => ({ ok: false as const, reason: "mission_not_ready" as const, error });

export function verifyQaGate(l: Ledger, missionId: MissionId, options: QaGateOptions) {
  try {
    const root = mission(l, missionId);
    // Host-only context; never inferred from task titles, role descriptions or receipt evidence.
    if (options.isQaTask === true) return { ok: true as const };
    if (!hash(options.expectedBuildHash)) return blocked("Invalid QA build hash");
    const receipt = latest(l, root, options.expectedBuildHash);
    if (!receipt || receipt.state !== "passed") return blocked("Current build has not passed QA");
    independent(l, missionId, receipt.departmentId, receipt.actorId);
    if (!validPass(parse(receipt.evidenceJson), receipt.round) || !recorded(l, root, receipt))
      return blocked("Unverified QA evidence");
    return { ok: true as const, receipt };
  } catch (error) {
    if (error instanceof CompanyError) return blocked(error.message);
    throw error;
  }
}

export function inspectQaCompletion(l: Ledger, root: Mission, requiredQaBuildHash?: string) {
  const last = find(l, "SELECT build_hash FROM qa_receipt WHERE mission_id=? AND rev=? ORDER BY rowid DESC LIMIT 1", root.id, root.rev);
  if (!last && requiredQaBuildHash === undefined) return;
  const expectedBuildHash = requiredQaBuildHash ?? (last ? str(last, "build_hash") : "");
  const result = verifyQaGate(l, root.id, { expectedBuildHash });
  if (!result.ok) return result;
}

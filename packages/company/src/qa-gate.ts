import { currentRun } from "./access.ts";
import type { RoleId, RunId, QaBuildSource, QaCompletionRequirement, QaTargetIdentity, Mission, MissionId, QaReceiptRecord, QaReceiptState } from "../../contracts/src/index.ts";
import { all, change, CompanyError, denyUnless, emit, find, input, json, num, requireThat, str, type Ledger } from "./ledger.ts";
import { effectiveOwnerSql, mission, role, taskAssignmentJoin } from "./records.ts";

type Evidence = Readonly<Record<string, unknown>>;
export type QaVerificationInput = Readonly<{
  missionId: MissionId; rev: number; buildHash: string; round: number; departmentId: string;
  codeHead?: string; bundleDigest?: string; buildSource?: QaBuildSource; qaTaskId?: string; qaRunId?: RunId;
  readonlySandboxVerified?: boolean; supersedeStale?: boolean; expectedQaRoleIds?: readonly string[];
  actorId: string; state: QaReceiptState; evidence: Evidence; failureCauseKey?: string;
}>;
export type QaGateOptions = QaCompletionRequirement & Readonly<{ isQaTask?: boolean }>;

const hash = (x: unknown) => typeof x === "string" && /^[a-f0-9._-]{8,128}$/i.test(x) && !/^0+(?:[._-]0+)*$/.test(x) && /[1-9a-f]/i.test(x);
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

function independent(l: Ledger, id: MissionId, departmentId: string, actorId: string, sandbox?: boolean, expected?: readonly string[]) {
  denyUnless((!expected || expected.includes(actorId)) && find(l, `SELECT 1 FROM roles r JOIN departments d ON d.id=r.department_id
    WHERE r.id=? AND d.id=? AND r.kind='specialist' AND r.status='active' AND d.lifecycle='active'`, actorId, departmentId),
  "Active QA specialist and department required");
  const caps = role(l, actorId as RoleId).profile.toolCaps;
  denyUnless(!caps.some(n => ["pi.write", "pi.edit", "pi.patch", "workspace.write"].includes(n)), "Read-only QA role required");
  denyUnless(sandbox === true || !caps.some(n => n === "pi.bash" || n === "pi.terminal"), "Shell-capable QA role requires verified read-only sandbox");
  const dev = "COALESCE(json_extract(t.spec_json,'$.qaVerification'),0)!=1";
  denyUnless(!find(l, `SELECT 1 FROM tasks t ${taskAssignmentJoin}
    WHERE t.mission_id=? AND ${dev} AND (t.owner_role_id=? OR ${effectiveOwnerSql}=? OR EXISTS
      (SELECT 1 FROM events e WHERE e.entity_id=t.id AND e.kind='task.reassigned' AND e.payload_json->>'roleId'=?))
    UNION ALL SELECT 1 FROM runs r LEFT JOIN tasks t ON r.target_kind='task' AND r.target_id=t.id
      WHERE r.mission_id=? AND r.role_id=? AND ${dev}
    UNION ALL SELECT 1 FROM artifacts ar JOIN runs r ON r.id=ar.run_id LEFT JOIN tasks t ON r.target_kind='task' AND r.target_id=t.id
      WHERE ar.mission_id=? AND ar.kind='deliverable' AND r.role_id=? AND ${dev} LIMIT 1`,
  id, actorId, actorId, actorId, id, actorId, id, actorId), "Author cannot self-verify delivery");
}

export function hasQaRequirement(l: Ledger, id: MissionId) {
  return !!find(l, `SELECT 1 FROM qa_receipt WHERE mission_id=? UNION ALL SELECT 1 FROM tasks WHERE mission_id=?
    AND json_extract(spec_json,'$.qaVerification')=1 LIMIT 1`, id, id);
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
  const row = find(l, `SELECT payload_json FROM events WHERE mission_id=? AND entity_rev=? AND kind='mission.qa_verification'
    AND payload_json->>'buildHash'=? AND payload_json->>'round'=? AND payload_json->>'state'=?
    AND payload_json->>'actorId'=? AND payload_json->>'departmentId'=? LIMIT 1`, root.id, root.rev,
  receipt.buildHash, receipt.round, receipt.state, receipt.actorId, receipt.departmentId);
  return row && parse(str(row, "payload_json"));
}

function streak(l: Ledger, root: Mission, receipt: QaReceiptRecord) {
  if (receipt.state !== "rejected") return 0;
  const key = parse(receipt.evidenceJson).failureCauseKey;
  let count = 1;
  for (const row of all(l, `SELECT payload_json FROM events WHERE mission_id=? AND entity_rev=? AND kind='mission.qa_verification'
      AND payload_json->>'state' IN ('passed','rejected') ORDER BY rowid DESC`, root.id, root.rev)) {
    const e = parse(str(row, "payload_json"));
    if (e.state !== "rejected" || e.failureCauseKey !== key) break;
    count++;
  }
  return count;
}

export function recordQaVerification(l: Ledger, x: QaVerificationInput) {
  input(hash(x.buildHash) && Number.isSafeInteger(x.round) && x.round > 0 && text(x.actorId) && text(x.departmentId) &&
    ["pending", "testing", "passed", "rejected"].includes(x.state), "Invalid QA verification");
  const root = mission(l, x.missionId);
  requireThat(root.rev === x.rev && root.controlState === "active", "Mission changed or inactive");
  independent(l, root.id, x.departmentId, x.actorId, x.readonlySandboxVerified, x.expectedQaRoleIds);
  const previous = latest(l, root, x.buildHash);
  const { missionId, rev, buildHash, round, departmentId, actorId, state } = x;
  const evidenceJson = encode(x);
  const receipt: QaReceiptRecord = { missionId, rev, buildHash, round, departmentId, actorId, state, evidenceJson };
  const prior = previous && recorded(l, root, previous);
  const same = prior && prior.codeHead === x.codeHead && prior.bundleDigest === x.bundleDigest && prior.buildSource === x.buildSource &&
    prior.qaTaskId === x.qaTaskId && prior.qaRunId === x.qaRunId && previous?.actorId === actorId && previous.departmentId === departmentId;
  if (state === "passed" && find(l, "SELECT 1 FROM qa_receipt WHERE mission_id=? AND rev=? AND state='rejected'", missionId, rev))
    input(parse(evidenceJson).retestVerified === true, "Retest required");
  if (state === "pending") {
    requireThat(round === (previous?.round ?? 0) + 1, "Invalid QA round");
    if (previous && (previous.state === "pending" || previous.state === "testing")) {
      requireThat(prior && x.supersedeStale === true && !same && (x.qaRunId || prior.codeHead !== x.codeHead ||
        prior.bundleDigest !== x.bundleDigest || prior.buildSource !== x.buildSource || !find(l, "SELECT 1 FROM roles WHERE id=? AND status='active'", previous.actorId)), "Invalid QA round");
      emit(l, "mission", missionId, rev, "mission.qa_superseded", "旧验收轮已失效", missionId, { buildHash, round: previous.round, nextRound: round });
    }
    change(l, `INSERT INTO qa_receipt VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      missionId, rev, buildHash, round, departmentId, actorId, state, evidenceJson);
  } else {
    const from = state === "testing" ? "pending" : "testing";
    requireThat(previous?.round === round && previous.state === from && same, "Invalid QA transition");
    change(l, `UPDATE qa_receipt SET state=?,evidence_json=? WHERE mission_id=? AND rev=? AND build_hash=?
      AND round=? AND department_id=? AND actor_id=? AND state=?`,
    state, evidenceJson, missionId, rev, buildHash, round, departmentId, actorId, from);
  }
  const sameCauseStreak = streak(l, root, receipt);
  const redesignRequired = sameCauseStreak >= 2;
  emit(l, "mission", missionId, rev, "mission.qa_verification", "已更新验收状态", missionId,
    { buildHash, round, departmentId, actorId, state, ...(x.codeHead ? { codeHead: x.codeHead } : {}), ...(x.buildSource ? { buildSource: x.buildSource } : {}), ...(x.bundleDigest ? { bundleDigest: x.bundleDigest } : {}),
      ...(x.qaTaskId ? { qaTaskId: x.qaTaskId } : {}), ...(x.qaRunId ? { qaRunId: x.qaRunId } : {}), readonlySandboxVerified: x.readonlySandboxVerified === true,
      ...(state === "rejected" ? { failureCauseKey: cause(x.failureCauseKey) } : {}) });
  if (redesignRequired) emit(l, "mission", missionId, rev, "mission.qa_redesign_required", "连续同因退回，须重新设计",
    missionId, { buildHash, round, sameCauseStreak });
  return { receipt, redesignRequired, sameCauseStreak };
}

export function recordQaVerificationForRun(l: Ledger, runId: RunId, x: QaTargetIdentity & Pick<QaVerificationInput,
    "state" | "evidence" | "failureCauseKey" | "supersedeStale" | "expectedQaRoleIds" | "readonlySandboxVerified">) {
  const { owner, task, root } = currentRun(l, runId);
  denyUnless(root && task?.depth === 2 && task.spec.qaVerification && owner.kind === "specialist" && x.readonlySandboxVerified === true,
    "Verified QA run required");
  const round = (latest(l, root, x.buildHash)?.round ?? 0) + (x.state === "pending" ? 1 : 0);
  return recordQaVerification(l, { ...x, missionId: root.id, rev: root.rev, departmentId: task.departmentId,
    actorId: owner.id, qaTaskId: task.id, qaRunId: runId, round });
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
    const e = recorded(l, root, receipt);
    independent(l, missionId, receipt.departmentId, receipt.actorId, e?.readonlySandboxVerified === true, options.expectedQaRoleIds);
    if ((options.expectedCodeHead !== undefined && e?.codeHead !== options.expectedCodeHead) ||
        (options.expectedBundleDigest !== undefined && e?.bundleDigest !== options.expectedBundleDigest) ||
        (options.expectedBuildSource !== undefined && e?.buildSource !== options.expectedBuildSource)) return blocked("QA target changed");
    if (options.expectedCodeHead !== undefined && (!e?.readonlySandboxVerified || !text(e.qaTaskId) ||
        !find(l, `SELECT 1 FROM tasks t ${taskAssignmentJoin} WHERE t.id=? AND t.mission_id=? AND ${effectiveOwnerSql}=?
          AND t.state!='cancelled' AND json_extract(t.spec_json,'$.qaVerification')=1`, e.qaTaskId, missionId, receipt.actorId)))
      return blocked("QA task no longer valid");
    if (!validPass(parse(receipt.evidenceJson), receipt.round) || !recorded(l, root, receipt))
      return blocked("Unverified QA evidence");
    return { ok: true as const, receipt };
  } catch (error) {
    if (error instanceof CompanyError) return blocked(error.message);
    throw error;
  }
}

export function inspectQaCompletion(l: Ledger, root: Mission, requiredQaBuildHash?: string | import("../../contracts/src/index.ts").QaCompletionRequirement) {
  const last = find(l, "SELECT build_hash FROM qa_receipt WHERE mission_id=? AND rev=? ORDER BY rowid DESC LIMIT 1", root.id, root.rev);
  if (!last && requiredQaBuildHash === undefined && !hasQaRequirement(l, root.id)) return;
  const expectedBuildHash = requiredQaBuildHash ?? (last ? str(last, "build_hash") : "");
  const result = verifyQaGate(l, root.id, typeof expectedBuildHash === "string" ? { expectedBuildHash } : expectedBuildHash);
  if (!result.ok) return result;
}

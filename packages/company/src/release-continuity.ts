import { DatabaseSync } from "node:sqlite";
import type { MissionId, RunId, TaskId } from "../../contracts/src/index.ts";
import { isValidUpdateTxId, type ReleaseRecoveryPlanItem } from "../../contracts/src/system-lifecycle.ts";
import { guardConfirmedEffects, recoveryEvidence } from "./control.ts";
import { cancelRunCards } from "./approvals.ts";
import { clearHeartbeat } from "./incidents.ts";
import { all, change, digest, emit, find, input, json, now, num, one, optional, read, requireThat, str,
  write, type Ledger, type Row } from "./ledger.ts";
import { verifyCurrentSchema } from "./migrations.ts";
import { missionSupplementState } from "./outputs.ts";
import { mission, runRow } from "./records.ts";
import { settleInterruptedTool } from "./tools.ts";

type Options = Readonly<{
  oldBuild: string; newBuild: string; deadline: number;
  runs?: Readonly<Record<string, { worktreePath: string | null; sessionId: string | null }>>;
}>;
type Outcome = "committed" | "restored" | "aborted";
type Seal = Readonly<{ instanceId: string; expectedCheckpointCount: number; sealedManifestHash: string;
  recoveryPlan: readonly ReleaseRecoveryPlanItem[] }>;

const live = `SELECT r.*,m.epoch AS current_epoch,m.source_message_id,
  CASE WHEN r.task_id IS NULL THEN m.rev ELSE t.rev END AS current_rev,t.state AS task_state
  FROM runs r JOIN missions m ON m.id=r.mission_id LEFT JOIN tasks t ON t.id=r.task_id
  WHERE m.control_state='active' AND r.target_kind IN ('task','mission')
    AND r.state IN ('queued','running','waiting_approval')`;

function safe(db: DatabaseSync) {
  requireThat(!db.prepare(`SELECT 1 FROM runs WHERE json_array_length(pending_unknown_effects_json)>0
    UNION ALL SELECT 1 FROM incidents WHERE kind='unknown_effects' AND state!='resolved'
    UNION ALL SELECT 1 FROM effect_receipt WHERE state IN ('unknown','sent') LIMIT 1`).get(), "unknown_effects");
}

function validateTarget(row: Row) {
  requireThat(row.mission_epoch === row.current_epoch && row.target_rev === row.current_rev &&
    (row.task_id === null || (row.state === "queued" ? ["queued", "failed", "returned"].includes(String(row.task_state))
      : row.task_state === "running")), "stale_release_target");
}

function checkpoint(l: Ledger, txId: string, row: Row, options: Options) {
  validateTarget(row);
  const r = runRow(row), target = str(row, "target_id"), epoch = num(row, "mission_epoch");
  const root = mission(l, str(row, "mission_id"));
  const evidence = recoveryEvidence(l, r, [], true);
  requireThat(!evidence.effects.length, "unknown_effects");
  const metadata = options.runs?.[r.id];
  const originIds = [...new Set(all(l, `SELECT origin_id FROM origin_link WHERE
    (target_kind='task' AND target_id=?) OR (target_kind='mission' AND target_id=?) OR
    (target_kind='chat_message' AND target_id=?) ORDER BY seq,origin_id`, target, root.id, root.sourceMessageId)
    .map(x => str(x, "origin_id")))];
  const pendingApprovals = all(l, "SELECT id FROM approvals WHERE run_id=? AND state='pending' ORDER BY id", r.id)
    .map(x => str(x, "id"));
  requireThat(pendingApprovals.length === Number(row.state === "waiting_approval"), "approval_mismatch");
  const receipts = all(l, `SELECT action_key,request_hash,result_ref FROM effect_receipt
    WHERE target_id=? AND epoch=? AND state='confirmed' ORDER BY action_key`, target, epoch);
  const head = find(l, "SELECT epoch,seq,rev FROM progress WHERE target_id=? ORDER BY epoch DESC,seq DESC LIMIT 1", target);
  requireThat(!head || num(head, "epoch") <= epoch, "stale_release_target");
  const seq = head?.epoch === epoch ? num(head, "seq") + 1 : 1;
  const progressRev = head ? num(head, "rev") + 1 : 1;
  const through = missionSupplementState(l, root)?.consumedByTarget[target] ?? 0;
  const queuedInputs = num(one(l, `SELECT count(*) n FROM events WHERE kind='mission.supplement' AND mission_id=?
    AND seq>? AND json_extract(payload_json,'$.epoch')=? AND json_extract(payload_json,'$.revision')=?`,
  root.id, through, epoch, root.rev), "n");
  const item: ReleaseRecoveryPlanItem = {
    targetKind: str(row, "target_kind"), missionId: root.id, taskId: optional<TaskId>(row, "task_id"), runId: r.id,
    epoch, seq, rev: r.targetRev, previousRunState: str(row, "state"), worktreePath: metadata?.worktreePath ?? null,
    sessionId: metadata ? metadata.sessionId : r.execSessionId, originId: originIds[0] ?? null,
    pendingApprovals: pendingApprovals.length, queuedInputs, unknownEffects: 0,
    confirmedEffects: evidence.confirmed.length + receipts.length, requiredToolsReady: true,
  };
  const body = json({ version: 1, kind: "release", txId, ...item, originIds, approvalIds: pendingApprovals,
    confirmedTools: evidence.confirmed, receipts, checkpoint: r.checkpoint });
  const hash = digest(body);
  change(l, "INSERT INTO progress VALUES(?,?,?,?,?,?,?)", target, epoch, seq, r.id, progressRev, body, hash);
  clearHeartbeat(l, r.id);
  emit(l, "run", r.id, r.attempt, "run.release_sealed", "已保存更新前进度", root.id, { txId, seq, hash });
  return { item, progressRev, hash };
}

/** The manifest authenticates the ordered set of progress heads, not just the number of active projects. */
function verifySeal(db: DatabaseSync, txId: string, instanceId: string): Seal {
  const attempt = db.prepare("SELECT * FROM release_attempt WHERE id=? AND phase='sealed' AND rev=1").get(txId);
  requireThat(attempt, "release_not_sealed");
  const barrier = str(attempt, "barrier_json"), sealedManifestHash = str(attempt, "manifest_hash");
  requireThat(digest(barrier) === sealedManifestHash, "release_manifest_mismatch");
  const stored = db.prepare(`SELECT p.* FROM progress p WHERE json_valid(checkpoint_json)
    AND json_extract(checkpoint_json,'$.kind')='release' AND json_extract(checkpoint_json,'$.txId')=? ORDER BY rowid`).all(txId);
  const rows = db.prepare(live + " ORDER BY r.rowid").all();
  requireThat(stored.length === rows.length, "release_count_mismatch");
  const entries = stored.map((p, index) => {
    const row = rows[index]!;
    validateTarget(row);
    const body = str(p, "checkpoint_json"), hash = digest(body);
    const cp = JSON.parse(body) as ReleaseRecoveryPlanItem & { approvalIds: string[] };
    const { targetKind, missionId, taskId, runId, epoch, seq, rev, previousRunState, worktreePath, sessionId,
      originId, pendingApprovals, queuedInputs, unknownEffects, confirmedEffects, requiredToolsReady } = cp;
    requireThat(p.digest === hash && p.target_id === row.target_id && p.run_id === row.id && p.epoch === epoch &&
      p.seq === seq && missionId === row.mission_id && taskId === row.task_id && targetKind === row.target_kind &&
      runId === row.id && epoch === row.mission_epoch && rev === row.target_rev && previousRunState === row.state &&
      unknownEffects === 0 && !db.prepare(`SELECT 1 FROM progress WHERE target_id=? AND (epoch,seq)>(?,?)`).get(
        str(row, "target_id"), epoch, seq), "release_checkpoint_mismatch");
    const cards = db.prepare("SELECT id FROM approvals WHERE run_id=? AND state='pending' ORDER BY id").all(runId);
    requireThat(cards.length === pendingApprovals && json(cards.map(c => c.id)) === json(cp.approvalIds), "approval_mismatch");
    const item = { targetKind, missionId, taskId, runId, epoch, seq, rev, previousRunState, worktreePath, sessionId,
      originId, pendingApprovals, queuedInputs, unknownEffects, confirmedEffects, requiredToolsReady };
    return { item, progressRev: num(p, "rev"), hash };
  });
  const expectedCheckpointCount = entries.length;
  requireThat(barrier === json({ version: 1, txId, instanceId, oldBuild: attempt.old_build, newBuild: attempt.new_build,
    deadline: attempt.deadline, expectedCheckpointCount, entries }), "release_manifest_mismatch");
  safe(db);
  return { instanceId, expectedCheckpointCount, sealedManifestHash, recoveryPlan: entries.map(e => e.item) };
}

export function readReleaseRecoveryPlanReadOnly(dbFile: string, txId: string): Seal {
  const db = new DatabaseSync(dbFile, { readOnly: true, allowExtension: false, timeout: 2_000 });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    return verifySeal(db, txId, verifyCurrentSchema(db));
  } finally { db.close(); }
}

function instance(l: Ledger) { return str(one(l, "SELECT instance FROM installation WHERE singleton=1"), "instance"); }
function pending(l: Ledger) {
  return all(l, "SELECT id FROM release_attempt WHERE phase='sealed' ORDER BY rowid").map(row => str(row, "id"));
}

function seal(l: Ledger, txId: string, options: Options): Seal {
  input(isValidUpdateTxId(txId) && options.oldBuild.trim() && options.newBuild.trim() && Number.isSafeInteger(options.deadline));
  const instanceId = instance(l);
  const existing = find(l, "SELECT * FROM release_attempt WHERE id=?", txId);
  if (existing) {
    requireThat(existing.old_build === options.oldBuild && existing.new_build === options.newBuild &&
      existing.deadline === options.deadline, "release_identity_changed");
    return verifySeal(l.db, txId, instanceId);
  }
  requireThat(!pending(l).length, "release_already_sealed");
  requireThat(options.deadline > now(l), "release_timeout");
  safe(l.db);
  requireThat(!find(l, "SELECT 1 FROM runs WHERE state='draining' OR (target_kind='chat' AND state IN ('running','waiting_approval'))"),
    "release_not_drained");
  const entries = all(l, live + " ORDER BY r.rowid").map(row => checkpoint(l, txId, row, options));
  const { oldBuild, newBuild, deadline } = options, expectedCheckpointCount = entries.length;
  const barrier = json({ version: 1, txId, instanceId, oldBuild, newBuild, deadline, expectedCheckpointCount, entries });
  const sealedManifestHash = digest(barrier);
  change(l, "INSERT INTO release_attempt VALUES(?,?,?,'sealed',?,?,?,1)", txId, oldBuild, newBuild, sealedManifestHash, barrier, deadline);
  requireThat(deadline > now(l), "release_timeout");
  return { instanceId, expectedCheckpointCount, sealedManifestHash, recoveryPlan: entries.map(e => e.item) };
}

function requeue(l: Ledger, runIds: readonly RunId[]) {
  let count = 0;
  for (const id of new Set(runIds)) {
    const row = find(l, live + " AND r.id=? AND r.state='running'", id);
    if (!row) continue;
    validateTarget(row);
    const r = runRow(row), evidence = recoveryEvidence(l, r, [], true);
    if (evidence.effects.length || find(l, `SELECT 1 FROM effect_receipt WHERE target_id=? AND state IN ('sent','unknown')`,
      str(row, "target_id"))) continue;
    guardConfirmedEffects(l, r, evidence.confirmed);
    // The original executor no longer exists. Never lend its unused authorization to a new invocation.
    cancelRunCards(l, id, "approval_action_ended");
    settleInterruptedTool(l, id);
    clearHeartbeat(l, id);
    if (r.target.kind === "task") change(l, "UPDATE tasks SET state='queued' WHERE id=? AND rev=? AND state='running'",
      r.target.taskId, r.targetRev);
    change(l, "UPDATE runs SET state='queued' WHERE id=? AND state='running' AND mission_epoch=? AND target_rev=?",
      id, r.missionEpoch, r.targetRev);
    emit(l, "run", id, r.attempt, "run.release_requeued", "更新后继续原任务", r.missionId);
    count++;
  }
  return count;
}

function resume(l: Ledger, txId: string, outcome: Outcome, reason?: string) {
  input(["committed", "restored", "aborted"].includes(outcome));
  const attempt = one(l, "SELECT * FROM release_attempt WHERE id=?", txId);
  const phase = outcome === "committed" ? "committed" : outcome === "aborted" ? "aborted" : "restored";
  if (attempt.phase === phase && (attempt.rev === 2 || attempt.rev === 3)) {
    const result = JSON.parse(str(attempt, "barrier_json")) as { resumedMissions: number; preservedApprovals: number };
    return { alreadyApplied: true, resumedMissions: result.resumedMissions, preservedApprovals: result.preservedApprovals };
  }
  const { recoveryPlan } = verifySeal(l.db, txId, instance(l));
  const running: RunId[] = [];
  let preservedApprovals = 0;
  const roots = new Set<MissionId>();
  for (const item of recoveryPlan) {
    const r = runRow(one(l, "SELECT * FROM runs WHERE id=?", item.runId));
    if (item.previousRunState === "running") running.push(item.runId);
    else {
      const evidence = recoveryEvidence(l, r, [], true);
      requireThat(!evidence.effects.length, "unknown_effects");
      guardConfirmedEffects(l, r, evidence.confirmed);
    }
    roots.add(item.missionId);
    preservedApprovals += item.pendingApprovals;
  }
  requireThat(requeue(l, running) === running.length, "unknown_effects");
  const resumedMissions = roots.size;
  for (const id of roots) emit(l, "mission", id, mission(l, id).rev, "mission.release_resumed", "已接续更新前的项目", id,
    { txId, outcome, preservedApprovals });
  const result = json({ ...JSON.parse(str(attempt, "barrier_json")), outcome, reason, resumedMissions, preservedApprovals });
  change(l, "UPDATE release_attempt SET phase=?,barrier_json=?,rev=rev+1 WHERE id=? AND phase='sealed' AND rev=1",
    phase, result, txId);
  return { alreadyApplied: false, resumedMissions, preservedApprovals };
}

/** Bypass ordinary per-command card expiry until the sealed state has been verified and handed back. */
export function releaseContinuity(l: Ledger) {
  return {
    checkReleaseEffects: () => read(l, () => {
      safe(l.db);
      for (const row of all(l, live)) requireThat(!recoveryEvidence(l, runRow(row), [], true).effects.length, "unknown_effects");
    }),
    sealForRelease: (txId: string, options: Options) => write(l, () => seal(l, txId, options)),
    finishReleaseRecovery: (txId: string) => write(l, () => {
      change(l, `UPDATE release_attempt SET rev=3 WHERE id=? AND rev=2 AND phase IN ('committed','restored')`, txId);
    }),
    latestReleaseRecovery: () => read(l, () => {
      const row = find(l, "SELECT id,phase,rev FROM release_attempt WHERE json_valid(barrier_json) AND json_extract(barrier_json,'$.txId')=id ORDER BY rowid DESC LIMIT 1");
      return row?.rev === 2 && (row.phase === "committed" || row.phase === "restored") ? str(row, "id") : null;
    }),
    pendingReleaseIds: () => read(l, () => pending(l)),
    resumeFromReleaseSeal: (txId: string, outcome: Outcome) => write(l, () => resume(l, txId, outcome)),
    abortReleaseSeal: (txId: string, reason: string) => write(l, () => resume(l, txId, "aborted", reason)),
    requeueReleaseRuns: (runIds: readonly RunId[]) => write(l, () => {
      requireThat(!pending(l).length, "release_already_sealed");
      return requeue(l, runIds);
    }),
  };
}

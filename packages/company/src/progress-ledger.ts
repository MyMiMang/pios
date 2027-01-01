import type {
  CommitStepInput, DefectRecord, EffectReceiptRecord, EffectReceiptState, OriginInput, OriginLinkRecord, OriginRecord,
  ProgressCheckpointRecord, QaReceiptRecord, ReleaseAttemptRecord, WatchStateRecord,
} from "../../contracts/src/continuity.ts";
import { all, change, execute, find, id, input, now, num, read, requireThat, str, write, type Ledger, type Row } from "./ledger.ts";

function text(value: string, max = 4096, empty = false) {
  input(typeof value === "string" && value.length <= max && (empty || value.trim().length > 0)
    && !value.includes("\0") && !/[\uD800-\uDFFF]/u.test(value), "Invalid ledger string");
  return value;
}
function integer(value: number, min = 0) {
  input(Number.isSafeInteger(value) && value >= min, "Invalid ledger integer");
  return value;
}
function structured(value: string, array = false) {
  text(value, 1024 * 1024);
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { input(false, "Malformed JSON"); }
  input(parsed !== null && typeof parsed === "object" && Array.isArray(parsed) === array, "Invalid JSON shape");
  if ("version" in parsed) input(parsed.version === 1, "Unsupported payload version");
  return value;
}
function cas(previous: { rev: number } | undefined, expected: number, rev: number) {
  requireThat((previous?.rev ?? 0) === integer(expected) && integer(rev, 1) === expected + 1,
    "Stale ledger revision", "stale_version");
}
function origin(r: Row): OriginRecord {
  return { id: str(r,"id"), channel: str(r,"channel"), peerScope: str(r,"peer_scope"), inboundId: str(r,"inbound_id"),
    rawRef: str(r,"raw_ref"), rawHash: str(r,"raw_hash"), attachmentsJson: str(r,"attachments_json"), createdAt: num(r,"created_at") };
}
function progress(r: Row): ProgressCheckpointRecord {
  return { targetId: str(r,"target_id"), epoch: num(r,"epoch"), seq: num(r,"seq"), runId: str(r,"run_id"), rev: num(r,"rev"),
    checkpointJson: str(r,"checkpoint_json"), digest: str(r,"digest") };
}
function defect(r: Row): DefectRecord {
  return { fp: str(r,"fp"), state: str(r,"state"), count: num(r,"count"), firstAt: num(r,"first_at"), lastAt: num(r,"last_at"),
    nextAt: num(r,"next_at"), evidenceRef: str(r,"evidence_ref"), missionId: r.mission_id === null ? null : str(r,"mission_id"), rev: num(r,"rev") };
}
function qa(r: Row): QaReceiptRecord {
  return { missionId: str(r,"mission_id"), rev: num(r,"rev"), buildHash: str(r,"build_hash"), round: num(r,"round"),
    departmentId: str(r,"department_id"), actorId: str(r,"actor_id"), state: str(r,"state"), evidenceJson: str(r,"evidence_json") };
}

function effectRow(r: Row): EffectReceiptRecord {
  return {
    actionKey: str(r, "action_key"), targetId: str(r, "target_id"), epoch: num(r, "epoch"),
    state: str<EffectReceiptState>(r, "state"), requestHash: str(r, "request_hash"),
    resultRef: r.result_ref === null ? null : str(r, "result_ref"), updatedAt: num(r, "updated_at"),
  };
}

/** Copy all persisted origin_link rows from one target to another within the caller's write transaction. */
export function inheritOriginLinks(
  l: Ledger,
  fromKind: string,
  fromTarget: string,
  toKind: string,
  toTarget: string,
): number {
  const rows = all(l, "SELECT seq, origin_id FROM origin_link WHERE target_kind=? AND target_id=? ORDER BY seq",
    text(fromKind), text(fromTarget));
  for (const row of rows) {
    execute(l, "INSERT INTO origin_link VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
      text(toKind), text(toTarget), num(row, "seq"), str(row, "origin_id"));
  }
  return rows.length;
}

export function progressLedger(l: Ledger) {
  function latest(target: string) {
    const row = find(l, "SELECT * FROM progress WHERE target_id=? ORDER BY epoch DESC,seq DESC LIMIT 1", text(target));
    return row && progress(row);
  }
  function receipt(key: string): EffectReceiptRecord | undefined {
    const r = find(l, "SELECT * FROM effect_receipt WHERE action_key=?", text(key));
    return r && { actionKey: key, targetId: str(r,"target_id"), epoch: num(r,"epoch"), state: str(r,"state"),
      requestHash: str(r,"request_hash"), resultRef: r.result_ref === null ? null : str(r,"result_ref"), updatedAt: num(r,"updated_at") };
  }
  function effect(x: EffectReceiptRecord) {
    const old = receipt(x.actionKey);
    text(x.targetId); integer(x.epoch, 1); text(x.requestHash); integer(x.updatedAt);
    if (x.resultRef !== null) text(x.resultRef);
    if (old) {
      requireThat(old.targetId === x.targetId && old.epoch === x.epoch && old.requestHash === x.requestHash,
        "Action identity changed");
      if (old.state === x.state && old.resultRef === x.resultRef) return old;
      requireThat(x.updatedAt >= old.updatedAt && (
        (old.state === "planned" && x.state === "sent") ||
        (old.state === "sent" && (x.state === "confirmed" || x.state === "unknown")) ||
        (old.state === "unknown" && x.state === "confirmed")), "Invalid effect transition");
    } else requireThat(x.state === "planned", "Missing action plan");
    if (!old || x.state === "sent") {
      const head = latest(x.targetId);
      requireThat(!head || head.epoch === x.epoch, "Expired effect epoch", "stale_version");
    }
    change(l, `INSERT INTO effect_receipt VALUES(?,?,?,?,?,?,?) ON CONFLICT(action_key) DO UPDATE SET
      state=excluded.state,result_ref=excluded.result_ref,updated_at=excluded.updated_at`,
      x.actionKey, x.targetId, x.epoch, x.state, x.requestHash, x.resultRef, x.updatedAt);
    return receipt(x.actionKey)!;
  }
  function release(key: string): ReleaseAttemptRecord | undefined {
    const r = find(l, "SELECT * FROM release_attempt WHERE id=?", text(key));
    return r && { id: key, oldBuild: str(r,"old_build"), newBuild: str(r,"new_build"), phase: str(r,"phase"),
      manifestHash: str(r,"manifest_hash"), barrierJson: str(r,"barrier_json"), deadline: num(r,"deadline"), rev: num(r,"rev") };
  }
  function watch(scope: string): WatchStateRecord | undefined {
    const r = find(l, "SELECT * FROM watch_state WHERE scope=?", text(scope));
    return r && { scope, cursor: str(r,"cursor"), failures: num(r,"failures"), nextAt: num(r,"next_at"),
      leaseUntil: num(r,"lease_until"), rev: num(r,"rev") };
  }
  function saveWatch(x: WatchStateRecord, expectedRev: number) {
    cas(watch(x.scope), expectedRev, x.rev);
    change(l, `INSERT INTO watch_state VALUES(?,?,?,?,?,?) ON CONFLICT(scope) DO UPDATE SET
      cursor=excluded.cursor,failures=excluded.failures,next_at=excluded.next_at,lease_until=excluded.lease_until,rev=excluded.rev`,
      x.scope, text(x.cursor, 65536, true), integer(x.failures), integer(x.nextAt), integer(x.leaseUntil), x.rev);
    return watch(x.scope)!;
  }
  function lookup(fp: string) {
    const row = find(l, "SELECT * FROM defect WHERE fp=?", text(fp));
    return row && defect(row);
  }
  return {
    recordOrigin: (x: OriginInput) => write(l, () => {
      const r = find(l, "SELECT * FROM origin WHERE channel=? AND peer_scope=? AND inbound_id=?",
        text(x.channel), text(x.peerScope), text(x.inboundId));
      text(x.rawRef); text(x.rawHash); structured(x.attachmentsJson, true);
      if (r) {
        const old = origin(r);
        requireThat(old.rawHash === x.rawHash && old.attachmentsJson === x.attachmentsJson, "Inbound content changed");
        return old;
      }
      const key = id<"origin">(), at = now(l);
      change(l, "INSERT INTO origin VALUES(?,?,?,?,?,?,?,?)", key, x.channel, x.peerScope, x.inboundId,
        x.rawRef, x.rawHash, x.attachmentsJson, at);
      return origin(find(l, "SELECT * FROM origin WHERE id=?", key)!);
    }),
    getOrigin: (key: string) => read(l, () => {
      const r = find(l, "SELECT * FROM origin WHERE id=?", text(key));
      return r && origin(r);
    }),
    findOrigin: (channel: string, peerScope: string, inboundId: string) => read(l, () => {
      const r = find(l, "SELECT * FROM origin WHERE channel=? AND peer_scope=? AND inbound_id=?",
        text(channel), text(peerScope), text(inboundId));
      return r && origin(r);
    }),
    linkOrigin: (x: OriginLinkRecord) => write(l, () => {
      requireThat(find(l, "SELECT id FROM origin WHERE id=?", text(x.originId)), "Missing origin");
      change(l, "INSERT INTO origin_link VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
        text(x.targetKind), text(x.targetId), integer(x.seq, 1), x.originId);
      // Inbound channels attach their origin only after submitMessage has committed the automatic handoff.
      if (x.targetKind === "chat_message") {
        const child = find(l, "SELECT id FROM inbox_messages WHERE client_id=? AND reply_to_id=?",
          `brain-escalate-auto-${x.targetId}`, x.targetId);
        if (child) inheritOriginLinks(l, "chat_message", x.targetId, "chat_message", str(child, "id"));
      }
    }),
    listOriginsForTarget: (kind: string, target: string) => read(l, () => all(l, `SELECT o.*,b.seq FROM origin_link b
      JOIN origin o ON o.id=b.origin_id WHERE b.target_kind=? AND b.target_id=? ORDER BY b.seq`, text(kind), text(target))
      .map(r => ({ ...origin(r), seq: num(r, "seq") }))),
    listLinksForOrigin: (originId: string) => read(l, () => all(l, `SELECT target_kind, target_id, seq, origin_id
      FROM origin_link WHERE origin_id=? ORDER BY seq, target_kind, target_id`, text(originId))
      .map((r): OriginLinkRecord => ({
        targetKind: str(r, "target_kind"), targetId: str(r, "target_id"), seq: num(r, "seq"), originId: str(r, "origin_id"),
      }))),
    listOriginLinksByKind: (kind: string, limit = 500) => read(l, () => all(l, `SELECT b.target_kind, b.target_id, b.seq, o.*
      FROM origin_link b JOIN origin o ON o.id=b.origin_id WHERE b.target_kind=?
      ORDER BY o.created_at DESC, b.seq LIMIT ?`, text(kind), integer(limit, 1))
      .map(r => ({
        targetKind: str(r, "target_kind"), targetId: str(r, "target_id"), seq: num(r, "seq"),
        originId: str(r, "id"), origin: origin(r),
      }))),
    commitStep: (x: CommitStepInput) => write(l, () => {
      const old = latest(x.targetId);
      cas(old, x.expectedRev, x.rev);
      requireThat(integer(x.expectedEpoch) === (old?.epoch ?? 0) && integer(x.prevSeq) === (old?.seq ?? 0),
        "Stale progress head", "stale_version");
      integer(x.epoch, 1); integer(x.seq, 1);
      requireThat(x.epoch === x.expectedEpoch ? x.seq === x.prevSeq + 1 && x.runId === old?.runId
        : x.epoch === x.expectedEpoch + 1 && x.seq === 1, "Invalid step order");
      change(l, "INSERT INTO progress VALUES(?,?,?,?,?,?,?)", x.targetId, x.epoch, x.seq, text(x.runId), x.rev,
        structured(x.checkpointJson), text(x.digest));
      if (x.effect !== undefined) {
        requireThat(x.effect.targetId === x.targetId && x.effect.epoch === x.epoch, "Wrong action scope");
        effect(x.effect);
      }
      if (x.watch !== undefined) saveWatch(x.watch, x.watch.expectedRev);
      return latest(x.targetId)!;
    }),
    getLatestProgress: (target: string) => read(l, () => latest(target)),
    listProgress: (target: string) => read(l, () => all(l,
      "SELECT * FROM progress WHERE target_id=? ORDER BY epoch,seq", text(target)).map(progress)),
    upsertEffectReceipt: (x: EffectReceiptRecord) => write(l, () => effect(x)),
    getEffectReceipt: (key: string) => read(l, () => receipt(key)),
    listEffectReceipts: (filter: Readonly<{ targetId?: string; state?: EffectReceiptState; actionPrefix?: string }> = {}) => read(l, () => {
      const clauses: string[] = [];
      const params: Array<string | number> = [];
      if (filter.targetId !== undefined) { clauses.push("target_id=?"); params.push(text(filter.targetId)); }
      if (filter.state !== undefined) { clauses.push("state=?"); params.push(text(filter.state, 32)); }
      if (filter.actionPrefix !== undefined) {
        const prefix = text(filter.actionPrefix);
        clauses.push("substr(action_key, 1, ?)=?");
        params.push(prefix.length, prefix);
      }
      const sql = `SELECT * FROM effect_receipt${clauses.length ? " WHERE " + clauses.join(" AND ") : ""} ORDER BY updated_at, action_key`;
      return all(l, sql, ...params).map(effectRow);
    }),
    upsertReleaseAttempt: (x: ReleaseAttemptRecord, expectedRev: number) => write(l, () => {
      const old = release(x.id);
      cas(old, expectedRev, x.rev);
      requireThat(!old || (old.oldBuild === x.oldBuild && old.newBuild === x.newBuild && old.manifestHash === x.manifestHash),
        "Changed release identity");
      change(l, `INSERT INTO release_attempt VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        phase=excluded.phase,barrier_json=excluded.barrier_json,deadline=excluded.deadline,rev=excluded.rev`,
        x.id, text(x.oldBuild), text(x.newBuild), text(x.phase, 32), text(x.manifestHash), structured(x.barrierJson), integer(x.deadline), x.rev);
      return release(x.id)!;
    }),
    getReleaseAttempt: (key: string) => read(l, () => release(key)),
    upsertWatchState: (x: WatchStateRecord, expectedRev: number) => write(l, () => saveWatch(x, expectedRev)),
    getWatchState: (scope: string) => read(l, () => watch(scope)),
    upsertDefect: (x: Omit<DefectRecord, "count" | "firstAt" | "lastAt">, expectedRev: number) => write(l, () => {
      const old = lookup(x.fp), at = now(l);
      cas(old, expectedRev, x.rev);
      change(l, `INSERT INTO defect VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(fp) DO UPDATE SET
        state=excluded.state,count=excluded.count,last_at=excluded.last_at,next_at=excluded.next_at,
        evidence_ref=excluded.evidence_ref,mission_id=excluded.mission_id,rev=excluded.rev`,
        x.fp, text(x.state, 32), integer((old?.count ?? 0) + 1), old?.firstAt ?? at, at, integer(x.nextAt),
        text(x.evidenceRef), x.missionId === null ? null : text(x.missionId), x.rev);
      return lookup(x.fp)!;
    }),
    getDefect: (fp: string) => read(l, () => lookup(fp)),
    listDefects: () => read(l, () => all(l, "SELECT * FROM defect ORDER BY next_at,fp").map(defect)),
    recordQaReceipt: (x: QaReceiptRecord) => write(l, () => {
      change(l, "INSERT INTO qa_receipt VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
        text(x.missionId), integer(x.rev, 1), text(x.buildHash), integer(x.round, 1), text(x.departmentId),
        text(x.actorId), text(x.state, 32), structured(x.evidenceJson));
    }),
    listQaReceipts: (missionId: string) => read(l, () => all(l,
      "SELECT * FROM qa_receipt WHERE mission_id=? ORDER BY rev,build_hash,round", text(missionId)).map(qa)),
  };
}

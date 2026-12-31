export const v16Statements = [
  `CREATE TABLE origin (
    id TEXT PRIMARY KEY, channel TEXT NOT NULL, peer_scope TEXT NOT NULL, inbound_id TEXT NOT NULL,
    raw_ref TEXT NOT NULL, raw_hash TEXT NOT NULL, attachments_json TEXT NOT NULL, created_at INTEGER NOT NULL,
    UNIQUE(channel, peer_scope, inbound_id)
  ) STRICT`,
  `CREATE TABLE origin_link (
    target_kind TEXT NOT NULL, target_id TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>=1),
    origin_id TEXT NOT NULL REFERENCES origin(id), PRIMARY KEY(target_kind, target_id, seq)
  ) STRICT`,
  `CREATE TABLE progress (
    target_id TEXT NOT NULL, epoch INTEGER NOT NULL CHECK(epoch>=1), seq INTEGER NOT NULL CHECK(seq>=1),
    run_id TEXT NOT NULL, rev INTEGER NOT NULL CHECK(rev>=1), checkpoint_json TEXT NOT NULL, digest TEXT NOT NULL,
    PRIMARY KEY(target_id, epoch, seq)
  ) STRICT`,
  `CREATE TABLE effect_receipt (
    action_key TEXT PRIMARY KEY, target_id TEXT NOT NULL, epoch INTEGER NOT NULL CHECK(epoch>=1),
    state TEXT NOT NULL CHECK(state IN ('planned','sent','confirmed','unknown')),
    request_hash TEXT NOT NULL, result_ref TEXT, updated_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE release_attempt (
    id TEXT PRIMARY KEY, old_build TEXT NOT NULL, new_build TEXT NOT NULL,
    phase TEXT NOT NULL CHECK(phase IN ('staged','fencing','sealed','trial','committed','rolling_back','restored','aborted')),
    manifest_hash TEXT NOT NULL, barrier_json TEXT NOT NULL, deadline INTEGER NOT NULL, rev INTEGER NOT NULL CHECK(rev>=1)
  ) STRICT`,
  `CREATE TABLE watch_state (
    scope TEXT PRIMARY KEY, cursor TEXT NOT NULL, failures INTEGER NOT NULL CHECK(failures>=0),
    next_at INTEGER NOT NULL, lease_until INTEGER NOT NULL, rev INTEGER NOT NULL CHECK(rev>=1)
  ) STRICT`,
  `CREATE TABLE defect (
    fp TEXT PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('healthy','suspect','confirmed','filed','verifying','closed')),
    count INTEGER NOT NULL CHECK(count>=0), first_at INTEGER NOT NULL, last_at INTEGER NOT NULL,
    next_at INTEGER NOT NULL, evidence_ref TEXT NOT NULL, mission_id TEXT, rev INTEGER NOT NULL CHECK(rev>=1)
  ) STRICT`,
  `CREATE TABLE qa_receipt (
    mission_id TEXT NOT NULL, rev INTEGER NOT NULL CHECK(rev>=1), build_hash TEXT NOT NULL,
    round INTEGER NOT NULL CHECK(round>=1), department_id TEXT NOT NULL, actor_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','testing','rejected','passed')), evidence_json TEXT NOT NULL,
    PRIMARY KEY(mission_id, rev, build_hash, round)
  ) STRICT`,
  "CREATE INDEX progress_run_seq ON progress(run_id, seq)",
  "CREATE INDEX defect_state_next ON defect(state, next_at)",
  "CREATE INDEX origin_link_origin ON origin_link(origin_id)",
] as const;

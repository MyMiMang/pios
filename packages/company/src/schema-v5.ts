/** v5. No backfill from inbox messages. Keep each DDL statement byte-stable after release. */
const history = [
  `CREATE TABLE version_history (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES company(id),
    subject_id TEXT NOT NULL, rev INTEGER NOT NULL CHECK(rev>0),
    version_id TEXT NOT NULL, previous_version_id TEXT,
    operation TEXT NOT NULL CHECK(operation IN ('native','promote','revoke','trial','adopt','revert','expired','exhausted')),
    payload_json TEXT NOT NULL CHECK(json_type(payload_json)='object'),
    created_at INTEGER NOT NULL CHECK(created_at>=0),
    UNIQUE(subject_id,id), UNIQUE(subject_id,rev),
    CHECK((rev=1)=(previous_version_id IS NULL)), CHECK((operation='native')=(rev=1)),
    CHECK((operation IN ('revert','expired','exhausted'))=(version_id!=id)),
    FOREIGN KEY(subject_id,version_id) REFERENCES version_history(subject_id,id),
    FOREIGN KEY(subject_id,previous_version_id) REFERENCES version_history(subject_id,id)
  ) STRICT`,
  `CREATE TABLE version_heads (
    subject_id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES company(id),
    version_id TEXT NOT NULL, previous_version_id TEXT, rev INTEGER NOT NULL CHECK(rev>0),
    payload_json TEXT NOT NULL CHECK(json_type(payload_json)='object'),
    updated_at INTEGER NOT NULL CHECK(updated_at>=0),
    FOREIGN KEY(subject_id,rev) REFERENCES version_history(subject_id,rev),
    FOREIGN KEY(subject_id,version_id) REFERENCES version_history(subject_id,id),
    FOREIGN KEY(subject_id,previous_version_id) REFERENCES version_history(subject_id,id)
  ) STRICT`,
  "CREATE UNIQUE INDEX version_heads_version ON version_heads(version_id)",
  `CREATE TRIGGER version_step BEFORE INSERT ON version_history WHEN
    (NEW.rev>1 AND NOT EXISTS (SELECT 1 FROM version_heads WHERE subject_id=NEW.subject_id
      AND rev=NEW.rev-1 AND version_id=NEW.previous_version_id)) OR
    (NEW.id!=NEW.version_id AND NOT EXISTS (SELECT 1 FROM version_history WHERE subject_id=NEW.subject_id
      AND id=NEW.version_id AND version_id=id AND payload_json=NEW.payload_json))
    BEGIN SELECT RAISE(ABORT,'invalid history'); END`,
  ...["INSERT", "UPDATE"].map(event =>
    "CREATE TRIGGER head_" + event.toLowerCase() + " BEFORE " + event + " ON version_heads WHEN " +
    (event === "UPDATE" ? "NEW.rev!=OLD.rev+1 OR NEW.subject_id!=OLD.subject_id OR " : "NEW.rev!=1 OR ") +
    `NOT EXISTS (SELECT 1 FROM version_history h JOIN version_history original ON original.id=h.version_id
      WHERE h.subject_id=NEW.subject_id AND h.rev=NEW.rev AND h.company_id=NEW.company_id
        AND h.version_id=NEW.version_id AND h.payload_json=NEW.payload_json
        AND original.previous_version_id IS NEW.previous_version_id)
      BEGIN SELECT RAISE(ABORT,'unrecorded version change'); END`),
];

const memory = [
  `CREATE TABLE memory_entries (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES company(id),
    layer TEXT NOT NULL CHECK(layer IN ('company','private','published')),
    company_kind TEXT CHECK(company_kind IN ('rule','preference','verified')),
    department_id TEXT REFERENCES departments(id), mission_id TEXT REFERENCES missions(id),
    promotion_version_id TEXT UNIQUE REFERENCES version_history(id), source_memory_id TEXT UNIQUE REFERENCES memory_entries(id),
    origin_task_id TEXT, origin_rev INTEGER, version TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120), content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 2048),
    normalized_digest TEXT NOT NULL CHECK(length(normalized_digest)=64 AND normalized_digest NOT GLOB '*[^0-9a-f]*'),
    provenance_json TEXT NOT NULL CHECK(json_type(provenance_json)='array'),
    status TEXT NOT NULL CHECK(status IN ('draft','verified','revoked')),
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), rev INTEGER NOT NULL CHECK(rev>=1),
    created_at INTEGER NOT NULL CHECK(created_at>=0), updated_at INTEGER NOT NULL CHECK(updated_at>=created_at),
    CHECK(status='verified' OR enabled=0),
    CHECK((layer='company')=(company_kind IS NOT NULL) AND
      (layer='private')=(department_id IS NOT NULL) AND (layer='private')=(mission_id IS NOT NULL) AND
      (layer='private')=(origin_task_id IS NOT NULL) AND (layer='private')=(origin_rev IS NOT NULL) AND
      (layer='published')=(promotion_version_id IS NOT NULL) AND (layer='published')=(source_memory_id IS NOT NULL)),
    UNIQUE(origin_task_id,origin_rev),
    FOREIGN KEY(mission_id,department_id,origin_task_id) REFERENCES tasks(mission_id,department_id,id),
    FOREIGN KEY(origin_task_id,origin_rev) REFERENCES task_reviews(task_id,target_rev)
  ) STRICT`,
  "CREATE INDEX memory_partition ON memory_entries(company_id,layer,department_id,mission_id,status,enabled,updated_at)",
  "CREATE INDEX memory_text ON memory_entries(company_id,normalized_digest)",
  `CREATE TABLE memory_tombstones (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES company(id),
    layer TEXT NOT NULL CHECK(layer IN ('company','private','published')),
    department_id TEXT REFERENCES departments(id), mission_id TEXT REFERENCES missions(id),
    source_memory_id TEXT NOT NULL UNIQUE REFERENCES memory_entries(id),
    revoked_version TEXT NOT NULL UNIQUE REFERENCES memory_entries(version),
    normalized_digest TEXT NOT NULL CHECK(length(normalized_digest)=64),
    epoch INTEGER NOT NULL CHECK(epoch>0), revoked_at INTEGER NOT NULL CHECK(revoked_at>=0),
    CHECK((layer='private')=(department_id IS NOT NULL) AND (layer='private')=(mission_id IS NOT NULL))
  ) STRICT`,
  "CREATE INDEX tombstone_text ON memory_tombstones(company_id,normalized_digest,layer,department_id,mission_id)",
  `CREATE TRIGGER memory_origin BEFORE INSERT ON memory_entries BEGIN
    SELECT RAISE(ABORT,'invalid initial memory') WHERE NEW.status='revoked';
    SELECT RAISE(ABORT,'invalid private source') WHERE NEW.layer='private' AND NOT EXISTS (
      SELECT 1 FROM task_reviews v JOIN tasks t ON v.task_id=t.id JOIN departments d ON d.id=t.department_id
      JOIN missions m ON m.id=t.mission_id JOIN inbox_messages i ON i.id=m.source_message_id
      JOIN runs r ON r.id=v.reviewer_run_id
      WHERE t.id=NEW.origin_task_id AND t.depth=2 AND v.target_rev=NEW.origin_rev
        AND t.mission_id=NEW.mission_id AND t.department_id=NEW.department_id AND m.company_id=NEW.company_id
        AND d.lifecycle='active' AND d.company_id=NEW.company_id AND i.ephemeral=0
        AND r.task_id=t.parent_task_id AND r.role_id=d.head_role_id AND r.mission_id=t.mission_id);
    SELECT RAISE(ABORT,'invalid public source') WHERE NEW.layer='published' AND NOT EXISTS (
      SELECT 1 FROM memory_entries s JOIN departments d ON d.id=s.department_id JOIN version_history h
        ON h.id=NEW.promotion_version_id JOIN version_heads a ON a.version_id=h.id
      WHERE s.id=NEW.source_memory_id AND s.company_id=NEW.company_id AND s.layer='private'
        AND d.lifecycle='active' AND s.enabled=1 AND s.status='verified' AND h.operation='promote'
        AND json_extract(h.payload_json,'$.memoryId')=NEW.id);
  END`,
  `CREATE TRIGGER memory_sealed BEFORE UPDATE ON memory_entries WHEN
    OLD.status='revoked' OR NEW.rev!=OLD.rev+1 OR NEW.updated_at<OLD.updated_at OR
    (OLD.layer!='company' AND NEW.title!=OLD.title) OR (OLD.layer='private' AND
      (SELECT lifecycle FROM departments WHERE id=OLD.department_id)!='active')
    BEGIN SELECT RAISE(ABORT,'sealed memory'); END`,
  `CREATE TRIGGER tombstone_source BEFORE INSERT ON memory_tombstones WHEN NOT EXISTS (
    SELECT 1 FROM memory_entries s JOIN company c ON c.id=s.company_id
    WHERE s.id=NEW.source_memory_id AND s.status='revoked' AND s.enabled=0 AND s.company_id=NEW.company_id
      AND s.layer=NEW.layer AND s.department_id IS NEW.department_id AND s.mission_id IS NEW.mission_id
      AND s.version=NEW.revoked_version AND s.normalized_digest=NEW.normalized_digest
      AND c.rules_epoch=NEW.epoch AND s.updated_at=NEW.revoked_at)
    BEGIN SELECT RAISE(ABORT,'invalid tombstone'); END`,
  `CREATE TRIGGER revoke_memory AFTER UPDATE OF status ON memory_entries WHEN NEW.status='revoked' BEGIN
    INSERT INTO memory_tombstones(id,company_id,layer,department_id,mission_id,source_memory_id,
      revoked_version,normalized_digest,epoch,revoked_at)
    SELECT NEW.version,NEW.company_id,NEW.layer,NEW.department_id,NEW.mission_id,NEW.id,
      NEW.version,NEW.normalized_digest,rules_epoch,NEW.updated_at FROM company WHERE id=NEW.company_id;
  END`,
];

const proposals = [
  `CREATE TABLE evolution_proposals (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES company(id), proposer_role_id TEXT NOT NULL REFERENCES roles(id),
    layer TEXT NOT NULL CHECK(layer IN ('company','private')), department_id TEXT REFERENCES departments(id),
    mission_id TEXT REFERENCES missions(id), client_id TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
    kind TEXT NOT NULL CHECK(kind IN ('rule','skill','sop','role','model','organization','software_proposal')),
    subject_id TEXT NOT NULL REFERENCES version_heads(subject_id), subject TEXT NOT NULL,
    title TEXT NOT NULL, problem_summary TEXT NOT NULL, proposed_change TEXT NOT NULL,
    patch_id TEXT NOT NULL UNIQUE, patch_json TEXT NOT NULL CHECK(json_type(patch_json)='object'),
    evidence_json TEXT NOT NULL CHECK(json_type(evidence_json)='array' AND json_array_length(evidence_json)>0),
    evaluation_json TEXT CHECK(evaluation_json IS NULL OR json_type(evaluation_json)='object'),
    trial_json TEXT CHECK(trial_json IS NULL OR json_type(trial_json)='object'),
    status TEXT NOT NULL CHECK(status IN ('proposed','verified','trial','adopted','dismissed','reverted')),
    applied_version_id TEXT, rollback_version_id TEXT, bound_rev INTEGER NOT NULL CHECK(bound_rev>0),
    rev INTEGER NOT NULL CHECK(rev>0), created_at INTEGER NOT NULL CHECK(created_at>=0),
    updated_at INTEGER NOT NULL CHECK(updated_at>=created_at),
    CHECK((layer='private')=(department_id IS NOT NULL) AND (layer='private')=(mission_id IS NOT NULL)),
    CHECK((status IN ('trial','adopted','reverted'))=(applied_version_id IS NOT NULL)),
    CHECK((applied_version_id IS NULL)=(rollback_version_id IS NULL)),
    CHECK(status!='trial' OR trial_json IS NOT NULL),
    CHECK(status NOT IN ('trial','adopted','verified') OR evaluation_json IS NOT NULL),
    CHECK(kind!='software_proposal' OR status NOT IN ('trial','adopted','reverted')),
    FOREIGN KEY(subject_id,applied_version_id) REFERENCES version_history(subject_id,id),
    FOREIGN KEY(subject_id,rollback_version_id) REFERENCES version_history(subject_id,id),
    FOREIGN KEY(subject_id,bound_rev) REFERENCES version_history(subject_id,rev)
  ) STRICT`,
  "CREATE INDEX proposals_active ON evolution_proposals(company_id,layer,department_id,mission_id,status)",
  "CREATE UNIQUE INDEX active_trial ON evolution_proposals(subject_id) WHERE status='trial' AND json_extract(trial_json,'$.closed') IS NULL",
  "CREATE INDEX trials_by_time ON evolution_proposals(json_extract(trial_json,'$.expiresAt')) WHERE status='trial'",
  `CREATE TRIGGER proposal_transition BEFORE UPDATE ON evolution_proposals WHEN
    NEW.rev!=OLD.rev+1 OR NOT (
      (OLD.status='proposed' AND NEW.status IN ('proposed','verified','dismissed')) OR
      (OLD.status='verified' AND NEW.status IN ('trial','adopted','dismissed')) OR
      (OLD.status='trial' AND NEW.status IN ('trial','adopted','reverted')) OR
      (OLD.status='adopted' AND NEW.status='reverted'))
    BEGIN SELECT RAISE(ABORT,'invalid proposal transition'); END`,
  `CREATE TABLE evolution_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, company_id TEXT NOT NULL REFERENCES company(id),
    proposal_id TEXT NOT NULL REFERENCES evolution_proposals(id), proposal_rev INTEGER NOT NULL CHECK(proposal_rev>0),
    kind TEXT NOT NULL CHECK(kind IN ('proposed','verified','counterexamples','trial','used','exhausted','expired','adopted','reverted','dismissed')),
    run_id TEXT REFERENCES runs(id), version_id TEXT NOT NULL REFERENCES version_history(id),
    metrics_json TEXT NOT NULL CHECK(json_type(metrics_json)='object'), created_at INTEGER NOT NULL CHECK(created_at>=0),
    UNIQUE(proposal_id,proposal_rev,kind), CHECK((kind='used')=(run_id IS NOT NULL))
  ) STRICT`,
  "CREATE UNIQUE INDEX trial_once_per_run ON evolution_events(proposal_id,run_id) WHERE run_id IS NOT NULL",
];

function protect(table: string, columns?: string) {
  const updates = columns ? " OF " + columns : "";
  return [
    "CREATE TRIGGER freeze_" + table + " BEFORE UPDATE" + updates + " ON " + table +
      " BEGIN SELECT RAISE(ABORT,'immutable learning record'); END",
    "CREATE TRIGGER keep_" + table + " BEFORE DELETE ON " + table +
      " BEGIN SELECT RAISE(ABORT,'permanent learning record'); END",
  ];
}
export const v5Statements = Object.freeze([
  ...history, ...memory, ...proposals,
  ...protect("version_history"), ...protect("memory_tombstones"), ...protect("evolution_events"),
  ...protect("memory_entries", "id,company_id,layer,company_kind,department_id,mission_id,source_memory_id,promotion_version_id,origin_task_id,origin_rev,version,normalized_digest,provenance_json,content,created_at"),
  ...protect("evolution_proposals", "id,company_id,proposer_role_id,layer,department_id,mission_id,client_id,request_hash,kind,subject_id,subject,title,problem_summary,proposed_change,patch_id,patch_json,evidence_json,created_at"),
  ...protect("version_heads", "subject_id,company_id"),
]);

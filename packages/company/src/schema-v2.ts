/** Released DDL is append-only. Keep the order and whitespace stable for the migration digest. */
const tables = [
  `CREATE TABLE company (
    id TEXT PRIMARY KEY, singleton INTEGER NOT NULL UNIQUE CHECK(singleton=1),
    owner_principal TEXT NOT NULL UNIQUE, executive_role_id TEXT NOT NULL UNIQUE,
    segment_id TEXT NOT NULL, allowed_models_json TEXT NOT NULL CHECK(json_type(allowed_models_json)='array'),
    org_rev INTEGER NOT NULL CHECK(org_rev>0), rules_epoch INTEGER NOT NULL CHECK(rules_epoch>0),
    FOREIGN KEY(executive_role_id) REFERENCES roles(id) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  `CREATE TABLE departments (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES company(id),
    name TEXT NOT NULL, charter TEXT NOT NULL, head_role_id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK(kind IN ('project','standing')), mission_id TEXT REFERENCES missions(id),
    lifecycle TEXT NOT NULL CHECK(lifecycle IN ('active','closing','archived')),
    rev INTEGER NOT NULL CHECK(rev>0),
    CHECK((kind='project')=(mission_id IS NOT NULL)),
    FOREIGN KEY(id,head_role_id) REFERENCES roles(department_id,id) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  `CREATE TABLE roles (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES company(id),
    department_id TEXT REFERENCES departments(id), kind TEXT NOT NULL CHECK(kind IN ('executive','head','specialist')),
    profile_head TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','retired')),
    rev INTEGER NOT NULL CHECK(rev>0),
    CHECK((kind='executive')=(department_id IS NULL)), CHECK(kind!='executive' OR status='active'),
    UNIQUE(department_id,id), UNIQUE(id,kind),
    FOREIGN KEY(id,profile_head) REFERENCES role_versions(role_id,id) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  `CREATE TABLE role_versions (
    id TEXT PRIMARY KEY, role_id TEXT NOT NULL, kind TEXT NOT NULL, parent_id TEXT,
    version INTEGER NOT NULL CHECK(version>0), title TEXT NOT NULL,
    responsibilities_json TEXT NOT NULL CHECK(json_type(responsibilities_json)='array'), persona TEXT NOT NULL,
    model_route_json TEXT NOT NULL CHECK(json_type(model_route_json)='object'),
    skill_refs_json TEXT NOT NULL CHECK(json_type(skill_refs_json)='array'),
    tool_caps_json TEXT NOT NULL CHECK(json_type(tool_caps_json)='array'),
    workspace_template TEXT NOT NULL, hire_reason TEXT NOT NULL, authored_by TEXT NOT NULL, created_at INTEGER NOT NULL,
    CHECK((version=1)=(parent_id IS NULL)), UNIQUE(role_id,version), UNIQUE(role_id,id), UNIQUE(parent_id),
    FOREIGN KEY(role_id,kind) REFERENCES roles(id,kind),
    FOREIGN KEY(role_id,parent_id) REFERENCES role_versions(role_id,id)
  ) STRICT`,
  `CREATE TABLE inbox_messages (
    id TEXT PRIMARY KEY, client_id TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
    segment_id TEXT NOT NULL, ephemeral INTEGER NOT NULL CHECK(ephemeral IN (0,1)),
    reply_to_id TEXT REFERENCES inbox_messages(id), target_mission_id TEXT REFERENCES missions(id),
    target_epoch INTEGER, executive_role_version_id TEXT NOT NULL REFERENCES role_versions(id),
    executive_model_snapshot_json TEXT NOT NULL CHECK(json_type(executive_model_snapshot_json)='object'),
    content TEXT NOT NULL, attachments_json TEXT NOT NULL CHECK(json_type(attachments_json)='array'),
    created_at INTEGER NOT NULL,
    CHECK((target_mission_id IS NULL)=(target_epoch IS NULL)),
    CHECK(ephemeral=0 OR (target_mission_id IS NULL AND reply_to_id IS NULL))
  ) STRICT`,
  `CREATE TABLE missions (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES company(id),
    executive_role_id TEXT NOT NULL REFERENCES company(executive_role_id),
    source_message_id TEXT NOT NULL UNIQUE REFERENCES inbox_messages(id),
    depth INTEGER NOT NULL CHECK(depth=0), title TEXT NOT NULL, goal TEXT NOT NULL,
    hard_constraints_json TEXT NOT NULL CHECK(json_type(hard_constraints_json)='array'),
    acceptance_json TEXT NOT NULL CHECK(json_type(acceptance_json)='array' AND json_array_length(acceptance_json)>0),
    control_state TEXT NOT NULL CHECK(control_state IN ('active','pausing','paused','completed','cancelled')),
    epoch INTEGER NOT NULL CHECK(epoch>0), rev INTEGER NOT NULL CHECK(rev>0), result_artifact_id TEXT,
    FOREIGN KEY(id,result_artifact_id) REFERENCES artifacts(mission_id,id)
  ) STRICT`,
  `CREATE TABLE tasks (
    id TEXT PRIMARY KEY, mission_id TEXT NOT NULL REFERENCES missions(id), parent_task_id TEXT,
    depth INTEGER NOT NULL CHECK(depth IN (1,2)), department_id TEXT NOT NULL REFERENCES departments(id),
    owner_role_id TEXT NOT NULL, assigned_by_run_id TEXT NOT NULL REFERENCES runs(id), spec_json TEXT NOT NULL CHECK(json_type(spec_json)='object'),
    criteria_ids_json TEXT NOT NULL CHECK(json_type(criteria_ids_json)='array' AND json_array_length(criteria_ids_json)>0),
    state TEXT NOT NULL CHECK(state IN ('queued','running','review','returned','passed','failed','cancelled')),
    rev INTEGER NOT NULL CHECK(rev>0), result_artifact_id TEXT, review_note TEXT,
    CHECK((depth=1)=(parent_task_id IS NULL)), CHECK(parent_task_id IS NULL OR parent_task_id!=id),
    UNIQUE(mission_id,id), UNIQUE(mission_id,department_id,id),
    FOREIGN KEY(mission_id,department_id,parent_task_id) REFERENCES tasks(mission_id,department_id,id),
    FOREIGN KEY(department_id,owner_role_id) REFERENCES roles(department_id,id),
    FOREIGN KEY(mission_id,result_artifact_id) REFERENCES artifacts(mission_id,id)
  ) STRICT`,
  `CREATE TABLE task_deps (
    mission_id TEXT NOT NULL, prerequisite TEXT NOT NULL, dependent TEXT NOT NULL,
    PRIMARY KEY(mission_id,prerequisite,dependent), CHECK(prerequisite!=dependent),
    FOREIGN KEY(mission_id,prerequisite) REFERENCES tasks(mission_id,id),
    FOREIGN KEY(mission_id,dependent) REFERENCES tasks(mission_id,id)
  ) STRICT`,
  `CREATE TABLE runs (
    id TEXT PRIMARY KEY, target_kind TEXT NOT NULL CHECK(target_kind IN ('chat','mission','task')),
    target_id TEXT NOT NULL, mission_id TEXT REFERENCES missions(id), task_id TEXT,
    message_id TEXT REFERENCES inbox_messages(id), role_id TEXT NOT NULL, role_version_id TEXT NOT NULL,
    attempt INTEGER NOT NULL CHECK(attempt>0), exec_session_id TEXT NOT NULL UNIQUE, workspace_id TEXT NOT NULL UNIQUE,
    mission_epoch INTEGER, target_rev INTEGER NOT NULL CHECK(target_rev>0),
    model_snapshot_json TEXT NOT NULL CHECK(json_type(model_snapshot_json)='object'),
    state TEXT NOT NULL CHECK(state IN ('queued','running','waiting_approval','draining','succeeded','failed','paused','cancelled')),
    pending_unknown_effects_json TEXT NOT NULL DEFAULT '[]' CHECK(json_type(pending_unknown_effects_json)='array'),
    reconciliation_json TEXT CHECK(reconciliation_json IS NULL OR json_type(reconciliation_json)='object'),
    checkpoint_json TEXT CHECK(checkpoint_json IS NULL OR json_type(checkpoint_json)='object'),
    failure_key TEXT, consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK(consecutive_failures>=0),
    created_at INTEGER NOT NULL, UNIQUE(target_kind,target_id,attempt), UNIQUE(mission_id,id),
    CHECK((mission_id IS NULL)=(mission_epoch IS NULL)),
    CHECK((target_kind='chat')=(message_id IS NOT NULL)), CHECK((target_kind='task')=(task_id IS NOT NULL)),
    CHECK(target_kind='chat' OR mission_id IS NOT NULL),
    CHECK(target_id=CASE target_kind WHEN 'chat' THEN message_id WHEN 'task' THEN task_id ELSE mission_id END),
    FOREIGN KEY(mission_id,task_id) REFERENCES tasks(mission_id,id),
    FOREIGN KEY(role_id,role_version_id) REFERENCES role_versions(role_id,id)
  ) STRICT`,
  `CREATE TABLE approvals (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('tool','computer','outbound','question','org')),
    mission_id TEXT NOT NULL, task_id TEXT, run_id TEXT NOT NULL, department_id TEXT REFERENCES departments(id),
    origin_path_json TEXT NOT NULL CHECK(json_type(origin_path_json)='array'), action TEXT NOT NULL,
    action_digest TEXT NOT NULL CHECK(length(action_digest)=64), mission_epoch INTEGER NOT NULL,
    target_rev INTEGER NOT NULL, rules_epoch INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','expired','cancelled')),
    decision_note TEXT, consumed_at INTEGER, created_at INTEGER NOT NULL,
    CHECK(consumed_at IS NULL OR (kind!='question' AND state='approved')),
    FOREIGN KEY(mission_id,run_id) REFERENCES runs(mission_id,id),
    FOREIGN KEY(mission_id,task_id) REFERENCES tasks(mission_id,id)
  ) STRICT`,
  `CREATE TABLE artifacts (
    id TEXT PRIMARY KEY, mission_id TEXT NOT NULL, task_id TEXT, run_id TEXT NOT NULL,
    logical_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), parent_artifact_id TEXT UNIQUE,
    title TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('deliverable','draft')), media_type TEXT NOT NULL,
    content_hash TEXT NOT NULL CHECK(length(content_hash)=64), size_bytes INTEGER NOT NULL CHECK(size_bytes>=0),
    storage_rel_path TEXT NOT NULL UNIQUE, checks_json TEXT NOT NULL CHECK(json_type(checks_json)='array'),
    verification_level TEXT NOT NULL CHECK(verification_level IN ('unverified','checked','peer_reviewed','owner_accepted')),
    created_at INTEGER NOT NULL, UNIQUE(logical_id,version), UNIQUE(mission_id,id), UNIQUE(mission_id,logical_id,id),
    CHECK((version=1)=(parent_artifact_id IS NULL)),
    FOREIGN KEY(mission_id,logical_id,parent_artifact_id) REFERENCES artifacts(mission_id,logical_id,id),
    FOREIGN KEY(mission_id,run_id) REFERENCES runs(mission_id,id),
    FOREIGN KEY(mission_id,task_id) REFERENCES tasks(mission_id,id)
  ) STRICT`,
  `CREATE TABLE task_reviews (
    mission_id TEXT NOT NULL, task_id TEXT NOT NULL, target_rev INTEGER NOT NULL,
    reviewer_run_id TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('pass','return')),
    note TEXT NOT NULL, artifact_id TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(task_id,target_rev),
    FOREIGN KEY(mission_id,task_id) REFERENCES tasks(mission_id,id),
    FOREIGN KEY(mission_id,reviewer_run_id) REFERENCES runs(mission_id,id),
    FOREIGN KEY(mission_id,artifact_id) REFERENCES artifacts(mission_id,id)
  ) STRICT`,
  `CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, company_id TEXT NOT NULL REFERENCES company(id),
    mission_id TEXT REFERENCES missions(id), entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
    entity_rev INTEGER NOT NULL CHECK(entity_rev>0), kind TEXT NOT NULL, safe_summary TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK(json_type(payload_json)='object'), created_at INTEGER NOT NULL
  ) STRICT`,
];

const indexes = [
  "CREATE UNIQUE INDEX one_executive ON roles(company_id) WHERE kind='executive'",
  "CREATE UNIQUE INDEX one_head ON roles(department_id) WHERE kind='head'",
  "CREATE INDEX inbox_segment ON inbox_messages(segment_id,created_at)",
  "CREATE INDEX tasks_department ON tasks(department_id,state)",
  "CREATE INDEX tasks_parent ON tasks(parent_task_id,state)",
  "CREATE INDEX edges_by_dependent ON task_deps(dependent)",
  "CREATE INDEX runs_by_root ON runs(mission_id,state)",
  "CREATE INDEX runs_by_role ON runs(role_id,state)",
  "CREATE INDEX runs_by_message ON runs(message_id) WHERE message_id IS NOT NULL",
  "CREATE INDEX runs_by_task ON runs(task_id) WHERE task_id IS NOT NULL",
  "CREATE UNIQUE INDEX one_live_attempt ON runs(target_kind,target_id) WHERE state IN ('queued','running','waiting_approval','draining')",
  "CREATE UNIQUE INDEX one_pending_card ON approvals(run_id) WHERE state='pending' OR (state='approved' AND kind!='question' AND consumed_at IS NULL)",
  "CREATE INDEX approvals_by_root ON approvals(mission_id,state)",
  "CREATE INDEX approvals_expiring ON approvals(state,expires_at)",
  "CREATE INDEX artifacts_by_root ON artifacts(mission_id,created_at)",
  "CREATE INDEX events_by_root ON events(mission_id,seq)",
  "CREATE INDEX events_delivery ON events(seq) WHERE kind='mission.completed'",
];

function immutable(table: string, columns?: string): string[] {
  const guard = columns ? " OF " + columns : "";
  return [
    `CREATE TRIGGER freeze_` + table + ` BEFORE UPDATE` + guard + ` ON ` + table +
      " BEGIN SELECT RAISE(ABORT,'immutable record'); END",
    `CREATE TRIGGER keep_` + table + ` BEFORE DELETE ON ` + table +
      " BEGIN SELECT RAISE(ABORT,'permanent record'); END",
  ];
}

const constraints = [
  ...["role_versions", "inbox_messages", "task_deps", "task_reviews", "events"].flatMap(name => immutable(name)),
  ...immutable("company", "id,singleton,owner_principal,executive_role_id"),
  ...immutable("departments", "id,company_id,kind,mission_id,head_role_id"),
  ...immutable("roles", "id,company_id,kind,department_id"),
  ...immutable("missions", "id,company_id,executive_role_id,source_message_id,depth,title,goal,hard_constraints_json,acceptance_json"),
  ...immutable("tasks", "id,mission_id,parent_task_id,depth,department_id,owner_role_id,assigned_by_run_id,spec_json,criteria_ids_json"),
  ...immutable("runs", "id,target_kind,target_id,mission_id,task_id,message_id,role_id,role_version_id,attempt,exec_session_id,workspace_id,mission_epoch,target_rev,model_snapshot_json,created_at"),
  ...immutable("approvals", "id,kind,mission_id,task_id,run_id,department_id,origin_path_json,action,action_digest,mission_epoch,target_rev,rules_epoch,expires_at,created_at"),
  ...immutable("artifacts", "id,mission_id,task_id,run_id,logical_id,version,parent_artifact_id,title,kind,media_type,content_hash,size_bytes,storage_rel_path,created_at"),
  ...[
    ["roles", "OLD.status='retired'"], ["departments", "OLD.lifecycle='archived'"],
    ["missions", "OLD.control_state IN ('completed','cancelled')"], ["tasks", "OLD.state IN ('passed','cancelled')"],
    ["runs", "OLD.state IN ('succeeded','failed','cancelled')"],
  ].map(([table, condition]) => "CREATE TRIGGER sealed_" + table + " BEFORE UPDATE ON " + table +
    " WHEN " + condition + " BEGIN SELECT RAISE(ABORT,'sealed record'); END"),
  `CREATE TRIGGER paused_run BEFORE UPDATE ON runs WHEN OLD.state='paused' BEGIN
    SELECT RAISE(ABORT,'sealed attempt') WHERE OLD.reconciliation_json IS NOT NULL OR
      OLD.pending_unknown_effects_json='[]' OR NEW.pending_unknown_effects_json!='[]' OR NEW.state!='paused' OR
      NEW.checkpoint_json IS NOT OLD.checkpoint_json OR NEW.failure_key IS NOT OLD.failure_key OR
      NEW.consecutive_failures!=OLD.consecutive_failures OR
      json_extract(NEW.reconciliation_json,'$.effects') IS NOT OLD.pending_unknown_effects_json;
  END`,
  `CREATE TRIGGER approval_scope BEFORE INSERT ON approvals BEGIN
    SELECT RAISE(ABORT,'invalid approval') WHERE NEW.state!='pending' OR NEW.consumed_at IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM runs r JOIN missions m ON m.id=r.mission_id JOIN roles p ON p.id=r.role_id
      WHERE r.id=NEW.run_id AND r.state='running' AND r.target_kind!='chat'
        AND m.id=NEW.mission_id AND m.control_state='active' AND m.epoch=NEW.mission_epoch
        AND r.mission_epoch=NEW.mission_epoch AND r.target_rev=NEW.target_rev
        AND r.task_id IS NEW.task_id AND p.department_id IS NEW.department_id
    );
  END`,
  `CREATE TRIGGER decision_once BEFORE UPDATE ON approvals BEGIN
    SELECT RAISE(ABORT,'sealed decision') WHERE NOT (
      (OLD.state='pending' AND NEW.state IN ('approved','rejected','expired','cancelled') AND NEW.consumed_at IS NULL)
      OR (OLD.state='approved' AND OLD.kind!='question' AND OLD.consumed_at IS NULL AND
        NEW.decision_note IS OLD.decision_note AND
        ((NEW.state='approved' AND NEW.consumed_at IS NOT NULL AND NEW.consumed_at<OLD.expires_at)
          OR (NEW.state IN ('expired','cancelled') AND NEW.consumed_at IS NULL)))
    );
  END`,
  `CREATE TRIGGER artifact_scope BEFORE INSERT ON artifacts BEGIN
    SELECT RAISE(ABORT,'invalid producer') WHERE NEW.checks_json!='[]' OR NEW.verification_level!='unverified' OR NOT EXISTS (
      SELECT 1 FROM runs r JOIN missions m ON m.id=r.mission_id WHERE r.id=NEW.run_id AND r.state='running'
        AND r.target_kind!='chat' AND m.id=NEW.mission_id AND r.task_id IS NEW.task_id
        AND m.control_state='active' AND m.epoch=r.mission_epoch
    );
    SELECT RAISE(ABORT,'invalid parent version') WHERE NEW.version>1 AND NOT EXISTS (
      SELECT 1 FROM artifacts p WHERE p.id=NEW.parent_artifact_id AND p.version+1=NEW.version AND
        p.task_id IS NEW.task_id AND p.kind='deliverable' AND NEW.kind='deliverable'
    );
  END`,
  `CREATE TRIGGER role_scope BEFORE INSERT ON roles BEGIN
    SELECT RAISE(ABORT,'invalid appointment') WHERE
      (NEW.kind='executive' AND NEW.id IS NOT (SELECT executive_role_id FROM company)) OR
      (NEW.kind='head' AND NEW.id IS NOT (SELECT head_role_id FROM departments WHERE id=NEW.department_id)) OR
      (NEW.kind='specialist' AND NEW.id IS (SELECT head_role_id FROM departments WHERE id=NEW.department_id));
  END`,
  `CREATE TRIGGER task_scope BEFORE INSERT ON tasks BEGIN
    SELECT RAISE(ABORT,'invalid hierarchy') WHERE
      (SELECT kind FROM roles WHERE id=NEW.owner_role_id) IS NOT CASE NEW.depth WHEN 1 THEN 'head' ELSE 'specialist' END OR
      (NEW.depth=2 AND (SELECT depth FROM tasks WHERE id=NEW.parent_task_id) IS NOT 1);
    SELECT RAISE(ABORT,'invalid delegator') WHERE NOT EXISTS (
      SELECT 1 FROM runs r JOIN missions m ON m.id=NEW.mission_id
      WHERE r.id=NEW.assigned_by_run_id AND r.state='running' AND m.control_state='active' AND (
        (NEW.depth=1 AND r.role_id=m.executive_role_id AND
          ((r.target_kind='chat' AND r.message_id=m.source_message_id) OR
           (r.target_kind='mission' AND r.mission_id=m.id AND r.mission_epoch=m.epoch))) OR
        (NEW.depth=2 AND r.mission_id=m.id AND r.mission_epoch=m.epoch AND r.task_id=NEW.parent_task_id)
      )
    );
    SELECT RAISE(ABORT,'constraints changed') WHERE json_extract(NEW.spec_json,'$.hardConstraints')
      IS NOT (SELECT hard_constraints_json FROM missions WHERE id=NEW.mission_id);
    SELECT RAISE(ABORT,'unmapped criterion') WHERE EXISTS (
      SELECT value FROM json_each(NEW.criteria_ids_json)
      EXCEPT SELECT json_extract(value,'$.id') FROM json_each((SELECT acceptance_json FROM missions WHERE id=NEW.mission_id))
    ) OR (NEW.depth=2 AND EXISTS (
      SELECT value FROM json_each(NEW.criteria_ids_json)
      EXCEPT SELECT value FROM json_each((SELECT criteria_ids_json FROM tasks WHERE id=NEW.parent_task_id))
    ));
  END`,
  // A parent cannot finish before its children. Include those implicit waits in cycle detection.
  `CREATE TRIGGER dependency_cycle BEFORE INSERT ON task_deps BEGIN
    SELECT RAISE(ABORT,'dependency cycle') WHERE NEW.prerequisite IN (
      WITH RECURSIVE reach(id) AS (
        SELECT NEW.dependent
        UNION SELECT d.dependent FROM task_deps d JOIN reach r ON d.prerequisite=r.id WHERE d.mission_id=NEW.mission_id
        UNION SELECT t.parent_task_id FROM tasks t JOIN reach r ON t.id=r.id WHERE t.parent_task_id IS NOT NULL
      ) SELECT id FROM reach
    );
  END`,
  `CREATE TRIGGER preserve_checks BEFORE UPDATE OF checks_json,verification_level ON artifacts BEGIN
    SELECT RAISE(ABORT,'immutable verification') WHERE
      json_array_length(NEW.checks_json)!=json_array_length(OLD.checks_json)+1 OR
      json_remove(NEW.checks_json,'$[#-1]')!=OLD.checks_json OR
      json_extract(NEW.checks_json,'$[#-1].level') IS NOT NEW.verification_level OR
      NOT ((OLD.verification_level='unverified' AND NEW.verification_level='checked') OR
           (OLD.verification_level='checked' AND NEW.verification_level IN ('peer_reviewed','owner_accepted')) OR
           (OLD.verification_level='peer_reviewed' AND NEW.verification_level='owner_accepted'));
  END`,
];

export const v2Statements = Object.freeze([...tables, ...indexes, ...constraints]);

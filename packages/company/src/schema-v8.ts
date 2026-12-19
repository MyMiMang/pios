import { INCIDENT_KINDS, INCIDENT_SEVERITIES, RUN_PHASES } from "../../contracts/src/index.ts";

const choices = (values: readonly string[]) => values.map(value => `'${value}'`).join(",");

export const v8Statements = Object.freeze([
  `CREATE TABLE incidents (
    id TEXT PRIMARY KEY, mission_id TEXT REFERENCES missions(id), task_id TEXT, run_id TEXT NOT NULL REFERENCES runs(id),
    owner_role_id TEXT NOT NULL REFERENCES roles(id), supervisor_role_id TEXT REFERENCES roles(id),
    kind TEXT NOT NULL CHECK(kind IN (${choices(INCIDENT_KINDS)})),
    severity TEXT NOT NULL CHECK(severity IN (${choices(INCIDENT_SEVERITIES)})),
    failure_key TEXT, detail_json TEXT NOT NULL CHECK(json_type(detail_json)='object'),
    state TEXT NOT NULL CHECK(state IN ('open','acknowledged','resolved','escalated')),
    resolution_note TEXT, escalated_to TEXT CHECK(escalated_to IN ('executive','owner')),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, resolved_at INTEGER,
    CHECK((state='resolved')=(resolved_at IS NOT NULL)),
    CHECK(state!='escalated' OR escalated_to IS NOT NULL),
    CHECK(task_id IS NULL OR mission_id IS NOT NULL),
    FOREIGN KEY(mission_id,task_id) REFERENCES tasks(mission_id,id)
  ) STRICT`,
  "CREATE INDEX incidents_by_mission ON incidents(mission_id,state,created_at)",
  "CREATE INDEX incidents_by_supervisor ON incidents(supervisor_role_id,state,mission_id)",
  "CREATE INDEX incidents_by_task ON incidents(task_id,state)",
  "CREATE INDEX incidents_by_run ON incidents(run_id,kind,state)",
  `CREATE TABLE run_heartbeats (
    run_id TEXT PRIMARY KEY REFERENCES runs(id), mission_id TEXT REFERENCES missions(id), task_id TEXT,
    role_id TEXT NOT NULL REFERENCES roles(id), phase TEXT NOT NULL CHECK(phase IN (${choices(RUN_PHASES)})),
    detail TEXT, last_heartbeat_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    CHECK(task_id IS NULL OR mission_id IS NOT NULL),
    FOREIGN KEY(mission_id,task_id) REFERENCES tasks(mission_id,id)
  ) STRICT`,
  "CREATE INDEX heartbeats_by_mission ON run_heartbeats(mission_id,last_heartbeat_at)",
  "CREATE INDEX heartbeats_by_time ON run_heartbeats(last_heartbeat_at)",
  `CREATE TABLE task_reassignments (
    task_id TEXT PRIMARY KEY REFERENCES tasks(id), department_id TEXT NOT NULL, role_id TEXT NOT NULL,
    assigned_by_run_id TEXT NOT NULL REFERENCES runs(id), note TEXT, updated_at INTEGER NOT NULL,
    FOREIGN KEY(department_id,role_id) REFERENCES roles(department_id,id)
  ) STRICT`,
]);

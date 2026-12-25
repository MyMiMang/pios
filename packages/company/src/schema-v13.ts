export const v13Statements = [
  `CREATE TABLE department_purges (
    department_id TEXT PRIMARY KEY REFERENCES departments(id),
    company_id TEXT NOT NULL REFERENCES company(id),
    archived_at INTEGER NOT NULL CHECK(archived_at>=0),
    purged_at INTEGER NOT NULL CHECK(purged_at>=archived_at),
    reason TEXT NOT NULL CHECK(reason IN ('retention_expired'))
  ) STRICT`,
  "CREATE INDEX department_purges_by_time ON department_purges(company_id,purged_at)",
  "CREATE INDEX events_department_archive ON events(company_id,entity_id,created_at) WHERE entity_type='department' AND kind='department.archived'",
  "CREATE TRIGGER keep_department_purges BEFORE DELETE ON department_purges BEGIN SELECT RAISE(ABORT,'immutable department purge'); END",
  "CREATE TRIGGER freeze_department_purges BEFORE UPDATE ON department_purges BEGIN SELECT RAISE(ABORT,'immutable department purge'); END",
] as const;

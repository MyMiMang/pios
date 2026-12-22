export const v11Statements = [
  `CREATE TABLE department_memories (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES company(id),
    department_id TEXT NOT NULL REFERENCES departments(id),
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
    content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 2048),
    normalized_digest TEXT NOT NULL CHECK(length(normalized_digest)=64 AND normalized_digest NOT GLOB '*[^0-9a-f]*'),
    source_kind TEXT NOT NULL CHECK(source_kind IN ('agent','auto_chat','auto_mission')),
    source_id TEXT, status TEXT NOT NULL CHECK(status IN ('verified','revoked')),
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  ) STRICT`,
  "CREATE INDEX idx_department_memories_scope ON department_memories(company_id, department_id, status, enabled, updated_at)",
] as const;

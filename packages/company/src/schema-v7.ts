export const v7Statements = [
  `CREATE TABLE full_access_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), rev INTEGER NOT NULL CHECK(rev>=1), changed_at INTEGER, snapshot_json TEXT) STRICT`,
] as const;

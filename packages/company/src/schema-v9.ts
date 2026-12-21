export const v9Statements = [
  `CREATE TABLE chat_routes (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), rev INTEGER NOT NULL CHECK(rev>0),
    front_json TEXT, brain_json TEXT
  ) STRICT`,
  `CREATE TABLE chat_lanes (
    message_id TEXT PRIMARY KEY REFERENCES inbox_messages(id), lane TEXT NOT NULL CHECK(lane IN ('front','brain'))
  ) STRICT`,
  `CREATE TABLE diagnoses (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), signal TEXT NOT NULL,
    record_json TEXT NOT NULL, review TEXT CHECK(review IN ('reviewed','dismissed')), UNIQUE(run_id,signal)
  ) STRICT`,
] as const;

export const v14Statements = [
  `CREATE TABLE proactive_items (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES company(id), title TEXT NOT NULL, body TEXT NOT NULL,
    trigger_kind TEXT NOT NULL CHECK(trigger_kind IN ('once','recurring','event','condition')),
    trigger_spec_json TEXT NOT NULL CHECK(json_type(trigger_spec_json)='object'),
    status TEXT NOT NULL CHECK(status IN ('pending','fired','snoozed','silenced','cancelled')),
    segment_id TEXT NOT NULL, source_message_id TEXT REFERENCES inbox_messages(id), next_fire_at INTEGER, fired_at INTEGER,
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count>=0), cooldown_until INTEGER,
    last_decision TEXT CHECK(last_decision IS NULL OR last_decision IN ('speak','silent','reschedule','deferred','merged')),
    last_decision_reason TEXT, delivered_message_id TEXT REFERENCES inbox_messages(id), dedupe_key TEXT, notify_channel_id TEXT,
    rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    claim_until INTEGER CHECK(claim_until IS NULL OR claim_until>=0)
  ) STRICT`,
  "CREATE INDEX proactive_items_due ON proactive_items(company_id,status,next_fire_at)",
  "CREATE INDEX proactive_items_event ON proactive_items(company_id,trigger_kind,status)",
  "CREATE UNIQUE INDEX proactive_items_dedupe ON proactive_items(company_id,dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('pending','snoozed')",
  "CREATE INDEX proactive_items_source ON proactive_items(company_id,source_message_id) WHERE source_message_id IS NOT NULL",
  `CREATE TABLE proactive_policy (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), quiet_hours_enabled INTEGER NOT NULL CHECK(quiet_hours_enabled IN (0,1)),
    quiet_start_minute INTEGER NOT NULL CHECK(quiet_start_minute>=0 AND quiet_start_minute<1440),
    quiet_end_minute INTEGER NOT NULL CHECK(quiet_end_minute>=0 AND quiet_end_minute<1440),
    max_per_hour INTEGER NOT NULL CHECK(max_per_hour>=1 AND max_per_hour<=50),
    max_per_day INTEGER NOT NULL CHECK(max_per_day>=1 AND max_per_day<=200),
    cooldown_minutes INTEGER NOT NULL CHECK(cooldown_minutes>=1 AND cooldown_minutes<=1440),
    rev INTEGER NOT NULL DEFAULT 1 CHECK(rev>=1), updated_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE proactive_deliveries (
    id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES company(id), item_id TEXT NOT NULL REFERENCES proactive_items(id),
    action TEXT NOT NULL CHECK(action IN ('speak','silent','reschedule','deferred','merged')),
    reason TEXT NOT NULL, message_id TEXT REFERENCES inbox_messages(id), created_at INTEGER NOT NULL
  ) STRICT`,
  "CREATE INDEX proactive_deliveries_rate ON proactive_deliveries(company_id,action,created_at)",
  "CREATE INDEX proactive_deliveries_item ON proactive_deliveries(item_id,created_at)",
  `CREATE TRIGGER proactive_deliveries_no_update BEFORE UPDATE ON proactive_deliveries BEGIN
    SELECT RAISE(ABORT,'Proactive deliveries are immutable'); END`,
  `CREATE TRIGGER proactive_deliveries_no_delete BEFORE DELETE ON proactive_deliveries BEGIN
    SELECT RAISE(ABORT,'Proactive deliveries are immutable'); END`,
] as const;

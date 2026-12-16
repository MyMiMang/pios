/** Append only. v1..v3 are independently checksummed, including whitespace. */
export const v4Statements = [
  `CREATE TABLE tool_audit_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES runs(id),
    tool_name TEXT NOT NULL CHECK(length(tool_name) BETWEEN 1 AND 64),
    approval_id TEXT REFERENCES approvals(id),
    outcome TEXT NOT NULL CHECK(outcome IN ('waiting','started','succeeded','denied','failed','unknown')),
    created_at INTEGER NOT NULL CHECK(created_at>=0)
  ) STRICT`,
  "CREATE INDEX tool_audit_run_seq ON tool_audit_log(run_id,seq)",
  "CREATE UNIQUE INDEX tool_audit_single_start ON tool_audit_log(approval_id) WHERE outcome='started'",
  `CREATE TRIGGER tool_audit_immutable BEFORE UPDATE ON tool_audit_log
    BEGIN SELECT RAISE(ABORT,'immutable tool audit'); END`,
  `CREATE TRIGGER tool_audit_permanent BEFORE DELETE ON tool_audit_log
    BEGIN SELECT RAISE(ABORT,'permanent tool audit'); END`,
  `CREATE TABLE browser_sessions (
    run_id TEXT PRIMARY KEY REFERENCES runs(id), mission_id TEXT NOT NULL REFERENCES missions(id),
    state TEXT NOT NULL CHECK(state IN ('idle','agent_active','takeover_requested','human_control','returning','closed')),
    current_url TEXT NOT NULL CHECK(length(current_url)<=2048), title TEXT NOT NULL CHECK(length(title)<=200),
    takeover_reason TEXT CHECK(takeover_reason IN ('owner','login','mfa','captcha','challenge')),
    updated_at INTEGER NOT NULL CHECK(updated_at>=0)
  ) STRICT`,
  "CREATE INDEX browser_sessions_mission ON browser_sessions(mission_id,state)",
  `CREATE TRIGGER browser_binding BEFORE INSERT ON browser_sessions
    WHEN NEW.state!='idle' OR NOT EXISTS (SELECT 1 FROM runs WHERE id=NEW.run_id AND mission_id=NEW.mission_id)
    BEGIN SELECT RAISE(ABORT,'browser binding'); END`,
  `CREATE TRIGGER browser_transition BEFORE UPDATE ON browser_sessions WHEN
    NEW.run_id!=OLD.run_id OR NEW.mission_id!=OLD.mission_id OR OLD.state='closed' OR NOT (
      NEW.state='closed' OR
      (OLD.state='idle' AND NEW.state='agent_active') OR
      (OLD.state='agent_active' AND NEW.state IN ('agent_active','takeover_requested')) OR
      (OLD.state='takeover_requested' AND NEW.state='human_control') OR
      (OLD.state='human_control' AND NEW.state='returning') OR
      (OLD.state='returning' AND NEW.state IN ('agent_active','human_control'))
    ) BEGIN SELECT RAISE(ABORT,'invalid browser transition'); END`,
  `CREATE TABLE tool_policies (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    builtin_browser INTEGER NOT NULL CHECK(builtin_browser IN (0,1)),
    assistant_desktop INTEGER NOT NULL CHECK(assistant_desktop IN (0,1)),
    host_control INTEGER NOT NULL CHECK(host_control IN (0,1)),
    ask_before_outbound INTEGER NOT NULL CHECK(ask_before_outbound IN (0,1)),
    ask_before_edit_file INTEGER NOT NULL CHECK(ask_before_edit_file IN (0,1)),
    rev INTEGER NOT NULL CHECK(rev>=1)
  ) STRICT`,
] as const;

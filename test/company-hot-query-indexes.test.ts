import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { CompanyError } from "@pios/company";
import type { MissionId } from "@pios/contracts";
import { action, binding, harness, project, rejects, type Store } from "./company-support.ts";

// Explain the statements the real store prepared, not copies of the intended SQL.
function capture(t: TestContext, s: Store) {
  const spy = t.mock.method(s.db, "prepare");
  return () => {
    const statements = new Set(spy.mock.calls.map(c => c.arguments[0]));
    spy.mock.restore();
    return (pattern: RegExp, index: string) => {
      const sql = [...statements].filter(text => pattern.test(text));
      assert(sql.length, `Missing query: ${pattern}`);
      for (const text of sql) {
        const plan = s.db.prepare("EXPLAIN QUERY PLAN " + text).all().map(row => row.detail).join("\n");
        assert(plan.includes(index), plan);
        assert.doesNotMatch(plan, /MULTI-INDEX OR|USE TEMP B-TREE/);
        t.diagnostic(plan.split("\n").find(line => line.includes(index))!);
      }
    };
  };
}

test("12,078 份已消费审批不参与到期和失效扫描；过期和撤销仍可回查原原因", t => {
  const { store: s, clock, tick } = harness(t);
  const p = project(s, "有效"), q = project(s, "到期"), r = project(s, "失效");
  const request = (runId: typeof p.head.id, ttl: number) => s.createApproval({ runId, kind: "tool", action, expiresAt: clock() + ttl });
  const seed = request(p.head.id, 1);
  s.respondApproval({ ...binding(seed), decision: "approve" });
  s.consumeApproval(seed.id, p.head.id, "tool", action);
  const insert = s.db.prepare(`INSERT INTO approvals(id,kind,mission_id,task_id,run_id,department_id,origin_path_json,
    action,action_digest,mission_epoch,target_rev,rules_epoch,expires_at,state,created_at)
    SELECT ?,kind,mission_id,task_id,run_id,department_id,origin_path_json,action,action_digest,
      mission_epoch,target_rev,rules_epoch,expires_at,'pending',created_at FROM approvals WHERE id=?`);
  const approve = s.db.prepare("UPDATE approvals SET state='approved' WHERE id=?");
  const consume = s.db.prepare("UPDATE approvals SET consumed_at=created_at WHERE id=?");
  s.db.exec("BEGIN");
  for (let i = 1; i < 12_078; i++) {
    const id = `used-${i}`;
    insert.run(id, seed.id);
    approve.run(id);
    consume.run(id);
  }
  s.db.exec("COMMIT");
  const finish = capture(t, s);
  const active = request(p.head.id, 1000), expires = request(q.head.id, 2), stale = request(r.head.id, 1000);
  s.respondApproval({ ...binding(stale), decision: "approve", note: "未消费" });
  s.db.prepare("UPDATE tasks SET state='cancelled' WHERE id=?").run(r.parent.id);
  tick(2);
  assert.equal(s.getRun(q.head.id).state, "running");
  for (const [card, state, reason] of [[expires, "expired", "approval_expired"], [stale, "cancelled", "approval_task_cancelled"]] as const) {
    assert.equal(s.db.prepare("SELECT state FROM approvals WHERE id=?").get(card.id)?.state, state);
    assert.throws(() => s.respondApproval({ ...binding(card), decision: "approve" }), (err: unknown) =>
      err instanceof CompanyError && err.code === "conflict" && err.presentation?.reason === reason);
  }
  assert.equal(s.respondApproval({ ...binding(active), decision: "approve" }).state, "approved");
  assert.equal(s.db.prepare("SELECT count(*) n FROM approvals WHERE state='approved' AND consumed_at IS NOT NULL").get()?.n, 12_078);
  const check = finish();
  for (const pattern of [/^SELECT id FROM approvals /, /^SELECT id,run_id,state,mission_id FROM approvals /,
    /^SELECT 1 FROM approvals .*expires_at/, /^SELECT 1 FROM approvals a /, /^SELECT a.id,a.run_id,a.state,a.mission_id,/])
    check(pattern, "one_pending_card");
});

test("跨项目 95,853 条事件按游标和类型查询，巡检时间独立聚合，全部命中项目索引", t => {
  const { store: s, clock } = harness(t);
  const a = project(s, "目标").root.id, b = project(s, "其他").root.id;
  const empty = "no-events" as MissionId;
  const start = s.decisionCursor();
  const fill = s.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?)
    INSERT INTO events(event_id,company_id,mission_id,entity_type,entity_id,entity_rev,kind,safe_summary,payload_json,created_at)
    SELECT 'fixture-'||i,company.id,?, 'mission',?,1,'mission.ghost_wakeup','其他项目','{}',? FROM n,company`);
  fill.run(95_850, b, b, clock() + 1000);
  const add = s.db.prepare(`INSERT INTO events(event_id,company_id,mission_id,entity_type,entity_id,entity_rev,kind,safe_summary,payload_json,created_at)
    SELECT ?,id,?,'mission',?,1,?,'目标项目','{}',? FROM company`);
  const put = (kind: string, offset: number) => Number(add.run(`target-${offset}`, a, a, kind, clock() + offset).lastInsertRowid);
  const first = put("mission.closure_retried", 10), ghost = put("mission.ghost_wakeup", 20), last = put("run.self_heal_scheduled", 30);
  assert.equal(last - start, 95_853);
  const finish = capture(t, s);
  assert.deepEqual(s.getMissionEvents(a, { through: 0 }), []);
  assert.deepEqual(s.getMissionGhostTiming(empty), { lastNonGhostAt: null, lastGhostAt: null });
  assert.deepEqual(s.getMissionGhostTiming(a, first), { lastNonGhostAt: clock() + 10, lastGhostAt: null });
  assert.deepEqual(s.getMissionGhostTiming(a, ghost), { lastNonGhostAt: clock() + 10, lastGhostAt: clock() + 20 });
  assert.deepEqual(s.getMissionGhostTiming(a), { lastNonGhostAt: clock() + 30, lastGhostAt: clock() + 20 });
  assert.deepEqual(s.getMissionEvents(a).filter(e => e.seq > start).map(e => e.seq), [first, ghost, last]);
  const kinds = ["run.self_heal_scheduled", "mission.closure_retried"];
  assert.deepEqual(s.getMissionEvents(a, { kinds }).map(e => e.seq), [first, last]);
  assert.deepEqual(s.getMissionEvents(a, { through: ghost, kinds }).map(e => e.seq), [first]);
  assert.deepEqual(s.getMissionEvents(a, { kinds: ["mission.ghost_wakeup"] }).map(e => e.seq), [ghost]);
  assert.deepEqual(s.getMissionEvents(a, { kinds: ["x') OR 1=1 --"] }), []);
  const check = finish();
  check(/^SELECT \* FROM events WHERE mission_id=\? AND seq<=\? ORDER/, "events_by_root");
  check(/^SELECT \* FROM events WHERE mission_id=\? AND seq<=\? AND kind IN/, "events_by_root");
  check(/^SELECT MAX\(CASE WHEN kind!='mission.ghost_wakeup'/, "events_by_root");
  for (const through of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    rejects("bad_request", () => s.getMissionEvents(a, { through }));
    rejects("bad_request", () => s.getMissionGhostTiming(a, through));
  }
  for (const invalid of [[], [""], ["  "], Array<string>(33).fill("event")])
    rejects("bad_request", () => s.getMissionEvents(a, { kinds: invalid }));
  rejects("bad_request", () => s.getMissionEvents("" as MissionId));
  rejects("bad_request", () => s.getMissionGhostTiming("" as MissionId));
});

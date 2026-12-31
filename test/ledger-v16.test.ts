import assert from "node:assert/strict";
import { test } from "node:test";
import { migrate } from "../packages/company/src/migrations.ts";
import { harness, omitSixteenth } from "./company-support.ts";

test("v16 strict schema, populated v15 rollback, upgrade and reopen; reject v17", t => {
  const h = harness(t);
  const { db, instanceId } = h.store;
  const history = "SELECT * FROM schema_migrations ORDER BY version";
  assert.equal(db.prepare(history).all().length, 16);
  assert.equal(db.prepare("SELECT strict FROM pragma_table_list WHERE name='progress'").get()?.strict, 1);
  omitSixteenth(db);
  const before = db.prepare(history).all();
  assert.equal(before.length, 15);
  const schema = "SELECT name,sql FROM sqlite_schema ORDER BY name";
  const ddl = db.prepare(schema).all();
  db.exec(`CREATE TEMP TRIGGER interrupt BEFORE INSERT ON main.schema_migrations WHEN NEW.version=16
    BEGIN SELECT RAISE(ABORT,'interrupt migration'); END`);
  assert.throws(() => migrate(db, instanceId), /interrupt migration/);
  assert.deepEqual(db.prepare(schema).all(), ddl);
  assert.deepEqual(db.prepare(history).all(), before);
  db.exec("DROP TRIGGER temp.interrupt");
  const upgraded = h.reopen().db.prepare(history).all();
  assert.deepEqual(upgraded.slice(0, 15), before);
  assert.equal(upgraded[15]?.version, 16);
  const next = h.reopen().db;
  assert.deepEqual(next.prepare(history).all(), upgraded);
  next.exec("INSERT INTO schema_migrations VALUES(17,'future',0)");
  assert.throws(() => migrate(next, instanceId), /Unsupported schema/);
});

test("origin identity, immutable attachment list, ordered links and FK", t => {
  const h = harness(t), s = h.store;
  const x = { channel: "tg", peerScope: "peer", inboundId: "1", rawRef: "ref", rawHash: "hash", attachmentsJson: "[]" };
  const first = s.recordOrigin(x);
  assert.deepEqual(s.recordOrigin(x), first);
  assert.throws(() => s.recordOrigin({ ...x, rawHash: "other" }), { code: "conflict" });
  assert.throws(() => s.recordOrigin({ ...x, attachmentsJson: "[1]" }), { code: "conflict" });
  assert.throws(() => s.recordOrigin({ ...x, attachmentsJson: "{}" }), { code: "bad_request" });
  const second = s.recordOrigin({ ...x, peerScope: "other" });
  const link = { targetKind: "task", targetId: "t", seq: 1, originId: first.id };
  s.linkOrigin({ ...link, seq: 2, originId: second.id });
  s.linkOrigin(link);
  assert.throws(() => s.linkOrigin(link), { code: "conflict" });
  assert.throws(() => s.db.exec("INSERT INTO origin_link VALUES('task','t',3,'missing')"), /FOREIGN KEY/);
  assert.deepEqual(h.reopen().listOriginsForTarget("task", "t").map(r => r.id), [first.id, second.id]);
});

const effect = { actionKey: "a", targetId: "t", epoch: 1, requestHash: "h", state: "planned", updatedAt: 1, resultRef: null } as const;
const step = { targetId: "t", epoch: 1, seq: 1, runId: "r", rev: 1, checkpointJson: "{}", digest: "h",
  expectedEpoch: 0, expectedRev: 0, prevSeq: 0 };
test("single writer CAS, rollback all three ledgers and resume across epoch", async t => {
  const h = harness(t), s = h.store;
  const watch = { scope: "w", cursor: "c", failures: 0, nextAt: 1, leaseUntil: 2, rev: 1, expectedRev: 0 };
  assert.throws(() => s.commitStep({ ...step, effect, watch: { ...watch, expectedRev: 1 } }), { code: "stale_version" });
  assert.equal(s.getEffectReceipt("a"), undefined);
  assert.equal(s.getLatestProgress("t"), undefined);
  assert.throws(() => s.commitStep({ ...step, checkpointJson: "{" }), { code: "bad_request" });
  const race = await Promise.allSettled([1, 2].map(() => Promise.resolve().then(() => s.commitStep({ ...step, effect, watch }))));
  assert.deepEqual(race.map(x => x.status), ["fulfilled", "rejected"]);
  const n = h.reopen();
  assert.equal(n.getWatchState("w")?.cursor, "c");
  assert.deepEqual(n.getEffectReceipt("a"), effect);
  const next = { ...step, expectedRev: 1, expectedEpoch: 1, prevSeq: 1, rev: 2, seq: 2 };
  assert.throws(() => n.commitStep({ ...next, seq: 3 }), { code: "conflict" });
  assert.throws(() => n.commitStep({ ...next, prevSeq: 0 }), { code: "stale_version" });
  n.commitStep(next);
  n.commitStep({ ...next, epoch: 2, seq: 1, rev: 3, expectedRev: 2, prevSeq: 2, runId: "new" });
  assert.equal(n.listProgress("t").length, 3);
  assert.throws(() => n.upsertEffectReceipt({ ...effect, state: "sent" }), { code: "stale_version" });
});

test("unknown survives restart, no retry or request mutation", t => {
  const h = harness(t), s = h.store;
  s.upsertEffectReceipt(effect);
  assert.throws(() => s.upsertEffectReceipt({ ...effect, state: "confirmed" }));
  s.upsertEffectReceipt({ ...effect, state: "sent" });
  s.upsertEffectReceipt({ ...effect, state: "unknown" });
  const n = h.reopen();
  assert.throws(() => n.upsertEffectReceipt({ ...effect, state: "sent" }));
  assert.throws(() => n.upsertEffectReceipt({ ...effect, state: "confirmed", requestHash: "new" }));
  n.upsertEffectReceipt({ ...effect, state: "confirmed", resultRef: "result" });
  assert.throws(() => n.upsertEffectReceipt({ ...effect, state: "unknown" }));
});

test("release CAS, defect aggregation, QA append only and SQL CHECK", t => {
  const s = harness(t).store;
  const release = { id: "u", oldBuild: "a", newBuild: "b", phase: "staged", manifestHash: "h", barrierJson: "{}", deadline: 1, rev: 1 } as const;
  s.upsertReleaseAttempt(release, 0);
  assert.throws(() => s.upsertReleaseAttempt(release, 0), { code: "stale_version" });
  s.upsertReleaseAttempt({ ...release, rev: 2, phase: "fencing" }, 1);
  assert.equal(s.getReleaseAttempt("u")?.phase, "fencing");
  const d = { fp: "fp", state: "suspect", nextAt: 1, evidenceRef: "ref", missionId: null, rev: 1 } as const;
  s.upsertDefect(d, 0);
  s.upsertDefect({ ...d, rev: 2 }, 1);
  assert.throws(() => s.upsertDefect(d, 0), { code: "stale_version" });
  assert.deepEqual(s.listDefects().map(r => r.count), [2]);
  const q = { missionId: "m", rev: 1, buildHash: "b", round: 1, departmentId: "qa", actorId: "a", state: "rejected", evidenceJson: "{}" } as const;
  s.recordQaReceipt(q);
  assert.throws(() => s.recordQaReceipt({ ...q, state: "passed" }), { code: "conflict" });
  s.recordQaReceipt({ ...q, round: 2, state: "passed" });
  assert.deepEqual(s.listQaReceipts("m").map(r => r.state), ["rejected", "passed"]);
  assert.throws(() => s.db.exec("UPDATE qa_receipt SET state='invalid'"), /CHECK/);
  assert.throws(() => s.db.exec("UPDATE defect SET state='invalid'"), /CHECK/);
});

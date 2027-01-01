import { test } from "node:test";
import assert from "node:assert/strict";
import { learningPolicy } from "@pios/learning";
import { changeDefectState, computeDefectFingerprint, createRoutineHealthGuard, isExcludedDefectCode,
  observeDefect, recentRestarts, reserveRestart } from "../apps/desktop/health-policy.ts";
import { createMissionPatrol } from "../apps/desktop/mission-patrol.ts";
import { harness, chat } from "./company-support.ts";

const base = { domain: "pios", component: "memory", phase: "health", code: "stuck", buildFamily: "v4.1" };
const hour = 3_600_000;
const disabled = { healthSnapshot: () => ({ enabled: false, state: "down", pendingCount: 12, lastError: null, recentRestarts: 0 }),
  restartOwned: () => assert.fail(), degradeLocal: () => assert.fail() };

test("同因跨项目只立一单；重复线索不确认，已立项和验收中只追加证据，关闭后按 24h 限流复发", t => {
  const h = harness(t), fp = computeDefectFingerprint(base), ids: string[] = [];
  const hooks = { onFileDefect: (_: unknown, id: string) => { ids.push(id); } };
  const observe = (evidenceRef: string, deterministic = false) => observeDefect(h.store, {
    ...base, evidenceRef, at: h.clock(), deterministic,
  }, hooks);
  const other = { ...base, code: " STUCK ", missionId: "b", input: "user", at: 42, runId: "r", path: "/abc" };
  assert.equal(computeDefectFingerprint(other), fp);
  assert.throws(() => computeDefectFingerprint({ ...base, component: "/tmp/abc" }));
  assert.equal(observe("mission-a:1").action, "suspect");
  assert.equal(observe("mission-a:1").action, "suspect");
  assert.equal(ids.length, 0);
  h.tick(600_000);
  assert.equal(observe("mission-b:2").action, "filed");
  const filed = h.store.getDefect(fp)!;
  h.reopen();
  observe("mission-c:3", true);
  assert.equal(h.store.getDefect(fp)?.count, filed.count + 1);
  changeDefectState(h.store, fp, "verifying");
  assert.equal(observe("mission-d:4").action, "verifying");
  assert.equal(h.store.getDefect(fp)?.evidenceRef, "mission-d:4");
  changeDefectState(h.store, fp, "closed");
  assert.equal(observe("mission-e:5", true).action, "deferred");
  assert.equal(h.store.getDefect(fp)?.nextAt, h.clock() + 24 * hour);
  assert.equal(ids.length, 1);
  h.tick(24 * hour);
  assert.equal(observe("mission-f:6").action, "filed");
  assert.equal(new Set(ids).size, 2);
});

test("鉴权、暂停、取消、睡眠和断网不登记；过期证据不确认", t => {
  const h = harness(t), hooks = { onFileDefect: () => assert.fail() };
  for (const code of ["unauthorized", "login_required", "login_failed", "paused", "cancelled", "sleep", "offline",
    "transport_failed", "dns_failed", "proxy_unavailable"]) {
    assert(isExcludedDefectCode("unavailable", code));
    assert.equal(observeDefect(h.store, { ...base, code, at: h.clock(), evidenceRef: "x", deterministic: true }, hooks).action, "excluded");
  }
  assert.deepEqual(h.store.listDefects(), []);
  assert.equal(h.store.getWatchState("defect_filing_budget"), undefined);
  for (const evidenceRef of ["a", "b"]) {
    assert.equal(observeDefect(h.store, { ...base, evidenceRef, at: h.clock() }, hooks).action, "suspect");
    h.tick(600_001);
  }
});

test("全局滑窗跨重启保留，小时内最多两单，顺延到期由既有巡检补投", t => {
  const h = harness(t), first = h.clock(), ids: string[] = [];
  const hooks = { onFileDefect: (_: unknown, id: string) => { ids.push(id); } };
  for (const code of ["first", "second", "third"]) {
    const item = observeDefect(h.store, { ...base, code, deterministic: true, at: h.clock(), evidenceRef: code }, hooks);
    assert.equal(item.action, code === "third" ? "deferred" : "filed");
    h.tick(1000);
  }
  const store = h.reopen(), delayed = store.getDefect(computeDefectFingerprint({ ...base, code: "third" }));
  assert.equal(delayed?.state, "confirmed"); assert.equal(delayed?.nextAt, first + hour);
  const guard = createRoutineHealthGuard({ store, ...hooks, hindsight: disabled, local: store.learning(learningPolicy) });
  const patrol = createMissionPatrol(store, () => assert.fail(), { sweepGhostMissions: () => [], isMissionBackingOff: () => false },
    undefined, { onRoutineTick: guard.tick });
  patrol.sweep(h.clock(), []); assert.equal(ids.length, 2);
  h.tick(hour - 3000); patrol.sweep(h.clock(), []); assert.equal(ids.length, 3);
  assert.equal(store.getDefect(delayed!.fp)?.state, "filed");
  assert.equal(store.getWatchState("hindsight_health"), undefined);
});

test("Hindsight 连败三次才重启，共享持久额度；第三轮止损、降级、仅记录一次", t => {
  const h = harness(t);
  let restarts = 0, degraded = 0, files = 0;
  const hindsight = { healthSnapshot: () => ({ enabled: true, state: "down", pendingCount: 3,
    lastError: "unavailable", recentRestarts: recentRestarts(h.store, h.clock()) }),
    restartOwned: () => { restarts++; }, degradeLocal: () => { degraded++; } };
  const make = () => createRoutineHealthGuard({ store: h.store, hindsight, local: h.store.learning(learningPolicy), onFileDefect: () => { files++; } });
  let guard = make();
  for (let i = 1; i <= 12; i++) {
    h.tick(30_000); guard.tick(h.clock());
    assert.equal(restarts, Math.min(2, Math.floor(i / 3)));
    assert.equal(degraded, i < 9 ? 0 : 1);
    if (i === 6) { h.reopen(); guard = make(); assert(!reserveRestart(h.store, h.clock())); }
  }
  assert.equal(files, 1); assert.equal(h.store.listDefects().length, 1);
  h.tick(hour); assert.equal(recentRestarts(h.store, h.clock()), 0);
});

test("每日纯规则反思：无证据不推进，有新证据且满一天才再次推进，模型零调用", t => {
  const h = harness(t), store = h.store, local = store.learning(learningPolicy);
  let modelCallCount = 0;
  const model = () => { modelCallCount++; throw Error("unexpected_model"); };
  const deps = { store, hindsight: disabled, local, onFileDefect: model, memoryModel: model, complete: model };
  const guard = createRoutineHealthGuard(deps), cursor = () => store.getWatchState("daily_rule_reflection");
  guard.tick(h.clock()); assert.equal(cursor(), undefined);
  store.failRun(chat(store, "first").id, "actual-failure"); h.tick(300_000); guard.tick(h.clock());
  assert.equal(cursor()?.rev, 1); assert(local.proposals().proposals.length > 0);
  store.failRun(chat(store, "second").id, "actual-failure"); h.tick(24 * hour - 1); guard.tick(h.clock());
  assert.equal(cursor()?.rev, 1); h.tick(1); guard.tick(h.clock()); assert.equal(cursor()?.rev, 2);
  h.tick(24 * hour); createRoutineHealthGuard(deps).tick(h.clock()); assert.equal(cursor()?.rev, 2);
  assert.equal(modelCallCount, 0);
});

test("本地积压停滞需连续三轮，断网打断计数，远程不触发本地重启", t => {
  const h = harness(t), store = h.store;
  const view = { enabled: true, local: false, state: "ready", pendingCount: 5, lastError: "unavailable", recentRestarts: 0 };
  let attempts = 0;
  const guard = createRoutineHealthGuard({ store, local: store.learning(learningPolicy), onFileDefect: () => assert.fail(),
    hindsight: { healthSnapshot: () => view, restartOwned: () => { attempts++; }, degradeLocal: () => assert.fail() } });
  const tick = () => { h.tick(30_000); guard.tick(h.clock()); };
  tick(); tick(); tick(); assert.equal(attempts, 0);
  view.local = true; tick(); tick(); view.lastError = "transport_failed"; tick();
  view.lastError = "unavailable"; tick(); tick(); assert.equal(attempts, 0);
  tick(); assert.equal(attempts, 1);
});

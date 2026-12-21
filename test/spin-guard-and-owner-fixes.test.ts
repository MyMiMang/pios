import assert from "node:assert/strict";
import { test } from "node:test";
import type { MissionId } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { RuntimeError } from "@pios/runtime";
import type { ActiveAttempt } from "../apps/desktop/gateway.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createSupervisor, WATCHDOG } from "../apps/desktop/supervisor.ts";
import { definitions } from "../apps/desktop/tool-definitions.ts";
import { createSpinGuard, isToolFailureResult } from "../packages/runtime/src/spin-guard.ts";
import { action, binding, engineer, harness, profile, project, rejects, start, taskRequest, worker } from "./company-support.ts";
import { api, chatReply, model, ok, selection, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";

test("spin-guard: ok:true 非失败、A↔B 来回震荡、交错读/失败编辑滑窗检测", () => {
  assert.equal(isToolFailureResult({ ok: true, error: "non-fatal warning" }), false);
  assert.equal(isToolFailureResult({ ok: true, exitCode: 1 }), false);

  // 2-step A<->B no-progress oscillation: [A, B, A, B, A, B] -> tool_spin
  const osc = createSpinGuard();
  for (let cycle = 0; cycle < 2; cycle++) {
    osc.after(osc.before("pi.read", { path: "a.ts" }), { value: { content: "A" } });
    osc.after(osc.before("pi.read", { path: "b.ts" }), { value: { content: "B" } });
  }
  osc.after(osc.before("pi.read", { path: "a.ts" }), { value: { content: "A" } });
  assert.throws(
    () => osc.after(osc.before("pi.read", { path: "b.ts" }), { value: { content: "B" } }),
    (err: unknown) => err instanceof RuntimeError && err.reason === "tool_spin" && err.code === "conflict",
  );

  // Changing output during A<->B alternation is real progress and does NOT trip
  const progressing = createSpinGuard();
  for (let step = 1; step <= 4; step++) {
    progressing.after(progressing.before("pi.read", { path: "a.ts" }), { value: { content: `A-${step}` } });
    progressing.after(progressing.before("pi.edit", { path: "a.ts" }), { value: { ok: true, step } });
  }

  // Sliding window (12 calls): same failing (tool, args) interleaved with reads trips on 3rd failure
  const win = createSpinGuard();
  win.after(win.before("pi.edit", { path: "x.ts", old: "a", next: "b" }), { value: { ok: false, error: "not found" } });
  win.after(win.before("pi.read", { path: "x.ts" }), { value: { ok: true, content: "v1" } });
  win.after(win.before("pi.edit", { path: "x.ts", old: "a", next: "b" }), { value: { ok: false, error: "not found" } });
  win.after(win.before("pi.ls", { path: "." }), { value: { ok: true, files: ["x.ts"] } });
  assert.throws(
    () => win.after(win.before("pi.edit", { path: "x.ts", old: "a", next: "b" }), { value: { ok: false, error: "not found" } }),
    (err: unknown) => err instanceof RuntimeError && err.reason === "tool_spin" && err.code === "conflict",
  );

  // If the same signature succeeds after 2 failures, prior failure count for that sig clears
  const recovered = createSpinGuard();
  recovered.after(recovered.before("pi.bash", { cmd: "npm test" }), { value: { exitCode: 1 } });
  recovered.after(recovered.before("pi.edit", { path: "fix.ts" }), { value: { ok: true } });
  recovered.after(recovered.before("pi.bash", { cmd: "npm test" }), { value: { exitCode: 1 } });
  recovered.after(recovered.before("pi.edit", { path: "fix2.ts" }), { value: { ok: true } });
  recovered.after(recovered.before("pi.bash", { cmd: "npm test" }), { value: { exitCode: 0 } });
  recovered.after(recovered.before("pi.bash", { cmd: "npm test" }), { value: { exitCode: 1 } });
});

test("supervisor P0-2 & P2-9: 审批等待超 150s 恢复不误杀 stalled/unknown_effects，休眠 30 分钟跳变不误杀 budgetExceeded", t => {
  const h = harness(t);
  const p = project(h.store, "审批恢复与休眠防误杀");
  const paused: MissionId[] = [];
  const sup = createSupervisor(h.store, id => { paused.push(id); }, () => {});

  // P0-2: waiting_approval > 150s -> respondApproval flips state='running' before tool heartbeat arrives -> sweep must refresh, not stall
  const w1 = worker(h.store, p);
  const live1: ActiveAttempt = {
    run: w1.employee, controller: new AbortController(), pending: new Set(["tool:ticket-1"]), ended: Promise.resolve(),
  };
  const active = new Map<string, ActiveAttempt>([[w1.employee.execSessionId, live1]]);
  sup.heartbeat(w1.employee, "tool");
  const card = h.store.createApproval({ runId: w1.employee.id, action, kind: "tool", expiresAt: h.clock() + 10 * 60_000 });
  sup.heartbeat(w1.employee, "waiting_approval");
  h.tick(200_000);
  h.store.respondApproval({ ...binding(card), decision: "approve" });
  sup.sweep(h.clock(), active, () => {});
  assert.equal(h.store.getRun(w1.employee.id).state, "running");
  assert.equal(live1.controller.signal.aborted, false);
  assert.deepEqual(paused, []);
  assert.equal(h.store.listIncidents({ taskId: w1.child.id }).some(i => i.kind === "stalled" || i.kind === "unknown_effects"), false);
  const beat = h.store.listActiveHeartbeats(p.root.id).find(b => b.runId === w1.employee.id);
  assert.equal(beat?.phase, "tool");
  assert.equal(beat?.lastHeartbeatAt, h.clock());

  // P2-9: 30-min laptop sleep jump is clamped to WATCHDOG.stallMs per interval, never falsely trips run_budget_exceeded
  const w2 = worker(h.store, p);
  const live2: ActiveAttempt = { run: w2.employee, controller: new AbortController(), pending: new Set(), ended: Promise.resolve() };
  active.set(w2.employee.execSessionId, live2);
  sup.heartbeat(w2.employee, "thinking");
  h.tick(60_000);
  sup.heartbeat(w2.employee, "tool");
  sup.sweep(h.clock(), active, () => {});
  h.tick(30 * 60_000);
  sup.heartbeat(w2.employee, "thinking");
  sup.sweep(h.clock(), active, () => {});
  assert.equal(h.store.getRun(w2.employee.id).state, "running");
  assert.equal(live2.controller.signal.aborted, false);
  assert.equal(h.store.listIncidents({ taskId: w2.child.id }).length, 0);
  assert.equal(WATCHDOG.taskMaxRunMs, 20 * 60_000);
});

test("owner-supervision P1-3/P1-4: 暂停项目拒重试、撤销陈旧 queued run、关闭老板升级工单且返回 missionId", t => {
  const h = harness(t);
  const p = project(h.store, "老板重试守卫");
  const w1 = worker(h.store, p);
  h.store.failRun(w1.employee.id, "upstream_unavailable");
  const inc1 = h.store.listIncidents({ taskId: w1.child.id })[0]!;
  h.store.escalateIncident(p.head.id, inc1.id, "executive", "升级给总经理");
  const execRun = start(h.store, p.root);
  h.store.escalateIncident(execRun.id, inc1.id, "owner", "升级给老板");

  // Paused mission rejects both ownerRetryTask and ownerSwitchModelAndRetry with code='paused'
  const pausedRes = h.store.pauseMission(p.root.id, p.root.epoch);
  for (const handle of pausedRes.draining) h.store.markRunDrained(handle.id, []);
  const pausedRoot = h.store.getMission(p.root.id);
  assert.equal(pausedRoot.controlState, "paused");
  rejects("paused", () => h.store.ownerRetryTask(w1.child.id, "尝试重试"));
  rejects("paused", () => h.store.ownerSwitchModelAndRetry(w1.child.id, engineer, "尝试切模型重试"));
  const resumedRoot = h.store.resumeMission(p.root.id, pausedRoot.epoch);
  const head2 = start(h.store, resumedRoot, h.store.getTask(p.parent.id));

  // ownerRetryTask closes owner-escalated incidents too (closeOwnerTaskIncidents)
  const retried1 = h.store.ownerRetryTask(w1.child.id, "老板批准重试");
  assert.equal(retried1.state, "queued");
  assert.equal(h.store.listIncidents({ taskId: w1.child.id }).every(i => i.state === "resolved"), true);

  // Stale queued run is cancelled before rev increments on ownerSwitchModelAndRetry
  const p2 = { ...p, root: resumedRoot, head: head2 };
  const w2 = worker(h.store, p2);
  h.store.failRun(w2.employee.id, "upstream_unavailable");
  const staleQueued = h.store.queueRun(taskRequest(h.store.getMission(p.root.id), h.store.getTask(w2.child.id)));
  assert.equal(h.store.getRun(staleQueued.id).state, "queued");
  const switched = h.store.ownerSwitchModelAndRetry(w2.child.id, engineer, "切模型并清理旧排队");
  assert.equal(h.store.getRun(staleQueued.id).state, "cancelled");
  assert.equal(switched.task.state, "queued");
  assert.equal(switched.task.rev, w2.child.rev + 1);

  // Active run on task cannot be retried; inactive role rejected even without selection
  const w3 = worker(h.store, p2);
  h.store.failRun(w3.employee.id, "upstream_unavailable");
  const activeRun = start(h.store, h.store.getMission(p.root.id), h.store.getTask(w3.child.id));
  assert.equal(activeRun.state, "running");
  rejects("conflict", () => h.store.ownerRetryTask(w3.child.id));
  h.store.failRun(activeRun.id, "upstream_unavailable");
  const inc3 = h.store.listIncidents({ taskId: w3.child.id }).find(i => i.state !== "resolved")!;
  const resolved = h.store.ownerResolveIncident(inc3.id, "核查关闭");
  assert.equal(resolved.state, "resolved");
  assert.equal(resolved.missionId, p.root.id);
  h.store.db.prepare("UPDATE roles SET status='retired' WHERE id=?").run(w3.child.ownerRoleId);
  rejects("conflict", () => h.store.ownerRetryTask(w3.child.id));
  rejects("conflict", () => h.store.ownerSwitchModelAndRetry(w3.child.id));

  const w4 = worker(h.store, p2);
  h.store.failRun(w4.employee.id, "upstream_unavailable");
  h.store.db.prepare("UPDATE departments SET lifecycle='archived' WHERE id=?").run(w4.child.departmentId);
  rejects("conflict", () => h.store.ownerRetryTask(w4.child.id));
  rejects("conflict", () => h.store.ownerSwitchModelAndRetry(w4.child.id));
});

test("commands & tool-definitions P2-11: 已封存部门拒设工作区且 task.switch_model.thinking 规范支持 null", async t => {
  const [switchDef] = definitions(["task.switch_model"], new Map());
  assert(switchDef);
  const props = switchDef.inputSchema.properties as Record<string, unknown>;
  assert.deepEqual(props.thinking, { type: ["string", "null"] });
  assert.equal(JSON.stringify(switchDef.inputSchema).includes("anyOf"), false);

  const mock = await server(t, (_body, res) => chatReply(res, "ok"));
  const f = fixture(t);
  const host = await startHost(f, {});
  const call = commandClient(host.bootstrap);
  try {
    ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(mock.url, "openai-compatible", [model("chat")]) }));
    ok(await call({ kind: "account.put", expectedRevision: 1, account: { channel: "loop", id: "a", auth: "api_key", proxyId: null }, secret: "local" }));
    ok(await call({ kind: "company.initialize", setup: {
      executive: { ...profile("派司", selection({ model: "chat" })), skillRefs: [], toolCaps: [] },
      allowedModels: [{ provider: "loop", model: "chat" }],
    } }));
    const dept = ok(await call({ kind: "department.create", name: "临时封存组", charter: "测试",
      head: { ...profile("组长", selection({ model: "chat" })), skillRefs: [], toolCaps: [] } }));
    ok(await call({ kind: "department.archive", departmentId: dept.id, expectedRev: dept.rev }));
    const denied = await call({ kind: "department.workspace.set", departmentId: dept.id, path: null });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, "conflict");
  } finally {
    await host.close();
  }
});

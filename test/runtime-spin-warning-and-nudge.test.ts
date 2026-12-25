import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { MissionTree } from "@pios/contracts";
import { createSpinGuard, SPIN_LIMITS, SPIN_WARN_LIMITS, type SpinWarning } from "../packages/runtime/src/spin-guard.ts";
import { type RunInput, RuntimeError } from "../packages/runtime/src/index.ts";
import { buildClosureNudge, canRetryClosureForRev, canYieldForRunningChildren, classifyFailureTier, createSelfHealController,
  evaluateInlineScopeRequest } from "../apps/desktop/self-heal.ts";
import { brief, chat, file, first, harness, profile, project, start, worker } from "./company-support.ts";
import { api, callTool, chatReply as say, configure, environment, model, selection, server, until } from "./runtime-support.ts";

function red(key: string) {
  return (e: unknown) => e instanceof RuntimeError && e.reason === key && e.code === "conflict";
}
function warning(w: SpinWarning | null, kind: SpinWarning["kind"]) {
  assert(w);
  assert.equal(w.kind, kind);
  assert.equal(w.level, "yellow");
  assert.equal(w.current, SPIN_WARN_LIMITS[kind]);
  assert.equal(w.limit, SPIN_LIMITS[kind]);
  assert(w.message.length && w.hint.length);
}

test("连续重复与非连续轮询分别发一次黄牌，红牌仍在第 5 次", () => {
  const g = createSpinGuard();
  const read = (i: number, value: unknown = "same") => g.after(g.before("pi.read", { path: `src/${i}.ts` }), { value });
  assert.equal(read(1), null);
  assert.equal(read(1), null);
  warning(read(1), "identicalCalls");
  assert.equal(read(1)?.kind === "identicalCalls", false);
  assert.throws(() => read(1), red("tool_spin"));
  assert.equal(read(1, "new content"), null);
  assert.equal(read(1, "new content"), null);
  warning(read(1, "new content"), "identicalCalls");
  const poll = createSpinGuard();
  const query = (i: number) => poll.after(poll.before("pi.read", { path: `src/${i}.ts` }), { value: "same" });
  for (const i of [1, 2, 1, 3]) assert.equal(query(i), null);
  warning(query(1), "pollRepeats");
  for (const i of [4, 1, 5]) assert.equal(query(i), null);
  assert.throws(() => query(1), red("tool_spin"));
});

test("相同失败与连续失败均预警；成功进展重新计数，红牌阈值不变", () => {
  const g = createSpinGuard();
  const attempt = () => g.before("pi.read", { path: "src/r.ts" });
  assert.equal(g.recordFailure(attempt()), null);
  warning(g.recordFailure(attempt()), "identicalFailures");
  assert.throws(() => g.recordFailure(attempt()), red("tool_spin"));
  g.after(attempt(), { value: { ok: true } });
  assert.equal(g.after(attempt(), { value: { ok: false } }), null);
  warning(g.after(attempt(), { value: { ok: false } }), "identicalFailures");
  const varied = createSpinGuard();
  const failure = (i: number) => varied.recordFailure(varied.before("pi.read", { i }));
  for (let i = 1; i < 4; i++) assert.equal(failure(i), null);
  warning(failure(4), "consecutiveFailures");
  assert.equal(failure(5), null);
  assert.throws(() => failure(6), red("tool_error_loop"));
});

test("首次探索不计冗余；第 12 次冗余预警、第 18 次红牌；写操作重置预警", () => {
  const lines = Array.from({ length: 12 }, (_, i) => `Checklist line ${i} with ample stable content already read in this attempt`).join("\n");
  const read = (g: ReturnType<typeof createSpinGuard>, i: number) => g.after(g.before("pi.read", { path: "README.md", offset: i }), { value: lines });
  const g = createSpinGuard();
  for (let i = 1; i < 13; i++) assert.equal(read(g, i), null);
  warning(read(g, 13), "redundantReadStreak");
  for (let i = 14; i < 19; i++) assert.equal(read(g, i), null);
  assert.throws(() => read(g, 19), red("tool_spin"));
  const reset = createSpinGuard();
  for (let i = 1; i < 13; i++) assert.equal(read(reset, i), null);
  warning(read(reset, 13), "redundantReadStreak");
  assert.equal(reset.after(reset.before("pi.write", { path: "note.txt" }), { value: "written" }), null);
  for (let i = 14; i < 25; i++) assert.equal(read(reset, i), null);
  warning(read(reset, 25), "redundantReadStreak");
});

async function directTurn(t: TestContext, role: "specialist" | "head" | "executive" | "chat", names: readonly string[],
  handler: Parameters<typeof server>[1], oneShot = false) {
  const mock = await server(t, handler);
  const { store, runtime } = environment(t);
  const pick = selection();
  await configure(runtime, api(mock.url, "openai-compatible", [model()]));
  store.initializeCompany({ executive: profile("总控", pick), allowedModels: [pick] });
  const opening = chat(store, `direct-${role}`);
  let run = opening;
  if (role !== "chat") {
    const root = store.openMission(opening.id, brief("催办", [{ department: { name: "研发", charter: "交付", kind: "standing", head: profile("组长", pick) },
      task: { title: "核查", instructions: "完成审查", criteriaIds: ["facts"] } }]));
    const parent = first(store.getMissionTree(root.id).tasks);
    if (role === "executive") run = start(store, root);
    else {
      run = start(store, root, parent);
      if (role === "specialist") {
        const hire = { ...profile("专员", pick), toolCaps: ["workspace.read"] };
        const child = first(store.staffAndAssign(run.id, [{ hire, task: { title: "检查", instructions: "检查资料", criteriaIds: ["facts"] } }]));
        run = start(store, root, child);
      }
    }
  }
  const session = runtime.createRunSession({ companyId: store.getCompany().id, run, role: store.getRoleVersion(run.roleVersionId),
    tools: names, abortSignal: new AbortController().signal, oneShot, ephemeral: false, assertLive() { assert.equal(store.getRun(run.id).state, "running"); } });
  const input: RunInput = { system: "派司", prompt: "开始工作", tools: names.map(name => ({ name, description: "处理交付", inputSchema: { type: "object" } })),
    async invoke() { return { value: "same" }; }, onDelta() {} };
  return { mock, run, input, session };
}

for (const [role, tool, needed] of [["specialist", "artifact.submit", 1], ["head", "task.report", 2], ["executive", "mission.complete", 1]] as const) {
  test(`direct ${role}：忘记收尾时同一对话原地催办 ${needed} 次并收口`, async t => {
    let requests = 0, closed = 0;
    const nudges: number[] = [];
    const h = await directTurn(t, role, [tool], (body, res) => {
      requests++;
      if (requests > 1) {
        const dialog = JSON.stringify(body.messages);
        assert.match(dialog, /开始工作/);
        assert.match(dialog, /我做完了/);
        assert.match(dialog, new RegExp(`催办-${requests - 1}`));
      }
      if (requests > needed) callTool(res, tool, {});
      else say(res, "我做完了");
    });
    const result = await h.session.execute({ ...h.input,
      beforeAccept: ({ text, nudgeCount, terminal }) => {
        assert.match(text, /我做完了/);
        assert.equal(terminal, false);
        return { nudge: `催办-${nudgeCount + 1}` };
      }, onClosureNudge: ({ count }) => nudges.push(count),
      async invoke(_ctx, name) { assert.equal(name, tool); closed++; return { value: { ok: true }, terminal: true }; },
    });
    assert.equal(closed, 1);
    assert.equal(requests, needed + 1);
    assert.deepEqual(nudges, needed === 1 ? [1] : [1, 2]);
    assert.equal(result.receipt.calls, requests);
  });
}

for (const [role, oneShot, max, expected] of [["chat", false, 2, 0], ["head", true, 2, 0], ["head", false, 9, 2], ["head", false, 0, 0]] as const) {
  test(`direct 催办门禁：${role} oneShot=${oneShot} max=${max}`, async t => {
    let requests = 0, checks = 0;
    const h = await directTurn(t, role, oneShot || role === "chat" ? [] : ["task.report"], (_, res) => { requests++; say(res, "仅有总结"); }, oneShot);
    const out = await h.session.execute({ ...h.input, maxClosureNudges: max, beforeAccept: ({ nudgeCount }) => {
      assert.equal(nudgeCount, checks++);
      return { nudge: "正式交付" };
    } });
    assert.equal(checks, expected);
    assert.equal(requests, 1 + expected);
    assert.equal(out.receipt.calls, requests);
  });
}

test("direct 工具黄牌同时透传给模型及事件回调，继续空转仍红牌", async t => {
  let count = 0;
  const warnings: SpinWarning[] = [];
  const h = await directTurn(t, "specialist", ["workspace.read"], (body, res) => {
    if (count === 3) {
      assert(Array.isArray(body.messages));
      const last: unknown = body.messages.at(-1);
      assert(last && typeof last === "object" && "role" in last && last.role === "tool" &&
        "content" in last && typeof last.content === "string");
      assert.deepEqual(JSON.parse(last.content), { result: "same", _piosSpinWarning: first(warnings) });
    }
    callTool(res, "workspace.read", { path: "README.md" }, `r${count++}`);
  });
  await assert.rejects(() => h.session.execute({ ...h.input, onSpinWarning: w => warnings.push(w) }), red("tool_spin"));
  warning(first(warnings), "identicalCalls");
  assert.equal(warnings.filter(w => w.kind === "identicalCalls").length, 1);
});

test("L0/L1/L2/L3 明确分级：任何老板标记覆盖软故障", () => {
  for (const [key, tier] of [["socket_timeout", "L0"], ["rate_limited", "L0"], ["missing_delivery", "L1"], ["tool_spin", "L1"],
    ["read_only_spin", "L1"], ["tool_error_loop", "L1"], ["stalled", "L1"], ["blocker_scope_request", "L2"], ["blocker_dependency", "L2"],
    ["unmerged_worktrees", "L2"], ["unknown_effects", "L3"], ["policy_violation", "L3"], ["login_required", "L3"],
    ["channel_quota_exhausted", "L3"], ["approval_timeout", "L3"], ["blocker_ambiguous_spec", "L3"], ["cancelled", "L3"], ["other", "L3"]] as const)
    assert.equal(classifyFailureTier(key), tier, key);
  for (const flag of ["requiresOwner", "requiresModelSwitch", "allAccountsExhausted"])
    assert.equal(classifyFailureTier("tool_spin", { [flag]: true }), "L3");
});

test("专员、组长、总控催办文案采用本轮可用 ID；组长可合法等待运行中的子任务", t => {
  const { store: s } = harness(t);
  const p = project(s, "催办文本"), w = worker(s, p);
  assert.match(buildClosureNudge(s, w.employee) ?? "", /artifact\.submit.*deliverable/);
  assert.equal(canYieldForRunningChildren(s.getMissionTree(p.root.id), p.head), true);
  assert.equal(buildClosureNudge(s, p.head), null);
  const a = s.submitArtifact(w.employee.id, file("交付"));
  s.verifyArtifact(a.id, { level: "checked" });
  s.finishRun(w.employee.id, a.id);
  assert.equal(canYieldForRunningChildren(s.getMissionTree(p.root.id), p.head), false);
  s.reviewTask(p.head.id, w.child.id, w.child.rev, "pass", "已核对");
  const head = buildClosureNudge(s, p.head);
  assert.match(head ?? "", /task\.report/);
  assert(head?.includes(a.id));
  const merge = buildClosureNudge(s, p.head, { unmergedWorktrees: [{ taskId: w.child.id, branch: "local/work" }] });
  assert.match(merge ?? "", /local\/work/);
  s.finishRun(p.head.id, a.id);
  const exec = start(s, p.root);
  s.reviewTask(exec.id, p.parent.id, p.parent.rev, "pass", "已验收");
  const boss = buildClosureNudge(s, exec);
  assert.match(boss ?? "", /mission\.complete/);
  assert(boss?.includes(a.id));
});

test("L1 同一 rev 自动退避两次；下一轮继承死因及草稿，第三次熔断且只升级一次", async t => {
  const { store: s } = harness(t);
  const p = project(s, "自动续跑"), w = worker(s, p);
  const wakes: string[] = [], escalations: string[] = [];
  const controller = createSelfHealController(s, id => wakes.push(id), { backoffMs: [0, 0],
    onEvent: (kind, detail) => { if (kind === "run.self_heal_exhausted") escalations.push(String(detail.escalateTo)); } });
  t.after(controller.dispose);
  const draft = s.submitArtifact(w.employee.id, { ...file("调查草稿"), kind: "draft" });
  s.saveCheckpoint(w.employee.id, { position: "已经核过证据" });
  let run = w.employee;
  for (const count of [1, 2]) {
    s.failRun(run.id, "tool_spin");
    assert.equal(controller.handleL1Failure(run, "tool_spin"), true);
    assert.equal(controller.handleL1Failure(run, "tool_spin"), false);
    await until(() => wakes.length === count);
    const task = first(s.getMissionTree(p.root.id).tasks.filter(t => t.id === w.child.id));
    assert.equal(task.rev, w.child.rev);
    assert.equal(task.state, "queued");
    run = start(s, p.root, task);
    const addon = controller.buildRetryBriefAddon(run);
    assert.match(addon ?? "", /tool_spin/);
    if (count === 1) { assert(addon?.includes(draft.id)); assert(addon?.includes("已经核过证据")); }
  }
  s.failRun(run.id, "tool_spin");
  assert.equal(controller.handleL1Failure(run, "tool_spin"), false);
  assert.equal(controller.handleL1Failure(run, "tool_spin"), false);
  assert.equal(s.isRunCircuitOpen(run.id), true);
  assert.deepEqual(escalations, ["head"]);
  assert.equal(s.countSelfHealEvents(p.root.id, "task", w.child.id, p.root.epoch, w.child.rev), 2);
  assert.deepEqual(wakes, [p.root.id, p.root.id, p.root.id]);
  const pending = new Set(s.pendingIncidentIds(p.root.id));
  assert(s.getMissionTree(p.root.id).incidents.some(i =>
    i.taskId === w.child.id && i.runId === run.id && i.supervisorRoleId === p.head.roleId && pending.has(i.id)));
});

test("终审自愈受合入门禁和同版本熔断约束；巡检只唤醒静默可推进项目", async t => {
  const { store: s, clock, tick } = harness(t);
  const p = project(s, "终审僵死");
  const a = s.submitArtifact(p.head.id, file("结果"));
  s.verifyArtifact(a.id, { level: "checked" });
  s.finishRun(p.head.id, a.id);
  let exec = start(s, p.root);
  s.reviewTask(exec.id, p.parent.id, p.parent.rev, "pass", "核对");
  s.failRun(exec.id, "missing_delivery");
  let unmerged = true;
  const wakes: string[] = [];
  const c = createSelfHealController(s, id => wakes.push(id), { backoffMs: [0, 0], ghostIdleMs: 5, ghostCooldownMs: 50,
    unmergedWorktreeTaskIds: () => unmerged ? [p.parent.id] : [] });
  t.after(c.dispose);
  assert.equal(c.handleL1Failure(exec, "missing_delivery"), false);
  unmerged = false;
  tick(10);
  assert.deepEqual(c.sweepGhostMissions(clock(), [exec.id]), []);
  assert.deepEqual(c.sweepGhostMissions(clock(), [], () => true), []);
  assert.deepEqual(c.sweepGhostMissions(clock(), []), [p.root.id]);
  assert.deepEqual(c.sweepGhostMissions(clock(), []), []);
  await until(() => wakes.length === 1);
  assert(s.getEventsAfter(0, 500).events.some(e => e.kind === "mission.ghost_wakeup" && e.entityId === p.root.id));
  assert.equal(canRetryClosureForRev(s, s.getMissionTree(p.root.id)), true);
  exec = start(s, p.root);
  s.failRun(exec.id, "missing_delivery");
  assert.equal(canRetryClosureForRev(s, s.getMissionTree(p.root.id)), false);
  assert.equal(c.handleL1Failure(exec, "missing_delivery"), true);
  await until(() => wakes.length === 2);
  assert.equal(canRetryClosureForRev(s, s.getMissionTree(p.root.id)), true);
  exec = start(s, p.root);
  s.failRun(exec.id, "missing_delivery");
  assert.equal(c.handleL1Failure(exec, "missing_delivery"), false);
  assert.equal(canRetryClosureForRev(s, s.getMissionTree(p.root.id)), false);
  assert.equal(s.countSelfHealEvents(p.root.id, "mission", p.root.id, p.root.epoch, p.root.rev), 2);
});

test("取消、暂停或 dispose 后不重排；未知副作用和老板违规工单阻断巡检", async t => {
  const { store: s, clock, tick } = harness(t);
  const p = project(s, "清理定时器"), w = worker(s, p);
  s.failRun(w.employee.id, "tool_spin");
  const wakes: string[] = [];
  const c = createSelfHealController(s, id => wakes.push(id), { backoffMs: [0, 0], ghostIdleMs: 0 });
  t.after(c.dispose);
  assert.equal(c.handleL1Failure(w.employee, "tool_spin"), true);
  c.cancelForMission(p.root.id);
  await delay(12);
  assert.deepEqual(wakes, []);
  assert.equal(c.handleL1Failure(w.employee, "tool_spin"), true);
  s.pauseMission(p.root.id, p.root.epoch);
  s.markRunDrained(p.head.id, ["uncertain-fixture"]);
  await delay(12);
  assert.deepEqual(wakes, []);
  const q = project(s, "违规阻断");
  s.failRun(q.head.id, "policy_violation", { kind: "policy_violation", severity: "critical" });
  tick(1000);
  assert.deepEqual(c.sweepGhostMissions(clock(), []), []);
  c.dispose();
  assert.equal(c.handleL1Failure(w.employee, "tool_spin"), false);
});

test("范围预检规范化且支持声明、补批、历史秒批、待处理边界；敏感区和迁移不可秒批", t => {
  const { store: s } = harness(t);
  const p = project(s, "并行范围"), a = worker(s, p), b = worker(s, p, a.child.ownerRoleId);
  const tree = s.getMissionTree(p.root.id);
  const aTask = { ...a.child, spec: { ...a.child.spec, instructions: "核对资料\n禁改 `apps/desktop/host.ts`\nDo not modify `docs/*`" } };
  const bTask = { ...b.child, spec: { ...b.child.spec, instructions: "仅允许写入 `src/parallel/**`" }, reviewNote: "补充范围「src/reviewed」" };
  const i = s.openIncident(b.employee.id, { kind: "run_failed", severity: "warning", detail: { blockerKind: "scope_request", requestedPath: "src/pending" } });
  const input = { tree: { ...tree, tasks: [p.parent, aTask, bTask], incidents: [i] } satisfies MissionTree, task: aTask,
    reason: "补充单测", autoApprovedScopes: { [bTask.id]: ["src/granted"] } };
  const scope = (requestedPath: string) => evaluateInlineScopeRequest({ ...input, requestedPath });
  assert.deepEqual(scope(" ./test//extra.ts/ "), { approved: true, grantedPath: "test/extra.ts" });
  for (const path of ["SRC/PARALLEL/one.ts", "src/reviewed/a.ts", "src/granted/one.ts", "src/pending", "src"]) {
    const result = scope(path);
    assert(!result.approved);
    assert.equal(result.reason, "scope_conflict", path);
    assert(result.conflicts?.some(c => c.aTaskId === bTask.id || c.bTaskId === bTask.id));
  }
  for (const path of ["../bad", "/outside", "C:/outside", "C:outside", "./Ｄ:\\outside", "\\\\server\\share",
    "./", "././", "dir/*.ts", "dir/x?.ts", "dir/{a,b}.ts", "dir/[ab].ts"]) {
    const r = scope(path);
    assert(!r.approved && r.reason === "invalid_path", path);
  }
  for (const path of [".git/config", ".agents/policy", "dir/.ENV.example", "backups/state.sqlite-journal", "dir/cert.pem", "runtime-v1.json",
    "packages/company/src/migrations.ts", "packages/company/src/schema-v9.ts", "packages/company"]) {
    const r = scope(path);
    assert(!r.approved && r.reason === "protected_path", path);
  }
  for (const path of ["apps/desktop/host.ts", "apps/desktop", "docs/readme.md"]) {
    const r = scope(path);
    assert(!r.approved && r.reason === "forbidden_by_task", path);
  }
});

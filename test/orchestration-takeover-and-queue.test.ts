import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { incidentInbox, ready } from "../apps/desktop/dispatch.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createMissionPatrol } from "../apps/desktop/mission-patrol.ts";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { createRepoQueue } from "../apps/desktop/repo-queue.ts";
import { createSelfHealController, guarded } from "../apps/desktop/self-heal.ts";
import { createSupervisor } from "../apps/desktop/supervisor.ts";
import { openCompanyWithWriter, type CompanyStore } from "../packages/company/src/index.ts";
import type { Mission, MissionId, ModelRouteSnapshot, Run, RunId } from "../packages/contracts/src/index.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { acquireWriter, commandClient, runtimeFiles } from "../packages/platform/src/index.ts";
import { createRuntime } from "../packages/runtime/src/index.ts";
import { brief, chat, first, formation, harness, pool, profile, project, start, worker } from "./company-support.ts";
import { api, array, callTool, configure, model, obj, ok, selection, server, until } from "./runtime-support.ts";
import { artifact, currentProviderTurn, parseProviderPrompt } from "./scenario.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

function yieldHead(store: CompanyStore, run: Run) {
  const usage = { inputTokens: null, outputTokens: null };
  const fast = { requested: run.modelSnapshot.fast, dispatched: false, observed: "standard" } as const;
  store.settleModelRun(run.id, { text: "等待组内处置", receipt: {
    route: { selected: run.modelSnapshot, sent: run.modelSnapshot, transport: "test", providerReportedModel: null,
      accountScope: "test-profile" as ModelRouteSnapshot["accountScope"], accountGeneration: 0,
      endpointRef: "test-endpoint" as ModelRouteSnapshot["endpointRef"], fast },
    usage, calls: 1, observations: [{ reportedModel: null, fast, usage }],
  } }, { type: "yield" });
}

const latestEvents = (s: CompanyStore, id: MissionId, kind: string) =>
  s.getEventsAfter(0, 500).events.filter(e => e.missionId === id && e.kind === kind);

function childIncident(s: CompanyStore, id: MissionId, attempt: Run) {
  return first(s.getMissionTree(id).incidents.filter(i => i.runId === attempt.id));
}

test("组长软故障不抢走子工单；无待投递工单时自愈重排也会派发组长", t => {
  const { store: s } = harness(t);
  const p = project(s, "组长续跑"), w = worker(s, p);
  s.failRun(w.employee.id, "stalled");
  const incident = childIncident(s, p.root.id, w.employee);
  s.failRun(p.head.id, "stalled");
  assert.equal(childIncident(s, p.root.id, w.employee).supervisorRoleId, p.head.roleId);
  assert.equal(childIncident(s, p.root.id, w.employee).escalatedTo, null);
  assert(s.pendingIncidentIds(p.root.id).includes(incident.id));
  const headRequest = { kind: "task", taskId: p.parent.id, expectedEpoch: p.root.epoch, expectedRev: p.parent.rev };
  assert(!ready(s.getMissionTree(p.root.id), new Set()).some(r => r.kind === "task" && r.taskId === p.parent.id));
  const queued = s.systemSelfHealRequeueTask(p.parent.id, p.head.id, "stalled", "续接统筹任务");
  assert.equal(queued.rev, p.parent.rev);
  const tree = s.getMissionTree(p.root.id);
  assert.deepEqual(ready(tree, new Set()), [headRequest]);
  assert.deepEqual(ready(tree, new Set(), { blockedTaskIds: new Set([p.parent.id]) }), []);
});

test("通知中的组长失败会重投同一工单；运行中和成功后都不重复投递", t => {
  const { store: s } = harness(t);
  const p = project(s, "通知重投"), w = worker(s, p);
  s.failRun(w.employee.id, "stalled");
  const item = childIncident(s, p.root.id, w.employee);
  assert(s.pendingIncidentIds(p.root.id).includes(item.id));
  s.notifyIncidents(p.head, [item.id]);
  assert(!s.pendingIncidentIds(p.root.id).includes(item.id));
  s.failRun(p.head.id, "stalled");
  assert(s.pendingIncidentIds(p.root.id).includes(item.id));
  const head = s.systemSelfHealRequeueTask(p.parent.id, p.head.id, "stalled", "原组长接回");
  const retry = start(s, p.root, head);
  assert(incidentInbox(s.getMissionTree(p.root.id), retry).some(i => i.id === item.id));
  s.notifyIncidents(retry, [item.id]);
  assert(!s.pendingIncidentIds(p.root.id).includes(item.id));
  yieldHead(s, retry);
  assert.equal(s.getRun(retry.id).state, "succeeded");
  assert.notEqual(childIncident(s, p.root.id, w.employee).state, "resolved");
  assert(!s.pendingIncidentIds(p.root.id).includes(item.id));
  assert.deepEqual(latestEvents(s, p.root.id, "incident.notified").map(e => e.payload.supervisorRunId), [p.head.id, retry.id]);
});

test("专员上下文超限只续跑一次，提示接续分支，耗尽时重开工单交组长", async t => {
  const { store: s } = harness(t);
  const p = project(s, "上下文续接"), w = worker(s, p), branch = "fixture/worker-branch";
  yieldHead(s, p.head);
  const wakes: MissionId[] = [];
  const heal = createSelfHealController(s, id => wakes.push(id), { backoffMs: [5, 5], maxRetriesPerRev: 2,
    worktrees: { forTask: id => id === w.child.id ? { branch } : null } });
  t.after(heal.dispose);
  const failed = s.failRun(w.employee.id, "context_too_long");
  assert.equal(guarded(s.getMissionTree(p.root.id)), false);
  assert.equal(heal.handleL1Failure(failed, "context_too_long"), true);
  await until(() => wakes.length === 1);
  const retry = start(s, p.root, s.getTask(w.child.id));
  assert.notEqual(retry.execSessionId, failed.execSessionId);
  const addon = heal.buildRetryBriefAddon(retry) ?? "";
  for (const text of ["context_too_long", "干净会话续接", "不要重做", branch, "task.report_blocker",
    "禁止重读 HANDOFF、ARCHITECTURE、CODE_MAP 等大文档或重扫全仓，直接按 nextStep 推进"]) assert(addon.includes(text), addon);
  const exhausted = s.failRun(retry.id, "context_too_long");
  assert.equal(heal.handleL1Failure(exhausted, "context_too_long"), false);
  assert.deepEqual(wakes, [p.root.id, p.root.id]);
  assert.equal(heal.isMissionBackingOff(p.root.id), false);
  assert.equal(latestEvents(s, p.root.id, "run.self_heal_scheduled").length, 1);
  assert.equal(first(latestEvents(s, p.root.id, "run.self_heal_exhausted")).payload.escalateTo, "head");
  const incident = childIncident(s, p.root.id, exhausted), tree = s.getMissionTree(p.root.id);
  assert(!guarded(tree));
  assert.equal(incident.state, "open");
  assert.equal(incident.supervisorRoleId, p.head.roleId);
  assert.equal(incident.escalatedTo, null);
  assert.deepEqual(tree.approvals, []);
  const pending = new Set(s.pendingIncidentIds(p.root.id));
  assert(pending.has(incident.id));
  assert.deepEqual(ready(tree, pending).map(r => r.kind === "task" && r.taskId), [p.parent.id]);
});

test("代码巡检不打断正常推进，先向组长重投冲突工单，熔断后才受限唤醒大脑", t => {
  const h = harness(t), s = h.store;
  const p = project(s, "巡检分级"), w = worker(s, p);
  const wakes: ReturnType<typeof ready>[] = [], order: string[] = [];
  const schedule = (id: MissionId) => wakes.push(ready(s.getMissionTree(id), new Set(s.pendingIncidentIds(id))));
  const heal = createSelfHealController(s, schedule, { ghostIdleMs: 100_000 });
  t.after(heal.dispose);
  const patrol = createMissionPatrol(s, schedule, {
    isMissionBackingOff: heal.isMissionBackingOff,
    sweepGhostMissions(at, ids) { order.push("ghosts"); return heal.sweepGhostMissions(at, ids); },
  }, { reconcile() { order.push("queue"); } }, { patrolIntervalMs: 0, headTakeoverIdleMs: 10,
    headTakeoverCooldownMs: 100, brainEscalationIdleMs: 20, stalledHeadEscalationMs: 10_000,
    brainEscalationCooldownMs: 100, maxBrainEscalationsPerEpoch: 2 });
  const sweep = (ms: number, active: readonly RunId[] = []) => { h.tick(ms); patrol.sweep(h.clock(), active); };
  for (let i = 0; i < 3; i++) {
    s.recordHeartbeat(w.employee.id, "streaming");
    sweep(30, [p.head.id, w.employee.id]);
  }
  assert.deepEqual(order, ["queue", "ghosts", "queue", "ghosts", "queue", "ghosts"]);
  assert.equal(wakes.length, 0);
  assert.equal(latestEvents(s, p.root.id, "mission.brain_escalation").length, 0);

  s.failRun(w.employee.id, "blocker_dependency", { kind: "conflict", severity: "warning" });
  const conflict = childIncident(s, p.root.id, w.employee);
  s.notifyIncidents(p.head, [conflict.id]);
  yieldHead(s, p.head);
  assert(!s.pendingIncidentIds(p.root.id).includes(conflict.id));
  sweep(21);
  assert.equal(first(latestEvents(s, p.root.id, "mission.head_takeover")).payload.headTaskId, p.parent.id);
  assert.equal(childIncident(s, p.root.id, w.employee).supervisorRoleId, p.head.roleId);
  assert(s.pendingIncidentIds(p.root.id).includes(conflict.id));
  assert.deepEqual(wakes.map(r => r.map(a => a.kind)), [["task"]]);
  sweep(5);
  assert.equal(wakes.length, 1);

  let failed: Run | undefined;
  for (let turn = 0; turn < 3; turn++) {
    const head = start(s, p.root, s.getTask(p.parent.id));
    failed = s.failRun(head.id, "stalled");
    if (turn < 2) s.systemSelfHealRequeueTask(p.parent.id, head.id, "stalled", "组长续跑");
  }
  assert(failed && s.isRunCircuitOpen(failed.id));
  sweep(21);
  assert.deepEqual(wakes.map(r => r.map(a => a.kind)), [["task"], ["mission"]]);
  const escalations = () => latestEvents(s, p.root.id, "mission.brain_escalation");
  assert.equal(first(escalations()).payload.headTaskId, p.parent.id);
  assert.equal(childIncident(s, p.root.id, w.employee).escalatedTo, "executive");
  sweep(50);
  assert.equal(escalations().length, 1);
  sweep(51);
  assert.equal(escalations().length, 2);
  sweep(101);
  assert.equal(escalations().length, 2);
  assert.equal(wakes.length, 3);
});

test("卡住的 draining 超时强制停稳，只发一次审计和队列释放回调", t => {
  const h = harness(t), s = h.store, p = project(s, "暂停兜底");
  const forced: RunId[] = [], controller = new AbortController();
  const watch = createSupervisor(s, () => assert.fail("项目已暂停中"), () => {}, {
    drainMaxMs: 10, onDrainForced(run) { forced.push(run.id); },
  });
  assert.equal(s.pauseMission(p.root.id, p.root.epoch).mission.controlState, "pausing");
  const active = new Map([[p.head.execSessionId, { run: p.head, controller, pending: new Set<string>(), ended: Promise.resolve() }]]);
  h.tick(9);
  watch.sweep(h.clock(), active, () => {});
  assert.equal(s.getRun(p.head.id).state, "draining");
  assert.equal(controller.signal.aborted, false);
  h.tick(1);
  watch.sweep(h.clock(), active, () => {});
  watch.sweep(h.clock() + 100, active, () => {});
  assert.equal(controller.signal.aborted, true);
  assert.equal(s.getMission(p.root.id).controlState, "paused");
  assert.equal(s.getRun(p.head.id).state, "paused");
  assert.equal(s.listActiveHeartbeats().some(beat => beat.runId === p.head.id), false);
  assert.deepEqual(forced, [p.head.id]);
  assert.deepEqual(latestEvents(s, p.root.id, "run.drain_forced").map(e => [e.payload.runId, e.payload.elapsedMs]), [[p.head.id, 10]]);
});

function makeRepo(base: string) {
  const dir = realpathSync(base), repo = join(dir, "repository"), nested = join(repo, "module");
  mkdirSync(nested, { recursive: true });
  execFileSync("git", ["init", "--quiet", "--template="], { cwd: repo,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  return { repo, nested };
}

test("宿主按仓根 FIFO 排队，主台显示等待与冲突，真实终审结项后逐个接力", async t => {
  const names = ["A", "B", "C"] as const;
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>(names.map(id => [id, Promise.withResolvers<void>()]));
  let close: (() => Promise<void>) | undefined;
  t.after(async () => { for (const gate of gates.values()) gate.resolve(); await close?.(); });
  const f = fixture(t), { repo, nested } = makeRepo(f.testBase), seen: string[] = [];
  const lead = selection({ model: "lead" });
  const mocked = await server(t, async (body, res) => {
    const { text, toolMessages } = currentProviderTurn(body);
    const { payload: input } = parseProviderPrompt(text);
    const replies = toolMessages.map(row => obj(JSON.parse(String(row.content))));
    if (typeof input.request === "string") {
      const title = input.request, assignment = formation(`组${title}`, "project");
      assert("head" in assignment.department && gates.has(title));
      return callTool(res, "mission.open", { mission: { ...brief(title, [{ ...assignment,
        department: { ...assignment.department, head: profile("组长", lead) } }]), goal: title, workspaceDir: title === "B" ? nested : repo } });
    }
    const key = String(input.goal), gate = gates.get(key);
    assert(gate);
    if (body.model === "lead") {
      if (!replies.length) {
        seen.push(key);
        await gate.promise;
        if (!res.destroyed) return callTool(res, "artifact.submit", { artifact: artifact(`交付 ${key}`) });
        return;
      }
      return callTool(res, "task.report", { result: first(replies).id }, "report");
    }
    const child = first(array(input.children).map(obj));
    if (!replies.length) return callTool(res, "task.review", { taskId: child.id, expectedRev: child.rev, decision: "pass", note: "核对通过" });
    return callTool(res, "mission.complete", { result: obj(child.result).id }, "complete");
  });
  const host = await startHost(f);
  close = host.close;
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "workspace.dir.set", path: repo }));
  const route = ok(await call({ kind: "channel.put", channel: api(mocked.url, "openai", [model(), model("lead")]), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: route.revision,
    account: { channel: "loop", id: "only", auth: "api_key", proxyId: null }, secret: "local-only" }));
  ok(await call({ kind: "company.initialize", setup: { executive: profile("大脑", selection()), allowedModels: [selection(), lead] } }));
  const view = async () => ok(await call({ kind: "console.snapshot" }));
  const root = async (id: MissionId) => ok(await call({ kind: "mission.tree", missionId: id })).root;
  const launch = async (title: string) => {
    ok(await call({ kind: "message.submit", message: { clientId: title, content: title, chatLane: "brain" } }));
    return poll(async () => (await view()).missions.find(m => m.title === title));
  };
  const a = await launch("A"), b = await launch("B"), c = await launch("C");
  await until(() => seen.includes("A"));
  assert.deepEqual(seen, ["A"]);
  assert.equal((await root(a.id)).controlState, "active");
  assert.equal((await root(b.id)).controlState, "paused");
  assert.equal((await root(c.id)).controlState, "paused");
  const queued = (await view()).missionQueue;
  assert(queued?.[b.id] && queued[c.id]);
  assert.deepEqual(Object.values(queued).map(e => [e.position, e.waitingOnMissionId, e.waitingOnTitle, e.repoRoot]),
    [[1, a.id, "A", repo], [2, a.id, "A", repo]]);
  const blocked = await call({ kind: "mission.resume", missionId: b.id, expectedEpoch: b.epoch });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "conflict");
  assert.match(blocked.detail ?? "", /「A」.*第 1 位.*自动接力/);

  gates.get("A")?.resolve();
  await poll(async () => (await root(a.id)).controlState === "completed" && seen.includes("B") ? true : undefined);
  const afterA = (await view()).missionQueue;
  assert.equal(afterA?.[b.id], undefined);
  assert.equal(afterA?.[c.id]?.position, 1);
  assert.equal(afterA?.[c.id]?.waitingOnMissionId, b.id);
  assert.equal((await root(b.id)).controlState, "active");
  gates.get("B")?.resolve();
  await poll(async () => (await root(b.id)).controlState === "completed" && seen.includes("C") ? true : undefined);
  assert.equal((await root(c.id)).controlState, "active");
  assert.equal((await view()).missionQueue, undefined);
  assert.deepEqual(seen, ["A", "B", "C"]);
  gates.get("C")?.resolve();
  await poll(async () => (await root(c.id)).controlState === "completed" ? true : undefined);
});

test("重开独立账本和队列后保留顺位；取消前单能接力，隔离或忽略目录互不占位", async t => {
  let close = () => {};
  t.after(() => close());
  const f = fixture(t), { repo, nested } = makeRepo(f.testBase), scheduled: MissionId[] = [];
  const scratch = join(repo, "scratch", "tmp");
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(repo, ".gitignore"), "/scratch/\n");
  const open = () => {
    const writer = acquireWriter(f), store = openCompanyWithWriter(writer);
    close = store.close;
    const config = createPiWorkspaceConfig(writer), workspaces = createMissionWorkspaces(writer.root, config);
    return { store, workspaces, config, queue: createRepoQueue(writer.root, store, workspaces, id => scheduled.push(id)) };
  };
  let h = open();
  h.store.initializeCompany({ executive: profile("大脑"), allowedModels: pool });
  h.config.set(nested);
  function launch(title: string, path: string | null) {
    const { store, workspaces, queue } = h;
    const m = store.openMission(chat(store, title).id, brief(title, []));
    workspaces.bindForMission(m.id, m.title, path, true);
    queue.onMissionOpened(m.id);
    return store.getMission(m.id);
  }
  for (const [title, path] of [["自动隔离先开", null], ["忽略目录先开", scratch]] as const) {
    const m = launch(title, path);
    assert.equal(m.controlState, "active");
    assert.equal(h.workspaces.getForMission(m.id)?.autoCreated, path === null);
  }
  const excluded = join(repo, "excluded");
  mkdirSync(excluded);
  mkdirSync(join(repo, ".git", "info"), { recursive: true });
  writeFileSync(join(repo, ".git", "info", "exclude"), "/excluded/\n");
  assert.equal(launch("本地忽略目录", excluded).controlState, "active");
  const a = launch("头单", repo), b = launch("队首", nested), c = launch("队尾", repo);
  assert.equal(a.controlState, "active");
  assert.equal(b.controlState, "paused");
  assert.equal(c.controlState, "paused");
  assert.equal(launch("自动隔离后开", null).controlState, "active");
  assert.equal(launch("忽略目录后开", scratch).controlState, "active");
  const before = h.queue.snapshot();
  const startTime = performance.now();
  const tick = new Promise<number>(resolve => setImmediate(() => resolve(performance.now() - startTime)));
  await Promise.all(Array.from({ length: 12 }, async () => assert.deepEqual(h.queue.snapshot(), before)));
  const lag = await tick;
  t.diagnostic(`12 queue snapshots: ${lag.toFixed(2)} ms`);
  assert.ok(lag < 100);
  const saved = array(JSON.parse(readFileSync(join(f.root, "run", "repo-queue.json"), "utf8"))).map(obj);
  assert.deepEqual(saved.map(w => w.id), [b.id, c.id]);
  close();
  h = open();
  h.queue.reconcile();
  assert.deepEqual(h.queue.snapshot(), before);
  assert.deepEqual(scheduled, []);
  h.store.cancelMission(a.id, a.epoch);
  h.queue.onMissionReleased(a.id);
  assert.equal(h.store.getMission(b.id).controlState, "active");
  assert.equal(h.queue.snapshot()[c.id]?.position, 1);
  h.store.cancelMission(b.id, h.store.getMission(b.id).epoch);
  h.queue.reconcile();
  assert.equal(h.store.getMission(c.id).controlState, "active");
  assert.deepEqual(scheduled, [b.id, c.id]);
  assert.equal(latestEvents(h.store, b.id, "mission.queue_promoted").length, 1);
  assert.equal(latestEvents(h.store, c.id, "mission.queue_promoted").length, 1);
  for (const title of ["plain-one", "plain-two"]) {
    const dir = join(f.testBase, title);
    mkdirSync(dir);
    assert.equal(launch(title, dir).controlState, "active");
  }
  assert.deepEqual(h.queue.snapshot(), {});
});

type SeedState = "active" | "paused" | "cancelled" | "owner-blocked" | "unknown-effects";
async function resumeFixture(t: TestContext, before: SeedState, after: SeedState) {
  const gates = new Map(["M1", "M2"].map(title => [title, Promise.withResolvers<void>()]));
  let close: (() => Promise<void>) | undefined;
  t.after(async () => { for (const gate of gates.values()) gate.resolve(); await close?.(); });
  const f = fixture(t), { repo, nested } = makeRepo(f.testBase), seen: string[] = [];
  const lead = selection({ model: "lead" });
  const mock = await server(t, async (body, res) => {
    const { text, toolMessages } = currentProviderTurn(body);
    const { payload: input } = parseProviderPrompt(text);
    const replies = toolMessages.map(row => obj(JSON.parse(String(row.content))));
    const title = String(input.goal), gate = gates.get(title);
    assert(gate, title);
    if (body.model === "lead") {
      if (replies.length) return callTool(res, "task.report", { result: first(replies).id }, "report");
      seen.push(title);
      await gate.promise;
      if (!res.destroyed) callTool(res, "artifact.submit", { artifact: artifact(`交付 ${title}`) });
      return;
    }
    const child = first(array(input.children).map(obj));
    if (!replies.length) return callTool(res, "task.review", { taskId: child.id, expectedRev: child.rev, decision: "pass", note: "核对通过" });
    return callTool(res, "mission.complete", { result: obj(child.result).id }, "complete");
  });
  const writer = acquireWriter(f), store = openCompanyWithWriter(writer, f);
  let a: Mission, b: Mission;
  try {
    await configure(createRuntime(store.instanceId, runtimeFiles(writer)), api(mock.url, "openai", [model(), model("lead")]));
    store.initializeCompany({ executive: profile("大脑", selection()), allowedModels: [selection(), lead] });
    const config = createPiWorkspaceConfig(writer);
    config.set(repo);
    const workspaces = createMissionWorkspaces(writer.root, config);
    function seed(title: string, dir: string, state: SeedState) {
      const assignment = formation(`组${title}`, "project");
      assert("head" in assignment.department);
      const root = store.openMission(chat(store, title).id, {
        ...brief(title, [{ ...assignment, department: { ...assignment.department, head: profile("组长", lead) } }]), goal: title,
      });
      workspaces.bindForMission(root.id, title, dir, true);
      // These projects predate the resume request and have no queue row yet.
      if (state === "active") return root;
      if (state === "cancelled") return store.cancelMission(root.id, root.epoch);
      const attempt = state === "owner-blocked" || state === "unknown-effects"
        ? start(store, root, first(store.getMissionTree(root.id).tasks)) : undefined;
      if (attempt && state === "owner-blocked")
        store.failRun(attempt.id, "quota_exhausted", { kind: "run_failed", severity: "error", escalatedTo: "owner" });
      const { mission } = store.pauseMission(root.id, root.epoch);
      return attempt && state === "unknown-effects" ? store.markRunDrained(attempt.id, ["fixture.operation"]) : mission;
    }
    a = seed("M1", repo, before);
    b = seed("M2", nested, after);
  } finally { store.close(); }
  const host = await startHost(f);
  close = host.close;
  const call = commandClient(host.bootstrap);
  const view = async () => ok(await call({ kind: "console.snapshot" }));
  const tree = async (id: MissionId) => ok(await call({ kind: "mission.tree", missionId: id }));
  const resume = (m: Mission) => call({ kind: "mission.resume", missionId: m.id, expectedEpoch: m.epoch });
  const events = async (id: MissionId, kind: string) => ok(await call({ kind: "events.after", cursor: 0, limit: 500 })).events
    .filter(e => e.missionId === id && e.kind === kind);
  const promote = async () => {
    gates.get(a.title)?.resolve();
    await poll(async () => (await tree(a.id)).root.controlState === "completed" && seen.includes(b.title) ? true : undefined);
    assert.equal((await tree(b.id)).root.controlState, "active");
    assert.equal((await view()).missionQueue?.[b.id], undefined);
    assert.equal((await events(b.id, "mission.queue_promoted")).length, 1);
  };
  return { a, b, call, view, tree, resume, events, promote, seen, repo };
}

test("同仓人工暂停项目恢复时按序入队，重复恢复报顺位，前单结项后接力", async t => {
  const h = await resumeFixture(t, "paused", "paused");
  const { a, b } = h;
  assert.equal(ok(await h.resume(a)).controlState, "active");
  await until(() => h.seen.includes(a.title));
  const queued = ok(await h.resume(b));
  assert.equal(queued.controlState, "paused");
  assert.equal(queued.epoch, b.epoch);
  const entry = (await h.view()).missionQueue?.[b.id];
  assert(entry);
  assert.deepEqual([entry.position, entry.waitingOnMissionId, entry.repoRoot], [1, a.id, h.repo]);
  assert.deepEqual((await h.events(b.id, "mission.queue_enqueued")).map(e => e.payload),
    [{ by: "owner", reason: "repo_queued", waitingOnMissionId: a.id, epoch: b.epoch, queuedAt: entry.queuedAt }]);
  const repeated = await h.resume(b);
  assert.equal(repeated.ok, false);
  assert.equal(repeated.code, "conflict");
  assert.match(repeated.detail ?? "", /「M1」.*第 1 位/);
  assert.deepEqual(h.seen, [a.title]);
  await h.promote();
});

test("取消的项目恢复到新代次后同仓排队，前单结项后接力", async t => {
  const h = await resumeFixture(t, "active", "cancelled");
  const { a, b } = h;
  await until(() => h.seen.includes(a.title));
  const restored = ok(await h.call({ kind: "mission.restore", missionId: b.id, expectedEpoch: b.epoch, note: "恢复误取消的项目" }));
  assert.equal(restored.controlState, "paused");
  assert.equal(restored.epoch, b.epoch + 2);
  const entry = (await h.view()).missionQueue?.[b.id];
  assert(entry);
  assert.deepEqual([entry.position, entry.waitingOnMissionId], [1, a.id]);
  assert.deepEqual((await h.events(b.id, "mission.queue_enqueued")).map(e => e.payload),
    [{ by: "owner", reason: "repo_queued", waitingOnMissionId: a.id, epoch: restored.epoch, queuedAt: entry.queuedAt }]);
  assert.deepEqual(h.seen, [a.title]);
  await h.promote();
});

test("同仓忙碌时，有待老板处理工单的暂停项目不能排队", async t => {
  const h = await resumeFixture(t, "active", "owner-blocked");
  await until(() => h.seen.includes(h.a.title));
  assert((await h.tree(h.b.id)).incidents.some(i => i.escalatedTo === "owner" && i.state !== "resolved"));
  const denied = await h.resume(h.b);
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "conflict");
  assert.match(denied.detail ?? "", /须老板处理.*不能加入同仓队列/);
  assert.equal((await h.view()).missionQueue?.[h.b.id], undefined);
  assert.deepEqual(await h.events(h.b.id, "mission.queue_enqueued"), []);
  assert.deepEqual((await h.tree(h.b.id)).root, h.b);
});

test("暂停项目有未核实副作用时保留账本冲突，不附加队列提示", async t => {
  const h = await resumeFixture(t, "active", "unknown-effects");
  await until(() => h.seen.includes(h.a.title));
  assert.equal((await h.tree(h.b.id)).unresolvedEffects.length, 1);
  assert.deepEqual(await h.resume(h.b), { ok: false, code: "conflict" });
  assert.equal((await h.view()).missionQueue?.[h.b.id], undefined);
  assert.deepEqual(await h.events(h.b.id, "mission.queue_enqueued"), []);
});

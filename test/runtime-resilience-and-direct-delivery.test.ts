import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { startHost } from "../apps/desktop/host.ts";
import { createMissionPatrol } from "../apps/desktop/mission-patrol.ts";
import { createSelfHealController } from "../apps/desktop/self-heal.ts";
import { createWorkerWorktrees } from "../apps/desktop/worker-worktree.ts";
import type { MissionId, RunId } from "../packages/contracts/src/index.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { commandClient } from "../packages/platform/src/index.ts";
import { brief, first, formation, harness, instruction, profile, project, start, worker } from "./company-support.ts";
import { registerRuntimeResilienceCases } from "./runtime-resilience-transport-cases.ts";
import { api, array, callTool, chatReply, event, model, obj, ok, selection, server, until } from "./runtime-support.ts";
import { artifact, currentProviderTurn, parseProviderPrompt, setup } from "./scenario.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

registerRuntimeResilienceCases();

function localRepo(base: string) {
  const dir = join(realpathSync(base), "fixture-repo");
  mkdirSync(dir);
  function git(cwd: string, ...args: string[]) {
    return execFileSync("git", args, { cwd, encoding: "utf8", env: {
      HOME: base, PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0",
    } }).trim();
  }
  git(dir, "init", "-b", "main", "--template=", "--quiet");
  const commit = (cwd: string, file: string, text: string) => {
    writeFileSync(join(cwd, file), text);
    git(cwd, "add", "--", file);
    git(cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", file);
    return git(cwd, "rev-parse", "HEAD");
  };
  return { dir, git, commit };
}

type DeliveryMode = "queue" | "multi" | "supplement";
const supplementaryRequest = "请在交付前补核销项来源";
const deliveryText = (title: string) => `已核对并正式交付：${title}`;

async function deliveryHarness(t: TestContext, mode: DeliveryMode) {
  const f = fixture(t), { dir } = localRepo(f.testBase);
  const waiting = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const rejections: unknown[] = [], seenSupplements: string[] = [];
  let close: (() => Promise<void>) | undefined, firstReport = true;
  t.after(async () => { release.resolve(); await close?.(); });
  const mocked = await server(t, async (body, res) => {
    const { text, toolMessages } = currentProviderTurn(body);
    const { payload: input } = parseProviderPrompt(text);
    const results = toolMessages.map(row => JSON.parse(String(row.content)) as unknown);
    if (typeof input.request === "string") {
      if (input.request.startsWith("【项目结项回执】")) return chatReply(res, "已转达结项结果。");
      const title = input.request;
      const assignments = (mode === "multi" ? ["一组", "二组"] : ["独立组"]).map(name => {
        const assignment = formation(name + title, "project");
        assert("head" in assignment.department);
        return { ...assignment, department: { ...assignment.department, head: profile(name, selection({ model: "lead" })) } };
      });
      return callTool(res, "mission.open", { mission: { ...brief(title, assignments), goal: title, workspaceDir: dir } });
    }
    const goal = String(input.goal);
    assert(["A", "B"].includes(goal));
    if (body.model === "write") return callTool(res, "artifact.submit", { artifact: artifact(`逐项验真材料 ${goal}`) });
    const children = array(input.children).map(obj);
    if (body.model !== "lead") {
      assert.equal(mode, "multi", "单组直交不得启动总控终审");
      const awaiting = children.filter(child => child.state === "review");
      const reviewed = results.filter(result => obj(result).state === "passed").length;
      const next = awaiting[reviewed];
      return next ? callTool(res, "task.review", { taskId: next.id, expectedRev: next.rev, decision: "pass", note: "终审核准" }, `review-${reviewed}`)
        : callTool(res, "mission.complete", { result: obj(first(children).result).id }, "final");
    }
    if (!children.length) {
      if (results.length) return chatReply(res, "已分派一位专员，等待验真材料");
      return callTool(res, "staffing.assign", { assignments: [{
        hire: { ...profile("专员", selection({ model: "write" })), toolCaps: ["text.count"] }, task: instruction("逐项核对"),
      }] });
    }
    const child = first(children), result = obj(child.result).id;
    if (child.state === "review") {
      if (results.length === 0) return callTool(res, "artifact.review", { id: result, note: "查验原件" }, "artifact-review");
      if (results.length === 1) return callTool(res, "task.review", { taskId: child.id, expectedRev: child.rev, decision: "pass", note: "逐条达标" }, "task-review");
    }
    const rejected = results.map(obj).find(value => value.reason === "multi_department_requires_executive");
    if (rejected) {
      rejections.push(rejected.reason);
      assert.equal(rejected.ok, false);
      return callTool(res, "task.report", { result }, "ordinary-report");
    }
    if (goal === "A" && firstReport && mode !== "multi") {
      firstReport = false;
      waiting.resolve();
      await release.promise;
      if (res.destroyed) return;
    }
    for (const item of array(input.missionSupplements ?? [])) seenSupplements.push(String(obj(item).request));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    event(res, { model: "lead", choices: [{ delta: { content: deliveryText(goal) }, finish_reason: null }] });
    event(res, { model: "lead", choices: [{ delta: { tool_calls: [{ index: 0, id: "direct-report", function: {
      name: "task__report", arguments: JSON.stringify({ result, completeMission: true }),
    } }] }, finish_reason: "tool_calls" }] });
    res.end("data: [DONE]\n\n");
  });
  const host = await startHost(f);
  close = host.close;
  const call = commandClient(host.bootstrap);
  ok(await call({ kind: "workspace.dir.set", path: dir }));
  const route = ok(await call({ kind: "channel.put", channel: api(mocked.url, "openai", setup.allowedModels.map(pick => model(pick.model))), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", account: { channel: "loop", id: "fixture", auth: "api_key", proxyId: null },
    secret: "local-only", expectedRevision: route.revision }));
  ok(await call({ kind: "company.initialize", setup }));
  const snapshot = async () => ok(await call({ kind: "console.snapshot" }));
  const launch = async (title: string) => {
    const message = ok(await call({ kind: "message.submit", message: { clientId: "delivery-" + title, content: title, chatLane: "brain" } }));
    return poll(async () => {
      const view = await snapshot();
      return [...view.missions, ...(view.completedMissions ?? [])].find(mission => mission.sourceMessageId === message.id);
    });
  };
  const tree = async (id: MissionId) => ok(await call({ kind: "mission.tree", missionId: id }));
  const done = (id: MissionId) => poll(async () => {
    const state = await tree(id);
    return state.root.controlState === "completed" ? state : undefined;
  });
  const events = async (missionId: MissionId) => ok(await call({ kind: "events.after", cursor: 0, limit: 500 })).events
    .filter(e => e.missionId === missionId);
  return { call, snapshot, launch, tree, done, events, waiting: waiting.promise, release: release.resolve, rejections, seenSupplements };
}

test("单组验真直交原子结项、总结回到原消息；同仓下一单自动接力且无总控终审", { timeout: 12_000 }, async t => {
  const h = await deliveryHarness(t, "queue");
  const a = await h.launch("A");
  await h.waiting;
  const b = await h.launch("B");
  assert.equal((await h.tree(a.id)).root.controlState, "active");
  assert.equal((await h.tree(b.id)).root.controlState, "paused");
  assert.equal((await h.snapshot()).missionQueue?.[b.id]?.waitingOnMissionId, a.id);
  h.release();
  for (const mission of [a, b]) {
    const state = await h.done(mission.id), head = first(state.tasks.filter(task => task.depth === 1));
    assert.equal(head.state, "passed");
    assert.equal(head.resultArtifactId, state.root.resultArtifactId);
    assert.ok(head.resultArtifactId);
    assert.equal(state.runs.filter(run => run.target.kind === "mission").length, 0);
    const events = (await h.events(mission.id)).filter(e => ["mission.head_completed", "mission.completed"].includes(e.kind));
    assert.deepEqual(events.map(e => e.kind), ["mission.head_completed", "mission.completed"]);
    const payload = { resultId: head.resultArtifactId, by: "head", headTaskId: head.id };
    assert.deepEqual(events[0]?.payload, payload);
    assert.deepEqual(events[1]?.payload, { ...payload, receiptPending: true,
      runId: state.runs.find(r => r.target.kind === "task" && r.target.taskId === head.id && r.state === "succeeded" &&
        state.outputs.some(o => o.runId === r.id && o.messageId === mission.sourceMessageId))?.id });
    const receipt = first((await h.events(mission.id)).filter(e => e.kind === "mission.completion_receipt"));
    assert.ok(events[1] && receipt.seq > events[1].seq);
    if (mission.id === a.id) assert.ok(receipt.seq < first((await h.events(b.id)).filter(e => e.kind === "mission.queue_promoted")).seq);
    const source = ok(await h.call({ kind: "message.result", messageId: mission.sourceMessageId }));
    assert.equal(source.outputs.at(-1)?.text, deliveryText(mission.title));
    assert.equal(source.outputs.at(-1)?.messageId, mission.sourceMessageId);
  }
  assert.equal((await h.events(b.id)).filter(e => e.kind === "mission.queue_promoted").length, 1);
  assert.equal((await h.snapshot()).missionQueue, undefined);
});

test("多组直交原轮被拒，组长改普通上报后由总控终审", { timeout: 12_000 }, async t => {
  const h = await deliveryHarness(t, "multi");
  const a = await h.launch("A"), state = await h.done(a.id);
  assert.deepEqual(h.rejections, ["multi_department_requires_executive", "multi_department_requires_executive"]);
  assert.equal(state.tasks.filter(task => task.depth === 1 && task.state === "passed").length, 2);
  assert.ok(state.runs.some(run => run.target.kind === "mission" && run.state === "succeeded"));
  assert.ok(!state.runs.some(run => run.state === "failed"));
  assert.ok(!(await h.events(a.id)).some(e => e.kind === "mission.head_completed"));
});

test("单组直交期间收到用户补充，原轮暂缓结项，下轮读到补充才正式交付", { timeout: 12_000 }, async t => {
  const h = await deliveryHarness(t, "supplement");
  const a = await h.launch("A");
  await h.waiting;
  const message = ok(await h.call({ kind: "message.submit", message: { clientId: "late-criterion", content: supplementaryRequest,
    replyToId: a.sourceMessageId, targetMissionId: a.id, expectedEpoch: a.epoch, chatLane: "brain" } }));
  const added = ok(await h.call({ kind: "message.result", messageId: message.id })).supplementReceipt;
  assert.ok(added);
  assert.equal((await h.tree(a.id)).root.controlState, "active");
  h.release();
  const state = await h.done(a.id), head = first(state.tasks.filter(task => task.depth === 1));
  const events = (await h.events(a.id)).filter(e => ["mission.review_deferred", "mission.supplement_consumed", "mission.head_completed"].includes(e.kind));
  assert.deepEqual(events.map(e => e.kind), ["mission.review_deferred", "mission.supplement_consumed", "mission.head_completed"]);
  assert.deepEqual(h.seenSupplements, [supplementaryRequest]);
  const consumed = events[1];
  assert.ok(consumed);
  assert.equal(consumed.payload.through, added.cursor);
  const finish = state.runs.find(run => run.id === consumed.entityId);
  assert.equal(finish?.state, "succeeded");
  assert.deepEqual(finish?.target, { kind: "task", taskId: head.id });
  assert.equal(state.runs.filter(run => run.target.kind === "mission").length, 0);
  const source = ok(await h.call({ kind: "message.result", messageId: a.sourceMessageId }));
  assert.equal(source.outputs.filter(output => output.text === deliveryText("A")).length, 1);
});

test("只读半成品透视保留 Git 历史与未提交文件，干净续跑看到准确路径", async t => {
  const h = harness(t), s = h.store, p = project(s, "半成品续接");
  const child = first(s.staffAndAssign(p.head.id, [{
    hire: { ...profile("编辑"), toolCaps: ["pi.write"] }, task: instruction("保留草稿"),
  }]));
  const run = start(s, p.root, child), { dir, git, commit } = localRepo(h.f.testBase);
  const base = commit(dir, "base.txt", "起始\n");
  const workspace = createPiWorkspaceConfig({ root: h.f.root });
  workspace.set(dir);
  const worktrees = createWorkerWorktrees(h.f.root, workspace);
  const entry = worktrees.prepareForRun(run, s.getRoleVersion(run.roleVersionId));
  assert.ok(entry);
  const path = entry.worktreePath, head = commit(path, "checked.txt", "已完成\n");
  writeFileSync(join(path, "checked.txt"), "未提交更改\n");
  writeFileSync(join(path, "手写草稿.txt"), "尚待整理\n");
  const status = git(path, "status", "--porcelain", "-z"), index = git(path, "ls-files", "--stage");
  assert.deepEqual(worktrees.inspectWorktreeWip(child.id), {
    branch: entry.branch, dirtyFiles: ["checked.txt", "手写草稿.txt"], aheadCommits: 1,
  });
  const scheduled: MissionId[] = [];
  const heal = createSelfHealController(s, id => scheduled.push(id), { backoffMs: [1], worktrees });
  t.after(heal.dispose);
  s.failRun(run.id, "context_too_long");
  assert.equal(heal.handleL1Failure(s.getRun(run.id), "context_too_long"), true);
  await until(() => scheduled.length === 1);
  const resumed = start(s, p.root, s.getTask(child.id));
  const hint = heal.buildRetryBriefAddon(resumed);
  assert.ok(hint);
  for (const text of [entry.branch, "checked.txt", "手写草稿.txt", "干净会话续接", "task.report_blocker"]) assert(hint.includes(text));
  assert.equal(git(dir, "rev-parse", "HEAD"), base);
  assert.equal(git(path, "rev-parse", "HEAD"), head);
  assert.equal(git(path, "ls-files", "--stage"), index);
  assert.equal(git(path, "status", "--porcelain", "-z"), status);
  assert.equal(readFileSync(join(path, "checked.txt"), "utf8"), "未提交更改\n");
});

test("巡检只温和提醒长时间运行的专员，到达冷却后再提醒，不派新轮或打断原轮", t => {
  const h = harness(t), s = h.store, p = project(s, "长文核验"), w = worker(s, p);
  const scheduled: MissionId[] = [], reminders: [RunId, number][] = [];
  const schedule = (id: MissionId) => scheduled.push(id);
  const heal = createSelfHealController(s, schedule);
  t.after(heal.dispose);
  const patrol = createMissionPatrol(s, schedule, heal, undefined, { patrolIntervalMs: 1, specialistCheckMs: 100,
    onLongRunningSpecialist: (run, elapsed) => reminders.push([run.id, elapsed]),
  });
  const sweep = (advance: number) => { h.tick(advance); patrol.sweep(h.clock(), [p.head.id, w.employee.id]); };
  sweep(99);
  assert.equal(reminders.length, 0);
  sweep(1);
  sweep(99);
  assert.deepEqual(reminders, [[w.employee.id, 100]]);
  sweep(1);
  assert.equal(s.getRun(w.employee.id).state, "running");
  assert.equal(s.getRun(p.head.id).state, "running");
  s.failRun(w.employee.id, "stalled");
  sweep(200);
  assert.deepEqual(reminders, [[w.employee.id, 100], [w.employee.id, 200]]);
  assert.deepEqual(scheduled, []);
});

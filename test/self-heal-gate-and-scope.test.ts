import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { MissionId, Run, Task } from "@pios/contracts";
import { createPiWorkspaceConfig } from "@pios/pi-adapter";
import { allowedTools } from "@pios/runtime";
import { ready } from "../apps/desktop/dispatch.ts";
import { BlockerReportedError, createGateway, type ActiveAttempt } from "../apps/desktop/gateway.ts";
import { definitions, installedTools } from "../apps/desktop/tool-definitions.ts";
import { createWorkerWorktrees, type WorkerWorktreesService } from "../apps/desktop/worker-worktree.ts";
import { brief, chat, file, first, formation, instruction, profile, start, taskRequest } from "./company-support.ts";
import { api, configure, environment, model, obj, selection } from "./runtime-support.ts";

async function lab(t: TestContext) {
  const sessions: ReturnType<ReturnType<typeof environment>["runtime"]["createRunSession"]>[] = [];
  t.after(() => { for (const session of sessions) session.abort(); });
  const { store, f, runtime, writer } = environment(t);
  const pick = selection();
  // A configured loopback route is sufficient for session admission; no model request is issued.
  await configure(runtime, api("http://127.0.0.1:1", "openai", [model()]));
  store.initializeCompany({ executive: profile("总经理", pick), allowedModels: [pick] });
  const { department, task } = formation();
  assert("head" in department);
  const root = store.openMission(chat(store, "自愈验证").id, brief("自愈验证", [
    { department: { ...department, head: profile("组长", pick) }, task },
  ]));
  const parent = first(store.getMissionTree(root.id).tasks);
  const head = start(store, root, parent);
  const person = (title: string) => ({ ...profile(title, pick), toolCaps: ["pi.write"] });
  const assign = (title: string, instructions = "核查并交付") => first(store.staffAndAssign(head.id, [
    { task: { ...instruction(title), instructions }, hire: person(title) },
  ]));
  const run = (task: Task) => start(store, root, store.getTask(task.id));
  const role = (r: Run) => store.getRoleVersion(r.roleVersionId);
  function gateway(r: Run, worktrees?: WorkerWorktreesService, schedule?: (id: MissionId) => void) {
    const tools = installedTools([]), names = allowedTools(role(r), r.target, [...tools.keys()]);
    const active: ActiveAttempt = { run: r, controller: new AbortController(), pending: new Set(), ended: Promise.resolve() };
    const session = runtime.createRunSession({ run: r, role: { ...role(r), modelRoute: r.modelSnapshot },
      companyId: store.getCompany().id, tools: names, oneShot: false, ephemeral: false,
      abortSignal: active.controller.signal, assertLive() { assert.equal(store.getRun(r.id).state, "running"); } });
    sessions.push(session);
    const gw = createGateway(store, runtime, active, new Map(), definitions(names, tools), tools,
      undefined, undefined, undefined, undefined, worktrees, undefined, schedule);
    return { ...gw, active, call: async (name: string, args: Record<string, unknown>) => obj((await gw.invoke(session.context, name, args)).value) };
  }
  return { store, writer, f, root, parent, head, role, assign, run, gateway };
}

async function gitLab(t: TestContext) {
  const h = await lab(t);
  const dir = join(realpathSync(h.f.testBase), "repo");
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "--initial-branch=main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  const path = "result.txt";
  const main = () => readFileSync(join(dir, path), "utf8");
  writeFileSync(join(dir, path), "base\n");
  git("add", path); git("commit", "-m", "base");
  const workspace = createPiWorkspaceConfig(h.writer);
  workspace.set(dir);
  const worktrees = createWorkerWorktrees(h.writer.root, workspace);
  const upstream = h.assign("上游"), downstream = h.assign("下游");
  h.store.addDependency(h.head.id, upstream.id, downstream.id);
  const worker = h.run(upstream), entry = worktrees.prepareForRun(worker, h.role(worker));
  assert(entry);
  writeFileSync(join(entry.worktreePath, path), "upstream\n");
  worktrees.releaseRun(worker.id, true);
  const artifact = h.store.submitArtifact(worker.id, file("上游证据"));
  h.store.verifyArtifact(artifact.id, { level: "checked" });
  h.store.finishRun(worker.id, artifact.id);
  const scheduled: { id: MissionId; text: string }[] = [];
  const headGateway = h.gateway(h.head, worktrees, id => scheduled.push({ id, text: main() }));
  await headGateway.call("artifact.review", { id: artifact.id, note: "已核对证据" });
  const reviewArgs = { taskId: upstream.id, expectedRev: upstream.rev, decision: "pass", note: "验收完成" };
  const unmerged = () => worktrees.unmergedTaskIds(h.root.id);
  const downstreamReady = (enforceMerge = true) => ready(h.store.getMissionTree(h.root.id), new Set(),
    enforceMerge ? { unmergedTaskIds: new Set(unmerged()) } : undefined).some(r => r.kind === "task" && r.taskId === downstream.id);
  return { ...h, dir, git, path, main, worktrees, worker, entry, upstream, downstream, headGateway, scheduled, reviewArgs,
    unmerged, downstreamReady };
}

function assertBlocked(h: Awaited<ReturnType<typeof gitLab>>) {
  assert.equal(h.store.getTask(h.upstream.id).state, "passed");
  assert.deepEqual(h.unmerged(), [h.upstream.id]);
  assert(Object.isFrozen(h.unmerged()));
  assert.deepEqual(h.worktrees.unmergedTaskIds(h.root.id, new Set([h.downstream.id])), []);
  assert(h.downstreamReady(false), "without merge gating the passed task would unblock its dependent");
  assert(!h.downstreamReady());
}

function yieldHead(h: Awaited<ReturnType<typeof gitLab>>) {
  const route = h.head.modelSnapshot;
  const fast = { requested: route.fast, dispatched: false, observed: "standard" } as const;
  const usage = { inputTokens: null, outputTokens: null };
  h.store.settleModelRun(h.head.id, { text: "等待下游交付", receipt: {
    route: { selected: route, sent: route, transport: "test", providerReportedModel: route.model,
      fast, accountScope: "test-profile" as never, accountGeneration: 0, endpointRef: "test-endpoint" as never },
    usage, calls: 1, observations: [{ reportedModel: route.model, fast, usage }],
  } }, h.headGateway.conclude());
}

function assertMerged(h: Awaited<ReturnType<typeof gitLab>>, outcome: Record<string, unknown>, rollbackBase: string) {
  assert.equal(outcome.merged, true);
  assert.equal(typeof outcome.rollbackRef, "string");
  assert.equal(h.git("rev-parse", String(outcome.rollbackRef)), rollbackBase);
  assert.equal(h.worktrees.forTask(h.upstream.id)?.rollbackRef, outcome.rollbackRef);
  assert.deepEqual(h.scheduled, [{ id: h.root.id, text: "upstream\n" }]);
  assert.deepEqual(h.unmerged(), []);
  assert.deepEqual(h.headGateway.pendingUnmerged(), []);
  yieldHead(h);
  assert(h.downstreamReady());
  const dependentRun = h.run(h.downstream);
  const worktree = h.worktrees.prepareForRun(dependentRun, h.role(dependentRun), [h.upstream.id]);
  assert(worktree);
  assert.equal(worktree.baseCommit, h.git("rev-parse", "HEAD"));
  assert.equal(readFileSync(join(worktree.worktreePath, h.path), "utf8"), "upstream\n");
}

test("A4: pass without inspection never merges; both gates block until a manual merge wakes scheduling", async t => {
  const h = await gitLab(t);
  assert(!h.downstreamReady(false), "a branch alone does not satisfy review");
  assert.equal((await h.headGateway.call("task.review", h.reviewArgs)).autoMerge, undefined);
  assert.deepEqual(h.headGateway.pendingUnmerged(), [{ taskId: h.upstream.id, branch: h.entry.branch }]);
  yieldHead(h);
  assertBlocked(h);
  // Use the real selected attempt to exercise the second gate before any worktree is created.
  const candidate = h.run(h.downstream);
  assert.throws(() => h.worktrees.prepareForRun(candidate, h.role(candidate), [h.upstream.id]), /not merged into main workspace/);
  assert.equal(h.worktrees.forTask(h.downstream.id), null);
  assert.deepEqual(h.scheduled, []);
  const nextHead = h.gateway(h.run(h.parent), h.worktrees, id => h.scheduled.push({ id, text: h.main() }));
  const result = await nextHead.call("task.git_merge", { taskId: h.upstream.id });
  assert.equal(result.merged, true);
  assert.deepEqual(h.scheduled, [{ id: h.root.id, text: "upstream\n" }]);
  const entry = h.worktrees.prepareForRun(candidate, h.role(candidate), [h.upstream.id]);
  assert(entry);
  assert.equal(readFileSync(join(entry.worktreePath, h.path), "utf8"), "upstream\n");
});

for (const mode of ["inspected", "explicit"] as const) {
  test(`A4: ${mode} auto-merge records rollback and bases dependent on merged main`, async t => {
    const h = await gitLab(t), before = h.git("rev-parse", "HEAD");
    if (mode === "inspected") {
      const diff = await h.headGateway.call("task.git_diff", { taskId: h.upstream.id });
      assert.deepEqual(diff.changedFiles, [h.path]);
    }
    const result = await h.headGateway.call("task.review", { ...h.reviewArgs, ...(mode === "explicit" ? { autoMerge: true } : {}) });
    assert.equal(result.state, "passed");
    assertMerged(h, obj(result.autoMerge), before);
  });
}

for (const kind of ["conflict", "dirty", "disabled"] as const) {
  test(`A4: ${kind} keeps a passed task's dependent blocked`, async t => {
    const h = await gitLab(t);
    if (kind !== "disabled") writeFileSync(join(h.dir, h.path), "parallel\n");
    if (kind === "conflict") { h.git("add", h.path); h.git("commit", "-m", "parallel change"); }
    const before = h.git("rev-parse", "HEAD");
    await h.headGateway.call("task.git_diff", { taskId: h.upstream.id });
    const result = await h.headGateway.call("task.review", { ...h.reviewArgs, ...(kind === "disabled" ? { autoMerge: false } : {}) });
    if (kind === "disabled") assert.equal(result.autoMerge, undefined);
    else {
      assert.equal(result.mergeBlocked, true);
      assert.equal(obj(result.autoMerge).merged, false);
      assert.deepEqual(result.conflicts, [h.path]);
      assert.match(String(result.error), /暂未放行/);
    }
    assert.equal(h.main(), kind === "disabled" ? "base\n" : "parallel\n");
    assert.equal(h.git("rev-parse", "HEAD"), before);
    assert.deepEqual(h.scheduled, []);
    yieldHead(h);
    assertBlocked(h);
  });
}

test("A5: safe scope is audited and applied in place; conflicting and forbidden requests still block", async t => {
  const h = await lab(t);
  const task = h.assign("请求者", "允许写入：src/requester\n禁改 docs/");
  h.run(h.assign("并行专员", "允许写入：src/busy"));
  const run = h.run(task), gateway = h.gateway(run);
  const request = (requestedPath: string) => gateway.call("task.report_blocker", {
    blockerKind: "scope_request", reason: "需要补充范围", requestedPath,
  });
  assert.deepEqual(await request(" ./src/free/ "), { ok: true, approved: true, autoApproved: true,
    grantedPath: "src/free", message: "已自动核验与并行任务无写入冲突，原地放行路径「src/free」，请继续执行并交付。" });
  assert.equal(h.store.getRun(run.id).state, "running");
  assert(!gateway.active.controller.signal.aborted);
  const events = () => h.store.getEventsAfter(0, 200).events.filter(e => e.kind === "scope.auto_approved");
  const event = first(events());
  assert.equal(event.entityId, task.id);
  assert.equal(event.payload.grantedPath, "src/free");
  assert.deepEqual(h.store.listAutoApprovedScopes(h.root.id)[task.id], ["src/free"]);
  for (const path of ["src/busy/entry.ts", ".env", "packages/company/src/migrations.ts", "docs/guide.md"]) {
    await assert.rejects(() => request(path), (e: unknown) => e instanceof BlockerReportedError && e.requestedPath === path);
  }
  assert.equal(events().length, 1);
});

test("A2: a read-only head can yield with queued or running direct workers, not after they stop", async t => {
  const h = await lab(t), gateway = h.gateway(h.head);
  assert(gateway.wouldMissDelivery());
  assert.throws(() => gateway.conclude(), { message: "missing_delivery" });
  const child = h.assign("专员");
  h.store.queueRun(taskRequest(h.root, child));
  await gateway.call("task.view", {});
  assert.deepEqual(gateway.conclude(), { type: "yield" });
  assert(!gateway.wouldMissDelivery());
  const run = first(h.store.getMissionTree(h.root.id).runs.filter(r => r.target.kind === "task" && r.target.taskId === child.id));
  h.store.dispatchRun(run.id);
  await gateway.call("task.view", {});
  assert.deepEqual(gateway.conclude(), { type: "yield" });
  assert(!gateway.wouldMissDelivery());
  h.store.failRun(run.id, "missing_delivery");
  assert(gateway.wouldMissDelivery());
  assert(!gateway.wouldMissDelivery(true));
});

test("A2: an authorized retry releases a missing_delivery closure lock without bypassing incident gates", async t => {
  const h = await lab(t);
  const result = h.store.submitArtifact(h.head.id, file("部门证据"));
  h.store.verifyArtifact(result.id, { level: "checked" });
  h.store.finishRun(h.head.id, result.id);
  const closure = start(h.store, h.root);
  h.store.reviewTask(closure.id, h.parent.id, h.parent.rev, "pass", "部门已通过");
  h.store.failRun(closure.id, "missing_delivery");
  const waiting = h.store.getMissionTree(h.root.id);
  const incident = first(waiting.incidents.filter(i => i.runId === closure.id));
  assert.equal(incident.escalatedTo, "executive");
  assert.equal(incident.state, "escalated");
  assert(!ready(waiting, new Set([incident.id]), { canRetryClosure: true }).some(r => r.kind === "mission"));
  h.store.systemSelfHealClosureRetry(h.root.id, closure.id, "missing_delivery", "已核对，继续终审");
  const authorized = h.store.getMissionTree(h.root.id);
  assert.equal(authorized.incidents.find(i => i.id === incident.id)?.state, "acknowledged");
  assert(!ready(authorized, new Set()).some(r => r.kind === "mission"));
  assert.deepEqual(ready(authorized, new Set(), { canRetryClosure: true }), [
    { kind: "mission", missionId: h.root.id, expectedEpoch: authorized.root.epoch, expectedRev: authorized.root.rev },
  ]);
});

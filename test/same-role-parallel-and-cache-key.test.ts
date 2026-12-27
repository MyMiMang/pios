import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { CompanyId, Id, Run } from "@pios/contracts";
import { createPiWorkspaceConfig } from "@pios/pi-adapter";
import type { ModelContext } from "@pios/runtime";
import { briefing } from "../apps/desktop/brief.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { cliProjectThreadKey, directProjectThreadKey } from "../apps/desktop/prompt-layout.ts";
import { definitions } from "../apps/desktop/tool-definitions.ts";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { createWorkerWorktrees } from "../apps/desktop/worker-worktree.ts";
import { requestBody, startDialog } from "../packages/runtime/src/api-request.ts";
import { chat, first, profile, start } from "./company-support.ts";
import { api, array, configure, environment, model, obj, selection, until } from "./runtime-support.ts";

// Two managed Codex adapters talk to separate local fake children. The gate holds B's lease
// while A finishes or hands off, so overlap is verified rather than left to timing.
const cli = String.raw`
const fs = require('node:fs'), { join } = require('node:path'), { randomUUID } = require('node:crypto');
const [lab, scenario] = process.argv.slice(1);
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
let thread, cwd, model, turn;
const update = (method, p) => send({ method, params: { threadId: thread, ...p } });
const finish = () => update('turn/completed', { turn: { id: turn, status: 'completed' } });
const tool = (name, args) => send({ id: 100, method: 'item/tool/call', params: {
  threadId: thread, turnId: turn, callId: '100', tool: name, arguments: args,
} });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const row = JSON.parse(line), p = row.params;
  if (row.id === 100) return finish();
  if (!p || row.id == null) return;
  const done = result => send({ id: row.id, result });
  if (row.method === 'initialize') return done({});
  if (row.method === 'model/list') return done({ data: ['worker', 'parent'].map(id => ({
    id, model: id, inputModalities: ['text'], supportedReasoningEfforts: [],
  })) });
  if (row.method === 'thread/start' || row.method === 'thread/resume') {
    thread = p.threadId || randomUUID(); cwd = p.cwd; model = p.model;
    return done({ thread: { id: thread }, model });
  }
  if (row.method !== 'turn/start') return;
  turn = randomUUID(); done({ turn: { id: turn } });
  if (model !== 'worker') return finish();
  const input = JSON.parse(p.input[0].text);
  const name = input.assignment.title, resumed = input.freshSession === true;
  const path = input.gitWorkspace.worktreePath;
  fs.writeFileSync(join(path, 'result.txt'), name);
  const state = join(lab, name + (resumed ? '-resumed' : '') + '.json');
  fs.writeFileSync(state + '.tmp', JSON.stringify({ thread, cwd, path, branch: input.gitWorkspace.branch }));
  fs.renameSync(state + '.tmp', state);
  const wait = setInterval(() => {
    if (!resumed && !fs.existsSync(join(lab, 'release-' + name))) return;
    clearInterval(wait);
    update('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 20, outputTokens: 2 } } });
    if (scenario === 'handoff' && name === 'A' && !resumed) return tool('task__handoff', {
      summary: 'A 交棒', done: ['写文件'], tested: ['核对正文'], remaining: ['交付'], nextStep: '提交 A',
    });
    tool('artifact__submit', { artifact: { title: name, kind: 'deliverable', mediaType: 'text/plain', content: name } });
  }, 5);
});
`;

for (const scenario of ["both-complete", "handoff"] as const) {
  test(`same CLI role uses separate live leases and worktrees (${scenario})`, async t => {
    let close = async () => {};
    t.after(() => close());
    let lab = "";
    const { f, store, writer, runtime } = environment(t, { signedInCli: true,
      program: () => ({ file: process.execPath, args: ["-e", cli, lab, scenario] }) });
    lab = realpathSync(f.testBase);
    const repository = join(lab, "project");
    mkdirSync(repository);
    const git = (...args: string[]) => execFileSync("git", ["-C", repository, ...args]);
    git("init", "-b", "main");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "base");
    const workspace = createPiWorkspaceConfig(writer), missionWorkspaces = createMissionWorkspaces(writer.root, workspace);
    workspace.set(repository);
    const worktrees = createWorkerWorktrees(writer.root, workspace, missionWorkspaces);
    const native = { requiresIsolatedHome: true, nativeExecution: true };
    await configure(runtime, { id: "loop", kind: "codex", models: [model("worker", native), model("parent", native)] });
    const pick = selection({ model: "parent" }), workerPick = selection({ model: "worker" });
    store.initializeCompany({ executive: profile("总经理", pick), allowedModels: [pick, workerPick] });
    const department = store.ownerCreateDepartment("并行组", "验收", profile("组长", pick));
    store.ownerCreateDepartment("外组", "不应在简报出现", profile("另一组长", pick));
    const root = store.openMission(chat(store, `parallel-${scenario}`).id, {
      title: "并行测试", goal: "两项交付", hardConstraints: ["离线"],
      acceptance: [{ id: "facts", requirement: "交付正文", check: "读取文件" }],
      assignments: [{ department: { reuse: department.id }, task: { title: "统筹", instructions: "验收", criteriaIds: ["facts"] } }],
    });
    missionWorkspaces.bindForMission(root.id, root.title, repository, true);
    const head = start(store, root, first(store.getMissionTree(root.id).tasks));
    const spec = (title: string) => ({ title, instructions: "写文件", criteriaIds: ["facts"] });
    const a = first(store.staffAndAssign(head.id, [{ hire: { ...profile("常设专员", workerPick), toolCaps: ["pi.read"] }, task: spec("A") }]));
    const b = first(store.staffAndAssign(head.id, [{ roleId: a.ownerRoleId, task: spec("B") }]));
    assert.equal(a.ownerRoleId, b.ownerRoleId);
    const usage = { inputTokens: null, outputTokens: null };
    const fast = { requested: false, dispatched: false, observed: "standard" } as const;
    store.settleModelRun(head.id, { text: "等待并行任务", receipt: {
      route: { selected: pick, sent: pick, transport: "codex", providerReportedModel: null, fast,
        accountScope: id("fixture-profile"), accountGeneration: 0, endpointRef: id("fixture-endpoint") },
      calls: 1, usage, observations: [{ reportedModel: null, fast, usage }],
    } }, { type: "yield" });
    const scheduler = createCompanyOrchestrator(store, runtime, [], undefined, undefined, undefined, { workspace, worktrees, missionWorkspaces });
    close = scheduler.close;
    const runs = () => store.getMissionTree(root.id).runs;
    const wait = async (check: () => boolean) => {
      try { await until(check, 6000); }
      catch (error) { throw new Error(JSON.stringify(runs().map(r => [r.target, r.state, r.failureKey])), { cause: error }); }
    };
    const file = (name: string) => join(lab, `${name}.json`);
    const read = (name: string) => obj(JSON.parse(readFileSync(file(name), "utf8")));
    const release = (name: string) => writeFileSync(join(lab, `release-${name}`), "go");
    scheduler.scheduleMission(root.id);
    await wait(() => existsSync(file("A")) && existsSync(file("B")));
    const [firstA, firstB] = [read("A"), read("B")];
    const runFor = (taskId: typeof a.id) => first(runs().filter(r => r.target.kind === "task" && r.target.taskId === taskId));
    const runA = runFor(a.id), runB = runFor(b.id);
    assert.equal(runA.state, "running");
    assert.equal(runB.state, "running");
    const specialist = briefing(store, runB, store.getRoleVersion(runB.roleVersionId), ["pi.read"], runtime, []);
    for (const rule of ["只读派单指定落点", "仅找不到入口时按关键词检索 docs/CODE_MAP.md", "禁止重读文档或重扫仓库",
      "直接按 nextStep 推进", "CODE_MAP_STALE", "npm run typecheck", "npm run check:static", "非 Rust 改动不跑 cargo"])
      assert(specialist.system.includes(rule), rule);
    assert.notEqual(cliProjectThreadKey(runA), cliProjectThreadKey(runB));
    assert.notEqual(firstA.thread, firstB.thread);
    assert.notEqual(firstA.cwd, firstB.cwd);
    assert.notEqual(firstA.path, firstB.path);
    assert.notEqual(firstA.branch, firstB.branch);
    assert(String(firstA.branch).endsWith(a.id));
    assert(String(firstB.branch).endsWith(b.id));
    const written = (worktree: Record<string, unknown>) => readFileSync(join(String(worktree.path), "result.txt"), "utf8");
    assert.equal(written(firstA), "A");
    assert.equal(written(firstB), "B");
    assert(!existsSync(join(repository, "result.txt")));

    release("A");
    await wait(() => store.getTask(a.id).state === "review" && !scheduler.activeRun(runA.id));
    assert.equal(store.getRun(runB.id).state, "running");
    assert(existsSync(String(firstB.cwd)), "A handoff must not revoke the still-busy sibling lease");
    if (scenario === "handoff") {
      const resumed = read("A-resumed");
      assert.equal(resumed.path, firstA.path);
      assert.notEqual(resumed.thread, firstA.thread);
      assert(!existsSync(String(firstA.cwd)), "only A's old native workspace should be retired");
    } else assert(existsSync(String(firstA.cwd)), "B leasing must not revoke A's reusable native workspace");
    release("B");
    await wait(() => store.getTask(b.id).state === "review" && !scheduler.activeRun(runB.id));
    assert(existsSync(String(firstB.cwd)), "sibling lease must survive its own successful settlement");
    for (const [task, expected] of [[a, "A"], [b, "B"]] as const) {
      const id = store.getTask(task.id).resultArtifactId;
      assert(id);
      assert.equal(new TextDecoder().decode(store.exportArtifact(id)), expected);
    }
    assert.equal(store.getRun(runB.id).state, "succeeded");
    assert.equal(store.getRun(runA.id).state, "succeeded");

    const role = store.getRoleVersion(head.roleVersionId);
    const brief = briefing(store, head, role, ["staffing.assign"], runtime, [], undefined, undefined, undefined, {
      continuation: { isContinuation: true, freshSession: true, worktreeWip: null,
        handoffNote: { version: 1, summary: "阶段进度", done: [], tested: [], remaining: ["验收"], nextStep: "查名录" } },
      missionWorkspaces, worktrees,
    });
    const prompt = obj(JSON.parse(brief.prompt));
    assert.equal(prompt.projectWorkspaceDir, repository);
    const teams = array(prompt.team).map(obj);
    assert.deepEqual(teams.map(team => team.id), [department.id]);
    const employee = obj(first(array(first(teams).employees)));
    assert.equal(employee.roleId, a.ownerRoleId);
    assert.equal(employee.rev, store.getRole(a.ownerRoleId).rev);
    assert.deepEqual(array(prompt.gitWorktrees).map(w => obj(w).taskId).sort(), [a.id, b.id].sort());
    for (const rule of ["常设专员", "同岗多任务并发", "按需检索 docs/CODE_MAP.md", "落点文件、接口契约与写入边界",
      "禁止要求专员先通读大文档", "由组长合入主工作区后统一执行一次"]) assert(brief.system.includes(rule), rule);
  });
}

const id = <T extends string>(value: string) => value as Id<T>;
const taskRun = (missionId: string, taskId: string, roleId = "engineer", missionEpoch = 1, targetRev = 1): Run => ({
  id: id("run"), missionId: id(missionId), missionEpoch, target: { kind: "task", taskId: id(taskId) }, targetRev,
  roleId: id(roleId), roleVersionId: id("version"), attempt: 1, execSessionId: id("session"), workspace: id("work"),
  modelSnapshot: selection(), state: "running", checkpoint: null, pendingUnknownEffects: [], reconciliation: null,
  failureKey: null, consecutiveFailures: 0, createdAt: 0 as Run["createdAt"],
});

test("project prefix routing stays stable across tasks, revisions and missions, without replaying another run", () => {
  const a = taskRun("project-A", "isolated-task-A"), b = taskRun("project-A", "isolated-task-B", "engineer", 2, 3);
  const other = taskRun("project-B", "isolated-task-C"), peer = taskRun("project-A", "isolated-task-B", "peer");
  const mission: Run = { ...a, target: { kind: "mission", missionId: id("project-A") } };
  assert.equal(cliProjectThreadKey(mission), "mission-project-A-engineer");
  const domain = directProjectThreadKey(a);
  assert(domain);
  assert(!/isolated-task|project-A/.test(domain));
  for (const run of [b, other]) assert.equal(directProjectThreadKey(run), domain);
  for (const kind of ["openai", "openai-responses", "openai-compatible"] as const) {
    const request = (run: Run, modelId = "chat", channelId = "loop", companyId = "company") => {
      const io = {
        account: { channel: { ...api("https://api.openai.com/v1/chat/completions", kind), id: channelId },
          capabilities: model().capabilities, entry: { secret: "fixture" } },
        tools: [], system: "稳定岗位提示", prompt: JSON.stringify(run.target), images: [],
      };
      const context: ModelContext = { abortSignal: new AbortController().signal, workspaceRoot: "", oneShot: false,
        companyId: companyId as CompanyId, roleId: run.roleId, target: run.target, missionId: run.missionId,
        execSessionId: run.execSessionId, threadKey: directProjectThreadKey(run),
        modelRoute: { sent: selection({ model: modelId }), transport: kind } };
      return requestBody(context, io, startDialog(io)).body;
    };
    const key = request(a).prompt_cache_key;
    assert.match(String(key), /^pios-[\da-f]{48}$/);
    for (const run of [b, other]) assert.equal(request(run).prompt_cache_key, key);
    assert(!JSON.stringify(request(b)).includes("isolated-task-A"));
    for (const body of [request(peer), request(mission), request(a, "different"), request(a, "chat", "other"),
      request(a, "chat", "loop", "other-company")]) assert.notEqual(body.prompt_cache_key, key);
  }
});

test("the repository code map names its maintenance triggers, stale marker and core directories", () => {
  const map = readFileSync(new URL("../docs/CODE_MAP.md", import.meta.url), "utf8");
  for (const text of ["lastVerifiedCommit", "lastVerifiedDate", "更新时机", "[CODE_MAP_STALE:",
    "`packages/contracts/`", "`packages/company/`", "`packages/runtime/`", "`packages/tools/`",
    "`packages/pi-adapter/`", "`apps/desktop/`", "`apps/desktop/src-tauri/`", "`apps/console/src/`",
    "`scripts/`", "`test/`", "常见改动落点速查表"]) assert(map.includes(text), `missing code map entry: ${text}`);
});

test("staffing tool exposes standing roles, isolated parallel assignments and the code map", () => {
  const { description } = first(definitions(["staffing.assign"], new Map()));
  for (const rule of ["常设专员", "禁止为单任务", "同岗多任务并发", "独占文件白名单", "docs/CODE_MAP.md", "落点文件与写入边界"])
    assert(description.includes(rule), rule);
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { TaskId } from "@pios/contracts";
import { learningPolicy } from "@pios/learning";
import { createPiWorkspaceConfig } from "@pios/pi-adapter";
import { commandClient } from "@pios/platform";
import { allowedTools } from "@pios/runtime";
import { autoRecallMemory } from "../apps/desktop/context-memory.ts";
import { reflectProposalsWithModel } from "../apps/desktop/evolution-reflect.ts";
import { startHost } from "../apps/desktop/host.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createRunMemorySearch } from "../apps/desktop/memory-tools.ts";
import { createWorkerWorktrees } from "../apps/desktop/worker-worktree.ts";
import { chat, first, harness, instruction, pool, profile, project, type Store } from "./company-support.ts";
import { api, array, chatReply, model, obj, ok, selection, server, type Json } from "./runtime-support.ts";

async function owner(t: TestContext, h: ReturnType<typeof harness>) {
  h.store.close();
  const host = await startHost(h.f);
  t.after(host.close);
  return { call: commandClient(host.bootstrap), close: host.close };
}

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: {
    PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
  } }).trim();
}
function commit(cwd: string, path: string, text: string) {
  writeFileSync(join(cwd, path), text);
  git(cwd, "add", "--", path);
  git(cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", path);
  return git(cwd, "rev-parse", "HEAD");
}

const gitCommands = ["worktree.list", "worktree.diff", "worktree.merge", "worktree.rollback"];
const memoryCommands = ["memory.department.list", "memory.department.revoke"];

test("Owner Git IPC 列表、只读差异、合并与安全回退闭环，命令不进入模型白名单", async t => {
  const h = harness(t), s = h.store, p = project(s, "校对项目");
  const child = first(s.staffAndAssign(p.head.id, [{
    hire: { ...profile("编辑"), toolCaps: ["pi.write"] }, task: instruction("更新稿件"),
  }]));
  const run = s.startRun({ kind: "task", taskId: child.id, expectedEpoch: p.root.epoch, expectedRev: child.rev });
  const exec = s.getConsoleSnapshot().executive.profile;
  const admin = [...gitCommands, ...memoryCommands];
  for (const [role, target] of [[exec, { kind: "chat", messageId: p.root.sourceMessageId }],
    [s.getRoleVersion(p.head.roleVersionId), p.head.target], [s.getRoleVersion(run.roleVersionId), run.target]] as const) {
    assert(!allowedTools({ ...role, toolCaps: admin }, target, admin).some(name => admin.includes(name)));
  }

  const root = realpathSync(h.f.testBase), repo = join(root, "review-repo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  const base = commit(repo, "base.txt", "原始内容\n");
  const workspace = createPiWorkspaceConfig({ root: h.f.root });
  workspace.set(repo);
  const worktrees = createWorkerWorktrees(h.f.root, workspace);
  const entry = worktrees.prepareForRun(run, s.getRoleVersion(run.roleVersionId));
  assert(entry);
  const branchHead = commit(entry.worktreePath, "result.txt", "校核结论\n".repeat(320));
  writeFileSync(join(entry.worktreePath, "result.txt"), "尚未提交的编辑\n");
  const paused = s.pauseMission(p.root.id, p.root.epoch);
  for (const handle of paused.draining) s.markRunDrained(handle.id);
  // An orphaned task in the persisted registry must not break the Owner list.
  const orphan: TaskId = "orphaned-task" as TaskId;
  writeFileSync(join(h.f.root, "run", "worktrees.json"), JSON.stringify([entry, { ...entry, taskId: orphan }]));
  const { call } = await owner(t, h);

  const list = ok(await call({ kind: "worktree.list", missionId: p.root.id }));
  assert.deepEqual(list.map(x => [x.taskId, x.hasWorktree]), [[child.id, true], [orphan, false]]);
  const item = first(list);
  assert.deepEqual([item.missionTitle, item.taskTitle, item.departmentName, item.repoRoot],
    [p.root.title, child.spec.title, "材料部", repo]);
  assert.equal(ok(await call({ kind: "worktree.list" })).length, 2);
  const query = { kind: "worktree.diff", taskId: child.id } as const;
  const diff = ok(await call(query));
  assert.deepEqual([diff.taskId, diff.branch, diff.baseCommit, diff.branchHead], [child.id, entry.branch, base, branchHead]);
  assert.deepEqual(diff.changedFiles, ["result.txt"]);
  assert.match(diff.diff, /校核结论/);
  assert.doesNotMatch(diff.diff, /尚未提交/);
  assert.equal(git(entry.worktreePath, "rev-parse", "HEAD"), branchHead);
  const limited = ok(await call({ ...query, maxDiffBytes: 1 }));
  assert(limited.truncated && Buffer.byteLength(limited.diff) <= 1024);

  const merged = ok(await call({ kind: "worktree.merge", taskId: child.id }));
  assert(merged.merged && merged.mergeCommit && merged.rollbackRef);
  assert.equal(git(repo, "rev-parse", "HEAD"), merged.mergeCommit);
  assert.equal(readFileSync(join(repo, "result.txt"), "utf8"), "尚未提交的编辑\n");
  assert.equal(first(ok(await call({ kind: "worktree.list" }))).hasWorktree, false);
  const rollback = { kind: "worktree.rollback", taskId: child.id } as const;
  writeFileSync(join(repo, "base.txt"), "不能丢弃的本地更改\n");
  assert.deepEqual(await call(rollback), { ok: false, code: "conflict" });
  assert.equal(readFileSync(join(repo, "base.txt"), "utf8"), "不能丢弃的本地更改\n");
  writeFileSync(join(repo, "base.txt"), "原始内容\n");
  assert.deepEqual(ok(await call(rollback)), { taskId: child.id, rolledBackTo: base, rollbackRef: merged.rollbackRef });
  assert.equal(git(repo, "rev-parse", "HEAD"), base);
  assert(!existsSync(join(repo, "result.txt")));
  ok(await call({ kind: "worktree.merge", taskId: child.id }));
  const later = commit(repo, "later.txt", "之后的独立提交\n");
  const conflict = await call(rollback);
  assert(!conflict.ok && conflict.code === "conflict");
  assert.equal(git(repo, "rev-parse", "HEAD"), later);
});

test("Owner 列出单组、汇总全组及按词搜索；撤回范围校验并同步清除任务召回", async t => {
  const h = harness(t), s = h.store, p = project(s, "甲组核实数据");
  const a = p.parent.departmentId, b = s.ownerCreateDepartment("乙组", "独立复核", profile("乙组长")).id;
  const item = s.rememberDepartmentMemory(a, { title: "银杏目录", content: "核实数据时使用银杏对照表。",
    sourceKind: "agent" }, learningPolicy);
  h.tick(100);
  const other = s.rememberDepartmentMemory(b, { title: "梧桐口径", content: "梧桐资料需标注采样批次。",
    sourceKind: "agent" }, learningPolicy);
  const recall = (db: Store, run: typeof p.head) => autoRecallMemory(createRunMemorySearch(db, createLearning(db)),
    run, null, new AbortController().signal, db);
  assert((await recall(s, p.head)).some(note => note.content === item.content));
  const paused = s.pauseMission(p.root.id, p.root.epoch);
  for (const handle of paused.draining) s.markRunDrained(handle.id);
  const { call, close } = await owner(t, h);
  const list = { kind: "memory.department.list" } as const;
  const revoke = { kind: "memory.department.revoke", id: item.id, departmentId: a } as const;
  const ids = (records: readonly { id: string }[]) => records.map(x => x.id);
  assert.deepEqual(ids(ok(await call({ ...list, departmentId: a }))), [item.id]);
  assert.deepEqual(ids(ok(await call(list))), [other.id, item.id]);
  assert.deepEqual(ids(ok(await call({ ...list, limit: 1 }))), [other.id]);
  assert.deepEqual(ids(ok(await call({ ...list, query: "银杏" }))), [item.id]);
  assert.deepEqual(ok(await call({ ...list, departmentId: b, query: "银杏" })), []);
  const wrongGroup = await call({ ...revoke, departmentId: b });
  assert(!wrongGroup.ok && wrongGroup.code === "not_found");
  assert.deepEqual(ok(await call(revoke)), { id: item.id, departmentId: a, revoked: true });
  assert.deepEqual(ok(await call({ ...list, departmentId: a })), []);
  assert.deepEqual(ok(await call({ ...list, query: "银杏" })), []);
  assert.deepEqual(ids(ok(await call(list))), [other.id]);
  await close();
  const reopened = h.reopen(), next = project(reopened, "甲组后续核实数据", a);
  assert(!(await recall(reopened, next.head)).some(note => note.content === item.content));
});

const diagnosis = "孔径校验的输入样本缺少对照表。";
const modelTitle = "核对孔径样本与对照表";
function failure(s: Store, clientId: string) {
  const run = chat(s, clientId);
  s.failRun(run.id, "bad_input");
  s.submitDiagnosis({ targetRunId: run.id, signal: "failure", category: "operation", summary: diagnosis });
  return first(s.learning(learningPolicy).proposals().evidence.filter(e => e.id === "failure:" + run.id));
}
function draft(id: unknown, checks: unknown, title = modelTitle) {
  return { kind: "sop", subject: "sample-crosscheck", title, problemSummary: diagnosis,
    proposedChange: "逐份核对样本编号与对照表，再执行孔径校验。", checks, evidence: [id] };
}

test("evolution.reflect 走大脑的本地模型，仅采纳真实证据，无新证据不再调用", async t => {
  const h = harness(t, false), brain = selection({ model: "review" });
  h.store.initializeCompany({ executive: profile("总经理"), allowedModels: [...pool, { provider: brain.provider, model: brain.model }] });
  const fact = failure(h.store, "sample-check");
  let calls = 0;
  const mock = await server(t, (body, res) => {
    calls++;
    assert.equal(body.model, "review");
    assert.deepEqual(body.tools ?? [], []);
    const prompt = obj(JSON.parse(String(first(array(body.messages).map(obj).filter(m => m.role === "user")).content)));
    const evidence = first(array(prompt.evidence).map(obj));
    assert.deepEqual([evidence.id, evidence.kind, evidence.checks], [fact.id, fact.kind, fact.checks]);
    assert.match(String(evidence.summary), /前置条件/);
    assert(array(prompt.diagnoses).map(obj).some(d => d.summary === diagnosis));
    chatReply(res, JSON.stringify([draft("failure:forged", fact.checks, "伪造证据"), draft(fact.id, fact.checks)]));
  });
  const { call } = await owner(t, h);
  const config = ok(await call({ kind: "channel.put", channel: api(mock.url, "openai", [model("review")]), expectedRevision: 0 }));
  ok(await call({ kind: "account.put", expectedRevision: config.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "fixture-key" }));
  const routes = ok(await call({ kind: "chat.routes.get" }));
  ok(await call({ kind: "chat.routes.set", expectedRev: routes.rev, routes: { front: null, brain } }));
  const result = ok(await call({ kind: "evolution.reflect" }));
  assert.equal(result.skippedReason, null);
  assert.equal(result.created.length, 1);
  const proposal = first(result.created);
  assert.deepEqual([proposal.title, proposal.evidence, proposal.status], [modelTitle, [fact.id], "proposed"]);
  assert.match(proposal.proposedChange, /样本编号与对照表/);
  assert.deepEqual(ok(await call({ kind: "evolution.reflect" })), { created: [], skippedReason: "no_new_evidence" });
  assert.equal(calls, 1);
});

test("模型异常、超时、非法证据及离线外部路由均回退到有据的确定性提案", async t => {
  for (const mode of ["exception", "timeout", "forged", "offline"] as const) await t.test(mode, async sub => {
    const h = harness(sub), s = h.store, fact = failure(s, `failure-${mode}`);
    const local = s.learning(learningPolicy);
    const endpoint = mode === "offline" ? "https://example.invalid" : "http://127.0.0.1:19997";
    const channels = [{ ...api(endpoint), id: "mock-api" }];
    let calls = 0;
    const runtime = {
      view: () => ({ revision: 1, channels, accounts: [], proxies: [], failover: {} }),
      async memoryModel(_pick: unknown, _system: string, _prompt: string, signal: AbortSignal) {
        calls++;
        if (mode === "exception") throw Error("fixture failure");
        if (mode === "timeout") await delay(1500, undefined, { signal });
        const invalid: Json = draft("failure:forged", fact.checks);
        return JSON.stringify([invalid]);
      },
    };
    const result = await reflectProposalsWithModel(local, { store: s, runtime, timeoutMs: mode === "timeout" ? 10 : 1000 });
    assert.equal(calls, mode === "offline" ? 0 : 1);
    assert.equal(result.created.length, 1);
    const fallback = first(result.created);
    assert.equal(fallback.subject, "reflect-failure");
    assert.deepEqual(fallback.evidence, [fact.id]);
    assert.match(fallback.problemSummary, /本批记录 1 条.*前置条件检查/);
  });
});

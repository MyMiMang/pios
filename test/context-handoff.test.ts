import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { MAX_HANDOFFS_PER_REV } from "@pios/company";
import type { ModelReceipt, Task } from "@pios/contracts";
import { createPiWorkspaceConfig } from "@pios/pi-adapter";
import { createWorkerWorktrees } from "../apps/desktop/worker-worktree.ts";
import { ready } from "../apps/desktop/dispatch.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { parseContextHandoffNote, resolveContinuationContext } from "../apps/desktop/context-handoff.ts";
import { chat, first, harness, profile, project, start, worker } from "./company-support.ts";
import { api, callTool, chatReply, configure, environment, model, obj, selection, server, until } from "./runtime-support.ts";

const q = { summary: "实现主路径", done: ["已写正文"], tested: ["验证正文"], remaining: ["核对验收"], nextStep: "读取 result.txt 验收" };
const old = "OLD_TOOL_OUTPUT_MARKER", raw = "LOCAL_SYNTHETIC_VALUE", source = "OLD_SOURCE_MESSAGE_BODY";
const acceptance = [{ id: "facts", requirement: "核对事实", check: "读取 result.txt" }];
function receipt(pick: ModelReceipt["route"]["selected"]): ModelReceipt {
  const usage = { inputTokens: null, outputTokens: null }, fast = { requested: pick.fast, dispatched: false, observed: "standard" } as const;
  return { route: { selected: pick, sent: pick, transport: "openai", providerReportedModel: null, fast,
    accountScope: "fixture" as ModelReceipt["route"]["accountScope"], accountGeneration: 0,
    endpointRef: "fixture" as ModelReceipt["route"]["endpointRef"] }, calls: 1, usage, observations: [{ reportedModel: null, fast, usage }] };
}
const final = { artifact: { title: "结果", kind: "deliverable", mediaType: "text/plain", content: "完成" } };

// Exercise the actual Codex adapter through its private child-process RPC, without a provider.
const cli = String.raw`
const fs = require('node:fs'), { join } = require('node:path');
const [mode, log, note, old, raw, final] = process.argv.slice(1);
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const record = value => fs.appendFileSync(log, JSON.stringify(value) + '\n');
let thread, turn, cwd, model, worktree, opened = 0;
const update = (method, value) => send({ method, params: { threadId: thread, ...value } });
const usage = inputTokens => update('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens, outputTokens: 2 } } });
const complete = error => update('turn/completed', { turn: { id: turn, status: error ? 'failed' : 'completed', error } });
const tool = (id, name, args) => send({ id, method: 'item/tool/call', params: { threadId: thread, turnId: turn, callId: String(id), tool: name, arguments: args } });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const row = JSON.parse(line), p = row.params;
  if (row.result && row.id >= 100) {
    record({ reply: row.result });
    if (row.id === 100 && mode === 'overflow') return complete({ message: 'Context window exceeded: ' + raw + ' ' + worktree });
    if (row.id === 100) { usage(168000); return tool(101, 'text__count', { text: raw + 'second' }); }
    if (row.id === 101) update('item/agentMessage/delta', { turnId: turn, delta: old });
    return complete();
  }
  if (!p || row.id == null) return;
  const done = result => send({ id: row.id, result });
  if (row.method === 'initialize') return done({});
  if (row.method === 'model/list') return done({ data: ['worker', 'parent'].map(id => ({ id, model: id, inputModalities: ['text'], supportedReasoningEfforts: [] })) });
  if (row.method === 'thread/start' || row.method === 'thread/resume') {
    thread = p.threadId || require('node:crypto').randomUUID(); cwd = p.cwd; model = p.model;
    if (model === 'worker') record({ method: row.method, thread, cwd, system: p.baseInstructions });
    return done({ thread: { id: thread }, model });
  }
  if (row.method !== 'turn/start') return;
  turn = 'turn-' + ++opened;
  const prompt = p.input[0].text;
  done({ turn: { id: turn } });
  if (model !== 'worker') return;
  record({ prompt, thread });
  if (prompt.startsWith("{")) worktree = JSON.parse(prompt).gitWorkspace.worktreePath;
  if (mode === 'cap' || prompt.includes('【上下文交棒】')) return tool(102, 'task__handoff', JSON.parse(note));
  const path = join(worktree, 'result.txt');
  if (fs.existsSync(path)) {
    if (fs.readFileSync(path, 'utf8') !== 'partial') throw Error('Missing worktree progress');
    return tool(104, 'artifact__submit', JSON.parse(final));
  }
  fs.writeFileSync(path, 'partial'); usage(134000);
  return tool(100, 'text__count', { text: raw });
});
`;

async function lab(t: TestContext, mode: "handoff" | "overflow" | "cap" | "api") {
  let close = async () => {};
  t.after(() => close());
  let log = "", apiTurns = 0;
  const h = environment(t, mode === "api" ? {} : { signedInCli: true, program: () => ({ file: process.execPath,
    args: ["-e", cli, mode, log, JSON.stringify(q), old, raw, JSON.stringify(final)] }) });
  const { store, runtime, writer, f } = h;
  const base = realpathSync(f.testBase), repository = join(base, "project");
  log = join(base, "native.log");
  const worker = model("worker", { requiresIsolatedHome: mode !== "api", nativeExecution: mode !== "api" });
  const parent = model("parent", { requiresIsolatedHome: mode !== "api" }), pick = selection({ model: "parent" });
  if (mode === "api") {
    const endpoint = await server(t, (body, res) => {
      if (body.model !== "worker") return;
      const input = JSON.stringify(body.messages);
      assert(!input.includes("【上下文交棒】"));
      if (++apiTurns <= 3) return chatReply(res, "空手停止", { usage: { prompt_tokens: 168000, completion_tokens: 2 } });
      return callTool(res, "artifact.submit", final);
    });
    await configure(runtime, api(endpoint.url, "openai", [worker, parent]));
  } else await configure(runtime, { id: "loop", kind: "codex", models: [worker, parent] });
  store.initializeCompany({ executive: profile("总经理", pick), allowedModels: [pick, selection({ model: "worker" })] });
  const dept = store.ownerCreateDepartment("交棒组", "离线验收", profile("组长", pick));
  const root = store.openMission(chat(store, source).id, {
    title: "交棒测试", goal: "交付已核对文件", hardConstraints: ["只离线验证"], acceptance,
    assignments: [{ department: { reuse: dept.id }, task: { title: "组长任务", instructions: "核对", criteriaIds: ["facts"] } }],
  });
  const head = first(store.getMissionTree(root.id).tasks);
  const lead = start(store, root, head);
  const task = first(store.staffAndAssign(lead.id, [{ hire: { ...profile("专员", selection({ model: "worker" })), toolCaps: ["text.count", "pi.read"] },
    task: { title: "核对正文", instructions: "修改并测试", criteriaIds: ["facts"] } }]));
  store.settleModelRun(lead.id, { text: "已派工", receipt: receipt(pick) }, { type: "yield" });
  mkdirSync(repository);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  git(repository, "init", "-b", "main");
  git(repository, "config", "user.name", "PiOS Fixture");
  git(repository, "config", "user.email", "fixture@example.invalid");
  git(repository, "commit", "--allow-empty", "-m", "base");
  const workspace = createPiWorkspaceConfig(writer);
  workspace.set(repository);
  const worktrees = createWorkerWorktrees(writer.root, workspace);
  let queuedAtSettle: Task["state"] | undefined;
  const scheduler = createCompanyOrchestrator({ ...store, settleModelRun(...args) {
    const output = store.settleModelRun(...args);
    if (args[2].type === "handoff") queuedAtSettle = store.getTask(task.id).state;
    return output;
  } }, runtime, [], undefined, undefined, undefined, {
    workspace, worktrees, selfHeal: { backoffMs: [5, 5] },
  });
  close = scheduler.close;
  const tree = () => store.getMissionTree(root.id);
  const runs = () => tree().runs.filter(r => r.target.kind === "task" && r.target.taskId === task.id);
  const wait = async (check: () => boolean, timeoutMs = 8000) => {
    try { await until(check, timeoutMs); }
    catch (error) { throw new Error(JSON.stringify({ runs: runs().map(r => [r.state, r.failureKey]), incidents: tree().incidents,
      native: mode === "api" ? [] : native().slice(-5).map(x => x.reply ?? String(x.prompt).slice(0, 80)) }), { cause: error }); }
  };
  const native = () => readFileSync(log, "utf8").trim().split("\n").map(line => obj(JSON.parse(line)));
  scheduler.scheduleMission(root.id);
  return { root, task, runs, tree, store, native, wait, git, repository, worktrees, queuedState: () => queuedAtSettle,
    events: () => store.getEventsAfter(0, 500).events.filter(e => e.missionId === root.id) };
}

function continuationPrompt(h: Awaited<ReturnType<typeof lab>>) {
  const native = h.native(), threads = native.filter(x => x.method);
  assert.deepEqual(threads.map(x => x.method), ["thread/start", "thread/start"]);
  assert.notEqual(threads[0]?.thread, threads[1]?.thread);
  const firstPrompt = obj(JSON.parse(String(native.find(x => x.thread === threads[0]?.thread && x.prompt)?.prompt)));
  const prompt = String(native.find(x => x.thread === threads[1]?.thread && x.prompt)?.prompt);
  for (const anchor of [old, raw, source, "conversationHistory", "priorTurns", "resumePrompt", "recalledMemories"])
    assert(!prompt.includes(anchor) && !JSON.stringify(threads[1]).includes(anchor), anchor);
  const input = obj(JSON.parse(prompt));
  assert.deepEqual(Object.keys(input).sort(), ["assignment", "continuationInstruction", "freshSession", "gitWorkspace", "goal",
    "hardConstraints", "isContinuation", "worktreeWip", input.handoffNote ? "handoffNote" : "fallbackCheckpoint"].sort());
  assert.equal(input.freshSession, true);
  assert.match(String(input.continuationInstruction), /禁止重读 HANDOFF、ARCHITECTURE、CODE_MAP 等大文档或重扫全仓，直接按 nextStep 推进/);
  assert.equal(input.goal, h.root.goal);
  assert.deepEqual(input.hardConstraints, h.root.hardConstraints);
  assert.deepEqual(obj(input.assignment).acceptance, acceptance);
  assert.equal(obj(input.gitWorkspace).worktreePath, obj(firstPrompt.gitWorkspace).worktreePath);
  return input;
}

test("ctx-2/3: CLI warning → mandatory handoff → checked draft, commit, queue and fresh native thread", async t => {
  const h = await lab(t, "handoff");
  await h.wait(() => h.runs()[1]?.state === "succeeded");
  const [run, next] = h.runs();
  assert(run && next);
  assert.equal(run.state, "succeeded");
  assert.equal(h.queuedState(), "queued");
  assert.equal(run.targetRev, next.targetRev);
  const event = first(h.events().filter(e => e.kind === "task.handoff"));
  assert.equal(event.payload.runId, run.id);
  assert.equal(h.tree().incidents.length, 0);
  const draft = h.tree().artifacts.find(a => a.id === event.payload.artifactId);
  assert(draft?.kind === "draft" && draft.verificationLevel === "checked");
  const saved = obj(JSON.parse(new TextDecoder().decode(h.store.exportArtifact(draft.id))));
  assert.deepEqual(saved.changedFiles, ["result.txt"]);
  const entry = h.worktrees.forTask(h.task.id);
  assert(entry);
  assert.equal(saved.commit, h.git(entry.worktreePath, "rev-parse", "HEAD"));
  assert.equal(h.git(entry.worktreePath, "show", "HEAD:result.txt"), "partial");
  assert.notEqual(saved.commit, h.git(h.repository, "rev-parse", "HEAD"));
  const history = h.native();
  assert.match(JSON.stringify(first(history.filter(x => x.reply))), /_piosContextWarning/);
  assert(history.some(x => String(x.prompt).includes("【上下文交棒】") && /task\.handoff/.test(String(x.prompt))));
  assert.equal(obj(saved.budget).watermark, "critical");
  assert.deepEqual(continuationPrompt(h).handoffNote, { version: 1, ...q, branch: saved.branch, commit: saved.commit });
});

test("ctx-5: overflow keeps WIP, records sanitized diagnostics and self-heals into a fresh thread", async t => {
  const h = await lab(t, "overflow");
  await h.wait(() => h.runs()[1]?.state === "succeeded");
  const failed = first(h.runs()), incident = first(h.tree().incidents);
  assert.equal(failed.failureKey, "context_too_long");
  assert.equal(incident.failureKey, "context_too_long");
  assert.equal(failed.checkpoint?.kind, "context_overflow");
  const detail = obj(incident.detail.contextDiagnostics);
  assert.equal(detail.source, "usage");
  assert.equal(detail.watermark, "warning");
  assert.equal(detail.lastToolName, "text.count");
  assert.equal(detail.dirtyCount, 1);
  assert.equal(detail.aheadCommits, 0);
  assert.equal(detail.hasHandoff, false);
  assert(Number(detail.budgetTokens) > Number(detail.usedTokens));
  assert(Number(detail.ratio) >= 0.7);
  for (const token of [raw, h.repository, "result.txt", "Context window exceeded:"])
    assert(!JSON.stringify([incident.detail, failed.checkpoint]).includes(token), token);
  assert(h.events().some(e => e.kind === "run.self_heal_scheduled"));
  const resumed = continuationPrompt(h);
  assert.equal(obj(resumed.fallbackCheckpoint).lastToolName, "text.count");
  assert.deepEqual(obj(resumed.worktreeWip).dirtyFiles, ["result.txt"]);
});

test("handoff circuit breaker stops a handoff loop per task revision", { timeout: 30_000 }, async t => {
  const h = await lab(t, "cap");
  // Each attempt up to and including the circuit breaker starts and drains a fresh CLI process.
  await h.wait(() => h.runs().at(-1)?.state === "failed", 20_000);
  assert.equal(h.runs().length, MAX_HANDOFFS_PER_REV + 1);
  assert.equal(h.runs().at(-1)?.failureKey, "circuit_open");
  assert.equal(h.events().filter(e => e.kind === "task.handoff").length, MAX_HANDOFFS_PER_REV);
});

test("direct API does not force handoff at critical usage; an empty non-handoff stop remains missing_delivery", async t => {
  const h = await lab(t, "api");
  await h.wait(() => h.runs().some(r => r.state === "failed"));
  assert.equal(first(h.runs()).failureKey, "missing_delivery");
  assert(!h.events().some(e => e.kind === "task.handoff"));
});

test("handoff fields are bounded and control characters or missing fields are rejected", () => {
  assert.deepEqual(parseContextHandoffNote(q), { version: 1, ...q });
  assert.throws(() => parseContextHandoffNote({ ...q, done: ["ok\u202e"] }), /控制字符/);
  assert.throws(() => parseContextHandoffNote({ ...q, remaining: Array(11).fill("item") }), /最多十条/);
  assert.throws(() => parseContextHandoffNote({ ...q, nextStep: " " }), /非空/);
  assert.throws(() => parseContextHandoffNote({ ...q, summary: "a".repeat(501) }), /短文本/);
});


test("a queued head handoff remains runnable with unfinished children; ordinary delegation does not", t => {
  const { store } = harness(t), p = project(store, "组长待续");
  worker(store, p);
  store.settleModelRun(p.head.id, { text: "阶段交接", receipt: receipt(p.head.modelSnapshot) },
    { type: "handoff", checkpoint: { kind: "handoff", summary: q.summary, nextStep: q.nextStep } });
  const requests = ready(store.getMissionTree(p.root.id), new Set());
  assert(requests.some(r => r.kind === "task" && r.taskId === p.parent.id));
  const resumed = start(store, p.root, store.getTask(p.parent.id));
  const continuation = resolveContinuationContext(store, resumed);
  assert(continuation && "fallbackCheckpoint" in continuation);
  assert.equal(continuation.fallbackCheckpoint.nextStep, q.nextStep);
  assert.equal(continuation?.freshSession, true);
  store.settleModelRun(resumed.id, { text: "等子任务", receipt: receipt(resumed.modelSnapshot) }, { type: "yield" });
  assert.deepEqual(ready(store.getMissionTree(p.root.id), new Set()), []);
});

test("overflow can reuse a prior verified handoff, but never crosses revision or epoch", t => {
  const { store } = harness(t), p = project(store, "先前交接优先"), { child, employee } = worker(store, p);
  const draft = store.submitArtifact(employee.id, { title: "阶段交接单", kind: "draft", mediaType: "application/json", content: JSON.stringify({ version: 1, ...q }) });
  store.verifyArtifact(draft.id, { level: "checked" });
  store.settleModelRun(employee.id, { text: "阶段交接", receipt: receipt(employee.modelSnapshot) },
    { type: "handoff", artifactId: draft.id, checkpoint: { kind: "handoff", artifactId: draft.id, nextStep: q.nextStep } });
  const overflow = start(store, p.root, store.getTask(child.id));
  store.saveCheckpoint(overflow.id, { kind: "context_overflow", artifactId: draft.id, nextStep: "检查现场" });
  store.failRun(overflow.id, "context_too_long");
  store.systemSelfHealRequeueTask(child.id, overflow.id, "context_too_long", "续接", 1);
  const resumed = start(store, p.root, store.getTask(child.id));
  const continuation = resolveContinuationContext(store, resumed);
  assert(continuation && "handoffNote" in continuation);
  assert.deepEqual(continuation.handoffNote, { version: 1, ...q });
  assert.equal(resolveContinuationContext(store, { ...resumed, missionEpoch: p.root.epoch + 1 }), null);
  assert.equal(resolveContinuationContext(store, { ...resumed, targetRev: resumed.targetRev + 1 }), null);
});

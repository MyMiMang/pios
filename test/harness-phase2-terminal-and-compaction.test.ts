import sdkAssert from "node:assert/strict";
import { readFileSync as sdkRead } from "node:fs";
import { test as sdkTest } from "node:test";
import { createPiDirectPerform as sdkPerform, createPiSessionStore as sdkSessions } from "@pios/pi-adapter";
import { replyAnchor as sdkAnchor } from "../apps/desktop/prompt-layout.ts";
import * as sdkFixture from "./runtime-support.ts";

for (const compact of [false, true]) {
  sdkTest(`工具结论：${compact ? "SDK 压缩摘要及重建均保留" : "正常工具轮不改写已有前缀"}`, async t => {
    const bodies: sdkFixture.Json[] = [];
    const marker = "verified-file.ts exit=0 terminal=active";
    let reads = 0;
    const mock = await sdkFixture.server(t, (body, res) => {
      bodies.push(body);
      if (bodies.length === 1) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        sdkFixture.event(res, { usage: { prompt_tokens: compact ? 7780 : 250, completion_tokens: 20 }, choices: [
          { delta: { tool_calls: [{ index: 0, id: "first", function: { name: "department__view", arguments: "{}" } }] },
            finish_reason: "tool_calls" },
        ] });
        res.end("data: [DONE]\n\n");
      } else sdkFixture.chatReply(res, compact && bodies.length === 2 ? "checkpoint-only" : "done");
    });
    const perform = sdkPerform();
    const h = sdkFixture.environment(t, { runtime: {
      directPerform(ctx, signal, io) {
        return perform(ctx, signal, { ...io, toolConclusions() { reads++; return marker; } });
      },
    } });
    await sdkFixture.configure(h.runtime, sdkFixture.api(mock.url));
    const { session, input } = sdkFixture.turn(h, undefined, ["department.view"]);
    const result = await session.execute({ ...input, prompt: "p".repeat(compact ? 8400 : 120), contextWindowTokens: 8192,
      async invoke() { return { value: { result: "z".repeat(compact ? 8500 : 10) } }; },
    });
    sdkAssert.equal(result.text, "done");
    sdkAssert.equal(bodies.length, compact ? 3 : 2);
    sdkAssert.ok(!JSON.stringify(bodies[0]).includes(marker));
    const last = sdkFixture.array(bodies.at(-1)?.messages).map(sdkFixture.obj);
    if (compact) {
      sdkAssert.ok(JSON.stringify(bodies[1]).includes(marker));
      sdkAssert.match(JSON.stringify(bodies[1]), /关键路径、命令结果与运行中终端/);
      const first = String(last.find(m => m.role === "user")?.content);
      sdkAssert.match(first, /checkpoint-only[\s\S]*压缩保留：本轮已核实的关键工具结论/);
      sdkAssert.ok(first.endsWith(marker));
      sdkAssert.equal(JSON.stringify(last).split(marker).length, 2);
    } else {
      const initial = sdkFixture.array(bodies[0]?.messages);
      sdkAssert.deepEqual(last.slice(0, initial.length), initial);
      sdkAssert.equal(reads, 0);
      sdkAssert.ok(!JSON.stringify(last).includes(marker));
    }
  });
}

sdkTest("工具结论：仅 JSONL 历史带限长尾注，重开后保留回复锚点", async t => {
  const h = sdkFixture.environment(t);
  await sdkFixture.configure(h.runtime, sdkFixture.api("http://127.0.0.1:1"));
  const { run } = sdkFixture.turn(h);
  sdkAssert.ok(run.target.kind === "chat");
  const parent = h.store.getMessage(run.target.messageId);
  const id = parent.segmentId;
  const store = sdkSessions(h.writer);
  store.recordTurn(id, parent.content, "查完了", { toolConclusions: ["a.ts\nexit=0", ...Array<string>(12).fill("running")] });
  const reopened = sdkSessions(h.writer);
  const history = reopened.historyTurns(id);
  const answer = history[1]!.text;
  sdkAssert.ok(answer.startsWith("查完了\n\n[本轮关键结论]\na.ts exit=0\nrunning"));
  sdkAssert.ok(answer.split("\n\n")[1]!.split("\n").length <= 8);
  sdkAssert.ok(sdkRead(store.sessionTarget(id).filePath, "utf8").includes("[本轮关键结论]"));
  sdkAssert.ok(reopened.historySummary(id).includes(answer));
  sdkAssert.equal(reopened.list().find(s => s.id === id)?.lastPreview, "查完了");
  sdkAssert.equal(sdkAnchor(parent, "查完了", false, history)?.messageId, parent.id);
  store.recordTurn(id, "再查", "完成", { toolConclusions: ["长".repeat(2000)] });
  const suffix = reopened.historyTurns(id).at(-1)!.text.split("\n\n")[1]!;
  sdkAssert.ok(suffix.length > 0 && suffix.length <= 900);
  store.recordTurn(id, "继续", "原文", { toolConclusions: [] });
  sdkAssert.equal(reopened.historyTurns(id).at(-1)?.text, "原文");
});

import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { createPiTerminalPool, isTerminalReadOnlyAction, PI_TERMINAL_TOOL_DEFINITION, createPiWorkspaceConfig } from "@pios/pi-adapter";
import { isParallelReadOnlyCall, type ModelReceipt } from "@pios/contracts";
import { createToolConclusionLedger, RuntimeError } from "@pios/runtime";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { summarizeArgs } from "../apps/desktop/chat-tools-format.ts";
import { summarizeToolArgs, summarizeToolOutput } from "../apps/desktop/tool-trace.ts";
import { contextFailureOptions, executeTaskHandoff, parseContextHandoffNote, resolveContinuationContext } from "../apps/desktop/context-handoff.ts";
import { fixture } from "./support.ts";
import { harness, project, start, worker } from "./company-support.ts";
import { array, obj, until } from "./runtime-support.ts";

const tool = "pi.terminal", echo = 'node -e "process.stdin.pipe(process.stdout)"';
function terminal(t: TestContext, fullAccess = false) {
  const pool = createPiTerminalPool(), ctrl = new AbortController(), f = fixture(t);
  t.after(() => pool.close());
  const root = join(f.root, "workspace"), tmp = join(f.root, "pi-tmp");
  mkdirSync(root, { recursive: true });
  const exec = (args: Record<string, unknown>, run = "a", signal = ctrl.signal) =>
    pool.execute(run, root, args, signal, tmp, { fullAccess, writerRoot: f.root });
  return { exec, ctrl, pool, f };
}

test("terminal schema, list-only parallelism, isolated runs, stdin and cursor", async t => {
  const { exec } = terminal(t);
  assert.equal(PI_TERMINAL_TOOL_DEFINITION.inputSchema.additionalProperties, false);
  for (const action of ["start", "read", "write", "list", "stop"]) {
    assert.equal(isParallelReadOnlyCall(tool, { action }), action === "list");
    assert.equal(isTerminalReadOnlyAction({ action }), ["read", "list"].includes(action));
  }
  for (const args of [{ action: "start" }, { action: "start", command: echo, cwd: ".." }, { action: "list", x: true },
    { action: "start", command: "a".repeat(8193) }, { action: "start", command: echo, waitMs: 10001 }]) await assert.rejects(exec(args));
  const { terminalId } = await exec({ action: "start", command: echo, name: "回显", waitMs: 0 });
  assert.deepEqual((await exec({ action: "list" }, "b")).terminals, []);
  await assert.rejects(exec({ action: "write", terminalId, input: "x" }, "b"));
  for (const input of ["It's ok\n", "y\n", "\x03\n", "消息🦊\n"]) {
    assert.equal((await exec({ action: "write", terminalId, input, waitMs: 3000 })).output, input);
    assert.equal((await exec({ action: "read", terminalId })).output, "");
  }
  const all = await exec({ action: "read", terminalId, cursor: 0 });
  assert.equal(all.output, "It's ok\ny\n\x03\n消息🦊\n");
  assert.equal(all.cursor, Buffer.byteLength(String(all.output)));
  assert.equal((await exec({ action: "write", terminalId, eof: true, waitMs: 3000 })).state, "exited");
  await assert.rejects(exec({ action: "write", terminalId, input: "x" }));
});

for (const full of [false, true]) test(`stdin guards (full=${full})`, async t => {
  const { exec, f } = terminal(t, full);
  const { terminalId } = await exec({ action: "start", command: process.platform === "win32" ? "cmd" : "/bin/sh", waitMs: 0 });
  for (const input of ["echo runtime-v1.json", "echo writer.lock", "x\0", "a".repeat(16385),
    `echo no > "${join(f.root, "private.json")}"`, "echo no > .config/data.sqlite"]) {
    await assert.rejects(exec({ action: "write", input, terminalId, appendNewline: true }), input.slice(0, 25));
  }
  await exec({ action: "write", terminalId, input: "echo fixture/.e", waitMs: 0 });
  await assert.rejects(exec({ action: "write", terminalId, input: "nv\n" }));
  assert.equal((await exec({ action: "stop", terminalId })).state, "exited");
});

test("bounded UTF8 buffer and oldest exited record eviction", async t => {
  const { exec } = terminal(t);
  const { terminalId } = await exec({ action: "start", command: `node -e "process.stdout.write('文'.repeat(100000))"`, waitMs: 0 });
  let r = await exec({ action: "read", terminalId, waitMs: 3000, cursor: 300000 });
  assert.equal(r.state, "exited");
  r = await exec({ action: "read", terminalId, cursor: 0, maxBytes: 256 });
  assert.equal(r.droppedBytes, 300000 - 256 * 1024);
  assert.equal(r.output, "文".repeat(85));
  assert.equal(r.truncated, true);
  assert.equal((await exec({ action: "read", terminalId, cursor: 299997 })).output, "文");
  for (let i = 0; i < 8; i++) await exec({ action: "start", command: "exit 0" });
  assert.equal(array((await exec({ action: "list" })).terminals).length, 8);
  await assert.rejects(exec({ action: "read", terminalId }));
});

test("per-run and process quotas shared by independent pools", async t => {
  const a = terminal(t), b = terminal(t);
  const args = { action: "start", command: echo, waitMs: 0 };
  for (let i = 0; i < 16; i++) {
    await a.exec(args, String(i >> 2), new AbortController().signal);
    if (i === 3) await assert.rejects(a.exec(args, "0"), { reason: "terminal_limit" });
  }
  await assert.rejects(b.exec(args), { reason: "terminal_limit" });
  await a.pool.finishRun("1");
  assert.equal((await b.exec(args)).activeCount, 1);
  await Promise.all([a.pool.close(), b.pool.close()]);
  await assert.rejects(b.exec(args));
});

for (const mode of ["finish", "close", "abort", "stop"]) test(`descendant cleanup: ${mode}`, async t => {
  const { exec, pool, ctrl } = terminal(t);
  const command = `node -e "process.on('SIGTERM',()=>{}); console.log(process.pid); setInterval(()=>{},5000)"` +
    (process.platform === "win32" ? " & exit" : "; exit 0");
  const { output, terminalId } = await exec({ action: "start", command, waitMs: 3000 });
  const pid = Number(output);
  assert(pid > 1 && Number.isInteger(pid));
  process.kill(pid, 0);
  if (mode === "abort") ctrl.abort();
  if (mode === "finish") await pool.finishRun("a");
  if (mode === "close") await pool.close();
  if (mode === "stop") assert.equal((await exec({ action: "stop", terminalId })).state, "exited");
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
});

test("terminal approval and trace do not expose stdin or credentials", () => {
  const args = { action: "write", input: "never echo me", terminalId: "id", eof: true };
  const summary = summarizeArgs(tool, args);
  assert.match(summary.summary, /13 字符/);
  assert(!JSON.stringify(summary).includes(args.input));
  assert(!summarizeToolArgs(args, tool).includes(args.input));
  assert(!summarizeToolOutput({ output: args.input }, tool, args).preview.includes(args.input));
  assert(!summarizeToolOutput({ output: "Authorization: Bearer privateValue" }, tool).preview.includes("privateValue"));
});
function receipt(pick: ModelReceipt["route"]["selected"]): ModelReceipt {
  const usage = { inputTokens: null, outputTokens: null }, fast = { requested: pick.fast, dispatched: false, observed: "standard" } as const;
  return { route: { selected: pick, sent: pick, transport: "openai", providerReportedModel: null, fast,
    accountScope: "fixture" as ModelReceipt["route"]["accountScope"], accountGeneration: 0,
    endpointRef: "fixture" as ModelReceipt["route"]["endpointRef"] }, calls: 1, usage, observations: [{ reportedModel: null, fast, usage }] };
}

test("ledger ordering, bounded tails, target recovery and sensitive fields", () => {
  const book = createToolConclusionLedger(), path = "folder/result.ts";
  for (let i = 0; i < 25; i++) book.record("pi.read", { path: `src/${i}` }, { value: { text: "PRIVATE" } });
  assert.equal(book.lines().length, 12);
  book.record("pi.write", { path }, { value: { denied: true, reason: "stale" } });
  assert.match(book.lines()[0]!, /拒绝.*stale/);
  book.record("pi.write", { path }, { value: { ok: true } });
  book.record("pi.edit", { path }, { value: { ok: true } });
  book.record("artifact.submit", {}, { value: { id: "draft1", content: "PRIVATE" } });
  book.record("pi.bash", { command: "npm test" }, { value: { text: "diagnostic\nCommand exited with code 17" } });
  book.record(tool, { action: "start", command: "npm run dev" }, { value: { state: "running", terminalId: "term1", name: "构建" } });
  assert.match(book.lines()[0]!, /运行中.*term1.*构建/);
  assert.match(book.lines()[1]!, /失败.*exitCode=17/);
  assert.match(book.lines()[2]!, /已修改.*result.ts.*pi.edit/);
  assert(!book.formatForCompaction().includes("stale"));
  assert.equal(book.lines().filter(line => line.includes(path)).length, 1);
  book.record("pi.bash", { command: "npm test" }, { value: { text: "x".repeat(10000) + "PASS" } });
  book.record(tool, { action: "list" }, { value: { terminals: [{ terminalId: "term1", state: "exited", exitCode: 0 }] } });
  assert.doesNotMatch(book.formatForCompaction(), /运行中|失败|17\b.*exitCode/);
  assert.match(book.formatForCompaction(), /PASS/);
  for (const name of ["pi.mail.read", "pi.memory_remember", "pi.memory_forget", "pi.vault.get", "pi.host.screen", "pi.host.app"]) {
    book.record(name, { action: "clipboard_read", path: "PRIVATE" }, { value: { id: "PRIVATE", text: "PRIVATE" } });
    book.record(name, { action: "clipboard_read" }, { value: { ok: false, reason: "PRIVATE" } });
  }
  for (const prefix of ["Bearer ", "Basic ", "sk-", "ghp_", "github_pat_", "AIza", "xoxb-", "api_key=", "token:", "secret=", "password=", "eyJxx.abc.", "-----BEGIN TEST FIXTURE-----\n"]) {
    book.record("pi.bash", { command: prefix + "PRIVATE" }, { value: { text: prefix + "PRIVATE\x03" } });
  }
  assert.doesNotMatch(book.lines(100).join(""), /PRIVATE|[\p{Cc}]/u);
  assert.equal(book.lines().length, 16);
  assert(book.lines(100).every(line => line.length <= 220));
  assert(book.formatForCompaction().length <= 2400 && book.formatForCheckpoint().length <= 1800);
  assert(book.formatForCheckpoint(30).length <= 30);
});

for (const handoff of [true, false]) test(`SQLite continuation: ${handoff ? "handoff" : "overflow"}`, t => {
  const { store } = harness(t), p = project(store, "结论"), { child, employee } = worker(store, p);
  const lines = ["pi.edit result.ts", "pi.bash exitCode=0"];
  const q = { summary: "已修改", done: [], remaining: [], tested: [], nextStep: "核对" };
  assert.throws(() => parseContextHandoffNote({ ...q, toolConclusions: Array(17).fill("x") }));
  assert.throws(() => parseContextHandoffNote({ ...q, toolConclusions: ["x".repeat(221)] }));
  if (handoff) {
    const action = executeTaskHandoff(store, employee, { ...q, toolConclusions: ["forged"] }, undefined, undefined, lines);
    store.settleModelRun(employee.id, { text: "阶段交接", receipt: receipt(employee.modelSnapshot) }, action);
  } else {
    const { fallbackCheckpoint } = contextFailureOptions(store, employee, new RuntimeError("context_too_long"), {
      channelKind: "codex", model: "test", usedTokens: 5000, budgetTokens: 5000, ratio: 1, watermark: "safe", source: "usage",
      framedChars: 120, calls: 1, lastToolName: "pi.bash", handoffTriggered: false, toolConclusions: lines,
    });
    assert(fallbackCheckpoint);
    store.saveCheckpoint(employee.id, fallbackCheckpoint);
    store.failRun(employee.id, "context_too_long");
    store.systemSelfHealRequeueTask(child.id, employee.id, "context_too_long", "续接", 1);
  }
  const resumed = start(store, p.root, store.getTask(child.id));
  const ctx = resolveContinuationContext(store, resumed);
  assert(ctx);
  if ("handoffNote" in ctx) assert.deepEqual(ctx.handoffNote?.toolConclusions, lines);
  else assert.equal(ctx.fallbackCheckpoint.toolConclusions, lines.join("\n"));
});

test("host gates mutations, auto-approves full access, read/list need no owner decision", async t => {
  const h = sdkFixture.environment(t);
  await sdkFixture.configure(h.runtime, sdkFixture.api("http://127.0.0.1:1"));
  const { session, run } = sdkFixture.turn(h, undefined, [tool], undefined, false, "brain");
  const approvals = createChatApprovals(h.store, () => {}), ws = createPiWorkspaceConfig(h.writer);
  mkdirSync(ws.resolvedDir(), { recursive: true });
  const chat = createChatTools(h.writer.root, h.store, ws, approvals, createLearning(h.store), {});
  try {
    assert(chat.specialistHostTools.some(item => item.name === tool));
    const invoke = async (args: Record<string, unknown>) => obj((await chat.invokeChatTool(session.context, run, tool, args, null)).value);
    const gated = async (args: Record<string, unknown>, decision: "approved" | "denied") => {
      const result = invoke(args);
      await until(() => approvals.list().some(item => item.state === "pending"));
      approvals.respond(approvals.list().find(item => item.state === "pending")!.id, decision);
      return result;
    };
    const args = { action: "start", command: echo, waitMs: 0 };
    const { terminalId } = await gated(args, "approved");
    assert.equal(typeof terminalId, "string");
    assert.equal((await gated({ action: "write", terminalId, input: "x" }, "denied")).denied, true);
    assert.equal((await gated({ action: "stop", terminalId }, "denied")).denied, true);
    assert.equal((await invoke({ action: "read", terminalId })).state, "running");
    assert.equal(array((await invoke({ action: "list" })).terminals).length, 1);
    h.store.setFullAccess(h.store.fullAccessState().rev, true);
    assert.equal((await invoke({ action: "stop", terminalId })).state, "exited");
    await chat.finishRun(run.id);
    assert.deepEqual((await invoke({ action: "list" })).terminals, []);
  } finally { session.abort(); await chat.close(); }
});

test("real runtime tool gateway collects conclusions in result and diagnostics", async t => {
  let called = false;
  const mock = await sdkFixture.server(t, (_, res) => {
    if (called) return sdkFixture.chatReply(res, "done");
    called = true;
    sdkFixture.callTool(res, "pi.read", { path: "verified.ts" });
  });
  const h = sdkFixture.environment(t);
  await sdkFixture.configure(h.runtime, sdkFixture.api(mock.url));
  const { session, input } = sdkFixture.turn(h, undefined, ["pi.read"]);
  const result = await session.execute(input);
  assert.match(result.toolConclusions?.[0] ?? "", /verified.ts/);
  assert.deepEqual(result.toolConclusions, session.diagnostics().toolConclusions);
});

import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, realpathSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { validPort, type DepartmentId, type MissionId, type Run, type SegmentId } from "@pios/contracts";
import { learningPolicy } from "@pios/learning";
import { createPiDirectPerform } from "@pios/pi-adapter";
import { createDirectDialogCache, RuntimeError, type RunContext } from "@pios/runtime";
import { createAsyncWork, readOnlyWork } from "../apps/desktop/async-work.ts";
import { createCoordinationTools } from "../apps/desktop/coordination-tools.ts";
import { createGateway } from "../apps/desktop/gateway.ts";
import type { MissionWorkspacesService } from "../apps/desktop/mission-workspaces.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { definitions, installedTools } from "../apps/desktop/tool-definitions.ts";
import { createPiSessionStore } from "../packages/pi-adapter/src/session-store.ts";
import { createSpinGuard } from "../packages/runtime/src/spin-guard.ts";
import { first, profile } from "./company-support.ts";
import { api, array, configure, environment, event, model, obj, selection, type Json } from "./runtime-support.ts";

const pick = selection();
const otherPick = selection({ model: "other" });
type Environment = ReturnType<typeof environment>;
type Wire = { raw: string; body: Json; messages: Json[]; authorization: string | undefined };

async function loopback(t: TestContext, respond: (res: ServerResponse, call: Wire, index: number) => void) {
  const calls: Wire[] = [], errors: unknown[] = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) { assert(Buffer.isBuffer(chunk)); chunks.push(chunk); }
      const raw = Buffer.concat(chunks).toString("utf8"), body = obj(JSON.parse(raw));
      const call = { raw, body, messages: array(body.messages).map(obj), authorization: req.headers.authorization };
      calls.push(call);
      respond(res, call, calls.length);
    } catch (error) { errors.push(error); res.destroy(); }
  });
  for (;;) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    if (validPort(address.port)) {
      t.after(() => { server.closeAllConnections(); server.close(); assert.deepEqual(errors, []); });
      return { url: `http://127.0.0.1:${address.port}`, calls };
    }
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
}

function reply(res: ServerResponse, wire: Wire, delta: Json, usage?: Json) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  event(res, { model: wire.body.model, choices: [{ delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }],
    ...(usage ? { usage: { prompt_tokens: 100, completion_tokens: 10, ...usage } } : {}) });
  res.end("data: [DONE]\n\n");
}
function tool(name: string, args: Json) {
  return { index: 0, id: "call-fixture", type: "function", function: { name: name.replaceAll(".", "__"), arguments: JSON.stringify(args) } };
}
function assertPrefix(previous: Wire, next: Wire, completed: readonly Json[] = [], appended = 1) {
  const prior = `"messages":${JSON.stringify(previous.messages)}`;
  assert(previous.raw.includes(prior), "上一请求的消息序列必须按实际线上字节编码");
  const prefix = `"messages":${JSON.stringify([...previous.messages, ...completed]).slice(0, -1)},`;
  assert(next.raw.includes(prefix), "下一请求必须逐字节复用整个前缀，仅在尾部追加");
  assert.equal(next.messages.length, previous.messages.length + completed.length + appended);
  const tools = `"tools":${JSON.stringify(previous.body.tools)}`;
  assert(previous.raw.includes(tools) && next.raw.includes(tools), "工具名称、顺序和 schema 在线上必须逐字节一致");
  assert.equal(next.messages[0]?.content, previous.messages[0]?.content);
}

function standingFixture(h: Environment) {
  const dept = h.store.ownerCreateDepartment("常设研发组", "维护本地产品仓", profile("常设组长", pick));
  const dir = join(realpathSync(h.f.root), "standing-repo");
  const childDir = join(dir, "src");
  mkdirSync(childDir, { recursive: true });
  const bindings = new Map<MissionId, string>();
  const unexpected = () => { throw new Error("测试未预期变更工作区绑定或读取完整绑定记录"); };
  const workspaces: MissionWorkspacesService = {
    dirForDepartment: (id: DepartmentId) => id === dept.id ? dir : null,
    dirForMission: (id: MissionId | null) => id ? bindings.get(id) ?? null : null,
    validateRequested: (path: string) => realpathSync(path),
    bindForMission: unexpected, bindForDepartment: unexpected, getForMission: unexpected,
    list: () => [], listDepartments: () => ({}),
  };
  return { dept, dir, childDir, bindings, workspaces };
}

function initialize(h: Environment, picks = [pick]) {
  h.store.initializeCompany({ executive: profile("派司", pick), allowedModels: picks });
}

async function ask(h: Environment, host: ReturnType<typeof createCompanyOrchestrator>, content: string,
  segmentId?: SegmentId, ephemeral = false) {
  const message = host.submitMessage({ clientId: crypto.randomUUID(), content, ephemeral, ...(segmentId ? { segmentId } : {}) });
  await host.whenIdle();
  const result = h.store.getMessageResult(message.id);
  assert.equal(first(result.runs).state, "succeeded", JSON.stringify(result.runs));
  return { message, output: first(result.outputs) };
}

test("常设目录不能借新领域升级绕路，拒绝不占额度；诊断仅对大脑可见", async t => {
  const h = environment(t), { store } = h;
  initialize(h);
  const { dept, dir, workspaces } = standingFixture(h);
  const work = createAsyncWork(readOnlyWork(), () => {});
  const submissions: string[] = [];
  const coordinator = createCoordinationTools(store, work, workspaces, {
    submitMessage(input) { submissions.push(input.content); return store.submitMessage(input); },
    submitBrainEscalation(input) { submissions.push(input.content); return store.acceptBrainEscalation(input).message; },
    scheduleMission() {},
  });
  const message = store.submitMessage({ clientId: "standing-front", content: "维护产品" });
  const run = store.startRun({ kind: "chat", messageId: message.id });
  const ctx = { target: run.target, role: store.getRoleVersion(run.roleVersionId), workspaceRoot: dir,
    abortSignal: new AbortController().signal } as RunContext;
  const escalate = async (goal: string, context?: string) => obj((await coordinator.invoke(ctx, run, "pi.brain.escalate",
    { goal, reason: "new_domain", ...(context ? { context } : {}) })).value);
  try {
    for (const lane of [undefined, "front", "brain"] as const) {
      assert.equal(coordinator.visible("pi.diagnosis.record", lane), lane === "brain");
      for (const name of ["pi.brain.escalate", "pi.standing.route"])
        assert.equal(coordinator.visible(name, lane), lane !== "brain");
    }
    await assert.rejects(async () => coordinator.invoke(ctx, run, "pi.diagnosis.record", {}), { code: "denied" });
    const blocked = await escalate("修复交互", `目标是「${dir}」。`);
    assert.equal(blocked.ok, false);
    assert.match(String(blocked.error), /pi\.standing\.route/);
    const match = obj(blocked.standingDepartment);
    assert.deepEqual([match.id, match.name, match.workspaceDir], [dept.id, dept.name, dir]);
    assert.deepEqual(submissions, []);
    assert.equal((await escalate(`独立新库「${dir}-sibling」`)).ok, true, "相同路径前缀不是同一仓；拒绝未消耗升级额度");
    assert.equal(submissions.length, 1);
    await assert.rejects(() => escalate("再次升级"), { code: "denied" });
  } finally { await work.close(); }
});

test("建项和分派拒绝为常设目录新建组；模型收到完整冲突提示，复用原组正常", async t => {
  const task = { title: "维护产品", instructions: "核对既有实现", criteriaIds: ["c1"] };
  const assignment = { department: { name: "新临时组", charter: "临时工作", head: profile("临时负责人", pick) }, task };
  const mission = { title: "维护任务", goal: "修复回归", hardConstraints: [],
    acceptance: [{ id: "c1", requirement: "修复回归", check: "实跑测试" }], assignments: [assignment] };
  const h = environment(t, { runtime: { directPerform: createPiDirectPerform() } }), { store, runtime } = h;
  initialize(h);
  const { dept, dir, childDir, bindings, workspaces } = standingFixture(h);
  const upstream = await loopback(t, (res, call, i) => reply(res, call,
    i === 1 ? { tool_calls: [tool("mission.open", { mission: { ...mission, workspaceDir: childDir } })] }
      : i === 3 ? { tool_calls: [tool("department.assign", { assignment })] } : { content: "已改用原组" }));
  await configure(runtime, api(upstream.url));
  const sessions: ReturnType<typeof runtime.createRunSession>[] = [];
  function gateway(run: Run, name: string) {
    const controller = new AbortController(), tools = installedTools([]), names = [name];
    const advertised = definitions(names, tools);
    const session = runtime.createRunSession({ run, role: store.getRoleVersion(run.roleVersionId), companyId: store.getCompany().id,
      tools: names, abortSignal: controller.signal, oneShot: false, ephemeral: false, assertLive() {} });
    sessions.push(session);
    const gw = createGateway(store, runtime, { run, controller, pending: new Set(), ended: Promise.resolve() }, new Map(),
      advertised, tools, undefined, undefined, undefined, undefined, undefined, workspaces);
    return { session, advertised, gw, call: (args: Json) => gw.invoke(session.context, name, args) };
  }
  function chatRun(id: string) {
    const msg = store.submitMessage({ clientId: id, content: "维护产品", chatLane: "brain" });
    return store.startRun({ kind: "chat", messageId: msg.id });
  }
  let conflict = "";
  const conflictWithStanding = (err: unknown) => {
    assert(err instanceof Error);
    assert.equal(err.constructor.name, "StandingWorkspaceConflict");
    assert.equal(obj(err).code, "conflict");
    for (const part of [dept.id, dept.name, dir, "reuse", "pi.standing.route"]) assert(err.message.includes(part), err.message);
    conflict = err.message;
    return true;
  };
  const reuse = { department: { reuse: dept.id }, task };
  async function checkFeedback(attempt: ReturnType<typeof gateway>, responseIndex: number) {
    const got = await attempt.session.execute({ system: "维护产品", prompt: "请分派工作", tools: attempt.advertised,
      invoke: (ctx, name, args) => attempt.gw.invoke(ctx, name, args), onDelta() {} });
    assert.equal(got.text, "已改用原组");
    const feedback = obj(JSON.parse(String(upstream.calls[responseIndex]?.messages.find(m => m.role === "tool")?.content)));
    assert.deepEqual(feedback, { ok: false, recoverable: true, error: conflict });
  }
  try {
    const opener = gateway(chatRun("blocked-open"), "mission.open");
    await assert.rejects(() => opener.call({ mission: { ...mission, workspaceDir: childDir } }), conflictWithStanding);
    await checkFeedback(opener, 1);

    const allowed = gateway(chatRun("reuse-open"), "mission.open");
    assert.equal((await allowed.call({ mission: { ...mission, workspaceDir: dir, assignments: [reuse] } })).terminal, true);
    const decision = allowed.gw.conclude();
    assert(decision.type === "open");
    assert.deepEqual(decision.project.assignments, [reuse]);

    const root = store.openMission(chatRun("existing-project").id, { ...mission, assignments: [] });
    bindings.set(root.id, childDir);
    const executive = store.startRun({ kind: "mission", missionId: root.id, expectedEpoch: root.epoch, expectedRev: root.rev });
    const assigner = gateway(executive, "department.assign");
    await assert.rejects(() => assigner.call({ assignment }), conflictWithStanding);
    await checkFeedback(assigner, 3);
    assert.equal(obj((await assigner.call({ assignment: reuse })).value).departmentId, dept.id);
    assert.deepEqual(store.getMissionTree(root.id).tasks.map(row => row.departmentId), [dept.id]);
  } finally { for (const session of sessions) session.abort(); }
});

test("顺序探索 24 个新文件不累计空转，重叠翻看仍黄牌并熔断", () => {
  const spin = createSpinGuard();
  const body = (n: number) => Array.from({ length: 8 }, (_, i) => `源码文件 ${n} 第 ${i} 行：完整记录已检查的独立功能分支与验收证据`).join("\n");
  const read = (n: number, offset: number) => spin.after(spin.before("pi.read", { path: `src/part-${n}.ts`, offset }),
    { value: { content: body(n) } });
  for (let file = 1; file <= 24; file++) assert.equal(read(file, 0)?.level, undefined);
  for (let i = 1; i < 18; i++) {
    const warning = read(24, i);
    if (i === 12) assert.equal(warning?.kind, "redundantReadStreak");
    else assert.equal(warning?.level, undefined);
  }
  assert.throws(() => read(24, 18), err => err instanceof RuntimeError && err.reason === "tool_spin");
});

test("三轮直连复用完整线上前缀，工具与推理保留，记忆只更新一次", async t => {
  const upstream = await loopback(t, (res, call, i) => {
    if (i === 1) reply(res, call, { reasoning_content: "先核对在岗小组", tool_calls: [tool("department.view", {})] });
    else reply(res, call, { content: `答复 ${i}`, reasoning_content: `已核对 ${i}` }, i === 2
      ? { prompt_cache_hit_tokens: 72 } : { prompt_cache_hit_tokens: 10, prompt_tokens_details: { cached_tokens: 93 } });
  });
  const h = environment(t, { runtime: { directPerform: createPiDirectPerform({ dialogCache: createDirectDialogCache() }) } });
  await configure(h.runtime, api(upstream.url, "openai-compatible"));
  initialize(h);
  const { dept, dir, workspaces } = standingFixture(h);
  const host = createCompanyOrchestrator(h.store, h.runtime, [], undefined, undefined, undefined,
    { sessions: createPiSessionStore(h.writer), missionWorkspaces: workspaces });
  const memory = "交付核对时随附验收证据清单";
  try {
    const firstTurn = await ask(h, host, "请查看在岗常设小组");
    const { segmentId } = firstTurn.message;
    assert.equal(upstream.calls.length, 2);
    const [one, oneAfterTool] = upstream.calls as [Wire, Wire, ...Wire[]];
    const start = obj(JSON.parse(String(one.messages.at(-1)?.content)));
    const baseline = obj(start.contextBaseline);
    assert.deepEqual(baseline.standingTeams, [{ id: dept.id, name: dept.name, charter: "维护本地产品仓",
      workspaceDir: dir, headTitle: "常设组长", employeeCount: 0 }]);
    assert(Object.hasOwn(baseline, "learning"));
    assert.doesNotMatch(String(one.messages[0]?.content), /"(?:learning|standingTeams)"\s*:/);
    assertPrefix(one, oneAfterTool, [], 2);
    assert.deepEqual(oneAfterTool.messages.map(m => m.role), ["system", "user", "assistant", "tool"]);
    assert.equal(oneAfterTool.messages[2]?.reasoning_content, "先核对在岗小组");
    assert.equal(obj(array(oneAfterTool.messages[2]?.tool_calls)[0]).id, "call-fixture");
    assert.match(String(oneAfterTool.messages[3]?.content), new RegExp(dept.id));
    assert.equal(firstTurn.output.receipt.usage.cachedInputTokens, 72);

    h.store.rememberCompanyMemory({ kind: "preference", title: "交付证据", content: memory }, learningPolicy);
    const secondTurn = await ask(h, host, "下一步怎么安排？", segmentId);
    const two = upstream.calls[2]!;
    assertPrefix(oneAfterTool, two, [{ role: "assistant", content: "答复 2", reasoning_content: "已核对 2" }]);
    assert.equal(two.messages.at(-1)?.role, "user");
    const update = String(two.messages.at(-1)?.content);
    assert.match(update, /^\[上下文更新\]\n/);
    assert.match(update, new RegExp(memory));
    assert.match(update, /下一步怎么安排/);
    assert.equal(secondTurn.output.receipt.usage.cachedInputTokens, 93);

    await ask(h, host, "再说明验收方式", segmentId);
    const three = upstream.calls[3]!;
    assert.equal(upstream.calls.length, 4);
    assertPrefix(two, three, [{ role: "assistant", content: "答复 3", reasoning_content: "已核对 3" }]);
    const tail = String(three.messages.at(-1)?.content);
    assert.match(tail, /再说明验收方式/);
    assert.doesNotMatch(tail, /上下文更新|contextBaseline|standingTeams|conversationHistory/);
  } finally { await host.close(); }
});

test("新缓存实例从持久历史重放真实 user/assistant 消息，不再拼接旧历史字符串", async t => {
  const upstream = await loopback(t, (res, call, i) => reply(res, call, { content: `冷启答复 ${i}` }));
  let perform = createPiDirectPerform({ dialogCache: createDirectDialogCache() });
  const h = environment(t, { runtime: { directPerform: (...args) => perform(...args) } });
  await configure(h.runtime, api(upstream.url, "openai-compatible"));
  initialize(h);
  const open = () => createCompanyOrchestrator(h.store, h.runtime, [], undefined, undefined, undefined,
    { sessions: createPiSessionStore(h.writer) });
  let host = open();
  try {
    const replay = await ask(h, host, "冷启历史第一问");
    await host.close();
    perform = createPiDirectPerform({ dialogCache: createDirectDialogCache() });
    host = open();
    await ask(h, host, "冷启历史第二问", replay.message.segmentId);
    assert.equal(upstream.calls.length, 2);
    const cold = upstream.calls[1]!;
    assert.deepEqual(cold.messages.map(m => m.role), ["system", "user", "assistant", "user"]);
    assert.deepEqual(cold.messages.slice(1, 3), [{ role: "user", content: "冷启历史第一问" },
      { role: "assistant", content: replay.output.text }]);
    const current = obj(JSON.parse(String(cold.messages[3]?.content)));
    assert.equal(current.request, "冷启历史第二问");
    assert(Object.hasOwn(current, "contextBaseline") && !Object.hasOwn(current, "conversationHistory"));
  } finally { await host.close(); }
});

test("切模型、切账号、一次性问答与高水位均不串用对话窗口", async t => {
  const upstream = await loopback(t, (res, call, i) => reply(res, call, { content: `隔离答复 ${i}` }));
  const maxDialogBytes = 32_000;
  const h = environment(t, { runtime: { directPerform: createPiDirectPerform({ dialogCache: createDirectDialogCache({ maxDialogBytes }) }) } });
  await configure(h.runtime, api(upstream.url, "openai-compatible", [model(), model("other")]));
  initialize(h, [pick, otherPick]);
  const { store, runtime } = h;
  const key = crypto.randomUUID();
  await runtime.change({ kind: "account.put", expectedRevision: runtime.view().revision,
    account: { channel: "loop", id: "two", proxyId: null, auth: "api_key" }, secret: key });
  const host = createCompanyOrchestrator(store, runtime);
  const last = () => upstream.calls.at(-1)!;
  const roles = () => last().messages.map(m => m.role);
  const cold = () => assert.deepEqual(roles(), ["system", "user"]);
  try {
    const { message: { segmentId } } = await ask(h, host, "账号一的普通首轮");
    cold();
    const original = last();
    await ask(h, host, "账号一的后续轮", segmentId);
    assert.deepEqual(roles(), ["system", "user", "assistant", "user"]);
    store.setChatRoutes(store.chatRoutes().rev, { front: otherPick, brain: null });
    await ask(h, host, "切换模型后的首轮", segmentId);
    cold();
    assert.equal(last().body.model, "other");
    assert.equal(last().authorization, original.authorization);

    await runtime.change({ kind: "account.select", channel: "loop", accountId: "two", expectedRevision: runtime.view().revision, drain: "wait" });
    await ask(h, host, "切换账号后的首轮", segmentId);
    cold();
    assert.equal(last().authorization, `Bearer ${key}`);
    const switched = last();
    await ask(h, host, "只在一次性问答内出现的内容", segmentId, true);
    cold();
    assert.doesNotMatch(last().raw, /切换账号后的首轮|standingTeams|上下文更新\\n\{/);
    const temporary = obj(JSON.parse(String(last().messages[1]?.content)));
    assert.deepEqual(temporary.contextBaseline ?? {}, {});
    assert.equal(last().body.tools, undefined);
    await ask(h, host, "回普通对话", segmentId);
    assertPrefix(switched, last(), [{ role: "assistant", content: "隔离答复 4" }]);
    assert.doesNotMatch(last().raw, /只在一次性问答内出现的内容/);

    await ask(h, host, "高".repeat(12_000), segmentId);
    cold();
    assert(Buffer.byteLength(JSON.stringify(last().messages)) > maxDialogBytes);
    assert.doesNotMatch(last().raw, /回普通对话/);
    await ask(h, host, "高水位后的新窗口", segmentId);
    cold();
    await ask(h, host, "新窗口继续追加", segmentId);
    assert.deepEqual(roles(), ["system", "user", "assistant", "user"]);
    assert.doesNotMatch(last().raw, /高高高高高|账号一的普通首轮|只在一次性问答内出现的内容/);
  } finally { await host.close(); }
});

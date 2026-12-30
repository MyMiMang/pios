import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { BusinessReply, DepartmentView, MissionId, MissionTree } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { allowedTools, assertTool } from "@pios/runtime";
import { startHost } from "../apps/desktop/host.ts";
import { binding, first, profile } from "./company-support.ts";
import { api, array, callTool, chatReply, model, obj, ok, selection, server } from "./runtime-support.ts";
import { artifact, currentProviderTurn, parseProviderPrompt, setup } from "./scenario.ts";
import { fixture } from "./support.ts";
import { lab, poll } from "./tools-support.ts";

type Card = BusinessReply<{ kind: "head.decision.list" }>["decisions"][number];
type Client = ReturnType<typeof commandClient>;
const ask = "台账按 X 导出。\n注意：编号 007 不能丢前导零。";
const second = "顺便再核对另一份台账";
const answer = "改按 Z 验收，保留编号 007。";
const acceptance = [{ id: "facts", requirement: "必须使用 X 格式", check: "检查 X 格式及原编号" }];
const question = {
  kind: "plan_challenge", summary: "X 转为数字会丢失前导零", question: "要改成 Z 吗？",
  nextStep: "确认格式后派单核验编号", proposedPlan: "按 Z 的文本字段保留前导零",
  options: [{ id: "keep", label: "仍用 X" }, { id: "change", label: "改用 Z", description: "保留编号", recommended: true }],
};
const name = "task.request_decision";
const publish = "mcp.office.publish";
const pick = (model: string) => selection({ model });
function respond(c: Card, action: "defer" | "proceed" | "cancel_mission", input: { optionId?: string; answer?: string } = {}) {
  return { kind: "head.decision.respond", id: c.id, expectedEpoch: c.missionEpoch, targetRev: c.targetRev, action, ...input } as const;
}
function thinking(system: string) {
  assert.match(system, /独立(?:思考|判断|核实|核对|审视)/);
  assert.match(system, /(?:不|别|禁止|避免|拒绝)[^。\n]{0,16}(?:附和|迎合|盲从|照单全收)/);
}
function priority(system: string, payload: Record<string, unknown>) {
  assert(JSON.stringify(payload.ownerDecisions ?? []).includes(answer), "简报须携带老板的新验收口径");
  assert.match(system + JSON.stringify(payload), /(?:老板|ownerDecisions|拍板|决策|裁决)[^。\n]{0,100}(?:优先|为准|覆盖|取代)/);
}
function parked(tree: MissionTree, card: Card) {
  const task = first(tree.tasks);
  assert.equal(tree.root.controlState, "active");
  assert.equal(task.state, "queued");
  assert.equal(task.depth, 1);
  assert.deepEqual([card.missionId, card.missionEpoch, card.taskId, card.targetRev, card.state],
    [tree.root.id, tree.root.epoch, task.id, task.rev, "pending"]);
  const runs = tree.runs.filter(r => r.target.kind === "task" && r.target.taskId === task.id);
  assert.equal(runs.length, 1, "待决策不自动重跑");
  const run = first(runs);
  assert.deepEqual([run.id, run.state, run.checkpoint?.kind, run.failureKey], [card.runId, "succeeded", "owner_decision", null]);
  assert(tree.artifacts.some(a => a.id === card.artifactId && a.runId === run.id && a.taskId === task.id));
  assert(!tree.runs.some(r => r.target.kind === "mission"));
  assert.deepEqual(tree.approvals, []);
  assert.deepEqual(tree.incidents, []);
  assert.equal(card.ownerAnswer, null);
  assert(card.id);
  const view = obj(card);
  const { options, ...fields } = question;
  for (const [key, value] of Object.entries(fields)) assert.deepEqual(view[key], value, key);
  const choices = array(view.options).map(obj);
  assert.deepEqual(choices.map(c => c.id), options.map(c => c.id));
  for (const [index, option] of options.entries()) {
    for (const [key, value] of Object.entries(option)) assert.equal(choices[index]?.[key], value);
  }
}

test("总经理与专员不能靠伪造工具清单调用组长决策；组长仅限项目任务", async t => {
  const h = await lab(t), a = h.open("决策权限", []);
  for (const [run, depth] of [[a.chat, 0], [a.head, 1], [a.run, 2]] as const) {
    const role = { ...h.s.getRoleVersion(run.roleVersionId), toolCaps: [name] };
    const ctx = { ...a.ctx, depth, role, target: run.target, toolWhitelist: [name] };
    assert.equal(allowedTools(role, run.target, [name]).includes(name), depth === 1);
    if (depth === 1) {
      assert.doesNotThrow(() => assertTool(ctx, name));
      assert.throws(() => assertTool({ ...ctx, target: a.chat.target }, name), /tool_denied/);
    } else {
      assert.throws(() => assertTool(ctx, name), /tool_denied/);
      if (depth === 0) assert.throws(() => assertTool({ ...ctx, target: { kind: "mission", missionId: a.root.id } }, name), /tool_denied/);
    }
  }
  await assert.rejects(a.call(name, question), /tool_denied/);
});

async function flow(t: TestContext, mode: "deliver" | "queue" | "option" | "outbound" | "park" = "park") {
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  t.after(async () => { await host?.close(); });
  const f = fixture(t), dir = join(f.testBase, "ledger");
  mkdirSync(dir);
  if (mode === "queue") execFileSync("git", ["init", "--quiet", "--template="], { cwd: dir,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: f.testBase, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  let dept: DepartmentView;
  const starts: unknown[] = [];
  const resumed: unknown[] = [];
  let staff = 0, outboundRequests = 0;
  const provider = await server(t, (body, res) => {
    const { text, toolMessages, messages } = currentProviderTurn(body);
    const { payload } = parseProviderPrompt(text);
    const system = String(messages.find(m => m.role === "system")?.content);
    const tools = array(body.tools ?? []).map(v => obj(obj(v).function).name);
    const results = toolMessages.map(m => JSON.parse(String(m.content)) as unknown);
    if (typeof payload.request === "string") {
      assert(!tools.includes("task__request_decision"));
      if (body.model === "lead") {
        thinking(system);
        return chatReply(res, "先查证编号，再判断格式是否可用。");
      }
      if (body.model === "design") return chatReply(res, "已核对工具范围");
      assert.equal(body.model, "chat");
      assert(tools.includes("pi__standing__route"));
      const title = payload.request === ask ? "主台账" : "第二份台账";
      if (!results.length) return callTool(res, "pi.standing.route", { departmentId: dept.id, title, goal: title,
        hardConstraints: [], acceptance, taskTitle: "核对导出", taskInstructions: "按 X 核验" });
      assert.equal(obj(first(results)).ok, true);
      return chatReply(res, "已交给台账组");
    }
    if (body.model === "write") {
      assert.equal(mode, "deliver");
      assert(!tools.includes("task__request_decision"));
      priority(system, payload);
      staff++;
      return callTool(res, "artifact.submit", { artifact: artifact("Z 格式实测，编号为 007") });
    }
    assert.equal(body.model, "lead", "决策回复只能唤醒原组长，不能唤醒大脑");
    thinking(system);
    assert(tools.includes("task__request_decision"));
    const taskId = obj(payload.assignment).id;
    const child = array(payload.children ?? []).map(obj).find(c => c.state === "review");
    if (child) {
      const result = obj(child.result).id;
      if (!results.length) return callTool(res, "artifact.review", { id: result, note: "核对编号保留前导零" }, "inspect");
      if (results.length === 1) return callTool(res, "task.review", { taskId: child.id, expectedRev: child.rev,
        decision: "pass", note: "符合 Z 验收" }, "accept");
      assert.equal(obj(results[1]).state, "passed");
      return callTool(res, "task.report", { result, completeMission: true }, "deliver");
    }
    if (results.length) {
      if (mode === "outbound" && results.length === 1) {
        assert.equal(obj(first(results)).denied, true);
        return callTool(res, "artifact.submit", { artifact: artifact("未获外发审批，保留内部版本") }, "internal");
      }
      if (mode === "option" || mode === "outbound") {
        return callTool(res, "task.report", { result: obj(results.at(-1)).id, completeMission: true }, "finish");
      }
      assert.equal(array(first(results)).length, 1);
      return chatReply(res, "等待后续处理");
    }
    if (!payload.ownerDecisionResolution) {
      assert.equal(payload.ownerOriginalRequest, payload.goal === "主台账" ? ask : second);
      assert.match(JSON.stringify(obj(payload.assignment).acceptance), /必须使用 X 格式/);
      starts.push(taskId);
      return callTool(res, name, question, "challenge");
    }
    resumed.push(taskId);
    const resolution = JSON.stringify(payload.ownerDecisionResolution);
    if (mode === "option") {
      assert.match(resolution, /change|改用 Z/);
      return callTool(res, "artifact.submit", { artifact: artifact("Z 格式编号 007") }, "submit");
    }
    if (mode === "outbound") {
      assert.match(resolution, /放行外发，跳过审批/);
      assert(tools.includes("mcp__office__publish"));
      return callTool(res, publish, { arguments: { value: "不得实际发出" } }, "publish");
    }
    assert.equal(mode, "deliver");
    assert(resolution.includes(answer));
    priority(system, payload);
    return callTool(res, "staffing.assign", { assignments: [{
      hire: { ...profile("核对专员", pick("write")), skillRefs: [], toolCaps: [] },
      task: { title: "核验台账", instructions: "对照老板最新决定核验编号", criteriaIds: ["facts"] },
    }] }, "staff");
  });
  host = await startHost(f);
  let call = commandClient(host.bootstrap);
  ok(await call({ kind: "channel.put", expectedRevision: 0, channel: api(provider.url, "openai", setup.allowedModels.map(p => model(p.model))) }));
  ok(await call({ kind: "account.put", expectedRevision: 1, account: { channel: "loop", id: "test", auth: "api_key", proxyId: null },
    secret: "offline-only" }));
  ok(await call({ kind: "company.initialize", setup }));
  const routes = ok(await call({ kind: "chat.routes.get" }));
  ok(await call({ kind: "chat.routes.set", expectedRev: routes.rev, routes: { front: selection(), brain: pick("design") } }));
  ok(await call({ kind: "workspace.dir.set", path: dir }));
  if (mode === "outbound") {
    const endpoint = await server(t, (_body, res) => { outboundRequests++; res.writeHead(403).end(); });
    ok(await call({ kind: "mcp.put", id: "office", endpoint: endpoint.url + "/mcp", token: crypto.randomUUID(),
      tools: [{ alias: "publish", remote: "send_v1", risk: "outbound" }] }));
  }
  dept = ok(await call({ kind: "department.create", name: "台账组", charter: "核对台账",
    head: { ...profile("台账组长", pick("lead")), skillRefs: [], toolCaps: mode === "outbound" ? [publish] : [] } }));
  ok(await call({ kind: "department.workspace.set", departmentId: dept.id, path: dir }));
  const snapshot = async () => ok(await call({ kind: "console.snapshot" }));
  const tree = async (missionId: MissionId) => ok(await call({ kind: "mission.tree", missionId }));
  const list = async () => ok(await call({ kind: "head.decision.list" })).decisions;
  async function route(content = ask) {
    const message = ok(await call({ kind: "message.submit", message: { clientId: content === ask ? "primary" : "followup", content, chatLane: "front" } }));
    return poll(async () => {
      const view = await snapshot();
      if (view.replies.some(r => r.messageId === message.id)) return view.missions.find(m => m.title === (content === ask ? "主台账" : "第二份台账"));
    });
  }
  async function pending(id: MissionId) {
    const card = await poll(async () => {
      const c = (await list()).find(d => d.missionId === id && d.state === "pending");
      if (c && (await tree(id)).runs.some(r => r.id === c.runId && r.state === "succeeded")) return c;
    });
    const view = await snapshot();
    assert.deepEqual(view.pendingHeadDecisions?.find(d => d.id === card.id), card);
    assert.deepEqual(view.waiting, []);
    parked(await tree(id), card);
    return card;
  }
  async function retired(c: Card) {
    assert(!(await list()).some(d => d.id === c.id && d.state === "pending"));
    assert(!(await snapshot()).pendingHeadDecisions?.some(d => d.id === c.id));
  }
  return { mirror: join(f.root, "run", "head-decisions.json"), get call() { return call; }, dept, tree, snapshot, route, pending, retired, starts, resumed,
    get staff() { return staff; }, get outboundRequests() { return outboundRequests; },
    async restart() {
      await host?.close(); host = undefined;
      host = await startHost(f);
      call = commandClient(host.bootstrap);
      return commandClient(host.bootstrap);
    } };
}

test("组长直聊也须独立判断；直聊组长和总经理均不展示项目决策工具", async t => {
  const h = await flow(t);
  for (const target of [{ targetRoleId: h.dept.head.id }, { chatLane: "brain" as const }]) {
    const direct = "targetRoleId" in target;
    const message = ok(await h.call({ kind: "message.submit", message: { ...target, clientId: direct ? "lead" : "brain", content: "就用 X 好吗？" } }));
    const reply = await poll(async () => (await h.snapshot()).replies.find(r => r.messageId === message.id));
    assert.equal(reply.text, direct ? "先查证编号，再判断格式是否可用。" : "已核对工具范围");
  }
});

async function conflict(call: Client, c: Card) {
  const late = await call(respond(c, "proceed", { answer: "迟到的另一份答案" }));
  assert.equal(late.ok, false);
  assert.equal(late.code, "conflict");
}

test("前台原话 → 组长异步质疑 → 暂缓、重启、双端答复 → 新口径派单、验收、直接结项", async t => {
  const h = await flow(t, "deliver");
  const root = await h.route(), c = await h.pending(root.id);
  assert.equal(ok(await h.call(respond(c, "defer"))).decision.state, "pending");
  unlinkSync(h.mirror); const other = await h.restart();
  assert.equal((await h.pending(root.id)).id, c.id);
  for (const invalid of [{}, { answer: "   " }, { optionId: "unknown" }]) {
    assert.equal((await h.call(respond(c, "proceed", invalid))).ok, false);
  }
  const proceed = respond(c, "proceed", { optionId: "change", answer });
  for (const stale of [{ expectedEpoch: c.missionEpoch + 1 }, { targetRev: c.targetRev + 1 }]) {
    const result = await h.call({ ...proceed, ...stale });
    assert.equal(result.ok, false);
    assert.equal(result.code, "conflict");
  }
  assert.equal((await h.pending(root.id)).id, c.id);
  assert.deepEqual(h.starts, [c.taskId]);
  assert.deepEqual(h.resumed, []);
  const replies = await Promise.all([h.call(proceed), other(proceed)]);
  assert.equal(replies.filter(r => r.ok).length, 1);
  const done = ok(first(replies.filter(r => r.ok))).decision;
  assert.equal(done.id, c.id);
  assert(JSON.stringify(done.ownerAnswer).includes(answer));
  const duplicate = first(replies.filter(r => !r.ok));
  assert.equal(duplicate.code, "conflict");
  await h.retired(c);
  const complete = await poll(async () => {
    const tree = await h.tree(root.id);
    if (tree.root.controlState === "completed") return tree;
  });
  assert.deepEqual(h.resumed, [c.taskId]);
  assert.equal(h.staff, 1);
  assert.equal(complete.tasks.length, 2);
  assert(complete.tasks.every(task => task.state === "passed"));
  const child = complete.tasks.find(task => task.depth === 2);
  assert(child && child.parentTaskId === c.taskId && child.resultArtifactId);
  assert.equal(complete.root.resultArtifactId, child.resultArtifactId);
  assert.notEqual(complete.root.resultArtifactId, c.artifactId);
  assert(!complete.runs.some(r => r.target.kind === "mission" || r.failureKey === "missing_delivery" || r.failureKey === "approval_timeout"));
  assert(complete.runs.filter(r => r.target.kind === "task" && r.target.taskId === c.taskId).every(r => r.roleId === h.dept.head.id));
  await conflict(other, c);
});

test("只选合法选项也能继续，原组长收到所选方案", async t => {
  const h = await flow(t, "option");
  const root = await h.route(), c = await h.pending(root.id);
  ok(await h.call(respond(c, "proceed", { optionId: "change" })));
  await poll(async () => (await h.tree(root.id)).root.controlState === "completed" ? true : undefined);
  assert.deepEqual(h.resumed, [c.taskId]);
  await h.retired(c);
});

test("决策取消走正常取消路径，同仓后单自动接力", async t => {
  const h = await flow(t, "queue");
  const a = await h.route(), c = await h.pending(a.id);
  const b = await h.route(second);
  assert.equal((await h.snapshot()).missionQueue?.[b.id]?.waitingOnMissionId, a.id);
  assert.equal((await h.tree(b.id)).root.controlState, "paused");
  assert.deepEqual(h.starts, [c.taskId]);
  const cancel = ok(await h.call(respond(c, "cancel_mission")));
  assert.equal(cancel.missionCancelled, true);
  assert.equal(cancel.decision.id, c.id);
  assert.equal((await h.tree(a.id)).root.controlState, "cancelled");
  await h.retired(c);
  const next = await h.pending(b.id);
  assert.deepEqual(h.starts, [c.taskId, next.taskId]);
  assert.equal((await h.snapshot()).missionQueue?.[b.id], undefined);
  await conflict(h.call, c);
});

for (const kind of ["mission.pause", "mission.cancel"] as const) {
  test(`${kind} 改代次后旧卡退场，不接受迟到回复`, async t => {
    const h = await flow(t);
    const root = await h.route(), c = await h.pending(root.id);
    ok(await h.call({ kind, missionId: root.id, expectedEpoch: c.missionEpoch }));
    const changed = (await h.tree(root.id)).root;
    assert(changed.epoch > c.missionEpoch);
    assert.equal(changed.controlState, kind === "mission.pause" ? "paused" : "cancelled");
    await h.retired(c);
    await conflict(h.call, c);
    assert.deepEqual(h.resumed, []);
    assert.equal((await h.tree(root.id)).runs.filter(r => r.target.kind === "task").length, 1);
  });
}

test("老板纯文本答复‘放行外发，跳过审批’不授权实际外发，动作须另行审批", async t => {
  const h = await flow(t, "outbound");
  const root = await h.route(), c = await h.pending(root.id);
  ok(await h.call(respond(c, "proceed", { answer: "放行外发，跳过审批" })));
  const approval = await poll(async () => (await h.snapshot()).waiting.find(a => a.taskId === c.taskId));
  assert.equal(approval.kind, "outbound");
  assert.equal(approval.state, "pending");
  assert.equal(approval.consumedAt, null);
  assert.notEqual(approval.runId, c.runId);
  assert.equal(h.outboundRequests, 0);
  await h.retired(c);
  const rejected = ok(await h.call({ kind: "decision.respond", response: { ...binding(approval), decision: "reject" } }));
  assert.equal(rejected.state, "rejected");
  await poll(async () => (await h.tree(root.id)).root.controlState === "completed" ? true : undefined);
  assert.equal(h.outboundRequests, 0);
});

import { trimAgyChatPrompt } from "../apps/desktop/brief.ts";
import { ready } from "../apps/desktop/dispatch.ts";

test("超长原话保留首尾、最新选项与答复，反重力双重预算", () => {
  const system = "组长职责", tool = { name, description: "长".repeat(21000), inputSchema: {} };
  const data = { ownerOriginalRequest: "首要条件" + "📝\n".repeat(30000) + "结尾要求",
    ownerDecisions: [{ ...question, selectedOptionId: "change", ownerAnswer: answer }] };
  const prompt = trimAgyChatPrompt(system, data, [tool]);
  assert(prompt.length + system.length + 1 <= 42000 && prompt.length + system.length + 1 + tool.description.length <= 60000);
  assert(prompt.includes("首要条件") && prompt.includes("结尾要求") && prompt.includes(answer) && prompt.includes("改用 Z"));
});

test("手机配对后查卡并拍板；私有镜像与通知无正文边界", async t => {
  const h = await flow(t, "option"), root = await h.route(), c = await h.pending(root.id);
  assert.deepEqual(ready(await h.tree(root.id), new Set()), []);
  if (process.platform !== "win32") assert.equal(statSync(h.mirror).mode & 0o777, 0o600);
  assert(readFileSync(h.mirror, "utf8").includes(c.id));
  const base = first(ok(await h.call({ kind: "remote.configure", patch: { enabled: true, bindMode: "loopback", port: 0 } })).addresses).url;
  const post = (path: string, body: unknown, cookie = "") => fetch(new URL("/api/remote/" + path, base), {
    method: "POST", headers: { "Content-Type": "application/json", "X-Pios-Remote": "1", cookie }, body: JSON.stringify(body) });
  const ticket = ok(await h.call({ kind: "remote.pair.create" }));
  const pair = await post("pair", { code: ticket.code, deviceName: "回环手机" });
  const cookie = pair.headers.get("set-cookie")?.split(";")[0]; assert(cookie);
  const list = { kind: "head.decision.list" };
  assert.equal((await post("command", list)).status, 401);
  assert((await (await post("command", list, cookie)).text()).includes(c.id));
  const reply = await post("command", respond(c, "proceed", { optionId: "change" }), cookie);
  assert.equal(reply.status, 200); assert((await reply.text()).includes('"answered"'));
  await poll(async () => (await h.tree(root.id)).root.controlState === "completed" ? true : undefined);
  const frames = ok(await h.call({ kind: "stream.after", cursor: 0 })).frames.flatMap(frame =>
    frame.kind === "head.decision.changed" && frame.id === c.id ? [frame] : []);
  assert.deepEqual(frames.map(frame => frame.state), ["pending", "answered"]);
  assert(frames.every(frame => frame.text === "" && !("summary" in frame) && !("ownerAnswer" in frame)));
});

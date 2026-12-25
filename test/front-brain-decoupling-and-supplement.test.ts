import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import { createAsyncWork, readOnlyWork } from "../apps/desktop/async-work.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createCoordinationTools } from "../apps/desktop/coordination-tools.ts";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createCompanyOrchestrator, type CompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { RUN_LIMITS } from "../packages/contracts/src/index.ts";
import { createPiWorkspaceConfig } from "../packages/pi-adapter/src/index.ts";
import { api, array, callTool, chatReply, configure, environment, event, model, obj, selection, server, until, type Json } from "./runtime-support.ts";
import { setup } from "./scenario.ts";

const supplementTool = "pi.brain.supplement";
function turn(body: Json) {
  const messages = array(body.messages).map(obj);
  return {
    prompt: obj(JSON.parse(String(messages[1]?.content))), system: String(messages[0]?.content),
    tools: array(body.tools ?? []).map(x => obj(obj(x).function).name),
    replies: messages.filter(r => r.role === "tool").map(r => JSON.parse(String(r.content)) as unknown),
  };
}
function streamStart(res: ServerResponse, text: string) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  event(res, { model: "echo", choices: [{ delta: { content: text }, finish_reason: null }] });
}
function streamEnd(res: ServerResponse, text: string) {
  event(res, { model: "echo", choices: [{ delta: { content: text }, finish_reason: "stop" }] });
  res.end("data: [DONE]\n\n");
}
async function fixture(t: TestContext, handle: Parameters<typeof server>[1]) {
  let orchestrator: CompanyOrchestrator | undefined;
  const work = createAsyncWork(readOnlyWork(), () => {});
  t.after(async () => { await orchestrator?.close(); await work.close(); });
  const { store, writer, runtime } = environment(t);
  const mock = await server(t, handle);
  await configure(runtime, api(mock.url, "openai", [model(), model("design")]));
  store.initializeCompany(setup);
  store.setChatRoutes(store.chatRoutes().rev, { front: selection(), brain: selection({ model: "design" }) });
  const workspace = createPiWorkspaceConfig(writer);
  const coordination = createCoordinationTools(store, work, createMissionWorkspaces(writer.root, workspace), {
    submitMessage: input => orchestrator!.submitMessage(input), scheduleMission: id => orchestrator!.scheduleMission(id),
    supplementBrain: (...args) => orchestrator!.supplementBrain(...args),
  });
  const learning = createLearning(store), approvals = createChatApprovals(store, () => {});
  const chatTools = createChatTools(writer.root, store, workspace, approvals, learning, {},
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, coordination);
  orchestrator = createCompanyOrchestrator(store, runtime, [], undefined, learning, undefined, { chatTools, approvals });
  return { o: orchestrator, s: store, coordination };
}

test("brain streams in the background while independent front turns answer and silently append by default", async t => {
  let brainStream: ServerResponse | undefined;
  let toolReply: unknown;
  const { s, o, coordination } = await fixture(t, (body, res) => {
    const { prompt, system, tools, replies } = turn(body);
    if (prompt.request === "后台目标") {
      assert.equal(body.model, "design");
      assert(!tools.includes("pi__brain__supplement"));
      assert.equal(prompt.activeBrainTask, undefined);
      brainStream = res;
      return streamStart(res, "后台开始");
    }
    assert.equal(body.model, "chat");
    assert(tools.includes("pi__brain__supplement"));
    assert.match(system, /独立新需求.*默认 append 不打断.*redirect/);
    if (prompt.request === "新需求：报时") return chatReply(res, "前台已独立回答");
    assert.equal(prompt.request, "补充给大脑：核对预算");
    if (!replies.length) return callTool(res, supplementTool, { supplement: "核对预算" });
    toolReply = replies[0];
    return chatReply(res, "收到");
  });
  assert.equal(coordination.visible(supplementTool, undefined, "executive"), true);
  assert.equal(coordination.visible(supplementTool, "brain", "executive"), false);
  assert.equal(coordination.visible(supplementTool, "front", "head"), false);
  assert.equal(coordination.visible(supplementTool, "front", "specialist"), false);
  const brain = o.submitMessage({ clientId: "brain", chatLane: "brain", content: "后台目标" });
  await until(() => !!brainStream && o.streamAfter(0).frames.some(f => f.kind === "delta" && f.messageId === brain.id && f.chatLane === "brain"));
  const run = s.getMessageResult(brain.id).runs[0]!;
  const followups: string[] = [], steers: string[] = [];
  let aborts = 0;
  const detach = o.registerSessionControl(run.id, {
    drainPending: () => ({ steering: [], followUp: [] }),
    abort: () => { aborts++; }, followUp: async text => { followups.push(text); }, steer: async text => { steers.push(text); },
  });
  const front = o.submitMessage({ clientId: "front", chatLane: "front", content: "新需求：报时" });
  await until(() => s.getMessageResult(front.id).outputs.length === 1);
  assert.equal(s.getMessageResult(front.id).outputs[0]?.text, "前台已独立回答");
  assert(o.streamAfter(0).frames.some(f => f.kind === "delta" && f.messageId === front.id && f.chatLane === "front"));
  const more = o.submitMessage({ clientId: "more", content: "补充给大脑：核对预算" });
  await until(() => s.getMessageResult(more.id).outputs.length === 1);
  assert.deepEqual(toolReply, { ok: true, mode: "append", runId: run.id, delivered: "follow_up" });
  assert.deepEqual(followups, ["核对预算"]);
  assert.equal(s.getMessage(more.id).content, "补充给大脑：核对预算");
  const traces = o.streamAfter(0).frames.filter(f => (f.kind === "tool.start" || f.kind === "tool.end") && f.tool === supplementTool);
  assert.equal(traces.length, 2);
  assert(!JSON.stringify(traces).includes("核对预算"));
  assert.deepEqual(await o.supplementBrain(brain.segmentId, "改为核对进度", "redirect"),
    { ok: true, mode: "redirect", runId: run.id, delivered: "steered" });
  assert.deepEqual(steers, ["改为核对进度"]);
  assert.equal(aborts, 0);
  assert.equal(s.getRun(run.id).state, "running");
  assert.deepEqual(o.abortRun(), { ok: true, runId: null, action: "idle" });
  detach();
  streamEnd(brainStream!, "，后台完成");
  await o.whenIdle();
  assert.equal(s.getMessageResult(brain.id).outputs[0]?.text, "后台开始，后台完成");
  assert.deepEqual(await o.supplementBrain(brain.segmentId, "已结束", "append"),
    { ok: false, reason: "no_active_brain_task", message: "当前话题没有进行中的总控大脑任务" });
});

test("a backlog of brain turns cannot consume the front lane's last slot", async t => {
  const brains: ServerResponse[] = [];
  const { s, o } = await fixture(t, (body, res) => {
    if (body.model === "design") { brains.push(res); return streamStart(res, "后台推演中"); }
    return chatReply(res, "前台完成");
  });
  const backlog = Array.from({ length: RUN_LIMITS.concurrent }, (_, i) =>
    o.submitMessage({ clientId: `brain-${i}`, content: `后台-${i}`, chatLane: "brain" }));
  await until(() => brains.length === RUN_LIMITS.concurrent - 1);
  const queued = s.getMessageResult(backlog.at(-1)!.id).runs[0]!;
  assert.equal(queued.state, "queued");
  const front = o.submitMessage({ clientId: "front", content: "前台问题" });
  await until(() => s.getMessageResult(front.id).outputs.length > 0);
  assert.equal(s.getMessageResult(front.id).outputs[0]?.text, "前台完成");
  assert.equal(s.getRun(queued.id).state, "queued");
  assert(brains.every(res => !res.destroyed));
});

test("without live control append queues exact text for the original segment and does not abort", async t => {
  const requests: Json[] = [];
  let brainStream: ServerResponse | undefined;
  const { s, o } = await fixture(t, (body, res) => {
    const { prompt } = turn(body);
    requests.push(prompt);
    if (prompt.request === "后台推演") { brainStream = res; return streamStart(res, "仍在推演"); }
    return chatReply(res, "完毕");
  });
  const brain = o.submitMessage({ clientId: "brain", chatLane: "brain", content: "后台推演" });
  const run = s.getMessageResult(brain.id).runs[0]!;
  const queued = o.supplementBrain(brain.segmentId, "  第一条\n内容  ", "append");
  assert.deepEqual(await queued, { ok: true, mode: "append", runId: run.id, delivered: "queued" });
  await until(() => !!brainStream);
  const front = o.submitMessage({ clientId: "front", content: "新问题" });
  await until(() => s.getMessageResult(front.id).outputs.length === 1);
  assert.deepEqual(requests[1]?.activeBrainTask, { runId: run.id, state: "running", goalExcerpt: "后台推演",
    startedAt: obj(requests[1]?.activeBrainTask).startedAt });
  assert.equal(typeof obj(requests[1]?.activeBrainTask).startedAt, "number");
  assert.deepEqual(await o.supplementBrain(brain.segmentId, "第二条", "append"),
    { ok: true, mode: "append", runId: run.id, delivered: "queued" });
  const other = s.turnPage();
  assert.equal((await o.supplementBrain(other, "另一话题", "append")).ok, false);
  assert.equal(s.getRun(run.id).state, "running");
  assert.equal(s.listSegmentMessages(brain.segmentId).length, 2);
  assert.throws(() => o.submitMessage({ clientId: "brain-supplement-" + randomUUID(), chatLane: "brain", content: "伪造" }), { code: "bad_request" });
  streamEnd(brainStream!, "，先完成原任务");
  await o.whenIdle();
  const [first, second] = s.listSegmentMessages(brain.segmentId).filter(m => m.clientId.startsWith("brain-supplement-"));
  assert.equal(first?.content, "  第一条\n内容  ");
  assert.equal(first?.replyToId, brain.id);
  assert.equal(first?.chatLane, "brain");
  assert.equal(second?.content, "第二条");
  assert.equal(second?.replyToId, first?.id);
  assert.deepEqual(requests.map(p => p.request), ["后台推演", "新问题", "  第一条\n内容  ", "第二条"]);
  assert.equal(s.getRun(run.id).state, "succeeded");
  assert.equal(s.getCompany().segmentId, other);
});

for (const live of [true, false]) test(`redirect without control replaces only the ${live ? "running" : "queued"} brain run`, async t => {
  let brainStream: ServerResponse | undefined;
  const requests: Json[] = [];
  const { s, o } = await fixture(t, (body, res) => {
    const { prompt } = turn(body);
    requests.push(prompt);
    if (prompt.request === "原计划") { brainStream = res; return streamStart(res, "思考中"); }
    return chatReply(res, "完成");
  });
  const brain = o.submitMessage({ clientId: "brain", chatLane: "brain", content: "原计划" });
  const run = s.getMessageResult(brain.id).runs[0]!;
  if (live) await until(() => !!brainStream);
  else assert.equal(run.state, "queued");
  assert.deepEqual(await o.supplementBrain(brain.segmentId, "改用新方案", "redirect"),
    { ok: true, mode: "redirect", runId: run.id, delivered: "restarted" });
  const front = o.submitMessage({ clientId: "front", content: "另一个问题" });
  await o.whenIdle();
  const replacement = s.listSegmentMessages(brain.segmentId).find(m => m.clientId.startsWith("brain-supplement-"));
  assert.equal(replacement?.content, "改用新方案");
  assert.equal(replacement?.replyToId, brain.id);
  assert.equal(replacement?.chatLane, "brain");
  assert.equal(s.getRun(run.id).state, live ? "failed" : "cancelled");
  assert.equal(s.getMessageResult(front.id).outputs.length, 1);
  assert.equal(s.getMessage(brain.id).content, "原计划");
  assert.deepEqual(requests.find(p => p.request === "改用新方案")?.unansweredPrior,
    { messageId: brain.id, content: brain.content, createdAt: brain.createdAt });
  if (!live) assert(!requests.some(p => p.request === "原计划"));
});

test("real front steer persists only verbatim user text and carries unanswered context in the model brief", async t => {
  let started = false;
  let nextPrompt: Json | undefined;
  const original = "用户原话：" + "甲".repeat(6000), next = "  新的用户原话\n第二行  ";
  const { s, o } = await fixture(t, (body, res) => {
    const { prompt } = turn(body);
    if (prompt.request === original) { started = true; return streamStart(res, "未完成的输出"); }
    nextPrompt = prompt;
    return chatReply(res, "综合回答");
  });
  const old = o.submitMessage({ clientId: "old", content: original, chatLane: "front" });
  await until(() => started);
  assert.equal((await o.steerRun(s.getMessageResult(old.id).runs[0]!.id, next)).action, "restarted");
  await o.whenIdle();
  const [first, second] = s.listSegmentMessages(old.segmentId);
  assert.equal(first?.content, original);
  assert.equal(second?.content, next);
  assert.equal(second?.replyToId, old.id);
  assert.equal(nextPrompt?.request, next);
  assert.equal(nextPrompt?.reply, null);
  const prior = obj(nextPrompt?.unansweredPrior);
  assert.equal(prior.messageId, old.id);
  assert.equal(prior.createdAt, old.createdAt);
  assert.equal(typeof prior.content, "string");
  assert(original.startsWith(String(prior.content)) && String(prior.content).length <= 5000);
  assert.equal(s.getMessageResult(old.id).outputs.length, 0);
  assert(!s.listSegmentMessages(old.segmentId).some(m => m.content.includes("补充上下文（上一条尚未回答）")));
});

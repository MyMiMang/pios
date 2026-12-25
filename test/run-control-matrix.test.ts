import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { ATTACHMENT_MAX_COUNT, type ChatTarget, type MessageInput, type RunId } from "@pios/contracts";
import { toolFiles } from "@pios/platform";
import { createToolKit } from "@pios/tools";
import { brief, profile } from "./company-support.ts";
import { api, chatReply, configure, environment, event, model, selection, server, until, type Json } from "./runtime-support.ts";
import { currentProviderTurn, parseProviderPrompt, setup } from "./scenario.ts";

function stream(res: ServerResponse) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  event(res, { model: "echo", choices: [{ delta: { content: "原回复输出中" }, finish_reason: null }] });
}
async function scenario(t: TestContext) {
  let host: ReturnType<typeof createCompanyOrchestrator> | undefined;
  t.after(async () => { await host?.close(); });
  const held = new Map<string, ServerResponse>(), received: Json[] = [];
  const mock = await server(t, (body, res) => {
    const prompt = parseProviderPrompt(currentProviderTurn(body).text).payload;
    received.push(prompt);
    const request = String(prompt.request);
    if (request.startsWith("原问题")) { held.set(request, res); stream(res); }
    else chatReply(res, "已处理：" + request);
  });
  const { store, runtime, writer } = environment(t);
  store.initializeCompany(setup);
  await configure(runtime, api(mock.url, "openai", [model("chat", { supportsImageInput: true }), model("design")]));
  const kit = createToolKit(toolFiles(writer), store);
  const h = host = createCompanyOrchestrator(store, runtime, [], kit);
  const head = store.ownerCreateDepartment("测试部门", "离线直聊", profile("测试组长", selection())).headRoleId;
  async function open(clientId: string, input: Partial<MessageInput> = {}) {
    const message = h.submitMessage({ clientId, content: `原问题:${clientId}`, ...input });
    await until(() => held.has(message.content));
    const run = store.getMessageResult(message.id).runs[0];
    assert(run);
    const res = held.get(message.content)!;
    return { message, run, finish(text = "收尾") {
      event(res, { model: "echo", choices: [{ delta: { content: text }, finish_reason: "stop" }] });
      res.end("data: [DONE]\n\n");
    }, fail() { res.destroy(); } };
  }
  return { h, store, received, open, head, imports: kit.imports };
}

for (const lane of ["front", "brain", "role"] as const) {
  test(`直接会话分流、账本与请求幂等：${lane}`, async t => {
    const { h, store, open, head, imports } = await scenario(t);
    const scope: Partial<MessageInput> = lane === "role" ? { targetRoleId: head } : { chatLane: lane };
    const target: ChatTarget = lane === "role" ? { kind: "role", roleId: head } : { kind: lane };
    const old = await open(lane === "brain" ? "brain-escalate-fixture" : "original", scope);
    const { run, message } = old;
    const trace: { mode: string; text: string; images?: number }[] = [];
    h.registerSessionControl(run.id, {
      abort() {}, drainPending: () => ({ steering: [], followUp: [] }),
      async steer(text, images) { trace.push({ mode: "steer", text, images: images?.length ?? 0 }); },
      async followUp(text) { trace.push({ mode: "follow_up", text }); },
    });
    if (lane === "brain") store.turnPage();
    const file = imports.put({ name: "note.txt", mediaType: "text/plain", encoding: "utf8", data: "离线附件" });
    const text = "  逐字保留\n新的要求  ";
    const pixel = imports.put({ name: "pixel.png", mediaType: "image/png", encoding: "base64",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=" });
    const input = { clientId: "matrix-steer", importedFiles: [file, pixel] };
    const [steered, duplicate] = await Promise.all([h.steerRun(run.id, text, input), h.steerRun(run.id, text, input)]);
    const followed = await h.followUpRun(run.id, "再补一条", { clientId: "matrix-follow" });
    assert.equal(steered.action, "steered");
    assert.deepEqual(steered, duplicate);
    assert.equal(followed.action, "followed_up");
    assert.deepEqual(trace.map(item => item.mode), ["steer", "follow_up"]);
    assert(trace[0]?.text.startsWith(text) && trace[0].text.includes(file.id) && trace[0].text.includes("离线附件"));
    assert.equal(trace[0]?.images, 1);
    await assert.rejects(h.steerRun(run.id, "改了内容", input), /Client id/);
    await assert.rejects(h.followUpRun(run.id, text, input), /Client id/);
    if (lane === "brain") {
      assert.deepEqual(store.getConsoleSnapshot().inTurnReceipts, []);
      store.selectSegment(message.segmentId);
    }
    const rows = store.chatHistory(target, message.segmentId);
    assert.deepEqual(rows.map(row => row.message.content), [message.content, text, "再补一条"]);
    assert.equal(rows[1]?.message.clientId, "matrix-steer");
    assert.equal(rows[1]?.message.importedFiles?.[0]?.id, file.id);
    assert.deepEqual(store.getConsoleSnapshot().inTurnReceipts?.map(({ messageId, runId, parentMessageId, mode }) =>
      [messageId, runId, parentMessageId, mode]), [[steered.messageId, run.id, message.id, "steer"],
      [followed.messageId, run.id, message.id, "follow_up"]]);
    old.finish();
    await h.whenIdle();
    assert.deepEqual(await h.steerRun(run.id, text, input), steered);
    assert.equal(store.getConsoleSnapshot().inTurnReceipts?.length, 2);
  });
}

for (const exit of ["unconsumed", "failed", "closed"] as const) {
  test(`同一消息在会话收尾自动接力：${exit}`, async t => {
    const { h, store, open, received } = await scenario(t);
    const old = await open("race");
    const { run } = old;
    const detach = h.registerSessionControl(run.id, {
      abort() {}, drainPending: () => ({ steering: [], followUp: exit === "unconsumed" ? ["尾部排队"] : [] }),
      async steer() { if (exit === "closed") { detach(); throw Error("session_closed"); } },
      async followUp() {},
    });
    const first = await h.steerRun(run.id, "已被取走的插话", { clientId: "race-steer" });
    const tail = exit === "closed" ? first : await h.followUpRun(run.id, "尾部排队", { clientId: "race-tail" });
    assert(first.messageId && tail.messageId);
    assert.equal(first.action, exit === "closed" ? "queued" : "steered");
    if (exit === "failed") old.fail(); else old.finish();
    await h.whenIdle();
    assert.equal(store.getRun(run.id).state, exit === "failed" ? "failed" : "succeeded");
    for (const id of new Set([first.messageId, tail.messageId])) {
      const retry: boolean = id === tail.messageId || exit === "failed";
      const result = store.getMessageResult(id);
      assert.equal(result.runs.length, Number(retry));
      assert.equal(result.outputs.length, Number(retry));
      assert.equal(received.filter(item => item.request === store.getMessage(id).content).length, Number(retry));
    }
    assert.deepEqual(store.getConsoleSnapshot().inTurnReceipts?.map(r => r.messageId), exit === "unconsumed" ? [first.messageId] : []);
  });
}

test("队列替换、收尾后提交和非法请求不会误报成功", async t => {
  const { h, store, head, received } = await scenario(t);
  const old = h.submitMessage({ clientId: "queued-original", content: "尚未运行", targetRoleId: head });
  const queued = store.getMessageResult(old.id).runs[0]!;
  const waiter = await h.followUpRun(queued.id, "接着回复", { clientId: "queued-waiter" });
  const replacement = await h.steerRun(queued.id, "先答这条", { clientId: "queued-replace" });
  assert.equal(waiter.action, "queued");
  assert.equal(replacement.action, "restarted");
  assert.equal(store.getRun(queued.id).state, "cancelled");
  await h.whenIdle();
  assert.deepEqual(received.map(r => r.request), ["先答这条", "接着回复"]);
  const newRun = replacement.runId!;
  const submitted = await h.steerRun(newRun, "刚收尾也能收到", { clientId: "settled-steer" });
  assert.equal(submitted.action, "submitted");
  await h.whenIdle();
  assert.equal(store.getMessageResult(submitted.messageId!).outputs.length, 1);
  await assert.rejects(h.steerRun("missing" as RunId, "正文"), { code: "not_found" });
  await assert.rejects(h.followUpRun(newRun, "   "), { code: "bad_request" });
  await assert.rejects(h.steerRun(newRun, "正文", { clientId: "brain-supplement-hidden" }), { code: "bad_request" });
  await assert.rejects(h.followUpRun(newRun, "正文", { importedFiles: Array(ATTACHMENT_MAX_COUNT + 1).fill(null) }), { code: "bad_request" });
  const source = store.submitMessage({ clientId: "project-source", content: "项目需求" });
  const root = store.openMission(store.startRun({ kind: "chat", messageId: source.id }).id, brief("项目", []));
  const run = store.queueRun({ kind: "mission", missionId: root.id, expectedRev: root.rev, expectedEpoch: root.epoch });
  const before = store.listSegmentMessages(source.segmentId).length;
  await assert.rejects(h.steerRun(run.id, "项目不能插话"), /在对应项目下发补充要求/);
  const detach = h.registerSessionControl(run.id, {
    abort() { assert.fail(); }, async steer() { assert.fail(); }, async followUp() { assert.fail(); },
    drainPending: () => ({ steering: [], followUp: [] }),
  });
  await assert.rejects(h.followUpRun(run.id, "项目不能排队"), /在对应项目下发补充要求/);
  detach();
  assert.equal(store.listSegmentMessages(source.segmentId).length, before);
});


test("停机关闸后保留未执行的接力，不重放已被替换或开始的执行", async t => {
  const { h, store, open } = await scenario(t);
  const old = await open("shutdown");
  const originalQueued = h.submitMessage({ clientId: "shutdown-queued", content: "原先排队" });
  const replaced = await h.steerRun(store.getMessageResult(originalQueued.id).runs[0]!.id, "排队已改向", { clientId: "shutdown-restart" });
  const followed = await h.followUpRun(old.run.id, "关闭前已收到", { clientId: "shutdown-follow" });
  await h.close();
  assert.deepEqual(store.recoverRunControlMessages(), [replaced.messageId, followed.messageId]);
  assert.equal(store.getMessage(followed.messageId!).content, "关闭前已收到");
  await assert.rejects(h.steerRun(old.run.id, "关闸后的内容"), { code: "unavailable" });
});

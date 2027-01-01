import { projectChatHistory, projectConsoleSnapshot } from "../apps/desktop/public-projection.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { CompanyError } from "@pios/company";
import { createPiWorkspaceConfig } from "@pios/pi-adapter";
import { toolFiles } from "@pios/platform";
import { createToolKit } from "@pios/tools";
import { briefSystemPolicy } from "../apps/desktop/brief-policies.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { evaluateFrontAutoEscalation, isFrontLane } from "../apps/desktop/front-lane-gate.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { file, harness, project, rejects } from "./company-support.ts";
import { api, array, chatReply, configure, environment, model, obj, selection, server, turn } from "./runtime-support.ts";
import { setup } from "./scenario.ts";

test("前台默认和显式泳道都物理隐藏五种工具；即使全权限也在审批前拒绝旧工具和危险项目动作", async t => {
  const h = environment(t), { store, writer, runtime } = h;
  await configure(runtime, api("http://127.0.0.1:1"));
  const { session, run } = turn(h);
  const approvals = createChatApprovals(store, () => {});
  const tools = createChatTools(writer.root, store, createPiWorkspaceConfig(writer), approvals, createLearning(store), {});
  const options = { roleKind: "executive", targetKind: "chat" } as const;
  assert(isFrontLane(options));
  assert(!isFrontLane({ ...options, roleKind: "specialist" }));
  assert(!isFrontLane({ ...options, targetKind: "mission" }));
  const denied = (e: unknown) => e instanceof CompanyError && e.code === "denied";
  const blocked = ["pi.bash", "pi.write", "pi.edit", "pi.patch", "pi.terminal"];
  try {
    store.setFullAccess(store.fullAccessState().rev, true);
    for (const lane of [undefined, "front", "brain"] as const) {
      const defs = tools.chatDefinitionsFor(store.toolsPolicy(), { ...options, ...(lane ? { chatLane: lane } : {}) });
      const names = defs.map(d => d.name);
      const policy = briefSystemPolicy({ role: { kind: "executive", title: "派司" }, target: "chat", lane, tools: true,
        fullAccess: true, temporary: false, followup: false, completionReceipt: false, brainSupplement: false,
        frontCanSupplement: false, hubDir: null, mailboxes: [] }, () => [], names);
      for (const phrase of ["sqlite3 -readonly", "复用 Git/SSH"]) assert.equal(policy.includes(phrase), lane === "brain");
      if (lane !== "brain") assert.match(policy, /前台没有终端命令和文件写改工具.*绝不调用目录外工具.*pi\.brain\.escalate.*pi\.standing\.route/);
      const control = defs.find(d => d.name === "pi.mission.control")!;
      const actions = array(obj(obj(control.inputSchema.properties).action).enum);
      for (const action of ["resume", "resolve_incident", "confirm_effects"]) {
        assert.equal(actions.includes(action), lane === "brain");
        assert.equal(JSON.stringify(control).includes(action), lane === "brain");
      }
      assert(actions.includes("pause") && actions.includes("respond_approval"));
      for (const name of blocked) assert.equal(names.includes(name), lane === "brain", name);
      for (const name of ["pi.read", "pi.grep", "pi.mission.inspect", "pi.mission.control"]) assert(names.includes(name), name);
    }
    for (const name of blocked) await assert.rejects(tools.invokeChatTool(session.context, run, name, {}, null), denied);
    for (const action of ["confirm_effects", "resolve_incident", " resume "])
      await assert.rejects(tools.invokeChatTool(session.context, run, "pi.mission.control", { action }, null), denied);
    assert.deepEqual(approvals.list(), []);
    const msg = store.submitMessage({ clientId: "deep", chatLane: "brain", content: "复查" });
    const deep = store.startRun({ kind: "chat", messageId: msg.id });
    const ctx = { ...session.context, runId: deep.id, target: deep.target };
    const reply = await tools.invokeChatTool(ctx, deep, "pi.mission.control", { action: "resume" }, null);
    assert.deepEqual(reply.value, { ok: false, error: "controls_unavailable" });
  } finally { session.abort(); await tools.close(); await runtime.close(); }
});

test("仅普通老板前台触发自动升级；快照只含未解现场，图片必须有诊断语义", t => {
  const { store: s } = harness(t);
  const { head, root } = project(s, "核查项目");
  const incident = s.openIncident(head.id, { kind: "stalled", severity: "warning" });
  const request = { clientId: "owner", content: "报错" };
  const snapshot = evaluateFrontAutoEscalation(s, request);
  assert(snapshot?.includes(root.id) && snapshot.includes(incident.id));
  for (const content of ["异常", "崩溃", "卡死", "任务卡住", "超时", "TIMEOUT", "unknown tool", "unknown_tool", "unknown-tool",
    "context_budget_exceeded", "连接已停止", "断连", "失败日志", "堆栈", "stack trace", "stderr", "待确认卡", "审批卡", "异常工单",
    "未知副作用", "unknown_effects", "甩锅", "为什么暂停", "项目暂停", "复盘根因", "机制问题", "底层原因", "源码排查", "为什么反复",
    "架构问题", "系统缺陷"]) assert(evaluateFrontAutoEscalation(s, { ...request, content }), content);
  for (const prefix of ["peer-inbound-", "routine-", "restart_resume_", "brain-", "async-followup-", "mission-receipt-", "proactive-", "voice-mode:"])
    assert.equal(evaluateFrontAutoEscalation(s, { ...request, clientId: prefix + "test" }), null);
  for (const extra of [{ ephemeral: true }, { chatLane: "brain" as const }, { targetMissionId: root.id },
    { targetRoleId: s.getCompany().executiveRoleId }]) assert.equal(evaluateFrontAutoEscalation(s, { ...request, ...extra }), null);
  for (const content of ["PiOS又报错了", "项目被暂停了", "派司打不开", "错误日志", "帮我排查超时"])
    assert(evaluateFrontAutoEscalation(s, { ...request, content }), content);
  assert.equal(evaluateFrontAutoEscalation(s, { ...request, content: "错误", attachments: ["missing" as import("@pios/contracts").ArtifactId] }), null);
  const image = { id: "a".repeat(32), mediaType: "image/png", name: "sample.png", sizeBytes: 1, sha256: "b".repeat(64) };
  for (const content of ["你好", "天气如何", "明天九点提醒我吃饭", "这是谁", "看看这个", "截图", "怎么回事", "帮我翻译报错信息", "翻译这段错误日志", "写一篇关于超时的文章", "看看这个截图的配色"]) {
    assert.equal(evaluateFrontAutoEscalation(s, { ...request, content, importedFiles: [image] }), null);
  }
  for (const content of ["错误", "故障", "失败", "截图里有错误", "System Error"]) {
    assert.equal(evaluateFrontAutoEscalation(s, { ...request, content }), null);
    assert(evaluateFrontAutoEscalation(s, { ...request, content, importedFiles: [image] }));
  }
});

test("真实收件与回环模型：只排一次大脑，逐字保留原话和导入文件，外部来源后挂也能继承", async t => {
  let close = async () => {};
  t.after(() => close());
  const { store, runtime, writer } = environment(t);
  const models: unknown[] = [];
  const mock = await server(t, (body, res) => { models.push(body.model); chatReply(res, "正在核查。"); });
  await configure(runtime, api(mock.url, "openai", [model(), model("design")]));
  store.initializeCompany(setup);
  store.setChatRoutes(store.chatRoutes().rev, { front: selection(), brain: selection({ model: "design" }) });
  const kit = createToolKit(toolFiles(writer), store);
  const o = createCompanyOrchestrator(store, runtime, [], kit);
  close = () => o.close();
  const { id, name, sizeBytes, sha256, mediaType } = kit.imports.put({ name: "log.txt", mediaType: "text/plain", encoding: "utf8", data: "失败日志" });
  const input = { clientId: "ext-owner", content: "  报错了！\n请查明根因  ", importedFiles: [{ id, name, sizeBytes, sha256, mediaType }] };
  const front = o.submitMessage(input);
  const origin = store.recordOrigin({ channel: "ext:telegram:ch", peerScope: "123", inboundId: "456", rawRef: "{}",
    rawHash: createHash("sha256").update(input.content).digest("hex"), attachmentsJson: "[]" });
  store.linkOrigin({ targetKind: "chat_message", targetId: front.id, seq: 1, originId: origin.id });
  assert.equal(o.submitMessage(input).id, front.id);
  const messages = store.getConsoleSnapshot().messages;
  assert.equal(messages.length, 2);
  const brain = messages[1]!;
  assert.equal(front.content, input.content);
  assert.equal(front.chatLane ?? "front", "front");
  assert.equal(brain.chatLane, "brain");
  assert.equal(brain.replyToId, front.id);
  assert.equal(brain.segmentId, front.segmentId);
  assert.equal(brain.clientId, `brain-escalate-auto-${front.id}`);
  assert.equal(store.resolveOwnerSourceMessage(brain.id).id, front.id);
  assert(brain.content.startsWith(input.content) && brain.content.includes("只读现场快照"));
  assert.equal(projectConsoleSnapshot(store.getConsoleSnapshot()).messages[1]?.content, input.content);
  assert.equal(projectChatHistory([{ message: brain, result: store.getMessageResult(brain.id) }])[0]?.message.content, input.content);
  assert.deepEqual(brain.importedFiles, input.importedFiles);
  assert.deepEqual(store.listOriginsForTarget("chat_message", brain.id), store.listOriginsForTarget("chat_message", front.id));
  rejects("bad_request", () => store.acceptMessage({ clientId: brain.clientId, content: "伪造", chatLane: "brain", replyToId: front.id }));
  assert.equal(store.promoteRunControlMessage(front.id), null);
  await o.whenIdle();
  assert.equal(store.getMessageResult(front.id).runs.length, 0);
  assert.equal(store.getMessageResult(brain.id).runs.length, 1);
  assert.equal(store.getMessageResult(brain.id).outputs[0]?.text, "正在核查。");
  const normal = o.submitMessage({ clientId: "hello", content: "你好，今天天气如何？" });
  await o.whenIdle();
  assert.equal(store.getMessageResult(normal.id).runs.length, 1);
  assert.deepEqual(models, ["design", "chat"]);
});

test("原件附件与超长原话不丢失；快照变化不触发重复排队，失败整笔回滚", t => {
  const { store: s } = harness(t);
  const { head } = project(s, "原件");
  const art = s.submitArtifact(head.id, file("原始报告"));
  const input = { clientId: "long", chatLane: "front" as const, content: "报错" + "甲".repeat(199998), attachments: [art.id] };
  const accepted = s.acceptBrainEscalation(input, "现场");
  assert.deepEqual(accepted.message.attachments, [art.id]);
  assert(accepted.message.content.startsWith(input.content));
  assert.equal(s.acceptBrainEscalation(input, "变化后的现场").queued, null);
  const before = s.getConsoleSnapshot().messages.length;
  rejects("bad_request", () => s.acceptBrainEscalation({ ...input, clientId: "rollback" }, "\0"));
  assert.equal(s.getConsoleSnapshot().messages.length, before);
});

test("发布屏障保留普通及自动升级队列，回放与恢复不重复调度", async t => {
  let close = async () => {}; t.after(() => close());
  const { store, runtime } = environment(t);
  const loop = await server(t, (_, res) => chatReply(res, "收到"));
  await configure(runtime, api(loop.url));
  store.initializeCompany(setup);
  const o = createCompanyOrchestrator(store, runtime, []);
  close = () => o.close();
  const bridge = o.releaseBridge(), inputs: import("@pios/contracts").MessageInput[] = [];
  bridge.setBarrier(input => inputs.push(input));
  for (const content of ["你好", "派司卡死了"]) {
    const input = { clientId: content, content };
    assert.equal(o.submitMessage(input).id, o.submitMessage(input).id);
  }
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(inputs.length, 2);
  assert.equal(store.schedulingWork().queued.length, 2);
  bridge.setBarrier(() => { throw Error("queue_full"); });
  const stored = o.submitMessage({ clientId: "mirror-failed", content: "早上好" });
  assert.equal(store.getMessageResult(stored.id).runs.length, 1);
  bridge.setBarrier(null);
  for (const input of inputs) store.acceptMessage(input);
  bridge.resumeAfterRelease();
  await o.whenIdle();
  const messages = store.getConsoleSnapshot().messages;
  assert.equal(messages.length, 4);
  assert.deepEqual(messages.map(m => store.getMessageResult(m.id).outputs.length), [1, 0, 1, 1]);
});

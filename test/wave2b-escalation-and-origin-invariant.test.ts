import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openCompany } from "@pios/company";
import type { BusinessCommand, BusinessReplies, MessageId, ModelReceipt, Run } from "@pios/contracts";
import { createPiMcpHub, createPiPromptsStore, createPiSessionStore, createPiSkillsAdapter, createPiWorkspaceConfig } from "@pios/pi-adapter";
import { createDesktopLifecycle, toolFiles } from "@pios/platform";
import { allowedTools, type RunContext } from "@pios/runtime";
import { createToolKit } from "@pios/tools";
import { createAssistantVaultService } from "../apps/desktop/assistant-vault.ts";
import { createAsyncWork, readOnlyWork } from "../apps/desktop/async-work.ts";
import { createBrainSupplements } from "../apps/desktop/brain-supplement.ts";
import { briefing, compileBrief, trimAgyChatPrompt } from "../apps/desktop/brief.ts";
import { briefSystemPolicy } from "../apps/desktop/brief-policies.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { companyCommands } from "../apps/desktop/commands.ts";
import { createCoordinationTools } from "../apps/desktop/coordination-tools.ts";
import { createDesktopPrefs } from "../apps/desktop/desktop-prefs.ts";
import { createDockerHelper } from "../apps/desktop/docker-helper.ts";
import { createExtChannelsService } from "../apps/desktop/ext-channels.ts";
import { createManagedHindsight } from "../apps/desktop/hindsight.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { createCompanyOrchestrator, type AnyChatSettledEvent } from "../apps/desktop/orchestrator.ts";
import { createPublicStreamSanitizer, sanitizePublicAssistantText } from "../apps/desktop/public-projection.ts";
import { createRoutines } from "../apps/desktop/routines.ts";
import { createStageCards } from "../apps/desktop/stage-cards.ts";
import { createStageSandbox } from "../apps/desktop/stage-sandbox.ts";
import { createVoiceService } from "../apps/desktop/voice.ts";
import { brief, file, first, profile, rejects } from "./company-support.ts";
import { api, configure, environment, event, model, ok, selection, server, until } from "./runtime-support.ts";
import { setup } from "./scenario.ts";
import { fixture } from "./support.ts";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const asObj = (v: unknown): Record<string, unknown> => {
  assert(v && typeof v === "object" && !Array.isArray(v));
  return v as Record<string, unknown>;
};

function mockReceipt(run: Run): ModelReceipt {
  const selected = run.modelSnapshot;
  const fast = { requested: selected.fast, dispatched: false, observed: "standard" } as const;
  const usage = { inputTokens: 10, outputTokens: 10 };
  return {
    route: {
      selected, sent: selected, transport: "test", providerReportedModel: selected.model, fast,
      accountScope: "test-scope" as ModelReceipt["route"]["accountScope"], accountGeneration: 0,
      endpointRef: "test-ep" as ModelReceipt["route"]["endpointRef"],
    },
    usage, calls: 1, observations: [{ reportedModel: selected.model, fast, usage }],
  };
}

test("1. 可信内部升级 brain_escalation：普通跨泳道与伪造前缀全拒，可信入口放行并自动继承 origin_link 且不切 UI 话题", t => {
  const store = openCompany(fixture(t));
  t.after(() => store.close());
  const pick = selection();
  store.initializeCompany({ executive: profile("派司", pick), allowedModels: [pick] });
  const dept = store.ownerCreateDepartment("研发组", "维护研发", profile("组长", pick));

  const front = store.submitMessage({ clientId: "owner-front-1", content: "  老板原始消息\n第二行  ", chatLane: "front" });
  const origin = store.recordOrigin({
    channel: "ext:telegram:ch_1", peerScope: "7777", inboundId: "tg-101",
    rawRef: JSON.stringify({ v: 1, channelId: "ch_1", kind: "telegram", peerId: "7777" }),
    rawHash: sha256(front.content), attachmentsJson: "[]",
  });
  store.linkOrigin({ targetKind: "chat_message", targetId: front.id, seq: 1, originId: origin.id });

  // 反例 1: 普通 acceptMessage 跨泳道 replyToId 拒绝
  rejects("denied", () => store.acceptMessage({
    clientId: "normal-cross-lane", content: "试图跨泳道回复", chatLane: "brain", replyToId: front.id,
  }));

  // 反例 2: 普通 acceptMessage 伪造 brain-escalate- 前缀（带/不带 replyToId 均拒绝）
  const forgedId = `brain-escalate-${randomUUID()}`;
  rejects("bad_request", () => store.acceptMessage({
    clientId: forgedId, content: "伪造前缀跨泳道", chatLane: "brain", segmentId: front.segmentId, replyToId: front.id,
  }));
  rejects("bad_request", () => store.acceptMessage({
    clientId: forgedId, content: "伪造前缀无锚点", chatLane: "brain",
  }));

  // 反例 3: acceptBrainEscalation 缺少必填项或违背约束全部拒绝
  const directBrain = store.submitMessage({ clientId: "direct-brain-1", content: "直聊大脑", chatLane: "brain" });
  const ephemeralFront = store.submitMessage({ clientId: "ephemeral-front-1", content: "临时消息", ephemeral: true });
  const roleChat = store.submitMessage({ clientId: "role-chat-1", content: "直聊组长", targetRoleId: dept.headRoleId });
  const otherSegment = store.turnPage();

  // 缺 replyToId
  rejects("bad_request", () => store.acceptBrainEscalation({
    clientId: `brain-escalate-${randomUUID()}`, content: "缺锚点", chatLane: "brain", segmentId: front.segmentId,
  }));
  // 错误前缀
  rejects("bad_request", () => store.acceptBrainEscalation({
    clientId: "not-escalate-id", content: "错前缀", chatLane: "brain", segmentId: front.segmentId, replyToId: front.id,
  }));
  // 错误泳道 front
  rejects("bad_request", () => store.acceptBrainEscalation({
    clientId: `brain-escalate-${randomUUID()}`, content: "错泳道", chatLane: "front", segmentId: front.segmentId, replyToId: front.id,
  }));
  // ephemeral=true
  rejects("bad_request", () => store.acceptBrainEscalation({
    clientId: `brain-escalate-${randomUUID()}`, content: "临时升级", chatLane: "brain", segmentId: front.segmentId, replyToId: front.id, ephemeral: true,
  }));
  // 带 targetRoleId
  rejects("bad_request", () => store.acceptBrainEscalation({
    clientId: `brain-escalate-${randomUUID()}`, content: "带角色", chatLane: "brain", segmentId: front.segmentId, replyToId: front.id, targetRoleId: dept.headRoleId,
  }));
  // replyToId 指向 brain 消息
  rejects("denied", () => store.acceptBrainEscalation({
    clientId: `brain-escalate-${randomUUID()}`, content: "指向大脑", chatLane: "brain", segmentId: front.segmentId, replyToId: directBrain.id,
  }));
  // replyToId 指向临时消息
  rejects("denied", () => store.acceptBrainEscalation({
    clientId: `brain-escalate-${randomUUID()}`, content: "指向临时", chatLane: "brain", segmentId: front.segmentId, replyToId: ephemeralFront.id,
  }));
  // replyToId 指向其他角色
  rejects("denied", () => store.acceptBrainEscalation({
    clientId: `brain-escalate-${randomUUID()}`, content: "指向组长", chatLane: "brain", segmentId: front.segmentId, replyToId: roleChat.id,
  }));
  // replyToId 跨 segment
  rejects("denied", () => store.acceptBrainEscalation({
    clientId: `brain-escalate-${randomUUID()}`, content: "跨话题", chatLane: "brain", segmentId: otherSegment, replyToId: front.id,
  }));

  // 主路径：当前 UI 已翻到 otherSegment，可信升级仍留在原 front.segmentId、不切 UI、自动排队并继承 origin_link
  const escClientId = `brain-escalate-${randomUUID()}`;
  const accepted = store.acceptBrainEscalation({
    clientId: escClientId,
    content: "前台规划上下文（complex_analysis）\n目标：重构架构",
    chatLane: "brain",
    segmentId: front.segmentId,
    replyToId: front.id,
  });
  assert.equal(accepted.created, true);
  assert(accepted.queued);
  assert.equal(accepted.message.chatLane, "brain");
  assert.equal(accepted.message.segmentId, front.segmentId);
  assert.equal(accepted.message.replyToId, front.id);
  assert.equal(store.getCompany().segmentId, otherSegment, "可信内部升级不得切换 UI 当前话题");

  // origin_link 自动继承到新 brain 消息
  const inherited = store.listOriginsForTarget("chat_message", accepted.message.id);
  assert.equal(inherited.length, 1);
  assert.equal(inherited[0]!.id, origin.id);

  // 幂等重放不重复创建或排队
  const replay = store.acceptBrainEscalation({
    clientId: escClientId,
    content: "前台规划上下文（complex_analysis）\n目标：重构架构",
    chatLane: "brain",
    segmentId: front.segmentId,
    replyToId: front.id,
  });
  assert.equal(replay.created, false);
  assert.equal(replay.queued, null);
  assert.equal(replay.message.id, accepted.message.id);

  // brain_supplement 续接该 brain_escalation 也自动继承 origin_link
  const sup = store.acceptBrainSupplement({
    clientId: `brain-supplement-${randomUUID()}`,
    content: "补充一条约束",
    chatLane: "brain",
    segmentId: front.segmentId,
    replyToId: accepted.message.id,
  });
  assert.equal(store.listOriginsForTarget("chat_message", sup.message.id)[0]?.id, origin.id);
  assert.equal(store.resolveOwnerSourceMessage(sup.message.id).id, front.id);
});

test("2. pi.brain.escalate + brief + origin_read + completion_receipt 锁死老板逐字原话与原始附件，绝不被规划摘要覆盖", async t => {
  const h = environment(t);
  const { store, runtime, writer } = h;
  const pick = selection();
  store.initializeCompany({ executive: profile("派司", pick), allowedModels: [pick] });
  const dept = store.ownerCreateDepartment("研发组", "系统重构", profile("组长", pick));
  const kit = createToolKit(toolFiles(writer), store);
  const workspace = createPiWorkspaceConfig(writer);
  const workspaces = createMissionWorkspaces(writer.root, workspace);
  const work = createAsyncWork(readOnlyWork(kit), () => {});
  t.after(async () => { await work.close(); });

  // 准备老板原始附件（文本导入文件 + 成品附件）
  const putImport = kit.imports.put({ name: "owner-spec.txt", mediaType: "text/plain", encoding: "utf8", data: "原始附件逐字规范内容" });
  const imported = { id: putImport.id, name: putImport.name, mediaType: putImport.mediaType, sizeBytes: putImport.sizeBytes, sha256: putImport.sha256 };
  const seedMsg = store.submitMessage({ clientId: "seed-art-msg", content: "生成种子成品" });
  const seedChat = store.startRun({ kind: "chat", messageId: seedMsg.id });
  const seedMission = store.openMission(seedChat.id, brief("前置成品", [{
    department: { reuse: dept.id },
    task: { title: "产生成品", instructions: "输出材料", criteriaIds: ["facts"] },
  }]));
  const seedHeadTask = first(store.getMissionTree(seedMission.id).tasks.filter(item => item.depth === 1));
  const seedHeadRun = store.startRun({ kind: "task", taskId: seedHeadTask.id, expectedEpoch: seedMission.epoch, expectedRev: seedHeadTask.rev });
  const art = store.submitArtifact(seedHeadRun.id, file("原始成品材料正文"));
  store.verifyArtifact(art.id, { level: "checked" });

  // 含首尾空白、多行与特殊标点的老板原话
  const verbatimOwner = "  老板逐字原话：\n第一条：绝对不能改写我任何一个字！\n第二条：保持末尾空白  ";
  const frontMsg = store.submitMessage({
    clientId: "front-verbatim-1",
    content: verbatimOwner,
    chatLane: "front",
    attachments: [art.id],
    importedFiles: [imported],
  });
  const frontRun = store.startRun({ kind: "chat", messageId: frontMsg.id });
  const frontRole = store.getRoleVersion(frontRun.roleVersionId);

  const escalatedIds: MessageId[] = [];
  const coordination = createCoordinationTools(store, work, workspaces, {
    submitMessage: input => store.submitMessage(input),
    submitBrainEscalation: input => {
      const res = store.acceptBrainEscalation(input);
      escalatedIds.push(res.message.id);
      return res.message;
    },
    scheduleMission() {},
  });
  const ctx = {
    target: frontRun.target,
    role: frontRole,
    workspaceRoot: writer.root,
    abortSignal: new AbortController().signal,
  } as RunContext;

  const escRes = asObj((await coordination.invoke(ctx, frontRun, "pi.brain.escalate", {
    reason: "complex_analysis",
    goal: "被改写的规划摘要目标（绝不可冒充原话）",
    context: "附加背景说明",
  })).value);
  assert.equal(escRes.ok, true);
  assert.equal(escalatedIds.length, 1);

  const brainMsgId = escRes.brainMessageId as MessageId;
  const brainMsg = store.getMessage(brainMsgId);
  assert.equal(brainMsg.replyToId, frontMsg.id);
  assert.deepEqual(brainMsg.attachments, [art.id]);
  assert.equal(brainMsg.importedFiles?.[0]?.id, imported.id);

  // 核验大脑 chat 简报：ownerOriginalRequest 锁死逐字原话，不等于规划摘要，原始附件与材料均在
  const brainRun = store.dispatchRun(store.getMessageResult(brainMsgId).runs[0]!.id);
  const brainRole = store.getRoleVersion(brainRun.roleVersionId);
  const brainChatBrief = briefing(store, brainRun, brainRole, allowedTools(brainRole, brainRun.target, []), runtime, [], kit);
  const brainChatPrompt = asObj(JSON.parse(brainChatBrief.prompt));
  assert.equal(brainChatPrompt.ownerOriginalRequest, verbatimOwner);
  assert.notEqual(brainChatPrompt.ownerOriginalRequest, brainMsg.content);
  assert(String(brainChatPrompt.request).includes("被改写的规划摘要目标"));
  assert.equal((brainChatPrompt.importedFiles as Record<string, unknown>[])[0]?.id, imported.id);
  assert.equal((brainChatPrompt.materials as Record<string, unknown>[])[0]?.id, art.id);

  // brain-supplement.summary 兼容正在运行中的 brain_escalation
  const bs = createBrainSupplements(store, {
    runs: () => [brainRun.id],
    control: () => undefined,
    abort() {},
    submit: input => store.acceptBrainSupplement(input).message,
    closing: () => false,
  });
  const activeSummary = bs.summary(frontMsg.segmentId);
  assert(activeSummary && activeSummary.goalExcerpt.includes("被改写的规划摘要目标"));

  // 核验大脑由该 brain_escalation 立项后，项目大脑简报、组长简报、mission.origin_read 与 completion_receipt 均正确溯源
  const root = store.openMission(brainRun.id, {
    ...brief("跨组重构项目", [{
      department: { reuse: dept.id },
      task: { title: "核对原话", instructions: "严格按原话落实", criteriaIds: ["facts"] },
    }]),
  });
  const missionRun = store.startRun({ kind: "mission", missionId: root.id, expectedEpoch: root.epoch, expectedRev: root.rev });
  const missionBrief = briefing(store, missionRun, brainRole, allowedTools(brainRole, missionRun.target, []), runtime, [], kit);
  const missionPrompt = asObj(JSON.parse(missionBrief.prompt));
  assert.equal(missionPrompt.ownerOriginalRequest, verbatimOwner);
  assert.equal(missionPrompt.executiveRequest, verbatimOwner);
  assert.equal((missionPrompt.importedFiles as Record<string, unknown>[])[0]?.id, imported.id);

  const headTask = first(store.getMissionTree(root.id).tasks.filter(item => item.depth === 1));
  const headRun = store.startRun({ kind: "task", taskId: headTask.id, expectedEpoch: root.epoch, expectedRev: headTask.rev });
  const headRole = store.getRoleVersion(headRun.roleVersionId);
  const headBrief = briefing(store, headRun, headRole, allowedTools(headRole, headRun.target, []), runtime, [], kit);
  const headPrompt = asObj(JSON.parse(headBrief.prompt));
  assert.equal(headPrompt.ownerOriginalRequest, verbatimOwner);
  assert.equal((headPrompt.importedFiles as Record<string, unknown>[])[0]?.id, imported.id);

  // mission.origin_read 读取 target=source 必须返回老板逐字原话及对应 sha256，而非规划拼接串
  const originSeg = store.readMissionOriginSegment(headRun.id, { target: "source", offsetChars: 0, maxChars: 1024 });
  assert.equal(originSeg.content, verbatimOwner);
  assert.equal(originSeg.contentHash, sha256(verbatimOwner));

  // completion_receipt 对由 brain_escalation 立项的项目能正确锚定回 frontMsg.id
  store.finishRun(missionRun.id);
  const delivered = store.submitArtifact(headRun.id, file("验收成品"));
  store.verifyArtifact(delivered.id, { level: "checked" });
  store.settleModelRun(headRun.id, { text: "组长完成", receipt: mockReceipt(headRun) }, { type: "complete_direct", result: delivered.id });
  const receiptRes = store.acceptMissionCompletionReceipt({
    missionId: root.id, content: "项目已完成", pushedToOriginMain: false,
    bundleStatus: "not_applicable", missingCount: 0, needsOwnerAction: false,
  });
  assert.equal(receiptRes.created, true);
  assert.equal(receiptRes.message?.replyToId, frontMsg.id);
});

test("3. brief-compiler 原话不可冒充不变量：ownerOriginalRequest 要么完整原串，要么缺席并下发独立 ownerOriginPointer，绝不塞裁剪文本", () => {
  const longOwner = "  首段老板要求\n" + "原话细节不可改写。".repeat(3_000) + "\n尾段硬底线  ";

  // 3a. 未超预算：保持完整逐字 ownerOriginalRequest，无 ownerOriginPointer
  const fitNormal = compileBrief({
    system: "系统规则",
    payload: { goal: "目标", ownerOriginalRequest: "  短原话  " },
    channelKind: "openai", model: "gpt-4o", contextWindowTokens: 32_000,
    capabilities: { canReadOrigin: true },
  });
  assert.equal(fitNormal.status, "fit");
  const normalParsed = asObj(JSON.parse(fitNormal.serialized));
  assert.equal(normalParsed.ownerOriginalRequest, "  短原话  ");
  assert.equal("ownerOriginPointer" in normalParsed, false);

  // 3b. 超预算且 canReadOrigin=true：删除 ownerOriginalRequest / executiveRequest，改下发独立 ownerOriginPointer / executiveOriginPointer
  const pointed = compileBrief({
    system: "系统规则",
    payload: { goal: "目标", ownerOriginalRequest: longOwner, executiveRequest: longOwner },
    channelKind: "openai", model: "gpt-4o", contextWindowTokens: 8_000,
    capabilities: { canReadOrigin: true, originReadCursors: { source: 512, supplements: {} } },
  });
  assert.equal(pointed.status, "fit");
  const pointedParsed = asObj(JSON.parse(pointed.serialized));
  assert.equal("ownerOriginalRequest" in pointedParsed, false, "超预算时 ownerOriginalRequest 必须缺席，绝不塞指针对象或裁剪文本");
  assert.equal("executiveRequest" in pointedParsed, false, "超预算时 executiveRequest 必须缺席，绝不塞指针对象或裁剪文本");
  const ownerPtr = asObj(pointedParsed.ownerOriginPointer);
  assert.equal(ownerPtr.truncated, true);
  assert.equal(ownerPtr.totalChars, longOwner.length);
  assert.equal(ownerPtr.contentHash, sha256(longOwner));
  assert.equal(ownerPtr.readCursor, 512);
  assert.deepEqual(ownerPtr.pointer, { tool: "mission.origin_read", target: "source", offsetChars: 512, maxChars: 8_000 });
  assert.equal(asObj(pointedParsed.executiveOriginPointer).contentHash, sha256(longOwner));

  // 3c. 超预算且 canReadOrigin!==true：绝不把虚假裁剪摘要冒充成 ownerOriginalRequest，超硬限直接返回 invalidConfig
  const noOriginCap = compileBrief({
    system: "系统规则",
    payload: { goal: "目标", ownerOriginalRequest: longOwner },
    channelKind: "openai", model: "gpt-4o", contextWindowTokens: 8_000,
    capabilities: { canReadOrigin: false },
  });
  assert.equal(noOriginCap.status, "invalidConfig");
  assert.equal(noOriginCap.reason, "context_budget_exceeded");

  // 3d. legacy trimAgyChatPrompt 兼容路径保持可用
  const legacyTrimmed = trimAgyChatPrompt("组长职责", { ownerOriginalRequest: longOwner });
  assert(legacyTrimmed.includes("首段老板要求") && legacyTrimmed.includes("尾段硬底线"));
});

test("4. 策略禁令 + 服务端公开投影（流式逐字、console.snapshot、message.result、chat.history、settled）零泄且保留 DB 原始审计", async t => {
  // 4a. brief-policies 策略明确禁止内部转达提示并要求统一「派司」单一人格
  const frontPolicy = briefSystemPolicy({
    role: { kind: "executive", title: "派司" }, target: "chat", lane: "front",
    tools: true, fullAccess: false, temporary: false, followup: false,
    completionReceipt: false, brainSupplement: false, frontCanSupplement: false, hubDir: null, mailboxes: [],
  }, () => [], []);
  const brainPolicy = briefSystemPolicy({
    role: { kind: "executive", title: "派司" }, target: "chat", lane: "brain",
    tools: true, fullAccess: false, temporary: false, followup: false,
    completionReceipt: false, brainSupplement: false, frontCanSupplement: false, hubDir: null, mailboxes: [],
  }, () => [], []);
  for (const policy of [frontPolicy, brainPolicy]) {
    assert.match(policy, /严禁生成任何内部转达提示/);
    assert.match(policy, /派司/);
    assert.match(policy, /总控大脑/);
  }

  // 4b. 纯函数 & 逐字流式净化：清洗多种内部转达提示，保护代码块与正常引用
  const tricky = [
    "> 给前台的执行提示：请将下方正文原样转给老板，不要摘要改写。",
    "",
    "老板，已查明原因如下：",
    "",
    "> 这是一条正常引用，必须保留。",
    "",
    "```md",
    "给前台的执行提示：代码块里的示例必须原样保留",
    "```",
  ].join("\n");
  const expectedClean = [
    "老板，已查明原因如下：",
    "",
    "> 这是一条正常引用，必须保留。",
    "",
    "```md",
    "给前台的执行提示：代码块里的示例必须原样保留",
    "```",
  ].join("\n");
  assert.equal(sanitizePublicAssistantText(tricky), expectedClean);

  const sanitizer = createPublicStreamSanitizer();
  let streamed = "";
  for (const ch of tricky) {
    const out = sanitizer.push("run-1:1", ch);
    assert(!out.includes("给前台") || streamed.includes("```md"), "逐字流式 delta 严禁泄露半截内部转达提示");
    streamed += out;
  }
  streamed += sanitizer.finish("run-1:1");
  assert.equal(streamed, expectedClean);

  // 4c. 真实 Orchestrator + Commands 端到端投影验证
  const rawLeakyReply = "> 给前台的执行提示：请将下方正文原样转给老板，不要摘要改写。\n\n老板，重构方案已经核实完成。";
  const mock = await server(t, (_body, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const ch of rawLeakyReply) {
      event(res, { model: "chat", choices: [{ delta: { content: ch }, finish_reason: null }] });
    }
    event(res, { model: "chat", choices: [{ delta: {}, finish_reason: "stop" }] });
    res.end("data: [DONE]\n\n");
  });

  let cleanupServices: (() => Promise<void>) | undefined;
  t.after(async () => { await cleanupServices?.(); });
  const { store, runtime, writer } = environment(t);
  store.initializeCompany({ ...setup, executive: { ...setup.executive, skillRefs: [] } });
  await configure(runtime, api(mock.url, "openai", [model("chat"), model("design")]));
  const kit = createToolKit(toolFiles(writer), store);
  const learning = createLearning(store);
  const workspace = createPiWorkspaceConfig(writer);
  const missionWorkspaces = createMissionWorkspaces(writer.root, workspace);
  const sessions = createPiSessionStore(writer);
  const prompts = createPiPromptsStore(writer);
  const skills = createPiSkillsAdapter(writer, kit.skills);
  const mcp = createPiMcpHub(writer);
  const approvals = createChatApprovals(store, () => {});
  const vault = createAssistantVaultService(writer);
  const voice = createVoiceService(writer, runtime);
  const stageSandbox = createStageSandbox();
  const stageCards = createStageCards(writer.root, store, () => {}, stageSandbox.revoke);
  const desktopPrefs = createDesktopPrefs(writer.root);
  const dockerHelper = createDockerHelper({ writer, runtime });
  const hindsight = createManagedHindsight(writer, store, runtime);
  const desktop = createDesktopLifecycle(writer, null);
  const host = createCompanyOrchestrator(store, runtime, [], kit, learning, skills, {
    prompts, sessions, workspace, approvals, missionWorkspaces, vault, voice,
  });
  const extChannels = createExtChannelsService(writer, runtime, { store, orchestrator: host, approvals, voice });
  const routines = createRoutines(writer, store, input => host.submitMessage(input));
  const execCmd = companyCommands(store, runtime, host, kit, hindsight, desktop, {
    dockerHelper, skills, sessions, workspace, missionWorkspaces, desktopPrefs, mcp, prompts,
    approvals, routines, voice, extChannels, vault, stageCards, stageSandbox,
  });
  cleanupServices = async () => {
    routines.close();
    await Promise.allSettled([extChannels.close(), host.close(), hindsight.close(), dockerHelper.close(), stageSandbox.close()]);
  };

  const settledEvents: AnyChatSettledEvent[] = [];
  const unsub = host.onAnyChatSettled(ev => { settledEvents.push(ev); });
  t.after(() => unsub());

  const callCmd = async <C extends BusinessCommand>(cmd: C): Promise<BusinessReplies[C["kind"]]> =>
    ok(await execCmd(cmd)) as BusinessReplies[C["kind"]];

  const submitted = await callCmd({ kind: "message.submit", message: { clientId: "proj-test-1", content: "检查结果" } });
  await host.whenIdle();
  await until(() => settledEvents.some(e => e.messageId === submitted.id));

  // 流式帧零泄露
  const streamPage = await callCmd({ kind: "stream.after", cursor: 0, limit: 500 });
  const deltaText = streamPage.frames
    .filter(f => f.kind === "delta" && f.messageId === submitted.id)
    .map(f => f.text)
    .join("");
  assert.equal(deltaText, "老板，重构方案已经核实完成。");
  assert(!deltaText.includes("给前台的执行提示"));

  // console.snapshot / message.result / chat.history 公开投影均已净化
  const snap = await callCmd({ kind: "console.snapshot" });
  assert.equal(snap.replies.find(r => r.messageId === submitted.id)?.text, "老板，重构方案已经核实完成。");
  const msgRes = await callCmd({ kind: "message.result", messageId: submitted.id });
  assert.equal(msgRes.outputs.at(-1)?.text, "老板，重构方案已经核实完成。");
  const history = await callCmd({ kind: "chat.history", target: { kind: "front" }, segmentId: submitted.segmentId });
  assert.equal(history.find(item => item.message.id === submitted.id)?.result.outputs.at(-1)?.text, "老板，重构方案已经核实完成。");

  // onAnyChatSettled 事件文本已净化
  const ev = settledEvents.find(e => e.messageId === submitted.id)!;
  assert.equal(ev.status, "ok");
  assert.equal(ev.text, "老板，重构方案已经核实完成。");

  // 数据库原始审计记录保持完整不被破坏
  const rawDbText = store.getMessageResult(submitted.id).outputs.at(-1)?.text ?? "";
  assert.equal(rawDbText, rawLeakyReply);

  // 确认测试临时目录创建不影响 repo
  mkdirSync(join(writer.root, "audit-check"), { recursive: true });
});

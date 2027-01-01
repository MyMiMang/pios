import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import { PRODUCT_MANIFEST as product, type MessageId } from "@pios/contracts";
import { createPiWorkspaceConfig } from "@pios/pi-adapter";
import { toolFiles } from "@pios/platform";
import { createToolKit } from "@pios/tools";
import { createAsyncWork, readOnlyWork } from "../apps/desktop/async-work.ts";
import { createChatApprovals } from "../apps/desktop/chat-approvals.ts";
import { createChatTools } from "../apps/desktop/chat-tools.ts";
import { createCoordinationTools } from "../apps/desktop/coordination-tools.ts";
import { buildChunkActionKey, deliverReplyWithReceipts, extChannelOriginKey, extChannelTargetId, listPendingVerifications } from "../apps/desktop/ext-channel-delivery.ts";
import { parseFeishuEvent } from "../apps/desktop/ext-channel-feishu-proto.ts";
import { sendFeishuAppText } from "../apps/desktop/ext-channel-feishu-ws.ts";
import { getTelegramUpdates, sendTelegramText } from "../apps/desktop/ext-channel-telegram.ts";
import { getWeixinUpdates, sendWeixinText } from "../apps/desktop/ext-channel-weixin.ts";
import { createExtChannelsService } from "../apps/desktop/ext-channels.ts";
import { createLearning } from "../apps/desktop/learning.ts";
import { createMissionWorkspaces } from "../apps/desktop/mission-workspaces.ts";
import { createCompanyOrchestrator } from "../apps/desktop/orchestrator.ts";
import { api, callTool, chatReply, configure, environment, model, selection, server, until } from "./runtime-support.ts";
import { currentProviderTurn, parseProviderPrompt, setup } from "./scenario.ts";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function startHttpMock(
  t: TestContext,
  handler: (req: IncomingMessage, res: ServerResponse, body: Buffer) => void,
) {
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => handler(req, res, Buffer.concat(chunks)));
  });
  return new Promise<{ url: string; port: number }>(resolve => {
    srv.listen(0, product.host, () => {
      const addr = srv.address();
      assert(addr && typeof addr !== "string");
      t.after(async () => { await new Promise<void>(r => srv.close(() => r())); });
      resolve({ url: `http://${product.host}:${addr.port}`, port: addr.port });
    });
  });
}

test("1. Telegram / 微信 / 飞书协议解析零 trim（首尾空白、多行、caption、语音文本）+ 发送返回真实远端 messageId", async t => {
  const tgVerbatim = "  Telegram 首行\n  缩进第二行  ";
  const tgCaption = "\n  图片说明带首尾空白  \n";
  const wxPart1 = "  微信第一段  ";
  const wxPart2 = "  微信第二段  ";
  const wxVoice = "  语音转写原串  ";
  const fsVerbatim = "  飞书原话\n第二行保留空格  ";

  const sentBodies: Record<string, Record<string, unknown>> = {};
  const mock = await startHttpMock(t, (req, res, body) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname.endsWith("/getUpdates")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        ok: true,
        result: [
          { update_id: 1, message: { message_id: 101, chat: { id: 7777, type: "private" }, from: { id: 7777 }, text: tgVerbatim } },
          { update_id: 2, message: { message_id: 102, chat: { id: 7777, type: "private" }, from: { id: 7777 }, caption: tgCaption } },
          { update_id: 3, message: { message_id: 103, chat: { id: 7777, type: "private" }, from: { id: 7777 }, text: "   \n\t  " } },
        ],
      }));
      return;
    }
    if (url.pathname.endsWith("/sendMessage")) {
      sentBodies.telegram = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: { message_id: 9001 } }));
      return;
    }
    if (url.pathname === "/ilink/bot/getupdates") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        errcode: 0,
        get_updates_buf: "cur-2",
        msgs: [
          {
            message_id: "wx-1", from_user_id: "owner@wx", message_type: 1, context_token: "ctx-1",
            item_list: [{ type: 1, text_item: { text: wxPart1 } }, { type: 1, text_item: { text: wxPart2 } }],
          },
          {
            message_id: "wx-2", from_user_id: "owner@wx", message_type: 1, context_token: "ctx-2",
            item_list: [{ type: 3, voice_item: { text: wxVoice } }],
          },
          {
            message_id: "wx-blank", from_user_id: "owner@wx", message_type: 1, context_token: "ctx-3",
            item_list: [{ type: 1, text_item: { text: "   \n  " } }],
          },
        ],
      }));
      return;
    }
    if (url.pathname === "/ilink/bot/sendmessage") {
      sentBodies.weixin = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ errcode: 0, message_id: "wx_remote_77" }));
      return;
    }
    if (url.pathname.startsWith("/open-apis/im/v1/messages")) {
      sentBodies.feishu = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { message_id: "om_feishu_88" } }));
      return;
    }
    res.writeHead(404).end();
  });

  const sig = new AbortController().signal;
  const tgUpdates = await getTelegramUpdates(mock.url, "tg-tok", 0, 1, null, sig);
  assert.equal(tgUpdates.length, 2, "纯空白消息被忽略，非空保留");
  assert.equal(tgUpdates[0]!.text, tgVerbatim);
  assert.equal(tgUpdates[1]!.text, tgCaption);

  const wxUpdates = await getWeixinUpdates(mock.url, "wx-tok", "", null, sig);
  assert.equal(wxUpdates.messages.length, 2);
  assert.equal(wxUpdates.messages[0]!.text, `${wxPart1}\n${wxPart2}`);
  assert.equal(wxUpdates.messages[1]!.voiceText, wxVoice);

  const fsEv = parseFeishuEvent(Buffer.from(JSON.stringify({
    header: { event_type: "im.message.receive_v1", event_id: "ev-1" },
    event: {
      sender: { sender_id: { open_id: "ou_owner" } },
      message: { message_id: "om_in_1", chat_id: "oc_1", chat_type: "p2p", message_type: "text", content: JSON.stringify({ text: fsVerbatim }) },
    },
  }), "utf8"));
  assert.equal(fsEv?.text, fsVerbatim);
  const fsBlank = parseFeishuEvent(Buffer.from(JSON.stringify({
    header: { event_type: "im.message.receive_v1", event_id: "ev-2" },
    event: {
      sender: { sender_id: { open_id: "ou_owner" } },
      message: { message_id: "om_in_2", chat_id: "oc_1", chat_type: "p2p", message_type: "text", content: JSON.stringify({ text: "  \n " }) },
    },
  }), "utf8"));
  assert.equal(fsBlank?.text, "");

  // 三家发送函数返回真实远端 messageId 并支持幂等 key
  const tgSent = await sendTelegramText(mock.url, "tg-tok", "7777", "hello", null, sig, "idem-tg-1");
  assert.equal(tgSent.messageId, "9001");
  const wxSent = await sendWeixinText(mock.url, "wx-tok", "owner@wx", "hello", "ctx-1", null, sig, "idem-wx-1");
  assert.equal(wxSent.messageId, "wx_remote_77");
  assert.equal((sentBodies.weixin?.msg as Record<string, unknown>)?.client_id, "idem-wx-1");
  const fsSent = await sendFeishuAppText(mock.url, "fs-tok", "ou_owner", "hello", null, sig, "idem-fs-1");
  assert.equal(fsSent.messageId, "om_feishu_88");
  assert.equal(sentBodies.feishu?.uuid, "idem-fs-1");
});

test("2. 分片 effect_receipt 状态机：成功落盘 resultRef；确认丢失转 unknown 停发后续片保 planned 禁盲重放并暴露 pendingVerificationCount", async t => {
  const { store } = environment(t);
  store.initializeCompany(setup);
  const msg = store.submitMessage({ clientId: "chunk-test-1", content: "生成长报告" });
  const origin = store.recordOrigin({
    channel: "ext:telegram:ch_tg_receipt", peerScope: "7777", inboundId: "tg-m-1",
    rawRef: JSON.stringify({ v: 1, channelId: "ch_tg_receipt", kind: "telegram", peerId: "7777" }),
    rawHash: sha256("生成长报告"), attachmentsJson: "[]",
  });
  store.linkOrigin({ targetKind: "chat_message", targetId: msg.id, seq: 1, originId: origin.id });

  // 2a. 成功路径：3 片分片依次 planned -> sent -> confirmed，写真实远端 messageId 到 resultRef
  const okSent: Array<{ part: string; key: string }> = [];
  const longClean = "A".repeat(40) + "\n" + "B".repeat(40) + "\n" + "C".repeat(40);
  const okRes = await deliverReplyWithReceipts({
    store, origin, messageId: msg.id, phase: "fast", channelId: "ch_tg_receipt", peerId: "7777",
    rawText: "> 给前台的执行提示：请将下方正文原样转给老板。\n\n" + longClean,
    maxChunkChars: 45,
    sendChunk: async (part, key) => {
      okSent.push({ part, key });
      return { messageId: `tg_ok_${okSent.length}` };
    },
    signal: new AbortController().signal,
  });
  assert.equal(okRes.status, "confirmed");
  assert.equal(okRes.confirmedParts, 3);
  assert.equal(okRes.totalParts, 3);
  assert(okSent.every(s => !s.part.includes("给前台的执行提示")));
  for (let i = 0; i < 3; i += 1) {
    const key = buildChunkActionKey(origin.id, msg.id, "fast", i);
    const rec = store.getEffectReceipt(key);
    assert.equal(rec?.state, "confirmed");
    assert.equal(rec?.resultRef, `tg_ok_${i + 1}`);
  }
  assert.equal(listPendingVerifications(store, "ch_tg_receipt").length, 0);

  // 再次重复调用幂等跳过（不再重复发送）
  const replayRes = await deliverReplyWithReceipts({
    store, origin, messageId: msg.id, phase: "fast", channelId: "ch_tg_receipt", peerId: "7777",
    rawText: longClean, maxChunkChars: 45,
    sendChunk: async () => { throw new Error("confirmed 不得重发"); },
    signal: new AbortController().signal,
  });
  assert.equal(replayRes.status, "confirmed");
  assert.equal(okSent.length, 3);

  // 2b. 确认丢失反例（deep 阶段第 2 片发出后网络断连/抛错）：
  // 第 1 片 confirmed，第 2 片 unknown，第 3 片停发并保持 planned！
  let deepAttempts = 0;
  const failRes = await deliverReplyWithReceipts({
    store, origin, messageId: msg.id, phase: "deep", channelId: "ch_tg_receipt", peerId: "7777",
    rawText: "甲".repeat(40) + "\n" + "乙".repeat(40) + "\n" + "丙".repeat(40),
    maxChunkChars: 45,
    sendChunk: async () => {
      deepAttempts += 1;
      if (deepAttempts === 2) throw new Error("socket hang up after request sent");
      return { messageId: `tg_deep_${deepAttempts}` };
    },
    signal: new AbortController().signal,
  });
  assert.equal(failRes.status, "unknown");
  assert.equal(failRes.failedPartIndex, 1);
  assert.equal(failRes.confirmedParts, 1);
  assert.equal(deepAttempts, 2, "第 2 片失联后必须立刻停止发送第 3 片");

  const r0 = store.getEffectReceipt(buildChunkActionKey(origin.id, msg.id, "deep", 0));
  const r1 = store.getEffectReceipt(buildChunkActionKey(origin.id, msg.id, "deep", 1));
  const r2 = store.getEffectReceipt(buildChunkActionKey(origin.id, msg.id, "deep", 2));
  assert.equal(r0?.state, "confirmed");
  assert.equal(r0?.resultRef, "tg_deep_1");
  assert.equal(r1?.state, "unknown");
  assert.equal(r1?.resultRef, null);
  assert.equal(r2?.state, "planned", "后续未发分片必须保持 planned");

  const pending = listPendingVerifications(store, "ch_tg_receipt");
  assert.equal(pending.length, 1);
  assert.equal(pending[0]!.actionKey, r1!.actionKey);
  assert.equal(pending[0]!.state, "unknown");
  assert.equal(pending[0]!.blockedPlannedCount, 1);

  // 严禁盲目重放：再次调用 deliverReplyWithReceipts 遇到 unknown 直接返回 unknown 且 0 次新请求
  const noReplay = await deliverReplyWithReceipts({
    store, origin, messageId: msg.id, phase: "deep", channelId: "ch_tg_receipt", peerId: "7777",
    rawText: "甲".repeat(40) + "\n" + "乙".repeat(40) + "\n" + "丙".repeat(40),
    maxChunkChars: 45,
    sendChunk: async () => { deepAttempts += 1; return { messageId: "should-never-happen" }; },
    signal: new AbortController().signal,
  });
  assert.equal(noReplay.status, "unknown");
  assert.equal(deepAttempts, 2, "遇到 unknown 严禁盲目重放");
});

test("3. 外接渠道同三元组去重 + 原串零 trim 入库 + 快层升级大脑后深层 settled 自动沿 origin_link 回推（Telegram 端到端）", async t => {
  const verbatimInbound = "  请帮我统筹评估这套架构方案\n保留前后空白与换行  ";
  let modelFrontCalls = 0;
  let modelBrainCalls = 0;
  let brainSeenOwnerOriginal: unknown = null;

  const mockLlm = await server(t, (body, res) => {
    const { text, toolMessages } = currentProviderTurn(body);
    const { payload } = parseProviderPrompt(text);
    const replies = toolMessages.map(m => JSON.parse(String(m.content)) as Record<string, unknown>);
    if (body.model === "chat") {
      if (!replies.length) {
        modelFrontCalls += 1;
        assert.equal(payload.request, verbatimInbound, "前台收到的老板原话必须零 trim 保留");
        return callTool(res, "pi.brain.escalate", {
          reason: "complex_analysis",
          goal: "规划摘要（不能覆盖原话）",
          context: "来自外接渠道的深度统筹请求",
        }, "esc-1");
      }
      return chatReply(res, "收到，我已转入深度分析，完成后立刻发你。");
    }
    modelBrainCalls += 1;
    brainSeenOwnerOriginal = payload.ownerOriginalRequest;
    return chatReply(res, "> 给前台的执行提示：请将下方正文原样转给老板。\n\n深度评估已完成：建议采用方案 C，并同步推进回执闭环。");
  });

  // Telegram 回环服务器：故意把同一条 (channel, peerScope, inboundId=501) 投递两次以测试去重！
  let pollCount = 0;
  const tgSent: Array<{ chatId: string; text: string; msgId: number }> = [];
  const tgMock = await startHttpMock(t, (req, res, body) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname.endsWith("/getUpdates")) {
      pollCount += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (pollCount === 1) {
        res.end(JSON.stringify({
          ok: true,
          result: [{ update_id: 100, message: { message_id: 501, chat: { id: 7777, type: "private" }, from: { id: 7777 }, text: verbatimInbound } }],
        }));
      } else if (pollCount === 2) {
        // 相同 message_id=501、相同 peer=7777 的重复入站（不同 update_id 模拟上游重复推送）
        res.end(JSON.stringify({
          ok: true,
          result: [{ update_id: 101, message: { message_id: 501, chat: { id: 7777, type: "private" }, from: { id: 7777 }, text: verbatimInbound } }],
        }));
      } else {
        res.end(JSON.stringify({ ok: true, result: [] }));
      }
      return;
    }
    if (url.pathname.endsWith("/sendMessage")) {
      const p = JSON.parse(body.toString("utf8")) as { chat_id: string; text: string };
      const msgId = 8000 + tgSent.length + 1;
      tgSent.push({ chatId: p.chat_id, text: p.text, msgId });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: { message_id: msgId } }));
      return;
    }
    res.writeHead(404).end();
  });

  let cleanup: (() => Promise<void>) | undefined;
  t.after(async () => { await cleanup?.(); });
  const { store, runtime, writer } = environment(t);
  store.initializeCompany(setup);
  await configure(runtime, api(mockLlm.url, "openai", [model("chat"), model("design")]));
  store.setChatRoutes(store.chatRoutes().rev, {
    front: selection({ model: "chat" }),
    brain: selection({ model: "design" }),
  });

  const kit = createToolKit(toolFiles(writer), store);
  const learning = createLearning(store);
  const workspace = createPiWorkspaceConfig(writer);
  const workspaces = createMissionWorkspaces(writer.root, workspace);
  const work = createAsyncWork(readOnlyWork(kit), () => {});
  const approvals = createChatApprovals(store, () => {});
  let orchestrator: ReturnType<typeof createCompanyOrchestrator> | undefined;
  const coordination = createCoordinationTools(store, work, workspaces, {
    submitMessage: input => orchestrator!.submitMessage(input),
    submitBrainEscalation: input => orchestrator!.submitBrainEscalation(input),
    scheduleMission: id => orchestrator!.scheduleMission(id),
    supplementBrain: (...args) => orchestrator!.supplementBrain(...args),
  });
  const chatTools = createChatTools(writer.root, store, workspace, approvals, learning, {},
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, coordination);
  orchestrator = createCompanyOrchestrator(store, runtime, [], kit, learning, undefined, {
    workspace, chatTools, approvals, missionWorkspaces: workspaces,
  });
  const extChannels = createExtChannelsService(writer, runtime, { store, orchestrator, approvals });
  cleanup = async () => {
    await extChannels.close();
    await orchestrator!.close();
    await work.close();
  };

  const ch = await extChannels.put({
    id: "ch_tg_deep", name: "TG 深度回推", kind: "telegram", enabled: true,
    endpoint: tgMock.url, chatId: "7777", ownerPeerId: "7777", secret: "tg-secret-token",
    bidirectional: true, voiceReplyMode: "off",
  });
  extChannels.start();

  // 等待快层回复 + 深层自动回推均送达并落盘 confirmed 回执，且至少完成第 2 次重复轮询
  await until(() => tgSent.length >= 2 && pollCount >= 3 &&
    store.listEffectReceipts({ targetId: extChannelTargetId(ch.id), state: "confirmed" }).length >= 2, 8_000);
  await orchestrator.whenIdle();

  assert.equal(modelFrontCalls, 1, "同三元组重复入站必须幂等去重，严禁重复派发前台");
  assert.equal(modelBrainCalls, 1, "深层大脑仅触发一次");
  assert.equal(brainSeenOwnerOriginal, verbatimInbound, "大脑收到锁死的逐字老板原话");
  assert.equal(tgSent.length, 2, "Telegram 精确收到 1 条快层回复 + 1 条深层回推");
  assert.match(tgSent[0]!.text, /转入深度分析/);
  assert.equal(tgSent[1]!.text, "深度评估已完成：建议采用方案 C，并同步推进回执闭环。");
  assert(!tgSent[1]!.text.includes("给前台的执行提示"), "外接渠道深层回推必须净化内部转达提示");

  // 校验 origin_link 和 effect_receipt 均持久化且 confirmed 写有远端 messageId
  const origin = store.findOrigin(extChannelOriginKey({ id: ch.id, kind: "telegram" }), "7777", "501");
  assert(origin);
  const links = store.listLinksForOrigin(origin.id);
  assert.equal(links.length, 2, "origin_link 同时关联前台消息与升级后的深层 brain 消息");
  const receipts = store.listEffectReceipts({ targetId: extChannelTargetId(ch.id) });
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts.map(r => [r.state, r.resultRef]), [["confirmed", "8001"], ["confirmed", "8002"]]);
});

test("4. 深层等待超时绝不视为已投递 + 模拟重启后沿持久化 origin_link 自动补偿回推（微信含 contextToken 恢复）", async t => {
  let cleanup: (() => Promise<void>) | undefined;
  t.after(async () => { await cleanup?.(); });
  const { store, runtime, writer } = environment(t);
  store.initializeCompany(setup);

  let holdFrontRes: ServerResponse | null = null;
  let holdBrainRes: ServerResponse | null = null;
  const mockLlm = await server(t, (body, res) => {
    const { toolMessages } = currentProviderTurn(body);
    if (body.model === "chat") {
      if (!toolMessages.length) {
        return callTool(res, "pi.brain.escalate", {
          reason: "complex_analysis", goal: "长耗时深度任务", context: "微信发起",
        }, "esc-wx-1");
      }
      // 故意挂起前台返回直至超过 replyTimeoutMs，验证超时绝不误记已投递
      holdFrontRes = res;
      return;
    }
    holdBrainRes = res;
  });
  await configure(runtime, api(mockLlm.url, "openai", [model("chat"), model("design")]));
  store.setChatRoutes(store.chatRoutes().rev, {
    front: selection({ model: "chat" }),
    brain: selection({ model: "design" }),
  });

  let wxPolled = false;
  const wxSent: Array<{ to: string; ctx: string; text: string; clientId: string }> = [];
  const wxMock = await startHttpMock(t, (req, res, body) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/ilink/bot/getupdates") {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (!wxPolled) {
        wxPolled = true;
        res.end(JSON.stringify({
          errcode: 0, get_updates_buf: "wx-cur-1",
          msgs: [{
            message_id: "wx-deep-1", from_user_id: "boss@im.wechat", message_type: 1, context_token: "ctx-99",
            item_list: [{ type: 1, text_item: { text: "  请深度分析这个疑难故障  " } }],
          }],
        }));
      } else {
        res.end(JSON.stringify({ errcode: 0, get_updates_buf: "wx-cur-1", msgs: [] }));
      }
      return;
    }
    if (url.pathname === "/ilink/bot/sendmessage") {
      const parsed = JSON.parse(body.toString("utf8")) as {
        msg: { to_user_id: string; context_token?: string; client_id: string; item_list: Array<{ text_item: { text: string } }> };
      };
      wxSent.push({
        to: parsed.msg.to_user_id,
        ctx: parsed.msg.context_token ?? "",
        text: parsed.msg.item_list[0]?.text_item.text ?? "",
        clientId: parsed.msg.client_id,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ errcode: 0, message_id: `wx_remote_${wxSent.length}` }));
      return;
    }
    res.writeHead(404).end();
  });

  const kit = createToolKit(toolFiles(writer), store);
  const learning = createLearning(store);
  const workspace = createPiWorkspaceConfig(writer);
  const workspaces = createMissionWorkspaces(writer.root, workspace);
  const work = createAsyncWork(readOnlyWork(kit), () => {});
  const approvals = createChatApprovals(store, () => {});
  let orchestrator: ReturnType<typeof createCompanyOrchestrator> | undefined;
  const coordination = createCoordinationTools(store, work, workspaces, {
    submitMessage: input => orchestrator!.submitMessage(input),
    submitBrainEscalation: input => orchestrator!.submitBrainEscalation(input),
    scheduleMission: id => orchestrator!.scheduleMission(id),
    supplementBrain: (...args) => orchestrator!.supplementBrain(...args),
  });
  const chatTools = createChatTools(writer.root, store, workspace, approvals, learning, {},
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, coordination);
  orchestrator = createCompanyOrchestrator(store, runtime, [], kit, learning, undefined, {
    workspace, chatTools, approvals, missionWorkspaces: workspaces,
  });
  const extChannels1 = createExtChannelsService(writer, runtime, {
    store, orchestrator, approvals, replyTimeoutMs: 120,
  });
  let extChannels2: ReturnType<typeof createExtChannelsService> | undefined;
  cleanup = async () => {
    if (holdFrontRes && !holdFrontRes.writableEnded) holdFrontRes.destroy();
    if (holdBrainRes && !holdBrainRes.writableEnded) holdBrainRes.destroy();
    await extChannels1.close();
    await extChannels2?.close();
    await orchestrator!.close();
    await work.close();
  };

  await extChannels1.put({
    id: "ch_wx_restart", name: "微信重启回推", kind: "weixin", enabled: true,
    endpoint: wxMock.url, ownerPeerId: "boss@im.wechat", secret: "wx-bot-tok",
    bidirectional: true, voiceReplyMode: "off",
  });
  extChannels1.start();

  // 等待快层完成升级并进入挂起，且等待超时窗口已过
  await until(() => Boolean(holdFrontRes), 6_000);
  await new Promise(r => setTimeout(r, 220));

  // 超时绝不视为已投递：effect_receipt 中无 confirmed 记录，微信未收到误发
  assert.equal(wxSent.length, 0);
  assert.equal(store.listEffectReceipts({ targetId: extChannelTargetId("ch_wx_restart"), state: "confirmed" }).length, 0);

  // 关闭 extChannels1 模拟进程重启前离线，然后让前台与深层 brain 依次 settle（此时没有任何在线监听器回推）
  await extChannels1.close();
  chatReply(holdFrontRes!, "好的，已交由后台继续分析。");
  holdFrontRes = null;
  await until(() => Boolean(holdBrainRes), 6_000);
  chatReply(holdBrainRes!, "> 给前台的执行提示：请原样转给老板。\n\n重启补偿深层结论：根因已定位并给出修复步骤。");
  holdBrainRes = null;
  await orchestrator.whenIdle();
  assert.equal(wxSent.length, 0, "离线期间尚未发出");

  // 启动全新 extChannels2 实例（零内存上下文），验证仅凭持久化 origin + origin_link 自动补偿回推并携带 contextToken！
  extChannels2 = createExtChannelsService(writer, runtime, { store, orchestrator, approvals });
  extChannels2.start();
  await until(() => wxSent.length === 1 &&
    store.listEffectReceipts({ targetId: extChannelTargetId("ch_wx_restart"), state: "confirmed" }).length >= 1, 6_000);

  assert.equal(wxSent[0]!.to, "boss@im.wechat");
  assert.equal(wxSent[0]!.ctx, "ctx-99", "重启后从 origin.rawRef 无损恢复微信 contextToken");
  assert.equal(wxSent[0]!.text, "重启补偿深层结论：根因已定位并给出修复步骤。");
  assert(!wxSent[0]!.text.includes("给前台的执行提示"));

  // 校验 list() 视图暴露 pendingVerificationCount=0 且再次补偿扫描幂等不重复发送
  const views = await extChannels2.list();
  const wxView = views.find(v => v.id === "ch_wx_restart") as (typeof views)[number] & { pendingVerificationCount?: number };
  assert.equal(wxView.pendingVerificationCount, 0);
  await extChannels2.recoverPendingPushbacks();
  assert.equal(wxSent.length, 1, "已 confirmed 的深层回推再次补偿扫描不得重复发送");

  // 补充校验 pendingVerificationCount 在 list() 与 getStatus() 中的实况暴露
  const origin = store.findOrigin("ext:weixin:ch_wx_restart", "boss@im.wechat", "wx-deep-1")!;
  const fakeMsgId = "msg-unknown-check" as MessageId;
  const unknownKey = buildChunkActionKey(origin.id, fakeMsgId, "deep", 0);
  store.upsertEffectReceipt({ actionKey: unknownKey, targetId: extChannelTargetId("ch_wx_restart"), epoch: 1, state: "planned", requestHash: "h1", resultRef: null, updatedAt: 100 });
  store.upsertEffectReceipt({ actionKey: unknownKey, targetId: extChannelTargetId("ch_wx_restart"), epoch: 1, state: "sent", requestHash: "h1", resultRef: null, updatedAt: 101 });
  store.upsertEffectReceipt({ actionKey: unknownKey, targetId: extChannelTargetId("ch_wx_restart"), epoch: 1, state: "unknown", requestHash: "h1", resultRef: null, updatedAt: 102 });
  assert.equal(extChannels2.getStatus("ch_wx_restart").pendingVerificationCount, 1);
  const viewsAfter = await extChannels2.list();
  const wxViewAfter = viewsAfter.find(v => v.id === "ch_wx_restart") as (typeof viewsAfter)[number] & { pendingVerificationCount?: number };
  assert.equal(wxViewAfter.pendingVerificationCount, 1);
});

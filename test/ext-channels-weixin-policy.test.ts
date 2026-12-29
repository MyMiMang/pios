import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { PRODUCT_MANIFEST as product, type ChatApprovalCard, type RunId } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { createExtChannelBridge } from "../apps/desktop/ext-channel-inbound.ts";
import {
  approvalShortCode, parseOwnerApprovalReply, wantsVoiceReply,
} from "../apps/desktop/ext-channel-voice-policy.ts";
import { encryptWeixinAesEcb, validateWeixinMediaUrl } from "../apps/desktop/ext-channel-weixin.ts";
import { startHost } from "../apps/desktop/host.ts";
import { profile } from "./company-support.ts";
import { api, chatReply, environment, model, ok, selection, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

function startHttpServer(
  t: test.TestContext,
  handler: (req: IncomingMessage, res: ServerResponse, body: Buffer) => void,
) {
  const sockets = new Set<Socket>();
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => handler(req, res, Buffer.concat(chunks)));
  });
  srv.on("connection", s => {
    sockets.add(s);
    s.once("close", () => sockets.delete(s));
  });
  return new Promise<{ url: string; port: number }>(resolve => {
    srv.listen(0, product.host, () => {
      const addr = srv.address();
      assert(addr && typeof addr !== "string");
      t.after(async () => {
        for (const s of sockets) s.destroy();
        await new Promise<void>(r => srv.close(() => r()));
      });
      resolve({ url: `http://${product.host}:${addr.port}`, port: addr.port });
    });
  });
}

test("1. 语音回复策略（默认仅文字、显式要求才发语音、否定/第一人称拦截）与审批口令解析", () => {
  assert.equal(wantsVoiceReply("帮我查一下今天日程"), false);
  assert.equal(wantsVoiceReply("我只能发语音给你，帮我整理下待办"), false);
  assert.equal(wantsVoiceReply("我刚发了条语音，汇总下邮件"), false);

  assert.equal(wantsVoiceReply("查一下今天天气，回语音给我"), true);
  assert.equal(wantsVoiceReply("帮我总结这份报告，用语音说"), true);
  assert.equal(wantsVoiceReply("把结果念给我听"), true);
  assert.equal(wantsVoiceReply("Please summarize and send me a voice note"), true);
  assert.equal(wantsVoiceReply("reply with voice"), true);

  assert.equal(wantsVoiceReply("别发语音，用文字回就行"), false);
  assert.equal(wantsVoiceReply("总结一下，不要回语音", "always"), false);
  assert.equal(wantsVoiceReply("发语音给我，哦不，只回文字"), false);
  assert.equal(wantsVoiceReply("no voice please", "always"), false);

  assert.equal(wantsVoiceReply("普通消息", "always"), true);
  assert.equal(wantsVoiceReply("回语音给我", "off"), false);

  assert.deepEqual(parseOwnerApprovalReply("确认 a1b2c3"), { decision: "approve", shortId: "a1b2c3" });
  assert.deepEqual(parseOwnerApprovalReply("同意 #DeadBeef 可以执行"), { decision: "approve", shortId: "DeadBeef", note: "可以执行" });
  assert.deepEqual(parseOwnerApprovalReply("拒绝 99aa88 风险太高"), { decision: "reject", shortId: "99aa88", note: "风险太高" });
  assert.deepEqual(parseOwnerApprovalReply("approve abc123"), { decision: "approve", shortId: "abc123" });
  assert.equal(parseOwnerApprovalReply("确认一下今天几点开会"), null);
  assert.equal(approvalShortCode("chat_apr_abcdef123456"), "abcdef");
});

test("2. 微信 ClawBot 官方 iLink 协议回环：扫码绑定、加密凭据、陌生人拦截、CDN 加密语音转写、按需语音回复与会话过期", async t => {
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);

  let modelCalls = 0;
  const mockLlm = await server(t, (body, res) => {
    modelCalls += 1;
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const last = String((msgs.at(-1) as Record<string, unknown> | undefined)?.content ?? "");
    chatReply(res, `派司收到：${last.slice(0, 40)}`);
  });

  const wxCred = "offline-wx-test-fixture";
  const ownerId = "owner_001@im.wechat";
  const aesKey = randomBytes(16);
  const aesKeyHex = aesKey.toString("hex");
  const encryptedVoice = encryptWeixinAesEcb(Buffer.from("RIFFxxxxWAVEfmt-fake-wav"), aesKey);

  let qrPollStep = 0;
  let updatesStep = 0;
  let expireSession = false;
  let voiceSpeakCalls = 0;
  let voiceTranscribeCalls = 0;
  const sentWxMsgs: Array<{ to: string; ctx: string; text?: string; fileName?: string }> = [];
  let cdnUploads = 0;

  const mockWx = await startHttpServer(t, (req, res, body) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/v1/audio/transcriptions") {
      voiceTranscribeCalls += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: "总结今天进度，回语音给我" }));
      return;
    }
    if (url.pathname === "/v1/audio/speech") {
      voiceSpeakCalls += 1;
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      res.end(Buffer.from("ID3-MOCK-MP3-BYTES"));
      return;
    }
    if (url.pathname === "/ilink/bot/get_bot_qrcode") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ qrcode: "qr_tok_1", qrcode_img_content: "https://ilinkai.weixin.qq.com/qr/demo1" }));
      return;
    }
    if (url.pathname === "/ilink/bot/get_qrcode_status") {
      qrPollStep += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (qrPollStep === 1) res.end(JSON.stringify({ status: "wait" }));
      else if (qrPollStep === 2) res.end(JSON.stringify({ status: "scanned" }));
      else {
        res.end(JSON.stringify({
          status: "confirmed",
          bot_token: wxCred,
          ilink_bot_id: "bot_001@im.bot",
          ilink_user_id: ownerId,
          baseurl: mockWx.url,
        }));
      }
      return;
    }
    if (url.pathname === "/ilink/bot/getupdates") {
      assert.equal(req.headers.authorization, `Bearer ${wxCred}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      if (expireSession) {
        res.end(JSON.stringify({ errcode: -14, errmsg: "session expired" }));
        return;
      }
      updatesStep += 1;
      if (updatesStep === 1) {
        res.end(JSON.stringify({
          ret: 0,
          get_updates_buf: "cur_1",
          msgs: [
            {
              message_id: "wx_stranger",
              from_user_id: "stranger@im.wechat",
              message_type: 1,
              context_token: "ctx_bad",
              item_list: [{ type: 1, text_item: { text: "陌生人发的消息，回语音给我" } }],
            },
            {
              message_id: "wx_owner_txt",
              from_user_id: ownerId,
              message_type: 1,
              context_token: "ctx_txt_1",
              item_list: [{ type: 1, text_item: { text: "查一下仓库状态" } }],
            },
          ],
        }));
        return;
      }
      if (updatesStep === 2) {
        res.end(JSON.stringify({
          ret: 0,
          get_updates_buf: "cur_2",
          msgs: [
            {
              message_id: "wx_owner_voice",
              from_user_id: ownerId,
              message_type: 1,
              context_token: "ctx_voice_2",
              item_list: [{
                type: 3,
                voice_item: {
                  media: { encrypt_query_param: "enc_voice_param", aes_key: aesKeyHex },
                },
              }],
            },
          ],
        }));
        return;
      }
      res.end(JSON.stringify({ ret: 0, get_updates_buf: "cur_2", msgs: [] }));
      return;
    }
    if (url.pathname === "/c2c/download") {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(encryptedVoice);
      return;
    }
    if (url.pathname === "/ilink/bot/getuploadurl") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ret: 0, upload_param: "up_param_1" }));
      return;
    }
    if (url.pathname === "/c2c/upload") {
      cdnUploads += 1;
      assert(body.byteLength > 0 && body.byteLength % 16 === 0, "CDN upload must be AES-128-ECB padded");
      res.writeHead(200, { "x-encrypted-param": "dl_param_audio_1" });
      res.end("ok");
      return;
    }
    if (url.pathname === "/ilink/bot/sendmessage") {
      const parsed = JSON.parse(body.toString("utf8")) as {
        msg: { to_user_id: string; context_token?: string; item_list: Array<{ type: number; text_item?: { text: string }; file_item?: { file_name: string } }> };
      };
      const item = parsed.msg.item_list[0]!;
      sentWxMsgs.push({
        to: parsed.msg.to_user_id,
        ctx: parsed.msg.context_token ?? "",
        ...(item.text_item ? { text: item.text_item.text } : {}),
        ...(item.file_item ? { fileName: item.file_item.file_name } : {}),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ret: 0 }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  assert.throws(
    () => validateWeixinMediaUrl("https://evil.example/c2c/download", new URL("https://ilinkai.weixin.qq.com")),
    { code: "denied" },
  );

  const host = await startHost(f);
  closeHost = host.close;
  const call = commandClient(host.bootstrap);
  const ch = ok(await call({ kind: "channel.put", channel: api(mockLlm.url, "openai", [model("chat")]), expectedRevision: 0 }));
  ok(await call({
    kind: "account.put", expectedRevision: ch.revision,
    account: { channel: "loop", id: "main", auth: "api_key", proxyId: null }, secret: "offline-key",
  }));
  ok(await call({
    kind: "company.initialize",
    setup: { executive: profile("派司", selection()), allowedModels: [{ provider: "loop", model: "chat" }] },
  }));
  ok(await call({
    kind: "voice.config.set",
    patch: { enabled: true, ttsMode: "openai_compat", sttMode: "openai_compat", endpoint: mockWx.url + "/v1", apiKey: "vk-1" },
  }));

  const started = ok(await call({ kind: "ext.channels.weixin.qr_start", endpoint: mockWx.url }));
  assert.equal(started.qrcode, "qr_tok_1");
  assert.equal(ok(await call({ kind: "ext.channels.weixin.qr_poll", qrcode: started.qrcode, endpoint: mockWx.url })).status, "wait");
  assert.equal(ok(await call({ kind: "ext.channels.weixin.qr_poll", qrcode: started.qrcode, endpoint: mockWx.url })).status, "scanned");
  const confirmed = ok(await call({
    kind: "ext.channels.weixin.qr_poll",
    qrcode: started.qrcode,
    name: "我的微信",
    endpoint: mockWx.url,
  }));
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.channel?.ownerPeerId, ownerId);
  assert.equal(confirmed.channel?.bidirectional, true);
  assert.equal(confirmed.channel?.voiceReplyMode, "on_request");
  assert(!JSON.stringify(confirmed).includes(wxCred));
  assert(!readFileSync(join(f.root, "ext-channels.json"), "utf8").includes(wxCred));

  await poll(async () => (sentWxMsgs.length >= 3 ? true : undefined), 10_000);
  assert.equal(modelCalls, 2, "stranger message must never invoke the model");
  assert.equal(voiceTranscribeCalls, 1);
  assert.equal(voiceSpeakCalls, 1, "only explicit voice request may invoke TTS");
  assert.equal(cdnUploads, 1);
  assert(sentWxMsgs.some(m => m.to === ownerId && m.ctx === "ctx_txt_1" && m.text?.includes("查一下仓库状态")));
  assert(sentWxMsgs.some(m => m.to === ownerId && m.ctx === "ctx_voice_2" && m.text?.includes("总结今天进度")));
  assert(sentWxMsgs.some(m => m.to === ownerId && m.ctx === "ctx_voice_2" && m.fileName === "pios-reply.mp3"));
  assert(!sentWxMsgs.some(m => m.to === "stranger@im.wechat"));

  expireSession = true;
  await poll(async () => {
    const list = ok(await call({ kind: "ext.channels.list" }));
    return list[0]?.connectionState === "session_expired" ? true : undefined;
  }, 6_000);
});

test("3. 高风险审批严禁自动放行：推送 6 位编号提醒，仅主人显式回复「确认/拒绝 编号」才生效", async t => {
  const { writer, runtime } = environment(t);
  const sent: Array<{ chatId: string; text: string }> = [];
  const updatesQueue: Array<Record<string, unknown>> = [];

  const tgSrv = await startHttpServer(t, (req, res, body) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname.endsWith("/getUpdates")) {
      const batch = updatesQueue.splice(0, updatesQueue.length);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: batch }));
      return;
    }
    if (url.pathname.endsWith("/sendMessage")) {
      const p = JSON.parse(body.toString("utf8")) as { chat_id: string; text: string };
      sent.push({ chatId: p.chat_id, text: p.text });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: {} }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const cards: ChatApprovalCard[] = [
    {
      id: "chat_apr_aa11bb22cc33", runId: "run_1" as RunId, tool: "pi.bash",
      summary: "删除旧构建缓存", parameters: { cmd: "rm -rf dist" },
      createdAt: Date.now(), expiresAt: Date.now() + 60_000, state: "pending",
    },
    {
      id: "chat_apr_dd44ee55ff66", runId: "run_2" as RunId, tool: "pi.bash",
      summary: "推送远端分支", parameters: { cmd: "git push origin main" },
      createdAt: Date.now(), expiresAt: Date.now() + 60_000, state: "pending",
    },
  ];
  const decisions: Array<{ id: string; decision: "approved" | "denied"; note?: string }> = [];
  const approvals = {
    list: () => cards,
    respond: (id: string, decision: "approved" | "denied", note?: string): ChatApprovalCard => {
      const idx = cards.findIndex(c => c.id === id);
      assert(idx >= 0);
      const updated: ChatApprovalCard = { ...cards[idx]!, state: decision };
      cards[idx] = updated;
      decisions.push(note ? { id, decision, note } : { id, decision });
      return updated;
    },
  };
  const bridge = createExtChannelBridge({
    writerRoot: writer.root,
    runtime,
    approvals,
    loadChannels: () => [{
      id: "ch_tg_apr",
      name: "审批测试",
      kind: "telegram",
      enabled: true,
      endpoint: tgSrv.url,
      chatId: "4242",
      appId: null,
      accountId: null,
      proxyId: null,
      bidirectional: true,
      ownerPeerId: "4242",
      voiceReplyMode: "on_request",
    }],
    getSecret: async () => "42:TOKEN",
  });
  t.after(async () => { await bridge.close(); });
  bridge.reconcile();

  bridge.notifyChatApproval(cards[0]!, null);
  bridge.notifyChatApproval(cards[1]!, null);

  await poll(async () => (sent.length >= 2 ? true : undefined), 5_000);
  const code1 = approvalShortCode(cards[0]!.id);
  const code2 = approvalShortCode(cards[1]!.id);
  assert(sent.some(m => m.text.includes(code1) && m.text.includes("需要你的确认")));
  assert(sent.some(m => m.text.includes(code2) && m.text.includes("需要你的确认")));
  assert.equal(approvals.list().filter(c => c.state === "pending").length, 2, "must remain pending until owner replies");

  updatesQueue.push({
    update_id: 1,
    message: { message_id: 1, chat: { id: 9999, type: "private" }, from: { id: 9999 }, text: `确认 ${code1}` },
  });
  await new Promise(r => setTimeout(r, 250));
  assert.equal(approvals.list().filter(c => c.state === "pending").length, 2, "stranger cannot approve");

  updatesQueue.push(
    { update_id: 2, message: { message_id: 2, chat: { id: 4242, type: "private" }, from: { id: 4242 }, text: `确认 ${code1}` } },
    { update_id: 3, message: { message_id: 3, chat: { id: 4242, type: "private" }, from: { id: 4242 }, text: `拒绝 ${code2} 先别推送` } },
  );
  await poll(async () => (decisions.length >= 2 ? true : undefined), 5_000);
  assert.deepEqual(decisions.find(d => d.id === cards[0]!.id), { id: cards[0]!.id, decision: "approved" });
  assert.deepEqual(decisions.find(d => d.id === cards[1]!.id), { id: cards[1]!.id, decision: "denied", note: "先别推送" });
  await poll(async () => (
    sent.some(m => m.text.includes(`已确认审批 ${code1}`)) && sent.some(m => m.text.includes(`已拒绝审批 ${code2}`)) ? true : undefined
  ), 5_000);
});

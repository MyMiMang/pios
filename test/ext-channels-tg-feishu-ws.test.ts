import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { test } from "node:test";
import { PRODUCT_MANIFEST as product } from "@pios/contracts";
import { commandClient } from "@pios/platform";
import { decodePbbp2Frame, encodePbbp2Frame } from "../apps/desktop/ext-channel-feishu-ws.ts";
import { startHost } from "../apps/desktop/host.ts";
import { profile } from "./company-support.ts";
import { api, chatReply, model, ok, selection, server } from "./runtime-support.ts";
import { fixture } from "./support.ts";
import { poll } from "./tools-support.ts";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeServerWsBinary(payload: Buffer): Buffer {
  const len = payload.byteLength;
  let head: Buffer;
  if (len < 126) {
    head = Buffer.from([0x82, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x82;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x82;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

function readClientWsFrame(buf: Buffer): { opcode: number; payload: Buffer; consumed: number } | null {
  if (buf.length < 2) return null;
  const opcode = buf[0]! & 0x0f;
  const masked = (buf[1]! & 0x80) !== 0;
  let len = buf[1]! & 0x7f;
  let pos = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    pos = 4;
  }
  const total = pos + (masked ? 4 : 0) + len;
  if (buf.length < total) return null;
  const payload = Buffer.allocUnsafe(len);
  if (masked) {
    const mask = buf.subarray(pos, pos + 4);
    const body = buf.subarray(pos + 4, total);
    for (let i = 0; i < len; i++) payload[i] = body[i]! ^ mask[i & 3]!;
  } else {
    buf.copy(payload, 0, pos, total);
  }
  return { opcode, payload, consumed: total };
}

function startWsCapableServer(
  t: test.TestContext,
  handler: (req: IncomingMessage, res: ServerResponse, body: Buffer) => void,
  onUpgrade: (req: IncomingMessage, socket: Socket) => void,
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
  srv.on("upgrade", (req, socket) => {
    sockets.add(socket as Socket);
    socket.once("close", () => sockets.delete(socket as Socket));
    onUpgrade(req, socket as Socket);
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

test("Telegram 与 飞书官方长连接 WebSocket 回环：pbbp2 编解码、严防群聊/陌生人、语音转写与按需语音回复", async t => {
  let closeHost: (() => Promise<void>) | undefined;
  t.after(async () => { await closeHost?.(); });
  const f = fixture(t);

  const encodedProto = encodePbbp2Frame({
    seqId: 42n,
    logId: 99n,
    service: 7,
    method: 1,
    headers: [{ key: "type", value: "event" }, { key: "message_id", value: "m1" }],
    payload: Buffer.from("{\"ok\":true}", "utf8"),
  });
  const decodedProto = decodePbbp2Frame(encodedProto);
  assert.equal(decodedProto.seqId, 42n);
  assert.equal(decodedProto.service, 7);
  assert.equal(decodedProto.headers[0]?.value, "event");
  assert.equal(decodedProto.payload?.toString("utf8"), "{\"ok\":true}");

  let modelCalls = 0;
  const mockLlm = await server(t, (body, res) => {
    modelCalls += 1;
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const last = String((msgs.at(-1) as Record<string, unknown> | undefined)?.content ?? "");
    chatReply(res, `已处理：${last.slice(0, 30)}`);
  });

  let tgServed = false;
  const tgTexts: Array<{ chatId: string; text: string }> = [];
  let tgAudios = 0;
  let feishuAcks = 0;
  const feishuTexts: Array<{ receiveId: string; text: string }> = [];
  let feishuAudios = 0;

  const mockSrv = await startWsCapableServer(
    t,
    (req, res, body) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/v1/audio/transcriptions") {
        const bodyStr = body.toString("latin1");
        const isFeishu = bodyStr.includes("OggS-feishu-audio");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: isFeishu ? "汇报结果并念给我听" : "帮我看下今天任务" }));
        return;
      }
      if (url.pathname === "/v1/audio/speech") {
        res.writeHead(200, { "Content-Type": "audio/mpeg" });
        res.end(Buffer.from("ID3-AUDIO-REPLY"));
        return;
      }
      if (url.pathname.endsWith("/getUpdates")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        if (!tgServed) {
          tgServed = true;
          res.end(JSON.stringify({
            ok: true,
            result: [
              { update_id: 10, message: { message_id: 1, chat: { id: -999, type: "group" }, from: { id: 7777 }, text: "群里问候" } },
              { update_id: 11, message: { message_id: 2, chat: { id: 8888, type: "private" }, from: { id: 8888 }, text: "陌生人私聊" } },
              { update_id: 12, message: { message_id: 3, chat: { id: 7777, type: "private" }, from: { id: 7777 }, voice: { file_id: "tg_v_1", mime_type: "audio/ogg" } } },
            ],
          }));
        } else {
          res.end(JSON.stringify({ ok: true, result: [] }));
        }
        return;
      }
      if (url.pathname.endsWith("/getFile")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, result: { file_path: "voice/v1.ogg" } }));
        return;
      }
      if (url.pathname.includes("/file/bot")) {
        res.writeHead(200, { "Content-Type": "audio/ogg" });
        res.end(Buffer.from("OggS-tg-voice"));
        return;
      }
      if (url.pathname.endsWith("/sendMessage")) {
        const p = JSON.parse(body.toString("utf8")) as { chat_id: string; text: string };
        tgTexts.push({ chatId: p.chat_id, text: p.text });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, result: {} }));
        return;
      }
      if (url.pathname.endsWith("/sendAudio") || url.pathname.endsWith("/sendVoice")) {
        tgAudios += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, result: {} }));
        return;
      }
      if (url.pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: 0, tenant_access_token: "t-feishu-tok", expire: 7200 }));
        return;
      }
      if (url.pathname === "/callback/ws/endpoint") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          code: 0,
          data: { URL: `ws://${product.host}:${mockSrv.port}/ws/feishu?service_id=9`, ClientConfig: { PingInterval: 30 } },
        }));
        return;
      }
      if (url.pathname.includes("/open-apis/im/v1/messages/") && url.pathname.includes("/resources/")) {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(Buffer.from("OggS-feishu-audio"));
        return;
      }
      if (url.pathname === "/open-apis/im/v1/files") {
        feishuAudios += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: 0, data: { file_key: "file_reply_1" } }));
        return;
      }
      if (url.pathname === "/open-apis/im/v1/messages") {
        const p = JSON.parse(body.toString("utf8")) as { receive_id: string; msg_type: string; content: string };
        if (p.msg_type === "text") {
          const parsed = JSON.parse(p.content) as { text: string };
          feishuTexts.push({ receiveId: p.receive_id, text: parsed.text });
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: 0, data: {} }));
        return;
      }
      res.writeHead(404);
      res.end();
    },
    (req, socket) => {
      const key = String(req.headers["sec-websocket-key"] ?? "");
      const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      let recv: Buffer = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        recv = Buffer.concat([recv, chunk]);
        for (;;) {
          const fr = readClientWsFrame(recv);
          if (!fr) break;
          recv = recv.subarray(fr.consumed);
          if (fr.opcode === 0x2) {
            const p = decodePbbp2Frame(fr.payload);
            if (p.method === 1 && p.payload?.toString("utf8").includes("200")) feishuAcks += 1;
          }
        }
      });
      const pushFeishuEvent = (seq: bigint, eventObj: Record<string, unknown>) => {
        const frame = encodePbbp2Frame({
          seqId: seq,
          logId: seq,
          service: 9,
          method: 1,
          headers: [{ key: "type", value: "event" }],
          payload: Buffer.from(JSON.stringify(eventObj), "utf8"),
        });
        socket.write(encodeServerWsBinary(frame));
      };
      pushFeishuEvent(1n, {
        header: { event_id: "ev_grp", event_type: "im.message.receive_v1" },
        event: {
          sender: { sender_id: { open_id: "ou_owner" } },
          message: { message_id: "om_1", chat_id: "oc_grp", chat_type: "group", message_type: "text", content: JSON.stringify({ text: "群消息" }) },
        },
      });
      pushFeishuEvent(2n, {
        header: { event_id: "ev_audio", event_type: "im.message.receive_v1" },
        event: {
          sender: { sender_id: { open_id: "ou_owner" } },
          message: { message_id: "om_2", chat_id: "oc_p2p", chat_type: "p2p", message_type: "audio", content: JSON.stringify({ file_key: "fk_audio_1" }) },
        },
      });
    },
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
    patch: { enabled: true, ttsMode: "openai_compat", sttMode: "openai_compat", endpoint: mockSrv.url + "/v1", apiKey: "vk-2" },
  }));

  ok(await call({
    kind: "ext.channels.put",
    channel: {
      name: "Telegram 私聊",
      kind: "telegram",
      endpoint: mockSrv.url,
      chatId: "7777",
      ownerPeerId: "7777",
      secret: "123:TG-SECRET",
      bidirectional: true,
      voiceReplyMode: "on_request",
    },
  }));
  ok(await call({
    kind: "ext.channels.put",
    channel: {
      name: "飞书长连接",
      kind: "feishu",
      endpoint: mockSrv.url,
      appId: "cli_test_app",
      ownerPeerId: "ou_owner",
      secret: "fs-app-secret",
      bidirectional: true,
      voiceReplyMode: "on_request",
    },
  }));

  await poll(async () => (tgTexts.length >= 1 && feishuTexts.length >= 1 && feishuAudios >= 1 ? true : undefined), 10_000);
  assert.equal(modelCalls, 2, "group and stranger messages must never invoke model");
  assert.equal(tgAudios, 0, "Telegram default voiceReplyMode=on_request must reply text-only when not asking for voice");
  assert.equal(tgTexts[0]?.chatId, "7777");
  assert(tgTexts[0]?.text.includes("帮我看下今天任务"));
  assert(feishuAcks >= 2, "Feishu WS must ACK all received event frames");
  assert.equal(feishuTexts[0]?.receiveId, "ou_owner");
  assert(feishuTexts[0]?.text.includes("汇报结果并念给我听"));
  assert.equal(feishuAudios, 1, "Feishu explicit voice request must also upload audio reply");
});

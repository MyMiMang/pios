import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { connect as tcpConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { validPort } from "../../packages/contracts/src/product.ts";
import { checkOffline, endpoint, resourceRequest, RuntimeError, tunnel } from "../../packages/runtime/src/index.ts";
import {
  asJsonObj, decodePbbp2Frame, encodePbbp2Frame, encodeWsFrame, parseFeishuEvent,
  pbbp2HeaderValue, tryReadWsFrame, type FeishuInboundEvent, type Pbbp2Frame, type Pbbp2Header,
} from "./ext-channel-feishu-proto.ts";

export { decodePbbp2Frame, encodePbbp2Frame, type FeishuInboundEvent, type Pbbp2Frame, type Pbbp2Header };

export const FEISHU_DEFAULT_API_BASE = "https://open.feishu.cn";
const MAX_JSON_BYTES = 1_048_576;
const MAX_MEDIA_BYTES = 12 * 1024 * 1024;
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

type JsonObj = Record<string, unknown>;

async function readBounded(res: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of res) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) throw new RuntimeError("response_too_large", "provider_rejected");
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

function normalizeFeishuBase(raw?: string | null): URL {
  const trimmed = (raw ?? "").trim() || FEISHU_DEFAULT_API_BASE;
  return endpoint(trimmed);
}

function validateFeishuWsUrl(raw: string, apiBase: URL): URL {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new RuntimeError("denied", "denied"); }
  if (url.username || url.password || url.hash) throw new RuntimeError("denied", "denied");
  const isWss = url.protocol === "wss:";
  const isOfficialWs = isWss && (!url.port || url.port === "443") &&
    (/(?:^|\.)(?:feishu\.cn|larksuite\.com|larkoffice\.com)$/i.test(url.hostname) || url.hostname === apiBase.hostname);
  const isLoopbackWs = url.protocol === "ws:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
    apiBase.protocol === "http:" && url.hostname === apiBase.hostname;
  if (!isOfficialWs && !isLoopbackWs) throw new RuntimeError("denied", "denied");
  const port = Number(url.port || (isWss ? 443 : 80));
  if (!validPort(port)) throw new RuntimeError("denied", "denied");
  const httpEquiv = new URL(url.href.replace(/^ws/i, "http"));
  checkOffline(httpEquiv);
  return url;
}

async function feishuJson(
  url: URL,
  proxy: URL | null,
  headers: Record<string, string>,
  body: Buffer | null,
  signal: AbortSignal,
  method: "GET" | "POST" = "POST",
): Promise<JsonObj> {
  const res = await resourceRequest(url, proxy, headers, body, signal, method);
  try {
    const code = res.statusCode ?? 0;
    const raw = (await readBounded(res, MAX_JSON_BYTES)).toString("utf8");
    if (code === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
    if (code === 401 || code === 403) throw new RuntimeError("unauthorized", "unauthorized");
    if (code < 200 || code >= 300) throw new RuntimeError("provider_rejected", "provider_rejected");
    const parsed = asJsonObj(JSON.parse(raw));
    if (typeof parsed.code === "number" && parsed.code !== 0) {
      throw new RuntimeError("provider_rejected", "provider_rejected");
    }
    return parsed;
  } catch (error) {
    if (error instanceof RuntimeError) throw error;
    throw new RuntimeError("provider_rejected", "provider_rejected");
  } finally {
    res.destroy();
  }
}

export async function getFeishuTenantToken(
  baseRaw: string | null | undefined,
  appId: string,
  appSecret: string,
  proxy: URL | null,
  signal: AbortSignal,
): Promise<Readonly<{ token: string; expireSec: number }>> {
  const base = normalizeFeishuBase(baseRaw);
  const url = new URL(`${base.href.replace(/\/+$/, "")}/open-apis/auth/v3/tenant_access_token/internal`);
  const parsed = await feishuJson(
    url,
    proxy,
    { "Content-Type": "application/json", Accept: "application/json" },
    Buffer.from(JSON.stringify({ app_id: appId, app_secret: appSecret }), "utf8"),
    signal,
    "POST",
  );
  const token = typeof parsed.tenant_access_token === "string" ? parsed.tenant_access_token.trim() : "";
  if (!token) throw new RuntimeError("unauthorized", "unauthorized");
  const expireSec = typeof parsed.expire === "number" && parsed.expire > 120 ? parsed.expire : 7200;
  return Object.freeze({ token, expireSec });
}

export async function fetchFeishuWsEndpoint(
  baseRaw: string | null | undefined,
  appId: string,
  appSecret: string,
  proxy: URL | null,
  signal: AbortSignal,
): Promise<Readonly<{ url: URL; pingIntervalSec: number }>> {
  const base = normalizeFeishuBase(baseRaw);
  const url = new URL(`${base.href.replace(/\/+$/, "")}/callback/ws/endpoint`);
  const parsed = await feishuJson(
    url,
    proxy,
    { "Content-Type": "application/json", Accept: "application/json", locale: "zh" },
    Buffer.from(JSON.stringify({ AppID: appId, AppSecret: appSecret }), "utf8"),
    signal,
    "POST",
  );
  const data = asJsonObj(parsed.data);
  const wsRaw = typeof data.URL === "string" ? data.URL : (typeof data.url === "string" ? data.url : "");
  if (!wsRaw) throw new RuntimeError("provider_rejected", "provider_rejected");
  const cfg = asJsonObj(data.ClientConfig);
  const ping = typeof cfg.PingInterval === "number" && cfg.PingInterval >= 5 && cfg.PingInterval <= 600
    ? cfg.PingInterval
    : 120;
  return Object.freeze({ url: validateFeishuWsUrl(wsRaw, base), pingIntervalSec: ping });
}

export async function downloadFeishuMessageAudio(
  baseRaw: string | null | undefined,
  tenantToken: string,
  messageId: string,
  fileKey: string,
  proxy: URL | null,
  signal: AbortSignal,
): Promise<Buffer> {
  const base = normalizeFeishuBase(baseRaw);
  const url = new URL(
    `${base.href.replace(/\/+$/, "")}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(fileKey)}?type=file`,
  );
  const res = await resourceRequest(url, proxy, { Authorization: `Bearer ${tenantToken}`, Accept: "*/*" }, null, signal, "GET");
  try {
    const code = res.statusCode ?? 0;
    if (code === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
    if (code === 401 || code === 403) throw new RuntimeError("unauthorized", "unauthorized");
    if (code < 200 || code >= 300) throw new RuntimeError("provider_rejected", "provider_rejected");
    return await readBounded(res, MAX_MEDIA_BYTES);
  } finally {
    res.destroy();
  }
}

export async function sendFeishuAppText(
  baseRaw: string | null | undefined,
  tenantToken: string,
  receiveId: string,
  text: string,
  proxy: URL | null,
  signal: AbortSignal,
  uuid?: string,
): Promise<Readonly<{ messageId: string | null }>> {
  const base = normalizeFeishuBase(baseRaw);
  const receiveIdType = receiveId.startsWith("oc_") ? "chat_id" : "open_id";
  const url = new URL(`${base.href.replace(/\/+$/, "")}/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`);
  const payload: Record<string, unknown> = {
    receive_id: receiveId,
    msg_type: "text",
    content: JSON.stringify({ text }),
    ...(uuid?.trim() ? { uuid: uuid.trim().slice(0, 50) } : {}),
  };
  const parsed = await feishuJson(
    url,
    proxy,
    { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${tenantToken}` },
    Buffer.from(JSON.stringify(payload), "utf8"),
    signal,
    "POST",
  );
  const rawId = asJsonObj(parsed.data).message_id;
  const messageId = typeof rawId === "string" || typeof rawId === "number" ? String(rawId) : null;
  return Object.freeze({ messageId });
}

export async function sendFeishuAppAudio(
  baseRaw: string | null | undefined,
  tenantToken: string,
  receiveId: string,
  audioBytes: Buffer,
  fileName: string,
  proxy: URL | null,
  signal: AbortSignal,
): Promise<void> {
  const base = normalizeFeishuBase(baseRaw);
  const boundary = `----PiOSFeishu${randomUUID()}`;
  const safeName = fileName.replace(/["\r\n\\]/g, "_") || "pios-reply.mp3";
  const isOpus = /\.opus$/i.test(safeName);
  const head =
    `--${boundary}\r\nContent-Disposition: form-data; name="file_type"\r\n\r\n${isOpus ? "opus" : "stream"}\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="file_name"\r\n\r\n${safeName}\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
  const formBody = Buffer.concat([Buffer.from(head, "utf8"), audioBytes, Buffer.from(`\r\n--${boundary}--\r\n`, "utf8")]);
  const uploadUrl = new URL(`${base.href.replace(/\/+$/, "")}/open-apis/im/v1/files`);
  const uploaded = await feishuJson(
    uploadUrl,
    proxy,
    {
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
      Accept: "application/json",
      Authorization: `Bearer ${tenantToken}`,
    },
    formBody,
    signal,
    "POST",
  );
  const fileKey = typeof asJsonObj(uploaded.data).file_key === "string" ? String(asJsonObj(uploaded.data).file_key) : "";
  if (!fileKey) throw new RuntimeError("provider_rejected", "provider_rejected");

  const receiveIdType = receiveId.startsWith("oc_") ? "chat_id" : "open_id";
  const msgUrl = new URL(`${base.href.replace(/\/+$/, "")}/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`);
  await feishuJson(
    msgUrl,
    proxy,
    { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${tenantToken}` },
    Buffer.from(JSON.stringify({
      receive_id: receiveId,
      msg_type: isOpus ? "audio" : "file",
      content: JSON.stringify({ file_key: fileKey }),
    }), "utf8"),
    signal,
    "POST",
  );
}

export type FeishuWsCallbacks = Readonly<{
  onOpen?: () => void;
  onEvent: (event: FeishuInboundEvent) => void;
}>;

/**
 * Connect one Feishu official WebSocket long-connection session, handling pbbp2 Ping/Pong
 * and < 3s event ACKs until closed or aborted.
 */
export async function runFeishuWsSession(
  wsUrl: URL,
  proxy: URL | null,
  pingIntervalSec: number,
  signal: AbortSignal,
  callbacks: FeishuWsCallbacks,
): Promise<void> {
  const isTls = wsUrl.protocol === "wss:";
  const httpTarget = new URL(wsUrl.href.replace(/^ws/i, "http"));
  checkOffline(httpTarget);
  if (proxy) checkOffline(proxy);
  const port = Number(wsUrl.port || (isTls ? 443 : 80));
  if (signal.aborted) return;
  const rawSocket: Socket = proxy
    ? await tunnel(proxy, httpTarget, signal)
    : await new Promise<Socket>((resolve, reject) => {
      const sock = isTls
        ? tlsConnect({ host: wsUrl.hostname, port, servername: wsUrl.hostname, rejectUnauthorized: true })
        : tcpConnect({ host: wsUrl.hostname, port });
      const onPreAbort = () => { sock.destroy(); reject(new RuntimeError("cancelled", "cancelled")); };
      const onErr = (err: Error) => { signal.removeEventListener("abort", onPreAbort); sock.destroy(); reject(err); };
      signal.addEventListener("abort", onPreAbort, { once: true });
      sock.once("error", onErr);
      sock.once(isTls ? "secureConnect" : "connect", () => {
        signal.removeEventListener("abort", onPreAbort);
        sock.off("error", onErr);
        resolve(sock);
      });
    });

  const sock: Socket = proxy && isTls
    ? await new Promise<Socket>((resolve, reject) => {
      const tls = tlsConnect({ socket: rawSocket, servername: wsUrl.hostname, rejectUnauthorized: true });
      const onErr = (err: Error) => { tls.destroy(); reject(err); };
      tls.once("error", onErr);
      tls.once("secureConnect", () => { tls.off("error", onErr); resolve(tls); });
    })
    : rawSocket;

  const serviceId = Number(wsUrl.searchParams.get("service_id") ?? "0") || 0;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let seq = 1n;
  const onAbort = () => { sock.destroy(); };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    const key = randomBytes(16).toString("base64");
    const expectedAccept = createHash("sha1").update(key + WS_GUID).digest("base64");
    const pathAndQuery = `${wsUrl.pathname || "/"}${wsUrl.search}`;
    sock.write(
      `GET ${pathAndQuery} HTTP/1.1\r\n` +
      `Host: ${wsUrl.host}\r\n` +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Key: ${key}\r\n` +
      "Sec-WebSocket-Version: 13\r\n\r\n",
    );

    await new Promise<void>((resolve, reject) => {
      let upgraded = false;
      let buffer: Buffer = Buffer.alloc(0);
      let fragOpcode = 0;
      let fragParts: Buffer[] = [];
      const seenEvents = new Set<string>();

      const fail = (err: unknown) => {
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = null;
        sock.destroy();
        reject(err);
      };
      const done = () => {
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = null;
        resolve();
      };

      const sendBinary = (data: Buffer) => {
        if (!sock.destroyed && sock.writable) sock.write(encodeWsFrame(0x2, data));
      };

      const handleBinary = (payload: Buffer) => {
        let frame: Pbbp2Frame;
        try { frame = decodePbbp2Frame(payload); } catch { return; }
        const msgType = pbbp2HeaderValue(frame.headers, "type");
        if (frame.method === 0) return;
        if (frame.method === 1 && msgType === "event") {
          const ack = encodePbbp2Frame({
            seqId: frame.seqId,
            logId: frame.logId,
            service: frame.service,
            method: 1,
            headers: [...frame.headers, { key: "biz_rt", value: "1" }],
            payload: Buffer.from(JSON.stringify({ code: 200 }), "utf8"),
          });
          sendBinary(ack);
          if (frame.payload) {
            const parsed = parseFeishuEvent(frame.payload);
            if (parsed && !seenEvents.has(parsed.eventId)) {
              seenEvents.add(parsed.eventId);
              if (seenEvents.size > 512) {
                const first = seenEvents.values().next().value;
                if (first) seenEvents.delete(first);
              }
              callbacks.onEvent(parsed);
            }
          }
        }
      };

      const drainFrames = () => {
        for (;;) {
          let frame: ReturnType<typeof tryReadWsFrame>;
          try { frame = tryReadWsFrame(buffer); } catch (err) { fail(err); return; }
          if (!frame) return;
          buffer = buffer.subarray(frame.consumed);
          if (frame.opcode === 0x8) { done(); return; }
          if (frame.opcode === 0x9) {
            if (!sock.destroyed && sock.writable) sock.write(encodeWsFrame(0xa, frame.payload));
            continue;
          }
          if (frame.opcode === 0xa) continue;
          if (frame.opcode === 0x2 || frame.opcode === 0x1) {
            if (frame.fin) {
              if (frame.opcode === 0x2) handleBinary(frame.payload);
            } else {
              fragOpcode = frame.opcode;
              fragParts = [frame.payload];
            }
          } else if (frame.opcode === 0x0 && fragParts.length) {
            fragParts.push(frame.payload);
            if (frame.fin) {
              const joined = Buffer.concat(fragParts);
              const op = fragOpcode;
              fragParts = [];
              fragOpcode = 0;
              if (op === 0x2) handleBinary(joined);
            }
          }
        }
      };

      sock.on("data", (chunk: Buffer) => {
        buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
        if (!upgraded) {
          const idx = buffer.indexOf("\r\n\r\n");
          if (idx < 0) {
            if (buffer.length > 16_384) fail(new RuntimeError("provider_rejected", "provider_rejected"));
            return;
          }
          const headText = buffer.subarray(0, idx).toString("latin1");
          buffer = buffer.subarray(idx + 4);
          const lines = headText.split("\r\n");
          const statusOk = /^HTTP\/1\.1\s+101\b/i.test(lines[0] ?? "");
          const acceptLine = lines.find(l => /^sec-websocket-accept\s*:/i.test(l));
          const gotAccept = acceptLine ? acceptLine.slice(acceptLine.indexOf(":") + 1).trim() : "";
          if (!statusOk || gotAccept !== expectedAccept) {
            fail(new RuntimeError("provider_rejected", "provider_rejected"));
            return;
          }
          upgraded = true;
          callbacks.onOpen?.();
          const sendPing = () => {
            const ping = encodePbbp2Frame({
              seqId: seq++,
              logId: 0n,
              service: serviceId,
              method: 0,
              headers: [{ key: "type", value: "ping" }],
            });
            sendBinary(ping);
          };
          pingTimer = setInterval(sendPing, Math.max(5, pingIntervalSec) * 1000);
          pingTimer.unref();
        }
        drainFrames();
      });
      sock.once("error", err => { if (signal.aborted) done(); else fail(err); });
      sock.once("close", done);
    });
  } finally {
    if (pingTimer) clearInterval(pingTimer);
    signal.removeEventListener("abort", onAbort);
    sock.destroy();
  }
}

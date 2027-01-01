import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { validPort } from "../../packages/contracts/src/product.ts";
import { endpoint, resourceRequest, RuntimeError } from "../../packages/runtime/src/index.ts";

export const WEIXIN_DEFAULT_BASE = "https://ilinkai.weixin.qq.com";
export const WEIXIN_DEFAULT_CDN = "https://novac2c.cdn.weixin.qq.com/c2c";
const MAX_JSON_BYTES = 1_048_576;
const MAX_MEDIA_BYTES = 12 * 1024 * 1024;
const WEIXIN_SESSION_EXPIRED_CODE = -14;

export type WeixinQrStartResult = Readonly<{
  qrcode: string;
  qrcodeUrl: string;
}>;

export type WeixinQrPollResult = Readonly<{
  status: "wait" | "scanned" | "confirmed" | "expired";
  botToken?: string;
  botId?: string;
  userId?: string;
  baseUrl?: string;
}>;

export type WeixinInboundVoiceMedia = Readonly<{
  encryptQueryParam?: string;
  fullUrl?: string;
  aesKey?: string;
}>;

export type WeixinInboundMessage = Readonly<{
  messageId: string;
  fromUserId: string;
  contextToken: string;
  text: string;
  voiceText?: string;
  voiceMedia?: WeixinInboundVoiceMedia;
}>;

export type WeixinUpdatesResult = Readonly<{
  nextCursor: string;
  sessionExpired: boolean;
  messages: readonly WeixinInboundMessage[];
}>;

type JsonObj = Record<string, unknown>;

function asObj(value: unknown): JsonObj {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObj) : {};
}

function randomWechatUin(): string {
  const num = randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(num), "utf8").toString("base64");
}

function buildAuthHeaders(botToken?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-WECHAT-UIN": randomWechatUin(),
    "iLink-App-ClientVersion": "1",
  };
  if (botToken) {
    headers.AuthorizationType = "ilink_bot_token";
    headers.Authorization = `Bearer ${botToken}`;
  }
  return headers;
}

export function normalizeWeixinBase(raw?: string | null): URL {
  const trimmed = (raw ?? "").trim() || WEIXIN_DEFAULT_BASE;
  const parsed = endpoint(trimmed);
  return parsed;
}

/**
 * SSRF guard for WeChat iLink returned baseurl / CDN URLs:
 * permits only official https://*.weixin.qq.com (default port 443) or exact same-origin
 * loopback fixture host during offline testing.
 */
export function validateWeixinMediaUrl(raw: string, base: URL): URL {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096 || /[\s\\#\p{Cc}]/u.test(trimmed)) {
    throw new RuntimeError("denied", "denied");
  }
  let url: URL;
  try { url = new URL(trimmed); } catch { throw new RuntimeError("denied", "denied"); }
  if (url.username || url.password || url.hash) throw new RuntimeError("denied", "denied");
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (!validPort(port)) throw new RuntimeError("denied", "denied");
  const isOfficial = url.protocol === "https:" && (!url.port || url.port === "443") &&
    /(?:^|\.)weixin\.qq\.com$/i.test(url.hostname);
  const isLoopbackSameOrigin = base.protocol === "http:" &&
    (base.hostname === "127.0.0.1" || base.hostname === "localhost") &&
    url.origin === base.origin;
  if (!isOfficial && !isLoopbackSameOrigin) throw new RuntimeError("denied", "denied");
  return url;
}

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

async function requestJson(
  url: URL,
  proxy: URL | null,
  headers: Record<string, string>,
  body: Buffer | null,
  signal: AbortSignal,
  method: "GET" | "POST",
): Promise<JsonObj> {
  const res = await resourceRequest(url, proxy, headers, body, signal, method);
  try {
    const code = res.statusCode ?? 0;
    const raw = (await readBounded(res, MAX_JSON_BYTES)).toString("utf8");
    if (code === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
    if (code === 401 || code === 403) throw new RuntimeError("unauthorized", "unauthorized");
    if (code < 200 || code >= 300) throw new RuntimeError("provider_rejected", "provider_rejected");
    if (!raw.trim()) return {};
    try { return asObj(JSON.parse(raw)); }
    catch { throw new RuntimeError("provider_rejected", "provider_rejected"); }
  } finally {
    res.destroy();
  }
}

export function parseWeixinAesKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-f]{32}$/i.test(trimmed)) return Buffer.from(trimmed, "hex");
  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.byteLength === 16) return decoded;
  if (decoded.byteLength === 32 && /^[0-9a-f]{32}$/i.test(decoded.toString("ascii"))) {
    return Buffer.from(decoded.toString("ascii"), "hex");
  }
  throw new RuntimeError("provider_rejected", "provider_rejected");
}

export function encryptWeixinAesEcb(plain: Buffer, key: Buffer): Buffer {
  if (key.byteLength !== 16) throw new RuntimeError("bad_request", "bad_request");
  const cipher = createCipheriv("aes-128-ecb", key, null);
  cipher.setAutoPadding(true);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}

export function decryptWeixinAesEcb(encrypted: Buffer, key: Buffer): Buffer {
  if (key.byteLength !== 16 || !encrypted.byteLength || encrypted.byteLength % 16 !== 0) {
    throw new RuntimeError("provider_rejected", "provider_rejected");
  }
  const decipher = createDecipheriv("aes-128-ecb", key, null);
  decipher.setAutoPadding(true);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

function apiUrl(base: URL, pathSuffix: string): URL {
  const root = base.href.replace(/\/+$/, "");
  const clean = pathSuffix.startsWith("/") ? pathSuffix : `/${pathSuffix}`;
  return new URL(root + clean);
}

export async function startWeixinQrLogin(
  baseRaw: string | null | undefined,
  proxy: URL | null,
  signal: AbortSignal,
): Promise<WeixinQrStartResult> {
  const base = normalizeWeixinBase(baseRaw);
  const url = apiUrl(base, "/ilink/bot/get_bot_qrcode?bot_type=3");
  const data = await requestJson(url, proxy, buildAuthHeaders(), null, signal, "GET");
  const qrcode = typeof data.qrcode === "string" ? data.qrcode.trim() : "";
  const qrcodeUrl = typeof data.qrcode_img_content === "string" ? data.qrcode_img_content.trim() : "";
  if (!qrcode || !qrcodeUrl) throw new RuntimeError("provider_rejected", "provider_rejected");
  return Object.freeze({ qrcode, qrcodeUrl });
}

export async function pollWeixinQrStatus(
  baseRaw: string | null | undefined,
  qrcode: string,
  proxy: URL | null,
  signal: AbortSignal,
): Promise<WeixinQrPollResult> {
  const base = normalizeWeixinBase(baseRaw);
  const url = apiUrl(base, `/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`);
  const data = await requestJson(url, proxy, buildAuthHeaders(), null, signal, "GET");
  const rawStatus = typeof data.status === "string" ? data.status : "wait";
  const status = rawStatus === "scanned" || rawStatus === "confirmed" || rawStatus === "expired" ? rawStatus : "wait";
  if (status !== "confirmed") return Object.freeze({ status });
  const botToken = typeof data.bot_token === "string" ? data.bot_token.trim() : "";
  if (!botToken) throw new RuntimeError("provider_rejected", "provider_rejected");
  const botId = typeof data.ilink_bot_id === "string" && data.ilink_bot_id.trim() ? data.ilink_bot_id.trim() : undefined;
  const userId = typeof data.ilink_user_id === "string" && data.ilink_user_id.trim() ? data.ilink_user_id.trim() : undefined;
  let safeBase: string | undefined;
  if (typeof data.baseurl === "string" && data.baseurl.trim()) {
    safeBase = validateWeixinMediaUrl(data.baseurl.trim(), base).href.replace(/\/+$/, "");
  }
  return Object.freeze({
    status,
    botToken,
    ...(botId ? { botId } : {}),
    ...(userId ? { userId } : {}),
    ...(safeBase ? { baseUrl: safeBase } : {}),
  });
}

export async function getWeixinUpdates(
  baseRaw: string | null | undefined,
  botToken: string,
  cursor: string,
  proxy: URL | null,
  signal: AbortSignal,
  botId?: string | null,
): Promise<WeixinUpdatesResult> {
  const base = normalizeWeixinBase(baseRaw);
  const url = apiUrl(base, "/ilink/bot/getupdates");
  const body = Buffer.from(JSON.stringify({
    get_updates_buf: cursor,
    base_info: { channel_version: "1.0.0" },
  }), "utf8");
  const data = await requestJson(url, proxy, buildAuthHeaders(botToken), body, signal, "POST");
  const errcode = typeof data.errcode === "number" ? data.errcode : (typeof data.ret === "number" ? data.ret : 0);
  if (errcode === WEIXIN_SESSION_EXPIRED_CODE) {
    return Object.freeze({ nextCursor: cursor, sessionExpired: true, messages: [] });
  }
  if (errcode !== 0) throw new RuntimeError("provider_rejected", "provider_rejected");

  const nextCursor = typeof data.get_updates_buf === "string" ? data.get_updates_buf : cursor;
  const rawMsgs = Array.isArray(data.msgs) ? data.msgs : [];
  const messages: WeixinInboundMessage[] = [];
  for (const item of rawMsgs) {
    const msg = asObj(item);
    const fromUserId = typeof msg.from_user_id === "string" ? msg.from_user_id.trim() : "";
    if (!fromUserId || (botId && fromUserId === botId)) continue;
    const messageType = typeof msg.message_type === "number" ? msg.message_type : 1;
    if (messageType !== 1) continue;
    const contextToken = typeof msg.context_token === "string" ? msg.context_token : "";
    const messageId = typeof msg.message_id === "string" || typeof msg.message_id === "number"
      ? String(msg.message_id)
      : (typeof msg.seq === "number" ? `seq-${msg.seq}` : randomUUID());
    const items = Array.isArray(msg.item_list) ? msg.item_list : [];
    const textParts: string[] = [];
    let voiceText: string | undefined;
    let voiceMedia: WeixinInboundVoiceMedia | undefined;
    for (const rawEntry of items) {
      const entry = asObj(rawEntry);
      const t = typeof entry.type === "number" ? entry.type : 0;
      if (t === 1) {
        const txt = asObj(entry.text_item).text;
        if (typeof txt === "string" && txt.trim()) textParts.push(txt);
      } else if (t === 3) {
        const voice = asObj(entry.voice_item);
        if (typeof voice.text === "string" && voice.text.trim()) {
          voiceText = voice.text;
        }
        const media = asObj(voice.media);
        const encParam = typeof media.encrypt_query_param === "string" ? media.encrypt_query_param.trim() : "";
        const fullUrl = typeof media.full_url === "string" ? media.full_url.trim() : "";
        const aesKey = typeof media.aes_key === "string" ? media.aes_key.trim()
          : (typeof voice.aeskey === "string" ? voice.aeskey.trim() : "");
        if ((encParam || fullUrl) && aesKey) {
          voiceMedia = Object.freeze({
            ...(encParam ? { encryptQueryParam: encParam } : {}),
            ...(fullUrl ? { fullUrl } : {}),
            aesKey,
          });
        }
      }
    }
    const joinedText = textParts.join("\n");
    const text = joinedText.trim() ? joinedText : "";
    if (!text.trim() && !voiceText?.trim() && !voiceMedia) continue;
    messages.push(Object.freeze({
      messageId,
      fromUserId,
      contextToken,
      text,
      ...(voiceText ? { voiceText } : {}),
      ...(voiceMedia ? { voiceMedia } : {}),
    }));
  }
  return Object.freeze({ nextCursor, sessionExpired: false, messages: Object.freeze(messages) });
}

export async function downloadWeixinVoiceMedia(
  baseRaw: string | null | undefined,
  media: WeixinInboundVoiceMedia,
  proxy: URL | null,
  signal: AbortSignal,
): Promise<Buffer> {
  const base = normalizeWeixinBase(baseRaw);
  const cdnBase = base.protocol === "http:" ? `${base.origin}/c2c` : WEIXIN_DEFAULT_CDN;
  const rawUrl = media.fullUrl || `${cdnBase}/download?encrypted_query_param=${encodeURIComponent(media.encryptQueryParam ?? "")}`;
  const target = validateWeixinMediaUrl(rawUrl, base);
  const res = await resourceRequest(target, proxy, { Accept: "application/octet-stream" }, null, signal, "GET");
  let encrypted: Buffer;
  try {
    const code = res.statusCode ?? 0;
    if (code === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
    if (code < 200 || code >= 300) throw new RuntimeError("provider_rejected", "provider_rejected");
    encrypted = await readBounded(res, MAX_MEDIA_BYTES);
  } finally {
    res.destroy();
  }
  if (!media.aesKey) return encrypted;
  return decryptWeixinAesEcb(encrypted, parseWeixinAesKey(media.aesKey));
}

export async function sendWeixinText(
  baseRaw: string | null | undefined,
  botToken: string,
  toUserId: string,
  text: string,
  contextToken: string,
  proxy: URL | null,
  signal: AbortSignal,
  clientId?: string,
): Promise<Readonly<{ messageId: string | null }>> {
  const base = normalizeWeixinBase(baseRaw);
  const url = apiUrl(base, "/ilink/bot/sendmessage");
  const effectiveClientId = clientId?.trim() || `pios-${randomUUID()}`;
  const body = Buffer.from(JSON.stringify({
    msg: {
      from_user_id: "",
      to_user_id: toUserId,
      client_id: effectiveClientId,
      message_type: 2,
      message_state: 2,
      ...(contextToken ? { context_token: contextToken } : {}),
      item_list: [{ type: 1, text_item: { text } }],
    },
    base_info: { channel_version: "1.0.0" },
  }), "utf8");
  const data = await requestJson(url, proxy, buildAuthHeaders(botToken), body, signal, "POST");
  const errcode = typeof data.errcode === "number" ? data.errcode : (typeof data.ret === "number" ? data.ret : 0);
  if (errcode !== 0) throw new RuntimeError("provider_rejected", "provider_rejected");
  const msgObj = asObj(data.msg);
  const rawId = data.message_id ?? data.msg_id ?? msgObj.message_id ?? msgObj.msg_id;
  const messageId = typeof rawId === "number" || typeof rawId === "string"
    ? String(rawId)
    : effectiveClientId;
  return Object.freeze({ messageId });
}

export async function sendWeixinAudio(
  baseRaw: string | null | undefined,
  botToken: string,
  toUserId: string,
  audioBytes: Buffer,
  fileName: string,
  contextToken: string,
  proxy: URL | null,
  signal: AbortSignal,
): Promise<void> {
  const base = normalizeWeixinBase(baseRaw);
  const aesKey = randomBytes(16);
  const aesKeyHex = aesKey.toString("hex");
  const encrypted = encryptWeixinAesEcb(audioBytes, aesKey);
  const rawMd5 = createHash("md5").update(audioBytes).digest("hex");
  const filekey = randomBytes(16).toString("hex");

  const uploadMeta = await requestJson(
    apiUrl(base, "/ilink/bot/getuploadurl"),
    proxy,
    buildAuthHeaders(botToken),
    Buffer.from(JSON.stringify({
      filekey,
      media_type: 3,
      to_user_id: toUserId,
      rawsize: audioBytes.byteLength,
      rawfilemd5: rawMd5,
      filesize: encrypted.byteLength,
      no_need_thumb: true,
      aeskey: aesKeyHex,
      base_info: { channel_version: "1.0.0" },
    }), "utf8"),
    signal,
    "POST",
  );
  const uploadErr = typeof uploadMeta.errcode === "number" ? uploadMeta.errcode
    : (typeof uploadMeta.ret === "number" ? uploadMeta.ret : 0);
  if (uploadErr !== 0) throw new RuntimeError("provider_rejected", "provider_rejected");
  const uploadFull = typeof uploadMeta.upload_full_url === "string" ? uploadMeta.upload_full_url.trim() : "";
  const uploadParam = typeof uploadMeta.upload_param === "string" ? uploadMeta.upload_param.trim() : "";
  const cdnBase = base.protocol === "http:" ? `${base.origin}/c2c` : WEIXIN_DEFAULT_CDN;
  const uploadRaw = uploadFull || (uploadParam
    ? `${cdnBase}/upload?encrypted_query_param=${encodeURIComponent(uploadParam)}&filekey=${encodeURIComponent(filekey)}`
    : "");
  if (!uploadRaw) throw new RuntimeError("provider_rejected", "provider_rejected");
  const uploadTarget = validateWeixinMediaUrl(uploadRaw, base);

  const upRes = await resourceRequest(uploadTarget, proxy, { "Content-Type": "application/octet-stream" }, encrypted, signal, "POST");
  let downloadParam = "";
  try {
    const code = upRes.statusCode ?? 0;
    await readBounded(upRes, MAX_JSON_BYTES);
    if (code === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
    if (code < 200 || code >= 300) throw new RuntimeError("provider_rejected", "provider_rejected");
    const hdr = upRes.headers["x-encrypted-param"];
    downloadParam = typeof hdr === "string" ? hdr.trim() : (Array.isArray(hdr) ? (hdr[0] ?? "").trim() : "");
  } finally {
    upRes.destroy();
  }
  if (!downloadParam) throw new RuntimeError("provider_rejected", "provider_rejected");

  const aesKeyBase64 = Buffer.from(aesKeyHex, "ascii").toString("base64");
  const sendBody = Buffer.from(JSON.stringify({
    msg: {
      from_user_id: "",
      to_user_id: toUserId,
      client_id: `pios-${randomUUID()}`,
      message_type: 2,
      message_state: 2,
      ...(contextToken ? { context_token: contextToken } : {}),
      item_list: [{
        type: 4,
        file_item: {
          media: { encrypt_query_param: downloadParam, aes_key: aesKeyBase64, encrypt_type: 1 },
          file_name: fileName,
          len: String(audioBytes.byteLength),
        },
      }],
    },
    base_info: { channel_version: "1.0.0" },
  }), "utf8");
  const sent = await requestJson(apiUrl(base, "/ilink/bot/sendmessage"), proxy, buildAuthHeaders(botToken), sendBody, signal, "POST");
  const errcode = typeof sent.errcode === "number" ? sent.errcode : (typeof sent.ret === "number" ? sent.ret : 0);
  if (errcode !== 0) throw new RuntimeError("provider_rejected", "provider_rejected");
}

import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { endpoint, resourceRequest, RuntimeError } from "../../packages/runtime/src/index.ts";

export const TELEGRAM_DEFAULT_BASE = "https://api.telegram.org";
const MAX_JSON_BYTES = 1_048_576;
const MAX_MEDIA_BYTES = 12 * 1024 * 1024;

export type TelegramInboundMessage = Readonly<{
  updateId: number;
  messageId: string;
  chatId: string;
  chatType: string;
  senderId: string;
  text: string;
  voiceFileId?: string;
  voiceMimeType?: string;
  voiceFileName?: string;
}>;

type JsonObj = Record<string, unknown>;

function asObj(value: unknown): JsonObj {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObj) : {};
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

function botApiUrl(baseRaw: string | null | undefined, token: string, method: string): URL {
  const base = ((baseRaw ?? "").trim() || TELEGRAM_DEFAULT_BASE).replace(/\/+$/, "");
  return endpoint(`${base}/bot${encodeURIComponent(token)}/${method}`);
}

async function callTelegramJson(
  url: URL,
  proxy: URL | null,
  body: Buffer | null,
  headers: Record<string, string>,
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
    let parsed: JsonObj;
    try { parsed = asObj(JSON.parse(raw)); } catch { throw new RuntimeError("provider_rejected", "provider_rejected"); }
    if (parsed.ok !== true) throw new RuntimeError("provider_rejected", "provider_rejected");
    return parsed;
  } finally {
    res.destroy();
  }
}

export async function getTelegramUpdates(
  baseRaw: string | null | undefined,
  token: string,
  offset: number,
  timeoutSec: number,
  proxy: URL | null,
  signal: AbortSignal,
): Promise<readonly TelegramInboundMessage[]> {
  const url = botApiUrl(baseRaw, token, "getUpdates");
  const body = Buffer.from(JSON.stringify({
    offset,
    timeout: timeoutSec,
    allowed_updates: ["message"],
  }), "utf8");
  const parsed = await callTelegramJson(
    url,
    proxy,
    body,
    { "Content-Type": "application/json", Accept: "application/json" },
    signal,
    "POST",
  );
  const rows = Array.isArray(parsed.result) ? parsed.result : [];
  const out: TelegramInboundMessage[] = [];
  for (const raw of rows) {
    const upd = asObj(raw);
    const updateId = typeof upd.update_id === "number" ? upd.update_id : -1;
    if (updateId < 0) continue;
    const msg = asObj(upd.message);
    const chat = asObj(msg.chat);
    const from = asObj(msg.from);
    if (from.is_bot === true) continue;
    const chatId = chat.id !== undefined && chat.id !== null ? String(chat.id) : "";
    const senderId = from.id !== undefined && from.id !== null ? String(from.id) : "";
    const chatType = typeof chat.type === "string" ? chat.type : "";
    const messageId = msg.message_id !== undefined && msg.message_id !== null ? String(msg.message_id) : String(updateId);
    if (!chatId || !senderId) continue;

    const rawText = typeof msg.text === "string"
      ? msg.text
      : (typeof msg.caption === "string" ? msg.caption : "");
    const text = rawText.trim() ? rawText : "";
    const voice = asObj(msg.voice);
    const audio = asObj(msg.audio);
    const voiceFileId = typeof voice.file_id === "string"
      ? voice.file_id
      : (typeof audio.file_id === "string" ? audio.file_id : undefined);
    const voiceMimeType = typeof voice.mime_type === "string"
      ? voice.mime_type
      : (typeof audio.mime_type === "string" ? audio.mime_type : undefined);
    const voiceFileName = typeof audio.file_name === "string" ? audio.file_name : undefined;

    if (!text.trim() && !voiceFileId) continue;
    out.push(Object.freeze({
      updateId,
      messageId,
      chatId,
      chatType,
      senderId,
      text,
      ...(voiceFileId ? { voiceFileId } : {}),
      ...(voiceMimeType ? { voiceMimeType } : {}),
      ...(voiceFileName ? { voiceFileName } : {}),
    }));
  }
  return Object.freeze(out);
}

export async function downloadTelegramFile(
  baseRaw: string | null | undefined,
  token: string,
  fileId: string,
  proxy: URL | null,
  signal: AbortSignal,
): Promise<Readonly<{ bytes: Buffer; filePath: string }>> {
  const getFileUrl = botApiUrl(baseRaw, token, "getFile");
  const info = await callTelegramJson(
    getFileUrl,
    proxy,
    Buffer.from(JSON.stringify({ file_id: fileId }), "utf8"),
    { "Content-Type": "application/json", Accept: "application/json" },
    signal,
    "POST",
  );
  const filePath = typeof asObj(info.result).file_path === "string" ? String(asObj(info.result).file_path).trim() : "";
  if (!filePath || filePath.includes("..") || filePath.startsWith("/") || /[\s\\#\p{Cc}]/u.test(filePath)) {
    throw new RuntimeError("provider_rejected", "provider_rejected");
  }
  const base = ((baseRaw ?? "").trim() || TELEGRAM_DEFAULT_BASE).replace(/\/+$/, "");
  const dlUrl = endpoint(`${base}/file/bot${encodeURIComponent(token)}/${filePath}`);
  const res = await resourceRequest(dlUrl, proxy, { Accept: "*/*" }, null, signal, "GET");
  try {
    const code = res.statusCode ?? 0;
    if (code === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
    if (code === 401 || code === 403) throw new RuntimeError("unauthorized", "unauthorized");
    if (code < 200 || code >= 300) throw new RuntimeError("provider_rejected", "provider_rejected");
    const bytes = await readBounded(res, MAX_MEDIA_BYTES);
    return Object.freeze({ bytes, filePath });
  } finally {
    res.destroy();
  }
}

export async function sendTelegramText(
  baseRaw: string | null | undefined,
  token: string,
  chatId: string,
  text: string,
  proxy: URL | null,
  signal: AbortSignal,
  _idempotencyKey?: string,
): Promise<Readonly<{ messageId: string | null }>> {
  const url = botApiUrl(baseRaw, token, "sendMessage");
  const parsed = await callTelegramJson(
    url,
    proxy,
    Buffer.from(JSON.stringify({ chat_id: chatId, text }), "utf8"),
    { "Content-Type": "application/json", Accept: "application/json" },
    signal,
    "POST",
  );
  const rawId = asObj(parsed.result).message_id;
  const messageId = typeof rawId === "number" || typeof rawId === "string" ? String(rawId) : null;
  return Object.freeze({ messageId });
}

export async function sendTelegramAudio(
  baseRaw: string | null | undefined,
  token: string,
  chatId: string,
  audioBytes: Buffer,
  mediaType: string,
  proxy: URL | null,
  signal: AbortSignal,
): Promise<void> {
  const isOgg = mediaType.includes("ogg") || mediaType.includes("opus");
  const ext = isOgg ? "ogg" : mediaType.includes("wav") ? "wav" : "mp3";
  const method = isOgg ? "sendVoice" : "sendAudio";
  const field = isOgg ? "voice" : "audio";
  const boundary = `----PiOSTelegram${randomUUID()}`;
  const head =
    `--${boundary}\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n${chatId}\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="pios-reply.${ext}"\r\nContent-Type: ${mediaType}\r\n\r\n`;
  const body = Buffer.concat([Buffer.from(head, "utf8"), audioBytes, Buffer.from(`\r\n--${boundary}--\r\n`, "utf8")]);
  const url = botApiUrl(baseRaw, token, method);
  await callTelegramJson(
    url,
    proxy,
    body,
    { "Content-Type": `multipart/form-data; boundary=${boundary}`, Accept: "application/json" },
    signal,
    "POST",
  );
}

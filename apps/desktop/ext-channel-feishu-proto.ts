import { randomBytes, randomUUID } from "node:crypto";
import { RuntimeError } from "../../packages/runtime/src/index.ts";

const MAX_WS_FRAME_BYTES = 4 * 1024 * 1024;

export type Pbbp2Header = Readonly<{ key: string; value: string }>;

export type Pbbp2Frame = Readonly<{
  seqId: bigint;
  logId: bigint;
  service: number;
  method: number;
  headers: readonly Pbbp2Header[];
  payloadEncoding?: string;
  payloadType?: string;
  payload?: Buffer;
  logIdNew?: string;
}>;

export type FeishuInboundEvent = Readonly<{
  eventId: string;
  messageId: string;
  chatId: string;
  chatType: string;
  senderId: string;
  messageType: string;
  text: string;
  audioFileKey?: string;
}>;

type JsonObj = Record<string, unknown>;

export function asJsonObj(value: unknown): JsonObj {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObj) : {};
}

function encodeVarint(value: bigint): Buffer {
  const bytes: number[] = [];
  let v = value < 0n ? BigInt.asUintN(64, value) : value;
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    bytes.push(b);
  } while (v > 0n);
  return Buffer.from(bytes);
}

function decodeVarint(buf: Buffer, offset: number): { value: bigint; next: number } {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++]!;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result, next: pos };
    shift += 7n;
    if (shift > 63n) throw new Error("varint overflow");
  }
  throw new Error("truncated varint");
}

function encodeBytesField(fieldNum: number, data: Buffer): Buffer {
  const tag = encodeVarint(BigInt((fieldNum << 3) | 2));
  const len = encodeVarint(BigInt(data.byteLength));
  return Buffer.concat([tag, len, data]);
}

function encodeVarintField(fieldNum: number, value: bigint): Buffer {
  return Buffer.concat([encodeVarint(BigInt((fieldNum << 3) | 0)), encodeVarint(value)]);
}

function encodeHeader(h: Pbbp2Header): Buffer {
  const parts: Buffer[] = [];
  if (h.key) parts.push(encodeBytesField(1, Buffer.from(h.key, "utf8")));
  if (h.value) parts.push(encodeBytesField(2, Buffer.from(h.value, "utf8")));
  return Buffer.concat(parts);
}

export function encodePbbp2Frame(frame: Pbbp2Frame): Buffer {
  const parts: Buffer[] = [];
  if (frame.seqId !== 0n) parts.push(encodeVarintField(1, frame.seqId));
  if (frame.logId !== 0n) parts.push(encodeVarintField(2, frame.logId));
  if (frame.service !== 0) parts.push(encodeVarintField(3, BigInt(frame.service)));
  if (frame.method !== 0) parts.push(encodeVarintField(4, BigInt(frame.method)));
  for (const h of frame.headers) parts.push(encodeBytesField(5, encodeHeader(h)));
  if (frame.payloadEncoding) parts.push(encodeBytesField(6, Buffer.from(frame.payloadEncoding, "utf8")));
  if (frame.payloadType) parts.push(encodeBytesField(7, Buffer.from(frame.payloadType, "utf8")));
  if (frame.payload && frame.payload.byteLength > 0) parts.push(encodeBytesField(8, frame.payload));
  if (frame.logIdNew) parts.push(encodeBytesField(9, Buffer.from(frame.logIdNew, "utf8")));
  return Buffer.concat(parts);
}

function skipWireValue(buf: Buffer, wireType: number, pos: number): number {
  if (wireType === 0) return decodeVarint(buf, pos).next;
  if (wireType === 1) return pos + 8;
  if (wireType === 2) {
    const { value, next } = decodeVarint(buf, pos);
    return next + Number(value);
  }
  if (wireType === 5) return pos + 4;
  throw new Error(`unsupported protobuf wire type ${wireType}`);
}

function decodeHeader(buf: Buffer): Pbbp2Header {
  let key = "";
  let value = "";
  let pos = 0;
  while (pos < buf.length) {
    const tag = decodeVarint(buf, pos);
    pos = tag.next;
    const field = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (wire === 2 && (field === 1 || field === 2)) {
      const len = decodeVarint(buf, pos);
      const end = len.next + Number(len.value);
      const str = buf.subarray(len.next, end).toString("utf8");
      if (field === 1) key = str;
      else value = str;
      pos = end;
    } else {
      pos = skipWireValue(buf, wire, pos);
    }
  }
  return Object.freeze({ key, value });
}

export function decodePbbp2Frame(buf: Buffer): Pbbp2Frame {
  let seqId = 0n;
  let logId = 0n;
  let service = 0;
  let method = 0;
  const headers: Pbbp2Header[] = [];
  let payloadEncoding: string | undefined;
  let payloadType: string | undefined;
  let payload: Buffer | undefined;
  let logIdNew: string | undefined;
  let pos = 0;
  while (pos < buf.length) {
    const tag = decodeVarint(buf, pos);
    pos = tag.next;
    const field = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (wire === 0 && (field === 1 || field === 2 || field === 3 || field === 4)) {
      const v = decodeVarint(buf, pos);
      pos = v.next;
      if (field === 1) seqId = v.value;
      else if (field === 2) logId = v.value;
      else if (field === 3) service = Number(BigInt.asIntN(32, v.value));
      else method = Number(BigInt.asIntN(32, v.value));
    } else if (wire === 2 && (field >= 5 && field <= 9)) {
      const len = decodeVarint(buf, pos);
      const end = len.next + Number(len.value);
      if (end > buf.length) throw new Error("truncated protobuf field");
      const slice = buf.subarray(len.next, end);
      pos = end;
      if (field === 5) headers.push(decodeHeader(slice));
      else if (field === 6) payloadEncoding = slice.toString("utf8");
      else if (field === 7) payloadType = slice.toString("utf8");
      else if (field === 8) payload = Buffer.from(slice);
      else if (field === 9) logIdNew = slice.toString("utf8");
    } else {
      pos = skipWireValue(buf, wire, pos);
    }
  }
  return Object.freeze({
    seqId,
    logId,
    service,
    method,
    headers: Object.freeze(headers),
    ...(payloadEncoding !== undefined ? { payloadEncoding } : {}),
    ...(payloadType !== undefined ? { payloadType } : {}),
    ...(payload !== undefined ? { payload } : {}),
    ...(logIdNew !== undefined ? { logIdNew } : {}),
  });
}

export function pbbp2HeaderValue(headers: readonly Pbbp2Header[], key: string): string {
  return headers.find(h => h.key === key)?.value ?? "";
}

export function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const maskKey = randomBytes(4);
  const len = payload.byteLength;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = payload[i]! ^ maskKey[i & 3]!;
  return Buffer.concat([header, maskKey, masked]);
}

export function tryReadWsFrame(buf: Buffer): { opcode: number; fin: boolean; payload: Buffer; consumed: number } | null {
  if (buf.length < 2) return null;
  const b0 = buf[0]!;
  const b1 = buf[1]!;
  const fin = (b0 & 0x80) !== 0;
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let pos = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    pos = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    const big = buf.readBigUInt64BE(2);
    if (big > BigInt(MAX_WS_FRAME_BYTES)) throw new RuntimeError("response_too_large", "provider_rejected");
    len = Number(big);
    pos = 10;
  }
  if (len > MAX_WS_FRAME_BYTES) throw new RuntimeError("response_too_large", "provider_rejected");
  const total = pos + (masked ? 4 : 0) + len;
  if (buf.length < total) return null;
  let payload: Buffer;
  if (masked) {
    const mask = buf.subarray(pos, pos + 4);
    const body = buf.subarray(pos + 4, total);
    payload = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) payload[i] = body[i]! ^ mask[i & 3]!;
  } else {
    payload = Buffer.from(buf.subarray(pos, total));
  }
  return { opcode, fin, payload, consumed: total };
}

export function parseFeishuEvent(rawPayload: Buffer): FeishuInboundEvent | null {
  let root: JsonObj;
  try { root = asJsonObj(JSON.parse(rawPayload.toString("utf8"))); } catch { return null; }
  const header = asJsonObj(root.header);
  if (header.event_type !== "im.message.receive_v1") return null;
  const eventId = typeof header.event_id === "string" ? header.event_id : randomUUID();
  const event = asJsonObj(root.event);
  const message = asJsonObj(event.message);
  const chatType = typeof message.chat_type === "string" ? message.chat_type : "";
  const messageType = typeof message.message_type === "string" ? message.message_type : "";
  const messageId = typeof message.message_id === "string" ? message.message_id : "";
  const chatId = typeof message.chat_id === "string" ? message.chat_id : "";
  const sender = asJsonObj(asJsonObj(event.sender).sender_id);
  const senderId = (typeof sender.open_id === "string" && sender.open_id)
    || (typeof sender.union_id === "string" && sender.union_id)
    || (typeof sender.user_id === "string" && sender.user_id)
    || "";
  if (!senderId || !messageId) return null;
  let contentObj: JsonObj = {};
  if (typeof message.content === "string") {
    try { contentObj = asJsonObj(JSON.parse(message.content)); } catch { contentObj = {}; }
  }
  const rawText = messageType === "text" && typeof contentObj.text === "string" ? contentObj.text : "";
  const text = rawText.trim() ? rawText : "";
  const audioFileKey = messageType === "audio" && typeof contentObj.file_key === "string"
    ? contentObj.file_key.trim()
    : undefined;
  return Object.freeze({
    eventId,
    messageId,
    chatId,
    chatType,
    senderId,
    messageType,
    text,
    ...(audioFileKey ? { audioFileKey } : {}),
  });
}

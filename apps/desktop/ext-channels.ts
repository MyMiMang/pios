import { createHmac, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import { validPort, type ChatApprovalCard, type MessageId } from "../../packages/contracts/src/index.ts";
import type {
  ExtChannelInput, ExtChannelKind, ExtChannelSendResult, ExtChannelView,
  ExtVoiceReplyMode, ExtWeixinQrPollResult, ExtWeixinQrStartResult,
} from "../../packages/contracts/src/phase3.ts";
import { assertWriter, createSecretBox, verifyChain, type Writer } from "../../packages/platform/src/index.ts";
import { endpoint, resourceRequest, RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";
import type { ChatApprovals } from "./chat-approvals.ts";
import { fetchFeishuWsEndpoint, getFeishuTenantToken, sendFeishuAppText } from "./ext-channel-feishu-ws.ts";
import { createExtChannelBridge, type ExtChannelPendingVerification } from "./ext-channel-inbound.ts";
import { TELEGRAM_DEFAULT_BASE } from "./ext-channel-telegram.ts";
import {
  getWeixinUpdates, pollWeixinQrStatus, sendWeixinText, startWeixinQrLogin,
} from "./ext-channel-weixin.ts";
import type { CompanyOrchestrator } from "./orchestrator.ts";
import { sanitizePublicAssistantText } from "./public-projection.ts";
import type { VoiceService } from "./voice.ts";

const MAX_CHANNELS = 32;
const MAX_SEND_CHARS = 4000;
const MAX_REPLY_BYTES = 262_144;
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
const VALID_KINDS = new Set<ExtChannelKind>(["webhook", "feishu", "telegram", "weixin"]);
const VALID_VOICE_MODES = new Set<ExtVoiceReplyMode>(["on_request", "always", "off"]);

type StoredChannel = {
  id: string;
  name: string;
  kind: ExtChannelKind;
  enabled: boolean;
  endpoint: string | null;
  chatId: string | null;
  appId?: string | null;
  accountId?: string | null;
  proxyId: string | null;
  bidirectional?: boolean;
  ownerPeerId?: string | null;
  voiceReplyMode?: ExtVoiceReplyMode;
  lastTestAt: number | null;
  lastTestOk: boolean | null;
  lastError: string | null;
};

export type ExtChannelsDeps = Readonly<{
  store?: CompanyStore;
  orchestrator?: Pick<CompanyOrchestrator, "submitMessage" | "onChatSettled" | "respondApproval"> &
    Partial<Pick<CompanyOrchestrator, "onAnyChatSettled">>;
  approvals?: Pick<ChatApprovals, "list" | "respond">;
  voice?: Pick<VoiceService, "getConfig" | "transcribe" | "speak">;
  replyTimeoutMs?: number;
  maxChunkChars?: number;
}>;

async function drainBounded(res: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of res) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) break;
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function safeErrorLabel(error: unknown): string {
  if (error instanceof RuntimeError) return error.code;
  if (error instanceof CompanyError) return error.code;
  return "unavailable";
}

function cleanOptionalField(value: unknown, maxLen: number, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new CompanyError("bad_request", `Invalid ${label}`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new CompanyError("bad_request", `Invalid ${label}`);
  }
  return trimmed;
}

export function validateWebhookUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\\#\p{Cc}]/u.test(trimmed)) {
    throw new CompanyError("bad_request", "Invalid webhook endpoint");
  }
  const parts = /^https?:\/\/([^/?]+)(\/[^?]*)?(\?.*)?$/i.exec(trimmed);
  if (!parts || parts[1]!.endsWith(":") || parts[1]!.includes("@")) {
    throw new CompanyError("bad_request", "Invalid webhook endpoint");
  }
  const path = (parts[2] ?? "").replace(/%(?:25)*2e/gi, ".").replace(/%(?:25)*(?:2f|5c)/gi, "/");
  if (path.split("/").includes("..")) {
    throw new CompanyError("bad_request", "Invalid webhook endpoint");
  }
  let url: URL;
  try { url = new URL(trimmed); }
  catch { throw new CompanyError("bad_request", "Invalid webhook endpoint"); }
  if (url.hash || url.username || url.password) {
    throw new CompanyError("bad_request", "Invalid webhook endpoint");
  }
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (!validPort(port)) throw new RuntimeError("forbidden_port", "forbidden_port");
  const loopbackHttp = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  if (url.protocol !== "https:" && !loopbackHttp) {
    throw new CompanyError("bad_request", "Invalid webhook endpoint");
  }
  return url;
}

export function createExtChannelsService(writer: Writer, runtime: Runtime, deps: ExtChannelsDeps = {}) {
  const secrets = createSecretBox(writer, "ext-channels");
  let started = false;

  function filePath(): string {
    assertWriter(writer);
    return join(writer.root, "ext-channels.json");
  }

  function loadAll(): StoredChannel[] {
    const path = filePath();
    if (!existsSync(path)) return [];
    verifyChain(path);
    const st = lstatSync(path);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 524_288) {
      throw new CompanyError("integrity_error", "Invalid external channels store");
    }
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(parsed) ? (parsed as StoredChannel[]) : [];
  }

  function saveAll(items: readonly StoredChannel[]): void {
    const path = filePath();
    verifyChain(path);
    if (existsSync(path)) {
      const st = lstatSync(path);
      if (st.isSymbolicLink() || !st.isFile()) throw new CompanyError("integrity_error", "Invalid external channels path");
    }
    const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    verifyChain(tmp);
    writeFileSync(tmp, JSON.stringify(items, null, 2), { mode: 0o600 });
    try { renameSync(tmp, path); }
    catch (error) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw error;
    }
  }

  function toBridgeRecord(item: StoredChannel) {
    return Object.freeze({
      id: item.id,
      name: item.name,
      kind: item.kind,
      enabled: item.enabled,
      endpoint: item.endpoint,
      chatId: item.chatId,
      appId: item.appId ?? null,
      accountId: item.accountId ?? null,
      proxyId: item.proxyId,
      bidirectional: Boolean(item.bidirectional),
      ownerPeerId: item.ownerPeerId ?? null,
      voiceReplyMode: item.voiceReplyMode && VALID_VOICE_MODES.has(item.voiceReplyMode) ? item.voiceReplyMode : "on_request",
    });
  }

  const bridge = createExtChannelBridge({
    writerRoot: writer.root,
    runtime,
    ...(deps.store ? { store: deps.store } : {}),
    ...(deps.orchestrator ? { orchestrator: deps.orchestrator } : {}),
    ...(deps.approvals ? { approvals: deps.approvals } : {}),
    ...(deps.voice ? { voice: deps.voice } : {}),
    ...(deps.replyTimeoutMs !== undefined ? { replyTimeoutMs: deps.replyTimeoutMs } : {}),
    ...(deps.maxChunkChars !== undefined ? { maxChunkChars: deps.maxChunkChars } : {}),
    loadChannels: () => loadAll().map(toBridgeRecord),
    getSecret: (channelId, signal) => secrets.get(channelId, signal),
  });

  function reconcileIfStarted(): void {
    if (started) bridge.reconcile();
  }

  function toView(item: StoredChannel, secretKeys: ReadonlySet<string>): ExtChannelView & Readonly<{
    pendingVerificationCount: number;
    pendingVerifications: readonly ExtChannelPendingVerification[];
  }> {
    const rt = bridge.getStatus(item.id);
    const voiceReplyMode = item.voiceReplyMode && VALID_VOICE_MODES.has(item.voiceReplyMode)
      ? item.voiceReplyMode
      : "on_request";
    return Object.freeze({
      id: item.id,
      name: item.name,
      kind: item.kind,
      enabled: item.enabled,
      endpoint: item.endpoint,
      chatId: item.chatId,
      appId: item.appId ?? null,
      accountId: item.accountId ?? null,
      proxyId: item.proxyId,
      hasSecret: secretKeys.has(item.id),
      bidirectional: Boolean(item.bidirectional),
      ownerPeerId: item.ownerPeerId ?? null,
      voiceReplyMode,
      connectionState: rt.connectionState,
      lastInboundAt: rt.lastInboundAt,
      lastTestAt: item.lastTestAt,
      lastTestOk: item.lastTestOk,
      lastError: rt.lastError ?? item.lastError,
      pendingVerificationCount: rt.pendingVerificationCount,
      pendingVerifications: rt.pendingVerifications,
    });
  }

  async function list(signal?: AbortSignal): Promise<readonly ExtChannelView[]> {
    const items = loadAll();
    const keys = await secrets.keys(signal);
    return Object.freeze(items.map(item => toView(item, keys)));
  }

  async function put(input: ExtChannelInput, signal?: AbortSignal): Promise<ExtChannelView> {
    if (typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 120) {
      throw new CompanyError("bad_request", "Invalid channel name");
    }
    if (!VALID_KINDS.has(input.kind)) {
      throw new CompanyError("bad_request", "Invalid channel kind");
    }
    if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
      throw new CompanyError("bad_request", "Invalid channel enabled flag");
    }
    if (input.bidirectional !== undefined && typeof input.bidirectional !== "boolean") {
      throw new CompanyError("bad_request", "Invalid bidirectional flag");
    }
    const items = loadAll();
    let id = input.id !== undefined ? input.id.trim() : "";
    if (id) {
      if (!ID_RE.test(id)) throw new CompanyError("bad_request", "Invalid channel id");
    } else {
      id = "ch_" + randomBytes(8).toString("hex");
    }
    const idx = items.findIndex(c => c.id === id);
    if (idx < 0 && items.length >= MAX_CHANNELS) throw new CompanyError("conflict", "External channel limit reached");
    const existing = idx >= 0 ? items[idx]! : null;

    const appId = input.appId !== undefined
      ? cleanOptionalField(input.appId, 128, "appId")
      : (existing?.kind === input.kind ? (existing.appId ?? null) : null);
    const accountId = input.accountId !== undefined
      ? cleanOptionalField(input.accountId, 128, "accountId")
      : (existing?.kind === input.kind ? (existing.accountId ?? null) : null);
    const ownerPeerId = input.ownerPeerId !== undefined
      ? cleanOptionalField(input.ownerPeerId, 128, "ownerPeerId")
      : (existing?.kind === input.kind ? (existing.ownerPeerId ?? null) : null);
    const bidirectional = input.bidirectional ?? (existing?.kind === input.kind ? Boolean(existing.bidirectional) : input.kind === "weixin");
    const voiceReplyMode: ExtVoiceReplyMode = input.voiceReplyMode !== undefined
      ? (VALID_VOICE_MODES.has(input.voiceReplyMode) ? input.voiceReplyMode : (() => { throw new CompanyError("bad_request", "Invalid voiceReplyMode"); })())
      : (existing?.voiceReplyMode && VALID_VOICE_MODES.has(existing.voiceReplyMode) ? existing.voiceReplyMode : "on_request");

    let normalizedEndpoint: string | null = null;
    if (input.endpoint !== undefined && input.endpoint !== null && input.endpoint.trim() !== "") {
      if (typeof input.endpoint !== "string") throw new CompanyError("bad_request", "Invalid endpoint");
      const trimmedEp = input.endpoint.trim();
      normalizedEndpoint = (input.kind === "telegram" || input.kind === "weixin" || (input.kind === "feishu" && Boolean(appId)))
        ? endpoint(trimmedEp).href
        : validateWebhookUrl(trimmedEp).href;
    } else if (input.kind === "webhook" || (input.kind === "feishu" && !appId)) {
      throw new CompanyError("bad_request", "Endpoint is required for webhook/feishu");
    }

    let chatId = cleanOptionalField(input.chatId, 128, "chatId");
    if (input.kind === "telegram" && !chatId) {
      if (bidirectional && ownerPeerId) chatId = ownerPeerId;
      else throw new CompanyError("bad_request", "chatId is required for telegram");
    }

    let proxyId: string | null = null;
    if (input.proxyId !== undefined && input.proxyId !== null && input.proxyId !== "") {
      if (typeof input.proxyId !== "string") throw new CompanyError("bad_request", "Invalid proxyId");
      runtime.proxyUrl(input.proxyId);
      proxyId = input.proxyId;
    }

    if (input.clearSecret === true) {
      await secrets.remove(id, signal);
    } else if (input.secret !== undefined) {
      if (typeof input.secret !== "string" || !input.secret.trim() || input.secret.length > 4096 ||
        /[\u0000-\u001f\u007f]/.test(input.secret)) {
        throw new CompanyError("bad_request", "Invalid secret");
      }
      await secrets.set(id, input.secret.trim(), signal);
    }

    const next: StoredChannel = {
      id,
      name: input.name.trim(),
      kind: input.kind,
      enabled: input.enabled ?? existing?.enabled ?? true,
      endpoint: normalizedEndpoint,
      chatId,
      appId,
      accountId,
      proxyId,
      bidirectional: input.kind === "webhook" ? false : bidirectional,
      ownerPeerId,
      voiceReplyMode,
      lastTestAt: existing?.lastTestAt ?? null,
      lastTestOk: existing?.lastTestOk ?? null,
      lastError: existing?.lastError ?? null,
    };
    if (idx >= 0) items[idx] = next;
    else items.unshift(next);
    saveAll(items);
    reconcileIfStarted();
    return toView(next, await secrets.keys(signal));
  }

  async function remove(id: string, signal?: AbortSignal): Promise<Readonly<{ id: string; removed: true }>> {
    if (typeof id !== "string" || !ID_RE.test(id)) throw new CompanyError("bad_request", "Invalid channel id");
    const items = loadAll();
    const next = items.filter(c => c.id !== id);
    if (next.length === items.length) throw new CompanyError("not_found", "Unknown external channel");
    saveAll(next);
    await secrets.remove(id, signal);
    reconcileIfStarted();
    return Object.freeze({ id, removed: true });
  }

  async function deliver(channel: StoredChannel, rawText: string, parentSignal?: AbortSignal, isTest = false): Promise<ExtChannelSendResult> {
    const text = isTest ? rawText : sanitizePublicAssistantText(rawText);
    const stop = parentSignal
      ? AbortSignal.any([parentSignal, AbortSignal.timeout(25_000)])
      : AbortSignal.timeout(25_000);
    const rawProxy = runtime.proxyUrl(channel.proxyId);
    const proxy = rawProxy ? endpoint(rawProxy, true) : null;
    const secret = await secrets.get(channel.id, stop);

    if (channel.kind === "weixin") {
      if (!secret) throw new CompanyError("conflict", "Missing weixin bot token");
      const peer = channel.ownerPeerId?.trim() || channel.chatId?.trim() || "";
      const ctx = peer ? bridge.getWeixinContextToken(channel.id, peer) : "";
      if (isTest && (!peer || !ctx)) {
        const res = await getWeixinUpdates(channel.endpoint, secret, "", proxy, stop, channel.accountId);
        if (res.sessionExpired) throw new RuntimeError("unauthorized", "unauthorized");
        return Object.freeze({ id: channel.id, ok: true, statusCode: 200, detail: "WeChat iLink OK" });
      }
      if (!peer) throw new CompanyError("bad_request", "Missing weixin ownerPeerId");
      await sendWeixinText(channel.endpoint, secret, peer, text, ctx, proxy, stop);
      return Object.freeze({ id: channel.id, ok: true, statusCode: 200, detail: "HTTP 200" });
    }

    if (channel.kind === "feishu" && channel.appId) {
      if (!secret) throw new CompanyError("conflict", "Missing feishu app secret");
      const peer = channel.ownerPeerId?.trim() || channel.chatId?.trim() || "";
      if (isTest && !peer) {
        await getFeishuTenantToken(channel.endpoint, channel.appId, secret, proxy, stop);
        await fetchFeishuWsEndpoint(channel.endpoint, channel.appId, secret, proxy, stop);
        return Object.freeze({ id: channel.id, ok: true, statusCode: 200, detail: "Feishu App WS OK" });
      }
      if (!peer) throw new CompanyError("bad_request", "Missing feishu ownerPeerId or chatId");
      const tok = await getFeishuTenantToken(channel.endpoint, channel.appId, secret, proxy, stop);
      await sendFeishuAppText(channel.endpoint, tok.token, peer, text, proxy, stop);
      return Object.freeze({ id: channel.id, ok: true, statusCode: 200, detail: "HTTP 200" });
    }

    let targetUrl: URL;
    let payload: Record<string, unknown>;
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };

    if (channel.kind === "webhook") {
      if (!channel.endpoint) throw new CompanyError("bad_request", "Missing webhook endpoint");
      targetUrl = validateWebhookUrl(channel.endpoint);
      payload = { event: "pios.message", channelId: channel.id, text, timestamp: Date.now() };
    } else if (channel.kind === "feishu") {
      if (!channel.endpoint) throw new CompanyError("bad_request", "Missing feishu endpoint");
      targetUrl = validateWebhookUrl(channel.endpoint);
      if (secret) {
        const ts = String(Math.floor(Date.now() / 1000));
        const sign = createHmac("sha256", `${ts}\n${secret}`).update("").digest("base64");
        payload = { timestamp: ts, sign, msg_type: "text", content: { text } };
      } else {
        payload = { msg_type: "text", content: { text } };
      }
    } else {
      const targetChat = channel.chatId?.trim() || channel.ownerPeerId?.trim() || "";
      if (!targetChat) throw new CompanyError("bad_request", "Missing telegram chatId");
      if (!secret) throw new CompanyError("conflict", "Missing telegram bot token");
      const base = (channel.endpoint ?? TELEGRAM_DEFAULT_BASE).replace(/\/+$/, "");
      targetUrl = endpoint(`${base}/bot${encodeURIComponent(secret)}/sendMessage`);
      payload = { chat_id: targetChat, text };
    }

    const body = Buffer.from(JSON.stringify(payload), "utf8");
    if (channel.kind === "webhook" && secret) {
      headers["X-PiOS-Signature"] = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
    }

    const res = await resourceRequest(targetUrl, proxy, headers, body, stop, "POST");
    try {
      const code = res.statusCode ?? 0;
      const replyText = await drainBounded(res, MAX_REPLY_BYTES);
      if (code === 407) throw new RuntimeError("proxy_unavailable", "proxy_unavailable");
      if (code === 401 || code === 403) throw new RuntimeError("unauthorized", "unauthorized");
      if (code < 200 || code >= 300) throw new RuntimeError("provider_rejected", "provider_rejected");
      if (channel.kind === "feishu" && replyText.trim()) {
        let parsed: unknown = null;
        try { parsed = JSON.parse(replyText); } catch { /* non-json body */ }
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;
          const badCode = typeof obj.code === "number" && obj.code !== 0;
          const badStatus = typeof obj.StatusCode === "number" && obj.StatusCode !== 0;
          if (badCode || badStatus) throw new RuntimeError("provider_rejected", "provider_rejected");
        }
      } else if (channel.kind === "telegram") {
        let parsed: unknown = null;
        try { parsed = JSON.parse(replyText); } catch { /* invalid json */ }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || (parsed as Record<string, unknown>).ok !== true) {
          throw new RuntimeError("provider_rejected", "provider_rejected");
        }
      }
      return Object.freeze({ id: channel.id, ok: true, statusCode: code, detail: `HTTP ${code}` });
    } finally {
      res.destroy();
    }
  }

  async function testChannel(id: string, signal?: AbortSignal): Promise<ExtChannelView> {
    if (typeof id !== "string" || !ID_RE.test(id)) throw new CompanyError("bad_request", "Invalid channel id");
    const items = loadAll();
    const item = items.find(c => c.id === id);
    if (!item) throw new CompanyError("not_found", "Unknown external channel");
    const at = Date.now();
    try {
      await deliver(item, "PiOS 外部渠道连通性测试", signal, true);
      item.lastTestAt = at;
      item.lastTestOk = true;
      item.lastError = null;
      saveAll(items);
      return toView(item, await secrets.keys(signal));
    } catch (error) {
      item.lastTestAt = at;
      item.lastTestOk = false;
      item.lastError = safeErrorLabel(error);
      saveAll(items);
      throw error;
    }
  }

  async function send(id: string, rawText: string, signal?: AbortSignal): Promise<ExtChannelSendResult> {
    if (typeof id !== "string" || !ID_RE.test(id)) throw new CompanyError("bad_request", "Invalid channel id");
    if (typeof rawText !== "string" || !rawText.trim() || rawText.length > MAX_SEND_CHARS) {
      throw new CompanyError("bad_request", "Invalid message text");
    }
    const items = loadAll();
    const item = items.find(c => c.id === id);
    if (!item) throw new CompanyError("not_found", "Unknown external channel");
    if (!item.enabled) throw new CompanyError("conflict", "External channel is disabled");
    return deliver(item, rawText.trim(), signal, false);
  }

  async function weixinQrStart(
    opts: Readonly<{ endpoint?: string | null; proxyId?: string | null }>,
    signal?: AbortSignal,
  ): Promise<ExtWeixinQrStartResult> {
    const rawProxy = opts.proxyId ? runtime.proxyUrl(opts.proxyId) : null;
    const proxy = rawProxy ? endpoint(rawProxy, true) : null;
    const stop = signal ? AbortSignal.any([signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000);
    return startWeixinQrLogin(opts.endpoint ?? null, proxy, stop);
  }

  async function weixinQrPoll(
    opts: Readonly<{
      qrcode: string;
      channelId?: string | null;
      name?: string | null;
      endpoint?: string | null;
      proxyId?: string | null;
      voiceReplyMode?: ExtVoiceReplyMode | null;
    }>,
    signal?: AbortSignal,
  ): Promise<ExtWeixinQrPollResult> {
    if (typeof opts.qrcode !== "string" || !opts.qrcode.trim() || opts.qrcode.length > 512) {
      throw new CompanyError("bad_request", "Invalid qrcode");
    }
    const rawProxy = opts.proxyId ? runtime.proxyUrl(opts.proxyId) : null;
    const proxy = rawProxy ? endpoint(rawProxy, true) : null;
    const stop = signal ? AbortSignal.any([signal, AbortSignal.timeout(40_000)]) : AbortSignal.timeout(40_000);
    const res = await pollWeixinQrStatus(opts.endpoint ?? null, opts.qrcode.trim(), proxy, stop);
    if (res.status !== "confirmed" || !res.botToken) {
      return Object.freeze({ status: res.status });
    }
    const items = loadAll();
    const existing = opts.channelId ? items.find(c => c.id === opts.channelId) : undefined;
    const saved = await put({
      ...(existing ? { id: existing.id } : {}),
      name: (opts.name?.trim() || existing?.name || "微信 ClawBot").slice(0, 120),
      kind: "weixin",
      enabled: true,
      endpoint: res.baseUrl ?? opts.endpoint ?? existing?.endpoint ?? null,
      accountId: res.botId ?? existing?.accountId ?? null,
      ownerPeerId: res.userId ?? existing?.ownerPeerId ?? null,
      proxyId: opts.proxyId ?? existing?.proxyId ?? null,
      secret: res.botToken,
      bidirectional: true,
      voiceReplyMode: opts.voiceReplyMode ?? existing?.voiceReplyMode ?? "on_request",
    }, signal);
    return Object.freeze({
      status: "confirmed",
      channel: saved,
      botId: res.botId ?? null,
      ownerPeerId: res.userId ?? null,
    });
  }

  function start(): void {
    started = true;
    bridge.reconcile();
  }

  function notifyChatApproval(card: ChatApprovalCard, messageId: MessageId | null): void {
    bridge.notifyChatApproval(card, messageId);
  }

  async function close(): Promise<void> {
    started = false;
    await bridge.close();
  }

  return Object.freeze({
    list,
    put,
    remove,
    test: testChannel,
    send,
    weixinQrStart,
    weixinQrPoll,
    start,
    getStatus: bridge.getStatus,
    recoverPendingPushbacks: bridge.recoverPendingPushbacks,
    notifyChatApproval,
    close,
  });
}
export type ExtChannelsService = ReturnType<typeof createExtChannelsService>;

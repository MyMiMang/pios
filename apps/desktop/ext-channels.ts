import { createHmac, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { CompanyError } from "../../packages/company/src/index.ts";
import { validPort } from "../../packages/contracts/src/index.ts";
import type {
  ExtChannelInput, ExtChannelKind, ExtChannelSendResult, ExtChannelView,
} from "../../packages/contracts/src/phase3.ts";
import { assertWriter, createSecretBox, verifyChain, type Writer } from "../../packages/platform/src/index.ts";
import { endpoint, resourceRequest, RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";

const MAX_CHANNELS = 32;
const MAX_SEND_CHARS = 4000;
const MAX_REPLY_BYTES = 262_144;
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
const TELEGRAM_DEFAULT_BASE = "https://api.telegram.org";

type StoredChannel = {
  id: string;
  name: string;
  kind: ExtChannelKind;
  enabled: boolean;
  endpoint: string | null;
  chatId: string | null;
  proxyId: string | null;
  lastTestAt: number | null;
  lastTestOk: boolean | null;
  lastError: string | null;
};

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

export function createExtChannelsService(writer: Writer, runtime: Runtime) {
  const secrets = createSecretBox(writer, "ext-channels");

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

  function toView(item: StoredChannel, secretKeys: ReadonlySet<string>): ExtChannelView {
    return Object.freeze({
      id: item.id,
      name: item.name,
      kind: item.kind,
      enabled: item.enabled,
      endpoint: item.endpoint,
      chatId: item.chatId,
      proxyId: item.proxyId,
      hasSecret: secretKeys.has(item.id),
      lastTestAt: item.lastTestAt,
      lastTestOk: item.lastTestOk,
      lastError: item.lastError,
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
    if (input.kind !== "webhook" && input.kind !== "feishu" && input.kind !== "telegram") {
      throw new CompanyError("bad_request", "Invalid channel kind");
    }
    if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
      throw new CompanyError("bad_request", "Invalid channel enabled flag");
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

    let normalizedEndpoint: string | null = null;
    if (input.endpoint !== undefined && input.endpoint !== null && input.endpoint.trim() !== "") {
      if (typeof input.endpoint !== "string") throw new CompanyError("bad_request", "Invalid endpoint");
      normalizedEndpoint = input.kind === "telegram"
        ? endpoint(input.endpoint.trim()).href
        : validateWebhookUrl(input.endpoint.trim()).href;
    } else if (input.kind === "webhook" || input.kind === "feishu") {
      throw new CompanyError("bad_request", "Endpoint is required for webhook/feishu");
    }

    let chatId: string | null = null;
    if (input.chatId !== undefined && input.chatId !== null && input.chatId.trim() !== "") {
      if (typeof input.chatId !== "string" || input.chatId.trim().length > 64 || /[\u0000-\u001f\u007f]/.test(input.chatId)) {
        throw new CompanyError("bad_request", "Invalid chatId");
      }
      chatId = input.chatId.trim();
    } else if (input.kind === "telegram") {
      throw new CompanyError("bad_request", "chatId is required for telegram");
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
      proxyId,
      lastTestAt: existing?.lastTestAt ?? null,
      lastTestOk: existing?.lastTestOk ?? null,
      lastError: existing?.lastError ?? null,
    };
    if (idx >= 0) items[idx] = next;
    else items.unshift(next);
    saveAll(items);
    return toView(next, await secrets.keys(signal));
  }

  async function remove(id: string, signal?: AbortSignal): Promise<Readonly<{ id: string; removed: true }>> {
    if (typeof id !== "string" || !ID_RE.test(id)) throw new CompanyError("bad_request", "Invalid channel id");
    const items = loadAll();
    const next = items.filter(c => c.id !== id);
    if (next.length === items.length) throw new CompanyError("not_found", "Unknown external channel");
    saveAll(next);
    await secrets.remove(id, signal);
    return Object.freeze({ id, removed: true });
  }

  async function deliver(channel: StoredChannel, text: string, parentSignal?: AbortSignal): Promise<ExtChannelSendResult> {
    const stop = parentSignal
      ? AbortSignal.any([parentSignal, AbortSignal.timeout(25_000)])
      : AbortSignal.timeout(25_000);
    const rawProxy = runtime.proxyUrl(channel.proxyId);
    const proxy = rawProxy ? endpoint(rawProxy, true) : null;
    const secret = await secrets.get(channel.id, stop);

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
      if (!channel.chatId) throw new CompanyError("bad_request", "Missing telegram chatId");
      if (!secret) throw new CompanyError("conflict", "Missing telegram bot token");
      const base = (channel.endpoint ?? TELEGRAM_DEFAULT_BASE).replace(/\/+$/, "");
      targetUrl = endpoint(`${base}/bot${encodeURIComponent(secret)}/sendMessage`);
      payload = { chat_id: channel.chatId, text };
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
      await deliver(item, "PiOS 外部渠道连通性测试", signal);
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
    return deliver(item, rawText.trim(), signal);
  }

  return Object.freeze({ list, put, remove, test: testChannel, send });
}
export type ExtChannelsService = ReturnType<typeof createExtChannelsService>;

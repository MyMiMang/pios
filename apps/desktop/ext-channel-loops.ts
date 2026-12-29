import type { ExtChannelConnectionState, ExtChannelKind, ExtVoiceReplyMode } from "../../packages/contracts/src/phase3.ts";
import { RuntimeError } from "../../packages/runtime/src/index.ts";
import {
  downloadFeishuMessageAudio, fetchFeishuWsEndpoint, runFeishuWsSession, type FeishuInboundEvent,
} from "./ext-channel-feishu-ws.ts";
import { downloadTelegramFile, getTelegramUpdates } from "./ext-channel-telegram.ts";
import { downloadWeixinVoiceMedia, getWeixinUpdates } from "./ext-channel-weixin.ts";

export type BridgeChannelRecord = Readonly<{
  id: string;
  name: string;
  kind: ExtChannelKind;
  enabled: boolean;
  endpoint: string | null;
  chatId: string | null;
  appId: string | null;
  accountId: string | null;
  proxyId: string | null;
  bidirectional: boolean;
  ownerPeerId: string | null;
  voiceReplyMode: ExtVoiceReplyMode;
}>;

export type MutableChannelStatus = {
  connectionState: ExtChannelConnectionState;
  connectedAt: number | null;
  lastInboundAt: number | null;
  lastError: string | null;
  droppedStrangers: number;
};

export type InboundLoopHost = Readonly<{
  isClosed: () => boolean;
  statusFor: (channelId: string) => MutableChannelStatus;
  proxyFor: (ch: BridgeChannelRecord) => URL | null;
  getSecret: (channelId: string, signal?: AbortSignal) => Promise<string | null>;
  feishuToken: (ch: BridgeChannelRecord, secret: string, signal: AbortSignal) => Promise<string>;
  rememberWeixinContext: (channelId: string, peerId: string, contextToken: string) => void;
  transcribeAudio: (bytes: Buffer, hint: string | undefined, signal: AbortSignal) => Promise<{ ok: true; text: string } | { ok: false; reason: string }>;
  sendTextToPeer: (ch: BridgeChannelRecord, peerId: string, text: string, contextToken: string, signal: AbortSignal) => Promise<void>;
  dispatchAuthorizedInbound: (
    ch: BridgeChannelRecord,
    input: Readonly<{ messageId: string; peerId: string; contextToken: string; text: string }>,
    signal: AbortSignal,
  ) => Promise<void>;
  trackTask: (promise: Promise<void>) => void;
}>;

export function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const onAbort = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    timer.unref();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function isLoopbackEndpoint(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  } catch {
    return false;
  }
}

export function safeErrCode(err: unknown): string {
  if (err instanceof RuntimeError) return err.code;
  if (err && typeof err === "object" && "code" in err && typeof err.code === "string") return err.code;
  return "unavailable";
}

export function resolveOwnerPeerId(ch: BridgeChannelRecord): string {
  const explicit = ch.ownerPeerId?.trim() ?? "";
  if (explicit) return explicit;
  if (ch.kind === "telegram" && ch.chatId && !ch.chatId.trim().startsWith("-")) return ch.chatId.trim();
  return "";
}

export async function runTelegramLoop(host: InboundLoopHost, ch: BridgeChannelRecord, signal: AbortSignal): Promise<void> {
  const st = host.statusFor(ch.id);
  st.connectionState = "connecting";
  st.lastError = null;
  const ownerPeer = resolveOwnerPeerId(ch);
  const loopback = isLoopbackEndpoint(ch.endpoint);
  let offset = 0;
  let backoffMs = loopback ? 100 : 1500;

  while (!host.isClosed() && !signal.aborted) {
    const secret = await host.getSecret(ch.id, signal);
    if (!secret) {
      st.connectionState = "error";
      st.lastError = "missing_secret";
      await sleepAbortable(loopback ? 200 : 5000, signal);
      continue;
    }
    const reqStop = AbortSignal.any([signal, AbortSignal.timeout(loopback ? 8_000 : 35_000)]);
    try {
      const updates = await getTelegramUpdates(ch.endpoint, secret, offset, loopback ? 1 : 25, host.proxyFor(ch), reqStop);
      if (st.connectionState !== "connected") st.connectedAt = Date.now();
      st.connectionState = "connected";
      st.lastError = null;
      backoffMs = loopback ? 100 : 1500;
      for (const msg of updates) {
        offset = Math.max(offset, msg.updateId + 1);
        if (msg.chatType !== "private" || !ownerPeer || msg.senderId !== ownerPeer || msg.chatId !== ownerPeer) {
          st.droppedStrangers += 1;
          continue;
        }
        host.trackTask((async () => {
          try {
            let content = msg.text;
            if (msg.voiceFileId) {
              const file = await downloadTelegramFile(ch.endpoint, secret, msg.voiceFileId, host.proxyFor(ch), signal);
              const tr = await host.transcribeAudio(file.bytes, msg.voiceMimeType ?? file.filePath ?? msg.voiceFileName, signal);
              if (!tr.ok) {
                await host.sendTextToPeer(ch, msg.chatId, `收到语音，但${tr.reason}。`, "", signal);
                return;
              }
              content = content ? `${tr.text}\n${content}` : tr.text;
            }
            await host.dispatchAuthorizedInbound(ch, { messageId: msg.messageId, peerId: msg.chatId, contextToken: "", text: content }, signal);
          } catch { /* isolated per message */ }
        })());
      }
      if (loopback && updates.length === 0) await sleepAbortable(60, signal);
    } catch (err) {
      if (signal.aborted || host.isClosed()) break;
      st.connectionState = "error";
      st.lastError = safeErrCode(err);
      await sleepAbortable(backoffMs, signal);
      backoffMs = Math.min(backoffMs * 2, loopback ? 1000 : 30_000);
    }
  }
}

export async function runWeixinLoop(host: InboundLoopHost, ch: BridgeChannelRecord, signal: AbortSignal): Promise<void> {
  const st = host.statusFor(ch.id);
  st.connectionState = "connecting";
  st.lastError = null;
  const ownerPeer = resolveOwnerPeerId(ch);
  const loopback = isLoopbackEndpoint(ch.endpoint);
  let cursor = "";
  let backoffMs = loopback ? 100 : 1500;

  while (!host.isClosed() && !signal.aborted) {
    const secret = await host.getSecret(ch.id, signal);
    if (!secret) {
      st.connectionState = "error";
      st.lastError = "missing_secret";
      await sleepAbortable(loopback ? 200 : 5000, signal);
      continue;
    }
    const reqStop = AbortSignal.any([signal, AbortSignal.timeout(loopback ? 8_000 : 42_000)]);
    try {
      const res = await getWeixinUpdates(ch.endpoint, secret, cursor, host.proxyFor(ch), reqStop, ch.accountId);
      if (res.sessionExpired) {
        st.connectionState = "session_expired";
        st.lastError = "session_expired";
        return;
      }
      cursor = res.nextCursor;
      if (st.connectionState !== "connected") st.connectedAt = Date.now();
      st.connectionState = "connected";
      st.lastError = null;
      backoffMs = loopback ? 100 : 1500;

      for (const msg of res.messages) {
        if (msg.contextToken) host.rememberWeixinContext(ch.id, msg.fromUserId, msg.contextToken);
        if (!ownerPeer || msg.fromUserId !== ownerPeer) {
          st.droppedStrangers += 1;
          continue;
        }
        host.trackTask((async () => {
          try {
            let content = msg.text;
            if (!content && msg.voiceText) {
              content = msg.voiceText;
            } else if (!content && msg.voiceMedia) {
              const audio = await downloadWeixinVoiceMedia(ch.endpoint, msg.voiceMedia, host.proxyFor(ch), signal);
              const tr = await host.transcribeAudio(audio, undefined, signal);
              if (!tr.ok) {
                await host.sendTextToPeer(ch, msg.fromUserId, `收到微信语音，但${tr.reason}。`, msg.contextToken, signal);
                return;
              }
              content = tr.text;
            }
            await host.dispatchAuthorizedInbound(
              ch,
              { messageId: msg.messageId, peerId: msg.fromUserId, contextToken: msg.contextToken, text: content },
              signal,
            );
          } catch { /* isolated per message */ }
        })());
      }
      if (loopback && res.messages.length === 0) await sleepAbortable(60, signal);
    } catch (err) {
      if (signal.aborted || host.isClosed()) break;
      st.connectionState = "error";
      st.lastError = safeErrCode(err);
      await sleepAbortable(backoffMs, signal);
      backoffMs = Math.min(backoffMs * 2, loopback ? 1000 : 30_000);
    }
  }
}

export async function runFeishuLoop(host: InboundLoopHost, ch: BridgeChannelRecord, signal: AbortSignal): Promise<void> {
  const st = host.statusFor(ch.id);
  st.connectionState = "connecting";
  st.lastError = null;
  const ownerPeer = resolveOwnerPeerId(ch);
  const loopback = isLoopbackEndpoint(ch.endpoint);
  let backoffMs = loopback ? 120 : 2000;

  while (!host.isClosed() && !signal.aborted) {
    const secret = await host.getSecret(ch.id, signal);
    if (!secret || !ch.appId) {
      st.connectionState = "error";
      st.lastError = "missing_credentials";
      await sleepAbortable(loopback ? 200 : 5000, signal);
      continue;
    }
    const proxy = host.proxyFor(ch);
    const handleEvent = (ev: FeishuInboundEvent) => {
      if (ev.chatType !== "p2p" || !ownerPeer || ev.senderId !== ownerPeer) {
        st.droppedStrangers += 1;
        return;
      }
      host.trackTask((async () => {
        try {
          let content = ev.text;
          if (!content && ev.audioFileKey) {
            const token = await host.feishuToken(ch, secret, signal);
            const audio = await downloadFeishuMessageAudio(ch.endpoint, token, ev.messageId, ev.audioFileKey, proxy, signal);
            const tr = await host.transcribeAudio(audio, undefined, signal);
            if (!tr.ok) {
              await host.sendTextToPeer(ch, ev.senderId, `收到飞书语音，但${tr.reason}。`, "", signal);
              return;
            }
            content = tr.text;
          }
          await host.dispatchAuthorizedInbound(
            ch,
            { messageId: ev.messageId, peerId: ev.senderId, contextToken: "", text: content },
            signal,
          );
        } catch { /* isolated per event */ }
      })());
    };

    try {
      const epStop = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      const wsInfo = await fetchFeishuWsEndpoint(ch.endpoint, ch.appId, secret, proxy, epStop);
      await runFeishuWsSession(wsInfo.url, proxy, wsInfo.pingIntervalSec, signal, {
        onOpen: () => {
          st.connectionState = "connected";
          st.connectedAt = Date.now();
          st.lastError = null;
          backoffMs = loopback ? 120 : 2000;
        },
        onEvent: handleEvent,
      });
      if (!signal.aborted && !host.isClosed()) {
        st.connectionState = "connecting";
        await sleepAbortable(backoffMs, signal);
      }
    } catch (err) {
      if (signal.aborted || host.isClosed()) break;
      st.connectionState = "error";
      st.lastError = safeErrCode(err);
      await sleepAbortable(backoffMs, signal);
      backoffMs = Math.min(backoffMs * 2, loopback ? 1000 : 30_000);
    }
  }
}

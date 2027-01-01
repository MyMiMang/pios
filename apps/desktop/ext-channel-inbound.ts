import type { CompanyStore } from "../../packages/company/src/index.ts";
import type { ApprovalId, ChatApprovalCard, MessageId } from "../../packages/contracts/src/index.ts";
import type { ExtChannelConnectionState } from "../../packages/contracts/src/phase3.ts";
import { endpoint, RuntimeError, type Runtime } from "../../packages/runtime/src/index.ts";
import type { ChatApprovals } from "./chat-approvals.ts";
import {
  claimInboundOrigin, createExtChannelPushbackCoordinator, extChannelOriginKey,
  hasLinkedBrainMessage, linkInboundOrigin, listPendingVerifications,
  type ExtChannelPendingVerification,
} from "./ext-channel-delivery.ts";
import { getFeishuTenantToken, sendFeishuAppAudio, sendFeishuAppText } from "./ext-channel-feishu-ws.ts";
import {
  resolveOwnerPeerId, runFeishuLoop, runTelegramLoop, runWeixinLoop, safeErrCode,
  type BridgeChannelRecord, type InboundLoopHost, type MutableChannelStatus,
} from "./ext-channel-loops.ts";
import { sendTelegramAudio, sendTelegramText } from "./ext-channel-telegram.ts";
import {
  approvalShortCode, guessAudioMediaType, matchesApprovalCode, parseOwnerApprovalReply,
  sanitizeTextForSpeech, splitChannelText, tryConvertToWavMacos, wantsVoiceReply,
} from "./ext-channel-voice-policy.ts";
import { sendWeixinAudio, sendWeixinText } from "./ext-channel-weixin.ts";
import type { ChatSettledEvent, CompanyOrchestrator } from "./orchestrator.ts";
import { sanitizePublicAssistantText } from "./public-projection.ts";
import type { VoiceService } from "./voice.ts";

export type { BridgeChannelRecord, ExtChannelPendingVerification };

export type ExtChannelRuntimeSnapshot = Readonly<{
  connectionState: ExtChannelConnectionState;
  connectedAt: number | null;
  lastInboundAt: number | null;
  lastError: string | null;
  droppedStrangers: number;
  pendingVerificationCount: number;
  pendingVerifications: readonly ExtChannelPendingVerification[];
}>;

export type ExtChannelBridgeDeps = Readonly<{
  writerRoot: string;
  runtime: Runtime;
  store?: CompanyStore;
  orchestrator?: Pick<CompanyOrchestrator, "submitMessage" | "onChatSettled" | "respondApproval"> &
    Partial<Pick<CompanyOrchestrator, "onAnyChatSettled">>;
  approvals?: Pick<ChatApprovals, "list" | "respond">;
  voice?: Pick<VoiceService, "getConfig" | "transcribe" | "speak">;
  loadChannels: () => readonly BridgeChannelRecord[];
  getSecret: (channelId: string, signal?: AbortSignal) => Promise<string | null>;
  replyTimeoutMs?: number;
  maxChunkChars?: number;
}>;

type ActiveRunner = {
  key: string;
  abort: AbortController;
  done: Promise<void>;
};

type FeishuTokenCache = { token: string; expiresAt: number };

const REPLY_TIMEOUT_MS = 5 * 60 * 1000;

function runnerFingerprint(ch: BridgeChannelRecord): string {
  return JSON.stringify([
    ch.kind, ch.enabled, ch.bidirectional, ch.endpoint, ch.chatId,
    ch.appId, ch.accountId, ch.proxyId, ch.ownerPeerId, ch.voiceReplyMode,
  ]);
}

function formatApprovalAlert(id: string, summary: string): string {
  const shortId = approvalShortCode(id);
  const cleanSummary = summary.replace(/[\r\n]+/g, " ").trim().slice(0, 180) || "高风险操作";
  return `【需要你的确认】${cleanSummary}\n审批编号：${shortId}\n回复「确认 ${shortId}」同意，或「拒绝 ${shortId}」拒绝（也可回桌面端操作）。`;
}

export function createExtChannelBridge(deps: ExtChannelBridgeDeps) {
  let closed = false;
  const masterAbort = new AbortController();
  const runners = new Map<string, ActiveRunner>();
  const statuses = new Map<string, MutableChannelStatus>();
  const weixinContexts = new Map<string, string>();
  const feishuTokens = new Map<string, FeishuTokenCache>();
  const inflight = new Set<Promise<void>>();
  const activeRouteByMessage = new Map<MessageId, { channelId: string; peerId: string; contextToken: string }>();
  const pushedApprovalIds = new Set<string>();
  const inFlightOrigins = new Set<string>();
  const replyTimeoutMs = deps.replyTimeoutMs ?? REPLY_TIMEOUT_MS;
  const maxChunkChars = deps.maxChunkChars ?? 3500;

  function statusFor(channelId: string): MutableChannelStatus {
    let cur = statuses.get(channelId);
    if (!cur) {
      cur = { connectionState: "off", connectedAt: null, lastInboundAt: null, lastError: null, droppedStrangers: 0 };
      statuses.set(channelId, cur);
    }
    return cur;
  }

  function proxyFor(ch: BridgeChannelRecord): URL | null {
    const raw = deps.runtime.proxyUrl(ch.proxyId);
    return raw ? endpoint(raw, true) : null;
  }

  async function feishuToken(ch: BridgeChannelRecord, secret: string, signal: AbortSignal): Promise<string> {
    if (!ch.appId) throw new RuntimeError("bad_request", "bad_request");
    const cached = feishuTokens.get(ch.id);
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
    const res = await getFeishuTenantToken(ch.endpoint, ch.appId, secret, proxyFor(ch), signal);
    feishuTokens.set(ch.id, { token: res.token, expiresAt: Date.now() + Math.max(60, res.expireSec - 300) * 1000 });
    return res.token;
  }

  async function prepareTextSender(
    ch: BridgeChannelRecord,
    peerId: string,
    contextToken: string,
    signal: AbortSignal,
  ): Promise<(part: string, idempotencyKey: string, sig: AbortSignal) => Promise<Readonly<{ messageId: string | null }>>> {
    const secret = await deps.getSecret(ch.id, signal);
    if (!secret) throw new RuntimeError("unauthorized", "unauthorized");
    const proxy = proxyFor(ch);
    if (ch.kind === "telegram") {
      return (part, key, sig) => sendTelegramText(ch.endpoint, secret, peerId, part, proxy, sig, key);
    }
    if (ch.kind === "weixin") {
      const ctx = contextToken || weixinContexts.get(`${ch.id}:${peerId}`) || "";
      return (part, key, sig) => sendWeixinText(ch.endpoint, secret, peerId, part, ctx, proxy, sig, key);
    }
    if (ch.kind === "feishu" && ch.appId) {
      const token = await feishuToken(ch, secret, signal);
      return (part, key, sig) => sendFeishuAppText(ch.endpoint, token, peerId, part, proxy, sig, key);
    }
    throw new RuntimeError("bad_request", "bad_request");
  }

  async function sendTextToPeer(
    ch: BridgeChannelRecord,
    peerId: string,
    text: string,
    contextToken: string,
    signal: AbortSignal,
  ): Promise<void> {
    const safeText = sanitizePublicAssistantText(text);
    const chunks = splitChannelText(safeText, maxChunkChars);
    if (!chunks.length) return;
    const sendPart = await prepareTextSender(ch, peerId, contextToken, signal);
    for (const part of chunks) {
      await sendPart(part, "", signal);
    }
  }

  async function sendAudioToPeer(
    ch: BridgeChannelRecord,
    peerId: string,
    audioBytes: Buffer,
    mediaType: string,
    contextToken: string,
    signal: AbortSignal,
  ): Promise<void> {
    const secret = await deps.getSecret(ch.id, signal);
    if (!secret) throw new RuntimeError("unauthorized", "unauthorized");
    const proxy = proxyFor(ch);
    const ext = mediaType.includes("wav") ? "wav" : mediaType.includes("ogg") ? "ogg" : "mp3";
    const fileName = `pios-reply.${ext}`;
    if (ch.kind === "telegram") {
      await sendTelegramAudio(ch.endpoint, secret, peerId, audioBytes, mediaType, proxy, signal);
    } else if (ch.kind === "weixin") {
      const ctx = contextToken || weixinContexts.get(`${ch.id}:${peerId}`) || "";
      await sendWeixinAudio(ch.endpoint, secret, peerId, audioBytes, fileName, ctx, proxy, signal);
    } else if (ch.kind === "feishu" && ch.appId) {
      const token = await feishuToken(ch, secret, signal);
      await sendFeishuAppAudio(ch.endpoint, token, peerId, audioBytes, fileName, proxy, signal);
    }
  }

  async function transcribeAudio(
    bytes: Buffer,
    hint: string | undefined,
    signal: AbortSignal,
  ): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
    if (!deps.voice) return { ok: false, reason: "语音服务未就绪" };
    const cfg = await deps.voice.getConfig(signal);
    if (!cfg.enabled || cfg.sttMode === "off") return { ok: false, reason: "语音识别未开启" };
    if (cfg.sttMode === "local_streaming") return { ok: false, reason: "当前为本机流式识别，请改用本地高精度或云端语音识别" };
    let mediaType = guessAudioMediaType(hint, bytes);
    let payload = bytes;
    if (cfg.sttMode === "local_onnx" && mediaType !== "audio/wav") {
      const converted = await tryConvertToWavMacos(deps.writerRoot, bytes, mediaType, signal);
      if (converted) {
        payload = converted;
        mediaType = "audio/wav";
      } else {
        return { ok: false, reason: `本地识别暂不支持 ${mediaType}，请切换云端识别接口或改发文字` };
      }
    }
    try {
      const res = await deps.voice.transcribe(payload.toString("base64"), mediaType, signal);
      const text = res.text.trim();
      return text ? { ok: true, text } : { ok: false, reason: "未识别到有效语音内容" };
    } catch (err) {
      return { ok: false, reason: `识别失败（${safeErrCode(err)}）` };
    }
  }

  function handleApprovalCommand(shortId: string, decision: "approve" | "reject", note?: string): string {
    const matches: Array<
      | { kind: "chat"; id: string }
      | { kind: "mission"; id: ApprovalId; epoch: number; targetRev: number; actionDigest: string }
    > = [];
    for (const card of deps.approvals?.list() ?? []) {
      if (card.state === "pending" && matchesApprovalCode(card.id, shortId)) {
        matches.push({ kind: "chat", id: card.id });
      }
    }
    try {
      const snap = deps.store?.getConsoleSnapshot();
      for (const card of snap?.waiting ?? []) {
        if (card.state === "pending" && matchesApprovalCode(card.id, shortId)) {
          matches.push({
            kind: "mission",
            id: card.id,
            epoch: card.missionEpoch,
            targetRev: card.targetRev,
            actionDigest: card.actionDigest,
          });
        }
      }
    } catch { /* company not initialized */ }

    if (matches.length === 0) return `未找到编号为 ${shortId} 的待处理审批（可能已处理或已过期）。`;
    if (matches.length > 1) return `匹配到多个待处理审批，请提供更长的编号前缀。`;
    const chosen = matches[0]!;
    if (chosen.kind === "chat") {
      deps.approvals?.respond(chosen.id, decision === "approve" ? "approved" : "denied", note);
    } else {
      deps.orchestrator?.respondApproval({
        id: chosen.id,
        expectedEpoch: chosen.epoch,
        targetRev: chosen.targetRev,
        actionDigest: chosen.actionDigest,
        decision,
        ...(note ? { note } : {}),
      });
    }
    return `已${decision === "approve" ? "确认" : "拒绝"}审批 ${approvalShortCode(chosen.id)}。`;
  }

  async function waitForReply(messageId: MessageId, signal: AbortSignal): Promise<ChatSettledEvent> {
    try {
      const existing = deps.store?.getMessageResult(messageId).outputs.at(-1)?.text;
      if (existing !== undefined) {
        return Object.freeze({ messageId, status: "ok", text: sanitizePublicAssistantText(existing), error: null });
      }
    } catch { /* wait on settled */ }
    if (!deps.orchestrator) {
      return Object.freeze({ messageId, status: "error", text: null, error: "orchestrator_unavailable" });
    }
    return new Promise<ChatSettledEvent>(resolve => {
      let done = false;
      let unsub: (() => void) | null = null;
      const finish = (ev: ChatSettledEvent) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        unsub?.();
        resolve(ev);
      };
      const onAbort = () => finish(Object.freeze({ messageId, status: "error", text: null, error: "cancelled" }));
      const timer = setTimeout(
        () => finish(Object.freeze({ messageId, status: "error", text: null, error: "timeout" })),
        replyTimeoutMs,
      );
      timer.unref();
      signal.addEventListener("abort", onAbort, { once: true });
      unsub = deps.orchestrator!.onChatSettled(messageId, finish);
      try {
        const raced = deps.store?.getMessageResult(messageId).outputs.at(-1)?.text;
        if (raced !== undefined) {
          finish(Object.freeze({ messageId, status: "ok", text: sanitizePublicAssistantText(raced), error: null }));
        }
      } catch { /* ignore */ }
    });
  }

  const pushbacks = createExtChannelPushbackCoordinator({
    isClosed: () => closed,
    ...(deps.store ? { store: deps.store } : {}),
    loadChannels: deps.loadChannels,
    getWeixinContext: (channelId, peerId) => weixinContexts.get(`${channelId}:${peerId}`) ?? "",
    prepareTextSender,
    maxChunkChars,
    masterSignal: masterAbort.signal,
    trackTask,
  });

  async function dispatchAuthorizedInbound(
    ch: BridgeChannelRecord,
    input: Readonly<{ messageId: string; peerId: string; contextToken: string; text: string }>,
    signal: AbortSignal,
  ): Promise<void> {
    statusFor(ch.id).lastInboundAt = Date.now();
    const trimmedText = input.text.trim();
    if (!trimmedText) return;
    const rawText = input.text;

    const approvalCmd = parseOwnerApprovalReply(trimmedText);
    if (approvalCmd) {
      let feedback: string;
      try { feedback = handleApprovalCommand(approvalCmd.shortId, approvalCmd.decision, approvalCmd.note); }
      catch (err) { feedback = `处理审批失败（${safeErrCode(err)}）。`; }
      await sendTextToPeer(ch, input.peerId, feedback, input.contextToken, signal);
      return;
    }

    if (!deps.store || !deps.orchestrator) {
      await sendTextToPeer(ch, input.peerId, "派司服务暂未就绪，请稍后再试。", input.contextToken, signal);
      return;
    }
    try { deps.store.getCompany(); }
    catch {
      await sendTextToPeer(ch, input.peerId, "派司尚未完成初始化，请先在桌面端完成初始配置。", input.contextToken, signal);
      return;
    }

    const dedupKey = `${extChannelOriginKey(ch)}\0${input.peerId}\0${input.messageId}`;
    if (inFlightOrigins.has(dedupKey)) return;
    inFlightOrigins.add(dedupKey);
    try {
      const claimed = claimInboundOrigin(deps.store, ch, { ...input, text: rawText });
      if (claimed.duplicate) return;

      const submitted = deps.orchestrator.submitMessage({
        clientId: `ext-${ch.id}-${input.messageId}`.slice(0, 120),
        content: rawText,
      });
      linkInboundOrigin(deps.store, claimed.origin.id, submitted.id);
      activeRouteByMessage.set(submitted.id, { channelId: ch.id, peerId: input.peerId, contextToken: input.contextToken });
      let settled: ChatSettledEvent;
      try {
        settled = await waitForReply(submitted.id, signal);
      } finally {
        activeRouteByMessage.delete(submitted.id);
      }
      if (closed || signal.aborted) return;

      if (settled.status === "error" && settled.error === "timeout") {
        // Never mark a timed-out turn as delivered; if escalated, deep pushback handles final delivery.
        if (hasLinkedBrainMessage(deps.store, claimed.origin.id)) return;
        return;
      }

      const rawReplyText = settled.status === "ok"
        ? (settled.text ?? "")
        : `处理未能完成（${settled.error ?? "unavailable"}）。`;
      const delivery = await pushbacks.deliverTrackedReply(
        claimed.origin,
        submitted.id,
        "fast",
        ch,
        input.peerId,
        input.contextToken,
        rawReplyText,
        signal,
      );

      if (settled.status !== "ok" || delivery.status !== "confirmed" || !wantsVoiceReply(trimmedText, ch.voiceReplyMode)) return;
      if (!deps.voice) return;
      try {
        const vcfg = await deps.voice.getConfig(signal);
        const exportable = vcfg.enabled && (vcfg.ttsMode === "local_onnx" || vcfg.ttsMode === "openai_compat");
        if (!exportable) {
          await sendTextToPeer(
            ch,
            input.peerId,
            "（当前未启用可导出音频的本地神经语音或云端 TTS，已先用文字回复。）",
            input.contextToken,
            signal,
          );
          return;
        }
        const speechText = sanitizeTextForSpeech(sanitizePublicAssistantText(rawReplyText));
        if (!speechText) return;
        const spoken = await deps.voice.speak(speechText, signal);
        if (spoken.audioBase64) {
          const audioBuf = Buffer.from(spoken.audioBase64, "base64");
          await sendAudioToPeer(ch, input.peerId, audioBuf, spoken.mediaType ?? "audio/mpeg", input.contextToken, signal);
        }
      } catch {
        // Text reply was already delivered; never fail the turn if optional TTS synthesis fails.
      }
    } finally {
      inFlightOrigins.delete(dedupKey);
    }
  }

  function trackTask(promise: Promise<void>): void {
    inflight.add(promise);
    void promise.finally(() => { inflight.delete(promise); });
  }

  const loopHost: InboundLoopHost = {
    isClosed: () => closed,
    statusFor,
    proxyFor,
    getSecret: deps.getSecret,
    feishuToken,
    rememberWeixinContext: (channelId, peerId, contextToken) => {
      weixinContexts.set(`${channelId}:${peerId}`, contextToken);
    },
    transcribeAudio,
    sendTextToPeer,
    dispatchAuthorizedInbound,
    trackTask,
  };

  function shouldRun(ch: BridgeChannelRecord): boolean {
    if (!ch.enabled || !ch.bidirectional) return false;
    if (ch.kind === "telegram" || ch.kind === "weixin") return true;
    if (ch.kind === "feishu" && Boolean(ch.appId)) return true;
    return false;
  }

  function reconcile(): void {
    if (closed) return;
    let channels: readonly BridgeChannelRecord[];
    try { channels = deps.loadChannels(); } catch { return; }
    const desired = new Map<string, BridgeChannelRecord>();
    for (const ch of channels) {
      if (shouldRun(ch)) desired.set(ch.id, ch);
      else {
        const st = statuses.get(ch.id);
        if (st) { st.connectionState = "off"; st.lastError = null; }
      }
    }
    for (const [id, runner] of runners) {
      const next = desired.get(id);
      if (!next || runnerFingerprint(next) !== runner.key) {
        runner.abort.abort();
        runners.delete(id);
        feishuTokens.delete(id);
      }
    }
    for (const [id, ch] of desired) {
      if (runners.has(id)) continue;
      const abort = new AbortController();
      const onMaster = () => abort.abort();
      masterAbort.signal.addEventListener("abort", onMaster, { once: true });
      const loopPromise = (ch.kind === "telegram"
        ? runTelegramLoop(loopHost, ch, abort.signal)
        : ch.kind === "weixin"
          ? runWeixinLoop(loopHost, ch, abort.signal)
          : runFeishuLoop(loopHost, ch, abort.signal))
        .catch(() => { /* tracked via status */ })
        .finally(() => { masterAbort.signal.removeEventListener("abort", onMaster); });
      runners.set(id, { key: runnerFingerprint(ch), abort, done: loopPromise });
    }
    if (deps.store && desired.size > 0) trackTask(pushbacks.recoverPendingPushbacks());
  }

  function notifyChatApproval(card: ChatApprovalCard, messageId: MessageId | null): void {
    if (closed || card.state !== "pending" || pushedApprovalIds.has(card.id)) return;
    const targetRoute = messageId ? activeRouteByMessage.get(messageId) : undefined;
    const channels = deps.loadChannels();
    const targets: Array<{ ch: BridgeChannelRecord; peerId: string; ctx: string }> = [];
    if (targetRoute) {
      const ch = channels.find(c => c.id === targetRoute.channelId);
      if (ch) targets.push({ ch, peerId: targetRoute.peerId, ctx: targetRoute.contextToken });
    } else {
      for (const ch of channels) {
        if (!shouldRun(ch)) continue;
        const peerId = resolveOwnerPeerId(ch);
        if (peerId) targets.push({ ch, peerId, ctx: weixinContexts.get(`${ch.id}:${peerId}`) ?? "" });
      }
    }
    if (!targets.length) return;
    pushedApprovalIds.add(card.id);
    const alertText = formatApprovalAlert(card.id, `${card.tool}：${card.summary}`);
    for (const t of targets) {
      trackTask(sendTextToPeer(t.ch, t.peerId, alertText, t.ctx, masterAbort.signal).catch(() => {}));
    }
  }

  const stopCommitWatch = deps.store?.onCommit(() => {
    if (closed || runners.size === 0) return;
    try {
      const snap = deps.store!.getConsoleSnapshot();
      const activeChannels = deps.loadChannels().filter(shouldRun);
      if (!activeChannels.length) return;
      for (const card of snap.waiting) {
        if (card.state !== "pending" || pushedApprovalIds.has(card.id)) continue;
        pushedApprovalIds.add(card.id);
        const alertText = formatApprovalAlert(card.id, card.action);
        for (const ch of activeChannels) {
          const peerId = resolveOwnerPeerId(ch);
          if (!peerId) continue;
          const ctx = weixinContexts.get(`${ch.id}:${peerId}`) ?? "";
          trackTask(sendTextToPeer(ch, peerId, alertText, ctx, masterAbort.signal).catch(() => {}));
        }
      }
    } catch { /* ignore */ }
  });

  const stopAnyChatSettled = deps.orchestrator?.onAnyChatSettled?.(pushbacks.handleAnyChatSettled);

  function getStatus(channelId: string): ExtChannelRuntimeSnapshot {
    const pendingVerifications = listPendingVerifications(deps.store, channelId);
    const st = statuses.get(channelId);
    if (!st) {
      return Object.freeze({
        connectionState: "off", connectedAt: null, lastInboundAt: null, lastError: null, droppedStrangers: 0,
        pendingVerificationCount: pendingVerifications.length, pendingVerifications,
      });
    }
    return Object.freeze({
      ...st,
      pendingVerificationCount: pendingVerifications.length,
      pendingVerifications,
    });
  }

  function getWeixinContextToken(channelId: string, peerId: string): string {
    return weixinContexts.get(`${channelId}:${peerId}`) ?? "";
  }

  async function close(): Promise<void> {
    closed = true;
    stopCommitWatch?.();
    stopAnyChatSettled?.();
    masterAbort.abort();
    const pendingRunners = [...runners.values()];
    runners.clear();
    for (const r of pendingRunners) r.abort.abort();
    await Promise.allSettled([...pendingRunners.map(r => r.done), ...inflight]);
    feishuTokens.clear();
    activeRouteByMessage.clear();
    inFlightOrigins.clear();
    pushbacks.clear();
  }

  return Object.freeze({
    reconcile,
    recoverPendingPushbacks: pushbacks.recoverPendingPushbacks,
    getStatus,
    getWeixinContextToken,
    notifyChatApproval,
    close,
  });
}

export type ExtChannelBridge = ReturnType<typeof createExtChannelBridge>;

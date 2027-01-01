import { createHash } from "node:crypto";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { EffectReceiptRecord, MessageId, OriginRecord } from "../../packages/contracts/src/index.ts";
import type { ExtChannelKind } from "../../packages/contracts/src/phase3.ts";
import type { BridgeChannelRecord } from "./ext-channel-loops.ts";
import type { AnyChatSettledEvent } from "./orchestrator.ts";
import { splitChannelText } from "./ext-channel-voice-policy.ts";
import { sanitizePublicAssistantText } from "./public-projection.ts";

export type ExtReplyPhase = "fast" | "deep";

export type ExtOriginMeta = Readonly<{
  v: 1;
  channelId: string;
  kind: ExtChannelKind;
  peerId: string;
  contextToken?: string;
}>;

export type ExtChannelPendingVerification = Readonly<{
  actionKey: string;
  targetId: string;
  state: "unknown";
  updatedAt: number;
  blockedPlannedCount: number;
}>;

export type ChunkDeliveryResult = Readonly<{
  status: "confirmed" | "unknown" | "empty";
  confirmedParts: number;
  totalParts: number;
  failedPartIndex?: number;
  actionKeys: readonly string[];
}>;

export type PendingDeepBrainPushback = Readonly<{
  origin: OriginRecord;
  meta: ExtOriginMeta;
  messageId: MessageId;
  text: string;
}>;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export function extChannelOriginKey(ch: Pick<BridgeChannelRecord, "id" | "kind">): string {
  return `ext:${ch.kind}:${ch.id}`;
}

export function extChannelTargetId(channelId: string): string {
  return `ext:${channelId}`;
}

export function buildChunkActionKey(
  originId: string,
  messageId: MessageId,
  phase: ExtReplyPhase,
  partIndex: number,
): string {
  return `ext-reply:${originId}:${messageId}:${phase}:p${partIndex}`;
}

export function buildPhaseActionPrefix(
  originId: string,
  messageId: MessageId,
  phase: ExtReplyPhase,
): string {
  return `ext-reply:${originId}:${messageId}:${phase}:`;
}

export function buildChunkIdempotencyKey(actionKey: string): string {
  return `pios-${sha256(actionKey).slice(0, 32)}`;
}

export function encodeExtOriginMeta(meta: ExtOriginMeta): string {
  return JSON.stringify({
    v: 1,
    channelId: meta.channelId,
    kind: meta.kind,
    peerId: meta.peerId,
    ...(meta.contextToken ? { contextToken: meta.contextToken } : {}),
  });
}

export function parseExtOriginMeta(rawRef: string): ExtOriginMeta | null {
  try {
    const parsed = JSON.parse(rawRef) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (parsed.v !== 1) return null;
    const channelId = typeof parsed.channelId === "string" ? parsed.channelId : "";
    const peerId = typeof parsed.peerId === "string" ? parsed.peerId : "";
    const kind = parsed.kind;
    if (!channelId || !peerId) return null;
    if (kind !== "telegram" && kind !== "weixin" && kind !== "feishu" && kind !== "webhook") return null;
    const contextToken = typeof parsed.contextToken === "string" && parsed.contextToken ? parsed.contextToken : undefined;
    return Object.freeze({
      v: 1,
      channelId,
      kind,
      peerId,
      ...(contextToken ? { contextToken } : {}),
    });
  } catch {
    return null;
  }
}

export function claimInboundOrigin(
  store: Pick<CompanyStore, "findOrigin" | "recordOrigin" | "listLinksForOrigin">,
  ch: Pick<BridgeChannelRecord, "id" | "kind">,
  input: Readonly<{ messageId: string; peerId: string; contextToken: string; text: string }>,
): Readonly<{ duplicate: boolean; origin: OriginRecord }> {
  const channel = extChannelOriginKey(ch);
  const existing = store.findOrigin(channel, input.peerId, input.messageId);
  if (existing && store.listLinksForOrigin(existing.id).some(link => link.targetKind === "chat_message")) {
    return Object.freeze({ duplicate: true, origin: existing });
  }
  const rawRef = encodeExtOriginMeta({
    v: 1,
    channelId: ch.id,
    kind: ch.kind,
    peerId: input.peerId,
    ...(input.contextToken ? { contextToken: input.contextToken } : {}),
  });
  const origin = store.recordOrigin({
    channel,
    peerScope: input.peerId,
    inboundId: input.messageId,
    rawRef,
    rawHash: sha256(input.text),
    attachmentsJson: "[]",
  });
  return Object.freeze({ duplicate: false, origin });
}

export function linkInboundOrigin(
  store: Pick<CompanyStore, "linkOrigin" | "listOriginsForTarget">,
  originId: string,
  messageId: MessageId,
): void {
  try {
    store.linkOrigin({ targetKind: "chat_message", targetId: messageId, seq: 1, originId });
  } catch (error) {
    if (error instanceof CompanyError && error.code === "conflict" &&
        store.listOriginsForTarget("chat_message", messageId).some(row => row.seq === 1 && row.id === originId)) return;
    throw error;
  }
}

export function hasLinkedBrainMessage(
  store: Pick<CompanyStore, "listLinksForOrigin" | "getMessage">,
  originId: string,
): boolean {
  for (const link of store.listLinksForOrigin(originId)) {
    if (link.targetKind !== "chat_message") continue;
    try {
      if (store.getMessage(link.targetId as MessageId).chatLane === "brain") return true;
    } catch { /* ignore */ }
  }
  return false;
}

export async function deliverReplyWithReceipts(opts: Readonly<{
  store: Pick<CompanyStore, "getEffectReceipt" | "upsertEffectReceipt">;
  origin: OriginRecord;
  messageId: MessageId;
  phase: ExtReplyPhase;
  channelId: string;
  peerId: string;
  rawText: string;
  maxChunkChars?: number;
  prepareSend?: () => Promise<void>;
  sendChunk: (part: string, idempotencyKey: string, signal: AbortSignal) => Promise<Readonly<{ messageId: string | null }>>;
  signal: AbortSignal;
}>): Promise<ChunkDeliveryResult> {
  const sanitized = sanitizePublicAssistantText(opts.rawText);
  const effectiveText = sanitized.trim() ? sanitized : (opts.phase === "fast" ? "（已处理完成）" : "");
  const chunks = splitChannelText(effectiveText, opts.maxChunkChars ?? 3500);
  if (!chunks.length) {
    return Object.freeze({ status: "empty", confirmedParts: 0, totalParts: 0, actionKeys: Object.freeze([]) });
  }

  const targetId = extChannelTargetId(opts.channelId);
  const plannedKeys: Array<{ actionKey: string; part: string; idempotencyKey: string }> = [];
  const planAt = Date.now();
  for (let i = 0; i < chunks.length; i += 1) {
    const part = chunks[i]!;
    const actionKey = buildChunkActionKey(opts.origin.id, opts.messageId, opts.phase, i);
    const idempotencyKey = buildChunkIdempotencyKey(actionKey);
    const requestHash = sha256(JSON.stringify([opts.channelId, opts.peerId, opts.phase, i, part]));
    if (!opts.store.getEffectReceipt(actionKey)) {
      opts.store.upsertEffectReceipt({
        actionKey,
        targetId,
        epoch: 1,
        state: "planned",
        requestHash,
        resultRef: null,
        updatedAt: planAt,
      });
    }
    plannedKeys.push({ actionKey, part, idempotencyKey });
  }

  const actionKeys = Object.freeze(plannedKeys.map(item => item.actionKey));
  let prepared = false;
  let confirmedParts = 0;

  for (let i = 0; i < plannedKeys.length; i += 1) {
    const { actionKey, part, idempotencyKey } = plannedKeys[i]!;
    const cur = opts.store.getEffectReceipt(actionKey)!;
    if (cur.state === "confirmed") {
      confirmedParts += 1;
      continue;
    }
    if (cur.state === "unknown") {
      return Object.freeze({
        status: "unknown",
        confirmedParts,
        totalParts: plannedKeys.length,
        failedPartIndex: i,
        actionKeys,
      });
    }
    if (cur.state === "sent") {
      opts.store.upsertEffectReceipt({
        ...cur,
        state: "unknown",
        resultRef: null,
        updatedAt: Math.max(Date.now(), cur.updatedAt),
      });
      return Object.freeze({
        status: "unknown",
        confirmedParts,
        totalParts: plannedKeys.length,
        failedPartIndex: i,
        actionKeys,
      });
    }

    if (!prepared && opts.prepareSend) {
      await opts.prepareSend();
      prepared = true;
    }

    const sentAt = Math.max(Date.now(), cur.updatedAt);
    opts.store.upsertEffectReceipt({
      ...cur,
      state: "sent",
      resultRef: null,
      updatedAt: sentAt,
    });

    try {
      const receipt = await opts.sendChunk(part, idempotencyKey, opts.signal);
      const resultRef = receipt.messageId?.trim() || `ack:${idempotencyKey}`;
      opts.store.upsertEffectReceipt({
        ...cur,
        state: "confirmed",
        resultRef,
        updatedAt: Math.max(Date.now(), sentAt),
      });
      confirmedParts += 1;
    } catch {
      opts.store.upsertEffectReceipt({
        ...cur,
        state: "unknown",
        resultRef: null,
        updatedAt: Math.max(Date.now(), sentAt),
      });
      return Object.freeze({
        status: "unknown",
        confirmedParts,
        totalParts: plannedKeys.length,
        failedPartIndex: i,
        actionKeys,
      });
    }
  }

  return Object.freeze({
    status: "confirmed",
    confirmedParts,
    totalParts: plannedKeys.length,
    actionKeys,
  });
}

function receiptGroupPrefix(actionKey: string): string {
  const idx = actionKey.lastIndexOf(":p");
  return idx > 0 ? actionKey.slice(0, idx + 1) : actionKey;
}

export function listPendingVerifications(
  store: Pick<CompanyStore, "listEffectReceipts"> | undefined,
  channelId: string,
): readonly ExtChannelPendingVerification[] {
  if (!store) return Object.freeze([]);
  let rows: readonly EffectReceiptRecord[];
  try {
    rows = store.listEffectReceipts({ targetId: extChannelTargetId(channelId) });
  } catch {
    return Object.freeze([]);
  }
  const plannedByGroup = new Map<string, number>();
  for (const row of rows) {
    if (row.state === "planned") {
      const group = receiptGroupPrefix(row.actionKey);
      plannedByGroup.set(group, (plannedByGroup.get(group) ?? 0) + 1);
    }
  }
  const out: ExtChannelPendingVerification[] = [];
  for (const row of rows) {
    if (row.state !== "unknown") continue;
    const group = receiptGroupPrefix(row.actionKey);
    out.push(Object.freeze({
      actionKey: row.actionKey,
      targetId: row.targetId,
      state: "unknown",
      updatedAt: row.updatedAt,
      blockedPlannedCount: plannedByGroup.get(group) ?? 0,
    }));
  }
  return Object.freeze(out);
}

export function getPhaseDeliveryState(
  store: Pick<CompanyStore, "listEffectReceipts">,
  originId: string,
  messageId: MessageId,
  phase: ExtReplyPhase,
): "none" | "confirmed" | "unknown" | "planned" {
  const rows = store.listEffectReceipts({ actionPrefix: buildPhaseActionPrefix(originId, messageId, phase) });
  if (!rows.length) return "none";
  if (rows.some(r => r.state === "unknown" || r.state === "sent")) return "unknown";
  if (rows.every(r => r.state === "confirmed")) return "confirmed";
  return "planned";
}

export function listPendingDeepBrainPushbacks(
  store: Pick<CompanyStore, "listOriginLinksByKind" | "getMessage" | "getMessageResult" | "listEffectReceipts">,
): readonly PendingDeepBrainPushback[] {
  const links = store.listOriginLinksByKind("chat_message", 500);
  const seen = new Set<string>();
  const out: PendingDeepBrainPushback[] = [];
  for (const link of links) {
    if (!link.origin.channel.startsWith("ext:")) continue;
    const pairKey = `${link.originId}:${link.targetId}`;
    if (seen.has(pairKey)) continue;
    seen.add(pairKey);
    const meta = parseExtOriginMeta(link.origin.rawRef);
    if (!meta) continue;
    let msg: ReturnType<CompanyStore["getMessage"]>;
    let result: ReturnType<CompanyStore["getMessageResult"]>;
    try {
      msg = store.getMessage(link.targetId as MessageId);
      if (msg.chatLane !== "brain") continue;
      result = store.getMessageResult(msg.id);
    } catch {
      continue;
    }
    if (result.runs.some(r => r.state === "queued" || r.state === "running" || r.state === "waiting_approval" || r.state === "draining")) {
      continue;
    }
    const output = result.outputs.at(-1);
    const lastRun = result.runs.at(-1);
    let rawText: string | null = null;
    if (output) {
      rawText = output.text;
    } else if (lastRun && lastRun.state === "failed") {
      rawText = `处理未能完成（${lastRun.failureKey ?? "unavailable"}）。`;
    }
    if (rawText === null) continue;
    const state = getPhaseDeliveryState(store, link.originId, msg.id, "deep");
    if (state === "confirmed" || state === "unknown") continue;
    out.push(Object.freeze({ origin: link.origin, meta, messageId: msg.id, text: rawText }));
  }
  return Object.freeze(out);
}

export type ChunkSenderFactory = (
  ch: BridgeChannelRecord,
  peerId: string,
  contextToken: string,
  signal: AbortSignal,
) => Promise<(part: string, idempotencyKey: string, sig: AbortSignal) => Promise<Readonly<{ messageId: string | null }>>>;

export function createExtChannelPushbackCoordinator(deps: Readonly<{
  isClosed: () => boolean;
  store?: CompanyStore;
  loadChannels: () => readonly BridgeChannelRecord[];
  getWeixinContext: (channelId: string, peerId: string) => string;
  prepareTextSender: ChunkSenderFactory;
  maxChunkChars: number;
  masterSignal: AbortSignal;
  trackTask: (promise: Promise<void>) => void;
}>) {
  const inFlightPushbacks = new Set<string>();

  async function deliverTrackedReply(
    origin: OriginRecord,
    messageId: MessageId,
    phase: ExtReplyPhase,
    ch: BridgeChannelRecord,
    peerId: string,
    contextToken: string,
    rawText: string,
    signal: AbortSignal,
  ): Promise<ChunkDeliveryResult> {
    let sendPart: ((part: string, key: string, sig: AbortSignal) => Promise<Readonly<{ messageId: string | null }>>) | null = null;
    return deliverReplyWithReceipts({
      store: deps.store!,
      origin,
      messageId,
      phase,
      channelId: ch.id,
      peerId,
      rawText,
      maxChunkChars: deps.maxChunkChars,
      prepareSend: async () => { sendPart = await deps.prepareTextSender(ch, peerId, contextToken, signal); },
      sendChunk: (part, key, sig) => sendPart!(part, key, sig),
      signal,
    });
  }

  async function pushDeepBrainReply(
    origin: OriginRecord,
    messageId: MessageId,
    rawText: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (deps.isClosed() || !deps.store) return;
    const pushKey = `${origin.id}:${messageId}`;
    if (inFlightPushbacks.has(pushKey)) return;
    const meta = parseExtOriginMeta(origin.rawRef);
    if (!meta) return;
    const ch = deps.loadChannels().find(c => c.id === meta.channelId);
    if (!ch || !ch.enabled) return;
    const currentState = getPhaseDeliveryState(deps.store, origin.id, messageId, "deep");
    if (currentState === "confirmed" || currentState === "unknown") return;
    inFlightPushbacks.add(pushKey);
    try {
      const ctx = meta.contextToken || deps.getWeixinContext(ch.id, meta.peerId);
      await deliverTrackedReply(origin, messageId, "deep", ch, meta.peerId, ctx, rawText, signal);
    } finally {
      inFlightPushbacks.delete(pushKey);
    }
  }

  async function recoverPendingPushbacks(): Promise<void> {
    if (deps.isClosed() || !deps.store) return;
    let items: readonly PendingDeepBrainPushback[];
    try { items = listPendingDeepBrainPushbacks(deps.store); } catch { return; }
    for (const item of items) {
      if (deps.isClosed() || deps.masterSignal.aborted) break;
      await pushDeepBrainReply(item.origin, item.messageId, item.text, deps.masterSignal).catch(() => {});
    }
  }

  function handleAnyChatSettled(event: AnyChatSettledEvent): void {
    if (deps.isClosed() || event.chatLane !== "brain" || !deps.store) return;
    let origins: ReturnType<CompanyStore["listOriginsForTarget"]>;
    try { origins = deps.store.listOriginsForTarget("chat_message", event.messageId); }
    catch { return; }
    const extOrigins = origins.filter(o => o.channel.startsWith("ext:"));
    if (!extOrigins.length) return;
    const replyText = event.status === "ok"
      ? (event.text ?? "")
      : `处理未能完成（${event.error ?? "unavailable"}）。`;
    for (const origin of extOrigins) {
      deps.trackTask(pushDeepBrainReply(origin, event.messageId, replyText, deps.masterSignal).catch(() => {}));
    }
  }

  return Object.freeze({
    deliverTrackedReply,
    recoverPendingPushbacks,
    handleAnyChatSettled,
    clear: () => { inFlightPushbacks.clear(); },
  });
}

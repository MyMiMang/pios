import { randomBytes } from "node:crypto";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { ChatApprovalCard, MessageId, Run, RunId, RunPhase } from "../../packages/contracts/src/index.ts";

const APPROVAL_TTL_MS = 5 * 60 * 1000;
const MAX_HISTORY = 100;

type PendingEntry = {
  card: ChatApprovalCard;
  attempt: number;
  messageId: MessageId | null;
  forceConfirm: boolean;
  resolve: (result: Readonly<{ decision: "approved" | "denied"; note?: string }>) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
};

export type ChatApprovalRequest = Readonly<{
  run: Run;
  tool: string;
  summary: string;
  parameters: Readonly<Record<string, string>>;
  signal: AbortSignal;
  forceConfirm?: boolean;
}>;

export interface ChatApprovals {
  list(): readonly ChatApprovalCard[];
  waiting(runId: RunId): boolean;
  gate(req: ChatApprovalRequest): Promise<Readonly<{ approved: boolean; auto: boolean; card?: ChatApprovalCard; note?: string }>>;
  respond(id: string, decision: "approved" | "denied", note?: string): ChatApprovalCard;
  autoApprovePending(): void;
  clearAll(): void;
}

function sanitizeParams(params: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(params)) {
    if (count >= 12) break;
    out[k.slice(0, 64)] = String(v).slice(0, 240);
    count++;
  }
  return Object.freeze(out);
}

/**
 * Single-use in-chat approval gate for executive ("派司") direct actions and MCP calls.
 * Respects fullAccessState().enabled while always remaining subordinate to the 4 hard rules.
 */
export function createChatApprovals(
  store: CompanyStore,
  emitApproval: (card: ChatApprovalCard, attempt: number, messageId: MessageId | null) => void,
  heartbeat?: (run: Run, phase: RunPhase) => void,
): ChatApprovals {
  const pending = new Map<string, PendingEntry>();
  const cards: ChatApprovalCard[] = [];

  function pushCard(card: ChatApprovalCard) {
    const idx = cards.findIndex(c => c.id === card.id);
    if (idx >= 0) cards[idx] = card;
    else cards.unshift(card);
    if (cards.length > MAX_HISTORY) cards.length = MAX_HISTORY;
  }

  function sweepExpired() {
    const now = Date.now();
    for (const [id, entry] of pending) {
      if (entry.card.expiresAt <= now) {
        clearTimeout(entry.timer);
        entry.cleanupAbort?.();
        pending.delete(id);
        const expired: ChatApprovalCard = Object.freeze({ ...entry.card, state: "expired" });
        pushCard(expired);
        emitApproval(expired, entry.attempt, entry.messageId);
        entry.resolve({ decision: "denied" });
      }
    }
  }

  function list(): readonly ChatApprovalCard[] {
    sweepExpired();
    return Object.freeze([...cards]);
  }

  async function gate(req: ChatApprovalRequest): Promise<Readonly<{ approved: boolean; auto: boolean; card?: ChatApprovalCard; note?: string }>> {
    req.signal.throwIfAborted();
    if (!req.forceConfirm && store.fullAccessState().enabled) {
      return Object.freeze({ approved: true, auto: true });
    }
    const id = "chat_apr_" + randomBytes(10).toString("hex");
    const now = Date.now();
    const card: ChatApprovalCard = Object.freeze({
      id,
      runId: req.run.id,
      tool: req.tool,
      summary: req.summary.slice(0, 240),
      parameters: sanitizeParams(req.parameters),
      createdAt: now,
      expiresAt: now + APPROVAL_TTL_MS,
      state: "pending",
    });
    const messageId = req.run.target.kind === "chat" ? req.run.target.messageId : null;
    const outcome = await new Promise<Readonly<{ decision: "approved" | "denied"; note?: string }>>(resolve => {
      const finish = (decision: "approved" | "denied", nextState: ChatApprovalCard["state"]) => {
        const entry = pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        entry.cleanupAbort?.();
        pending.delete(id);
        const updated: ChatApprovalCard = Object.freeze({ ...entry.card, state: nextState });
        pushCard(updated);
        emitApproval(updated, req.run.attempt, messageId);
        resolve({ decision });
      };
      const onAbort = () => finish("denied", "denied");
      req.signal.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => finish("denied", "expired"), APPROVAL_TTL_MS);
      timer.unref();
      pending.set(id, {
        card,
        attempt: req.run.attempt,
        messageId,
        forceConfirm: Boolean(req.forceConfirm),
        resolve,
        timer,
        cleanupAbort: () => req.signal.removeEventListener("abort", onAbort),
      });
      if (req.signal.aborted) onAbort();
      else {
        heartbeat?.(req.run, "waiting_approval");
        pushCard(card);
        emitApproval(card, req.run.attempt, messageId);
      }
    });
    if (!req.signal.aborted) heartbeat?.(req.run, "tool");
    const latest = cards.find(c => c.id === id) ?? card;
    return Object.freeze({
      approved: outcome.decision === "approved",
      auto: false,
      card: latest,
      ...(outcome.note ? { note: outcome.note } : {}),
    });
  }

  function respond(id: string, decision: "approved" | "denied", note?: string): ChatApprovalCard {
    sweepExpired();
    if (decision !== "approved" && decision !== "denied") {
      throw new CompanyError("bad_request", "Invalid chat approval decision");
    }
    const cleanNote = typeof note === "string" ? note.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 400) : "";
    const entry = pending.get(id);
    if (!entry) {
      const existing = cards.find(c => c.id === id);
      if (existing) throw new CompanyError("conflict", "Chat approval already settled", existing.state === "expired"
        ? { reason: "approval_expired", userDetail: "这张审批卡已过期，请勿再操作。" }
        : { reason: "approval_already_settled", userDetail: "这张审批卡已处理，不需要再操作。" });
      throw new CompanyError("not_found", "Unknown chat approval");
    }
    clearTimeout(entry.timer);
    entry.cleanupAbort?.();
    pending.delete(id);
    const updated: ChatApprovalCard = Object.freeze({ ...entry.card, state: decision });
    pushCard(updated);
    emitApproval(updated, entry.attempt, entry.messageId);
    entry.resolve(cleanNote ? { decision, note: cleanNote } : { decision });
    return updated;
  }

  function autoApprovePending() {
    sweepExpired();
    for (const [id, entry] of pending) {
      if (entry.forceConfirm) continue;
      clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      pending.delete(id);
      const updated: ChatApprovalCard = Object.freeze({ ...entry.card, state: "approved" });
      pushCard(updated);
      emitApproval(updated, entry.attempt, entry.messageId);
      entry.resolve({ decision: "approved" });
    }
  }

  function clearAll() {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      pending.delete(id);
      pushCard(Object.freeze({ ...entry.card, state: "denied" }));
      entry.resolve({ decision: "denied" });
    }
  }

  return Object.freeze({ list, waiting: (id: RunId) => [...pending.values()].some(entry => entry.card.runId === id),
    gate, respond, autoApprovePending, clearAll });
}

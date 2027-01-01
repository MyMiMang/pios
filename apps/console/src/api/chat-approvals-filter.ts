import type {
  ChatApprovalCard, ChatLane, ConsoleSnapshot, MessageId, MessageResult, RoleId,
} from "@pios/contracts";
import type { ChatHistoryEntry } from "./coordination-client.ts";
import type { StreamDraft, ToolTraceEntry } from "./types.ts";
import {
  DIRECT_BRAIN_AUTHOR, isEscalatedMainBrainClientId, MAIN_CHAT_UNIFIED_AUTHOR,
} from "./unified-persona.ts";

export function makeDirectSendKey(roleId: RoleId, chatLane?: ChatLane): string {
  return chatLane === "brain" ? "brain" : `role:${roleId}`;
}

export interface DirectTurnRef {
  readonly roleId: RoleId;
  readonly chatLane?: ChatLane;
  readonly messageId: MessageId | null;
}

export interface ChatApprovalMatchContext {
  readonly snapshot: ConsoleSnapshot;
  readonly streams: readonly StreamDraft[];
  readonly toolTraces?: readonly ToolTraceEntry[] | undefined;
  readonly messageResults?: Readonly<Record<string, MessageResult>> | undefined;
  readonly directTurns?: readonly DirectTurnRef[] | undefined;
  readonly history?: readonly ChatHistoryEntry[] | undefined;
}

export type ChatApprovalOwner =
  | { readonly scope: "front"; readonly label: string }
  | { readonly scope: "brain"; readonly escalatedFromMain: boolean; readonly label: string }
  | { readonly scope: "role"; readonly roleId: RoleId; readonly label: string }
  | { readonly scope: "unknown"; readonly label: string };

function findRoleTitle(snapshot: ConsoleSnapshot, roleId: RoleId): string {
  if (roleId === snapshot.executive.id) return snapshot.executive.profile.title || "派司";
  for (const dept of snapshot.departments) {
    if (dept.head.id === roleId) return dept.head.profile.title;
    const sp = dept.specialists.find(s => s.id === roleId);
    if (sp) return sp.profile.title;
  }
  return "小组成员";
}

function findMessageIdFromResults(
  runId: ChatApprovalCard["runId"],
  messageResults?: Readonly<Record<string, MessageResult>>,
): MessageId | null {
  if (!messageResults) return null;
  for (const [msgId, res] of Object.entries(messageResults)) {
    if (res.runs.some(r => r.id === runId)) return msgId as MessageId;
  }
  return null;
}

export function resolveChatApprovalOwner(
  card: ChatApprovalCard,
  ctx: ChatApprovalMatchContext,
): ChatApprovalOwner {
  const { snapshot, streams, toolTraces = [], messageResults, directTurns = [], history = [] } = ctx;
  const execId = snapshot.executive.id;

  const run = snapshot.running.find(r => r.id === card.runId);
  const stream = streams.find(s => s.runId === card.runId);
  const trace = toolTraces.find(t => t.runId === card.runId);

  const messageId: MessageId | null = (run?.target.kind === "chat" ? run.target.messageId : null)
    ?? stream?.messageId
    ?? trace?.messageId
    ?? findMessageIdFromResults(card.runId, messageResults);

  const msg = messageId
    ? (snapshot.messages.find(m => m.id === messageId)
      ?? history.find(h => h.message.id === messageId)?.message)
    : undefined;
  const turn = messageId ? directTurns.find(t => t.messageId === messageId) : undefined;

  const roleId: RoleId | null = run?.roleId
    ?? stream?.roleId
    ?? trace?.roleId
    ?? (msg ? snapshot.roleVersionOwners?.[msg.executiveRoleVersionId] ?? null : null)
    ?? turn?.roleId
    ?? null;

  if (roleId && roleId !== execId) {
    return { scope: "role", roleId, label: findRoleTitle(snapshot, roleId) };
  }

  const chatLane = stream?.chatLane ?? trace?.chatLane ?? msg?.chatLane ?? turn?.chatLane;
  if (chatLane === "brain") {
    const escalatedFromMain = isEscalatedMainBrainClientId(msg?.clientId);
    return {
      scope: "brain",
      escalatedFromMain,
      label: escalatedFromMain ? MAIN_CHAT_UNIFIED_AUTHOR : DIRECT_BRAIN_AUTHOR,
    };
  }

  if (roleId === execId || chatLane === "front") {
    return { scope: "front", label: MAIN_CHAT_UNIFIED_AUTHOR };
  }

  return { scope: "unknown", label: MAIN_CHAT_UNIFIED_AUTHOR };
}

export function filterMainChatApprovals(
  approvals: readonly ChatApprovalCard[],
  ctx: ChatApprovalMatchContext,
): readonly ChatApprovalCard[] {
  return approvals.filter(card => {
    if (card.state !== "pending") return false;
    const owner = resolveChatApprovalOwner(card, ctx);
    if (owner.scope === "role") return false;
    if (owner.scope === "brain") return owner.escalatedFromMain;
    return true;
  });
}

export function filterDirectChatApprovals(
  approvals: readonly ChatApprovalCard[],
  target: { readonly mode: "brain" } | { readonly mode: "role"; readonly roleId: RoleId },
  ctx: ChatApprovalMatchContext,
): readonly ChatApprovalCard[] {
  return approvals.filter(card => {
    if (card.state !== "pending") return false;
    const owner = resolveChatApprovalOwner(card, ctx);
    if (target.mode === "brain") return owner.scope === "brain";
    return owner.scope === "role" && owner.roleId === target.roleId;
  });
}

export function formatWorkspaceDirLabel(
  dir: string | null | undefined,
  isDepartmentBound = false,
): string {
  const clean = dir?.trim() ?? "";
  if (!clean) return "工作区：派司独立目录";
  const shortened = clean.replace(/^\/Users\/[^/]+/, "~");
  return isDepartmentBound ? `小组目录：${shortened}` : `目录：${shortened}`;
}

import type {
  ChatLane, ConsoleSnapshot, ImportedFileRef, InTurnMessageReceipt, MessageId, MessageResult, ModelReceipt, RoleId, RoleView, RunId,
} from "@pios/contracts";
import {
  formatRunFailureText, isCancelledRun, resolveMessageOwnerRoleId,
} from "./chat-format.ts";
import type { ChatHistoryEntry } from "./coordination-client.ts";
import {
  isInternalHandoffMessage, parseMissionReceiptClientId, stripLegacySupplementContext,
} from "./host-projection-chat.ts";
import type { StreamDraft } from "./types.ts";

export interface DirectTurnLike {
  readonly id: string;
  readonly roleId: RoleId;
  readonly chatLane?: ChatLane;
  readonly messageId: MessageId | null;
  readonly prompt: string;
  readonly importedFileNames?: readonly string[];
  readonly importedFiles?: readonly ImportedFileRef[];
  readonly reply: string | null;
  readonly errorText?: string | null;
  readonly isError?: boolean;
  readonly createdAt: number;
  readonly pending: boolean;
}

export function isInternalHandoffClientId(clientId: string | undefined): boolean {
  return Boolean(clientId && isInternalHandoffMessage(clientId));
}

export interface AgentChatTurn {
  readonly key: string;
  readonly messageId: MessageId | null;
  readonly prompt: string;
  readonly hideUserBubble?: boolean;
  readonly inTurnMode?: InTurnMessageReceipt["mode"];
  readonly replyDelegated?: boolean;
  readonly replyMessageId?: MessageId;
  readonly importedFileNames: readonly string[];
  readonly importedFiles: readonly ImportedFileRef[];
  readonly reply: string | null;
  readonly receipt: ModelReceipt | null;
  readonly errorText: string | null;
  readonly failureKey: string | null;
  readonly isError: boolean;
  readonly streamingText: string | null;
  readonly streamingRunId: RunId | null;
  readonly createdAt: number;
  readonly pending: boolean;
}

export function mergeAgentChatTurns(params: {
  readonly mode: "brain" | "role";
  readonly role: RoleView;
  readonly snapshot: ConsoleSnapshot;
  readonly history: readonly ChatHistoryEntry[];
  readonly messageResults?: Readonly<Record<string, MessageResult>> | undefined;
  readonly streams: readonly StreamDraft[];
  readonly directTurns: readonly DirectTurnLike[];
}): readonly AgentChatTurn[] {
  const { mode, role, snapshot, history, messageResults, streams, directTurns } = params;
  const replyByMsgId = new Map<MessageId, { readonly text: string; readonly receipt: ModelReceipt }>();
  for (const rep of snapshot.replies) {
    if (!rep.messageId) continue;
    const prev = replyByMsgId.get(rep.messageId);
    replyByMsgId.set(rep.messageId, {
      text: prev ? `${prev.text}\n\n${rep.text}` : rep.text,
      receipt: rep.receipt,
    });
  }
  const streamByMsgId = new Map<MessageId, StreamDraft>();
  for (const st of streams) {
    if (st.messageId) streamByMsgId.set(st.messageId, st);
  }

  const byMsgId = new Map<MessageId, AgentChatTurn>();
  const receiptMsgIds = new Set<MessageId>();
  const standalone: AgentChatTurn[] = [];

  const upsertFromMsgAndResult = (
    msg: ChatHistoryEntry["message"],
    resInfo: MessageResult | undefined,
  ) => {
    if (parseMissionReceiptClientId(msg.clientId) !== null) receiptMsgIds.add(msg.id);
    const repSnap = replyByMsgId.get(msg.id);
    const outText = resInfo?.outputs.length
      ? resInfo.outputs.map(o => o.text).filter(Boolean).join("\n\n")
      : null;
    const repText = repSnap?.text ?? outText ?? null;
    const receipt = repSnap?.receipt ?? resInfo?.outputs.at(-1)?.receipt ?? null;
    const liveStream = streamByMsgId.get(msg.id) ?? null;
    const liveRun = snapshot.running.find(r => r.target.kind === "chat" && r.target.messageId === msg.id);
    const latestRun = liveRun ?? resInfo?.runs.at(-1);
    const isRunning = Boolean(liveRun && (liveRun.state === "running" || liveRun.state === "queued"));
    let errorText: string | null = null;
    let failureKey: string | null = null;
    let isError = false;
    if (!repText && !liveStream && latestRun && (latestRun.state === "failed" || latestRun.state === "cancelled")) {
      const cancelled = isCancelledRun(latestRun);
      errorText = cancelled ? "这条回复已中途停下。" : formatRunFailureText(latestRun.failureKey, "chat");
      failureKey = cancelled ? null : latestRun.failureKey;
      isError = !cancelled;
    }
    const hideUserBubble = isInternalHandoffClientId(msg.clientId);
    const importedFiles = msg.importedFiles ?? [];
    byMsgId.set(msg.id, {
      key: msg.id,
      messageId: msg.id,
      prompt: stripLegacySupplementContext(msg.content),
      ...(hideUserBubble ? { hideUserBubble: true } : {}),
      importedFileNames: importedFiles.map(f => f.name),
      importedFiles,
      reply: repText,
      receipt,
      errorText,
      failureKey,
      isError,
      streamingText: !repText && liveStream ? liveStream.text : null,
      streamingRunId: !repText && liveStream ? liveStream.runId : null,
      createdAt: msg.createdAt,
      pending: !repText && !errorText && (Boolean(liveStream) || isRunning),
    });
  };

  // A reply may arrive from history before it contains the attachment references.
  function retainReferences(id: MessageId, files: readonly ImportedFileRef[] | undefined): boolean {
    const turn = byMsgId.get(id);
    if (!turn) return false;
    if (!turn.importedFiles.length && files?.length) {
      byMsgId.set(id, { ...turn, importedFiles: files, importedFileNames: files.map(f => f.name) });
    }
    return true;
  }

  for (const entry of history) {
    if (mode === "brain" && entry.message.chatLane !== "brain") continue;
    upsertFromMsgAndResult(entry.message, entry.result);
  }

  for (const msg of snapshot.messages) {
    if (mode === "brain") {
      if (msg.chatLane !== "brain") continue;
    } else if (resolveMessageOwnerRoleId(msg, snapshot) !== role.id) {
      continue;
    }
    if (!retainReferences(msg.id, msg.importedFiles)) {
      upsertFromMsgAndResult(msg, messageResults?.[msg.id]);
    }
  }

  for (const turn of directTurns) {
    const matchesTarget = mode === "brain"
      ? turn.chatLane === "brain"
      : (turn.roleId === role.id && turn.chatLane !== "brain");
    if (!matchesTarget) continue;
    if (turn.messageId && retainReferences(turn.messageId, turn.importedFiles)) continue;
    const liveStream = turn.messageId ? (streamByMsgId.get(turn.messageId) ?? null) : null;
    const turnImportedFiles = turn.importedFiles ?? [];
    const merged: AgentChatTurn = {
      key: turn.id,
      messageId: turn.messageId,
      prompt: stripLegacySupplementContext(turn.prompt),
      importedFileNames: turn.importedFileNames ?? turnImportedFiles.map(f => f.name),
      importedFiles: turnImportedFiles,
      reply: turn.reply,
      receipt: null,
      errorText: turn.errorText ?? null,
      failureKey: null,
      isError: Boolean(turn.isError),
      streamingText: !turn.reply && liveStream ? liveStream.text : null,
      streamingRunId: !turn.reply && liveStream ? liveStream.runId : null,
      createdAt: turn.createdAt,
      pending: !turn.reply && !turn.errorText && (Boolean(liveStream) || turn.pending),
    };
    if (turn.messageId) byMsgId.set(turn.messageId, merged);
    else standalone.push(merged);
  }

  const inTurnByParent = new Map<MessageId, Array<{ readonly turn: AgentChatTurn; readonly receipt: InTurnMessageReceipt }>>();
  const absorbedChildIds = new Set<MessageId>();
  for (const rec of snapshot.inTurnReceipts ?? []) {
    if (rec.messageId === rec.parentMessageId || absorbedChildIds.has(rec.messageId)) continue;
    const child = byMsgId.get(rec.messageId);
    if (!child || !byMsgId.has(rec.parentMessageId) || absorbedChildIds.has(rec.parentMessageId)) continue;
    if (receiptMsgIds.has(rec.messageId)) continue;
    const list = inTurnByParent.get(rec.parentMessageId) ?? [];
    list.push({ turn: child, receipt: rec });
    inTurnByParent.set(rec.parentMessageId, list);
    absorbedChildIds.add(rec.messageId);
  }

  const rootTurns = [...byMsgId.values(), ...standalone]
    .filter(turn => !(turn.messageId && absorbedChildIds.has(turn.messageId)))
    .sort((a, b) => a.createdAt - b.createdAt);

  if (absorbedChildIds.size === 0) return rootTurns;

  const clearedReply = {
    reply: null,
    receipt: null,
    errorText: null,
    failureKey: null,
    isError: false,
    streamingText: null,
    streamingRunId: null,
    pending: false,
  } as const;

  const ordered: AgentChatTurn[] = [];
  for (const root of rootTurns) {
    const children = root.messageId ? inTurnByParent.get(root.messageId) : undefined;
    if (!children?.length) {
      ordered.push(root);
      continue;
    }
    const sortedChildren = [...children].sort(
      (a, b) => (a.turn.createdAt - b.turn.createdAt) || (a.receipt.createdAt - b.receipt.createdAt),
    );
    ordered.push({ ...root, ...clearedReply, replyDelegated: true });
    sortedChildren.forEach(({ turn, receipt }, idx) => {
      const isLast = idx === sortedChildren.length - 1;
      if (!isLast) {
        ordered.push({ ...turn, ...clearedReply, inTurnMode: receipt.mode });
      } else {
        ordered.push({
          ...turn,
          inTurnMode: receipt.mode,
          ...(root.messageId ? { replyMessageId: root.messageId } : {}),
          reply: root.reply,
          receipt: root.receipt,
          errorText: root.errorText,
          failureKey: root.failureKey,
          isError: root.isError,
          streamingText: root.streamingText,
          streamingRunId: root.streamingRunId,
          pending: root.pending,
        });
      }
    });
  }
  return ordered;
}

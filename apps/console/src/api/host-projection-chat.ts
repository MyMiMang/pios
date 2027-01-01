import { PROACTIVE_ACK_PREFIX, PROACTIVE_REMINDER_PREFIX } from "@pios/contracts";
import type {
  ArtifactSummary, ConsoleSnapshot, InboxMessage, InTurnMessageReceipt, MessageId, MessageResult,
  Mission, MissionId, MissionQueueEntry, MissionSupplementReceipt, MissionTree, Run, RunId,
} from "@pios/contracts";
import { formatModelWithThinking, type ChannelOption } from "./catalog.ts";
import {
  buildRunDiagnosticSummary, classifyProactiveAckTone, formatRunFailureText, isCancelledRun,
  isDirectDepartmentMessage,
} from "./chat-format.ts";
import { formatMessageClock } from "./context-menu.ts";
import {
  collectMissionLifecycleUpdates, collectMissionSelfHealSignals, resolveExecutionHealthBadge,
  type SelfHealEventLike, type SelfHealSignal,
} from "./self-heal-format.ts";
import { isActiveSupervisionIncident } from "./supervision-types.ts";
import { isEscalatedMainBrainClientId, sanitizePublicAssistantText } from "./unified-persona.ts";
import type {
  ApprovalDisplay, ChatItem, MissionProgressNote, StreamDraft, UnresolvedEffectItem,
} from "./types.ts";

const LEGACY_SUPPLEMENT_CONTEXT_RE = /(?:\r?\n){1,2}补充上下文（上一条尚未回答）：[\s\S]*$/;

export function stripLegacySupplementContext(text: string): string {
  const stripped = text.replace(LEGACY_SUPPLEMENT_CONTEXT_RE, "").trimEnd();
  return stripped.length > 0 ? stripped : text;
}

const MISSION_RECEIPT_PREFIX = "mission-receipt-";

export function parseMissionReceiptClientId(clientId: string | undefined): MissionId | null {
  if (!clientId || !clientId.startsWith(MISSION_RECEIPT_PREFIX)) return null;
  const missionId = clientId.slice(MISSION_RECEIPT_PREFIX.length).trim();
  return missionId.length > 0 ? (missionId as MissionId) : null;
}

export function isInternalHandoffMessage(clientId: string): boolean {
  return clientId.startsWith("brain-escalate-")
    || clientId.startsWith("standing-route-")
    || clientId.startsWith("brain-supplement-")
    || parseMissionReceiptClientId(clientId) !== null;
}

export interface ExecutiveChatLaneState {
  readonly frontStreams: readonly StreamDraft[];
  readonly brainStreams: readonly StreamDraft[];
  readonly escalatedBrainStreams: readonly StreamDraft[];
  readonly activeChatRunId: RunId | null;
  readonly brainRunning: boolean;
}

export function resolveExecutiveChatLaneState(params: {
  readonly snapshot: ConsoleSnapshot;
  readonly activeStreams: readonly StreamDraft[];
  readonly currentSegmentId?: string | null | undefined;
}): ExecutiveChatLaneState {
  const { snapshot, activeStreams } = params;
  const execRoleId = snapshot.executive.id;
  const segmentId = params.currentSegmentId ?? snapshot.company.segmentId;
  const frontStreams = activeStreams.filter(
    s => s.chatLane !== "brain"
      && (!s.roleId || s.roleId === execRoleId)
      && (!s.segmentId || s.segmentId === segmentId),
  );
  const brainStreams = activeStreams.filter(
    s => s.chatLane === "brain" && (!s.roleId || s.roleId === execRoleId),
  );

  const msgById = new Map(snapshot.messages.map(m => [m.id, m]));
  const runById = new Map(snapshot.running.map(r => [r.id, r]));
  const escalatedBrainStreams = brainStreams.filter(s => {
    if (s.missionId !== null) return false;
    if (s.segmentId && s.segmentId !== segmentId) return false;
    const run = runById.get(s.runId);
    const msgId = s.messageId ?? (run?.target.kind === "chat" ? run.target.messageId : null);
    if (!msgId) return false;
    const msg = msgById.get(msgId);
    if (!msg) return false;
    if (msg.segmentId && msg.segmentId !== segmentId) return false;
    return isEscalatedMainBrainClientId(msg.clientId);
  });
  const brainRunIds = new Set(brainStreams.map(s => s.runId));
  const brainMsgIds = new Set(
    brainStreams.map(s => s.messageId).filter((id): id is MessageId => Boolean(id)),
  );

  const isBrainChatRun = (run: Run): boolean => {
    if (run.target.kind !== "chat") return false;
    if (brainRunIds.has(run.id) || brainMsgIds.has(run.target.messageId)) return true;
    const msg = msgById.get(run.target.messageId);
    if (!msg) return false;
    return msg.chatLane === "brain" || isEscalatedMainBrainClientId(msg.clientId);
  };

  const activeExecRuns = snapshot.running.filter(
    r => r.roleId === execRoleId && (r.state === "running" || r.state === "queued"),
  );
  const activeFrontRun = activeExecRuns.find(r => r.target.kind === "chat" && !isBrainChatRun(r));
  const activeChatRunId: RunId | null =
    frontStreams.find(s => s.missionId === null)?.runId
    ?? activeFrontRun?.id
    ?? null;

  const brainRunning =
    brainStreams.length > 0
    || activeExecRuns.some(r => r.target.kind === "mission" || isBrainChatRun(r));

  return { frontStreams, brainStreams, escalatedBrainStreams, activeChatRunId, brainRunning };
}

function missionUpdateText(
  mission: Mission,
  runs: readonly Run[],
  unresolvedCount: number,
  queueEntry?: MissionQueueEntry,
): string {
  if (mission.controlState === "pausing") return "正在安全停下手头步骤，请稍候片刻…";
  if (mission.controlState === "paused") {
    if (unresolvedCount > 0) return "已停下，但有尚未核实的外部步骤，需要你确认后再决定继续或取消。";
    if (queueEntry) return `同仓排队中（第 ${queueEntry.position} 位），等「${queueEntry.waitingOnTitle}」完成后自动启动。`;
    return "已按要求安全暂停，随时可以点击「继续做」恢复，或取消这件事。";
  }
  if (mission.controlState === "completed") return "已顺利完成，最终成品已放到「文件」里。";
  if (mission.controlState === "cancelled") return "这件事已取消。";
  const waiting = runs.some(r => r.state === "waiting_approval");
  if (waiting) return "正在等你点个头确认，确认后会自动往下推进。";
  const activeCount = runs.filter(r => r.state === "running").length;
  return activeCount > 0
    ? `当前有 ${activeCount} 个执行步骤正在推进中。`
    : runs.some(r => r.state === "queued") ? "执行步骤已排队，等待调度启动。" : "已立项，正在协调对应小组推进。";
}

function formatSupplementReceiptText(
  receipt: MissionSupplementReceipt,
  mission: Mission | undefined,
  tree: MissionTree | undefined,
): string {
  const consumed = Object.values(tree?.supplements?.consumedByTarget ?? {}).some(c => c >= receipt.cursor);
  const titlePart = mission?.title ? `「${mission.title}」项目组长` : "对应项目组长";
  return consumed
    ? `已同步给${titlePart}，已纳入核对处理。`
    : `已同步给${titlePart}，将在下一轮核对处理。`;
}

export function buildHostChatTimeline(params: {
  readonly snapshot: ConsoleSnapshot;
  readonly catalog: readonly ChannelOption[];
  readonly artifactById: ReadonlyMap<string, ArtifactSummary>;
  readonly approvals: readonly ApprovalDisplay[];
  readonly unresolvedEffects: readonly UnresolvedEffectItem[];
  readonly missionTrees: Readonly<Record<string, MissionTree>>;
  readonly completedTrees: Readonly<Record<string, MissionTree>>;
  readonly messageResults: Readonly<Record<string, MessageResult>>;
  readonly recentEvents?: readonly SelfHealEventLike[] | undefined;
  readonly missionLifecycleUpdates?: Readonly<Record<string, string>>;
  readonly selfHealSignals?: Readonly<Record<string, SelfHealSignal>> | undefined;
}): {
  readonly chat: readonly ChatItem[];
  readonly missionNotes: Readonly<Record<string, MissionProgressNote>>;
} {
  const {
    snapshot, catalog, artifactById, approvals, unresolvedEffects,
    missionTrees, completedTrees, messageResults, recentEvents, selfHealSignals, missionLifecycleUpdates,
  } = params;

  const mergedSignals = recentEvents && recentEvents.length > 0
    ? collectMissionSelfHealSignals(recentEvents, selfHealSignals ?? {})
    : (selfHealSignals ?? {});

  const lifecycle = recentEvents?.length ? collectMissionLifecycleUpdates(recentEvents, missionLifecycleUpdates) : missionLifecycleUpdates;
  const missionById = new Map<MissionId, Mission>();
  const missionBySourceMsg = new Map<MessageId, Mission>();
  const registerMission = (m: Mission) => {
    if (!missionById.has(m.id)) missionById.set(m.id, m);
    if (!missionBySourceMsg.has(m.sourceMessageId)) missionBySourceMsg.set(m.sourceMessageId, m);
  };
  for (const m of snapshot.missions) registerMission(m);
  for (const m of snapshot.completedMissions ?? []) registerMission(m);
  for (const tree of Object.values(completedTrees)) registerMission(tree.root);

  const missionNotes: Record<string, MissionProgressNote> = {};
  for (const m of missionById.values()) {
    const sourceMsg = snapshot.messages.find(msg => msg.id === m.sourceMessageId);
    const mRuns = snapshot.running.filter(r => r.missionId === m.id);
    const unresolvedCount = unresolvedEffects.filter(u => u.missionId === m.id).length;
    const tree = missionTrees[m.id] ?? completedTrees[m.id];
    const taskStates = tree ? new Map(tree.tasks?.map(task => [task.id, task.state])) : undefined;
    const ownerEscalatedCount = tree
      ? (tree.incidents ?? []).filter(inc => inc.escalatedTo === "owner"
        && isActiveSupervisionIncident(inc, tree.root.controlState, inc.taskId ? taskStates?.get(inc.taskId) : undefined)).length
      : undefined;
    const rawSignal = mergedSignals[m.id] ?? null;
    const selfHealSignal = ownerEscalatedCount === 0 && unresolvedCount === 0 && rawSignal?.kind === "owner_required"
      ? null
      : rawSignal;
    const executionHealth = resolveExecutionHealthBadge({
      missionState: m.controlState,
      ...(ownerEscalatedCount !== undefined ? { ownerEscalatedCount } : {}),
      hasUnresolved: unresolvedCount > 0,
      latestSignal: selfHealSignal,
    });
    missionNotes[m.id] = {
      missionId: m.id,
      latestUpdate: (m.controlState === "active" && !mRuns.some(r => r.state === "waiting_approval") && unresolvedCount === 0
        ? lifecycle?.[m.id] : undefined)
        ?? missionUpdateText(m, mRuns, unresolvedCount, snapshot.missionQueue?.[m.id]),
      updatedAt: formatMessageClock(sourceMsg?.createdAt ?? Date.now()),
      gmSnapshotLabel: sourceMsg ? formatModelWithThinking(sourceMsg.executiveModelSnapshot, catalog) : "派司",
      ...(selfHealSignal ? { selfHealSignal } : {}),
      ...(executionHealth ? { executionHealth } : {}),
    };
  }

  const supplementByMsg = new Map<MessageId, MissionSupplementReceipt>();
  for (const rec of snapshot.supplementReceipts ?? []) {
    supplementByMsg.set(rec.messageId, rec);
  }
  for (const [msgId, info] of Object.entries(messageResults)) {
    if (info.supplementReceipt && !supplementByMsg.has(msgId as MessageId)) {
      supplementByMsg.set(msgId as MessageId, info.supplementReceipt);
    }
  }

  const repliesByMsg = new Map<MessageId, typeof snapshot.replies[number][]>();
  const orphanReplies: typeof snapshot.replies[number][] = [];
  for (const rep of snapshot.replies) {
    if (rep.messageId) {
      const list = repliesByMsg.get(rep.messageId) ?? [];
      list.push(rep);
      repliesByMsg.set(rep.messageId, list);
    } else {
      orphanReplies.push(rep);
    }
  }

  const currentSegmentMsgIds = new Set<MessageId>(snapshot.messages.map(m => m.id));
  const attachedMissionIds = new Set<string>();
  const attachedApprovalIds = new Set<string>();
  const chat: ChatItem[] = [];

  const eligibleMsgs = new Map<MessageId, InboxMessage>();
  const receiptMissionIdsInSegment = new Set<MissionId>();
  const voiceSourceIds = new Set<MessageId>();
  for (const msg of snapshot.messages) {
    if (isDirectDepartmentMessage(msg, snapshot)) continue;
    eligibleMsgs.set(msg.id, msg);
    if (msg.clientId.startsWith("voice-mode:")) voiceSourceIds.add(msg.id);
    const rMid = parseMissionReceiptClientId(msg.clientId);
    if (rMid) receiptMissionIdsInSegment.add(rMid);
  }
  const inTurnByParent = new Map<MessageId, Array<{ readonly msg: InboxMessage; readonly receipt: InTurnMessageReceipt }>>();
  const absorbedMsgIds = new Set<MessageId>();
  for (const rec of snapshot.inTurnReceipts ?? []) {
    if (rec.messageId === rec.parentMessageId || absorbedMsgIds.has(rec.messageId)) continue;
    const child = eligibleMsgs.get(rec.messageId);
    if (!child || !eligibleMsgs.has(rec.parentMessageId) || absorbedMsgIds.has(rec.parentMessageId)) continue;
    if (parseMissionReceiptClientId(child.clientId) !== null) continue;
    const list = inTurnByParent.get(rec.parentMessageId) ?? [];
    list.push({ msg: child, receipt: rec });
    inTurnByParent.set(rec.parentMessageId, list);
    absorbedMsgIds.add(rec.messageId);
  }

  const pushUserMessage = (m: InboxMessage, inTurnMode?: InTurnMessageReceipt["mode"]) => {
    if (isInternalHandoffMessage(m.clientId)) return;
    const lanePatch = m.chatLane ? { chatLane: m.chatLane } : {};
    const fileLabels = m.attachments.map(attId => {
      const art = artifactById.get(attId);
      return art ? `${art.title}（第 ${art.version} 版）` : `附件 ${attId.slice(0, 8)}`;
    });
    const importedFiles = m.importedFiles ?? [];
    const importedFileNames = importedFiles.map(f => f.name);
    chat.push({
      id: m.id,
      messageId: m.id,
      ...(m.clientId ? { clientId: m.clientId } : {}),
      ...(inTurnMode ? { inTurnMode } : {}),
      role: "user",
      time: formatMessageClock(m.createdAt),
      createdAt: m.createdAt,
      text: stripLegacySupplementContext(m.content),
      ...lanePatch,
      ...(fileLabels.length > 0 ? { files: fileLabels } : {}),
      ...(importedFileNames.length > 0 ? { importedFileNames } : {}),
      ...(importedFiles.length > 0 ? { importedFiles } : {}),
    });
  };

  for (const msg of snapshot.messages) {
    if (isDirectDepartmentMessage(msg, snapshot) || absorbedMsgIds.has(msg.id)) continue;
    const lanePatch = msg.chatLane ? { chatLane: msg.chatLane } : {};
    if (msg.clientId.startsWith(PROACTIVE_ACK_PREFIX) || msg.clientId.startsWith(PROACTIVE_REMINDER_PREFIX)) {
      const isVoiceReply = msg.clientId.startsWith(PROACTIVE_ACK_PREFIX) && (
        (msg.replyToId !== null && voiceSourceIds.has(msg.replyToId))
        || msg.clientId.endsWith("-voice-result")
      );
      if (isVoiceReply) {
        const tone = classifyProactiveAckTone(msg.content);
        chat.push({
          id: msg.id,
          messageId: msg.id,
          role: "gm",
          time: formatMessageClock(msg.createdAt),
          createdAt: msg.createdAt,
          text: sanitizePublicAssistantText(msg.content),
          isVoiceReply: true,
          ...(tone === "warn" ? { proactiveTone: "warn" } : {}),
          ...lanePatch,
        });
        continue;
      }
      const proactiveKind = msg.clientId.startsWith(PROACTIVE_REMINDER_PREFIX) ? "reminder" : "ack";
      const proactiveTone = proactiveKind === "ack" ? classifyProactiveAckTone(msg.content) : undefined;
      chat.push({
        id: msg.id,
        messageId: msg.id,
        role: "gm",
        time: formatMessageClock(msg.createdAt),
        createdAt: msg.createdAt,
        text: proactiveKind === "reminder" ? sanitizePublicAssistantText(msg.content) : msg.content,
        isSystemNotice: true,
        proactiveKind,
        ...(proactiveTone ? { proactiveTone } : {}),
        ...lanePatch,
      });
      continue;
    }
    const receiptMissionId = parseMissionReceiptClientId(msg.clientId);
    if (receiptMissionId !== null) {
      const msgReplies = repliesByMsg.get(msg.id) ?? [];
      const liveRun = snapshot.running.find(r => r.target.kind === "chat" && r.target.messageId === msg.id);
      const isFrontThinking = Boolean(liveRun && (liveRun.state === "running" || liveRun.state === "queued"));
      const receiptMission = missionById.get(receiptMissionId);
      const receiptText = msg.content.trim()
        || (receiptMission?.title
          ? `「${receiptMission.title}」已结项，请前往「文件」查看交付成品。`
          : "项目已结项，请前往「文件」查看交付成品。");
      const receiptStatusHint = msgReplies.length > 0
        ? undefined
        : isFrontThinking
          ? "正在由前台整理转达…"
          : "前台暂未在线，以上为系统自动核验的结项回执";
      attachedMissionIds.add(receiptMissionId);
      chat.push({
        id: `mission-receipt-${msg.id}`,
        messageId: msg.id,
        role: "gm",
        time: formatMessageClock(msg.createdAt),
        createdAt: msg.createdAt,
        text: receiptText,
        isSystemNotice: true,
        isCompletionReceipt: true,
        missionId: receiptMissionId,
        ...lanePatch,
        ...(receiptStatusHint ? { receiptStatusHint } : {}),
      });
      for (const rep of msgReplies) {
        const cleanReply = sanitizePublicAssistantText(rep.text);
        chat.push({
          id: `reply-${rep.runId}`,
          messageId: msg.id,
          role: "gm",
          time: formatMessageClock(rep.createdAt),
          createdAt: rep.createdAt,
          text: cleanReply || "项目已结项，详情见上方自动核验回执。",
          gmModelLabel: formatModelWithThinking(rep.receipt.route.selected, catalog),
          receipt: rep.receipt,
          missionId: receiptMissionId,
          ...lanePatch,
        });
      }
      continue;
    }

    pushUserMessage(msg);
    const absorbedChildren = inTurnByParent.get(msg.id);
    if (absorbedChildren?.length) {
      const ordered = [...absorbedChildren].sort((a, b) => (a.msg.createdAt - b.msg.createdAt) || (a.receipt.createdAt - b.receipt.createdAt));
      for (const item of ordered) pushUserMessage(item.msg, item.receipt.mode);
    }

    const msgReplies = repliesByMsg.get(msg.id) ?? [];
    const linkedMission = missionBySourceMsg.get(msg.id);
    const supplement = supplementByMsg.get(msg.id);
    const hasReceiptForLinkedMission = Boolean(linkedMission && receiptMissionIdsInSegment.has(linkedMission.id));

    let visibleReplies = msgReplies;
    if (hasReceiptForLinkedMission && linkedMission && msgReplies.length > 0) {
      const nonLinkedReplies = msgReplies.filter(rep => rep.missionId !== linkedMission.id);
      if (nonLinkedReplies.length < msgReplies.length) {
        if (nonLinkedReplies.length > 0) {
          visibleReplies = nonLinkedReplies;
        } else if (msgReplies.length > 1) {
          visibleReplies = msgReplies.slice(0, -1);
        } else if (isInternalHandoffMessage(msg.clientId)) {
          visibleReplies = [];
        }
      }
    }

    if (visibleReplies.length > 0) {
      let effectiveMissionId: MissionId | undefined = linkedMission?.id;
      for (const rep of visibleReplies) {
        if (rep.missionId) effectiveMissionId = rep.missionId;
      }
      if (effectiveMissionId) attachedMissionIds.add(effectiveMissionId);
      const pendingApproval = effectiveMissionId
        ? approvals.find(a => a.missionId === effectiveMissionId && a.state === "pending" && !attachedApprovalIds.has(a.id))
        : undefined;
      if (pendingApproval) attachedApprovalIds.add(pendingApproval.id);

      visibleReplies.forEach((rep, idx) => {
        const isLast = idx === visibleReplies.length - 1;
        const cleanReply = sanitizePublicAssistantText(rep.text);
        chat.push({
          id: `reply-${rep.runId}`,
          messageId: msg.id,
          role: "gm",
          time: formatMessageClock(rep.createdAt),
          createdAt: rep.createdAt,
          text: cleanReply || (effectiveMissionId ? "已安排对应小组开始推进这件事。" : "已收到并处理完成。"),
          gmModelLabel: formatModelWithThinking(rep.receipt.route.selected, catalog),
          receipt: rep.receipt,
          ...lanePatch,
          ...(isLast && effectiveMissionId ? { missionId: effectiveMissionId } : {}),
          ...(isLast && pendingApproval ? { approvalId: pendingApproval.id } : {}),
        });
      });
    } else if (hasReceiptForLinkedMission && linkedMission && isInternalHandoffMessage(msg.clientId)) {
      attachedMissionIds.add(linkedMission.id);
    } else if (supplement) {
      const targetMission = missionById.get(supplement.missionId);
      const targetTree = missionTrees[supplement.missionId] ?? completedTrees[supplement.missionId];
      chat.push({
        id: `supplement-${msg.id}`,
        messageId: msg.id,
        role: "gm",
        time: formatMessageClock(supplement.createdAt),
        createdAt: supplement.createdAt,
        text: formatSupplementReceiptText(supplement, targetMission, targetTree),
        isSystemNotice: true,
        supplementMissionId: supplement.missionId,
        ...lanePatch,
      });
    } else {
      const liveRun = snapshot.running.find(r => r.target.kind === "chat" && r.target.messageId === msg.id);
      const resInfo = messageResults[msg.id];
      const latestRun = liveRun ?? resInfo?.runs.at(-1);
      if (latestRun && (latestRun.state === "failed" || latestRun.state === "cancelled")) {
        const cancelled = isCancelledRun(latestRun);
        const modelLabel = formatModelWithThinking(msg.executiveModelSnapshot, catalog);
        const timeLabel = formatMessageClock(latestRun.createdAt);
        const diag = cancelled
          ? null
          : buildRunDiagnosticSummary({
              failureKey: latestRun.failureKey,
              modelLabel,
              time: timeLabel,
              runId: latestRun.id,
              scope: "chat",
            });
        chat.push({
          id: `err-${msg.id}`,
          messageId: msg.id,
          role: "gm",
          time: timeLabel,
          createdAt: latestRun.createdAt,
          text: cancelled ? "这条回复已中途停下。" : formatRunFailureText(latestRun.failureKey, "chat"),
          gmModelLabel: modelLabel,
          isError: !cancelled,
          ...lanePatch,
          ...(!cancelled && latestRun.failureKey ? { failureKey: latestRun.failureKey } : {}),
          ...(diag ? {
            diagnosticSummary: {
              stage: diag.stage,
              code: diag.code,
              copyText: diag.copyText,
            },
          } : {}),
        });
      } else if (linkedMission) {
        attachedMissionIds.add(linkedMission.id);
        const pendingApproval = approvals.find(
          a => a.missionId === linkedMission.id && a.state === "pending" && !attachedApprovalIds.has(a.id),
        );
        if (pendingApproval) attachedApprovalIds.add(pendingApproval.id);
        const doneText = linkedMission.controlState === "completed" && !hasReceiptForLinkedMission
          ? `「${linkedMission.title}」已完成并交付，请前往「文件」查看或导出成品。`
          : linkedMission.controlState === "cancelled"
            ? `「${linkedMission.title}」已取消。`
            : `已开启「${linkedMission.title}」并交给团队推进。`;
        chat.push({
          id: `mission-${linkedMission.id}`,
          messageId: msg.id,
          role: "gm",
          time: formatMessageClock(msg.createdAt),
          createdAt: msg.createdAt,
          text: doneText,
          gmModelLabel: formatModelWithThinking(msg.executiveModelSnapshot, catalog),
          missionId: linkedMission.id,
          ...lanePatch,
          ...(pendingApproval ? { approvalId: pendingApproval.id } : {}),
        });
      } else if (liveRun) {
        chat.push({
          id: `pending-${msg.id}`,
          messageId: msg.id,
          role: "gm",
          time: formatMessageClock(msg.createdAt),
          createdAt: msg.createdAt,
          text: "正在思考并连接模型渠道…",
          gmModelLabel: formatModelWithThinking(msg.executiveModelSnapshot, catalog),
          isPending: true,
          ...lanePatch,
        });
      }
    }
  }

  for (const rep of orphanReplies) {
    chat.push({
      id: `reply-${rep.runId}`,
      role: "gm",
      time: formatMessageClock(rep.createdAt),
      createdAt: rep.createdAt,
      text: sanitizePublicAssistantText(rep.text),
      gmModelLabel: formatModelWithThinking(rep.receipt.route.selected, catalog),
      receipt: rep.receipt,
      ...(rep.missionId ? { missionId: rep.missionId } : {}),
    });
  }

  if (currentSegmentMsgIds.size > 0) {
    for (const m of snapshot.missions) {
      if (attachedMissionIds.has(m.id) || !currentSegmentMsgIds.has(m.sourceMessageId)) continue;
      const pendingApproval = approvals.find(
        a => a.missionId === m.id && a.state === "pending" && !attachedApprovalIds.has(a.id),
      );
      if (pendingApproval) attachedApprovalIds.add(pendingApproval.id);
      chat.push({
        id: `active-mission-${m.id}`,
        role: "gm",
        time: missionNotes[m.id]?.updatedAt ?? "",
        text: `进行中的事项：${m.title}`,
        missionId: m.id,
        ...(pendingApproval ? { approvalId: pendingApproval.id } : {}),
      });
    }
  }

  return { chat, missionNotes };
}

import { memo, useCallback, useMemo, type MouseEvent as ReactMouseEvent } from "react";
import type {
  ApprovalId, ApprovalTrustSnapshot, ArtifactId, DepartmentView, MessageId, MissionId, ModelPick,
  RoleId, RunId,
} from "@pios/contracts";
import type { ChannelOption } from "../api/catalog.ts";
import { classifyProactiveAckTone } from "../api/chat-format.ts";
import { formatMessageClock, formatMessageFullTime } from "../api/context-menu.ts";
import { findMissionInProjection } from "../api/mission-artifacts.ts";
import type { RoleNameLookup } from "../api/supervision-format.ts";
import type { TeamProvisionDraft } from "../api/team-templates.ts";
import type {
  ApprovalDisplay, ChatItem, ConsoleProjection, ToolTraceEntry, UnresolvedEffectItem,
} from "../api/types.ts";
import { resolveChatItemStableKey } from "../state/optimistic-chat.ts";
import {
  ChatCompletionReceiptCard, ChatErrorBubble, ChatSupplementNotice, InlineConfirmCard,
  ModelReceiptBar, ThinkingIndicator, UnresolvedEffectCard,
} from "./ChatCards.tsx";
import { IconSwapSlot } from "./ActionIconButton.tsx";
import { MessageFooterBar, RegenerateMiniIcon, UserMessageBubble } from "./ChatMessageQuote.tsx";
import { AlertTriangleIcon, StopIcon, VolumeIcon } from "./Icons.tsx";
import { MarkdownText } from "./MarkdownText.tsx";
import { RoleAvatar } from "./RoleAvatar.tsx";
import { ToolTraceBlock } from "./ToolTraceBlock.tsx";

const EMPTY_TRACES: readonly ToolTraceEntry[] = [];
const EMPTY_UNRESOLVED: readonly UnresolvedEffectItem[] = [];

export function findPrecedingUserPrompt(items: readonly ChatItem[], replyIndex: number): string | null {
  for (let i = replyIndex - 1; i >= 0; i -= 1) {
    const candidate = items[i];
    if (!candidate) continue;
    if (candidate.role === "divider") return null;
    if (candidate.role === "user" && candidate.text.trim()) return candidate.text;
  }
  return null;
}

interface ChatUserRowProps {
  readonly item: ChatItem;
  readonly onCopyText: (text: string) => Promise<boolean>;
  readonly onQuoteText: (author: string, text: string) => void;
  readonly onEditResendText?: ((text: string) => void) | undefined;
  readonly onContextMenuText: (e: ReactMouseEvent, author: string, text: string) => void;
  readonly onRetryOptimistic?: ((clientId: string) => void | Promise<boolean>) | undefined;
  readonly onRestoreOptimistic?: ((clientId: string) => void) | undefined;
  readonly onDismissOptimistic?: ((clientId: string) => void) | undefined;
}

export const ChatUserRow = memo(function ChatUserRow({
  item,
  onCopyText,
  onQuoteText,
  onEditResendText,
  onContextMenuText,
  onRetryOptimistic,
  onRestoreOptimistic,
  onDismissOptimistic,
}: ChatUserRowProps) {
  const timeLabel = item.createdAt ? formatMessageClock(item.createdAt) : item.time;
  const fullTimeTitle = item.createdAt ? formatMessageFullTime(item.createdAt) : item.time;
  const handleCopy = useCallback(() => onCopyText(item.text), [onCopyText, item.text]);
  const handleQuote = useCallback(() => onQuoteText("我", item.text), [onQuoteText, item.text]);
  const handleEditResend = useCallback(() => onEditResendText?.(item.text), [onEditResendText, item.text]);
  const handleContextMenu = useCallback(
    (e: ReactMouseEvent) => onContextMenuText(e, "我", item.text),
    [onContextMenuText, item.text],
  );
  const clientId = item.clientId;
  const handleRetry = useCallback(() => {
    if (clientId) void onRetryOptimistic?.(clientId);
  }, [clientId, onRetryOptimistic]);
  const handleRestore = useCallback(() => {
    if (clientId) onRestoreOptimistic?.(clientId);
  }, [clientId, onRestoreOptimistic]);
  const handleDismiss = useCallback(() => {
    if (clientId) onDismissOptimistic?.(clientId);
  }, [clientId, onDismissOptimistic]);

  return (
    <UserMessageBubble
      text={item.text}
      timeLabel={timeLabel}
      fullTimeTitle={fullTimeTitle}
      importedFiles={item.importedFiles}
      importedFileNames={item.importedFileNames}
      artifactNames={item.files}
      inTurnMode={item.inTurnMode}
      sendStatus={item.sendStatus}
      sendErrorText={item.sendErrorText}
      onCopy={handleCopy}
      onQuote={handleQuote}
      onEditResend={onEditResendText ? handleEditResend : undefined}
      onContextMenu={handleContextMenu}
      onRetry={clientId && onRetryOptimistic ? handleRetry : undefined}
      onRestore={clientId && onRestoreOptimistic ? handleRestore : undefined}
      onDismiss={clientId && onDismissOptimistic ? handleDismiss : undefined}
    />
  );
});

interface ChatGmRowProps {
  readonly item: ChatItem;
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly channels: readonly ChannelOption[];
  readonly gmRoute: ModelPick;
  readonly roleNames: RoleNameLookup;
  readonly itemTraces: readonly ToolTraceEntry[];
  readonly missionUnresolved: readonly UnresolvedEffectItem[];
  readonly approval: ApprovalDisplay | null;
  readonly missionTrustable?: ApprovalTrustSnapshot["missionTrustable"] | undefined;
  readonly precedingUserPrompt?: string | null | undefined;
  readonly regenerateDisabled?: boolean | undefined;
  readonly onRegenerateReply?: ((promptText: string) => void) | undefined;
  readonly hasRunning: boolean;
  readonly hideMissionCard?: boolean;
  readonly voiceTtsEnabled: boolean;
  readonly isSpeaking: boolean;
  readonly speakBusy: boolean;
  readonly onSpeakText: (text: string, id: string) => void;
  readonly onCopyText: (text: string) => Promise<boolean>;
  readonly onQuoteText: (author: string, text: string) => void;
  readonly onContextMenuText: (e: ReactMouseEvent, author: string, text: string) => void;
  readonly onOpenTeamPlan?: ((draft: TeamProvisionDraft) => void) | undefined;
  readonly onPeekSpecialist: (roleId: RoleId) => void;
  readonly onGoFiles: (missionId?: MissionId, artifactId?: ArtifactId | null) => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onCancelMission: (id: MissionId) => void;
  readonly onRestoreMission?: ((id: MissionId) => void) | undefined;
  readonly onSetReplyMission: (id: MissionId | null) => void;
  readonly onConfirmEffects: (missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) => void;
  readonly onRespondApproval: (id: ApprovalId, approve: boolean, answer?: string, trustScope?: "once" | "mission") => void;
}

const ChatGmRow = memo(function ChatGmRow({
  item,
  data,
  channels,
  gmRoute,
  itemTraces,
  missionUnresolved,
  approval,
  missionTrustable,
  precedingUserPrompt = null,
  regenerateDisabled = false,
  onRegenerateReply,
  voiceTtsEnabled,
  isSpeaking,
  speakBusy,
  onSpeakText,
  onCopyText,
  onQuoteText,
  onContextMenuText,
  onOpenTeamPlan,
  onPeekSpecialist,
  onConfirmEffects,
  onRespondApproval,
}: ChatGmRowProps) {
  const timeLabel = item.createdAt ? formatMessageClock(item.createdAt) : item.time;
  const fullTimeTitle = item.createdAt ? formatMessageFullTime(item.createdAt) : item.time;
  const authorLabel = item.chatLane === "brain" ? "总控大脑" : "派司";

  const handleOpenCreatedDepartment = useCallback(
    (d: DepartmentView) => onPeekSpecialist(d.head.id),
    [onPeekSpecialist],
  );

  const isProactiveReminder = item.proactiveKind === "reminder";
  return (
    <div
      className={`msg-gm${isProactiveReminder ? " is-proactive-reminder" : ""}`}
      data-chat-item={item.id}
      data-chat-lane={item.chatLane}
      data-proactive-kind={item.proactiveKind}
    >
      <RoleAvatar roleKind="executive" size="md" thinking={Boolean(item.isPending)} />
      <div className="msg-gm-body">
        {isProactiveReminder && (
          <div className="proactive-chat-head">
            <span className="proactive-chat-badge" data-proactive-badge="reminder">
              <span className="proactive-chat-dot" aria-hidden="true" />
              主动提醒
            </span>
          </div>
        )}
        {item.chatLane === "brain" && (
          <div className="chat-lane-row">
            <span className="chat-lane-badge" data-lane-badge="brain">
              <span className="chat-lane-dot" aria-hidden="true" />
              总控大脑
            </span>
          </div>
        )}
        {itemTraces.length > 0 && <ToolTraceBlock traces={itemTraces} />}
        {item.isPending ? (
          <ThinkingIndicator />
        ) : item.isError ? (
          <ChatErrorBubble
            text={item.text}
            failureKey={item.failureKey}
            diagnosticSummary={item.diagnosticSummary}
            gmModelLabel={item.gmModelLabel}
            time={item.time}
          />
        ) : (
          <div
            className={`msg-gm-prose${isProactiveReminder ? " is-proactive-reminder-prose" : ""}`}
            onContextMenu={e => onContextMenuText(e, authorLabel, item.text)}
          >
            <MarkdownText
              text={item.text}
              onOpenTeamPlan={onOpenTeamPlan}
              teamPlanChannels={channels}
              teamPlanFallbackModel={gmRoute}
              teamPlanDepartments={data.snapshot.departments}
              onOpenCreatedDepartment={handleOpenCreatedDepartment}
            />
          </div>
        )}

        {missionUnresolved.map(u => (
          <UnresolvedEffectCard key={u.runId} item={u} onConfirm={onConfirmEffects} />
        ))}

        {approval && (
          <InlineConfirmCard
            approval={approval}
            missionTrustable={missionTrustable}
            onRespond={onRespondApproval}
          />
        )}

        {!item.isPending && (() => {
          const canRegen = Boolean(
            onRegenerateReply && !regenerateDisabled && precedingUserPrompt
            && !item.isSystemNotice && !item.isError && item.chatLane !== "brain" && !item.approvalId,
          );
          const showSpeak = Boolean(voiceTtsEnabled && !item.isError && item.text.trim());
          return (
            <MessageFooterBar
              align="left"
              timeLabel={timeLabel}
              fullTimeTitle={fullTimeTitle}
              copyText={item.isError ? "" : item.text}
              canQuote={!item.isError}
              pinned={isSpeaking}
              onCopy={() => onCopyText(item.text)}
              onQuote={() => onQuoteText(authorLabel, item.text)}
              extra={(canRegen || showSpeak) ? (
                <>
                  {canRegen && precedingUserPrompt && onRegenerateReply && (
                    <button
                      type="button"
                      className="msg-footer-btn is-icon-only"
                      data-msg-action="regenerate"
                      aria-label="换个说法重试"
                      title="换个说法重试"
                      onClick={e => {
                        e.stopPropagation();
                        onRegenerateReply(precedingUserPrompt);
                      }}
                    >
                      <RegenerateMiniIcon />
                    </button>
                  )}
                  {showSpeak && (
                    <button
                      type="button"
                      className={`msg-footer-btn is-icon-only${isSpeaking ? " is-speaking" : ""}`}
                      data-speak-msg={item.id}
                      aria-label={isSpeaking ? "停止朗读" : "朗读这条回复"}
                      title={isSpeaking ? "停止朗读" : "朗读这条回复"}
                      disabled={!isSpeaking && speakBusy}
                      onClick={() => onSpeakText(item.text, item.id)}
                    >
                      <IconSwapSlot icon={<VolumeIcon />} activeIcon={<StopIcon />} active={isSpeaking} />
                    </button>
                  )}
                </>
              ) : undefined}
              trailing={!item.receipt && item.gmModelLabel ? (
                <span className="msg-footer-model-tag">{item.gmModelLabel}</span>
              ) : undefined}
            />
          );
        })()}
        {item.receipt && <ModelReceiptBar receipt={item.receipt} time="" />}
      </div>
    </div>
  );
});

export interface ChatMessageListProps {
  readonly items: readonly ChatItem[];
  readonly streamedMessageIds: ReadonlySet<MessageId>;
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly channels: readonly ChannelOption[];
  readonly gmRoute: ModelPick;
  readonly execRoleId: RoleId;
  readonly roleNames: RoleNameLookup;
  readonly toolTraces: readonly ToolTraceEntry[];
  readonly voiceTtsEnabled: boolean;
  readonly speakingId: string | null;
  readonly voiceBusyKey: string | null;
  readonly onSpeakText: (text: string, id: string) => void;
  readonly onCopyText: (text: string) => Promise<boolean>;
  readonly onQuoteText: (author: string, text: string) => void;
  readonly onEditResendText?: ((text: string) => void) | undefined;
  readonly onRegenerateReply?: ((promptText: string) => void) | undefined;
  readonly regenerateDisabled?: boolean | undefined;
  readonly missionTrustable?: ApprovalTrustSnapshot["missionTrustable"] | undefined;
  readonly onContextMenuText: (e: ReactMouseEvent, author: string, text: string) => void;
  readonly onRetryOptimistic?: ((clientId: string) => void | Promise<boolean>) | undefined;
  readonly onRestoreOptimistic?: ((clientId: string) => void) | undefined;
  readonly onDismissOptimistic?: ((clientId: string) => void) | undefined;
  readonly onOpenTeamPlan?: ((draft: TeamProvisionDraft) => void) | undefined;
  readonly onPeekSpecialist: (roleId: RoleId) => void;
  readonly onGoFiles: (missionId?: MissionId, artifactId?: ArtifactId | null) => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onCancelMission: (id: MissionId) => void;
  readonly onRestoreMission?: ((id: MissionId) => void) | undefined;
  readonly onSetReplyMission: (id: MissionId | null) => void;
  readonly onConfirmEffects: (missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) => void;
  readonly onRespondApproval: (id: ApprovalId, approve: boolean, answer?: string, trustScope?: "once" | "mission") => void;
}

export const ChatMessageList = memo(function ChatMessageList({
  items,
  streamedMessageIds,
  isDemo,
  data,
  channels,
  gmRoute,
  execRoleId,
  roleNames,
  toolTraces,
  voiceTtsEnabled,
  speakingId,
  voiceBusyKey,
  onSpeakText,
  onCopyText,
  onQuoteText,
  onEditResendText,
  onRegenerateReply,
  regenerateDisabled = false,
  missionTrustable,
  onContextMenuText,
  onRetryOptimistic,
  onRestoreOptimistic,
  onDismissOptimistic,
  onOpenTeamPlan,
  onPeekSpecialist,
  onGoFiles,
  onPauseMission,
  onResumeMission,
  onCancelMission,
  onRestoreMission,
  onSetReplyMission,
  onConfirmEffects,
  onRespondApproval,
}: ChatMessageListProps) {
  const tracesByMsgId = useMemo(() => {
    const map = new Map<string, ToolTraceEntry[]>();
    for (const t of toolTraces) {
      if (!t.messageId || t.roleId !== execRoleId) continue;
      const list = map.get(t.messageId);
      if (list) list.push(t);
      else map.set(t.messageId, [t]);
    }
    return map;
  }, [toolTraces, execRoleId]);

  const unresolvedByMissionId = useMemo(() => {
    const map = new Map<MissionId, UnresolvedEffectItem[]>();
    for (const u of data.unresolvedEffects) {
      const list = map.get(u.missionId);
      if (list) list.push(u);
      else map.set(u.missionId, [u]);
    }
    return map;
  }, [data.unresolvedEffects]);

  const approvalById = useMemo(() => {
    const map = new Map<ApprovalId, ApprovalDisplay>();
    for (const a of data.approvals) {
      if (a.state !== "cancelled") map.set(a.id, a);
    }
    return map;
  }, [data.approvals]);

  const runningMissionIds = useMemo(() => {
    const set = new Set<MissionId>();
    for (const r of data.snapshot.running) {
      if (r.missionId && r.state === "running") set.add(r.missionId);
    }
    return set;
  }, [data.snapshot.running]);

  const completionReceiptMsgIds = useMemo(() => {
    const set = new Set<MessageId>();
    for (const it of items) {
      if (it.isCompletionReceipt && it.messageId) set.add(it.messageId);
    }
    return set;
  }, [items]);

  return (
    <>
      {items.map((item, idx) => {
        if (item.isPending && item.messageId && streamedMessageIds.has(item.messageId)) {
          return null;
        }
        const stableKey = resolveChatItemStableKey(item);
        if (item.role === "divider") {
          return <div key={stableKey} className="topic-divider"><span>{item.text}</span></div>;
        }
        if (item.role === "user") {
          return (
            <ChatUserRow
              key={stableKey}
              item={item}
              onCopyText={onCopyText}
              onQuoteText={onQuoteText}
              onEditResendText={onEditResendText}
              onContextMenuText={onContextMenuText}
              onRetryOptimistic={onRetryOptimistic}
              onRestoreOptimistic={onRestoreOptimistic}
              onDismissOptimistic={onDismissOptimistic}
            />
          );
        }
        if (item.isSystemNotice && item.proactiveKind !== "reminder") {
          const timeLabel = item.createdAt ? formatMessageClock(item.createdAt) : item.time;
          const fullTimeTitle = item.createdAt ? formatMessageFullTime(item.createdAt) : item.time;
          if (item.proactiveKind === "ack") {
            const ackTone = item.proactiveTone ?? classifyProactiveAckTone(item.text);
            const isWarn = ackTone === "warn";
            return (
              <div
                key={stableKey}
                className={`proactive-ack-row${isWarn ? " is-warn" : ""}`}
                data-proactive-kind="ack"
                data-proactive-tone={ackTone}
                data-proactive-msg={item.messageId ?? item.id}
                role="status"
              >
                <span className="proactive-ack-mark" aria-hidden="true">
                  {isWarn ? <AlertTriangleIcon /> : "✓"}
                </span>
                <span className="proactive-ack-text">{item.text}</span>
                {timeLabel && (
                  <span className="proactive-ack-time tabular" title={fullTimeTitle}>
                    {timeLabel}
                  </span>
                )}
              </div>
            );
          }
          if (item.isCompletionReceipt) {
            const receiptMission = item.missionId ? findMissionInProjection(data, item.missionId) : null;
            return (
              <ChatCompletionReceiptCard
                key={stableKey}
                text={item.text}
                timeLabel={timeLabel}
                fullTimeTitle={fullTimeTitle}
                messageId={item.messageId}
                missionId={item.missionId}
                missionTitle={receiptMission?.title}
                resultArtifactId={receiptMission?.resultArtifactId}
                statusHint={item.receiptStatusHint}
                onGoFiles={onGoFiles}
                onCopyText={onCopyText}
              />
            );
          }
          return (
            <ChatSupplementNotice
              key={stableKey}
              text={item.text}
              timeLabel={timeLabel}
              fullTimeTitle={fullTimeTitle}
              messageId={item.messageId}
              missionId={item.supplementMissionId}
            />
          );
        }
        const itemTraces = item.messageId ? (tracesByMsgId.get(item.messageId) ?? EMPTY_TRACES) : EMPTY_TRACES;
        const missionUnresolved = item.missionId
          ? (unresolvedByMissionId.get(item.missionId) ?? EMPTY_UNRESOLVED)
          : EMPTY_UNRESOLVED;
        const approval = item.approvalId ? (approvalById.get(item.approvalId) ?? null) : null;
        return (
          <ChatGmRow
            key={stableKey}
            item={item}
            isDemo={isDemo}
            data={data}
            channels={channels}
            gmRoute={gmRoute}
            roleNames={roleNames}
            itemTraces={itemTraces}
            missionUnresolved={missionUnresolved}
            approval={approval}
            missionTrustable={missionTrustable}
            precedingUserPrompt={findPrecedingUserPrompt(items, idx)}
            regenerateDisabled={regenerateDisabled}
            onRegenerateReply={onRegenerateReply}
            hasRunning={Boolean(item.missionId && runningMissionIds.has(item.missionId))}
            hideMissionCard={Boolean(item.messageId && completionReceiptMsgIds.has(item.messageId))}
            voiceTtsEnabled={voiceTtsEnabled}
            isSpeaking={speakingId === item.id}
            speakBusy={voiceBusyKey === `speak:${item.id}`}
            onSpeakText={onSpeakText}
            onCopyText={onCopyText}
            onQuoteText={onQuoteText}
            onContextMenuText={onContextMenuText}
            onOpenTeamPlan={onOpenTeamPlan}
            onPeekSpecialist={onPeekSpecialist}
            onGoFiles={onGoFiles}
            onPauseMission={onPauseMission}
            onResumeMission={onResumeMission}
            onCancelMission={onCancelMission}
            onRestoreMission={onRestoreMission}
            onSetReplyMission={onSetReplyMission}
            onConfirmEffects={onConfirmEffects}
            onRespondApproval={onRespondApproval}
          />
        );
      })}
    </>
  );
});

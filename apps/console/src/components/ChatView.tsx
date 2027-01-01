import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from "react";
import type {
  ApprovalId, ArtifactId, ImportedFileRef, ImportedFileSummary, IncidentId, MessageId, MissionId, ModelPick,
  PromptTemplateView, RoleId, RunId, TaskId, WorkProgress,
} from "@pios/contracts";
import { formatCacheHitBadge, type ChannelOption } from "../api/catalog.ts";
import {
  filterMainChatApprovals, resolveChatApprovalOwner,
} from "../api/chat-approvals-filter.ts";
import { resolveAttachmentFallbackPrompt } from "../api/chat-format.ts";
import { selectTopicHeadDecisions, type RespondHeadDecisionInput } from "../api/host-head-decisions.ts";
import { resolveExecutiveChatLaneState } from "../api/host-projection-chat.ts";
import {
  buildQuotedDraft, composeQuotedPrompt, copyPlainText, findAnchorHref,
  getSelectionBeforeRightClick, shouldAllowNativeContextMenu,
  type ContextMenuPoint, type MessageContextMenuRequest, type QuotedMessageDraft,
} from "../api/context-menu.ts";
import { findMissionInProjection } from "../api/mission-artifacts.ts";
import {
  buildMissionSupervisionSummary, buildRoleNameMap, type FormattedIncident,
} from "../api/supervision-format.ts";
import type { TeamProvisionDraft } from "../api/team-templates.ts";
import type { ChatItem, ConsoleProjection, StreamDraft, ToolTraceEntry } from "../api/types.ts";
import { sanitizePublicAssistantText } from "../api/unified-persona.ts";
import type { ActiveHostActionsByRun } from "../api/voice-control.ts";
import {
  mergeChatTimelineWithOptimistic, type ComposerDraftSnapshot, type OptimisticChatEntry,
} from "../state/optimistic-chat.ts";
import { resolveActiveRunIsCli, type RunControlTarget } from "../state/run-control-feedback.ts";
import type { SubmitChatOptions } from "../state/useOptimisticChat.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { usePresence } from "../utils/motion-exit.ts";
import { ActiveWorkSummaryBar, collectMainActiveWorkItems } from "./ActiveWorkSummaryBar.tsx";
import { BrowserTakeoverBanner, collectBrowserTakeoverAlerts } from "./BrowserTakeoverBanner.tsx";
import { ChatApprovalInline } from "./ChatApprovalInline.tsx";
import {
  ChatDragOverlay, ChatWelcomeEmpty, InlineConfirmCard, StreamingReplyCard, UnresolvedEffectCard,
} from "./ChatCards.tsx";
import { ChatComposer, type ChatComposerDraftBridge } from "./ChatComposer.tsx";
import { countAttachmentsByCategory } from "./ChatImageBar.tsx";
import { ChatMessageList } from "./ChatMessageList.tsx";
import { HeadDecisionCard } from "./HeadDecisionCard.tsx";

const OwnerEscalationCardList = lazy(() =>
  import("./OwnerEscalationCard.tsx").then(m => ({ default: m.OwnerEscalationCardList })),
);

const EMPTY_DISMISSED: ReadonlySet<string> = new Set();
const EMPTY_OPTIMISTIC: readonly OptimisticChatEntry[] = [];
const NOOP_CANCEL = async () => {};
const NOOP_ESCALATION = async () => false;
const NOOP_HEAD_DECISION = async () => false;

export function BrainBackgroundPill({ onOpenBrain }: { readonly onOpenBrain?: (() => void) | undefined }) {
  return (
    <div className="brain-bg-pill-bar">
      <button type="button" className="brain-bg-pill" data-brain-background-pill="true" onClick={() => onOpenBrain?.()}>
        <span className="brain-bg-pill-dot orca-dot-pulse" aria-hidden="true" />
        <span>正在深度思考中 · 可切直聊查看</span>
      </button>
    </div>
  );
}

interface ChatViewProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly onOpenDesktop: () => void;
  readonly activeStreams: readonly StreamDraft[];
  readonly activeHostActions?: ActiveHostActionsByRun | undefined;
  readonly toolTraces?: readonly ToolTraceEntry[] | undefined;
  readonly workProgress?: readonly WorkProgress[] | undefined;
  readonly dismissedWorkKeys?: ReadonlySet<string> | undefined;
  readonly onCancelAsyncTask?: ((id: string) => Promise<void>) | undefined;
  readonly onDismissWorkItem?: ((key: string) => void) | undefined;
  readonly onGoDepartments?: (() => void) | undefined;
  readonly piSession: PiSessionActions;
  readonly phase3: Phase3Actions;
  readonly channels: readonly ChannelOption[];
  readonly frontModel?: ModelPick | undefined;
  readonly prompts: readonly PromptTemplateView[];
  readonly replyMissionId: MissionId | null;
  readonly importBusyKey: string | null;
  readonly optimisticEntries?: readonly OptimisticChatEntry[] | undefined;
  readonly onRetryOptimistic?: ((clientId: string) => void | Promise<boolean>) | undefined;
  readonly onRestoreOptimistic?: ((clientId: string, onRestore: (draft: ComposerDraftSnapshot) => void) => void) | undefined;
  readonly onDismissOptimistic?: ((clientId: string) => void) | undefined;
  readonly onSelectExecutiveModel: (next: ModelPick) => void;
  readonly onSend: (
    text: string,
    artifactIds: readonly ArtifactId[],
    importedFiles: readonly ImportedFileRef[],
    options?: SubmitChatOptions,
  ) => Promise<boolean>;
  readonly onImportLocalFile: (file: File) => Promise<ImportedFileSummary | null>;
  readonly onRemoveImport: (id: string, name?: string) => Promise<boolean>;
  readonly onPreviewImport: (id: string) => void;
  readonly onTurnTopic: () => void;
  readonly onPauseMission: (id: MissionId) => void;
  readonly onResumeMission: (id: MissionId) => void;
  readonly onCancelMission: (id: MissionId) => void;
  readonly onRestoreMission?: ((id: MissionId) => void) | undefined;
  readonly onConfirmEffects: (missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) => void;
  readonly onRespondApproval: (id: ApprovalId, approve: boolean, answer?: string, trustScope?: "once" | "mission") => void;
  readonly headDecisionBusyId?: string | null | undefined;
  readonly onRespondHeadDecision?: ((input: RespondHeadDecisionInput) => Promise<boolean>) | undefined;
  readonly onPeekSpecialist: (roleId: RoleId) => void;
  readonly onGoFiles: (missionId?: MissionId, artifactId?: ArtifactId | null) => void;
  readonly onSetReplyMission: (id: MissionId | null) => void;
  readonly onOpenModelSettings: () => void;
  readonly onOpenVoiceSettings?: (() => void) | undefined;
  readonly onOpenPermissionsSettings?: (() => void) | undefined;
  readonly onOpenBrain?: (() => void) | undefined;
  readonly onOpenTeamPlan?: ((draft: TeamProvisionDraft) => void) | undefined;
  readonly onOpenBrowserTakeover?: ((roleId: RoleId) => void) | undefined;
  readonly onShowToast: (msg: string) => void;
  readonly permissions?: PermissionsActions | undefined;
  readonly workspaceDir?: string | null | undefined;
  readonly showWorkTray?: boolean | undefined;
  readonly hideMobileDesktopBtn?: boolean | undefined;
  readonly ownerEscalatedIncidents?: readonly FormattedIncident[] | undefined;
  readonly escalationBusyId?: string | null | undefined;
  readonly onOwnerRetryTask?: ((taskId: TaskId, opts?: { readonly incidentId?: IncidentId; readonly selection?: ModelPick; readonly note?: string }) => Promise<boolean>) | undefined;
  readonly onOwnerResolveIncident?: ((incidentId: IncidentId, note?: string) => Promise<boolean>) | undefined;
  readonly onMessageContextMenu?: ((pos: ContextMenuPoint, req: MessageContextMenuRequest) => void) | undefined;
}

export function pickLatestAssistantReply(chat: readonly ChatItem[]): { readonly id: string; readonly text: string } | null {
  for (let i = chat.length - 1; i >= 0; i -= 1) {
    const item = chat[i];
    if (
      item
      && item.role === "gm"
      && !item.approvalId
      && !item.isSystemNotice
      && !item.isPending
      && !item.isError
      && item.chatLane !== "brain"
      && item.text.trim().length > 0
    ) {
      const cleanText = sanitizePublicAssistantText(item.text);
      if (cleanText.trim().length > 0) {
        return { id: item.messageId ?? item.id, text: cleanText };
      }
    }
  }
  return null;
}

export function ChatView({
  isDemo, onOpenDesktop, data, activeStreams, activeHostActions, toolTraces = [], workProgress = [],
  dismissedWorkKeys, onCancelAsyncTask, onGoDepartments,
  piSession, phase3, channels, frontModel, prompts, replyMissionId, importBusyKey,
  optimisticEntries = EMPTY_OPTIMISTIC, onRetryOptimistic, onRestoreOptimistic, onDismissOptimistic,
  onSelectExecutiveModel, onSend, onImportLocalFile, onRemoveImport, onPreviewImport,
  onTurnTopic, onPauseMission, onResumeMission, onCancelMission, onRestoreMission,
  onConfirmEffects, onRespondApproval, headDecisionBusyId = null, onRespondHeadDecision,
  onPeekSpecialist, onGoFiles, onSetReplyMission,
  onOpenModelSettings, onOpenVoiceSettings, onOpenPermissionsSettings, onOpenBrain, onOpenTeamPlan,
  onOpenBrowserTakeover, onShowToast,
  permissions, workspaceDir, hideMobileDesktopBtn = false,
  ownerEscalatedIncidents, escalationBusyId = null, onOwnerRetryTask, onOwnerResolveIncident,
  onMessageContextMenu,
}: ChatViewProps) {
  const [viewDragOver, setViewDragOver] = useState(false);
  const [quotedDraft, setQuotedDraft] = useState<QuotedMessageDraft | null>(null);
  const quotedDraftRef = useRef<QuotedMessageDraft | null>(quotedDraft);
  quotedDraftRef.current = quotedDraft;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const dropIngestRef = useRef<((files: readonly File[]) => Promise<void>) | null>(null);
  const focusInputRef = useRef<(() => void) | null>(null);
  const draftBridgeRef = useRef<ChatComposerDraftBridge | null>(null);
  const clearViewDrag = useCallback(() => setViewDragOver(false), []);

  useEffect(() => {
    if (!viewDragOver) return;
    const reset = () => setViewDragOver(false);
    window.addEventListener("dragend", reset);
    window.addEventListener("drop", reset);
    return () => {
      window.removeEventListener("dragend", reset);
      window.removeEventListener("drop", reset);
    };
  }, [viewDragOver]);

  const handleViewDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!viewDragOver) setViewDragOver(true);
  };
  const handleViewDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setViewDragOver(false);
  };
  const handleViewDrop = (e: DragEvent<HTMLDivElement>) => {
    const list = e.dataTransfer?.files;
    if (!list || list.length === 0) { setViewDragOver(false); return; }
    e.preventDefault();
    e.stopPropagation();
    setViewDragOver(false);
    void dropIngestRef.current?.(Array.from(list));
  };

  const gmRoute = frontModel ?? data.snapshot.executive.profile.modelRoute;
  const execRoleId = data.snapshot.executive.id;
  const currentSegmentId = data.snapshot.company.segmentId;
  const roleNames = useMemo(() => buildRoleNameMap(data.snapshot), [data.snapshot]);
  const resolvedOwnerEscalations = useMemo(
    () => ownerEscalatedIncidents
      ?? Object.values(data.missionTrees).flatMap(t => buildMissionSupervisionSummary(t, roleNames).ownerEscalatedIncidents),
    [ownerEscalatedIncidents, data.missionTrees, roleNames],
  );
  const { frontStreams, escalatedBrainStreams, brainRunning, activeChatRunId } = useMemo(
    () => resolveExecutiveChatLaneState({ snapshot: data.snapshot, activeStreams, currentSegmentId }),
    [data.snapshot, activeStreams, currentSegmentId],
  );
  const mainStreams = useMemo(
    () => (escalatedBrainStreams.length === 0 ? frontStreams : [...frontStreams, ...escalatedBrainStreams]),
    [frontStreams, escalatedBrainStreams],
  );
  const activeRunIsCli = useMemo(
    () => resolveActiveRunIsCli({
      activeRunId: activeChatRunId,
      running: data.snapshot.running,
      fallbackRoute: gmRoute,
      channels,
    }),
    [activeChatRunId, data.snapshot.running, gmRoute, channels],
  );
  const runControlSending = useMemo(
    () => optimisticEntries.some(e => e.status === "sending" && Boolean(e.runControl)),
    [optimisticEntries],
  );
  const mergedChat = useMemo(
    () => mergeChatTimelineWithOptimistic(data.chat, optimisticEntries, currentSegmentId),
    [data.chat, optimisticEntries, currentSegmentId],
  );
  const topicHeadDecisions = useMemo(() => selectTopicHeadDecisions(data), [data]);
  const streamTextLen = mainStreams.reduce((sum, s) => sum + s.text.length, 0);
  const voiceTtsEnabled = Boolean(phase3.voiceConfig?.enabled && phase3.voiceConfig.ttsMode !== "off");

  useEffect(() => {
    setQuotedDraft(null);
    shouldAutoScrollRef.current = true;
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [currentSegmentId]);

  useEffect(() => {
    if (
      shouldAutoScrollRef.current
      && scrollRef.current
      && (mergedChat.length > 0 || mainStreams.length > 0 || piSession.chatApprovals.length > 0 || topicHeadDecisions.length > 0)
    ) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [mergedChat.length, mainStreams.length, streamTextLen, piSession.chatApprovals.length, topicHeadDecisions.length]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    shouldAutoScrollRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
  };

  const handleSend = useCallback((
    payload: string,
    artIds: readonly ArtifactId[] = [],
    importRefs: readonly ImportedFileRef[] = [],
    draftSnapshot?: ComposerDraftSnapshot,
    runControl?: RunControlTarget,
  ): Promise<boolean> => {
    const hasAttach = artIds.length > 0 || importRefs.length > 0;
    if (!payload.trim() && !hasAttach) return Promise.resolve(false);
    const effectiveQuote = draftSnapshot ? draftSnapshot.quotedDraft : quotedDraftRef.current;
    const finalText = composeQuotedPrompt(
      effectiveQuote,
      payload.trim() || resolveAttachmentFallbackPrompt(countAttachmentsByCategory(importRefs, artIds.length)),
    );
    setQuotedDraft(null);
    shouldAutoScrollRef.current = true;
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
    const onAutoRestoreDraft = (draft: ComposerDraftSnapshot): boolean => {
      const bridge = draftBridgeRef.current;
      if (!bridge || !bridge.isEmpty()) return false;
      bridge.restore(draft);
      return true;
    };
    return onSend(finalText, artIds, importRefs, {
      ...(draftSnapshot ? { draftSnapshot } : {}),
      ...(runControl ? { runControl } : {}),
      onAutoRestoreDraft,
    });
  }, [onSend]);

  const handleVoiceDirectSend = useCallback((spokenText: string): Promise<boolean> => {
    const clean = spokenText.trim();
    if (!clean) return Promise.resolve(false);
    shouldAutoScrollRef.current = true;
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
    return onSend(clean, [], []);
  }, [onSend]);

  const replyMission = useMemo(
    () => (replyMissionId ? data.snapshot.missions.find(m => m.id === replyMissionId) ?? null : null),
    [replyMissionId, data.snapshot.missions],
  );
  const renderedApprovalIds = useMemo(
    () => new Set(data.chat.map(item => item.approvalId).filter((id): id is ApprovalId => Boolean(id))),
    [data.chat],
  );
  const orphanPendingApprovals = useMemo(
    () => data.approvals.filter(a => a.state === "pending" && !renderedApprovalIds.has(a.id)),
    [data.approvals, renderedApprovalIds],
  );
  const renderedMissionIds = useMemo(
    () => new Set(
      data.chat
        .map(item => item.missionId)
        .filter((id): id is MissionId => Boolean(id && findMissionInProjection(data, id))),
    ),
    [data],
  );
  const orphanUnresolvedEffects = useMemo(
    () => data.unresolvedEffects.filter(u => !renderedMissionIds.has(u.missionId)),
    [data.unresolvedEffects, renderedMissionIds],
  );
  const approvalCtx = useMemo(() => ({
    snapshot: data.snapshot,
    streams: activeStreams,
    toolTraces,
    messageResults: data.messageResults,
    directTurns: phase3.directTurns,
  }), [data.snapshot, activeStreams, toolTraces, data.messageResults, phase3.directTurns]);
  const mainChatApprovals = useMemo(
    () => filterMainChatApprovals(piSession.chatApprovals, approvalCtx),
    [piSession.chatApprovals, approvalCtx],
  );
  const takeoverAlerts = useMemo(
    () => collectBrowserTakeoverAlerts(data.snapshot, data.scenes),
    [data.snapshot, data.scenes],
  );
  const streamedMessageIds = useMemo(
    () => new Set(mainStreams.map(s => s.messageId).filter((id): id is MessageId => Boolean(id))),
    [mainStreams],
  );
  const activeWorkItems = useMemo(
    () => collectMainActiveWorkItems(data, workProgress, dismissedWorkKeys ?? EMPTY_DISMISSED),
    [data, workProgress, dismissedWorkKeys],
  );
  const latestCacheHitLabel = useMemo(() => {
    for (let i = data.chat.length - 1; i >= 0; i -= 1) {
      const rec = data.chat[i]?.receipt;
      if (rec) {
        const label = formatCacheHitBadge(rec.usage);
        if (label) return label;
      }
    }
    return null;
  }, [data.chat]);

  const hasPendingApproval = useMemo(
    () => mainChatApprovals.some(a => a.state === "pending")
      || orphanPendingApprovals.length > 0
      || topicHeadDecisions.length > 0,
    [mainChatApprovals, orphanPendingApprovals, topicHeadDecisions],
  );
  const latestAssistantReply = useMemo(() => pickLatestAssistantReply(data.chat), [data.chat]);

  const handleCopyMessage = useCallback(
    (text: string): Promise<boolean> =>
      copyPlainText(text).then(ok => { onShowToast(ok ? "已复制全文" : "复制失败，请手动选中复制"); return ok; }),
    [onShowToast],
  );
  const handleQuoteMessage = useCallback((author: string, text: string) => {
    if (!text.trim()) return;
    setQuotedDraft(buildQuotedDraft(author, text));
    focusInputRef.current?.();
  }, []);
  const handleBubbleContextMenu = useCallback((e: ReactMouseEvent, author: string, text: string) => {
    if (!onMessageContextMenu || !text.trim()) return;
    if (shouldAllowNativeContextMenu(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    onMessageContextMenu(
      { x: e.clientX, y: e.clientY },
      {
        text,
        selectedText: getSelectionBeforeRightClick(e.currentTarget),
        linkHref: findAnchorHref(e.target),
        onQuote: () => handleQuoteMessage(author, text),
      },
    );
  }, [onMessageContextMenu, handleQuoteMessage]);
  const handleSpeakText = useCallback((text: string, id: string) => {
    void phase3.speakText(text, id);
  }, [phase3.speakText]);
  const handleRestoreFromBubble = useCallback((clientId: string) => {
    if (!onRestoreOptimistic) return;
    onRestoreOptimistic(clientId, draft => { draftBridgeRef.current?.restore(draft); });
  }, [onRestoreOptimistic]);
  const handleClearQuote = useCallback(() => setQuotedDraft(null), []);
  const handleRestoreQuote = useCallback((draft: QuotedMessageDraft | null) => setQuotedDraft(draft), []);
  const handleEditResendText = useCallback((rawText: string) => {
    if (!rawText.trim()) return;
    const replacedExisting = draftBridgeRef.current?.setDraftText(rawText) ?? false;
    if (replacedExisting) onShowToast("已填入原消息，修改后即可重新发送");
  }, [onShowToast]);
  const handleRegenerateReply = useCallback((promptText: string) => {
    if (activeChatRunId || frontStreams.length > 0 || !promptText.trim()) return;
    void handleSend(promptText, [], []);
  }, [activeChatRunId, frontStreams.length, handleSend]);
  const dragOverlayPresence = usePresence(viewDragOver, 150);

  return (
    <div
      className="chat-view"
      style={{ position: "relative" }}
      data-chat-drag-over={viewDragOver ? "true" : undefined}
      onDragOver={handleViewDragOver}
      onDragLeave={handleViewDragLeave}
      onDrop={handleViewDrop}
    >
      {dragOverlayPresence.rendered && <ChatDragOverlay exiting={dragOverlayPresence.state === "exiting"} />}
      {!hideMobileDesktopBtn && (
        <button className="ds-mobile-link btn btn-sm btn-soft" type="button" onClick={onOpenDesktop}>
          助理电脑 · 实时画面
        </button>
      )}
      <ActiveWorkSummaryBar
        scope="main"
        items={activeWorkItems}
        onSelectRole={onPeekSpecialist}
        onCancelAsyncTask={onCancelAsyncTask ?? NOOP_CANCEL}
        onOpenScene={onGoDepartments}
        sceneActionLabel="看小组"
      />
      <div className="chat-scroll scroller" ref={scrollRef} onScroll={handleScroll}>
        <div className="chat-stream">
          {mergedChat.length === 0 && mainStreams.length === 0 ? (
            <ChatWelcomeEmpty onQuickSend={msg => void handleSend(msg)} />
          ) : (
            <>
              <ChatMessageList
                items={mergedChat} streamedMessageIds={streamedMessageIds} isDemo={isDemo}
                data={data} channels={channels} gmRoute={gmRoute} execRoleId={execRoleId}
                roleNames={roleNames} toolTraces={toolTraces} voiceTtsEnabled={voiceTtsEnabled}
                speakingId={phase3.speakingId} voiceBusyKey={phase3.voiceBusyKey}
                onSpeakText={handleSpeakText} onCopyText={handleCopyMessage}
                onQuoteText={handleQuoteMessage} onEditResendText={handleEditResendText}
                onRegenerateReply={handleRegenerateReply}
                regenerateDisabled={Boolean(activeChatRunId || frontStreams.length > 0)}
                missionTrustable={piSession.approvalTrust?.missionTrustable}
                onContextMenuText={handleBubbleContextMenu}
                onRetryOptimistic={onRetryOptimistic}
                onRestoreOptimistic={onRestoreOptimistic ? handleRestoreFromBubble : undefined}
                onDismissOptimistic={onDismissOptimistic}
                onOpenTeamPlan={onOpenTeamPlan} onPeekSpecialist={onPeekSpecialist} onGoFiles={onGoFiles}
                onPauseMission={onPauseMission} onResumeMission={onResumeMission}
                onCancelMission={onCancelMission} onRestoreMission={onRestoreMission}
                onSetReplyMission={onSetReplyMission} onConfirmEffects={onConfirmEffects}
                onRespondApproval={onRespondApproval}
              />

              {orphanPendingApprovals.map(card => (
                <InlineConfirmCard
                  key={card.id}
                  approval={card}
                  missionTrustable={piSession.approvalTrust?.missionTrustable}
                  onRespond={onRespondApproval}
                />
              ))}

              {mainStreams
                .filter(draft => draft.messageId !== null || sanitizePublicAssistantText(draft.text).trim().length > 0)
                .map(draft => {
                  const streamTraces = toolTraces.filter(
                    t => t.runId === draft.runId || (draft.messageId !== null && t.messageId === draft.messageId),
                  );
                  return (
                    <StreamingReplyCard
                      key={draft.key} draft={draft} traces={streamTraces} unifiedPersona
                      teamPlanDepartments={data.snapshot.departments}
                      onOpenCreatedDepartment={dept => onPeekSpecialist(dept.head.id)}
                    />
                  );
                })}
            </>
          )}

          <BrowserTakeoverBanner alerts={takeoverAlerts} onOpenTakeover={onOpenBrowserTakeover} />

          {topicHeadDecisions.length > 0 && (
            <div className="chat-head-decisions" data-chat-head-decisions="true">
              {topicHeadDecisions.map(decision => (
                <HeadDecisionCard
                  key={decision.id}
                  decision={decision}
                  variant="chat"
                  busy={headDecisionBusyId === decision.id}
                  onRespond={onRespondHeadDecision ?? NOOP_HEAD_DECISION}
                />
              ))}
            </div>
          )}

          {resolvedOwnerEscalations.length > 0 && (
            <Suspense fallback={null}>
              <OwnerEscalationCardList
                incidents={resolvedOwnerEscalations} snapshot={data.snapshot}
                unresolvedEffects={data.unresolvedEffects} channels={channels} busyId={escalationBusyId}
                onRetryTask={onOwnerRetryTask ?? NOOP_ESCALATION}
                onResolveIncident={onOwnerResolveIncident ?? NOOP_ESCALATION}
              />
            </Suspense>
          )}

          {orphanUnresolvedEffects.length > 0 && (
            <div className="chat-orphan-unresolved" data-orphan-unresolved-effects="true">
              {orphanUnresolvedEffects.map(u => (
                <UnresolvedEffectCard key={u.runId} item={u} onConfirm={onConfirmEffects} />
              ))}
            </div>
          )}

          <ChatApprovalInline
            approvals={mainChatApprovals} busyId={piSession.approvalBusyId}
            ownerLabel={card => resolveChatApprovalOwner(card, approvalCtx).label}
            onRespond={(id, dec, scope) => piSession.respondChatApproval(id, dec, undefined, scope)}
          />
        </div>
      </div>

      {brainRunning && <BrainBackgroundPill onOpenBrain={onOpenBrain} />}

      <ChatComposer
        channels={channels} gmRoute={gmRoute} importedFiles={data.importedFiles}
        artifacts={data.artifacts} departments={data.snapshot.departments}
        skills={data.skillCatalog?.skills ?? []} prompts={prompts}
        replyMission={replyMission} activeChatRunId={activeChatRunId}
        activeHostActions={activeHostActions} currentSegmentId={currentSegmentId}
        hasPendingApproval={hasPendingApproval} hostControlDisabled={!data.settings.hostControl}
        latestAssistantReply={latestAssistantReply}
        activeRunIsCli={activeRunIsCli} runControlSending={runControlSending}
        importBusyKey={importBusyKey}
        piSession={piSession} phase3={phase3} permissions={permissions}
        workspaceDir={workspaceDir} latestCacheHitLabel={latestCacheHitLabel}
        onSelectExecutiveModel={onSelectExecutiveModel} onSend={handleSend}
        onDirectVoiceSend={handleVoiceDirectSend}
        onImportLocalFile={onImportLocalFile} onRemoveImport={onRemoveImport}
        onPreviewImport={onPreviewImport} onTurnTopic={onTurnTopic}
        onSetReplyMission={onSetReplyMission} onOpenModelSettings={onOpenModelSettings}
        onOpenVoiceSettings={onOpenVoiceSettings} onOpenPermissionsSettings={onOpenPermissionsSettings}
        onShowToast={onShowToast} externalDragOver={viewDragOver} onClearExternalDrag={clearViewDrag}
        dropIngestRef={dropIngestRef} quotedDraft={quotedDraft}
        onClearQuote={handleClearQuote} onRestoreQuote={handleRestoreQuote}
        focusInputRef={focusInputRef} draftBridgeRef={draftBridgeRef}
      />
    </div>
  );
}

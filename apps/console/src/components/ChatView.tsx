import { lazy, Suspense, useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from "react";
import type {
  ApprovalId, ArtifactId, ImportedFileRef, ImportedFileSummary, IncidentId, MissionId, ModelPick,
  PromptTemplateView, RoleId, RunId, TaskId, WorkProgress,
} from "@pios/contracts";
import { formatCacheHitBadge, type ChannelOption } from "../api/catalog.ts";
import {
  filterMainChatApprovals, resolveChatApprovalOwner,
} from "../api/chat-approvals-filter.ts";
import { resolveAttachmentFallbackPrompt } from "../api/chat-format.ts";
import { resolveExecutiveChatLaneState } from "../api/host-projection-chat.ts";
import {
  buildQuotedDraft, composeQuotedPrompt, copyPlainText, findAnchorHref, formatMessageClock,
  formatMessageFullTime, getSelectionBeforeRightClick, shouldAllowNativeContextMenu,
  type ContextMenuPoint, type MessageContextMenuRequest, type QuotedMessageDraft,
} from "../api/context-menu.ts";
import { findMissionDepartment, findMissionInProjection } from "../api/mission-artifacts.ts";
import {
  buildMissionSupervisionSummary, buildRoleNameMap, type FormattedIncident,
} from "../api/supervision-format.ts";
import type { TeamProvisionDraft } from "../api/team-templates.ts";
import type { ConsoleProjection, StreamDraft, ToolTraceEntry } from "../api/types.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { BackgroundWorkTray } from "./BackgroundWorkTray.tsx";
import { BrowserTakeoverBanner, collectBrowserTakeoverAlerts } from "./BrowserTakeoverBanner.tsx";
import { ChatApprovalInline } from "./ChatApprovalInline.tsx";
import {
  ChatDragOverlay, ChatErrorBubble, ChatSupplementNotice, ChatWelcomeEmpty, InlineConfirmCard,
  ModelReceiptBar, StreamingReplyCard, ThinkingIndicator, UnresolvedEffectCard,
} from "./ChatCards.tsx";
import { ChatComposer } from "./ChatComposer.tsx";
import { countAttachmentsByCategory } from "./ChatImageBar.tsx";
import { MessageFooterBar, UserMessageBubble } from "./ChatMessageQuote.tsx";
import { ChatMissionProgressCard } from "./ChatMissionProgressCard.tsx";
import { VolumeIcon } from "./Icons.tsx";
import { MarkdownText } from "./MarkdownText.tsx";
import { PixelCatAvatar } from "./PixelCatAvatar.tsx";
import { ToolTraceBlock } from "./ToolTraceBlock.tsx";

const OwnerEscalationCardList = lazy(() =>
  import("./OwnerEscalationCard.tsx").then(m => ({ default: m.OwnerEscalationCardList })),
);

const EMPTY_DISMISSED: ReadonlySet<string> = new Set();
const NOOP_CANCEL = async () => {};
const NOOP_DISMISS = () => {};
const NOOP_ESCALATION = async () => false;

export function BrainBackgroundPill({ onOpenBrain }: { readonly onOpenBrain?: (() => void) | undefined }) {
  return (
    <div className="brain-bg-pill-bar">
      <button type="button" className="brain-bg-pill" data-brain-background-pill="true" onClick={() => onOpenBrain?.()}>
        <span className="brain-bg-pill-dot orca-dot-pulse" aria-hidden="true" />
        <span>总控大脑后台推演中 · 点击查看</span>
      </button>
    </div>
  );
}

interface ChatViewProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly onOpenDesktop: () => void;
  readonly activeStreams: readonly StreamDraft[];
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
  readonly onSelectExecutiveModel: (next: ModelPick) => void;
  readonly onSend: (
    text: string,
    artifactIds: readonly ArtifactId[],
    importedFiles: readonly ImportedFileRef[],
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
  readonly onRespondApproval: (id: ApprovalId, approve: boolean, answer?: string) => void;
  readonly onPeekSpecialist: (roleId: RoleId) => void;
  readonly onGoFiles: (missionId?: MissionId, artifactId?: ArtifactId | null) => void;
  readonly onSetReplyMission: (id: MissionId | null) => void;
  readonly onOpenModelSettings: () => void;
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

export function ChatView({
  isDemo, onOpenDesktop, data, activeStreams, toolTraces = [], workProgress = [],
  dismissedWorkKeys, onCancelAsyncTask, onDismissWorkItem, onGoDepartments,
  piSession, phase3, channels, frontModel, prompts, replyMissionId, importBusyKey,
  onSelectExecutiveModel, onSend, onImportLocalFile, onRemoveImport, onPreviewImport,
  onTurnTopic, onPauseMission, onResumeMission, onCancelMission, onRestoreMission,
  onConfirmEffects, onRespondApproval, onPeekSpecialist, onGoFiles, onSetReplyMission,
  onOpenModelSettings, onOpenBrain, onOpenTeamPlan, onOpenBrowserTakeover, onShowToast,
  permissions, workspaceDir, showWorkTray = true, hideMobileDesktopBtn = false,
  ownerEscalatedIncidents, escalationBusyId = null, onOwnerRetryTask, onOwnerResolveIncident,
  onMessageContextMenu,
}: ChatViewProps) {
  const [sending, setSending] = useState(false);
  const [viewDragOver, setViewDragOver] = useState(false);
  const [quotedDraft, setQuotedDraft] = useState<QuotedMessageDraft | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const dropIngestRef = useRef<((files: readonly File[]) => Promise<void>) | null>(null);
  const focusInputRef = useRef<(() => void) | null>(null);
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
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setViewDragOver(false);
    }
  };

  const handleViewDrop = (e: DragEvent<HTMLDivElement>) => {
    const list = e.dataTransfer?.files;
    if (!list || list.length === 0) {
      setViewDragOver(false);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    setViewDragOver(false);
    void dropIngestRef.current?.(Array.from(list));
  };

  const gmRoute = frontModel ?? data.snapshot.executive.profile.modelRoute;
  const execRoleId = data.snapshot.executive.id;
  const roleNames = buildRoleNameMap(data.snapshot);
  const resolvedOwnerEscalations = ownerEscalatedIncidents
    ?? Object.values(data.missionTrees).flatMap(t => buildMissionSupervisionSummary(t, roleNames).ownerEscalatedIncidents);
  const currentSegmentId = data.snapshot.company.segmentId;
  const { frontStreams, brainRunning, activeChatRunId } = resolveExecutiveChatLaneState({
    snapshot: data.snapshot,
    activeStreams,
    currentSegmentId,
  });
  const streamTextLen = frontStreams.reduce((sum, s) => sum + s.text.length, 0);
  const voiceTtsEnabled = Boolean(phase3.voiceConfig?.enabled && phase3.voiceConfig.ttsMode !== "off");

  useEffect(() => {
    setQuotedDraft(null);
    shouldAutoScrollRef.current = true;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [currentSegmentId]);

  useEffect(() => {
    if (
      shouldAutoScrollRef.current
      && scrollRef.current
      && (data.chat.length > 0 || frontStreams.length > 0 || piSession.chatApprovals.length > 0)
    ) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [data.chat.length, frontStreams.length, streamTextLen, piSession.chatApprovals.length]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    shouldAutoScrollRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
  };

  const handleSend = async (
    payload: string,
    artIds: readonly ArtifactId[] = [],
    importRefs: readonly ImportedFileRef[] = [],
  ): Promise<boolean> => {
    const hasAttach = artIds.length > 0 || importRefs.length > 0;
    if ((!payload.trim() && !hasAttach) || sending) return false;
    const finalText = composeQuotedPrompt(
      quotedDraft,
      payload.trim() || resolveAttachmentFallbackPrompt(countAttachmentsByCategory(importRefs, artIds.length)),
    );
    setSending(true);
    try {
      const ok = await onSend(finalText, artIds, importRefs);
      if (ok) {
        setQuotedDraft(null);
        shouldAutoScrollRef.current = true;
        requestAnimationFrame(() => {
          if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        });
      }
      return ok;
    } finally {
      setSending(false);
    }
  };

  const replyMission = replyMissionId
    ? data.snapshot.missions.find(m => m.id === replyMissionId) ?? null
    : null;

  const renderedApprovalIds = new Set(
    data.chat.map(item => item.approvalId).filter((id): id is ApprovalId => Boolean(id)),
  );
  const orphanPendingApprovals = data.approvals.filter(
    a => a.state === "pending" && !renderedApprovalIds.has(a.id),
  );
  const renderedMissionIds = new Set(
    data.chat
      .map(item => item.missionId)
      .filter((id): id is MissionId => Boolean(id && findMissionInProjection(data, id))),
  );
  const orphanUnresolvedEffects = data.unresolvedEffects.filter(
    u => !renderedMissionIds.has(u.missionId),
  );
  const approvalCtx = {
    snapshot: data.snapshot,
    streams: activeStreams,
    toolTraces,
    messageResults: data.messageResults,
    directTurns: phase3.directTurns,
  };
  const mainChatApprovals = filterMainChatApprovals(piSession.chatApprovals, approvalCtx);
  const takeoverAlerts = collectBrowserTakeoverAlerts(data.snapshot, data.scenes);
  const streamedMessageIds = new Set(frontStreams.map(s => s.messageId).filter(Boolean));
  let latestCacheHitLabel: string | null = null;
  for (let i = data.chat.length - 1; i >= 0; i -= 1) {
    const rec = data.chat[i]?.receipt;
    if (rec) {
      latestCacheHitLabel = formatCacheHitBadge(rec.usage);
      if (latestCacheHitLabel) break;
    }
  }

  const handleCopyMessage = (text: string): Promise<boolean> =>
    copyPlainText(text).then(ok => { onShowToast(ok ? "已复制全文" : "复制失败，请手动选中复制"); return ok; });

  const handleQuoteMessage = (author: string, text: string) => {
    if (!text.trim()) return;
    setQuotedDraft(buildQuotedDraft(author, text));
    focusInputRef.current?.();
  };

  const handleBubbleContextMenu = (e: ReactMouseEvent, author: string, text: string) => {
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
  };

  return (
    <div
      className="chat-view"
      style={{ position: "relative" }}
      data-chat-drag-over={viewDragOver ? "true" : undefined}
      onDragOver={handleViewDragOver}
      onDragLeave={handleViewDragLeave}
      onDrop={handleViewDrop}
    >
      {viewDragOver && <ChatDragOverlay />}
      {!hideMobileDesktopBtn && (
        <button className="ds-mobile-link btn btn-sm btn-soft" type="button" onClick={onOpenDesktop}>
          助理电脑 · 实时画面
        </button>
      )}
      <div className="chat-scroll scroller" ref={scrollRef} onScroll={handleScroll}>
        <div className="chat-stream">
          {data.chat.length === 0 && frontStreams.length === 0 ? (
            <ChatWelcomeEmpty onQuickSend={msg => void handleSend(msg)} />
          ) : (
            <>
              {data.chat.map(item => {
                if (item.isPending && item.messageId && streamedMessageIds.has(item.messageId)) {
                  return null;
                }
                if (item.role === "divider") {
                  return <div key={item.id} className="topic-divider"><span>{item.text}</span></div>;
                }
                const timeLabel = item.createdAt ? formatMessageClock(item.createdAt) : item.time;
                const fullTimeTitle = item.createdAt ? formatMessageFullTime(item.createdAt) : item.time;
                if (item.role === "user") {
                  return (
                    <UserMessageBubble
                      key={item.id}
                      text={item.text}
                      timeLabel={timeLabel}
                      fullTimeTitle={fullTimeTitle}
                      importedFiles={item.importedFiles}
                      importedFileNames={item.importedFileNames}
                      artifactNames={item.files}
                      onCopy={() => handleCopyMessage(item.text)}
                      onQuote={() => handleQuoteMessage("我", item.text)}
                      onContextMenu={e => handleBubbleContextMenu(e, "我", item.text)}
                    />
                  );
                }

                if (item.isSystemNotice) {
                  return (
                    <ChatSupplementNotice
                      key={item.id}
                      text={item.text}
                      timeLabel={timeLabel}
                      fullTimeTitle={fullTimeTitle}
                      messageId={item.messageId}
                      missionId={item.supplementMissionId}
                    />
                  );
                }

                const mission = item.missionId ? findMissionInProjection(data, item.missionId) : null;
                const dept = mission ? findMissionDepartment(data, mission) : null;
                const note = mission ? data.missionNotes[mission.id] : undefined;
                const approval = item.approvalId
                  ? data.approvals.find(a => a.id === item.approvalId && a.state !== "cancelled") ?? null
                  : null;
                const missionUnresolved = mission
                  ? data.unresolvedEffects.filter(u => u.missionId === mission.id)
                  : [];
                const hasUnresolved = missionUnresolved.length > 0;
                const missionTree = mission
                  ? (data.missionTrees[mission.id] ?? data.completedMissionTrees?.[mission.id])
                  : undefined;
                const supervision = missionTree ? buildMissionSupervisionSummary(missionTree, roleNames) : null;
                const itemTraces = item.messageId
                  ? toolTraces.filter(t => t.messageId === item.messageId && t.roleId === execRoleId)
                  : [];

                return (
                  <div
                    key={item.id}
                    className="msg-gm"
                    data-chat-item={item.id}
                    data-chat-lane={item.chatLane}
                  >
                    <PixelCatAvatar variant="pios" size="md" thinking={Boolean(item.isPending)} />
                    <div className="msg-gm-body">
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
                          className="msg-gm-prose"
                          onContextMenu={e => handleBubbleContextMenu(e, item.chatLane === "brain" ? "总控大脑" : "派司", item.text)}
                        >
                          <MarkdownText
                            text={item.text} onOpenTeamPlan={onOpenTeamPlan}
                            teamPlanChannels={channels} teamPlanFallbackModel={gmRoute}
                            teamPlanDepartments={data.snapshot.departments}
                            onOpenCreatedDepartment={dept => onPeekSpecialist(dept.head.id)}
                          />
                        </div>
                      )}

                      {mission && (
                        <ChatMissionProgressCard
                          isDemo={isDemo}
                          mission={mission}
                          dept={dept}
                          note={note}
                          supervision={supervision}
                          hasUnresolved={hasUnresolved}
                          channels={channels}
                          fallbackModelLabel={item.gmModelLabel}
                          fallbackTime={item.time}
                          onPeekSpecialist={onPeekSpecialist}
                          onGoFiles={onGoFiles}
                          onPauseMission={onPauseMission} onResumeMission={onResumeMission}
                          hasRunning={data.snapshot.running.some(r => r.missionId === mission.id && r.state === "running")}
                          onCancelMission={onCancelMission} onRestoreMission={onRestoreMission}
                          onSetReplyMission={onSetReplyMission}
                        />
                      )}

                      {missionUnresolved.map(u => (
                        <UnresolvedEffectCard key={u.runId} item={u} onConfirm={onConfirmEffects} />
                      ))}

                      {approval && <InlineConfirmCard approval={approval} onRespond={onRespondApproval} />}

                      {!item.isPending && (
                        <MessageFooterBar
                          align="left"
                          timeLabel={timeLabel}
                          fullTimeTitle={fullTimeTitle}
                          copyText={item.isError ? "" : item.text}
                          canQuote={!item.isError}
                          onCopy={() => handleCopyMessage(item.text)}
                          onQuote={() => handleQuoteMessage(item.chatLane === "brain" ? "总控大脑" : "派司", item.text)}
                          extra={(
                            <>
                              {voiceTtsEnabled && !item.isError && item.text.trim() && (
                                <button
                                  type="button"
                                  className={`msg-speak-btn${phase3.speakingId === item.id ? " is-speaking" : ""}`}
                                  data-speak-msg={item.id}
                                  disabled={phase3.speakingId !== item.id && phase3.voiceBusyKey === `speak:${item.id}`}
                                  onClick={() => void phase3.speakText(item.text, item.id)}
                                >
                                  <VolumeIcon />
                                  <span>{phase3.speakingId === item.id ? "停止" : "朗读"}</span>
                                </button>
                              )}
                              {!item.receipt && !mission && item.gmModelLabel && (
                                <span className="msg-footer-model-tag">{item.gmModelLabel}</span>
                              )}
                            </>
                          )}
                        />
                      )}
                      {item.receipt && <ModelReceiptBar receipt={item.receipt} time="" />}
                    </div>
                  </div>
                );
              })}

              {orphanPendingApprovals.map(card => (
                <InlineConfirmCard key={card.id} approval={card} onRespond={onRespondApproval} />
              ))}

              {frontStreams
                .filter(draft => draft.messageId !== null || draft.text.trim().length > 0)
                .map(draft => {
                  const streamTraces = toolTraces.filter(
                    t => t.runId === draft.runId || (draft.messageId !== null && t.messageId === draft.messageId),
                  );
                  return <StreamingReplyCard
                    key={draft.key} draft={draft} traces={streamTraces}
                    teamPlanDepartments={data.snapshot.departments}
                    onOpenCreatedDepartment={dept => onPeekSpecialist(dept.head.id)}
                  />;
                })}
            </>
          )}

          <BrowserTakeoverBanner alerts={takeoverAlerts} onOpenTakeover={onOpenBrowserTakeover} />

          {resolvedOwnerEscalations.length > 0 && (
            <Suspense fallback={null}>
              <OwnerEscalationCardList
                incidents={resolvedOwnerEscalations}
                snapshot={data.snapshot}
                unresolvedEffects={data.unresolvedEffects}
                channels={channels}
                busyId={escalationBusyId}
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
            approvals={mainChatApprovals}
            busyId={piSession.approvalBusyId}
            ownerLabel={card => resolveChatApprovalOwner(card, approvalCtx).label}
            onRespond={piSession.respondChatApproval}
          />
        </div>
      </div>

      {showWorkTray && (
        <BackgroundWorkTray
          items={workProgress} dismissedKeys={dismissedWorkKeys ?? EMPTY_DISMISSED}
          onCancelAsyncTask={onCancelAsyncTask ?? NOOP_CANCEL}
          onDismissItem={onDismissWorkItem ?? NOOP_DISMISS}
          onOpenDepartments={onGoDepartments}
        />
      )}

      {brainRunning && <BrainBackgroundPill onOpenBrain={onOpenBrain} />}

      <ChatComposer
        channels={channels} gmRoute={gmRoute} importedFiles={data.importedFiles}
        artifacts={data.artifacts} skills={data.skillCatalog?.skills ?? []} prompts={prompts}
        replyMission={replyMission} activeChatRunId={activeChatRunId} importBusyKey={importBusyKey}
        sending={sending} piSession={piSession} phase3={phase3} permissions={permissions}
        workspaceDir={workspaceDir} latestCacheHitLabel={latestCacheHitLabel}
        onSelectExecutiveModel={onSelectExecutiveModel} onSend={handleSend}
        onImportLocalFile={onImportLocalFile} onRemoveImport={onRemoveImport}
        onPreviewImport={onPreviewImport} onTurnTopic={onTurnTopic}
        onSetReplyMission={onSetReplyMission} onOpenModelSettings={onOpenModelSettings}
        onShowToast={onShowToast} externalDragOver={viewDragOver} onClearExternalDrag={clearViewDrag}
        dropIngestRef={dropIngestRef} quotedDraft={quotedDraft}
        onClearQuote={() => setQuotedDraft(null)} focusInputRef={focusInputRef}
      />
    </div>
  );
}

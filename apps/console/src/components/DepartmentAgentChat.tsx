import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  type ArtifactId, type ConsoleSnapshot, type DepartmentView, type ImportedFileRef, type ImportedFileSummary,
  type MessageResult, type MissionId, type MissionTree, type ModelPick, type RoleId, type RoleView, type RunId,
} from "@pios/contracts";
import { mergeAgentChatTurns } from "../api/agent-chat-merge.ts";
import type { ChannelOption } from "../api/catalog.ts";
import { filterDirectChatApprovals } from "../api/chat-approvals-filter.ts";
import { buildRunDiagnosticSummary } from "../api/chat-format.ts";
import {
  buildQuotedDraft, copyPlainText, findAnchorHref, formatMessageClock,
  formatMessageFullTime, getSelectionBeforeRightClick, shouldAllowNativeContextMenu,
  type ContextMenuPoint, type MessageContextMenuRequest, type QuotedMessageDraft,
} from "../api/context-menu.ts";
import type { ChatHistoryEntry } from "../api/coordination-client.ts";
import type { TeamProvisionDraft } from "../api/team-templates.ts";
import { formatTakeoverReason } from "../api/tools-format.ts";
import { buildRoleWorklog } from "../api/role-worklog.ts";
import type { SpecialistScene, StreamDraft, ToolTraceEntry } from "../api/types.ts";
import {
  resolveDirectTurnStableKey, type DirectChatTurn, type DirectComposerDraftSnapshot,
} from "../state/optimistic-chat.ts";
import { resolveActiveRunIsCli, type RunControlTarget } from "../state/run-control-feedback.ts";
import type { CoordinationActions } from "../state/useCoordinationState.ts";
import type { PermissionsActions } from "../state/usePermissionsActions.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { BrowserTakeoverBanner } from "./BrowserTakeoverBanner.tsx";
import { ChatApprovalInline } from "./ChatApprovalInline.tsx";
import { ChatErrorBubble, ModelReceiptBar, ThinkingIndicator } from "./ChatCards.tsx";
import { useChatImageUpload } from "./ChatImageBar.tsx";
import { MessageFooterBar, UserMessageBubble } from "./ChatMessageQuote.tsx";
import { DepartmentAgentComposer, type DepartmentAgentDraftBridge } from "./DepartmentAgentComposer.tsx";
import { DepartmentMissionBanner } from "./DepartmentMissionBanner.tsx";
import { MarkdownText } from "./MarkdownText.tsx";
import { RoleAvatar } from "./RoleAvatar.tsx";
import { RoleWorklogPanel } from "./RoleWorklogPanel.tsx";
import { ToolTraceBlock } from "./ToolTraceBlock.tsx";

export type { AgentChatTurn } from "../api/agent-chat-merge.ts";
export { mergeAgentChatTurns } from "../api/agent-chat-merge.ts";

interface DepartmentAgentChatProps {
  readonly mode: "brain" | "role";
  readonly role: RoleView;
  readonly displayName: string;
  readonly modelLabel: string;
  readonly departmentArchived: boolean;
  readonly department?: DepartmentView | null | undefined;
  readonly snapshot: ConsoleSnapshot;
  readonly missionTrees?: Readonly<Record<string, MissionTree>> | undefined;
  readonly completedMissionTrees?: Readonly<Record<string, MissionTree>> | undefined;
  readonly messageResults?: Readonly<Record<string, MessageResult>> | undefined;
  readonly streams: readonly StreamDraft[];
  readonly toolTraces?: readonly ToolTraceEntry[] | undefined;
  readonly initialHistory?: readonly ChatHistoryEntry[] | undefined;
  readonly channels?: readonly ChannelOption[] | undefined;
  readonly fallbackModel?: ModelPick | undefined;
  readonly coordination?: CoordinationActions | undefined;
  readonly piSession?: PiSessionActions | undefined;
  readonly permissions?: PermissionsActions | undefined;
  readonly workspaceDir?: string | null | undefined;
  readonly isDepartmentWorkspace?: boolean | undefined;
  readonly scene?: SpecialistScene | null | undefined;
  readonly phase3: Phase3Actions;
  readonly onOpenTeamPlan?: ((draft: TeamProvisionDraft) => void) | undefined;
  readonly onOpenCreatedDepartment?: ((department: DepartmentView) => void) | undefined;
  readonly onOpenBrowserTakeover?: ((roleId: RoleId) => void) | undefined;
  readonly onSelectRole?: ((roleId: RoleId) => void) | undefined;
  readonly onGoFiles?: ((missionId: MissionId, artifactId?: ArtifactId | null) => void) | undefined;
  readonly onImportLocalFile?: ((file: File) => Promise<ImportedFileSummary | null>) | undefined;
  readonly onRemoveImport?: ((id: string, name?: string) => Promise<boolean>) | undefined;
  readonly onShowToast?: ((msg: string) => void) | undefined;
  readonly onMessageContextMenu?: ((pos: ContextMenuPoint, req: MessageContextMenuRequest) => void) | undefined;
}

const NOOP_IMPORT = async (): Promise<ImportedFileSummary | null> => null;
const NOOP_NOTIFY = () => {};

export function DepartmentAgentChat({
  mode, role, displayName, modelLabel, departmentArchived, department = null, snapshot,
  missionTrees, completedMissionTrees, messageResults, streams, toolTraces = [],
  initialHistory = [], channels, fallbackModel, coordination, piSession, permissions,
  workspaceDir, isDepartmentWorkspace = false, scene = null, phase3, onOpenTeamPlan,
  onOpenCreatedDepartment, onOpenBrowserTakeover, onSelectRole, onGoFiles,
  onImportLocalFile, onRemoveImport, onShowToast, onMessageContextMenu,
}: DepartmentAgentChatProps) {
  const [quotedDraft, setQuotedDraft] = useState<QuotedMessageDraft | null>(null);
  const [history, setHistory] = useState<readonly ChatHistoryEntry[]>(initialHistory);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [pendingDocs, setPendingDocs] = useState<readonly ImportedFileSummary[]>([]);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const draftBridgeRef = useRef<DepartmentAgentDraftBridge | null>(null);
  const stickBottomRef = useRef(true);

  const canChat = mode === "brain" || (role.status === "active" && !departmentArchived);
  const targetKey = mode === "brain" ? `brain:${snapshot.company.segmentId}` : `role:${role.id}`;
  const prevTargetKeyRef = useRef(targetKey);
  const loadedTargetKeyRef = useRef<string | null>(initialHistory.length > 0 ? targetKey : null);

  const attachDocs = useCallback((saved: readonly ImportedFileSummary[]) => {
    setPendingDocs(prev => {
      const seen = new Set(prev.map(d => d.id));
      return [...prev, ...saved.filter(d => !seen.has(d.id))];
    });
  }, []);

  const imgUpload = useChatImageUpload({
    onImportLocalFile: onImportLocalFile ?? NOOP_IMPORT,
    ...(onRemoveImport ? { onRemoveImport } : {}),
    onAttachDocuments: attachDocs,
    onNotify: onShowToast ?? NOOP_NOTIFY,
  });

  const loadAgentHistory = coordination?.loadAgentHistory;
  const refreshToolTraces = coordination?.refreshToolTraces;
  const completedMissionCount = snapshot.completedMissions?.length ?? 0;
  const messageResultsSig = useMemo(() => {
    if (!messageResults) return "";
    return Object.entries(messageResults)
      .map(([id, res]) => `${id}:${res.runs.length}:${res.runs.at(-1)?.state ?? ""}:${res.outputs.length}`)
      .join("|");
  }, [messageResults]);
  const roleRunningSig = useMemo(
    () => snapshot.running
      .filter(r => r.roleId === role.id)
      .map(r => `${r.id}:${r.attempt}:${r.state}`)
      .join("|"),
    [snapshot.running, role.id],
  );

  useEffect(() => {
    if (!loadAgentHistory || !refreshToolTraces) return;
    let active = true;
    const isInitialForTarget = loadedTargetKeyRef.current !== targetKey;
    if (isInitialForTarget) setHistoryLoading(true);
    const target = mode === "brain"
      ? ({ kind: "brain" } as const)
      : ({ kind: "role", roleId: role.id } as const);
    void loadAgentHistory(target, snapshot.company.segmentId).then(list => {
      if (active) {
        loadedTargetKeyRef.current = targetKey;
        setHistory(list);
      }
    }).finally(() => {
      if (active) setHistoryLoading(false);
    });
    void refreshToolTraces(role.id);
    return () => { active = false; };
  }, [
    loadAgentHistory,
    refreshToolTraces,
    mode,
    role.id,
    targetKey,
    snapshot.company.segmentId,
    snapshot.replies.length,
    snapshot.running.length,
    roleRunningSig,
    snapshot.missions.length,
    completedMissionCount,
    messageResultsSig,
  ]);

  useEffect(() => {
    setQuotedDraft(null);
    stickBottomRef.current = true;
    if (prevTargetKeyRef.current !== targetKey) {
      prevTargetKeyRef.current = targetKey;
      loadedTargetKeyRef.current = null;
      setHistory([]);
    }
  }, [targetKey]);

  const turns = useMemo(
    () => mergeAgentChatTurns({
      mode,
      role,
      snapshot,
      history,
      messageResults,
      streams,
      directTurns: phase3.directTurns,
    }),
    [mode, role, snapshot, history, messageResults, streams, phase3.directTurns],
  );

  const activeRunId: RunId | null = useMemo(() => {
    const liveStream = streams.find(s =>
      mode === "brain"
        ? (s.chatLane === "brain" && s.missionId === null)
        : (s.roleId === role.id && s.missionId === null),
    );
    if (liveStream) return liveStream.runId;
    const liveRun = snapshot.running.find(r => {
      if (r.target.kind !== "chat" || r.roleId !== role.id) return false;
      if (r.state !== "running" && r.state !== "queued") return false;
      if (mode === "brain") {
        const msgId = r.target.messageId;
        const msg = snapshot.messages.find(m => m.id === msgId)
          ?? history.find(h => h.message.id === msgId)?.message;
        return msg?.chatLane === "brain";
      }
      return true;
    });
    return liveRun?.id ?? null;
  }, [mode, role.id, streams, snapshot.running, snapshot.messages, history]);

  const scopedApprovals = useMemo(() => {
    if (!piSession || piSession.chatApprovals.length === 0) return [];
    const target = mode === "brain"
      ? ({ mode: "brain" } as const)
      : ({ mode: "role", roleId: role.id } as const);
    return filterDirectChatApprovals(piSession.chatApprovals, target, {
      snapshot,
      streams,
      toolTraces,
      messageResults,
      directTurns: phase3.directTurns,
      history,
    });
  }, [piSession, mode, role.id, snapshot, streams, toolTraces, messageResults, phase3.directTurns, history]);

  const roleWorklog = useMemo(
    () => mode === "role"
      ? buildRoleWorklog({
        role,
        department,
        snapshot,
        missionTrees,
        completedMissionTrees,
        streams,
        toolTraces,
      })
      : null,
    [mode, role, department, snapshot, missionTrees, completedMissionTrees, streams, toolTraces],
  );
  const hasRoleWorklog = Boolean(roleWorklog?.hasContent);

  useEffect(() => {
    if (
      stickBottomRef.current
      && feedRef.current
      && (turns.length > 0 || scopedApprovals.length > 0)
    ) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [turns, scopedApprovals.length]);

  const handleScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
  };

  const handleSubmitMessage = useCallback((
    payload: string,
    refs: readonly ImportedFileRef[],
    draftSnapshot?: DirectComposerDraftSnapshot,
    runControl?: RunControlTarget,
  ): Promise<boolean> => {
    stickBottomRef.current = true;
    requestAnimationFrame(() => {
      if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
    });
    const onAutoRestoreDraft = (draft: DirectComposerDraftSnapshot): boolean => {
      const bridge = draftBridgeRef.current;
      if (!bridge || !bridge.isEmpty()) return false;
      bridge.restore(draft);
      return true;
    };
    return phase3.sendDirectRoleMessage(role.id, displayName, payload, {
      ...(refs.length > 0 ? { importedFiles: refs } : {}),
      ...(mode === "brain" ? { chatLane: "brain" } : {}),
      ...(draftSnapshot ? { draftSnapshot } : {}),
      ...(runControl ? { runControl } : {}),
      onAutoRestoreDraft,
    });
  }, [phase3, role.id, displayName, mode]);

  const handleClearDocs = useCallback(() => setPendingDocs([]), []);
  const handleRestoreDocs = useCallback((docs: readonly ImportedFileSummary[]) => setPendingDocs(docs), []);
  const handleRestoreDirectBubble = useCallback((clientId: string) => {
    phase3.restoreDirectMessage?.(clientId, draft => { draftBridgeRef.current?.restore(draft); });
  }, [phase3]);

  const activeRunIsCli = useMemo(
    () => resolveActiveRunIsCli({
      activeRunId,
      running: snapshot.running,
      fallbackRoute: fallbackModel ?? role.profile.modelRoute,
      channels,
    }),
    [activeRunId, snapshot.running, fallbackModel, role.profile.modelRoute, channels],
  );
  const runControlSending = useMemo(
    () => phase3.directTurns.some(t => t.sendStatus === "sending" && Boolean(t.runControl)
      && (mode === "brain" ? t.chatLane === "brain" : (t.roleId === role.id && t.chatLane !== "brain"))),
    [phase3.directTurns, mode, role.id],
  );

  const removeDoc = (id: string) => {
    setPendingDocs(prev => prev.filter(d => d.id !== id));
    void onRemoveImport?.(id);
  };

  const directMetaLookup = useMemo(() => {
    const clientByMsgId = new Map<string, string>();
    for (const h of history) {
      if (h.message.clientId) clientByMsgId.set(h.message.id, h.message.clientId);
    }
    for (const m of snapshot.messages) {
      if (m.clientId) clientByMsgId.set(m.id, m.clientId);
    }
    const byId = new Map<string, DirectChatTurn>();
    const byMsgId = new Map<string, DirectChatTurn>();
    for (const dt of phase3.directTurns) {
      byId.set(dt.id, dt);
      if (dt.messageId) {
        byMsgId.set(dt.messageId, dt);
        if (dt.clientId) clientByMsgId.set(dt.messageId, dt.clientId);
      }
    }
    return { clientByMsgId, byId, byMsgId };
  }, [history, snapshot.messages, phase3.directTurns]);

  const renderedTurns = useMemo(
    () => turns
      .map(turn => {
        const directMeta = (turn.messageId ? directMetaLookup.byMsgId.get(turn.messageId) : undefined)
          ?? directMetaLookup.byId.get(turn.key);
        const clientId = (turn.messageId ? directMetaLookup.clientByMsgId.get(turn.messageId) : undefined)
          ?? directMeta?.clientId;
        const stableKey = resolveDirectTurnStableKey(clientId, turn.key);
        const sendStatus = directMeta && !turn.messageId ? directMeta.sendStatus : undefined;
        const sendErrorText = directMeta && !turn.messageId ? (directMeta.sendErrorText ?? undefined) : undefined;
        const traceMsgId = turn.replyDelegated ? null : (turn.replyMessageId ?? turn.messageId);
        const turnTraces = turn.replyDelegated ? [] : toolTraces.filter(t => {
          if (traceMsgId && t.messageId === traceMsgId) return t.roleId === role.id;
          if (turn.streamingRunId && t.runId === turn.streamingRunId) return true;
          return false;
        });
        const isOptimisticUnsent = sendStatus === "sending" || sendStatus === "failed";
        const hasReplySide = !turn.replyDelegated && !isOptimisticUnsent && Boolean(
          turn.reply || turn.streamingText !== null || turn.errorText || turn.pending || turnTraces.length > 0,
        );
        return { turn, turnTraces, hasReplySide, stableKey, clientId, sendStatus, sendErrorText };
      })
      .filter(({ turn, hasReplySide }) => !turn.hideUserBubble || hasReplySide),
    [turns, toolTraces, role.id, directMetaLookup],
  );

  const handleCopyMessage = (body: string): Promise<boolean> =>
    copyPlainText(body).then(ok => { onShowToast?.(ok ? "已复制全文" : "复制失败，请手动选中复制"); return ok; });

  const handleQuoteMessage = (author: string, body: string) => {
    if (!canChat || !body.trim()) return;
    setQuotedDraft(buildQuotedDraft(author, body));
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const handleBubbleContextMenu = (e: ReactMouseEvent, author: string, body: string) => {
    if (!onMessageContextMenu || !body.trim()) return;
    if (shouldAllowNativeContextMenu(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    onMessageContextMenu(
      { x: e.clientX, y: e.clientY },
      {
        text: body,
        selectedText: getSelectionBeforeRightClick(e.currentTarget),
        linkHref: findAnchorHref(e.target),
        onQuote: canChat ? () => handleQuoteMessage(author, body) : undefined,
      },
    );
  };

  const resolvedFallbackModel = fallbackModel ?? role.profile.modelRoute;
  const handleOpenCreatedDepartment = onOpenCreatedDepartment
    ?? (onSelectRole ? (dept: DepartmentView) => onSelectRole(dept.head.id) : undefined);

  return (
    <div
      className="agent-chat-shell agent-pane-enter"
      data-agent-chat={mode === "brain" ? "brain" : role.id}
      data-agent-history-count={renderedTurns.length}
      onDragOver={imgUpload.handleDragOver}
      onDragLeave={imgUpload.handleDragLeave}
      onDrop={imgUpload.handleDrop}
    >
      {mode === "role" && department && (
        <DepartmentMissionBanner
          department={department}
          currentRoleId={role.id}
          snapshot={snapshot}
          missionTrees={missionTrees}
          completedMissionTrees={completedMissionTrees}
          onSelectRole={onSelectRole}
          onGoFiles={onGoFiles}
        />
      )}

      <div className="agent-chat-feed scroller" ref={feedRef} onScroll={handleScroll}>
        {renderedTurns.length === 0 && !hasRoleWorklog && scopedApprovals.length === 0 ? (
          <div className="agent-chat-empty" data-worklog-empty="true">
            <RoleAvatar roleId={role.id} roleKind={mode === "brain" ? "executive" : role.kind} departmentId={department?.id} size="lg" />
            <strong>{historyLoading ? "正在读取对话记录…" : `直接与「${displayName}」对话`}</strong>
            <span style={{ fontSize: 13, lineHeight: 1.6 }}>
              {mode === "brain"
                ? "直连强模型总控大脑，适合复杂规划、深度推演与跨组统筹，不打扰主聊天窗口。"
                : "完整跨话题对话上下文、支持附带文件与实时查看工具执行步骤。"}
            </span>
          </div>
        ) : (
          <>
            {roleWorklog && roleWorklog.hasContent && (
              <RoleWorklogPanel
                worklog={roleWorklog}
                displayName={displayName}
                onSelectRole={onSelectRole}
                onGoFiles={onGoFiles}
              />
            )}

            {renderedTurns.map(({ turn, turnTraces, hasReplySide, stableKey, clientId, sendStatus, sendErrorText }) => {
              const turnClock = formatMessageClock(turn.createdAt);
              const turnFullTime = formatMessageFullTime(turn.createdAt);
              return (
                <div key={stableKey} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {!turn.hideUserBubble && (
                    <UserMessageBubble
                      text={turn.prompt}
                      timeLabel={turnClock}
                      fullTimeTitle={turnFullTime}
                      importedFiles={turn.importedFiles}
                      importedFileNames={turn.importedFileNames}
                      canQuote={canChat}
                      inTurnMode={turn.inTurnMode}
                      sendStatus={sendStatus}
                      sendErrorText={sendErrorText}
                      onCopy={() => handleCopyMessage(turn.prompt)}
                      onQuote={() => handleQuoteMessage("我", turn.prompt)}
                      onContextMenu={e => handleBubbleContextMenu(e, "我", turn.prompt)}
                      onRetry={clientId ? () => void phase3.retryDirectMessage(clientId) : undefined}
                      onRestore={clientId ? () => handleRestoreDirectBubble(clientId) : undefined}
                      onDismiss={clientId ? () => phase3.dismissDirectMessage(clientId) : undefined}
                    />
                  )}

                  {hasReplySide && (
                    <div className="msg-gm">
                      <RoleAvatar
                        roleId={role.id}
                        roleKind={mode === "brain" ? "executive" : role.kind}
                        departmentId={department?.id}
                        size="md"
                        thinking={Boolean(turn.pending || turn.streamingText !== null)}
                      />
                      <div className="msg-gm-body">
                        {turn.hideUserBubble && (
                          <div className="agent-handoff-tag" data-agent-handoff="true">前台转交</div>
                        )}
                        <ToolTraceBlock traces={turnTraces} />
                        {turn.reply ? (
                          <div className="msg-gm-prose" onContextMenu={e => handleBubbleContextMenu(e, displayName, turn.reply!)}>
                            <MarkdownText
                              text={turn.reply}
                              onOpenTeamPlan={onOpenTeamPlan}
                              teamPlanChannels={channels}
                              teamPlanFallbackModel={resolvedFallbackModel}
                              teamPlanDepartments={snapshot.departments}
                              onOpenCreatedDepartment={handleOpenCreatedDepartment}
                            />
                          </div>
                        ) : turn.streamingText !== null ? (
                          turn.streamingText.trim() ? (
                            <div className="msg-gm-prose stream-inline-wrap">
                              <MarkdownText
                                text={turn.streamingText}
                                onOpenTeamPlan={onOpenTeamPlan}
                                teamPlanChannels={channels}
                                teamPlanFallbackModel={resolvedFallbackModel}
                                teamPlanDepartments={snapshot.departments}
                                onOpenCreatedDepartment={handleOpenCreatedDepartment}
                              />
                              <span className="stream-cursor" aria-hidden="true" />
                            </div>
                          ) : <ThinkingIndicator />
                        ) : turn.errorText ? (
                          turn.isError ? (
                            <ChatErrorBubble
                              text={turn.errorText}
                              failureKey={turn.failureKey ?? undefined}
                              diagnosticSummary={buildRunDiagnosticSummary({
                                failureKey: turn.failureKey,
                                modelLabel,
                                time: turnClock,
                                scope: "chat",
                              })}
                              gmModelLabel={modelLabel}
                              time={turnClock}
                            />
                          ) : (
                            <div className="msg-gm-prose">{turn.errorText}</div>
                          )
                        ) : (
                          <ThinkingIndicator />
                        )}

                        {!turn.pending && turn.streamingText === null && (
                          <MessageFooterBar
                            align="left"
                            timeLabel={turnClock}
                            fullTimeTitle={turnFullTime}
                            copyText={turn.reply ?? ""}
                            canQuote={canChat && Boolean(turn.reply)}
                            onCopy={() => (turn.reply ? handleCopyMessage(turn.reply) : false)}
                            onQuote={() => { if (turn.reply) handleQuoteMessage(displayName, turn.reply); }}
                          />
                        )}
                        {turn.receipt && <ModelReceiptBar receipt={turn.receipt} time="" />}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {piSession && scopedApprovals.length > 0 && (
              <ChatApprovalInline
                approvals={scopedApprovals}
                busyId={piSession.approvalBusyId}
                ownerLabel={displayName}
                onRespond={(id, dec, scope) => piSession.respondChatApproval(id, dec, undefined, scope)}
              />
            )}
          </>
        )}
      </div>

      {mode === "role" && scene?.awaitingTakeover && (
        <BrowserTakeoverBanner
          compact
          alerts={[{
            roleId: role.id,
            roleTitle: displayName,
            reasonText: formatTakeoverReason(scene.liveBrowser?.takeoverReason ?? null),
          }]}
          onOpenTakeover={onOpenBrowserTakeover}
        />
      )}

      <DepartmentAgentComposer
        canChat={canChat} displayName={displayName} modelLabel={modelLabel}
        activeRunId={activeRunId} activeRunIsCli={activeRunIsCli} runControlSending={runControlSending}
        quotedDraft={quotedDraft} pendingDocs={pendingDocs}
        imgUpload={imgUpload} inputRef={inputRef} piSession={piSession} permissions={permissions}
        workspaceDir={workspaceDir} isDepartmentWorkspace={isDepartmentWorkspace}
        hasFileImport={Boolean(onImportLocalFile)}
        onClearQuote={() => setQuotedDraft(null)} onRestoreQuote={setQuotedDraft}
        onClearDocs={handleClearDocs} onRestoreDocs={handleRestoreDocs}
        onRemoveDoc={removeDoc} onShowToast={onShowToast} draftBridgeRef={draftBridgeRef}
        onSubmitMessage={handleSubmitMessage}
      />
    </div>
  );
}

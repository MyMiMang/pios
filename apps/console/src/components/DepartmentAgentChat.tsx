import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type {
  ConsoleSnapshot, ImportedFileRef, ImportedFileSummary, MessageResult,
  RoleView, RunId,
} from "@pios/contracts";
import { mergeAgentChatTurns } from "../api/agent-chat-merge.ts";
import { buildRunDiagnosticSummary, resolveAttachmentFallbackPrompt } from "../api/chat-format.ts";
import {
  buildQuotedDraft, composeQuotedPrompt, copyPlainText, findAnchorHref, formatMessageClock,
  formatMessageFullTime, getSelectionBeforeRightClick, shouldAllowNativeContextMenu,
  type ContextMenuPoint, type MessageContextMenuRequest, type QuotedMessageDraft,
} from "../api/context-menu.ts";
import type { ChatHistoryEntry } from "../api/coordination-client.ts";
import { toImportedFileRef } from "../api/tools-admin-format.ts";
import type { StreamDraft, ToolTraceEntry } from "../api/types.ts";
import type { CoordinationActions } from "../state/useCoordinationState.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import type { PiSessionActions } from "../state/usePiSessionActions.ts";
import { isImeEvent, useImeGuard } from "../utils/ime.ts";
import { ChatErrorBubble, ModelReceiptBar, ThinkingIndicator } from "./ChatCards.tsx";
import { ChatImageBar, useChatImageUpload } from "./ChatImageBar.tsx";
import { ChatQuoteBanner, MessageFooterBar, UserMessageBubble } from "./ChatMessageQuote.tsx";
import { ClipIcon, StopIcon } from "./Icons.tsx";
import { MarkdownText } from "./MarkdownText.tsx";
import { PixelCatAvatar } from "./PixelCatAvatar.tsx";
import { ToolTraceBlock } from "./ToolTraceBlock.tsx";

export type { AgentChatTurn } from "../api/agent-chat-merge.ts";
export { mergeAgentChatTurns } from "../api/agent-chat-merge.ts";

interface DepartmentAgentChatProps {
  readonly mode: "brain" | "role";
  readonly role: RoleView;
  readonly displayName: string;
  readonly modelLabel: string;
  readonly departmentArchived: boolean;
  readonly snapshot: ConsoleSnapshot;
  readonly messageResults?: Readonly<Record<string, MessageResult>> | undefined;
  readonly streams: readonly StreamDraft[];
  readonly toolTraces?: readonly ToolTraceEntry[] | undefined;
  readonly initialHistory?: readonly ChatHistoryEntry[] | undefined;
  readonly coordination?: CoordinationActions | undefined;
  readonly piSession?: PiSessionActions | undefined;
  readonly phase3: Phase3Actions;
  readonly onImportLocalFile?: ((file: File) => Promise<ImportedFileSummary | null>) | undefined;
  readonly onRemoveImport?: ((id: string, name?: string) => Promise<boolean>) | undefined;
  readonly onShowToast?: ((msg: string) => void) | undefined;
  readonly onMessageContextMenu?: ((pos: ContextMenuPoint, req: MessageContextMenuRequest) => void) | undefined;
}

const NOOP_IMPORT = async (): Promise<ImportedFileSummary | null> => null;
const NOOP_NOTIFY = () => {};

export function DepartmentAgentChat({
  mode,
  role,
  displayName,
  modelLabel,
  departmentArchived,
  snapshot,
  messageResults,
  streams,
  toolTraces = [],
  initialHistory = [],
  coordination,
  piSession,
  phase3,
  onImportLocalFile,
  onRemoveImport,
  onShowToast,
  onMessageContextMenu,
}: DepartmentAgentChatProps) {
  const [text, setText] = useState("");
  const [quotedDraft, setQuotedDraft] = useState<QuotedMessageDraft | null>(null);
  const [history, setHistory] = useState<readonly ChatHistoryEntry[]>(initialHistory);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [pendingDocs, setPendingDocs] = useState<readonly ImportedFileSummary[]>([]);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stickBottomRef = useRef(true);
  const ime = useImeGuard();

  const canChat = mode === "brain" || (role.status === "active" && !departmentArchived);
  const sending = phase3.directSendingRoleId === role.id;
  const targetKey = mode === "brain" ? `brain:${snapshot.company.segmentId}` : `role:${role.id}`;
  const prevTargetKeyRef = useRef(targetKey);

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

  useEffect(() => {
    if (!loadAgentHistory || !refreshToolTraces) return;
    let active = true;
    setHistoryLoading(true);
    const target = mode === "brain"
      ? ({ kind: "brain" } as const)
      : ({ kind: "role", roleId: role.id } as const);
    void loadAgentHistory(target, snapshot.company.segmentId).then(list => {
      if (active) setHistory(list);
    }).finally(() => {
      if (active) setHistoryLoading(false);
    });
    void refreshToolTraces(role.id);
    return () => { active = false; };
  }, [loadAgentHistory, refreshToolTraces, mode, role.id, snapshot.company.segmentId, snapshot.replies.length]);

  useEffect(() => {
    setQuotedDraft(null);
  }, [targetKey]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const h = Math.max(40, Math.min(150, el.scrollHeight));
    el.style.height = `${h}px`;
    el.style.overflowY = el.scrollHeight > 150 ? "auto" : "hidden";
  }, [text]);

  useEffect(() => {
    stickBottomRef.current = true;
    if (prevTargetKeyRef.current !== targetKey) {
      prevTargetKeyRef.current = targetKey;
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

  const missionLiveTraces = useMemo(
    () => mode === "role"
      ? toolTraces.filter(t => t.roleId === role.id && t.missionId !== null && t.status === "running")
      : [],
    [mode, role.id, toolTraces],
  );

  useEffect(() => {
    if (stickBottomRef.current && feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [turns, missionLiveTraces.length]);

  const handleScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
  };

  const attachCount = imgUpload.images.length + pendingDocs.length;
  const canSend = canChat && !sending && !imgUpload.uploading && (text.trim().length > 0 || attachCount > 0);

  const handleSubmit = async () => {
    if (!canSend) return;
    const raw = text.trim();
    const payload = composeQuotedPrompt(
      quotedDraft,
      raw || resolveAttachmentFallbackPrompt({
        imageCount: imgUpload.images.length,
        fileCount: pendingDocs.length,
      }),
    );
    const refs: readonly ImportedFileRef[] = [
      ...imgUpload.images.map(i => i.ref),
      ...pendingDocs.map(toImportedFileRef),
    ];
    const ok = await phase3.sendDirectRoleMessage(role.id, displayName, payload, {
      ...(refs.length > 0 ? { importedFiles: refs } : {}),
      ...(mode === "brain" ? { chatLane: "brain" } : {}),
    });
    if (ok) {
      setText("");
      setQuotedDraft(null);
      setPendingDocs([]);
      imgUpload.clearImages();
      stickBottomRef.current = true;
    }
  };

  const handleRunControl = async (action: "steer" | "followUp") => {
    if (!piSession || !activeRunId || !text.trim() || piSession.runControlBusy) return;
    const outgoing = composeQuotedPrompt(quotedDraft, text);
    const ok = action === "steer"
      ? await piSession.steerActiveRun(activeRunId, outgoing)
      : await piSession.followUpActiveRun(activeRunId, outgoing);
    if (ok) {
      setText("");
      setQuotedDraft(null);
    }
  };

  const removeDoc = (id: string) => {
    setPendingDocs(prev => prev.filter(d => d.id !== id));
    void onRemoveImport?.(id);
  };

  const renderedTurns = useMemo(
    () => turns
      .map(turn => {
        const turnTraces = toolTraces.filter(t => {
          if (turn.messageId && t.messageId === turn.messageId) {
            return t.roleId === role.id;
          }
          if (turn.streamingRunId && t.runId === turn.streamingRunId) return true;
          return false;
        });
        const hasReplySide = Boolean(
          turn.reply || turn.streamingText !== null || turn.errorText || turn.pending || turnTraces.length > 0,
        );
        return { turn, turnTraces, hasReplySide };
      })
      .filter(({ turn, hasReplySide }) => !turn.hideUserBubble || hasReplySide),
    [turns, toolTraces, role.id],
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

  return (
    <div
      className="agent-chat-shell agent-pane-enter"
      data-agent-chat={mode === "brain" ? "brain" : role.id}
      data-agent-history-count={renderedTurns.length}
      onDragOver={imgUpload.handleDragOver}
      onDragLeave={imgUpload.handleDragLeave}
      onDrop={imgUpload.handleDrop}
    >
      <div className="agent-chat-feed scroller" ref={feedRef} onScroll={handleScroll}>
        {renderedTurns.length === 0 && missionLiveTraces.length === 0 ? (
          <div className="agent-chat-empty">
            <PixelCatAvatar variant={mode === "brain" ? "pios" : (role.kind === "head" ? "lead" : "member")} size="lg" />
            <strong>{historyLoading ? "正在读取对话记录…" : `直接与「${displayName}」对话`}</strong>
            <span style={{ fontSize: 13, lineHeight: 1.6 }}>
              {mode === "brain"
                ? "直连强模型总控大脑，适合复杂规划、深度推演与跨组统筹，不打扰主聊天窗口。"
                : "完整跨话题对话上下文、支持附带文件与实时查看工具执行步骤。"}
            </span>
          </div>
        ) : (
          <>
            {renderedTurns.map(({ turn, turnTraces, hasReplySide }) => {
              const turnClock = formatMessageClock(turn.createdAt);
              const turnFullTime = formatMessageFullTime(turn.createdAt);
              return (
              <div key={turn.key} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {!turn.hideUserBubble && (
                  <UserMessageBubble
                    text={turn.prompt}
                    timeLabel={turnClock}
                    fullTimeTitle={turnFullTime}
                    importedFileNames={turn.importedFileNames}
                    canQuote={canChat}
                    onCopy={() => handleCopyMessage(turn.prompt)}
                    onQuote={() => handleQuoteMessage("我", turn.prompt)}
                    onContextMenu={e => handleBubbleContextMenu(e, "我", turn.prompt)}
                  />
                )}

                {hasReplySide && (
                  <div className="msg-gm">
                    <PixelCatAvatar
                      variant={mode === "brain" ? "pios" : (role.kind === "head" ? "lead" : "member")}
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
                          <MarkdownText text={turn.reply} />
                        </div>
                      ) : turn.streamingText !== null ? (
                        turn.streamingText.trim() ? (
                          <div className="msg-gm-prose stream-inline-wrap">
                            <MarkdownText text={turn.streamingText} />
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

            {missionLiveTraces.length > 0 && (
              <div className="notice-box" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <strong style={{ fontSize: 12.5, color: "var(--text-primary)" }}>
                  {displayName} 当前正在执行小组任务
                </strong>
                <ToolTraceBlock traces={missionLiveTraces} defaultExpanded />
              </div>
            )}
          </>
        )}
      </div>

      <div className="agent-chat-composer-wrap">
        {canChat ? (
          <div className={`composer-box${imgUpload.dragOver ? " is-drag-over" : ""}`} style={{ maxWidth: "none" }}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: "none" }}
              onChange={e => {
                const list = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = "";
                if (list.length > 0) void imgUpload.ingestMixedFiles(list);
              }}
            />

            {pendingDocs.length > 0 && (
              <div className="composer-chips">
                {pendingDocs.map(doc => (
                  <span key={doc.id} className="c-chip import">
                    附件：{doc.name}
                    <button type="button" aria-label={`移除附件 ${doc.name}`} onClick={() => removeDoc(doc.id)}>×</button>
                  </span>
                ))}
              </div>
            )}

            <ChatQuoteBanner quote={quotedDraft} onClear={() => setQuotedDraft(null)} />

            <ChatImageBar
              images={imgUpload.images}
              uploading={imgUpload.uploading}
              modelSupportsImage
              onRemove={imgUpload.removeImage}
            />

            <textarea
              ref={inputRef}
              className="composer-input"
              rows={1}
              value={text}
              onChange={e => setText(e.target.value)}
              onPaste={imgUpload.handlePaste}
              onCompositionStart={ime.onCompositionStart}
              onCompositionEnd={ime.onCompositionEnd}
              onKeyDown={e => {
                if (e.key === "Escape" && !isImeEvent(e, ime) && quotedDraft) {
                  e.preventDefault();
                  setQuotedDraft(null);
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey && !isImeEvent(e, ime)) {
                  e.preventDefault();
                  if (activeRunId) {
                    if (piSession && text.trim()) void handleRunControl("steer");
                  } else {
                    void handleSubmit();
                  }
                }
              }}
              placeholder={
                activeRunId
                  ? `${displayName} 正在回复：输入可「插话」调整或「排队接着做」…`
                  : `直接给 ${displayName} 发消息，支持拖入文件或粘贴截图…`
              }
              aria-label={`给 ${displayName} 发消息`}
            />

            <div className="composer-foot">
              <div className="composer-left">
                {onImportLocalFile && (
                  <button
                    type="button"
                    className="icon-action"
                    disabled={imgUpload.uploading}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <ClipIcon /> 附件{attachCount > 0 ? ` (${attachCount})` : ""}
                  </button>
                )}
                <span className="field-help">{modelLabel}</span>
              </div>
              <div className="composer-right-actions">
                {activeRunId && piSession ? (
                  <>
                    {text.trim() && (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-soft"
                          disabled={piSession.runControlBusy}
                          onClick={() => void handleRunControl("followUp")}
                        >
                          排队接着做
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={piSession.runControlBusy}
                          onClick={() => void handleRunControl("steer")}
                        >
                          插话
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-ghost"
                      disabled={piSession.runControlBusy}
                      onClick={() => void piSession.abortActiveRun(activeRunId)}
                    >
                      <StopIcon /> 停止
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="send-circle"
                    aria-label={sending ? "发送中" : "发送"}
                    title="发送"
                    disabled={!canSend}
                    onClick={() => void handleSubmit()}
                  >
                    ↑
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="notice-box" style={{ textAlign: "center" }}>
            该成员已停用或所属小组已归档，当前仅保留历史记录查看。
          </div>
        )}
      </div>
    </div>
  );
}

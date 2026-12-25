import { useEffect, useMemo, useRef, useState } from "react";
import type { ConsoleSnapshot, MessageId, MessageResult, RoleView } from "@pios/contracts";
import { formatRunFailureText, isCancelledRun, resolveMessageOwnerRoleId } from "../api/chat-format.ts";
import type { OptimisticSendStatus, StreamDraft } from "../api/types.ts";
import { resolveDirectTurnStableKey, type DirectComposerDraftSnapshot } from "../state/optimistic-chat.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { isImeEvent, useImeGuard } from "../utils/ime.ts";
import { MarkdownText } from "./MarkdownText.tsx";

interface DepartmentLiveStreamProps {
  readonly role: RoleView;
  readonly streams: readonly StreamDraft[];
}

/** Displays live streaming text for mission tasks of the selected role (direct chat streams render below). */
export function DepartmentLiveStream({ role, streams }: DepartmentLiveStreamProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const roleStreams = useMemo(
    () => streams.filter(s => s.roleId === role.id && s.missionId !== null),
    [streams, role.id],
  );

  useEffect(() => {
    if (scrollRef.current && roleStreams.length > 0) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [roleStreams]);

  if (roleStreams.length === 0) return null;

  return (
    <section className="dept-live-stream" data-role-live-stream={role.id} aria-live="polite">
      <div className="dept-live-stream-head">
        <span className="dot accent" />
        <strong>{roleStreams[0]?.roleTitle || role.profile.title} · 正在实时输出</strong>
        <span className="tag tag-accent">进行中</span>
      </div>
      <div ref={scrollRef} className="dept-live-stream-body scroller">
        {roleStreams.map(draft => (
          <div key={draft.key} className="dept-live-stream-chunk">
            {draft.text.trim() ? (
              <div className="msg-gm-prose">
                <MarkdownText text={draft.text} />
                <span className="stream-caret" aria-hidden="true" />
              </div>
            ) : (
              <div className="field-help">正在思考并组织步骤…</div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

interface DepartmentDirectChatProps {
  readonly role: RoleView;
  readonly departmentArchived: boolean;
  readonly snapshot: ConsoleSnapshot;
  readonly messageResults?: Readonly<Record<string, MessageResult>> | undefined;
  readonly streams: readonly StreamDraft[];
  readonly phase3: Phase3Actions;
}

interface MergedDirectItem {
  readonly key: string;
  readonly clientId?: string | undefined;
  readonly sendStatus?: OptimisticSendStatus | undefined;
  readonly sendErrorText?: string | undefined;
  readonly messageId: MessageId | null;
  readonly prompt: string;
  readonly reply: string | null;
  readonly errorText: string | null;
  readonly isError: boolean;
  readonly streamingText: string | null;
  readonly createdAt: number;
  readonly pending: boolean;
}

function fmtHHMM(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function DepartmentDirectChat({
  role,
  departmentArchived,
  snapshot,
  messageResults,
  streams,
  phase3,
}: DepartmentDirectChatProps) {
  const [draft, setDraft] = useState("");
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const ime = useImeGuard();
  const listRef = useRef<HTMLDivElement | null>(null);
  const canChat = role.status === "active" && !departmentArchived;

  const items = useMemo<readonly MergedDirectItem[]>(() => {
    const replyByMsgId = new Map<MessageId, string>();
    for (const rep of snapshot.replies) {
      if (rep.messageId) {
        const prev = replyByMsgId.get(rep.messageId);
        replyByMsgId.set(rep.messageId, prev ? `${prev}\n\n${rep.text}` : rep.text);
      }
    }
    const streamByMsgId = new Map<MessageId, StreamDraft>();
    for (const st of streams) {
      if (st.messageId) streamByMsgId.set(st.messageId, st);
    }

    const byMsgId = new Map<MessageId, MergedDirectItem>();
    const standalone: MergedDirectItem[] = [];

    for (const msg of snapshot.messages) {
      if (resolveMessageOwnerRoleId(msg, snapshot) !== role.id) continue;
      const resInfo = messageResults?.[msg.id];
      const repText = replyByMsgId.get(msg.id)
        ?? (resInfo?.outputs.length ? resInfo.outputs.map(o => o.text).filter(Boolean).join("\n\n") : null);
      const liveStream = streamByMsgId.get(msg.id) ?? null;
      const liveRun = snapshot.running.find(r => r.target.kind === "chat" && r.target.messageId === msg.id);
      const latestRun = liveRun ?? resInfo?.runs.at(-1);
      const isRunning = Boolean(liveRun && (liveRun.state === "running" || liveRun.state === "queued"));
      let errorText: string | null = null;
      let isError = false;
      if (!repText && !liveStream && latestRun && (latestRun.state === "failed" || latestRun.state === "cancelled")) {
        const cancelled = isCancelledRun(latestRun);
        errorText = cancelled ? "这条回复已中途停下。" : formatRunFailureText(latestRun.failureKey, "chat");
        isError = !cancelled;
      }
      byMsgId.set(msg.id, {
        key: resolveDirectTurnStableKey(msg.clientId, msg.id),
        clientId: msg.clientId,
        messageId: msg.id,
        prompt: msg.content,
        reply: repText,
        errorText,
        isError,
        streamingText: !repText && liveStream ? liveStream.text : null,
        createdAt: msg.createdAt,
        pending: !repText && !errorText && (Boolean(liveStream) || isRunning),
      });
    }

    for (const turn of phase3.directTurns) {
      if (turn.roleId !== role.id) continue;
      if (turn.messageId && byMsgId.has(turn.messageId)) continue;
      const resInfo = turn.messageId ? messageResults?.[turn.messageId] : undefined;
      const repText = turn.messageId
        ? (replyByMsgId.get(turn.messageId)
          ?? (resInfo?.outputs.length ? resInfo.outputs.map(o => o.text).filter(Boolean).join("\n\n") : null)
          ?? turn.reply)
        : turn.reply;
      const liveStream = turn.messageId ? (streamByMsgId.get(turn.messageId) ?? null) : null;
      const liveRun = turn.messageId
        ? snapshot.running.find(r => r.target.kind === "chat" && r.target.messageId === turn.messageId)
        : undefined;
      const latestRun = liveRun ?? resInfo?.runs.at(-1);
      let errorText = turn.errorText ?? null;
      let isError = Boolean(turn.isError);
      if (!repText && !liveStream && !errorText && latestRun && (latestRun.state === "failed" || latestRun.state === "cancelled")) {
        const cancelled = isCancelledRun(latestRun);
        errorText = cancelled ? "这条回复已中途停下。" : formatRunFailureText(latestRun.failureKey, "chat");
        isError = !cancelled;
      }
      const sendStatus = !turn.messageId ? turn.sendStatus : undefined;
      const sendErrorText = !turn.messageId ? (turn.sendErrorText ?? undefined) : undefined;
      const merged: MergedDirectItem = {
        key: resolveDirectTurnStableKey(turn.clientId, turn.id),
        clientId: turn.clientId,
        sendStatus,
        sendErrorText,
        messageId: turn.messageId,
        prompt: turn.prompt,
        reply: repText,
        errorText,
        isError,
        streamingText: !repText && liveStream ? liveStream.text : null,
        createdAt: turn.createdAt,
        pending: sendStatus !== "sending" && sendStatus !== "failed" && !repText && !errorText && (Boolean(liveStream) || turn.pending),
      };
      if (turn.messageId) byMsgId.set(turn.messageId, merged);
      else standalone.push(merged);
    }

    return [...byMsgId.values(), ...standalone]
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(-8);
  }, [snapshot, messageResults, role.id, phase3.directTurns, streams]);

  useEffect(() => {
    if (listRef.current && items.length > 0) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [items]);

  const handleSubmit = () => {
    if (!canChat || !draft.trim()) return;
    const rawText = draft;
    const text = rawText.trim();
    const draftSnapshot: DirectComposerDraftSnapshot = {
      rawText, quotedDraft: null, pendingDocs: [], pendingImages: [],
    };
    draftRef.current = "";
    setDraft("");
    void phase3.sendDirectRoleMessage(role.id, role.profile.title, text, {
      draftSnapshot,
      onAutoRestoreDraft: restored => {
        if (draftRef.current.trim().length > 0) return false;
        draftRef.current = restored.rawText;
        setDraft(restored.rawText);
        return true;
      },
    });
  };

  return (
    <section className="dept-direct-chat" data-dept-direct-chat={role.id} aria-label="成员直接对话">
      <div className="dept-direct-head">
        <strong>直接跟「{role.profile.title}」聊一句</strong>
        <span className="field-help">消息直达该成员，不会打扰主聊天流</span>
      </div>

      {items.length > 0 && (
        <div ref={listRef} className="dept-direct-feed scroller">
          {items.map(turn => {
            const isSending = turn.sendStatus === "sending";
            const isFailed = turn.sendStatus === "failed";
            return (
              <div key={turn.key} className="dept-direct-turn" data-send-status={turn.sendStatus}>
                <div className={`dept-direct-q${isSending ? " is-sending" : isFailed ? " is-failed" : ""}`}>
                  <span>{turn.prompt}</span>
                  {isSending && (
                    <span className="dept-direct-send-meta" data-send-indicator="sending" role="status">
                      <span className="msg-send-dot" aria-hidden="true" />
                      发送中…
                    </span>
                  )}
                  <span className="dept-direct-time">{fmtHHMM(turn.createdAt)}</span>
                </div>
                {isFailed && (
                  <div className="msg-send-failed-bar" data-send-failed-bar="true" role="alert">
                    <span className="msg-send-failed-reason">{turn.sendErrorText || "发送失败"}</span>
                    {turn.clientId && (
                      <span className="msg-send-failed-actions">
                        {phase3.retryDirectMessage && (
                          <button
                            type="button" className="msg-send-action-btn is-retry" data-send-action="retry"
                            onClick={() => void phase3.retryDirectMessage(turn.clientId!)}
                          >
                            重试
                          </button>
                        )}
                        {phase3.restoreDirectMessage && (
                          <button
                            type="button" className="msg-send-action-btn" data-send-action="restore"
                            onClick={() => phase3.restoreDirectMessage(turn.clientId!, restored => {
                              draftRef.current = restored.rawText;
                              setDraft(restored.rawText);
                            })}
                          >
                            放回输入框
                          </button>
                        )}
                        {phase3.dismissDirectMessage && (
                          <button
                            type="button" className="msg-send-action-btn" data-send-action="dismiss"
                            onClick={() => phase3.dismissDirectMessage(turn.clientId!)}
                          >
                            移除
                          </button>
                        )}
                      </span>
                    )}
                  </div>
                )}
                {turn.reply ? (
                  <div className="dept-direct-a">
                    <MarkdownText text={turn.reply} />
                  </div>
                ) : turn.streamingText !== null ? (
                  <div className="dept-direct-a is-streaming">
                    {turn.streamingText.trim() ? (
                      <>
                        <MarkdownText text={turn.streamingText} />
                        <span className="stream-caret" aria-hidden="true" />
                      </>
                    ) : (
                      <span className="field-help">正在组织回复…</span>
                    )}
                  </div>
                ) : turn.errorText ? (
                  <div className={`dept-direct-a${turn.isError ? " is-error" : ""}`} role={turn.isError ? "alert" : "status"}>
                    {turn.errorText}
                  </div>
                ) : turn.pending ? (
                  <div className="dept-direct-a is-streaming">
                    <span className="field-help">已送达，正在等待回复…</span>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {canChat ? (
        <div className="dept-direct-composer">
          <input
            type="text"
            className="text-input"
            style={{ flex: 1 }}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onCompositionStart={ime.onCompositionStart}
            onCompositionEnd={ime.onCompositionEnd}
            onKeyDown={e => {
              if (e.key === "Enter" && !isImeEvent(e, ime)) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={`直接问 ${role.profile.title} 一句…`}
            aria-label={`直接问 ${role.profile.title} 一句`}
          />
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!draft.trim()}
            onClick={handleSubmit}
          >
            发送
          </button>
        </div>
      ) : (
        <div className="field-help">该成员已停用或所属小组已归档，当前仅保留历史记录查看。</div>
      )}
    </section>
  );
}

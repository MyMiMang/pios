import { isImeEvent } from "../utils/ime.ts";
import { useContext, useEffect, useRef, useState } from "react";
import type { ApprovalId, ArtifactId, DepartmentView, MissionId, ModelReceipt, RunId } from "@pios/contracts";
import { formatModelReceiptSummary, formatThinkingLabel } from "../api/catalog.ts";
import { buildRunDiagnosticSummary } from "../api/chat-format.ts";
import { parseCompletionReceipt, type ReceiptTone } from "../api/completion-receipt-format.ts";
import { copyPlainText } from "../api/context-menu.ts";
import type { ApprovalDisplay, StreamDraft, ToolTraceEntry, UnresolvedEffectItem } from "../api/types.ts";
import { ChannelDirectory } from "./ChannelDirectory.ts";
import { MarkdownText } from "./MarkdownText.tsx";
import { PixelCatAvatar } from "./PixelCatAvatar.tsx";
import { ToolTraceBlock } from "./ToolTraceBlock.tsx";

export function InlineConfirmCard({
  approval,
  onRespond,
}: {
  readonly approval: ApprovalDisplay;
  readonly onRespond: (id: ApprovalId, approve: boolean, answer?: string) => void;
}) {
  const [answerText, setAnswerText] = useState("");
  const isPending = approval.state === "pending";
  const isQuestion = approval.kind === "question";

  return (
    <div className={`confirm-inline${isPending ? "" : " is-done"}`} data-confirm-id={approval.id}>
      <div className="ci-who">
        {approval.who}
        {isPending ? (isQuestion ? " · 待回复" : " · 待确认") : ""}
      </div>
      <div className="ci-what">{approval.what}</div>
      {isPending ? (
        isQuestion ? (
          <div className="ci-form">
            <input
              type="text"
              className="text-input"
              value={answerText}
              onChange={e => setAnswerText(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !isImeEvent(e) && answerText.trim()) {
                  e.preventDefault();
                  onRespond(approval.id, true, answerText);
                }
              }}
              placeholder="输入简短回答…"
            />
            <div className="ci-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={!answerText.trim()}
                onClick={() => onRespond(approval.id, true, answerText)}
              >
                {approval.yesText}
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => onRespond(approval.id, false)}>
                {approval.noText}
              </button>
            </div>
          </div>
        ) : (
          <div className="ci-actions">
            <button type="button" className="btn btn-sm btn-primary" onClick={() => onRespond(approval.id, true)}>
              {approval.yesText}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => onRespond(approval.id, false)}>
              {approval.noText}
            </button>
          </div>
        )
      ) : (
        <div className="ci-done-note">{approval.note}</div>
      )}
    </div>
  );
}

export function ModelReceiptBar({
  receipt,
  time,
}: {
  readonly receipt: ModelReceipt;
  readonly time: string;
}) {
  const info = formatModelReceiptSummary(receipt, useContext(ChannelDirectory));
  const modelShort = receipt.route.sent.model || receipt.route.selected.model;
  const thinking = receipt.route.sent.thinking ?? receipt.route.selected.thinking;
  const thinkingLabel = thinking ? `${formatThinkingLabel(thinking)}思考` : null;

  return (
    <details className="receipt-fold" data-receipt-sent={receipt.route.sent.model}>
      <summary className="receipt-bar">
        <span>{modelShort}</span>
        {thinkingLabel && (
          <>
            <span>·</span>
            <span>{thinkingLabel}</span>
          </>
        )}
        {time && (
          <>
            <span>·</span>
            <span className="tabular">{time}</span>
          </>
        )}
        {info.cacheHitLabel && (
          <span className="tag tag-ok receipt-failover-tag tabular" data-receipt-cache-hit={info.cacheHitLabel}>
            {info.cacheHitLabel}
          </span>
        )}
        {info.failoverLabel && info.accountLabel && (
          <span className="tag tag-warn receipt-failover-tag" data-receipt-failover={info.accountLabel}>
            已切号：{info.accountLabel}
          </span>
        )}
      </summary>
      <div className="receipt-grid fold-panel-enter">
        <div><span>当时所选</span><strong>{info.selectedLabel}</strong></div>
        <div><span>实际发送</span><strong>{info.sentLabel}</strong></div>
        <div><span>服务确认</span><strong>{info.reportedLabel}</strong></div>
        <div data-receipt-fast-tone={info.fastTone}>
          <span>加速状态</span>
          <strong className={info.fastTone === "warn" ? "receipt-fast-warn" : info.fastTone === "ok" ? "receipt-fast-ok" : undefined}>
            {info.fastLabel}
          </strong>
        </div>
        <div className={info.hasCacheDetails ? "receipt-span-wide" : undefined}>
          <span>本次用量</span>
          <strong className="tabular">{info.usageLabel}</strong>
        </div>
        <div><span>往返次数</span><strong className="tabular">{info.callsLabel}</strong></div>
        {info.accountLabel && (
          <div data-receipt-account={info.accountLabel}>
            <span>实际账号</span>
            <strong>{info.accountLabel}</strong>
          </div>
        )}
        {info.failoverLabel && (
          <div className="receipt-span-wide" data-receipt-failover-trace="true">
            <span>自动切换轨迹</span>
            <strong>{info.failoverLabel}</strong>
          </div>
        )}
      </div>
    </details>
  );
}

export function UnresolvedEffectCard({
  item,
  onConfirm,
}: {
  readonly item: UnresolvedEffectItem;
  readonly onConfirm: (missionId: MissionId, runId: RunId, expectedEpoch: number, note: string) => void;
}) {
  const [note, setNote] = useState("");
  const submit = () => {
    if (!note.trim()) return;
    onConfirm(item.missionId, item.runId, item.missionEpoch, note);
  };
  return (
    <div className="effect-card" data-effect-run={item.runId}>
      <div className="ci-who">「{item.missionTitle}」待核实外部结果</div>
      <div className="ci-what">
        以下动作已发出但未收到回音，核实后可恢复或取消：
      </div>
      <ul className="effect-list">
        {item.effects.map(eff => <li key={eff}>{eff}</li>)}
      </ul>
      <div className="effect-form-row">
        <input
          type="text"
          className="text-input effect-note-input"
          value={note}
          onChange={e => setNote(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !isImeEvent(e) && note.trim()) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="输入核实结论，如「已确认未重复发出」…"
        />
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={!note.trim()}
          onClick={submit}
        >
          确认已核实
        </button>
      </div>
    </div>
  );
}

export function ThinkingIndicator() {
  return (
    <div className="thinking-row">
      <span className="thinking-dots" aria-hidden="true"><i /><i /><i /></span>
      <span className="thinking-shimmer">思考中…</span>
    </div>
  );
}

export function ChatErrorBubble({
  text,
  failureKey,
  diagnosticSummary,
  gmModelLabel,
  time,
  onRetry,
}: {
  readonly text: string;
  readonly failureKey?: string | undefined;
  readonly diagnosticSummary?: {
    readonly stage: string;
    readonly code: string;
    readonly copyText: string;
  } | undefined;
  readonly gmModelLabel?: string | undefined;
  readonly time?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const summary = diagnosticSummary ?? buildRunDiagnosticSummary({
    failureKey: failureKey ?? null,
    modelLabel: gmModelLabel ?? null,
    time: time ?? null,
    scope: "chat",
  });

  useEffect(() => () => {
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
  }, []);

  const handleCopy = () => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    void copyPlainText(summary.copyText).then(ok => {
      setCopyState(ok ? "copied" : "failed");
      copyTimerRef.current = setTimeout(() => {
        setCopyState("idle");
        copyTimerRef.current = null;
      }, ok ? 1800 : 2000);
    });
  };

  return (
    <div className="msg-error-card" data-error-code={summary.code}>
      <div className="msg-gm-prose is-error-prose">{text}</div>
      <div className="err-diag-bar">
        <details className="err-diag-fold">
          <summary className="err-diag-summary">查看诊断详情</summary>
          <div className="err-diag-body fold-panel-enter">
            <div><span>所处阶段</span><strong>{summary.stage}</strong></div>
            <div><span>失败代码</span><code className="mono">{summary.code}</code></div>
          </div>
        </details>
        <div className="err-diag-actions">
          {onRetry && (
            <button
              type="button"
              className="btn btn-sm btn-ghost err-diag-copy"
              data-retry-error="true"
              onClick={onRetry}
            >
              重试
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-ghost err-diag-copy"
            data-copy-diagnostic="true"
            onClick={handleCopy}
          >
            {copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制诊断"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ChatWelcomeEmpty({
  onQuickSend,
}: {
  readonly onQuickSend: (text: string) => void;
}) {
  return (
    <div className="welcome-empty">
      <PixelCatAvatar variant="pios" size="lg" />
      <h2>你好，我是派司</h2>
      <p>随时对话，或直接交付项目。</p>
      <div className="welcome-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onQuickSend("帮我新开个项目，做一份春季新品发布会方案和活动排期表，先别往外发。")}
        >
          安排一件事
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => onQuickSend("帮我把给合作方的开场白润色得自然克制一点。")}
        >
          随便聊一句
        </button>
      </div>
    </div>
  );
}

export function ChatSupplementNotice({
  text,
  timeLabel,
  fullTimeTitle,
  messageId,
  missionId,
}: {
  readonly text: string;
  readonly timeLabel: string;
  readonly fullTimeTitle: string;
  readonly messageId?: string | undefined;
  readonly missionId?: string | undefined;
}) {
  return (
    <div
      className="supplement-receipt-row"
      data-supplement-receipt={messageId ?? "true"}
      data-supplement-mission={missionId}
      role="status"
    >
      <span className="supplement-receipt-dot" aria-hidden="true" />
      <span className="supplement-receipt-text">{text}</span>
      {timeLabel && (
        <span className="supplement-receipt-time tabular" title={fullTimeTitle}>
          {timeLabel}
        </span>
      )}
    </div>
  );
}

function receiptBadgeClass(tone: ReceiptTone, extra?: string): string {
  const toneCls = tone === "ok" ? "is-ok" : tone === "warn" ? "is-warn" : "is-muted";
  return extra ? `cr-fact-badge ${toneCls} ${extra}` : `cr-fact-badge ${toneCls}`;
}

export function ChatCompletionReceiptCard({
  text,
  timeLabel,
  fullTimeTitle,
  messageId,
  missionId,
  missionTitle,
  resultArtifactId,
  statusHint,
  onGoFiles,
  onCopyText,
}: {
  readonly text: string;
  readonly timeLabel: string;
  readonly fullTimeTitle: string;
  readonly messageId?: string | undefined;
  readonly missionId?: MissionId | undefined;
  readonly missionTitle?: string | undefined;
  readonly resultArtifactId?: ArtifactId | null | undefined;
  readonly statusHint?: string | undefined;
  readonly onGoFiles?: ((missionId?: MissionId, artifactId?: ArtifactId | null) => void) | undefined;
  readonly onCopyText?: ((text: string) => Promise<boolean>) | undefined;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [pathCopyState, setPathCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pathCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const parsed = parseCompletionReceipt(text, missionTitle);
  const resolvedTitle = missionTitle ?? parsed.title;

  useEffect(() => () => {
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    if (pathCopyTimerRef.current !== null) clearTimeout(pathCopyTimerRef.current);
  }, []);

  const handleCopy = () => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    const copyFn = onCopyText ?? copyPlainText;
    void copyFn(text).then(ok => {
      setCopyState(ok ? "copied" : "failed");
      copyTimerRef.current = setTimeout(() => {
        setCopyState("idle");
        copyTimerRef.current = null;
      }, ok ? 1600 : 2000);
    });
  };

  const handleCopyBundlePath = (bundlePath: string) => {
    if (pathCopyTimerRef.current !== null) {
      clearTimeout(pathCopyTimerRef.current);
      pathCopyTimerRef.current = null;
    }
    const copyFn = onCopyText ?? copyPlainText;
    void copyFn(bundlePath).then(ok => {
      setPathCopyState(ok ? "copied" : "failed");
      pathCopyTimerRef.current = setTimeout(() => {
        setPathCopyState("idle");
        pathCopyTimerRef.current = null;
      }, ok ? 1600 : 2000);
    });
  };

  return (
    <div
      className="completion-receipt-card"
      data-completion-receipt={messageId ?? "true"}
      data-receipt-mission={missionId}
      data-receipt-compact="true"
      role="status"
    >
      <div className="cr-head">
        <div className="cr-title-wrap">
          <span className="cr-dot" aria-hidden="true" />
          <span className="cr-label">结项回执</span>
          {resolvedTitle && (
            <>
              <span className="cr-sep" aria-hidden="true">·</span>
              <span className="cr-mission-title">{resolvedTitle}</span>
            </>
          )}
        </div>
        <div className="cr-actions">
          {missionId && onGoFiles && (
            <button
              type="button"
              className="btn btn-sm btn-soft"
              data-mission-go-files={missionId}
              onClick={() => onGoFiles(missionId, resultArtifactId)}
            >
              看文件
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-copy-completion-receipt="true"
            onClick={handleCopy}
          >
            {copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制"}
          </button>
        </div>
      </div>

      <div className="cr-facts">
        <div className="cr-fact-row" data-receipt-field="what">
          <span className="cr-fact-key">做了什么</span>
          <span className="cr-fact-val">{parsed.whatDone}</span>
        </div>
        <div className="cr-fact-row" data-receipt-field="git">
          <span className="cr-fact-key">推没推 main</span>
          <span className="cr-fact-val">
            <span className={receiptBadgeClass(parsed.gitPush.tone, "tabular")}>
              {parsed.gitPush.badge}
            </span>
            {parsed.gitPush.detail && (
              <span className="cr-fact-sub tabular">{parsed.gitPush.detail}</span>
            )}
          </span>
        </div>
        <div className="cr-fact-row" data-receipt-field="bundle">
          <span className="cr-fact-key">包在哪</span>
          <span className="cr-fact-val">
            <span
              className={receiptBadgeClass(parsed.bundle.tone)}
              title={parsed.bundle.path ?? undefined}
            >
              {parsed.bundle.label}
            </span>
            {parsed.bundle.path && (
              <button
                type="button"
                className="cr-copy-path-btn"
                data-copy-bundle-path={parsed.bundle.path}
                title={parsed.bundle.path}
                onClick={() => handleCopyBundlePath(parsed.bundle.path!)}
              >
                {pathCopyState === "copied" ? "已复制路径" : pathCopyState === "failed" ? "复制失败" : "复制路径"}
              </button>
            )}
          </span>
        </div>
        <div className="cr-fact-row" data-receipt-field="action">
          <span className="cr-fact-key">要不要动手</span>
          <span className="cr-fact-val">
            <span className={receiptBadgeClass(parsed.ownerAction.tone)}>
              {parsed.ownerAction.label}
            </span>
            {parsed.ownerAction.detail && (
              <span className="cr-fact-sub">{parsed.ownerAction.detail}</span>
            )}
          </span>
        </div>
      </div>

      <details className="cr-raw-fold" data-receipt-raw-fold="true">
        <summary className="cr-raw-summary">查看核验全文</summary>
        <div className="cr-body fold-panel-enter">
          <MarkdownText text={text} />
        </div>
      </details>

      {(statusHint || timeLabel) && (
        <div className="cr-foot">
          {statusHint ? (
            <span className="cr-status-hint" data-receipt-status-hint="true">{statusHint}</span>
          ) : (
            <span className="cr-status-hint">系统自动核验</span>
          )}
          {timeLabel && (
            <span className="cr-time tabular" title={fullTimeTitle}>
              {timeLabel}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function ChatDragOverlay() {
  return (
    <div role="status" aria-live="polite" className="chat-drag-overlay">
      <span className="chat-drag-label">松手即可导入图片或文件</span>
    </div>
  );
}

export function StreamingReplyCard({
  draft,
  traces = [],
  teamPlanDepartments,
  onOpenCreatedDepartment,
}: {
  readonly draft: StreamDraft;
  readonly traces?: readonly ToolTraceEntry[] | undefined;
  readonly teamPlanDepartments?: readonly DepartmentView[] | undefined;
  readonly onOpenCreatedDepartment?: ((department: DepartmentView) => void) | undefined;
}) {
  const hasText = draft.text.trim().length > 0;
  return (
    <div
      className="msg-gm stream-live-card"
      aria-live="polite"
      data-stream-run={draft.runId}
      data-chat-lane={draft.chatLane}
    >
      <PixelCatAvatar variant="pios" size="md" thinking />
      <div className="msg-gm-body">
        {draft.chatLane === "brain" && (
          <div className="chat-lane-row">
            <span className="chat-lane-badge" data-lane-badge="brain">
              <span className="chat-lane-dot" aria-hidden="true" />
              总控大脑
            </span>
          </div>
        )}
        <ToolTraceBlock traces={traces} />
        {hasText ? (
          <div className="msg-gm-prose stream-inline-wrap">
            <MarkdownText
              text={draft.text}
              teamPlanDepartments={teamPlanDepartments}
              onOpenCreatedDepartment={onOpenCreatedDepartment}
            />
            <span className="stream-cursor" aria-hidden="true" />
          </div>
        ) : (
          <ThinkingIndicator />
        )}
      </div>
    </div>
  );
}

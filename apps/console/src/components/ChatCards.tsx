import { isImeEvent } from "../utils/ime.ts";
import { useContext, useState } from "react";
import type { ApprovalId, DepartmentView, MissionId, ModelReceipt, RunId } from "@pios/contracts";
import { formatModelReceiptSummary, formatThinkingLabel } from "../api/catalog.ts";
import { buildRunDiagnosticSummary } from "../api/chat-format.ts";
import { copyTextWithFallback } from "../api/skill-bundle-helpers.ts";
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
        {isPending ? (isQuestion ? " · 需要你回答一下" : " · 需要你点个头") : ""}
      </div>
      <div className="ci-what">{approval.what}</div>
      {isPending ? (
        isQuestion ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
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
              placeholder="输入你的简短回答…"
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
              <button type="button" className="btn btn-sm" onClick={() => onRespond(approval.id, false)}>
                {approval.noText}
              </button>
            </div>
          </div>
        ) : (
          <div className="ci-actions">
            <button type="button" className="btn btn-sm btn-primary" onClick={() => onRespond(approval.id, true)}>
              {approval.yesText}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => onRespond(approval.id, false)}>
              {approval.noText}
            </button>
          </div>
        )
      ) : (
        <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>{approval.note}</div>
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
            <span>{time}</span>
          </>
        )}
        {info.cacheHitLabel && (
          <span className="tag tag-ok receipt-failover-tag" data-receipt-cache-hit={info.cacheHitLabel}>
            {info.cacheHitLabel}
          </span>
        )}
        {info.failoverLabel && info.accountLabel && (
          <span className="tag tag-warn receipt-failover-tag" data-receipt-failover={info.accountLabel}>
            已切号：{info.accountLabel}
          </span>
        )}
      </summary>
      <div className="receipt-grid">
        <div><span>当时所选</span><strong>{info.selectedLabel}</strong></div>
        <div><span>实际发送</span><strong>{info.sentLabel}</strong></div>
        <div><span>服务确认</span><strong>{info.reportedLabel}</strong></div>
        <div><span>加速状态</span><strong>{info.fastLabel}</strong></div>
        <div className={info.hasCacheDetails ? "receipt-span-wide" : undefined}>
          <span>本次用量</span>
          <strong>{info.usageLabel}</strong>
        </div>
        <div><span>往返次数</span><strong>{info.callsLabel}</strong></div>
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
  return (
    <div className="effect-card" data-effect-run={item.runId}>
      <div className="ci-who">「{item.missionTitle}」有待核实的外部结果</div>
      <div className="ci-what">
        上次暂停时有一步已发出但没等到最终回音，核实完成前暂不可恢复或取消这件事：
      </div>
      <ul className="effect-list">
        {item.effects.map(eff => <li key={eff}>{eff}</li>)}
      </ul>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input
          type="text"
          className="text-input"
          style={{ flex: 1, minWidth: 200 }}
          value={note}
          onChange={e => setNote(e.target.value)}
          placeholder="填一句核实结论，例如「已确认外部未重复发出」…"
        />
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={!note.trim()}
          onClick={() => onConfirm(item.missionId, item.runId, item.missionEpoch, note)}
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
      <span className="thinking-shimmer">派司正在思考…</span>
    </div>
  );
}

export function ChatErrorBubble({
  text,
  failureKey,
  diagnosticSummary,
  gmModelLabel,
  time,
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
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const summary = diagnosticSummary ?? buildRunDiagnosticSummary({
    failureKey: failureKey ?? null,
    modelLabel: gmModelLabel ?? null,
    time: time ?? null,
    scope: "chat",
  });

  const handleCopy = () => {
    void copyTextWithFallback(summary.copyText).then(ok => {
      setCopyState(ok ? "copied" : "failed");
      window.setTimeout(() => setCopyState("idle"), ok ? 1800 : 2000);
    });
  };

  return (
    <div className="msg-error-card" data-error-code={summary.code}>
      <div className="msg-gm-prose is-error-prose">{text}</div>
      <div className="err-diag-bar">
        <details className="err-diag-fold">
          <summary className="err-diag-summary">查看诊断详情</summary>
          <div className="err-diag-body">
            <div><span>所处阶段</span><strong>{summary.stage}</strong></div>
            <div><span>失败代码</span><code>{summary.code}</code></div>
          </div>
        </details>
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
      <p>想聊什么直接说；有复杂的事要落地，我来按需拉起专长小组一起做完交给你。</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center", marginTop: 6 }}>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onQuickSend("帮我新开个项目，做一份春季新品发布会方案和活动排期表，先别往外发。")}
        >
          试试安排第一件事
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => onQuickSend("帮我把给合作方的开场白润色得自然克制一点。")}
        >
          先随便聊一句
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

export function ChatDragOverlay() {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: "absolute",
        inset: 12,
        zIndex: 30,
        pointerEvents: "none",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: "var(--r-lg)",
        border: "2px dashed var(--accent)",
        background: "var(--accent-soft)",
      }}
    >
      <span className="tag tag-accent" style={{ fontSize: 13.5, padding: "6px 14px" }}>
        松手即可导入图片或文件到本条消息
      </span>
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

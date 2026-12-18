import { ChannelDirectory } from "./ChannelDirectory.ts";
import { useContext, useState } from "react";
import type { ApprovalId, MissionId, ModelReceipt, RunId } from "@pios/contracts";
import { formatModelReceiptSummary } from "../api/catalog.ts";
import type { ApprovalDisplay, StreamDraft, UnresolvedEffectItem } from "../api/types.ts";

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
                if (e.key === "Enter" && !e.nativeEvent.isComposing && answerText.trim()) {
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
  return (
    <details className="receipt-fold" data-receipt-sent={receipt.route.sent.model}>
      <summary className="receipt-bar">
        {info.failoverLabel && info.accountLabel && (
          <span className="tag tag-warn receipt-failover-tag" data-receipt-failover={info.accountLabel}>
            已自动切号：{info.accountLabel}
          </span>
        )}
        <span>发送：{info.sentLabel}</span>
        <span>·</span>
        <span>服务确认：{info.reportedLabel}</span>
        <span>·</span>
        <span>{info.fastLabel}</span>
        <span>·</span>
        <span>用量：{info.usageLabel}</span>
        {time && (
          <>
            <span>·</span>
            <span>{time}</span>
          </>
        )}
      </summary>
      <div className="receipt-grid">
        <div><span>当时所选</span><strong>{info.selectedLabel}</strong></div>
        <div><span>实际发送</span><strong>{info.sentLabel}</strong></div>
        <div><span>服务确认</span><strong>{info.reportedLabel}</strong></div>
        <div><span>加速状态</span><strong>{info.fastLabel}</strong></div>
        <div><span>本次用量</span><strong>{info.usageLabel}</strong></div>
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

export function StreamingReplyCard({ draft }: { readonly draft: StreamDraft }) {
  return (
    <div className="msg-gm stream-live-card" aria-live="polite" data-stream-run={draft.runId}>
      <div className="gm-orb" aria-hidden="true">总</div>
      <div className="msg-gm-body">
        <div className="msg-gm-prose">
          {draft.text ? draft.text : "正在思考并生成回复…"}
          <span className="stream-cursor" aria-hidden="true" />
        </div>
        <div className="msg-gm-meta" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span className="dot accent stream-dot" />
          <span>实时输出中（最终结果以保存后的完整回执为准）</span>
        </div>
      </div>
    </div>
  );
}

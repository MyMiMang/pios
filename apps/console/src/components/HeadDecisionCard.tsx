import { useRef, useState } from "react";
import type { HeadDecisionKind, HeadDecisionOutcome, HeadDecisionRecord } from "@pios/contracts";
import type { RespondHeadDecisionInput } from "../api/host-head-decisions.ts";
import { isImeEvent, useImeGuard } from "../utils/ime.ts";

export interface HeadDecisionCardProps {
  readonly decision: HeadDecisionRecord;
  readonly busy?: boolean | undefined;
  readonly variant?: "panel" | "chat" | undefined;
  readonly onRespond: (input: RespondHeadDecisionInput) => Promise<boolean>;
}

export function formatHeadDecisionKindLabel(kind: HeadDecisionKind): string {
  switch (kind) {
    case "plan_challenge":
      return "方案反驳 · 待你拍板";
    case "direction_choice":
      return "方向取舍 · 待你拍板";
    case "clarification":
      return "关键确认 · 待你拍板";
  }
}

export function canSubmitHeadDecisionProceed(
  selectedOptionId: string | null,
  answer: string,
): boolean {
  return Boolean(selectedOptionId) || answer.trim().length > 0;
}

export function HeadDecisionCard({
  decision,
  busy = false,
  variant = "panel",
  onRespond,
}: HeadDecisionCardProps) {
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [deferredNotice, setDeferredNotice] = useState(false);
  const [localAction, setLocalAction] = useState<HeadDecisionOutcome | "defer" | null>(null);
  const submittingRef = useRef(false);
  const ime = useImeGuard();

  const isBusy = busy || localAction !== null;
  const canProceed = canSubmitHeadDecisionProceed(selectedOptionId, answer);
  const kindLabel = formatHeadDecisionKindLabel(decision.kind);
  const hasOptions = decision.options.length > 0;
  const hasProposedPlan = Boolean(decision.proposedPlan?.trim());
  const sourceLabel = `${decision.departmentName} · ${decision.headTitle}`;

  async function submit(action: HeadDecisionOutcome | "defer"): Promise<boolean> {
    if (isBusy || submittingRef.current) return false;
    const trimmed = answer.trim();
    if (action === "proceed" && !canProceed) return false;
    submittingRef.current = true;
    setLocalAction(action);
    setDeferredNotice(false);
    try {
      const ok = await onRespond({
        id: decision.id,
        expectedEpoch: decision.missionEpoch,
        targetRev: decision.targetRev,
        action,
        ...(action === "proceed" && selectedOptionId ? { optionId: selectedOptionId } : {}),
        ...(action === "proceed" && trimmed ? { answer: trimmed } : {}),
      });
      if (ok && action === "defer") {
        setDeferredNotice(true);
        setConfirmingCancel(false);
      }
      if (ok && action === "cancel_mission") {
        setConfirmingCancel(false);
      }
      return ok;
    } finally {
      submittingRef.current = false;
      setLocalAction(null);
    }
  }

  return (
    <article
      className={`head-dec-card${variant === "chat" ? " is-chat" : ""}`}
      data-head-decision-card={decision.id}
      data-head-decision-variant={variant}
    >
      <header className="head-dec-head">
        <div className="head-dec-source">
          <span className="head-dec-who">{sourceLabel}</span>
          <span className="head-dec-mission" title={decision.missionTitle}>
            {decision.missionTitle}
          </span>
        </div>
        <span className="head-dec-badge" data-head-decision-kind={decision.kind}>
          {kindLabel}
        </span>
      </header>

      {decision.summary.trim() && (
        <section className="head-dec-section">
          <div className="head-dec-section-label">组长分析依据</div>
          <div className="head-dec-text" data-head-decision-summary="true">
            {decision.summary}
          </div>
        </section>
      )}

      {hasProposedPlan && (
        <section className="head-dec-section head-dec-plan">
          <div className="head-dec-section-label">建议调整方案</div>
          <div className="head-dec-text" data-head-decision-plan="true">
            {decision.proposedPlan}
          </div>
        </section>
      )}

      <section className="head-dec-question-box">
        <div className="head-dec-question-label">核心待拍板问题</div>
        <div className="head-dec-question-text" data-head-decision-question="true">
          {decision.question}
        </div>
      </section>

      {hasOptions && (
        <div className="head-dec-options" role="group" aria-label="快捷候选方案">
          {decision.options.map(opt => {
            const selected = selectedOptionId === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                className={`head-dec-option${selected ? " is-selected" : ""}`}
                data-head-decision-option={opt.id}
                aria-pressed={selected}
                disabled={isBusy}
                onClick={() => {
                  setDeferredNotice(false);
                  setSelectedOptionId(prev => (prev === opt.id ? null : opt.id));
                }}
              >
                <span className="head-dec-radio" aria-hidden="true" />
                <span className="head-dec-option-body">
                  <span className="head-dec-option-top">
                    <span className="head-dec-option-label">{opt.label}</span>
                    {opt.recommended === true && (
                      <span className="head-dec-rec-tag" data-head-decision-recommended="true">
                        推荐
                      </span>
                    )}
                  </span>
                  {opt.description?.trim() && (
                    <span className="head-dec-option-desc">{opt.description}</span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="head-dec-reply">
        <textarea
          className="text-input head-dec-textarea"
          rows={2}
          value={answer}
          disabled={isBusy}
          data-head-decision-input={decision.id}
          aria-label={`补充回复 ${sourceLabel}`}
          placeholder={
            hasOptions
              ? "可补充说明或直接写你的拍板意见（Enter 提交，Shift+Enter 换行）"
              : "填写你的拍板回复（Enter 提交，Shift+Enter 换行）"
          }
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onChange={e => {
            setDeferredNotice(false);
            setAnswer(e.target.value);
          }}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !isImeEvent(e, ime) && canProceed && !isBusy) {
              e.preventDefault();
              void submit("proceed");
            }
          }}
        />
      </div>

      {deferredNotice && (
        <div className="head-dec-deferred" role="status" data-head-decision-deferred="true">
          已保留在待你处理，暂不执行也不取消
        </div>
      )}

      {confirmingCancel ? (
        <div className="head-dec-cancel-confirm" data-head-decision-cancel-confirm={decision.id}>
          <span className="head-dec-cancel-prompt">确认取消本次任务？取消后组长将停止继续推进。</span>
          <div className="head-dec-actions">
            <button
              type="button"
              className="btn btn-sm btn-danger"
              data-head-decision-cancel-yes={decision.id}
              disabled={isBusy}
              onClick={() => void submit("cancel_mission")}
            >
              {localAction === "cancel_mission" ? "取消中…" : "确认取消任务"}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              data-head-decision-cancel-no={decision.id}
              disabled={isBusy}
              onClick={() => setConfirmingCancel(false)}
            >
              先不取消
            </button>
          </div>
        </div>
      ) : (
        <div className="head-dec-actions">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-head-decision-proceed={decision.id}
            disabled={isBusy || !canProceed}
            onClick={() => void submit("proceed")}
          >
            {localAction === "proceed" ? "提交中…" : "按此拍板继续"}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger-ghost"
            data-head-decision-cancel={decision.id}
            disabled={isBusy}
            onClick={() => {
              setDeferredNotice(false);
              setConfirmingCancel(true);
            }}
          >
            取消本次任务
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-head-decision-defer={decision.id}
            disabled={isBusy}
            onClick={() => void submit("defer")}
          >
            {localAction === "defer" ? "保留中…" : "先放着"}
          </button>
        </div>
      )}
    </article>
  );
}

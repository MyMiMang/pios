import { useEffect, useRef, useState } from "react";
import type { StageCard, StageCardKind, StageCardSandboxView } from "@pios/contracts";
import { copyPlainText } from "../api/context-menu.ts";
import { comparisonToMarkdown } from "../api/stage-card-formula.ts";
import { isImeEvent, useImeGuard } from "../utils/ime.ts";
import { InspectorPanelIcon } from "./Icons.tsx";
import { StageChartView } from "./StageChartView.tsx";
import { StageComparisonView } from "./StageComparisonView.tsx";
import { StageInteractiveView } from "./StageInteractiveView.tsx";
import { StageEmptyState, StagePanel } from "./StagePanel.tsx";
import { StagePrototypeView } from "./StagePrototypeView.tsx";

const KIND_LABELS: Readonly<Record<StageCardKind, string>> = {
  comparison: "对比表",
  chart: "数据图表",
  interactive: "交互推演",
  prototype: "界面原型",
};

export interface StageCustomCardTabProps {
  readonly card: StageCard | null;
  readonly isDemo: boolean;
  readonly resolvedTheme: "dark" | "light";
  readonly onSendFeedback: (message: string) => Promise<boolean>;
  readonly feedbackDisabled?: boolean | undefined;
  readonly feedbackDisabledReason?: string | undefined;
  readonly onRequestSandbox?: ((cardId: string, theme: "dark" | "light", forceRefresh?: boolean) => Promise<StageCardSandboxView | null>) | undefined;
  readonly onRemoveCard?: ((cardId: string) => Promise<boolean>) | undefined;
}

export function StageCustomCardTab({
  card,
  isDemo,
  resolvedTheme,
  onSendFeedback,
  feedbackDisabled = false,
  feedbackDisabledReason,
  onRequestSandbox,
  onRemoveCard,
}: StageCustomCardTabProps) {
  const [feedback, setFeedback] = useState("");
  const [draftHint, setDraftHint] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [copiedTable, setCopiedTable] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const ime = useImeGuard();

  useEffect(() => {
    setFeedback("");
    setDraftHint(null);
    setCopiedTable(false);
  }, [card?.id]);

  if (!card) {
    return (
      <StagePanel panelId="custom" title="工作台视图" ariaLabel="工作台视图" className="orca-stage-doc stg-card-shell">
        <StageEmptyState
          icon={<InspectorPanelIcon />}
          title="该工作台视图已移除"
          description="可以在「文件」标签的「工作台视图」里打开其他视图。"
          dataAttr="data-stage-custom-empty"
        />
      </StagePanel>
    );
  }

  const feedbackLocked = Boolean(sending || feedbackDisabled);

  const handleSendNote = async () => {
    const clean = feedback.trim();
    if (!clean || feedbackLocked) return;
    setSending(true);
    try {
      const ok = await onSendFeedback(draftHint ? clean : `关于「${card.title}」的意见：${clean}`);
      if (ok) {
        setFeedback("");
        setDraftHint(null);
      }
    } finally {
      setSending(false);
    }
  };

  const handleCopyComparison = async () => {
    if (card.kind !== "comparison") return;
    const ok = await copyPlainText(comparisonToMarkdown(card));
    if (!ok) return;
    setCopiedTable(true);
    window.setTimeout(() => setCopiedTable(false), 1800);
  };

  const handleDraftFromPrototype = (text: string, label?: string) => {
    setFeedback(text);
    setDraftHint(label ? `已填入来自原型（${label}）的草稿，请确认后发送` : "已填入来自原型的草稿，请确认后发送");
    inputRef.current?.focus();
  };

  const cardActions = (card.kind === "comparison" || onRemoveCard) ? (
    <>
      {card.kind === "comparison" && (
        <button
          type="button" className="btn btn-sm btn-ghost"
          data-stage-copy-table="true"
          onClick={() => void handleCopyComparison()}
        >
          {copiedTable ? "已复制" : "复制表格"}
        </button>
      )}
      {onRemoveCard && (
        <button
          type="button" className="btn btn-sm btn-ghost"
          aria-label={`移除视图 ${card.title}`}
          onClick={() => void onRemoveCard(card.id)}
        >
          移除
        </button>
      )}
    </>
  ) : undefined;

  const footer = (
    <>
      {draftHint && (
        <div className="stg-draft-banner" role="status" data-stage-proto-draft-hint="true">
          <span>{draftHint}</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDraftHint(null)}>知道了</button>
        </div>
      )}

      <div className="orca-stage-feedback" data-stage-feedback-bar="true">
        <input
          ref={inputRef}
          type="text"
          value={feedback}
          disabled={feedbackLocked}
          placeholder={
            feedbackDisabled
              ? (feedbackDisabledReason ?? "该成员已停用或所属小组已归档，无法发送意见")
              : `针对「${card.title}」补充意见或确认结果，回车发给对话…`
          }
          aria-label="针对当前工作台视图发送意见"
          onChange={e => setFeedback(e.target.value)}
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onKeyDown={e => {
            if (e.key === "Enter" && !isImeEvent(e, ime)) {
              e.preventDefault();
              void handleSendNote();
            }
          }}
        />
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={feedbackLocked || !feedback.trim()}
          onClick={() => void handleSendNote()}
        >
          {sending ? "发送中…" : "发给对话"}
        </button>
      </div>
    </>
  );

  return (
    <StagePanel
      panelId="custom"
      title={card.title}
      subtitle={card.subtitle}
      meta={`${card.roleTitle} · ${KIND_LABELS[card.kind]} · 第 ${card.revision} 版`}
      actions={cardActions}
      footer={footer}
      ariaLabel={card.title}
      className="orca-stage-doc stg-card-shell"
      bodyClassName="orca-stage-doc-body"
      dataAttrs={{
        "data-stage-custom-card": card.id,
        "data-stage-card-kind": card.kind,
      }}
    >
      {card.kind === "comparison" && (
        <StageComparisonView card={card} captionId={`stg-cap-${card.id}`} />
      )}
      {card.kind === "chart" && (
        <StageChartView card={card} />
      )}
      {card.kind === "interactive" && (
        <StageInteractiveView
          card={card}
          submitDisabled={feedbackDisabled}
          onSubmitToChat={onSendFeedback}
        />
      )}
      {card.kind === "prototype" && (
        <StagePrototypeView
          card={card}
          isDemo={isDemo}
          resolvedTheme={resolvedTheme}
          onRequestSandbox={onRequestSandbox}
          onDraftFromPrototype={handleDraftFromPrototype}
        />
      )}
    </StagePanel>
  );
}

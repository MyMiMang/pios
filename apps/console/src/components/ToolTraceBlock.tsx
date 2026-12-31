import { useState } from "react";
import {
  formatToolDisplayName, formatTraceDuration, sanitizeTraceText, summarizeToolTraces,
} from "../api/tool-trace-format.ts";
import type { ToolTraceEntry } from "../api/types.ts";
import { ControlledStepList } from "./ControlledStepList.tsx";

export interface ToolTraceBlockProps {
  readonly traces: readonly ToolTraceEntry[];
  readonly modelLabel?: string | undefined;
  /**
   * 仅限离线单元测试检验展开态渲染时显式传入；
   * 生产入口严禁传 `true`，所有工具轨迹默认必须严格折叠为一行汇总。
   */
  readonly defaultExpanded?: boolean;
  /** 仅限离线单元测试检验“展开全部”状态时显式传入；默认 false。 */
  readonly defaultShowAll?: boolean;
}

export function ToolTraceBlock({
  traces,
  modelLabel,
  defaultExpanded = false,
  defaultShowAll = false,
}: ToolTraceBlockProps) {
  const [openPreviews, setOpenPreviews] = useState<ReadonlySet<string>>(() => new Set());

  if (traces.length === 0) return null;

  const summary = summarizeToolTraces(traces);
  const stateAttr = summary.isRunning ? "running" : (summary.errorCount > 0 ? "error" : "done");

  const togglePreview = (callId: string) => {
    setOpenPreviews(prev => {
      const next = new Set(prev);
      if (next.has(callId)) next.delete(callId);
      else next.add(callId);
      return next;
    });
  };

  const leadingIcon = summary.isRunning ? (
    <span className="tt-pulse" aria-hidden="true" />
  ) : summary.errorCount > 0 ? (
    <span className="tt-status-icon error" aria-hidden="true">!</span>
  ) : (
    <span className="tt-status-icon ok" aria-hidden="true">✓</span>
  );

  const cleanModel = modelLabel?.trim() || "";
  const compactMeta = (
    <span className="tt-meta-segs">
      {summary.errorCount > 0 && (
        <span className="tt-meta-err">{summary.errorCount} 异常</span>
      )}
      {summary.errorCount > 0 && (summary.metaLabel || cleanModel) && <span aria-hidden="true">·</span>}
      {summary.metaLabel && <span>{summary.metaLabel}</span>}
      {cleanModel && summary.metaLabel && <span aria-hidden="true">·</span>}
      {cleanModel && <span>{cleanModel}</span>}
    </span>
  );

  return (
    <ControlledStepList
      items={traces}
      getItemKey={step => step.callId}
      variant="surface"
      tone={summary.isRunning ? "running" : (summary.errorCount > 0 ? "error" : "default")}
      className="tool-trace-wrap"
      triggerClassName="tool-trace-trigger"
      listClassName="tool-trace-list"
      itemUnit="步"
      leading={leadingIcon}
      summary={summary.headline}
      meta={compactMeta}
      defaultExpanded={defaultExpanded}
      defaultShowAll={defaultShowAll}
      dataAttributes={{
        "data-tool-trace-block": "true",
        "data-tool-trace-state": stateAttr,
        "data-tool-trace-count": summary.total,
      }}
      renderItem={step => {
        const stepLabel = formatToolDisplayName(step.tool);
        const argsText = sanitizeTraceText(step.argsSummary, 110);
        const durText = formatTraceDuration(step.durationMs);
        const previewText = sanitizeTraceText(step.outputPreview, 1200);
        const previewOpen = openPreviews.has(step.callId);

        return (
          <div
            className="tool-trace-step"
            data-tool-step-status={step.status}
            data-tool-step-id={step.callId}
          >
            <div className="tool-trace-step-top">
              {step.status === "running" ? (
                <span className="tt-spinner" aria-label="运行中" />
              ) : step.status === "error" ? (
                <span className="tt-status-icon error" aria-label="异常">!</span>
              ) : (
                <span className="tt-status-icon ok" aria-label="完成">✓</span>
              )}
              <span className="tool-trace-step-name">{stepLabel}</span>
              {argsText && (
                <span className="tool-trace-step-args" title={argsText}>{argsText}</span>
              )}
              <span className="tool-trace-step-dur">
                {step.status === "running" ? "进行中…" : (durText || (step.status === "error" ? "失败" : "完成"))}
              </span>
            </div>

            {previewText && (
              <>
                <button
                  type="button"
                  className="tool-trace-preview-btn"
                  aria-expanded={previewOpen}
                  onClick={() => togglePreview(step.callId)}
                >
                  {previewOpen ? "收起结果预览" : "查看结果预览"}
                </button>
                {previewOpen && (
                  <pre className="tool-trace-preview-pre scroller">{previewText}</pre>
                )}
              </>
            )}
          </div>
        );
      }}
    />
  );
}

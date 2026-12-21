import { useState } from "react";
import {
  formatToolDisplayName, formatTraceDuration, sanitizeTraceText, summarizeToolTraces,
} from "../api/tool-trace-format.ts";
import type { ToolTraceEntry } from "../api/types.ts";

interface ToolTraceBlockProps {
  readonly traces: readonly ToolTraceEntry[];
  readonly defaultExpanded?: boolean;
}

export function ToolTraceBlock({ traces, defaultExpanded = false }: ToolTraceBlockProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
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

  return (
    <div
      className={`tool-trace-wrap${summary.isRunning ? " is-running" : ""}`}
      data-tool-trace-block="true"
      data-tool-trace-state={stateAttr}
      data-tool-trace-count={summary.total}
    >
      <button
        type="button"
        className="tool-trace-trigger"
        aria-expanded={expanded}
        onClick={() => setExpanded(v => !v)}
      >
        <span className="tool-trace-trigger-left">
          {summary.isRunning ? (
            <span className="tt-pulse" aria-hidden="true" />
          ) : summary.errorCount > 0 ? (
            <span className="tt-status-icon error" aria-hidden="true">!</span>
          ) : (
            <span className="tt-status-icon ok" aria-hidden="true">✓</span>
          )}
          <span className="tool-trace-summary-text">{summary.headline}</span>
        </span>
        <span className="tool-trace-meta">
          <span>{summary.metaLabel}</span>
          <span className={`tt-chevron${expanded ? " is-open" : ""}`} aria-hidden="true">▸</span>
        </span>
      </button>

      {expanded && (
        <div className="fold-panel-enter">
          <div className="tool-trace-list">
            {traces.map(step => {
              const stepLabel = formatToolDisplayName(step.tool);
              const argsText = sanitizeTraceText(step.argsSummary, 110);
              const durText = formatTraceDuration(step.durationMs);
              const previewText = sanitizeTraceText(step.outputPreview, 1200);
              const previewOpen = openPreviews.has(step.callId);

              return (
                <div
                  key={step.callId}
                  className="tool-trace-step"
                  data-tool-step-status={step.status}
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
            })}
          </div>
        </div>
      )}
    </div>
  );
}

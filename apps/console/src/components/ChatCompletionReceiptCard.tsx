import { useEffect, useRef, useState } from "react";
import type { ArtifactId, MissionId } from "@pios/contracts";
import { parseCompletionReceipt, type ReceiptTone } from "../api/completion-receipt-format.ts";
import { copyPlainText } from "../api/context-menu.ts";
import { MarkdownText } from "./MarkdownText.tsx";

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
      className="completion-receipt-card pios-enter-rise"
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

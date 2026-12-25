import { lazy, memo, Suspense, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { ImportedFileRef, InTurnMessageReceipt } from "@pios/contracts";
import type { QuotedMessageDraft } from "../api/context-menu.ts";
import type { OptimisticSendStatus } from "../api/types.ts";
import { formatInTurnModeLabel } from "../state/run-control-feedback.ts";

const ChatAttachmentGallery = lazy(() =>
  import("./ChatAttachmentGallery.tsx").then(m => ({ default: m.ChatAttachmentGallery })),
);

function CopyMiniIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.6" stroke="currentColor" strokeWidth="1.35" />
      <path d="M10.5 5.5V3.6A1.6 1.6 0 0 0 8.9 2H3.6A1.6 1.6 0 0 0 2 3.6v5.3a1.6 1.6 0 0 0 1.6 1.6h1.9" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

function CheckMiniIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.2 8.4L6.4 11.6L12.8 4.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function QuoteMiniIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6.2 4.2L2.8 7.6L6.2 11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.2 7.6H9.8C11.8 7.6 13.2 9 13.2 11v.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

interface MessageFooterBarProps {
  readonly align: "left" | "right";
  readonly timeLabel?: string | undefined;
  readonly fullTimeTitle?: string | undefined;
  readonly copyText?: string | undefined;
  readonly canQuote?: boolean | undefined;
  readonly onCopy?: (() => Promise<boolean> | boolean | void) | undefined;
  readonly onQuote?: (() => void) | undefined;
  readonly extra?: ReactNode | undefined;
}

export function MessageFooterBar({
  align,
  timeLabel,
  fullTimeTitle,
  copyText = "",
  canQuote = true,
  onCopy,
  onQuote,
  extra,
}: MessageFooterBarProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) globalThis.clearTimeout(timerRef.current);
  }, []);

  const hasText = copyText.trim().length > 0;
  if (!timeLabel && !hasText && !extra) return null;

  const handleCopyClick = async () => {
    if (!onCopy || !hasText) return;
    const res = await onCopy();
    if (res === false) return;
    setCopied(true);
    if (timerRef.current !== null) globalThis.clearTimeout(timerRef.current);
    timerRef.current = globalThis.setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 1500);
  };

  return (
    <div className={`msg-footer-bar is-${align}`} data-msg-footer="true">
      {timeLabel && (
        <time className="msg-footer-time tabular" data-msg-time="true" title={fullTimeTitle || timeLabel}>
          {timeLabel}
        </time>
      )}
      {hasText && onCopy && (
        <button
          type="button"
          className={`msg-footer-btn${copied ? " is-copied" : ""}`}
          data-msg-action="copy"
          title={copied ? "已复制到剪贴板" : "复制全文"}
          onClick={e => {
            e.stopPropagation();
            void handleCopyClick();
          }}
        >
          {copied ? <CheckMiniIcon /> : <CopyMiniIcon />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      )}
      {hasText && canQuote && onQuote && (
        <button
          type="button"
          className="msg-footer-btn"
          data-msg-action="quote"
          title="引用这条消息回复"
          onClick={e => {
            e.stopPropagation();
            onQuote();
          }}
        >
          <QuoteMiniIcon />
          <span>引用</span>
        </button>
      )}
      {extra}
    </div>
  );
}

interface ChatQuoteBannerProps {
  readonly quote: QuotedMessageDraft | null;
  readonly onClear: () => void;
}

export function ChatQuoteBanner({ quote, onClear }: ChatQuoteBannerProps) {
  if (!quote) return null;
  return (
    <div className="chat-quote-banner" data-chat-quote-banner="true" role="status">
      <div className="chat-quote-banner-body">
        <span className="chat-quote-banner-author">引用 {quote.author}</span>
        <span className="chat-quote-banner-text" title={quote.fullText}>{quote.excerpt}</span>
      </div>
      <button
        type="button"
        className="chat-quote-banner-close"
        data-chat-quote-clear="true"
        aria-label="取消引用"
        title="取消引用"
        onClick={onClear}
      >
        ×
      </button>
    </div>
  );
}

export function UserMessageContent({ text }: { readonly text: string }) {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("> 引用 · ")) {
    return <>{text}</>;
  }
  const splitIdx = normalized.indexOf("\n\n");
  const rawQuote = splitIdx >= 0 ? normalized.slice(0, splitIdx) : normalized;
  const replyBody = splitIdx >= 0 ? normalized.slice(splitIdx + 2) : "";
  const lines = rawQuote
    .split("\n")
    .map(l => l.replace(/^>\s?/, ""));
  const header = lines[0] ?? "引用";
  const quoteText = lines.slice(1).join("\n").trim();

  return (
    <>
      <div className="msg-user-quote" data-user-quote-block="true">
        <span className="msg-user-quote-head">{header}</span>
        {quoteText && <span className="msg-user-quote-body">{quoteText}</span>}
      </div>
      {replyBody && <span>{replyBody}</span>}
    </>
  );
}

interface UserMessageBubbleProps {
  readonly text: string;
  readonly timeLabel?: string | undefined;
  readonly fullTimeTitle?: string | undefined;
  readonly importedFiles?: readonly ImportedFileRef[] | undefined;
  readonly importedFileNames?: readonly string[] | undefined;
  readonly artifactNames?: readonly string[] | undefined;
  readonly canQuote?: boolean | undefined;
  readonly inTurnMode?: InTurnMessageReceipt["mode"] | undefined;
  readonly sendStatus?: OptimisticSendStatus | undefined;
  readonly sendErrorText?: string | undefined;
  readonly onCopy: () => Promise<boolean> | boolean | void;
  readonly onQuote: () => void;
  readonly onContextMenu: (e: ReactMouseEvent) => void;
  readonly onRetry?: (() => void) | undefined;
  readonly onRestore?: (() => void) | undefined;
  readonly onDismiss?: (() => void) | undefined;
}

export const UserMessageBubble = memo(function UserMessageBubble({
  text,
  timeLabel,
  fullTimeTitle,
  importedFiles,
  importedFileNames,
  artifactNames,
  canQuote = true,
  inTurnMode,
  sendStatus,
  sendErrorText,
  onCopy,
  onQuote,
  onContextMenu,
  onRetry,
  onRestore,
  onDismiss,
}: UserMessageBubbleProps) {
  const hasStructuredImports = Boolean(importedFiles && importedFiles.length > 0);
  const hasLegacyImports = !hasStructuredImports && Boolean(importedFileNames && importedFileNames.length > 0);
  const hasFiles = Boolean(artifactNames && artifactNames.length > 0);
  const isSending = sendStatus === "sending";
  const isFailed = sendStatus === "failed";
  const statusExtra = isSending ? (
    <span className="msg-send-status" data-send-indicator="sending" role="status">
      <span className="msg-send-dot" aria-hidden="true" />
      <span>发送中…</span>
    </span>
  ) : inTurnMode && !isFailed ? (
    <span className="msg-send-status" data-in-turn-mode={inTurnMode}>
      {formatInTurnModeLabel(inTurnMode)}
    </span>
  ) : undefined;
  return (
    <div className="msg-user-wrap" data-send-status={sendStatus}>
      <div className="msg-bubble-host is-user">
        <div
          className={`msg-user${isSending ? " is-sending" : isFailed ? " is-failed" : ""}`}
          onContextMenu={onContextMenu}
        >
          <UserMessageContent text={text} />
          {hasStructuredImports && (
            <Suspense
              fallback={
                <div className="msg-user-files" data-att-loading-fallback="true">
                  {importedFiles!.slice(0, 6).map((file, idx) => (
                    <span key={`imp-${file.id}-${idx}`} className="tag tag-ok">附件：{file.name}</span>
                  ))}
                  {importedFiles!.length > 6 && (
                    <span className="tag">共 {importedFiles!.length} 个附件…</span>
                  )}
                </div>
              }
            >
              <ChatAttachmentGallery importedFiles={importedFiles} importedFileNames={importedFileNames} />
            </Suspense>
          )}
          {(hasLegacyImports || hasFiles) && (
            <div className="msg-user-files">
              {hasLegacyImports && importedFileNames?.map((name, idx) => (
                <span key={`imp-${idx}-${name}`} className="tag tag-ok">附件：{name}</span>
              ))}
              {artifactNames?.map((f, idx) => (
                <span key={`art-${idx}-${f}`} className="tag">已有成品：{f}</span>
              ))}
            </div>
          )}
        </div>
        {isFailed && (
          <div className="msg-send-failed-bar" data-send-failed-bar="true" role="alert">
            <span className="msg-send-failed-reason" title={sendErrorText || "发送失败"}>
              {sendErrorText || "发送失败"}
            </span>
            <span className="msg-send-failed-actions">
              {onRetry && (
                <button
                  type="button"
                  className="msg-send-action-btn is-retry"
                  data-send-action="retry"
                  onClick={onRetry}
                >
                  重试
                </button>
              )}
              {onRestore && (
                <button
                  type="button"
                  className="msg-send-action-btn"
                  data-send-action="restore"
                  onClick={onRestore}
                >
                  放回输入框
                </button>
              )}
              {onDismiss && (
                <button
                  type="button"
                  className="msg-send-action-btn"
                  data-send-action="dismiss"
                  onClick={onDismiss}
                >
                  移除
                </button>
              )}
            </span>
          </div>
        )}
        <MessageFooterBar
          align="right"
          timeLabel={timeLabel}
          fullTimeTitle={fullTimeTitle}
          copyText={text}
          canQuote={canQuote && !isFailed}
          onCopy={onCopy}
          onQuote={onQuote}
          extra={statusExtra}
        />
      </div>
    </div>
  );
});

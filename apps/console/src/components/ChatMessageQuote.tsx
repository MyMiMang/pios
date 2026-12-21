import type { MouseEvent as ReactMouseEvent } from "react";
import type { QuotedMessageDraft } from "../api/context-menu.ts";

interface MessageHoverActionsProps {
  readonly align: "left" | "right";
  readonly canQuote?: boolean | undefined;
  readonly onCopy: () => void;
  readonly onQuote: () => void;
}

export function MessageHoverActions({
  align,
  canQuote = true,
  onCopy,
  onQuote,
}: MessageHoverActionsProps) {
  return (
    <div
      className={`msg-hover-actions is-${align}`}
      data-msg-actions="true"
      role="toolbar"
      aria-label="消息快捷操作"
    >
      <button
        type="button"
        className="msg-hover-btn"
        data-msg-action="copy"
        title="复制全文"
        onClick={e => {
          e.stopPropagation();
          onCopy();
        }}
      >
        复制
      </button>
      {canQuote && (
        <button
          type="button"
          className="msg-hover-btn"
          data-msg-action="quote"
          title="引用这条消息回复"
          onClick={e => {
            e.stopPropagation();
            onQuote();
          }}
        >
          引用
        </button>
      )}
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
  readonly importedFileNames?: readonly string[] | undefined;
  readonly artifactNames?: readonly string[] | undefined;
  readonly canQuote?: boolean | undefined;
  readonly onCopy: () => void;
  readonly onQuote: () => void;
  readonly onContextMenu: (e: ReactMouseEvent) => void;
}

export function UserMessageBubble({
  text,
  importedFileNames,
  artifactNames,
  canQuote = true,
  onCopy,
  onQuote,
  onContextMenu,
}: UserMessageBubbleProps) {
  const hasImports = Boolean(importedFileNames && importedFileNames.length > 0);
  const hasFiles = Boolean(artifactNames && artifactNames.length > 0);
  return (
    <div className="msg-user-wrap">
      <div className="msg-bubble-host is-user">
        {text.trim() && (
          <MessageHoverActions align="right" canQuote={canQuote} onCopy={onCopy} onQuote={onQuote} />
        )}
        <div className="msg-user" onContextMenu={onContextMenu}>
          <UserMessageContent text={text} />
          {(hasImports || hasFiles) && (
            <div className="msg-user-files">
              {importedFileNames?.map((name, idx) => (
                <span key={`imp-${idx}-${name}`} className="tag tag-ok">附件：{name}</span>
              ))}
              {artifactNames?.map((f, idx) => (
                <span key={`art-${idx}-${f}`} className="tag">已有成品：{f}</span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

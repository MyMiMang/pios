import { useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { SegmentId, SegmentSummary } from "@pios/contracts";
import type { ContextMenuPoint } from "../api/context-menu.ts";
import { formatShortDateTime } from "../api/tools-admin-format.ts";

export const DEFAULT_VISIBLE_TOPICS = 4;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatCompactTopicTime(ts: number, now?: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const ref = new Date(now ?? Date.now());
  const isToday = d.getFullYear() === ref.getFullYear()
    && d.getMonth() === ref.getMonth()
    && d.getDate() === ref.getDate();
  if (isToday) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export interface VisibleTopicsResult {
  readonly visible: readonly SegmentSummary[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly hiddenCount: number;
}

export function selectVisibleSidebarTopics(
  segments: readonly SegmentSummary[],
  queryText = "",
  expanded = false,
  limit = DEFAULT_VISIBLE_TOPICS,
): VisibleTopicsResult {
  const q = queryText.trim().toLowerCase();
  if (q) {
    const matched = segments.filter(s => (s.title || "未命名话题").toLowerCase().includes(q));
    return { visible: matched, total: matched.length, hasMore: false, hiddenCount: 0 };
  }
  if (expanded || segments.length <= limit) {
    return { visible: segments, total: segments.length, hasMore: false, hiddenCount: 0 };
  }
  const head = segments.slice(0, limit);
  const activeSeg = segments.find(s => s.active);
  const visible = activeSeg && !head.some(s => s.id === activeSeg.id)
    ? [activeSeg, ...segments.filter(s => s.id !== activeSeg.id).slice(0, Math.max(0, limit - 1))]
    : head;
  return {
    visible,
    total: segments.length,
    hasMore: true,
    hiddenCount: Math.max(0, segments.length - visible.length),
  };
}

function moreButtonPos(e: ReactMouseEvent<HTMLButtonElement>): ContextMenuPoint {
  const rect = e.currentTarget.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom + 4 };
}

export interface SidebarTopicListProps {
  readonly segments: readonly SegmentSummary[];
  readonly loading: boolean;
  readonly busy: boolean;
  readonly queryText?: string | undefined;
  readonly onSelect: (segmentId: SegmentId) => Promise<boolean>;
  readonly onFocusActive?: (() => void) | undefined;
  readonly onContextMenuTopic?: ((pos: ContextMenuPoint, seg: SegmentSummary, canDelete: boolean) => void) | undefined;
}

export function SidebarTopicList({
  segments,
  loading,
  busy,
  queryText = "",
  onSelect,
  onFocusActive,
  onContextMenuTopic,
}: SidebarTopicListProps) {
  const [expanded, setExpanded] = useState(false);
  const q = queryText.trim();
  const canDelete = segments.length > 1;

  const { visible } = useMemo(
    () => selectVisibleSidebarTopics(segments, q, expanded, DEFAULT_VISIBLE_TOPICS),
    [segments, q, expanded],
  );

  if (loading && segments.length === 0) {
    return <div className="orca-topic-status">正在加载话题…</div>;
  }
  if (visible.length === 0) return null;

  const showToggle = !q && segments.length > DEFAULT_VISIBLE_TOPICS;

  return (
    <div className="orca-topic-list" data-sidebar-topic-list="true" aria-label="历史话题列表">
      {visible.map(seg => {
        const title = seg.title?.trim() || "未命名话题";
        const compactTime = formatCompactTopicTime(seg.updatedAt);
        const tooltip = `${title} · ${seg.messageCount} 条消息 · ${formatShortDateTime(seg.updatedAt)}`;
        return (
          <div
            key={seg.id}
            className={`orca-topic-row${seg.active ? " is-active" : ""}`}
            data-topic-row={seg.id}
            data-topic-active={seg.active ? "true" : undefined}
            onContextMenu={e => {
              if (!onContextMenuTopic) return;
              e.preventDefault();
              e.stopPropagation();
              onContextMenuTopic({ x: e.clientX, y: e.clientY }, seg, canDelete);
            }}
          >
            <button
              type="button"
              className="orca-topic-btn"
              disabled={busy}
              title={tooltip}
              aria-current={seg.active ? "true" : undefined}
              onClick={() => {
                if (seg.active) {
                  onFocusActive?.();
                  return;
                }
                void onSelect(seg.id);
              }}
            >
              <span className={`orca-topic-dot${seg.active ? " is-active" : ""}`} aria-hidden="true" />
              <span className="orca-topic-title">{title}</span>
              {compactTime && <span className="orca-topic-time tabular">{compactTime}</span>}
            </button>
            {onContextMenuTopic && (
              <button
                type="button"
                className="orca-topic-more"
                data-topic-more={seg.id}
                aria-label={`话题「${title}」更多操作`}
                title="更多操作"
                onClick={e => {
                  e.stopPropagation();
                  onContextMenuTopic(moreButtonPos(e), seg, canDelete);
                }}
              >
                ⋯
              </button>
            )}
          </div>
        );
      })}

      {showToggle && (
        <button
          type="button"
          className="orca-topic-more-toggle"
          data-topic-expand-toggle="true"
          aria-expanded={expanded}
          onClick={() => setExpanded(v => !v)}
        >
          {expanded ? "收起" : `展开全部（共 ${segments.length} 个）`}
        </button>
      )}
    </div>
  );
}

export const ChatTopicPicker = SidebarTopicList;

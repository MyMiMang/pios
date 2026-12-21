import { isImeEvent } from "../utils/ime.ts";
import { useEffect, useRef, useState } from "react";
import type { SegmentId, SegmentSummary } from "@pios/contracts";
import { formatShortDateTime } from "../api/tools-admin-format.ts";
import { ChevronDownIcon, HistoryIcon } from "./Icons.tsx";

interface ChatTopicPickerProps {
  readonly segments: readonly SegmentSummary[];
  readonly loading: boolean;
  readonly busy: boolean;
  readonly onRefresh: () => Promise<readonly SegmentSummary[]>;
  readonly onSelect: (segmentId: SegmentId) => Promise<boolean>;
  readonly onCreate: (title?: string) => Promise<boolean>;
  readonly onRename: (segmentId: SegmentId, title: string) => Promise<boolean>;
  readonly onRemove: (segmentId: SegmentId) => Promise<boolean>;
}

export function ChatTopicPicker({
  segments,
  loading,
  busy,
  onRefresh,
  onSelect,
  onCreate,
  onRename,
  onRemove,
}: ChatTopicPickerProps) {
  const [open, setOpen] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [renamingId, setRenamingId] = useState<SegmentId | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmRemoveId, setConfirmRemoveId] = useState<SegmentId | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const activeSeg = segments.find(s => s.active) ?? segments[0] ?? null;

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && e.target instanceof Node && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const handleToggle = () => {
    const next = !open;
    setOpen(next);
    setRenamingId(null);
    setConfirmRemoveId(null);
    if (next) void onRefresh();
  };

  const handleRenameSubmit = async (segId: SegmentId) => {
    const clean = renameDraft.trim();
    if (!clean) return;
    const ok = await onRename(segId, clean);
    if (ok) {
      setRenamingId(null);
      setRenameDraft("");
    }
  };

  const handleRemoveConfirm = async (segId: SegmentId) => {
    const ok = await onRemove(segId);
    if (ok) setConfirmRemoveId(null);
  };

  const handleCreate = async () => {
    const ok = await onCreate(titleDraft.trim() || undefined);
    if (ok) {
      setTitleDraft("");
      setOpen(false);
    }
  };

  const handlePick = async (seg: SegmentSummary) => {
    if (seg.active) {
      setOpen(false);
      return;
    }
    const ok = await onSelect(seg.id);
    if (ok) setOpen(false);
  };

  return (
    <div className="topic-picker-wrap" ref={wrapRef}>
      <button
        type="button"
        id="btn-topic-picker"
        className="subtle-btn topic-picker-trigger"
        aria-expanded={open}
        onClick={handleToggle}
      >
        <HistoryIcon />
        <span className="topic-trigger-label">{activeSeg?.title || "历史话题"}</span>
        <ChevronDownIcon />
      </button>

      {open && (
        <div className="topic-popover" data-topic-popover="true" aria-label="历史话题列表">
          <div className="topic-popover-head">
            <strong>历史话题</strong>
            <span className="field-help">{segments.length} 个会话</span>
          </div>

          <div className="topic-create-row">
            <input
              type="text"
              id="input-new-topic-title"
              className="text-input"
              value={titleDraft}
              disabled={busy}
              placeholder="输入新话题标题（选填）…"
              onChange={e => setTitleDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !isImeEvent(e)) {
                  e.preventDefault();
                  void handleCreate();
                }
              }}
            />
            <button
              type="button"
              id="btn-create-topic"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => void handleCreate()}
            >
              + 新建话题
            </button>
          </div>

          <div className="topic-list scroller">
            {loading && segments.length === 0 ? (
              <div className="notice-box" style={{ textAlign: "center" }}>正在读取历史话题…</div>
            ) : segments.length === 0 ? (
              <div className="notice-box" style={{ textAlign: "center" }}>还没有历史话题记录。</div>
            ) : (
              segments.map(seg => {
                const isRenaming = renamingId === seg.id;
                const isRemoving = confirmRemoveId === seg.id;
                return (
                  <div
                    key={seg.id}
                    className={`topic-item-wrap${seg.active ? " is-active" : ""}`}
                    data-topic-id={seg.id}
                  >
                    {isRenaming ? (
                      <div className="topic-rename-row">
                        <input
                          type="text"
                          className="text-input"
                          value={renameDraft}
                          disabled={busy}
                          maxLength={80}
                          placeholder="输入新的话题名称…"
                          onChange={e => setRenameDraft(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === "Enter" && !isImeEvent(e)) {
                              e.preventDefault();
                              void handleRenameSubmit(seg.id);
                            } else if (e.key === "Escape") {
                              e.stopPropagation();
                              setRenamingId(null);
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={busy || !renameDraft.trim()}
                          onClick={() => void handleRenameSubmit(seg.id)}
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => setRenamingId(null)}
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={`topic-item${seg.active ? " is-active" : ""}`}
                          disabled={busy}
                          onClick={() => void handlePick(seg)}
                        >
                          <div className="topic-item-top">
                            <strong className="topic-item-title">{seg.title || "未命名话题"}</strong>
                            <span className="topic-item-meta tabular">
                              {seg.active ? "当前" : `${seg.messageCount} 条`}
                            </span>
                          </div>
                          {seg.lastPreview && <div className="topic-item-preview">{seg.lastPreview}</div>}
                          <div className="topic-item-time">
                            {seg.messageCount} 条消息 · {formatShortDateTime(seg.updatedAt)}
                          </div>
                        </button>
                        <div className="topic-item-actions">
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            disabled={busy}
                            onClick={() => {
                              setConfirmRemoveId(null);
                              setRenamingId(seg.id);
                              setRenameDraft(seg.title || "");
                            }}
                          >
                            重命名
                          </button>
                          {isRemoving ? (
                            <>
                              <button
                                type="button"
                                className="btn btn-sm btn-danger"
                                disabled={busy}
                                onClick={() => void handleRemoveConfirm(seg.id)}
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={busy}
                                onClick={() => setConfirmRemoveId(null)}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm btn-danger-ghost"
                              disabled={busy || segments.length <= 1}
                              onClick={() => {
                                setRenamingId(null);
                                setConfirmRemoveId(seg.id);
                              }}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

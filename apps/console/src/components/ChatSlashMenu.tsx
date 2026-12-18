import { useEffect, useRef } from "react";
import type { SlashCommandItem } from "../api/chat-format.ts";

interface ChatSlashMenuProps {
  readonly items: readonly SlashCommandItem[];
  readonly activeIndex: number;
  readonly onHoverIndex: (idx: number) => void;
  readonly onSelect: (item: SlashCommandItem) => void;
}

export function ChatSlashMenu({
  items,
  activeIndex,
  onHoverIndex,
  onSelect,
}: ChatSlashMenuProps) {
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, items.length]);

  if (items.length === 0) return null;

  return (
    <div className="slash-menu-pop scroller" role="listbox" aria-label="技能与提示词模板候选" data-slash-menu="true">
      <div className="slash-menu-head">
        <span>技能与提示词模板</span>
        <span className="field-help">↑↓ 选择 · Enter / Tab 插入 · Esc 关闭</span>
      </div>
      {items.map((item, idx) => {
        const active = idx === activeIndex;
        return (
          <button
            key={item.id}
            ref={active ? activeRef : null}
            type="button"
            role="option"
            aria-selected={active}
            className={`slash-menu-item${active ? " is-active" : ""}`}
            data-slash-option={item.id}
            onMouseEnter={() => onHoverIndex(idx)}
            onMouseDown={e => {
              e.preventDefault();
              onSelect(item);
            }}
          >
            <div className="slash-menu-top">
              <span className={`tag ${item.kind === "skill" ? "tag-accent" : "tag-ok"}`}>
                {item.kind === "skill" ? "技能" : "模板"}
              </span>
              <code className="slash-menu-cmd">{item.label}</code>
              {item.hint && <span className="slash-menu-hint">{item.hint}</span>}
            </div>
            <div className="slash-menu-desc">{item.description}</div>
          </button>
        );
      })}
    </div>
  );
}

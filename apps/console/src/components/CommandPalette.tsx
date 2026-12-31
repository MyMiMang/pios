import { useEffect, useMemo, useRef, useState } from "react";
import {
  COMMAND_PALETTE_GROUP_LABELS, COMMAND_PALETTE_GROUP_ORDER, filterCommandPaletteItems,
  type CommandPaletteGroup, type CommandPaletteItem,
} from "../api/command-palette.ts";
import { isImeEvent, useImeGuard } from "../utils/ime.ts";
import { CloseIcon, SearchIcon } from "./Icons.tsx";
import { RoleAvatar } from "./RoleAvatar.tsx";

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly items: readonly CommandPaletteItem[];
  readonly onClose: () => void;
}

export function CommandPalette({ open, items, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);
  const ime = useImeGuard();

  const filtered = useMemo(() => filterCommandPaletteItems(items, query), [items, query]);
  const grouped = useMemo(() => {
    const sections: { readonly group: CommandPaletteGroup; readonly items: readonly CommandPaletteItem[] }[] = [];
    for (const group of COMMAND_PALETTE_GROUP_ORDER) {
      const list = filtered.filter(i => i.group === group);
      if (list.length > 0) sections.push({ group, items: list });
    }
    return sections;
  }, [filtered]);
  const flatItems = useMemo(() => grouped.flatMap(g => g.items), [grouped]);
  const safeIdx = flatItems.length > 0 ? Math.min(activeIndex, flatItems.length - 1) : 0;

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIndex(0);
      return;
    }
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: "nearest" });
  }, [safeIdx, flatItems.length]);

  if (!open) return null;

  const executeItem = (item: CommandPaletteItem) => {
    onClose();
    item.run();
  };

  let cursor = -1;

  return (
    <div
      className="cmd-palette-backdrop"
      data-command-palette="true"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="cmd-palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="全局命令面板"
      >
        <div className="cmd-palette-search">
          <SearchIcon />
          <input
            ref={inputRef}
            type="text"
            className="cmd-palette-input"
            data-command-palette-input="true"
            value={query}
            placeholder="搜索页面、话题、小组成员或快捷操作…"
            aria-label="搜索命令"
            onChange={e => setQuery(e.target.value)}
            onCompositionStart={ime.onCompositionStart}
            onCompositionEnd={ime.onCompositionEnd}
            onKeyDown={e => {
              if (isImeEvent(e, ime)) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
                return;
              }
              if (e.key === "ArrowDown" && flatItems.length > 0) {
                e.preventDefault();
                setActiveIndex(i => (i + 1) % flatItems.length);
                return;
              }
              if (e.key === "ArrowUp" && flatItems.length > 0) {
                e.preventDefault();
                setActiveIndex(i => (i - 1 + flatItems.length) % flatItems.length);
                return;
              }
              if (e.key === "Enter" && flatItems.length > 0) {
                e.preventDefault();
                const picked = flatItems[safeIdx];
                if (picked) executeItem(picked);
              }
            }}
          />
          <button
            type="button"
            className="pios-icon-close"
            aria-label="关闭命令面板"
            title="关闭 (Esc)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="cmd-palette-list scroller" role="listbox" aria-label="可用命令">
          {grouped.length === 0 ? (
            <div className="cmd-palette-empty" data-command-palette-empty="true">
              没有找到匹配的页面、话题或操作
            </div>
          ) : (
            grouped.map(section => (
              <div key={section.group} className="cmd-palette-group" data-cmd-group={section.group}>
                <div className="cmd-palette-group-title">{COMMAND_PALETTE_GROUP_LABELS[section.group]}</div>
                {section.items.map(item => {
                  cursor += 1;
                  const idx = cursor;
                  const active = idx === safeIdx;
                  return (
                    <button
                      key={item.id}
                      ref={active ? activeItemRef : null}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`cmd-palette-item${active ? " is-active" : ""}`}
                      data-cmd-item={item.id}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => executeItem(item)}
                    >
                      <span className="cmd-palette-item-left">
                        {item.roleAvatar && (
                          <RoleAvatar
                            roleId={item.roleAvatar.roleId}
                            roleKind={item.roleAvatar.roleKind}
                            departmentId={item.roleAvatar.departmentId}
                            indexInDept={item.roleAvatar.indexInDept}
                            size="xs"
                          />
                        )}
                        <span className="cmd-palette-item-text">
                          <span className="cmd-palette-item-label">{item.label}</span>
                          {item.subtitle && <span className="cmd-palette-item-sub">{item.subtitle}</span>}
                        </span>
                      </span>
                      <span className="cmd-palette-item-right">
                        {item.badge && <span className="cmd-palette-badge tabular">{item.badge}</span>}
                        {item.shortcut && <kbd className="cmd-palette-kbd">{item.shortcut}</kbd>}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="cmd-palette-foot">
          <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}

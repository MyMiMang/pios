import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  clampContextMenuPosition, type ContextMenuState, type DesktopContextMenuItem,
} from "../api/context-menu.ts";

const useSafeLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface DesktopContextMenuProps {
  readonly menu: ContextMenuState | null;
  readonly onClose: () => void;
}

function isActionable(item: DesktopContextMenuItem): item is Extract<DesktopContextMenuItem, { readonly onSelect: () => void }> {
  return item.kind !== "separator" && !item.disabled;
}

export function DesktopContextMenu({ menu, onClose }: DesktopContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ readonly left: number; readonly top: number }>({
    left: menu?.x ?? 0,
    top: menu?.y ?? 0,
  });
  const [focusedIdx, setFocusedIdx] = useState<number>(-1);

  useSafeLayoutEffect(() => {
    if (!menu) return;
    setFocusedIdx(-1);
    const el = menuRef.current;
    const viewW = typeof window !== "undefined" ? window.innerWidth : 1280;
    const viewH = typeof window !== "undefined" ? window.innerHeight : 800;
    const menuW = el ? el.offsetWidth : 210;
    const menuH = el ? el.offsetHeight : Math.max(44, menu.items.length * 30 + 12);
    setPos(clampContextMenuPosition(menu.x, menu.y, menuW, menuH, viewW, viewH, 8));
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      onClose();
    };
    const onScroll = () => onClose();
    const onBlur = () => onClose();
    const onResize = () => onClose();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      const actionableIndices: number[] = [];
      menu.items.forEach((item, idx) => {
        if (isActionable(item)) actionableIndices.push(idx);
      });
      if (actionableIndices.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusedIdx(prev => {
          const cur = actionableIndices.indexOf(prev);
          return actionableIndices[(cur + 1) % actionableIndices.length]!;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusedIdx(prev => {
          const cur = actionableIndices.indexOf(prev);
          return actionableIndices[cur <= 0 ? actionableIndices.length - 1 : cur - 1]!;
        });
      } else if (e.key === "Home") {
        e.preventDefault();
        setFocusedIdx(actionableIndices[0]!);
      } else if (e.key === "End") {
        e.preventDefault();
        setFocusedIdx(actionableIndices[actionableIndices.length - 1]!);
      } else if (e.key === "Enter" || e.key === " ") {
        if (focusedIdx < 0) return;
        const target = menu.items[focusedIdx];
        if (target && isActionable(target)) {
          e.preventDefault();
          onClose();
          target.onSelect();
        }
      }
    };

    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onResize);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menu, focusedIdx, onClose]);

  if (!menu || menu.items.length === 0) return null;

  return (
    <div
      ref={menuRef}
      className="ctx-menu"
      role="menu"
      aria-label="快捷操作菜单"
      data-desktop-context-menu="true"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={e => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {menu.items.map((item, idx) => {
        if (item.kind === "separator") {
          return <div key={item.id} className="ctx-menu-sep" role="separator" />;
        }
        const active = idx === focusedIdx;
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            className={`ctx-menu-item${item.danger ? " is-danger" : ""}${active ? " is-focused" : ""}`}
            data-ctx-item={item.id}
            data-ctx-danger={item.danger ? "true" : undefined}
            disabled={item.disabled}
            onMouseEnter={() => { if (!item.disabled) setFocusedIdx(idx); }}
            onClick={() => {
              if (item.disabled) return;
              onClose();
              item.onSelect();
            }}
          >
            <span className="ctx-menu-label">{item.label}</span>
            {item.hint && <span className="ctx-menu-hint">{item.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}

import { useEffect, useRef } from "react";
import { detectConsolePlatform } from "../api/platform.ts";

export type GlobalShortcutAction =
  | "palette"
  | "new_topic"
  | "board"
  | "toggle_sidebar"
  | "toggle_settings"
  | "pending_or_inspector";

export interface ShortcutKeyLike {
  readonly key: string;
  readonly metaKey?: boolean | undefined;
  readonly ctrlKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  readonly shiftKey?: boolean | undefined;
  readonly isComposing?: boolean | undefined;
  readonly keyCode?: number | undefined;
  readonly target?: EventTarget | null | undefined;
}

export function isEditableEventTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { readonly tagName?: string; readonly isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function matchGlobalShortcut(
  e: ShortcutKeyLike,
  isMac: boolean,
): GlobalShortcutAction | null {
  if (e.isComposing || e.keyCode === 229) return null;
  if (e.altKey || e.shiftKey) return null;
  const mod = isMac ? (Boolean(e.metaKey) && !e.ctrlKey) : (Boolean(e.ctrlKey) && !e.metaKey);
  if (!mod) return null;

  const lower = e.key.toLowerCase();
  if (lower === "k") return "palette";
  if (lower === "n") return "new_topic";
  if (lower === "j") return "board";
  if (lower === "b") return "toggle_sidebar";
  if (lower === ",") return "toggle_settings";
  if (lower === ".") return "pending_or_inspector";
  return null;
}

export interface UseGlobalShortcutsOptions {
  readonly enabled: boolean;
  readonly onAction: (action: GlobalShortcutAction) => void;
}

export function useGlobalShortcuts({ enabled, onAction }: UseGlobalShortcutsOptions): void {
  const actionRef = useRef(onAction);
  actionRef.current = onAction;

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const isMac = detectConsolePlatform() === "macos";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const action = matchGlobalShortcut(e, isMac);
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      actionRef.current(action);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);
}

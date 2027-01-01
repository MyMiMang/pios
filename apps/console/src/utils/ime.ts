import { useCallback, useRef, type CompositionEventHandler, type KeyboardEvent } from "react";

const WEBKIT_IME_GRACE_MS = 120;

let globalComposing = false;
let globalEndedAt = 0;
let globalBlurGen = 0;
let globalListenerInstalled = false;

interface CompositionEventTarget {
  addEventListener(type: string, listener: () => void, capture?: boolean): void;
}

function ensureGlobalCompositionTracker() {
  if (globalListenerInstalled) return;
  const target = (globalThis as { readonly window?: CompositionEventTarget }).window;
  if (!target || typeof target.addEventListener !== "function") return;
  globalListenerInstalled = true;
  target.addEventListener("compositionstart", () => {
    globalComposing = true;
  }, true);
  target.addEventListener("compositionend", () => {
    globalComposing = false;
    globalEndedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  }, true);
  target.addEventListener("blur", () => {
    globalComposing = false;
    globalBlurGen += 1;
  }, true);
}

export interface ImeGuard {
  readonly onCompositionStart: CompositionEventHandler<HTMLElement>;
  readonly onCompositionEnd: CompositionEventHandler<HTMLElement>;
  readonly isComposingOrRecent: () => boolean;
}

/**
 * Guards against macOS WKWebView / Safari IME race where `compositionend`
 * fires immediately before the confirming `Enter` `keydown` event, while
 * resetting stuck composition flags if focus is lost mid-composition.
 */
export function useImeGuard(): ImeGuard {
  ensureGlobalCompositionTracker();
  const composingRef = useRef(false);
  const blurGenRef = useRef(globalBlurGen);
  const endedAtRef = useRef(0);

  const onCompositionStart = useCallback<CompositionEventHandler<HTMLElement>>(() => {
    composingRef.current = true;
    blurGenRef.current = globalBlurGen;
  }, []);

  const onCompositionEnd = useCallback<CompositionEventHandler<HTMLElement>>(() => {
    composingRef.current = false;
    endedAtRef.current = typeof performance !== "undefined" ? performance.now() : Date.now();
  }, []);

  const isComposingOrRecent = useCallback(() => {
    if (composingRef.current && blurGenRef.current !== globalBlurGen) {
      composingRef.current = false;
    }
    if (composingRef.current || globalComposing) return true;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    return (endedAtRef.current > 0 && now - endedAtRef.current < WEBKIT_IME_GRACE_MS)
      || (globalEndedAt > 0 && now - globalEndedAt < WEBKIT_IME_GRACE_MS);
  }, []);

  return { onCompositionStart, onCompositionEnd, isComposingOrRecent };
}

export function isImeEvent(e: KeyboardEvent<HTMLElement>, guard?: ImeGuard): boolean {
  ensureGlobalCompositionTracker();
  const native = e.nativeEvent as unknown as { readonly isComposing?: boolean; readonly keyCode?: number };
  if (native.isComposing || e.key === "Process" || globalComposing) return true;
  if (native.keyCode === 229) return true;
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (globalEndedAt > 0 && now - globalEndedAt < WEBKIT_IME_GRACE_MS) return true;
  return guard ? guard.isComposingOrRecent() : false;
}

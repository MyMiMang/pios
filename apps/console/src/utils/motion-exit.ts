import { useEffect, useRef, useState } from "react";

let cachedSupportsDisplayTransition: boolean | undefined;

export function canTransitionDisplay(): boolean {
  if (cachedSupportsDisplayTransition !== undefined) return cachedSupportsDisplayTransition;
  if (typeof window === "undefined" || typeof document === "undefined" || !document.body) return false;
  if (!window.CSS?.supports?.("transition-behavior", "allow-discrete")) {
    cachedSupportsDisplayTransition = false;
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  window.getComputedStyle(probe).display;
  probe.style.display = "none";
  cachedSupportsDisplayTransition = window.getComputedStyle(probe).display === "block";
  probe.remove();
  return cachedSupportsDisplayTransition;
}

export function supportsTopLayerExit(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay());
}

const dialogOpTokens = new WeakMap<HTMLDialogElement, number>();

function nextDialogToken(dialog: HTMLDialogElement): number {
  const next = (dialogOpTokens.get(dialog) ?? 0) + 1;
  dialogOpTokens.set(dialog, next);
  return next;
}

export function isDialogClosing(dialog: HTMLDialogElement | null): boolean {
  return Boolean(dialog && (dialog.hasAttribute("data-closing") || dialog.inert));
}

export async function closeDialogSmoothly(
  dialog: HTMLDialogElement | null,
  fallbackMs = 220,
): Promise<void> {
  if (!dialog || !dialog.open) return;
  if (supportsTopLayerExit()) {
    nextDialogToken(dialog);
    dialog.removeAttribute("data-closing");
    dialog.inert = false;
    dialog.close();
    return;
  }
  if (dialog.hasAttribute("data-closing")) return;
  const token = nextDialogToken(dialog);
  dialog.inert = true;
  dialog.setAttribute("data-closing", "true");
  const animations = typeof dialog.getAnimations === "function"
    ? dialog.getAnimations({ subtree: true })
    : [];
  if (animations.length > 0) {
    await Promise.race([
      Promise.allSettled(animations.map(a => a.finished)),
      new Promise<void>(resolve => { globalThis.setTimeout(resolve, fallbackMs); }),
    ]);
  }
  if (dialogOpTokens.get(dialog) !== token) return;
  dialog.removeAttribute("data-closing");
  dialog.inert = false;
  if (dialog.open) dialog.close();
}

export function openDialogSmoothly(dialog: HTMLDialogElement | null): void {
  if (!dialog) return;
  nextDialogToken(dialog);
  dialog.removeAttribute("data-closing");
  dialog.inert = false;
  if (!dialog.open) dialog.showModal();
}

export function usePresence(open: boolean, exitMs = 170): {
  readonly rendered: boolean;
  readonly state: "open" | "exiting";
} {
  const [rendered, setRendered] = useState(open);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (timerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (open) {
      setRendered(true);
      return;
    }
    if (!rendered) return;
    if (typeof window === "undefined") {
      setRendered(false);
      return;
    }
    const reduced = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const wait = reduced ? 115 : exitMs;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setRendered(false);
    }, wait);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [open, rendered, exitMs]);

  return {
    rendered: open || rendered,
    state: open ? "open" : "exiting",
  };
}

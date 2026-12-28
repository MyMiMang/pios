import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface SlidingIndicatorOptions {
  readonly activeSelector: string;
  readonly activeKey: string | number | null | undefined;
  readonly radius?: string | undefined;
}

export interface SlidingIndicatorResult {
  readonly indicatorRef: RefObject<HTMLSpanElement | null>;
  readonly ready: boolean;
}

export function useSlidingIndicator(
  hostRef: RefObject<HTMLElement | null>,
  { activeSelector, activeKey, radius }: SlidingIndicatorOptions,
): SlidingIndicatorResult {
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  useIsomorphicLayoutEffect(() => {
    const host = hostRef.current;
    const ind = indicatorRef.current;
    if (!host || !ind) return;

    const sync = () => {
      const target = host.querySelector<HTMLElement>(activeSelector);
      if (!target) {
        ind.style.opacity = "0";
        if (readyRef.current) {
          readyRef.current = false;
          setReady(false);
        }
        return;
      }
      const trackW = Math.max(host.scrollWidth, host.clientWidth);
      const trackH = Math.max(host.scrollHeight, host.clientHeight);
      if (trackW <= 0 || trackH <= 0) return;

      const left = target.offsetLeft;
      const right = Math.max(0, trackW - (left + target.offsetWidth));
      const top = target.offsetTop;
      const bottom = Math.max(0, trackH - (top + target.offsetHeight));

      ind.style.setProperty("--ind-track-w", `${trackW}px`);
      ind.style.setProperty("--ind-l", `${left}px`);
      ind.style.setProperty("--ind-r", `${right}px`);
      ind.style.setProperty("--ind-t", `${top}px`);
      ind.style.setProperty("--ind-b", `${bottom}px`);
      if (radius) ind.style.setProperty("--ind-rad", radius);
      ind.style.removeProperty("opacity");

      if (!readyRef.current) {
        if (rafRef.current !== null && typeof window !== "undefined") {
          window.cancelAnimationFrame(rafRef.current);
        }
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = null;
          readyRef.current = true;
          setReady(true);
        });
      }
    };

    sync();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(sync);
      ro.observe(host);
      for (const child of Array.from(host.children)) {
        if (child !== ind) ro.observe(child);
      }
    }
    const onResize = () => sync();
    window.addEventListener("resize", onResize);

    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", onResize);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [hostRef, activeSelector, activeKey, radius]);

  return { indicatorRef, ready };
}

import { useLayoutEffect, useRef, useState } from "react";
import { claimViewOrigin, screenSignal } from "../api/desktop-view.ts";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import { MonitorIcon } from "./Icons.tsx";

const delays = [900, 2400] as const;
type Phase = "waiting" | "live" | "retrying" | "failed";
const labels: Record<Phase, string> = {
  waiting: "正在等待画面确认…", live: "画面已连接", retrying: "连接中断，正在重连…", failed: "还没连上，请重新连接。",
};

function useScreen(view: DesktopActions["view"], enabled: boolean, taken: boolean, interactive: boolean) {
  const target = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ phase: Phase; taken: boolean; attempt: number }>({
    phase: "waiting", taken, attempt: 0,
  });
  const [attempt, setAttempt] = useState(0);
  const phase: Phase = enabled && state.taken === taken && state.attempt === attempt ? state.phase : "waiting";
  useLayoutEffect(() => {
    const root = target.current;
    if (!root || !enabled) return;
    let active = true;
    let timer: number | undefined;
    let release = () => {};
    let retries = 0;
    const setPhase = (next: Phase) =>
      setState(prev => (prev.phase === next && prev.taken === taken && prev.attempt === attempt
        ? prev : { phase: next, taken, attempt }));
    const dispose = () => {
      const current = release;
      release = () => {};
      current();
    };
    const stop = () => {
      active = false;
      clearTimeout(timer);
      dispose();
    };

    function retry() {
      if (!active) return;
      clearTimeout(timer);
      dispose();
      const delay = delays[retries++];
      setPhase(delay ? "retrying" : "failed");
      if (delay) timer = window.setTimeout(() => void connect(), delay);
    }
    async function connect() {
      if (!active || !root) return;
      try {
        const reply = await view();
        if (!active) return;
        const origin = await claimViewOrigin(reply, location.origin);
        if (!active) return;
        if (!origin || reply.takenOver !== taken || reply.expiresAt <= Date.now()) { retry(); return; }
        const frame = document.createElement("iframe");
        frame.title = "助理电脑实时画面";
        frame.referrerPolicy = "no-referrer";
        // The child must keep its own loopback origin for authenticated postMessage.
        // The validator forbids the parent origin; no forms, popups, downloads or navigation grants.
        frame.sandbox.add("allow-scripts", "allow-same-origin");
        frame.tabIndex = -1;
        // A WindowProxy survives navigation. A second document must not inherit
        // the previous document's ready signal or interactive state.
        let loaded = false;
        const onLoad = () => {
          if (loaded) retry();
          loaded = true;
        };
        let ready = false;
        const receive = (event: MessageEvent<unknown>) => {
          if (!active) return;
          const signal = screenSignal(event, frame, origin);
          if (signal === "pios.desktop.disconnected") { retry(); return; }
          if (!ready && signal === "pios.desktop.ready") {
            if (Date.now() >= reply.expiresAt) { retry(); return; }
            ready = true;
            retries = 0;
            clearTimeout(timer);
            setPhase("live");
          }
        };
        release = () => {
          frame.removeEventListener("load", onLoad);
          window.removeEventListener("message", receive);
          frame.remove();
          frame.removeAttribute("src");
        };
        frame.addEventListener("load", onLoad);
        window.addEventListener("message", receive);
        timer = window.setTimeout(retry, Math.min(10000, reply.expiresAt - Date.now()));
        frame.src = reply.url;
        root.replaceChildren(frame);
      } catch {
        retry();
      }
    }

    function hide() { stop(); setPhase("failed"); }
    window.addEventListener("pagehide", hide);
    setPhase("waiting");
    queueMicrotask(() => void connect());
    return () => { window.removeEventListener("pagehide", hide); stop(); };
  }, [enabled, view, taken, attempt]);

  useLayoutEffect(() => {
    const frame = target.current?.querySelector("iframe");
    if (frame) frame.tabIndex = phase === "live" && interactive ? 0 : -1;
  }, [interactive, phase]);
  return { target, phase, reconnect: () => setAttempt(n => n + 1) };
}

export function DesktopScreen({ actions, compact = false }: {
  readonly actions: DesktopActions; readonly compact?: boolean;
}) {
  const { status, demo, pending, run, view } = actions;
  const taken = Boolean(status?.takenOver);
  const busy = Boolean(pending || status?.operation || actions.uncertain);
  const { target, phase, reconnect } = useScreen(view, !demo, taken, taken && !busy);
  const locked = busy || !taken || phase !== "live";
  return (
    <section className="ds-screen" aria-label="实时画面">
      <div className="ds-row">
        <strong>实时画面</strong>
        <span role="status" className="field-help">{demo ? "演示 · 不连接真实电脑" : labels[phase]}</span>
      </div>
      <div className="ds-canvas">
        {demo ? (
          <div className="ds-overlay"><MonitorIcon /><span>演示画面</span></div>
        ) : (
          <>
            <div ref={target} className="ds-frame" inert={locked} />
            {phase !== "live" && <div className="ds-overlay"><MonitorIcon /><span>{labels[phase]}</span></div>}
          </>
        )}
      </div>
      <div className="ds-row">
        <span className="field-help">{taken ? "你已接管，派司和成员不能操作。关闭画面不会交回。" : "仅查看，接管后才能操作。"}</span>
        {!demo && phase !== "live" && (
          <button className="btn btn-sm btn-soft" type="button" disabled={busy} onClick={reconnect}>重新连接</button>
        )}
        <button className="btn btn-sm btn-primary" type="button" disabled={busy || (!demo && !taken && phase !== "live")}
          onClick={() => void run({ kind: "desktop.control", takenOver: !taken })}>
          {pending === "desktop.control" ? "正在确认…" : taken ? "交回控制" : "接管电脑"}
        </button>
      </div>
      {compact && actions.error && <span role="alert" className="field-help">{actions.error}</span>}
    </section>
  );
}

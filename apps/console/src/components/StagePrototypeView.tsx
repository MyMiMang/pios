import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StageCard, StageCardSandboxView, StagePrototypeViewport } from "@pios/contracts";
import { copyPlainText } from "../api/context-menu.ts";
import { buildDemoPrototypeDoc } from "../api/stage-card-formula.ts";

interface StagePrototypeViewProps {
  readonly card: Extract<StageCard, { kind: "prototype" }>;
  readonly isDemo: boolean;
  readonly resolvedTheme: "dark" | "light";
  readonly onRequestSandbox?: ((cardId: string, theme: "dark" | "light", forceRefresh?: boolean) => Promise<StageCardSandboxView | null>) | undefined;
  readonly onDraftFromPrototype: (text: string, label?: string) => void;
}

const MIN_FRAME_HEIGHT = 240;
const MAX_FRAME_HEIGHT = 1800;

export function StagePrototypeView({
  card, isDemo, resolvedTheme, onRequestSandbox, onDraftFromPrototype,
}: StagePrototypeViewProps) {
  const [mode, setMode] = useState<"preview" | "source">("preview");
  const [viewport, setViewport] = useState<StagePrototypeViewport>(card.spec.viewport ?? "auto");
  const [sourceLang, setSourceLang] = useState<"html" | "css" | "js">("html");
  const [copied, setCopied] = useState(false);
  const [frameHeight, setFrameHeight] = useState(360);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [sandboxUrl, setSandboxUrl] = useState<string | null>(null);
  const [sandboxLoading, setSandboxLoading] = useState(false);
  const [sandboxError, setSandboxError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const themeRef = useRef(resolvedTheme);
  themeRef.current = resolvedTheme;
  const draftCbRef = useRef(onDraftFromPrototype);
  draftCbRef.current = onDraftFromPrototype;
  const forceRefreshRef = useRef(false);
  const fetchSeqRef = useRef(0);

  useEffect(() => {
    setViewport(card.spec.viewport ?? "auto");
    setFrameHeight(360);
    setSourceLang("html");
    setSandboxUrl(null);
    setSandboxError(null);
  }, [card.id, card.revision, card.spec.viewport]);

  useEffect(() => {
    if (isDemo || mode !== "preview" || !onRequestSandbox) return;
    let cancelled = false;
    const seq = ++fetchSeqRef.current;
    const force = forceRefreshRef.current;
    forceRefreshRef.current = false;
    setSandboxLoading(true);
    setSandboxError(null);
    void onRequestSandbox(card.id, themeRef.current, force).then(view => {
      if (cancelled || seq !== fetchSeqRef.current) return;
      if (view && view.url) {
        setSandboxUrl(view.url);
      } else {
        setSandboxUrl(null);
        setSandboxError("暂时未能启动本地安全预览，请点击刷新重试。");
      }
      setSandboxLoading(false);
    });
    return () => { cancelled = true; };
  }, [isDemo, mode, card.id, card.revision, reloadSeq, onRequestSandbox]);

  const handleRefresh = () => {
    forceRefreshRef.current = true;
    setReloadSeq(n => n + 1);
  };

  const demoDoc = useMemo(
    () => (isDemo ? buildDemoPrototypeDoc(card, themeRef.current) : undefined),
    [isDemo, card, reloadSeq],
  );

  const postTheme = useCallback((theme: "dark" | "light") => {
    try {
      iframeRef.current?.contentWindow?.postMessage({ type: "pios:stage:theme", theme }, "*");
    } catch {
      // Ignore cross-origin frame teardown race.
    }
  }, []);

  useEffect(() => {
    postTheme(resolvedTheme);
  }, [resolvedTheme, postTheme]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frameWin = iframeRef.current?.contentWindow;
      if (!frameWin || event.source !== frameWin) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object" || data.cardId !== card.id) return;
      if (data.type === "pios:stage:height" && typeof data.height === "number" && Number.isFinite(data.height)) {
        setFrameHeight(Math.max(MIN_FRAME_HEIGHT, Math.min(MAX_FRAME_HEIGHT, Math.round(data.height))));
        return;
      }
      if (data.type === "pios:stage:action" && typeof data.text === "string" && data.text.trim()) {
        const label = typeof data.label === "string" && data.label.trim() ? data.label.trim() : undefined;
        draftCbRef.current(data.text.trim().slice(0, 2000), label);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [card.id]);

  const sourceTabs = useMemo(() => {
    const list: { readonly id: "html" | "css" | "js"; readonly label: string; readonly code: string }[] = [
      { id: "html", label: "HTML", code: card.spec.html },
    ];
    if (card.spec.css) list.push({ id: "css", label: "CSS", code: card.spec.css });
    if (card.spec.js) list.push({ id: "js", label: "JS", code: card.spec.js });
    return list;
  }, [card.spec.html, card.spec.css, card.spec.js]);

  const activeSource = sourceTabs.find(t => t.id === sourceLang) ?? sourceTabs[0]!;

  const handleCopySource = async () => {
    const ok = await copyPlainText(activeSource.code);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="stg-body-stack" data-stage-prototype="true">
      {card.spec.summary && <p className="stg-summary">{card.spec.summary}</p>}

      <div className="stg-toolbar">
        <div className="seg-group" role="tablist" aria-label="原型查看模式">
          <button type="button" role="tab" className="seg-btn" aria-selected={mode === "preview"} onClick={() => setMode("preview")}>
            预览
          </button>
          <button type="button" role="tab" className="seg-btn" aria-selected={mode === "source"} onClick={() => setMode("source")}>
            源码
          </button>
        </div>

        {mode === "preview" ? (
          <div className="stg-proto-tools">
            <div className="seg-group" role="group" aria-label="预览视口尺寸">
              {([
                ["auto", "自适应"],
                ["mobile", "手机"],
                ["desktop", "桌面"],
              ] as const).map(([vp, label]) => (
                <button
                  key={vp} type="button" className="seg-btn"
                  aria-pressed={viewport === vp}
                  onClick={() => setViewport(vp)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button" className="btn btn-sm btn-ghost"
              onClick={handleRefresh}
            >
              刷新
            </button>
          </div>
        ) : (
          <div className="stg-proto-tools">
            <div className="seg-group" role="tablist" aria-label="源码分段">
              {sourceTabs.map(tab => (
                <button
                  key={tab.id} type="button" role="tab" className="seg-btn"
                  aria-selected={activeSource.id === tab.id}
                  onClick={() => { setSourceLang(tab.id); setCopied(false); }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void handleCopySource()}>
              {copied ? "已复制" : "复制代码"}
            </button>
          </div>
        )}
      </div>

      {mode === "preview" ? (
        <div className={`stg-proto-stage is-vp-${viewport}`}>
          {!isDemo && sandboxLoading && !sandboxUrl ? (
            <div className="stg-proto-placeholder" role="status">正在准备本地安全沙箱预览…</div>
          ) : !isDemo && sandboxError ? (
            <div className="stg-proto-placeholder">
              <span>{sandboxError}</span>
              <button type="button" className="btn btn-sm btn-soft" onClick={handleRefresh}>重试</button>
            </div>
          ) : (
            <div className={`stg-proto-viewport is-vp-${viewport}`}>
              <iframe
                key={`${card.id}:${card.revision}:${reloadSeq}`}
                ref={iframeRef}
                className="stg-proto-frame"
                style={{ height: frameHeight }}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                title={`原型预览：${card.title}`}
                src={!isDemo ? (sandboxUrl ?? undefined) : undefined}
                srcDoc={isDemo ? demoDoc : undefined}
                onLoad={() => postTheme(themeRef.current)}
              />
            </div>
          )}
        </div>
      ) : (
        <pre className="stg-code-pre scroller" data-stage-prototype-source={activeSource.id}>
          <code className="mono">{activeSource.code}</code>
        </pre>
      )}
    </div>
  );
}

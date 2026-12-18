import { useEffect, useState } from "react";
import type { DesktopActions } from "../state/useDesktopActions.ts";
import { DesktopScreen } from "./DesktopScreen.tsx";
import { MonitorIcon } from "./Icons.tsx";

export function DesktopSidebar({ actions, onOpen }: {
  readonly actions: DesktopActions; readonly onOpen: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const running = !actions.uncertain && actions.status?.state === "running" && !actions.status.operation;
  useEffect(() => {
    if (!running) setExpanded(false);
    if (!expanded) return;
    const narrow = matchMedia("(max-width: 768px)");
    const hide = () => { if (narrow.matches) setExpanded(false); };
    narrow.addEventListener("change", hide);
    hide();
    return () => narrow.removeEventListener("change", hide);
  }, [running, expanded]);
  return (
    <div className="ds-side">
      <button type="button" className="nav-item" aria-expanded={running ? expanded : undefined}
        onClick={() => running ? setExpanded(!expanded) : onOpen()}>
        <MonitorIcon /><span>助理电脑</span><span className="ds-link">{expanded ? "收起" : "实时画面"}</span>
      </button>
      {running && expanded && <>
        <DesktopScreen key={actions.screen} actions={actions} compact />
        <button type="button" className="btn btn-sm btn-soft" onClick={onOpen}>放大画面与管理</button>
      </>}
      {!expanded && actions.status?.takenOver && !actions.uncertain && (
        <button type="button" className="btn btn-sm btn-soft" onClick={onOpen}>接管中 · 去交回</button>
      )}
      {actions.uncertain && <span className="field-help">状态待确认</span>}
    </div>
  );
}

import { useEffect, useId, useRef, useState } from "react";
import type { SystemLifecycleState } from "@pios/contracts";
import {
  formatSystemLifecycleBanner,
  type SystemLifecycleBannerModel,
} from "../api/system-lifecycle-format.ts";
import { usePresence } from "../utils/motion-exit.ts";

export interface SystemLifecycleBannerProps {
  readonly lifecycle: SystemLifecycleState | null | undefined;
  readonly dismissedKey?: string | null | undefined;
  readonly onDismiss?: ((dismissKey: string) => void) | undefined;
}

export function SystemLifecycleBanner({
  lifecycle,
  dismissedKey = null,
  onDismiss,
}: SystemLifecycleBannerProps) {
  const rawModel = formatSystemLifecycleBanner(lifecycle);
  const activeModel = rawModel && rawModel.dismissible && dismissedKey === rawModel.dismissKey ? null : rawModel;
  const [expanded, setExpanded] = useState(false);
  const detailId = useId();
  const lastModelRef = useRef<SystemLifecycleBannerModel | null>(null);
  const lastKeyRef = useRef<string | null>(null);
  if (activeModel) lastModelRef.current = activeModel;

  useEffect(() => {
    const nextKey = activeModel?.dismissKey ?? null;
    if (nextKey !== lastKeyRef.current) { lastKeyRef.current = nextKey; setExpanded(false); }
  }, [activeModel?.dismissKey]);

  const presence = usePresence(Boolean(activeModel), 150);
  const rendered = typeof window === "undefined" ? Boolean(activeModel) : presence.rendered;
  const displayModel = activeModel ?? (rendered ? lastModelRef.current : null);
  if (!rendered || !displayModel) return null;

  const isWarn = displayModel.tone === "warn";
  const showDetail = Boolean(displayModel.details && expanded && activeModel);

  return (
    <aside
      className={`sl-banner sl-banner--${displayModel.tone}`}
      data-system-lifecycle-banner="true"
      data-lifecycle-phase={displayModel.phase}
      data-state={typeof window === "undefined" ? "open" : presence.state}
      role={isWarn ? "alert" : "status"}
      aria-live={isWarn ? "assertive" : "polite"}
    >
      <div className="sl-banner-row">
        <span className={`sl-banner-dot sl-banner-dot--${displayModel.tone}`} aria-hidden="true" />
        <span className="sl-banner-text">{displayModel.message}</span>
        {displayModel.expandable && (
          <div className="sl-banner-actions">
            <button
              type="button"
              className="sl-banner-link"
              data-lifecycle-action="toggle-detail"
              aria-expanded={showDetail}
              aria-controls={detailId}
              onClick={() => setExpanded(v => !v)}
            >
              {showDetail ? "收起详情" : "查看详情"}
            </button>
            {displayModel.dismissible && onDismiss && (
              <button
                type="button"
                className="sl-banner-dismiss"
                data-lifecycle-action="dismiss"
                onClick={() => onDismiss(displayModel.dismissKey)}
              >
                知道了
              </button>
            )}
          </div>
        )}
      </div>
      {displayModel.details && showDetail && (
        <dl id={detailId} className="sl-banner-detail" data-lifecycle-detail="true">
          <div className="sl-detail-item"><dt>发生时间</dt><dd>{displayModel.details.time}</dd></div>
          <div className="sl-detail-item"><dt>版本变更</dt><dd>{displayModel.details.versionSummary}</dd></div>
          <div className="sl-detail-item"><dt>回退原因</dt><dd>{displayModel.details.reasonText}</dd></div>
          <div className="sl-detail-item"><dt>任务恢复</dt><dd>{displayModel.details.resumedText}</dd></div>
          {displayModel.details.quarantineNote && (
            <div className="sl-detail-item"><dt>后续保护</dt><dd>{displayModel.details.quarantineNote}</dd></div>
          )}
        </dl>
      )}
    </aside>
  );
}

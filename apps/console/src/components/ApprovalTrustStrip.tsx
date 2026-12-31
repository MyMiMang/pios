import type { ApprovalTrustGrantView } from "@pios/contracts";
import type { ApprovalGrantClearFilter } from "../api/pi-extras-types.ts";

export interface ApprovalTrustStripProps {
  readonly grants: readonly ApprovalTrustGrantView[];
  readonly busy?: boolean | undefined;
  readonly onClear: (filter?: ApprovalGrantClearFilter) => Promise<boolean> | void;
  readonly className?: string | undefined;
}

export function ApprovalTrustStrip({
  grants,
  busy = false,
  onClear,
  className,
}: ApprovalTrustStripProps) {
  if (grants.length === 0) return null;

  return (
    <div
      className={className ? `trust-strip ${className}` : "trust-strip"}
      data-trust-grant-strip="true"
      role="region"
      aria-label="当前临时信任授权"
    >
      <span className="trust-strip-label">已放行</span>
      <div className="trust-strip-list">
        {grants.map(grant => {
          const scopeLabel = grant.scope === "mission" ? "本项目" : "本会话";
          const key = `${grant.scope}:${grant.category}:${grant.missionId ?? ""}`;
          return (
            <span
              key={key}
              className="trust-pill"
              data-trust-grant-item={`${grant.scope}:${grant.category}`}
              title={`${scopeLabel}自动放行「${grant.label}」，高危与外发操作仍需确认`}
            >
              <span className="trust-pill-text">{scopeLabel} · {grant.label}</span>
              <button
                type="button"
                className="trust-pill-x"
                data-trust-grant-revoke={`${grant.scope}:${grant.category}`}
                aria-label={`收回${scopeLabel}「${grant.label}」放行`}
                title={`收回「${grant.label}」放行`}
                disabled={busy}
                onClick={() => void onClear({
                  scope: grant.scope,
                  category: grant.category,
                  ...(grant.missionId ? { missionId: grant.missionId } : {}),
                })}
              >
                ×
              </button>
            </span>
          );
        })}
      </div>
      <button
        type="button"
        className="trust-clear-btn"
        data-trust-grant-clear="all"
        disabled={busy}
        onClick={() => void onClear({ scope: "all" })}
      >
        全部收回
      </button>
    </div>
  );
}

import { useEffect, useId, useRef, useState } from "react";
import type { ArtifactId } from "@pios/contracts";
import type { ArtifactShowcaseModel } from "../api/artifact-showcase-format.ts";
import { copyPlainText } from "../api/context-menu.ts";

interface ArtifactShowcaseBannerProps {
  readonly model: ArtifactShowcaseModel;
  readonly onSelectArtifact?: ((id: ArtifactId) => void) | undefined;
}

function verdictSymbol(level: ArtifactShowcaseModel["verification"]["level"]): string {
  if (level === "unverified") return "○";
  return "✓";
}

export function ArtifactShowcaseBanner({
  model,
  onSelectArtifact,
}: ArtifactShowcaseBannerProps) {
  const [expanded, setExpanded] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drawerId = useId();

  useEffect(() => {
    setExpanded(false);
    setCopyState("idle");
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [model.artifactId]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
  }, []);

  const ctx = model.missionContext;
  const hasNotes = model.reviewNotes.length > 0;
  const hasCriteria = Boolean(ctx && ctx.criteria.length > 0);
  const hasVersions = model.versions.length >= 2;
  const copyableHash = model.hashFull || (model.hashShort !== "—" ? model.hashShort : "");

  const handleCopyHash = async () => {
    if (!copyableHash) return;
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    const ok = await copyPlainText(copyableHash);
    setCopyState(ok ? "copied" : "failed");
    copyTimerRef.current = setTimeout(() => {
      setCopyState("idle");
      copyTimerRef.current = null;
    }, 2000);
  };

  return (
    <section
      className="showcase-strip"
      data-artifact-showcase={model.artifactId}
      aria-label="交付信息与核验"
    >
      <div className="showcase-bar">
        <div className="showcase-bar-meta">
          <span
            className={`showcase-verdict is-${model.verification.tone}`}
            data-showcase-verification={model.verification.level}
            title={model.verification.description}
          >
            <span className="showcase-verdict-icon" aria-hidden="true">
              {verdictSymbol(model.verification.level)}
            </span>
            <span>{model.verification.label}</span>
          </span>
          <span className="showcase-sep" aria-hidden="true">·</span>
          <span className="showcase-meta-item tabular">{model.sizeLabel}</span>
          <span className="showcase-sep" aria-hidden="true">·</span>
          <span className="showcase-meta-item">{model.producerLabel}</span>
          {model.createdAtLabel && (
            <>
              <span className="showcase-sep" aria-hidden="true">·</span>
              <span className="showcase-meta-item tabular">{model.createdAtLabel}</span>
            </>
          )}
          {ctx && ctx.activeIncidentCount > 0 && (
            <span
              className="showcase-alert-pill tabular"
              data-showcase-active-incidents={ctx.activeIncidentCount}
            >
              异常 {ctx.activeIncidentCount}
            </span>
          )}
        </div>

        <div className="showcase-bar-actions">
          {hasVersions && (
            <div className="showcase-ver-inline" role="group" aria-label="切换版本">
              {model.versions.map(v => (
                <button
                  key={v.id}
                  type="button"
                  className={`showcase-ver-chip tabular${v.isCurrent ? " is-current" : ""}`}
                  data-inline-version-id={v.id}
                  aria-current={v.isCurrent ? "true" : undefined}
                  disabled={!onSelectArtifact}
                  onClick={() => onSelectArtifact?.(v.id)}
                >
                  v{v.version}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className={`showcase-toggle-btn${expanded ? " is-open" : ""}`}
            data-showcase-toggle="true"
            aria-expanded={expanded}
            aria-controls={drawerId}
            onClick={() => setExpanded(prev => !prev)}
          >
            <span>详情</span>
            <span className="showcase-chevron" aria-hidden="true">▾</span>
          </button>
        </div>
      </div>

      {model.isViewingHistory && (
        <div className="showcase-history-bar" data-showcase-history-notice="true" role="status">
          <span>当前正在查看历史版本（第 {model.version} 版）</span>
          {onSelectArtifact && (
            <button
              type="button"
              className="showcase-link-btn"
              data-showcase-jump-latest="true"
              onClick={() => onSelectArtifact(model.latestVersionId)}
            >
              切回最新版（第 {model.latestVersionNumber} 版）
            </button>
          )}
        </div>
      )}

      <div
        id={drawerId}
        className="showcase-drawer"
        data-showcase-drawer="true"
        data-open={expanded ? "true" : "false"}
        hidden={!expanded}
      >
        <div className="showcase-kv-grid">
          <div className="showcase-kv-row">
            <span className="showcase-kv-key">所属</span>
            <span className="showcase-kv-val">
              <span>{model.projectTitle}</span>
              {ctx?.controlStateLabel && (
                <span className="showcase-meta-item">· {ctx.controlStateLabel}</span>
              )}
            </span>
          </div>
          <div className="showcase-kv-row">
            <span className="showcase-kv-key">产出</span>
            <span className="showcase-kv-val">
              <span>{model.producerLabel}</span>
              {ctx && ctx.activeIncidentCount === 0 && ctx.resolvedIncidentCount > 0 && (
                <span
                  className="showcase-meta-item tabular"
                  data-showcase-resolved-incidents={ctx.resolvedIncidentCount}
                >
                  · 已内部化解异常 {ctx.resolvedIncidentCount} 项
                </span>
              )}
            </span>
          </div>
          <div className="showcase-kv-row">
            <span className="showcase-kv-key">校验码</span>
            <span className="showcase-kv-val">
              <code
                className="showcase-hash-code tabular"
                data-showcase-hash={model.hashShort}
                title={copyableHash || undefined}
              >
                {copyableHash || model.hashShort}
              </code>
              {copyableHash && (
                <button
                  type="button"
                  className={`showcase-copy-btn${copyState === "copied" ? " is-copied" : copyState === "failed" ? " is-failed" : ""}`}
                  data-showcase-copy-hash="true"
                  onClick={() => void handleCopyHash()}
                >
                  {copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制"}
                </button>
              )}
            </span>
          </div>
        </div>

        {ctx?.goal && (
          <div className="showcase-section">
            <span className="showcase-sub-label">交付目标</span>
            <span className="showcase-goal-text">{ctx.goal}</span>
          </div>
        )}

        {hasNotes && (
          <div className="showcase-section" data-showcase-reviews="true">
            <span className="showcase-sub-label">内部复核与校验记录</span>
            <ul className="showcase-review-list">
              {model.reviewNotes.map((item, idx) => (
                <li key={`${item.source}-${idx}`} className="showcase-review-item">
                  <span className="showcase-review-source">{item.source}</span>
                  <span>{item.note}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {hasCriteria && ctx && (
          <div className="showcase-section" data-showcase-criteria="true">
            <span className="showcase-sub-label">对应验收要求（{ctx.criteria.length} 项）</span>
            <ul className="showcase-criteria-list">
              {ctx.criteria.map(c => (
                <li key={c.id}>
                  <strong>{c.requirement}</strong>
                  {c.check && <span className="showcase-criteria-check"> · {c.check}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}

        {hasVersions && (
          <div className="showcase-section" data-showcase-versions="true">
            <span className="showcase-sub-label">版本演进（共 {model.versions.length} 版）</span>
            <div className="showcase-version-strip" role="list" aria-label="版本时间轴">
              {model.versions.map(v => (
                <button
                  key={v.id}
                  type="button"
                  role="listitem"
                  className={`showcase-version-pill tabular${v.isCurrent ? " is-current" : ""}`}
                  data-version-id={v.id}
                  data-version-num={v.version}
                  aria-current={v.isCurrent ? "true" : undefined}
                  disabled={!onSelectArtifact}
                  onClick={() => onSelectArtifact?.(v.id)}
                >
                  <span>第 {v.version} 版</span>
                  {v.isLatest && <span className="showcase-latest-dot">最新</span>}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

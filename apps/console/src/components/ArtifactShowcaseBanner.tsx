import type { ArtifactId } from "@pios/contracts";
import type { ArtifactShowcaseModel, ShowcaseBadgeTone } from "../api/artifact-showcase-format.ts";

interface ArtifactShowcaseBannerProps {
  readonly model: ArtifactShowcaseModel;
  readonly onSelectArtifact?: ((id: ArtifactId) => void) | undefined;
}

function toneTagClass(tone: ShowcaseBadgeTone): string {
  if (tone === "ok") return "tag tag-ok";
  if (tone === "accent") return "tag tag-accent";
  if (tone === "warn") return "tag tag-warn";
  return "tag";
}

export function ArtifactShowcaseBanner({
  model,
  onSelectArtifact,
}: ArtifactShowcaseBannerProps) {
  const ctx = model.missionContext;
  const hasNotes = model.reviewNotes.length > 0;
  const hasCriteria = Boolean(ctx && ctx.criteria.length > 0);
  const hasVersions = model.versions.length >= 2;
  const hasEvidenceBox = hasNotes || hasCriteria || Boolean(ctx?.goal);

  return (
    <section
      className="showcase-card"
      data-artifact-showcase={model.artifactId}
      aria-label="成果只读展台"
    >
      <div className="showcase-meta-row">
        <span
          className={toneTagClass(model.verification.tone)}
          data-showcase-verification={model.verification.level}
          title={model.verification.description}
        >
          {model.verification.label}
        </span>
        <span className="showcase-meta-item">{model.sizeLabel}</span>
        <span className="showcase-meta-sep" aria-hidden="true">·</span>
        <span className="showcase-meta-item tabular" data-showcase-hash={model.hashShort}>
          校验码 {model.hashShort}
        </span>
        <span className="showcase-meta-sep" aria-hidden="true">·</span>
        <span className="showcase-meta-item">所属：{model.projectTitle}</span>
        <span className="showcase-meta-sep" aria-hidden="true">·</span>
        <span className="showcase-meta-item">产出：{model.producerLabel}</span>
        {ctx?.controlStateLabel && (
          <span className="tag">{ctx.controlStateLabel}</span>
        )}
        {ctx && ctx.activeIncidentCount > 0 && (
          <span className="tag tag-warn" data-showcase-active-incidents={ctx.activeIncidentCount}>
            内部跟进异常 {ctx.activeIncidentCount} 项
          </span>
        )}
        {ctx && ctx.activeIncidentCount === 0 && ctx.resolvedIncidentCount > 0 && (
          <span className="tag tag-ok" data-showcase-resolved-incidents={ctx.resolvedIncidentCount}>
            已内部化解异常 {ctx.resolvedIncidentCount} 项
          </span>
        )}
      </div>

      {hasEvidenceBox && (
        <div className="showcase-evidence">
          {ctx?.goal && (
            <div className="showcase-goal">
              <span className="showcase-sub-label">交付目标</span>
              <span>{ctx.goal}</span>
            </div>
          )}

          {hasNotes && (
            <div className="showcase-reviews" data-showcase-reviews="true">
              <span className="showcase-sub-label">内部复核与校验记录</span>
              <ul className="showcase-review-list">
                {model.reviewNotes.map((item, idx) => (
                  <li key={`${item.source}-${idx}`} className="showcase-review-item">
                    <span className="tag">{item.source}</span>
                    <span>{item.note}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {hasCriteria && ctx && (
            ctx.criteria.length <= 3 ? (
              <div className="showcase-criteria" data-showcase-criteria="true">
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
            ) : (
              <details className="showcase-criteria-fold" data-showcase-criteria="true">
                <summary>查看对应验收要求（{ctx.criteria.length} 项）</summary>
                <ul className="showcase-criteria-list">
                  {ctx.criteria.map(c => (
                    <li key={c.id}>
                      <strong>{c.requirement}</strong>
                      {c.check && <span className="showcase-criteria-check"> · {c.check}</span>}
                    </li>
                  ))}
                </ul>
              </details>
            )
          )}
        </div>
      )}

      {hasVersions && (
        <div className="showcase-versions" data-showcase-versions="true">
          <div className="showcase-versions-head">
            <span className="showcase-sub-label">版本演进与历史回退查看（共 {model.versions.length} 版）</span>
          </div>
          <div className="showcase-version-strip" role="list" aria-label="版本时间轴">
            {model.versions.map(v => (
              <button
                key={v.id}
                type="button"
                role="listitem"
                className={`showcase-version-pill${v.isCurrent ? " is-current" : ""}`}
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

          {model.isViewingHistory && (
            <div className="showcase-history-notice" data-showcase-history-notice="true" role="status">
              <span>
                当前正在查看历史版本（第 {model.version} 版），可直接导出作回退备份，或一键切回最新版。
              </span>
              {onSelectArtifact && (
                <button
                  type="button"
                  className="btn btn-sm btn-soft"
                  data-showcase-jump-latest="true"
                  onClick={() => onSelectArtifact(model.latestVersionId)}
                >
                  切回最新版（第 {model.latestVersionNumber} 版）
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div className="showcase-foot-note">
        这份成果由团队内部审核完成后直接呈现给你；如果想调整内容或回退方向，直接回「聊天」告诉派司即可。
      </div>
    </section>
  );
}

import type { ArtifactDiff } from "@pios/contracts";

interface ArtifactDiffViewProps {
  readonly loading: boolean;
  readonly diff: ArtifactDiff | null;
}

export function ArtifactDiffView({ loading, diff }: ArtifactDiffViewProps) {
  if (loading) {
    return <div className="notice-box" data-artifact-diff-loading="true">正在逐行比对版本差异…</div>;
  }
  if (!diff) {
    return <div className="notice-box">暂时无法获取该文件的版本对比内容。</div>;
  }

  return (
    <div className="unified-diff-card" data-artifact-diff-view="true">
      <div className="doc-preview-bar">
        <span>
          版本对比：第 {diff.fromVersion} 版 → 第 {diff.toVersion} 版
        </span>
        <div className="diff-stat-badges tabular">
          <span className="tag tag-ok">+{diff.added}</span>
          <span className="tag tag-danger">-{diff.removed}</span>
        </div>
      </div>

      {diff.hunks.length === 0 ? (
        <div className="notice-box" style={{ margin: 12 }}>
          两个版本的正文内容完全一致，没有文字改动。
        </div>
      ) : (
        <div className="unified-diff-body scroller" tabIndex={0} role="region" aria-label="逐行版本对比">
          {diff.hunks.map((line, idx) => {
            const sign = line.kind === "add" ? "+" : (line.kind === "del" ? "-" : " ");
            return (
              <div key={idx} className={`udiff-line is-${line.kind}`}>
                <span className="udiff-lineno tabular" aria-hidden="true">{idx + 1}</span>
                <span className="udiff-sign" aria-hidden="true">{sign}</span>
                <span className="udiff-text">{line.text || " "}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

import type { ArtifactId } from "@pios/contracts";
import type { ConsoleProjection } from "../api/types.ts";

interface FilesViewProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly selectedArtifactId: ArtifactId | null;
  readonly showDiff: boolean;
  readonly mobileDetailOpen: boolean;
  readonly onSelectArtifact: (id: ArtifactId) => void;
  readonly onToggleDiff: () => void;
  readonly onMobileBack: () => void;
  readonly onOpenRevise: (id: ArtifactId) => void;
  readonly onAcceptArtifact: (id: ArtifactId, note: string) => void;
  readonly onExport: (id: ArtifactId, title: string, mediaType: string) => void;
}

export function FilesView({
  isDemo,
  data,
  selectedArtifactId,
  showDiff,
  mobileDetailOpen,
  onSelectArtifact,
  onToggleDiff,
  onMobileBack,
  onOpenRevise,
  onAcceptArtifact,
  onExport,
}: FilesViewProps) {
  const list = data.artifacts;
  const selected = list.find(a => a.id === selectedArtifactId) ?? list[0] ?? null;
  const detail = selected ? data.fileDetails[selected.id] ?? null : null;

  const groups: { title: string; items: typeof list[number][] }[] = [];
  for (const item of list) {
    const projectTitle = data.fileDetails[item.id]?.projectTitle ?? "已完成文件";
    const existing = groups.find(g => g.title === projectTitle);
    if (existing) existing.items.push(item);
    else groups.push({ title: projectTitle, items: [item] });
  }

  const hasDiff = Boolean(detail?.diffV1 && detail?.diffV2);
  const showingDiff = hasDiff && showDiff;
  const selectedMission = selected
    ? data.snapshot.missions.find(m => m.id === selected.missionId) ?? null
    : null;
  const canOwnerAccept = !isDemo && Boolean(
    selected
    && selectedMission?.controlState === "active"
    && (selected.verificationLevel === "checked" || selected.verificationLevel === "peer_reviewed"),
  );
  const canRevise = Boolean(
    selected && (isDemo || data.completedFinalArtifactIds.includes(selected.id)),
  );

  return (
    <div className={`split-view${mobileDetailOpen ? " mobile-detail" : ""}`}>
      <div className="split-left scroller">
        {groups.length === 0 ? (
          <div className="notice-box" style={{ textAlign: "center", padding: "32px 18px" }}>
            还没有做好的文件。<br />部门交付完都会干干净净放在这里。
          </div>
        ) : (
          groups.map(group => (
            <div key={group.title}>
              <div className="file-group-label">{group.title}</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
                {group.items.map(item => {
                  const meta = data.fileDetails[item.id];
                  const active = selected?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`file-item${active ? " is-selected" : ""}`}
                      onClick={() => onSelectArtifact(item.id)}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <strong style={{ fontSize: 14 }}>{item.title}</strong>
                        <span className="tag">第 {item.version} 版</span>
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                        {meta ? `${meta.author} · ${meta.updatedAt}` : "已完成"}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>

      <section className="split-right scroller" aria-label="文件预览">
        {!selected || !detail ? (
          <div className="notice-box" style={{ textAlign: "center", marginTop: 40 }}>
            选左边任意一份文件，直接在这里看内容。
          </div>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <button type="button" className="btn btn-sm btn-ghost mobile-back-btn" onClick={onMobileBack}>
                    ← 返回
                  </button>
                  <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{selected.title}</h2>
                  <span className={`tag ${selected.kind === "deliverable" ? "tag-ok" : "tag-warn"}`}>
                    第 {selected.version} 版 · {selected.kind === "deliverable" ? "正式交付" : "过程草稿"}
                  </span>
                </div>
                <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 4 }}>
                  {isDemo
                    ? `由 ${detail.author} 使用 ${detail.modelUsed} 完成`
                    : `${detail.author} · ${detail.modelUsed} · ${detail.updatedAt}`}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {hasDiff && (
                  <button
                    type="button"
                    id="btn-toggle-diff"
                    className={`btn btn-sm${showingDiff ? " btn-soft" : ""}`}
                    onClick={onToggleDiff}
                  >
                    {showingDiff ? "回到正文预览" : `看改了哪里（第 1 版 → 第 ${selected.version} 版）`}
                  </button>
                )}
                {canRevise && (
                  <button
                    type="button"
                    id="btn-file-revise"
                    className="btn btn-sm btn-primary"
                    onClick={() => onOpenRevise(selected.id)}
                  >
                    让部门接着改
                  </button>
                )}
                {canOwnerAccept && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => onAcceptArtifact(selected.id, "老板已确认验收")}
                  >
                    确认验收
                  </button>
                )}
                <button
                  type="button"
                  id="btn-file-export"
                  className="btn btn-sm"
                  onClick={() => onExport(selected.id, selected.title, selected.mediaType)}
                >
                  导出
                </button>
              </div>
            </div>

            {!isDemo && (
              <div className="notice-box">
                {canRevise
                  ? "这是已结项的最终正式交付：可点右上角「导出」下载核验后的原件，或点「让部门接着改」让总经理另开项目按新要求改一版，原版仍完整保留。"
                  : "可点右上角「导出」下载核验后的文件内容；待所属项目结项并形成最终正式交付后，可直接在这里点「让部门接着改」。"}
              </div>
            )}

            {showingDiff && detail.diffV1 && detail.diffV2 ? (
              <div className="diff-columns">
                <div className="diff-card">
                  <div className="diff-card-head" style={{ color: "var(--danger)" }}>改之前（第 1 版）</div>
                  <div className="diff-card-body">
                    {detail.diffV1.map(ln => (
                      <div key={ln.label} className={`diff-row ${ln.changed ? "del" : "same"}`}>
                        <div style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginBottom: 2 }}>{ln.label}</div>
                        <div>{ln.text}</div>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="diff-card">
                  <div className="diff-card-head" style={{ color: "var(--ok)" }}>改之后（第 {selected.version} 版）</div>
                  <div className="diff-card-body">
                    {detail.diffV2.map(ln => (
                      <div key={ln.label} className={`diff-row ${ln.changed ? "add" : "same"}`}>
                        <div style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginBottom: 2 }}>{ln.label}</div>
                        <div>{ln.text}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div className="notice-box">{detail.summary}</div>
                <div style={{ border: "1px solid var(--border-hairline)", borderRadius: "var(--r-md)", overflow: "hidden" }}>
                  <table className="clean-table">
                    <thead>
                      <tr><th>条目</th><th>内容</th><th>备注</th></tr>
                    </thead>
                    <tbody>
                      {detail.rows.map((row, idx) => (
                        <tr key={`${row[0]}-${idx}`}>
                          <td style={{ fontWeight: 550 }}>{row[0]}</td>
                          <td>{row[1]}</td>
                          <td style={{ color: "var(--text-secondary)" }}>{row[2]}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}

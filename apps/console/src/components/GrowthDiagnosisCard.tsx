import type { Diagnosis } from "@pios/contracts";

interface GrowthDiagnosisCardProps {
  readonly diagnoses: readonly Diagnosis[];
  readonly busyId: string | null;
  readonly onReview: (id: string, status: "reviewed" | "dismissed") => void;
}

function categoryMeta(cat: Diagnosis["category"]): { readonly label: string; readonly cls: string } {
  switch (cat) {
    case "design": return { label: "PiOS 程序优化提案", cls: "tag-warn" };
    case "experience": return { label: "柔性经验沉淀", cls: "tag-ok" };
    case "operation": return { label: "偶发操作记录", cls: "" };
  }
}

function signalLabel(signal: Diagnosis["signal"]): string {
  switch (signal) {
    case "blocker": return "卡点阻塞";
    case "friction": return "退回摩擦";
    case "failure": return "执行失败";
  }
}

export function GrowthDiagnosisCard({ diagnoses, busyId, onReview }: GrowthDiagnosisCardProps) {
  return (
    <section className="set-card" id="growth-diagnosis-card" style={{ marginTop: 14 }}>
      <div className="set-card-title">
        <span>柔性自我诊断与 PiOS 优化提案</span>
        <span className="field-help">{diagnoses.length} 条记录</span>
      </div>
      <p className="field-help" style={{ marginBottom: 10 }}>
        系统自动区分偶发操作、可沉淀经验与 PiOS 自身设计缺陷；优化提案须经你审阅，不会私自改写硬规则。
      </p>
      {diagnoses.length === 0 ? (
        <div className="field-help">暂无异常复盘或软件优化提案。</div>
      ) : (
        <div style={{ display: "grid", gap: 10 }}>
          {diagnoses.slice(0, 12).map(item => {
            const cat = categoryMeta(item.category);
            return (
              <article key={item.id} className="inline-form-box" data-diagnosis-id={item.id} style={{ padding: "10px 12px" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span className={`tag ${cat.cls}`}>{cat.label}</span>
                    <span className="tag">{signalLabel(item.signal)}</span>
                    {item.proposal && (
                      <span className={`tag ${item.proposal.status === "reviewed" ? "tag-ok" : ""}`}>
                        {item.proposal.status === "pending" ? "待审阅" : item.proposal.status === "reviewed" ? "已审阅" : "已忽略"}
                      </span>
                    )}
                  </div>
                  <span className="field-help">{new Date(item.createdAt).toLocaleString()}</span>
                </div>
                <p style={{ margin: "6px 0 0", fontSize: 13 }}>{item.summary}</p>
                {item.proposal && (
                  <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--border-subtle, rgba(255,255,255,0.08))" }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{item.proposal.title}</div>
                    <p className="field-help" style={{ margin: "4px 0 8px" }}>{item.proposal.suggestion}</p>
                    {item.proposal.status === "pending" && (
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={busyId === item.id}
                          onClick={() => onReview(item.id, "reviewed")}
                        >
                          标记已审阅
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          disabled={busyId === item.id}
                          onClick={() => onReview(item.id, "dismissed")}
                        >
                          忽略
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

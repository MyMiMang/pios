import type { Diagnosis } from "@pios/contracts";
import { formatShortDateTime } from "../api/learning-format.ts";

interface GrowthDiagnosisListProps {
  readonly diagnoses: readonly Diagnosis[];
  readonly busyId: string | null;
  readonly roleNames?: Readonly<Record<string, string>> | undefined;
  readonly onReview: (id: string, status: "reviewed" | "dismissed") => Promise<boolean>;
}

const CATEGORY_META: Readonly<Record<Diagnosis["category"], {
  readonly label: string;
  readonly tagCls: string;
  readonly hint: string;
}>> = {
  operation: {
    label: "偶发操作",
    tagCls: "",
    hint: "单次运行中的临时操作摩擦，仅留痕观察，不强行建规矩。",
  },
  experience: {
    label: "柔性经验",
    tagCls: "tag-accent",
    hint: "协作中沉淀出的柔和经验，供后续执行自然参考。",
  },
  design: {
    label: "程序改进建议",
    tagCls: "tag-warn",
    hint: "识别到流程或软件体验可改进点，仅限人工审阅，绝不会自动改写程序。",
  },
};

const SIGNAL_LABELS: Readonly<Record<Diagnosis["signal"], string>> = {
  failure: "执行受挫",
  blocker: "流程卡点",
  friction: "交互摩擦",
};

export function GrowthDiagnosisList({
  diagnoses,
  busyId,
  roleNames = {},
  onReview,
}: GrowthDiagnosisListProps) {
  const opCount = diagnoses.filter(d => d.category === "operation").length;
  const expCount = diagnoses.filter(d => d.category === "experience").length;
  const designCount = diagnoses.filter(d => d.category === "design").length;

  return (
    <div className="diag-list agent-pane-enter" data-growth-diagnoses="true">
      <div className="diag-summary-strip">
        <span className="tag tabular">偶发操作 · {opCount}</span>
        <span className="tag tag-accent tabular">柔性经验 · {expCount}</span>
        <span className="tag tag-warn tabular">程序改进建议 · {designCount}</span>
      </div>

      {diagnoses.length === 0 ? (
        <div className="notice-box" data-diagnoses-empty="true">
          最近运行平稳顺畅，还没有需要记录的偶发摩擦或程序改进建议。
        </div>
      ) : (
        diagnoses.map(item => {
          const meta = CATEGORY_META[item.category];
          const roleLabel = roleNames[item.roleId] ?? "派司";
          const isBusy = busyId === item.id;
          const prop = item.proposal;
          const propPending = prop?.status === "pending";

          return (
            <article
              key={item.id}
              className="diag-card"
              data-diagnosis-id={item.id}
              data-diagnosis-category={item.category}
            >
              <div className="diag-card-head">
                <div className="diag-card-tags">
                  <span className={`tag ${meta.tagCls}`}>{meta.label}</span>
                  <span className="tag">{SIGNAL_LABELS[item.signal]}</span>
                  <span className="tag">{roleLabel}</span>
                </div>
                <span className="learning-hint tabular">{formatShortDateTime(item.createdAt)}</span>
              </div>

              <p className="diag-summary">{item.summary}</p>
              <div className="diag-guard-note">{meta.hint}</div>

              {prop && (
                <div
                  className={`diag-proposal-box${propPending ? "" : " is-done"}`}
                  data-diagnosis-proposal-status={prop.status}
                >
                  <div className="diag-proposal-head">
                    <strong style={{ fontSize: 13.5 }}>{prop.title}</strong>
                    {propPending ? (
                      <div className="learning-inline-actions">
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          data-diagnosis-review={item.id}
                          disabled={isBusy}
                          onClick={() => void onReview(item.id, "reviewed")}
                        >
                          {isBusy ? "处理中…" : "已审阅"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          data-diagnosis-dismiss={item.id}
                          disabled={isBusy}
                          onClick={() => void onReview(item.id, "dismissed")}
                        >
                          忽略
                        </button>
                      </div>
                    ) : (
                      <span className={`tag ${prop.status === "reviewed" ? "tag-ok" : ""}`}>
                        {prop.status === "reviewed" ? "已审阅" : "已忽略"}
                      </span>
                    )}
                  </div>
                  <div className="diag-proposal-body">{prop.suggestion}</div>
                  <div className="diag-guard-note">
                    仅限人工审阅留档，系统绝不会自动修改程序代码。
                  </div>
                </div>
              )}
            </article>
          );
        })
      )}
    </div>
  );
}

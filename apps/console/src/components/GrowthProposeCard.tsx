import { useEffect, useState } from "react";
import type {
  EvidenceId, EvidenceSummary, EvolutionProposal, LearningCheck, ProposalInput,
} from "@pios/contracts";
import {
  formatCheckLabel, formatEvidenceKindLabel, formatShortDateTime, isValidSubjectSlug,
  LEARNING_CHECK_OPTIONS, PROPOSAL_KIND_OPTIONS, sanitizeSubjectSlug, type PrivateScopeOption,
} from "../api/learning-format.ts";

interface GrowthProposeCardProps {
  readonly evidence: readonly EvidenceSummary[];
  readonly privateScopes: readonly PrivateScopeOption[];
  readonly busy: boolean;
  readonly defaultOpen: boolean;
  readonly onSubmit: (proposal: ProposalInput) => Promise<boolean>;
}

export function GrowthProposeCard({
  evidence,
  privateScopes,
  busy,
  defaultOpen,
  onSubmit,
}: GrowthProposeCardProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [kind, setKind] = useState<EvolutionProposal["kind"]>("sop");
  const [subject, setSubject] = useState("delivery-check");
  const [subjectTouched, setSubjectTouched] = useState(false);
  const [title, setTitle] = useState("");
  const [problemSummary, setProblemSummary] = useState("");
  const [proposedChange, setProposedChange] = useState("");
  const [selectedEvidence, setSelectedEvidence] = useState<readonly EvidenceId[]>(() =>
    evidence[0] ? [evidence[0].id] : [],
  );
  const [selectedChecks, setSelectedChecks] = useState<readonly LearningCheck[]>(() =>
    evidence[0]?.checks.length ? [...evidence[0].checks] : ["sources"],
  );
  const [scopeKey, setScopeKey] = useState<string>("company");

  useEffect(() => {
    setSelectedEvidence(prev => {
      const valid = prev.filter(id => evidence.some(e => e.id === id));
      if (valid.length > 0) return valid;
      return evidence[0] ? [evidence[0].id] : [];
    });
  }, [evidence]);

  const scopeLabelMap = new Map<string, string>();
  for (const s of privateScopes) scopeLabelMap.set(s.key, s.label);

  const toggleEvidence = (ev: EvidenceSummary) => {
    setSelectedEvidence(prev => {
      if (prev.includes(ev.id)) return prev.filter(x => x !== ev.id);
      if (prev.length >= 32) return prev;
      return [...prev, ev.id];
    });
    setSelectedChecks(prev => {
      const merged = new Set<LearningCheck>(prev);
      for (const c of ev.checks) merged.add(c);
      return [...merged];
    });
  };

  const toggleCheck = (check: LearningCheck) => {
    setSelectedChecks(prev =>
      prev.includes(check) ? prev.filter(x => x !== check) : [...prev, check],
    );
  };

  const handleKindChange = (nextKind: EvolutionProposal["kind"]) => {
    setKind(nextKind);
    if (!subjectTouched) {
      const preset = PROPOSAL_KIND_OPTIONS.find(x => x.id === nextKind)?.defaultSubject ?? "work-check";
      setSubject(preset);
    }
  };

  const cleanSlug = sanitizeSubjectSlug(subject);
  const canSubmit = !busy
    && isValidSubjectSlug(cleanSlug)
    && title.trim().length > 0
    && problemSummary.trim().length > 0
    && proposedChange.trim().length > 0
    && selectedEvidence.length > 0
    && selectedChecks.length > 0;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    const chosenScope = scopeKey === "company"
      ? undefined
      : privateScopes.find(s => s.key === scopeKey);
    const input: ProposalInput = {
      kind,
      subject: cleanSlug,
      title: title.trim(),
      problemSummary: problemSummary.trim(),
      proposedChange: proposedChange.trim(),
      patch: { checks: selectedChecks },
      evidence: selectedEvidence,
      ...(chosenScope ? { scope: { departmentId: chosenScope.departmentId, missionId: chosenScope.missionId } } : {}),
    };
    const ok = await onSubmit(input);
    if (ok) {
      setTitle("");
      setProblemSummary("");
      setProposedChange("");
      setOpen(false);
    }
  };

  return (
    <section className="propose-card" data-propose-section="true">
      <div className="propose-head">
        <div>
          <strong>基于真实记录提一条改进</strong>
          <div className="learning-hint">已记录 {evidence.length} 条可核实返工或异常事件，可勾选作为依据</div>
        </div>
        <button
          type="button"
          id="btn-toggle-propose"
          className={`btn btn-sm${open ? "" : " btn-soft"}`}
          onClick={() => setOpen(v => !v)}
        >
          {open ? "收起表单" : "+ 提一条改进"}
        </button>
      </div>

      {open && (
        <div className="propose-body" data-propose-form="true">
          <div className="propose-field">
            <span className="propose-label">1. 勾选真实记录依据（已选 {selectedEvidence.length} 条）</span>
            <div className="evidence-list scroller">
              {evidence.slice(0, 12).map(ev => {
                const picked = selectedEvidence.includes(ev.id);
                const loc = ev.departmentId && ev.missionId
                  ? scopeLabelMap.get(`${ev.departmentId}:${ev.missionId}`)
                  : null;
                return (
                  <button
                    key={ev.id}
                    type="button"
                    className={`evidence-chip${picked ? " is-selected" : ""}`}
                    data-evidence-id={ev.id}
                    data-evidence-kind={ev.kind}
                    aria-pressed={picked}
                    onClick={() => toggleEvidence(ev)}
                  >
                    <span className="ev-kind">{picked ? "✓ " : ""}{formatEvidenceKindLabel(ev.kind)}</span>
                    <span className="ev-meta">
                      {loc ? `${loc} · ` : ""}{formatShortDateTime(ev.createdAt)}
                      {ev.checks.length > 0 ? ` · 涉及${ev.checks.map(formatCheckLabel).join("、")}` : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="propose-field">
            <span className="propose-label">2. 改进类别</span>
            <div className="chip-group">
              {PROPOSAL_KIND_OPTIONS.map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  className={`pill-choice${kind === opt.id ? " is-selected" : ""}`}
                  data-propose-kind={opt.id}
                  aria-pressed={kind === opt.id}
                  onClick={() => handleKindChange(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {kind === "software_proposal" && (
              <div className="learning-hint" style={{ color: "var(--warn)" }}>
                软件功能建议仅限人工审阅与留档，不会开放试用，也不会自动修改程序。
              </div>
            )}
          </div>

          <div className="form-grid-2">
            <label className="field-label">
              <span>改进标题（最多 120 字）</span>
              <input
                type="text"
                id="input-propose-title"
                className="text-input"
                maxLength={120}
                value={title}
                disabled={busy}
                onChange={e => setTitle(e.target.value)}
                placeholder="例如：交稿前先逐条核对依据"
              />
            </label>
            <label className="field-label">
              <span>固定主题代号（小写字母与连字符）</span>
              <input
                type="text"
                id="input-propose-subject"
                className="text-input"
                maxLength={48}
                value={subject}
                disabled={busy}
                onChange={e => {
                  setSubjectTouched(true);
                  setSubject(e.target.value);
                }}
                placeholder="例如：delivery-check"
              />
            </label>
          </div>

          <div className="form-grid-2">
            <label className="field-label">
              <span>上次遇到的问题</span>
              <textarea
                id="input-propose-problem"
                className="text-input text-area"
                rows={2}
                maxLength={512}
                value={problemSummary}
                disabled={busy}
                onChange={e => setProblemSummary(e.target.value)}
                placeholder="用平实大白话描述上次哪里出了返工，不带引号或敏感信息"
              />
            </label>
            <label className="field-label">
              <span>以后改成怎么做</span>
              <textarea
                id="input-propose-change"
                className="text-input text-area"
                rows={2}
                maxLength={512}
                value={proposedChange}
                disabled={busy}
                onChange={e => setProposedChange(e.target.value)}
                placeholder="描述以后交稿或复核前要多做哪一步检查"
              />
            </label>
          </div>

          <div className="propose-field">
            <span className="propose-label">3. 核查要点（至少选一项，用于历史案例回放核验）</span>
            <div className="chip-group">
              {LEARNING_CHECK_OPTIONS.map(opt => {
                const on = selectedChecks.includes(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`pill-choice${on ? " is-selected" : ""}`}
                    data-propose-check={opt.id}
                    aria-pressed={on}
                    onClick={() => toggleCheck(opt.id)}
                    title={opt.desc}
                  >
                    {on ? "✓ " : ""}{opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {privateScopes.length > 0 && (
            <div className="propose-field">
              <span className="propose-label">4. 生效范围</span>
              <div className="chip-group">
                <button
                  type="button"
                  className={`pill-choice${scopeKey === "company" ? " is-selected" : ""}`}
                  aria-pressed={scopeKey === "company"}
                  onClick={() => setScopeKey("company")}
                >
                  全公司通用
                </button>
                {privateScopes.slice(0, 6).map(sc => (
                  <button
                    key={sc.key}
                    type="button"
                    className={`pill-choice${scopeKey === sc.key ? " is-selected" : ""}`}
                    aria-pressed={scopeKey === sc.key}
                    onClick={() => setScopeKey(sc.key)}
                  >
                    仅限：{sc.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="learning-form-foot">
            <span className="learning-hint">
              {!isValidSubjectSlug(cleanSlug)
                ? "请填写以小写字母开头的主题代号（如 delivery-check）"
                : "提交后会先进入待核验状态，不会立即改动任何团队行为"}
            </span>
            <button
              type="button"
              id="btn-submit-proposal"
              className="btn btn-sm btn-primary"
              disabled={!canSubmit}
              onClick={() => void handleSubmit()}
            >
              {busy ? "提交中…" : "提交这条建议"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

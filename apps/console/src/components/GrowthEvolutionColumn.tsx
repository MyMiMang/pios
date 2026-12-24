import { useState } from "react";
import type {
  EvolutionEffectView, EvolutionView, ProposalId, ProposalView,
} from "@pios/contracts";
import {
  formatCheckLabel, formatProposalKindLabel, formatProposalStatusInfo, formatShortDateTime,
} from "../api/learning-format.ts";

interface GrowthEvolutionColumnProps {
  readonly evolution: EvolutionView | null;
  readonly effects: readonly EvolutionEffectView[];
  readonly busyId: string | null;
  readonly onVerify: (id: ProposalId, expectedRev: number) => Promise<void>;
  readonly onTrial: (id: ProposalId, expectedRev: number, limit: number, days: number) => Promise<boolean>;
  readonly onAdopt: (id: ProposalId, expectedRev: number) => Promise<void>;
  readonly onRevert: (id: ProposalId, expectedRev: number) => Promise<void>;
  readonly onDismiss: (id: ProposalId, expectedRev: number) => Promise<void>;
}

function formatEffectText(effect: EvolutionEffectView): { readonly tone: "ok" | "muted"; readonly label: string } {
  if (effect.status === "reverted") {
    const at = effect.revertedAt ? `（${formatShortDateTime(effect.revertedAt)}）` : "";
    return { tone: "muted", label: `已撤回停用${at}` };
  }
  if (effect.skillId) {
    const ver = effect.skillVersion ? ` v${effect.skillVersion}` : "";
    return { tone: "ok", label: `已发布为技能「${effect.skillId}」${ver}` };
  }
  if (effect.ruleId) {
    return { tone: "ok", label: "已生效为长期规矩" };
  }
  return { tone: "ok", label: "已实际生效" };
}

const TRIAL_PRESETS = [
  { label: "3 次 · 7 天", limit: 3, days: 7 },
  { label: "5 次 · 14 天", limit: 5, days: 14 },
  { label: "10 次 · 30 天", limit: 10, days: 30 },
] as const;

export function GrowthEvolutionColumn({
  evolution,
  effects,
  busyId,
  onVerify,
  onTrial,
  onAdopt,
  onRevert,
  onDismiss,
}: GrowthEvolutionColumnProps) {
  const [trialOpenId, setTrialOpenId] = useState<ProposalId | null>(null);
  const [trialLimitDraft, setTrialLimitDraft] = useState("3");
  const [trialDaysDraft, setTrialDaysDraft] = useState("7");
  const [trialErr, setTrialErr] = useState<string | null>(null);

  const proposals = evolution?.proposals ?? [];
  const effectByProposal = new Map<ProposalId, EvolutionEffectView>();
  for (const ef of effects) effectByProposal.set(ef.proposalId, ef);

  if (proposals.length === 0) {
    return (
      <div className="growth-empty" data-evolution-empty="true">
        最近运行顺畅，暂无待处理的改进提案。
      </div>
    );
  }

  return (
    <div className="learning-stack" data-host-evolution="true">
      {proposals.map((p: ProposalView) => {
        const statusInfo = formatProposalStatusInfo(p);
        const isSoftware = p.kind === "software_proposal";
        const isBusy = busyId === p.id;
        const isTrialOpen = trialOpenId === p.id;
        const tagCls = statusInfo.tone === "ok"
          ? "tag-ok"
          : statusInfo.tone === "warn"
            ? "tag-warn"
            : statusInfo.tone === "accent"
              ? "tag-accent"
              : "";
        const evalInfo = p.evaluation;
        const uncovCases = evalInfo ? evalInfo.cases.filter(c => c.missing.length > 0) : [];
        const effect = effectByProposal.get(p.id) ?? null;
        const effectBadge = effect ? formatEffectText(effect) : null;

        return (
          <article
            key={p.id}
            className="learn-card"
            data-proposal-id={p.id}
            data-proposal-kind={p.kind}
            data-proposal-status={p.status}
            data-proposal-active={String(p.active)}
          >
            <div className="proposal-head">
              <div className="proposal-title-row">
                <strong className="learn-card-title">{p.title}</strong>
                <span className="tag">{formatProposalKindLabel(p.kind)}</span>
                <span className={`tag ${tagCls}`} data-proposal-badge={p.id}>{statusInfo.label}</span>
              </div>

              <div className="learning-inline-actions">
                {p.status === "proposed" && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-proposal-verify={p.id}
                      disabled={isBusy}
                      onClick={() => void onVerify(p.id, p.rev)}
                    >
                      {isBusy ? "核验中…" : "验证效果"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      data-proposal-dismiss={p.id}
                      disabled={isBusy}
                      onClick={() => void onDismiss(p.id, p.rev)}
                    >
                      忽略
                    </button>
                  </>
                )}

                {p.status === "verified" && (
                  <>
                    {!isSoftware && (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-soft"
                          data-proposal-trial-open={p.id}
                          disabled={isBusy}
                          onClick={() => {
                            setTrialOpenId(isTrialOpen ? null : p.id);
                            setTrialLimitDraft("3");
                            setTrialDaysDraft("7");
                            setTrialErr(null);
                          }}
                        >
                          先小范围试用
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          data-proposal-adopt={p.id}
                          disabled={isBusy}
                          onClick={() => void onAdopt(p.id, p.rev)}
                        >
                          直接生效
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      data-proposal-dismiss={p.id}
                      disabled={isBusy}
                      onClick={() => void onDismiss(p.id, p.rev)}
                    >
                      忽略
                    </button>
                  </>
                )}

                {p.status === "trial" && !isSoftware && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-proposal-adopt={p.id}
                      disabled={isBusy}
                      onClick={() => void onAdopt(p.id, p.rev)}
                    >
                      正式生效
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-ghost"
                      data-proposal-revert={p.id}
                      disabled={isBusy}
                      onClick={() => void onRevert(p.id, p.rev)}
                    >
                      撤回
                    </button>
                  </>
                )}

                {p.status === "adopted" && !isSoftware && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger-ghost"
                    data-proposal-revert={p.id}
                    disabled={isBusy}
                    onClick={() => void onRevert(p.id, p.rev)}
                  >
                    撤回
                  </button>
                )}
              </div>
            </div>

            {isSoftware && (
              <div className="notice-box warn" data-software-review-only={p.id}>
                <strong>仅限人工审阅，不会自动改写程序：</strong>软件功能建议只用于记录和审阅，不提供自动试用或采纳生效。
              </div>
            )}

            <div className="learn-pair">
              <div className="learn-box">
                <div className="learn-box-label">遇到的问题</div>
                {p.problemSummary}
              </div>
              <div className="learn-box next">
                <div className="learn-box-label">建议改为</div>
                {p.proposedChange}
              </div>
            </div>

            <div className="proposal-meta-bar">
              <div className="chip-group">
                {effectBadge && (
                  <span
                    className={`tag ${effectBadge.tone === "ok" ? "tag-ok" : ""}`}
                    data-proposal-effect={p.id}
                  >
                    {effectBadge.label}
                  </span>
                )}
                {p.checks.map(c => (
                  <span key={c} className="tag">核查：{formatCheckLabel(c)}</span>
                ))}
              </div>
              <span className="learning-hint tabular">
                基于 {p.evidence.length} 条记录 · {formatShortDateTime(p.updatedAt)}
              </span>
            </div>

            {evalInfo && (
              <div
                className={`replay-box${evalInfo.counterexamples.length > 0 ? " has-missing" : ""}`}
                data-proposal-replay={p.id}
              >
                <div className="replay-summary">
                  <strong>历史回放覆盖 {evalInfo.passed} / {evalInfo.total} 条案例</strong>
                </div>
                {uncovCases.length > 0 && (
                  <div className="replay-missing-list">
                    {uncovCases.map((c, idx) => (
                      <div key={c.id}>
                        · 第 {idx + 1} 条反例缺少核查项：{c.missing.map(formatCheckLabel).join("、")}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {p.status === "trial" && p.trial && (
              <div className="trial-status-bar" data-proposal-trial-info={p.id}>
                <span>
                  {p.trial.closed === "exhausted"
                    ? `小范围试用已用完（${p.trial.used} / ${p.trial.limit} 次），当前已恢复原版。`
                    : p.trial.closed === "expired"
                      ? `小范围试用已到期（共使用 ${p.trial.used} / ${p.trial.limit} 次），当前已恢复原版。`
                      : `小范围试用生效中：已命中 ${p.trial.used} / ${p.trial.limit} 次 · 截止 ${formatShortDateTime(p.trial.expiresAt)}`}
                </span>
              </div>
            )}

            {isTrialOpen && p.status === "verified" && !isSoftware && (
              <div className="trial-config-box" data-trial-config={p.id}>
                <div className="trial-config-head">
                  <strong>设置小范围试用上限</strong>
                  <div className="chip-group">
                    {TRIAL_PRESETS.map(pre => (
                      <button
                        key={pre.label}
                        type="button"
                        className={`pill-choice${trialLimitDraft.trim() === String(pre.limit) && trialDaysDraft.trim() === String(pre.days) ? " is-selected" : ""}`}
                        onClick={() => {
                          setTrialLimitDraft(String(pre.limit));
                          setTrialDaysDraft(String(pre.days));
                          setTrialErr(null);
                        }}
                      >
                        {pre.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="trial-config-inputs">
                  <label className="trial-num-field">
                    <span>最多使用次数（1–100）</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      className="text-input"
                      value={trialLimitDraft}
                      placeholder="1–100"
                      onChange={e => { setTrialLimitDraft(e.target.value); if (trialErr) setTrialErr(null); }}
                    />
                  </label>
                  <label className="trial-num-field">
                    <span>有效天数（1–30 天）</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      className="text-input"
                      value={trialDaysDraft}
                      placeholder="1–30"
                      onChange={e => { setTrialDaysDraft(e.target.value); if (trialErr) setTrialErr(null); }}
                    />
                  </label>
                  <div className="learning-inline-actions">
                    <button type="button" className="btn btn-sm" onClick={() => setTrialOpenId(null)}>取消</button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-proposal-trial-confirm={p.id}
                      disabled={isBusy}
                      onClick={async () => {
                        const lim = /^\d+$/.test(trialLimitDraft.trim()) ? Number(trialLimitDraft.trim()) : Number.NaN;
                        const days = /^\d+$/.test(trialDaysDraft.trim()) ? Number(trialDaysDraft.trim()) : Number.NaN;
                        if (!Number.isSafeInteger(lim) || lim < 1 || lim > 100) {
                          setTrialErr("最多使用次数需在 1 到 100 之间。");
                          return;
                        }
                        if (!Number.isSafeInteger(days) || days < 1 || days > 30) {
                          setTrialErr("有效天数需在 1 到 30 天之间。");
                          return;
                        }
                        setTrialErr(null);
                        const ok = await onTrial(p.id, p.rev, lim, days);
                        if (ok) setTrialOpenId(null);
                      }}
                    >
                      {isBusy ? "开启中…" : "确认试用"}
                    </button>
                  </div>
                </div>
                {trialErr && <div className="release-warn-box" role="alert">{trialErr}</div>}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}

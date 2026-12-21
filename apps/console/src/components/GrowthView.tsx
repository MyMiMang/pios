import { isImeEvent } from "../utils/ime.ts";
import { useEffect, useMemo, useState } from "react";
import type { CompanyKind, Diagnosis, MemoryId, ProposalId, ProposalInput } from "@pios/contracts";
import { buildRoleNameMap } from "../api/supervision-format.ts";
import type { ConsoleProjection, GrowthLearning } from "../api/types.ts";
import type { Phase3Actions } from "../state/usePhase3Actions.ts";
import { GrowthDiagnosisList } from "./GrowthDiagnosisList.tsx";
import { GrowthEvolutionColumn } from "./GrowthEvolutionColumn.tsx";
import { GrowthRulesColumn } from "./GrowthRulesColumn.tsx";

export interface HostGrowthHandlers {
  readonly ruleBusyId: string | null;
  readonly proposalBusyId: string | null;
  readonly saveRule: (input: {
    readonly companyKind: CompanyKind;
    readonly title: string;
    readonly content: string;
    readonly id?: MemoryId;
    readonly expectedRev?: number;
  }) => Promise<boolean>;
  readonly toggleHostRule: (id: MemoryId, expectedRev: number, enabled: boolean) => Promise<void>;
  readonly revokeHostMemory: (id: MemoryId, expectedRev: number, isPrivateSource?: boolean) => Promise<boolean>;
  readonly submitProposal: (proposal: ProposalInput) => Promise<boolean>;
  readonly verifyProposal: (id: ProposalId, expectedRev: number) => Promise<void>;
  readonly startProposalTrial: (id: ProposalId, expectedRev: number, limit: number, days: number) => Promise<boolean>;
  readonly adoptProposal: (id: ProposalId, expectedRev: number) => Promise<void>;
  readonly revertProposal: (id: ProposalId, expectedRev: number) => Promise<void>;
  readonly dismissProposal: (id: ProposalId, expectedRev: number) => Promise<void>;
}

interface GrowthViewProps {
  readonly isDemo: boolean;
  readonly data: ConsoleProjection;
  readonly hostLearning: HostGrowthHandlers;
  readonly phase3: Phase3Actions;
  readonly diagnoses?: readonly Diagnosis[] | undefined;
  readonly diagnosisBusyId?: string | null | undefined;
  readonly initialLeftTab?: "proposals" | "diagnoses" | undefined;
  readonly onReviewDiagnosis?: ((id: string, status: "reviewed" | "dismissed") => Promise<boolean>) | undefined;
  readonly onRefreshDiagnoses?: (() => Promise<readonly Diagnosis[]>) | undefined;
  readonly onSetLearningStatus: (id: string, status: GrowthLearning["status"]) => void;
  readonly onTestLearning: (id: string) => void;
  readonly onAddRule: (text: string) => void;
  readonly onToggleRule: (id: string) => void;
  readonly onDeleteRule: (id: string) => void;
}

const NOOP_REVIEW = async () => false;

export function GrowthView({
  isDemo,
  data,
  hostLearning,
  phase3,
  diagnoses = [],
  diagnosisBusyId = null,
  initialLeftTab = "proposals",
  onReviewDiagnosis,
  onRefreshDiagnoses,
  onSetLearningStatus,
  onTestLearning,
  onAddRule,
  onToggleRule,
  onDeleteRule,
}: GrowthViewProps) {
  const [ruleDraft, setRuleDraft] = useState("");
  const [leftTab, setLeftTab] = useState<"proposals" | "diagnoses">(initialLeftTab);
  const { refreshEvolutionEffects } = phase3;

  useEffect(() => {
    void refreshEvolutionEffects();
  }, [refreshEvolutionEffects, data.evolution?.proposals.length, data.learnings]);

  useEffect(() => {
    if (leftTab === "diagnoses") void onRefreshDiagnoses?.();
  }, [leftTab, onRefreshDiagnoses]);

  const roleNames = useMemo(() => buildRoleNameMap(data.snapshot), [data.snapshot]);
  const pendingDesignCount = useMemo(
    () => diagnoses.filter(d => d.category === "design" && d.proposal?.status === "pending").length,
    [diagnoses],
  );

  const leftSwitchBar = (
    <div className="growth-subseg-row">
      <div className="seg-group" role="tablist" aria-label="成长复盘视图">
        <button
          type="button"
          role="tab"
          className="seg-btn"
          data-growth-tab="proposals"
          aria-selected={leftTab === "proposals"}
          aria-pressed={leftTab === "proposals"}
          onClick={() => setLeftTab("proposals")}
        >
          改进提案
        </button>
        <button
          type="button"
          role="tab"
          className="seg-btn"
          data-growth-tab="diagnoses"
          aria-selected={leftTab === "diagnoses"}
          aria-pressed={leftTab === "diagnoses"}
          onClick={() => setLeftTab("diagnoses")}
        >
          运行复盘
          {pendingDesignCount > 0 && (
            <span className="seg-badge-count" data-diagnosis-pending-count={pendingDesignCount}>
              {pendingDesignCount}
            </span>
          )}
        </button>
      </div>
    </div>
  );

  const submitRule = () => {
    const clean = ruleDraft.trim();
    if (!clean) return;
    onAddRule(clean);
    setRuleDraft("");
  };

  if (!isDemo) {
    return (
      <div className="growth-grid">
        {leftTab === "diagnoses" ? (
          <div className="growth-col scroller" data-host-evolution="true">
            <div className="section-head">
              <h2>柔性运行复盘</h2>
              <p>区分偶发操作、柔性经验与程序改进建议，绝不把一次小卡顿强行定成死规矩。</p>
            </div>
            {leftSwitchBar}
            <GrowthDiagnosisList
              diagnoses={diagnoses}
              busyId={diagnosisBusyId}
              roleNames={roleNames}
              onReview={onReviewDiagnosis ?? NOOP_REVIEW}
            />
          </div>
        ) : (
          <GrowthEvolutionColumn
            evolution={data.evolution}
            effects={phase3.evolutionEffects}
            reflectBusy={phase3.reflectBusy}
            privateScopes={data.privateScopes}
            busyId={hostLearning.proposalBusyId}
            topSlot={leftSwitchBar}
            onReflect={phase3.runEvolutionReflect}
            onPropose={hostLearning.submitProposal}
            onVerify={hostLearning.verifyProposal}
            onTrial={async (id, rev, limit, days) => {
              const ok = await hostLearning.startProposalTrial(id, rev, limit, days);
              if (ok) void refreshEvolutionEffects();
              return ok;
            }}
            onAdopt={async (id, rev) => {
              await hostLearning.adoptProposal(id, rev);
              void refreshEvolutionEffects();
            }}
            onRevert={async (id, rev) => {
              await hostLearning.revertProposal(id, rev);
              void refreshEvolutionEffects();
            }}
            onDismiss={hostLearning.dismissProposal}
          />
        )}
        <GrowthRulesColumn
          ruleBook={data.ruleBook}
          busyId={hostLearning.ruleBusyId}
          onSaveRule={hostLearning.saveRule}
          onToggleRule={hostLearning.toggleHostRule}
          onRevokeRule={(id, rev) => hostLearning.revokeHostMemory(id, rev, false)}
        />
      </div>
    );
  }

  return (
    <div className="growth-grid">
      <div className="growth-col scroller">
        <div className="section-head growth-head-row">
          <div>
            <h2>{leftTab === "diagnoses" ? "柔性运行复盘" : "派司最近学到的改进"}</h2>
            <p>
              {leftTab === "diagnoses"
                ? "区分偶发操作、柔性经验与程序改进建议，程序建议仅人工审阅绝不自动改动。"
                : "真的吃过亏才提改进，不满意随时点一下撤回。"}
            </p>
          </div>
          {leftTab === "proposals" && (
            <button
              type="button"
              id="btn-evolution-reflect"
              className="btn btn-sm btn-soft"
              disabled={phase3.reflectBusy}
              onClick={() => void phase3.runEvolutionReflect()}
            >
              {phase3.reflectBusy ? "正在复盘…" : "AI 自动复盘"}
            </button>
          )}
        </div>
        {leftSwitchBar}

        {leftTab === "diagnoses" ? (
          <GrowthDiagnosisList
            diagnoses={diagnoses}
            busyId={diagnosisBusyId}
            roleNames={roleNames}
            onReview={onReviewDiagnosis ?? NOOP_REVIEW}
          />
        ) : (
          <>
            {data.learnings.map(lrn => {
          const isActive = lrn.status === "active";
          const isPending = lrn.status === "pending";
          const effect = phase3.evolutionEffects.find(e => e.proposalId === lrn.id);
          return (
            <article key={lrn.id} className="learn-card" data-learn-id={lrn.id}>
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 15 }}>{lrn.title}</strong>
                  <span className={`tag ${isActive ? "tag-ok" : (isPending ? "tag-warn" : "")}`}>
                    {isActive ? "生效中" : (isPending ? "建议试用" : "已撤回")}
                  </span>
                  {effect && (
                    <span className={`tag ${effect.status === "active" ? "tag-ok" : ""}`} data-proposal-effect={lrn.id}>
                      {effect.status === "reverted"
                        ? "已撤回停用"
                        : effect.skillId
                          ? `已发布为技能 v${effect.skillVersion ?? 1}`
                          : "已生效为长期规矩"}
                    </span>
                  )}
                </div>
                {isPending ? (
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => onSetLearningStatus(lrn.id, "active")}>
                    试用这条改进
                  </button>
                ) : isActive ? (
                  <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => onSetLearningStatus(lrn.id, "reverted")}>
                    已生效 · 撤回
                  </button>
                ) : (
                  <button type="button" className="btn btn-sm btn-soft" onClick={() => onSetLearningStatus(lrn.id, "active")}>
                    重新启用
                  </button>
                )}
              </div>

              <div className="learn-pair">
                <div className="learn-box">
                  <div className="learn-box-label">上次遇到的问题</div>
                  {lrn.problem}
                </div>
                <div className="learn-box next">
                  <div className="learn-box-label">以后改成怎么做</div>
                  {lrn.solution}
                </div>
              </div>

              {lrn.id === "lrn-overlap" && (
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", paddingTop: 4 }}>
                  <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                    {lrn.testResult ?? "想确认它是不是真起作用？点右边马上测一份撞车排期表。"}
                  </span>
                  <button type="button" id="btn-test-learn" className="btn btn-sm btn-soft" onClick={() => onTestLearning(lrn.id)}>
                    测一下效果
                  </button>
                </div>
              )}
            </article>
          );
        })}

        <div className="notice-box">
          最近完成的「供应商资质核查」很顺利，没有出任何问题，就不需要瞎改规矩。
        </div>
          </>
        )}
      </div>

      <aside className="growth-col right scroller" aria-label="我定过的规矩">
        <div className="section-head">
          <h2>我定过的规矩</h2>
          <p>你定下的话马上生效，派司和所有小组照着办。</p>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <input
            type="text"
            id="new-rule-input"
            className="text-input"
            style={{ flex: 1 }}
            value={ruleDraft}
            onChange={e => setRuleDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && !isImeEvent(e)) {
                e.preventDefault();
                submitRule();
              }
            }}
            placeholder="写一条规矩，马上生效…"
          />
          <button type="button" className="btn btn-primary" onClick={submitRule}>加上</button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
          {data.rules.map(rule => (
            <div key={rule.id} className={`rule-item${rule.enabled ? "" : " off"}`} data-rule-id={rule.id}>
              <div style={{ fontSize: 13.5, lineHeight: 1.55, flex: 1 }}>{rule.text}</div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                <button
                  type="button"
                  className="switch-btn"
                  role="switch"
                  aria-checked={rule.enabled}
                  aria-label="开关这条规矩"
                  onClick={() => onToggleRule(rule.id)}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ color: "var(--text-tertiary)", padding: "0 6px" }}
                  onClick={() => onDeleteRule(rule.id)}
                >
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
